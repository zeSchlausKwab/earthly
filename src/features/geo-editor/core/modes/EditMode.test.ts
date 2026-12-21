import { distance } from '@turf/turf'
import { describe, expect, test } from 'bun:test'
import type { Geometry, Position } from 'geojson'
import {
	buildCurvedArrowFeature,
	buildDimensionBracketFeature,
	buildGeodesicCircleFeature,
	buildRangeRingsFeature,
	buildSpotlightMaskFeature,
	EARTHLY_MARKUP_PROPERTY,
} from '../../utils/markupGeometry'
import type { EditorFeature } from '../types'
import { EditMode } from './EditMode'

const square: Position[] = [
	[0, 0],
	[4, 0],
	[4, 4],
	[0, 4],
	[0, 0],
]

function feature(geometry: Geometry): EditorFeature {
	return structuredClone({ type: 'Feature', id: 'test', properties: {}, geometry })
}

describe('EditMode geometry invariants', () => {
	test.each([
		{ type: 'Polygon', coordinates: [square] },
		{ type: 'MultiPolygon', coordinates: [[square]] },
	] satisfies Geometry[])('preserves $type closure when any corner moves', (geometry) => {
		const mode = new EditMode()
		const original = feature(geometry)
		const prefix = geometry.type === 'Polygon' ? [0] : [0, 0]
		const positions = (value: EditorFeature) =>
			mode.extractVerticesWithPaths(value).map((v) => v.position)

		// Moving the last unique vertex must leave the ring's first/closing vertex alone.
		const movedLast = mode.updateVertexPosition(original, [...prefix, 3], [-1, 4])
		expect(positions(movedLast)).toEqual([
			[0, 0],
			[4, 0],
			[4, 4],
			[-1, 4],
		])
		expect(mode.extractMidpoints(movedLast).at(-1)?.position).toEqual([-0.5, 2])

		const movedFirst = mode.updateVertexPosition(original, [...prefix, 0], [-2, -2])
		expect(positions(movedFirst)).toEqual([
			[-2, -2],
			[4, 0],
			[4, 4],
			[0, 4],
		])
		expect(mode.extractMidpoints(movedFirst).at(-1)?.position).toEqual([-1, 1])
		// A direct path to the duplicate closing vertex must update both endpoints too.
		expect(mode.updateVertexPosition(original, [...prefix, 4], [-2, -2])).toEqual(movedFirst)
		expect(original).toEqual(feature(geometry))
	})

	test('edits and inserts only in the addressed multipart polygon hole', () => {
		const mode = new EditMode()
		const original = feature({ type: 'MultiPolygon', coordinates: [[square], [square, square]] })
		const edited = mode.updateVertexPosition(original, [1, 1, 2], [3, 3])
		const inserted = mode.insertVertex(edited, [1, 1, 3, 4], [0, 2])
		expect(inserted.geometry).toEqual({
			type: 'MultiPolygon',
			coordinates: [
				[square],
				[
					square,
					[
						[0, 0],
						[4, 0],
						[3, 3],
						[0, 4],
						[0, 2],
						[0, 0],
					],
				],
			],
		})
		expect(original.geometry).toEqual({
			type: 'MultiPolygon',
			coordinates: [[square], [square, square]],
		})
	})

	test('removes a first or duplicate closing vertex and closes around the next vertex', () => {
		const mode = new EditMode()
		const original = feature({ type: 'Polygon', coordinates: [square] })
		const removed = mode.removeVertex(original, [0, 0])
		expect(removed?.geometry).toEqual({
			type: 'Polygon',
			coordinates: [
				[
					[4, 0],
					[4, 4],
					[0, 4],
					[4, 0],
				],
			],
		})
		expect(mode.removeVertex(original, [0, 4])).toEqual(removed)
		if (!removed) throw new Error('Expected a triangle')
		expect(mode.removeVertex(removed, [0, 1])).toBeNull()
		expect(original.geometry).toEqual({ type: 'Polygon', coordinates: [square] })
	})

	test.each([
		{ geometry: { type: 'Point', coordinates: [0, 0] }, path: [] },
		{ geometry: { type: 'MultiPoint', coordinates: [[0, 0]] }, path: [0] },
		{
			geometry: {
				type: 'LineString',
				coordinates: [
					[0, 0],
					[2, 2],
				],
			},
			path: [0],
		},
		{
			geometry: {
				type: 'MultiLineString',
				coordinates: [
					[
						[0, 0],
						[2, 2],
					],
				],
			},
			path: [0, 0],
		},
		{
			geometry: {
				type: 'MultiPolygon',
				coordinates: [
					[
						[
							[0, 0],
							[2, 0],
							[0, 2],
							[0, 0],
						],
					],
				],
			},
			path: [0, 0, 0],
		},
	] satisfies Array<{
		geometry: Geometry
		path: number[]
	}>)('keeps the minimum vertices for $geometry.type', ({ geometry, path }) => {
		expect(new EditMode().removeVertex(feature(geometry), path)).toBeNull()
	})

	test.each([
		{ type: 'Point', coordinates: [0, 0] },
		{ type: 'MultiPoint', coordinates: square },
		{ type: 'LineString', coordinates: square },
		{ type: 'MultiLineString', coordinates: [square] },
		{ type: 'Polygon', coordinates: [square] },
		{ type: 'MultiPolygon', coordinates: [[square]] },
	] satisfies Geometry[])(
		'rejects stale or malformed paths for $type without changing geometry',
		(geometry) => {
			const mode = new EditMode()
			const original = feature(geometry)
			for (const path of [[99], [0, 99], [0, 0, 99], [-1], [0.5], [0, -1], [0, 0, 0, 0]]) {
				expect(mode.updateVertexPosition(original, path, [7, 8])).toBe(original)
				expect(mode.removeVertex(original, path)).toBe(original)
			}
			expect(original).toEqual(feature(geometry))
		},
	)

	test('rejects midpoint paths that no longer identify adjacent, existing endpoints', () => {
		const mode = new EditMode()
		const original = feature({ type: 'Polygon', coordinates: [square] })
		for (const path of [[], [0], [0, 0], [0, 0, 3], [0, 4, 5], [99, 0, 1], [0, 0, 0.5]]) {
			expect(mode.insertVertex(original, path, [2, 2])).toBe(original)
		}
	})

	test('skips malformed handles and segments without bridging across missing coordinates', () => {
		const mode = new EditMode()
		const original = feature({
			type: 'LineString',
			coordinates: [[], [8], [0, 0], [2, 4], [Infinity, 3], [6, 8]],
		})
		expect(mode.extractVerticesWithPaths(original)).toEqual([
			{ position: [0, 0], path: [2] },
			{ position: [2, 4], path: [3] },
			{ position: [6, 8], path: [5] },
		])
		expect(mode.extractMidpoints(original)).toEqual([{ position: [1, 2], path: [2, 3] }])
		expect(mode.updateVertexPosition(original, [0], [1, 1])).toBe(original)
		expect(mode.insertVertex(original, [1, 2], [1, 1])).toBe(original)
		expect(mode.removeVertex(original, [2])).toBe(original)
		expect(mode.translateFeature(original, [0, 0], [2, 2])).toBe(original)
	})

	test.each([
		{ type: 'Point', coordinates: [] },
		{ type: 'LineString', coordinates: [] },
		{ type: 'Polygon', coordinates: [] },
		{ type: 'Polygon', coordinates: [[]] },
		{ type: 'MultiPolygon', coordinates: [[], [[]]] },
	] satisfies Geometry[])(
		'handles empty $type coordinates without inventing vertices',
		(geometry) => {
			const mode = new EditMode()
			const original = feature(geometry)
			expect(mode.extractVerticesWithPaths(original)).toEqual([])
			expect(mode.extractMidpoints(original)).toEqual([])
			expect(mode.updateVertexPosition(original, [], [1, 1])).toBe(original)
			expect(mode.removeVertex(original, [])).toBe(original)
			expect(mode.translateFeature(original, [0, 0], [1, 1])).toBe(original)
		},
	)

	test('keeps the last vertex visible for an unclosed ring and avoids overwriting it', () => {
		const mode = new EditMode()
		const original = feature({ type: 'Polygon', coordinates: [square.slice(0, -1)] })
		expect(mode.extractVerticesWithPaths(original)).toHaveLength(4)
		expect(mode.updateVertexPosition(original, [0, 0], [1, 1]).geometry).toEqual({
			type: 'Polygon',
			coordinates: [
				[
					[1, 1],
					[4, 0],
					[4, 4],
					[0, 4],
				],
			],
		})
		expect(mode.removeVertex(original, [0, 1])).toBe(original)
	})

	test.each([
		{ type: 'Point', coordinates: [0, 0, 8] },
		{
			type: 'MultiPoint',
			coordinates: [
				[0, 0, 8],
				[2, 4, 12],
			],
		},
		{
			type: 'LineString',
			coordinates: [
				[0, 0, 8],
				[2, 4, 12],
			],
		},
		{
			type: 'MultiLineString',
			coordinates: [
				[
					[0, 0, 8],
					[2, 4, 12],
				],
			],
		},
		{ type: 'Polygon', coordinates: [square.map((position) => [...position, 8])] },
		{ type: 'MultiPolygon', coordinates: [[square.map((position) => [...position, 8])]] },
	] satisfies Geometry[])(
		'translates every $type coordinate and preserves altitude',
		(geometry) => {
			const mode = new EditMode()
			const original = feature(geometry)
			const translated = mode.translateFeature(original, [1, 2], [3, 5])
			expect(mode.extractVerticesWithPaths(translated)).toEqual(
				mode.extractVerticesWithPaths(original).map(({ position: [lng, lat, altitude], path }) => {
					if (lng === undefined || lat === undefined || altitude === undefined) {
						throw new Error('Expected a three-dimensional fixture coordinate')
					}
					return { position: [lng + 2, lat + 3, altitude], path }
				}),
			)
			expect(original).toEqual(feature(geometry))
		},
	)

	test('translates a shared first and closing coordinate only once', () => {
		const first = [0, 0, 8]
		const original = feature({
			type: 'Polygon',
			coordinates: [[first, [4, 0, 8], [4, 4, 8], first]],
		})
		expect(new EditMode().translateFeature(original, [0, 0], [2, 3]).geometry).toEqual({
			type: 'Polygon',
			coordinates: [
				[
					[2, 3, 8],
					[6, 3, 8],
					[6, 7, 8],
					[2, 3, 8],
				],
			],
		})
	})

	test('rejects invalid new positions or translation anchors and avoids coordinate overflow', () => {
		const mode = new EditMode()
		const original = feature({
			type: 'LineString',
			coordinates: [
				[0, 0],
				[2, 2],
			],
		})
		for (const position of [[], [1], [NaN, 0], [Infinity, 0], [0, 0, NaN]]) {
			expect(mode.updateVertexPosition(original, [0], position)).toBe(original)
			expect(mode.insertVertex(original, [0, 1], position)).toBe(original)
			expect(mode.translateFeature(original, [0, 0], position)).toBe(original)
			expect(mode.translateFeature(original, position, [0, 0])).toBe(original)
		}
		const enormous = feature({ type: 'Point', coordinates: [Number.MAX_VALUE, 0] })
		expect(mode.translateFeature(enormous, [0, 0], [Number.MAX_VALUE, 0])).toBe(enormous)
	})
})

describe('EditMode parametric markup handles', () => {
	test('exposes only start, control, and end handles for curved-arrow and re-bends smoothly', () => {
		const mode = new EditMode()
		const arrow = buildCurvedArrowFeature({
			id: 'arrow-1',
			start: [13.4, 52.5],
			end: [13.5, 52.5],
			control: [13.45, 52.54],
			properties: { name: 'Advance', strokeColor: '#e11d48', meta: 'feature' },
		}) as EditorFeature

		// 3 handles instead of 37 raw polyline vertices, and no midpoint handles.
		const handles = mode.extractVerticesWithPaths(arrow)
		expect(handles).toEqual([
			{ position: [13.4, 52.5], path: [0] },
			{ position: [13.45, 52.54], path: [1] },
			{ position: [13.5, 52.5], path: [2] },
		])
		expect(mode.extractMidpoints(arrow)).toEqual([])

		// Dragging the control handle re-bends the curve and preserves custom properties.
		const rebent = mode.updateVertexPosition(arrow, [1], [13.45, 52.6])
		expect(rebent.geometry.type).toBe('LineString')
		if (rebent.geometry.type !== 'LineString') throw new Error('Expected LineString')
		expect(rebent.geometry.coordinates).toHaveLength(37)
		expect(rebent.properties?.name).toBe('Advance')
		expect(rebent.properties?.strokeColor).toBe('#e11d48')
		expect(rebent.properties?.arrowEnd).toBe(true)
		expect(rebent.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start: [13.4, 52.5],
			end: [13.5, 52.5],
			control: [13.45, 52.6],
		})
		// Midpoint of the new arc should bow further north than the original arc.
		const origMidLat =
			arrow.geometry.type === 'LineString' ? (arrow.geometry.coordinates[18]?.[1] ?? 0) : 0
		const nextMidLat = rebent.geometry.coordinates[18]?.[1] ?? 0
		expect(nextMidLat).toBeGreaterThan(origMidLat + 0.02)

		// Moving start/end updates geometry endpoints + markup recipe.
		const movedEnd = mode.updateVertexPosition(rebent, [2], [13.55, 52.52])
		expect(movedEnd.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start: [13.4, 52.5],
			end: [13.55, 52.52],
			control: [13.45, 52.6],
		})

		// Translating shifts the markup recipe as well as coordinates.
		const translated = mode.translateFeature(arrow, [13.4, 52.5], [14.4, 53.5])
		expect(translated.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start: [14.4, 53.5],
			end: [14.5, 53.5],
			control: [14.45, 53.54],
		})

		// Insert is a no-op; removing a handle returns null (minimum handles); invalid path returns original.
		expect(mode.insertVertex(arrow, [0, 1], [13.42, 52.5])).toBe(arrow)
		expect(mode.removeVertex(arrow, [1])).toBeNull()
		expect(mode.removeVertex(arrow, [99])).toBe(arrow)
		expect(mode.updateVertexPosition(arrow, [99], [13.42, 52.5])).toBe(arrow)
	})

	test('exposes center + radius handles for geodesic-circle and preserves earthly:markup', () => {
		const mode = new EditMode()
		const circle = buildGeodesicCircleFeature({
			id: 'circle-1',
			center: [13.4, 52.5],
			radiusMeters: 500,
			properties: { fillColor: '#1d4ed8', label: 'Zone A', meta: 'feature' },
		}) as EditorFeature

		const handles = mode.extractVerticesWithPaths(circle)
		expect(handles).toHaveLength(2)
		expect(handles[0]).toEqual({ position: [13.4, 52.5], path: [0] })
		const radiusHandle = handles[1]
		expect(radiusHandle?.path).toEqual([1])
		if (!radiusHandle) throw new Error('Expected radius handle')
		expect(distance([13.4, 52.5], radiusHandle.position, { units: 'meters' })).toBeCloseTo(500, 0)
		expect(mode.extractMidpoints(circle)).toEqual([])

		// Dragging radius handle adjusts radiusMeters and rebuilds geodesic polygon.
		const targetEdge: Position = [13.42, 52.5]
		const expectedNewRadius = distance([13.4, 52.5], targetEdge, { units: 'meters' })
		const resized = mode.updateVertexPosition(circle, [1], targetEdge)
		expect(resized.properties?.label).toBe('Zone A')
		expect(resized.properties?.radiusMeters).toBeCloseTo(expectedNewRadius, 1)
		expect(resized.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'geodesic-circle',
			center: [13.4, 52.5],
			radiusMeters: expectedNewRadius,
		})

		// Dragging center handle moves circle without changing radius.
		const moved = mode.updateVertexPosition(resized, [0], [13.5, 52.6])
		expect(moved.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'geodesic-circle',
			center: [13.5, 52.6],
			radiusMeters: expectedNewRadius,
		})
	})

	test('supports parametric handle editing for dimension, range-rings, and circular spotlight', () => {
		const mode = new EditMode()

		const dim = buildDimensionBracketFeature({
			id: 'dim-1',
			start: [13.4, 52.5],
			end: [13.41, 52.5],
			offsetMeters: 0,
		}) as EditorFeature
		expect(mode.extractVerticesWithPaths(dim)).toHaveLength(3)
		const offsetDim = mode.updateVertexPosition(dim, [2], [13.405, 52.502])
		expect(offsetDim.geometry.type).toBe('LineString')
		if (offsetDim.geometry.type === 'LineString') {
			expect(offsetDim.geometry.coordinates).toHaveLength(4)
		}
		const dimMarkup = offsetDim.properties?.[EARTHLY_MARKUP_PROPERTY]
		expect(dimMarkup?.kind === 'dimension' && (dimMarkup.offsetMeters ?? 0) > 150).toBe(true)

		const rings = buildRangeRingsFeature({
			id: 'rings-1',
			center: [13.4, 52.5],
			radiiMeters: [100, 200, 300],
		}) as EditorFeature
		expect(mode.extractVerticesWithPaths(rings)).toHaveLength(2)
		const scaledRings = mode.updateVertexPosition(rings, [1], [13.41, 52.5])
		const ringsMarkup = scaledRings.properties?.[EARTHLY_MARKUP_PROPERTY]
		expect(ringsMarkup?.kind).toBe('range-rings')
		if (ringsMarkup?.kind === 'range-rings') {
			const [innerRadius, , outerRadius] = ringsMarkup.radiiMeters
			expect(outerRadius).toBeGreaterThan(600)
			if (innerRadius === undefined || outerRadius === undefined) {
				throw new Error('Expected 3 radii')
			}
			expect(innerRadius / outerRadius).toBeCloseTo(1 / 3, 4)
		}

		const spotlight = buildSpotlightMaskFeature({
			id: 'spot-1',
			center: [13.4, 52.5],
			radiusMeters: 300,
			dimOpacity: 0.5,
		}) as EditorFeature
		expect(mode.extractVerticesWithPaths(spotlight)).toHaveLength(2)
		const resizedSpotlight = mode.updateVertexPosition(spotlight, [1], [13.41, 52.5])
		expect(resizedSpotlight.geometry.type).toBe('Polygon')
		if (resizedSpotlight.geometry.type === 'Polygon') {
			expect(resizedSpotlight.geometry.coordinates).toHaveLength(2)
			expect(resizedSpotlight.geometry.coordinates[0]?.[0]).toEqual([-179.9, -85])
		}
		const spotMarkup = resizedSpotlight.properties?.[EARTHLY_MARKUP_PROPERTY]
		expect(spotMarkup?.kind === 'spotlight' && (spotMarkup.radiusMeters ?? 0) > 600).toBe(true)
	})
})
