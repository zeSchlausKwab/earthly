import type { Position } from 'geojson'
import type { MapMouseEvent } from 'maplibre-gl'
import { buildCurvedArrowFeature, computeDefaultCurveControl } from '../../utils/markupGeometry'
import type { DrawFeatureType, EditorFeature } from '../types'
import { generateId } from '../utils/geometry'
import { DrawMode } from './DrawMode'

function normalizeWgs84Position(lng: number, lat: number): [number, number] {
	let normalizedLng = lng
	if (lng < -180 || lng > 180) {
		const wrappedLng = ((((lng + 180) % 360) + 360) % 360) - 180
		normalizedLng = wrappedLng === -180 && lng > 0 ? 180 : wrappedLng
	}
	const normalizedLat = Math.max(-89.9, Math.min(89.9, lat))
	return [normalizedLng, normalizedLat]
}

function samePosition(a: Position, b: Position): boolean {
	return a[0] === b[0] && a[1] === b[1]
}

/**
 * Interactive 3-step curved arrow drawing mode (`mode = 'draw_curved_arrow'`):
 * - Click 1: sets start point
 * - Click 2: sets end point and shows a live gentle default quadratic Bézier arc preview
 * - Move + Click 3 (or press Enter after Click 2): sets the Bézier control point and finalizes
 * - Escape cancels cleanly; Backspace steps back one click
 */
export class DrawCurvedArrowMode extends DrawMode {
	readonly type: DrawFeatureType = 'LineString'
	private previewControl?: Position

	override reset(): void {
		super.reset()
		this.previewControl = undefined
	}

	onClick(event: MapMouseEvent): EditorFeature | null {
		const point = normalizeWgs84Position(event.lngLat.lng, event.lngLat.lat)

		if (this.coordinates.length === 0) {
			this.coordinates = [point]
			this.previewControl = undefined
			this.currentFeature = undefined
			return null
		}

		if (this.coordinates.length === 1) {
			const start = this.coordinates[0]
			if (!start || samePosition(start, point)) return null
			this.coordinates = [start, point]
			this.previewControl = undefined
			this.currentFeature = this.buildFeature(start, point, undefined, 'feature-temp')
			return null
		}

		const [start, end] = this.coordinates
		if (!start || !end) return null
		// If the user double-clicked the exact end point without moving the control
		// handle, preserve the gentle default arc instead of collapsing the curve.
		const control =
			!this.previewControl && samePosition(end, point)
				? computeDefaultCurveControl(start, end)
				: point
		const feature = this.buildFeature(start, end, control, 'feature')
		this.reset()
		return feature
	}

	onMove(event: MapMouseEvent): void {
		if (this.coordinates.length === 0) return
		const pointer = normalizeWgs84Position(event.lngLat.lng, event.lngLat.lat)

		if (this.coordinates.length === 1) {
			const start = this.coordinates[0]
			if (!start || samePosition(start, pointer)) return
			this.currentFeature = this.buildFeature(start, pointer, undefined, 'feature-temp')
			return
		}

		const [start, end] = this.coordinates
		if (!start || !end) return
		this.previewControl = pointer
		this.currentFeature = this.buildFeature(start, end, pointer, 'feature-temp')
	}

	onKeyDown(event: KeyboardEvent): EditorFeature | null {
		if (event.key === 'Escape') {
			this.reset()
			return null
		}

		if (event.key === 'Backspace' && this.coordinates.length > 0) {
			this.coordinates.pop()
			this.previewControl = undefined
			this.currentFeature = undefined
			return null
		}

		if (event.key === 'Enter' && this.coordinates.length === 2) {
			const [start, end] = this.coordinates
			if (!start || !end) return null
			const control = this.previewControl ?? computeDefaultCurveControl(start, end)
			const feature = this.buildFeature(start, end, control, 'feature')
			this.reset()
			return feature
		}

		return null
	}

	private buildFeature(
		start: Position,
		end: Position,
		control: Position | undefined,
		meta: 'feature' | 'feature-temp',
	): EditorFeature {
		const featureId = this.currentFeature?.id ?? generateId()
		return buildCurvedArrowFeature({
			start,
			end,
			control,
			id: featureId,
			properties: { meta },
		}) as EditorFeature
	}
}
