import { describe, expect, test } from 'bun:test'
import { area as turfArea, distance as turfDistance } from '@turf/turf'
import type { Position } from 'geojson'
import {
	buildCurvedArrowFeature,
	buildDimensionBracketFeature,
	buildGeodesicCircleFeature,
	buildRangeRingLabels,
	buildRangeRingsFeature,
	buildSpotlightMaskFeature,
	computeDefaultCurveControl,
	EARTHLY_MARKUP_PROPERTY,
	formatGeodesicDistance,
	formatRangeRingsSummary,
	getEarthlyMarkup,
	isEarthlyMarkup,
	sampleQuadraticCurve,
	WORLD_SPOTLIGHT_OUTER_RING,
} from './markupGeometry'

function ringSignedArea(ring: Position[]): number {
	let sum = 0
	for (let i = 0; i < ring.length - 1; i += 1) {
		const a = ring[i]
		const b = ring[i + 1]
		if (!a || !b) continue
		sum += (a[0] ?? 0) * (b[1] ?? 0) - (b[0] ?? 0) * (a[1] ?? 0)
	}
	return sum / 2
}

describe('formatGeodesicDistance', () => {
	test('formats auto metric units cleanly across micro and macro scales', () => {
		expect(formatGeodesicDistance(0)).toBe('0 m')
		expect(formatGeodesicDistance(4.5)).toBe('4.5 m')
		expect(formatGeodesicDistance(5)).toBe('5 m')
		expect(formatGeodesicDistance(145)).toBe('145 m')
		expect(formatGeodesicDistance(999.6)).toBe('1 km')
		expect(formatGeodesicDistance(1000)).toBe('1 km')
		expect(formatGeodesicDistance(2400)).toBe('2.4 km')
		expect(formatGeodesicDistance(12_500)).toBe('12.5 km')
		expect(formatGeodesicDistance(250_400)).toBe('250 km')
	})

	test('supports explicit m, km, mi, and yd units and clamps invalid inputs', () => {
		expect(formatGeodesicDistance(1500, 'm')).toBe('1500 m')
		expect(formatGeodesicDistance(250, 'km')).toBe('0.25 km')
		expect(formatGeodesicDistance(1609.344, 'mi')).toBe('1 mi')
		expect(formatGeodesicDistance(804.672, 'mi')).toBe('0.5 mi')
		expect(formatGeodesicDistance(91.44, 'yd')).toBe('100 yd')
		expect(formatGeodesicDistance(-50)).toBe('0 m')
		expect(formatGeodesicDistance(Number.NaN)).toBe('0 m')
	})
})

describe('curved arrow geometry', () => {
	test('computes a perpendicular default control point using geodesic offset', () => {
		const start: Position = [0, 0]
		const end: Position = [1, 0]
		const control = computeDefaultCurveControl(start, end)
		expect(control[0]).toBeCloseTo(0.5, 3)
		// West -> East arches north with default positive bendRatio (0.22)
		expect(control[1]).toBeGreaterThan(0.2)
		expect(control[1]).toBeLessThan(0.24)

		const flipped = computeDefaultCurveControl(start, end, -0.22)
		expect(flipped[1]).toBeLessThan(-0.2)
	})

	test('samples smooth quadratic curves with exact endpoints (planar & geodesic)', () => {
		const pts = sampleQuadraticCurve([0, 0], [0.5, 1], [1, 0], 36)
		expect(pts).toHaveLength(37)
		expect(pts[0]).toEqual([0, 0])
		expect(pts[36]).toEqual([1, 0])
		expect(pts[18]?.[0]).toBeCloseTo(0.5, 6)
		expect(pts[18]?.[1]).toBeCloseTo(0.5, 6)

		const geodesicPts = sampleQuadraticCurve([0, 0], [0.5, 1], [1, 0], 16, { geodesic: true })
		expect(geodesicPts).toHaveLength(17)
		expect(geodesicPts[0]).toEqual([0, 0])
		expect(geodesicPts[16]).toEqual([1, 0])
		expect(geodesicPts[8]?.[0]).toBeCloseTo(0.5, 3)
		expect(geodesicPts[8]?.[1]).toBeCloseTo(0.5, 3)
	})

	test('handles antimeridian crossings cleanly without snapping across longitude 0', () => {
		const pts = sampleQuadraticCurve([179, 10], [180, 11], [-179, 10], 8)
		for (const pt of pts) {
			expect(Math.abs(pt[0] ?? 0)).toBeGreaterThan(178)
		}
	})

	test('buildCurvedArrowFeature stamps flat styles and earthly:markup recipe', () => {
		const feature = buildCurvedArrowFeature({
			start: [16.37, 48.21],
			end: [16.41, 48.22],
			id: 'thrust-1',
			properties: { label: 'Flanking thrust' },
		})

		expect(feature.type).toBe('Feature')
		expect(feature.id).toBe('thrust-1')
		expect(feature.geometry.type).toBe('LineString')
		expect(feature.geometry.coordinates).toHaveLength(37)
		expect(feature.properties?.arrowEnd).toBe(true)
		expect(feature.properties?.strokeColor).toBe('#dc2626')
		expect(feature.properties?.strokeWidth).toBe(3)
		expect(feature.properties?.label).toBe('Flanking thrust')

		const markup = getEarthlyMarkup(feature)
		expect(markup?.kind).toBe('curved-arrow')
		if (markup?.kind === 'curved-arrow') {
			expect(markup.start).toEqual([16.37, 48.21])
			expect(markup.end).toEqual([16.41, 48.22])
			expect(markup.control).toHaveLength(2)
		}
	})

	test('respects explicit control point and style overrides without clobbering undefined', () => {
		const feature = buildCurvedArrowFeature({
			start: [0, 0],
			end: [2, 0],
			control: [1, -0.5],
			segments: 12,
			properties: { strokeColor: '#2563eb', strokeWidth: undefined },
		})
		expect(feature.geometry.coordinates).toHaveLength(13)
		expect(feature.properties?.strokeColor).toBe('#2563eb')
		expect(feature.properties?.strokeWidth).toBe(3)
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start: [0, 0],
			end: [2, 0],
			control: [1, -0.5],
			segments: 12,
		})
	})
})

describe('geodesic circle geometry', () => {
	test('builds an accurate high-latitude geodesic circle with CCW ring and recipe', () => {
		const center: Position = [10.7522, 59.9139] // Oslo (~60°N)
		const radiusMeters = 1000
		const feature = buildGeodesicCircleFeature({
			center,
			radiusMeters,
			id: 'oslo-1km',
		})

		expect(feature.id).toBe('oslo-1km')
		expect(feature.geometry.type).toBe('Polygon')
		const ring = feature.geometry.coordinates[0] ?? []
		expect(ring).toHaveLength(65) // 64 steps + closing point
		expect(ring[0]).toEqual(ring.at(-1))
		expect(ringSignedArea(ring)).toBeGreaterThan(0) // RFC 7946 CCW outer ring

		// Every perimeter vertex should sit ~1000 m from center
		for (const vertex of ring) {
			const d = turfDistance(center, vertex, { units: 'meters' })
			expect(d).toBeGreaterThan(995)
			expect(d).toBeLessThan(1005)
		}
		// Area should match π r² within ~1%
		expect(turfArea(feature)).toBeCloseTo(Math.PI * radiusMeters * radiusMeters, -5)

		expect(feature.properties?.radiusMeters).toBe(1000)
		expect(feature.properties?.label).toBeUndefined()
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'geodesic-circle',
			center,
			radiusMeters: 1000,
		})
	})

	test('adds auto label only when explicitly requested and rejects bad radii', () => {
		const labeled = buildGeodesicCircleFeature({
			center: [0, 0],
			radiusMeters: 2400,
			autoLabel: true,
		})
		expect(labeled.properties?.label).toBe('2.4 km')

		expect(() => buildGeodesicCircleFeature({ center: [0, 0], radiusMeters: 0 })).toThrow()
		expect(() => buildGeodesicCircleFeature({ center: [0, 0], radiusMeters: -10 })).toThrow()
		expect(() =>
			buildGeodesicCircleFeature({ center: [0, 0], radiusMeters: Number.POSITIVE_INFINITY }),
		).toThrow()
	})
})

describe('range rings geometry', () => {
	test('builds sorted concentric MultiLineString rings and matching edge labels', () => {
		const center: Position = [16.3738, 48.2082]
		const opts = {
			center,
			radiiMeters: [2000, 500, 1000, 1000],
			unit: 'auto' as const,
			id: 'radar',
		}

		const rings = buildRangeRingsFeature(opts)
		expect(rings.id).toBe('radar')
		expect(rings.geometry.type).toBe('MultiLineString')
		expect(rings.geometry.coordinates).toHaveLength(3)
		for (const ring of rings.geometry.coordinates) {
			expect(ring).toHaveLength(65)
			expect(ring[0]).toEqual(ring.at(-1))
		}
		expect(rings.properties?.lineDash).toBe('dashed')
		expect(rings.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'range-rings',
			center,
			radiiMeters: [500, 1000, 2000],
			unit: 'auto',
		})

		const labels = buildRangeRingLabels(opts)
		expect(labels).toHaveLength(3)
		expect(labels.map((f) => f.properties?.label)).toEqual(['500 m', '1 km', '2 km'])
		expect(labels.map((f) => f.id)).toEqual(['radar:label:0', 'radar:label:1', 'radar:label:2'])
		const firstLabel = labels[0]
		const lastLabel = labels[2]
		expect(firstLabel).toBeDefined()
		expect(lastLabel).toBeDefined()
		if (firstLabel && lastLabel) {
			// Default bearing 0 = due North from center
			expect(
				turfDistance(center, firstLabel.geometry.coordinates, { units: 'meters' }),
			).toBeCloseTo(500, 0)
			expect(lastLabel.geometry.coordinates[1] ?? 0).toBeGreaterThan(center[1] ?? 0)
		}
		expect(formatRangeRingsSummary(opts.radiiMeters)).toBe('500 m · 1 km · 2 km')
	})

	test('rejects empty or invalid radii arrays', () => {
		expect(() => buildRangeRingsFeature({ center: [0, 0], radiiMeters: [] })).toThrow()
		expect(() => buildRangeRingsFeature({ center: [0, 0], radiiMeters: [100, -5] })).toThrow()
	})
})

describe('dimension bracket geometry', () => {
	test('builds straight 2-point bracket with auto geodesic distance and arrows', () => {
		const start: Position = [16.37, 48.2]
		const end: Position = [16.372, 48.2]
		const feature = buildDimensionBracketFeature({ start, end, id: 'span-1' })

		expect(feature.id).toBe('span-1')
		expect(feature.geometry.type).toBe('LineString')
		expect(feature.geometry.coordinates).toEqual([start, end])
		expect(feature.properties?.arrowStart).toBe(true)
		expect(feature.properties?.arrowEnd).toBe(true)
		expect(feature.properties?.label).toBe('148 m')
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'dimension',
			start,
			end,
			offsetMeters: 0,
		})
	})

	test('builds perpendicular 4-point offset polyline with witness ticks when offsetMeters != 0', () => {
		const start: Position = [0, 0]
		const end: Position = [0.01, 0]
		const feature = buildDimensionBracketFeature({
			start,
			end,
			offsetMeters: 150,
			unit: 'm',
			customLabel: 'Runway width',
		})

		expect(feature.geometry.coordinates).toHaveLength(4)
		expect(feature.geometry.coordinates[0]).toEqual(start)
		expect(feature.geometry.coordinates[3]).toEqual(end)
		const offsetStart = feature.geometry.coordinates[1]
		const offsetEnd = feature.geometry.coordinates[2]
		expect(offsetStart).toBeDefined()
		expect(offsetEnd).toBeDefined()
		if (offsetStart && offsetEnd) {
			// Witness ticks extend ~150 m north of start and end
			expect(turfDistance(start, offsetStart, { units: 'meters' })).toBeCloseTo(150, 0)
			expect(turfDistance(end, offsetEnd, { units: 'meters' })).toBeCloseTo(150, 0)
			expect(offsetStart[1] ?? 0).toBeGreaterThan(0)
		}
		expect(feature.properties?.label).toBe('Runway width')
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'dimension',
			start,
			end,
			offsetMeters: 150,
			unit: 'm',
			customLabel: 'Runway width',
		})
	})
})

describe('spotlight mask geometry', () => {
	test('builds RFC 7946 CCW world outer ring with CW geodesic circle cutout', () => {
		const center: Position = [2.2945, 48.8584]
		const feature = buildSpotlightMaskFeature({
			center,
			radiusMeters: 300,
			id: 'eiffel-spot',
		})

		expect(feature.id).toBe('eiffel-spot')
		expect(feature.geometry.type).toBe('Polygon')
		expect(feature.geometry.coordinates).toHaveLength(2)

		const [outerRing, innerHole] = feature.geometry.coordinates
		expect(outerRing).toEqual(WORLD_SPOTLIGHT_OUTER_RING.map((p) => [...p]))
		expect(outerRing).toBeDefined()
		expect(innerHole).toBeDefined()
		if (outerRing && innerHole) {
			expect(ringSignedArea(outerRing)).toBeGreaterThan(0) // CCW exterior
			expect(ringSignedArea(innerHole)).toBeLessThan(0) // CW cutout hole
			expect(innerHole[0]).toEqual(innerHole.at(-1))
		}

		expect(feature.properties?.fillColor).toBe('#0f172a')
		expect(feature.properties?.fillOpacity).toBe(0.42)
		expect(feature.properties?.strokeColor).toBe('#f59e0b')
		expect(feature.properties?.strokeWidth).toBe(2)
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'spotlight',
			center,
			radiusMeters: 300,
			dimOpacity: 0.42,
		})
	})

	test('supports arbitrary polygon holeRing and normalizes CW winding', () => {
		// Provide an open CCW square ring — builder must close it and flip to CW
		const ccwSquare: Position[] = [
			[10, 40],
			[11, 40],
			[11, 41],
			[10, 41],
		]
		const feature = buildSpotlightMaskFeature({
			holeRing: ccwSquare,
			dimOpacity: 0.6,
		})
		const innerHole = feature.geometry.coordinates[1]
		expect(innerHole).toBeDefined()
		if (innerHole) {
			expect(innerHole).toHaveLength(5)
			expect(innerHole[0]).toEqual(innerHole[4])
			expect(ringSignedArea(innerHole)).toBeLessThan(0)
		}
		expect(feature.properties?.fillOpacity).toBe(0.6)
		expect(isEarthlyMarkup(feature.properties?.[EARTHLY_MARKUP_PROPERTY])).toBe(true)
	})

	test('rejects invalid dimOpacity or degenerate holeRing', () => {
		expect(() =>
			buildSpotlightMaskFeature({ center: [0, 0], radiusMeters: 100, dimOpacity: 1.5 }),
		).toThrow()
		expect(() =>
			buildSpotlightMaskFeature({
				holeRing: [
					[0, 0],
					[1, 1],
				],
			}),
		).toThrow()
	})
})
