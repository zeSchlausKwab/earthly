import { describe, expect, test } from 'bun:test'
import type { MapMouseEvent } from 'maplibre-gl'
import {
	computeDefaultCurveControl,
	DEFAULT_CURVE_SEGMENTS,
	EARTHLY_MARKUP_PROPERTY,
} from '../../utils/markupGeometry'
import { createMockMap } from '../test-harness'
import { DrawCurvedArrowMode } from './DrawCurvedArrowMode'

function pointer(lng: number, lat: number): MapMouseEvent {
	return {
		lngLat: { lng, lat },
		point: { x: lng, y: lat },
	} as MapMouseEvent
}

describe('DrawCurvedArrowMode', () => {
	test('click 1 (start) -> click 2 (end default arc preview) -> move + click 3 sets control and finalizes', () => {
		const mode = new DrawCurvedArrowMode()
		mode.onAdd(createMockMap())

		const start: [number, number] = [13.4, 52.5]
		const end: [number, number] = [13.5, 52.5]
		const control: [number, number] = [13.45, 52.56]

		expect(mode.onClick(pointer(start[0], start[1]))).toBeNull()
		expect(mode.getCoordinates()).toEqual([start])

		// Moving before click 2 previews a gentle curved arrow toward cursor.
		mode.onMove(pointer(end[0], end[1]))
		expect(mode.getCurrentFeature()?.properties?.meta).toBe('feature-temp')
		expect(mode.getCurrentFeature()?.properties?.arrowEnd).toBe(true)

		// Click 2 commits end and shows live gentle default arc preview.
		expect(mode.onClick(pointer(end[0], end[1]))).toBeNull()
		expect(mode.getCoordinates()).toEqual([start, end])
		const defaultPreview = mode.getCurrentFeature()
		expect(defaultPreview?.properties?.meta).toBe('feature-temp')
		expect(defaultPreview?.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start,
			end,
			control: computeDefaultCurveControl(start, end),
		})

		// Moving after click 2 bends the live preview toward the cursor.
		mode.onMove(pointer(control[0], control[1]))
		expect(mode.getCurrentFeature()?.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start,
			end,
			control,
		})

		// Click 3 finalizes the curved arrow and resets mode state.
		const finalized = mode.onClick(pointer(control[0], control[1]))
		expect(finalized?.geometry.type).toBe('LineString')
		if (finalized?.geometry.type !== 'LineString') throw new Error('Expected LineString')
		expect(finalized.geometry.coordinates).toHaveLength(DEFAULT_CURVE_SEGMENTS + 1)
		expect(finalized.geometry.coordinates[0]).toEqual(start)
		expect(finalized.geometry.coordinates.at(-1)).toEqual(end)
		expect(finalized.properties?.meta).toBe('feature')
		expect(finalized.properties?.arrowEnd).toBe(true)
		expect(finalized.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start,
			end,
			control,
		})
		expect(mode.getCurrentFeature()).toBeUndefined()
		expect(mode.getCoordinates()).toEqual([])
	})

	test('pressing Enter right after Click 2 finalizes using the gentle default arc', () => {
		const mode = new DrawCurvedArrowMode()
		mode.onAdd(createMockMap())

		const start: [number, number] = [13.4, 52.5]
		const end: [number, number] = [13.5, 52.5]
		mode.onClick(pointer(start[0], start[1]))
		mode.onClick(pointer(end[0], end[1]))

		const finalized = mode.onKeyDown({ key: 'Enter' } as KeyboardEvent)
		expect(finalized?.properties?.meta).toBe('feature')
		expect(finalized?.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start,
			end,
			control: computeDefaultCurveControl(start, end),
		})
		expect(mode.getCoordinates()).toEqual([])
	})

	test('Escape cancels cleanly and Backspace steps back one click', () => {
		const mode = new DrawCurvedArrowMode()
		mode.onAdd(createMockMap())

		mode.onClick(pointer(13.4, 52.5))
		mode.onClick(pointer(13.5, 52.5))
		expect(mode.getCoordinates()).toHaveLength(2)

		expect(mode.onKeyDown({ key: 'Backspace' } as KeyboardEvent)).toBeNull()
		expect(mode.getCoordinates()).toHaveLength(1)
		expect(mode.getCurrentFeature()).toBeUndefined()

		expect(mode.onKeyDown({ key: 'Escape' } as KeyboardEvent)).toBeNull()
		expect(mode.getCoordinates()).toEqual([])
		expect(mode.getCurrentFeature()).toBeUndefined()
	})
})
