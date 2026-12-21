import type { Geometry, Position } from 'geojson'
import type { GeoCatalogKind } from './types'

export const MIN_POINTS_PER_RING = 50
export const MAX_POINTS_PER_RING = 20_000
export const MIN_COORDINATE_PRECISION = 3
export const MAX_COORDINATE_PRECISION = 7

/**
 * Automatic safety caps keep huge Overture admin polygons (e.g. Balochistan,
 * archipelago countries, or multi-province batches) fast over ContextVM and
 * comfortably below Earthly's 1 MiB inline dataset publish limit while leaving
 * small geometries untouched.
 */
export const AUTO_ADMIN_MAX_POINTS_PER_RING = 2_000
export const AUTO_DEFAULT_MAX_POINTS_PER_RING = 4_000
export const AUTO_DEFAULT_COORDINATE_PRECISION = 5
export const AUTO_MAX_RESPONSE_GEOMETRY_BYTES = 600 * 1024
export const HARD_MAX_RESPONSE_GEOMETRY_BYTES = 800 * 1024

export interface SimplifyGeometryOptions {
	maxPointsPerRing?: number | null
	coordinatePrecision?: number | null
}

export interface GeometryLimitItem {
	kind: GeoCatalogKind
	geometry?: Geometry
}

function roundCoordinate(value: number, precision: number): number {
	const factor = 10 ** precision
	const rounded = Math.round(value * factor) / factor
	return Object.is(rounded, -0) ? 0 : rounded
}

function roundPosition(position: Position, precision: number | null): Position {
	if (precision === null) return [...position]
	return position.map((coord) =>
		typeof coord === 'number' && Number.isFinite(coord)
			? roundCoordinate(coord, precision)
			: coord,
	)
}

function positionsEqual(left: Position, right: Position): boolean {
	if (left.length !== right.length) return false
	for (let index = 0; index < left.length; index += 1) {
		if (left[index] !== right[index]) return false
	}
	return true
}

function dedupeConsecutivePositions(points: readonly Position[]): Position[] {
	if (points.length <= 1) return points.map((point) => [...point])
	const deduped: Position[] = [[...points[0]!]]
	for (let index = 1; index < points.length; index += 1) {
		const point = points[index]!
		const previous = deduped[deduped.length - 1]!
		if (!positionsEqual(point, previous)) {
			deduped.push([...point])
		}
	}
	return deduped
}

function pointSegmentDistanceSq(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
): number {
	const dx = bx - ax
	const dy = by - ay
	if (dx === 0 && dy === 0) {
		const ex = px - ax
		const ey = py - ay
		return ex * ex + ey * ey
	}
	let t = ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)
	if (t < 0) t = 0
	else if (t > 1) t = 1
	const projX = ax + t * dx
	const projY = ay + t * dy
	const ex = px - projX
	const ey = py - projY
	return ex * ex + ey * ey
}

function rdpSimplifyOpen(points: readonly Position[], tolerance: number): Position[] {
	const length = points.length
	if (length <= 2) return points.map((point) => [...point])
	const toleranceSq = tolerance * tolerance
	const keep = new Uint8Array(length)
	keep[0] = 1
	keep[length - 1] = 1

	const stack: number[] = [0, length - 1]
	while (stack.length > 0) {
		const end = stack.pop()!
		const start = stack.pop()!
		const a = points[start]!
		const b = points[end]!
		const ax = a[0] ?? 0
		const ay = a[1] ?? 0
		const bx = b[0] ?? 0
		const by = b[1] ?? 0

		let maxDistSq = -1
		let maxIndex = -1
		for (let index = start + 1; index < end; index += 1) {
			const point = points[index]!
			const distSq = pointSegmentDistanceSq(point[0] ?? 0, point[1] ?? 0, ax, ay, bx, by)
			if (distSq > maxDistSq) {
				maxDistSq = distSq
				maxIndex = index
			}
		}

		if (maxDistSq > toleranceSq && maxIndex !== -1) {
			keep[maxIndex] = 1
			if (maxIndex - start > 1) stack.push(start, maxIndex)
			if (end - maxIndex > 1) stack.push(maxIndex, end)
		}
	}

	const simplified: Position[] = []
	for (let index = 0; index < length; index += 1) {
		if (keep[index]) simplified.push([...points[index]!])
	}
	return simplified
}

function samplePathToTarget(
	points: readonly Position[],
	maxPoints: number,
	closed: boolean,
): Position[] {
	const minTarget = closed ? 4 : 2
	const target = Math.max(minTarget, maxPoints)
	if (points.length <= target) return points.map((point) => [...point])

	const maxIndex = points.length - 1
	const keepIndexes = new Set<number>([0, maxIndex])
	const interiorSlots = Math.max(0, target - 2)
	for (let slot = 1; slot <= interiorSlots; slot += 1) {
		keepIndexes.add(Math.round((slot * maxIndex) / (interiorSlots + 1)))
	}

	const sampled = [...keepIndexes]
		.sort((left, right) => left - right)
		.map((index) => [...points[index]!])

	if (closed && sampled.length > 0 && !positionsEqual(sampled[0]!, sampled[sampled.length - 1]!)) {
		sampled.push([...sampled[0]!])
	}
	return sampled
}

function pathSpan(points: readonly Position[]): number {
	let minX = Number.POSITIVE_INFINITY
	let maxX = Number.NEGATIVE_INFINITY
	let minY = Number.POSITIVE_INFINITY
	let maxY = Number.NEGATIVE_INFINITY
	for (const point of points) {
		const x = point[0] ?? 0
		const y = point[1] ?? 0
		if (x < minX) minX = x
		if (x > maxX) maxX = x
		if (y < minY) minY = y
		if (y > maxY) maxY = y
	}
	if (!Number.isFinite(minX)) return 0
	return Math.max(maxX - minX, maxY - minY)
}

function simplifyOpenPath(
	points: readonly Position[],
	maxPoints: number | null,
	precision: number | null,
): Position[] {
	const rounded = points.map((point) => roundPosition(point, precision))
	const cleaned =
		precision !== null || maxPoints !== null ? dedupeConsecutivePositions(rounded) : rounded
	if (cleaned.length < 2 && rounded.length >= 2) {
		return [rounded[0]!, rounded[rounded.length - 1]!]
	}
	if (maxPoints === null || cleaned.length <= maxPoints) return cleaned

	const target = Math.max(2, maxPoints)
	const span = pathSpan(cleaned)
	if (span === 0) return samplePathToTarget(cleaned, target, false)

	let lo = 0
	let hi = span
	let best: Position[] | null = null
	for (let iteration = 0; iteration < 16; iteration += 1) {
		const mid = (lo + hi) / 2
		const candidate = rdpSimplifyOpen(cleaned, mid)
		if (candidate.length <= target) {
			best = candidate
			hi = mid
			if (candidate.length >= target * 0.92) break
		} else {
			lo = mid
		}
	}

	if (best && best.length >= 2 && best.length <= target) {
		return best
	}
	return samplePathToTarget(cleaned, target, false)
}

function simplifyClosedRing(
	points: readonly Position[],
	maxPoints: number | null,
	precision: number | null,
	isHole: boolean,
): Position[] | null {
	const rounded = points.map((point) => roundPosition(point, precision))
	let working =
		precision !== null || maxPoints !== null ? dedupeConsecutivePositions(rounded) : rounded

	if (working.length > 0 && !positionsEqual(working[0]!, working[working.length - 1]!)) {
		working = [...working, [...working[0]!]]
	}

	if (working.length < 4) {
		if (isHole) return null
		if (rounded.length >= 4) {
			const fallback = rounded.slice(0, 4)
			if (!positionsEqual(fallback[0]!, fallback[fallback.length - 1]!)) {
				fallback[fallback.length - 1] = [...fallback[0]!]
			}
			return fallback
		}
		return working
	}

	if (maxPoints === null || working.length <= maxPoints) return working

	const target = Math.max(4, maxPoints)
	const openLength = working.length - 1
	const start = working[0]!
	const sx = start[0] ?? 0
	const sy = start[1] ?? 0
	let farIndex = 1
	let maxDistSq = -1
	for (let index = 1; index < openLength; index += 1) {
		const point = working[index]!
		const dx = (point[0] ?? 0) - sx
		const dy = (point[1] ?? 0) - sy
		const distSq = dx * dx + dy * dy
		if (distSq > maxDistSq) {
			maxDistSq = distSq
			farIndex = index
		}
	}

	const arc1 = working.slice(0, farIndex + 1)
	const arc2 = working.slice(farIndex)
	const span = pathSpan(working)
	if (span === 0) return samplePathToTarget(working, target, true)

	let lo = 0
	let hi = span
	let best: Position[] | null = null
	for (let iteration = 0; iteration < 16; iteration += 1) {
		const mid = (lo + hi) / 2
		const simplified1 = rdpSimplifyOpen(arc1, mid)
		const simplified2 = rdpSimplifyOpen(arc2, mid)
		const combinedLength = simplified1.length + simplified2.length - 1
		if (combinedLength <= target && combinedLength >= 4) {
			best = [...simplified1, ...simplified2.slice(1)]
			hi = mid
			if (combinedLength >= target * 0.92) break
		} else if (combinedLength < 4) {
			hi = mid
		} else {
			lo = mid
		}
	}

	if (best && best.length >= 4 && best.length <= target) {
		if (!positionsEqual(best[0]!, best[best.length - 1]!)) {
			best[best.length - 1] = [...best[0]!]
		}
		return best
	}
	return samplePathToTarget(working, target, true)
}

function simplifyPolygonRings(
	rings: readonly Position[][],
	maxPoints: number | null,
	precision: number | null,
): Position[][] {
	const simplified: Position[][] = []
	for (let ringIndex = 0; ringIndex < rings.length; ringIndex += 1) {
		const ring = rings[ringIndex]
		if (!ring) continue
		const nextRing = simplifyClosedRing(ring, maxPoints, precision, ringIndex > 0)
		if (nextRing) simplified.push(nextRing)
	}
	return simplified
}

export function simplifyCatalogGeometry(
	geometry: Geometry,
	options: SimplifyGeometryOptions,
): Geometry {
	const maxPoints = options.maxPointsPerRing ?? null
	const precision = options.coordinatePrecision ?? null
	if (maxPoints === null && precision === null) {
		return structuredClone(geometry)
	}

	switch (geometry.type) {
		case 'Point':
			return {
				type: 'Point',
				coordinates: roundPosition(geometry.coordinates, precision),
			}
		case 'MultiPoint':
			return {
				type: 'MultiPoint',
				coordinates: geometry.coordinates.map((point) => roundPosition(point, precision)),
			}
		case 'LineString':
			return {
				type: 'LineString',
				coordinates: simplifyOpenPath(geometry.coordinates, maxPoints, precision),
			}
		case 'MultiLineString':
			return {
				type: 'MultiLineString',
				coordinates: geometry.coordinates.map((line) =>
					simplifyOpenPath(line, maxPoints, precision),
				),
			}
		case 'Polygon':
			return {
				type: 'Polygon',
				coordinates: simplifyPolygonRings(geometry.coordinates, maxPoints, precision),
			}
		case 'MultiPolygon':
			return {
				type: 'MultiPolygon',
				coordinates: geometry.coordinates.map((polygon) =>
					simplifyPolygonRings(polygon, maxPoints, precision),
				),
			}
		case 'GeometryCollection':
			return {
				type: 'GeometryCollection',
				geometries: geometry.geometries.map((child) => simplifyCatalogGeometry(child, options)),
			}
	}
}

export function maxRingOrPathPoints(geometry: Geometry): number {
	switch (geometry.type) {
		case 'Point':
			return 1
		case 'MultiPoint':
			return geometry.coordinates.length
		case 'LineString':
			return geometry.coordinates.length
		case 'MultiLineString':
			return geometry.coordinates.reduce((max, line) => Math.max(max, line.length), 0)
		case 'Polygon':
			return geometry.coordinates.reduce((max, ring) => Math.max(max, ring.length), 0)
		case 'MultiPolygon':
			return geometry.coordinates.reduce(
				(max, polygon) =>
					polygon.reduce((ringMax, ring) => Math.max(ringMax, ring.length), max),
				0,
			)
		case 'GeometryCollection':
			return geometry.geometries.reduce(
				(max, child) => Math.max(max, maxRingOrPathPoints(child)),
				0,
			)
	}
}

function geometryJsonBytes(geometry: Geometry | undefined): number {
	return geometry ? Buffer.byteLength(JSON.stringify(geometry), 'utf8') : 0
}

function totalGeometryBytes(geometries: ReadonlyArray<Geometry | undefined>): number {
	let total = 0
	for (const geometry of geometries) total += geometryJsonBytes(geometry)
	return total
}

function polygonBboxArea(rings: readonly Position[][]): number {
	const outer = rings[0]
	if (!outer || outer.length === 0) return 0
	let minX = Number.POSITIVE_INFINITY
	let maxX = Number.NEGATIVE_INFINITY
	let minY = Number.POSITIVE_INFINITY
	let maxY = Number.NEGATIVE_INFINITY
	for (const point of outer) {
		const x = point[0] ?? 0
		const y = point[1] ?? 0
		if (x < minX) minX = x
		if (x > maxX) maxX = x
		if (y < minY) minY = y
		if (y > maxY) maxY = y
	}
	if (!Number.isFinite(minX)) return 0
	return Math.max(0, maxX - minX) * Math.max(0, maxY - minY)
}

function fitMultiPolygonToByteBudget(
	geometry: Extract<Geometry, { type: 'MultiPolygon' }>,
	byteBudget: number,
	primaryMaxPoints: number,
	secondaryMaxPoints: number,
	precision: number,
): Geometry {
	const ranked = geometry.coordinates
		.map((polygon, index) => ({
			index,
			area: polygonBboxArea(polygon),
			rawPolygon: polygon,
		}))
		.sort((left, right) => right.area - left.area || left.index - right.index)

	if (ranked.length === 0) {
		return { type: 'MultiPolygon', coordinates: [] }
	}

	const simplifyCandidate = (
		rawPolygon: Position[][],
		rankIndex: number,
	): Position[][] =>
		simplifyPolygonRings(
			rawPolygon,
			rankIndex === 0 ? primaryMaxPoints : secondaryMaxPoints,
			precision,
		)

	if (ranked.length === 1) {
		const single = simplifyCandidate(ranked[0]!.rawPolygon, 0)
		if (Buffer.byteLength(JSON.stringify(single), 'utf8') + 48 <= byteBudget) {
			return { type: 'MultiPolygon', coordinates: [single] }
		}
		return {
			type: 'MultiPolygon',
			coordinates: [simplifyPolygonRings(ranked[0]!.rawPolygon, MIN_POINTS_PER_RING, MIN_COORDINATE_PRECISION)],
		}
	}

	const selected: Array<{ index: number; polygon: Position[][] }> = []
	let runningBytes = 48
	for (let rankIndex = 0; rankIndex < ranked.length; rankIndex += 1) {
		const item = ranked[rankIndex]!
		let polygon = simplifyCandidate(item.rawPolygon, rankIndex)
		let itemBytes = Buffer.byteLength(JSON.stringify(polygon), 'utf8') + 1
		if (rankIndex === 0 && runningBytes + itemBytes > byteBudget) {
			polygon = simplifyPolygonRings(item.rawPolygon, MIN_POINTS_PER_RING, MIN_COORDINATE_PRECISION)
			itemBytes = Buffer.byteLength(JSON.stringify(polygon), 'utf8') + 1
		}
		if (selected.length > 0 && runningBytes + itemBytes > byteBudget) {
			break
		}
		selected.push({ index: item.index, polygon })
		runningBytes += itemBytes
	}

	selected.sort((left, right) => left.index - right.index)
	return {
		type: 'MultiPolygon',
		coordinates: selected.map((item) => item.polygon),
	}
}

/**
 * Applies explicit caller simplification options (`maxPointsPerRing`,
 * `coordinatePrecision`) plus automatic safety caps for huge polygons and
 * multi-polygon/batch responses so payloads stay fast and within Earthly's
 * 1 MiB inline dataset limit.
 */
export function applyCatalogGeometryLimits(
	items: readonly GeometryLimitItem[],
	options: SimplifyGeometryOptions & {
		maxAutoResponseBytes?: number
		hardMaxResponseBytes?: number
	} = {},
): Array<Geometry | undefined> {
	const requestedMaxPoints = options.maxPointsPerRing ?? null
	const requestedPrecision = options.coordinatePrecision ?? null
	const autoBudgetBytes = options.maxAutoResponseBytes ?? AUTO_MAX_RESPONSE_GEOMETRY_BYTES
	const hardBudgetBytes = options.hardMaxResponseBytes ?? HARD_MAX_RESPONSE_GEOMETRY_BYTES

	// Pass 1: apply explicit caller options, plus automatic per-ring safety cap
	// for oversized geometries when the caller omitted maxPointsPerRing.
	let geometries = items.map((item) => {
		if (!item.geometry) return undefined
		const autoRingCap =
			item.kind === 'admin' ? AUTO_ADMIN_MAX_POINTS_PER_RING : AUTO_DEFAULT_MAX_POINTS_PER_RING
		const exceedsAutoRingCap =
			requestedMaxPoints === null && maxRingOrPathPoints(item.geometry) > autoRingCap

		if (requestedMaxPoints === null && requestedPrecision === null && !exceedsAutoRingCap) {
			return structuredClone(item.geometry)
		}

		const effectiveMaxPoints =
			requestedMaxPoints !== null
				? requestedMaxPoints
				: exceedsAutoRingCap
					? autoRingCap
					: null
		const effectivePrecision =
			requestedPrecision !== null
				? requestedPrecision
				: exceedsAutoRingCap
					? AUTO_DEFAULT_COORDINATE_PRECISION
					: null

		return simplifyCatalogGeometry(item.geometry, {
			maxPointsPerRing: effectiveMaxPoints,
			coordinatePrecision: effectivePrecision,
		})
	})

	// Pass 2: enforce total response geometry byte budget (handles archipelago
	// MultiPolygons with thousands of rings and large multi-feature batches).
	const budgetBytes = requestedMaxPoints !== null ? hardBudgetBytes : autoBudgetBytes
	if (totalGeometryBytes(geometries) <= budgetBytes) {
		return geometries
	}

	const reductionSteps: ReadonlyArray<{ maxPoints: number; precision: number }> = [
		{ maxPoints: 1_500, precision: 5 },
		{ maxPoints: 1_000, precision: 5 },
		{ maxPoints: 600, precision: 4 },
		{ maxPoints: 350, precision: 4 },
		{ maxPoints: 200, precision: 4 },
		{ maxPoints: 100, precision: 3 },
		{ maxPoints: 50, precision: 3 },
	]

	for (const step of reductionSteps) {
		const cap =
			requestedMaxPoints !== null ? Math.min(requestedMaxPoints, step.maxPoints) : step.maxPoints
		const precision =
			requestedPrecision !== null ? Math.min(requestedPrecision, step.precision) : step.precision
		geometries = items.map((item) =>
			item.geometry
				? simplifyCatalogGeometry(item.geometry, {
						maxPointsPerRing: cap,
						coordinatePrecision: precision,
					})
				: undefined,
		)
		if (totalGeometryBytes(geometries) <= budgetBytes) {
			return geometries
		}
	}

	// Pass 3: if a MultiPolygon with hundreds/thousands of tiny islands still
	// exceeds the byte budget, re-simplify from the original geometry so the
	// main landmass stays detailed while keeping the largest islands that fit
	// safely within the per-item byte budget.
	const geometryCount = geometries.filter(Boolean).length
	const perItemBudget = Math.max(4_096, Math.floor(budgetBytes / Math.max(1, geometryCount)))
	const primaryCap = requestedMaxPoints !== null ? Math.min(requestedMaxPoints, 1_000) : 1_000
	const secondaryCap = requestedMaxPoints !== null ? Math.min(requestedMaxPoints, 200) : 200
	const multiPolygonPrecision =
		requestedPrecision !== null ? Math.min(requestedPrecision, 4) : 4
	geometries = geometries.map((geometry, index) => {
		const original = items[index]?.geometry
		if (!geometry || !original || original.type !== 'MultiPolygon') return geometry
		if (geometryJsonBytes(geometry) <= perItemBudget) return geometry
		return fitMultiPolygonToByteBudget(
			original,
			perItemBudget,
			primaryCap,
			secondaryCap,
			multiPolygonPrecision,
		)
	})

	return geometries
}
