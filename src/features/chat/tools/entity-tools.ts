/**
 * Entity read tool: `read_entity`.
 *
 * `search_entities` returns compact summaries; this is the follow-up read that
 * fetches ONE entity's full content by its naddr (or `kind:pubkey:d`
 * coordinate) — a story's Markdown body, a context/group's content and curated
 * references, a dataset's metadata and feature inventory (or one full feature
 * via `featureId`). Read-only: the write path for entities stays with the
 * user (drafts + manual publish).
 *
 * Resolution order: the in-memory applesauce event store first (already-loaded
 * entities answer instantly), then a one-shot NIP-01 request against the
 * content relays, keeping the newest replaceable version seen.
 */

import { nip19, verifyEvent } from 'nostr-tools'
import type { NostrEvent } from 'nostr-tools'
import type { Subscription } from 'rxjs'
import { eventStore, isEventDeleted, pool, readRelaysFor, relayAuthOptions } from '@/lib/nostr'
import { isExpired } from '@/lib/nostr/expiry'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import {
	extractTaxonomy,
	getBbox,
	getContextRefs,
	getGeohash,
	getReferencedAddresses,
} from '@/lib/nostr/tags'
import {
	formatTemporalRange,
	getTimeMapContent,
	getTimeMapDefaultLanding,
	getTimeMapSlug,
	getTimeMapSteps,
} from '@/lib/nostr/time-map'
import {
	coordinateToNaddrReference,
	parseNostrAddressReference,
	stringifyNostrAddressReference,
} from '@/lib/nostr/references'
import { stringifyGeoReference, type OsmElementType } from '@/lib/geo/reference'
import { getFeatureCallouts, type MapCallout } from '@/lib/geo/callouts'
import type { ToolEntry } from './registry'
import type { Tool } from './types'
import { describeStoryMapContent } from './story-presentation'

const KIND_TO_ENTITY_TYPE: Record<number, string> = {
	[GEO_EVENT_KIND]: 'dataset',
	[MAP_CONTEXT_KIND]: 'group',
	[ARTICLE_KIND]: 'story',
	[LIVE_BEACON_KIND]: 'beacon',
	[TEMPORAL_SIGHTING_KIND]: 'sighting',
	[TIME_MAP_KIND]: 'time-map',
}

const RELAY_TIMEOUT_MS = 10_000
/** Cap on returned long-form body text (story Markdown, descriptions). */
const MAX_BODY_CHARS = 20_000
/** Cap on each Time Map step's Markdown preview returned in `read_entity`. */
const MAX_TIME_MAP_STEP_PREVIEW_CHARS = 500
/** Maximum dataset feature inventory page size. */
const MAX_FEATURE_LIST = 150
/** Cap on a single serialized feature returned via `featureId`. */
const MAX_FEATURE_CHARS = 30_000
/** Keep published inventories informative without reproducing long authored cards. */
const MAX_CALLOUTS_PER_FEATURE = 5
const MAX_DATASET_CALLOUT_SUMMARIES = 60
const MAX_CALLOUT_TEXT_CHARS = 180

// ── reference parsing (exported for tests) ─────────────────────────────

export interface ParsedEntityReference {
	kind: number
	pubkey: string
	identifier: string
	featureId?: string
}

/**
 * Accepts `nostr:naddr1…`, bare `naddr1…`, or a `kind:pubkey:d` coordinate.
 * A trailing percent-encoded `#featureId` fragment is returned to the caller,
 * so a fine-grained mention can be passed directly without duplicating args.
 */
export function parseEntityReference(value: unknown): ParsedEntityReference {
	if (typeof value !== 'string' || !value.trim()) {
		throw new Error('reference must be a non-empty string (naddr or kind:pubkey:d coordinate).')
	}
	let raw = value.trim()
	let featureId: string | undefined
	if (raw.startsWith('nostr:') || raw.startsWith('naddr1')) {
		const parsed = parseNostrAddressReference(raw.startsWith('nostr:') ? raw : `nostr:${raw}`)
		if (parsed) {
			raw = parsed.address
			featureId = parsed.featureId
		}
	}

	if (raw.startsWith('naddr1')) {
		try {
			const decoded = nip19.decode(raw)
			if (decoded.type !== 'naddr') throw new Error('not an naddr')
			const { kind, pubkey, identifier } = decoded.data
			return { kind, pubkey, identifier, ...(featureId ? { featureId } : {}) }
		} catch {
			throw new Error(`Could not decode naddr: ${raw.slice(0, 24)}…`)
		}
	}

	const parts = raw.split(':')
	if (parts.length >= 3) {
		const kind = Number.parseInt(parts[0] ?? '', 10)
		const pubkey = parts[1] ?? ''
		const identifier = parts.slice(2).join(':')
		if (Number.isFinite(kind) && pubkey && identifier) {
			return { kind, pubkey, identifier }
		}
	}
	throw new Error(
		'reference must be an naddr (nostr:naddr1…) or a kind:pubkey:d coordinate string.',
	)
}

// ── relay fetch ────────────────────────────────────────────────────────

export function fetchLatestByCoordinate(
	ref: ParsedEntityReference,
	signal?: AbortSignal,
	options: { refresh?: boolean } = {},
): Promise<NostrEvent | null> {
	signal?.throwIfAborted()
	const cached = eventStore.getReplaceable(ref.kind, ref.pubkey, ref.identifier)
	if (cached && !options.refresh) return Promise.resolve(cached)

	return new Promise((resolve, reject) => {
		let latest: NostrEvent | null = cached ?? null
		let settled = false
		let timer: ReturnType<typeof setTimeout> | undefined
		let sub: Subscription | undefined
		const newer = (candidate: NostrEvent, prior: NostrEvent | null) =>
			!prior ||
			candidate.created_at > prior.created_at ||
			(candidate.created_at === prior.created_at && candidate.id < prior.id)
		const cleanup = () => {
			if (timer) clearTimeout(timer)
			sub?.unsubscribe()
			signal?.removeEventListener('abort', abort)
		}

		const settle = () => {
			if (settled) return
			settled = true
			cleanup()
			// Another read may have ingested a newer source while this query was pending.
			const current = eventStore.getReplaceable(ref.kind, ref.pubkey, ref.identifier)
			if (current && newer(current, latest)) latest = current
			if (latest && !isEventDeleted(latest)) eventStore.add(latest)
			resolve(eventStore.getReplaceable(ref.kind, ref.pubkey, ref.identifier) ?? null)
		}
		const abort = () => {
			if (settled) return
			settled = true
			cleanup()
			reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'))
		}

		signal?.addEventListener('abort', abort, { once: true })
		try {
			sub = pool
				.request(
					readRelaysFor('content'),
					{
						kinds: [ref.kind],
						authors: [ref.pubkey],
						'#d': [ref.identifier],
					},
					{ ...relayAuthOptions(), timeout: 10_000 },
				)
				.subscribe({
					next: (event: NostrEvent) => {
						if (settled) return
						try {
							if (
								event.kind === ref.kind &&
								event.pubkey === ref.pubkey &&
								event.tags.find((tag) => tag[0] === 'd')?.[1] === ref.identifier &&
								verifyEvent(structuredClone(event)) &&
								newer(event, latest)
							)
								latest = event
						} catch {
							// Malformed or unrelated relay results cannot replace a known source.
						}
					},
					complete: settle,
					error: settle,
				})
			if (settled) sub.unsubscribe()
			else timer = setTimeout(settle, RELAY_TIMEOUT_MS)
		} catch {
			settle()
		}
		if (signal?.aborted) abort()
	})
}

// ── result shaping ─────────────────────────────────────────────────────

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

function truncate(text: string, max: number): { text: string; truncated: boolean } {
	if (text.length <= max) return { text, truncated: false }
	return { text: `${text.slice(0, max)}…`, truncated: true }
}

function compactCallout(callout: MapCallout) {
	const text = truncate(callout.text, MAX_CALLOUT_TEXT_CHARS)
	return {
		id: callout.id,
		...(callout.title ? { title: callout.title } : {}),
		text: text.text,
		...(text.truncated ? { textTruncated: true } : {}),
		...(callout.media?.length ? { mediaCount: callout.media.length } : {}),
		...(callout.placement?.side ? { placementSide: callout.placement.side } : {}),
	}
}

function toMentions(coordinates: string[]): string[] {
	return coordinates
		.map((coordinate) => coordinateToNaddrReference(coordinate))
		.filter((value): value is string => Boolean(value))
}

function parseContentJson(event: NostrEvent): Record<string, unknown> {
	try {
		const parsed = JSON.parse(event.content) as unknown
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>
		}
	} catch {
		// fall through — tags still describe the entity
	}
	return {}
}

interface GeoJsonFeatureLike {
	id?: unknown
	properties?: Record<string, unknown> | null
	geometry?: { type?: string } | null
}

const OMITTED_INVENTORY_PROPERTIES = new Set([
	'color',
	'fillColor',
	'fillOpacity',
	'strokeColor',
	'strokeOpacity',
	'strokeWidth',
	'displayIcon',
	'label',
])

function compactFeatureProperties(
	properties: Record<string, unknown> | null | undefined,
): Record<string, string | number | boolean> | undefined {
	if (!properties) return undefined
	const entries = Object.entries(properties).flatMap(([key, value]) => {
		if (OMITTED_INVENTORY_PROPERTIES.has(key)) return []
		if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
			return []
		}
		return [[key, value] as const]
	})
	return entries.length > 0 ? Object.fromEntries(entries.slice(0, 8)) : undefined
}

function osmReferenceForFeature(feature: GeoJsonFeatureLike): string | undefined {
	const properties = feature.properties
	const direct = [feature.id, properties?.osmRef, properties?.osm_ref, properties?.['@id']]
	for (const candidate of direct) {
		if (typeof candidate !== 'string' && typeof candidate !== 'number') continue
		const match = String(candidate).match(/^(node|way|relation)[/:](\d+)$/i)
		if (!match?.[1] || !match[2]) continue
		return stringifyGeoReference({
			kind: 'osm',
			elementType: match[1].toLowerCase() as OsmElementType,
			id: match[2],
		})
	}
	return undefined
}

function shapeDataset(
	event: NostrEvent,
	featureId: string | undefined,
	datasetMention: string | null,
	page: { offset: number; limit: number },
): Record<string, unknown> {
	let collection: { name?: unknown; description?: unknown; features?: unknown } = {}
	try {
		collection = JSON.parse(event.content) as typeof collection
	} catch {
		// malformed content — report what tags carry
	}
	const features = Array.isArray(collection.features)
		? (collection.features as GeoJsonFeatureLike[])
		: []

	const blobScopes = event.tags
		.filter((tag) => tag[0] === 'blob')
		.map((tag) => tag[1])
		.filter((scope): scope is string => Boolean(scope))

	if (featureId) {
		const feature = features.find((f) => f.id === featureId || f.properties?.id === featureId)
		if (!feature) {
			return {
				featureId,
				feature: null,
				note:
					blobScopes.length > 0
						? 'Feature not found inline; this dataset stores some geometry in external blobs.'
						: 'Feature not found in this dataset.',
			}
		}
		const serialized = truncate(JSON.stringify(feature), MAX_FEATURE_CHARS)
		return {
			featureId,
			feature: serialized.text,
			featureTruncated: serialized.truncated,
		}
	}

	const parsedDatasetMention = parseNostrAddressReference(datasetMention)
	let calloutCount = 0
	let calloutFeatureCount = 0
	for (const feature of features) {
		const featureCallouts = getFeatureCallouts({ properties: feature.properties ?? null })
		if (featureCallouts.length === 0) continue
		calloutCount += featureCallouts.length
		calloutFeatureCount += 1
	}
	let returnedCalloutSummaries = 0
	const inventory = features.slice(page.offset, page.offset + page.limit).map((feature, index) => {
		const id =
			typeof feature.id === 'string' || typeof feature.id === 'number'
				? String(feature.id)
				: String(page.offset + index)
		const pointCoordinates =
			feature.geometry?.type === 'Point' &&
			Array.isArray((feature.geometry as { coordinates?: unknown }).coordinates)
				? (feature.geometry as { coordinates: unknown[] }).coordinates.slice(0, 2)
				: undefined
		const featureCallouts = getFeatureCallouts({ properties: feature.properties ?? null })
		const availableCalloutSummaries = Math.max(
			0,
			MAX_DATASET_CALLOUT_SUMMARIES - returnedCalloutSummaries,
		)
		const summarizedCallouts = featureCallouts.slice(
			0,
			Math.min(MAX_CALLOUTS_PER_FEATURE, availableCalloutSummaries),
		)
		returnedCalloutSummaries += summarizedCallouts.length
		return {
			id,
			name: str(feature.properties?.name),
			geometry: feature.geometry?.type ?? 'Unknown',
			displayIcon: str(feature.properties?.displayIcon),
			...(parsedDatasetMention
				? {
						reference: stringifyNostrAddressReference({
							address: parsedDatasetMention.address,
							featureId: id,
						}),
					}
				: {}),
			...(osmReferenceForFeature(feature) ? { osmReference: osmReferenceForFeature(feature) } : {}),
			...(pointCoordinates ? { coordinates: pointCoordinates } : {}),
			...(compactFeatureProperties(feature.properties)
				? { properties: compactFeatureProperties(feature.properties) }
				: {}),
			...(featureCallouts.length > 0
				? {
						calloutCount: featureCallouts.length,
						callouts: summarizedCallouts.map(compactCallout),
						calloutsTruncated: summarizedCallouts.length < featureCallouts.length,
					}
				: {}),
		}
	})

	return {
		name: str(collection.name),
		description: str(collection.description),
		featureCount: features.length,
		calloutCount,
		calloutFeatureCount,
		features: inventory,
		featuresTruncated: inventory.length < features.length,
		offset: page.offset,
		limit: page.limit,
		nextOffset:
			page.offset + inventory.length < features.length ? page.offset + inventory.length : null,
		...(blobScopes.length > 0
			? { externalBlobs: blobScopes, note: 'Some geometry lives in external blobs (not inline).' }
			: {}),
	}
}

function shapeStory(event: NostrEvent): Record<string, unknown> {
	const content = parseContentJson(event)
	const body = str(content.content) ?? ''
	const truncated = truncate(body, MAX_BODY_CHARS)
	const presentationTruncated = (JSON.stringify(content.presentation)?.length ?? 0) > MAX_BODY_CHARS
	return {
		title: str(content.title),
		summary: str(content.summary),
		image: str(content.image),
		publishedAt: typeof content.publishedAt === 'number' ? content.publishedAt : undefined,
		markdown: truncated.text,
		markdownTruncated: truncated.truncated,
		presentation: presentationTruncated ? undefined : content.presentation,
		presentationTruncated,
		mapAuthoring: describeStoryMapContent(content.presentation, body),
		...(truncated.truncated || presentationTruncated
			? {
					editHint:
						'Use read_story_draft with this Story reference for the complete body and opening presentation before editing.',
				}
			: {}),
		referencedMentions: toMentions(getReferencedAddresses(event)),
	}
}

function shapeGroup(event: NostrEvent): Record<string, unknown> {
	const content = parseContentJson(event)
	const description = str(content.description)
	const truncated = description ? truncate(description, MAX_BODY_CHARS) : undefined
	return {
		name: str(content.name),
		description: truncated?.text,
		descriptionTruncated: truncated?.truncated ?? false,
		// Both content generations of kind 37518 in the wild: legacy MapContext
		// (contextUse/validationMode) and SPEC-v2 Group (governance).
		governance: str(content.governance),
		contextUse: str(content.contextUse),
		validationMode: str(content.validationMode),
		geometryConstraints: content.geometryConstraints,
		hasSchema: Boolean(content.schema),
		curatedMentions: toMentions(getReferencedAddresses(event)),
		attachedContextRefs: getContextRefs(event),
	}
}

function shapeTimeMap(event: NostrEvent): Record<string, unknown> {
	const content = getTimeMapContent(event)
	const steps = getTimeMapSteps(event)
	const defaultLanding = getTimeMapDefaultLanding(event)
	const slug = getTimeMapSlug(event)
	let anyStepTruncated = false

	const stepInventory = steps.map((step) => {
		const preview = truncate(step.content ?? '', MAX_TIME_MAP_STEP_PREVIEW_CHARS)
		if (preview.truncated) anyStepTruncated = true
		return {
			id: step.id,
			at: step.at,
			...(step.end ? { end: step.end } : {}),
			formattedDate: formatTemporalRange(step.at, step.end),
			...(step.label ? { label: step.label } : {}),
			layers: step.layers,
			...(step.baseLayerOverrides ? { baseLayerOverrides: step.baseLayerOverrides } : {}),
			...(step.camera ? { camera: step.camera } : {}),
			content: preview.text,
			contentChars: (step.content ?? '').length,
			...(preview.truncated ? { contentTruncated: true } : {}),
		}
	})

	return {
		title: content.title,
		...(content.summary ? { summary: content.summary } : {}),
		...(content.image ? { image: content.image } : {}),
		...(slug ? { slug } : {}),
		defaultLanding,
		...(content.initialView ? { initialView: content.initialView } : {}),
		baseLayers: content.baseLayers ?? [],
		stepCount: steps.length,
		steps: stepInventory,
		...(anyStepTruncated
			? {
					readHint:
						'Use read_time_map with this reference (and optional step or at filter) to inspect full step Markdown.',
				}
			: {}),
		referencedMentions: toMentions(getReferencedAddresses(event)),
		attachedContextRefs: getContextRefs(event),
	}
}

function shapeTimestamped(event: NostrEvent): Record<string, unknown> {
	const content = parseContentJson(event)
	const description = str(content.description)
	const truncated = description ? truncate(description, MAX_BODY_CHARS) : undefined
	return {
		title: str(content.title) ?? str(content.label),
		description: truncated?.text,
		descriptionTruncated: truncated?.truncated ?? false,
	}
}

// ── schema ─────────────────────────────────────────────────────────────

const readEntitySchema: Tool = {
	type: 'function',
	function: {
		name: 'read_entity',
		description:
			"Fetch ONE Earthly entity's content and structured taxonomy { hashtags, topics, regions, roles } by reference — use after search_entities (which only returns summaries) or when the user attaches/mentions an entity. Accepts an naddr (nostr:naddr1…), including an encoded #featureId selector, or a kind:pubkey:d coordinate. Returns Story Markdown, opening presentation, inline-view diagnostics and referenced mentions (read_story_draft provides a complete editable copy if truncated), a Time Map's (kind 37528) metadata, defaultLanding, baseLayers, and chronological step inventory with id, at, end, label, layers, and content preview, a group/context's content and curated references, or a dataset's metadata and feature inventory. Dataset inventory rows include ready-to-cite fine-grained references, OSM references when present, Point coordinates, compact semantic properties, and bounded summaries of existing map callouts. Page the inventory using nextOffset and the same reference plus revisionId; stop when nextOffset is null. Pages contain at most 150 features. An explicit featureId overrides the selector in reference.",
		parameters: {
			type: 'object',
			properties: {
				reference: {
					type: 'string',
					description:
						"The entity reference: 'nostr:naddr1…', bare 'naddr1…', or 'kind:pubkey:d' coordinate.",
				},
				featureId: {
					type: 'string',
					description:
						'Datasets only: return this single feature (full geometry + properties) instead of the feature inventory.',
				},
				refresh: {
					type: 'boolean',
					description:
						'Query the configured content relays for the newest signed revision even when cached (default false). Use before rebasing a retained edit; revisionId still guards inventory pages.',
				},
				offset: {
					type: 'integer',
					minimum: 0,
					description:
						'Dataset inventory page offset (default 0). A nonzero offset requires revisionId from the first page.',
				},
				limit: {
					type: 'integer',
					minimum: 1,
					maximum: MAX_FEATURE_LIST,
					description: 'Dataset inventory page size (default and maximum 150).',
				},
				revisionId: {
					type: 'string',
					pattern: '^[0-9a-f]{64}$',
					description:
						'Exact revisionId returned by an earlier read. Required for later inventory pages; a changed revision fails instead of mixing inventories.',
				},
			},
			required: ['reference'],
		},
	},
}

// ── registration ───────────────────────────────────────────────────────

export function registerEntityTools(register: (entry: ToolEntry) => void): void {
	register({
		name: 'read_entity',
		kind: 'host-builtin',
		schema: readEntitySchema,
		handler: async (args, context) => {
			const ref = parseEntityReference(args.reference)
			const type = KIND_TO_ENTITY_TYPE[ref.kind]
			if (!type) {
				throw new Error(
					`Unsupported kind ${ref.kind}. Supported: ${Object.entries(KIND_TO_ENTITY_TYPE)
						.map(([kind, name]) => `${name} (${kind})`)
						.join(', ')}.`,
				)
			}

			const event = await fetchLatestByCoordinate(ref, context?.signal, {
				refresh: args.refresh === true,
			})
			if (!event) {
				return {
					ok: false,
					error: 'not_found',
					message:
						'No event found for this reference on the content relays (it may be unpublished, deleted, or on another relay).',
				}
			}
			// SPEC §10: expired beacons/sightings never reach the model.
			if (isExpired(event, Math.floor(Date.now() / 1000))) {
				return { ok: false, error: 'expired', message: 'This entity has expired.' }
			}
			if (args.revisionId !== undefined && args.revisionId !== event.id) {
				return {
					ok: false,
					error: 'stale_revision',
					message: 'The published entity changed. Read its first page again before continuing.',
				}
			}

			const featureId = typeof args.featureId === 'string' ? args.featureId : ref.featureId
			const coordinate = `${ref.kind}:${ref.pubkey}:${ref.identifier}`
			const mention = coordinateToNaddrReference(coordinate)
			let shaped: Record<string, unknown>
			if (ref.kind === GEO_EVENT_KIND) {
				const offset = args.offset ?? 0
				const limit = args.limit ?? MAX_FEATURE_LIST
				if (
					!Number.isSafeInteger(offset) ||
					Number(offset) < 0 ||
					!Number.isSafeInteger(limit) ||
					Number(limit) < 1 ||
					Number(limit) > MAX_FEATURE_LIST
				)
					throw new Error(
						'Dataset inventory offset must be a nonnegative integer and limit must be between 1 and 150.',
					)
				if (!featureId && Number(offset) > 0 && args.revisionId === undefined)
					throw new Error(
						'Use revisionId from the first inventory page when reading a nonzero offset.',
					)
				shaped = shapeDataset(event, featureId, mention, {
					offset: Number(offset),
					limit: Number(limit),
				})
			} else if (ref.kind === ARTICLE_KIND) {
				shaped = shapeStory(event)
			} else if (ref.kind === MAP_CONTEXT_KIND) {
				shaped = shapeGroup(event)
			} else if (ref.kind === TIME_MAP_KIND) {
				shaped = shapeTimeMap(event)
			} else {
				shaped = shapeTimestamped(event)
			}

			const fullTaxonomy = extractTaxonomy(event)
			const taxonomy = {
				hashtags: [...fullTaxonomy.hashtags],
				topics: [...fullTaxonomy.topics],
				regions: [...fullTaxonomy.regions],
				roles: [...fullTaxonomy.roles],
			}
			const labels = fullTaxonomy.categories
			return {
				ok: true,
				type,
				coordinate,
				mention,
				author: event.pubkey,
				updatedAt: event.created_at,
				revisionId: event.id,
				...(getBbox(event) ? { bbox: getBbox(event) } : {}),
				...(getGeohash(event) ? { geohash: getGeohash(event) } : {}),
				hashtags: taxonomy.hashtags,
				topics: taxonomy.topics,
				regions: taxonomy.regions,
				roles: taxonomy.roles,
				taxonomy,
				...(labels.length > 0 ? { labels } : {}),
				...shaped,
			}
		},
	})
}
