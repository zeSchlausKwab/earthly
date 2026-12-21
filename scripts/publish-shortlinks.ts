#!/usr/bin/env bun
/**
 * Publish Earthly's operator-signed Shortlink Registry event (kind 37527, d="earthly:shortlinks").
 *
 * Mirrors `scripts/publish-nip89.ts`:
 * - Defaults to `--dry-run` (signs and validates locally without broadcasting).
 * - Pass `--publish` to broadcast to wss://relay.earthly.city (or `--relays=...`).
 *
 * Usage:
 *   bun scripts/publish-shortlinks.ts                 # dry-run
 *   bun scripts/publish-shortlinks.ts --publish       # publish to default relay
 *   bun scripts/publish-shortlinks.ts --publish --relays=wss://relay.earthly.city
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hexToBytes } from '@noble/hashes/utils.js'
import { decode, npubEncode } from 'nostr-tools/nip19'
import {
	finalizeEvent,
	getPublicKey,
	verifyEvent,
	type EventTemplate,
	type NostrEvent,
} from 'nostr-tools/pure'
import { SHORTLINK_REGISTRY_KIND } from '../src/lib/nostr/kinds'
import {
	normalizeShortlinkSlug,
	parseShortlinkRegistryEvent,
	SHORTLINK_REGISTRY_DTAG,
	type ShortlinkRegistryEntry,
} from '../src/lib/shortlinks'

interface ShortlinksConfigFile {
	relay?: string
	entries: ShortlinkRegistryEntry[]
}

const DEFAULT_CONFIG_PATH = join(process.cwd(), 'config', 'shortlinks.json')
const DEFAULT_RELAYS = ['wss://relay.earthly.city']

function readKeyFromEnvFile(filePath: string): string | undefined {
	if (!existsSync(filePath)) return undefined
	const text = readFileSync(filePath, 'utf8')
	for (const line of text.split(/\r?\n/)) {
		const match = /^APP_PRIVATE_KEY=(.+)$/.exec(line.trim())
		if (match?.[1]) {
			return match[1].trim().replace(/^["']|["']$/g, '')
		}
	}
	return undefined
}

function loadSecretKey(): Uint8Array {
	const raw =
		process.env.APP_PRIVATE_KEY?.trim() ||
		readKeyFromEnvFile(join(process.cwd(), '.env.production')) ||
		readKeyFromEnvFile(join(process.cwd(), '.env'))
	if (!raw) {
		throw new Error('APP_PRIVATE_KEY not found in environment, .env.production, or .env')
	}
	if (raw.startsWith('nsec1')) {
		const decoded = decode(raw)
		if (decoded.type !== 'nsec') throw new Error('Invalid nsec in APP_PRIVATE_KEY')
		return decoded.data
	}
	if (!/^[0-9a-f]{64}$/i.test(raw)) {
		throw new Error('APP_PRIVATE_KEY must be a 64-char hex key or nsec1...')
	}
	return hexToBytes(raw)
}

export function buildShortlinkRegistryTemplate(
	entries: readonly ShortlinkRegistryEntry[],
	defaultRelay = 'wss://relay.earthly.city',
	createdAt = Math.floor(Date.now() / 1000),
): EventTemplate {
	const tags: string[][] = [
		['d', SHORTLINK_REGISTRY_DTAG],
		['alt', 'Earthly curated shortlink alias registry'],
	]
	const seenSlugs = new Set<string>()
	for (const entry of entries) {
		const slug = normalizeShortlinkSlug(entry.slug)
		if (!slug || seenSlugs.has(slug)) continue
		seenSlugs.add(slug)
		tags.push(['a', entry.address.trim(), entry.relay?.trim() || defaultRelay, slug])
	}
	return {
		kind: SHORTLINK_REGISTRY_KIND,
		created_at: createdAt,
		tags,
		content: JSON.stringify({
			modelVersion: 'earthly/2',
			description: 'Earthly curated vanity shortlink aliases (/s/<slug>)',
		}),
	}
}

function publishToRelay(
	relay: string,
	event: NostrEvent,
	timeoutMs = 7000,
): Promise<{ relay: string; ok: boolean; message: string }> {
	return new Promise((resolve) => {
		let settled = false
		const finish = (ok: boolean, message: string) => {
			if (settled) return
			settled = true
			clearTimeout(timer)
			try {
				ws.close()
			} catch {}
			resolve({ relay, ok, message })
		}
		const ws = new WebSocket(relay)
		const timer = setTimeout(() => finish(false, 'timeout'), timeoutMs)
		ws.onopen = () => ws.send(JSON.stringify(['EVENT', event]))
		ws.onmessage = (ev) => {
			try {
				const msg = JSON.parse(String(ev.data)) as unknown[]
				if (msg[0] === 'OK' && msg[1] === event.id) {
					finish(Boolean(msg[2]), String(msg[3] ?? ''))
				}
			} catch {}
		}
		ws.onerror = () => finish(false, 'socket error')
		ws.onclose = () => finish(false, 'closed before OK')
	})
}

if (import.meta.main) {
	const args = process.argv.slice(2)
	const shouldPublish = args.includes('--publish')
	const configArg = args.find((arg) => arg.startsWith('--config='))?.slice('--config='.length)
	const relaysArg = args.find((arg) => arg.startsWith('--relays='))?.slice('--relays='.length)

	const configPath = configArg ?? DEFAULT_CONFIG_PATH
	const config = JSON.parse(readFileSync(configPath, 'utf8')) as ShortlinksConfigFile
	const relays = relaysArg
		? relaysArg
				.split(',')
				.map((r) => r.trim())
				.filter(Boolean)
		: [config.relay || DEFAULT_RELAYS[0]!]

	const secretKey = loadSecretKey()
	const pubkey = getPublicKey(secretKey)
	const template = buildShortlinkRegistryTemplate(config.entries, relays[0])
	const signed = finalizeEvent(template, secretKey)

	if (!verifyEvent(signed)) {
		throw new Error('Signed shortlink registry event failed verifyEvent()')
	}
	const parsed = parseShortlinkRegistryEvent(signed, [pubkey])
	if (!parsed || parsed.entries.length !== config.entries.length) {
		throw new Error(
			`Registry validation mismatch: expected ${config.entries.length} entries, parsed ${parsed?.entries.length ?? 0}`,
		)
	}

	console.log(`Signer pubkey: ${pubkey} (${npubEncode(pubkey)})`)
	console.log(`Kind: ${signed.kind}, d-tag: ${SHORTLINK_REGISTRY_DTAG}, entries: ${parsed.entries.length}`)
	for (const entry of parsed.entries) {
		console.log(`  /s/${entry.slug} -> ${entry.address}`)
	}

	if (!shouldPublish) {
		console.log('\nDry-run complete (no events broadcast). Pass --publish to broadcast.')
		process.exit(0)
	}

	console.log(`\nPublishing to ${relays.join(', ')}...`)
	const outcomes = await Promise.all(relays.map((relay) => publishToRelay(relay, signed)))
	let okCount = 0
	for (const outcome of outcomes) {
		console.log(`  [${outcome.ok ? 'OK' : 'FAIL'}] ${outcome.relay} ${outcome.message}`)
		if (outcome.ok) okCount += 1
	}
	if (okCount === 0) process.exit(1)
}
