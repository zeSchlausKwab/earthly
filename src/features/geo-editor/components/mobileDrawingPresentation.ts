import type { EditorMode } from '../core'

export function mobileDrawingHint(
	mode: EditorMode,
	pointCount: number,
	selectionCount: number,
	previewLabel?: string | null,
): string {
	if (mode === 'draw_curved_arrow') {
		if (pointCount === 0) return 'Tap the start point for the curved arrow'
		if (pointCount === 1) return 'Tap the end point of the curved arrow'
		return 'Tap to bend the arc, or tap Finish'
	}
	if (mode === 'draw_dimension') {
		if (pointCount === 0) return 'Tap the start point to measure'
		if (pointCount === 1) {
			return previewLabel ? `${previewLabel} · tap the end point` : 'Tap the end point to measure'
		}
		return previewLabel
			? `${previewLabel} · tap to offset or tap Finish`
			: 'Tap to offset the bracket, or tap Finish'
	}
	if (mode === 'draw_primitive') {
		if (pointCount > 0) {
			return previewLabel
				? `${previewLabel} · tap a second point to set size`
				: 'Tap a second point to set the shape size'
		}
		return 'Tap the map to start'
	}
	if (pointCount > 0)
		return mode === 'draw_polygon'
			? 'Tap corners, then Finish'
			: 'Tap points along the line, then Finish'
	if (mode === 'draw_point') return 'Tap the map to add a point'
	if (mode === 'draw_annotation') return 'Tap the map to place a label'
	if (mode.startsWith('draw_')) return 'Tap the map to start'
	if (mode === 'edit' && selectionCount > 0) return 'Drag selection handles to move or edit'
	if (selectionCount > 0) return 'Drag to pan · tap another feature to switch'
	return 'Select a feature, pick a tool, or tap Ask for AI help'
}

export function mobileDrawingCanFinish(mode: EditorMode, pointCount: number): boolean {
	return (
		(mode === 'draw_linestring' && pointCount >= 2) ||
		(mode === 'draw_polygon' && pointCount >= 3) ||
		(mode === 'draw_curved_arrow' && pointCount >= 2) ||
		(mode === 'draw_dimension' && pointCount >= 2)
	)
}
