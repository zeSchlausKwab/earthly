/**
 * Procedural MapLibre image generation and style expressions for Phase 1
 * Cartographic Markup:
 *
 * 1. Seamless tileable polygon fill patterns (`hatch`, `crosshatch`, `dots`),
 *    tinted to the feature's `fillColor` & quantized `fillOpacity` bucket and
 *    registered under `earthly:pattern:<kind>:<color>:<alphaBucket>`.
 * 2. Analytical 2D SDF geometric line stamps (`triangle`, `semicircle`,
 *    `chevron`, `tick`, `cross`) in `center`/`left`/`right` variants plus
 *    paired alternating stamps (`earthly:stamp-pair:<primary>:<alt>:<side>`)
 *    for synoptic weather fronts, trenches, railways, and barriers.
 * 3. Analytical 2D SDF point marker shapes (`earthly:marker:square`,
 *    `earthly:marker:rect`) for non-circular point badges.
 *
 * Every bitmap is generated directly into a pure `Uint8ClampedArray` RGBA
 * buffer without requiring an HTML `<canvas>` element, so rendering works
 * identically in browsers, workers, headless Chromium, and Bun unit tests.
 */

import type { Feature } from 'geojson'
import type {
	DataDrivenPropertyValueSpecification,
	ExpressionSpecification,
	Map as MapLibreMap,
} from 'maplibre-gl'
import {
	BUILTIN_LINE_STAMP_IDS,
	type BuiltinLineStampId,
	LINE_SYMBOL_SIDES,
	type LineSymbolSide,
	type LineSymbolStyle,
} from '../types/styleProperties'

export const PROCEDURAL_FILL_PATTERNS = ['hatch', 'crosshatch', 'dots'] as const
export type ProceduralFillPattern = (typeof PROCEDURAL_FILL_PATTERNS)[number]

export const MARKUP_PATTERN_IMAGE_PREFIX = 'earthly:pattern:'
export const MARKUP_STAMP_IMAGE_PREFIX = 'earthly:stamp:'
export const MARKUP_STAMP_PAIR_IMAGE_PREFIX = 'earthly:stamp-pair:'
export const MARKUP_MARKER_IMAGE_PREFIX = 'earthly:marker:'

export const MARKER_SQUARE_IMAGE_ID = `${MARKUP_MARKER_IMAGE_PREFIX}square`
export const MARKER_RECT_IMAGE_ID = `${MARKUP_MARKER_IMAGE_PREFIX}rect`

/** All procedural markup images are rasterized at 2× for retina crispness. */
export const MARKUP_PIXEL_RATIO = 2

/** Pattern tile size in raster pixels (32×32 @ 2× = 16×16 logical CSS px). */
export const PATTERN_TILE_RASTER_PX = 32
/** Single stamp canvas in raster pixels (64×64 @ 2× = 32×32 logical CSS px). */
export const STAMP_SINGLE_RASTER_PX = 64
/** Paired alternating stamp canvas in raster pixels (128×64 @ 2× = 64×32 logical CSS px). */
export const STAMP_PAIR_RASTER_WIDTH_PX = 128
export const STAMP_PAIR_RASTER_HEIGHT_PX = 64
/** Horizontal half-separation between primary and alternate stamps in raster px (26px @ 2× = 13 logical px → 26px inter-stamp rhythm at 52px pair spacing). */
export const STAMP_PAIR_HALF_OFFSET_RASTER_PX = 26

/** SDF marker shape canvas sizes (matching displayIcon's 2× retina convention). */
export const MARKER_SQUARE_RASTER_PX = 96
export const MARKER_RECT_RASTER_WIDTH_PX = 128
export const MARKER_RECT_RASTER_HEIGHT_PX = 96
/** Half-height of both square and rect SDF markers in logical px (used to calibrate icon-size). */
export const MARKER_SHAPE_LOGICAL_HALF_EXTENT_PX = 12

/** MapLibre SDF encoding constants (matching `icons/sdf.ts`). */
export const MARKUP_SDF_RADIUS_PX = 16
export const MARKUP_SDF_CUTOFF = 0.25

const DEFAULT_PATTERN_COLOR = '#1d4ed8'
const DEFAULT_PATTERN_OPACITY = 0.3
const PATTERN_ALPHA_BUCKET_STEP = 5

const PROCEDURAL_FILL_PATTERN_SET = new Set<string>(PROCEDURAL_FILL_PATTERNS)
const BUILTIN_STAMP_SET = new Set<string>(BUILTIN_LINE_STAMP_IDS)
const LINE_SYMBOL_SIDE_SET = new Set<string>(LINE_SYMBOL_SIDES)

const DEFAULT_PREWARM_COLORS = [
	'#1d4ed8',
	'#2563eb',
	'#3bb2d0',
	'#dc2626',
	'#ef4444',
	'#16a34a',
	'#d97706',
	'#f59e0b',
	'#7c3aed',
	'#0f172a',
	'#fbb03b',
] as const

const DEFAULT_PREWARM_ALPHA_BUCKETS = [15, 30] as const

const CSS_NAMED_COLORS: Readonly<Record<string, readonly [number, number, number]>> = {
	black: [0, 0, 0],
	white: [255, 255, 255],
	red: [220, 38, 38],
	blue: [37, 99, 235],
	green: [22, 163, 74],
	yellow: [234, 179, 8],
	orange: [234, 88, 12],
	purple: [124, 58, 237],
	violet: [124, 58, 237],
	pink: [219, 39, 119],
	cyan: [6, 182, 212],
	teal: [13, 148, 136],
	indigo: [79, 70, 229],
	amber: [217, 119, 6],
	emerald: [16, 185, 129],
	slate: [71, 85, 105],
	gray: [107, 114, 128],
	grey: [107, 114, 128],
	brown: [146, 64, 14],
	navy: [30, 58, 138],
	maroon: [127, 29, 29],
	olive: [101, 163, 13],
	lime: [132, 204, 22],
	magenta: [192, 38, 211],
	gold: [245, 158, 11],
	silver: [156, 163, 175],
}

export interface MarkupRasterImage {
	readonly width: number
	readonly height: number
	readonly data: Uint8ClampedArray
}

export interface ParsedMarkupPatternId {
	readonly kind: ProceduralFillPattern
	readonly color: string
	readonly alphaBucket: number
}

export type ParsedMarkupStampId =
	| {
			readonly kind: 'single'
			readonly stamp: BuiltinLineStampId
			readonly side: LineSymbolSide
	  }
	| {
			readonly kind: 'pair'
			readonly primary: BuiltinLineStampId
			readonly alternate: BuiltinLineStampId
			readonly side: LineSymbolSide
	  }

const patternImageCache = new Map<string, MarkupRasterImage>()
const stampSdfCache = new Map<string, MarkupRasterImage>()
const markerSdfCache = new Map<string, MarkupRasterImage>()

export function isProceduralFillPattern(value: unknown): value is ProceduralFillPattern {
	return typeof value === 'string' && PROCEDURAL_FILL_PATTERN_SET.has(value)
}

export function isBuiltinLineStampId(value: unknown): value is BuiltinLineStampId {
	return typeof value === 'string' && BUILTIN_STAMP_SET.has(value)
}

export function isLineSymbolSide(value: unknown): value is LineSymbolSide {
	return typeof value === 'string' && LINE_SYMBOL_SIDE_SET.has(value)
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value))
}

function smoothstep(edge0: number, edge1: number, x: number): number {
	const t = clamp((x - edge0) / (edge1 - edge0), 0, 1)
	return t * t * (3 - 2 * t)
}

/** Quantize opacity `[0, 1]` into a 5-point integer bucket `[0, 100]`. */
export function quantizePatternAlphaBucket(
	opacity: unknown,
	defaultOpacity = DEFAULT_PATTERN_OPACITY,
): number {
	const numeric =
		typeof opacity === 'number' && Number.isFinite(opacity)
			? opacity
			: typeof opacity === 'string' && opacity.trim().length > 0 && Number.isFinite(Number(opacity))
				? Number(opacity)
				: defaultOpacity
	const clamped = clamp(numeric, 0, 1)
	return Math.round(clamped * (100 / PATTERN_ALPHA_BUCKET_STEP)) * PATTERN_ALPHA_BUCKET_STEP
}

export function normalizePatternColor(color: unknown, fallback = DEFAULT_PATTERN_COLOR): string {
	if (typeof color !== 'string') return fallback.toLowerCase()
	const trimmed = color.trim().toLowerCase()
	return trimmed.length > 0 ? trimmed : fallback.toLowerCase()
}

/**
 * Parse hex (`#rgb`, `#rrggbb`, `#rrggbbaa`, `rrggbb`), `rgb(...)`, `rgba(...)`,
 * or common CSS color names into `[r, g, b]` in `0..255`. Falls back cleanly to
 * Earthly's default blue `#1d4ed8` for unrecognized color strings.
 */
export function parseColorToRgb(color: string): [number, number, number] {
	const trimmed = color.trim().toLowerCase()
	const named = CSS_NAMED_COLORS[trimmed]
	if (named) return [named[0], named[1], named[2]]

	const hexBody = trimmed.startsWith('#') ? trimmed.slice(1) : trimmed
	if (/^[0-9a-f]{3}$/u.test(hexBody)) {
		const r = Number.parseInt(hexBody.charAt(0).repeat(2), 16)
		const g = Number.parseInt(hexBody.charAt(1).repeat(2), 16)
		const b = Number.parseInt(hexBody.charAt(2).repeat(2), 16)
		return [r, g, b]
	}
	if (/^[0-9a-f]{6}$/u.test(hexBody) || /^[0-9a-f]{8}$/u.test(hexBody)) {
		const r = Number.parseInt(hexBody.slice(0, 2), 16)
		const g = Number.parseInt(hexBody.slice(2, 4), 16)
		const b = Number.parseInt(hexBody.slice(4, 6), 16)
		return [r, g, b]
	}

	const rgbMatch = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)/u.exec(trimmed)
	if (rgbMatch) {
		return [
			Math.round(clamp(Number(rgbMatch[1]), 0, 255)),
			Math.round(clamp(Number(rgbMatch[2]), 0, 255)),
			Math.round(clamp(Number(rgbMatch[3]), 0, 255)),
		]
	}

	return [29, 78, 216]
}

export function formatMarkupPatternImageId(
	kind: ProceduralFillPattern,
	color: unknown,
	opacity?: unknown,
	defaultOpacity = DEFAULT_PATTERN_OPACITY,
): string {
	const normalizedColor = normalizePatternColor(color)
	const bucket = quantizePatternAlphaBucket(opacity, defaultOpacity)
	return `${MARKUP_PATTERN_IMAGE_PREFIX}${kind}:${normalizedColor}:${bucket}`
}

export function parseMarkupPatternImageId(id: string): ParsedMarkupPatternId | null {
	if (!id.startsWith(MARKUP_PATTERN_IMAGE_PREFIX)) return null
	const remainder = id.slice(MARKUP_PATTERN_IMAGE_PREFIX.length)
	const firstColon = remainder.indexOf(':')
	if (firstColon <= 0) return null
	const kind = remainder.slice(0, firstColon)
	if (!isProceduralFillPattern(kind)) return null

	const rest = remainder.slice(firstColon + 1)
	if (rest.length === 0) return null

	// Split on the LAST colon so color values like `rgb(...)` work cleanly even
	// if a future color syntax contains colons.
	const lastColon = rest.lastIndexOf(':')
	if (lastColon <= 0) {
		return {
			kind,
			color: normalizePatternColor(rest),
			alphaBucket: quantizePatternAlphaBucket(DEFAULT_PATTERN_OPACITY),
		}
	}

	const colorPart = rest.slice(0, lastColon)
	const bucketPart = rest.slice(lastColon + 1)
	const parsedBucket = Number(bucketPart)
	const alphaBucket = Number.isFinite(parsedBucket)
		? Math.round(clamp(parsedBucket, 0, 100))
		: quantizePatternAlphaBucket(DEFAULT_PATTERN_OPACITY)

	return {
		kind,
		color: normalizePatternColor(colorPart),
		alphaBucket,
	}
}

export function formatBuiltinStampImageId(
	stamp: BuiltinLineStampId,
	side: LineSymbolSide = 'center',
): string {
	return side === 'center'
		? `${MARKUP_STAMP_IMAGE_PREFIX}${stamp}`
		: `${MARKUP_STAMP_IMAGE_PREFIX}${stamp}:${side}`
}

export function formatStampPairImageId(
	primary: BuiltinLineStampId,
	alternate: BuiltinLineStampId,
	side: LineSymbolSide = 'center',
): string {
	return `${MARKUP_STAMP_PAIR_IMAGE_PREFIX}${primary}:${alternate}:${side}`
}

export function parseMarkupStampImageId(id: string): ParsedMarkupStampId | null {
	if (id.startsWith(MARKUP_STAMP_PAIR_IMAGE_PREFIX)) {
		const parts = id.slice(MARKUP_STAMP_PAIR_IMAGE_PREFIX.length).split(':')
		const primary = parts[0]
		const alternate = parts[1]
		const sideRaw = parts[2] ?? 'center'
		if (!isBuiltinLineStampId(primary) || !isBuiltinLineStampId(alternate)) return null
		const side: LineSymbolSide = isLineSymbolSide(sideRaw) ? sideRaw : 'center'
		return { kind: 'pair', primary, alternate, side }
	}

	if (id.startsWith(MARKUP_STAMP_IMAGE_PREFIX)) {
		const parts = id.slice(MARKUP_STAMP_IMAGE_PREFIX.length).split(':')
		const stamp = parts[0]
		const sideRaw = parts[1] ?? 'center'
		if (!isBuiltinLineStampId(stamp)) return null
		const side: LineSymbolSide = isLineSymbolSide(sideRaw) ? sideRaw : 'center'
		return { kind: 'single', stamp, side }
	}

	return null
}

// ============================================================================
// Procedural Tileable Polygon Fill Patterns (pure pixel buffers)
// ============================================================================

/**
 * Map a quantized polygon `fillOpacity` bucket (`0..100`) to crisp pattern
 * stroke opacity. Standard polygon defaults (`fillOpacity = 0.15..0.30`) are
 * tuned for solid area washes; thin diagonal stripes/dots need higher ink
 * opacity (`~0.50..0.68`) to remain legible while still scaling smoothly to
 * `0` at `fillOpacity = 0` and `0.95` at `fillOpacity = 1`.
 */
export function resolvePatternInkOpacity(alphaBucket: number): number {
	const normalized = clamp(alphaBucket, 0, 100) / 100
	if (normalized <= 0) return 0
	return Math.min(0.95, 0.44 + 0.51 * normalized)
}

/** Shortest perpendicular distance from pixel `(x, y)` to diagonal lines `x + y ≡ 0 (mod period)`. */
function diagonalSlashDistance(x: number, y: number, period: number): number {
	const mod = (((x + y) % period) + period) % period
	const wrapped = Math.min(mod, period - mod)
	return wrapped * Math.SQRT1_2
}

/** Shortest perpendicular distance from pixel `(x, y)` to diagonal lines `x - y ≡ 0 (mod period)`. */
function diagonalBackslashDistance(x: number, y: number, period: number): number {
	const mod = (((x - y) % period) + period) % period
	const wrapped = Math.min(mod, period - mod)
	return wrapped * Math.SQRT1_2
}

/** Toroidal distance from pixel `(x, y)` to `(cx, cy)` on a periodic `size × size` tile. */
function toroidalDistance(x: number, y: number, cx: number, cy: number, size: number): number {
	const dxRaw = Math.abs(x - cx)
	const dyRaw = Math.abs(y - cy)
	const dx = Math.min(dxRaw, size - dxRaw)
	const dy = Math.min(dyRaw, size - dyRaw)
	return Math.hypot(dx, dy)
}

/**
 * Generate a seamlessly tileable 32×32 (16×16 logical px @ 2×) RGBA fill
 * pattern buffer for `hatch`, `crosshatch`, or `dots`.
 */
export function generateFillPatternImage(
	kind: ProceduralFillPattern,
	color: string,
	alphaBucket: number,
): MarkupRasterImage {
	const normalizedColor = normalizePatternColor(color)
	const clampedBucket = Math.round(clamp(alphaBucket, 0, 100))
	const cacheKey = `${kind}:${normalizedColor}:${clampedBucket}`
	const cached = patternImageCache.get(cacheKey)
	if (cached) return cached

	const size = PATTERN_TILE_RASTER_PX
	const data = new Uint8ClampedArray(size * size * 4)
	const [r, g, b] = parseColorToRgb(normalizedColor)
	const inkOpacity = resolvePatternInkOpacity(clampedBucket)

	const period = size / 2 // 16 raster px (2 stripes per tile)
	const hatchHalfWidth = 1.5
	const crosshatchHalfWidth = 1.25
	const dotRadius = 3.2
	const aaHalfWidth = 0.65

	for (let py = 0; py < size; py += 1) {
		for (let px = 0; px < size; px += 1) {
			// Sample at pixel centers so tile wrapping is perfectly symmetric.
			const x = px + 0.5
			const y = py + 0.5
			let distance: number
			let halfWidth: number

			if (kind === 'hatch') {
				distance = diagonalSlashDistance(x, y, period)
				halfWidth = hatchHalfWidth
			} else if (kind === 'crosshatch') {
				distance = Math.min(
					diagonalSlashDistance(x, y, period),
					diagonalBackslashDistance(x, y, period),
				)
				halfWidth = crosshatchHalfWidth
			} else {
				// Staggered diagonal polka stipple (quincunx lattice).
				const d1 = toroidalDistance(x, y, size * 0.25, size * 0.25, size)
				const d2 = toroidalDistance(x, y, size * 0.75, size * 0.75, size)
				distance = Math.min(d1, d2)
				halfWidth = dotRadius
			}

			const coverage = 1 - smoothstep(halfWidth - aaHalfWidth, halfWidth + aaHalfWidth, distance)
			const alpha = Math.round(clamp(coverage * inkOpacity, 0, 1) * 255)
			const offset = (py * size + px) * 4
			if (alpha > 0) {
				data[offset] = r
				data[offset + 1] = g
				data[offset + 2] = b
				data[offset + 3] = alpha
			}
		}
	}

	const image: MarkupRasterImage = { width: size, height: size, data }
	patternImageCache.set(cacheKey, image)
	return image
}

// ============================================================================
// Analytical 2D SDF Primitives (stamps + marker shapes)
// ============================================================================

function sdSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
	const pax = px - ax
	const pay = py - ay
	const bax = bx - ax
	const bay = by - ay
	const denom = bax * bax + bay * bay
	const h = denom > 0 ? clamp((pax * bax + pay * bay) / denom, 0, 1) : 0
	return Math.hypot(pax - bax * h, pay - bay * h)
}

function sdTriangle(
	px: number,
	py: number,
	ax: number,
	ay: number,
	bx: number,
	by: number,
	cx: number,
	cy: number,
): number {
	const e0x = bx - ax
	const e0y = by - ay
	const e1x = cx - bx
	const e1y = cy - by
	const e2x = ax - cx
	const e2y = ay - cy

	const v0x = px - ax
	const v0y = py - ay
	const v1x = px - bx
	const v1y = py - by
	const v2x = px - cx
	const v2y = py - cy

	const t0 = clamp((v0x * e0x + v0y * e0y) / (e0x * e0x + e0y * e0y), 0, 1)
	const t1 = clamp((v1x * e1x + v1y * e1y) / (e1x * e1x + e1y * e1y), 0, 1)
	const t2 = clamp((v2x * e2x + v2y * e2y) / (e2x * e2x + e2y * e2y), 0, 1)

	const pq0x = v0x - e0x * t0
	const pq0y = v0y - e0y * t0
	const pq1x = v1x - e1x * t1
	const pq1y = v1y - e1y * t1
	const pq2x = v2x - e2x * t2
	const pq2y = v2y - e2y * t2

	const s = Math.sign(e0x * e2y - e0y * e2x)
	const d0 = pq0x * pq0x + pq0y * pq0y
	const d1 = pq1x * pq1x + pq1y * pq1y
	const d2 = pq2x * pq2x + pq2y * pq2y

	const c0 = s * (v0x * e0y - v0y * e0x)
	const c1 = s * (v1x * e1y - v1y * e1x)
	const c2 = s * (v2x * e2y - v2y * e2x)

	const dist = Math.sqrt(Math.min(d0, d1, d2))
	return Math.min(c0, c1, c2) > 0 ? -dist : dist
}

/**
 * Exact signed distance to a semicircle centered at `(cx, cy)` with flat chord
 * on `y = cy` and circular arc bulging toward `+y` (`direction = 1`) or `-y`
 * (`direction = -1`).
 */
function sdSemicircle(
	px: number,
	py: number,
	cx: number,
	cy: number,
	radius: number,
	direction: 1 | -1,
): number {
	const x = Math.abs(px - cx)
	const y = (py - cy) * direction
	if (y >= 0) {
		return Math.max(Math.hypot(x, y) - radius, -y)
	}
	return Math.hypot(Math.max(x - radius, 0), -y)
}

function sdRoundedBox(
	px: number,
	py: number,
	cx: number,
	cy: number,
	halfW: number,
	halfH: number,
	cornerRadius: number,
): number {
	const qx = Math.abs(px - cx) - (halfW - cornerRadius)
	const qy = Math.abs(py - cy) - (halfH - cornerRadius)
	return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerRadius
}

/**
 * Evaluate the analytical signed distance for a single built-in line stamp
 * centered at `(cx, cy)` in MapLibre's line-aligned symbol frame:
 *   - `+x` points forward along the directed LineString
 *   - `+y` points to the RIGHT side of the directed LineString
 *   - `-y` points to the LEFT side of the directed LineString
 */
function evaluateStampSignedDistance(
	stamp: BuiltinLineStampId,
	side: LineSymbolSide,
	px: number,
	py: number,
	cx: number,
	cy: number,
): number {
	const dx = px - cx
	const dy = py - cy

	switch (stamp) {
		case 'triangle': {
			// Cold-front tooth: base sits flush on the line (1px raster tuck into
			// the stroke to eliminate hairline seams) and apex points outward.
			const halfBase = 11
			if (side === 'right') {
				return sdTriangle(dx, dy, -halfBase, -1, halfBase, -1, 0, 18)
			}
			if (side === 'left') {
				return sdTriangle(dx, dy, -halfBase, 1, halfBase, 1, 0, -18)
			}
			return sdTriangle(dx, dy, -halfBase, -9, halfBase, -9, 0, 10)
		}
		case 'semicircle': {
			// Warm-front bump: flat chord sits flush on the line and arc bulges outward.
			const radius = 11.5
			if (side === 'right') {
				return sdSemicircle(dx, dy, 0, -1, radius, 1)
			}
			if (side === 'left') {
				return sdSemicircle(dx, dy, 0, 1, radius, -1)
			}
			return sdSemicircle(dx, dy, 0, -5, radius, 1)
		}
		case 'chevron': {
			// Directional advance chevron pointing forward along `+x`.
			const yShift = side === 'right' ? 10 : side === 'left' ? -10 : 0
			const ly = dy - yShift
			const dTop = sdSegment(dx, ly, -7, -9.5, 7, 0)
			const dBot = sdSegment(dx, ly, -7, 9.5, 7, 0)
			return Math.min(dTop, dBot) - 3.1
		}
		case 'tick': {
			// Perpendicular railroad tie (center) or trench/embankment hachure (left/right).
			const halfThickness = 2.6
			if (side === 'right') {
				return sdSegment(dx, dy, 0, -1, 0, 15) - halfThickness
			}
			if (side === 'left') {
				return sdSegment(dx, dy, 0, 1, 0, -15) - halfThickness
			}
			return sdSegment(dx, dy, 0, -11, 0, 11) - halfThickness
		}
		case 'cross': {
			// Barbed-wire / military barrier `×`.
			const yShift = side === 'right' ? 10 : side === 'left' ? -10 : 0
			const ly = dy - yShift
			const halfThickness = 2.6
			const d1 = sdSegment(dx, ly, -8.5, -8.5, 8.5, 8.5)
			const d2 = sdSegment(dx, ly, -8.5, 8.5, 8.5, -8.5)
			return Math.min(d1, d2) - halfThickness
		}
	}
}

function packSdfImage(
	width: number,
	height: number,
	evaluateDistance: (px: number, py: number) => number,
): MarkupRasterImage {
	const data = new Uint8ClampedArray(width * height * 4)
	for (let py = 0; py < height; py += 1) {
		for (let px = 0; px < width; px += 1) {
			const d = evaluateDistance(px + 0.5, py + 0.5)
			const alpha = Math.round(255 - 255 * (d / MARKUP_SDF_RADIUS_PX + MARKUP_SDF_CUTOFF))
			data[(py * width + px) * 4 + 3] = alpha
		}
	}
	return { width, height, data }
}

/** Generate a 64×64 (32×32 logical @ 2×) SDF image for a built-in geometric line stamp. */
export function generateLineStampSdfImage(
	stamp: BuiltinLineStampId,
	side: LineSymbolSide = 'center',
): MarkupRasterImage {
	const cacheKey = formatBuiltinStampImageId(stamp, side)
	const cached = stampSdfCache.get(cacheKey)
	if (cached) return cached

	const size = STAMP_SINGLE_RASTER_PX
	const center = size / 2
	const image = packSdfImage(size, size, (px, py) =>
		evaluateStampSignedDistance(stamp, side, px, py, center, center),
	)
	stampSdfCache.set(cacheKey, image)
	return image
}

/**
 * Generate a 128×64 (64×32 logical @ 2×) paired SDF image combining two
 * alternating stamps side-by-side along the line axis (e.g. occluded weather
 * front alternating `triangle` + `semicircle` on the right side).
 */
export function generateLineStampPairSdfImage(
	primary: BuiltinLineStampId,
	alternate: BuiltinLineStampId,
	side: LineSymbolSide = 'center',
): MarkupRasterImage {
	const cacheKey = formatStampPairImageId(primary, alternate, side)
	const cached = stampSdfCache.get(cacheKey)
	if (cached) return cached

	const width = STAMP_PAIR_RASTER_WIDTH_PX
	const height = STAMP_PAIR_RASTER_HEIGHT_PX
	const cx = width / 2
	const cy = height / 2
	const offset = STAMP_PAIR_HALF_OFFSET_RASTER_PX

	const image = packSdfImage(width, height, (px, py) =>
		Math.min(
			evaluateStampSignedDistance(primary, side, px, py, cx - offset, cy),
			evaluateStampSignedDistance(alternate, side, px, py, cx + offset, cy),
		),
	)
	stampSdfCache.set(cacheKey, image)
	return image
}

/**
 * Generate a crisp SDF backing shape for `markerShape: 'square' | 'rect'`.
 * Both shapes share a 12px logical half-height (`24` raster px @ 2×) so a
 * single `icon-size` expression keeps circles, squares, and rectangles in exact
 * proportion with `displayIcon` glyphs and `radius`.
 */
export function generateMarkerShapeSdfImage(shape: 'square' | 'rect'): MarkupRasterImage {
	const cached = markerSdfCache.get(shape)
	if (cached) return cached

	const width = shape === 'rect' ? MARKER_RECT_RASTER_WIDTH_PX : MARKER_SQUARE_RASTER_PX
	const height = shape === 'rect' ? MARKER_RECT_RASTER_HEIGHT_PX : MARKER_SQUARE_RASTER_PX
	const halfH = MARKER_SHAPE_LOGICAL_HALF_EXTENT_PX * MARKUP_PIXEL_RATIO // 24 raster px
	const halfW = shape === 'rect' ? halfH * 1.5 : halfH // 36 vs 24 raster px
	const cornerRadius = 4

	const image = packSdfImage(width, height, (px, py) =>
		sdRoundedBox(px, py, width / 2, height / 2, halfW, halfH, cornerRadius),
	)
	markerSdfCache.set(shape, image)
	return image
}

export function toMapLibreImageData(image: MarkupRasterImage): ImageData | MarkupRasterImage {
	if (typeof ImageData !== 'undefined') {
		return new ImageData(new Uint8ClampedArray(image.data), image.width, image.height)
	}
	return {
		width: image.width,
		height: image.height,
		data: new Uint8ClampedArray(image.data),
	}
}

// ============================================================================
// MapLibre Image Registration + Missing-Image Hook
// ============================================================================

function addImageIfMissing(
	map: MapLibreMap,
	id: string,
	image: MarkupRasterImage,
	sdf: boolean,
): void {
	try {
		if (map.hasImage(id)) return
		map.addImage(id, toMapLibreImageData(image), {
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf,
		})
	} catch {
		// Map may have been removed or style not initialized yet.
	}
}

/**
 * Synchronously register all built-in SDF stamps (center/left/right), canonical
 * occluded-front stamp pairs, square/rect SDF point markers, and default fill
 * patterns for Earthly's standard color palette. Idempotent; safe to call on
 * every `style.load`.
 */
export function registerMarkupImages(map: MapLibreMap): void {
	for (const stamp of BUILTIN_LINE_STAMP_IDS) {
		for (const side of LINE_SYMBOL_SIDES) {
			const id = formatBuiltinStampImageId(stamp, side)
			addImageIfMissing(map, id, generateLineStampSdfImage(stamp, side), true)
		}
	}

	// Pre-register canonical occluded-front pairs (triangle + semicircle).
	for (const side of LINE_SYMBOL_SIDES) {
		addImageIfMissing(
			map,
			formatStampPairImageId('triangle', 'semicircle', side),
			generateLineStampPairSdfImage('triangle', 'semicircle', side),
			true,
		)
		addImageIfMissing(
			map,
			formatStampPairImageId('semicircle', 'triangle', side),
			generateLineStampPairSdfImage('semicircle', 'triangle', side),
			true,
		)
	}

	// Register point marker backing shapes.
	addImageIfMissing(map, MARKER_SQUARE_IMAGE_ID, generateMarkerShapeSdfImage('square'), true)
	addImageIfMissing(map, MARKER_RECT_IMAGE_ID, generateMarkerShapeSdfImage('rect'), true)

	// Pre-register default fill patterns for Earthly's core palette colors.
	for (const kind of PROCEDURAL_FILL_PATTERNS) {
		for (const color of DEFAULT_PREWARM_COLORS) {
			for (const bucket of DEFAULT_PREWARM_ALPHA_BUCKETS) {
				const id = formatMarkupPatternImageId(kind, color, bucket / 100)
				addImageIfMissing(map, id, generateFillPatternImage(kind, color, bucket), false)
			}
		}
	}
}

/**
 * Scan a feature list and eagerly register every dynamic polygon fill pattern
 * and custom paired line stamp present in the dataset.
 */
export function registerFeatureFillPatterns(
	map: MapLibreMap,
	features: readonly Feature[],
	options?: { defaultColor?: string; defaultOpacity?: number; includeActiveHighlight?: boolean },
): string[] {
	const defaultColor = options?.defaultColor ?? DEFAULT_PATTERN_COLOR
	const defaultOpacity = options?.defaultOpacity ?? DEFAULT_PATTERN_OPACITY
	const registered: string[] = []
	const seen = new Set<string>()

	for (const feature of features) {
		const props = feature.properties as Record<string, unknown> | null | undefined
		if (!props) continue

		const fillPattern = props.fillPattern
		if (isProceduralFillPattern(fillPattern)) {
			const color = normalizePatternColor(
				props.fillColor ?? props.color ?? defaultColor,
				defaultColor,
			)
			const bucket = quantizePatternAlphaBucket(props.fillOpacity, defaultOpacity)
			const id = formatMarkupPatternImageId(fillPattern, color, bucket / 100, defaultOpacity)
			if (!seen.has(id)) {
				seen.add(id)
				addImageIfMissing(map, id, generateFillPatternImage(fillPattern, color, bucket), false)
				registered.push(id)
			}
			if (options?.includeActiveHighlight) {
				const activeId = formatMarkupPatternImageId(
					fillPattern,
					'#fbb03b',
					bucket / 100,
					defaultOpacity,
				)
				if (!seen.has(activeId)) {
					seen.add(activeId)
					addImageIfMissing(
						map,
						activeId,
						generateFillPatternImage(fillPattern, '#fbb03b', bucket),
						false,
					)
					registered.push(activeId)
				}
			}
		}

		const lineSymbol = props.lineSymbol as Partial<LineSymbolStyle> | null | undefined
		if (lineSymbol && typeof lineSymbol === 'object') {
			const side: LineSymbolSide = isLineSymbolSide(lineSymbol.side) ? lineSymbol.side : 'center'
			const primary = stripStampPrefix(lineSymbol.icon)
			const alternate = stripStampPrefix(lineSymbol.alternateIcon)
			if (isBuiltinLineStampId(primary) && isBuiltinLineStampId(alternate)) {
				const pairId = formatStampPairImageId(primary, alternate, side)
				if (!seen.has(pairId)) {
					seen.add(pairId)
					addImageIfMissing(
						map,
						pairId,
						generateLineStampPairSdfImage(primary, alternate, side),
						true,
					)
					registered.push(pairId)
				}
			} else if (isBuiltinLineStampId(primary)) {
				const singleId = formatBuiltinStampImageId(primary, side)
				if (!seen.has(singleId)) {
					seen.add(singleId)
					addImageIfMissing(map, singleId, generateLineStampSdfImage(primary, side), true)
					registered.push(singleId)
				}
			}
		}
	}

	return registered
}

function stripStampPrefix(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined
	const trimmed = value.trim()
	if (trimmed.startsWith(MARKUP_STAMP_IMAGE_PREFIX)) {
		return trimmed.slice(MARKUP_STAMP_IMAGE_PREFIX.length)
	}
	return trimmed
}

/**
 * Resolve any missing procedural markup image on demand (`styleimagemissing` /
 * `setMissingStyleImageResolver`). Returns `true` when `id` belongs to a
 * procedural markup namespace (`earthly:pattern:*`, `earthly:stamp:*`,
 * `earthly:stamp-pair:*`, `earthly:marker:*`), `false` otherwise.
 */
export function handleMissingMarkupImage(map: MapLibreMap, id: string): boolean {
	if (id.startsWith(MARKUP_PATTERN_IMAGE_PREFIX)) {
		const parsed = parseMarkupPatternImageId(id)
		if (parsed) {
			addImageIfMissing(
				map,
				id,
				generateFillPatternImage(parsed.kind, parsed.color, parsed.alphaBucket),
				false,
			)
		} else {
			// Unknown/malformed pattern id still gets a visible default hatch tile
			// rather than a transparent 1×1 pixel.
			addImageIfMissing(
				map,
				id,
				generateFillPatternImage('hatch', DEFAULT_PATTERN_COLOR, 30),
				false,
			)
		}
		return true
	}

	if (id === MARKER_SQUARE_IMAGE_ID) {
		addImageIfMissing(map, id, generateMarkerShapeSdfImage('square'), true)
		return true
	}

	if (id === MARKER_RECT_IMAGE_ID) {
		addImageIfMissing(map, id, generateMarkerShapeSdfImage('rect'), true)
		return true
	}

	if (id.startsWith(MARKUP_MARKER_IMAGE_PREFIX)) {
		addImageIfMissing(map, id, generateMarkerShapeSdfImage('square'), true)
		return true
	}

	if (id.startsWith(MARKUP_STAMP_PAIR_IMAGE_PREFIX) || id.startsWith(MARKUP_STAMP_IMAGE_PREFIX)) {
		const parsed = parseMarkupStampImageId(id)
		if (parsed?.kind === 'pair') {
			addImageIfMissing(
				map,
				id,
				generateLineStampPairSdfImage(parsed.primary, parsed.alternate, parsed.side),
				true,
			)
		} else if (parsed?.kind === 'single') {
			addImageIfMissing(map, id, generateLineStampSdfImage(parsed.stamp, parsed.side), true)
		} else {
			// Visible SDF fallback so an unrecognized stamp id never vanishes silently.
			addImageIfMissing(map, id, generateLineStampSdfImage('triangle', 'center'), true)
		}
		return true
	}

	return false
}

// ============================================================================
// Shared MapLibre Expressions for Polygon Fill Patterns
// ============================================================================

/** Filter clause matching Polygon/MultiPolygon features using a procedural fill pattern. */
export function hasProceduralFillPatternFilter(): ExpressionSpecification {
	return ['in', ['get', 'fillPattern'], ['literal', [...PROCEDURAL_FILL_PATTERNS]]]
}

/**
 * MapLibre `fill-pattern` expression producing dynamic image IDs of the form
 * `earthly:pattern:<kind>:<color>:<alphaBucket>` — matching
 * {@link formatMarkupPatternImageId} identically so on-demand registration via
 * {@link handleMissingMarkupImage} resolves on the first tile render.
 */
export function fillPatternImageExpression(options?: {
	defaultColor?: string
	defaultOpacity?: number
	activeColor?: string
}): DataDrivenPropertyValueSpecification<string> {
	const defaultColor = (options?.defaultColor ?? DEFAULT_PATTERN_COLOR).toLowerCase()
	const defaultOpacity = options?.defaultOpacity ?? DEFAULT_PATTERN_OPACITY
	const colorExpr: ExpressionSpecification = options?.activeColor
		? [
				'case',
				['==', ['get', 'active'], true],
				options.activeColor.toLowerCase(),
				[
					'downcase',
					['to-string', ['coalesce', ['get', 'fillColor'], ['get', 'color'], defaultColor]],
				],
			]
		: [
				'downcase',
				['to-string', ['coalesce', ['get', 'fillColor'], ['get', 'color'], defaultColor]],
			]

	const bucketExpr: ExpressionSpecification = [
		'to-string',
		[
			'*',
			[
				'round',
				[
					'*',
					[
						'max',
						0,
						[
							'min',
							1,
							['to-number', ['coalesce', ['get', 'fillOpacity'], defaultOpacity], defaultOpacity],
						],
					],
					100 / PATTERN_ALPHA_BUCKET_STEP,
				],
			],
			PATTERN_ALPHA_BUCKET_STEP,
		],
	]

	return [
		'concat',
		MARKUP_PATTERN_IMAGE_PREFIX,
		['to-string', ['get', 'fillPattern']],
		':',
		colorExpr,
		':',
		bucketExpr,
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/**
 * Base solid fill opacity expression: preserves `fillOpacity` unchanged for
 * solid polygons, and dials down the solid backing wash (`× 0.25`) for
 * patterned polygons (`hatch` / `crosshatch` / `dots`) so crisp hatching and
 * underlying basemap detail stay clean while keeping polygon hit-testing live.
 */
export function patternAwareBaseFillOpacityExpression(options: {
	defaultOpacity: number
	tempOpacity?: number
	patternBaseScale?: number
}): ExpressionSpecification {
	const { defaultOpacity, tempOpacity, patternBaseScale = 0.25 } = options
	const numericOpacity: ExpressionSpecification = [
		'coalesce',
		['get', 'fillOpacity'],
		defaultOpacity,
	]
	const patternAdjusted: ExpressionSpecification = [
		'case',
		hasProceduralFillPatternFilter(),
		['*', numericOpacity, patternBaseScale],
		numericOpacity,
	]
	if (tempOpacity === undefined) return patternAdjusted
	return ['case', ['==', ['get', 'meta'], 'feature-temp'], tempOpacity, patternAdjusted]
}
