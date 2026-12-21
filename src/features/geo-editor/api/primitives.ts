/**
 * Parametric geometry primitives (TOOLS-01 / D-13/D-14/D-15).
 *
 * Pure turf wrappers — `makeCircle` and `makeBuffer` — that the Authoring API
 * (`authoring.circle` / `authoring.buffer`) draws and returns structured
 * `MutationResult`s for. They live in the standalone-lib `api/` layer (D-07
 * boundary: nothing from chat / the tool registry / Nostr), so the primitives
 * are shippable + sandbox-confinable independent of the AI tool layer.
 *
 * Binding decisions:
 * - **D-14 meters canonical:** distance/radius is numeric + a `units` param,
 *   default `'meters'` (turf's own default is `'kilometers'` — we override). NO
 *   magic default radius: the caller MUST supply a finite, positive value.
 * - **V5 / T-02-14 (DoS):** radius/distance is validated (finite, > 0) and
 *   bounded by a sane upper cap BEFORE turf runs, so an unbounded / NaN /
 *   Infinity value can't make turf generate huge geometry and freeze the main
 *   thread. Rejection throws `InvalidPrimitiveArgError` — never silent geometry.
 * - **T-02-15 (degenerate buffer):** turf `buffer` returns `undefined` for
 *   degenerate / empty input; `makeBuffer` returns it un-coerced so the
 *   Authoring API can null-check → `{ ok:false }` and the tool surfaces a
 *   structured `ToolError` (D-16), never a crash.
 */

import { buffer as turfBuffer } from '@turf/turf'
import type { Feature, Geometry, LineString, MultiLineString, Polygon, Position } from 'geojson'
import {
	buildCurvedArrowFeature,
	buildDimensionBracketFeature,
	buildGeodesicCircleFeature,
	buildRangeRingsFeature,
	buildSpotlightMaskFeature,
	type MarkupDistanceUnit,
} from '../utils/markupGeometry'
import { type FeatureStyleOptions, isStyleOptionKey, normalizeStyleOptions } from './styleOptions'

export type { MarkupDistanceUnit }

/** Distance units exposed to callers + the AI tool schema (D-14). */
export type PrimitiveUnits = 'meters' | 'kilometers' | 'miles'

/** Meters is canonical (D-14). */
export const DEFAULT_UNITS: PrimitiveUnits = 'meters'

/** Maximum number of concentric rings allowed in a single range-rings feature (V5 DoS bound). */
export const MAX_RANGE_RINGS = 32

/**
 * Upper bound on circle/buffer distance, expressed in meters (V5 / T-02-14).
 *
 * 40,075,000 m is the Earth's equatorial circumference — any radius beyond that
 * is geometrically meaningless and only serves to make turf burn CPU generating
 * a degenerate ring. We reject at-or-above it. `kilometers`/`miles` inputs are
 * normalized to meters before the comparison so the cap is unit-independent.
 */
export const MAX_DISTANCE_METERS = 40_075_000

const METERS_PER_UNIT: Record<PrimitiveUnits, number> = {
	meters: 1,
	kilometers: 1000,
	miles: 1609.344,
}

const PRIMITIVE_UNITS_SET = new Set<string>(['meters', 'kilometers', 'miles'])
const MARKUP_DISTANCE_UNITS_SET = new Set<string>(['auto', 'm', 'km', 'mi', 'yd'])

/** Thrown when a radius/distance fails finite/positive/bounded validation (V5). */
export class InvalidPrimitiveArgError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'InvalidPrimitiveArgError'
	}
}

function validateUnits(units: unknown, label = 'units'): PrimitiveUnits {
	if (units === undefined) return DEFAULT_UNITS
	if (typeof units === 'string' && PRIMITIVE_UNITS_SET.has(units)) {
		return units as PrimitiveUnits
	}
	throw new InvalidPrimitiveArgError(
		`${label} must be 'meters', 'kilometers', or 'miles' (got ${String(units)}).`,
	)
}

function validateMarkupDistanceUnit(unit: unknown, label = 'units'): MarkupDistanceUnit {
	if (unit === undefined) return 'auto'
	if (typeof unit === 'string' && MARKUP_DISTANCE_UNITS_SET.has(unit)) {
		return unit as MarkupDistanceUnit
	}
	throw new InvalidPrimitiveArgError(
		`${label} must be 'auto', 'm', 'km', 'mi', or 'yd' (got ${String(unit)}).`,
	)
}

function validatePosition(pos: unknown, label: string): [number, number] {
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
		throw new InvalidPrimitiveArgError(
			`${label} must be a finite [longitude, latitude] coordinate pair within WGS-84 bounds.`,
		)
	}
	return [pos[0], pos[1]]
}

function validateOptionalId(id: unknown): string | undefined {
	if (id === undefined) return undefined
	if (typeof id !== 'string' || id.trim().length === 0) {
		throw new InvalidPrimitiveArgError('id must be a non-empty string.')
	}
	return id.trim()
}

function validateOptionalSteps(steps: unknown, label = 'steps'): number | undefined {
	if (steps === undefined) return undefined
	if (typeof steps !== 'number' || !Number.isFinite(steps) || steps <= 0) {
		throw new InvalidPrimitiveArgError(
			`${label} must be a finite positive number (got ${String(steps)}).`,
		)
	}
	return Math.floor(steps)
}

/**
 * Validate + normalize optional arbitrary feature `properties` passed to a
 * cartographic markup builder: known style keys & aliases are validated through
 * {@link normalizeStyleOptions} (so invalid style values fail fast with
 * self-correcting errors), while domain metadata keys (e.g. `category`,
 * `priority`) pass through untouched.
 */
function prepareMarkupProperties(raw: unknown): Record<string, unknown> | undefined {
	if (raw === undefined) return undefined
	if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
		throw new InvalidPrimitiveArgError('properties must be a plain object.')
	}
	const styleInput: Record<string, unknown> = {}
	const customProps: Record<string, unknown> = {}
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (value === undefined) continue
		if (isStyleOptionKey(key)) {
			styleInput[key] = value
		} else {
			customProps[key] = value
		}
	}
	const normalizedStyle = normalizeStyleOptions(styleInput)
	return { ...customProps, ...normalizedStyle }
}

/**
 * Validate a radius/distance against D-14 (no magic default) + V5 (DoS bound).
 *
 * Rejects NaN / Infinity / negative / zero and any value whose meter-equivalent
 * is at or above {@link MAX_DISTANCE_METERS}. Returns the original numeric value
 * on success (callers pass it straight to turf in the requested units).
 */
function validateDistance(value: number, units: PrimitiveUnits, label: string): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) {
		throw new InvalidPrimitiveArgError(`${label} must be a finite number (got ${String(value)}).`)
	}
	if (value <= 0) {
		throw new InvalidPrimitiveArgError(`${label} must be greater than 0 (got ${value}).`)
	}
	const meters = value * METERS_PER_UNIT[units]
	if (meters >= MAX_DISTANCE_METERS) {
		throw new InvalidPrimitiveArgError(
			`${label} is too large: ${value} ${units} (~${Math.round(meters)} m) exceeds the ${MAX_DISTANCE_METERS} m cap.`,
		)
	}
	return value
}

/**
 * Options accepted by {@link makeCircle}: the primitive params (`units`/`steps`)
 * plus the per-feature style + metadata set (UAT gap-closure). Style options are
 * normalized to the editor's canonical renderer property keys and attached to the
 * resulting feature's `properties`; unknown options throw
 * {@link InvalidStyleOptionError}.
 */
export interface MakeCircleOptions extends FeatureStyleOptions {
	units?: PrimitiveUnits
	/** turf step count (ring resolution); defaults to turf's own default (64). */
	steps?: number
}

/**
 * Build a geodesic circle Polygon around `center` with the given `radius` (D-13/D-14).
 *
 * `center` is `[lon, lat]`. `radius` is validated (finite, > 0, bounded) before
 * geometry generation — there is NO default radius (D-14). Delegates to
 * {@link buildGeodesicCircleFeature} so AI-authored circles have 1:1 parity with
 * human-drawn circles and carry `'earthly:markup': { kind: 'geodesic-circle', center, radiusMeters }`.
 * Any style/metadata options (`color`/`fillColor`/`strokeColor`/…) are normalized
 * to the editor's canonical property keys and merged onto `properties`.
 * Throws {@link InvalidPrimitiveArgError} on an invalid radius/center, or
 * {@link InvalidStyleOptionError} on an unknown / invalid style option.
 */
export function makeCircle(
	center: [number, number],
	radius: number,
	options: MakeCircleOptions = {},
): Feature<Polygon> {
	const units = validateUnits(options.units)
	const validCenter = validatePosition(center, 'center')
	const validRadius = validateDistance(radius, units, 'radius')
	// Normalize/validate style BEFORE geometry runs so a bad style option fails fast
	// (and consistently) rather than after geometry is generated.
	const styleProps = normalizeStyleOptions(options as Record<string, unknown>)
	const steps =
		typeof options.steps === 'number' && Number.isFinite(options.steps) && options.steps > 0
			? Math.floor(options.steps)
			: undefined
	const radiusMeters = validRadius * METERS_PER_UNIT[units]
	return buildGeodesicCircleFeature({
		center: validCenter,
		radiusMeters,
		...(steps !== undefined ? { steps } : {}),
		properties: styleProps,
	})
}

/**
 * Options accepted by {@link makeBuffer}: the primitive `units` plus the
 * per-feature style + metadata set (UAT gap-closure). Style options are
 * normalized to the editor's canonical renderer property keys and attached to the
 * buffered feature's `properties`; unknown options throw
 * {@link InvalidStyleOptionError}.
 */
export interface MakeBufferOptions extends FeatureStyleOptions {
	units?: PrimitiveUnits
}

/**
 * Buffer a geometry/feature by `distance` (D-15 raw-geometry path).
 *
 * `distance` is validated (finite, > 0, bounded) before turf runs. Returns the
 * buffered `Feature`, OR `undefined` when turf cannot produce geometry for the
 * input (degenerate / empty) — the value is NOT coerced (T-02-15); the caller
 * (`authoring.buffer`) null-checks it into a `{ ok:false }` MutationResult. Any
 * style/metadata options are normalized and merged onto the buffered feature's
 * `properties`. Throws {@link InvalidPrimitiveArgError} on an invalid distance,
 * or {@link InvalidStyleOptionError} on an unknown / invalid style option.
 */
export function makeBuffer(
	geom: Feature | Geometry,
	distance: number,
	options: MakeBufferOptions = {},
): Feature | undefined {
	const units = validateUnits(options.units)
	const validDistance = validateDistance(distance, units, 'distance')
	// Normalize/validate style BEFORE turf runs so a bad style option fails fast.
	const styleProps = normalizeStyleOptions(options as Record<string, unknown>)
	// turf `buffer` accepts a Feature or a bare Geometry; wrap a bare Geometry in
	// a Feature so the single-feature overload is selected and the result is a
	// Feature (not a FeatureCollection).
	const input: Feature =
		(geom as Feature).type === 'Feature'
			? (geom as Feature)
			: { type: 'Feature', geometry: geom as Geometry, properties: {} }
	const buffered = turfBuffer(input, validDistance, { units })
	// turf returns `undefined` OR a Feature with a null geometry for degenerate
	// input (e.g. an empty GeometryCollection). Both are "no usable buffer" — treat
	// them identically so the caller's null-check yields a structured no-op
	// (T-02-15) instead of forwarding a geometry-less Feature into addFeature.
	if (!buffered || buffered.geometry == null) return undefined
	buffered.properties = { ...(buffered.properties ?? {}), ...styleProps }
	return buffered
}

// ============================================================================
// Phase 1 Cartographic Markup Primitives (1:1 parity with markupGeometry.ts)
// ============================================================================

export interface MakeCurvedArrowOptions {
	start: [number, number]
	end: [number, number]
	control?: [number, number]
	bendRatio?: number
	segments?: number
	geodesic?: boolean
	id?: string
	properties?: Record<string, unknown>
}

/**
 * Build a smooth quadratic-Bézier curved arrow `Feature<LineString>` via
 * {@link buildCurvedArrowFeature}, carrying `'earthly:markup': { kind: 'curved-arrow', ... }`.
 */
export function makeCurvedArrow(options: MakeCurvedArrowOptions): Feature<LineString> {
	const start = validatePosition(options.start, 'start')
	const end = validatePosition(options.end, 'end')
	if (start[0] === end[0] && start[1] === end[1]) {
		throw new InvalidPrimitiveArgError('start and end must be distinct coordinates.')
	}
	const control =
		options.control !== undefined ? validatePosition(options.control, 'control') : undefined
	if (
		options.bendRatio !== undefined &&
		(typeof options.bendRatio !== 'number' || !Number.isFinite(options.bendRatio))
	) {
		throw new InvalidPrimitiveArgError(
			`bendRatio must be a finite number (got ${String(options.bendRatio)}).`,
		)
	}
	const segments = validateOptionalSteps(options.segments, 'segments')
	const id = validateOptionalId(options.id)
	const properties = prepareMarkupProperties(options.properties)
	return buildCurvedArrowFeature({
		start,
		end,
		...(control !== undefined ? { control } : {}),
		...(options.bendRatio !== undefined ? { bendRatio: options.bendRatio } : {}),
		...(segments !== undefined ? { segments } : {}),
		...(options.geodesic !== undefined ? { geodesic: options.geodesic } : {}),
		...(id !== undefined ? { id } : {}),
		...(properties !== undefined ? { properties } : {}),
	})
}

export interface MakeRangeRingsOptions {
	center: [number, number]
	radii: number[]
	units?: PrimitiveUnits
	steps?: number
	id?: string
	properties?: Record<string, unknown>
}

function primitiveUnitsToMarkupUnit(units: PrimitiveUnits | undefined): MarkupDistanceUnit {
	switch (units) {
		case 'meters':
			return 'm'
		case 'kilometers':
			return 'km'
		case 'miles':
			return 'mi'
		default:
			return 'auto'
	}
}

/**
 * Build concentric geodesic range rings as a `Feature<MultiLineString>` via
 * {@link buildRangeRingsFeature}, carrying `'earthly:markup': { kind: 'range-rings', ... }`.
 */
export function makeRangeRings(options: MakeRangeRingsOptions): Feature<MultiLineString> {
	const center = validatePosition(options.center, 'center')
	const units = validateUnits(options.units)
	if (!Array.isArray(options.radii) || options.radii.length === 0) {
		throw new InvalidPrimitiveArgError('radii must be a non-empty array of positive numbers.')
	}
	if (options.radii.length > MAX_RANGE_RINGS) {
		throw new InvalidPrimitiveArgError(
			`radii has ${options.radii.length} entries, exceeding the maximum of ${MAX_RANGE_RINGS} rings.`,
		)
	}
	const radiiMeters = options.radii.map((r, index) => {
		const valid = validateDistance(r, units, `radii[${index}]`)
		return valid * METERS_PER_UNIT[units]
	})
	const steps = validateOptionalSteps(options.steps, 'steps')
	const id = validateOptionalId(options.id)
	const properties = prepareMarkupProperties(options.properties)
	return buildRangeRingsFeature({
		center,
		radiiMeters,
		unit: primitiveUnitsToMarkupUnit(options.units),
		...(steps !== undefined ? { steps } : {}),
		...(id !== undefined ? { id } : {}),
		...(properties !== undefined ? { properties } : {}),
	})
}

export interface MakeDimensionOptions {
	start: [number, number]
	end: [number, number]
	offsetMeters?: number
	units?: MarkupDistanceUnit
	customLabel?: string
	id?: string
	properties?: Record<string, unknown>
}

/**
 * Build a geodesic dimension / measurement bracket `Feature<LineString>` via
 * {@link buildDimensionBracketFeature}, carrying `'earthly:markup': { kind: 'dimension', ... }`.
 */
export function makeDimension(options: MakeDimensionOptions): Feature<LineString> {
	const start = validatePosition(options.start, 'start')
	const end = validatePosition(options.end, 'end')
	if (start[0] === end[0] && start[1] === end[1]) {
		throw new InvalidPrimitiveArgError('start and end must be distinct coordinates.')
	}
	if (options.offsetMeters !== undefined) {
		if (typeof options.offsetMeters !== 'number' || !Number.isFinite(options.offsetMeters)) {
			throw new InvalidPrimitiveArgError(
				`offsetMeters must be a finite number (got ${String(options.offsetMeters)}).`,
			)
		}
		if (Math.abs(options.offsetMeters) >= MAX_DISTANCE_METERS / 4) {
			throw new InvalidPrimitiveArgError(
				`offsetMeters (${options.offsetMeters} m) exceeds the ${MAX_DISTANCE_METERS / 4} m cap.`,
			)
		}
	}
	const unit = validateMarkupDistanceUnit(options.units)
	let customLabel: string | undefined
	if (options.customLabel !== undefined) {
		if (typeof options.customLabel !== 'string' || options.customLabel.trim().length === 0) {
			throw new InvalidPrimitiveArgError('customLabel must be a non-empty string.')
		}
		customLabel = options.customLabel
	}
	const id = validateOptionalId(options.id)
	const properties = prepareMarkupProperties(options.properties)
	return buildDimensionBracketFeature({
		start,
		end,
		...(options.offsetMeters !== undefined ? { offsetMeters: options.offsetMeters } : {}),
		unit,
		...(customLabel !== undefined ? { customLabel } : {}),
		...(id !== undefined ? { id } : {}),
		...(properties !== undefined ? { properties } : {}),
	})
}

export interface MakeSpotlightCircleOptions {
	center: [number, number]
	radius: number
	units?: PrimitiveUnits
	steps?: number
	dimOpacity?: number
	id?: string
	properties?: Record<string, unknown>
	holeRing?: undefined
}

export interface MakeSpotlightHoleOptions {
	holeRing: Position[]
	dimOpacity?: number
	id?: string
	properties?: Record<string, unknown>
	center?: undefined
	radius?: undefined
	units?: undefined
	steps?: undefined
}

export type MakeSpotlightOptions = MakeSpotlightCircleOptions | MakeSpotlightHoleOptions

/**
 * Extract the outer cutout ring from an existing `Polygon` (or single-part
 * `MultiPolygon`) feature for {@link makeSpotlight}. Rejects non-polygon or
 * multi-part features with a self-correcting error.
 */
export function extractSpotlightHoleRing(feature: Feature): Position[] {
	const geometry = feature.geometry
	if (!geometry) {
		throw new InvalidPrimitiveArgError('Spotlight target feature has no geometry.')
	}
	let ring: Position[] | undefined
	if (geometry.type === 'Polygon') {
		ring = geometry.coordinates[0]
	} else if (geometry.type === 'MultiPolygon' && geometry.coordinates.length === 1) {
		ring = geometry.coordinates[0]?.[0]
	} else {
		throw new InvalidPrimitiveArgError(
			`Spotlight featureId must reference a Polygon feature (got ${geometry.type}). For Points, Lines, or MultiPolygons, pass center and radius instead.`,
		)
	}
	if (!Array.isArray(ring) || ring.length < 4) {
		throw new InvalidPrimitiveArgError(
			'Spotlight target Polygon does not have a valid closed outer ring.',
		)
	}
	return ring.map((pos, index) => validatePosition(pos, `holeRing[${index}]`))
}

/**
 * Build a world-covering spotlight dim-mask `Feature<Polygon>` via
 * {@link buildSpotlightMaskFeature}, cutting out either a geodesic circle
 * (`center` + `radius`) or an arbitrary polygon ring (`holeRing`).
 */
export function makeSpotlight(options: MakeSpotlightOptions): Feature<Polygon> {
	if (options.dimOpacity !== undefined) {
		if (
			typeof options.dimOpacity !== 'number' ||
			!Number.isFinite(options.dimOpacity) ||
			options.dimOpacity < 0 ||
			options.dimOpacity > 1
		) {
			throw new InvalidPrimitiveArgError(
				`dimOpacity must be a finite number in [0, 1] (got ${String(options.dimOpacity)}).`,
			)
		}
	}
	const id = validateOptionalId(options.id)
	const properties = prepareMarkupProperties(options.properties)
	const hasHoleRing = options.holeRing !== undefined
	const hasCircleInput = options.center !== undefined || options.radius !== undefined

	if (hasHoleRing && hasCircleInput) {
		throw new InvalidPrimitiveArgError(
			'Provide either center + radius OR holeRing/featureId, not both.',
		)
	}
	if (!hasHoleRing && !hasCircleInput) {
		throw new InvalidPrimitiveArgError(
			'Provide either center + radius, or holeRing/featureId to build a spotlight mask.',
		)
	}

	if (hasHoleRing) {
		if (!Array.isArray(options.holeRing) || options.holeRing.length < 3) {
			throw new InvalidPrimitiveArgError(
				'holeRing must contain at least 3 valid [longitude, latitude] coordinates.',
			)
		}
		const holeRing = options.holeRing.map((pos, index) =>
			validatePosition(pos, `holeRing[${index}]`),
		)
		return buildSpotlightMaskFeature({
			holeRing,
			...(options.dimOpacity !== undefined ? { dimOpacity: options.dimOpacity } : {}),
			...(id !== undefined ? { id } : {}),
			...(properties !== undefined ? { properties } : {}),
		})
	}

	if (options.center === undefined || options.radius === undefined) {
		throw new InvalidPrimitiveArgError(
			'Circle spotlight requires both center ([longitude, latitude]) and radius.',
		)
	}
	const center = validatePosition(options.center, 'center')
	const units = validateUnits(options.units)
	const validRadius = validateDistance(options.radius, units, 'radius')
	const steps = validateOptionalSteps(options.steps, 'steps')
	const radiusMeters = validRadius * METERS_PER_UNIT[units]
	return buildSpotlightMaskFeature({
		center,
		radiusMeters,
		...(steps !== undefined ? { steps } : {}),
		...(options.dimOpacity !== undefined ? { dimOpacity: options.dimOpacity } : {}),
		...(id !== undefined ? { id } : {}),
		...(properties !== undefined ? { properties } : {}),
	})
}
