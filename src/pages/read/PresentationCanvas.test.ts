import { AccountManager } from 'applesauce-accounts'
import { EventStore } from 'applesauce-core'
import { AccountsProvider, EventStoreProvider } from 'applesauce-react/providers'
import { describe, expect, test } from 'bun:test'
import type { Feature, Geometry } from 'geojson'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
	materializePresentationLayers,
	type PresentationLayerMaterializationInput,
} from '@/features/geo-editor/map-presentation/materialize'
import {
	collectPresentationCalloutDatasets,
	collectPresentationCanvasGeometryChoices,
	PresentationCanvas,
	PresentationMapDisplayControls,
	presentationFitCollection,
	resolvePresentationInitialViewport,
} from './PresentationCanvas'

const source = `37515:${'11'.repeat(32)}:map` as const

function layer(id: string, visible: boolean): PresentationLayerMaterializationInput {
	return {
		carrierId: 'story',
		layer: { id, source, visible, opacityMultiplier: 1 },
		featureCollection: {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					id,
					properties: {},
					geometry: { type: 'Point', coordinates: [1, 2] },
				},
			],
		},
	}
}

describe('Reader presentation fit', () => {
	test('fits only layers visible in the effective view', () => {
		expect(
			presentationFitCollection([layer('shown', true), layer('hidden', false)]).features,
		).toHaveLength(1)
		expect(
			presentationFitCollection([layer('shown', true), layer('hidden', false)]).features[0]?.id,
		).toEqual(expect.stringContaining(':feature:shown:0'))
	})

	test('reapplies feature selectors and never widens empty or stale selections', () => {
		const input: PresentationLayerMaterializationInput = {
			...layer('selective', true),
			layer: {
				id: 'selective',
				source,
				visible: true,
				opacityMultiplier: 1,
				featureIds: ['keep', 'missing'],
			},
			featureCollection: {
				type: 'FeatureCollection',
				features: [
					{
						type: 'Feature',
						id: 'keep',
						properties: {},
						geometry: { type: 'Point', coordinates: [1, 2] },
					},
					{
						type: 'Feature',
						id: 'not-selected',
						properties: {},
						geometry: { type: 'Point', coordinates: [20, 30] },
					},
				],
			},
		}
		expect(presentationFitCollection([input]).features.map((feature) => feature.id)).toEqual([
			expect.stringContaining(':feature:keep:0'),
		])
		expect(
			presentationFitCollection([{ ...input, layer: { ...input.layer, featureIds: [] } }]).features,
		).toEqual([])
		expect(
			presentationFitCollection([{ ...input, layer: { ...input.layer, featureIds: ['missing'] } }])
				.features,
		).toEqual([])
	})
})

describe('Reader presentation geometry choices', () => {
	test('deduplicates visual sublayers but keeps duplicate authored instances', () => {
		const collection = {
			type: 'FeatureCollection' as const,
			features: [
				{
					type: 'Feature' as const,
					id: 'shared',
					properties: { name: 'Shared feature' },
					geometry: { type: 'Point' as const, coordinates: [1, 2] },
				},
			],
		}
		const inputs: PresentationLayerMaterializationInput[] = [
			{
				carrierId: 'story',
				layer: { id: 'first', source, visible: true, opacityMultiplier: 1 },
				featureCollection: collection,
				sourceEvent: { id: 'event', pubkey: '11'.repeat(32), datasetId: 'map' },
			},
			{
				carrierId: 'story',
				layer: { id: 'second', source, visible: true, opacityMultiplier: 0.5 },
				featureCollection: collection,
				sourceEvent: { id: 'event', pubkey: '11'.repeat(32), datasetId: 'map' },
			},
		]
		const materialized = materializePresentationLayers(inputs)
		const first = materialized[0]?.featureCollection.features[0]
		const second = materialized[1]?.featureCollection.features[0]
		if (!first || !second) throw new Error('Expected materialized Reader features')
		const rendered = [first, first, second, second] as Feature<Geometry>[]
		const choices = collectPresentationCanvasGeometryChoices(rendered, inputs)

		expect(choices).toHaveLength(2)
		expect(choices.map((choice) => choice.provenance.layerId)).toEqual(['first', 'second'])
		expect(new Set(choices.map((choice) => choice.id)).size).toBe(2)
	})
})

describe('Reader presentation display controls', () => {
	function renderCanvas(compact: boolean) {
		return renderToStaticMarkup(
			createElement(
				TooltipProvider,
				null,
				createElement(
					EventStoreProvider,
					{ eventStore: new EventStore() },
					createElement(
						AccountsProvider,
						{ manager: new AccountManager() },
						createElement(PresentationCanvas, {
							carrierId: 'story-reader',
							mapRef: { current: null },
							layers: [layer('shown', true)],
							cameraIntentId: 'opening',
							compact,
						}),
					),
				),
			),
		)
	}

	test('renders MapDisplayPopover controls with Background, Callouts, and Theme options', () => {
		const html = renderToStaticMarkup(
			createElement(PresentationMapDisplayControls, {
				backgroundMode: 'combined',
				onBackgroundModeChange: () => {},
				calloutsEnabled: true,
				calloutDisplayMode: 'compact',
				onToggleCallouts: () => {},
				onCalloutDisplayModeChange: () => {},
				theme: 'dark',
				onThemeChange: () => {},
			}),
		)

		expect(html).toContain('data-testid="map-display-trigger"')
		expect(html).toContain('data-testid="map-display-popover"')
		expect(html).toContain('popover="auto"')
		expect(html).toContain('Background')
		expect(html).toContain('Map')
		expect(html).toContain('Satellite')
		expect(html).toContain('Hybrid')
		expect(html).toContain('Callouts')
		expect(html).toContain('Compact')
		expect(html).toContain('Theme')
		expect(html).toContain('Dark')
		expect(html).not.toContain('Map background:')
		expect(html).not.toContain('Toggle fullscreen')
	})

	test('wires GeoEditorMap with initial viewport, mapSource, persistViewport={false}, and ResizeObserver', async () => {
		const source = await Bun.file(new URL('./PresentationCanvas.tsx', import.meta.url)).text()
		expect(source).toContain('showBackgroundControl={false}')
		expect(source).toContain('showFullscreen={false}')
		expect(source).toContain('persistViewport={persistViewport}')
		expect(source).toContain('mapSource={mapSource}')
		expect(source).toContain('center={initialViewport.center}')
		expect(source).toContain('zoom={initialViewport.zoom}')
		expect(source).toContain('new ResizeObserver')
		expect(source).toContain('<PresentationMapDisplayControls')
		expect(renderCanvas(false)).toContain('aria-label="Story map"')
		expect(renderCanvas(true)).toContain('aria-label="Story figure map"')
	})

	test('resolvePresentationInitialViewport seeds figure camera immediately and falls back to fit midpoint', () => {
		expect(
			resolvePresentationInitialViewport(
				{ center: [147.3, -42.9], zoom: 6.5 },
				presentationFitCollection([layer('shown', true)]),
			),
		).toEqual({
			center: [147.3, -42.9],
			zoom: 6.5,
			bearing: 0,
			pitch: 0,
		})

		expect(
			resolvePresentationInitialViewport(
				{ center: [10, 50], zoom: 8, bearing: 15, pitch: 30 },
				undefined,
			),
		).toEqual({
			center: [10, 50],
			zoom: 8,
			bearing: 15,
			pitch: 30,
		})

		expect(
			resolvePresentationInitialViewport(undefined, {
				type: 'FeatureCollection',
				features: [
					{ type: 'Feature', geometry: { type: 'Point', coordinates: [10, 20] }, properties: {} },
					{ type: 'Feature', geometry: { type: 'Point', coordinates: [30, 40] }, properties: {} },
				],
			}),
		).toEqual({
			center: [20, 30],
		})

		expect(
			resolvePresentationInitialViewport(undefined, { type: 'FeatureCollection', features: [] }),
		).toEqual({})
	})

	test('collectPresentationCalloutDatasets includes only visible layers', () => {
		const materialized = materializePresentationLayers([
			layer('shown', true),
			layer('hidden', false),
		])
		const datasets = collectPresentationCalloutDatasets(materialized)
		expect(datasets).toHaveLength(1)
		expect(datasets[0]?.collection.features).toHaveLength(1)
	})
})
