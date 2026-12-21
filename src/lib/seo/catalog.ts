import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Database } from 'bun:sqlite'
import { nip19 } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	MAP_CONTEXT_KIND,
	SHORTLINK_REGISTRY_KIND,
	TEMPORAL_SIGHTING_KIND,
} from '../nostr/kinds'
import { isOGEventExpired, readOGExpirationSeconds } from '../og/fetchEvent'
import type { RelayFetchEvent } from '../og/relayFetch'
import {
	computeShortId,
	parseShortlinkRegistryEvent,
	readEventSlugTag,
	SHORTLINK_REGISTRY_DTAG,
} from '../shortlinks'

export type SeoEntityType = 'story' | 'map' | 'atlas' | 'sighting'

export interface SeoCatalogItem {
	type: SeoEntityType
	kind: number
	eventId: string
	pubkey: string
	dTag: string
	address: string
	naddr: string
	path: string
	shortId?: string
	slug?: string
	title: string
	description: string
	createdAt: number
	publishedAt?: number
	expiresAt?: number
	featureCount?: number
	tags?: string[]
	image?: string
	referencedAddresses?: string[]
}

export interface SeoAuthorProfile {
	pubkey: string
	npub: string
	name: string
	about?: string
	picture?: string
	nip05?: string
	website?: string
	updatedAt: number
}

export interface SeoCatalogSnapshot {
	fetchedAt: number
	items: SeoCatalogItem[]
	profiles: Record<string, SeoAuthorProfile>
	/** Verified `slug -> address` map from operator-signed kind-37527 shortlink registry. */
	shortlinks?: Record<string, string>
}

export interface SeoCatalogOptions {
	waitForFreshMs?: number
	featuredPubkeys?: readonly string[]
	/** Trusted admin pubkeys allowed to sign kind-37527 shortlink registry events. */
	shortlinkAdminPubkeys?: readonly string[]
	/** On-miss refresh: bypasses the 5-minute TTL if cached snapshot is older than 5 seconds. */
	forceRefresh?: boolean
}

const CATALOG_KINDS = [GEO_EVENT_KIND, MAP_CONTEXT_KIND, ARTICLE_KIND, TEMPORAL_SIGHTING_KIND]
const PROFILE_KIND = 0
const SEO_CATALOG_DB_PATH = join(process.cwd(), 'data', 'seo-catalog.sqlite')
const SNAPSHOT_KEY = 'v2:public-catalog'
const FRESH_TTL_MS = 5 * 60 * 1000
const ON_MISS_REFRESH_MIN_AGE_MS = 5 * 1000
const STALE_WHILE_REVALIDATE_MS = 24 * 60 * 60 * 1000
const PLACEHOLDER_MAP_TITLE = /^(?:untitled map|field map|new map|map|field-\d+)$/iu
const FIELD_DTAG_PATTERN = /^field-\d+$/iu

const CACHE_TIMEOUT = Symbol('seo-catalog-timeout')

let memorySnapshot: SeoCatalogSnapshot | null = null
let inflightRefresh: Promise<SeoCatalogSnapshot | null> | null = null
let catalogDb: Database | null | undefined

function getCatalogDb(): Database | null {
	if (catalogDb !== undefined) return catalogDb
	try {
		mkdirSync(join(process.cwd(), 'data'), { recursive: true })
		const db = new Database(SEO_CATALOG_DB_PATH, { create: true })
		db.exec(`
			PRAGMA journal_mode = WAL;
			CREATE TABLE IF NOT EXISTS seo_catalog (
				snapshot_key TEXT PRIMARY KEY,
				payload_json TEXT NOT NULL,
				fetched_at INTEGER NOT NULL
			);
		`)
		catalogDb = db
		return db
	} catch (error) {
		console.error('[SEO catalog] Failed to initialize SQLite store:', error)
		catalogDb = null
		return null
	}
}

function loadPersistedSnapshot(): SeoCatalogSnapshot | null {
	if (memorySnapshot) return memorySnapshot
	const db = getCatalogDb()
	if (!db) return null
	try {
		const row = db
			.query('SELECT payload_json FROM seo_catalog WHERE snapshot_key = ?')
			.get(SNAPSHOT_KEY) as { payload_json: string } | null
		if (!row) return null
		const parsed = JSON.parse(row.payload_json) as SeoCatalogSnapshot
		if (!Array.isArray(parsed.items) || typeof parsed.fetchedAt !== 'number') return null
		memorySnapshot = parsed
		return parsed
	} catch {
		return null
	}
}

function persistSnapshot(snapshot: SeoCatalogSnapshot): void {
	memorySnapshot = snapshot
	const db = getCatalogDb()
	if (!db) return
	try {
		db.query(
			`INSERT INTO seo_catalog (snapshot_key, payload_json, fetched_at)
			 VALUES (?, ?, ?)
			 ON CONFLICT(snapshot_key) DO UPDATE SET
			   payload_json = excluded.payload_json,
			   fetched_at = excluded.fetched_at`,
		).run(SNAPSHOT_KEY, JSON.stringify(snapshot), snapshot.fetchedAt)
	} catch (error) {
		console.error('[SEO catalog] Failed to persist snapshot:', error)
	}
}

function extractTags(event: RelayFetchEvent): string[] {
	const tags: string[] = []
	for (const tag of event.tags) {
		if (tag[0] === 't' && typeof tag[1] === 'string' && tag[1].trim().length > 0) {
			tags.push(tag[1].trim())
		}
	}
	return Array.from(new Set(tags)).slice(0, 16)
}

function extractReferencedAddresses(event: RelayFetchEvent, contentRefs: unknown): string[] {
	const fromTags: string[] = []
	for (const tag of event.tags) {
		if (tag[0] === 'a' && typeof tag[1] === 'string') {
			fromTags.push(tag[1])
		}
	}
	const fromContent = Array.isArray(contentRefs)
		? contentRefs.filter((value): value is string => typeof value === 'string')
		: []
	return Array.from(new Set([...fromTags, ...fromContent]))
}

/**
 * Convert a verified Nostr event into an indexable SEO catalog entry, or return
 * null if the event is expired, unversioned, placeholder, or too thin for search.
 */
export function parseIndexableSeoEvent(
	event: RelayFetchEvent,
	nowSeconds = Math.floor(Date.now() / 1000),
): SeoCatalogItem | null {
	if (isOGEventExpired(event, nowSeconds)) return null
	const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]?.trim()
	if (!dTag) return null

	const expirationSeconds = readOGExpirationSeconds(event)
	const address = `${event.kind}:${event.pubkey}:${dTag}`
	const shortId = computeShortId(address)
	const slug = readEventSlugTag(event.tags)
	const naddr = nip19.naddrEncode({
		kind: event.kind,
		pubkey: event.pubkey,
		identifier: dTag,
	})
	const tags = extractTags(event)

	let parsed: Record<string, unknown> = {}
	try {
		const raw = JSON.parse(event.content)
		if (raw && typeof raw === 'object') parsed = raw as Record<string, unknown>
	} catch {
		return null
	}

	if (event.kind === ARTICLE_KIND) {
		if (parsed.modelVersion !== 'earthly/2') return null
		const title = (
			(typeof parsed.title === 'string' ? parsed.title : '') ||
			event.tags.find((t) => t[0] === 'title')?.[1] ||
			''
		).trim()
		const summary = (
			(typeof parsed.summary === 'string' ? parsed.summary : '') ||
			event.tags.find((t) => t[0] === 'summary')?.[1] ||
			''
		).trim()
		const body = typeof parsed.content === 'string' ? parsed.content.trim() : ''
		if (!title || (summary.length === 0 && body.length < 40)) return null
		const image =
			(typeof parsed.image === 'string' && parsed.image.trim()) ||
			event.tags.find((t) => t[0] === 'image')?.[1]?.trim() ||
			undefined
		const publishedAt =
			typeof parsed.publishedAt === 'number' && Number.isFinite(parsed.publishedAt)
				? parsed.publishedAt
				: undefined
		const referencedAddresses = extractReferencedAddresses(event, undefined)

		return {
			type: 'story',
			kind: ARTICLE_KIND,
			eventId: event.id,
			pubkey: event.pubkey,
			dTag,
			address,
			naddr,
			path: `/read/${naddr}`,
			shortId,
			...(slug ? { slug } : {}),
			title,
			description: summary || body.slice(0, 180),
			createdAt: event.created_at,
			...(publishedAt !== undefined ? { publishedAt } : {}),
			...(expirationSeconds !== null ? { expiresAt: expirationSeconds } : {}),
			...(tags.length > 0 ? { tags } : {}),
			...(image ? { image } : {}),
			...(referencedAddresses.length > 0 ? { referencedAddresses } : {}),
		}
	}

	if (event.kind === MAP_CONTEXT_KIND) {
		if (parsed.modelVersion !== 'earthly/2') return null
		const title = (typeof parsed.name === 'string' ? parsed.name : '').trim()
		const description = (typeof parsed.description === 'string' ? parsed.description : '').trim()
		if (!title) return null
		const image =
			typeof parsed.image === 'string' && parsed.image.trim() ? parsed.image.trim() : undefined
		const referencedAddresses = extractReferencedAddresses(event, parsed.references)

		return {
			type: 'atlas',
			kind: MAP_CONTEXT_KIND,
			eventId: event.id,
			pubkey: event.pubkey,
			dTag,
			address,
			naddr,
			path: `/atlas/${naddr}`,
			shortId,
			...(slug ? { slug } : {}),
			title,
			description: description || `Explore the ${title} atlas on Earthly.`,
			createdAt: event.created_at,
			...(expirationSeconds !== null ? { expiresAt: expirationSeconds } : {}),
			...(tags.length > 0 ? { tags } : {}),
			...(image ? { image } : {}),
			...(referencedAddresses.length > 0 ? { referencedAddresses } : {}),
		}
	}

	if (event.kind === GEO_EVENT_KIND) {
		const features = Array.isArray(parsed.features) ? parsed.features : []
		const featureCount = features.length
		const titleTag = event.tags.find((t) => t[0] === 'title')?.[1]
		const summaryTag = event.tags.find((t) => t[0] === 'summary' || t[0] === 'description')?.[1]
		const firstFeatureName =
			typeof (features[0] as { properties?: { name?: unknown } } | undefined)?.properties?.name ===
			'string'
				? (features[0] as { properties: { name: string } }).properties.name
				: ''
		const title = (
			titleTag ||
			(typeof parsed.name === 'string' ? parsed.name : '') ||
			firstFeatureName ||
			''
		).trim()
		const description = (
			summaryTag || (typeof parsed.description === 'string' ? parsed.description : '')
		).trim()

		if (!title || PLACEHOLDER_MAP_TITLE.test(title)) return null
		if (FIELD_DTAG_PATTERN.test(dTag) && description.length === 0) return null
		if (description.length === 0 && featureCount === 0) return null

		return {
			type: 'map',
			kind: GEO_EVENT_KIND,
			eventId: event.id,
			pubkey: event.pubkey,
			dTag,
			address,
			naddr,
			path: `/map/${naddr}`,
			shortId,
			...(slug ? { slug } : {}),
			title,
			description:
				description ||
				`Interactive GeoJSON map with ${featureCount} feature${featureCount === 1 ? '' : 's'} on Earthly.`,
			createdAt: event.created_at,
			...(expirationSeconds !== null ? { expiresAt: expirationSeconds } : {}),
			featureCount,
			...(tags.length > 0 ? { tags } : {}),
		}
	}

	if (event.kind === TEMPORAL_SIGHTING_KIND) {
		if (parsed.modelVersion !== 'earthly/2') return null
		const title = (
			(typeof parsed.title === 'string' ? parsed.title : '') ||
			event.tags.find((t) => t[0] === 'title')?.[1] ||
			''
		).trim()
		const description = (
			(typeof parsed.description === 'string' ? parsed.description : '') ||
			event.tags.find((t) => t[0] === 'description')?.[1] ||
			''
		).trim()
		if (!title || !description) return null

		return {
			type: 'sighting',
			kind: TEMPORAL_SIGHTING_KIND,
			eventId: event.id,
			pubkey: event.pubkey,
			dTag,
			address,
			naddr,
			path: `/sighting/${naddr}`,
			shortId,
			...(slug ? { slug } : {}),
			title,
			description,
			createdAt: event.created_at,
			...(expirationSeconds !== null ? { expiresAt: expirationSeconds } : {}),
			...(tags.length > 0 ? { tags } : {}),
		}
	}

	return null
}

/**
 * Deduplicate raw verified relay events by replaceable address and convert into
 * a sorted list of indexable SEO catalog entries.
 */
export function buildSeoCatalogItems(
	events: readonly RelayFetchEvent[],
	nowSeconds = Math.floor(Date.now() / 1000),
): SeoCatalogItem[] {
	const newestByAddress = new Map<string, RelayFetchEvent>()
	for (const event of events) {
		if (!CATALOG_KINDS.includes(event.kind)) continue
		const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]
		if (!dTag) continue
		const key = `${event.kind}:${event.pubkey}:${dTag}`
		const existing = newestByAddress.get(key)
		if (
			!existing ||
			event.created_at > existing.created_at ||
			(event.created_at === existing.created_at && event.id > existing.id)
		) {
			newestByAddress.set(key, event)
		}
	}

	const items: SeoCatalogItem[] = []
	for (const event of newestByAddress.values()) {
		const item = parseIndexableSeoEvent(event, nowSeconds)
		if (item) items.push(item)
	}

	return items.sort((a, b) => b.createdAt - a.createdAt || a.naddr.localeCompare(b.naddr))
}

export function parseAuthorProfile(event: RelayFetchEvent): SeoAuthorProfile | null {
	if (event.kind !== PROFILE_KIND) return null
	try {
		const content = JSON.parse(event.content) as Record<string, unknown>
		const displayName =
			typeof content.display_name === 'string' && content.display_name.trim()
				? content.display_name.trim()
				: typeof content.displayName === 'string' && content.displayName.trim()
					? content.displayName.trim()
					: ''
		const name =
			displayName ||
			(typeof content.name === 'string' && content.name.trim() ? content.name.trim() : '') ||
			`${nip19.npubEncode(event.pubkey).slice(0, 14)}…`
		const about =
			typeof content.about === 'string' && content.about.trim() ? content.about.trim() : undefined
		const picture =
			typeof content.picture === 'string' && content.picture.trim()
				? content.picture.trim()
				: undefined
		const nip05 =
			typeof content.nip05 === 'string' && content.nip05.trim() ? content.nip05.trim() : undefined
		const website =
			typeof content.website === 'string' && content.website.trim()
				? content.website.trim()
				: undefined
		return {
			pubkey: event.pubkey,
			npub: nip19.npubEncode(event.pubkey),
			name,
			...(about ? { about } : {}),
			...(picture ? { picture } : {}),
			...(nip05 ? { nip05 } : {}),
			...(website ? { website } : {}),
			updatedAt: event.created_at,
		}
	} catch {
		return null
	}
}

async function queryRelayEvents(
	relayUrl: string,
	filter: Record<string, unknown>,
	timeoutMs = 20_000,
): Promise<{ events: RelayFetchEvent[]; completed: boolean }> {
	const wsUrl = relayUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:')
	return new Promise((resolve) => {
		const collected: RelayFetchEvent[] = []
		let finished = false
		let completed = false
		const subId = `seo-${crypto.randomUUID().slice(0, 8)}`
		let ws: WebSocket | null = null

		const finish = (didComplete = false) => {
			if (finished) return
			finished = true
			completed = didComplete
			clearTimeout(timeout)
			try {
				ws?.send(JSON.stringify(['CLOSE', subId]))
			} catch {
				// ignore closing errors
			}
			try {
				ws?.close()
			} catch {
				// ignore
			}
			resolve({ events: collected, completed })
		}

		const timeout = setTimeout(() => finish(false), timeoutMs)

		try {
			ws = new WebSocket(wsUrl)
		} catch {
			finish(false)
			return
		}

		ws.onopen = () => {
			try {
				ws?.send(JSON.stringify(['REQ', subId, filter]))
			} catch {
				finish(false)
			}
		}

		ws.onmessage = (msg) => {
			try {
				const frame = JSON.parse(msg.data as string)
				if (frame[0] === 'EVENT' && frame[1] === subId && frame[2]) {
					const event = frame[2] as RelayFetchEvent
					if (verifyEvent(event)) {
						collected.push(event)
					}
				} else if (frame[0] === 'EOSE' && frame[1] === subId) {
					finish(true)
				}
			} catch {
				// ignore malformed frame
			}
		}

		ws.onerror = () => finish(false)
		ws.onclose = () => finish(false)
	})
}

export async function fetchSeoCatalogFromRelay(
	relayUrl: string,
	timeoutMs = 20_000,
	shortlinkAdminPubkeys?: readonly string[],
): Promise<SeoCatalogSnapshot | null> {
	const { events: rawEvents, completed } = await queryRelayEvents(
		relayUrl,
		{ kinds: CATALOG_KINDS, limit: 1000 },
		timeoutMs,
	)
	if (!completed && rawEvents.length === 0) return null
	const nowSeconds = Math.floor(Date.now() / 1000)
	const items = buildSeoCatalogItems(rawEvents, nowSeconds)
	const authorPubkeys = Array.from(new Set(items.map((item) => item.pubkey)))

	const profiles: Record<string, SeoAuthorProfile> = {}
	if (authorPubkeys.length > 0) {
		const { events: profileEvents } = await queryRelayEvents(
			relayUrl,
			{ kinds: [PROFILE_KIND], authors: authorPubkeys.slice(0, 100), limit: 200 },
			Math.min(timeoutMs, 5000),
		)
		for (const event of profileEvents) {
			const profile = parseAuthorProfile(event)
			if (!profile) continue
			const existing = profiles[profile.pubkey]
			if (!existing || profile.updatedAt > existing.updatedAt) {
				profiles[profile.pubkey] = profile
			}
		}
	}

	let shortlinks: Record<string, string> | undefined
	if (shortlinkAdminPubkeys && shortlinkAdminPubkeys.length > 0) {
		const { events: registryEvents } = await queryRelayEvents(
			relayUrl,
			{
				kinds: [SHORTLINK_REGISTRY_KIND],
				authors: [...shortlinkAdminPubkeys],
				'#d': [SHORTLINK_REGISTRY_DTAG],
				limit: 5,
			},
			Math.min(timeoutMs, 4000),
		)
		let newest: RelayFetchEvent | null = null
		for (const event of registryEvents) {
			if (
				!newest ||
				event.created_at > newest.created_at ||
				(event.created_at === newest.created_at && event.id > newest.id)
			) {
				newest = event
			}
		}
		if (newest) {
			const parsed = parseShortlinkRegistryEvent(newest, shortlinkAdminPubkeys)
			if (parsed) shortlinks = { ...parsed.bySlug }
		}
	}

	// Refuse to overwrite a healthy snapshot with a truncated mid-stream timeout.
	if (!completed && loadPersistedSnapshot()) return null

	return {
		fetchedAt: Date.now(),
		items,
		profiles,
		...(shortlinks ? { shortlinks } : {}),
	}
}

function dropExpiredCatalogItems(
	snapshot: SeoCatalogSnapshot,
	nowSeconds = Math.floor(Date.now() / 1000),
): SeoCatalogSnapshot {
	const active = snapshot.items.filter(
		(item) => item.expiresAt === undefined || item.expiresAt >= nowSeconds,
	)
	if (active.length === snapshot.items.length) return snapshot
	return { ...snapshot, items: active }
}

function refreshCatalog(
	relayUrl: string,
	shortlinkAdminPubkeys?: readonly string[],
): Promise<SeoCatalogSnapshot | null> {
	if (inflightRefresh) return inflightRefresh
	inflightRefresh = fetchSeoCatalogFromRelay(relayUrl, 20_000, shortlinkAdminPubkeys)
		.then((snapshot) => {
			if (snapshot) persistSnapshot(snapshot)
			return snapshot
		})
		.catch((error) => {
			console.error('[SEO catalog] Refresh failed:', error)
			return null
		})
		.finally(() => {
			inflightRefresh = null
		})
	return inflightRefresh
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | typeof CACHE_TIMEOUT> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(CACHE_TIMEOUT), timeoutMs)
		void promise.then(
			(value) => {
				clearTimeout(timer)
				resolve(value)
			},
			() => {
				clearTimeout(timer)
				resolve(CACHE_TIMEOUT)
			},
		)
	})
}

export async function getSeoCatalog(
	relayUrl: string,
	options: SeoCatalogOptions = {},
): Promise<SeoCatalogSnapshot> {
	const now = Date.now()
	const cached = loadPersistedSnapshot()

	if (options.forceRefresh) {
		if (cached && now - cached.fetchedAt < ON_MISS_REFRESH_MIN_AGE_MS) {
			return dropExpiredCatalogItems(cached)
		}
		const refreshed = await withTimeout(
			refreshCatalog(relayUrl, options.shortlinkAdminPubkeys),
			options.waitForFreshMs ?? 3500,
		)
		if (refreshed !== CACHE_TIMEOUT && refreshed) {
			return dropExpiredCatalogItems(refreshed)
		}
		if (cached) return dropExpiredCatalogItems(cached)
		return { fetchedAt: 0, items: [], profiles: {} }
	}

	if (cached && now - cached.fetchedAt < FRESH_TTL_MS) {
		return dropExpiredCatalogItems(cached)
	}

	// Non-blocking SWR: whenever a persisted snapshot has catalog items (or is
	// within the SWR window), return immediately with 0ms TTFB block and refresh
	// in the background. Only wait briefly on a completely cold empty cache.
	if (
		cached &&
		(cached.items.length > 0 || now - cached.fetchedAt < FRESH_TTL_MS + STALE_WHILE_REVALIDATE_MS)
	) {
		void refreshCatalog(relayUrl, options.shortlinkAdminPubkeys)
		return dropExpiredCatalogItems(cached)
	}

	const refreshed = await withTimeout(
		refreshCatalog(relayUrl, options.shortlinkAdminPubkeys),
		options.waitForFreshMs ?? 500,
	)
	if (refreshed !== CACHE_TIMEOUT && refreshed) {
		return dropExpiredCatalogItems(refreshed)
	}

	if (cached) return dropExpiredCatalogItems(cached)
	return { fetchedAt: 0, items: [], profiles: {} }
}

export function warmSeoCatalog(
	relayUrl: string,
	shortlinkAdminPubkeys?: readonly string[],
): void {
	void refreshCatalog(relayUrl, shortlinkAdminPubkeys)
}

export async function fetchSingleProfileFromRelay(
	relayUrl: string,
	pubkey: string,
	timeoutMs = 2000,
): Promise<SeoAuthorProfile | null> {
	const { events } = await queryRelayEvents(
		relayUrl,
		{ kinds: [PROFILE_KIND], authors: [pubkey], limit: 3 },
		timeoutMs,
	)
	let newest: SeoAuthorProfile | null = null
	for (const event of events) {
		const profile = parseAuthorProfile(event)
		if (!profile) continue
		if (!newest || profile.updatedAt > newest.updatedAt) newest = profile
	}
	return newest
}

export function buildCatalogTitleResolver(
	catalog: SeoCatalogSnapshot,
): (addressOrNaddr: string) => string | undefined {
	const byKey = new Map<string, string>()
	for (const item of catalog.items) {
		byKey.set(item.address, item.title)
		byKey.set(item.naddr, item.title)
	}
	return (key) => byKey.get(key)
}
