import type { EditorMode } from './core'

const DRAWING_MODES = new Set<EditorMode>([
	'draw_point',
	'draw_linestring',
	'draw_polygon',
	'draw_primitive',
	'draw_annotation',
	'draw_curved_arrow',
	'draw_dimension',
])

export function isDrawingEditorMode(mode: EditorMode): boolean {
	return DRAWING_MODES.has(mode)
}

export function getMobileDrawingGuidance(mode: EditorMode): string | null {
	switch (mode) {
		case 'draw_point':
			return 'Tap the flashing lock, then press and drag briefly on the map to place a point.'
		case 'draw_linestring':
			return 'Tap the flashing lock, then press and drag briefly to place each vertex. Press Finish when the line is complete.'
		case 'draw_polygon':
			return 'Tap the flashing lock, then press and drag briefly to place each vertex. Press Finish when the shape is complete.'
		case 'draw_primitive':
			return 'Tap the flashing lock, place the first anchor or center, then place a second point to set the shape’s size.'
		case 'draw_annotation':
			return 'Tap the flashing lock, then press and drag briefly on the map to place the label.'
		case 'draw_curved_arrow':
			return 'Tap the flashing lock, place start and end points, then tap a third point to bend the arrow (or press Finish for a gentle arc).'
		case 'draw_dimension':
			return 'Tap the flashing lock, place start and end points, then tap to offset the bracket (or press Finish for an inline measurement).'
		default:
			return null
	}
}
