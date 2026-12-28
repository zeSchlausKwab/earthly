import type { FeatureCollection } from 'geojson'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import type { TimeMapContentV1, TimeMapEvent } from '@/lib/nostr/time-map/types'
import {
	authorizePresentationLayer,
	getUsableMapPresentation,
	type MapPresentationAuthorization,
} from './authorization'
import {
	isTimeMapPresentationSource,
	mapPresentationSourceKey,
	parseMapPresentationSource,
} from './codec'
import { selectPresentationFeatures } from './featureIdentity'
import { expandTimeMapLayer } from './timeMap'
import type {
	MapPresentationIssue,
	MapPresentationLayerV1,
	MapPresentationParseResult,
	MapPresentationSource,
	MapPresentationTimeMapSource,
	MapPresentationV1,
} from './types'

export type PresentationLayerResolutionStatus =
	| 'loading'
	| 'resolved'
	| 'partial-missing'
	| 'missing-source'
	| 'missing-features'
	| 'unauthorized-source'
	| 'unauthorized-features'
	| 'blob-error'

export type PresentationSourceResolution =
	| { readonly status: 'loading' }
	| { readonly status: 'missing-source' }
	| {
			readonly status: 'resolved'
			readonly sourceEvent?: GeoDataset
			readonly featureCollection: FeatureCollection
	  }
	| {
			readonly status: 'time-map'
			readonly timeMap: TimeMapContentV1
			readonly sourceEvent?: TimeMapEvent
	  }
	| {
			readonly status: 'blob-error'
			readonly sourceEvent: GeoDataset
			readonly error: string
	  }

export interface PresentationLayerResolution {
	readonly layer: MapPresentationLayerV1
	readonly status: PresentationLayerResolutionStatus
	/** Always safe to render. Diagnostic/error states deliberately expose an empty collection. */
	readonly featureCollection: FeatureCollection
	readonly sourceEvent?: GeoDataset
	readonly matchedFeatureIds: readonly string[]
	readonly missingFeatureIds: readonly string[]
	readonly unauthorizedFeatureIds: readonly string[]
	readonly error?: string
}

export interface PresentationRuntimeResolution {
	/** Null for absent/unsupported/invalid presentations and an invalid `layers` root. */
	readonly presentation: MapPresentationV1 | null
	readonly layers: readonly PresentationLayerResolution[]
	/** Codec diagnostics are retained even when the presentation cannot run. */
	readonly issues: readonly MapPresentationIssue[]
}

const EMPTY_COLLECTION: FeatureCollection = Object.freeze({
	type: 'FeatureCollection',
	features: [],
})
const EMPTY_IDS = Object.freeze([]) as readonly string[]

function emptyLayerResolution(
	layer: MapPresentationLayerV1,
	status: PresentationLayerResolutionStatus,
	options: {
		sourceEvent?: GeoDataset
		missingFeatureIds?: readonly string[]
		unauthorizedFeatureIds?: readonly string[]
		error?: string
	} = {},
): PresentationLayerResolution {
	return Object.freeze({
		layer,
		status,
		featureCollection: EMPTY_COLLECTION,
		...(options.sourceEvent ? { sourceEvent: options.sourceEvent } : {}),
		matchedFeatureIds: EMPTY_IDS,
		missingFeatureIds: options.missingFeatureIds ?? EMPTY_IDS,
		unauthorizedFeatureIds: options.unauthorizedFeatureIds ?? EMPTY_IDS,
		...(options.error ? { error: options.error } : {}),
	})
}

export function getPresentationDatasetSource(event: GeoDataset): MapPresentationSource | null {
	return (
		parseMapPresentationSource(`${event.kind}:${event.pubkey}:${event.datasetId}`)?.coordinate ??
		null
	)
}

export function getPresentationTimeMapSource(
	event: Pick<TimeMapEvent, 'kind' | 'pubkey' | 'tags'>,
): MapPresentationTimeMapSource | null {
	const dTag = event.tags.find((tag) => tag[0] === 'd')?.[1]
	if (!dTag) return null
	const parsed = parseMapPresentationSource(`${event.kind}:${event.pubkey}:${dTag}`)
	return parsed && isTimeMapPresentationSource(parsed.coordinate) ? parsed.coordinate : null
}

/**
 * Index exact Time Map sources deterministically. The latest replaceable event
 * wins; event id is a stable tie-breaker for malformed relay timelines.
 */
export function indexPresentationTimeMapEvents(
	events: readonly TimeMapEvent[],
): ReadonlyMap<MapPresentationTimeMapSource, TimeMapEvent> {
	const bySource = new Map<MapPresentationTimeMapSource, TimeMapEvent>()
	for (const event of events) {
		const source = getPresentationTimeMapSource(event)
		if (!source) continue
		const previous = bySource.get(source)
		if (
			!previous ||
			event.created_at > previous.created_at ||
			(event.created_at === previous.created_at && event.id > previous.id)
		) {
			bySource.set(source, event)
		}
	}
	return bySource
}

/**
 * Index exact sources deterministically. The latest replaceable event wins;
 * event id is a stable tie-breaker for malformed relay timelines.
 */
export function indexPresentationSourceEvents(
	events: readonly GeoDataset[],
): ReadonlyMap<MapPresentationSource, GeoDataset> {
	const bySource = new Map<MapPresentationSource, GeoDataset>()
	for (const event of events) {
		const source = getPresentationDatasetSource(event)
		if (!source) continue
		const previous = bySource.get(source)
		if (
			!previous ||
			event.created_at > previous.created_at ||
			(event.created_at === previous.created_at && event.id > previous.id)
		) {
			bySource.set(source, event)
		}
	}
	return bySource
}

function resolveConcreteLayerFromSources(
	layer: MapPresentationLayerV1,
	sources: ReadonlyMap<string, PresentationSourceResolution>,
): PresentationLayerResolution {
	const source: PresentationSourceResolution =
		sources.get(mapPresentationSourceKey(layer.source)) ??
		(typeof layer.source === 'string' ? { status: 'loading' } : { status: 'missing-source' })
	if (source.status === 'loading') return emptyLayerResolution(layer, 'loading')
	if (source.status === 'missing-source') {
		return emptyLayerResolution(layer, 'missing-source', {
			error: `Referenced Map ${mapPresentationSourceKey(layer.source)} could not be found.`,
		})
	}
	if (source.status === 'blob-error') {
		return emptyLayerResolution(layer, 'blob-error', {
			sourceEvent: source.sourceEvent,
			error: source.error,
		})
	}
	if (source.status === 'time-map') {
		return emptyLayerResolution(layer, 'missing-source', {
			error: `Nested Time Map source ${mapPresentationSourceKey(layer.source)} is not supported inside another Time Map step.`,
		})
	}

	const selection = selectPresentationFeatures(source.featureCollection, layer.featureIds)
	if (selection.missingFeatureIds.length === 0) {
		return Object.freeze({
			layer,
			status: 'resolved' as const,
			featureCollection: selection.featureCollection,
			sourceEvent: source.sourceEvent,
			matchedFeatureIds: selection.matchedFeatureIds,
			missingFeatureIds: EMPTY_IDS,
			unauthorizedFeatureIds: EMPTY_IDS,
		})
	}
	if (selection.matchedFeatureIds.length === 0) {
		return emptyLayerResolution(layer, 'missing-features', {
			sourceEvent: source.sourceEvent,
			missingFeatureIds: selection.missingFeatureIds,
			error: 'None of the selected features exist in the latest source Map.',
		})
	}
	return Object.freeze({
		layer,
		status: 'partial-missing' as const,
		featureCollection: selection.featureCollection,
		sourceEvent: source.sourceEvent,
		matchedFeatureIds: selection.matchedFeatureIds,
		missingFeatureIds: selection.missingFeatureIds,
		unauthorizedFeatureIds: EMPTY_IDS,
		error: 'Some selected features no longer exist in the latest source Map.',
	})
}

/** Resolve ordered layer instances without widening any selector. */
export function resolvePresentationLayers(
	result: MapPresentationParseResult,
	authorization: MapPresentationAuthorization,
	sources: ReadonlyMap<string, PresentationSourceResolution>,
): PresentationRuntimeResolution {
	const presentation = getUsableMapPresentation(result)
	const issues = Object.freeze([...result.issues])
	if (!presentation) {
		return Object.freeze({ presentation: null, layers: Object.freeze([]), issues })
	}

	const layers: PresentationLayerResolution[] = []
	for (const layer of presentation.layers) {
		const authorized = authorizePresentationLayer(layer, authorization)
		if (authorized.status === 'unauthorized-source') {
			layers.push(
				emptyLayerResolution(layer, 'unauthorized-source', {
					error: `Source ${mapPresentationSourceKey(layer.source)} is not referenced by the containing object.`,
				}),
			)
			continue
		}
		if (authorized.status === 'unauthorized-features') {
			layers.push(
				emptyLayerResolution(layer, 'unauthorized-features', {
					unauthorizedFeatureIds: authorized.featureIds,
					error: authorized.requestedWholeMap
						? `The containing object authorizes only cited features from ${mapPresentationSourceKey(layer.source)}.`
						: `The layer selects features that the containing object does not reference.`,
				}),
			)
			continue
		}

		const source: PresentationSourceResolution =
			sources.get(mapPresentationSourceKey(layer.source)) ??
			(typeof layer.source === 'string' ? { status: 'loading' } : { status: 'missing-source' })

		if (source.status === 'time-map' && isTimeMapPresentationSource(layer.source)) {
			const expanded = expandTimeMapLayer(layer, source.timeMap)
			if (expanded.length === 0) {
				layers.push(emptyLayerResolution(layer, 'resolved'))
				continue
			}
			for (const childLayer of expanded) {
				layers.push(resolveConcreteLayerFromSources(childLayer, sources))
			}
			continue
		}

		layers.push(resolveConcreteLayerFromSources(layer, sources))
	}

	return Object.freeze({
		presentation,
		layers: Object.freeze(layers),
		issues,
	})
}
