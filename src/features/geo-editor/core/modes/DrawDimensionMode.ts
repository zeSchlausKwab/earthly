import { bearing, distance } from '@turf/turf'
import type { Position } from 'geojson'
import type { MapMouseEvent } from 'maplibre-gl'
import {
	buildDimensionBracketFeature,
	formatGeodesicDistance,
	MAX_MARKUP_RADIUS_METERS,
	type MarkupDistanceUnit,
} from '../../utils/markupGeometry'
import type { DrawFeatureType, EditorFeature } from '../types'
import { generateId } from '../utils/geometry'
import { DrawMode } from './DrawMode'

const MAX_OFFSET_METERS = MAX_MARKUP_RADIUS_METERS / 4 - 1
const ZERO_OFFSET_EPSILON_METERS = 0.01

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
 * Compute the signed perpendicular offset in meters from `pointer` to the chord
 * `start -> end`, matching `buildDimensionBracketFeature`'s sign convention:
 * positive offsets to the left (`chordBearing - 90°`), negative to the right.
 */
export function computeDimensionOffsetMeters(
	start: Position,
	end: Position,
	pointer: Position,
): number {
	const chordMeters = distance(start, end, { units: 'meters' })
	if (!Number.isFinite(chordMeters) || chordMeters <= 0) return 0
	const distFromStart = distance(start, pointer, { units: 'meters' })
	const distFromEnd = distance(end, pointer, { units: 'meters' })
	if (
		!Number.isFinite(distFromStart) ||
		distFromStart < ZERO_OFFSET_EPSILON_METERS ||
		distFromEnd < ZERO_OFFSET_EPSILON_METERS
	) {
		return 0
	}
	const chordBearing = bearing(start, end)
	const pointerBearing = bearing(start, pointer)
	const deltaRad = ((pointerBearing - chordBearing) * Math.PI) / 180
	const signedOffset = -distFromStart * Math.sin(deltaRad)
	if (!Number.isFinite(signedOffset) || Math.abs(signedOffset) < ZERO_OFFSET_EPSILON_METERS) {
		return 0
	}
	return Math.max(-MAX_OFFSET_METERS, Math.min(MAX_OFFSET_METERS, signedOffset))
}

/**
 * Interactive geodesic dimension bracket drawing mode (`mode = 'draw_dimension'`):
 * - Click 1: sets start point
 * - Click 2: sets end point and displays live distance preview (`← 145 m →`)
 * - Optional Move + Click 3 (or Enter right after Click 2 for 0 offset): sets perpendicular
 *   offset and finalizes via `buildDimensionBracketFeature`
 * - Escape cancels cleanly; Backspace steps back one click
 */
export class DrawDimensionMode extends DrawMode {
	readonly type: DrawFeatureType = 'LineString'
	private unit: MarkupDistanceUnit = 'auto'
	private previewOffsetMeters = 0
	private livePreviewLabel: string | null = null

	setUnit(unit: MarkupDistanceUnit): void {
		this.unit = unit
	}

	getUnit(): MarkupDistanceUnit {
		return this.unit
	}

	getLivePreviewLabel(): string | null {
		return this.livePreviewLabel
	}

	override reset(): void {
		super.reset()
		this.previewOffsetMeters = 0
		this.livePreviewLabel = null
	}

	onClick(event: MapMouseEvent): EditorFeature | null {
		const point = normalizeWgs84Position(event.lngLat.lng, event.lngLat.lat)

		if (this.coordinates.length === 0) {
			this.coordinates = [point]
			this.previewOffsetMeters = 0
			this.livePreviewLabel = null
			this.currentFeature = undefined
			return null
		}

		if (this.coordinates.length === 1) {
			const start = this.coordinates[0]
			if (!start || samePosition(start, point)) return null
			this.coordinates = [start, point]
			this.previewOffsetMeters = 0
			this.currentFeature = this.buildFeature(start, point, 0, 'feature-temp')
			return null
		}

		const [start, end] = this.coordinates
		if (!start || !end) return null
		const offsetMeters = computeDimensionOffsetMeters(start, end, point)
		const feature = this.buildFeature(start, end, offsetMeters, 'feature')
		this.reset()
		return feature
	}

	onMove(event: MapMouseEvent): void {
		if (this.coordinates.length === 0) return
		const pointer = normalizeWgs84Position(event.lngLat.lng, event.lngLat.lat)

		if (this.coordinates.length === 1) {
			const start = this.coordinates[0]
			if (!start || samePosition(start, pointer)) return
			this.currentFeature = this.buildFeature(start, pointer, 0, 'feature-temp')
			return
		}

		const [start, end] = this.coordinates
		if (!start || !end) return
		this.previewOffsetMeters = computeDimensionOffsetMeters(start, end, pointer)
		this.currentFeature = this.buildFeature(start, end, this.previewOffsetMeters, 'feature-temp')
	}

	onKeyDown(event: KeyboardEvent): EditorFeature | null {
		if (event.key === 'Escape') {
			this.reset()
			return null
		}

		if (event.key === 'Backspace' && this.coordinates.length > 0) {
			this.coordinates.pop()
			this.previewOffsetMeters = 0
			this.livePreviewLabel = null
			this.currentFeature = undefined
			return null
		}

		if (event.key === 'Enter' && this.coordinates.length === 2) {
			const [start, end] = this.coordinates
			if (!start || !end) return null
			const feature = this.buildFeature(start, end, this.previewOffsetMeters, 'feature')
			this.reset()
			return feature
		}

		return null
	}

	private buildFeature(
		start: Position,
		end: Position,
		offsetMeters: number,
		meta: 'feature' | 'feature-temp',
	): EditorFeature {
		const featureId = this.currentFeature?.id ?? generateId()
		const distMeters = distance(start, end, { units: 'meters' })
		const previewText = `← ${formatGeodesicDistance(distMeters, this.unit)} →`
		this.livePreviewLabel = meta === 'feature-temp' ? previewText : null

		return buildDimensionBracketFeature({
			start,
			end,
			offsetMeters,
			unit: this.unit,
			id: featureId,
			properties: {
				meta,
				...(meta === 'feature-temp' ? { label: previewText } : {}),
			},
		}) as EditorFeature
	}
}
