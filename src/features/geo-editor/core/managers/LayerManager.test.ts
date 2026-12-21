import { afterEach, describe, expect, test } from 'bun:test'
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec'
import type { FeatureCollection } from 'geojson'
import type { LayerSpecification, Map as MapLibreMap } from 'maplibre-gl'
import { EARTHLY_SYMBOLS_PROPERTY } from '@/lib/geo/symbolPacks'
import { clearCustomSymbols, getRegisteredCustomSymbol } from '../../icons/customIconLoader'
import { LayerManager } from './LayerManager'

function createFakeEditorMap() {
	const sources = new Map<string, unknown>()
	const layers: LayerSpecification[] = []
	const images = new Map<string, { data: unknown; options?: unknown }>()

	const map = {
		getStyle: () => ({
			version: 8 as const,
			sources: {},
			layers: [
				{
					id: 'basemap-label',
					type: 'symbol',
					layout: { 'text-font': ['Open Sans Regular'] },
				},
			],
		}),
		getSource: (id: string) => sources.get(id),
		addSource: (id: string, spec: unknown) => {
			sources.set(id, spec)
		},
		removeSource: (id: string) => {
			sources.delete(id)
		},
		getLayer: (id: string) => layers.find((layer) => layer.id === id),
		addLayer: (spec: LayerSpecification) => {
			layers.push(spec)
		},
		removeLayer: (id: string) => {
			const idx = layers.findIndex((layer) => layer.id === id)
			if (idx >= 0) layers.splice(idx, 1)
		},
		hasImage: (id: string) => images.has(id),
		addImage: (id: string, data: unknown, options?: unknown) => {
			images.set(id, { data, options })
		},
	} as unknown as MapLibreMap

	return { map, sources, layers, images }
}

describe('LayerManager Phase 1 cartographic markup rendering', () => {
	test('sets up valid MapLibre layers for fill patterns, line symbols, inline labels, and marker shapes in exact z-order', () => {
		const { map, sources, layers, images } = createFakeEditorMap()
		const manager = new LayerManager()
		manager.onAdd(map)

		const initialData: FeatureCollection = {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					id: 'zone-1',
					geometry: {
						type: 'Polygon',
						coordinates: [
							[
								[0, 0],
								[1, 0],
								[1, 1],
								[0, 0],
							],
						],
					},
					properties: {
						meta: 'feature',
						fillPattern: 'hatch',
						fillColor: '#059669',
						fillOpacity: 0.4,
					},
				},
				{
					type: 'Feature',
					id: 'front-1',
					geometry: {
						type: 'LineString',
						coordinates: [
							[0, 0],
							[2, 1],
						],
					},
					properties: {
						meta: 'feature',
						strokeColor: '#2563eb',
						lineSymbol: { icon: 'triangle', side: 'right' },
					},
				},
			],
		}

		manager.setupLayers(() => initialData)

		// Pre-registered custom dataset fill pattern + built-in stamps & marker shapes.
		expect(images.has('earthly:pattern:hatch:#059669:40')).toBe(true)
		expect(images.has('earthly:stamp:triangle:right')).toBe(true)
		expect(images.has('earthly:stamp-pair:triangle:semicircle:right')).toBe(true)
		expect(images.has('earthly:marker:square')).toBe(true)
		expect(images.has('earthly:marker:rect')).toBe(true)

		// Verify z-order of every new layer relative to existing layers.
		const indexOf = (id: string) => layers.findIndex((layer) => layer.id === id)
		expect(indexOf(manager.LAYER_FILL)).toBeGreaterThanOrEqual(0)
		expect(indexOf(manager.LAYER_FILL_PATTERN)).toBeGreaterThan(indexOf(manager.LAYER_FILL))
		expect(indexOf(manager.LAYER_LINE)).toBeGreaterThan(indexOf(manager.LAYER_FILL_PATTERN))
		expect(indexOf(manager.LAYER_LINE_SYMBOL_DENSE)).toBeGreaterThan(
			indexOf(manager.LAYER_LINE_DOTTED),
		)
		expect(indexOf(manager.LAYER_LINE_SYMBOL_PAIR)).toBeLessThan(indexOf(manager.LAYER_LINE_ARROW))
		expect(indexOf(manager.LAYER_POINT_MARKER)).toBeGreaterThan(indexOf(manager.LAYER_POINT))
		expect(indexOf(manager.LAYER_POINT_MARKER)).toBeLessThan(indexOf(manager.LAYER_POINT_ICON))
		expect(indexOf(manager.LAYER_POINT_ICON_COLOR)).toBeGreaterThan(
			indexOf(manager.LAYER_POINT_ICON),
		)
		expect(indexOf(manager.LAYER_POINT_ICON_COLOR)).toBeLessThan(
			indexOf(manager.LAYER_ANNOTATION_ANCHOR),
		)
		expect(indexOf(manager.LAYER_LINE_LABEL_INLINE)).toBeGreaterThan(
			indexOf(manager.LAYER_LINE_LABEL),
		)

		// Every layer emitted by LayerManager must validate cleanly against MapLibre style-spec.
		const styleErrors = validateStyleMin({
			version: 8,
			glyphs: 'https://example.invalid/{fontstack}/{range}.pbf',
			sources: Object.fromEntries(
				Array.from(sources.entries()).map(([id, spec]) => [id, spec]),
			) as Record<string, { type: 'geojson'; data: FeatureCollection }>,
			layers,
		})
		expect(styleErrors).toEqual([])

		// removeLayers cleans up every layer and source without leftovers.
		manager.removeLayers()
		expect(layers).toHaveLength(0)
		expect(sources.size).toBe(0)
	})
})

describe('LayerManager Phase 2 custom symbol registration', () => {
	afterEach(() => {
		clearCustomSymbols()
	})

	test('registers dataset earthly:symbols into customIconLoader during setupLayers', () => {
		const { map } = createFakeEditorMap()
		const manager = new LayerManager()
		manager.onAdd(map)

		const initialData: FeatureCollection & { properties?: Record<string, unknown> } = {
			type: 'FeatureCollection',
			properties: {
				[EARTHLY_SYMBOLS_PROPERTY]: [
					{
						shortcode: 'radar_site',
						url: 'https://blossom.earthly.city/radar.svg',
						sdf: true,
					},
				],
			},
			features: [
				{
					type: 'Feature',
					id: 'site-1',
					geometry: { type: 'Point', coordinates: [16.37, 48.21] },
					properties: {
						meta: 'feature',
						displayIcon: 'emoji:radar_site',
					},
				},
			],
		}

		manager.setupLayers(() => initialData)

		expect(getRegisteredCustomSymbol('emoji:radar_site')).toEqual({
			shortcode: 'radar_site',
			url: 'https://blossom.earthly.city/radar.svg',
			sdf: true,
		})
	})
})
