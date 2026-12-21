import { distance } from '@turf/turf'
import { describe, expect, test } from 'bun:test'
import type { Map as MapLibreMap, MapMouseEvent } from 'maplibre-gl'
import { EARTHLY_MARKUP_PROPERTY } from '../../utils/markupGeometry'
import { createMockMap } from '../test-harness'
import type { PrimitiveShape } from '../types'
import { DrawPrimitiveMode } from './DrawPrimitiveMode'

function pointer(x: number, y: number): MapMouseEvent {
	return {
		lngLat: { lng: x, lat: y },
		point: { x, y },
	} as MapMouseEvent
}

/** Mock map with a realistic local pixel scale (10,000 px per degree around Berlin). */
function createGeographicMockMap(): MapLibreMap {
	const base = createMockMap() as unknown as Record<string, unknown>
	const originLng = 13.4
	const originLat = 52.5
	const pxPerDeg = 10_000
	return {
		...base,
		project: (lngLat: [number, number]) => ({
			x: (lngLat[0] - originLng) * pxPerDeg,
			y: (originLat - lngLat[1]) * pxPerDeg,
		}),
		unproject: (pt: { x: number; y: number } | [number, number]) => {
			const x = Array.isArray(pt) ? pt[0] : pt.x
			const y = Array.isArray(pt) ? pt[1] : pt.y
			return {
				lng: originLng + x / pxPerDeg,
				lat: originLat - y / pxPerDeg,
			}
		},
	} as unknown as MapLibreMap
}

describe('DrawPrimitiveMode', () => {
	test.each([
		['rectangle', 5],
		['square', 5],
		['triangle', 4],
		['diamond', 5],
	] as Array<[PrimitiveShape, number]>)(
		'draws a %s from an anchor and a size point',
		(shape, expectedRingLength) => {
			const mode = new DrawPrimitiveMode()
			mode.onAdd(createMockMap())
			mode.setShape(shape)

			expect(mode.onClick(pointer(20, 20))).toBeNull()
			mode.onMove(pointer(60, 50))
			const preview = mode.getCurrentFeature()
			expect(preview?.properties?.meta).toBe('feature-temp')
			expect(preview?.properties?.primitiveShape).toBe(shape)

			const feature = mode.onClick(pointer(60, 50))
			expect(feature?.geometry.type).toBe('Polygon')
			if (feature?.geometry.type !== 'Polygon') throw new Error('Expected polygon')
			expect(feature.geometry.coordinates[0]).toHaveLength(expectedRingLength)
			expect(feature.properties?.meta).toBe('feature')
			expect(feature.properties?.primitiveShape).toBe(shape)
			expect(mode.getCurrentFeature()).toBeUndefined()
		},
	)

	test('draws a true geodesic circle with live metric radius preview and earthly:markup', () => {
		const mode = new DrawPrimitiveMode()
		mode.onAdd(createGeographicMockMap())
		mode.setShape('circle')

		const center: [number, number] = [13.4, 52.5]
		const edge: [number, number] = [13.41, 52.5]
		const expectedMeters = distance(center, edge, { units: 'meters' })

		expect(mode.onClick(pointer(center[0], center[1]))).toBeNull()
		mode.onMove(pointer(edge[0], edge[1]))

		const preview = mode.getCurrentFeature()
		expect(preview?.properties?.meta).toBe('feature-temp')
		expect(preview?.properties?.primitiveShape).toBe('circle')
		expect(preview?.properties?.label).toMatch(/^\d+(\.\d+)?\s*(m|km)$/)
		expect(mode.getLivePreviewLabel()).toBe(preview?.properties?.label as string)

		const feature = mode.onClick(pointer(edge[0], edge[1]))
		expect(feature?.geometry.type).toBe('Polygon')
		if (feature?.geometry.type !== 'Polygon') throw new Error('Expected geodesic circle polygon')
		expect(feature.geometry.coordinates[0]).toHaveLength(65)
		expect(feature.properties?.meta).toBe('feature')
		expect(feature.properties?.primitiveShape).toBe('circle')
		expect(feature.properties?.label).toBeUndefined()
		expect(feature.properties?.radiusMeters).toBeCloseTo(expectedMeters, 1)
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'geodesic-circle',
			center,
			radiusMeters: expectedMeters,
		})
		expect(mode.getLivePreviewLabel()).toBeNull()
		expect(mode.getCurrentFeature()).toBeUndefined()
	})

	test('finalizing a geodesic circle via Enter omits the temporary preview label', () => {
		const mode = new DrawPrimitiveMode()
		mode.onAdd(createGeographicMockMap())
		mode.setShape('circle')

		mode.onClick(pointer(13.4, 52.5))
		mode.onMove(pointer(13.42, 52.5))
		expect(mode.getCurrentFeature()?.properties?.label).toBeTruthy()

		const committed = mode.onKeyDown({ key: 'Enter' } as KeyboardEvent)
		expect(committed?.properties?.meta).toBe('feature')
		expect(committed?.properties?.label).toBeUndefined()
		expect(committed?.properties?.[EARTHLY_MARKUP_PROPERTY]?.kind).toBe('geodesic-circle')
	})

	test('draws concentric geodesic range rings at [R/3, 2R/3, R]', () => {
		const mode = new DrawPrimitiveMode()
		mode.onAdd(createGeographicMockMap())
		mode.setShape('range-rings')

		const center: [number, number] = [13.4, 52.5]
		const edge: [number, number] = [13.415, 52.5]
		const expectedR = distance(center, edge, { units: 'meters' })

		expect(mode.onClick(pointer(center[0], center[1]))).toBeNull()
		mode.onMove(pointer(edge[0], edge[1]))
		expect(mode.getCurrentFeature()?.geometry.type).toBe('MultiLineString')
		expect(mode.getLivePreviewLabel()).toContain('·')

		const feature = mode.onClick(pointer(edge[0], edge[1]))
		expect(feature?.geometry.type).toBe('MultiLineString')
		if (feature?.geometry.type !== 'MultiLineString') throw new Error('Expected MultiLineString')
		expect(feature.geometry.coordinates).toHaveLength(3)
		expect(feature.properties?.meta).toBe('feature')
		expect(feature.properties?.primitiveShape).toBe('range-rings')
		const markup = feature.properties?.[EARTHLY_MARKUP_PROPERTY]
		expect(markup?.kind).toBe('range-rings')
		if (markup?.kind !== 'range-rings') throw new Error('Expected range-rings markup')
		expect(markup.radiiMeters).toHaveLength(3)
		expect(markup.radiiMeters[0]).toBeCloseTo(expectedR / 3, 2)
		expect(markup.radiiMeters[1]).toBeCloseTo((2 * expectedR) / 3, 2)
		expect(markup.radiiMeters[2]).toBeCloseTo(expectedR, 2)
	})

	test('draws a world-ring spotlight mask cutout around the dragged geodesic circle', () => {
		const mode = new DrawPrimitiveMode()
		mode.onAdd(createGeographicMockMap())
		mode.setShape('spotlight')

		const center: [number, number] = [13.4, 52.5]
		const edge: [number, number] = [13.405, 52.5]
		const expectedR = distance(center, edge, { units: 'meters' })

		expect(mode.onClick(pointer(center[0], center[1]))).toBeNull()
		mode.onMove(pointer(edge[0], edge[1]))
		expect(mode.getCurrentFeature()?.properties?.meta).toBe('feature-temp')
		expect(mode.getCurrentFeature()?.properties?.label).toMatch(/^\d+(\.\d+)?\s*(m|km)$/)

		const feature = mode.onClick(pointer(edge[0], edge[1]))
		expect(feature?.geometry.type).toBe('Polygon')
		if (feature?.geometry.type !== 'Polygon') throw new Error('Expected spotlight Polygon')
		expect(feature.geometry.coordinates).toHaveLength(2)
		expect(feature.geometry.coordinates[0]?.[0]).toEqual([-179.9, -85])
		expect(feature.geometry.coordinates[1]).toHaveLength(65)
		expect(feature.properties?.meta).toBe('feature')
		expect(feature.properties?.primitiveShape).toBe('spotlight')
		expect(feature.properties?.label).toBeUndefined()
		expect(feature.properties?.[EARTHLY_MARKUP_PROPERTY]).toMatchObject({
			kind: 'spotlight',
			center,
			radiusMeters: expectedR,
		})
	})

	test('constrains a square to equal screen-space sides', () => {
		const mode = new DrawPrimitiveMode()
		mode.onAdd(createMockMap())
		mode.setShape('square')
		mode.onClick(pointer(20, 30))
		const feature = mode.onClick(pointer(100, 70))
		if (feature?.geometry.type !== 'Polygon') throw new Error('Expected square')

		const ring = feature.geometry.coordinates[0]
		if (!ring) throw new Error('Expected square ring')
		expect(Math.abs((ring[1]?.[0] ?? 0) - (ring[0]?.[0] ?? 0))).toBe(80)
		expect(Math.abs((ring[2]?.[1] ?? 0) - (ring[1]?.[1] ?? 0))).toBe(80)
	})
})
