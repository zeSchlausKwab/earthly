import { nip19 } from 'nostr-tools'
import type { FeatureCollection } from 'geojson'
import { ARTICLE_KIND, GEO_EVENT_KIND, TEMPORAL_SIGHTING_KIND } from '../nostr/kinds'
import { getBlobReferences, type GeoBlobReference } from '../nostr/geo-event/helpers'
import { fetchEventFromRelay } from './relayFetch'

export interface GeoFeatureSummary {
	name: string
	description?: string
	geometryType?: string
}

export interface GeoEventOGData {
	eventId: string
	createdAt: number
	authorPubkey?: string
	title: string
	description: string
	image?: string
	tags?: string[]
	featureCount?: number
	featureSummaries?: GeoFeatureSummary[]
	featureCollection?: FeatureCollection
	blobReferences?: GeoBlobReference[]
	bbox?: [number, number, number, number]
}

export interface StoryOGData {
	eventId: string
	createdAt: number
	publishedAt?: number
	authorPubkey?: string
	title: string
	description: string
	markdownBody?: string
	image?: string
	tags?: string[]
	bbox?: [number, number, number, number]
	referencedAddresses: string[]
}

export interface SightingOGData {
	eventId: string
	createdAt: number
	authorPubkey?: string
	title: string
	description: string
	tags?: string[]
	/**
	 * WR-02: the Sighting's NIP-40 `expiration` in epoch MILLISECONDS (or null when
	 * the Sighting never expires). The OG cache carries this so a record cached
	 * while the Sighting was live can be treated as a hard miss once wall-clock
	 * passes the expiry — independent of the cache's stale-while-revalidate window.
	 */
	contentExpiresAt: number | null
}

/**
 * SIGHT-03 / Pitfall P-1 — the OG server fetch is its OWN read path (raw WS REQ,
 * no applesauce cast, no `dropExpired` subscription filter), so it must check the
 * NIP-40 `expiration` tag itself. Returns true when the event carries an
 * `expiration` STRICTLY in the past relative to `now` (epoch seconds, UTC). No
 * tag, or a malformed/non-numeric tag, ⇒ never expired (defensive; mirrors
 * `isExpired` semantics in `@/lib/nostr/expiry`). `now` is injected so the
 * predicate is deterministic and uses epoch seconds, never `Date.now()` ms.
 */
export function isOGEventExpired(event: { tags: string[][] }, now: number): boolean {
	const expiration = readOGExpirationSeconds(event)
	if (expiration === null) return false
	return expiration < now
}

/**
 * Read the NIP-40 `expiration` timestamp (epoch SECONDS, UTC) from an event, or
 * null when there is no tag or the tag is malformed/non-numeric. Uses the same
 * strict `Number(raw)` parse as `isOGEventExpired` (IN-02): trailing garbage ⇒
 * null (treated as "never expires").
 */
export function readOGExpirationSeconds(event: { tags: string[][] }): number | null {
	const expirationTag = event.tags.find((t) => t[0] === 'expiration')
	const raw = expirationTag?.[1]
	if (raw === undefined) return null
	const expiration = Number(raw)
	if (!Number.isFinite(expiration)) return null
	return expiration
}

/**
 * Decode an naddr into its components
 */
export function decodeNaddr(naddr: string): {
	kind: number
	pubkey: string
	identifier: string
	relays?: string[]
} | null {
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr') return null
		return {
			kind: decoded.data.kind,
			pubkey: decoded.data.pubkey,
			identifier: decoded.data.identifier,
			relays: decoded.data.relays,
		}
	} catch {
		return null
	}
}

function parseBbox(raw: string | undefined): [number, number, number, number] | undefined {
	if (!raw) return undefined
	const values = raw.split(',').map((part) => Number(part.trim()))
	if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) {
		return undefined
	}
	const [west, south, east, north] = values as [number, number, number, number]
	if (west > east || south > north) return undefined
	return [west, south, east, north]
}

function samplePreviewFeatures(
	featureCollection: FeatureCollection,
	limit = 600,
): FeatureCollection {
	if (featureCollection.features.length <= limit) return featureCollection
	const step = featureCollection.features.length / limit
	const features = Array.from(
		{ length: limit },
		(_, index) => featureCollection.features[Math.floor(index * step)],
	).filter((feature): feature is FeatureCollection['features'][number] => Boolean(feature))
	return { ...featureCollection, features }
}

/**
 * Fetch geo event data for OG tags
 */
export async function fetchGeoEventOGData(
	naddr: string,
	relayUrl: string,
): Promise<GeoEventOGData | null> {
	const decoded = decodeNaddr(naddr)
	if (!decoded) return null
	if (decoded.kind !== GEO_EVENT_KIND) return null

	const event = await fetchEventFromRelay(relayUrl, {
		kinds: [decoded.kind],
		authors: [decoded.pubkey],
		'#d': [decoded.identifier],
	})

	if (!event) return null

	// Parse the FeatureCollection to get feature count and named feature summaries
	let featureCount = 0
	let title = ''
	let description = ''
	let featureCollection: FeatureCollection | undefined
	const featureSummaries: GeoFeatureSummary[] = []

	try {
		const fc = JSON.parse(event.content) as FeatureCollection & {
			name?: string
			description?: string
		}
		if (fc.type === 'FeatureCollection' && Array.isArray(fc.features)) {
			featureCollection = samplePreviewFeatures(fc)
			featureCount = fc.features.length

			// Try to extract title/description from first feature or collection properties
			if (fc.name) title = fc.name
			if (fc.description) description = fc.description

			// Check for title in the first feature
			if (!title && fc.features[0]?.properties?.name) {
				title = fc.features[0].properties.name
			}

			const seenNames = new Set<string>()
			for (const feature of fc.features) {
				if (featureSummaries.length >= 50) break
				const props = feature?.properties as Record<string, unknown> | null | undefined
				const rawName =
					(typeof props?.name === 'string' && props.name.trim()) ||
					(typeof props?.title === 'string' && props.title.trim()) ||
					(typeof props?.label === 'string' && props.label.trim()) ||
					''
				if (!rawName || seenNames.has(rawName.toLowerCase())) continue
				seenNames.add(rawName.toLowerCase())
				const rawDesc =
					(typeof props?.description === 'string' && props.description.trim()) ||
					(typeof props?.summary === 'string' && props.summary.trim()) ||
					undefined
				featureSummaries.push({
					name: rawName.slice(0, 140),
					...(rawDesc ? { description: rawDesc.slice(0, 240) } : {}),
					...(feature.geometry?.type ? { geometryType: feature.geometry.type } : {}),
				})
			}
		}
	} catch {
		// Invalid JSON content
	}

	const blobReferences = getBlobReferences(event)
	// Look for title tag
	const titleTag = event.tags.find((t) => t[0] === 'title')
	if (titleTag?.[1]) title = titleTag[1]

	// Look for summary/description tag
	const summaryTag = event.tags.find((t) => t[0] === 'summary' || t[0] === 'description')
	if (summaryTag?.[1]) description = summaryTag[1]

	// Use d tag as fallback title
	if (!title) {
		const dTag = event.tags.find((t) => t[0] === 'd')
		if (dTag?.[1]) title = dTag[1]
	}

	// Generate description if not found
	if (!description && featureCount > 0) {
		description = `Geographic dataset with ${featureCount} feature${featureCount !== 1 ? 's' : ''}`
	}

	const tags = Array.from(
		new Set(
			event.tags
				.filter((t) => t[0] === 't' && typeof t[1] === 'string' && t[1].trim().length > 0)
				.map((t) => t[1]!.trim()),
		),
	).slice(0, 20)

	return {
		eventId: event.id,
		createdAt: event.created_at,
		authorPubkey: event.pubkey,
		title: title || 'Geographic Dataset',
		description: description || 'View this geographic dataset on Earthly',
		...(tags.length > 0 ? { tags } : {}),
		featureCount,
		...(featureSummaries.length > 0 ? { featureSummaries } : {}),
		featureCollection,
		blobReferences: blobReferences.length > 0 ? blobReferences : undefined,
		bbox: parseBbox(event.tags.find((tag) => tag[0] === 'bbox')?.[1]),
	}
}

/**
 * Fetch Story (kind 37520) data for OG tags. Reads the NIP-23-style Article
 * content (`title`/`summary`/`image`) out of the event content JSON, falling
 * back to NIP-23 `title`/`summary` tags and the `d` tag.
 */
export async function fetchStoryOGData(
	naddr: string,
	relayUrl: string,
): Promise<StoryOGData | null> {
	const decoded = decodeNaddr(naddr)
	if (!decoded) return null
	if (decoded.kind !== ARTICLE_KIND) return null

	const event = await fetchEventFromRelay(relayUrl, {
		kinds: [decoded.kind],
		authors: [decoded.pubkey],
		'#d': [decoded.identifier],
	})

	if (!event) return null

	let title = ''
	let description = ''
	let image: string | undefined
	let markdownBody: string | undefined
	let publishedAt: number | undefined

	try {
		const content = JSON.parse(event.content) as {
			title?: string
			summary?: string
			image?: string
			content?: string
			publishedAt?: number
		}
		title = content.title ?? ''
		description = content.summary ?? ''
		image = content.image
		if (typeof content.content === 'string' && content.content.trim().length > 0) {
			markdownBody = content.content.slice(0, 80_000)
		}
		if (typeof content.publishedAt === 'number' && Number.isFinite(content.publishedAt)) {
			publishedAt = content.publishedAt
		}
	} catch {
		// Invalid JSON content — fall back to tags below.
	}

	if (!title) {
		const titleTag = event.tags.find((t) => t[0] === 'title')
		if (titleTag?.[1]) title = titleTag[1]
	}
	if (!description) {
		const summaryTag = event.tags.find((t) => t[0] === 'summary')
		if (summaryTag?.[1]) description = summaryTag[1]
	}
	if (!image) {
		const imageTag = event.tags.find((t) => t[0] === 'image')
		if (imageTag?.[1]) image = imageTag[1]
	}

	if (!title) {
		const dTag = event.tags.find((t) => t[0] === 'd')
		if (dTag?.[1]) title = dTag[1]
	}

	const tags = Array.from(
		new Set(
			event.tags
				.filter((t) => t[0] === 't' && typeof t[1] === 'string' && t[1].trim().length > 0)
				.map((t) => t[1]!.trim()),
		),
	).slice(0, 20)

	return {
		eventId: event.id,
		createdAt: event.created_at,
		...(publishedAt !== undefined ? { publishedAt } : {}),
		authorPubkey: event.pubkey,
		title: title || 'Story',
		description: description || 'Read this story on Earthly',
		...(markdownBody ? { markdownBody } : {}),
		image,
		...(tags.length > 0 ? { tags } : {}),
		bbox: parseBbox(event.tags.find((tag) => tag[0] === 'bbox')?.[1]),
		referencedAddresses: event.tags
			.filter((tag) => tag[0] === 'a' && typeof tag[1] === 'string')
			.map((tag) => tag[1] as string),
	}
}

/**
 * Fetch Temporal Sighting (kind 37522) data for OG tags. Reads `title`/
 * `description` out of the event content JSON (a Sighting has `description`, not
 * the Story's `summary`), falling back to `title`/`description` tags and the `d`
 * tag.
 *
 * SIGHT-03 (Pitfall P-1, the easy-miss read path): this is a separate raw-WS read
 * path with no cast/filter, so it INDEPENDENTLY checks the NIP-40 `expiration`
 * tag and returns null for an expired sighting.
 *
 * WR-01 — deletion suppression boundary: unlike the in-app read paths (which run
 * through the applesauce `eventStore` and its `DeleteManager`), this raw fetch does
 * NOT issue a kind-5 companion query, so it cannot independently honor a NIP-09
 * deletion. Deletion suppression for the OG card is DELEGATED TO THE RELAY: a
 * conformant relay stops serving a deleted addressable event, in which case the
 * REQ returns nothing and this function returns null. If the relay has not yet
 * honored an (advisory, best-effort) delete, a not-yet-expired deleted sighting
 * could still render. Expiry is covered here; deletion is the relay's job.
 */
export async function fetchSightingOGData(
	naddr: string,
	relayUrl: string,
): Promise<SightingOGData | null> {
	const decoded = decodeNaddr(naddr)
	if (!decoded) return null
	if (decoded.kind !== TEMPORAL_SIGHTING_KIND) return null

	const event = await fetchEventFromRelay(relayUrl, {
		kinds: [decoded.kind],
		authors: [decoded.pubkey],
		'#d': [decoded.identifier],
	})

	if (!event) return null

	// SIGHT-03 / Pitfall P-1: never render an expired sighting into the OG card.
	if (isOGEventExpired(event, Math.floor(Date.now() / 1000))) return null

	let title = ''
	let description = ''

	try {
		const content = JSON.parse(event.content) as {
			title?: string
			description?: string
		}
		title = content.title ?? ''
		description = content.description ?? ''
	} catch {
		// Invalid JSON content — fall back to tags below.
	}

	if (!title) {
		const titleTag = event.tags.find((t) => t[0] === 'title')
		if (titleTag?.[1]) title = titleTag[1]
	}
	if (!description) {
		const descriptionTag = event.tags.find((t) => t[0] === 'description')
		if (descriptionTag?.[1]) description = descriptionTag[1]
	}

	if (!title) {
		const dTag = event.tags.find((t) => t[0] === 'd')
		if (dTag?.[1]) title = dTag[1]
	}

	// WR-02: carry the NIP-40 expiry (seconds → ms) so the cache can hard-miss an
	// expired record regardless of its SWR window. null ⇒ never expires.
	const expirationSeconds = readOGExpirationSeconds(event)
	const contentExpiresAt = expirationSeconds === null ? null : expirationSeconds * 1000

	const tags = Array.from(
		new Set(
			event.tags
				.filter((t) => t[0] === 't' && typeof t[1] === 'string' && t[1].trim().length > 0)
				.map((t) => t[1]!.trim()),
		),
	).slice(0, 20)

	return {
		eventId: event.id,
		createdAt: event.created_at,
		authorPubkey: event.pubkey,
		title: title || 'Sighting',
		description: description || 'See this sighting on Earthly',
		...(tags.length > 0 ? { tags } : {}),
		contentExpiresAt,
	}
}
