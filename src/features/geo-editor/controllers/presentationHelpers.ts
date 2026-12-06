import {
	applyAmbientSourcesToLayers,
	getPresentationDatasetSource,
	MAP_PRESENTATION_VERSION,
	mapPresentationSourceKey,
	type EffectiveStoryViewStateV1,
	type MapPresentationAuthorization,
	type MapPresentationLayerV1,
	type MapPresentationParseResult,
	type MapPresentationSource,
	type MapPresentationV1,
	type PresentationLayerResolution,
	type PresentationSourceAuthorization,
} from '@/lib/map-presentation'
import type { Article } from '@/lib/nostr/article'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import type { PresentationLayerMaterializationInput } from '../map-presentation/materialize'

export const ABSENT_MAP_PRESENTATION: MapPresentationParseResult = Object.freeze({
	status: 'absent',
	issues: [] as const,
})

export function storyPresentationCarrier(story: Article): string {
	return `${story.kind}:${story.pubkey}:${story.dTag ?? story.id}`
}

export function presentationMaterializationInputs(
	carrierId: string,
	presentationAuthor: string | undefined,
	layers: readonly PresentationLayerResolution[],
	attributedLayerIds?: ReadonlySet<string>,
): readonly PresentationLayerMaterializationInput[] {
	return Object.freeze(
		layers.map((resolution) => {
			const ownsPresentation =
				presentationAuthor &&
				(attributedLayerIds === undefined || attributedLayerIds.has(resolution.layer.id))
			return {
				carrierId,
				layer: resolution.layer,
				featureCollection: resolution.featureCollection,
				...(resolution.sourceEvent ? { sourceEvent: resolution.sourceEvent } : {}),
				...(ownsPresentation ? { presentationAuthor } : {}),
			}
		}),
	)
}

export function presentationInputsForStorySnapshot(
	carrierId: string,
	presentationAuthor: string | undefined,
	state: EffectiveStoryViewStateV1,
	resolved: readonly PresentationLayerResolution[],
): readonly PresentationLayerMaterializationInput[] {
	const resolvedByLayer = new Map<string, PresentationLayerResolution>()
	for (const entry of resolved) {
		resolvedByLayer.set(entry.layer.id, entry)
	}
	return Object.freeze(
		state.layers.map((layer) => {
			const entry = resolvedByLayer.get(layer.id)
			const source = entry?.layer.source === layer.source ? entry : undefined
			return {
				carrierId,
				layer,
				featureCollection: source?.featureCollection ?? {
					type: 'FeatureCollection',
					features: [],
				},
				...(source?.sourceEvent ? { sourceEvent: source.sourceEvent } : {}),
				presentationAuthor,
			}
		}),
	)
}

export function composeStoryPresentationLayers(input: {
	presentationCarrierId: string | null
	effectiveStoryLayers: readonly MapPresentationLayerV1[]
	authorizedStoryLayerIds: ReadonlySet<string>
	effectiveAmbientSources: readonly MapPresentationSource[]
	selectiveShelfLayers: readonly MapPresentationLayerV1[]
	presentationVisibilityOverrides: Readonly<Record<string, boolean>>
}): readonly MapPresentationLayerV1[] {
	const {
		presentationCarrierId,
		effectiveStoryLayers,
		authorizedStoryLayerIds,
		effectiveAmbientSources,
		selectiveShelfLayers,
		presentationVisibilityOverrides,
	} = input
	if (!presentationCarrierId) return Object.freeze([])
	// Authorization is evaluated before ambient Shelf grants are added. Otherwise
	// a route-local whole-map overlay could accidentally bless an unauthorized
	// authored selector that happens to target the same source.
	const authorizedBaseLayers = effectiveStoryLayers.filter((layer) =>
		authorizedStoryLayerIds.has(layer.id),
	)
	const ambient = applyAmbientSourcesToLayers(authorizedBaseLayers, effectiveAmbientSources)
	const usedIds = new Set(ambient.layers.map((layer) => layer.id))
	const appended = selectiveShelfLayers.map((layer, index) => {
		let id = layer.id
		let suffix = index + 1
		while (usedIds.has(id)) {
			suffix += 1
			id = `shelf-feature-${suffix}`
		}
		usedIds.add(id)
		return id === layer.id ? layer : Object.freeze({ ...layer, id })
	})
	return Object.freeze(
		[...ambient.layers, ...appended].map((layer) => {
			const visible = presentationVisibilityOverrides[layer.id]
			return visible === undefined ? layer : Object.freeze({ ...layer, visible })
		}),
	)
}

export function buildRuntimeStoryAuthorization(input: {
	storyPresentationAuthorization: MapPresentationAuthorization
	effectiveAmbientSources: readonly MapPresentationSource[]
	selectiveShelfLayers: readonly MapPresentationLayerV1[]
}): MapPresentationAuthorization {
	const authorization = new Map<string, PresentationSourceAuthorization>(
		input.storyPresentationAuthorization,
	)
	for (const source of input.effectiveAmbientSources) {
		authorization.set(source, Object.freeze({ source, scope: 'whole' as const }))
	}
	for (const layer of input.selectiveShelfLayers) {
		const previous = authorization.get(mapPresentationSourceKey(layer.source))
		if (previous?.scope === 'whole') continue
		const featureIds = [
			...(previous?.scope === 'features' ? previous.featureIds : []),
			...(layer.featureIds ?? []),
		]
		authorization.set(
			mapPresentationSourceKey(layer.source),
			Object.freeze({
				source: layer.source,
				scope: 'features' as const,
				featureIds: Object.freeze([...new Set(featureIds)]),
			}),
		)
	}
	return authorization
}

export interface CapturedCameraSnapshot {
	center: readonly [number, number]
	zoom: number
	bearing: number
	pitch: number
}

export function buildCapturedMapPresentation(input: {
	camera: CapturedCameraSnapshot
	accepted?: readonly MapPresentationSource[] | MapPresentationAuthorization
	presentationCarrierId: string | null
	composedStoryLayers: readonly MapPresentationLayerV1[]
	atlasPresentationCarrierId: string | null
	usableRuntimeAtlasPresentation: MapPresentationV1 | null
	authorizedAtlasLayerIds: ReadonlySet<string>
	ordinaryVisibleGeoEvents: readonly GeoDataset[]
	visibleGeoEvents: readonly GeoDataset[]
	datasetFeatureSelectors: Readonly<Record<string, readonly string[] | null | undefined>>
	getDatasetKey: (event: GeoDataset) => string
}): MapPresentationV1 {
	const {
		camera,
		accepted,
		presentationCarrierId,
		composedStoryLayers,
		atlasPresentationCarrierId,
		usableRuntimeAtlasPresentation,
		authorizedAtlasLayerIds,
		ordinaryVisibleGeoEvents,
		visibleGeoEvents,
		datasetFeatureSelectors,
		getDatasetKey,
	} = input
	const authorization: MapPresentationAuthorization | null =
		accepted && !Array.isArray(accepted) ? (accepted as MapPresentationAuthorization) : null
	const acceptedSources = Array.isArray(accepted) ? new Set<MapPresentationSource>(accepted) : null
	const captureOrdinaryLayers = (events: readonly GeoDataset[]) =>
		events.flatMap((event, index): readonly MapPresentationLayerV1[] => {
			const source = getPresentationDatasetSource(event)
			if (!source) return []
			const selector = datasetFeatureSelectors[getDatasetKey(event)]
			return [
				Object.freeze({
					id: `captured-${index + 1}`,
					source,
					...(Array.isArray(selector) ? { featureIds: Object.freeze([...selector]) } : {}),
					visible: true,
					opacityMultiplier: 1,
				}),
			]
		})
	const sourceLayers: readonly MapPresentationLayerV1[] = presentationCarrierId
		? composedStoryLayers
		: atlasPresentationCarrierId && usableRuntimeAtlasPresentation
			? [
					...usableRuntimeAtlasPresentation.layers.filter((layer) =>
						authorizedAtlasLayerIds.has(layer.id),
					),
					...captureOrdinaryLayers(ordinaryVisibleGeoEvents),
				]
			: captureOrdinaryLayers(visibleGeoEvents)
	const layers = sourceLayers.flatMap((layer, index) => {
		if (!layer.visible) return []
		if (
			acceptedSources &&
			(typeof layer.source !== 'string' || !acceptedSources.has(layer.source))
		) {
			return []
		}
		const grant = authorization?.get(mapPresentationSourceKey(layer.source))
		if (authorization && !grant) return []
		let featureIds = layer.featureIds
		if (grant?.scope === 'features') {
			const allowed = new Set(grant.featureIds)
			const authorizedFeatureIds = featureIds
				? featureIds.filter((featureId) => allowed.has(featureId))
				: grant.featureIds
			if (authorizedFeatureIds.length === 0) return []
			featureIds = authorizedFeatureIds
		}
		return [
			Object.freeze({
				...layer,
				id: `captured-${index + 1}`,
				...(featureIds !== undefined ? { featureIds: Object.freeze([...featureIds]) } : {}),
			}),
		]
	})
	return Object.freeze({
		version: MAP_PRESENTATION_VERSION,
		initialView: Object.freeze(camera),
		layers: Object.freeze(layers),
	})
}

export function buildCapturedStoryView(input: {
	camera: CapturedCameraSnapshot
	layers: readonly MapPresentationLayerV1[]
	visibilityOverrides: Readonly<Record<string, boolean>>
}) {
	const layers = Object.fromEntries(
		input.layers.map((layer) => [
			layer.id,
			{
				visible: input.visibilityOverrides[layer.id] ?? layer.visible,
				opacityMultiplier: layer.opacityMultiplier,
				...(layer.style ? { style: layer.style } : {}),
			},
		]),
	)
	return {
		camera: input.camera,
		...(Object.keys(layers).length > 0 ? { layers } : {}),
	}
}
