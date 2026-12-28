import type { FeatureCollection } from 'geojson'
import type { NostrEvent } from 'nostr-tools'
import {
	authorizePresentationLayer,
	buildPresentationSourceRequests,
	buildTimeMapChildSourceRequests,
	expandTimeMapLayer,
	extractSemanticStoryMapReferences,
	getUsableMapPresentation,
	indexPresentationSourceEvents,
	indexPresentationTimeMapEvents,
	isTimeMapPresentationSource,
	MAP_PRESENTATION_VERSION,
	mapPresentationSourceKey,
	parseMapPresentationSource,
	resolvePresentationLayers,
	type EffectiveStoryViewStateV1,
	type MapPresentationAuthorization,
	type MapPresentationLayerV1,
	type MapPresentationParseResult,
	type MapPresentationSource,
	type MapPresentationTimeMapSource,
	type MapPresentationV1,
	type PresentationLayerResolution,
	type PresentationRuntimeResolution,
	type PresentationSourceAuthorization,
	type PresentationSourceRequest,
	type PresentationSourceResolution,
	type StoryViewReductionResultV1,
} from '@/lib/map-presentation'
import type { Article } from '@/lib/nostr/article'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { ARTICLE_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { naddrToCoordinate } from '@/lib/nostr/references'
import {
	getTimeMapContent,
	isTimeMap,
	resolveTimeMapStep,
	sortTimeMapSteps,
	type TimeMapContentV1,
	type TimeMapEvent,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import type { RouteSnapshot } from '../store/types'
import type { PresentationLayerMaterializationInput } from './materialize'

const EMPTY_COLLECTION: FeatureCollection = Object.freeze({
	type: 'FeatureCollection',
	features: [],
})
const EMPTY_IDS = Object.freeze([]) as readonly string[]

/** The route owns Story presentation; inspecting one of its Maps only changes the Margin. */
export function resolveRoutedStoryPresentation(
	route: Pick<RouteSnapshot, 'focusType' | 'naddr'>,
	stories: readonly Article[],
	viewedStory: Article | null,
): Article | null {
	if (route.focusType !== 'story' || !route.naddr) return null
	const coordinate = naddrToCoordinate(route.naddr)
	if (!coordinate?.startsWith(`${ARTICLE_KIND}:`)) return null
	const matches = (story: Article) =>
		story.kind === ARTICLE_KIND &&
		`${story.kind}:${story.pubkey}:${story.dTag ?? ''}` === coordinate
	// The reactive inventory carries newer replaceable revisions. An explicitly
	// opened Story can bridge its arrival, but never leak into another Story route.
	return stories.find(matches) ?? (viewedStory && matches(viewedStory) ? viewedStory : null)
}

export interface IndexedStoryTimeMaps {
	readonly eventsBySource: ReadonlyMap<MapPresentationTimeMapSource, TimeMapEvent>
	readonly contentBySource: ReadonlyMap<MapPresentationTimeMapSource, TimeMapContentV1>
}

/**
 * Filter valid kind-37528 Time Map events, deterministically index the latest
 * replaceable revision per coordinate, and extract parsed `TimeMapContentV1`.
 */
export function indexStoryTimeMaps(events: readonly NostrEvent[]): IndexedStoryTimeMaps {
	const eventsBySource = indexPresentationTimeMapEvents(events.filter(isTimeMap))
	const contentBySource = new Map<MapPresentationTimeMapSource, TimeMapContentV1>()
	for (const [source, event] of eventsBySource) {
		contentBySource.set(source, getTimeMapContent(event))
	}
	return Object.freeze({
		eventsBySource,
		contentBySource,
	})
}

function asValidPresentationResult(presentation: MapPresentationV1): MapPresentationParseResult {
	return {
		status: 'valid',
		value: presentation,
		issues: [],
	}
}

/**
 * Plan deduplicated exact kind-37528 relay fetch requests for every Time Map
 * referenced by a Story's semantic inline mentions or authorized presentation.
 */
export function buildStoryTimeMapRequests(
	markdown: string | null | undefined,
	basePresentation: MapPresentationV1 | null | undefined,
	authorization: MapPresentationAuthorization,
): readonly PresentationSourceRequest[] {
	const seen = new Set<MapPresentationTimeMapSource>()
	const requests: PresentationSourceRequest[] = []

	const pushSource = (source: MapPresentationSource | null | undefined) => {
		if (!source || !isTimeMapPresentationSource(source) || seen.has(source)) return
		const parsed = parseMapPresentationSource(source)
		if (!parsed || parsed.kind !== TIME_MAP_KIND) return
		seen.add(source)
		requests.push(
			Object.freeze({
				source,
				filter: Object.freeze({
					kinds: [TIME_MAP_KIND],
					authors: [parsed.pubkey],
					'#d': [parsed.identifier],
				}),
			}),
		)
	}

	if (basePresentation) {
		for (const request of buildPresentationSourceRequests(
			asValidPresentationResult(basePresentation),
			authorization,
		)) {
			pushSource(request.source)
		}
	}

	for (const reference of extractSemanticStoryMapReferences(markdown)) {
		const coordinate = naddrToCoordinate(reference.address)
		const parsed = parseMapPresentationSource(coordinate)
		if (parsed && isTimeMapPresentationSource(parsed.coordinate)) {
			pushSource(parsed.coordinate)
		}
	}

	return Object.freeze(requests)
}

export interface BuildStoryTimeMapChildRequestsOptions {
	readonly basePresentation: MapPresentationV1
	readonly viewReduction?: StoryViewReductionResultV1
	readonly authorization: MapPresentationAuthorization
	readonly timeMaps: ReadonlyMap<string, Pick<TimeMapContentV1, 'baseLayers' | 'steps' | 'defaultLanding'>>
	/**
	 * When true, also include all steps of every authorized loaded Time Map so
	 * inline `#at=`/`#step=` chips and future view activations never stall.
	 */
	readonly includeAllReferencedSteps?: boolean
}

/**
 * Plan exact, deduplicated kind-37515 child Map fetch requests across a Story's
 * opening presentation and all `earthly-view` snapshots by reusing Wave 1's
 * `buildTimeMapChildSourceRequests`.
 */
export function buildStoryTimeMapChildRequests({
	basePresentation,
	viewReduction,
	authorization,
	timeMaps,
	includeAllReferencedSteps = false,
}: BuildStoryTimeMapChildRequestsOptions): readonly PresentationSourceRequest[] {
	if (timeMaps.size === 0) return Object.freeze([])

	const seen = new Set<MapPresentationSource>()
	const requests: PresentationSourceRequest[] = []

	const collectForPresentation = (presentation: MapPresentationV1) => {
		const childRequests = buildTimeMapChildSourceRequests(
			asValidPresentationResult(presentation),
			authorization,
			timeMaps,
		)
		for (const request of childRequests) {
			if (seen.has(request.source)) continue
			seen.add(request.source)
			requests.push(request)
		}
	}

	collectForPresentation(basePresentation)
	for (const snapshot of viewReduction?.snapshots ?? []) {
		collectForPresentation({
			version: MAP_PRESENTATION_VERSION,
			...(snapshot.state.camera ? { initialView: snapshot.state.camera } : {}),
			layers: snapshot.state.layers,
		})
	}

	if (includeAllReferencedSteps) {
		const syntheticLayers: MapPresentationLayerV1[] = []
		let ordinal = 0
		for (const [source, timeMap] of timeMaps) {
			if (!isTimeMapPresentationSource(source) || !authorization.has(source)) continue
			const steps = sortTimeMapSteps(timeMap.steps)
			if (steps.length === 0) {
				ordinal += 1
				syntheticLayers.push({
					id: `tm-all-${ordinal}`,
					source,
					visible: true,
					opacityMultiplier: 1,
				})
				continue
			}
			for (const step of steps) {
				ordinal += 1
				syntheticLayers.push({
					id: `tm-all-${ordinal}`,
					source,
					step: step.id,
					visible: true,
					opacityMultiplier: 1,
				})
			}
		}
		if (syntheticLayers.length > 0) {
			collectForPresentation({
				version: MAP_PRESENTATION_VERSION,
				layers: syntheticLayers,
			})
		}
	}

	return Object.freeze(requests)
}

export interface HydratedStoryTimeMapLayerInfo {
	readonly parentLayerId: string
	readonly source: MapPresentationTimeMapSource
	readonly timeMap: TimeMapContentV1
	readonly activeStep: TimeMapStepV1 | undefined
	readonly childLayerIds: readonly string[]
}

export interface HydratedStoryPresentation {
	readonly presentation: MapPresentationParseResult
	readonly authorization: MapPresentationAuthorization
	readonly unresolvedTimeMapLayers: readonly PresentationLayerResolution[]
	readonly resolvedTimeMaps: readonly HydratedStoryTimeMapLayerInfo[]
}

function mergeChildAuthorization(
	authorization: Map<string, PresentationSourceAuthorization>,
	layer: MapPresentationLayerV1,
): void {
	const key = mapPresentationSourceKey(layer.source)
	const existing = authorization.get(key)
	if (existing?.scope === 'whole') return
	if (layer.featureIds === undefined) {
		authorization.set(key, Object.freeze({ source: layer.source, scope: 'whole' as const }))
		return
	}
	const mergedIds = [
		...new Set([...(existing?.scope === 'features' ? existing.featureIds : []), ...layer.featureIds]),
	]
	authorization.set(
		key,
		Object.freeze({
			source: layer.source,
			scope: 'features' as const,
			featureIds: Object.freeze(mergedIds),
		}),
	)
}

/**
 * Expand authorized kind-37528 Time Map layers into concrete kind-37515 render
 * layers while preserving strict authorization boundaries and reporting
 * loading/missing Time Map diagnostics cleanly.
 */
export function hydrateStoryTimeMapPresentation(
	result: MapPresentationParseResult,
	authorization: MapPresentationAuthorization,
	timeMaps: ReadonlyMap<string, TimeMapContentV1>,
	options: {
		readonly timeMapEose?: boolean
		readonly layerVisibilityOverrides?: Readonly<Record<string, boolean>>
	} = {},
): HydratedStoryPresentation {
	const usable = getUsableMapPresentation(result)
	if (!usable) {
		return Object.freeze({
			presentation: result,
			authorization,
			unresolvedTimeMapLayers: Object.freeze([]),
			resolvedTimeMaps: Object.freeze([]),
		})
	}

	const expandedAuth = new Map<string, PresentationSourceAuthorization>(authorization)
	const concreteLayers: MapPresentationLayerV1[] = []
	const unresolvedTimeMapLayers: PresentationLayerResolution[] = []
	const resolvedTimeMaps: HydratedStoryTimeMapLayerInfo[] = []
	const overrides = options.layerVisibilityOverrides

	for (const layer of usable.layers) {
		if (!isTimeMapPresentationSource(layer.source)) {
			concreteLayers.push(layer)
			continue
		}

		if (authorizePresentationLayer(layer, authorization).status !== 'authorized') {
			// Retain unauthorized layers so `resolvePresentationLayers` emits the exact diagnostic.
			concreteLayers.push(layer)
			continue
		}

		const timeMap = timeMaps.get(layer.source)
		if (!timeMap) {
			const status = options.timeMapEose ? ('missing-source' as const) : ('loading' as const)
			unresolvedTimeMapLayers.push(
				Object.freeze({
					layer,
					status,
					featureCollection: EMPTY_COLLECTION,
					matchedFeatureIds: EMPTY_IDS,
					missingFeatureIds: EMPTY_IDS,
					unauthorizedFeatureIds: EMPTY_IDS,
					...(status === 'missing-source'
						? { error: `Referenced Time Map ${layer.source} could not be found.` }
						: {}),
				}),
			)
			continue
		}

		const activeStep = resolveTimeMapStep(
			timeMap.steps,
			{
				...(layer.at !== undefined ? { at: layer.at } : {}),
				...(layer.step !== undefined ? { step: layer.step } : {}),
			},
			timeMap.defaultLanding ?? 'latest',
		)
		const expanded = expandTimeMapLayer(layer, timeMap)
		const childLayerIds: string[] = []
		for (const child of expanded) {
			const finalChild =
				overrides && child.id in overrides
					? Object.freeze({ ...child, visible: Boolean(overrides[child.id]) })
					: child
			concreteLayers.push(finalChild)
			childLayerIds.push(finalChild.id)
			mergeChildAuthorization(expandedAuth, finalChild)
		}
		resolvedTimeMaps.push(
			Object.freeze({
				parentLayerId: layer.id,
				source: layer.source,
				timeMap,
				activeStep,
				childLayerIds: Object.freeze(childLayerIds),
			}),
		)
	}

	const presentation: MapPresentationParseResult = Object.freeze({
		status: 'valid' as const,
		value: Object.freeze({
			version: MAP_PRESENTATION_VERSION,
			...(usable.initialView ? { initialView: usable.initialView } : {}),
			layers: Object.freeze(concreteLayers),
		}),
		issues: result.issues,
	})

	return Object.freeze({
		presentation,
		authorization: expandedAuth,
		unresolvedTimeMapLayers: Object.freeze(unresolvedTimeMapLayers),
		resolvedTimeMaps: Object.freeze(resolvedTimeMaps),
	})
}

export interface ResolveStoryPresentationWithTimeMapsInput {
	readonly presentation: MapPresentationParseResult
	readonly authorization: MapPresentationAuthorization
	readonly timeMapEvents: readonly NostrEvent[]
	readonly datasetEvents: readonly GeoDataset[]
	readonly resolvedCollections?: ReadonlyMap<string, FeatureCollection>
	readonly timeMapEose?: boolean
	readonly datasetEose?: boolean
}

/**
 * Pure end-to-end resolver for a Story presentation containing kind-37515 Maps
 * and/or kind-37528 Time Maps. Uses Wave 1's `indexPresentationTimeMapEvents`,
 * `buildTimeMapChildSourceRequests`, and `resolvePresentationLayers`.
 */
export function resolveStoryPresentationWithTimeMaps({
	presentation,
	authorization,
	timeMapEvents,
	datasetEvents,
	resolvedCollections,
	timeMapEose = false,
	datasetEose = false,
}: ResolveStoryPresentationWithTimeMapsInput): PresentationRuntimeResolution & {
	readonly timeMaps: ReadonlyMap<MapPresentationTimeMapSource, TimeMapContentV1>
	readonly childRequests: readonly PresentationSourceRequest[]
} {
	const indexedTimeMaps = indexStoryTimeMaps(timeMapEvents)
	const indexedDatasets = indexPresentationSourceEvents(datasetEvents)
	const directRequests = buildPresentationSourceRequests(presentation, authorization)
	const childRequests = buildTimeMapChildSourceRequests(
		presentation,
		authorization,
		indexedTimeMaps.contentBySource,
	)

	const sources = new Map<string, PresentationSourceResolution>()
	for (const request of directRequests) {
		if (isTimeMapPresentationSource(request.source)) {
			const event = indexedTimeMaps.eventsBySource.get(request.source)
			const timeMap = indexedTimeMaps.contentBySource.get(request.source)
			if (event && timeMap) {
				sources.set(request.source, {
					status: 'time-map',
					timeMap,
					sourceEvent: event,
				})
			} else {
				sources.set(request.source, {
					status: timeMapEose ? 'missing-source' : 'loading',
				})
			}
			continue
		}
		const dataset = indexedDatasets.get(request.source)
		if (dataset) {
			sources.set(request.source, {
				status: 'resolved',
				sourceEvent: dataset,
				featureCollection: resolvedCollections?.get(dataset.id) ?? dataset.featureCollection,
			})
		} else {
			sources.set(request.source, {
				status: datasetEose ? 'missing-source' : 'loading',
			})
		}
	}

	for (const childRequest of childRequests) {
		if (sources.has(childRequest.source)) continue
		const dataset = indexedDatasets.get(childRequest.source)
		if (dataset) {
			sources.set(childRequest.source, {
				status: 'resolved',
				sourceEvent: dataset,
				featureCollection: resolvedCollections?.get(dataset.id) ?? dataset.featureCollection,
			})
		} else {
			sources.set(childRequest.source, {
				status: datasetEose ? 'missing-source' : 'loading',
			})
		}
	}

	const runtime = resolvePresentationLayers(presentation, authorization, sources)
	return Object.freeze({
		...runtime,
		timeMaps: indexedTimeMaps.contentBySource,
		childRequests,
	})
}

/**
 * Materialize concrete layer inputs for an inline Story figure snapshot,
 * expanding any kind-37528 Time Map layers at the figure's own `at` / `step`.
 */
export function resolveSnapshotLayerInputs({
	carrierId,
	presentationAuthor,
	state,
	authorization,
	timeMaps,
	resolvedLayers,
	childDatasets,
}: {
	readonly carrierId: string
	readonly presentationAuthor: string
	readonly state: EffectiveStoryViewStateV1
	readonly authorization: MapPresentationAuthorization
	readonly timeMaps: ReadonlyMap<string, TimeMapContentV1>
	readonly resolvedLayers: readonly PresentationLayerResolution[]
	readonly childDatasets: readonly GeoDataset[]
}): readonly PresentationLayerMaterializationInput[] {
	const hydrated = hydrateStoryTimeMapPresentation(
		{
			status: 'valid',
			value: {
				version: MAP_PRESENTATION_VERSION,
				...(state.camera ? { initialView: state.camera } : {}),
				layers: state.layers,
			},
			issues: [],
		},
		authorization,
		timeMaps,
	)
	const concreteLayers = getUsableMapPresentation(hydrated.presentation)?.layers ?? []
	const resolvedById = new Map(resolvedLayers.map((entry) => [entry.layer.id, entry]))
	const resolvedBySource = new Map<string, PresentationLayerResolution>()
	for (const entry of resolvedLayers) {
		const sourceKey = mapPresentationSourceKey(entry.layer.source)
		if (!resolvedBySource.has(sourceKey) && entry.featureCollection.features.length > 0) {
			resolvedBySource.set(sourceKey, entry)
		}
	}
	const childDatasetsBySource = indexPresentationSourceEvents(childDatasets)

	return Object.freeze(
		concreteLayers.map((layer) => {
			const exact = resolvedById.get(layer.id)
			if (exact) {
				return {
					carrierId,
					layer,
					featureCollection: exact.featureCollection,
					...(exact.sourceEvent ? { sourceEvent: exact.sourceEvent } : {}),
					presentationAuthor,
				}
			}
			const sourceKey = mapPresentationSourceKey(layer.source)
			const bySource = resolvedBySource.get(sourceKey)
			if (bySource && bySource.layer.featureIds === undefined) {
				return {
					carrierId,
					layer,
					featureCollection: bySource.featureCollection,
					...(bySource.sourceEvent ? { sourceEvent: bySource.sourceEvent } : {}),
					presentationAuthor,
				}
			}
			const parsedSource = parseMapPresentationSource(layer.source)
			const dataset = parsedSource ? childDatasetsBySource.get(parsedSource.coordinate) : undefined
			return {
				carrierId,
				layer,
				featureCollection: dataset?.featureCollection ?? EMPTY_COLLECTION,
				...(dataset ? { sourceEvent: dataset } : {}),
				presentationAuthor,
			}
		}),
	)
}

/** Build the canonical `/timemap/<naddr>` navigation href with optional `?at=` or `?step=`. */
export function buildStoryTimeMapHref(target: {
	readonly address: string
	readonly at?: string
	readonly step?: string
	readonly href?: string
}): string {
	const params = new URLSearchParams()
	if (target.at) params.set('at', target.at)
	else if (target.step) params.set('step', target.step)
	const query = params.toString()
	return `/timemap/${target.address}${query ? `?${query}` : ''}`
}
