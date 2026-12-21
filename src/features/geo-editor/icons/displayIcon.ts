/**
 * Canonical `displayIcon` style property (Phase 1 bundled Lucide icons +
 * Phase 2 NIP-30 `emoji:<shortcode>` and Blossom `blossom:<64-hex-sha256>` icons).
 *
 * A Point feature may carry `properties.displayIcon` — a NAMESPACED icon id —
 * alongside the other canonical style keys (`color`, `radius`, …):
 * - `lucide:<name>` (bundled Lucide subset, offline-safe)
 * - `emoji:<shortcode>` (map-local NIP-30 custom symbol)
 * - `blossom:<64-hex-sha256>` (content-addressed Blossom icon)
 *
 * Rendering contract (see `core/managers/LayerManager.ts` + `hooks/useMapLayers.ts`):
 * iconed points render as a tintable SDF glyph ON TOP of the circle layer —
 * the circle becomes a backing disc (`color` fill) with a ring
 * (`strokeColor`), and the glyph is tinted black/white for automatic contrast
 * against the disc. Unknown/missing icons fall back to a
 * visible marker image — a point with a bad `displayIcon` must never vanish
 * from the map.
 */

import type { DataDrivenPropertyValueSpecification, ExpressionSpecification } from 'maplibre-gl'
import {
	BLOSSOM_NAMESPACE,
	BLOSSOM_SHA256_RE,
	CUSTOM_SHORTCODE_RE,
	EMOJI_NAMESPACE,
} from '@/lib/geo/symbolPacks'
import {
	MARKER_RECT_IMAGE_ID,
	MARKER_SHAPE_LOGICAL_HALF_EXTENT_PX,
	MARKER_SQUARE_IMAGE_ID,
} from '../utils/markupPatterns'
import { LUCIDE_ICONS, type LucideIconName } from './lucideIcons'

/** Feature property key carrying the icon id. */
export const DISPLAY_ICON_PROPERTY = 'displayIcon'

/** Phase-1 icon namespace (bundled Lucide subset). */
export const LUCIDE_NAMESPACE = 'lucide'

/** Phase-2 icon namespaces (re-exported for icon loader/UI/API consumers). */
export { BLOSSOM_NAMESPACE, EMOJI_NAMESPACE }

/** `lucide:anchor` → full style-image id (identical — icons register under their full id). */
export function lucideIconId(name: LucideIconName): string {
	return `${LUCIDE_NAMESPACE}:${name}`
}

/**
 * Style-image id of the always-registered fallback marker. Registered
 * synchronously on every map (see `registerDisplayIconImages.ts`) so the
 * `coalesce` in {@link displayIconImageExpression} can never come up empty.
 */
export const FALLBACK_ICON_IMAGE_ID = 'earthly:icon-fallback'

/**
 * Style-image id prefix for the sibling non-SDF (full-color RGBA) slot of
 * Phase 2 custom icons (`emoji:<shortcode>` / `blossom:<64-hex-sha256>`).
 * Keeping SDF (`id`) and non-SDF (`earthly:rgba:<id>`) on separate symbol
 * layers avoids MapLibre's single-buffer SDF/RGBA mixing error.
 */
export const CUSTOM_COLOR_ICON_IMAGE_PREFIX = 'earthly:rgba:'

/** All bundled icon ids in `lucide:<name>` form, picker/registration order. */
export const BUNDLED_DISPLAY_ICON_IDS: string[] = Object.keys(LUCIDE_ICONS).map((name) =>
	lucideIconId(name as LucideIconName),
)

const BUNDLED_DISPLAY_ICON_ID_SET = new Set(BUNDLED_DISPLAY_ICON_IDS)

/**
 * Parse a `displayIcon` value into namespace + name. Returns null for anything
 * that is not a well-formed `<namespace>:<name>` string.
 */
export function parseDisplayIcon(value: unknown): { namespace: string; name: string } | null {
	if (typeof value !== 'string') return null
	const separator = value.indexOf(':')
	if (separator <= 0 || separator === value.length - 1) return null
	return { namespace: value.slice(0, separator), name: value.slice(separator + 1) }
}

/** True when the value is a bundled `lucide:<name>` id (Phase 1 valid set). */
export function isBundledDisplayIcon(value: unknown): value is string {
	return typeof value === 'string' && BUNDLED_DISPLAY_ICON_ID_SET.has(value)
}

/** True when the value is a well-formed NIP-30 `emoji:<shortcode>` custom icon id. */
export function isEmojiDisplayIcon(value: unknown): value is string {
	const parsed = parseDisplayIcon(value)
	return (
		parsed !== null && parsed.namespace === EMOJI_NAMESPACE && CUSTOM_SHORTCODE_RE.test(parsed.name)
	)
}

/** True when the value is a well-formed `blossom:<64-hex-sha256>` custom icon id. */
export function isBlossomDisplayIcon(value: unknown): value is string {
	const parsed = parseDisplayIcon(value)
	return (
		parsed !== null && parsed.namespace === BLOSSOM_NAMESPACE && BLOSSOM_SHA256_RE.test(parsed.name)
	)
}

/** True when the value is a valid Phase-2 custom icon id (`emoji:<shortcode>` or `blossom:<sha256>`). */
export function isCustomDisplayIcon(value: unknown): value is string {
	return isEmojiDisplayIcon(value) || isBlossomDisplayIcon(value)
}

/** True when the value is any valid `displayIcon` id (bundled Lucide, NIP-30 emoji, or Blossom hash). */
export function isValidDisplayIcon(value: unknown): value is string {
	return isBundledDisplayIcon(value) || isCustomDisplayIcon(value)
}

/** Raw SVG markup for a bundled `lucide:<name>` id, or null when not bundled. */
export function getDisplayIconSvg(id: string): string | null {
	const parsed = parseDisplayIcon(id)
	if (!parsed || parsed.namespace !== LUCIDE_NAMESPACE) return null
	return (LUCIDE_ICONS as Record<string, string>)[parsed.name] ?? null
}

/**
 * Validate a `displayIcon` value, throwing a plain Error with a helpful,
 * self-correcting message. Callers (e.g. `api/styleOptions.ts`) wrap the
 * message in their own error type.
 */
export function validateDisplayIconValue(value: unknown): string {
	if (typeof value !== 'string' || value.length === 0) {
		throw new Error(
			`Style option '${DISPLAY_ICON_PROPERTY}' must be a non-empty string icon id like 'lucide:anchor', 'emoji:<shortcode>', or 'blossom:<64-hex-sha256>' (got ${String(value)}).`,
		)
	}
	const parsed = parseDisplayIcon(value)
	if (!parsed) {
		throw new Error(
			`Style option '${DISPLAY_ICON_PROPERTY}' must use '${LUCIDE_NAMESPACE}:<name>', '${EMOJI_NAMESPACE}:<shortcode>', or '${BLOSSOM_NAMESPACE}:<64-hex-sha256>' (got '${value}').`,
		)
	}
	if (parsed.namespace === LUCIDE_NAMESPACE) {
		if (!isBundledDisplayIcon(value)) {
			throw new Error(
				`Unknown icon '${value}'. Accepted icons: ${BUNDLED_DISPLAY_ICON_IDS.join(', ')}.`,
			)
		}
		return value
	}
	if (parsed.namespace === EMOJI_NAMESPACE) {
		if (!CUSTOM_SHORTCODE_RE.test(parsed.name)) {
			throw new Error(
				`Invalid custom symbol shortcode '${value}'. Shortcodes after '${EMOJI_NAMESPACE}:' must match ${CUSTOM_SHORTCODE_RE.toString()} (1-48 lowercase alphanumeric, '_' or '-' characters).`,
			)
		}
		return value
	}
	if (parsed.namespace === BLOSSOM_NAMESPACE) {
		if (!BLOSSOM_SHA256_RE.test(parsed.name)) {
			throw new Error(
				`Invalid Blossom icon hash '${value}'. Values after '${BLOSSOM_NAMESPACE}:' must be a 64-character lowercase hexadecimal SHA-256 hash.`,
			)
		}
		return value
	}
	throw new Error(
		`Style option '${DISPLAY_ICON_PROPERTY}' must use '${LUCIDE_NAMESPACE}:<name>', '${EMOJI_NAMESPACE}:<shortcode>', or '${BLOSSOM_NAMESPACE}:<64-hex-sha256>' (got '${value}'). Raw icon URLs are not allowed directly; register custom symbols via NIP-30 emoji tags or Blossom SHA-256 hashes.`,
	)
}

// ============================================================================
// MapLibre expression / filter builders (pure — shared by the editor's
// LayerManager and the view-mode layers in useMapLayers)
// ============================================================================

/**
 * Logical px of the glyph box inside registered displayIcon images. The
 * raster geometry in `registerDisplayIconImages.ts` derives from this, and
 * {@link displayIconSizeExpression} converts "desired glyph px" into an
 * `icon-size` factor with it. Keep the three in sync.
 */
export const DISPLAY_ICON_GLYPH_LOGICAL_PX = 48

/** Rendered glyph size ≈ point `radius` × this (px per radius unit). */
const DISPLAY_ICON_GLYPH_PER_RADIUS = 2.4

/**
 * Backing-disc radius = point `radius` × this. Sized so the glyph
 * (2.4 × radius px, Lucide content inset ~1/12 per side) sits comfortably
 * inside the disc with the `strokeColor` ring visible around it.
 */
const DISPLAY_ICON_DISC_RADIUS_FACTOR = 1.75

/** Selected-state boost shared by the glyph and its backing disc. */
const DISPLAY_ICON_ACTIVE_BOOST = 1.25

const DISPLAY_ICON_LIGHT_GLYPH_COLOR = '#ffffff'
const DISPLAY_ICON_DARK_GLYPH_COLOR = '#111827'
const DISPLAY_ICON_DEFAULT_DISC_COLOR = '#3bb2d0'
const DISPLAY_ICON_BRIGHTNESS_THRESHOLD = 160

/** Filter clause: the feature carries a displayIcon. */
export function hasDisplayIconFilter(): ExpressionSpecification {
	return ['has', DISPLAY_ICON_PROPERTY]
}

/**
 * Filter clause matching features whose `displayIcon` starts with a Phase 2
 * custom namespace (`emoji:` or `blossom:`).
 */
export function hasCustomDisplayIconFilter(): ExpressionSpecification {
	const iconId: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', DISPLAY_ICON_PROPERTY], ''],
	]
	return [
		'all',
		['==', ['typeof', ['get', DISPLAY_ICON_PROPERTY]], 'string'],
		[
			'any',
			['==', ['index-of', `${EMOJI_NAMESPACE}:`, iconId], 0],
			['==', ['index-of', `${BLOSSOM_NAMESPACE}:`, iconId], 0],
		],
	]
}

/**
 * `icon-image` expression for the sibling non-SDF (full-color RGBA) custom
 * icon layer: requests `earthly:rgba:<displayIcon>` directly so MapLibre adds
 * it to `iconDependencies` and triggers `styleimagemissing`.
 */
export function customColorIconImageExpression(): DataDrivenPropertyValueSpecification<string> {
	return [
		'concat',
		CUSTOM_COLOR_ICON_IMAGE_PREFIX,
		['get', DISPLAY_ICON_PROPERTY],
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/**
 * `icon-image` expression for the SDF point-icon layer:
 * - For Phase 2 custom icons (`emoji:` / `blossom:`), returns
 *   `['image', ['get', 'displayIcon']]` directly without `coalesce` so
 *   unregistered custom ids always enter MapLibre's `iconDependencies` and
 *   invoke `styleimagemissing` -> `handleMissingCustomIconImage`.
 * - For bundled `lucide:*` and unknown ids, keeps the Phase 1 `coalesce`
 *   fallback to `FALLBACK_ICON_IMAGE_ID` so an iconed point is never invisible.
 */
export function displayIconImageExpression(): DataDrivenPropertyValueSpecification<string> {
	return [
		'case',
		hasCustomDisplayIconFilter(),
		['image', ['get', DISPLAY_ICON_PROPERTY]],
		['coalesce', ['image', ['get', DISPLAY_ICON_PROPERTY]], ['image', FALLBACK_ICON_IMAGE_ID]],
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/**
 * `icon-size` expression scaled off the point's `radius` style property so the
 * glyph tracks the disc it sits on (radius 6 → 2.4 × 6 = 14.4px glyph inside a
 * 10.5px-radius disc). `activeBoost` grows the glyph when the editor marks the
 * feature active, mirroring the disc's selected-state boost in
 * {@link displayIconDiscRadiusExpression}.
 */
export function displayIconSizeExpression(options?: {
	activeBoost?: boolean
}): DataDrivenPropertyValueSpecification<number> {
	const factor = DISPLAY_ICON_GLYPH_PER_RADIUS / DISPLAY_ICON_GLYPH_LOGICAL_PX
	const base: ExpressionSpecification = ['*', ['coalesce', ['get', 'radius'], 6], factor]
	if (!options?.activeBoost) {
		return base as unknown as DataDrivenPropertyValueSpecification<number>
	}
	return [
		'case',
		['==', ['get', 'active'], true],
		['*', base, DISPLAY_ICON_ACTIVE_BOOST],
		base,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}

/**
 * Pick the same black/white icon contrast used by the MapLibre expression for
 * static renderers. CSS colors outside the common #rgb/#rrggbb forms safely
 * fall back to white; MapLibre itself handles its complete color vocabulary.
 */
export function contrastingDisplayIconColor(value: unknown): string {
	if (typeof value !== 'string') return DISPLAY_ICON_LIGHT_GLYPH_COLOR
	const hex = value.trim()
	const expanded = /^#[0-9a-f]{3}$/iu.test(hex)
		? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`
		: hex
	if (!/^#[0-9a-f]{6}$/iu.test(expanded)) return DISPLAY_ICON_LIGHT_GLYPH_COLOR
	const red = Number.parseInt(expanded.slice(1, 3), 16)
	const green = Number.parseInt(expanded.slice(3, 5), 16)
	const blue = Number.parseInt(expanded.slice(5, 7), 16)
	const brightness = red * 0.299 + green * 0.587 + blue * 0.114
	return brightness > DISPLAY_ICON_BRIGHTNESS_THRESHOLD
		? DISPLAY_ICON_DARK_GLYPH_COLOR
		: DISPLAY_ICON_LIGHT_GLYPH_COLOR
}

/**
 * `icon-color` paint expression for the SDF glyph (and fallback dot): derive
 * black/white from the actual `color`-filled backing disc. Ring styling remains
 * independent, so `color === strokeColor` can no longer erase the glyph.
 * `activeColor`, when given,
 * overrides the tint while the editor marks the feature active (the disc turns
 * selection-blue, so the glyph flips to a fixed high-contrast color).
 */
export function displayIconColorExpression(options?: {
	activeColor?: string
}): DataDrivenPropertyValueSpecification<string> {
	const rgba: ExpressionSpecification = [
		'to-rgba',
		['to-color', ['coalesce', ['get', 'color'], DISPLAY_ICON_DEFAULT_DISC_COLOR]],
	]
	const component = (index: number): ExpressionSpecification => ['at', index, ['var', 'icon_bg']]
	const brightness: ExpressionSpecification = [
		'+',
		['*', component(0), 0.299],
		['*', component(1), 0.587],
		['*', component(2), 0.114],
	]
	const base: ExpressionSpecification = [
		'let',
		'icon_bg',
		rgba,
		[
			'case',
			['>', brightness, DISPLAY_ICON_BRIGHTNESS_THRESHOLD],
			DISPLAY_ICON_DARK_GLYPH_COLOR,
			DISPLAY_ICON_LIGHT_GLYPH_COLOR,
		],
	]
	if (!options?.activeColor) {
		return base as unknown as DataDrivenPropertyValueSpecification<string>
	}
	return [
		'case',
		['==', ['get', 'active'], true],
		options.activeColor,
		base,
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/** Point-geometry test shared by the label-placement builders. */
const IS_POINT_GEOMETRY: ExpressionSpecification = [
	'any',
	['==', ['geometry-type'], 'Point'],
	['==', ['geometry-type'], 'MultiPoint'],
]

/**
 * `text-anchor` for feature-label layers: point features hang their label BELOW
 * the marker ('top' anchor = text below the anchor point) so the glyph/circle
 * stays readable; line/polygon labels keep the centered placement.
 */
export function pointLabelAnchorExpression(): DataDrivenPropertyValueSpecification<
	'top' | 'center'
> {
	return [
		'case',
		IS_POINT_GEOMETRY,
		'top',
		'center',
	] as unknown as DataDrivenPropertyValueSpecification<'top' | 'center'>
}

/**
 * `text-radial-offset` (ems) clearing the marker under a below-anchored label:
 * iconed points clear their backing disc (radius × disc factor), plain points
 * their circle, both plus stroke + breathing room. Zero for non-points, whose
 * labels stay centered.
 */
export function pointLabelRadialOffsetExpression(
	textSizePx = 12,
): DataDrivenPropertyValueSpecification<number> {
	const radius: ExpressionSpecification = ['coalesce', ['get', 'radius'], 6]
	const clearancePx = 4 // default stroke width (2) + gap
	return [
		'case',
		['all', IS_POINT_GEOMETRY, hasDisplayIconFilter()],
		['/', ['+', ['*', radius, DISPLAY_ICON_DISC_RADIUS_FACTOR], clearancePx], textSizePx],
		IS_POINT_GEOMETRY,
		['/', ['+', radius, clearancePx], textSizePx],
		0,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}

/**
 * `circle-radius` branch for ICONED points: the circle layer doubles as the
 * icon's backing disc (`circle-color` = feature fill, `circle-stroke-color` =
 * ring), so it renders larger than the point's plain-circle footprint to fit
 * the glyph plus a visible ring. `activeBoost` mirrors the glyph's
 * selected-state boost so the disc/glyph proportions stay constant.
 */
export function displayIconDiscRadiusExpression(options?: {
	activeBoost?: boolean
}): DataDrivenPropertyValueSpecification<number> {
	const base: ExpressionSpecification = [
		'*',
		['coalesce', ['get', 'radius'], 6],
		DISPLAY_ICON_DISC_RADIUS_FACTOR,
	]
	if (!options?.activeBoost) {
		return base as unknown as DataDrivenPropertyValueSpecification<number>
	}
	return [
		'case',
		['==', ['get', 'active'], true],
		['*', base, DISPLAY_ICON_ACTIVE_BOOST],
		base,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}

// ============================================================================
// Point `markerShape` & `iconRotation` expression builders
// ============================================================================

const NO_BACKDROP_LIGHT_HALO = 'rgba(255, 255, 255, 0.92)'
const NO_BACKDROP_DARK_HALO = 'rgba(15, 23, 42, 0.88)'

/** Filter clause matching points whose backing shape replaces the default circle. */
export function hasNonCircleMarkerShapeFilter(): ExpressionSpecification {
	return ['in', ['get', 'markerShape'], ['literal', ['square', 'rect', 'none']]]
}

/** Filter clause matching points backed by a procedural SDF square or rectangle. */
export function hasShapedMarkerBackingFilter(): ExpressionSpecification {
	return ['in', ['get', 'markerShape'], ['literal', ['square', 'rect']]]
}

/** `icon-image` expression selecting the SDF square or rect backing shape. */
export function markerShapeImageExpression(): DataDrivenPropertyValueSpecification<string> {
	return [
		'match',
		['get', 'markerShape'],
		'rect',
		MARKER_RECT_IMAGE_ID,
		MARKER_SQUARE_IMAGE_ID,
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/**
 * `icon-size` expression for SDF square/rect marker backings, calibrated to
 * match the circle layer's footprint for both plain and iconed points.
 */
export function markerShapeSizeExpression(options?: {
	activeBoost?: boolean
}): DataDrivenPropertyValueSpecification<number> {
	const plainRadius: ExpressionSpecification = options?.activeBoost
		? [
				'case',
				['==', ['get', 'active'], true],
				['+', ['coalesce', ['get', 'radius'], 6], 2],
				['coalesce', ['get', 'radius'], 6],
			]
		: ['coalesce', ['get', 'radius'], 6]

	const iconedRadius = displayIconDiscRadiusExpression({
		activeBoost: options?.activeBoost,
	}) as unknown as ExpressionSpecification

	const radiusExpr: ExpressionSpecification = [
		'case',
		hasDisplayIconFilter(),
		iconedRadius,
		plainRadius,
	]

	return [
		'/',
		radiusExpr,
		MARKER_SHAPE_LOGICAL_HALF_EXTENT_PX,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}

/** `icon-rotate` expression driven by optional `iconRotation` (degrees clockwise). */
export function pointIconRotationExpression(): DataDrivenPropertyValueSpecification<number> {
	return [
		'to-number',
		['coalesce', ['get', 'iconRotation'], 0],
		0,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}

/**
 * `icon-color` expression for point icons that preserves automatic black/white
 * contrast on backed markers (`circle` / `square` / `rect`) while tinting
 * unbacked icons (`markerShape: 'none'`) directly with the feature's `color`.
 */
export function pointIconColorExpression(options?: {
	activeColor?: string
	noBackdropActiveColor?: string
	defaultColor?: string
}): DataDrivenPropertyValueSpecification<string> {
	const defaultColor = options?.defaultColor ?? DISPLAY_ICON_DEFAULT_DISC_COLOR
	const unbackedColor: ExpressionSpecification = options?.noBackdropActiveColor
		? [
				'case',
				['==', ['get', 'active'], true],
				options.noBackdropActiveColor,
				['coalesce', ['get', 'color'], ['get', 'fillColor'], defaultColor],
			]
		: ['coalesce', ['get', 'color'], ['get', 'fillColor'], defaultColor]

	return [
		'case',
		['==', ['get', 'markerShape'], 'none'],
		unbackedColor,
		displayIconColorExpression({
			activeColor: options?.activeColor,
		}) as unknown as ExpressionSpecification,
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/** Adaptive contrast halo for unbacked (`markerShape: 'none'`) point icons. */
export function pointIconHaloColorExpression(options?: {
	defaultColor?: string
	noBackdropActiveColor?: string
}): DataDrivenPropertyValueSpecification<string> {
	const defaultColor = options?.defaultColor ?? DISPLAY_ICON_DEFAULT_DISC_COLOR
	const resolvedTint: ExpressionSpecification = options?.noBackdropActiveColor
		? [
				'case',
				['==', ['get', 'active'], true],
				options.noBackdropActiveColor,
				['coalesce', ['get', 'color'], ['get', 'fillColor'], defaultColor],
			]
		: ['coalesce', ['get', 'color'], ['get', 'fillColor'], defaultColor]

	const rgba: ExpressionSpecification = ['to-rgba', ['to-color', resolvedTint]]
	const channel = (index: number): ExpressionSpecification => ['at', index, ['var', 'icon_halo_bg']]
	const brightness: ExpressionSpecification = [
		'+',
		['*', channel(0), 0.299],
		['*', channel(1), 0.587],
		['*', channel(2), 0.114],
	]

	return [
		'let',
		'icon_halo_bg',
		rgba,
		[
			'case',
			['>', brightness, DISPLAY_ICON_BRIGHTNESS_THRESHOLD],
			NO_BACKDROP_DARK_HALO,
			NO_BACKDROP_LIGHT_HALO,
		],
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/** Apply an SDF contrast halo only when `markerShape === 'none'`. */
export function pointIconHaloWidthExpression(): DataDrivenPropertyValueSpecification<number> {
	return [
		'case',
		['==', ['get', 'markerShape'], 'none'],
		1.5,
		0,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}
