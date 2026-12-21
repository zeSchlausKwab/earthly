import { describe, expect, test } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { materializePresentationLayers } from '../map-presentation/materialize'
import {
	applyStageMarkups,
	applyStageRouteOverlay,
	buildProgressiveRouteData,
	STAGE_MARKUP_ARROWS_LAYER_ID,
	STAGE_MARKUP_CASING_LAYER_ID,
	STAGE_MARKUP_FILL_LAYER_ID,
	STAGE_MARKUP_LABELS_LAYER_ID,
	STAGE_MARKUP_LINE_LAYER_ID,
} from '../../../pages/read/stageDirector'
import {
	EMPTY_PRESENTATION_MAP_LAYER_REGISTRY,
	findPresentationOverlayAnchor,
	reconcilePresentationMapLayers,
} from './usePresentationMapLayers'

class FakeStageStyleMap {
	layers: Array<{ id: string }> = [{ id: 'background' }]
	sources = new Map<
		string,
		{ data: FeatureCollection; setData: (data: FeatureCollection) => void }
	>()
	images = new Set<string>()

	getStyle() {
		return { layers: this.layers }
	}

	getLayer(id: string) {
		return this.layers.find((layer) => layer.id === id)
	}

	addLayer(layer: { id: string }, beforeId?: string) {
		const index = beforeId ? this.layers.findIndex((entry) => entry.id === beforeId) : -1
		if (index >= 0) this.layers.splice(index, 0, { id: layer.id })
		else this.layers.push({ id: layer.id })
	}

	moveLayer(id: string, beforeId?: string) {
		const current = this.layers.findIndex((entry) => entry.id === id)
		if (current < 0) return
		const [entry] = this.layers.splice(current, 1)
		if (!entry) return
		const target = beforeId ? this.layers.findIndex((item) => item.id === beforeId) : -1
		if (target >= 0) this.layers.splice(target, 0, entry)
		else this.layers.push(entry)
	}

	removeLayer(id: string) {
		this.layers = this.layers.filter((layer) => layer.id !== id)
	}

	addSource(id: string, source: { data: FeatureCollection }) {
		const stored = {
			data: source.data,
			setData: (data: FeatureCollection) => {
				stored.data = data
			},
		}
		this.sources.set(id, stored)
	}

	getSource(id: string) {
		return this.sources.get(id)
	}

	removeSource(id: string) {
		this.sources.delete(id)
	}

	setLayoutProperty() {}
	setPaintProperty() {}
	hasImage(id: string) {
		return this.images.has(id)
	}
	addImage(id: string) {
		this.images.add(id)
	}
}

const sampleCollection: FeatureCollection = {
	type: 'FeatureCollection',
	features: [
		{
			type: 'Feature',
			id: 'wall-seg',
			geometry: {
				type: 'LineString',
				coordinates: [
					[13.392, 52.537],
					[13.394, 52.536],
				],
			},
			properties: { name: 'Wall' },
		},
	],
}

const sampleMaterials = materializePresentationLayers([
	{
		carrierId: 'story-stage',
		layer: {
			id: 'wall-and-strip',
			source: '37515:pubkey:wall',
			visible: true,
			opacityMultiplier: 1,
		},
		featureCollection: sampleCollection,
	},
])

describe('usePresentationMapLayers Stage overlay anchoring', () => {
	test('anchors presentation layers strictly below earthly-stage-markup-* across reconciles', () => {
		const fakeMap = new FakeStageStyleMap()
		const map = fakeMap as unknown as MapLibreMap

		// 1. Initial Story presentation layers mount
		let registry = reconcilePresentationMapLayers(
			map,
			sampleMaterials,
			EMPTY_PRESENTATION_MAP_LAYER_REGISTRY,
			{ textFont: ['Open Sans Regular'] },
		)

		// 2. Stage Mode activates animated markups (spotlight + curved arrow + dimension)
		applyStageMarkups(map, [
			{
				spec: {
					id: 'spot-1',
					kind: 'spotlight',
					center: [13.3926, 52.5364],
					radiusMeters: 45,
					dimOpacity: 0.45,
				},
				progress: 1,
			},
			{
				spec: {
					id: 'arrow-1',
					kind: 'curved-arrow',
					start: [13.392, 52.537],
					end: [13.394, 52.536],
					label: '57 escapees',
				},
				progress: 0.8,
			},
		])

		expect(findPresentationOverlayAnchor(map)).toBe(STAGE_MARKUP_FILL_LAYER_ID)

		// 3. Re-reconcile presentation layers (e.g. zoom / setLayerVisibility / relay update)
		registry = reconcilePresentationMapLayers(map, sampleMaterials, registry, {
			textFont: ['Open Sans Regular'],
		})

		const ids = fakeMap.layers.map((layer) => layer.id)
		const stageMarkupIds = [
			STAGE_MARKUP_FILL_LAYER_ID,
			STAGE_MARKUP_CASING_LAYER_ID,
			STAGE_MARKUP_LINE_LAYER_ID,
			STAGE_MARKUP_ARROWS_LAYER_ID,
			STAGE_MARKUP_LABELS_LAYER_ID,
		]
		const presentationIndices = ids
			.map((id, idx) => (id.startsWith('earthly-presentation:') ? idx : -1))
			.filter((idx) => idx >= 0)
		const firstMarkupIndex = ids.indexOf(STAGE_MARKUP_FILL_LAYER_ID)

		expect(presentationIndices.length).toBeGreaterThan(0)
		expect(firstMarkupIndex).toBeGreaterThan(0)
		expect(Math.max(...presentationIndices)).toBeLessThan(firstMarkupIndex)
		expect(ids.slice(firstMarkupIndex)).toEqual(stageMarkupIds)
		expect(registry.entries).toHaveLength(1)
	})

	test('anchors presentation layers strictly below earthly-stage-route-* across reconciles', () => {
		const fakeMap = new FakeStageStyleMap()
		const map = fakeMap as unknown as MapLibreMap

		const { lines, head } = buildProgressiveRouteData(sampleCollection.features, 0.7)
		applyStageRouteOverlay(map, lines, head, { color: '#f59e0b', showArrowHead: true })

		expect(findPresentationOverlayAnchor(map)).toBe('earthly-stage-route-glow')

		let registry = reconcilePresentationMapLayers(
			map,
			sampleMaterials,
			EMPTY_PRESENTATION_MAP_LAYER_REGISTRY,
			{ textFont: ['Open Sans Regular'] },
		)
		// Second reconcile exercises the moveLayer branch too
		registry = reconcilePresentationMapLayers(map, sampleMaterials, registry, {
			textFont: ['Open Sans Regular'],
		})

		const ids = fakeMap.layers.map((layer) => layer.id)
		const presentationIndices = ids
			.map((id, idx) => (id.startsWith('earthly-presentation:') ? idx : -1))
			.filter((idx) => idx >= 0)
		const firstRouteIndex = ids.indexOf('earthly-stage-route-glow')

		expect(presentationIndices.length).toBeGreaterThan(0)
		expect(firstRouteIndex).toBeGreaterThan(0)
		expect(Math.max(...presentationIndices)).toBeLessThan(firstRouteIndex)
		expect(registry.entries).toHaveLength(1)
	})
})
