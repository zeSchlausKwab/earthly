import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { hexToBytes } from '@noble/hashes/utils.js'
import { file, serve } from 'bun'
import type { FeatureCollection } from 'geojson'
import { nip19 } from 'nostr-tools'
import { getPublicKey } from 'nostr-tools/pure'
import { serverConfig } from './config/env.server'
import { getMapletFeed, MapletFeedError } from '../contextvm/tools/maplet-feed'
import {
	getBuiltFileHeaders,
	getMissingAssetHeaders,
	isBrowserAssetPath,
} from './lib/http/staticAssetHeaders'
import { handleAnalyticsCount, handleAnalyticsScript } from './lib/http/analyticsProxy'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
	TIME_MAP_KIND,
} from './lib/nostr/kinds'
import {
	buildTimeMapJsonLd,
	createTimeMapOGMeta,
	fetchCachedTimeMapOGData,
	getTimeMapCatalogItems,
	renderTimeMapSsrHtml,
	warmTimeMapCatalog,
} from './features/time-map/timeMapServer'
import { buildWorkerSource } from './lib/workers/buildWorker'
import { WORKER_ASSETS, type WorkerId } from './lib/workers/workerAssets'
import {
	generateEntityAppShell,
	generateStoryReadAppShell,
	createBeaconOGMeta,
	createContextOGMeta,
	createGeoEventOGMeta,
	createSightingOGMeta,
	createStoryOGMeta,
	fetchCachedGeoEventOGData,
	fetchCachedContextEventOGData,
	fetchCachedBeaconEventOGData,
	fetchCachedSightingEventOGData,
	fetchCachedStoryEventOGData,
	createOGImageVersion,
	getOGImageHeaders,
	getOrCreateOGImage,
	getPublicBaseUrl,
	generateOGImagePNG,
	OG_IMAGE_RENDER_VERSION,
	parseOGImageVersion,
	resolveOGGeoBlobReferences,
	isStoryReadAddress,
	isNaddrForKind,
	type GeoEventOGData,
	type OGMeta,
	type OGCacheStatus,
	type OGCacheType,
	type OGImageOptions,
} from './lib/og'
import {
	buildShortlinkRedirectLocation,
	resolveShortlinkTarget,
} from './lib/shortlinks'
import {
	buildAtlasJsonLd,
	buildBrowseJsonLd,
	buildHomeJsonLd,
	buildMapJsonLd,
	buildPersonJsonLd,
	buildStoryJsonLd,
	buildTourJsonLd,
	classifyFallbackRoute,
	createRobotsResponse,
	createSitemapResponse,
	decodePersonPubkey,
	fetchSingleProfileFromRelay,
	getApexRedirectUrl,
	getBrowseMeta,
	getSeoCatalog,
	isBrowseKind,
	renderAtlasSsrHtml,
	renderBrowseSsrHtml,
	renderHomeSsrHtml,
	renderLiveSsrHtml,
	renderMapSsrHtml,
	renderNotFoundSsrHtml,
	renderPersonSsrHtml,
	renderSightingSsrHtml,
	renderStorySsrHtml,
	renderTourSsrHtml,
	warmSeoCatalog,
} from './lib/seo'

const isProduction = process.env.NODE_ENV === 'production'
const NIP05_DOCUMENT_PATH = join(process.cwd(), 'src', '.well-known', 'nostr.json')
const PRODUCTION_INDEX_PATH = join(process.cwd(), 'dist', 'index.html')
const NIP05_HEADERS = {
	'Access-Control-Allow-Origin': '*',
	'Cache-Control': 'public, max-age=300',
	'Content-Type': 'application/json; charset=utf-8',
} as const

console.log(`Starting server in ${isProduction ? 'production' : 'development'} mode`)
console.log(`NODE_ENV: ${process.env.NODE_ENV}`)

// Get the expected pubkey for operator-signed events (migration auth, kind-37527 shortlinks)
const APP_PRIVATE_KEY = process.env.APP_PRIVATE_KEY
const EXPECTED_PUBKEY = APP_PRIVATE_KEY ? getPublicKey(hexToBytes(APP_PRIVATE_KEY)) : undefined
const SHORTLINK_ADMIN_PUBKEYS = Array.from(
	new Set([
		...(EXPECTED_PUBKEY ? [EXPECTED_PUBKEY.toLowerCase()] : []),
		...serverConfig.discoveryFeaturedPubkeys.map((key) => key.toLowerCase()),
	]),
)

type BunRouteRequest = Request & { params: Record<string, string> }
type BunRouteResponse = Response | Promise<Response>
type BunRoute =
	| ((req: BunRouteRequest) => BunRouteResponse)
	| Partial<
			Record<
				'GET' | 'POST' | 'PUT' | 'DELETE' | 'OPTIONS',
				(req: BunRouteRequest) => BunRouteResponse
			>
	  >

interface ReferencedMapPreview {
	featureCollection?: FeatureCollection
	bbox?: [number, number, number, number]
	eventIds: string[]
}

function datasetAddressToNaddr(address: string): string | null {
	if (address.startsWith('naddr1')) {
		try {
			const decoded = nip19.decode(address)
			return decoded.type === 'naddr' && decoded.data.kind === GEO_EVENT_KIND ? address : null
		} catch {
			return null
		}
	}
	const match = address.match(/^(\d+):([0-9a-f]{64}):(.+)$/u)
	if (!match?.[1] || !match[2] || !match[3] || Number(match[1]) !== GEO_EVENT_KIND) return null
	return nip19.naddrEncode({
		kind: GEO_EVENT_KIND,
		pubkey: match[2],
		identifier: match[3],
		relays: [serverConfig.relayUrl],
	})
}

function mergeBboxes(
	bboxes: Array<[number, number, number, number] | undefined>,
): [number, number, number, number] | undefined {
	const defined = bboxes.filter(
		(bbox): bbox is [number, number, number, number] => bbox !== undefined,
	)
	if (defined.length === 0) return undefined
	return [
		Math.min(...defined.map((bbox) => bbox[0])),
		Math.min(...defined.map((bbox) => bbox[1])),
		Math.max(...defined.map((bbox) => bbox[2])),
		Math.max(...defined.map((bbox) => bbox[3])),
	]
}

async function resolveDatasetPreviewGeometry(
	dataset: GeoEventOGData,
): Promise<FeatureCollection | undefined> {
	if (!dataset.blobReferences?.length) return dataset.featureCollection
	const resolved = await resolveOGGeoBlobReferences(
		dataset.featureCollection ?? { type: 'FeatureCollection', features: [] },
		dataset.blobReferences,
	)
	return resolved.totalFeatureCount > 0 ? resolved.featureCollection : dataset.featureCollection
}

async function resolveReferencedMap(
	addresses: string[],
	resolveExternalGeometry = false,
): Promise<ReferencedMapPreview> {
	const naddrs = addresses
		.map(datasetAddressToNaddr)
		.filter((value): value is string => value !== null)
		.slice(0, 4)
	if (naddrs.length === 0) return { eventIds: [] }

	const resolved = await Promise.all(
		naddrs.map((naddr) =>
			fetchCachedGeoEventOGData(naddr, serverConfig.relayUrl, { waitForFreshMs: 2500 }),
		),
	)
	const datasets = resolved.flatMap(({ data }) => (data ? [data] : []))
	const previewCollections = resolveExternalGeometry
		? await Promise.all(datasets.map(resolveDatasetPreviewGeometry))
		: datasets.map((dataset) => dataset.featureCollection)
	const features = previewCollections
		.flatMap((featureCollection) => featureCollection?.features ?? [])
		.slice(0, 600)

	return {
		featureCollection: features.length > 0 ? { type: 'FeatureCollection', features } : undefined,
		bbox: mergeBboxes(datasets.map((dataset) => dataset.bbox)),
		eventIds: datasets.map((dataset) => dataset.eventId).sort(),
	}
}

function createPreviewIdentity(
	primaryEventId: string | undefined,
	dependencyIds: string[],
): string | undefined {
	if (!primaryEventId || dependencyIds.length === 0) return primaryEventId
	return createHash('sha256')
		.update([primaryEventId, ...dependencyIds].join(':'))
		.digest('hex')
}

/**
 * Get base URL from request for OG tags
 */
function getBaseUrl(req: Request): string {
	return getPublicBaseUrl(req, serverConfig.publicBaseUrl)
}

/**
 * Serve a built file with an explicit `Content-Type` for extensions that browsers
 * are strict about. WebAssembly streaming compilation
 * (`WebAssembly.instantiateStreaming`) REQUIRES `application/wasm` — without it the
 * QuickJS code-interpreter sandbox (Phase 4) fails to instantiate in the browser.
 */
function serveBuiltFile(builtFile: ReturnType<typeof file>, pathname: string): Response {
	return new Response(builtFile, { headers: getBuiltFileHeaders(pathname) })
}

interface AppShellResponseOptions {
	ssrHtml?: string
	status?: number
	noindex?: boolean
	cacheStatus?: OGCacheStatus
}

function toBareNaddr(naddr: string): string {
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr') return naddr
		return nip19.naddrEncode({
			kind: decoded.data.kind,
			pubkey: decoded.data.pubkey,
			identifier: decoded.data.identifier,
		})
	} catch {
		return naddr
	}
}

function redirectWwwIfNeeded(req: Request): Response | null {
	const target = getApexRedirectUrl(req, serverConfig.publicBaseUrl)
	return target ? Response.redirect(target, 301) : null
}

function withCanonicalHost(
	handler: (req: BunRouteRequest) => BunRouteResponse,
): (req: BunRouteRequest) => BunRouteResponse {
	return (req) => {
		const redirect = redirectWwwIfNeeded(req)
		if (redirect) return redirect
		return handler(req)
	}
}

/** Serve the same executable document as every other client route, replacing
 * only the bounded metadata and pre-JS SSR regions generated at build time. */
async function serveEntityAppShell(
	meta: OGMeta,
	options: AppShellResponseOptions = {},
): Promise<Response> {
	const appShellFile = file(PRODUCTION_INDEX_PATH)
	const html = generateEntityAppShell(await appShellFile.text(), meta, options.ssrHtml)
	const headers: Record<string, string> = {
		...getBuiltFileHeaders('/index.html'),
		...(options.cacheStatus ? { 'X-Earthly-OG-Cache': options.cacheStatus } : {}),
		...(options.noindex ? { 'X-Robots-Tag': 'noindex, nofollow' } : {}),
	}
	if (!html) {
		console.error('[Entity route] App shell metadata markers are missing or malformed')
		return new Response(appShellFile, { status: options.status ?? 200, headers })
	}

	return new Response(html, {
		status: options.status ?? 200,
		headers,
	})
}

async function serveNotFoundAppShell(req: Request): Promise<Response> {
	const baseUrl = getBaseUrl(req)
	return serveEntityAppShell(
		{
			title: 'Not found',
			description: 'This path is not on the map.',
			url: `${baseUrl}/`,
			omitCanonical: true,
			robots: 'noindex, nofollow',
			image: `${baseUrl}/static/og-default.png`,
			imageWidth: 1200,
			imageHeight: 630,
			imageType: 'image/png',
		},
		{
			status: 404,
			noindex: true,
			ssrHtml: renderNotFoundSsrHtml(),
		},
	)
}

async function serveNoindexAppShell(req: Request, title = 'Earthly'): Promise<Response> {
	const baseUrl = getBaseUrl(req)
	return serveEntityAppShell(
		{
			title,
			description:
				'Collaborative geographic mapping on Nostr. Create GeoJSON maps, read illustrated map stories, and explore shared places.',
			url: `${baseUrl}/`,
			omitCanonical: true,
			robots: 'noindex, nofollow',
			image: `${baseUrl}/static/og-default.png`,
			imageWidth: 1200,
			imageHeight: 630,
			imageType: 'image/png',
		},
		{ status: 200, noindex: true },
	)
}

async function handleHomeRoute(req: BunRouteRequest): Promise<Response> {
	const baseUrl = getBaseUrl(req)
	const catalog = await getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 500 })
	return serveEntityAppShell(
		{
			title: 'Earthly — Collaborative Maps on Nostr',
			fullTitle: 'Earthly — Collaborative Maps on Nostr',
			description:
				'Collaborative geographic mapping on Nostr. Create GeoJSON maps, read illustrated map stories, and explore shared places on an open network.',
			url: `${baseUrl}/`,
			image: `${baseUrl}/static/og-default.png`,
			imageWidth: 1200,
			imageHeight: 630,
			imageType: 'image/png',
			imageAlt: 'Earthly — collaborative maps on Nostr',
			jsonLd: buildHomeJsonLd(baseUrl),
		},
		{
			ssrHtml: renderHomeSsrHtml(catalog),
		},
	)
}

async function handleTourRoute(req: BunRouteRequest): Promise<Response> {
	const baseUrl = getBaseUrl(req)
	const catalog = await getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 800 })
	return serveEntityAppShell(
		{
			title: 'Tour Earthly — Maps become shared places',
			fullTitle: 'Tour Earthly — Maps become shared places',
			description:
				'See how Earthly turns local knowledge into collaborative GeoJSON maps on Nostr—from drawing a place to commenting and sharing on mobile.',
			url: `${baseUrl}/tour`,
			image: `${baseUrl}/static/og-default.png`,
			imageWidth: 1200,
			imageHeight: 630,
			imageType: 'image/png',
			imageAlt: 'Tour Earthly — collaborative maps on Nostr',
			jsonLd: buildTourJsonLd(baseUrl),
		},
		{
			ssrHtml: renderTourSsrHtml(catalog),
		},
	)
}

async function handleBrowseRoute(req: BunRouteRequest): Promise<Response> {
	const rawKind = req.params.kind ?? ''
	if (!isBrowseKind(rawKind)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const url = new URL(req.url)
	const hasFilterQuery = url.searchParams.has('q') || url.searchParams.has('in')
	const catalog = await getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 500 })
	const copy = getBrowseMeta(rawKind)
	const items =
		rawKind === 'people'
			? Object.values(catalog.profiles).map((profile) => ({
					name: profile.name,
					url: `${baseUrl}/person/${profile.npub}`,
					...(profile.about ? { description: profile.about } : {}),
				}))
			: catalog.items
					.filter((item) => {
						if (rawKind === 'stories') return item.type === 'story'
						if (rawKind === 'maps') return item.type === 'map'
						if (rawKind === 'atlases') return item.type === 'atlas'
						if (rawKind === 'sightings') return item.type === 'sighting'
						return false
					})
					.map((item) => ({
						name: item.title,
						url: `${baseUrl}${item.path}`,
						description: item.description,
					}))

	return serveEntityAppShell(
		{
			title: copy.title,
			fullTitle: copy.title,
			description: copy.lead,
			url: `${baseUrl}/browse/${rawKind}`,
			...(hasFilterQuery ? { robots: 'noindex, follow' } : {}),
			image: `${baseUrl}/static/og-default.png`,
			imageWidth: 1200,
			imageHeight: 630,
			imageType: 'image/png',
			imageAlt: copy.title,
			jsonLd: buildBrowseJsonLd(baseUrl, rawKind, copy.title, copy.lead, items),
		},
		{
			noindex: hasFilterQuery,
			ssrHtml: renderBrowseSsrHtml(rawKind, catalog),
		},
	)
}

async function handlePersonRoute(req: BunRouteRequest): Promise<Response> {
	const rawId = req.params.id ?? ''
	const pubkey = decodePersonPubkey(rawId)
	if (!pubkey) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const npub = nip19.npubEncode(pubkey)
	const canonicalUrl = `${baseUrl}/person/${npub}`
	const catalog = await getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 500 })
	const profile =
		catalog.profiles[pubkey] ??
		(await fetchSingleProfileFromRelay(serverConfig.relayUrl, pubkey, 1500)) ??
		undefined
	const authorItems = catalog.items.filter((item) => item.pubkey === pubkey)
	const name = profile?.name ?? `${npub.slice(0, 14)}…`
	const description =
		profile?.about ||
		`Explore ${authorItems.length} public maps and stories published by ${name} on Earthly.`

	return serveEntityAppShell(
		{
			title: name,
			description,
			url: canonicalUrl,
			type: 'profile',
			image: profile?.picture || `${baseUrl}/static/og-default.png`,
			...(profile?.picture ? {} : { imageWidth: 1200, imageHeight: 630, imageType: 'image/png' }),
			imageAlt: `${name} on Earthly`,
			...(authorItems.length === 0 && !profile ? { robots: 'noindex, follow' } : {}),
			jsonLd: buildPersonJsonLd({
				baseUrl,
				canonicalUrl,
				name,
				about: profile?.about,
				picture: profile?.picture,
				website: profile?.website,
			}),
		},
		{
			noindex: authorItems.length === 0 && !profile,
			ssrHtml: renderPersonSsrHtml(pubkey, profile, authorItems),
		},
	)
}

/** Canonical Map object route. */
async function handleMapAppRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isNaddrForKind(naddr, GEO_EVENT_KIND)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const [{ data, cacheStatus }, catalog] = await Promise.all([
		fetchCachedGeoEventOGData(naddr, serverConfig.relayUrl, { waitForFreshMs: 3000 }),
		getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 800 }),
	])
	if (!data) return serveNotFoundAppShell(req)

	const meta = createGeoEventOGMeta(
		baseUrl,
		canonicalNaddr,
		data.title,
		data.description,
		undefined,
		data.eventId,
		'map',
	)
	const authorName = data.authorPubkey ? catalog.profiles[data.authorPubkey]?.name : undefined
	return serveEntityAppShell(
		{
			...meta,
			jsonLd: buildMapJsonLd({
				baseUrl,
				canonicalUrl: meta.url,
				title: data.title,
				description: data.description,
				imageUrl: meta.image ?? `${baseUrl}/static/og-default.png`,
				createdAt: data.createdAt,
				authorPubkey: data.authorPubkey,
				authorName,
				bbox: data.bbox,
				tags: data.tags,
			}),
		},
		{
			cacheStatus,
			ssrHtml: renderMapSsrHtml(data, catalog, meta.image ?? `${baseUrl}/static/og-default.png`),
		},
	)
}

/** Canonical Atlas object route, including metadata derived from its accepted
 * Maps without writing that presentation into route state. */
async function handleAtlasAppRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isNaddrForKind(naddr, MAP_CONTEXT_KIND)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const [{ data, cacheStatus }, catalog] = await Promise.all([
		fetchCachedContextEventOGData(naddr, serverConfig.relayUrl, { waitForFreshMs: 3000 }),
		getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 800 }),
	])
	if (!data) return serveNotFoundAppShell(req)

	const referencedMap = data.image
		? { eventIds: [] }
		: await resolveReferencedMap(data.referencedAddresses)
	const imageIdentity = createPreviewIdentity(data.eventId, referencedMap.eventIds)
	const meta = createContextOGMeta(
		baseUrl,
		canonicalNaddr,
		data.title,
		data.description,
		undefined,
		imageIdentity,
		'atlas',
	)
	const itemByAddress = new Map(catalog.items.map((item) => [item.address, item]))
	const listItems = data.referencedAddresses
		.map((address) => itemByAddress.get(address))
		.filter((item): item is NonNullable<typeof item> => Boolean(item))
		.map((item) => ({ name: item.title, url: `${baseUrl}${item.path}` }))

	return serveEntityAppShell(
		{
			...meta,
			jsonLd: buildAtlasJsonLd({
				baseUrl,
				canonicalUrl: meta.url,
				title: data.title,
				description: data.description,
				imageUrl: meta.image ?? `${baseUrl}/static/og-default.png`,
				items: listItems,
			}),
		},
		{
			cacheStatus,
			ssrHtml: renderAtlasSsrHtml(data, catalog, meta.image ?? `${baseUrl}/static/og-default.png`),
		},
	)
}

/** Canonical Live object route. */
async function handleLiveAppRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isNaddrForKind(naddr, LIVE_BEACON_KIND)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const { data, cacheStatus } = await fetchCachedBeaconEventOGData(naddr, serverConfig.relayUrl, {
		waitForFreshMs: 3000,
	})
	if (!data) return serveNotFoundAppShell(req)

	const meta = createBeaconOGMeta(
		baseUrl,
		canonicalNaddr,
		data.title,
		data.description,
		data.eventId,
		'live',
	)
	return serveEntityAppShell(meta, {
		cacheStatus,
		ssrHtml: renderLiveSsrHtml(data, meta.image ?? `${baseUrl}/static/og-default.png`),
	})
}

/** Permanent 301 redirect from legacy /geoevent/:naddr share URLs to /map/:naddr. */
function handleGeoEventRoute(req: BunRouteRequest): Response {
	const naddr = req.params.naddr ?? ''
	const commentId = req.params.commentId ?? ''
	const baseUrl = getBaseUrl(req)
	if (!naddr) return Response.redirect(`${baseUrl}/`, 301)
	const target = commentId
		? `${baseUrl}/map/${encodeURIComponent(naddr)}/comment/${encodeURIComponent(commentId)}`
		: `${baseUrl}/map/${encodeURIComponent(naddr)}`
	return Response.redirect(target, 301)
}

/** Permanent 301 redirect from legacy /context/:naddr and /mapcontext/:naddr to /atlas/:naddr. */
function handleContextRoute(req: BunRouteRequest): Response {
	const naddr = req.params.naddr ?? ''
	const commentId = req.params.commentId ?? ''
	const baseUrl = getBaseUrl(req)
	if (!naddr) return Response.redirect(`${baseUrl}/`, 301)
	const target = commentId
		? `${baseUrl}/atlas/${encodeURIComponent(naddr)}/comment/${encodeURIComponent(commentId)}`
		: `${baseUrl}/atlas/${encodeURIComponent(naddr)}`
	return Response.redirect(target, 301)
}

/** Handle the Story object in the Margin while consolidating SEO canonical to /read/:naddr. */
async function handleStoryRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isNaddrForKind(naddr, ARTICLE_KIND)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const [{ data, cacheStatus }, catalog] = await Promise.all([
		fetchCachedStoryEventOGData(naddr, serverConfig.relayUrl, { waitForFreshMs: 3000 }),
		getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 800 }),
	])
	if (!data) return serveNotFoundAppShell(req)

	const referencedMap = data.image
		? { eventIds: [] }
		: await resolveReferencedMap(data.referencedAddresses)
	const imageIdentity = createPreviewIdentity(data.eventId, referencedMap.eventIds)
	const meta = createStoryOGMeta(
		baseUrl,
		canonicalNaddr,
		data.title,
		data.description,
		undefined,
		imageIdentity,
		'read',
	)
	const authorName = data.authorPubkey ? catalog.profiles[data.authorPubkey]?.name : undefined
	return serveEntityAppShell(
		{
			...meta,
			jsonLd: buildStoryJsonLd({
				baseUrl,
				canonicalUrl: meta.url,
				title: data.title,
				description: data.description,
				imageUrl: meta.image ?? `${baseUrl}/static/og-default.png`,
				createdAt: data.createdAt,
				publishedAt: data.publishedAt,
				authorPubkey: data.authorPubkey,
				authorName,
				tags: data.tags,
			}),
		},
		{
			cacheStatus,
			ssrHtml: renderStorySsrHtml(
				data,
				catalog,
				meta.image ?? `${baseUrl}/static/og-default.png`,
				'studio',
			),
		},
	)
}

/**
 * Handle the canonical Story reader. Sends the executable SPA document enriched
 * with full Story metadata, JSON-LD Article schema, and semantic pre-JS HTML so
 * crawlers and browsers receive the same document without UA sniffing.
 */
async function handleStoryReadRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isStoryReadAddress(naddr)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const [{ data, cacheStatus }, catalog] = await Promise.all([
		fetchCachedStoryEventOGData(naddr, serverConfig.relayUrl, { waitForFreshMs: 3000 }),
		getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 800 }),
	])
	if (!data) return serveNotFoundAppShell(req)

	const referencedMap = data.image
		? { eventIds: [] }
		: await resolveReferencedMap(data.referencedAddresses)
	const imageIdentity = createPreviewIdentity(data.eventId, referencedMap.eventIds)
	const appShellFile = file(PRODUCTION_INDEX_PATH)
	const appShell = await appShellFile.text()
	const canonicalUrl = `${baseUrl}/read/${canonicalNaddr}`
	const imageVersion = createOGImageVersion(imageIdentity)
	const ogImageUrl = `${baseUrl}/og/image/story/${canonicalNaddr}${imageVersion ? `/${imageVersion}` : ''}`
	const authorName = data.authorPubkey ? catalog.profiles[data.authorPubkey]?.name : undefined
	const html = generateStoryReadAppShell(appShell, {
		baseUrl,
		naddr: canonicalNaddr,
		title: data.title,
		description: data.description,
		imageIdentity,
		jsonLd: buildStoryJsonLd({
			baseUrl,
			canonicalUrl,
			title: data.title,
			description: data.description,
			imageUrl: ogImageUrl,
			createdAt: data.createdAt,
			publishedAt: data.publishedAt,
			authorPubkey: data.authorPubkey,
			authorName,
			tags: data.tags,
		}),
		ssrHtml: renderStorySsrHtml(data, catalog, ogImageUrl),
	})

	if (!html) {
		console.error('[Story read route] App shell metadata markers are missing or malformed')
		return serveBuiltFile(file(PRODUCTION_INDEX_PATH), '/index.html')
	}

	return new Response(html, {
		headers: {
			...getBuiltFileHeaders('/index.html'),
			'X-Earthly-OG-Cache': cacheStatus,
		},
	})
}

/**
 * Handle /sighting/:naddr as an executable app shell with stable metadata.
 *
 * SIGHT-03 (Pitfall P-1): the underlying `fetchSightingOGData` independently
 * checks the NIP-40 `expiration` tag and returns null for an expired sighting, so
 * an expired/removed sighting returns 404 without leaking its title/description.
 */
async function handleSightingRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isNaddrForKind(naddr, TEMPORAL_SIGHTING_KIND)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const { data, cacheStatus } = await fetchCachedSightingEventOGData(naddr, serverConfig.relayUrl, {
		waitForFreshMs: 3000,
	})
	if (!data) return serveNotFoundAppShell(req)

	const meta = createSightingOGMeta(
		baseUrl,
		canonicalNaddr,
		data.title,
		data.description,
		data.eventId,
	)
	return serveEntityAppShell(meta, {
		cacheStatus,
		ssrHtml: renderSightingSsrHtml(data, meta.image ?? `${baseUrl}/static/og-default.png`),
	})
}

/** Canonical Time Map (`kind 37528`) route with step-aware OG metadata and SSR HTML. */
async function handleTimeMapRoute(req: BunRouteRequest): Promise<Response> {
	const naddr = req.params.naddr ?? ''
	if (!isNaddrForKind(naddr, TIME_MAP_KIND)) return serveNotFoundAppShell(req)

	const baseUrl = getBaseUrl(req)
	const canonicalNaddr = toBareNaddr(naddr)
	const url = new URL(req.url)
	const stepQuery = {
		...(url.searchParams.get('at') ? { at: url.searchParams.get('at')! } : {}),
		...(url.searchParams.get('step') ? { step: url.searchParams.get('step')! } : {}),
	}
	const [{ data, cacheStatus }, catalog] = await Promise.all([
		fetchCachedTimeMapOGData(naddr, serverConfig.relayUrl, { waitForFreshMs: 3000 }),
		getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 800 }),
	])
	if (!data) return serveNotFoundAppShell(req)

	const meta = createTimeMapOGMeta({
		baseUrl,
		canonicalNaddr,
		data,
		query: stepQuery,
	})
	const authorName = catalog.profiles[data.authorPubkey]?.name
	const imageUrl = meta.image ?? `${baseUrl}/static/og-default.png`
	return serveEntityAppShell(
		{
			...meta,
			jsonLd: buildTimeMapJsonLd({
				baseUrl,
				canonicalUrl: meta.canonicalUrl ?? meta.url,
				data,
				imageUrl,
				authorName,
			}),
		},
		{
			cacheStatus,
			ssrHtml: renderTimeMapSsrHtml(data, catalog, imageUrl, stepQuery),
		},
	)
}

/** Permanent 301 redirect from legacy /beacon/:naddr share URLs to /live/:naddr. */
function handleBeaconRoute(req: BunRouteRequest): Response {
	const naddr = req.params.naddr ?? ''
	const commentId = req.params.commentId ?? ''
	const baseUrl = getBaseUrl(req)
	if (!naddr) return Response.redirect(`${baseUrl}/`, 301)
	const target = commentId
		? `${baseUrl}/live/${encodeURIComponent(naddr)}/comment/${encodeURIComponent(commentId)}`
		: `${baseUrl}/live/${encodeURIComponent(naddr)}`
	return Response.redirect(target, 301)
}

/**
 * Handle /og/image/:type/:naddr — generate and serve a PNG OG image
 */
interface OGImageModel {
	primaryEventId?: string
	imageIdentity?: string
	cacheStatus: OGCacheStatus
	options: OGImageOptions
}

class OGImageVersionUnavailableError extends Error {}

function isOGCacheType(value: string): value is OGCacheType {
	return ['context', 'geoevent', 'story', 'sighting', 'beacon'].includes(value)
}

async function resolveOGImageModel(type: OGCacheType, naddr: string): Promise<OGImageModel> {
	if (type === 'context') {
		const { data, cacheStatus } = await fetchCachedContextEventOGData(
			naddr,
			serverConfig.relayUrl,
			{ waitForFreshMs: 1500 },
		)
		const referencedMap = data?.image
			? { eventIds: [] }
			: await resolveReferencedMap(data?.referencedAddresses ?? [], true)
		return {
			primaryEventId: data?.eventId,
			imageIdentity: createPreviewIdentity(data?.eventId, referencedMap.eventIds),
			cacheStatus,
			options: {
				title: data?.title ?? 'Atlas',
				description: data?.description ?? 'Explore this Atlas on Earthly',
				backgroundImageUrl: data?.image,
				featureCollection: referencedMap.featureCollection,
				bbox: referencedMap.bbox ?? data?.bbox,
			},
		}
	}

	if (type === 'geoevent') {
		const { data, cacheStatus } = await fetchCachedGeoEventOGData(naddr, serverConfig.relayUrl, {
			waitForFreshMs: 1500,
		})
		return {
			primaryEventId: data?.eventId,
			imageIdentity: data?.eventId,
			cacheStatus,
			options: {
				title: data?.title ?? 'Map',
				description: data?.description ?? 'View this map on Earthly',
				featureCollection: data ? await resolveDatasetPreviewGeometry(data) : undefined,
				bbox: data?.bbox,
			},
		}
	}

	if (type === 'story') {
		const { data, cacheStatus } = await fetchCachedStoryEventOGData(naddr, serverConfig.relayUrl, {
			waitForFreshMs: 1500,
		})
		const referencedMap = data?.image
			? { eventIds: [] }
			: await resolveReferencedMap(data?.referencedAddresses ?? [], true)
		return {
			primaryEventId: data?.eventId,
			imageIdentity: createPreviewIdentity(data?.eventId, referencedMap.eventIds),
			cacheStatus,
			options: {
				title: data?.title ?? 'Story',
				description: data?.description ?? 'Read this story on Earthly',
				backgroundImageUrl: data?.image,
				featureCollection: referencedMap.featureCollection,
				bbox: referencedMap.bbox ?? data?.bbox,
			},
		}
	}

	if (type === 'sighting') {
		const { data, cacheStatus } = await fetchCachedSightingEventOGData(
			naddr,
			serverConfig.relayUrl,
			{ waitForFreshMs: 1500 },
		)
		return {
			primaryEventId: data?.eventId,
			imageIdentity: data?.eventId,
			cacheStatus,
			options: {
				title: data?.title ?? 'Sighting',
				description: data?.description ?? 'See this sighting on Earthly',
			},
		}
	}

	const { data, cacheStatus } = await fetchCachedBeaconEventOGData(naddr, serverConfig.relayUrl, {
		waitForFreshMs: 1500,
	})
	return {
		primaryEventId: data?.eventId,
		imageIdentity: data?.eventId,
		cacheStatus,
		options: {
			title: data?.title ?? 'Live location',
			description: data?.description ?? 'Live location — may have ended.',
		},
	}
}

async function handleOGImageRoute(req: BunRouteRequest): Promise<Response> {
	const { type: rawType, naddr, version } = req.params
	if (!naddr || !rawType || !isOGCacheType(rawType)) {
		return new Response('Not found', { status: 404 })
	}
	const type = rawType
	const requestedVersion = version ? parseOGImageVersion(version) : null
	if (version && !requestedVersion) return new Response('Not found', { status: 404 })

	try {
		if (requestedVersion && version) {
			let metadataCacheStatus: OGCacheStatus | undefined
			const result = await getOrCreateOGImage({
				type,
				version,
				render: async () => {
					const model = await resolveOGImageModel(type, naddr)
					metadataCacheStatus = model.cacheStatus
					if (
						(model.imageIdentity !== requestedVersion.eventId &&
							model.primaryEventId !== requestedVersion.eventId) ||
						requestedVersion.rendererVersion !== OG_IMAGE_RENDER_VERSION
					) {
						throw new OGImageVersionUnavailableError()
					}
					return generateOGImagePNG(model.options)
				},
			})
			return new Response(new Uint8Array(result.png).buffer, {
				headers: getOGImageHeaders(metadataCacheStatus, result.cacheStatus),
			})
		}

		const model = await resolveOGImageModel(type, naddr)
		const currentVersion = createOGImageVersion(model.imageIdentity)
		if (currentVersion) {
			const result = await getOrCreateOGImage({
				type,
				version: currentVersion,
				render: () => generateOGImagePNG(model.options),
			})
			return new Response(new Uint8Array(result.png).buffer, {
				headers: getOGImageHeaders(model.cacheStatus, result.cacheStatus),
			})
		}

		const png = await generateOGImagePNG(model.options)
		if (!png) return new Response('Image generation failed', { status: 500 })
		return new Response(new Uint8Array(png).buffer, {
			headers: getOGImageHeaders(model.cacheStatus),
		})
	} catch (err) {
		if (err instanceof OGImageVersionUnavailableError) {
			return new Response('Image version is not available', { status: 404 })
		}
		console.error('[OG image route] Error:', err)
		return new Response('Internal server error', { status: 500 })
	}
}

// Define route handlers that work in both modes
const apiRoutes: Record<string, BunRoute> = {
	'/api/maplets/liveuamap-yemen': {
		async GET() {
			try {
				return Response.json({ result: await getMapletFeed({ feed: 'liveuamap-yemen' }) }, {
					headers: { 'Cache-Control': 'no-store' },
				})
			} catch (error) {
				const message = error instanceof MapletFeedError ? error.message : 'The source connector is unavailable.'
				return Response.json({ error: { code: error instanceof MapletFeedError ? error.code : 'connector_unavailable', message } }, {
					status: 502, headers: { 'Cache-Control': 'no-store' },
				})
			}
		},
	},
	'/robots.txt': withCanonicalHost((req) => createRobotsResponse(req, getBaseUrl(req))),
	'/sitemap.xml': withCanonicalHost(async (req) => {
		const baseUrl = getBaseUrl(req)
		const catalog = await getSeoCatalog(serverConfig.relayUrl, { waitForFreshMs: 8000 })
		return createSitemapResponse(req, baseUrl, catalog)
	}),
	// NIP-05 (§ "Allowing access from JavaScript apps") requires wildcard CORS.
	// Keeping this as an exact route also guarantees that the well-known request
	// never falls through to the SPA index or an HTTP redirect.
	'/.well-known/nostr.json': async () => {
		const document = file(NIP05_DOCUMENT_PATH)
		if (!(await document.exists())) {
			return new Response('Not found', { status: 404, headers: NIP05_HEADERS })
		}
		return new Response(document, { headers: NIP05_HEADERS })
	},
	'/api/hello': {
		async GET(_req: BunRouteRequest) {
			return Response.json({
				message: 'Hello, world!',
				method: 'GET',
			})
		},
		async PUT(_req: BunRouteRequest) {
			return Response.json({
				message: 'Hello, world!',
				method: 'PUT',
			})
		},
	},

	'/api/app-pubkey': {
		async GET() {
			return Response.json({
				pubkey: EXPECTED_PUBKEY || null,
			})
		},
	},
	'/s/:slug': withCanonicalHost(async (req) => {
		const slug = req.params.slug ?? ''
		const [catalog, timeMapItems] = await Promise.all([
			getSeoCatalog(serverConfig.relayUrl, {
				waitForFreshMs: 3500,
				shortlinkAdminPubkeys: SHORTLINK_ADMIN_PUBKEYS,
			}),
			getTimeMapCatalogItems(serverConfig.relayUrl, { waitForFreshMs: 2500 }),
		])
		let target = resolveShortlinkTarget(slug, {
			registryBySlug: catalog.shortlinks,
			catalogItems: [...catalog.items, ...timeMapItems],
		})
		// Debounced on-miss refresh so freshly published entities (including kind-37528 Time Maps) resolve within seconds.
		if (!target) {
			const [refreshed, refreshedTimeMaps] = await Promise.all([
				getSeoCatalog(serverConfig.relayUrl, {
					forceRefresh: true,
					waitForFreshMs: 3500,
					shortlinkAdminPubkeys: SHORTLINK_ADMIN_PUBKEYS,
				}),
				getTimeMapCatalogItems(serverConfig.relayUrl, {
					forceRefresh: true,
					waitForFreshMs: 3500,
				}),
			])
			target = resolveShortlinkTarget(slug, {
				registryBySlug: refreshed.shortlinks,
				catalogItems: [...refreshed.items, ...refreshedTimeMaps],
			})
		}
		if (!target) {
			return new Response('Shortlink not found', {
				status: 404,
				headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
			})
		}
		const location = buildShortlinkRedirectLocation(target, new URL(req.url))
		return new Response(null, {
			status: 302,
			headers: {
				Location: location,
				'Cache-Control': 'public, max-age=300',
			},
		})
	}),
}

// Add debug endpoints in development only
if (!isProduction) {
	apiRoutes['/api/debug/pubkey'] = {
		async GET(_req: BunRouteRequest) {
			return Response.json({
				hasPrivateKey: !!APP_PRIVATE_KEY,
				expectedPubkey: EXPECTED_PUBKEY || 'NOT SET',
				nodeEnv: process.env.NODE_ENV,
			})
		},
	}
}
// Start server
;(async () => {
	// Serve static files from public/static/ (stable URLs, no hashing)
	const serveStaticFile = async (req: Request): Promise<Response> => {
		const url = new URL(req.url)
		const staticFile = file(join(process.cwd(), 'public', url.pathname))
		if (await staticFile.exists()) {
			return serveBuiltFile(staticFile, url.pathname)
		}
		return new Response('Not found', { status: 404, headers: getMissingAssetHeaders() })
	}

	if (isProduction) {
		// Pre-warm the public Nostr SEO catalog, kind-37528 Time Map catalog, and operator shortlink registry in the background.
		warmSeoCatalog(serverConfig.relayUrl, SHORTLINK_ADMIN_PUBKEYS)
		warmTimeMapCatalog(serverConfig.relayUrl)

		// Stable public page, entity, OG, and legacy redirect routes (production only).
		const ogRoutes: Record<string, BunRoute> = {
			'/': withCanonicalHost(handleHomeRoute),
			'/tour': withCanonicalHost(handleTourRoute),
			'/browse/:kind': withCanonicalHost(handleBrowseRoute),
			'/person/:id': withCanonicalHost(handlePersonRoute),
			'/in/:atlas': withCanonicalHost((req) => serveNoindexAppShell(req, 'Atlas Lens')),
			'/map/:naddr': withCanonicalHost(handleMapAppRoute),
			'/map/:naddr/comment/:commentId': withCanonicalHost(handleMapAppRoute),
			'/atlas/:naddr': withCanonicalHost(handleAtlasAppRoute),
			'/atlas/:naddr/comment/:commentId': withCanonicalHost(handleAtlasAppRoute),
			'/live/:naddr': withCanonicalHost(handleLiveAppRoute),
			'/live/:naddr/comment/:commentId': withCanonicalHost(handleLiveAppRoute),
			'/timemap/:naddr': withCanonicalHost(handleTimeMapRoute),
			'/timemap/:naddr/comment/:commentId': withCanonicalHost(handleTimeMapRoute),
			'/timemap/:naddr/edit': withCanonicalHost((req) =>
				serveNoindexAppShell(req, 'Edit Time Map'),
			),
			'/geoevent/:naddr': withCanonicalHost(handleGeoEventRoute),
			'/geoevent/:naddr/comment/:commentId': withCanonicalHost(handleGeoEventRoute),
			'/context/:naddr': withCanonicalHost(handleContextRoute),
			'/context/:naddr/comment/:commentId': withCanonicalHost(handleContextRoute),
			'/mapcontext/:naddr': withCanonicalHost(handleContextRoute),
			'/mapcontext/:naddr/comment/:commentId': withCanonicalHost(handleContextRoute),
			'/story/:naddr': withCanonicalHost(handleStoryRoute),
			'/story/:naddr/comment/:commentId': withCanonicalHost(handleStoryRoute),
			'/read/:naddr': withCanonicalHost(handleStoryReadRoute),
			'/read/:naddr/comment/:commentId': withCanonicalHost(handleStoryReadRoute),
			'/sighting/:naddr': withCanonicalHost(handleSightingRoute),
			'/sighting/:naddr/comment/:commentId': withCanonicalHost(handleSightingRoute),
			'/beacon/:naddr': withCanonicalHost(handleBeaconRoute),
			'/beacon/:naddr/comment/:commentId': withCanonicalHost(handleBeaconRoute),
			'/og/image/:type/:naddr/:version': withCanonicalHost(handleOGImageRoute),
			'/og/image/:type/:naddr': withCanonicalHost(handleOGImageRoute),
		}

		// Production: Serve static files from dist/ and public/
		const port = Number.parseInt(process.env.PORT ?? '3000', 10)
		const server = serve({
			port: Number.isFinite(port) ? port : 3000,
			routes: {
				...apiRoutes,
				...ogRoutes,
				'/_a/s.js': withCanonicalHost(handleAnalyticsScript),
				'/_a/c': withCanonicalHost(handleAnalyticsCount),
				// Explicit static file route for stable URLs
				'/static/*': withCanonicalHost(serveStaticFile),
				'/*': async (req) => {
					const redirect = redirectWwwIfNeeded(req)
					if (redirect) return redirect

					const url = new URL(req.url)
					const pathname = url.pathname

					// Try to serve from public/ first (for static assets like /favicon.ico)
					const publicPath = join(process.cwd(), 'public', pathname)
					const publicFile = file(publicPath)

					if (await publicFile.exists()) {
						return serveBuiltFile(publicFile, pathname)
					}

					// Try to serve from dist/ (built assets, including exact /index.html for release health checks)
					const filePath = join(process.cwd(), 'dist', pathname)
					const staticFile = file(filePath)

					if (await staticFile.exists()) {
						return serveBuiltFile(staticFile, pathname)
					}

					// Assets that must NEVER fall through to the SPA index.html: a missing
					// script/wasm/style/xml/txt served as text/html produces opaque failures
					// or invalid crawler responses instead of a clean 404.
					if (isBrowserAssetPath(pathname)) {
						return new Response('Not found', {
							status: 404,
							headers: getMissingAssetHeaders(),
						})
					}

					const classification = classifyFallbackRoute(pathname)
					if (classification.kind === 'noindex-app') {
						return serveNoindexAppShell(req)
					}

					return serveNotFoundAppShell(req)
				},
			},
		})

		console.log(`🚀 Server running at ${server.url} (production)`)
	} else {
		// Development: Use Bun's bundler with HMR
		// Assets in src/assets/ are bundled automatically by Bun
		const index = (await import('./index.html')).default

		// Web Workers (sandbox / ingest / geoJsonParse). Bun's HTML-import dev server
		// does NOT bundle/serve workers spawned via `new Worker(new URL('./x.worker.ts',
		// import.meta.url))` (Bun #17705): `import.meta.url` becomes a file:// source path
		// the browser blocks cross-origin. Spawn sites instead request a stable URL
		// (`/workers/<name>.js`, see workerAssets.ts); here we build that worker on demand
		// and serve it as a JS module. Cached per served-name (the sandbox spawns a fresh
		// Worker PER RUN, so an uncached rebuild-per-spawn would be far too slow).
		const devWorkerCache = new Map<string, Promise<string>>()
		const workerSourceByServedName = new Map<string, string>(
			(Object.keys(WORKER_ASSETS) as WorkerId[]).map((id) => [
				WORKER_ASSETS[id].servedName,
				WORKER_ASSETS[id].sourcePath,
			]),
		)

		const serveDevWorker = async (req: BunRouteRequest): Promise<Response> => {
			const servedName = req.params.name ?? ''
			const sourcePath = workerSourceByServedName.get(servedName)
			if (!sourcePath) {
				return new Response('Unknown worker', {
					status: 404,
					headers: getMissingAssetHeaders(),
				})
			}
			try {
				let pending = devWorkerCache.get(servedName)
				if (!pending) {
					// dev: unminified for readable stack traces.
					pending = buildWorkerSource(sourcePath, false)
					devWorkerCache.set(servedName, pending)
				}
				const js = await pending
				return new Response(js, {
					headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
				})
			} catch (err) {
				devWorkerCache.delete(servedName)
				console.error(`[dev worker] build failed for ${servedName}:`, err)
				return new Response(`/* worker build failed: ${String(err)} */`, {
					status: 500,
					headers: { 'Content-Type': 'text/javascript; charset=utf-8' },
				})
			}
		}

		// The QuickJS code-interpreter sandbox (Phase 4) loads its `.wasm` from a
		// stable root URL. In production `build.ts` emits it to `dist/`; in dev there
		// is no build, so serve it straight from node_modules with the correct MIME.
		const serveQuickjsWasm = (): Response => {
			const wasmFile = file(
				join(
					process.cwd(),
					'node_modules',
					'@jitl',
					'quickjs-wasmfile-release-sync',
					'dist',
					'emscripten-module.wasm',
				),
			)
			return new Response(wasmFile, {
				headers: {
					'Content-Type': 'application/wasm',
					// Cache the fixed wasm blob so a worker (re)spawn never re-downloads it
					// (defence-in-depth against the Phase 4 wasm re-fetch runaway).
					'Cache-Control': 'public, max-age=31536000, immutable',
				},
			})
		}

		const port = Number.parseInt(process.env.PORT ?? '3000', 10)
		const server = serve({
			port: Number.isFinite(port) ? port : 3000,
			routes: {
				...apiRoutes,
				// Serve static files from public/static/ (stable URLs for OG images, etc.)
				'/static/*': serveStaticFile,
				// Web Workers built on demand (Bun dev server doesn't bundle workers itself).
				'/workers/:name': serveDevWorker,
				// QuickJS sandbox WASM (served from node_modules in dev).
				'/emscripten-module.wasm': serveQuickjsWasm,
				// Catch-all for SPA routing (Bun handles assets from src/assets/)
				'/*': index,
			},

			development: {
				hmr: true,
				console: true,
			},
		})

		console.log(`🚀 Server running at ${server.url} (development)`)
	}
})()
