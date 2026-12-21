/**
 * Pure TypeScript geodesic & parametric geometry builders for Phase 1
 * Cartographic Markup tools.
 *
 * Design invariants:
 * - ZERO DOM or MapLibre runtime dependencies (safe in web, Node/Bun, headless
 *   Stage scripts, and WebMCP workers).
 * - Every builder emits valid RFC 7946 GeoJSON with flat MapLibre-compatible
 *   style properties plus a namespaced `properties['earthly:markup']` recipe so
 *   any external Nostr kind-37515 client still renders the baked geometry.
 */

import { bearing, circle, destination, distance, midpoint } from '@turf/turf'
import type { Feature, LineString, MultiLineString, Point, Polygon, Position } from 'geojson'
import {
	EARTHLY_MARKUP_PROPERTY,
	type CurvedArrowMarkup,
	type DimensionMarkup,
	type EarthlyMarkup,
	type GeodesicCircleMarkup,
	type MarkupDistanceUnit,
	type RangeRingsMarkup,
	type SpotlightMarkup,
} from '../core/types'

export { EARTHLY_MARKUP_PROPERTY }
export type {
	CurvedArrowMarkup,
	DimensionMarkup,
	EarthlyMarkup,
	GeodesicCircleMarkup,
	MarkupDistanceUnit,
	RangeRingsMarkup,
	SpotlightMarkup,
}

export const DEFAULT_CURVE_BEND_RATIO = 0.22
export const DEFAULT_CURVE_SEGMENTS = 36
export const DEFAULT_CIRCLE_STEPS = 64
export const DEFAULT_SPOTLIGHT_DIM_OPACITY = 0.42
/** Earth's equatorial circumference in meters (matches `api/primitives.ts`). */
export const MAX_MARKUP_RADIUS_METERS = 40_075_000

const METERS_PER_MILE = 1609.344
const METERS_PER_YARD = 0.9144
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

/**
 * Valid RFC 7946 counter-clockwise world outer ring bounded to Web Mercator
 * latitudes `[-85, 85]` and longitudes `[-179.9, 179.9]`.
 */
export const WORLD_SPOTLIGHT_OUTER_RING: readonly (readonly [number, number])[] = Object.freeze([
	Object.freeze([-179.9, -85] as const),
	Object.freeze([179.9, -85] as const),
	Object.freeze([179.9, 85] as const),
	Object.freeze([-179.9, 85] as const),
	Object.freeze([-179.9, -85] as const),
])

// ============================================================================
// Validation & Geometry Primitives
// ============================================================================

function assertPosition(pos: Position, label: string): [number, number] {
	if (
		!Array.isArray(pos) ||
		pos.length < 2 ||
		typeof pos[0] !== 'number' ||
		typeof pos[1] !== 'number' ||
		!Number.isFinite(pos[0]) ||
		!Number.isFinite(pos[1]) ||
		pos[0] < -180 ||
		pos[0] > 180 ||
		pos[1] < -90 ||
		pos[1] > 90
	) {
		throw new RangeError(`${label} must be a finite [lng, lat] position within WGS-84 bounds.`)
	}
	return [pos[0], pos[1]]
}

function assertPositiveRadius(radiusMeters: number, label: string): number {
	if (typeof radiusMeters !== 'number' || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
		throw new RangeError(`${label} must be a finite positive number (got ${String(radiusMeters)}).`)
	}
	if (radiusMeters >= MAX_MARKUP_RADIUS_METERS) {
		throw new RangeError(
			`${label} (${radiusMeters} m) exceeds maximum cap (${MAX_MARKUP_RADIUS_METERS} m).`,
		)
	}
	return radiusMeters
}

function normalizeSteps(steps: number | undefined, fallback: number, min = 4, max = 512): number {
	if (steps === undefined) return fallback
	if (typeof steps !== 'number' || !Number.isFinite(steps)) return fallback
	return Math.max(min, Math.min(max, Math.round(steps)))
}

function normalizeLongitude(lng: number): number {
	const wrapped = ((((lng + 180) % 360) + 360) % 360) - 180
	return wrapped === -180 && lng > 0 ? 180 : wrapped
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value))
}

function definedEntries(record?: Record<string, unknown>): Record<string, unknown> {
	if (!record) return {}
	const out: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(record)) {
		if (value !== undefined) out[key] = value
	}
	return out
}

function samePosition(a: Position, b: Position): boolean {
	return a[0] === b[0] && a[1] === b[1]
}

function clonePosition(pos: readonly number[]): [number, number] {
	return [pos[0] ?? 0, pos[1] ?? 0]
}

/** Signed planar shoelace area in `(lng, lat)`: `> 0` is CCW, `< 0` is CW. */
function ringSignedArea(ring: Position[]): number {
	let sum = 0
	for (let i = 0; i < ring.length - 1; i += 1) {
		const a = ring[i]
		const b = ring[i + 1]
		if (!a || !b) continue
		sum += (a[0] ?? 0) * (b[1] ?? 0) - (b[0] ?? 0) * (a[1] ?? 0)
	}
	return sum / 2
}

function ensureRingClosed(ring: Position[]): Position[] {
	const copy = ring.map(clonePosition)
	const first = copy[0]
	const last = copy.at(-1)
	if (first && last && !samePosition(first, last)) {
		copy.push([first[0], first[1]])
	}
	return copy
}

function ensureRingWinding(ring: Position[], direction: 'ccw' | 'cw'): Position[] {
	const closed = ensureRingClosed(ring)
	const area = ringSignedArea(closed)
	if (direction === 'ccw' && area < 0) return closed.reverse()
	if (direction === 'cw' && area > 0) return closed.reverse()
	return closed
}

function toUnitVector(pos: readonly [number, number]): [number, number, number] {
	const lngRad = pos[0] * DEG_TO_RAD
	const latRad = pos[1] * DEG_TO_RAD
	const cosLat = Math.cos(latRad)
	return [cosLat * Math.cos(lngRad), cosLat * Math.sin(lngRad), Math.sin(latRad)]
}

function fromUnitVector(vec: readonly [number, number, number]): [number, number] {
	const len = Math.hypot(vec[0], vec[1], vec[2])
	if (len === 0) return [0, 0]
	const x = vec[0] / len
	const y = vec[1] / len
	const z = clamp(vec[2] / len, -1, 1)
	return [Math.atan2(y, x) * RAD_TO_DEG, Math.asin(z) * RAD_TO_DEG]
}

function slerpPosition(
	a: readonly [number, number],
	b: readonly [number, number],
	t: number,
): [number, number] {
	if (t <= 0) return [a[0], a[1]]
	if (t >= 1) return [b[0], b[1]]
	const va = toUnitVector(a)
	const vb = toUnitVector(b)
	const dot = clamp(va[0] * vb[0] + va[1] * vb[1] + va[2] * vb[2], -1, 1)
	const omega = Math.acos(dot)
	if (omega < 1e-6) {
		return fromUnitVector([
			va[0] + (vb[0] - va[0]) * t,
			va[1] + (vb[1] - va[1]) * t,
			va[2] + (vb[2] - va[2]) * t,
		])
	}
	const sinOmega = Math.sin(omega)
	const w0 = Math.sin((1 - t) * omega) / sinOmega
	const w1 = Math.sin(t * omega) / sinOmega
	return fromUnitVector([va[0] * w0 + vb[0] * w1, va[1] * w0 + vb[1] * w1, va[2] * w0 + vb[2] * w1])
}

function trimDecimal(value: number, maxDecimals: number): string {
	return value.toFixed(maxDecimals).replace(/\.?0+$/u, '')
}

function formatScaledUnit(value: number, suffix: string): string {
	if (value === 0) return `0 ${suffix}`
	if (value < 1) return `${trimDecimal(value, 2)} ${suffix}`
	if (value < 100) return `${trimDecimal(value, 1)} ${suffix}`
	return `${Math.round(value)} ${suffix}`
}

function normalizeRadii(radiiMeters: number[]): number[] {
	if (!Array.isArray(radiiMeters) || radiiMeters.length === 0) {
		throw new RangeError('radiiMeters must be a non-empty array of positive numbers.')
	}
	const seen = new Set<number>()
	const valid: number[] = []
	for (let i = 0; i < radiiMeters.length; i += 1) {
		const r = assertPositiveRadius(radiiMeters[i] as number, `radiiMeters[${i}]`)
		if (!seen.has(r)) {
			seen.add(r)
			valid.push(r)
		}
	}
	valid.sort((a, b) => a - b)
	return valid
}

// ============================================================================
// Distance Formatting
// ============================================================================

/**
 * Format a geodesic distance in meters into a crisp, locale-independent label
 * suitable for dimension brackets, radius previews, and range rings.
 */
export function formatGeodesicDistance(meters: number, unit: MarkupDistanceUnit = 'auto'): string {
	const safeMeters = typeof meters === 'number' && Number.isFinite(meters) ? Math.max(0, meters) : 0

	switch (unit) {
		case 'm':
			return safeMeters < 10 ? `${trimDecimal(safeMeters, 1)} m` : `${Math.round(safeMeters)} m`
		case 'km':
			return formatScaledUnit(safeMeters / 1000, 'km')
		case 'mi':
			return formatScaledUnit(safeMeters / METERS_PER_MILE, 'mi')
		case 'yd': {
			const yards = safeMeters / METERS_PER_YARD
			return yards < 10 ? `${trimDecimal(yards, 1)} yd` : `${Math.round(yards)} yd`
		}
		case 'auto':
		default: {
			if (safeMeters < 10) return `${trimDecimal(safeMeters, 1)} m`
			const roundedMeters = Math.round(safeMeters)
			if (roundedMeters < 1000) return `${roundedMeters} m`
			return formatScaledUnit(safeMeters / 1000, 'km')
		}
	}
}

// ============================================================================
// Quadratic Curve Helpers
// ============================================================================

/**
 * Compute a default perpendicular quadratic Bézier control point off the
 * geodesic midpoint of `start → end`. Positive `bendRatio` bends left of the
 * travel direction (arching north on west→east vectors); negative bends right.
 */
export function computeDefaultCurveControl(
	start: Position,
	end: Position,
	bendRatio = DEFAULT_CURVE_BEND_RATIO,
): Position {
	const p0 = assertPosition(start, 'start')
	const p2 = assertPosition(end, 'end')
	const distMeters = distance(p0, p2, { units: 'meters' })
	if (distMeters <= 0) return [p0[0], p0[1]]

	const mid = midpoint(p0, p2).geometry.coordinates
	if (!Number.isFinite(bendRatio) || bendRatio === 0) {
		return [mid[0] ?? p0[0], mid[1] ?? p0[1]]
	}

	const chordBearing = bearing(p0, p2)
	const perpBearing = chordBearing + (bendRatio >= 0 ? -90 : 90)
	const offsetMeters = Math.min(distMeters * Math.abs(bendRatio), MAX_MARKUP_RADIUS_METERS / 4)
	const dest = destination(mid, offsetMeters, perpBearing, { units: 'meters' }).geometry.coordinates
	return [dest[0] ?? mid[0] ?? p0[0], dest[1] ?? mid[1] ?? p0[1]]
}

/**
 * Sample a smooth quadratic Bézier polyline from `start` through `control` to
 * `end` with `segments` subdivisions (`segments + 1` coordinates).
 *
 * When `options.geodesic` is true, evaluates spherical slerp de Casteljau
 * interpolation (true geodesic midpoints); otherwise evaluates antimeridian-safe
 * planar quadratic Bézier interpolation.
 */
export function sampleQuadraticCurve(
	start: Position,
	control: Position,
	end: Position,
	segments = DEFAULT_CURVE_SEGMENTS,
	options?: { geodesic?: boolean },
): Position[] {
	const p0 = assertPosition(start, 'start')
	const p1 = assertPosition(control, 'control')
	const p2 = assertPosition(end, 'end')
	const count = normalizeSteps(segments, DEFAULT_CURVE_SEGMENTS, 1, 256)

	if (options?.geodesic) {
		const points: Position[] = []
		for (let i = 0; i <= count; i += 1) {
			if (i === 0) {
				points.push([p0[0], p0[1]])
				continue
			}
			if (i === count) {
				points.push([p2[0], p2[1]])
				continue
			}
			const t = i / count
			const a = slerpPosition(p0, p1, t)
			const b = slerpPosition(p1, p2, t)
			points.push(slerpPosition(a, b, t))
		}
		return points
	}

	// Unwrap longitudes continuously so curves crossing the antimeridian (±180°)
	// interpolate across the shorter arc rather than snapping across the globe.
	const x0 = p0[0]
	let x1 = p1[0]
	if (x1 - x0 > 180) x1 -= 360
	else if (x1 - x0 < -180) x1 += 360
	let x2 = p2[0]
	if (x2 - x1 > 180) x2 -= 360
	else if (x2 - x1 < -180) x2 += 360

	const points: Position[] = []
	for (let i = 0; i <= count; i += 1) {
		if (i === 0) {
			points.push([p0[0], p0[1]])
			continue
		}
		if (i === count) {
			points.push([p2[0], p2[1]])
			continue
		}
		const t = i / count
		const u = 1 - t
		const lng = normalizeLongitude(u * u * x0 + 2 * u * t * x1 + t * t * x2)
		const lat = clamp(u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1], -90, 90)
		points.push([lng, lat])
	}
	return points
}

// ============================================================================
// Feature Builders
// ============================================================================

export interface BuildCurvedArrowOptions {
	start: Position
	end: Position
	control?: Position
	bendRatio?: number
	segments?: number
	geodesic?: boolean
	id?: string
	properties?: Record<string, unknown>
}

/**
 * Build a smooth curved tactical / movement arrow Feature<LineString> with
 * `arrowEnd: true`, crisp default styling, and `'earthly:markup'` recipe.
 */
export function buildCurvedArrowFeature(opts: BuildCurvedArrowOptions): Feature<LineString> {
	const start = assertPosition(opts.start, 'start')
	const end = assertPosition(opts.end, 'end')
	const control = opts.control
		? assertPosition(opts.control, 'control')
		: assertPosition(computeDefaultCurveControl(start, end, opts.bendRatio), 'control')
	const segments = normalizeSteps(opts.segments, DEFAULT_CURVE_SEGMENTS, 1, 256)
	const coordinates = sampleQuadraticCurve(start, control, end, segments, {
		geodesic: opts.geodesic,
	})

	const markup: CurvedArrowMarkup = {
		kind: 'curved-arrow',
		start: [start[0], start[1]],
		end: [end[0], end[1]],
		control: [control[0], control[1]],
		...(opts.segments !== undefined ? { segments } : {}),
	}

	const feature: Feature<LineString> = {
		type: 'Feature',
		...(opts.id !== undefined ? { id: opts.id } : {}),
		geometry: {
			type: 'LineString',
			coordinates,
		},
		properties: {
			strokeColor: '#dc2626',
			strokeWidth: 3,
			strokeOpacity: 1,
			lineDash: 'solid',
			arrowStart: false,
			arrowEnd: true,
			...definedEntries(opts.properties),
			[EARTHLY_MARKUP_PROPERTY]: markup,
		},
	}
	return feature
}

export interface BuildGeodesicCircleOptions {
	center: Position
	radiusMeters: number
	steps?: number
	autoLabel?: boolean
	unit?: MarkupDistanceUnit
	id?: string
	properties?: Record<string, unknown>
}

/**
 * Build a true geodesic Polygon circle via Turf with RFC 7946 counter-clockwise
 * outer ring, `radiusMeters`, and `'earthly:markup'` recipe. Auto-labels only
 * when `autoLabel: true` is requested.
 */
export function buildGeodesicCircleFeature(opts: BuildGeodesicCircleOptions): Feature<Polygon> {
	const center = assertPosition(opts.center, 'center')
	const radiusMeters = assertPositiveRadius(opts.radiusMeters, 'radiusMeters')
	const steps = normalizeSteps(opts.steps, DEFAULT_CIRCLE_STEPS)
	const raw = circle(center, radiusMeters, { units: 'meters', steps })
	const outerRing = ensureRingWinding(raw.geometry.coordinates[0] ?? [], 'ccw')

	const markup: GeodesicCircleMarkup = {
		kind: 'geodesic-circle',
		center: [center[0], center[1]],
		radiusMeters,
		...(opts.steps !== undefined ? { steps } : {}),
	}

	const overrides = definedEntries(opts.properties)
	const feature: Feature<Polygon> = {
		type: 'Feature',
		...(opts.id !== undefined ? { id: opts.id } : {}),
		geometry: {
			type: 'Polygon',
			coordinates: [outerRing],
		},
		properties: {
			radiusMeters,
			...(opts.autoLabel ? { label: formatGeodesicDistance(radiusMeters, opts.unit) } : {}),
			...overrides,
			[EARTHLY_MARKUP_PROPERTY]: markup,
		},
	}
	return feature
}

export interface BuildRangeRingsOptions {
	center: Position
	radiiMeters: number[]
	unit?: MarkupDistanceUnit
	steps?: number
	id?: string
	properties?: Record<string, unknown>
}

/**
 * Build concentric geodesic range rings as a single RFC 7946 MultiLineString
 * feature stamped with `'earthly:markup': { kind: 'range-rings', ... }`.
 */
export function buildRangeRingsFeature(opts: BuildRangeRingsOptions): Feature<MultiLineString> {
	const center = assertPosition(opts.center, 'center')
	const radiiMeters = normalizeRadii(opts.radiiMeters)
	const steps = normalizeSteps(opts.steps, DEFAULT_CIRCLE_STEPS)

	const coordinates: Position[][] = radiiMeters.map((radiusMeters) => {
		const raw = circle(center, radiusMeters, { units: 'meters', steps })
		return ensureRingClosed(raw.geometry.coordinates[0] ?? [])
	})

	const markup: RangeRingsMarkup = {
		kind: 'range-rings',
		center: [center[0], center[1]],
		radiiMeters,
		...(opts.unit !== undefined ? { unit: opts.unit } : {}),
		...(opts.steps !== undefined ? { steps } : {}),
	}

	const feature: Feature<MultiLineString> = {
		type: 'Feature',
		...(opts.id !== undefined ? { id: opts.id } : {}),
		geometry: {
			type: 'MultiLineString',
			coordinates,
		},
		properties: {
			strokeColor: '#0284c7',
			strokeWidth: 2,
			strokeOpacity: 0.9,
			lineDash: 'dashed',
			arrowStart: false,
			arrowEnd: false,
			...definedEntries(opts.properties),
			[EARTHLY_MARKUP_PROPERTY]: markup,
		},
	}
	return feature
}

export interface BuildRangeRingLabelsOptions {
	center: Position
	radiiMeters: number[]
	unit?: MarkupDistanceUnit
	/** Compass bearing in degrees where ring-edge labels sit (default `0` = North). */
	bearingDeg?: number
	id?: string
	idPrefix?: string
	properties?: Record<string, unknown>
}

/** Format a compact summary string for a set of range rings (e.g. `'500 m · 1 km · 2 km'`). */
export function formatRangeRingsSummary(
	radiiMeters: number[],
	unit: MarkupDistanceUnit = 'auto',
): string {
	return normalizeRadii(radiiMeters)
		.map((r) => formatGeodesicDistance(r, unit))
		.join(' · ')
}

/**
 * Build optional ring-edge Point label features positioned along `bearingDeg`
 * (default due North) for each concentric range ring.
 */
export function buildRangeRingLabels(opts: BuildRangeRingLabelsOptions): Feature<Point>[] {
	const center = assertPosition(opts.center, 'center')
	const radiiMeters = normalizeRadii(opts.radiiMeters)
	const bearingDeg =
		typeof opts.bearingDeg === 'number' && Number.isFinite(opts.bearingDeg) ? opts.bearingDeg : 0
	const prefix = opts.idPrefix ?? opts.id
	const overrides = definedEntries(opts.properties)

	return radiiMeters.map((radiusMeters, index) => {
		const edge = destination(center, radiusMeters, bearingDeg, { units: 'meters' }).geometry
			.coordinates
		const text = formatGeodesicDistance(radiusMeters, opts.unit)
		return {
			type: 'Feature',
			...(prefix !== undefined ? { id: `${prefix}:label:${index}` } : {}),
			geometry: {
				type: 'Point',
				coordinates: [edge[0] ?? center[0], edge[1] ?? center[1]],
			},
			properties: {
				featureType: 'annotation',
				text,
				label: text,
				radiusMeters,
				...overrides,
			},
		}
	})
}

export interface BuildDimensionBracketOptions {
	start: Position
	end: Position
	offsetMeters?: number
	unit?: MarkupDistanceUnit
	customLabel?: string
	id?: string
	properties?: Record<string, unknown>
}

/**
 * Build a geodesic dimension / measurement bracket LineString with arrowheads
 * at both ends and an automatically formatted distance label. When
 * `offsetMeters != 0`, emits a 4-vertex perpendicular offset polyline with crisp
 * witness end ticks `[start, offsetStart, offsetEnd, end]`.
 */
export function buildDimensionBracketFeature(
	opts: BuildDimensionBracketOptions,
): Feature<LineString> {
	const start = assertPosition(opts.start, 'start')
	const end = assertPosition(opts.end, 'end')
	const offsetMeters = opts.offsetMeters ?? 0
	if (typeof offsetMeters !== 'number' || !Number.isFinite(offsetMeters)) {
		throw new RangeError(`offsetMeters must be a finite number (got ${String(opts.offsetMeters)}).`)
	}
	if (Math.abs(offsetMeters) >= MAX_MARKUP_RADIUS_METERS / 4) {
		throw new RangeError(
			`offsetMeters (${offsetMeters} m) exceeds maximum cap (${MAX_MARKUP_RADIUS_METERS / 4} m).`,
		)
	}

	const distMeters = distance(start, end, { units: 'meters' })
	let coordinates: Position[]
	if (offsetMeters === 0 || distMeters <= 0) {
		coordinates = [
			[start[0], start[1]],
			[end[0], end[1]],
		]
	} else {
		const chordBearing = bearing(start, end)
		const perpBearing = chordBearing + (offsetMeters >= 0 ? -90 : 90)
		const absOffset = Math.abs(offsetMeters)
		const offsetStart = destination(start, absOffset, perpBearing, { units: 'meters' }).geometry
			.coordinates
		const offsetEnd = destination(end, absOffset, perpBearing, { units: 'meters' }).geometry
			.coordinates
		coordinates = [
			[start[0], start[1]],
			[offsetStart[0] ?? start[0], offsetStart[1] ?? start[1]],
			[offsetEnd[0] ?? end[0], offsetEnd[1] ?? end[1]],
			[end[0], end[1]],
		]
	}

	const label = opts.customLabel ?? formatGeodesicDistance(distMeters, opts.unit)
	const markup: DimensionMarkup = {
		kind: 'dimension',
		start: [start[0], start[1]],
		end: [end[0], end[1]],
		offsetMeters,
		...(opts.unit !== undefined ? { unit: opts.unit } : {}),
		...(opts.customLabel !== undefined ? { customLabel: opts.customLabel } : {}),
	}

	const feature: Feature<LineString> = {
		type: 'Feature',
		...(opts.id !== undefined ? { id: opts.id } : {}),
		geometry: {
			type: 'LineString',
			coordinates,
		},
		properties: {
			strokeColor: '#1d4ed8',
			strokeWidth: 2,
			strokeOpacity: 1,
			lineDash: 'solid',
			arrowStart: true,
			arrowEnd: true,
			distanceMeters: distMeters,
			label,
			...definedEntries(opts.properties),
			[EARTHLY_MARKUP_PROPERTY]: markup,
		},
	}
	return feature
}

export type BuildSpotlightMaskOptions =
	| {
			center: Position
			radiusMeters: number
			steps?: number
			dimOpacity?: number
			id?: string
			properties?: Record<string, unknown>
	  }
	| {
			holeRing: Position[]
			dimOpacity?: number
			id?: string
			properties?: Record<string, unknown>
	  }

/**
 * Build a world-covering spotlight dim mask Polygon with a valid RFC 7946
 * counter-clockwise outer ring and clockwise inner cutout hole around either a
 * geodesic circle (`center` + `radiusMeters`) or an arbitrary polygon ring
 * (`holeRing`).
 */
export function buildSpotlightMaskFeature(opts: BuildSpotlightMaskOptions): Feature<Polygon> {
	const dimOpacity = opts.dimOpacity ?? DEFAULT_SPOTLIGHT_DIM_OPACITY
	if (
		typeof dimOpacity !== 'number' ||
		!Number.isFinite(dimOpacity) ||
		dimOpacity < 0 ||
		dimOpacity > 1
	) {
		throw new RangeError(
			`dimOpacity must be a finite number in [0, 1] (got ${String(opts.dimOpacity)}).`,
		)
	}

	let holeRing: Position[]
	let markup: SpotlightMarkup

	if ('holeRing' in opts) {
		if (!Array.isArray(opts.holeRing) || opts.holeRing.length < 3) {
			throw new RangeError('holeRing must contain at least 3 valid [lng, lat] positions.')
		}
		const validated = opts.holeRing.map((pos, index) => assertPosition(pos, `holeRing[${index}]`))
		const closed = ensureRingClosed(validated)
		if (closed.length < 4) {
			throw new RangeError('holeRing must form a valid closed ring with at least 4 coordinates.')
		}
		holeRing = ensureRingWinding(closed, 'cw')
		markup = {
			kind: 'spotlight',
			holeRing: holeRing.map(clonePosition),
			dimOpacity,
		}
	} else {
		const center = assertPosition(opts.center, 'center')
		const radiusMeters = assertPositiveRadius(opts.radiusMeters, 'radiusMeters')
		const steps = normalizeSteps(opts.steps, DEFAULT_CIRCLE_STEPS)
		const raw = circle(center, radiusMeters, { units: 'meters', steps })
		holeRing = ensureRingWinding(raw.geometry.coordinates[0] ?? [], 'cw')
		markup = {
			kind: 'spotlight',
			center: [center[0], center[1]],
			radiusMeters,
			...(opts.steps !== undefined ? { steps } : {}),
			dimOpacity,
		}
	}

	const outerRing: Position[] = WORLD_SPOTLIGHT_OUTER_RING.map(clonePosition)

	const feature: Feature<Polygon> = {
		type: 'Feature',
		...(opts.id !== undefined ? { id: opts.id } : {}),
		geometry: {
			type: 'Polygon',
			coordinates: [outerRing, holeRing],
		},
		properties: {
			fillColor: '#0f172a',
			fillOpacity: dimOpacity,
			strokeColor: '#f59e0b',
			strokeWidth: 2,
			...definedEntries(opts.properties),
			[EARTHLY_MARKUP_PROPERTY]: markup,
		},
	}
	return feature
}

// ============================================================================
// Runtime Inspection Helpers
// ============================================================================

const MARKUP_KINDS = new Set<EarthlyMarkup['kind']>([
	'curved-arrow',
	'geodesic-circle',
	'range-rings',
	'dimension',
	'spotlight',
])

export function isEarthlyMarkup(value: unknown): value is EarthlyMarkup {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	const kind = (value as { kind?: unknown }).kind
	return typeof kind === 'string' && MARKUP_KINDS.has(kind as EarthlyMarkup['kind'])
}

export function getEarthlyMarkup(feature: Pick<Feature, 'properties'>): EarthlyMarkup | null {
	const raw = feature.properties?.[EARTHLY_MARKUP_PROPERTY]
	return isEarthlyMarkup(raw) ? raw : null
}
