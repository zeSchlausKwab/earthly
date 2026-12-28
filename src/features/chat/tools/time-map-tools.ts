/**
 * Time Map (`kind 37528`) AI/Chat & WebMCP tools (Phase B.4):
 * - `read_time_map`
 * - `write_time_map_draft`
 * - `upsert_time_map_step`
 * - `remove_time_map_step`
 * - `publish_time_map`
 *
 * Provides strictly validated creation, step editing, inspection, and publishing
 * for chronological Time Map series (EDTF/ISO-8601 temporal keys, kind-37515
 * layer validation, hybrid NIP-32 + #t taxonomy, and child 37515 snapshot
 * auto-inheritance with `["l", "snapshot", "earthly:role"]` + `["a", "37528:<pk>:<d>"]`).
 */

import type { FeatureCollection } from 'geojson'
import { nip19, type NostrEvent } from 'nostr-tools'
import { accounts, eventStore, publish } from '@/lib/nostr'
import { generateShortDTag } from '@/lib/nostr/dTag'
import { isExpired } from '@/lib/nostr/expiry'
import { GeoDatasetFactory } from '@/lib/nostr/geo-event/datasetFactory'
import { GEO_EVENT_KIND, MAP_CONTEXT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	coordinateToNaddrReference,
	naddrToCoordinate,
	parseNostrAddressReference,
	setAddressReferenceTags,
} from '@/lib/nostr/references'
import { noteSessionPublish } from '@/lib/nostr/sessionPublishes'
import {
	extractTaxonomy,
	getBbox,
	getContextRefs,
	getGeohash,
	getReferencedAddresses,
} from '@/lib/nostr/tags'
import {
	TIME_MAP_CONTENT_VERSION,
	TimeMapFactory,
	compareTemporalKeys,
	formatTemporalRange,
	getTimeMapContent,
	getTimeMapDefaultLanding,
	getTimeMapId,
	getTimeMapSlug,
	getTimeMapSteps,
	isTimeMap,
	isValidTemporalKey,
	isValidTimeMapContent,
	resolveTimeMapStep,
	sortTimeMapSteps,
	type TimeMapContentV1,
	type TimeMapEvent,
	type TimeMapLanding,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import {
	isStablePresentationId,
	parseMapPresentation,
	parseMapPresentationCamera,
	parseMapPresentationSource,
	parseStoryViewLayerPatch,
	type MapPresentationCameraV1,
	type MapPresentationLayerV1,
	type StoryViewLayerPatchV1,
} from '@/lib/map-presentation'
import { readScopedStorage, writeScopedStorage } from '@/features/geo-editor/store/persistence'
import { useEditorStore } from '@/features/geo-editor/store'
import {
	buildFeatureCollection,
	serializeBlobReferences,
} from '@/features/geo-editor/datasetDraftPayload'
import { draftContentFingerprint } from '@/features/geo-editor/draftContent'
import {
	publishCapturedPublicDataset,
	type TimeMapSnapshotInheritance,
} from '@/features/chat/referencePublishing/publishCapturedDataset'
import { fetchLatestByCoordinate, parseEntityReference } from './entity-tools'
import type { ToolEntry } from './registry'
import {
	EARTHLY_TOPIC_VOCAB_TEXT,
	TAXONOMY_AUTHORING_SCHEMA_PROPERTIES,
	applyTaxonomyToFactory,
	compactEventTaxonomy,
	mergeTaxonomies,
	normalizeTaxonomyInput,
	publicTaxonomyWarning,
	type NormalizedTaxonomy,
} from './taxonomy'
import type { Tool, ToolExecutionContext, ToolJsonSchema } from './types'

const TIME_MAP_DRAFTS_STORAGE_KEY = 'earthly:time-map:drafts:v1'
const MAX_TITLE_CHARS = 300
const MAX_SUMMARY_CHARS = 2_000
const MAX_URL_CHARS = 2_000
const MAX_STEP_CONTENT_CHARS = 100_000
const MAX_STEP_LABEL_CHARS = 300
const MAX_STEPS = 500
const MAX_LAYERS_PER_GROUP = 40
const MAX_STEP_INVENTORY_PREVIEW_CHARS = 800

export interface TimeMapDraft {
	draftKey: string
	sourceCoordinate?: string
	sourceRevisionId?: string
	dTag?: string
	slug?: string
	title: string
	summary?: string
	image?: string
	defaultLanding: TimeMapLanding
	initialView?: MapPresentationCameraV1
	baseLayers: MapPresentationLayerV1[]
	steps: TimeMapStepV1[]
	topics: string[]
	regions: string[]
	hashtags: string[]
	contextRefs: string[]
	publication?: {
		coordinate: string
		mention: string
		eventId: string
		publishedAt: number
	}
	updatedAt: number
}

export interface TimeMapToolDependencies {
	publishEvent?: typeof publish
	publishDataset?: typeof publishCapturedPublicDataset
	fetchByCoordinate?: typeof fetchLatestByCoordinate
}

// ── local draft storage (pubkey-scoped) ────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === 'string' && item.length > 0)
		: []
}

function readDraftMap(pubkey?: string | null): Record<string, TimeMapDraft> {
	const parsed = readScopedStorage<unknown>(TIME_MAP_DRAFTS_STORAGE_KEY, null, pubkey)
	if (!isRecord(parsed)) return {}
	const out: Record<string, TimeMapDraft> = {}
	for (const [key, raw] of Object.entries(parsed)) {
		if (!isRecord(raw) || typeof raw.title !== 'string') continue
		out[key] = {
			draftKey: typeof raw.draftKey === 'string' && raw.draftKey ? raw.draftKey : key,
			...(typeof raw.sourceCoordinate === 'string'
				? { sourceCoordinate: raw.sourceCoordinate }
				: {}),
			...(typeof raw.sourceRevisionId === 'string'
				? { sourceRevisionId: raw.sourceRevisionId }
				: {}),
			...(typeof raw.dTag === 'string' ? { dTag: raw.dTag } : {}),
			...(typeof raw.slug === 'string' ? { slug: raw.slug } : {}),
			title: raw.title,
			...(typeof raw.summary === 'string' ? { summary: raw.summary } : {}),
			...(typeof raw.image === 'string' ? { image: raw.image } : {}),
			defaultLanding: raw.defaultLanding === 'first' ? 'first' : 'latest',
			...(isRecord(raw.initialView)
				? { initialView: raw.initialView as unknown as MapPresentationCameraV1 }
				: {}),
			baseLayers: Array.isArray(raw.baseLayers)
				? (raw.baseLayers as MapPresentationLayerV1[])
				: [],
			steps: Array.isArray(raw.steps)
				? sortTimeMapSteps(raw.steps as TimeMapStepV1[])
				: [],
			topics: stringArray(raw.topics),
			regions: stringArray(raw.regions),
			hashtags: stringArray(raw.hashtags),
			contextRefs: stringArray(raw.contextRefs),
			...(isRecord(raw.publication) &&
			typeof raw.publication.coordinate === 'string' &&
			typeof raw.publication.mention === 'string' &&
			typeof raw.publication.eventId === 'string' &&
			typeof raw.publication.publishedAt === 'number'
				? {
						publication: {
							coordinate: raw.publication.coordinate,
							mention: raw.publication.mention,
							eventId: raw.publication.eventId,
							publishedAt: raw.publication.publishedAt,
						},
					}
				: {}),
			updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
		}
	}
	return out
}

export function listTimeMapDrafts(pubkey?: string | null): TimeMapDraft[] {
	return Object.values(readDraftMap(pubkey)).sort((a, b) => b.updatedAt - a.updatedAt)
}

export function readTimeMapDraft(draftKey: string, pubkey?: string | null): TimeMapDraft | null {
	return readDraftMap(pubkey)[draftKey] ?? null
}

export function writeTimeMapDraft(
	draftKey: string,
	draft: Omit<TimeMapDraft, 'draftKey' | 'updatedAt'> &
		Partial<Pick<TimeMapDraft, 'draftKey' | 'updatedAt'>>,
	pubkey?: string | null,
): TimeMapDraft {
	const map = readDraftMap(pubkey)
	const next: TimeMapDraft = {
		...draft,
		draftKey,
		steps: sortTimeMapSteps(draft.steps),
		updatedAt: draft.updatedAt ?? Date.now(),
	}
	map[draftKey] = next
	writeScopedStorage(TIME_MAP_DRAFTS_STORAGE_KEY, map, pubkey)
	return next
}

export function clearTimeMapDraft(draftKey: string, pubkey?: string | null): void {
	const map = readDraftMap(pubkey)
	if (!(draftKey in map)) return
	delete map[draftKey]
	writeScopedStorage(TIME_MAP_DRAFTS_STORAGE_KEY, map, pubkey)
}

// ── strict Time Map validators ─────────────────────────────────────────

function boundedString(value: unknown, field: string, max: number, required = false): string {
	if (typeof value !== 'string') throw new Error(`${field} must be a string.`)
	if (value.length > max) throw new Error(`${field} exceeds ${max} characters.`)
	if (required && !value.trim()) throw new Error(`${field} must be a non-empty string.`)
	return value
}

/**
 * Normalize and validate a kind-37515 Map source reference for Time Map layers.
 * Accepts `37515:<64-hex-pubkey>:<d-tag>`, `nostr:naddr1…`, or bare `naddr1…`
 * encoding kind 37515. Rejects all other kinds or malformed references.
 */
export function normalizeTimeMapLayerSource(raw: unknown, field = 'layer.source'): string {
	if (typeof raw !== 'string' || !raw.trim()) {
		throw new Error(
			`${field} must be a published kind-37515 Map coordinate (37515:<64-hex-pubkey>:<d-tag>) or naddr.`,
		)
	}
	const trimmed = raw.trim()
	let candidate = trimmed
	if (trimmed.startsWith('nostr:') || trimmed.startsWith('naddr1')) {
		const parsedRef = parseNostrAddressReference(
			trimmed.startsWith('nostr:') ? trimmed : `nostr:${trimmed}`,
		)
		const coord = parsedRef ? naddrToCoordinate(parsedRef.address) : null
		if (!coord) {
			throw new Error(`${field} contains an invalid naddr reference: ${trimmed.slice(0, 32)}`)
		}
		candidate = coord
	}
	const parsed = parseMapPresentationSource(candidate)
	if (!parsed || parsed.kind !== GEO_EVENT_KIND) {
		throw new Error(
			`${field} must reference a published kind-${GEO_EVENT_KIND} Map (37515:<64-hex-pubkey>:<d-tag>), got ${JSON.stringify(trimmed)}.`,
		)
	}
	return parsed.coordinate
}

const ALLOWED_LAYER_KEYS = new Set([
	'id',
	'source',
	'featureIds',
	'visible',
	'opacityMultiplier',
	'style',
])

export function validateTimeMapLayers(
	raw: unknown,
	fieldName: string,
): MapPresentationLayerV1[] {
	if (!Array.isArray(raw)) {
		throw new Error(`${fieldName} must be an array of kind-37515 Map layer objects.`)
	}
	if (raw.length > MAX_LAYERS_PER_GROUP) {
		throw new Error(`${fieldName} cannot exceed ${MAX_LAYERS_PER_GROUP} layers.`)
	}
	const normalizedInputs = raw.map((item, index) => {
		if (!isRecord(item)) {
			throw new Error(`${fieldName}[${index}] must be a layer object with { id, source }.`)
		}
		const unknownKeys = Object.keys(item).filter((key) => !ALLOWED_LAYER_KEYS.has(key))
		if (unknownKeys.length > 0) {
			throw new Error(
				`${fieldName}[${index}] contains unsupported fields: ${unknownKeys.join(', ')}.`,
			)
		}
		const source = normalizeTimeMapLayerSource(item.source, `${fieldName}[${index}].source`)
		return { ...item, source }
	})

	const parsed = parseMapPresentation({ version: 1, layers: normalizedInputs })
	if (parsed.status !== 'valid' || parsed.issues.length > 0) {
		const details =
			parsed.status === 'valid'
				? parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
				: parsed.status === 'invalid'
					? parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
					: 'invalid layers array'
		throw new Error(`${fieldName} is invalid: ${details}`)
	}
	if (parsed.value.layers.length !== raw.length) {
		throw new Error(`${fieldName} contains duplicate or invalid layers.`)
	}
	return parsed.value.layers.map((layer) => structuredClone(layer))
}

export function validateTimeMapCamera(
	raw: unknown,
	fieldName: string,
): MapPresentationCameraV1 | undefined {
	if (raw === undefined || raw === null) return undefined
	const parsed = parseMapPresentationCamera(raw)
	if (!parsed.value || parsed.issues.length > 0) {
		const details = parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
		throw new Error(`${fieldName} must be a valid camera { center: [lon, lat], zoom, bearing?, pitch? }: ${details}`)
	}
	return structuredClone(parsed.value)
}

export function validateTimeMapBaseLayerOverrides(
	raw: unknown,
	baseLayers: readonly MapPresentationLayerV1[],
	fieldName = 'baseLayerOverrides',
): Record<string, StoryViewLayerPatchV1> | undefined {
	if (raw === undefined || raw === null) return undefined
	if (!isRecord(raw)) {
		throw new Error(`${fieldName} must be an object mapping base layer ids to style/visibility patches.`)
	}
	const knownIds = new Set(baseLayers.map((layer) => layer.id))
	const out: Record<string, StoryViewLayerPatchV1> = {}
	for (const [layerId, patchRaw] of Object.entries(raw)) {
		if (!isStablePresentationId(layerId)) {
			throw new Error(`${fieldName} has an invalid layer id: ${JSON.stringify(layerId)}.`)
		}
		if (baseLayers.length > 0 && !knownIds.has(layerId)) {
			throw new Error(
				`${fieldName} references unknown base layer ${JSON.stringify(layerId)}. Known baseLayers: ${[...knownIds].join(', ')}.`,
			)
		}
		const parsed = parseStoryViewLayerPatch(patchRaw)
		if (parsed.issues.length > 0 || !parsed.value) {
			const details = parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
			throw new Error(`${fieldName}.${layerId} is invalid: ${details}`)
		}
		out[layerId] = structuredClone(parsed.value)
	}
	return Object.keys(out).length > 0 ? out : undefined
}

export function validateTimeMapStep(
	raw: unknown,
	baseLayers: readonly MapPresentationLayerV1[],
	existingStep: TimeMapStepV1 | null = null,
): TimeMapStepV1 {
	if (!isRecord(raw)) {
		throw new Error('Step must be an object with { id, at, layers, content }.')
	}
	const idRaw = Object.hasOwn(raw, 'id') ? raw.id : existingStep?.id
	if (typeof idRaw !== 'string' || !isStablePresentationId(idRaw.trim())) {
		throw new Error(
			`Step id must be a URL-safe stable identifier (alphanumeric, '-', '_'), got ${JSON.stringify(idRaw)}.`,
		)
	}
	const id = idRaw.trim()

	const atRaw = Object.hasOwn(raw, 'at') && raw.at !== undefined ? raw.at : existingStep?.at
	if (typeof atRaw !== 'string' || !isValidTemporalKey(atRaw.trim())) {
		throw new Error(
			`Invalid EDTF/ISO-8601 timestamp for 'at': ${JSON.stringify(atRaw)}. Expected [-]YYYY[-MM[-DD[THH:MM[:SS]Z]]] (e.g. "-0044", "1618", "1618-05", "2026-12-27", "2026-12-27T14:00Z").`,
		)
	}
	const at = atRaw.trim()

	let end: string | undefined = existingStep?.end
	if (Object.hasOwn(raw, 'end')) {
		if (raw.end === null || raw.end === undefined || raw.end === '') {
			end = undefined
		} else if (typeof raw.end !== 'string' || !isValidTemporalKey(raw.end.trim())) {
			throw new Error(
				`Invalid EDTF/ISO-8601 timestamp for 'end': ${JSON.stringify(raw.end)}. Expected [-]YYYY[-MM[-DD[THH:MM[:SS]Z]]].`,
			)
		} else {
			end = raw.end.trim()
		}
	}
	if (end !== undefined && compareTemporalKeys(at, end) > 0) {
		throw new Error(`Step 'end' (${end}) must be at or after 'at' (${at}).`)
	}

	let label: string | undefined = existingStep?.label
	if (Object.hasOwn(raw, 'label')) {
		if (raw.label === null || raw.label === undefined || raw.label === '') {
			label = undefined
		} else {
			label = boundedString(raw.label, 'label', MAX_STEP_LABEL_CHARS).trim() || undefined
		}
	}

	const layers =
		Object.hasOwn(raw, 'layers') && raw.layers !== undefined
			? validateTimeMapLayers(raw.layers, `step '${id}'.layers`)
			: existingStep
				? structuredClone([...existingStep.layers])
				: (() => {
						throw new Error(`Step '${id}' requires a 'layers' array of kind-37515 Map layers.`)
					})()

	const baseLayerOverrides = Object.hasOwn(raw, 'baseLayerOverrides')
		? validateTimeMapBaseLayerOverrides(raw.baseLayerOverrides, baseLayers, `step '${id}'.baseLayerOverrides`)
		: existingStep?.baseLayerOverrides
			? structuredClone({ ...existingStep.baseLayerOverrides })
			: undefined

	const camera = Object.hasOwn(raw, 'camera')
		? validateTimeMapCamera(raw.camera, `step '${id}'.camera`)
		: existingStep?.camera
			? structuredClone(existingStep.camera)
			: undefined

	let content = existingStep?.content ?? ''
	if (Object.hasOwn(raw, 'content') && raw.content !== undefined) {
		content = boundedString(raw.content, 'content', MAX_STEP_CONTENT_CHARS)
	}
	if (Object.hasOwn(raw, 'appendContent') && raw.appendContent !== undefined) {
		const append = boundedString(raw.appendContent, 'appendContent', MAX_STEP_CONTENT_CHARS).trim()
		if (append) {
			content = content.trimEnd() ? `${content.trimEnd()}\n\n${append}` : append
			if (content.length > MAX_STEP_CONTENT_CHARS) {
				throw new Error(`Combined step content exceeds ${MAX_STEP_CONTENT_CHARS} characters.`)
			}
		}
	}

	return {
		id,
		at,
		...(end ? { end } : {}),
		...(label ? { label } : {}),
		layers,
		...(baseLayerOverrides ? { baseLayerOverrides } : {}),
		...(camera ? { camera } : {}),
		content,
	}
}

function parseContextRefs(raw: unknown): string[] | undefined {
	if (raw === undefined) return undefined
	if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
		throw new Error('contextRefs must be an array of Atlas coordinates (37518:<pubkey>:<d>) or naddr strings.')
	}
	const out: string[] = []
	const seen = new Set<string>()
	for (const entry of raw as string[]) {
		const trimmed = entry.trim()
		if (!trimmed) continue
		let coord = trimmed
		if (trimmed.startsWith('nostr:') || trimmed.startsWith('naddr1')) {
			const parsed = parseNostrAddressReference(
				trimmed.startsWith('nostr:') ? trimmed : `nostr:${trimmed}`,
			)
			const decoded = parsed ? naddrToCoordinate(parsed.address) : null
			if (!decoded) throw new Error(`Invalid Atlas reference in contextRefs: ${trimmed}`)
			coord = decoded
		}
		if (!new RegExp(`^${MAP_CONTEXT_KIND}:[0-9a-f]{64}:.+$`, 'i').test(coord)) {
			throw new Error(
				`contextRefs must reference kind-${MAP_CONTEXT_KIND} Atlases, got ${JSON.stringify(trimmed)}.`,
			)
		}
		if (!seen.has(coord)) {
			seen.add(coord)
			out.push(coord)
		}
	}
	return out
}

// ── spatial union & snapshot auto-inheritance helpers ──────────────────

/**
 * Compute spatial union `bbox` and centroid `[lon, lat]` across all referenced
 * kind-37515 Maps currently in `eventStore` (falling back to an existing Time Map's bbox).
 */
export function computeTimeMapSpatialMetadata(
	content: Pick<TimeMapContentV1, 'baseLayers' | 'steps'>,
	fallbackEvent?: NostrEvent | null,
): { bbox?: [number, number, number, number]; centroid?: [number, number] } {
	let west = Infinity
	let south = Infinity
	let east = -Infinity
	let north = -Infinity
	let found = false

	const coords = new Set<string>()
	for (const layer of content.baseLayers ?? []) {
		if (typeof layer.source === 'string') {
			const parsed = parseMapPresentationSource(layer.source)
			if (parsed?.kind === GEO_EVENT_KIND) coords.add(parsed.coordinate)
		}
	}
	for (const step of content.steps ?? []) {
		for (const layer of step.layers ?? []) {
			if (typeof layer.source === 'string') {
				const parsed = parseMapPresentationSource(layer.source)
				if (parsed?.kind === GEO_EVENT_KIND) coords.add(parsed.coordinate)
			}
		}
	}

	for (const coord of coords) {
		const [, pubkey, ...idParts] = coord.split(':')
		const identifier = idParts.join(':')
		if (!pubkey || !identifier) continue
		const event = eventStore.getReplaceable(GEO_EVENT_KIND, pubkey, identifier)
		if (!event) continue
		const box = getBbox(event)
		if (!box) continue
		west = Math.min(west, box[0])
		south = Math.min(south, box[1])
		east = Math.max(east, box[2])
		north = Math.max(north, box[3])
		found = true
	}

	if (!found) {
		const fallbackBox = fallbackEvent ? getBbox(fallbackEvent) : undefined
		if (!fallbackBox) return {}
		return {
			bbox: fallbackBox,
			centroid: [(fallbackBox[0] + fallbackBox[2]) / 2, (fallbackBox[1] + fallbackBox[3]) / 2],
		}
	}

	const bbox: [number, number, number, number] = [west, south, east, north]
	return {
		bbox,
		centroid: [(west + east) / 2, (south + north) / 2],
	}
}

/**
 * Build a `GeoDatasetFactory` that updates an owned kind-37515 Map to act as a
 * child snapshot of a Time Map (`37528`):
 * - auto-inherits parent Time Map `topics`, `regions`, and `hashtags` (merged with existing)
 * - adds `["l", "snapshot", "earthly:role"]` (`earthly:role` = `snapshot`)
 * - adds `["a", "37528:<pubkey>:<d>"]` pointing back to the parent Time Map
 */
export function buildTimeMapSnapshotUpdateFactory(
	existingMapEvent: NostrEvent,
	parent: TimeMapSnapshotInheritance,
): { factory: GeoDatasetFactory; changed: boolean; taxonomy: NormalizedTaxonomy } {
	const existingTaxonomy = extractTaxonomy(existingMapEvent)
	const merged = mergeTaxonomies(
		{
			topics: [...(parent.topics ?? [])],
			regions: [...(parent.regions ?? [])],
			hashtags: [...(parent.hashtags ?? [])],
		},
		{
			topics: existingTaxonomy.topics,
			regions: existingTaxonomy.regions,
			hashtags: existingTaxonomy.hashtags,
		},
		[...existingTaxonomy.categories, ...existingTaxonomy.roles, 'snapshot'],
	)
	const nextRoles = [...new Set([...existingTaxonomy.roles, 'snapshot'])]
	const existingAddresses = getReferencedAddresses(existingMapEvent)
	const nextAddresses = existingAddresses.includes(parent.coordinate)
		? [...existingAddresses]
		: [...existingAddresses, parent.coordinate]

	const sameArray = (a: readonly string[], b: readonly string[]) =>
		a.length === b.length && a.every((item, idx) => item === b[idx])
	const changed =
		!sameArray(existingTaxonomy.topics, merged.topics) ||
		!sameArray(existingTaxonomy.regions, merged.regions) ||
		!sameArray(existingTaxonomy.hashtags, merged.hashtags) ||
		!sameArray(existingTaxonomy.roles, nextRoles) ||
		!sameArray(existingAddresses, nextAddresses)

	let fc: FeatureCollection
	try {
		fc = JSON.parse(existingMapEvent.content) as FeatureCollection
	} catch {
		throw new Error(`Snapshot map ${existingMapEvent.id} has unreadable GeoJSON content.`)
	}

	let factory = GeoDatasetFactory.update(
		existingMapEvent as Parameters<typeof GeoDatasetFactory.update>[0],
		fc,
	)
		.contextReferences(getContextRefs(existingMapEvent))
		.collectionReferences(
			existingMapEvent.tags
				.filter((tag) => tag[0] === 'collection')
				.map((tag) => tag[1])
				.filter((v): v is string => Boolean(v)),
		)
		.relayHints(
			existingMapEvent.tags
				.filter((tag) => tag[0] === 'r')
				.map((tag) => tag[1])
				.filter((v): v is string => Boolean(v)),
		)
		.modifyPublicTags(setAddressReferenceTags(nextAddresses))

	factory = applyTaxonomyToFactory(factory, {
		labels: existingTaxonomy.categories,
		topics: merged.topics,
		regions: merged.regions,
		roles: nextRoles,
		hashtags: merged.hashtags,
	}).withDerivedMetadata()

	return { factory, changed, taxonomy: merged }
}

/**
 * Publish a local Map workspace (`workspaceId`) as a child `37515` snapshot Map
 * belonging to a Time Map: inherits parent `topics`/`regions`/`hashtags` and
 * emits `["l", "snapshot", "earthly:role"]` + `["a", "37528:<pk>:<d>"]`.
 */
export async function publishLocalWorkspaceAsTimeMapSnapshot(
	workspaceId: string,
	parent: TimeMapSnapshotInheritance,
	options: {
		signal?: AbortSignal
		publishDataset?: typeof publishCapturedPublicDataset
		publishEvent?: typeof publish
	} = {},
) {
	const state = useEditorStore.getState()
	const workspace = state.workspaces[workspaceId]
	const draft = workspace?.activeDraftId ? state.geoEditDrafts[workspace.activeDraftId] : null
	if (!workspace || !draft || workspace.sourceId !== draft.sourceId) {
		throw new Error(`Local Map workspace '${workspaceId}' is unavailable.`)
	}
	if (draft.publishChannel.kind !== 'public') {
		throw new Error(`Local Map workspace '${workspaceId}' must be public to attach as a Time Map snapshot.`)
	}
	const baseEvent = workspace.baseRevisionId
		? (eventStore.getEvent(workspace.baseRevisionId) ?? null)
		: null
	const featureCollection = buildFeatureCollection(draft)
	const baseCoordinate = workspace.datasetKey ? `${GEO_EVENT_KIND}:${workspace.datasetKey}` : null

	return (options.publishDataset ?? publishCapturedPublicDataset)(
		{
			binding: {
				workspaceId: workspace.id,
				draftId: draft.id,
				sourceId: draft.sourceId,
				draftUpdatedAt: draft.updatedAt,
				contentFingerprint: draftContentFingerprint(draft),
				baseCoordinate,
			},
			authoringIntent: draft.authoringIntent,
			sourceDataset: draft.sourceDataset,
			title: draft.collectionMeta.name || draft.name || 'Untitled Snapshot',
			publishChannel: draft.publishChannel,
			featureCollection,
			contextReferences: [...draft.contextRefs],
			blobReferences: serializeBlobReferences(draft),
			featureIds: featureCollection.features
				.map((feature) => feature.id)
				.filter((id): id is string | number => typeof id === 'string' || typeof id === 'number')
				.map(String),
			baseEvent,
		},
		() => {},
		{
			signal: options.signal,
			snapshotOfTimeMap: parent,
			publishEvent: options.publishEvent,
		},
	)
}

// ── seed draft from published Time Map ─────────────────────────────────

async function fetchPublishedTimeMap(
	reference: string,
	signal?: AbortSignal,
	refresh = false,
	fetchByCoordinate: typeof fetchLatestByCoordinate = fetchLatestByCoordinate,
): Promise<{ event: TimeMapEvent; coordinate: string; dTag: string }> {
	const ref = parseEntityReference(reference)
	if (ref.kind !== TIME_MAP_KIND) {
		throw new Error(
			`Expected a Time Map (kind ${TIME_MAP_KIND}) reference, got kind ${ref.kind}.`,
		)
	}
	const event = await fetchByCoordinate(ref, signal, { refresh })
	if (!event) {
		throw new Error('Time Map not found on the configured content relays.')
	}
	if (isExpired(event, Math.floor(Date.now() / 1000))) {
		throw new Error('This Time Map has expired.')
	}
	if (!isTimeMap(event)) {
		throw new Error('The referenced event is not a valid Time Map (kind 37528).')
	}
	const coordinate = `${TIME_MAP_KIND}:${event.pubkey}:${ref.identifier}`
	return { event, coordinate, dTag: ref.identifier }
}

function seedDraftFromPublishedEvent(
	draftKey: string,
	event: TimeMapEvent,
	coordinate: string,
	dTag: string,
	ownerPubkey: string | null,
): TimeMapDraft {
	const content = getTimeMapContent(event)
	const taxonomy = compactEventTaxonomy(event)
	const mention = coordinateToNaddrReference(coordinate) ?? coordinate
	return writeTimeMapDraft(
		draftKey,
		{
			sourceCoordinate: coordinate,
			sourceRevisionId: event.id,
			dTag,
			...(getTimeMapSlug(event) ? { slug: getTimeMapSlug(event) } : {}),
			title: content.title,
			...(content.summary ? { summary: content.summary } : {}),
			...(content.image ? { image: content.image } : {}),
			defaultLanding: getTimeMapDefaultLanding(event),
			...(content.initialView ? { initialView: structuredClone(content.initialView) } : {}),
			baseLayers: structuredClone([...(content.baseLayers ?? [])]),
			steps: structuredClone([...getTimeMapSteps(event)]),
			topics: taxonomy.topics,
			regions: taxonomy.regions,
			hashtags: taxonomy.hashtags,
			contextRefs: [...getContextRefs(event)],
			publication: {
				coordinate,
				mention,
				eventId: event.id,
				publishedAt: event.created_at,
			},
		},
		ownerPubkey,
	)
}

function truncateText(text: string, max: number): { text: string; truncated: boolean } {
	if (text.length <= max) return { text, truncated: false }
	return { text: `${text.slice(0, max)}…`, truncated: true }
}

function formatStepsSummary(
	steps: readonly TimeMapStepV1[],
	includeFullContent: boolean,
): Array<Record<string, unknown>> {
	return sortTimeMapSteps(steps).map((step, index) => {
		const body = step.content ?? ''
		const preview = includeFullContent
			? { text: body, truncated: false }
			: truncateText(body, MAX_STEP_INVENTORY_PREVIEW_CHARS)
		return {
			index,
			id: step.id,
			at: step.at,
			...(step.end ? { end: step.end } : {}),
			formattedDate: formatTemporalRange(step.at, step.end),
			...(step.label ? { label: step.label } : {}),
			layers: step.layers,
			...(step.baseLayerOverrides ? { baseLayerOverrides: step.baseLayerOverrides } : {}),
			...(step.camera ? { camera: step.camera } : {}),
			content: preview.text,
			contentChars: body.length,
			...(preview.truncated ? { contentTruncated: true } : {}),
		}
	})
}

// ── shared schemas ─────────────────────────────────────────────────────

const cameraSchema: ToolJsonSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		center: {
			type: 'array',
			minItems: 2,
			maxItems: 2,
			items: { type: 'number' },
			description: '[longitude, latitude] in WGS-84.',
		},
		zoom: { type: 'number', minimum: 0, maximum: 24 },
		bearing: { type: 'number' },
		pitch: { type: 'number', minimum: 0, maximum: 85 },
	},
	required: ['center', 'zoom'],
}

const timeMapLayerSchema: ToolJsonSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		id: {
			type: 'string',
			minLength: 1,
			maxLength: 80,
			description: 'Stable layer identifier within this Time Map (alphanumeric, "-", "_").',
		},
		source: {
			type: 'string',
			minLength: 1,
			maxLength: 2000,
			description:
				'Published kind-37515 Map reference: "37515:<64-hex-pubkey>:<d-tag>" or "nostr:naddr1…".',
		},
		featureIds: {
			type: 'array',
			items: { type: 'string' },
			description: 'Optional feature id filter; omit to render the entire Map.',
		},
		visible: { type: 'boolean' },
		opacityMultiplier: { type: 'number', minimum: 0, maximum: 1 },
		style: {
			type: 'object',
			additionalProperties: true,
			description: 'Optional MapPresentationLayerStyleV1 overrides.',
		},
	},
	required: ['id', 'source'],
}

const baseLayerOverridesSchema: ToolJsonSchema = {
	type: 'object',
	additionalProperties: {
		type: 'object',
		properties: {
			visible: { type: 'boolean' },
			opacityMultiplier: { type: 'number', minimum: 0, maximum: 1 },
			style: { type: 'object', additionalProperties: true },
		},
	},
	description: 'Optional sparse overrides keyed by baseLayer id (visibility, opacity, style).',
}

const timeMapStepSchema: ToolJsonSchema = {
	type: 'object',
	additionalProperties: false,
	properties: {
		id: {
			type: 'string',
			minLength: 1,
			maxLength: 80,
			description: 'Stable URL-safe step identifier used by ?step=<id> and step-anchored comments.',
		},
		at: {
			type: 'string',
			minLength: 4,
			maxLength: 32,
			description:
				'ISO-8601 extended / EDTF-subset start timestamp: [-]YYYY[-MM[-DD[THH:MM[:SS]Z]]] (e.g. "-0044", "1618", "1618-05", "2026-12-27", "2026-12-27T14:00Z").',
		},
		end: {
			type: ['string', 'null'],
			description: 'Optional end timestamp in the same EDTF/ISO-8601 grammar (must be >= at).',
		},
		label: {
			type: ['string', 'null'],
			maxLength: MAX_STEP_LABEL_CHARS,
			description: 'Optional human editorial label (e.g. "Day 14 · Guantánamo Standoff").',
		},
		layers: {
			type: 'array',
			maxItems: MAX_LAYERS_PER_GROUP,
			items: timeMapLayerSchema,
			description: 'Step-specific kind-37515 snapshot Map layer(s) rendered above baseLayers.',
		},
		baseLayerOverrides: {
			anyOf: [baseLayerOverridesSchema, { type: 'null' }],
		},
		camera: {
			anyOf: [cameraSchema, { type: 'null' }],
		},
		content: {
			type: 'string',
			maxLength: MAX_STEP_CONTENT_CHARS,
			description:
				'Story-compatible Markdown briefing (supports inline nostr:naddr / geo: / OSM refs and auto-detected YouTube/MP4/Blossom video embeds).',
		},
	},
	required: ['id', 'at', 'layers'],
}

export const readTimeMapSchema: Tool = {
	type: 'function',
	function: {
		name: 'read_time_map',
		description:
			'Read a published Time Map (kind 37528) by naddr/coordinate OR inspect a local Time Map draft by draftKey (pass listDrafts=true or omit both to list current-account local Time Map drafts). Returns metadata, hybrid taxonomy { hashtags, topics, regions, roles }, defaultLanding, baseLayers, and chronological steps. Optionally pass `at` or `step` to resolve a specific step with full Markdown content.',
		parameters: {
			type: 'object',
			properties: {
				reference: {
					type: 'string',
					description:
						'Published Time Map reference ("nostr:naddr1…", bare "naddr1…", or "37528:<pubkey>:<d-tag>").',
				},
				draftKey: {
					type: 'string',
					description: 'Local Time Map draft key returned by write_time_map_draft or read_time_map.',
				},
				listDrafts: {
					type: 'boolean',
					description: 'When true, list all local Time Map drafts for the active account.',
				},
				at: {
					type: 'string',
					description:
						'Optional EDTF/ISO-8601 timestamp (or "latest" / "first") to resolve a specific chronological step.',
				},
				step: {
					type: 'string',
					description: 'Optional stable step id to resolve a specific step with full Markdown.',
				},
				includeFullStepContent: {
					type: 'boolean',
					description:
						'Include full Markdown for every step in the inventory (default false for multi-step previews; always true for resolvedStep).',
				},
				refresh: {
					type: 'boolean',
					description: 'When reading a published Time Map, query relays for the latest signed revision (default false).',
				},
			},
			required: [],
		},
	},
}

export const writeTimeMapDraftSchema: Tool = {
	type: 'function',
	function: {
		name: 'write_time_map_draft',
		description:
			`Create or edit a local Time Map (kind 37528) draft without publishing. Pass timeMapReference to load an existing published Time Map for editing (preserving its d-tag lineage). Validates EDTF/ISO-8601 step timestamps, kind-37515 layers, and hybrid taxonomy (canonical earthly:topic values: ${EARTHLY_TOPIC_VOCAB_TEXT}; ISO-3166-1 regions; normalized #t hashtags). Omitted fields preserve existing draft values on edit.`,
		parameters: {
			type: 'object',
			properties: {
				draftKey: {
					type: 'string',
					description: 'Existing local Time Map draft key to edit. Omit to create a new draft.',
				},
				timeMapReference: {
					type: 'string',
					description:
						'Optional published kind-37528 Time Map naddr or coordinate to load/edit while preserving its d-tag.',
				},
				dTag: {
					type: 'string',
					maxLength: 120,
					description:
						'Optional explicit lineage d-tag slug for a new Time Map (e.g. "cuba-crisis-2026"). Ignored/preserved on edit of an existing published Time Map.',
				},
				slug: {
					type: 'string',
					maxLength: 64,
					description: 'Optional pretty shortlink slug (/s/<slug>-<id6>).',
				},
				title: {
					type: 'string',
					maxLength: MAX_TITLE_CHARS,
					description: 'Time Map title (required when creating a new draft).',
				},
				summary: {
					type: 'string',
					maxLength: MAX_SUMMARY_CHARS,
					description: 'Short summary/abstract shown in cards and link previews.',
				},
				image: {
					type: 'string',
					maxLength: MAX_URL_CHARS,
					description: 'Optional cover image URL (empty string clears it).',
				},
				defaultLanding: {
					type: 'string',
					enum: ['latest', 'first'],
					description: 'Default step when opened without ?at= or ?step=. Default "latest".',
				},
				initialView: {
					anyOf: [cameraSchema, { type: 'null' }],
					description: 'Optional fallback camera when a step omits its own camera.',
				},
				baseLayers: {
					type: 'array',
					maxItems: MAX_LAYERS_PER_GROUP,
					items: timeMapLayerSchema,
					description: 'Persistent kind-37515 base Map layers rendered across all steps (bottom-to-top).',
				},
				steps: {
					type: 'array',
					maxItems: MAX_STEPS,
					items: timeMapStepSchema,
					description:
						'Optional full replacement list of chronological steps (sorted deterministically by `at`). For single-step updates, prefer upsert_time_map_step.',
				},
				...TAXONOMY_AUTHORING_SCHEMA_PROPERTIES,
				contextRefs: {
					type: 'array',
					maxItems: 20,
					items: { type: 'string' },
					description: 'Optional Atlas coordinates (37518:<pubkey>:<d>) or naddr strings to attach to.',
				},
			},
			required: [],
		},
	},
}

export const upsertTimeMapStepSchema: Tool = {
	type: 'function',
	function: {
		name: 'upsert_time_map_step',
		description:
			'Add a new chronological step or update an existing step (matched by `id`) on a local Time Map draft (or seed directly from `timeMapReference`). Strictly validates EDTF/ISO-8601 `at`/`end` timestamps and kind-37515 snapshot layers, and keeps steps sorted chronologically. Supports `appendContent` to append companion video links or updates without rewriting existing prose.',
		parameters: {
			type: 'object',
			properties: {
				draftKey: {
					type: 'string',
					description: 'Local Time Map draft key (or provide timeMapReference to seed an edit draft).',
				},
				timeMapReference: {
					type: 'string',
					description:
						'Optional published kind-37528 Time Map reference to load into a local draft before upserting the step.',
				},
				id: {
					type: 'string',
					minLength: 1,
					maxLength: 80,
					description: 'Stable URL-safe step id (e.g. "2026-12-27" or "day-14").',
				},
				at: {
					type: 'string',
					minLength: 4,
					maxLength: 32,
					description:
						'EDTF/ISO-8601 start timestamp: [-]YYYY[-MM[-DD[THH:MM[:SS]Z]]]. Required when adding a new step; optional when updating an existing step.',
				},
				end: {
					type: ['string', 'null'],
					description: 'Optional EDTF/ISO-8601 end timestamp (>= at). Pass null or "" to clear.',
				},
				label: {
					type: ['string', 'null'],
					maxLength: MAX_STEP_LABEL_CHARS,
					description: 'Optional editorial step label. Pass null or "" to clear.',
				},
				layers: {
					type: 'array',
					maxItems: MAX_LAYERS_PER_GROUP,
					items: timeMapLayerSchema,
					description:
						'Step-specific kind-37515 snapshot Map layer(s). Required when adding a new step; omitted preserves existing layers on update.',
				},
				baseLayerOverrides: {
					anyOf: [baseLayerOverridesSchema, { type: 'null' }],
				},
				camera: {
					anyOf: [cameraSchema, { type: 'null' }],
				},
				content: {
					type: 'string',
					maxLength: MAX_STEP_CONTENT_CHARS,
					description:
						'Full Story-compatible Markdown briefing for this step (replaces existing step content).',
				},
				appendContent: {
					type: 'string',
					maxLength: MAX_STEP_CONTENT_CHARS,
					description:
						'Optional Markdown fragment appended to this step (e.g. a companion YouTube/Blossom video link) without erasing prior narrative.',
				},
			},
			required: ['id'],
		},
	},
}

export const removeTimeMapStepSchema: Tool = {
	type: 'function',
	function: {
		name: 'remove_time_map_step',
		description: 'Remove a step by `stepId` from a local Time Map draft without publishing.',
		parameters: {
			type: 'object',
			properties: {
				draftKey: {
					type: 'string',
					description: 'Local Time Map draft key.',
				},
				stepId: {
					type: 'string',
					description: 'Exact stable id of the step to remove.',
				},
			},
			required: ['draftKey', 'stepId'],
		},
	},
}

export const publishTimeMapSchema: Tool = {
	type: 'function',
	function: {
		name: 'publish_time_map',
		description:
			'Publish or update a kind-37528 Time Map via TimeMapFactory (preserving its d-tag on edit), emitting structured NIP-32 topics/regions and normalized #t hashtags plus spatial union bbox/geohash. Supports publishing local Map workspaces as child kind-37515 snapshots (`snapshotWorkspaces`) or updating owned step snapshots (`tagSnapshots: true` / `snapshotCoordinates`) so they auto-inherit parent topics/regions/hashtags and carry ["l", "snapshot", "earthly:role"] + ["a", "37528:<pk>:<d>"]. Warns (non-blocking) if published without topics or hashtags.',
		parameters: {
			type: 'object',
			properties: {
				draftKey: {
					type: 'string',
					description: 'Local Time Map draft key to publish.',
				},
				confirm: {
					type: 'boolean',
					description: 'Explicit publish confirmation (required true in desktop/WebMCP calls).',
				},
				dryRun: {
					type: 'boolean',
					description: 'When true, validate and preview the Time Map payload without signing or publishing.',
				},
				tagSnapshots: {
					type: 'boolean',
					description:
						'When true, update owned published kind-37515 Maps referenced in step layers so they inherit parent topics/regions/hashtags and carry earthly:role=snapshot + ["a", "37528:<pk>:<d>"].',
				},
				snapshotCoordinates: {
					type: 'array',
					maxItems: 100,
					items: { type: 'string' },
					description:
						'Optional explicit list of owned published kind-37515 Map coordinates/naddrs to tag as child snapshots of this Time Map.',
				},
				snapshotWorkspaces: {
					type: 'array',
					maxItems: 20,
					items: {
						type: 'object',
						additionalProperties: false,
						properties: {
							workspaceId: {
								type: 'string',
								minLength: 1,
								description: 'Local public Map workspaceId to publish as a child kind-37515 snapshot.',
							},
							stepId: {
								type: 'string',
								description:
									'Optional step id on this Time Map to attach the newly published snapshot layer to before signing kind 37528.',
							},
							layerId: {
								type: 'string',
								description:
									'Optional stable layer id when attaching to stepId (defaults to "snapshot-<stepId>").',
							},
							visible: { type: 'boolean' },
							opacityMultiplier: { type: 'number', minimum: 0, maximum: 1 },
						},
						required: ['workspaceId'],
					},
					description:
						'Optional local public Map drafts to publish as child kind-37515 snapshots inheriting parent taxonomy + earthly:role/snapshot + parent a-tag (and optionally attach to a step) before publishing the Time Map.',
				},
			},
			required: ['draftKey'],
		},
	},
}

// ── handlers (exported for WebMCP reuse & direct unit testing) ─────────

export async function executeReadTimeMap(
	args: Record<string, unknown>,
	context?: ToolExecutionContext,
	deps: TimeMapToolDependencies = {},
): Promise<Record<string, unknown>> {
	const ownerPubkey = accounts.active?.pubkey ?? null
	const includeFull = args.includeFullStepContent === true
	const stepQuery = {
		...(typeof args.at === 'string' && args.at.trim() ? { at: args.at.trim() } : {}),
		...(typeof args.step === 'string' && args.step.trim() ? { step: args.step.trim() } : {}),
	}

	if (args.listDrafts === true || (!args.reference && !args.draftKey)) {
		const drafts = listTimeMapDrafts(ownerPubkey).map((draft) => ({
			draftKey: draft.draftKey,
			title: draft.title,
			summary: draft.summary,
			dTag: draft.dTag,
			sourceCoordinate: draft.sourceCoordinate,
			defaultLanding: draft.defaultLanding,
			stepCount: draft.steps.length,
			taxonomy: {
				topics: draft.topics,
				regions: draft.regions,
				hashtags: draft.hashtags,
			},
			updatedAt: draft.updatedAt,
		}))
		return { ok: true, source: 'draft-list', count: drafts.length, drafts }
	}

	if (typeof args.draftKey === 'string' && args.draftKey.trim()) {
		const draft = readTimeMapDraft(args.draftKey.trim(), ownerPubkey)
		if (!draft) {
			return {
				ok: false,
				error: 'not_found',
				message: `No local Time Map draft found for draftKey ${JSON.stringify(args.draftKey)}.`,
			}
		}
		const resolved = resolveTimeMapStep(draft.steps, stepQuery, draft.defaultLanding)
		return {
			ok: true,
			source: 'draft',
			draftKey: draft.draftKey,
			...(draft.sourceCoordinate ? { sourceCoordinate: draft.sourceCoordinate } : {}),
			...(draft.sourceRevisionId ? { sourceRevisionId: draft.sourceRevisionId } : {}),
			...(draft.dTag ? { dTag: draft.dTag } : {}),
			...(draft.slug ? { slug: draft.slug } : {}),
			title: draft.title,
			...(draft.summary ? { summary: draft.summary } : {}),
			...(draft.image ? { image: draft.image } : {}),
			defaultLanding: draft.defaultLanding,
			...(draft.initialView ? { initialView: draft.initialView } : {}),
			baseLayers: draft.baseLayers,
			stepCount: draft.steps.length,
			steps: formatStepsSummary(draft.steps, includeFull),
			...(resolved
				? {
						resolvedStep: {
							...resolved,
							formattedDate: formatTemporalRange(resolved.at, resolved.end),
						},
					}
				: {}),
			hashtags: draft.hashtags,
			topics: draft.topics,
			regions: draft.regions,
			roles: [],
			taxonomy: {
				hashtags: draft.hashtags,
				topics: draft.topics,
				regions: draft.regions,
				roles: [],
			},
			contextRefs: draft.contextRefs,
			...(draft.publication ? { publication: draft.publication } : {}),
			updatedAt: draft.updatedAt,
		}
	}

	const { event, coordinate, dTag } = await fetchPublishedTimeMap(
		String(args.reference),
		context?.signal,
		args.refresh === true,
		deps.fetchByCoordinate,
	)
	const content = getTimeMapContent(event)
	const steps = getTimeMapSteps(event)
	const defaultLanding = getTimeMapDefaultLanding(event)
	const resolved = resolveTimeMapStep(steps, stepQuery, defaultLanding)
	const taxonomy = compactEventTaxonomy(event)
	const mention = coordinateToNaddrReference(coordinate)
	const naddr = nip19.naddrEncode({ kind: TIME_MAP_KIND, pubkey: event.pubkey, identifier: dTag })

	return {
		ok: true,
		source: 'published',
		type: 'time-map',
		coordinate,
		mention,
		naddr,
		dTag,
		...(getTimeMapSlug(event) ? { slug: getTimeMapSlug(event) } : {}),
		author: event.pubkey,
		revisionId: event.id,
		updatedAt: event.created_at,
		...(getBbox(event) ? { bbox: getBbox(event) } : {}),
		...(getGeohash(event) ? { geohash: getGeohash(event) } : {}),
		title: content.title,
		...(content.summary ? { summary: content.summary } : {}),
		...(content.image ? { image: content.image } : {}),
		defaultLanding,
		...(content.initialView ? { initialView: content.initialView } : {}),
		baseLayers: content.baseLayers ?? [],
		stepCount: steps.length,
		steps: formatStepsSummary(steps, includeFull),
		...(resolved
			? {
					resolvedStep: {
						...resolved,
						formattedDate: formatTemporalRange(resolved.at, resolved.end),
					},
				}
			: {}),
		hashtags: taxonomy.hashtags,
		topics: taxonomy.topics,
		regions: taxonomy.regions,
		roles: taxonomy.roles,
		taxonomy,
		referencedMentions: getReferencedAddresses(event)
			.map((coord) => coordinateToNaddrReference(coord))
			.filter((value): value is string => Boolean(value)),
		contextRefs: getContextRefs(event),
	}
}

export async function executeWriteTimeMapDraft(
	args: Record<string, unknown>,
	context?: ToolExecutionContext,
	deps: TimeMapToolDependencies = {},
): Promise<Record<string, unknown>> {
	const ownerPubkey = accounts.active?.pubkey ?? null
	let existing: TimeMapDraft | null = null
	let draftKey: string

	if (typeof args.draftKey === 'string' && args.draftKey.trim()) {
		draftKey = args.draftKey.trim()
		existing = readTimeMapDraft(draftKey, ownerPubkey)
		if (!existing && typeof args.timeMapReference === 'string' && args.timeMapReference.trim()) {
			const published = await fetchPublishedTimeMap(
				args.timeMapReference.trim(),
				context?.signal,
				false,
				deps.fetchByCoordinate,
			)
			existing = seedDraftFromPublishedEvent(
				draftKey,
				published.event,
				published.coordinate,
				published.dTag,
				ownerPubkey,
			)
		} else if (!existing) {
			throw new Error(`No local Time Map draft found for draftKey ${JSON.stringify(draftKey)}.`)
		}
	} else if (typeof args.timeMapReference === 'string' && args.timeMapReference.trim()) {
		const published = await fetchPublishedTimeMap(
			args.timeMapReference.trim(),
			context?.signal,
			false,
			deps.fetchByCoordinate,
		)
		draftKey = `edit-timemap:${published.event.pubkey}:${published.dTag}`
		existing =
			readTimeMapDraft(draftKey, ownerPubkey) ??
			seedDraftFromPublishedEvent(
				draftKey,
				published.event,
				published.coordinate,
				published.dTag,
				ownerPubkey,
			)
	} else {
		draftKey = `timemap-draft:${crypto.randomUUID()}`
	}

	const title = Object.hasOwn(args, 'title') && args.title !== undefined
		? boundedString(args.title, 'title', MAX_TITLE_CHARS, true).trim()
		: existing?.title
	if (!title) {
		throw new Error('A new Time Map draft requires a non-empty title.')
	}

	const summary = Object.hasOwn(args, 'summary')
		? args.summary === null || args.summary === ''
			? undefined
			: boundedString(args.summary, 'summary', MAX_SUMMARY_CHARS).trim() || undefined
		: existing?.summary

	const image = Object.hasOwn(args, 'image')
		? args.image === null || args.image === ''
			? undefined
			: boundedString(args.image, 'image', MAX_URL_CHARS).trim() || undefined
		: existing?.image

	let defaultLanding: TimeMapLanding = existing?.defaultLanding ?? 'latest'
	if (Object.hasOwn(args, 'defaultLanding') && args.defaultLanding !== undefined) {
		if (args.defaultLanding !== 'latest' && args.defaultLanding !== 'first') {
			throw new Error('defaultLanding must be "latest" or "first".')
		}
		defaultLanding = args.defaultLanding
	}

	const initialView = Object.hasOwn(args, 'initialView')
		? validateTimeMapCamera(args.initialView, 'initialView')
		: existing?.initialView

	const baseLayers =
		Object.hasOwn(args, 'baseLayers') && args.baseLayers !== undefined
			? validateTimeMapLayers(args.baseLayers, 'baseLayers')
			: (existing?.baseLayers ?? [])

	let steps = existing?.steps ?? []
	if (Object.hasOwn(args, 'steps') && args.steps !== undefined) {
		if (!Array.isArray(args.steps)) {
			throw new Error('steps must be an array of Time Map step objects.')
		}
		if (args.steps.length > MAX_STEPS) {
			throw new Error(`Time Map cannot exceed ${MAX_STEPS} steps.`)
		}
		const seenIds = new Set<string>()
		const validated: TimeMapStepV1[] = []
		for (const rawStep of args.steps) {
			const step = validateTimeMapStep(rawStep, baseLayers, null)
			if (seenIds.has(step.id)) {
				throw new Error(`Duplicate Time Map step id: ${JSON.stringify(step.id)}.`)
			}
			seenIds.add(step.id)
			validated.push(step)
		}
		steps = sortTimeMapSteps(validated)
	}

	const { taxonomy } = normalizeTaxonomyInput(args, existing)
	const contextRefs =
		Object.hasOwn(args, 'contextRefs') && args.contextRefs !== undefined
			? (parseContextRefs(args.contextRefs) ?? [])
			: (existing?.contextRefs ?? [])

	let dTag = existing?.dTag
	if (!existing?.sourceCoordinate && Object.hasOwn(args, 'dTag') && args.dTag !== undefined) {
		const trimmed = boundedString(args.dTag, 'dTag', 120, true).trim()
		dTag = trimmed
	}

	const slug = Object.hasOwn(args, 'slug')
		? args.slug === null || args.slug === ''
			? undefined
			: boundedString(args.slug, 'slug', 64).trim() || undefined
		: existing?.slug

	const saved = writeTimeMapDraft(
		draftKey,
		{
			...(existing?.sourceCoordinate ? { sourceCoordinate: existing.sourceCoordinate } : {}),
			...(existing?.sourceRevisionId ? { sourceRevisionId: existing.sourceRevisionId } : {}),
			...(dTag ? { dTag } : {}),
			...(slug ? { slug } : {}),
			title,
			...(summary ? { summary } : {}),
			...(image ? { image } : {}),
			defaultLanding,
			...(initialView ? { initialView } : {}),
			baseLayers,
			steps,
			topics: taxonomy.topics,
			regions: taxonomy.regions,
			hashtags: taxonomy.hashtags,
			contextRefs,
			...(existing?.publication ? { publication: existing.publication } : {}),
		},
		ownerPubkey,
	)

	const taxonomyWarning = publicTaxonomyWarning(taxonomy)
	return {
		ok: true,
		mode: existing ? 'edit' : 'create',
		draftKey: saved.draftKey,
		...(saved.sourceCoordinate ? { sourceCoordinate: saved.sourceCoordinate } : {}),
		...(saved.dTag ? { dTag: saved.dTag } : {}),
		title: saved.title,
		defaultLanding: saved.defaultLanding,
		baseLayerCount: saved.baseLayers.length,
		stepCount: saved.steps.length,
		taxonomy,
		...(taxonomyWarning ? { taxonomyWarning } : {}),
		stepsSummary: saved.steps.map((step) => ({
			id: step.id,
			at: step.at,
			...(step.end ? { end: step.end } : {}),
			formattedDate: formatTemporalRange(step.at, step.end),
			...(step.label ? { label: step.label } : {}),
			layerCount: step.layers.length,
		})),
		note: 'Saved local Time Map draft. Call publish_time_map when ready to sign and publish.',
	}
}

export async function executeUpsertTimeMapStep(
	args: Record<string, unknown>,
	context?: ToolExecutionContext,
	deps: TimeMapToolDependencies = {},
): Promise<Record<string, unknown>> {
	const ownerPubkey = accounts.active?.pubkey ?? null
	let draftKey = typeof args.draftKey === 'string' ? args.draftKey.trim() : ''
	let draft: TimeMapDraft | null = draftKey ? readTimeMapDraft(draftKey, ownerPubkey) : null

	if (!draft && typeof args.timeMapReference === 'string' && args.timeMapReference.trim()) {
		const published = await fetchPublishedTimeMap(
			args.timeMapReference.trim(),
			context?.signal,
			false,
			deps.fetchByCoordinate,
		)
		draftKey = draftKey || `edit-timemap:${published.event.pubkey}:${published.dTag}`
		draft =
			readTimeMapDraft(draftKey, ownerPubkey) ??
			seedDraftFromPublishedEvent(
				draftKey,
				published.event,
				published.coordinate,
				published.dTag,
				ownerPubkey,
			)
	}
	if (!draft) {
		throw new Error(
			'Provide a valid draftKey from write_time_map_draft or a published timeMapReference to upsert a step.',
		)
	}

	const stepId = typeof args.id === 'string' ? args.id.trim() : ''
	if (!stepId || !isStablePresentationId(stepId)) {
		throw new Error(
			`Step id must be a URL-safe stable identifier (alphanumeric, '-', '_'), got ${JSON.stringify(args.id)}.`,
		)
	}

	const existingIndex = draft.steps.findIndex((step) => step.id === stepId)
	const existingStep = existingIndex === -1 ? null : (draft.steps[existingIndex] ?? null)
	if (!existingStep && draft.steps.length >= MAX_STEPS) {
		throw new Error(`Time Map cannot exceed ${MAX_STEPS} steps.`)
	}

	const validatedStep = validateTimeMapStep(args, draft.baseLayers, existingStep)
	const nextSteps =
		existingIndex === -1
			? sortTimeMapSteps([...draft.steps, validatedStep])
			: sortTimeMapSteps(
					draft.steps.map((step, idx) => (idx === existingIndex ? validatedStep : step)),
				)

	const saved = writeTimeMapDraft(draft.draftKey, { ...draft, steps: nextSteps }, ownerPubkey)
	const finalIndex = saved.steps.findIndex((step) => step.id === validatedStep.id)

	return {
		ok: true,
		action: existingStep ? 'updated' : 'added',
		draftKey: saved.draftKey,
		step: {
			...validatedStep,
			formattedDate: formatTemporalRange(validatedStep.at, validatedStep.end),
		},
		stepIndex: finalIndex,
		stepCount: saved.steps.length,
		stepsSummary: saved.steps.map((step) => ({
			id: step.id,
			at: step.at,
			...(step.end ? { end: step.end } : {}),
			formattedDate: formatTemporalRange(step.at, step.end),
			...(step.label ? { label: step.label } : {}),
			layerCount: step.layers.length,
		})),
	}
}

export async function executeRemoveTimeMapStep(
	args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
	const ownerPubkey = accounts.active?.pubkey ?? null
	const draftKey = typeof args.draftKey === 'string' ? args.draftKey.trim() : ''
	const stepId =
		typeof args.stepId === 'string'
			? args.stepId.trim()
			: typeof args.id === 'string'
				? args.id.trim()
				: ''
	if (!draftKey) throw new Error('draftKey must be a non-empty string.')
	if (!stepId) throw new Error('stepId must be a non-empty string.')

	const draft = readTimeMapDraft(draftKey, ownerPubkey)
	if (!draft) {
		throw new Error(`No local Time Map draft found for draftKey ${JSON.stringify(draftKey)}.`)
	}
	const nextSteps = draft.steps.filter((step) => step.id !== stepId)
	if (nextSteps.length === draft.steps.length) {
		throw new Error(
			`Step ${JSON.stringify(stepId)} does not exist in Time Map draft ${JSON.stringify(draftKey)}.`,
		)
	}

	const saved = writeTimeMapDraft(draft.draftKey, { ...draft, steps: nextSteps }, ownerPubkey)
	return {
		ok: true,
		draftKey: saved.draftKey,
		removedStepId: stepId,
		stepCount: saved.steps.length,
		stepsSummary: saved.steps.map((step) => ({
			id: step.id,
			at: step.at,
			...(step.end ? { end: step.end } : {}),
			formattedDate: formatTemporalRange(step.at, step.end),
			...(step.label ? { label: step.label } : {}),
		})),
	}
}

interface SnapshotWorkspaceSpec {
	workspaceId: string
	stepId?: string
	layerId?: string
	visible?: boolean
	opacityMultiplier?: number
}

function parseSnapshotWorkspaces(raw: unknown): SnapshotWorkspaceSpec[] {
	if (raw === undefined) return []
	if (!Array.isArray(raw)) {
		throw new Error('snapshotWorkspaces must be an array of { workspaceId, stepId?, layerId? }.')
	}
	return raw.map((item, idx) => {
		if (!isRecord(item) || typeof item.workspaceId !== 'string' || !item.workspaceId.trim()) {
			throw new Error(`snapshotWorkspaces[${idx}].workspaceId must be a non-empty string.`)
		}
		return {
			workspaceId: item.workspaceId.trim(),
			...(typeof item.stepId === 'string' && item.stepId.trim()
				? { stepId: item.stepId.trim() }
				: {}),
			...(typeof item.layerId === 'string' && item.layerId.trim()
				? { layerId: item.layerId.trim() }
				: {}),
			...(typeof item.visible === 'boolean' ? { visible: item.visible } : {}),
			...(typeof item.opacityMultiplier === 'number'
				? { opacityMultiplier: item.opacityMultiplier }
				: {}),
		}
	})
}

export async function executePublishTimeMap(
	args: Record<string, unknown>,
	context?: ToolExecutionContext,
	deps: TimeMapToolDependencies & {
		requireConfirm?: boolean
		onSigned?: (event: NostrEvent) => void
		onDelivery?: (
			event: NostrEvent,
			responses: ReadonlyArray<{ ok: boolean; from: string; message?: string }>,
		) => void
	} = {},
): Promise<Record<string, unknown>> {
	const draftKey = typeof args.draftKey === 'string' ? args.draftKey.trim() : ''
	if (!draftKey) throw new Error('draftKey must be a non-empty string.')

	const dryRun = args.dryRun === true
	if (deps.requireConfirm && !dryRun && args.confirm !== true) {
		throw new Error('Publishing a Time Map requires explicit confirm=true (or dryRun=true to preview).')
	}

	const ownerPubkey = accounts.active?.pubkey ?? null
	const draft = readTimeMapDraft(draftKey, ownerPubkey)
	if (!draft) {
		throw new Error(`No local Time Map draft found for draftKey ${JSON.stringify(draftKey)}.`)
	}
	if (!draft.title.trim()) {
		throw new Error('Add a non-empty title before publishing this Time Map.')
	}

	const taxonomy: NormalizedTaxonomy = {
		topics: [...draft.topics],
		regions: [...draft.regions],
		hashtags: [...draft.hashtags],
	}
	const taxonomyWarning = publicTaxonomyWarning(taxonomy)
	const snapshotWorkspaces = parseSnapshotWorkspaces(args.snapshotWorkspaces)

	// Validate step bindings before signing anything.
	for (const spec of snapshotWorkspaces) {
		if (spec.stepId && !draft.steps.some((step) => step.id === spec.stepId)) {
			throw new Error(
				`snapshotWorkspaces references unknown stepId ${JSON.stringify(spec.stepId)}. Create the step first via upsert_time_map_step.`,
			)
		}
	}

	if (dryRun) {
		const contentPreview: TimeMapContentV1 = {
			modelVersion: MODEL_VERSION,
			version: TIME_MAP_CONTENT_VERSION,
			title: draft.title.trim(),
			...(draft.summary ? { summary: draft.summary } : {}),
			...(draft.image ? { image: draft.image } : {}),
			defaultLanding: draft.defaultLanding,
			...(draft.initialView ? { initialView: draft.initialView } : {}),
			...(draft.baseLayers.length > 0 ? { baseLayers: draft.baseLayers } : {}),
			steps: sortTimeMapSteps(draft.steps),
		}
		if (!isValidTimeMapContent(contentPreview)) {
			throw new Error('Time Map draft failed structural validation before publish.')
		}
		return {
			ok: true,
			dryRun: true,
			mode: draft.sourceCoordinate ? 'update' : 'create',
			draftKey: draft.draftKey,
			...(draft.dTag ? { dTag: draft.dTag } : {}),
			title: contentPreview.title,
			defaultLanding: contentPreview.defaultLanding,
			baseLayerCount: draft.baseLayers.length,
			stepCount: contentPreview.steps.length,
			taxonomy,
			...(taxonomyWarning ? { taxonomyWarning } : {}),
			sideEffectsApplied: false,
		}
	}

	const signer = accounts.signer
	const account = accounts.active
	if (!signer || !account) {
		throw new Error('Sign in before publishing a Time Map.')
	}
	const signerPubkey = await signer.getPublicKey()
	context?.signal?.throwIfAborted()

	// Resolve existing published base event if editing an existing Time Map.
	let baseEvent: TimeMapEvent | null = null
	let dTag: string
	if (draft.sourceCoordinate) {
		const ref = parseEntityReference(draft.sourceCoordinate)
		if (ref.kind !== TIME_MAP_KIND) {
			throw new Error(`Invalid sourceCoordinate kind ${ref.kind} on Time Map draft.`)
		}
		if (ref.pubkey !== signerPubkey) {
			throw new Error(
				'Only the owner can update this published Time Map. Create a new Time Map draft to fork it.',
			)
		}
		const fetched = await (deps.fetchByCoordinate ?? fetchLatestByCoordinate)(ref, context?.signal)
		if (!fetched || !isTimeMap(fetched)) {
			throw new Error(
				'Could not load the existing published Time Map to preserve its lineage before updating.',
			)
		}
		baseEvent = fetched
		dTag = getTimeMapId(fetched) ?? ref.identifier
	} else {
		dTag = draft.dTag?.trim() || generateShortDTag()
		const existingByDTag = eventStore.getReplaceable(TIME_MAP_KIND, signerPubkey, dTag)
		if (existingByDTag && isTimeMap(existingByDTag)) {
			baseEvent = existingByDTag
		}
	}

	const parentCoordinate = `${TIME_MAP_KIND}:${signerPubkey}:${dTag}`
	const parentInheritance: TimeMapSnapshotInheritance = {
		coordinate: parentCoordinate,
		topics: taxonomy.topics,
		regions: taxonomy.regions,
		hashtags: taxonomy.hashtags,
	}

	// Step 1: Publish any requested local Map workspaces as child 37515 snapshots,
	// auto-inheriting parent taxonomy + earthly:role/snapshot + parent a-tag.
	let workingSteps = structuredClone(draft.steps)
	const publishedSnapshots: Array<{
		workspaceId: string
		coordinate: string
		mention: string
		eventId: string
		stepId?: string
		layerId?: string
	}> = []

	for (const spec of snapshotWorkspaces) {
		context?.signal?.throwIfAborted()
		const publishedMap = await publishLocalWorkspaceAsTimeMapSnapshot(
			spec.workspaceId,
			parentInheritance,
			{
				signal: context?.signal,
				publishDataset: deps.publishDataset,
				publishEvent: deps.publishEvent,
			},
		)
		let attachedLayerId: string | undefined
		if (spec.stepId) {
			workingSteps = workingSteps.map((step) => {
				if (step.id !== spec.stepId) return step
				const baseLayerId = spec.layerId ?? `snapshot-${step.id}`
				let layerId = baseLayerId
				let suffix = 2
				while (step.layers.some((layer) => layer.id === layerId)) {
					layerId = `${baseLayerId}-${suffix++}`
				}
				attachedLayerId = layerId
				const nextLayer: MapPresentationLayerV1 = {
					id: layerId,
					source: publishedMap.datasetCoordinate as MapPresentationLayerV1['source'],
					visible: spec.visible ?? true,
					opacityMultiplier: spec.opacityMultiplier ?? 1,
				}
				return {
					...step,
					layers: [...step.layers, nextLayer],
				}
			})
		}
		publishedSnapshots.push({
			workspaceId: spec.workspaceId,
			coordinate: publishedMap.datasetCoordinate,
			mention: publishedMap.datasetMention,
			eventId: publishedMap.eventId,
			...(spec.stepId ? { stepId: spec.stepId } : {}),
			...(attachedLayerId ? { layerId: attachedLayerId } : {}),
		})
	}

	// Step 2: Optionally update owned published step snapshot 37515 Maps so they
	// inherit parent taxonomy + earthly:role/snapshot + parent a-tag.
	const snapshotCoordsToTag = new Set<string>()
	if (args.tagSnapshots === true) {
		for (const step of workingSteps) {
			for (const layer of step.layers) {
				if (typeof layer.source === 'string') {
					const parsed = parseMapPresentationSource(layer.source)
					if (parsed?.kind === GEO_EVENT_KIND) snapshotCoordsToTag.add(parsed.coordinate)
				}
			}
		}
	}
	if (Array.isArray(args.snapshotCoordinates)) {
		for (const rawCoord of args.snapshotCoordinates) {
			snapshotCoordsToTag.add(normalizeTimeMapLayerSource(rawCoord, 'snapshotCoordinates'))
		}
	}

	const taggedSnapshots: Array<{ coordinate: string; eventId: string; unchanged?: boolean }> = []
	const skippedSnapshots: Array<{ coordinate: string; reason: string }> = []

	for (const snapCoord of snapshotCoordsToTag) {
		context?.signal?.throwIfAborted()
		const ref = parseEntityReference(snapCoord)
		if (ref.pubkey !== signerPubkey) {
			skippedSnapshots.push({
				coordinate: snapCoord,
				reason: 'Owned by another pubkey; cannot modify foreign snapshot Map.',
			})
			continue
		}
		const existingSnap = await (deps.fetchByCoordinate ?? fetchLatestByCoordinate)(
			ref,
			context?.signal,
		)
		if (!existingSnap) {
			skippedSnapshots.push({
				coordinate: snapCoord,
				reason: 'Snapshot Map event not found in store or content relays.',
			})
			continue
		}
		const { factory: snapFactory, changed } = buildTimeMapSnapshotUpdateFactory(
			existingSnap,
			parentInheritance,
		)
		if (!changed) {
			taggedSnapshots.push({ coordinate: snapCoord, eventId: existingSnap.id, unchanged: true })
			continue
		}
		const signedSnap = await snapFactory.sign(signer)
		eventStore.add(signedSnap)
		await (deps.publishEvent ?? publish)(signedSnap, {
			routing: 'outbox',
			signal: context?.signal,
		})
		taggedSnapshots.push({ coordinate: snapCoord, eventId: signedSnap.id })
	}

	// Step 3: Build, validate, sign, and publish the kind-37528 Time Map event.
	const nextContent: TimeMapContentV1 = {
		modelVersion: MODEL_VERSION,
		version: TIME_MAP_CONTENT_VERSION,
		title: draft.title.trim(),
		...(draft.summary ? { summary: draft.summary } : {}),
		...(draft.image ? { image: draft.image } : {}),
		defaultLanding: draft.defaultLanding,
		...(draft.initialView ? { initialView: draft.initialView } : {}),
		...(draft.baseLayers.length > 0 ? { baseLayers: draft.baseLayers } : {}),
		steps: sortTimeMapSteps(workingSteps),
	}
	if (!isValidTimeMapContent(nextContent)) {
		throw new Error('Time Map content failed structural validation before signing.')
	}

	const spatial = computeTimeMapSpatialMetadata(nextContent, baseEvent)
	const existingBaseTaxonomy = baseEvent ? extractTaxonomy(baseEvent) : null

	let factory = baseEvent
		? TimeMapFactory.modify(baseEvent).timeMap(nextContent)
		: TimeMapFactory.create(nextContent).dTag(dTag)

	factory = factory
		.slug(draft.slug)
		.bbox(spatial.bbox)
		.geohash(spatial.centroid)
		.contextRefs(draft.contextRefs)

	factory = applyTaxonomyToFactory(factory, {
		labels: existingBaseTaxonomy?.categories ?? [],
		roles: existingBaseTaxonomy?.roles ?? [],
		topics: taxonomy.topics,
		regions: taxonomy.regions,
		hashtags: taxonomy.hashtags,
	})

	const signed = await factory.sign(signer)
	deps.onSigned?.(signed)
	eventStore.add(signed)

	const responses =
		(await (deps.publishEvent ?? publish)(signed, {
			routing: 'outbox',
			signal: context?.signal,
		})) ?? []
	deps.onDelivery?.(signed, responses)

	const finalDTag = getTimeMapId(signed) ?? dTag
	const finalCoordinate = `${TIME_MAP_KIND}:${signed.pubkey}:${finalDTag}`
	const mention = coordinateToNaddrReference(finalCoordinate)
	const naddr = nip19.naddrEncode({
		kind: TIME_MAP_KIND,
		pubkey: signed.pubkey,
		identifier: finalDTag,
	})
	noteSessionPublish({ type: 'time-map', name: nextContent.title, coordinate: finalCoordinate })

	// Persist lineage & resolved steps back to the local draft so subsequent edits update in place.
	writeTimeMapDraft(
		draft.draftKey,
		{
			...draft,
			sourceCoordinate: finalCoordinate,
			sourceRevisionId: signed.id,
			dTag: finalDTag,
			steps: [...nextContent.steps],
			publication: {
				coordinate: finalCoordinate,
				mention: mention ?? `nostr:${naddr}`,
				eventId: signed.id,
				publishedAt: signed.created_at,
			},
		},
		ownerPubkey,
	)

	const relays = responses.map(({ ok, from, message }) => ({
		ok,
		from,
		...(message ? { message } : {}),
	}))

	return {
		ok: true,
		mode: baseEvent ? 'update' : 'create',
		draftKey: draft.draftKey,
		coordinate: finalCoordinate,
		mention: mention ?? `nostr:${naddr}`,
		naddr,
		dTag: finalDTag,
		eventId: signed.id,
		title: nextContent.title,
		defaultLanding: nextContent.defaultLanding,
		stepCount: nextContent.steps.length,
		taxonomy,
		...(spatial.bbox ? { bbox: spatial.bbox } : {}),
		relays,
		...(publishedSnapshots.length > 0 ? { publishedSnapshots } : {}),
		...(taggedSnapshots.length > 0 ? { taggedSnapshots } : {}),
		...(skippedSnapshots.length > 0 ? { skippedSnapshots } : {}),
		...(taxonomyWarning ? { taxonomyWarning } : {}),
	}
}

// ── registration ───────────────────────────────────────────────────────

export function registerTimeMapTools(
	register: (entry: ToolEntry) => void,
	deps: TimeMapToolDependencies = {},
): void {
	register({
		name: 'read_time_map',
		kind: 'host-builtin',
		schema: readTimeMapSchema,
		handler: (args, context) => executeReadTimeMap(args, context, deps),
	})
	register({
		name: 'write_time_map_draft',
		kind: 'host-builtin',
		schema: writeTimeMapDraftSchema,
		handler: (args, context) => executeWriteTimeMapDraft(args, context, deps),
	})
	register({
		name: 'upsert_time_map_step',
		kind: 'host-builtin',
		schema: upsertTimeMapStepSchema,
		handler: (args, context) => executeUpsertTimeMapStep(args, context, deps),
	})
	register({
		name: 'remove_time_map_step',
		kind: 'host-builtin',
		schema: removeTimeMapStepSchema,
		handler: (args) => executeRemoveTimeMapStep(args),
	})
	register({
		name: 'publish_time_map',
		kind: 'host-builtin',
		schema: publishTimeMapSchema,
		handler: (args, context) => executePublishTimeMap(args, context, deps),
	})
}
