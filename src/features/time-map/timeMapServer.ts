import { nip19 } from 'nostr-tools'
import { verifyEvent } from 'nostr-tools/pure'
import { parseMapPresentationSource } from '@/lib/map-presentation/codec'
import type { MapPresentationSource } from '@/lib/map-presentation/types'
import type { GeoBoundingBox } from '@/lib/nostr/geo-event'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import {
	formatTemporalRange,
	getTimeMapBoundingBox,
	getTimeMapContent,
	getTimeMapDefaultLanding,
	getTimeMapId,
	getTimeMapReferencedAddresses,
	getTimeMapSlug,
	getTimeMapSteps,
	getTimeMapTaxonomy,
	isTimeMap,
	resolveTimeMapStep,
	type TimeMapLanding,
	type TimeMapStepQuery,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import type { OGCacheStatus, OGMeta } from '@/lib/og'
import { fetchEventFromRelay, type RelayFetchEvent } from '@/lib/og/relayFetch'
import type { SeoCatalogItem, SeoCatalogSnapshot } from '@/lib/seo/catalog'
import { escapeHtml, sanitizeSafeUrl } from '@/lib/seo/escape'
import { renderSafeMarkdownToHtml } from '@/lib/seo/markdown'
import { computeShortId, readEventSlugTag } from '@/lib/shortlinks'

export interface TimeMapOGData {
	readonly eventId: string
	readonly authorPubkey: string
	readonly dTag: string
	readonly naddr: string
	readonly createdAt: number
	readonly title: string
	readonly summary: string
	readonly image?: string
	readonly slug?: string
	readonly defaultLanding: TimeMapLanding
	readonly steps: readonly TimeMapStepV1[]
	readonly baseLayerSources: readonly string[]
	readonly referencedAddresses: readonly string[]
	readonly bbox?: GeoBoundingBox
	readonly topics: readonly string[]
	readonly regions: readonly string[]
	readonly hashtags: readonly string[]
}

export interface TimeMapShortlinkCatalogItem {
	readonly address: string
	readonly naddr: string
	readonly path: string
	readonly shortId: string
	readonly slug?: string
	readonly title: string
	readonly createdAt: number
}

interface CachedTimeMapOGEntry {
	readonly data: TimeMapOGData | null
	readonly fetchedAt: number
}

const OG_FRESH_TTL_MS = 60_000
const CATALOG_FRESH_TTL_MS = 5 * 60 * 1000
const CATALOG_ON_MISS_MIN_AGE_MS = 5 * 1000

const ogMemoryCache = new Map<string, CachedTimeMapOGEntry>()
let catalogCache: { fetchedAt: number; items: TimeMapShortlinkCatalogItem[] } | null = null
let inflightCatalogRefresh: Promise<TimeMapShortlinkCatalogItem[] | null> | null = null

function stripMarkdownPreview(markdown: string, maxLength = 190): string {
	const cleaned = markdown
		.replace(/```[\s\S]*?```/gu, ' ')
		.replace(/!\[[^\]]*\]\([^)]+\)/gu, ' ')
		.replace(/\[([^\]]+)\]\([^)]+\)/gu, '$1')
		.replace(/[#>*_`~]+/gu, ' ')
		.replace(/\s+/gu, ' ')
		.trim()
	if (cleaned.length <= maxLength) return cleaned
	return `${cleaned.slice(0, maxLength - 1).trimEnd()}…`
}

/** Pure conversion from a verified kind-37528 event into structured OG/SSR data. */
export function parseTimeMapOGDataFromEvent(
	event: RelayFetchEvent,
	fallbackNaddr?: string,
): TimeMapOGData | null {
	if (!isTimeMap(event)) return null
	const dTag = getTimeMapId(event)
	if (!dTag) return null

	const content = getTimeMapContent(event)
	const steps = getTimeMapSteps(event)
	const taxonomy = getTimeMapTaxonomy(event)
	const bbox = getTimeMapBoundingBox(event)
	const slug = getTimeMapSlug(event)
	const naddr =
		fallbackNaddr ??
		nip19.naddrEncode({
			kind: TIME_MAP_KIND,
			pubkey: event.pubkey,
			identifier: dTag,
		})
	const baseLayerSources: string[] = (content.baseLayers ?? [])
		.map((layer) => (typeof layer.source === 'string' ? layer.source : null))
		.filter((source): source is MapPresentationSource => source !== null)

	const title = content.title.trim() || dTag
	const latestStep = resolveTimeMapStep(steps, {}, getTimeMapDefaultLanding(event))
	const span =
		steps.length > 0
			? formatTemporalRange(steps[0]!.at, steps[steps.length - 1]!.end ?? steps[steps.length - 1]!.at)
			: ''
	const summary =
		content.summary?.trim() ||
		(latestStep?.content ? stripMarkdownPreview(latestStep.content) : '') ||
		(span
			? `Interactive Time Map spanning ${span} (${steps.length} step${steps.length === 1 ? '' : 's'}) on Earthly.`
			: 'Interactive chronological Time Map on Earthly.')

	return Object.freeze({
		eventId: event.id,
		authorPubkey: event.pubkey,
		dTag,
		naddr,
		createdAt: event.created_at,
		title,
		summary,
		...(content.image?.trim() ? { image: content.image.trim() } : {}),
		...(slug ? { slug } : {}),
		defaultLanding: getTimeMapDefaultLanding(event),
		steps,
		baseLayerSources,
		referencedAddresses: getTimeMapReferencedAddresses(event),
		...(bbox ? { bbox } : {}),
		topics: taxonomy.topics,
		regions: taxonomy.regions,
		hashtags: taxonomy.hashtags,
	}) satisfies TimeMapOGData
}

/** Pick the best kind-37515 Map naddr to use for a map-rendered OG preview image. */
export function selectTimeMapPreviewMapNaddr(
	data: TimeMapOGData,
	activeStep: TimeMapStepV1 | undefined,
): string | undefined {
	const candidateSources: string[] = []
	for (const layer of activeStep?.layers ?? []) {
		if (typeof layer.source === 'string') candidateSources.push(layer.source)
	}
	for (const source of data.baseLayerSources) {
		candidateSources.push(source)
	}
	for (const address of data.referencedAddresses) {
		candidateSources.push(address)
	}
	for (const raw of candidateSources) {
		const parsed = parseMapPresentationSource(raw)
		if (parsed?.kind === GEO_EVENT_KIND) {
			try {
				return nip19.naddrEncode({
					kind: GEO_EVENT_KIND,
					pubkey: parsed.pubkey,
					identifier: parsed.identifier,
				})
			} catch {
				// skip malformed coordinate
			}
		}
	}
	return undefined
}

export async function fetchCachedTimeMapOGData(
	naddr: string,
	relayUrl: string,
	options: { waitForFreshMs?: number } = {},
): Promise<{ data: TimeMapOGData | null; cacheStatus: OGCacheStatus }> {
	let pubkey: string
	let identifier: string
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr' || decoded.data.kind !== TIME_MAP_KIND) {
			return { data: null, cacheStatus: 'fallback' }
		}
		pubkey = decoded.data.pubkey
		identifier = decoded.data.identifier
	} catch {
		return { data: null, cacheStatus: 'fallback' }
	}

	const canonicalNaddr = nip19.naddrEncode({
		kind: TIME_MAP_KIND,
		pubkey,
		identifier,
	})
	const cached = ogMemoryCache.get(canonicalNaddr)
	const now = Date.now()
	if (cached && now - cached.fetchedAt < OG_FRESH_TTL_MS) {
		return { data: cached.data, cacheStatus: 'fresh' }
	}

	const event = await fetchEventFromRelay(
		relayUrl,
		{ kinds: [TIME_MAP_KIND], authors: [pubkey], '#d': [identifier] },
		options.waitForFreshMs ?? 3000,
	)
	const data = event ? parseTimeMapOGDataFromEvent(event, canonicalNaddr) : null
	if (data || !cached) {
		ogMemoryCache.set(canonicalNaddr, { data, fetchedAt: Date.now() })
		return { data, cacheStatus: data ? 'refreshed' : 'fallback' }
	}
	return { data: cached.data, cacheStatus: 'stale' }
}

export function createTimeMapOGMeta(params: {
	readonly baseUrl: string
	readonly canonicalNaddr: string
	readonly data: TimeMapOGData
	readonly query?: TimeMapStepQuery
}): OGMeta {
	const { baseUrl, canonicalNaddr, data, query = {} } = params
	const activeStep = resolveTimeMapStep(data.steps, query, data.defaultLanding)
	const hasDeepLink = Boolean(query.at?.trim() || query.step?.trim())
	const stepDate = activeStep ? formatTemporalRange(activeStep.at, activeStep.end) : undefined
	const stepHeading = activeStep?.label?.trim()
		? `${stepDate} · ${activeStep.label.trim()}`
		: stepDate

	const title = hasDeepLink && stepHeading ? `${data.title} — ${stepHeading}` : data.title
	const description =
		hasDeepLink && activeStep?.content
			? stripMarkdownPreview(activeStep.content) || data.summary
			: data.summary

	const canonicalUrl = `${baseUrl}/timemap/${canonicalNaddr}`
	const urlParams = new URLSearchParams()
	if (hasDeepLink && activeStep) {
		urlParams.set('at', activeStep.at)
		if (query.step?.trim()) urlParams.set('step', activeStep.id)
	}
	const shareUrl = urlParams.toString() ? `${canonicalUrl}?${urlParams.toString()}` : canonicalUrl

	const previewMapNaddr = data.image ? undefined : selectTimeMapPreviewMapNaddr(data, activeStep)
	const safeCover = data.image ? sanitizeSafeUrl(data.image) : null
	const image =
		safeCover ??
		(previewMapNaddr
			? `${baseUrl}/og/image/geoevent/${previewMapNaddr}`
			: `${baseUrl}/static/og-default.png`)

	return {
		title,
		description,
		url: shareUrl,
		canonicalUrl,
		type: 'article',
		image,
		...(safeCover
			? {}
			: {
					imageWidth: 1200,
					imageHeight: 630,
					imageType: 'image/png',
				}),
		imageAlt: `${title} — Earthly Time Map`,
	}
}

export function buildTimeMapJsonLd(params: {
	readonly baseUrl: string
	readonly canonicalUrl: string
	readonly data: TimeMapOGData
	readonly imageUrl: string
	readonly authorName?: string
}): Record<string, unknown> {
	const { baseUrl, canonicalUrl, data, imageUrl, authorName } = params
	const firstStep = data.steps[0]
	const lastStep = data.steps[data.steps.length - 1]
	const temporalCoverage =
		firstStep && lastStep
			? firstStep.at === (lastStep.end ?? lastStep.at)
				? firstStep.at
				: `${firstStep.at}/${lastStep.end ?? lastStep.at}`
			: undefined
	const keywords = [...data.topics, ...data.regions, ...data.hashtags]
	const npub = nip19.npubEncode(data.authorPubkey)

	return {
		'@context': 'https://schema.org',
		'@type': 'Dataset',
		name: data.title,
		description: data.summary,
		url: canonicalUrl,
		image: imageUrl,
		datePublished: new Date(data.createdAt * 1000).toISOString(),
		...(temporalCoverage ? { temporalCoverage } : {}),
		...(keywords.length > 0 ? { keywords: keywords.join(', ') } : {}),
		...(data.bbox
			? {
					spatialCoverage: {
						'@type': 'Place',
						geo: {
							'@type': 'GeoShape',
							box: `${data.bbox[1]} ${data.bbox[0]} ${data.bbox[3]} ${data.bbox[2]}`,
						},
					},
				}
			: {}),
		creator: {
			'@type': 'Person',
			name: authorName ?? `${npub.slice(0, 14)}…`,
			url: `${baseUrl}/person/${npub}`,
		},
	}
}

export function renderTimeMapSsrHtml(
	data: TimeMapOGData,
	catalog: SeoCatalogSnapshot | undefined,
	imageUrl: string,
	query: TimeMapStepQuery = {},
): string {
	const activeStep = resolveTimeMapStep(data.steps, query, data.defaultLanding)
	const profile = catalog?.profiles[data.authorPubkey]
	const npub = profile?.npub ?? nip19.npubEncode(data.authorPubkey)
	const authorName = profile?.name ?? `${npub.slice(0, 14)}…`
	const span =
		data.steps.length > 0
			? formatTemporalRange(
					data.steps[0]!.at,
					data.steps[data.steps.length - 1]!.end ?? data.steps[data.steps.length - 1]!.at,
				)
			: ''
	const activeDate = activeStep ? formatTemporalRange(activeStep.at, activeStep.end) : ''
	const activeMarkdownHtml = activeStep?.content
		? renderSafeMarkdownToHtml(activeStep.content)
		: ''
	const safeImage = sanitizeSafeUrl(imageUrl)

	const pills = [...data.topics, ...data.regions, ...data.hashtags.map((tag) => `#${tag}`)]
		.map((pill) => `<li>${escapeHtml(pill)}</li>`)
		.join('')

	const stepListHtml = data.steps
		.map((step) => {
			const label = formatTemporalRange(step.at, step.end)
			const isCurrent = activeStep?.id === step.id
			const href = `/timemap/${escapeHtml(data.naddr)}?at=${encodeURIComponent(step.at)}`
			return `<li${isCurrent ? ' aria-current="step"' : ''}><a href="${href}">${escapeHtml(label)}${step.label ? ` — ${escapeHtml(step.label)}` : ''}</a></li>`
		})
		.join('\n')

	return `<div class="earthly-ssr earthly-ssr--studio">
  <header class="earthly-ssr-topbar">
    <a class="earthly-ssr-brand" href="/">Earthly</a>
    <nav class="earthly-ssr__nav" aria-label="Primary">
      <a href="/browse/stories">Stories</a>
      <a href="/browse/maps">Maps</a>
      <a href="/browse/atlases">Atlases</a>
      <a href="/browse/people">People</a>
    </nav>
  </header>
  <div class="earthly-ssr-stage">
    <main class="earthly-ssr-margin">
      <p class="earthly-ssr__meta">TIME MAP${span ? ` · ${escapeHtml(span)}` : ''} · ${data.steps.length} step${data.steps.length === 1 ? '' : 's'}</p>
      <h1>${escapeHtml(data.title)}</h1>
      <p>${escapeHtml(data.summary)}</p>
      <p class="earthly-ssr__meta">By <a href="/person/${escapeHtml(npub)}">${escapeHtml(authorName)}</a></p>
      ${pills ? `<ul class="earthly-ssr__tags">${pills}</ul>` : ''}
      ${safeImage ? `<img src="${escapeHtml(safeImage)}" alt="${escapeHtml(data.title)} preview" />` : ''}
      ${
				activeStep
					? `<section><h2>${escapeHtml(activeDate)}${activeStep.label ? ` · ${escapeHtml(activeStep.label)}` : ''}</h2>${activeMarkdownHtml}</section>`
					: ''
			}
      ${stepListHtml ? `<nav aria-label="Time map timeline"><ol>${stepListHtml}</ol></nav>` : ''}
    </main>
    <div class="earthly-ssr-canvas" aria-hidden="true"></div>
  </div>
</div>`
}

/**
 * Pure newest-wins conversion of kind-37528 Time Map relay events into
 * `/s/<slug>-<id6>` shortlink lookup entries compatible with `resolveShortlinkTarget`.
 */
export function buildTimeMapShortlinkItems(
	events: readonly RelayFetchEvent[],
): TimeMapShortlinkCatalogItem[] {
	const newestByAddress = new Map<string, RelayFetchEvent>()
	for (const event of events) {
		if (!isTimeMap(event)) continue
		const dTag = getTimeMapId(event)
		if (!dTag) continue
		const address = `${TIME_MAP_KIND}:${event.pubkey}:${dTag}`
		const existing = newestByAddress.get(address)
		if (
			!existing ||
			event.created_at > existing.created_at ||
			(event.created_at === existing.created_at && event.id > existing.id)
		) {
			newestByAddress.set(address, event)
		}
	}

	const items: TimeMapShortlinkCatalogItem[] = []
	for (const [address, event] of newestByAddress) {
		const dTag = getTimeMapId(event)!
		const content = getTimeMapContent(event)
		const naddr = nip19.naddrEncode({
			kind: TIME_MAP_KIND,
			pubkey: event.pubkey,
			identifier: dTag,
		})
		const slug = readEventSlugTag(event.tags)
		items.push({
			address,
			naddr,
			path: `/timemap/${naddr}`,
			shortId: computeShortId(address),
			...(slug ? { slug } : {}),
			title: content.title.trim() || dTag,
			createdAt: event.created_at,
		})
	}
	return items.sort((a, b) => b.createdAt - a.createdAt || a.naddr.localeCompare(b.naddr))
}

async function queryRelayTimeMaps(
	relayUrl: string,
	timeoutMs = 8000,
): Promise<TimeMapShortlinkCatalogItem[] | null> {
	const wsUrl = relayUrl.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:')
	return new Promise((resolve) => {
		const collected: RelayFetchEvent[] = []
		let finished = false
		const subId = `tm-cat-${crypto.randomUUID().slice(0, 8)}`
		let ws: WebSocket | null = null

		const finish = (completed: boolean) => {
			if (finished) return
			finished = true
			clearTimeout(timeout)
			try {
				ws?.send(JSON.stringify(['CLOSE', subId]))
			} catch {
				// ignore
			}
			try {
				ws?.close()
			} catch {
				// ignore
			}
			if (!completed && collected.length === 0) {
				resolve(null)
				return
			}
			resolve(buildTimeMapShortlinkItems(collected))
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
				ws?.send(JSON.stringify(['REQ', subId, { kinds: [TIME_MAP_KIND], limit: 500 }]))
			} catch {
				finish(false)
			}
		}

		ws.onmessage = (msg) => {
			try {
				const frame = JSON.parse(msg.data as string)
				if (frame[0] === 'EVENT' && frame[1] === subId && frame[2]) {
					const event = frame[2] as RelayFetchEvent
					if (event.kind === TIME_MAP_KIND && verifyEvent(event)) {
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

function refreshTimeMapCatalog(relayUrl: string): Promise<TimeMapShortlinkCatalogItem[] | null> {
	if (inflightCatalogRefresh) return inflightCatalogRefresh
	inflightCatalogRefresh = queryRelayTimeMaps(relayUrl, 8000)
		.then((items) => {
			if (items) {
				catalogCache = { fetchedAt: Date.now(), items }
			}
			return items
		})
		.catch(() => null)
		.finally(() => {
			inflightCatalogRefresh = null
		})
	return inflightCatalogRefresh
}

/**
 * Fetch cached or freshly refreshed kind-37528 shortlink catalog entries so
 * `/s/<slug>-<id6>` resolves Time Maps alongside Stories/Maps/Atlases/Sightings.
 */
export async function getTimeMapCatalogItems(
	relayUrl: string,
	options: { waitForFreshMs?: number; forceRefresh?: boolean } = {},
): Promise<readonly Pick<SeoCatalogItem, 'address' | 'path' | 'shortId'>[]> {
	const now = Date.now()
	if (options.forceRefresh) {
		if (catalogCache && now - catalogCache.fetchedAt < CATALOG_ON_MISS_MIN_AGE_MS) {
			return catalogCache.items
		}
	} else if (catalogCache && now - catalogCache.fetchedAt < CATALOG_FRESH_TTL_MS) {
		return catalogCache.items
	}

	const refreshPromise = refreshTimeMapCatalog(relayUrl)
	const waitMs = options.waitForFreshMs ?? 2500
	const result = await Promise.race([
		refreshPromise,
		new Promise<null>((resolve) => setTimeout(() => resolve(null), waitMs)),
	])
	if (result) return result
	return catalogCache?.items ?? []
}

export function warmTimeMapCatalog(relayUrl: string): void {
	void refreshTimeMapCatalog(relayUrl)
}
