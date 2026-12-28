#!/usr/bin/env bun
/**
 * Retrospectively attach Earthly v2 Hybrid Taxonomy (`L`/`l` for `earthly:topic`
 * and `ISO-3166-1`, plus normalized `#t` hashtags) to existing Earthly-authored
 * Stories (37520), Atlases (37518), and Maps (37515) on a relay.
 *
 * Preserves every event's `kind`, `content` (byte-for-byte), and all existing
 * non-taxonomy tags (`d`, `slug`, `a`, `c`, `bbox`, `g`, `imeta`, `blob`,
 * `checksum`, `description`, `earthly` feature categories, `earthly:role`, etc.).
 *
 * Usage:
 *   bun run scripts/backfill-catalog-taxonomy.ts               # dry-run (default)
 *   bun run scripts/backfill-catalog-taxonomy.ts --apply       # sign & publish
 *   bun run scripts/backfill-catalog-taxonomy.ts --relay wss://relay.earthly.city --apply
 */

import { existsSync, readFileSync } from 'node:fs'
import { finalizeEvent, getPublicKey, nip19, type EventTemplate, type VerifiedEvent } from 'nostr-tools'
import {
	EARTHLY_TOPIC_VOCAB,
	extractTaxonomy,
	normalizeHashtag,
	setHashtags,
	setRegions,
	setTopics,
} from '@/lib/nostr/tags'

interface TaxonomyRule {
	readonly topics: readonly (typeof EARTHLY_TOPIC_VOCAB)[number][]
	readonly regions?: readonly string[]
	readonly hashtags: readonly string[]
}

const EXACT_RULES: Readonly<Record<string, TaxonomyRule>> = {
	// Stories (37520) & primary Maps (37515)
	'2XYEM8Gk16NQYR2vmso7o': {
		topics: ['geopolitics', 'conflict', 'osint', 'energy'],
		regions: ['CU', 'US', 'VE'],
		hashtags: ['cuba', 'caribbean', 'guantanamo', 'energy-grid'],
	},
	'y8TK0FRMRuYB1dmf-2crY': {
		topics: ['geopolitics', 'conflict', 'osint', 'energy'],
		regions: ['CU', 'US', 'VE'],
		hashtags: ['cuba', 'caribbean', 'guantanamo', 'energy-grid'],
	},
	BhDZWz2zmVMoohvahnBpQ: {
		topics: ['geopolitics', 'conflict', 'history'],
		regions: ['BA'],
		hashtags: ['bosnia', 'balkans', 'dayton'],
	},
	hIlu5aYbBID6zT8Ez_FnZ: {
		topics: ['geopolitics', 'conflict', 'history'],
		regions: ['BA'],
		hashtags: ['bosnia', 'balkans', 'dayton'],
	},
	gtawnDHXIxGiD_kjwqLle: {
		topics: ['conflict', 'history', 'maritime'],
		regions: ['GB', 'AR', 'FK'],
		hashtags: ['falklands', 'south-atlantic', 'naval'],
	},
	or7oDFedrx404e0cOZfol: {
		topics: ['conflict', 'history', 'maritime'],
		regions: ['GB', 'AR', 'FK'],
		hashtags: ['falklands', 'south-atlantic', 'naval'],
	},
	UUas3puPfHGcyn6eTdsVy: {
		topics: ['geopolitics', 'conflict', 'osint', 'energy'],
		regions: ['ML'],
		hashtags: ['mali', 'sahel', 'frontlines'],
	},
	YXNqEwVX_q2DHCjegUmb0: {
		topics: ['geopolitics', 'conflict', 'osint', 'energy'],
		regions: ['ML'],
		hashtags: ['mali', 'sahel', 'frontlines'],
	},
	'yhxb-RToJ1QcabUk-DpP7': {
		topics: ['geopolitics', 'conflict', 'maritime'],
		regions: ['YE'],
		hashtags: ['yemen', 'red-sea', 'middle-east'],
	},
	hMvyFCwanD3bnNrYbe7c6: {
		topics: ['geopolitics', 'maritime', 'economy'],
		hashtags: ['chokepoints', 'shipping', 'trade-routes'],
	},
	XOa3gjfjYw8XijkV77XAc: {
		topics: ['geopolitics', 'maritime', 'economy'],
		hashtags: ['chokepoints', 'shipping', 'trade-routes'],
	},
	WbSFGv9QBrCAXvQLGN2FS: {
		topics: ['geopolitics', 'maritime', 'energy', 'economy'],
		regions: ['IR', 'OM', 'AE'],
		hashtags: ['hormuz', 'persian-gulf', 'oil'],
	},
	lEdOjT4q0R08MkUFLn2mb: {
		topics: ['geopolitics', 'maritime', 'energy', 'economy'],
		regions: ['IR', 'OM', 'AE'],
		hashtags: ['hormuz', 'persian-gulf', 'oil'],
	},
	IuUx25kKBcbqJin5pHbDo: {
		topics: ['geopolitics', 'maritime', 'infrastructure', 'history'],
		regions: ['EG'],
		hashtags: ['suez-canal', 'red-sea', 'shipping'],
	},
	vcmMyZmrBt9qHwzYvA_HQ: {
		topics: ['geopolitics', 'maritime', 'infrastructure', 'history'],
		regions: ['EG'],
		hashtags: ['suez-canal', 'red-sea', 'shipping'],
	},
	DN8FNjmBPdGE7FsBXN2In: {
		topics: ['geopolitics', 'infrastructure', 'economy', 'maritime'],
		regions: ['CN'],
		hashtags: ['belt-and-road', 'corridors', 'arctic', 'ports'],
	},
	NPIYA3_4JlStvqae4t7qP: {
		topics: ['geopolitics', 'infrastructure', 'economy', 'maritime'],
		regions: ['CN'],
		hashtags: ['belt-and-road', 'corridors', 'arctic', 'ports'],
	},
	WuJ7XUzn9EvGVAttKMEVA: {
		topics: ['geopolitics', 'conflict', 'infrastructure', 'history'],
		regions: ['US', 'RU', 'CN'],
		hashtags: ['nuclear', 'bunkers', 'cold-war'],
	},
	nNUMziAe60kZ6qEo7abC6: {
		topics: ['geopolitics', 'conflict', 'infrastructure', 'history'],
		regions: ['US', 'RU', 'CN'],
		hashtags: ['nuclear', 'bunkers', 'cold-war'],
	},
	XNgl5BeGwFlRmW4cBPFnU: {
		topics: ['infrastructure', 'energy', 'economy'],
		regions: ['US', 'CN'],
		hashtags: ['ai', 'data-centers', 'power-grid'],
	},
	tSZ0e9mBTqnkyrG0RzNI3: {
		topics: ['infrastructure', 'energy', 'economy'],
		regions: ['US', 'CN'],
		hashtags: ['ai', 'data-centers', 'power-grid'],
	},
	'BfN4sBtw84tBbrO9-WiuU': {
		topics: ['infrastructure', 'energy', 'economy'],
		regions: ['US', 'CN'],
		hashtags: ['ai', 'data-centers', 'power-grid'],
	},
	'-nlYIzVex28ovDlpS_SHd': {
		topics: ['economy', 'infrastructure', 'maritime'],
		hashtags: ['supply-chains', 'electronics', 'manufacturing'],
	},
	'5kqozD6859nGnH3ND5jIz': {
		topics: ['history', 'conflict'],
		regions: ['FR', 'BE', 'DE'],
		hashtags: ['ww1', 'western-front', 'europe'],
	},
	'K-pW1O5ZADmbcPkTkit9R': {
		topics: ['history', 'conflict'],
		regions: ['FR', 'BE', 'DE'],
		hashtags: ['ww1', 'western-front', 'europe'],
	},
	'PrQMD-h1qID-qF7WytvyD': {
		topics: ['history', 'conflict'],
		regions: ['FR', 'BE', 'DE'],
		hashtags: ['ww1', 'western-front', 'europe'],
	},
	V5Zyv8F6Wf670JE1gcoal: {
		topics: ['history', 'conflict'],
		regions: ['RU', 'UA', 'BY', 'PL', 'DE'],
		hashtags: ['ww2', 'eastern-front', 'barbarossa'],
	},
	Gry_PVw7g8HqlAgwzVuMc: {
		topics: ['history', 'conflict'],
		regions: ['RU', 'UA', 'BY', 'PL', 'DE'],
		hashtags: ['ww2', 'eastern-front', 'barbarossa'],
	},
	'RiG1DD-EIdlMBllwyKQM_': {
		topics: ['history', 'urban'],
		regions: ['DE'],
		hashtags: ['berlin', 'berlin-wall', 'cold-war', 'tunnel-57'],
	},
	bXHqUaY5ofmfHnxGW5XNs: {
		topics: ['history', 'urban'],
		regions: ['DE'],
		hashtags: ['berlin', 'berlin-wall', 'cold-war', 'tunnel-57'],
	},
	yWjKyHl81jqJ1CFk_RUYJ: {
		topics: ['history', 'transit', 'geopolitics'],
		regions: ['DE'],
		hashtags: ['berlin', 'cold-war', 'gdr', 'corridors'],
	},
	nZnZ_cG1khZhCA600hiqV: {
		topics: ['history', 'transit', 'geopolitics'],
		regions: ['DE'],
		hashtags: ['berlin', 'cold-war', 'gdr', 'corridors'],
	},
	BCOr9oWhZ4ZprjFKbbX9s: {
		topics: ['history', 'geopolitics'],
		regions: ['DE', 'IT', 'AT'],
		hashtags: ['holy-roman-empire', 'medieval', 'staufer', 'europe'],
	},
	'5SOrc94EV8aYWrL6IdKI1': {
		topics: ['history', 'culture'],
		regions: ['IL', 'PS', 'IT', 'EG'],
		hashtags: ['antiquity', 'roman-empire', 'mediterranean'],
	},
	NA1jN8VpL21g0Yek_dWh7: {
		topics: ['history', 'culture'],
		regions: ['IL', 'PS', 'IT', 'EG'],
		hashtags: ['antiquity', 'roman-empire', 'mediterranean'],
	},
	'gVGrtn-_6Ti0oytqVXiCV': {
		topics: ['history', 'culture'],
		regions: ['IL', 'PS', 'IT', 'EG'],
		hashtags: ['antiquity', 'roman-empire', 'mediterranean'],
	},
	'3rek4ueDCYIU_-ogyIQZ0': {
		topics: ['history', 'culture'],
		regions: ['US'],
		hashtags: ['bonnie-and-clyde', 'great-depression', 'crime'],
	},
	ghbSD9GxAP9YXPNnp62Gd: {
		topics: ['history', 'culture'],
		regions: ['US'],
		hashtags: ['bonnie-and-clyde', 'great-depression', 'crime'],
	},
	Rxh75MBkWbfcxh7HJL2ug: {
		topics: ['culture', 'transit'],
		regions: ['GB', 'CL', 'US', 'RU'],
		hashtags: ['expedition', 'walking', 'karl-bushby'],
	},
	K2pO5bUerip_vL4zrEIKu: {
		topics: ['culture', 'transit'],
		regions: ['GB', 'CL', 'US', 'RU'],
		hashtags: ['expedition', 'walking', 'karl-bushby'],
	},
	jTgBV2MeNQvkdoCPyUfFz: {
		topics: ['history', 'culture', 'transit'],
		regions: ['GB', 'TR', 'IR', 'AF', 'IN', 'NP'],
		hashtags: ['hippie-trail', 'overland', 'silk-road'],
	},
	'5edufd21ni2id5Refrt6u': {
		topics: ['history', 'culture', 'transit'],
		regions: ['GB', 'TR', 'IR', 'AF', 'IN', 'NP'],
		hashtags: ['hippie-trail', 'overland', 'silk-road'],
	},
	NYfLggYfQmXDp9APwRFrU: {
		topics: ['geopolitics', 'history'],
		hashtags: ['borders', 'exclaves', 'enclaves'],
	},
	'VETXRHb-K7zTYquAkDe74': {
		topics: ['geopolitics', 'history'],
		hashtags: ['borders', 'exclaves', 'enclaves'],
	},
	'MlW-Ygj4tKRnO0AUGthIc': {
		topics: ['history', 'maritime', 'culture'],
		hashtags: ['phantom-islands', 'cartography', 'islands'],
	},
	KStNuo9LG3GSvG6WSSsXw: {
		topics: ['history', 'maritime', 'culture'],
		hashtags: ['phantom-islands', 'cartography', 'islands'],
	},
	qzXWdTSXTOSnK_Zg89XZ4: {
		topics: ['history', 'infrastructure', 'urban'],
		hashtags: ['megaprojects', 'unbuilt', 'architecture'],
	},
	'7eGq8hT1wfEu-vJefwT4o': {
		topics: ['history', 'infrastructure', 'urban'],
		hashtags: ['megaprojects', 'unbuilt', 'architecture'],
	},
	'uIQFFUCiqvsev21I2C-1f': {
		topics: ['history', 'infrastructure', 'urban'],
		hashtags: ['megaprojects', 'unbuilt', 'architecture'],
	},
	a8HZTrNNZXjwF9CHDpnl9: {
		topics: ['environment', 'climate', 'history'],
		regions: ['KZ', 'UZ'],
		hashtags: ['aral-sea', 'central-asia', 'water'],
	},
	UVuYQXHjTOlvpNqBe0MQA: {
		topics: ['environment', 'climate', 'history'],
		regions: ['KZ', 'UZ'],
		hashtags: ['aral-sea', 'central-asia', 'water'],
	},
	K6f9j1NfCxmWYf5US_1uF: {
		topics: ['climate', 'environment'],
		hashtags: ['wildfires', 'europe', 'heatwave'],
	},
	KfDG1d0qHgxmPyhsXUTqe: {
		topics: ['climate', 'environment'],
		hashtags: ['wildfires', 'europe', 'heatwave'],
	},
	'99PbTE0S55N1hmQRPOyOW': {
		topics: ['climate', 'environment', 'nature'],
		regions: ['NP', 'CN'],
		hashtags: ['nepal', 'himalayas', 'floods', 'glof'],
	},
	'1JoozHHyi8i2Td95zNRr0': {
		topics: ['climate', 'environment', 'nature'],
		regions: ['NP', 'CN'],
		hashtags: ['nepal', 'himalayas', 'floods', 'glof'],
	},
	'VtBWCD7K9umbry-vilxhU': {
		topics: ['nature', 'environment', 'economy'],
		regions: ['UA', 'RU', 'US', 'AR'],
		hashtags: ['chernozem', 'soils', 'agriculture'],
	},
	'5Sx9geHSIyKWXekz0KS0T': {
		topics: ['nature', 'environment', 'economy'],
		regions: ['UA', 'RU', 'US', 'AR'],
		hashtags: ['chernozem', 'soils', 'agriculture'],
	},
	_7shs6Zpaaw6Gye_D0Wyj: {
		topics: ['nature', 'maritime', 'environment'],
		hashtags: ['sharks', 'marine-life', 'oceans'],
	},
	'5UHkHKj-93FYHMEXCHeqW': {
		topics: ['nature', 'maritime', 'environment'],
		hashtags: ['sharks', 'marine-life', 'oceans'],
	},
	PGu3MNf91JcEplAAd4ESp: {
		topics: ['nature', 'environment'],
		regions: ['IS', 'ES', 'GL'],
		hashtags: ['eclipse', 'astronomy', 'arctic', 'europe'],
	},
	'TK5ZcY-7CxFEuRunVO6qw': {
		topics: ['nature', 'environment'],
		regions: ['IS', 'ES', 'GL'],
		hashtags: ['eclipse', 'astronomy', 'arctic', 'europe'],
	},
	loBRczgwIDRwvHfq56UFv: {
		topics: ['nature', 'environment'],
		regions: ['IS', 'ES', 'GL'],
		hashtags: ['eclipse', 'astronomy', 'arctic', 'europe'],
	},
	E7ovP83sJJcJzJftVs3bg: {
		topics: ['economy', 'urban'],
		regions: ['US'],
		hashtags: ['migration', 'demographics', 'united-states'],
	},
	// Atlases (37518)
	ICmqn1wrXSTu4xo3sjMJl: {
		topics: ['nature', 'transit'],
		regions: ['AT', 'GB', 'NZ'],
		hashtags: ['hiking', 'trails', 'outdoors'],
	},
	'sea-cables': {
		topics: ['infrastructure', 'maritime'],
		hashtags: ['submarine-cables', 'internet-infrastructure', 'telecommunications', 'global'],
	},
}

function resolveRule(dTag: string, title: string): TaxonomyRule | null {
	const exact = EXACT_RULES[dTag]
	if (exact) return exact
	if (title.startsWith('I, Speaker ·')) {
		return {
			topics: ['economy', 'infrastructure', 'maritime'],
			hashtags: ['supply-chains', 'electronics', 'manufacturing'],
		}
	}
	if (title.startsWith('Holy Roman Empire ·') || title.startsWith('Staufer World ·')) {
		return {
			topics: ['history', 'geopolitics'],
			regions: ['DE', 'IT', 'AT'],
			hashtags: ['holy-roman-empire', 'medieval', 'staufer', 'europe'],
		}
	}
	if (title.startsWith('Vienna ·')) {
		return {
			topics: ['nature', 'urban'],
			regions: ['AT'],
			hashtags: ['vienna', 'hiking', 'stadtwanderweg', 'trails'],
		}
	}
	if (title.startsWith('Britain ·')) {
		return {
			topics: ['nature', 'culture'],
			regions: ['GB'],
			hashtags: ['britain', 'hiking', 'national-trails', 'trails'],
		}
	}
	if (title.startsWith('New Zealand ·')) {
		return {
			topics: ['nature', 'environment'],
			regions: ['NZ'],
			hashtags: ['new-zealand', 'hiking', 'great-walks', 'trails'],
		}
	}
	if (dTag === 'cable-landing-points' || dTag.startsWith('cables-')) {
		return {
			topics: ['infrastructure', 'maritime'],
			hashtags: ['submarine-cables', 'internet-infrastructure'],
		}
	}
	return null
}

function loadPrivateKeyBytes(): Uint8Array {
	for (const path of ['.env.production', '.env']) {
		if (!existsSync(path)) continue
		const text = readFileSync(path, 'utf8')
		const match = text.match(/^APP_PRIVATE_KEY=(.+)$/m)
		if (!match?.[1]) continue
		const raw = match[1].trim().replace(/^["']|["']$/g, '')
		if (raw.startsWith('nsec1')) {
			const decoded = nip19.decode(raw)
			if (decoded.type === 'nsec') return decoded.data
		}
		if (/^[0-9a-f]{64}$/i.test(raw)) {
			return Uint8Array.from(Buffer.from(raw, 'hex'))
		}
	}
	throw new Error('APP_PRIVATE_KEY not found in .env.production or .env')
}

interface RawEvent {
	id: string
	pubkey: string
	created_at: number
	kind: number
	tags: string[][]
	content: string
	sig: string
}

async function fetchEvents(relayUrl: string, pubkey: string, kinds: number[]): Promise<RawEvent[]> {
	const byCoord = new Map<string, RawEvent>()
	for (const kind of kinds) {
		let until: number | undefined
		for (let page = 0; page < 20; page++) {
			const batch = await queryOnce(relayUrl, {
				kinds: [kind],
				authors: [pubkey],
				limit: 100,
				...(until !== undefined ? { until } : {}),
			})
			if (batch.length === 0) break
			let oldest = Number.POSITIVE_INFINITY
			let addedNew = 0
			for (const evt of batch) {
				if (evt.created_at < oldest) oldest = evt.created_at
				const d = evt.tags.find((t) => t[0] === 'd')?.[1] ?? evt.id
				const coord = `${evt.kind}:${evt.pubkey}:${d}`
				const prev = byCoord.get(coord)
				if (!prev || evt.created_at > prev.created_at) {
					byCoord.set(coord, evt)
					addedNew++
				}
			}
			if (batch.length < 100 || addedNew === 0 || !Number.isFinite(oldest)) break
			until = oldest - 1
		}
	}
	return [...byCoord.values()]
}

function queryOnce(relayUrl: string, filter: Record<string, unknown>): Promise<RawEvent[]> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(relayUrl)
		const subId = `backfill-${Math.random().toString(36).slice(2, 10)}`
		const events: RawEvent[] = []
		const timer = setTimeout(() => {
			try {
				ws.close()
			} catch {}
			reject(new Error(`Timeout fetching from ${relayUrl}`))
		}, 20_000)

		ws.onopen = () => {
			ws.send(JSON.stringify(['REQ', subId, filter]))
		}
		ws.onmessage = (msg) => {
			try {
				const frame = JSON.parse(String(msg.data)) as unknown[]
				if (frame[0] === 'EVENT' && frame[1] === subId && frame[2]) {
					events.push(frame[2] as RawEvent)
				} else if (frame[0] === 'EOSE' && frame[1] === subId) {
					clearTimeout(timer)
					ws.send(JSON.stringify(['CLOSE', subId]))
					ws.close()
					resolve(events)
				}
			} catch {}
		}
		ws.onerror = (err) => {
			clearTimeout(timer)
			reject(err)
		}
	})
}

async function publishOne(
	ws: WebSocket,
	relayUrl: string,
	sk: Uint8Array,
	evt: VerifiedEvent,
	timeoutMs = 15_000,
): Promise<void> {
	return new Promise<void>((resolve, reject) => {
		let settled = false
		let authed = false
		const cleanup = () => {
			ws.removeEventListener('message', onMessage)
			ws.removeEventListener('close', onClose)
			ws.removeEventListener('error', onError)
			clearTimeout(timer)
		}
		const finish = (err?: Error) => {
			if (settled) return
			settled = true
			cleanup()
			if (err) reject(err)
			else resolve()
		}
		const timer = setTimeout(() => finish(new Error(`Timeout waiting OK for ${evt.id}`)), timeoutMs)
		const onClose = () => finish(new Error(`WebSocket closed before OK for ${evt.id}`))
		const onError = () => finish(new Error(`WebSocket error before OK for ${evt.id}`))
		const onMessage = (msg: MessageEvent) => {
			try {
				const frame = JSON.parse(String(msg.data)) as unknown[]
				if (frame[0] === 'AUTH' && typeof frame[1] === 'string' && !authed) {
					authed = true
					const authEvt = finalizeEvent(
						{
							kind: 22242,
							created_at: Math.floor(Date.now() / 1000),
							tags: [
								['relay', relayUrl],
								['challenge', frame[1]],
							],
							content: '',
						},
						sk,
					)
					ws.send(JSON.stringify(['AUTH', authEvt]))
					return
				}
				if (frame[0] === 'NOTICE') {
					console.warn(`[NOTICE] ${String(frame[1] ?? '')}`)
					return
				}
				if (frame[0] === 'OK' && frame[1] === evt.id) {
					if (frame[2] === true) {
						finish()
					} else {
						const reason = String(frame[3] ?? '')
						if (reason.startsWith('auth-required') && authed) {
							ws.send(JSON.stringify(['EVENT', evt]))
							return
						}
						finish(new Error(`Relay rejected ${evt.id} (kind ${evt.kind}): ${reason}`))
					}
				}
			} catch {}
		}
		ws.addEventListener('message', onMessage)
		ws.addEventListener('close', onClose)
		ws.addEventListener('error', onError)
		ws.send(JSON.stringify(['EVENT', evt]))
	})
}

async function openSocket(relayUrl: string, sk: Uint8Array): Promise<WebSocket> {
	return new Promise<WebSocket>((resolve, reject) => {
		const ws = new WebSocket(relayUrl)
		const timer = setTimeout(() => {
			try {
				ws.close()
			} catch {}
			reject(new Error(`Connect timeout to ${relayUrl}`))
		}, 15_000)
		ws.addEventListener('message', (msg) => {
			try {
				const frame = JSON.parse(String(msg.data)) as unknown[]
				if (frame[0] === 'AUTH' && typeof frame[1] === 'string') {
					const authEvt = finalizeEvent(
						{
							kind: 22242,
							created_at: Math.floor(Date.now() / 1000),
							tags: [
								['relay', relayUrl],
								['challenge', frame[1]],
							],
							content: '',
						},
						sk,
					)
					ws.send(JSON.stringify(['AUTH', authEvt]))
				}
			} catch {}
		})
		ws.addEventListener('open', () => {
			clearTimeout(timer)
			resolve(ws)
		})
		ws.addEventListener('error', (err) => {
			clearTimeout(timer)
			reject(err)
		})
	})
}

async function publishBatch(
	relayUrl: string,
	sk: Uint8Array,
	signedEvents: VerifiedEvent[],
): Promise<void> {
	let ws = await openSocket(relayUrl, sk)
	let published = 0
	const failures: string[] = []
	try {
		for (const evt of signedEvents) {
			if (ws.readyState !== WebSocket.OPEN) {
				ws = await openSocket(relayUrl, sk)
			}
			try {
				await publishOne(ws, relayUrl, sk, evt)
				published++
			} catch (err) {
				// Retry once on a fresh socket in case of idle/burst close.
				try {
					ws.close()
				} catch {}
				ws = await openSocket(relayUrl, sk)
				try {
					await publishOne(ws, relayUrl, sk, evt)
					published++
				} catch (retryErr) {
					const dTag = evt.tags.find((t) => t[0] === 'd')?.[1] ?? evt.id
					const msg = retryErr instanceof Error ? retryErr.message : String(retryErr)
					console.error(`  [FAIL] ${evt.kind}:${dTag} -> ${msg}`)
					failures.push(`${evt.kind}:${dTag}: ${msg}`)
				}
			}
			if (published % 10 === 0 || published === signedEvents.length) {
				console.log(`Published ${published}/${signedEvents.length} events`)
			}
		}
	} finally {
		try {
			ws.close()
		} catch {}
	}
	if (failures.length > 0) {
		throw new Error(`${failures.length} event(s) failed to publish:\n${failures.join('\n')}`)
	}
}

function getTitle(evt: RawEvent): string {
	try {
		const parsed = JSON.parse(evt.content) as { title?: string; name?: string }
		return (parsed.title || parsed.name || '').trim()
	} catch {
		return ''
	}
}

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false
	const setA = new Set(a)
	return b.every((item) => setA.has(item))
}

async function main() {
	const args = process.argv.slice(2)
	const apply = args.includes('--apply')
	const relayFlagIdx = args.indexOf('--relay')
	const relayUrl =
		relayFlagIdx >= 0 && args[relayFlagIdx + 1]
			? args[relayFlagIdx + 1]!
			: 'wss://relay.earthly.city'

	const sk = loadPrivateKeyBytes()
	const pubkey = getPublicKey(sk)
	console.log(`Author pubkey: ${pubkey} | Relay: ${relayUrl} | Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`)

	const events = await fetchEvents(relayUrl, pubkey, [37520, 37518, 37515])
	events.sort((a, b) => a.kind - b.kind || getTitle(a).localeCompare(getTitle(b)))
	console.log(`Fetched ${events.length} unique addressable Earthly events.`)

	const unmatched: string[] = []
	const toPublish: VerifiedEvent[] = []
	let alreadyUpToDate = 0
	const nowSec = Math.floor(Date.now() / 1000)

	for (const evt of events) {
		const dTag = evt.tags.find((t) => t[0] === 'd')?.[1] ?? ''
		const title = getTitle(evt)
		const rule = resolveRule(dTag, title)
		if (!rule) {
			unmatched.push(`${evt.kind}\t${dTag}\t${title}`)
			continue
		}

		const currentTax = extractTaxonomy(evt as never)
		const mergedTopics = [...new Set([...currentTax.topics, ...rule.topics])]
		const mergedRegions = [...new Set([...currentTax.regions, ...(rule.regions ?? [])])]
		const mergedHashtags = [
			...new Set(
				[...currentTax.hashtags, ...rule.hashtags]
					.map((t) => normalizeHashtag(t))
					.filter((t): t is string => Boolean(t)),
			),
		]

		// Strip any existing t tags that would collide with newly promoted controlled labels,
		// then write topics -> regions -> hashtags so TAX-01 is always satisfied cleanly.
		let nextTags = evt.tags.filter((t) => t[0] !== 't')
		nextTags = setTopics(nextTags, mergedTopics)
		nextTags = setRegions(nextTags, mergedRegions)
		nextTags = setHashtags(nextTags, mergedHashtags)

		const nextTax = extractTaxonomy({ ...evt, tags: nextTags } as never)
		if (
			sameStringSet(currentTax.topics, nextTax.topics) &&
			sameStringSet(currentTax.regions, nextTax.regions) &&
			sameStringSet(currentTax.hashtags, nextTax.hashtags)
		) {
			alreadyUpToDate++
			continue
		}

		const template: EventTemplate = {
			kind: evt.kind,
			created_at: Math.max(nowSec, evt.created_at + 1),
			tags: nextTags,
			content: evt.content,
		}
		const signed = finalizeEvent(template, sk)
		toPublish.push(signed)

		if (!apply) {
			console.log(
				`[DRY-RUN] ${evt.kind} ${dTag} "${title.slice(0, 52)}" -> topics:[${nextTax.topics.join(',')}] regions:[${nextTax.regions.join(',')}] #t:[${nextTax.hashtags.join(',')}]`,
			)
		}
	}

	console.log(
		`\nSummary: total=${events.length}, toUpdate=${toPublish.length}, alreadyUpToDate=${alreadyUpToDate}, unmatched=${unmatched.length}`,
	)
	if (unmatched.length > 0) {
		console.error('UNMATCHED EVENTS:')
		for (const line of unmatched) console.error('  ', line)
		process.exit(1)
	}

	if (!apply) {
		console.log('Dry-run complete. Re-run with --apply to publish.')
		return
	}

	await publishBatch(relayUrl, sk, toPublish)
	console.log(`Successfully updated ${toPublish.length} events on ${relayUrl}.`)
}

main().catch((err) => {
	console.error(err)
	process.exit(1)
})
