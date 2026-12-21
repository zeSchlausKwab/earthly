import { describe, expect, test } from 'bun:test'
import { AccountManager } from 'applesauce-accounts'
import {
	NostrConnectAccount,
	PrivateKeyAccount,
	registerCommonAccountTypes,
} from 'applesauce-accounts/accounts'
import { NostrConnectSigner, PrivateKeySigner } from 'applesauce-signers'
import type { AccountSession, AccountSessionService } from '@/platform/contracts'
import {
	createAccountSessionSnapshot,
	reconcileAccountSession,
	restoreAccountSessionSnapshot,
	type RememberedAccountMetadata,
} from './accountPersistence'

function manager() {
	const value = new AccountManager<RememberedAccountMetadata>()
	registerCommonAccountTypes(value)
	return value
}

function rememberedManager() {
	const value = manager()
	const account = PrivateKeyAccount.fromKey<RememberedAccountMetadata>('11'.repeat(32))
	account.metadata = { ephemeral: false }
	value.addAccount(account)
	value.setActive(account)
	return value
}

class MemoryAccountSessionService implements AccountSessionService {
	snapshot: AccountSession | null
	saves: AccountSession[] = []

	constructor(snapshot: AccountSession | null = null) {
		this.snapshot = snapshot
	}

	async load() {
		return this.snapshot
	}

	async save(input: AccountSession) {
		this.snapshot = input
		this.saves.push(input)
		return input
	}
}

describe('native account session persistence', () => {
	test('restores a remembered account and active identity from a native snapshot', async () => {
		const source = rememberedManager()
		const target = manager()
		const service = new MemoryAccountSessionService(createAccountSessionSnapshot(source))

		expect(await reconcileAccountSession(target, service)).toBe('native')
		expect(target.accounts).toHaveLength(1)
		expect(target.active?.id).toBe(source.active?.id)
	})

	test('mirrors valid local accounts instead of replacing them', async () => {
		const local = rememberedManager()
		const other = rememberedManager()
		const otherAccount = PrivateKeyAccount.fromKey<RememberedAccountMetadata>('22'.repeat(32))
		otherAccount.metadata = { ephemeral: false }
		other.addAccount(otherAccount)
		other.setActive(otherAccount)
		const service = new MemoryAccountSessionService(createAccountSessionSnapshot(other))

		expect(await reconcileAccountSession(local, service)).toBe('local')
		expect(service.saves).toHaveLength(1)
		expect(service.snapshot?.activeAccountId).toBe(local.active?.id)
	})

	test('never serializes an ephemeral account', () => {
		const value = manager()
		const account = PrivateKeyAccount.fromKey<RememberedAccountMetadata>('33'.repeat(32))
		account.metadata = { ephemeral: true }
		value.addAccount(account)
		value.setActive(account)

		expect(createAccountSessionSnapshot(value)).toEqual({
			version: 1,
			accountsJson: '[]',
			activeAccountId: null,
		})
	})

	test('ignores an active id that is absent from the snapshot', () => {
		const source = rememberedManager()
		const snapshot = {
			...createAccountSessionSnapshot(source),
			activeAccountId: 'missing-account',
		}
		const target = manager()

		restoreAccountSessionSnapshot(target, snapshot)
		expect(target.accounts).toHaveLength(1)
		expect(target.active).toBeUndefined()
	})

	test('boot-time restore preserves a remembered NIP-46 NostrConnectAccount across reload', async () => {
		const storage = new Map<string, string>()
		const previousLocalStorage = globalThis.localStorage
		const fakeStorage = {
			getItem: (key: string) => storage.get(key) ?? null,
			setItem: (key: string, value: string) => {
				storage.set(key, value)
			},
			removeItem: (key: string) => {
				storage.delete(key)
			},
			clear: () => storage.clear(),
			key: (i: number) => Array.from(storage.keys())[i] ?? null,
			get length() {
				return storage.size
			},
		} as Storage

		const clientSigner = PrivateKeySigner.fromKey('44'.repeat(32))
		const userPubkey = '6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4'
		const remotePubkey = 'aa'.repeat(32)
		const serialized = [
			{
				id: 'nip46-test-session',
				type: NostrConnectAccount.type,
				pubkey: userPubkey,
				metadata: { ephemeral: false },
				signer: {
					clientKey: Buffer.from(clientSigner.key).toString('hex'),
					remote: remotePubkey,
					relays: ['wss://relay.earthly.city'],
				},
			},
		]
		storage.set('earthly:accounts', JSON.stringify(serialized))
		storage.set('earthly:active-account', 'nip46-test-session')

		// Clear any previously set static pool/methods to verify module boot wires pool BEFORE restoreAccounts()
		const prevPool = NostrConnectSigner.pool
		const prevSub = NostrConnectSigner.subscriptionMethod
		const prevPub = NostrConnectSigner.publishMethod
		NostrConnectSigner.pool = undefined
		NostrConnectSigner.subscriptionMethod = undefined
		NostrConnectSigner.publishMethod = undefined
		Object.defineProperty(globalThis, 'localStorage', {
			value: fakeStorage,
			configurable: true,
			writable: true,
		})

		try {
			const nostrMod = await import(`./index.ts?nip46-boot-test=${Date.now()}`)
			expect(nostrMod.accounts.accounts).toHaveLength(1)
			expect(nostrMod.accounts.active?.id).toBe('nip46-test-session')
			expect(nostrMod.accounts.active?.pubkey).toBe(userPubkey)
			expect(nostrMod.accounts.active).toBeInstanceOf(NostrConnectAccount)
			// Verify localStorage was not wiped during boot
			expect(JSON.parse(storage.get('earthly:accounts') ?? '[]')).toHaveLength(1)
			expect(storage.get('earthly:active-account')).toBe('nip46-test-session')
		} finally {
			NostrConnectSigner.pool = prevPool
			NostrConnectSigner.subscriptionMethod = prevSub
			NostrConnectSigner.publishMethod = prevPub
			Object.defineProperty(globalThis, 'localStorage', {
				value: previousLocalStorage,
				configurable: true,
				writable: true,
			})
		}
	})
})
