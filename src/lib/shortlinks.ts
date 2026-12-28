import { sha256 } from '@noble/hashes/sha2.js'
import { nip19 } from 'nostr-tools'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	SHORTLINK_REGISTRY_KIND,
	TEMPORAL_SIGHTING_KIND,
	TIME_MAP_KIND,
} from './nostr/kinds'
import type { SeoCatalogItem } from './seo/catalog'

export const SHORTLINK_REGISTRY_DTAG = 'earthly:shortlinks'

const BASE36_MOD = 36n ** 6n // 2,176,782,336 buckets
const SHORT_ID_PATTERN = /^[0-9a-z]{6}$/u
const VANITY_SLUG_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/u
const SUPPORTED_SHORTLINK_KINDS = new Set<number>([
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
	TIME_MAP_KIND,
])

export interface ShortlinkRegistryEntry {
	readonly slug: string
	readonly address: string
	readonly relay?: string
}

export interface ParsedShortlinkRegistry {
	readonly pubkey: string
	readonly createdAt: number
	readonly entries: readonly ShortlinkRegistryEntry[]
	readonly bySlug: Readonly<Record<string, string>>
	readonly primarySlugByAddress: Readonly<Record<string, string>>
}

export interface ShortlinkEventLike {
	readonly kind: number
	readonly pubkey: string
	readonly created_at: number
	readonly tags: readonly (readonly string[])[]
}

/**
 * Bootstrap fallback for active campaign shortlinks until the operator-signed
 * kind-37527 `earthly:shortlinks` event is published on the relay. Verified
 * relay entries always take precedence over this fallback map.
 */
export const BOOTSTRAP_CURATED_SHORTLINKS: Readonly<Record<string, string>> = Object.freeze({
	bushby:
		'37520:6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4:Rxh75MBkWbfcxh7HJL2ug',
	'karl-bushby':
		'37520:6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4:Rxh75MBkWbfcxh7HJL2ug',
	exclaves:
		'37520:6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4:NYfLggYfQmXDp9APwRFrU',
	borders:
		'37520:6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4:NYfLggYfQmXDp9APwRFrU',
	bri: '37520:6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4:DN8FNjmBPdGE7FsBXN2In',
	'belt-and-road':
		'37520:6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4:DN8FNjmBPdGE7FsBXN2In',
})

export const BOOTSTRAP_PRIMARY_SLUG_BY_ADDRESS: Readonly<Record<string, string>> = Object.freeze(
	Object.entries(BOOTSTRAP_CURATED_SHORTLINKS).reduce<Record<string, string>>(
		(acc, [slug, address]) => {
			if (!(address in acc)) acc[address] = slug
			return acc
		},
		{},
	),
)

export function normalizeShortlinkSlug(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/^\/+|\/+$/gu, '')
}

export function slugifyShortlinkTitle(title: string, maxLength = 48): string {
	const raw = title
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/gu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, '-')
		.replace(/^-+|-+$/gu, '')
	if (raw.length <= maxLength) return raw
	const sliced = raw.slice(0, maxLength)
	const lastDash = sliced.lastIndexOf('-')
	return (lastDash >= 16 ? sliced.slice(0, lastDash) : sliced).replace(/-+$/gu, '')
}

export function readEventSlugTag(tags?: readonly (readonly string[])[]): string | undefined {
	if (!tags) return undefined
	const raw = tags.find((tag) => tag[0] === 'slug')?.[1]
	if (!raw) return undefined
	const normalized = slugifyShortlinkTitle(raw, 64)
	return normalized || undefined
}

/**
 * Deterministic 6-char lowercase base36 ID derived from a Nostr addressable
 * coordinate (`<kind>:<pubkey>:<dTag>`). Works identically on server and browser.
 */
export function computeShortId(address: string): string {
	const digest = sha256(new TextEncoder().encode(address))
	// Read first 48 bits as unsigned BigInt and reduce mod 36^6.
	let acc = 0n
	for (let i = 0; i < 6; i += 1) {
		acc = (acc << 8n) | BigInt(digest[i] ?? 0)
	}
	return (acc % BASE36_MOD).toString(36).padStart(6, '0')
}

/**
 * Extract the trailing 6-char deterministic short ID from `<slug>-<id6>`.
 * Requires a `-` separator so 6-letter vanity words (e.g. `bushby`) are never
 * confused with hash IDs.
 */
export function extractShortIdFromSlug(rawSlug: string): string | null {
	const slug = normalizeShortlinkSlug(rawSlug)
	const lastDash = slug.lastIndexOf('-')
	if (lastDash <= 0) return null
	const candidate = slug.slice(lastDash + 1)
	return SHORT_ID_PATTERN.test(candidate) ? candidate : null
}

export function parseAddressCoordinate(
	address: string,
): { readonly kind: number; readonly pubkey: string; readonly dTag: string } | null {
	const firstColon = address.indexOf(':')
	const secondColon = firstColon >= 0 ? address.indexOf(':', firstColon + 1) : -1
	if (firstColon <= 0 || secondColon <= firstColon + 1) return null
	const kind = Number.parseInt(address.slice(0, firstColon), 10)
	const pubkey = address.slice(firstColon + 1, secondColon).toLowerCase()
	const dTag = address.slice(secondColon + 1)
	if (!Number.isFinite(kind) || !/^[0-9a-f]{64}$/u.test(pubkey) || !dTag) return null
	return { kind, pubkey, dTag }
}

export function canonicalPathForCoordinate(address: string): string | null {
	const parsed = parseAddressCoordinate(address)
	if (!parsed) return null
	let segment: string | null = null
	switch (parsed.kind) {
		case ARTICLE_KIND:
			segment = 'read'
			break
		case GEO_EVENT_KIND:
			segment = 'map'
			break
		case MAP_CONTEXT_KIND:
			segment = 'atlas'
			break
		case TEMPORAL_SIGHTING_KIND:
			segment = 'sighting'
			break
		case TIME_MAP_KIND:
			segment = 'timemap'
			break
		case LIVE_BEACON_KIND:
			segment = 'live'
			break
		default:
			return null
	}
	try {
		const naddr = nip19.naddrEncode({
			kind: parsed.kind,
			pubkey: parsed.pubkey,
			identifier: parsed.dTag,
		})
		return `/${segment}/${naddr}`
	} catch {
		return null
	}
}

function defaultSlugPrefixForKind(kind: number): string {
	switch (kind) {
		case ARTICLE_KIND:
			return 'story'
		case GEO_EVENT_KIND:
			return 'map'
		case MAP_CONTEXT_KIND:
			return 'atlas'
		case TEMPORAL_SIGHTING_KIND:
			return 'sighting'
		case TIME_MAP_KIND:
			return 'timemap'
		default:
			return 'item'
	}
}

/**
 * Build the public share path for an addressable entity.
 * - Stories, Maps, Atlases, Sightings -> curated `/s/<vanity>` if present, else `/s/<slug>-<id6>`
 * - Live Beacons -> canonical `/live/<naddr>` (ephemeral / link-only)
 */
export function buildEntityShortlinkPath(params: {
	readonly kind: number
	readonly pubkey: string
	readonly dTag: string
	readonly title?: string
	readonly slugTag?: string
	readonly curatedSlugByAddress?: Readonly<Record<string, string>>
}): string | null {
	const pubkey = params.pubkey.toLowerCase()
	const dTag = params.dTag.trim()
	if (!/^[0-9a-f]{64}$/u.test(pubkey) || !dTag) return null
	const address = `${params.kind}:${pubkey}:${dTag}`

	if (params.kind === LIVE_BEACON_KIND) {
		return canonicalPathForCoordinate(address)
	}
	if (!SUPPORTED_SHORTLINK_KINDS.has(params.kind)) {
		return null
	}

	const curatedSlug = params.curatedSlugByAddress?.[address]
	if (curatedSlug && VANITY_SLUG_PATTERN.test(curatedSlug)) {
		return `/s/${curatedSlug}`
	}

	const prefix =
		(params.slugTag ? slugifyShortlinkTitle(params.slugTag, 48) : '') ||
		(params.title ? slugifyShortlinkTitle(params.title, 48) : '') ||
		defaultSlugPrefixForKind(params.kind)
	const id6 = computeShortId(address)
	return `/s/${prefix}-${id6}`
}

/**
 * Parse an operator-signed kind-37527 (`d="earthly:shortlinks"`) curation event.
 * Caller is responsible for verifying the Nostr signature (`verifyEvent`) when
 * reading from untrusted relays.
 */
export function parseShortlinkRegistryEvent(
	event: ShortlinkEventLike,
	allowedAdminPubkeys?: readonly string[],
): ParsedShortlinkRegistry | null {
	if (event.kind !== SHORTLINK_REGISTRY_KIND) return null
	const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]?.trim()
	if (dTag !== SHORTLINK_REGISTRY_DTAG) return null

	const pubkey = event.pubkey.toLowerCase()
	if (allowedAdminPubkeys && allowedAdminPubkeys.length > 0) {
		const allowed = new Set(allowedAdminPubkeys.map((key) => key.toLowerCase()))
		if (!allowed.has(pubkey)) return null
	}

	const entries: ShortlinkRegistryEntry[] = []
	const bySlug: Record<string, string> = {}
	const primarySlugByAddress: Record<string, string> = {}

	for (const tag of event.tags) {
		if (tag[0] !== 'a') continue
		const address = tag[1]?.trim() ?? ''
		const relay = tag[2]?.trim() || undefined
		const slug = normalizeShortlinkSlug(tag[3] ?? '')
		if (!address || !slug || !VANITY_SLUG_PATTERN.test(slug)) continue
		const parsedCoord = parseAddressCoordinate(address)
		if (!parsedCoord || !SUPPORTED_SHORTLINK_KINDS.has(parsedCoord.kind)) continue
		if (slug in bySlug) continue
		const canonicalAddr = `${parsedCoord.kind}:${parsedCoord.pubkey}:${parsedCoord.dTag}`
		bySlug[slug] = canonicalAddr
		if (!(canonicalAddr in primarySlugByAddress)) {
			primarySlugByAddress[canonicalAddr] = slug
		}
		entries.push({ slug, address: canonicalAddr, ...(relay ? { relay } : {}) })
	}

	return {
		pubkey,
		createdAt: event.created_at,
		entries,
		bySlug,
		primarySlugByAddress,
	}
}

export interface ResolveShortlinkOptions {
	/** Verified `slug -> address` map from operator-signed kind-37527 registry. */
	readonly registryBySlug?: Readonly<Record<string, string>>
	/** Public SEO catalog items (Stories, Maps, Atlases, Sightings). */
	readonly catalogItems?: readonly Pick<SeoCatalogItem, 'address' | 'path' | 'shortId'>[]
	/** Include bootstrap curated aliases when no relay registry overrides them. Default: true. */
	readonly includeBootstrap?: boolean
}

export function resolveShortlinkTarget(
	rawSlug: string,
	options: ResolveShortlinkOptions = {},
): string | null {
	const slug = normalizeShortlinkSlug(rawSlug)
	if (!slug || slug.length > 128) return null

	// 1. Operator-signed kind-37527 registry (authoritative for bare vanity slugs)
	const registryAddress = options.registryBySlug?.[slug]
	if (registryAddress) {
		return canonicalPathForCoordinate(registryAddress)
	}

	// 2. Bootstrap curated aliases (fallback until kind-37527 is published)
	if (options.includeBootstrap !== false) {
		const bootstrapAddress = BOOTSTRAP_CURATED_SHORTLINKS[slug]
		if (bootstrapAddress) {
			return canonicalPathForCoordinate(bootstrapAddress)
		}
	}

	// 3. Open deterministic `<slug>-<id6>` resolution across all public indexed entities
	const shortId = extractShortIdFromSlug(slug)
	if (!shortId || !options.catalogItems || options.catalogItems.length === 0) {
		return null
	}

	const match = options.catalogItems.find(
		(item) => (item.shortId ?? computeShortId(item.address)) === shortId,
	)
	if (!match) return null
	return match.path || canonicalPathForCoordinate(match.address)
}

export function buildShortlinkRedirectLocation(targetPath: string, requestUrl: URL): string {
	const target = new URL(targetPath, requestUrl.origin)
	requestUrl.searchParams.forEach((value, key) => {
		if (!target.searchParams.has(key)) target.searchParams.set(key, value)
	})
	return `${target.pathname}${target.search}${target.hash}`
}
