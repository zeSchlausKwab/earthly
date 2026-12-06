import { describe, expect, test } from 'bun:test'
import type {
	MapPresentationAuthorization,
	MapPresentationLayerV1,
	MapPresentationSource,
	PresentationSourceAuthorization,
} from '@/lib/map-presentation'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import {
	buildCapturedMapPresentation,
	buildCapturedStoryView,
	buildRuntimeStoryAuthorization,
	composeStoryPresentationLayers,
} from './presentationHelpers'

const SRC_A = `37515:${'a'.repeat(64)}:map-a` as MapPresentationSource
const SRC_B = `37515:${'b'.repeat(64)}:map-b` as MapPresentationSource

describe('presentationHelpers', () => {
	test('composeStoryPresentationLayers excludes unauthorized story layers before applying ambient sources', () => {
		const authorizedLayer: MapPresentationLayerV1 = {
			id: 'auth-layer',
			source: SRC_A,
			visible: true,
			opacityMultiplier: 1,
		}
		const unauthorizedLayer: MapPresentationLayerV1 = {
			id: 'unauth-layer',
			source: SRC_B,
			featureIds: ['f1'],
			visible: true,
			opacityMultiplier: 1,
		}
		const selectiveLayer: MapPresentationLayerV1 = {
			id: 'shelf-feature-1',
			source: SRC_B,
			featureIds: ['f2'],
			visible: true,
			opacityMultiplier: 1,
		}

		const composed = composeStoryPresentationLayers({
			presentationCarrierId: 'story:1',
			effectiveStoryLayers: [authorizedLayer, unauthorizedLayer],
			authorizedStoryLayerIds: new Set(['auth-layer']),
			effectiveAmbientSources: [SRC_B],
			selectiveShelfLayers: [selectiveLayer],
			presentationVisibilityOverrides: { 'auth-layer': false },
		})

		// Unauthorized story layer is dropped; ambient whole-map SRC_B + selective layer survive;
		// visibility override applies to auth-layer.
		expect(composed.some((l) => l.id === 'unauth-layer')).toBe(false)
		expect(composed.find((l) => l.id === 'auth-layer')?.visible).toBe(false)
		expect(composed.some((l) => l.source === SRC_B && l.featureIds === undefined)).toBe(true)
		expect(composed.find((l) => l.id === 'shelf-feature-1')?.featureIds).toEqual(['f2'])
	})

	test('buildRuntimeStoryAuthorization merges selective features without downgrading whole-map grants', () => {
		const baseAuth: MapPresentationAuthorization = new Map<string, PresentationSourceAuthorization>(
			[
				[SRC_A, { source: SRC_A, scope: 'whole' }],
				[SRC_B, { source: SRC_B, scope: 'features', featureIds: ['f1'] }],
			],
		)
		const runtimeAuth = buildRuntimeStoryAuthorization({
			storyPresentationAuthorization: baseAuth,
			effectiveAmbientSources: [],
			selectiveShelfLayers: [
				{
					id: 's1',
					source: SRC_A,
					featureIds: ['only-one'],
					visible: true,
					opacityMultiplier: 1,
				},
				{
					id: 's2',
					source: SRC_B,
					featureIds: ['f1', 'f2'],
					visible: true,
					opacityMultiplier: 1,
				},
			],
		})
		expect(runtimeAuth.get(SRC_A)?.scope).toBe('whole')
		const grantB = runtimeAuth.get(SRC_B)
		expect(grantB?.scope).toBe('features')
		if (grantB?.scope === 'features') {
			expect(grantB.featureIds).toEqual(['f1', 'f2'])
		}
	})

	test('buildCapturedMapPresentation drops hidden layers and intersects authorized featureIds', () => {
		const camera = { center: [10, 20] as const, zoom: 8, bearing: 0, pitch: 0 }
		const authorization: MapPresentationAuthorization = new Map([
			[SRC_A, { source: SRC_A, scope: 'features', featureIds: ['f2', 'f3'] }],
		])
		const captured = buildCapturedMapPresentation({
			camera,
			accepted: authorization,
			presentationCarrierId: 'story:1',
			composedStoryLayers: [
				{
					id: 'l1',
					source: SRC_A,
					featureIds: ['f1', 'f2'],
					visible: true,
					opacityMultiplier: 0.8,
				},
				{
					id: 'l2',
					source: SRC_A,
					featureIds: ['f2'],
					visible: false,
					opacityMultiplier: 1,
				},
				{
					id: 'l3',
					source: SRC_B,
					visible: true,
					opacityMultiplier: 1,
				},
			],
			atlasPresentationCarrierId: null,
			usableRuntimeAtlasPresentation: null,
			authorizedAtlasLayerIds: new Set(),
			ordinaryVisibleGeoEvents: [] as GeoDataset[],
			visibleGeoEvents: [] as GeoDataset[],
			datasetFeatureSelectors: {},
			getDatasetKey: (e) => e.datasetId,
		})

		expect(captured.initialView).toEqual(camera)
		expect(captured.layers).toHaveLength(1)
		expect(captured.layers[0]).toMatchObject({
			id: 'captured-1',
			source: SRC_A,
			featureIds: ['f2'],
			opacityMultiplier: 0.8,
		})
	})

	test('buildCapturedStoryView applies visibility overrides to captured layer states', () => {
		const camera = { center: [1, 2] as const, zoom: 5, bearing: 15, pitch: 30 }
		const view = buildCapturedStoryView({
			camera,
			layers: [{ id: 'layer-a', source: SRC_A, visible: true, opacityMultiplier: 0.5 }],
			visibilityOverrides: { 'layer-a': false },
		})
		expect(view.camera).toEqual(camera)
		expect(view.layers).toEqual({
			'layer-a': { visible: false, opacityMultiplier: 0.5 },
		})
	})
})
