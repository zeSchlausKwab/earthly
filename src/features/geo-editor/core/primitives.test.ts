import { describe, expect, test } from 'bun:test'
import type { MapMouseEvent } from 'maplibre-gl'
import { EARTHLY_MARKUP_PROPERTY } from '../utils/markupGeometry'
import type { GeoEditor } from './GeoEditor'
import { createHeadlessEditor } from './test-harness'

function tap(editor: GeoEditor, lng: number, lat: number) {
	const interactive = editor as unknown as {
		onClick: (event: MapMouseEvent) => void
		onMouseMove: (event: MapMouseEvent) => void
	}
	interactive.onClick({
		lngLat: { lng, lat },
		point: { x: lng, y: lat },
		originalEvent: { shiftKey: false },
	} as MapMouseEvent)
}

function move(editor: GeoEditor, lng: number, lat: number) {
	const interactive = editor as unknown as {
		onMouseMove: (event: MapMouseEvent) => void
	}
	interactive.onMouseMove({
		lngLat: { lng, lat },
		point: { x: lng, y: lat },
		originalEvent: { shiftKey: false },
	} as MapMouseEvent)
}

describe('GeoEditor primitives and markup modes', () => {
	test('starts human shape drawing without spawning geometry', () => {
		const editor = createHeadlessEditor()

		editor.startPrimitiveDrawing('circle')

		expect(editor.getMode()).toBe('draw_primitive')
		expect(editor.getPrimitiveShape()).toBe('circle')
		expect(editor.getAllFeatures()).toHaveLength(0)
		editor.destroy()
	})

	test('keeps programmatic insertion available for classic and geodesic markup primitives', () => {
		const editor = createHeadlessEditor()

		const triangle = editor.insertPrimitive('triangle')
		expect(triangle.geometry.type).toBe('Polygon')
		expect(triangle.properties?.primitiveShape).toBe('triangle')
		expect(editor.getSelectedFeatures().map((item) => item.id)).toEqual([triangle.id])
		expect(editor.getMode()).toBe('select')
		expect(editor.history.canUndo()).toBe(true)

		const circle = editor.insertPrimitive('circle')
		expect(circle.geometry.type).toBe('Polygon')
		expect(circle.properties?.[EARTHLY_MARKUP_PROPERTY]?.kind).toBe('geodesic-circle')

		const rings = editor.insertPrimitive('range-rings')
		expect(rings.geometry.type).toBe('MultiLineString')
		expect(rings.properties?.[EARTHLY_MARKUP_PROPERTY]?.kind).toBe('range-rings')

		const spotlight = editor.insertPrimitive('spotlight')
		expect(spotlight.geometry.type).toBe('Polygon')
		expect(spotlight.properties?.[EARTHLY_MARKUP_PROPERTY]?.kind).toBe('spotlight')

		editor.destroy()
	})

	test('supports interactive draw_curved_arrow mode (3-click and Enter finish)', () => {
		const editor = createHeadlessEditor({ snapping: false })
		editor.setMode('draw_curved_arrow')

		tap(editor, 13.4, 52.5)
		expect(editor.getDrawingPointCount()).toBe(1)
		expect(editor.canFinishDrawing()).toBe(false)

		tap(editor, 13.5, 52.5)
		expect(editor.getDrawingPointCount()).toBe(2)
		expect(editor.canFinishDrawing()).toBe(true)

		const finished = editor.finishDrawing()
		expect(finished?.geometry.type).toBe('LineString')
		expect(finished?.properties?.[EARTHLY_MARKUP_PROPERTY]?.kind).toBe('curved-arrow')
		expect(editor.getAllFeatures()).toHaveLength(1)

		// 3-click interactive path with explicit control point
		tap(editor, 13.4, 52.5)
		tap(editor, 13.5, 52.5)
		move(editor, 13.45, 52.55)
		tap(editor, 13.45, 52.55)
		expect(editor.getAllFeatures()).toHaveLength(2)
		const second = editor.getAllFeatures()[1]
		expect(second?.properties?.[EARTHLY_MARKUP_PROPERTY]).toEqual({
			kind: 'curved-arrow',
			start: [13.4, 52.5],
			end: [13.5, 52.5],
			control: [13.45, 52.55],
		})

		editor.destroy()
	})

	test('supports interactive draw_dimension mode with live preview label and finish/undo', () => {
		const editor = createHeadlessEditor()
		editor.setMode('draw_dimension')

		tap(editor, 13.4, 52.5)
		move(editor, 13.402, 52.5)
		expect(editor.getDrawingPreviewLabel()).toMatch(/^← \d+(\.\d+)?\s*(m|km) →$/)

		tap(editor, 13.402, 52.5)
		expect(editor.getDrawingPointCount()).toBe(2)
		expect(editor.canFinishDrawing()).toBe(true)

		expect(editor.undoDrawingPoint()).toBe(true)
		expect(editor.getDrawingPointCount()).toBe(1)
		expect(editor.canFinishDrawing()).toBe(false)

		tap(editor, 13.402, 52.5)
		const feature = editor.finishDrawing()
		expect(feature?.geometry.type).toBe('LineString')
		expect(feature?.properties?.[EARTHLY_MARKUP_PROPERTY]?.kind).toBe('dimension')
		expect(feature?.properties?.arrowStart).toBe(true)
		expect(feature?.properties?.arrowEnd).toBe(true)

		editor.destroy()
	})
})
