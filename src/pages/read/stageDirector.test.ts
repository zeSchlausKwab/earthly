import { describe, expect, test } from 'bun:test'
import { distance as turfDistance, length as turfLength } from '@turf/turf'
import type { Feature, FeatureCollection } from 'geojson'
import type * as maplibregl from 'maplibre-gl'
import {
	applyStageMarkups,
	applyStageRouteOverlay,
	buildProgressiveRouteData,
	buildStageMarkupData,
	clearStageMarkups,
	clearStageRouteOverlay,
	STAGE_MARKUP_ARROWS_LAYER_ID,
	STAGE_MARKUP_CASING_LAYER_ID,
	STAGE_MARKUP_FILL_LAYER_ID,
	STAGE_MARKUP_LABELS_LAYER_ID,
	STAGE_MARKUP_LINE_LAYER_ID,
	STAGE_MARKUP_LINE_SOURCE_ID,
	type StageMarkupRenderItem,
} from './stageDirector'

const lineFeature: Feature = {
	type: 'Feature',
	id: 'route-1',
	properties: {},
	geometry: {
		type: 'LineString',
		coordinates: [
			[0, 0],
			[0, 1],
			[0, 2],
		],
	},
}

interface MockSource {
	data: FeatureCollection
	setData: (next: FeatureCollection) => void
}

function must<T>(value: T | null | undefined, label: string): T {
	if (value == null) throw new Error(`Expected ${label} to be defined`)
	return value
}

function createMockMap(initialLayers: string[] = []) {
	const sources = new Map<string, MockSource>()
	const layerOrder: string[] = [...initialLayers]
	const layerSpecs = new Map<string, Record<string, unknown>>()
	const paintUpdates: Array<{ layerId: string; name: string; value: unknown }> = []
	const images = new Set<string>()

	const map = {
		getStyle: () => ({
			layers: layerOrder.map((id) => ({
				id,
				...(layerSpecs.get(id) ?? {}),
			})),
		}),
		getSource: (id: string) => sources.get(id),
		addSource: (id: string, spec: { type: string; data: FeatureCollection }) => {
			const entry: MockSource = {
				data: spec.data,
				setData(next: FeatureCollection) {
					entry.data = next
				},
			}
			sources.set(id, entry)
		},
		removeSource: (id: string) => {
			sources.delete(id)
		},
		getLayer: (id: string) =>
			layerOrder.includes(id) ? (layerSpecs.get(id) ?? { id }) : undefined,
		addLayer: (spec: { id: string } & Record<string, unknown>) => {
			layerOrder.push(spec.id)
			layerSpecs.set(spec.id, spec)
		},
		removeLayer: (id: string) => {
			const idx = layerOrder.indexOf(id)
			if (idx >= 0) layerOrder.splice(idx, 1)
			layerSpecs.delete(id)
		},
		moveLayer: (id: string) => {
			const idx = layerOrder.indexOf(id)
			if (idx >= 0) {
				layerOrder.splice(idx, 1)
				layerOrder.push(id)
			}
		},
		setPaintProperty: (layerId: string, name: string, value: unknown) => {
			paintUpdates.push({ layerId, name, value })
		},
		hasImage: (id: string) => images.has(id),
		addImage: (id: string) => {
			images.add(id)
		},
	}

	return {
		map: map as unknown as maplibregl.Map,
		sources,
		layerOrder,
		layerSpecs,
		paintUpdates,
	}
}

describe('Earthly stage progressive route slicing', () => {
	test('returns empty lines and start point at progress 0', () => {
		const res = buildProgressiveRouteData([lineFeature], 0)
		expect(res.lines.features).toHaveLength(0)
		expect(res.head).toEqual([0, 0])
		expect(res.headBearing).toBeNull()
	})

	test('slices halfway along the route at progress 0.5 with northward bearing', () => {
		const res = buildProgressiveRouteData([lineFeature], 0.5)
		expect(res.lines.features).toHaveLength(1)
		expect(res.head?.[0]).toBeCloseTo(0, 3)
		expect(res.head?.[1]).toBeCloseTo(1, 2)
		expect(res.headBearing).toBeCloseTo(0, 1)
	})

	test('returns complete route and endpoint at progress 1', () => {
		const res = buildProgressiveRouteData([lineFeature], 1)
		expect(res.lines.features).toHaveLength(1)
		expect(res.head).toEqual([0, 2])
		expect(res.headBearing).toBeCloseTo(0, 1)
	})

	test('supports optional showArrowHead on stage route overlay and cleans up', () => {
		const mock = createMockMap(['dataset-lines'])
		const res = buildProgressiveRouteData([lineFeature], 0.6)
		applyStageRouteOverlay(mock.map, res.lines, res.head, {
			color: '#dc2626',
			showArrowHead: true,
		})
		expect(mock.layerOrder).toContain('earthly-stage-route-head-arrow')
		const headData = mock.sources.get('earthly-stage-route-head')?.data
		expect(headData?.features[0]?.properties?.headKind).toBe('arrow')
		expect(headData?.features[0]?.properties?.arrowBearing).toBeCloseTo(0, 1)

		clearStageRouteOverlay(mock.map)
		expect(mock.layerOrder).toEqual(['dataset-lines'])
		expect(mock.sources.size).toBe(0)
	})
})

describe('buildStageMarkupData', () => {
	test('curved-arrow draws progressively with moving oriented arrowhead and label fade-in', () => {
		const spec = {
			id: 'escape-arc',
			kind: 'curved-arrow' as const,
			start: [13.39228, 52.53704] as const,
			end: [13.39362, 52.53618] as const,
			color: '#f59e0b',
			casingColor: '#ffffff',
			width: 5,
			label: '57 escapees',
			animate: 'draw' as const,
		}

		const atZero = buildStageMarkupData([{ spec, progress: 0 }])
		expect(atZero.lines.features).toHaveLength(0)
		expect(atZero.arrows.features).toHaveLength(0)

		const atHalf = buildStageMarkupData([{ spec, progress: 0.5 }])
		const atFull = buildStageMarkupData([{ spec, progress: 1 }])

		expect(atHalf.lines.features).toHaveLength(1)
		expect(atHalf.arrows.features).toHaveLength(1)
		expect(atFull.lines.features).toHaveLength(1)
		expect(atFull.arrows.features).toHaveLength(1)

		const halfLen = turfLength(must(atHalf.lines.features[0], 'half line'), { units: 'meters' })
		const fullLen = turfLength(must(atFull.lines.features[0], 'full line'), { units: 'meters' })
		expect(halfLen).toBeGreaterThan(0)
		expect(halfLen / fullLen).toBeCloseTo(0.5, 1)

		const arrowProps = must(atHalf.arrows.features[0]?.properties, 'arrow properties')
		expect(arrowProps.strokeColor).toBe('#f59e0b')
		expect(typeof arrowProps.arrowBearing).toBe('number')
		expect(Number.isFinite(arrowProps.arrowBearing)).toBe(true)

		expect(atHalf.labels.features[0]?.properties?.textOpacity).toBeGreaterThan(0)
		expect(atHalf.labels.features[0]?.properties?.textOpacity).toBeLessThan(1)
		expect(atFull.labels.features[0]?.properties?.label).toBe('57 escapees')
		expect(atFull.labels.features[0]?.properties?.textOpacity).toBe(1)

		// Fade mode renders full curve at progress-scaled opacity
		const fadeMid = buildStageMarkupData([{ spec: { ...spec, animate: 'fade' }, progress: 0.5 }])
		const fadeLen = turfLength(must(fadeMid.lines.features[0], 'fade line'), { units: 'meters' })
		expect(fadeLen).toBeCloseTo(fullLen, 1)
		expect(fadeMid.lines.features[0]?.properties?.strokeOpacity).toBeCloseTo(0.98 * 0.5, 3)

		// Exit fade scales stroke, arrow, and label opacity cleanly
		const fading = buildStageMarkupData([{ spec, progress: 1, opacity: 0.4 }])
		expect(fading.lines.features[0]?.properties?.strokeOpacity).toBeCloseTo(0.98 * 0.4, 3)
		expect(fading.arrows.features[0]?.properties?.strokeOpacity).toBeCloseTo(0.98 * 0.4, 3)
		expect(fading.labels.features[0]?.properties?.textOpacity).toBeCloseTo(0.4, 3)
	})

	test('circle expands geodesic radius from 0.08*R to R and pulses smoothly', () => {
		const center: [number, number] = [13.39228, 52.53704]
		const targetR = 100
		const spec = {
			id: 'blast-zone',
			kind: 'circle' as const,
			center,
			radiusMeters: targetR,
			color: '#ef4444',
			fillOpacity: 0.2,
			label: '100 m zone',
			animate: 'expand' as const,
		}

		const atStart = buildStageMarkupData([{ spec, progress: 0 }])
		const atEnd = buildStageMarkupData([{ spec, progress: 1 }])

		expect(atStart.fills.features).toHaveLength(1)
		expect(atStart.lines.features).toHaveLength(1)
		const startSample = must(atStart.fills.features[0]?.geometry.coordinates[0]?.[0], 'start ring')
		const endSample = must(atEnd.fills.features[0]?.geometry.coordinates[0]?.[0], 'end ring')
		const rStart = turfDistance(center, startSample, { units: 'meters' })
		const rEnd = turfDistance(center, endSample, { units: 'meters' })

		expect(rStart).toBeCloseTo(targetR * 0.08, 0)
		expect(rEnd).toBeCloseTo(targetR, 0)
		expect(atEnd.labels.features[0]?.properties?.label).toBe('100 m zone')

		// Pulse mode subtly modulates radius around R across phase
		const pulsePeak = buildStageMarkupData([
			{ spec: { ...spec, animate: 'pulse' }, progress: 1, phase: 0.125 },
		])
		const pulseTrough = buildStageMarkupData([
			{ spec: { ...spec, animate: 'pulse' }, progress: 1, phase: 0.375 },
		])
		const peakSample = must(pulsePeak.fills.features[0]?.geometry.coordinates[0]?.[0], 'peak ring')
		const troughSample = must(
			pulseTrough.fills.features[0]?.geometry.coordinates[0]?.[0],
			'trough ring',
		)
		const rPeak = turfDistance(center, peakSample, { units: 'meters' })
		const rTrough = turfDistance(center, troughSample, { units: 'meters' })
		expect(rPeak).toBeGreaterThan(targetR * 1.03)
		expect(rTrough).toBeLessThan(targetR * 0.97)
	})

	test('range-rings renders concentric rings and formatted ring-edge distance labels', () => {
		const res = buildStageMarkupData([
			{
				spec: {
					id: 'radar-rings',
					kind: 'range-rings',
					center: [13.3926, 52.5364],
					radiiMeters: [50, 100, 200],
					label: 'Perimeter',
					animate: 'expand',
				},
				progress: 1,
			},
		])

		expect(res.lines.features).toHaveLength(3)
		expect(res.labels.features.map((f) => f.properties?.label)).toEqual([
			'50 m',
			'100 m',
			'Perimeter · 200 m',
		])
	})

	test('dimension stretches outward from midpoint with opposing arrowheads and distance label', () => {
		const start: [number, number] = [13.39228, 52.53704]
		const end: [number, number] = [13.39398, 52.53625]
		const spec = {
			id: 'tunnel-span',
			kind: 'dimension' as const,
			start,
			end,
			offsetMeters: 20,
			unit: 'm' as const,
			animate: 'stretch' as const,
		}

		const atHalf = buildStageMarkupData([{ spec, progress: 0.5 }])
		const atFull = buildStageMarkupData([{ spec, progress: 1 }])

		expect(atHalf.lines.features).toHaveLength(1)
		expect(atHalf.arrows.features).toHaveLength(2)

		const halfBar = must(atHalf.lines.features[0], 'half dimension bar')
		const fullBar = must(
			atFull.lines.features.find((f) => f.id === 'tunnel-span:bar'),
			'full dimension bar',
		)
		const halfBarLen = turfLength(halfBar, { units: 'meters' })
		const fullBarLen = turfLength(fullBar, { units: 'meters' })
		expect(halfBarLen / fullBarLen).toBeCloseTo(0.5, 1)

		// At progress 1: main bar + 2 witness ticks = 3 lines
		expect(atFull.lines.features).toHaveLength(3)
		expect(atFull.arrows.features).toHaveLength(2)

		const b0 = Number(atFull.arrows.features[0]?.properties?.arrowBearing)
		const b1 = Number(atFull.arrows.features[1]?.properties?.arrowBearing)
		const angleDiff = Math.abs(((b1 - b0 + 540) % 360) - 180)
		expect(angleDiff).toBeCloseTo(180, 0)

		expect(atFull.labels.features).toHaveLength(1)
		expect(String(atFull.labels.features[0]?.properties?.label)).toMatch(/^\d+ m$/)
		expect(atFull.labels.features[0]?.properties?.textOpacity).toBe(1)

		// Fade mode respects customLabel and scales opacity cleanly
		const fadeDim = buildStageMarkupData([
			{ spec: { ...spec, animate: 'fade', customLabel: '145 m tunnel' }, progress: 0.5 },
		])
		expect(fadeDim.labels.features[0]?.properties?.label).toBe('145 m tunnel')
		expect(fadeDim.labels.features[0]?.properties?.textOpacity).toBeCloseTo(0.5, 4)
	})

	test('spotlight smoothly ramps fillOpacity and supports iris expand animation', () => {
		const center: [number, number] = [13.39228, 52.53704]
		const spec = {
			id: 'bakery-spot',
			kind: 'spotlight' as const,
			center,
			radiusMeters: 45,
			dimOpacity: 0.5,
			strokeColor: '#f59e0b',
			animate: 'fade' as const,
		}

		const atZero = buildStageMarkupData([{ spec, progress: 0 }])
		expect(atZero.fills.features).toHaveLength(0)

		const atHalf = buildStageMarkupData([{ spec, progress: 0.5 }])
		const atFull = buildStageMarkupData([{ spec, progress: 1 }])

		expect(atHalf.fills.features).toHaveLength(1)
		expect(atHalf.fills.features[0]?.geometry.coordinates).toHaveLength(2)
		expect(atHalf.fills.features[0]?.properties?.fillOpacity).toBeCloseTo(0.25, 4)
		expect(atFull.fills.features[0]?.properties?.fillOpacity).toBeCloseTo(0.5, 4)
		expect(atFull.lines.features).toHaveLength(1)
		expect(atFull.lines.features[0]?.properties?.strokeColor).toBe('#f59e0b')

		// Expand mode opens the iris radius smoothly from 0.12*R toward R
		const expandMid = buildStageMarkupData([
			{ spec: { ...spec, animate: 'expand' }, progress: 0.5 },
		])
		const expandHoleSample = must(
			expandMid.fills.features[0]?.geometry.coordinates[1]?.[0],
			'expand hole sample',
		)
		const rMid = turfDistance(center, expandHoleSample, { units: 'meters' })
		expect(rMid).toBeCloseTo(45 * (0.12 + 0.88 * 0.5), 0)
	})

	test('omits items completely when opacity is 0', () => {
		const items: StageMarkupRenderItem[] = [
			{
				spec: {
					id: 'gone',
					kind: 'circle',
					center: [13.39, 52.53],
					radiusMeters: 50,
				},
				progress: 1,
				opacity: 0,
			},
		]
		const res = buildStageMarkupData(items)
		expect(res.fills.features).toHaveLength(0)
		expect(res.lines.features).toHaveLength(0)
		expect(res.arrows.features).toHaveLength(0)
		expect(res.labels.features).toHaveLength(0)
	})
})

describe('applyStageMarkups and clearStageMarkups MapLibre layer management', () => {
	test('mounts exact 5 markup layers in bottom-to-top order above dataset layers and updates idempotently', () => {
		const mock = createMockMap(['basemap-roads', 'earthly-presentation-dataset-fill'])

		const ok = applyStageMarkups(mock.map, [
			{
				spec: {
					id: 'arrow-a',
					kind: 'curved-arrow',
					start: [13.392, 52.537],
					end: [13.394, 52.536],
					label: 'Route',
				},
				progress: 0.5,
			},
		])
		expect(ok).toBe(true)
		expect(mock.layerOrder).toEqual([
			'basemap-roads',
			'earthly-presentation-dataset-fill',
			STAGE_MARKUP_FILL_LAYER_ID,
			STAGE_MARKUP_CASING_LAYER_ID,
			STAGE_MARKUP_LINE_LAYER_ID,
			STAGE_MARKUP_ARROWS_LAYER_ID,
			STAGE_MARKUP_LABELS_LAYER_ID,
		])

		// Calling again with empty list updates sources cleanly without duplicating layers
		applyStageMarkups(mock.map, [])
		expect(mock.layerOrder).toHaveLength(7)
		expect(mock.sources.get(STAGE_MARKUP_LINE_SOURCE_ID)?.data.features).toHaveLength(0)

		// If a dataset layer gets inserted on top later, markups hoist back above it cleanly
		mock.map.addLayer({ id: 'earthly-presentation-late-layer', type: 'line', source: 'x' } as never)
		applyStageMarkups(mock.map, [
			{
				spec: {
					id: 'spot-1',
					kind: 'spotlight',
					center: [13.392, 52.537],
					radiusMeters: 40,
				},
				progress: 1,
			},
		])
		expect(mock.layerOrder.slice(-5)).toEqual([
			STAGE_MARKUP_FILL_LAYER_ID,
			STAGE_MARKUP_CASING_LAYER_ID,
			STAGE_MARKUP_LINE_LAYER_ID,
			STAGE_MARKUP_ARROWS_LAYER_ID,
			STAGE_MARKUP_LABELS_LAYER_ID,
		])

		// clearStageMarkups tears down all 5 layers and 4 sources cleanly
		clearStageMarkups(mock.map)
		expect(mock.layerOrder).toEqual([
			'basemap-roads',
			'earthly-presentation-dataset-fill',
			'earthly-presentation-late-layer',
		])
		expect(mock.sources.size).toBe(0)
	})

	test('returns false safely when map is null', () => {
		expect(applyStageMarkups(null, [])).toBe(false)
	})
})
