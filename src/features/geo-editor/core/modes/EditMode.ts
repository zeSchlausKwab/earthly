import { bearing, destination, distance, midpoint } from '@turf/turf'
import type { Geometry, Position } from 'geojson'
import type { Map as MapLibreMap } from 'maplibre-gl'
import {
	buildCurvedArrowFeature,
	buildDimensionBracketFeature,
	buildGeodesicCircleFeature,
	buildRangeRingsFeature,
	buildSpotlightMaskFeature,
	EARTHLY_MARKUP_PROPERTY,
	formatRangeRingsSummary,
	getEarthlyMarkup,
	MAX_MARKUP_RADIUS_METERS,
} from '../../utils/markupGeometry'
import type { EditorFeature } from '../types'
import { isFinitePosition } from '../utils/coordinates'
import { computeDimensionOffsetMeters } from './DrawDimensionMode'

interface Vertex {
	position: Position
	path: number[]
}

interface CoordinateSequence {
	coordinates: Position[]
	path: number[]
	isRing: boolean
}

function isWgs84Position(value: Position | undefined): value is [number, number] {
	return (
		isFinitePosition(value) &&
		value[0] >= -180 &&
		value[0] <= 180 &&
		value[1] >= -90 &&
		value[1] <= 90
	)
}

function normalizeWgs84Position(pos: Position, maxAbsLat = 90): [number, number] {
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

function preservedMarkupProperties(feature: EditorFeature): Record<string, unknown> {
	const props = { ...(feature.properties ?? {}) } as Record<string, unknown>
	delete props[EARTHLY_MARKUP_PROPERTY]
	return props
}

/** Detach coordinate arrays even when an in-memory geometry reuses the same ring or position. */
function cloneFeature(feature: EditorFeature): EditorFeature {
	const clone = structuredClone(feature)
	const geometry = clone.geometry
	const copyPosition = (position: Position): Position => [...position]
	const copyLine = (line: Position[]): Position[] => line.map(copyPosition)
	const copyPolygon = (polygon: Position[][]): Position[][] => polygon.map(copyLine)
	switch (geometry.type) {
		case 'Point':
			geometry.coordinates = copyPosition(geometry.coordinates)
			break
		case 'MultiPoint':
		case 'LineString':
			geometry.coordinates = copyLine(geometry.coordinates)
			break
		case 'MultiLineString':
		case 'Polygon':
			geometry.coordinates = copyPolygon(geometry.coordinates)
			break
		case 'MultiPolygon':
			geometry.coordinates = geometry.coordinates.map(copyPolygon)
			break
	}
	return clone
}

/** Enumerate editable sequences without erasing their geometry-specific path prefixes. */
function coordinateSequences(geometry: Geometry): CoordinateSequence[] {
	switch (geometry.type) {
		case 'MultiPoint':
		case 'LineString':
			return [{ coordinates: geometry.coordinates, path: [], isRing: false }]
		case 'MultiLineString':
		case 'Polygon':
			return geometry.coordinates.map((coordinates, index) => ({
				coordinates,
				path: [index],
				isRing: geometry.type === 'Polygon',
			}))
		case 'MultiPolygon':
			return geometry.coordinates.flatMap((polygon, polygonIndex) =>
				polygon.map((coordinates, ringIndex) => ({
					coordinates,
					path: [polygonIndex, ringIndex],
					isRing: true,
				})),
			)
		default:
			return []
	}
}

function isClosedRing(coordinates: Position[]): boolean {
	const first = coordinates[0]
	const last = coordinates.at(-1)
	return (
		coordinates.length >= 4 &&
		isFinitePosition(first) &&
		isFinitePosition(last) &&
		first.length === last.length &&
		first.every((value, index) => value === last[index])
	)
}

/** Reject stale, truncated and fractional paths before an array write can create holes. */
function resolveVertex(
	geometry: Geometry,
	path: number[],
): { coordinates: Position[]; index: number; isRing: boolean } | undefined {
	if (!path.every((index) => Number.isInteger(index) && index >= 0)) return undefined
	const [first, second, third] = path
	let coordinates: Position[] | undefined
	let index: number | undefined
	let isRing = false
	switch (geometry.type) {
		case 'MultiPoint':
		case 'LineString':
			if (path.length !== 1) return undefined
			coordinates = geometry.coordinates
			index = first
			break
		case 'MultiLineString':
		case 'Polygon':
			if (path.length !== 2 || first === undefined) return undefined
			coordinates = geometry.coordinates[first]
			index = second
			isRing = geometry.type === 'Polygon'
			break
		case 'MultiPolygon':
			if (path.length !== 3 || first === undefined || second === undefined) return undefined
			coordinates = geometry.coordinates[first]?.[second]
			index = third
			isRing = true
			break
		default:
			return undefined
	}
	if (!coordinates || index === undefined || !isFinitePosition(coordinates[index])) return undefined
	return { coordinates, index, isRing }
}

export interface EditState {
	feature?: EditorFeature
	draggingVertex?: {
		featureId: string
		coordinatePath: number[]
		startPosition: Position
	}
	draggingFeature?: {
		featureId: string
		startLngLat: Position
		startGeometry: Geometry
	}
	hoveredVertex?: {
		featureId: string
		coordinatePath: number[]
	}
	selectedVertex?: {
		featureId: string
		coordinatePath: number[]
	}
}

export class EditMode {
	private state: EditState = {}
	private radialHandleBearings = new Map<string, number>()

	onAdd(_map: MapLibreMap): void {}

	onRemove(): void {
		this.reset()
	}

	reset(): void {
		this.state = {}
		this.radialHandleBearings.clear()
	}

	getState(): EditState {
		return this.state
	}

	setDraggingVertex(featureId: string, coordinatePath: number[], position: Position): void {
		this.state.draggingVertex = {
			featureId,
			coordinatePath,
			startPosition: position,
		}
	}

	setDraggingFeature(featureId: string, startLngLat: Position, startGeometry: Geometry): void {
		this.state.draggingFeature = {
			featureId,
			startLngLat,
			startGeometry,
		}
	}

	setHoveredVertex(featureId: string, coordinatePath: number[]): void {
		this.state.hoveredVertex = {
			featureId,
			coordinatePath,
		}
	}

	clearDragging(): void {
		this.state.draggingVertex = undefined
		this.state.draggingFeature = undefined
	}

	clearHovered(): void {
		this.state.hoveredVertex = undefined
	}

	setSelectedVertex(featureId: string, coordinatePath: number[]): void {
		this.state.selectedVertex = {
			featureId,
			coordinatePath,
		}
	}

	clearSelectedVertex(): void {
		this.state.selectedVertex = undefined
	}

	getSelectedVertex(): EditState['selectedVertex'] {
		return this.state.selectedVertex
	}

	isDragging(): boolean {
		return !!(this.state.draggingVertex || this.state.draggingFeature)
	}

	private getParametricMarkup(feature: EditorFeature) {
		const markup = getEarthlyMarkup(feature)
		if (!markup) return null
		switch (markup.kind) {
			case 'curved-arrow':
				return feature.geometry.type === 'LineString' &&
					isWgs84Position(markup.start) &&
					isWgs84Position(markup.control) &&
					isWgs84Position(markup.end)
					? markup
					: null
			case 'geodesic-circle':
				return feature.geometry.type === 'Polygon' &&
					isWgs84Position(markup.center) &&
					typeof markup.radiusMeters === 'number' &&
					Number.isFinite(markup.radiusMeters) &&
					markup.radiusMeters > 0 &&
					markup.radiusMeters < MAX_MARKUP_RADIUS_METERS
					? markup
					: null
			case 'dimension':
				return feature.geometry.type === 'LineString' &&
					isWgs84Position(markup.start) &&
					isWgs84Position(markup.end)
					? markup
					: null
			case 'range-rings':
				return feature.geometry.type === 'MultiLineString' &&
					isWgs84Position(markup.center) &&
					Array.isArray(markup.radiiMeters) &&
					markup.radiiMeters.length > 0 &&
					markup.radiiMeters.every(
						(radius) =>
							typeof radius === 'number' &&
							Number.isFinite(radius) &&
							radius > 0 &&
							radius < MAX_MARKUP_RADIUS_METERS,
					)
					? markup
					: null
			case 'spotlight':
				return feature.geometry.type === 'Polygon' &&
					isWgs84Position(markup.center) &&
					typeof markup.radiusMeters === 'number' &&
					Number.isFinite(markup.radiusMeters) &&
					markup.radiusMeters > 0 &&
					markup.radiusMeters < MAX_MARKUP_RADIUS_METERS
					? markup
					: null
			default:
				return null
		}
	}

	private radialHandlePosition(
		featureId: string,
		center: [number, number],
		radiusMeters: number,
	): Position {
		const bearingDeg = this.radialHandleBearings.get(featureId) ?? 90
		const edge = destination(center, radiusMeters, bearingDeg, { units: 'meters' }).geometry
			.coordinates
		return [edge[0] ?? center[0], edge[1] ?? center[1]]
	}

	// Polygon closing coordinates share a handle with the first vertex only when closed.
	extractVerticesWithPaths(feature: EditorFeature): Vertex[] {
		const markup = this.getParametricMarkup(feature)
		if (markup) {
			switch (markup.kind) {
				case 'curved-arrow':
					return [
						{ position: [...markup.start], path: [0] },
						{ position: [...markup.control], path: [1] },
						{ position: [...markup.end], path: [2] },
					]
				case 'geodesic-circle':
					return [
						{ position: [...markup.center], path: [0] },
						{
							position: this.radialHandlePosition(
								feature.id,
								markup.center as [number, number],
								markup.radiusMeters,
							),
							path: [1],
						},
					]
				case 'dimension': {
					const coords = feature.geometry.type === 'LineString' ? feature.geometry.coordinates : []
					const mid =
						coords.length >= 4 && isFinitePosition(coords[1]) && isFinitePosition(coords[2])
							? midpoint(coords[1], coords[2]).geometry.coordinates
							: midpoint(markup.start, markup.end).geometry.coordinates
					const startLng = markup.start[0] ?? 0
					const startLat = markup.start[1] ?? 0
					return [
						{ position: [...markup.start], path: [0] },
						{ position: [...markup.end], path: [1] },
						{ position: [mid[0] ?? startLng, mid[1] ?? startLat], path: [2] },
					]
				}
				case 'range-rings': {
					const maxRadius = Math.max(...markup.radiiMeters)
					return [
						{ position: [...markup.center], path: [0] },
						{
							position: this.radialHandlePosition(
								feature.id,
								markup.center as [number, number],
								maxRadius,
							),
							path: [1],
						},
					]
				}
				case 'spotlight':
					return [
						{ position: [...(markup.center as [number, number])], path: [0] },
						{
							position: this.radialHandlePosition(
								feature.id,
								markup.center as [number, number],
								markup.radiusMeters as number,
							),
							path: [1],
						},
					]
			}
		}

		const { geometry } = feature
		if (geometry.type === 'Point') {
			return isFinitePosition(geometry.coordinates)
				? [{ position: geometry.coordinates, path: [] }]
				: []
		}

		const vertices: Vertex[] = []
		for (const { coordinates, path, isRing } of coordinateSequences(geometry)) {
			const closed = isRing && isClosedRing(coordinates)
			coordinates.forEach((position, index) => {
				if (isFinitePosition(position) && (!closed || index < coordinates.length - 1)) {
					vertices.push({ position, path: [...path, index] })
				}
			})
		}
		return vertices
	}

	extractMidpoints(feature: EditorFeature): Vertex[] {
		if (this.getParametricMarkup(feature)) return []
		if (feature.geometry.type === 'MultiPoint') return []

		const midpoints: Vertex[] = []
		for (const { coordinates, path } of coordinateSequences(feature.geometry)) {
			for (let index = 1; index < coordinates.length; index++) {
				const before = coordinates[index - 1]
				const after = coordinates[index]
				if (!isFinitePosition(before) || !isFinitePosition(after)) continue
				midpoints.push({
					position: [before[0] / 2 + after[0] / 2, before[1] / 2 + after[1] / 2],
					path: [...path, index - 1, index],
				})
			}
		}
		return midpoints
	}

	updateVertexPosition(
		feature: EditorFeature,
		path: number[],
		newPosition: Position,
	): EditorFeature {
		if (!isFinitePosition(newPosition)) return feature
		const markup = this.getParametricMarkup(feature)
		if (markup) {
			const handleIndex = path[0]
			if (path.length !== 1 || handleIndex === undefined || !Number.isInteger(handleIndex)) {
				return feature
			}
			const props = preservedMarkupProperties(feature)

			switch (markup.kind) {
				case 'curved-arrow': {
					if (handleIndex < 0 || handleIndex > 2) return feature
					const nextPos = normalizeWgs84Position(newPosition, 90)
					const start = handleIndex === 0 ? nextPos : markup.start
					const control = handleIndex === 1 ? nextPos : markup.control
					const end = handleIndex === 2 ? nextPos : markup.end
					return buildCurvedArrowFeature({
						start,
						end,
						control,
						segments: markup.segments,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'geodesic-circle': {
					if (handleIndex !== 0 && handleIndex !== 1) return feature
					const nextPos = normalizeWgs84Position(newPosition, 85)
					delete props.radiusMeters
					if (handleIndex === 0) {
						return buildGeodesicCircleFeature({
							center: nextPos,
							radiusMeters: markup.radiusMeters,
							steps: markup.steps,
							id: feature.id,
							properties: props,
						}) as EditorFeature
					}
					const nextRadius = distance(markup.center, nextPos, { units: 'meters' })
					if (
						!Number.isFinite(nextRadius) ||
						nextRadius <= 0 ||
						nextRadius >= MAX_MARKUP_RADIUS_METERS
					) {
						return feature
					}
					this.radialHandleBearings.set(feature.id, bearing(markup.center, nextPos))
					return buildGeodesicCircleFeature({
						center: markup.center,
						radiusMeters: nextRadius,
						steps: markup.steps,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'dimension': {
					if (handleIndex < 0 || handleIndex > 2) return feature
					const nextPos = normalizeWgs84Position(newPosition, 90)
					const start = handleIndex === 0 ? nextPos : markup.start
					const end = handleIndex === 1 ? nextPos : markup.end
					const offsetMeters =
						handleIndex === 2
							? computeDimensionOffsetMeters(start, end, nextPos)
							: (markup.offsetMeters ?? 0)
					delete props.distanceMeters
					if (!markup.customLabel) delete props.label
					return buildDimensionBracketFeature({
						start,
						end,
						offsetMeters,
						unit: markup.unit,
						customLabel: markup.customLabel,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'range-rings': {
					if (handleIndex !== 0 && handleIndex !== 1) return feature
					const nextPos = normalizeWgs84Position(newPosition, 85)
					if (handleIndex === 0) {
						return buildRangeRingsFeature({
							center: nextPos,
							radiiMeters: markup.radiiMeters,
							unit: markup.unit,
							steps: markup.steps,
							id: feature.id,
							properties: props,
						}) as EditorFeature
					}
					const oldMax = Math.max(...markup.radiiMeters)
					const nextMax = distance(markup.center, nextPos, { units: 'meters' })
					if (
						!Number.isFinite(nextMax) ||
						nextMax <= 0 ||
						nextMax >= MAX_MARKUP_RADIUS_METERS ||
						oldMax <= 0
					) {
						return feature
					}
					const scale = nextMax / oldMax
					const nextRadii = markup.radiiMeters.map((radius) => radius * scale)
					if (props.label === formatRangeRingsSummary(markup.radiiMeters, markup.unit)) {
						props.label = formatRangeRingsSummary(nextRadii, markup.unit)
					}
					this.radialHandleBearings.set(feature.id, bearing(markup.center, nextPos))
					return buildRangeRingsFeature({
						center: markup.center,
						radiiMeters: nextRadii,
						unit: markup.unit,
						steps: markup.steps,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'spotlight': {
					if (handleIndex !== 0 && handleIndex !== 1) return feature
					const nextPos = normalizeWgs84Position(newPosition, 85)
					const center = markup.center as [number, number]
					const currentRadius = markup.radiusMeters as number
					if (handleIndex === 0) {
						return buildSpotlightMaskFeature({
							center: nextPos,
							radiusMeters: currentRadius,
							steps: markup.steps,
							dimOpacity: markup.dimOpacity,
							id: feature.id,
							properties: props,
						}) as EditorFeature
					}
					const nextRadius = distance(center, nextPos, { units: 'meters' })
					if (
						!Number.isFinite(nextRadius) ||
						nextRadius <= 0 ||
						nextRadius >= MAX_MARKUP_RADIUS_METERS
					) {
						return feature
					}
					this.radialHandleBearings.set(feature.id, bearing(center, nextPos))
					return buildSpotlightMaskFeature({
						center,
						radiusMeters: nextRadius,
						steps: markup.steps,
						dimOpacity: markup.dimOpacity,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
			}
		}

		const updatedFeature = cloneFeature(feature)
		const { geometry } = updatedFeature
		if (geometry.type === 'Point') {
			if (path.length !== 0 || !isFinitePosition(geometry.coordinates)) return feature
			geometry.coordinates = [...newPosition]
			return updatedFeature
		}

		const vertex = resolveVertex(geometry, path)
		if (!vertex) return feature
		const { coordinates, index, isRing } = vertex
		const closed = isRing && isClosedRing(coordinates)
		coordinates[index] = [...newPosition]
		if (closed && (index === 0 || index === coordinates.length - 1)) {
			coordinates[0] = [...newPosition]
			coordinates[coordinates.length - 1] = [...newPosition]
		}
		return updatedFeature
	}

	// Midpoint paths end in two adjacent, existing vertex indices.
	insertVertex(feature: EditorFeature, path: number[], position: Position): EditorFeature {
		if (!isFinitePosition(position) || feature.geometry.type === 'MultiPoint') return feature
		if (this.getParametricMarkup(feature)) return feature
		const updatedFeature = cloneFeature(feature)
		const vertex = resolveVertex(updatedFeature.geometry, path.slice(0, -1))
		const afterIndex = path.at(-1)
		if (
			!vertex ||
			afterIndex !== vertex.index + 1 ||
			!isFinitePosition(vertex.coordinates[afterIndex])
		) {
			return feature
		}
		vertex.coordinates.splice(afterIndex, 0, [...position])
		return updatedFeature
	}

	// null means the removal would leave too few vertices; invalid paths are no-ops.
	removeVertex(feature: EditorFeature, path: number[]): EditorFeature | null {
		const markup = this.getParametricMarkup(feature)
		if (markup) {
			const handleIndex = path[0]
			if (path.length !== 1 || handleIndex === undefined || !Number.isInteger(handleIndex)) {
				return feature
			}
			const maxHandle = markup.kind === 'curved-arrow' || markup.kind === 'dimension' ? 2 : 1
			return handleIndex >= 0 && handleIndex <= maxHandle ? null : feature
		}
		if (feature.geometry.type === 'Point') {
			return path.length === 0 && isFinitePosition(feature.geometry.coordinates) ? null : feature
		}
		const updatedFeature = cloneFeature(feature)
		const vertex = resolveVertex(updatedFeature.geometry, path)
		if (!vertex) return feature
		const { coordinates, index, isRing } = vertex
		if (!coordinates.every(isFinitePosition)) return feature
		if (isRing) {
			if (!isClosedRing(coordinates)) return feature
			if (coordinates.length <= 4) return null
			// A path to the duplicate closing coordinate refers to the first vertex.
			coordinates.splice(index === coordinates.length - 1 ? 0 : index, 1)
			const first = coordinates[0]
			if (!isFinitePosition(first)) return feature
			coordinates[coordinates.length - 1] = [...first]
		} else {
			const minimum = feature.geometry.type === 'MultiPoint' ? 1 : 2
			if (coordinates.length <= minimum) return null
			coordinates.splice(index, 1)
		}
		return updatedFeature
	}

	translateFeature(
		feature: EditorFeature,
		fromLngLat: Position,
		toLngLat: Position,
	): EditorFeature {
		if (!isFinitePosition(fromLngLat) || !isFinitePosition(toLngLat)) return feature
		const deltaLng = toLngLat[0] - fromLngLat[0]
		const deltaLat = toLngLat[1] - fromLngLat[1]
		if (!Number.isFinite(deltaLng) || !Number.isFinite(deltaLat)) return feature

		const markup = this.getParametricMarkup(feature)
		if (markup) {
			const shift = (pos: Position, maxAbsLat = 90): [number, number] | null => {
				const lng = (pos[0] ?? 0) + deltaLng
				const lat = (pos[1] ?? 0) + deltaLat
				if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null
				return normalizeWgs84Position([lng, lat], maxAbsLat)
			}
			const props = preservedMarkupProperties(feature)
			switch (markup.kind) {
				case 'curved-arrow': {
					const start = shift(markup.start)
					const control = shift(markup.control)
					const end = shift(markup.end)
					if (!start || !control || !end) return feature
					return buildCurvedArrowFeature({
						start,
						end,
						control,
						segments: markup.segments,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'geodesic-circle': {
					const center = shift(markup.center, 85)
					if (!center) return feature
					delete props.radiusMeters
					return buildGeodesicCircleFeature({
						center,
						radiusMeters: markup.radiusMeters,
						steps: markup.steps,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'dimension': {
					const start = shift(markup.start)
					const end = shift(markup.end)
					if (!start || !end) return feature
					delete props.distanceMeters
					if (!markup.customLabel) delete props.label
					return buildDimensionBracketFeature({
						start,
						end,
						offsetMeters: markup.offsetMeters,
						unit: markup.unit,
						customLabel: markup.customLabel,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'range-rings': {
					const center = shift(markup.center, 85)
					if (!center) return feature
					return buildRangeRingsFeature({
						center,
						radiiMeters: markup.radiiMeters,
						unit: markup.unit,
						steps: markup.steps,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
				case 'spotlight': {
					const center = shift(markup.center as [number, number], 85)
					if (!center) return feature
					return buildSpotlightMaskFeature({
						center,
						radiusMeters: markup.radiusMeters as number,
						steps: markup.steps,
						dimOpacity: markup.dimOpacity,
						id: feature.id,
						properties: props,
					}) as EditorFeature
				}
			}
		}

		const updatedFeature = cloneFeature(feature)
		const { geometry } = updatedFeature
		const coordinates =
			geometry.type === 'Point'
				? [geometry.coordinates]
				: coordinateSequences(geometry).flatMap((sequence) => sequence.coordinates)
		if (coordinates.length === 0) return feature
		for (const position of coordinates) {
			if (!isFinitePosition(position)) return feature
			const lng = position[0] + deltaLng
			const lat = position[1] + deltaLat
			if (!Number.isFinite(lng) || !Number.isFinite(lat)) return feature
			// Preserve altitude and any further coordinate dimensions.
			position[0] = lng
			position[1] = lat
		}
		return updatedFeature
	}
}
