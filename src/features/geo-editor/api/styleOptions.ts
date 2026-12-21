/**
 * Per-feature style + metadata options for parametric primitives (UAT gap-closure).
 *
 * `authoring.circle` / `authoring.buffer` build a turf geometry with EMPTY
 * properties by default. Before this module, any `fill`/`stroke`/`color`/`name`
 * the caller (the AI, via `run_code`) passed was SILENTLY DROPPED — the model
 * drew 15 circles and could not color them, with no error to self-correct from.
 *
 * This module is the single normalize-and-validate seam that maps a forgiving,
 * model-reached-for option set onto the EXACT property keys the editor's renderer
 * honors (see `core/managers/LayerManager.ts`):
 *   - polygon fill:   `fillColor` | `color`            → fill-color
 *   - polygon/line:   `strokeColor` | `color`          → line-color
 *   - point:          `color`                          → circle-color
 *   - polygon fill:   `fillOpacity`                    → fill-opacity   (0..1)
 *   - line:           `strokeOpacity`                  → line-opacity   (0..1)
 *   - line/point:     `strokeWidth`                    → line/circle stroke width
 *   - point:          `radius`                         → circle-radius
 *   - point icon:     `displayIcon` (`lucide:<name>` | `emoji:<shortcode>` | `blossom:<sha256>`) → icon-image
 *   - feature label:  `label`                          → text-field
 *   - metadata:       `name` / `description`           → preserved (not rendered)
 *
 * Forgiving aliases the model is likely to reach for are normalized to the
 * canonical keys: `fill`→`fillColor`, `stroke`→`strokeColor`, `width`→
 * `strokeWidth`, `opacity`→`fillOpacity`. UNKNOWN options are REJECTED with a
 * clear, catchable error listing the accepted names so the model self-corrects
 * through the existing ToolError/retry loop instead of producing unstyled output.
 *
 * V5-style value validation (mirrors `primitives.ts`): colors must be strings,
 * opacities must be finite numbers in [0,1], widths/radii must be finite > 0.
 * Garbage is rejected, never injected into `properties`.
 */

import { BLOSSOM_SHA256_RE, CUSTOM_SHORTCODE_RE } from '@/lib/geo/symbolPacks'
import {
	BLOSSOM_NAMESPACE,
	BUNDLED_DISPLAY_ICON_IDS,
	EMOJI_NAMESPACE,
	isValidDisplayIcon,
	validateDisplayIconValue,
} from '../icons/displayIcon'
import {
	BUILTIN_LINE_STAMP_IDS,
	FILL_PATTERNS,
	LABEL_PLACEMENTS,
	LINE_SYMBOL_SIDES,
	MARKER_SHAPES,
	type FillPattern,
	type LabelPlacement,
	type LineSymbolSide,
	type LineSymbolStyle,
	type MarkerShape,
} from '../types/styleProperties'

export type {
	BuiltinLineStampId,
	FillPattern,
	LabelPlacement,
	LineSymbolSide,
	LineSymbolStyle,
	MarkerShape,
} from '../types/styleProperties'

/** Normalized value type produced by {@link normalizeStyleOptions}. */
export type NormalizedStyleValue = string | number | boolean | LineSymbolStyle

/** Thrown when a style/metadata option is unknown or has an invalid value. */
export class InvalidStyleOptionError extends Error {
	constructor(message: string) {
		super(message)
		this.name = 'InvalidStyleOptionError'
	}
}

/**
 * Canonical per-feature style + metadata keys the renderer honors. The accepted
 * option set is these keys PLUS the forgiving aliases below.
 */
export const CANONICAL_STYLE_KEYS = [
	'color',
	'fillColor',
	'strokeColor',
	'fillOpacity',
	'strokeOpacity',
	'strokeWidth',
	'radius',
	'lineDash',
	'arrowStart',
	'arrowEnd',
	'label',
	'displayIcon',
	'fillPattern',
	'labelPlacement',
	'labelSpacingPx',
	'lineSymbol',
	'markerShape',
	'iconRotation',
	'name',
	'description',
] as const

/** Forgiving aliases → canonical key (model-reached-for CSS-ish names). */
const STYLE_ALIASES: Record<string, (typeof CANONICAL_STYLE_KEYS)[number]> = {
	fill: 'fillColor',
	stroke: 'strokeColor',
	width: 'strokeWidth',
	opacity: 'fillOpacity',
}

/** Canonical keys whose value must be a non-empty string color. */
const COLOR_KEYS = new Set(['color', 'fillColor', 'strokeColor'])
/** Canonical keys whose value must be a finite number in [0,1]. */
const OPACITY_KEYS = new Set(['fillOpacity', 'strokeOpacity'])
/** Canonical keys whose value must be a finite number > 0. */
const POSITIVE_NUMBER_KEYS = new Set(['strokeWidth', 'radius', 'labelSpacingPx'])
/** Canonical keys whose value must be a string (metadata / label). */
const STRING_KEYS = new Set(['label', 'name', 'description'])
const LINE_DASH_KEYS = new Set(['lineDash'])
const BOOLEAN_KEYS = new Set(['arrowStart', 'arrowEnd'])
const FILL_PATTERN_SET = new Set<string>(FILL_PATTERNS)
const LABEL_PLACEMENT_SET = new Set<string>(LABEL_PLACEMENTS)
const BUILTIN_LINE_STAMP_SET = new Set<string>(BUILTIN_LINE_STAMP_IDS)
const LINE_SYMBOL_SIDE_SET = new Set<string>(LINE_SYMBOL_SIDES)
const MARKER_SHAPE_SET = new Set<string>(MARKER_SHAPES)
const LINE_SYMBOL_KEYS = new Set(['icon', 'spacingPx', 'side', 'alternateIcon', 'size'])

/**
 * Style + metadata options accepted by `makeCircle` / `makeBuffer` (alongside
 * `units` / `steps`). All optional; aliases are accepted at runtime too.
 */
export interface FeatureStyleOptions {
	/** Single color applied to fill (polygon) / stroke (line) / point as relevant. */
	color?: string
	/** Polygon fill color (overrides `color` for fill). Alias: `fill`. */
	fillColor?: string
	/** Line / point stroke color (overrides `color` for stroke). Alias: `stroke`. */
	strokeColor?: string
	/** Polygon fill opacity, 0..1. Alias: `opacity`. */
	fillOpacity?: number
	/** Line stroke opacity, 0..1. */
	strokeOpacity?: number
	/** Line / point stroke width, > 0. Alias: `width`. */
	strokeWidth?: number
	/** Point radius (px), > 0. */
	radius?: number
	/** Line pattern. */
	lineDash?: 'solid' | 'dashed' | 'dotted'
	/** Render an outward-facing arrowhead at the line start. */
	arrowStart?: boolean
	/** Render an arrowhead at the line end. */
	arrowEnd?: boolean
	/** Feature label text rendered on the map. */
	label?: string
	/**
	 * Point icon id: bundled `lucide:<name>` (e.g. `lucide:anchor`), map-local
	 * NIP-30 `emoji:<shortcode>`, or content-addressed `blossom:<64-hex-sha256>`.
	 * Renders the point as an icon instead of a plain circle.
	 */
	displayIcon?: string
	/** Procedural polygon fill pattern (`'solid' | 'hatch' | 'crosshatch' | 'dots'`). */
	fillPattern?: FillPattern
	/** LineString label placement (`'centroid' | 'line'`). */
	labelPlacement?: LabelPlacement
	/** Pixel spacing between repeated along-line labels (> 0). */
	labelSpacingPx?: number
	/** Repeated along-line symbol stamp or icon (weather fronts, trenches, rails). */
	lineSymbol?: LineSymbolStyle
	/** Point backing geometry shape (`'circle' | 'square' | 'rect' | 'none'`). */
	markerShape?: MarkerShape
	/** Clockwise rotation in degrees applied to `displayIcon` / shaped markers (finite number). */
	iconRotation?: number
	/** Metadata: feature name (not rendered). */
	name?: string
	/** Metadata: feature description (not rendered). */
	description?: string
}

/** Aliases accepted at runtime in addition to the canonical keys. */
const ALIAS_OPTION_KEYS = Object.keys(STYLE_ALIASES)

const ACCEPTED_OPTION_NAMES = [...CANONICAL_STYLE_KEYS, ...ALIAS_OPTION_KEYS]
const ACCEPTED_OPTION_SET = new Set<string>(ACCEPTED_OPTION_NAMES)

/** True when `key` is a canonical style/metadata key or one of its forgiving aliases. */
export function isStyleOptionKey(key: string): boolean {
	return ACCEPTED_OPTION_SET.has(key)
}

/**
 * Option keys that belong to the primitive itself (NOT style) — they are
 * consumed by `makeCircle`/`makeBuffer` and must not be treated as unknown.
 */
const RESERVED_PRIMITIVE_KEYS = new Set(['units', 'steps'])

/** True when `value` is a built-in line stamp or valid displayIcon (`lucide:`, `emoji:`, `blossom:`). */
export function isValidLineSymbolIcon(value: unknown): boolean {
	return (
		typeof value === 'string' && (BUILTIN_LINE_STAMP_SET.has(value) || isValidDisplayIcon(value))
	)
}

export { isValidDisplayIcon }

function validateLineSymbolIcon(value: unknown, field: 'icon' | 'alternateIcon'): string {
	if (typeof value !== 'string' || value.length === 0) {
		throw new InvalidStyleOptionError(
			`Style option 'lineSymbol.${field}' must be a built-in stamp (${BUILTIN_LINE_STAMP_IDS.join(', ')}), bundled 'lucide:<name>', 'emoji:<shortcode>', or 'blossom:<64-hex-sha256>' icon id (got ${String(value)}).`,
		)
	}
	if (isValidLineSymbolIcon(value)) {
		return value
	}
	if (value.startsWith('lucide:')) {
		throw new InvalidStyleOptionError(
			`Unknown lineSymbol.${field} '${value}'. Accepted built-in stamps: ${BUILTIN_LINE_STAMP_IDS.join(', ')}. Accepted lucide icons: ${BUNDLED_DISPLAY_ICON_IDS.join(', ')}.`,
		)
	}
	if (value.startsWith(`${EMOJI_NAMESPACE}:`)) {
		throw new InvalidStyleOptionError(
			`Invalid lineSymbol.${field} shortcode '${value}'. Shortcodes after '${EMOJI_NAMESPACE}:' must match ${CUSTOM_SHORTCODE_RE.toString()} (1-48 lowercase alphanumeric, '_' or '-' characters).`,
		)
	}
	if (value.startsWith(`${BLOSSOM_NAMESPACE}:`)) {
		throw new InvalidStyleOptionError(
			`Invalid lineSymbol.${field} Blossom hash '${value}'. Values after '${BLOSSOM_NAMESPACE}:' must be a 64-character lowercase hexadecimal SHA-256 hash (${BLOSSOM_SHA256_RE.toString()}).`,
		)
	}
	throw new InvalidStyleOptionError(
		`Invalid lineSymbol.${field} '${value}'. Use a built-in stamp (${BUILTIN_LINE_STAMP_IDS.join(', ')}), bundled 'lucide:<name>', 'emoji:<shortcode>', or 'blossom:<64-hex-sha256>' icon id (e.g. 'lucide:anchor'). Raw icon URLs are not allowed directly; register custom symbols via NIP-30 emoji tags or Blossom SHA-256 hashes.`,
	)
}

function validateLineSymbolValue(value: unknown): LineSymbolStyle {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new InvalidStyleOptionError(
			`Style option 'lineSymbol' must be an object { icon, spacingPx?, side?, alternateIcon?, size? } (got ${String(value)}).`,
		)
	}
	const record = value as Record<string, unknown>
	for (const key of Object.keys(record)) {
		if (!LINE_SYMBOL_KEYS.has(key)) {
			throw new InvalidStyleOptionError(
				`Unknown lineSymbol option '${key}'. Accepted keys: icon, spacingPx, side, alternateIcon, size.`,
			)
		}
	}

	const icon = validateLineSymbolIcon(record.icon, 'icon')
	const normalized: LineSymbolStyle = { icon }

	if (record.spacingPx !== undefined) {
		if (
			typeof record.spacingPx !== 'number' ||
			!Number.isFinite(record.spacingPx) ||
			record.spacingPx <= 0
		) {
			throw new InvalidStyleOptionError(
				`Style option 'lineSymbol.spacingPx' must be a finite number greater than 0 (got ${String(record.spacingPx)}).`,
			)
		}
		normalized.spacingPx = record.spacingPx
	}

	if (record.side !== undefined) {
		if (typeof record.side !== 'string' || !LINE_SYMBOL_SIDE_SET.has(record.side)) {
			throw new InvalidStyleOptionError(
				`Style option 'lineSymbol.side' must be 'center', 'left', or 'right' (got ${String(record.side)}).`,
			)
		}
		normalized.side = record.side as LineSymbolSide
	}

	if (record.alternateIcon !== undefined) {
		normalized.alternateIcon = validateLineSymbolIcon(record.alternateIcon, 'alternateIcon')
	}

	if (record.size !== undefined) {
		if (typeof record.size !== 'number' || !Number.isFinite(record.size) || record.size <= 0) {
			throw new InvalidStyleOptionError(
				`Style option 'lineSymbol.size' must be a finite number greater than 0 (got ${String(record.size)}).`,
			)
		}
		normalized.size = record.size
	}

	return normalized
}

function validateValue(canonicalKey: string, value: unknown): NormalizedStyleValue {
	if (canonicalKey === 'displayIcon') {
		// Namespaced icon id — bundled `lucide:<name>`, map-local NIP-30
		// `emoji:<shortcode>`, or content-addressed `blossom:<64-hex-sha256>`.
		// Raw URLs and invalid shortcodes/hashes are rejected with self-correcting errors.
		try {
			return validateDisplayIconValue(value)
		} catch (error) {
			throw new InvalidStyleOptionError(error instanceof Error ? error.message : String(error))
		}
	}
	if (canonicalKey === 'fillPattern') {
		if (typeof value !== 'string' || !FILL_PATTERN_SET.has(value)) {
			throw new InvalidStyleOptionError(
				`Style option 'fillPattern' must be one of ${FILL_PATTERNS.map((v) => `'${v}'`).join(', ')} (got ${String(value)}).`,
			)
		}
		return value
	}
	if (canonicalKey === 'labelPlacement') {
		if (typeof value !== 'string' || !LABEL_PLACEMENT_SET.has(value)) {
			throw new InvalidStyleOptionError(
				`Style option 'labelPlacement' must be 'centroid' or 'line' (got ${String(value)}).`,
			)
		}
		return value
	}
	if (canonicalKey === 'lineSymbol') {
		return validateLineSymbolValue(value)
	}
	if (canonicalKey === 'markerShape') {
		if (typeof value !== 'string' || !MARKER_SHAPE_SET.has(value)) {
			throw new InvalidStyleOptionError(
				`Style option 'markerShape' must be one of ${MARKER_SHAPES.map((v) => `'${v}'`).join(', ')} (got ${String(value)}).`,
			)
		}
		return value
	}
	if (canonicalKey === 'iconRotation') {
		if (typeof value !== 'number' || !Number.isFinite(value)) {
			throw new InvalidStyleOptionError(
				`Style option 'iconRotation' must be a finite number (got ${String(value)}).`,
			)
		}
		return value
	}
	if (COLOR_KEYS.has(canonicalKey) || STRING_KEYS.has(canonicalKey)) {
		if (typeof value !== 'string' || value.length === 0) {
			throw new InvalidStyleOptionError(
				`Style option '${canonicalKey}' must be a non-empty string (got ${String(value)}).`,
			)
		}
		return value
	}
	if (OPACITY_KEYS.has(canonicalKey)) {
		if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
			throw new InvalidStyleOptionError(
				`Style option '${canonicalKey}' must be a number in [0,1] (got ${String(value)}).`,
			)
		}
		return value
	}
	if (POSITIVE_NUMBER_KEYS.has(canonicalKey)) {
		if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
			throw new InvalidStyleOptionError(
				`Style option '${canonicalKey}' must be a finite number greater than 0 (got ${String(value)}).`,
			)
		}
		return value
	}
	if (LINE_DASH_KEYS.has(canonicalKey)) {
		if (value !== 'solid' && value !== 'dashed' && value !== 'dotted') {
			throw new InvalidStyleOptionError(
				`Style option '${canonicalKey}' must be 'solid', 'dashed', or 'dotted' (got ${String(value)}).`,
			)
		}
		return value
	}
	if (BOOLEAN_KEYS.has(canonicalKey)) {
		if (typeof value !== 'boolean') {
			throw new InvalidStyleOptionError(
				`Style option '${canonicalKey}' must be a boolean (got ${String(value)}).`,
			)
		}
		return value
	}
	// Should be unreachable: every canonical key is in exactly one validator set.
	throw new InvalidStyleOptionError(`Unsupported style option '${canonicalKey}'.`)
}

/**
 * Normalize + validate a forgiving style/metadata option bag into the editor's
 * canonical renderer property keys.
 *
 * - `units` / `steps` are ignored here (consumed by the primitive).
 * - Aliases (`fill`/`stroke`/`width`/`opacity`) are mapped to canonical keys.
 * - `undefined` values are skipped (so spreading partial option objects is safe).
 * - Any other key throws {@link InvalidStyleOptionError} listing accepted names,
 *   so the model self-corrects instead of silently producing unstyled geometry.
 * - Each accepted value is V5-validated; garbage throws rather than being injected.
 *
 * Returns a plain `properties` patch (possibly empty) ready to merge onto the
 * created feature BEFORE it flows through `addFeature` → `runInterceptors`.
 */
export function normalizeStyleOptions(
	options: Record<string, unknown> = {},
): Record<string, NormalizedStyleValue> {
	const out: Record<string, NormalizedStyleValue> = {}

	for (const [rawKey, value] of Object.entries(options)) {
		if (RESERVED_PRIMITIVE_KEYS.has(rawKey)) continue
		if (value === undefined) continue

		const canonicalKey = STYLE_ALIASES[rawKey] ?? rawKey
		if (!(CANONICAL_STYLE_KEYS as readonly string[]).includes(canonicalKey)) {
			throw new InvalidStyleOptionError(
				`Unknown option '${rawKey}'. Accepted options: ${ACCEPTED_OPTION_NAMES.join(', ')}, units, steps.`,
			)
		}

		// Later canonical key wins if both an alias and the canonical key are
		// supplied (e.g. `fill` then `fillColor`) — last writer in iteration order.
		out[canonicalKey] = validateValue(canonicalKey, value)
	}

	return out
}
