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
	collectMapGeoJsonFeatures,
	computeStagePinLayout,
	estimateStagePinCardSize,
	matchStoryFeaturesByIds,
	STAGE_MARKUP_ARROWS_LAYER_ID,
	STAGE_PIN_DOT_RADIUS_PX,
	STAGE_PIN_OFFSET_PX,
	STAGE_PIN_STEM_PX,
	STAGE_MARKUP_CASING_LAYER_ID,
	STAGE_MARKUP_FILL_LAYER_ID,
	STAGE_MARKUP_GLOW_CORE_LAYER_ID,
	STAGE_MARKUP_GLOW_MID_LAYER_ID,
	STAGE_MARKUP_GLOW_OUTER_LAYER_ID,
	STAGE_MARKUP_GLOW_SOURCE_ID,
	STAGE_MARKUP_ICON_NAMES,
	STAGE_MARKUP_ICON_SVGS,
	STAGE_MARKUP_ICONS_LAYER_ID,
	STAGE_MARKUP_ICONS_SOURCE_ID,
	STAGE_MARKUP_LABELS_LAYER_ID,
	STAGE_MARKUP_LINE_LAYER_ID,
	STAGE_MARKUP_LINE_SOURCE_ID,
	type StageMarkupRenderItem,
} from './stageDirector'
import {
	blendColorTowardWhite,
	drawStageIconBadgeToContext,
	resolveStageIconPalette,
	type IconCanvasContext2D,
} from './stageMarkupIcons'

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

function createMockMap(
	initialLayers: string[] = [],
	initialSources: Record<string, FeatureCollection> = {},
) {
	const sources = new Map<string, MockSource>()
	for (const [id, data] of Object.entries(initialSources)) {
		const entry: MockSource = {
			data,
			setData(next: FeatureCollection) {
				entry.data = next
			},
		}
		sources.set(id, entry)
	}
	const layerOrder: string[] = [...initialLayers]
	const layerSpecs = new Map<string, Record<string, unknown>>()
	const paintUpdates: Array<{ layerId: string; name: string; value: unknown }> = []
	const images = new Map<string, { data: unknown; options: unknown }>()

	const map = {
		getStyle: () => ({
			sources: Object.fromEntries(
				Array.from(sources.entries()).map(([id, entry]) => [
					id,
					{ type: 'geojson', data: entry.data },
				]),
			),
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
		addLayer: (spec: { id: string } & Record<string, unknown>, beforeId?: string) => {
			const beforeIdx = beforeId ? layerOrder.indexOf(beforeId) : -1
			if (beforeIdx >= 0) layerOrder.splice(beforeIdx, 0, spec.id)
			else layerOrder.push(spec.id)
			layerSpecs.set(spec.id, spec)
		},
		removeLayer: (id: string) => {
			const idx = layerOrder.indexOf(id)
			if (idx >= 0) layerOrder.splice(idx, 1)
			layerSpecs.delete(id)
		},
		moveLayer: (id: string, beforeId?: string) => {
			const idx = layerOrder.indexOf(id)
			if (idx >= 0) {
				layerOrder.splice(idx, 1)
				const targetIdx = beforeId ? layerOrder.indexOf(beforeId) : -1
				if (targetIdx >= 0) layerOrder.splice(targetIdx, 0, id)
				else layerOrder.push(id)
			}
		},
		setPaintProperty: (layerId: string, name: string, value: unknown) => {
			paintUpdates.push({ layerId, name, value })
		},
		hasImage: (id: string) => images.has(id),
		addImage: (id: string, data: unknown, options?: unknown) => {
			images.set(id, { data, options })
		},
	}

	return {
		map: map as unknown as maplibregl.Map,
		sources,
		layerOrder,
		layerSpecs,
		paintUpdates,
		images,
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

describe('route neon glow upgrade (glowStyle)', () => {
	test('keeps subtle / omitted glowStyle backwards compatible', () => {
		const mock = createMockMap(['basemap'])
		const res = buildProgressiveRouteData([lineFeature], 0.75)

		applyStageRouteOverlay(mock.map, res.lines, res.head, {
			color: '#f59e0b',
			casingColor: '#ffffff',
			width: 5,
		})

		const glowPaint = mock.layerSpecs.get('earthly-stage-route-glow')?.paint as Record<
			string,
			unknown
		>
		const casingPaint = mock.layerSpecs.get('earthly-stage-route-casing')?.paint as Record<
			string,
			unknown
		>
		const linePaint = mock.layerSpecs.get('earthly-stage-route-line')?.paint as Record<
			string,
			unknown
		>
		const haloPaint = mock.layerSpecs.get('earthly-stage-route-head-halo')?.paint as Record<
			string,
			unknown
		>

		expect(glowPaint['line-width']).toBe(14)
		expect(glowPaint['line-blur']).toBe(4)
		expect(glowPaint['line-opacity']).toBe(0.32)
		expect(casingPaint['line-color']).toBe('#ffffff')
		expect(casingPaint['line-width']).toBe(9)
		expect(casingPaint['line-blur']).toBe(0)
		expect(linePaint['line-color']).toBe('#f59e0b')
		expect(linePaint['line-width']).toBe(5)
		expect(haloPaint['circle-radius']).toBe(13)
	})

	test('upgrades route to 3-pass neon glow stack when glowStyle is neon and resets cleanly to subtle', () => {
		const mock = createMockMap(['basemap'])
		const res = buildProgressiveRouteData([lineFeature], 0.8)

		applyStageRouteOverlay(mock.map, res.lines, res.head, {
			color: '#ef4444',
			width: 5,
			glowStyle: 'neon',
		})

		const outerPaint = mock.layerSpecs.get('earthly-stage-route-glow')?.paint as Record<
			string,
			unknown
		>
		const midPaint = mock.layerSpecs.get('earthly-stage-route-casing')?.paint as Record<
			string,
			unknown
		>
		const corePaint = mock.layerSpecs.get('earthly-stage-route-line')?.paint as Record<
			string,
			unknown
		>
		const haloPaint = mock.layerSpecs.get('earthly-stage-route-head-halo')?.paint as Record<
			string,
			unknown
		>

		expect(outerPaint['line-color']).toBe('#ef4444')
		expect(outerPaint['line-width']).toBeGreaterThanOrEqual(14)
		expect(outerPaint['line-blur']).toBe(10)
		expect(outerPaint['line-opacity']).toBe(0.3)

		expect(midPaint['line-color']).toBe('#ef4444')
		expect(midPaint['line-width']).toBeGreaterThanOrEqual(7)
		expect(midPaint['line-blur']).toBe(4)
		expect(midPaint['line-opacity']).toBe(0.6)

		expect(corePaint['line-color']).toBe(blendColorTowardWhite('#ef4444', 0.72))
		expect(corePaint['line-width']).toBeCloseTo(2.75, 2)
		expect(corePaint['line-opacity']).toBe(0.98)
		expect(haloPaint['circle-radius']).toBe(16)

		// Switching back to subtle without clearing updates all paint properties cleanly
		mock.paintUpdates.length = 0
		applyStageRouteOverlay(mock.map, res.lines, res.head, {
			color: '#ef4444',
			casingColor: '#ffffff',
			width: 5,
			glowStyle: 'subtle',
		})
		expect(
			mock.paintUpdates.find(
				(u) => u.layerId === 'earthly-stage-route-casing' && u.name === 'line-blur',
			)?.value,
		).toBe(0)
		expect(
			mock.paintUpdates.find(
				(u) => u.layerId === 'earthly-stage-route-line' && u.name === 'line-color',
			)?.value,
		).toBe('#ef4444')
	})
})

describe('feature-glow markup', () => {
	const eastFalklandPolygon: Feature = {
		type: 'Feature',
		id: 'render-east-falkland',
		properties: {
			name: 'East Falkland',
			featureId: 'east-falkland',
			earthlyPresentationSourceFeatureId: 'east-falkland',
		},
		geometry: {
			type: 'Polygon',
			coordinates: [
				[
					[-59.2, -52.0],
					[-57.8, -52.0],
					[-57.8, -51.3],
					[-59.2, -51.3],
					[-59.2, -52.0],
				],
			],
		},
	}

	const southGeorgiaFeature: Feature = {
		type: 'Feature',
		id: 'south-georgia',
		properties: { id: 'sg-01', name: 'South Georgia' },
		geometry: {
			type: 'MultiPolygon',
			coordinates: [
				[
					[
						[-37.5, -54.6],
						[-36.0, -54.6],
						[-36.0, -54.0],
						[-37.5, -54.0],
						[-37.5, -54.6],
					],
				],
			],
		},
	}

	const derivedProxyFeature: Feature = {
		type: 'Feature',
		id: 'render-east-falkland:geometry-proxy',
		properties: {
			name: 'East Falkland',
			featureId: 'east-falkland',
			proxyFeature: true,
		},
		geometry: { type: 'Point', coordinates: [-58.5, -51.65] },
	}

	test('matches story features by feature.id, properties.id, properties.featureId, and case-insensitive properties.name while skipping derived proxies', () => {
		const pool = [eastFalklandPolygon, southGeorgiaFeature, derivedProxyFeature]

		expect(matchStoryFeaturesByIds(['south-georgia'], pool)).toHaveLength(1)
		expect(matchStoryFeaturesByIds(['sg-01'], pool)).toHaveLength(1)
		expect(matchStoryFeaturesByIds(['east-falkland'], pool)).toHaveLength(1)
		expect(matchStoryFeaturesByIds(['EAST FALKLAND', 'south georgia'], pool)).toHaveLength(2)
		// Duplicate queries matching the same feature collapse cleanly
		expect(matchStoryFeaturesByIds(['east-falkland', 'east falkland'], pool)).toHaveLength(1)
	})

	test('renders 3-pass neon glow stack with exact spec metrics and deterministic pulsing fill', () => {
		const spec = {
			id: 'falklands-glow',
			kind: 'feature-glow' as const,
			featureIds: ['east-falkland'],
			color: '#f59e0b',
			fillOpacity: 0.28,
			glowStyle: 'neon' as const,
			animate: 'fade' as const,
		}

		const fadeFull = buildStageMarkupData(
			[{ spec, progress: 1, opacity: 1 }],
			[eastFalklandPolygon],
		)
		expect(fadeFull.fills.features).toHaveLength(1)
		expect(fadeFull.glowLines.features).toHaveLength(1)
		expect(fadeFull.fills.features[0]?.properties?.fillOpacity).toBeCloseTo(0.28, 4)

		const glowProps = must(fadeFull.glowLines.features[0]?.properties, 'neon glow properties')
		expect(glowProps.outerWidth).toBe(14)
		expect(glowProps.outerBlur).toBe(10)
		expect(glowProps.outerOpacity).toBeCloseTo(0.28, 4)
		expect(glowProps.midWidth).toBe(7)
		expect(glowProps.midBlur).toBe(4)
		expect(glowProps.midOpacity).toBeCloseTo(0.58, 4)
		expect(glowProps.coreWidth).toBe(2.5)
		expect(glowProps.coreOpacity).toBeCloseTo(0.95, 4)
		expect(glowProps.coreColor).toBe(blendColorTowardWhite('#f59e0b', 0.72))

		// Deterministic pulse mode varies fill and glow halo strictly by phase (no wall clock)
		const pulseSpec = { ...spec, animate: 'pulse' as const, pulseSpeed: 2 }
		const peakA = buildStageMarkupData(
			[{ spec: pulseSpec, progress: 1, phase: 0.125 }],
			[eastFalklandPolygon],
		)
		const peakB = buildStageMarkupData(
			[{ spec: pulseSpec, progress: 1, phase: 0.125 }],
			[eastFalklandPolygon],
		)
		const trough = buildStageMarkupData(
			[{ spec: pulseSpec, progress: 1, phase: 0.375 }],
			[eastFalklandPolygon],
		)

		expect(peakA).toEqual(peakB)
		const fillPeak = Number(peakA.fills.features[0]?.properties?.fillOpacity)
		const fillTrough = Number(trough.fills.features[0]?.properties?.fillOpacity)
		expect(fillPeak).toBeGreaterThan(fillTrough)
		expect(fillPeak).toBeGreaterThan(0.28)
		expect(fillTrough).toBeLessThan(0.28)

		const outerPeak = Number(peakA.glowLines.features[0]?.properties?.outerOpacity)
		const outerTrough = Number(trough.glowLines.features[0]?.properties?.outerOpacity)
		expect(outerPeak).toBeGreaterThan(outerTrough)
	})

	test('supports inline geojson polygons/lines, subtle style, and progressive draw animation', () => {
		const inlineCollection: FeatureCollection = {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					properties: {},
					geometry: {
						type: 'LineString',
						coordinates: [
							[-67.75, -53.78],
							[-62.0, -52.8],
							[-58.4, -52.4],
						],
					},
				},
			],
		}

		const drawHalf = buildStageMarkupData([
			{
				spec: {
					id: 'exocet-corridor',
					kind: 'feature-glow',
					geojson: inlineCollection,
					color: '#ef4444',
					glowStyle: 'subtle',
					animate: 'draw',
				},
				progress: 0.5,
			},
		])
		const drawFull = buildStageMarkupData([
			{
				spec: {
					id: 'exocet-corridor',
					kind: 'feature-glow',
					geojson: inlineCollection,
					color: '#ef4444',
					glowStyle: 'subtle',
					animate: 'draw',
				},
				progress: 1,
			},
		])

		expect(drawHalf.fills.features).toHaveLength(0)
		expect(drawHalf.glowLines.features).toHaveLength(1)
		const halfLen = turfLength(must(drawHalf.glowLines.features[0], 'half glow line'), {
			units: 'kilometers',
		})
		const fullLen = turfLength(must(drawFull.glowLines.features[0], 'full glow line'), {
			units: 'kilometers',
		})
		expect(halfLen / fullLen).toBeCloseTo(0.5, 1)
		expect(drawHalf.glowLines.features[0]?.properties?.outerWidth).toBe(8)
		expect(drawHalf.glowLines.features[0]?.properties?.coreColor).toBe('#ef4444')
	})

	test('extracts features automatically from MapLibre GeoJSON sources, mounts 3-pass glow layers cleanly, and tears down', () => {
		const mock = createMockMap(['basemap-roads', 'earthly-presentation-layer'], {
			'earthly-presentation-src': {
				type: 'FeatureCollection',
				features: [eastFalklandPolygon, derivedProxyFeature],
			},
		})

		expect(collectMapGeoJsonFeatures(mock.map)).toHaveLength(1)

		const ok = applyStageMarkups(mock.map, [
			{
				spec: {
					id: 'glow-1',
					kind: 'feature-glow',
					featureIds: ['east falkland'],
					color: '#f59e0b',
				},
				progress: 1,
				phase: 0.2,
			},
		])
		expect(ok).toBe(true)
		expect(mock.sources.get(STAGE_MARKUP_GLOW_SOURCE_ID)?.data.features).toHaveLength(1)
		expect(mock.layerOrder).toEqual([
			'basemap-roads',
			'earthly-presentation-layer',
			STAGE_MARKUP_FILL_LAYER_ID,
			STAGE_MARKUP_GLOW_OUTER_LAYER_ID,
			STAGE_MARKUP_GLOW_MID_LAYER_ID,
			STAGE_MARKUP_GLOW_CORE_LAYER_ID,
			STAGE_MARKUP_CASING_LAYER_ID,
			STAGE_MARKUP_LINE_LAYER_ID,
			STAGE_MARKUP_ARROWS_LAYER_ID,
			STAGE_MARKUP_LABELS_LAYER_ID,
		])

		clearStageMarkups(mock.map)
		expect(mock.layerOrder).toEqual(['basemap-roads', 'earthly-presentation-layer'])
		expect(mock.sources.has(STAGE_MARKUP_GLOW_SOURCE_ID)).toBe(false)
	})
})

describe('pulsating highlights and geo-anchored status icons on circle & range-rings', () => {
	test('circle and range-rings emit deterministic outward ripples modulated by pulseSpeed', () => {
		const center: [number, number] = [-58.8, -51.7]
		const circleSpec = {
			id: 'tez-200nm',
			kind: 'circle' as const,
			center,
			radiusMeters: 370_400,
			color: '#ef4444',
			animate: 'pulse' as const,
			pulseSpeed: 2.5,
		}

		const frameA = buildStageMarkupData([{ spec: circleSpec, progress: 1, phase: 0.1 }])
		const frameARepeat = buildStageMarkupData([{ spec: circleSpec, progress: 1, phase: 0.1 }])
		const frameB = buildStageMarkupData([{ spec: circleSpec, progress: 1, phase: 0.25 }])

		expect(frameA).toEqual(frameARepeat)
		// Main ring + 2 outward-rippling sonar rings
		const ripplesA = frameA.lines.features.filter((f) => String(f.id).includes(':ripple:'))
		const ripplesB = frameB.lines.features.filter((f) => String(f.id).includes(':ripple:'))
		expect(ripplesA.length).toBeGreaterThanOrEqual(1)
		expect(ripplesB.length).toBeGreaterThanOrEqual(1)

		const r0A = turfDistance(center, must(ripplesA[0]?.geometry.coordinates[0], 'ripple A coord'), {
			units: 'meters',
		})
		const r0B = turfDistance(center, must(ripplesB[0]?.geometry.coordinates[0], 'ripple B coord'), {
			units: 'meters',
		})
		expect(r0B).toBeGreaterThan(r0A)
		expect(Number(ripplesB[0]?.properties?.strokeOpacity)).toBeLessThan(
			Number(ripplesA[0]?.properties?.strokeOpacity),
		)

		// Range rings stagger opacity across concentric rings and ripple outward
		const ringsFrame = buildStageMarkupData([
			{
				spec: {
					id: 'radar-net',
					kind: 'range-rings',
					center,
					radiiMeters: [50_000, 100_000, 200_000],
					animate: 'pulse',
					pulseSpeed: 3,
				},
				progress: 1,
				phase: 0.15,
			},
		])
		const ring0Opacity = Number(
			ringsFrame.lines.features.find((f) => f.id === 'radar-net:ring:0')?.properties?.strokeOpacity,
		)
		const ring1Opacity = Number(
			ringsFrame.lines.features.find((f) => f.id === 'radar-net:ring:1')?.properties?.strokeOpacity,
		)
		expect(ring0Opacity).not.toBeCloseTo(ring1Opacity, 2)
		expect(
			ringsFrame.lines.features.some((f) => String(f.id).startsWith('radar-net:ripple:')),
		).toBe(true)
	})

	test('renders geo-anchored status symbols for all 11 icons, registers 2x MapLibre sprites, and cleans up', () => {
		const center: [number, number] = [-61.3, -55.4]
		const mock = createMockMap(['basemap'])

		for (const icon of STAGE_MARKUP_ICON_NAMES) {
			expect(STAGE_MARKUP_ICON_SVGS[icon]).toContain('<svg')

			const bundle = buildStageMarkupData([
				{
					spec: {
						id: `mark-${icon}`,
						kind: icon === 'radar' ? 'range-rings' : 'circle',
						center,
						radiusMeters: 25_000,
						color: '#dc2626',
						icon,
						animate: 'pulse',
					},
					progress: 1,
					phase: 0.3,
				},
			])

			expect(bundle.icons.features).toHaveLength(1)
			const iconFeature = must(bundle.icons.features[0], `icon feature for ${icon}`)
			expect(iconFeature.geometry.coordinates).toEqual(center)
			expect(iconFeature.properties?.icon).toBe(icon)
			expect(String(iconFeature.properties?.iconImage)).toContain(`earthly-stage-icon:${icon}:`)
		}

		// High-contrast badge resolver protects low-contrast iconColor choices
		const autoContrast = resolveStageIconPalette('#f59e0b', '#fde047')
		expect(autoContrast.badgeFill).toBe('#0f172a')
		expect(autoContrast.badgeStroke).toBe('#f59e0b')
		expect(autoContrast.iconColor).toBe('#fde047')

		const ok = applyStageMarkups(mock.map, [
			{
				spec: {
					id: 'sheffield-hit',
					kind: 'circle',
					center,
					radiusMeters: 30_000,
					color: '#ef4444',
					icon: 'explosion',
					iconColor: '#ffffff',
					animate: 'pulse',
				},
				progress: 1,
				phase: 0.25,
			},
		])
		expect(ok).toBe(true)
		expect(mock.layerOrder).toContain(STAGE_MARKUP_ICONS_LAYER_ID)
		expect(mock.layerOrder.indexOf(STAGE_MARKUP_ICONS_LAYER_ID)).toBeLessThan(
			mock.layerOrder.indexOf(STAGE_MARKUP_LABELS_LAYER_ID),
		)

		const iconLayerLayout = mock.layerSpecs.get(STAGE_MARKUP_ICONS_LAYER_ID)?.layout as Record<
			string,
			unknown
		>
		expect(iconLayerLayout['icon-pitch-alignment']).toBe('viewport')
		expect(iconLayerLayout['icon-rotation-alignment']).toBe('viewport')
		expect(iconLayerLayout['icon-anchor']).toBe('center')

		const registeredImageId = must(
			mock.sources.get(STAGE_MARKUP_ICONS_SOURCE_ID)?.data.features[0]?.properties?.iconImage,
			'registered icon image id',
		)
		expect(mock.images.has(String(registeredImageId))).toBe(true)
		expect(mock.images.get(String(registeredImageId))?.options).toEqual({
			pixelRatio: 2,
			sdf: false,
		})

		// Verify every icon vector path renders cleanly onto a Canvas2D context
		let drawCalls = 0
		const mockCtx: IconCanvasContext2D = {
			fillStyle: '',
			strokeStyle: '',
			lineWidth: 1,
			lineCap: 'butt',
			lineJoin: 'miter',
			shadowColor: '',
			shadowBlur: 0,
			shadowOffsetY: 0,
			save: () => {},
			restore: () => {},
			translate: () => {},
			scale: () => {},
			beginPath: () => {},
			closePath: () => {},
			moveTo: () => {},
			lineTo: () => {},
			quadraticCurveTo: () => {},
			arc: () => {},
			rect: () => {},
			fill: () => {
				drawCalls += 1
			},
			stroke: () => {
				drawCalls += 1
			},
		}
		for (const icon of STAGE_MARKUP_ICON_NAMES) {
			const before = drawCalls
			drawStageIconBadgeToContext(mockCtx, icon, resolveStageIconPalette('#ef4444'))
			expect(drawCalls).toBeGreaterThan(before + 2)
		}

		clearStageMarkups(mock.map)
		expect(mock.layerOrder).toEqual(['basemap'])
		expect(mock.sources.has(STAGE_MARKUP_ICONS_SOURCE_ID)).toBe(false)
	})
})

describe('stage pin placement and safe-zone clamping', () => {
	test('portrait auto placement prefers top when y > 260 and bottom when near top, keeping dot clear of card', () => {
		const above = computeStagePinLayout({
			x: 240,
			y: 500,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'auto',
			cardWidth: 220,
			cardHeight: 46,
		})
		expect(above.placement).toBe('top')
		expect(above.shiftX).toBe(0)
		expect(above.shiftY).toBe(0)
		expect(above.stemLengthPx).toBe(STAGE_PIN_STEM_PX)
		expect(above.showStem).toBe(true)
		expect(above.cardRect.bottom).toBe(500 - STAGE_PIN_OFFSET_PX)
		expect(above.cardRect.bottom).toBeLessThan(500 - STAGE_PIN_DOT_RADIUS_PX)

		const below = computeStagePinLayout({
			x: 240,
			y: 190,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'auto',
			cardWidth: 220,
			cardHeight: 46,
		})
		expect(below.placement).toBe('bottom')
		expect(below.shiftX).toBe(0)
		expect(below.shiftY).toBe(0)
		expect(below.stemLengthPx).toBe(STAGE_PIN_STEM_PX)
		expect(below.showStem).toBe(true)
		expect(below.cardRect.top).toBe(190 + STAGE_PIN_OFFSET_PX)
		expect(below.cardRect.top).toBeGreaterThan(190 + STAGE_PIN_DOT_RADIUS_PX)
	})

	test('portrait clamps card strictly inside [16, width - 90] and above bottom caption safe zone', () => {
		// Near left edge
		const nearLeft = computeStagePinLayout({
			x: 60,
			y: 500,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'top',
			cardWidth: 240,
			cardHeight: 46,
		})
		expect(nearLeft.placement).toBe('top')
		expect(nearLeft.cardRect.left).toBe(16)
		expect(nearLeft.cardRect.right).toBe(256)
		expect(nearLeft.shiftX).toBe(76)
		expect(nearLeft.showStem).toBe(true)

		// Near right edge (respects 90px YT/TT right safe zone)
		const nearRight = computeStagePinLayout({
			x: 420,
			y: 500,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'auto',
			cardWidth: 240,
			cardHeight: 46,
		})
		expect(nearRight.placement).toBe('top')
		expect(nearRight.cardRect.right).toBe(450)
		expect(nearRight.cardRect.left).toBe(210)
		expect(nearRight.shiftX).toBe(-90)
		expect(nearRight.showStem).toBe(true)

		// Near bottom caption zone: lifts card above containerHeight - 260 (700px) with extended stem
		const nearBottom = computeStagePinLayout({
			x: 260,
			y: 760,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'auto',
			cardWidth: 220,
			cardHeight: 46,
		})
		expect(nearBottom.placement).toBe('top')
		expect(nearBottom.cardRect.bottom).toBeLessThanOrEqual(700)
		expect(nearBottom.stemLengthPx).toBe(760 - STAGE_PIN_DOT_RADIUS_PX - nearBottom.cardRect.bottom)
		expect(nearBottom.showStem).toBe(true)
	})

	test('honors explicit placements and flips safely when an edge would clip or collide with the dot', () => {
		const explicitBottom = computeStagePinLayout({
			x: 140,
			y: 480,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'bottom',
			cardWidth: 200,
			cardHeight: 44,
		})
		expect(explicitBottom.placement).toBe('bottom')
		expect(explicitBottom.cardRect.left).toBe(40)
		expect(explicitBottom.cardRect.top).toBe(480 + STAGE_PIN_OFFSET_PX)

		// Explicit left near left edge flips to right rather than covering dot or clipping
		const clippedLeft = computeStagePinLayout({
			x: 55,
			y: 480,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'left',
			cardWidth: 200,
			cardHeight: 44,
		})
		expect(clippedLeft.placement).toBe('right')
		expect(clippedLeft.cardRect.left).toBe(55 + STAGE_PIN_OFFSET_PX)
		expect(clippedLeft.cardRect.right).toBeLessThanOrEqual(450)

		// Explicit right near right safe zone flips to left
		const clippedRight = computeStagePinLayout({
			x: 410,
			y: 480,
			containerWidth: 540,
			containerHeight: 960,
			placement: 'right',
			cardWidth: 200,
			cardHeight: 44,
		})
		expect(clippedRight.placement).toBe('left')
		expect(clippedRight.cardRect.right).toBe(410 - STAGE_PIN_OFFSET_PX)
		expect(clippedRight.cardRect.left).toBeGreaterThanOrEqual(16)

		// Landscape auto prefers right, flipping to left near right edge
		const landscapeRight = computeStagePinLayout({
			x: 360,
			y: 260,
			containerWidth: 960,
			containerHeight: 540,
			cardWidth: 220,
			cardHeight: 46,
		})
		expect(landscapeRight.placement).toBe('right')
		expect(landscapeRight.cardRect.left).toBe(360 + STAGE_PIN_OFFSET_PX)

		const landscapeFlip = computeStagePinLayout({
			x: 880,
			y: 260,
			containerWidth: 960,
			containerHeight: 540,
			cardWidth: 220,
			cardHeight: 46,
		})
		expect(landscapeFlip.placement).toBe('left')
		expect(landscapeFlip.cardRect.right).toBe(880 - STAGE_PIN_OFFSET_PX)
	})

	test('estimateStagePinCardSize caps width at 250px and accounts for wrapping subtitles', () => {
		const compact = estimateStagePinCardSize({ label: 'Stanley' })
		expect(compact.width).toBeGreaterThanOrEqual(88)
		expect(compact.width).toBeLessThanOrEqual(250)

		const long = estimateStagePinCardSize({
			label: 'Falklands / Malvinas',
			subtitle: '13,000 km from UK · 480 km off Argentina',
		})
		expect(long.width).toBe(250)
		expect(long.height).toBeGreaterThan(compact.height)
	})
})
