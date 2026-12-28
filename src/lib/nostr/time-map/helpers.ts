/**
 * Pure helpers for kind 37528 (Time Map Event).
 *
 * A Time Map is a parameterized-replaceable event (`modelVersion: 'earthly/2'`)
 * embedding chronological step metadata, EDTF/ISO-8601 timestamps, optional
 * persistent base layers, and Story-compatible Markdown briefings while heavy
 * GeoJSON geometry lives in referenced kind-37515 Map snapshots.
 *
 * All tag reads delegate to the shared `tags.ts` seam (SPEC-02).
 */

import type { MediaAttachment } from 'applesauce-common/helpers/file-metadata'
import { getOrComputeCachedValue } from 'applesauce-core/helpers/cache'
import { getTagValue, type NostrEvent } from 'applesauce-core/helpers/event'
import {
	isStablePresentationId,
	parseMapPresentation,
	parseMapPresentationCamera,
	parseMapPresentationSource,
	parseStoryViewLayerPatch,
} from '@/lib/map-presentation/codec'
import { extractSemanticStoryReferencedCoordinates } from '@/lib/map-presentation/storyMarkdown'
import type { GeoBoundingBox } from '@/lib/nostr/geo-event'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { hasCurrentModelVersion, MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	extractTaxonomy,
	getBbox,
	getContextRefs,
	getGeohash,
	getHashtags,
	getImages,
	getLabels,
	getPrimaryImage,
	getReferencedAddresses,
	getRegions,
	getRoles,
	getTopics,
	type EntityTaxonomy,
} from '@/lib/nostr/tags'
import { compareTemporalKeys, isValidTemporalKey, sortTimeMapSteps } from './temporal'
import {
	TIME_MAP_CONTENT_VERSION,
	type TimeMapContentV1,
	type TimeMapEvent,
	type TimeMapLanding,
	type TimeMapStepV1,
} from './types'

export { TIME_MAP_KIND }

export const DEFAULT_TIME_MAP_CONTENT: TimeMapContentV1 = Object.freeze({
	modelVersion: MODEL_VERSION,
	version: TIME_MAP_CONTENT_VERSION,
	title: '',
	steps: Object.freeze([]),
})

const TimeMapContentSymbol = Symbol.for('time-map-content')

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isValidTimeMapLayersArray(layers: unknown): boolean {
	if (!Array.isArray(layers)) return false
	const parsed = parseMapPresentation({ version: 1, layers })
	if (parsed.status !== 'valid') return false
	if (parsed.issues.length > 0) return false
	if (parsed.value.layers.length !== layers.length) return false
	// Time Map own base/step layers must reference published kind-37515 Maps.
	return parsed.value.layers.every((layer) => {
		if (typeof layer.source !== 'string') return false
		return parseMapPresentationSource(layer.source)?.kind === GEO_EVENT_KIND
	})
}

function isValidBaseLayerOverrides(value: unknown): boolean {
	if (!isRecord(value)) return false
	for (const [layerId, rawPatch] of Object.entries(value)) {
		if (!isStablePresentationId(layerId)) return false
		const parsed = parseStoryViewLayerPatch(rawPatch)
		if (parsed.issues.length > 0) return false
	}
	return true
}

function isValidTimeMapStep(step: unknown): step is TimeMapStepV1 {
	if (!isRecord(step)) return false
	if (!isStablePresentationId(step.id)) return false
	if (!isValidTemporalKey(step.at)) return false
	if (step.end !== undefined) {
		if (!isValidTemporalKey(step.end)) return false
		if (compareTemporalKeys(step.at, step.end) > 0) return false
	}
	if (step.label !== undefined && typeof step.label !== 'string') return false
	if (!isValidTimeMapLayersArray(step.layers)) return false
	if (
		step.baseLayerOverrides !== undefined &&
		!isValidBaseLayerOverrides(step.baseLayerOverrides)
	) {
		return false
	}
	if (step.camera !== undefined) {
		const parsedCamera = parseMapPresentationCamera(step.camera)
		if (!parsedCamera.value || parsedCamera.issues.length > 0) return false
	}
	if (typeof step.content !== 'string') return false
	return true
}

/**
 * Pure structural validator for `TimeMapContentV1`. Never throws.
 */
export function isValidTimeMapContent(value: unknown): value is TimeMapContentV1 {
	try {
		if (!isRecord(value)) return false
		if (value.modelVersion !== MODEL_VERSION) return false
		if (value.version !== TIME_MAP_CONTENT_VERSION) return false
		if (typeof value.title !== 'string') return false
		if (value.summary !== undefined && typeof value.summary !== 'string') return false
		if (value.image !== undefined && typeof value.image !== 'string') return false
		if (
			value.defaultLanding !== undefined &&
			value.defaultLanding !== 'latest' &&
			value.defaultLanding !== 'first'
		) {
			return false
		}
		if (value.initialView !== undefined) {
			const parsedCamera = parseMapPresentationCamera(value.initialView)
			if (!parsedCamera.value || parsedCamera.issues.length > 0) return false
		}
		if (value.baseLayers !== undefined && !isValidTimeMapLayersArray(value.baseLayers)) {
			return false
		}
		if (!Array.isArray(value.steps)) return false
		const seenStepIds = new Set<string>()
		for (const step of value.steps) {
			if (!isValidTimeMapStep(step)) return false
			if (seenStepIds.has(step.id)) return false
			seenStepIds.add(step.id)
		}
		return true
	} catch {
		return false
	}
}

/** Parse a raw JSON string or object into a validated `TimeMapContentV1`, or `null`. Never throws. */
export function parseTimeMapContent(raw: unknown): TimeMapContentV1 | null {
	try {
		const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
		return isValidTimeMapContent(parsed) ? parsed : null
	} catch {
		return null
	}
}

/**
 * SPEC-03 Time Map guard. True only for a well-formed kind-37528 event that
 * carries a non-empty `d` tag, declares the current `modelVersion`, AND parses
 * to a valid `TimeMapContentV1`. Never throws on malformed or foreign events.
 */
export function isTimeMap(event: NostrEvent): event is TimeMapEvent {
	if (event.kind !== TIME_MAP_KIND) return false
	const dTag = getTagValue(event, 'd')
	if (!dTag) return false
	if (!hasCurrentModelVersion(event)) return false
	return parseTimeMapContent(event.content) !== null
}

export function getTimeMapId(event: NostrEvent): string | undefined {
	return getTagValue(event, 'd')
}

export function getTimeMapCoordinate(event: NostrEvent): string | undefined {
	const id = getTimeMapId(event)
	if (!id || !event.pubkey) return undefined
	return `${TIME_MAP_KIND}:${event.pubkey}:${id}`
}

export function getTimeMapSlug(event: NostrEvent): string | undefined {
	const slug = getTagValue(event, 'slug')?.trim()
	return slug || undefined
}

/** Defensive content getter — never throws; invalid content falls back to defaults. */
export function getTimeMapContent(event: NostrEvent): TimeMapContentV1 {
	return getOrComputeCachedValue(event, TimeMapContentSymbol, () => {
		const parsed = parseTimeMapContent(event.content)
		return parsed ?? { ...DEFAULT_TIME_MAP_CONTENT, steps: [] }
	})
}

/** Chronologically sorted steps for a Time Map event (by `at`, tie-breaking by index). */
export function getTimeMapSteps(event: NostrEvent): readonly TimeMapStepV1[] {
	return sortTimeMapSteps(getTimeMapContent(event).steps)
}

/** Effective landing behavior (`'latest'` when omitted). */
export function getTimeMapDefaultLanding(event: NostrEvent): TimeMapLanding {
	return getTimeMapContent(event).defaultLanding ?? 'latest'
}

/**
 * Collect all addressable Nostr coordinates that MUST be mirrored into a Time
 * Map event's `a` tags:
 *   1. All `baseLayers` coordinates
 *   2. All `step.layers` coordinates across every step
 *   3. All semantic inline `nostr:naddr1...` mentions in each step's Markdown
 *
 * Returns a deduplicated list in deterministic first-seen order.
 */
export function collectTimeMapReferencedAddresses(
	content: Pick<TimeMapContentV1, 'baseLayers' | 'steps'>,
): string[] {
	const seen = new Set<string>()
	const coordinates: string[] = []
	const push = (coord: string | null | undefined) => {
		if (!coord || seen.has(coord)) return
		seen.add(coord)
		coordinates.push(coord)
	}

	for (const layer of content.baseLayers ?? []) {
		if (typeof layer.source === 'string') {
			push(parseMapPresentationSource(layer.source)?.coordinate)
		}
	}

	for (const step of content.steps ?? []) {
		for (const layer of step.layers ?? []) {
			if (typeof layer.source === 'string') {
				push(parseMapPresentationSource(layer.source)?.coordinate)
			}
		}
		for (const inlineCoord of extractSemanticStoryReferencedCoordinates(step.content)) {
			push(inlineCoord)
		}
	}

	return coordinates
}

// Tag reads delegate to the shared tags.ts seam (SPEC-02) — no copy-paste.
export function getTimeMapBoundingBox(event: NostrEvent): GeoBoundingBox | undefined {
	return getBbox(event)
}

export function getTimeMapGeohash(event: NostrEvent): string | undefined {
	return getGeohash(event)
}

export function getTimeMapHashtags(event: NostrEvent): string[] {
	return getHashtags(event)
}

export function getTimeMapLabels(event: NostrEvent): string[] {
	return getLabels(event)
}

export function getTimeMapTopics(event: NostrEvent): string[] {
	return getTopics(event)
}

export function getTimeMapRegions(event: NostrEvent): string[] {
	return getRegions(event)
}

export function getTimeMapRoles(event: NostrEvent): string[] {
	return getRoles(event)
}

export function getTimeMapTaxonomy(event: NostrEvent): EntityTaxonomy {
	return extractTaxonomy(event)
}

export function getTimeMapContextReferences(event: NostrEvent): string[] {
	return getContextRefs(event)
}

export function getTimeMapReferencedAddresses(event: NostrEvent): string[] {
	return getReferencedAddresses(event)
}

export function getTimeMapImages(event: NostrEvent): MediaAttachment[] {
	return getImages(event)
}

export function getTimeMapPrimaryImage(event: NostrEvent): MediaAttachment | undefined {
	return getPrimaryImage(event)
}
