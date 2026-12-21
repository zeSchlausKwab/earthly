import { distance } from '@turf/turf'
import type { Position } from 'geojson'
import type { Map as MapLibreMap, MapMouseEvent, Point } from 'maplibre-gl'
import {
	buildGeodesicCircleFeature,
	buildRangeRingsFeature,
	buildSpotlightMaskFeature,
	formatGeodesicDistance,
	formatRangeRingsSummary,
	MAX_MARKUP_RADIUS_METERS,
} from '../../utils/markupGeometry'
import type { EditorFeature, PrimitiveShape } from '../types'
import { generateId } from '../utils/geometry'
import { DrawMode } from './DrawMode'

const MINIMUM_SIZE_PX = 4

type ScreenPoint = Pick<Point, 'x' | 'y'>

function position(point: { lng: number; lat: number }): Position {
	return [point.lng, point.lat]
}

function normalizeWgs84Position(pos: Position, maxAbsLat = 85): [number, number] {
	const rawLng = pos[0] ?? 0
	const rawLat = pos[1] ?? 0
	let lng = rawLng
	if (rawLng < -180 || rawLng > 180) {
		const wrappedLng = ((((rawLng + 180) % 360) + 360) % 360) - 180
		lng = wrappedLng === -180 && rawLng > 0 ? 180 : wrappedLng
	}
	const lat = Math.max(-maxAbsLat, Math.min(maxAbsLat, rawLat))
	return [lng, lat]
}

function closeRing(points: Position[]): Position[] {
	const first = points[0]
	return first ? [...points, first] : points
}

function radialRing(
	map: MapLibreMap,
	center: ScreenPoint,
	radius: number,
	vertexCount: number,
	startAngle: number,
): Position[] {
	return closeRing(
		Array.from({ length: vertexCount }, (_, index) => {
			const angle = startAngle + (index / vertexCount) * Math.PI * 2
			return position(
				map.unproject([center.x + Math.cos(angle) * radius, center.y + Math.sin(angle) * radius]),
			)
		}),
	)
}

export class DrawPrimitiveMode extends DrawMode {
	readonly type = 'Polygon' as const
	private shape: PrimitiveShape = 'rectangle'
	private pointer?: Position
	private livePreviewLabel: string | null = null

	setShape(shape: PrimitiveShape): void {
		this.shape = shape
		this.reset()
	}

	getShape(): PrimitiveShape {
		return this.shape
	}

	getLivePreviewLabel(): string | null {
		return this.livePreviewLabel
	}

	override reset(): void {
		super.reset()
		this.pointer = undefined
		this.livePreviewLabel = null
	}

	onClick(event: MapMouseEvent): EditorFeature | null {
		const pointer: Position = [event.lngLat.lng, event.lngLat.lat]
		const anchor = this.coordinates[0]
		if (!anchor) {
			this.coordinates = [pointer]
			this.pointer = undefined
			this.currentFeature = undefined
			this.livePreviewLabel = null
			return null
		}

		const feature = this.createFeature(anchor, pointer, 'feature')
		if (!feature) return null
		this.reset()
		return feature
	}

	onMove(event: MapMouseEvent): void {
		const anchor = this.coordinates[0]
		if (!anchor) return
		const pointer: Position = [event.lngLat.lng, event.lngLat.lat]
		this.pointer = pointer
		this.currentFeature = this.createFeature(anchor, pointer, 'feature-temp') ?? undefined
	}

	onKeyDown(event: KeyboardEvent): EditorFeature | null {
		if (event.key === 'Escape' || event.key === 'Backspace') {
			this.reset()
			return null
		}
		if (event.key !== 'Enter') return null

		const anchor = this.coordinates[0]
		if (anchor && this.pointer) {
			const finalized = this.createFeature(anchor, this.pointer, 'feature')
			if (!finalized) return null
			this.reset()
			return finalized
		}

		if (!this.currentFeature) return null
		const feature: EditorFeature = {
			...this.currentFeature,
			properties: {
				...this.currentFeature.properties,
				meta: 'feature',
			},
		}
		this.reset()
		return feature
	}

	private createFeature(
		anchor: Position,
		pointer: Position,
		meta: 'feature' | 'feature-temp',
	): EditorFeature | null {
		if (!this.map) return null
		const anchorPoint = this.map.project(anchor as [number, number])
		const pointerPoint = this.map.project(pointer as [number, number])
		const dx = pointerPoint.x - anchorPoint.x
		const dy = pointerPoint.y - anchorPoint.y
		const radius = Math.hypot(dx, dy)
		if (radius < MINIMUM_SIZE_PX) return null

		const featureId = this.currentFeature?.id ?? generateId()

		if (this.shape === 'circle' || this.shape === 'range-rings' || this.shape === 'spotlight') {
			const center = normalizeWgs84Position(anchor, 85)
			const edge = normalizeWgs84Position(pointer, 85)
			const rawMeters = distance(center, edge, { units: 'meters' })
			if (!Number.isFinite(rawMeters) || rawMeters <= 0) return null
			const radiusMeters = Math.min(rawMeters, MAX_MARKUP_RADIUS_METERS - 1)

			if (this.shape === 'circle') {
				const distanceLabel = formatGeodesicDistance(radiusMeters)
				this.livePreviewLabel = meta === 'feature-temp' ? distanceLabel : null
				return buildGeodesicCircleFeature({
					center,
					radiusMeters,
					id: featureId,
					properties: {
						meta,
						primitiveShape: 'circle',
						fillColor: '#1d4ed8',
						fillOpacity: 0.15,
						strokeColor: '#1d4ed8',
						strokeWidth: 2,
						...(meta === 'feature-temp' ? { label: distanceLabel } : {}),
					},
				}) as EditorFeature
			}

			if (this.shape === 'range-rings') {
				const radiiMeters = [radiusMeters / 3, (radiusMeters * 2) / 3, radiusMeters]
				const summaryLabel = formatRangeRingsSummary(radiiMeters)
				this.livePreviewLabel = meta === 'feature-temp' ? summaryLabel : null
				return buildRangeRingsFeature({
					center,
					radiiMeters,
					id: featureId,
					properties: {
						meta,
						primitiveShape: 'range-rings',
						label: summaryLabel,
					},
				}) as EditorFeature
			}

			const distanceLabel = formatGeodesicDistance(radiusMeters)
			this.livePreviewLabel = meta === 'feature-temp' ? distanceLabel : null
			return buildSpotlightMaskFeature({
				center,
				radiusMeters,
				id: featureId,
				properties: {
					meta,
					primitiveShape: 'spotlight',
					...(meta === 'feature-temp' ? { label: distanceLabel } : {}),
				},
			}) as EditorFeature
		}

		this.livePreviewLabel = null
		let ring: Position[]
		if (this.shape === 'rectangle' || this.shape === 'square') {
			let endX = pointerPoint.x
			let endY = pointerPoint.y
			if (this.shape === 'square') {
				const size = Math.max(Math.abs(dx), Math.abs(dy))
				endX = anchorPoint.x + Math.sign(dx || 1) * size
				endY = anchorPoint.y + Math.sign(dy || 1) * size
			}
			ring = closeRing([
				position(this.map.unproject([anchorPoint.x, anchorPoint.y])),
				position(this.map.unproject([endX, anchorPoint.y])),
				position(this.map.unproject([endX, endY])),
				position(this.map.unproject([anchorPoint.x, endY])),
			])
		} else {
			const direction = Math.atan2(dy, dx)
			const vertexCount = this.shape === 'triangle' ? 3 : 4
			ring = radialRing(this.map, anchorPoint, radius, vertexCount, direction)
		}

		return {
			type: 'Feature',
			id: featureId,
			geometry: { type: 'Polygon', coordinates: [ring] },
			properties: {
				meta,
				primitiveShape: this.shape,
				fillColor: '#1d4ed8',
				fillOpacity: 0.15,
				strokeColor: '#1d4ed8',
				strokeWidth: 2,
			},
		}
	}
}
