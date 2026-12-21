import { beforeEach, describe, expect, it } from 'bun:test'
import type { Feature, Point } from 'geojson'
import { createHeadlessEditor } from '../core/test-harness'
import type { GeoEditor } from '../core/GeoEditor'
import type { Authoring } from './authoring'
import { createAuthoring } from './authoring'
import {
	DEFAULT_UNITS,
	InvalidPrimitiveArgError,
	MAX_DISTANCE_METERS,
	MAX_RANGE_RINGS,
	extractSpotlightHoleRing,
	makeBuffer,
	makeCircle,
	makeCurvedArrow,
	makeDimension,
	makeRangeRings,
	makeSpotlight,
} from './primitives'
import { InvalidStyleOptionError } from './styleOptions'

const BERLIN: [number, number] = [13.4, 52.5]

function pointFeature(coords: [number, number], id = 'src-point'): Feature<Point> {
	return {
		type: 'Feature',
		id,
		geometry: { type: 'Point', coordinates: coords },
		properties: { name: 'Source' },
	}
}

describe('makeCircle (D-13/D-14, V5 bound)', () => {
	it('returns a Polygon whose ring has steps+1 points (default steps)', () => {
		const feature = makeCircle(BERLIN, 1, { units: 'kilometers' })
		expect(feature.type).toBe('Feature')
		expect(feature.geometry.type).toBe('Polygon')
		// turf default steps is 64; the ring is closed → steps + 1 coordinates.
		const ring = feature.geometry.coordinates[0]
		expect(ring).toHaveLength(65)
		// Closed ring: first === last.
		expect(ring[0]).toEqual(ring[ring.length - 1])
	})

	it('honors an explicit steps option', () => {
		const feature = makeCircle(BERLIN, 1, { units: 'kilometers', steps: 8 })
		expect(feature.geometry.coordinates[0]).toHaveLength(9)
	})

	it('defaults to meters (D-14) — meters circle is far smaller than a km circle', () => {
		expect(DEFAULT_UNITS).toBe('meters')
		const metersRing = makeCircle(BERLIN, 100).geometry.coordinates[0]
		const kmRing = makeCircle(BERLIN, 100, { units: 'kilometers' }).geometry.coordinates[0]
		// Same radius value, different units → the km circle spans a wider lon range.
		const span = (ring: number[][]) =>
			Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0]))
		expect(span(kmRing)).toBeGreaterThan(span(metersRing) * 5)
	})

	it.each([Number.NaN, Number.POSITIVE_INFINITY, -5, 0])(
		'rejects an invalid radius (%p) — no geometry produced (V5)',
		(radius) => {
			expect(() => makeCircle(BERLIN, radius as number)).toThrow(InvalidPrimitiveArgError)
		},
	)

	it('rejects an absurdly large radius beyond the cap (V5 DoS bound)', () => {
		expect(() => makeCircle(BERLIN, MAX_DISTANCE_METERS + 1, { units: 'meters' })).toThrow(
			InvalidPrimitiveArgError,
		)
	})

	it('applies per-feature style options to the polygon properties (UAT gap)', () => {
		const feature = makeCircle(BERLIN, 100, {
			units: 'meters',
			color: '#ff0000',
			fillOpacity: 0.4,
		})
		expect(feature.properties?.color).toBe('#ff0000')
		expect(feature.properties?.fillOpacity).toBe(0.4)
	})

	it('normalizes style aliases (fill/stroke) to canonical renderer keys', () => {
		const feature = makeCircle(BERLIN, 100, { fill: '#00ff00', stroke: '#0000ff' })
		expect(feature.properties?.fillColor).toBe('#00ff00')
		expect(feature.properties?.strokeColor).toBe('#0000ff')
		expect(feature.properties?.fill).toBeUndefined()
		expect(feature.properties?.stroke).toBeUndefined()
	})

	it('rejects an unknown style option (no silent drop)', () => {
		expect(() => makeCircle(BERLIN, 100, { wobble: 'x' } as never)).toThrow(InvalidStyleOptionError)
	})

	it('rejects a bad style value', () => {
		expect(() => makeCircle(BERLIN, 100, { fillOpacity: 5 })).toThrow(InvalidStyleOptionError)
		expect(() => makeCircle(BERLIN, 100, { color: 123 as never })).toThrow(InvalidStyleOptionError)
	})

	it("stamps 'earthly:markup' geodesic-circle recipe with canonical radiusMeters", () => {
		const kmCircle = makeCircle(BERLIN, 2.5, { units: 'kilometers', steps: 32 })
		expect(kmCircle.properties?.radiusMeters).toBe(2500)
		expect(kmCircle.properties?.['earthly:markup']).toEqual({
			kind: 'geodesic-circle',
			center: BERLIN,
			radiusMeters: 2500,
			steps: 32,
		})

		const miCircle = makeCircle(BERLIN, 1, { units: 'miles' })
		expect(miCircle.properties?.['earthly:markup']).toEqual({
			kind: 'geodesic-circle',
			center: BERLIN,
			radiusMeters: 1609.344,
		})
	})

	it('rejects out-of-bounds center coordinates', () => {
		expect(() => makeCircle([200, 52.5], 100)).toThrow(InvalidPrimitiveArgError)
		expect(() => makeCircle([13.4, -95], 100)).toThrow(InvalidPrimitiveArgError)
	})
})

describe('makeBuffer (D-15 raw, T-02-15 undefined)', () => {
	it('buffers a point Feature into a Polygon', () => {
		const result = makeBuffer(pointFeature(BERLIN), 500, { units: 'meters' })
		expect(result).toBeDefined()
		expect(result?.geometry.type === 'Polygon' || result?.geometry.type === 'MultiPolygon').toBe(
			true,
		)
	})

	it('applies per-feature style options to the buffered polygon (UAT gap)', () => {
		const result = makeBuffer(pointFeature(BERLIN), 500, {
			units: 'meters',
			fillColor: '#123456',
			strokeWidth: 3,
		})
		expect(result?.properties?.fillColor).toBe('#123456')
		expect(result?.properties?.strokeWidth).toBe(3)
	})

	it('rejects an unknown style option on buffer', () => {
		expect(() => makeBuffer(pointFeature(BERLIN), 500, { glow: true } as never)).toThrow(
			InvalidStyleOptionError,
		)
	})

	it('accepts a bare Geometry (not just a Feature)', () => {
		const result = makeBuffer({ type: 'Point', coordinates: BERLIN }, 500)
		expect(result).toBeDefined()
	})

	it.each([Number.NaN, Number.POSITIVE_INFINITY, -5, 0])(
		'rejects an invalid distance (%p) (V5)',
		(distance) => {
			expect(() => makeBuffer(pointFeature(BERLIN), distance as number)).toThrow(
				InvalidPrimitiveArgError,
			)
		},
	)
})

describe('authoring.circle (TOOLS-01 / D-11)', () => {
	let editor: GeoEditor
	let authoring: Authoring

	beforeEach(() => {
		editor = createHeadlessEditor()
		authoring = createAuthoring(editor)
	})

	it('draws the polygon and returns intent:add + created:1 with an id', () => {
		const result = authoring.circle(BERLIN, 500, { units: 'meters' })
		expect(result.ok).toBe(true)
		expect(result.intent).toBe('add')
		expect(result.featureIds).toHaveLength(1)
		expect(result.counts.created).toBe(1)

		const stored = editor.getAllFeatures()
		expect(stored).toHaveLength(1)
		expect(stored[0]?.geometry.type).toBe('Polygon')
		expect(stored[0]?.id).toBe(result.featureIds[0])
	})

	it('rejects an invalid radius by throwing (no geometry drawn)', () => {
		expect(() => authoring.circle(BERLIN, -1)).toThrow(InvalidPrimitiveArgError)
		expect(editor.getAllFeatures()).toHaveLength(0)
	})

	it('persists per-feature color through addFeature → stored feature (UAT gap)', () => {
		const result = authoring.circle(BERLIN, 500, { units: 'meters', color: '#ff0000' })
		expect(result.ok).toBe(true)
		const stored = editor.getFeature(result.featureIds[0])
		expect(stored?.properties?.color).toBe('#ff0000')
	})

	it('persists fillColor/strokeColor through the add path', () => {
		const result = authoring.circle(BERLIN, 500, {
			units: 'meters',
			fillColor: '#00ff00',
			strokeColor: '#0000ff',
		})
		const stored = editor.getFeature(result.featureIds[0])
		expect(stored?.properties?.fillColor).toBe('#00ff00')
		expect(stored?.properties?.strokeColor).toBe('#0000ff')
	})

	it('rejects an unknown style option (model self-corrects, no unstyled output)', () => {
		expect(() => authoring.circle(BERLIN, 500, { fontStyle: 'bold' } as never)).toThrow(
			InvalidStyleOptionError,
		)
		expect(editor.getAllFeatures()).toHaveLength(0)
	})

	it('draws 15 fibonacci circles with DISTINCT colors (UAT repro)', () => {
		const palette = [
			'#e6194b',
			'#3cb44b',
			'#ffe119',
			'#4363d8',
			'#f58231',
			'#911eb4',
			'#46f0f0',
			'#f032e6',
			'#bcf60c',
			'#fabebe',
			'#008080',
			'#e6beff',
			'#9a6324',
			'#fffac8',
			'#800000',
		]
		const golden = 137.5 // golden-angle phyllotaxis layout
		for (let i = 0; i < 15; i++) {
			const angle = (i * golden * Math.PI) / 180
			const r = 0.01 * Math.sqrt(i + 1)
			const center: [number, number] = [
				BERLIN[0] + r * Math.cos(angle),
				BERLIN[1] + r * Math.sin(angle),
			]
			const result = authoring.circle(center, 100, { units: 'meters', color: palette[i] })
			expect(result.ok).toBe(true)
		}
		const stored = editor.getAllFeatures()
		expect(stored).toHaveLength(15)
		const colors = new Set(stored.map((f) => f.properties?.color))
		expect(colors.size).toBe(15)
	})
})

describe('authoring.buffer (D-15 by-id + raw, T-02-15/T-02-16)', () => {
	let editor: GeoEditor
	let authoring: Authoring

	beforeEach(() => {
		editor = createHeadlessEditor()
		authoring = createAuthoring(editor)
	})

	it('buffers a feature by id: draws + returns BOTH source and new ids (D-11 composition)', () => {
		const seed = authoring.addFeature(pointFeature(BERLIN, 'seed-point'))
		expect(seed.ok).toBe(true)
		const sourceId = seed.featureIds[0]

		const result = authoring.buffer(sourceId, 500, { units: 'meters' })
		expect(result.ok).toBe(true)
		expect(result.counts.created).toBe(1)
		// Source id first, then the new buffered id.
		expect(result.featureIds[0]).toBe(sourceId)
		expect(result.featureIds).toHaveLength(2)
		expect(result.featureIds[1]).not.toBe(sourceId)

		// editor now holds the source + the buffer.
		expect(editor.getAllFeatures()).toHaveLength(2)
	})

	it('buffers raw GeoJSON (no id): draws + returns only the new id', () => {
		const result = authoring.buffer(pointFeature(BERLIN), 500)
		expect(result.ok).toBe(true)
		expect(result.featureIds).toHaveLength(1)
		expect(editor.getAllFeatures()).toHaveLength(1)
	})

	it('unknown feature id → { ok:false }, no crash, editor untouched (T-02-16)', () => {
		const result = authoring.buffer('does-not-exist', 500)
		expect(result.ok).toBe(false)
		expect(result.featureIds).toEqual([])
		expect(editor.getAllFeatures()).toHaveLength(0)
	})

	it('degenerate buffer (turf returns undefined) → { ok:false }, no crash (T-02-15)', () => {
		// An empty GeometryCollection drives turf buffer to return undefined.
		const degenerate = {
			type: 'Feature',
			geometry: { type: 'GeometryCollection', geometries: [] },
			properties: {},
		} as unknown as Feature
		const result = authoring.buffer(degenerate, 500)
		expect(result.ok).toBe(false)
		expect(editor.getAllFeatures()).toHaveLength(0)
	})

	it('rejects an invalid distance by throwing', () => {
		const seed = authoring.addFeature(pointFeature(BERLIN, 'seed-point'))
		expect(() => authoring.buffer(seed.featureIds[0], Number.NaN)).toThrow(InvalidPrimitiveArgError)
	})
})

describe('Phase 1 cartographic markup primitives (makeCurvedArrow / makeRangeRings / makeDimension / makeSpotlight)', () => {
	const START: [number, number] = [13.38, 52.52]
	const END: [number, number] = [13.45, 52.54]

	it('makeCurvedArrow emits a sampled LineString with arrowEnd and earthly:markup', () => {
		const arrow = makeCurvedArrow({
			start: START,
			end: END,
			bendRatio: 0.3,
			id: '  flank-arrow  ',
			properties: { name: 'Northern Flank', stroke: '#2563eb', width: 4, category: 'axis' },
		})
		expect(arrow.id).toBe('flank-arrow')
		expect(arrow.geometry.type).toBe('LineString')
		expect(arrow.geometry.coordinates).toHaveLength(37)
		expect(arrow.geometry.coordinates[0]).toEqual(START)
		expect(arrow.geometry.coordinates.at(-1)).toEqual(END)
		expect(arrow.properties?.arrowEnd).toBe(true)
		expect(arrow.properties?.strokeColor).toBe('#2563eb')
		expect(arrow.properties?.strokeWidth).toBe(4)
		expect(arrow.properties?.name).toBe('Northern Flank')
		expect(arrow.properties?.category).toBe('axis')
		expect(arrow.properties?.['earthly:markup']).toMatchObject({
			kind: 'curved-arrow',
			start: START,
			end: END,
		})

		const customControl: [number, number] = [13.41, 52.56]
		const explicit = makeCurvedArrow({ start: START, end: END, control: customControl })
		expect(explicit.properties?.['earthly:markup']).toEqual({
			kind: 'curved-arrow',
			start: START,
			end: END,
			control: customControl,
		})
	})

	it('makeCurvedArrow rejects degenerate endpoints, bad bendRatio, and invalid styles', () => {
		expect(() => makeCurvedArrow({ start: START, end: START })).toThrow(InvalidPrimitiveArgError)
		expect(() =>
			makeCurvedArrow({ start: START, end: END, bendRatio: Number.POSITIVE_INFINITY }),
		).toThrow(InvalidPrimitiveArgError)
		expect(() => makeCurvedArrow({ start: START, end: END, id: '  ' })).toThrow(
			InvalidPrimitiveArgError,
		)
		expect(() =>
			makeCurvedArrow({ start: START, end: END, properties: { lineDash: 'zigzag' } }),
		).toThrow(InvalidStyleOptionError)
		expect(() =>
			makeCurvedArrow({
				start: START,
				end: END,
				properties: { lineSymbol: { icon: 'https://evil.example/arrow.svg' } },
			}),
		).toThrow(InvalidStyleOptionError)
		expect(() =>
			makeCurvedArrow({
				start: START,
				end: END,
				properties: { lineSymbol: { icon: 'emoji:Invalid!' } },
			}),
		).toThrow(InvalidStyleOptionError)
	})

	it('makeCurvedArrow accepts Phase 2 emoji:<shortcode> and blossom:<sha256> lineSymbol icons', () => {
		const blossomHash = 'f'.repeat(64)
		const arrow = makeCurvedArrow({
			start: START,
			end: END,
			properties: {
				lineSymbol: {
					icon: 'emoji:storm_tooth',
					alternateIcon: `blossom:${blossomHash}`,
					side: 'right',
					spacingPx: 28,
				},
			},
		})
		expect(arrow.properties?.lineSymbol).toEqual({
			icon: 'emoji:storm_tooth',
			alternateIcon: `blossom:${blossomHash}`,
			side: 'right',
			spacingPx: 28,
		})
	})

	it('makeRangeRings emits a MultiLineString with converted meters and earthly:markup', () => {
		const rings = makeRangeRings({
			center: BERLIN,
			radii: [2, 0.5, 1],
			units: 'kilometers',
			id: 'radar-rings',
			properties: { name: 'Radar Coverage', strokeColor: '#0ea5e9' },
		})
		expect(rings.id).toBe('radar-rings')
		expect(rings.geometry.type).toBe('MultiLineString')
		expect(rings.geometry.coordinates).toHaveLength(3)
		for (const ring of rings.geometry.coordinates) {
			expect(ring[0]).toEqual(ring.at(-1))
		}
		expect(rings.properties?.['earthly:markup']).toEqual({
			kind: 'range-rings',
			center: BERLIN,
			radiiMeters: [500, 1000, 2000],
			unit: 'km',
		})
	})

	it('makeRangeRings rejects empty, non-positive, or over-cap radii', () => {
		expect(() => makeRangeRings({ center: BERLIN, radii: [] })).toThrow(InvalidPrimitiveArgError)
		expect(() => makeRangeRings({ center: BERLIN, radii: [100, -50] })).toThrow(
			InvalidPrimitiveArgError,
		)
		expect(() =>
			makeRangeRings({
				center: BERLIN,
				radii: Array.from({ length: MAX_RANGE_RINGS + 1 }, (_, i) => (i + 1) * 100),
			}),
		).toThrow(InvalidPrimitiveArgError)
	})

	it('makeDimension emits double-headed bracket with formatted distance and optional offset', () => {
		const direct = makeDimension({
			start: START,
			end: END,
			units: 'km',
			id: 'span-1',
		})
		expect(direct.id).toBe('span-1')
		expect(direct.geometry.type).toBe('LineString')
		expect(direct.geometry.coordinates).toHaveLength(2)
		expect(direct.properties?.arrowStart).toBe(true)
		expect(direct.properties?.arrowEnd).toBe(true)
		expect(String(direct.properties?.label)).toMatch(/km$/)
		expect(direct.properties?.['earthly:markup']).toEqual({
			kind: 'dimension',
			start: START,
			end: END,
			offsetMeters: 0,
			unit: 'km',
		})

		const offset = makeDimension({
			start: START,
			end: END,
			offsetMeters: 250,
			customLabel: '5.2 km approach',
			properties: { strokeColor: '#f59e0b' },
		})
		expect(offset.geometry.coordinates).toHaveLength(4)
		expect(offset.properties?.label).toBe('5.2 km approach')
		expect(offset.properties?.strokeColor).toBe('#f59e0b')
		expect(offset.properties?.['earthly:markup']).toEqual({
			kind: 'dimension',
			start: START,
			end: END,
			offsetMeters: 250,
			unit: 'auto',
			customLabel: '5.2 km approach',
		})
	})

	it('makeDimension rejects degenerate spans, bad offsetMeters, bad units, and blank customLabel', () => {
		expect(() => makeDimension({ start: START, end: START })).toThrow(InvalidPrimitiveArgError)
		expect(() => makeDimension({ start: START, end: END, offsetMeters: Number.NaN })).toThrow(
			InvalidPrimitiveArgError,
		)
		expect(() => makeDimension({ start: START, end: END, units: 'furlongs' as never })).toThrow(
			InvalidPrimitiveArgError,
		)
		expect(() => makeDimension({ start: START, end: END, customLabel: '   ' })).toThrow(
			InvalidPrimitiveArgError,
		)
	})

	it('makeSpotlight supports circle cutouts and Polygon feature cutouts via extractSpotlightHoleRing', () => {
		const circleSpot = makeSpotlight({
			center: BERLIN,
			radius: 1.5,
			units: 'kilometers',
			dimOpacity: 0.55,
			id: 'spot-circle',
			properties: { name: 'Berlin Focus', fillPattern: 'dots' },
		})
		expect(circleSpot.id).toBe('spot-circle')
		expect(circleSpot.geometry.type).toBe('Polygon')
		expect(circleSpot.geometry.coordinates).toHaveLength(2)
		expect(circleSpot.properties?.fillOpacity).toBe(0.55)
		expect(circleSpot.properties?.fillPattern).toBe('dots')
		expect(circleSpot.properties?.['earthly:markup']).toEqual({
			kind: 'spotlight',
			center: BERLIN,
			radiusMeters: 1500,
			dimOpacity: 0.55,
		})

		const polygon = makeCircle(BERLIN, 800, { units: 'meters', steps: 16 })
		const holeRing = extractSpotlightHoleRing(polygon)
		const polySpot = makeSpotlight({ holeRing, dimOpacity: 0.35 })
		expect(polySpot.geometry.coordinates).toHaveLength(2)
		expect(polySpot.properties?.['earthly:markup']).toMatchObject({
			kind: 'spotlight',
			dimOpacity: 0.35,
		})
		expect(() => extractSpotlightHoleRing(pointFeature(BERLIN))).toThrow(InvalidPrimitiveArgError)
	})

	it('makeSpotlight rejects missing, ambiguous, or invalid parameters', () => {
		expect(() => makeSpotlight({} as never)).toThrow(InvalidPrimitiveArgError)
		expect(() => makeSpotlight({ center: BERLIN } as never)).toThrow(InvalidPrimitiveArgError)
		expect(() =>
			makeSpotlight({
				center: BERLIN,
				radius: 500,
				holeRing: [
					[0, 0],
					[1, 0],
					[1, 1],
					[0, 0],
				],
			} as never),
		).toThrow(InvalidPrimitiveArgError)
		expect(() => makeSpotlight({ center: BERLIN, radius: 500, dimOpacity: 1.5 })).toThrow(
			InvalidPrimitiveArgError,
		)
	})
})
