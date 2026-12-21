import { distance } from '@turf/turf'
import { describe, expect, test } from 'bun:test'
import type { MapMouseEvent } from 'maplibre-gl'
import { EARTHLY_MARKUP_PROPERTY, formatGeodesicDistance } from '../../utils/markupGeometry'
import { createMockMap } from '../test-harness'
import { computeDimensionOffsetMeters, DrawDimensionMode } from './DrawDimensionMode'

function pointer(lng: number, lat: number): MapMouseEvent {
	return {
		lngLat: { lng, lat },
		point: { x: lng, y: lat },
	} as MapMouseEvent
}

describe('DrawDimensionMode', () => {
	test('click 1 -> click 2 shows live ← distance → preview and Enter commits 0-offset inline bracket', () => {
		const mode = new DrawDimensionMode()
		mode.onAdd(createMockMap())

		const start: [number, number] = [13.4, 52.5]
		const end: [number, number] = [13.402, 52.5]
		const expectedMeters = distance(start, end, { units: 'meters' })
		const expectedFormatted = formatGeodesicDistance(expectedMeters)

		expect(mode.onClick(pointer(start[0], start[1]))).toBeNull()
		mode.onMove(pointer(end[0], end[1]))
		expect(mode.getCurrentFeature()?.properties?.meta).toBe('feature-temp')
		expect(mode.getCurrentFeature()?.properties?.label).toBe(`← ${expectedFormatted} →`)
		expect(mode.getLivePreviewLabel()).toBe(`← ${expectedFormatted} →`)

		expect(mode.onClick(pointer(end[0], end[1]))).toBeNull()
		expect(mode.getCoordinates()).toEqual([start, end])
		expect(mode.getCurrentFeature()?.properties?.label).toBe(`← ${expectedFormatted} →`)

		const committed = mode.onKeyDown({ key: 'Enter' } as KeyboardEvent)
		expect(committed?.geometry.type).toBe('LineString')
		if (committed?.geometry.type !== 'LineString') throw new Error('Expected LineString')
		expect(committed.geometry.coordinates).toEqual([start, end])
		expect(committed.properties?.meta).toBe('feature')
		expect(committed.properties?.arrowStart).toBe(true)
		expect(committed.properties?.arrowEnd).toBe(true)
		expect(committed.properties?.label).toBe(expectedFormatted)
		expect(committed.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'dimension',
			start,
			end,
			offsetMeters: 0,
			unit: 'auto',
		})
		expect(mode.getCurrentFeature()).toBeUndefined()
		expect(mode.getLivePreviewLabel()).toBeNull()
	})

	test('move + click 3 sets signed perpendicular offset and builds 4-vertex bracket', () => {
		const mode = new DrawDimensionMode()
		mode.onAdd(createMockMap())

		const start: [number, number] = [13.4, 52.5]
		const end: [number, number] = [13.41, 52.5]
		const leftOffsetPoint: [number, number] = [13.405, 52.502] // North of eastbound chord = left (+offset)
		const rightOffsetPoint: [number, number] = [13.405, 52.498] // South of eastbound chord = right (-offset)

		expect(computeDimensionOffsetMeters(start, end, leftOffsetPoint)).toBeGreaterThan(150)
		expect(computeDimensionOffsetMeters(start, end, rightOffsetPoint)).toBeLessThan(-150)

		mode.onClick(pointer(start[0], start[1]))
		mode.onClick(pointer(end[0], end[1]))
		mode.onMove(pointer(leftOffsetPoint[0], leftOffsetPoint[1]))

		const preview = mode.getCurrentFeature()
		expect(preview?.geometry.type).toBe('LineString')
		if (preview?.geometry.type === 'LineString') {
			expect(preview.geometry.coordinates).toHaveLength(4)
		}

		const finalized = mode.onClick(pointer(leftOffsetPoint[0], leftOffsetPoint[1]))
		expect(finalized?.geometry.type).toBe('LineString')
		if (finalized?.geometry.type !== 'LineString') throw new Error('Expected 4-vertex LineString')
		expect(finalized.geometry.coordinates).toHaveLength(4)
		expect(finalized.geometry.coordinates[0]).toEqual(start)
		expect(finalized.geometry.coordinates[3]).toEqual(end)
		// Offset bar should lie north of the chord.
		expect(finalized.geometry.coordinates[1]?.[1]).toBeGreaterThan(52.5)
		expect(finalized.geometry.coordinates[2]?.[1]).toBeGreaterThan(52.5)
		const markup = finalized.properties?.[EARTHLY_MARKUP_PROPERTY]
		expect(markup?.kind).toBe('dimension')
		if (markup?.kind === 'dimension') {
			expect(markup.offsetMeters).toBeGreaterThan(150)
		}
	})

	test('Escape cancels cleanly and Backspace steps back one click', () => {
		const mode = new DrawDimensionMode()
		mode.onAdd(createMockMap())

		mode.onClick(pointer(13.4, 52.5))
		mode.onClick(pointer(13.41, 52.5))
		expect(mode.getCoordinates()).toHaveLength(2)

		expect(mode.onKeyDown({ key: 'Backspace' } as KeyboardEvent)).toBeNull()
		expect(mode.getCoordinates()).toHaveLength(1)
		expect(mode.getCurrentFeature()).toBeUndefined()

		expect(mode.onKeyDown({ key: 'Escape' } as KeyboardEvent)).toBeNull()
		expect(mode.getCoordinates()).toEqual([])
		expect(mode.getLivePreviewLabel()).toBeNull()
	})
})
