// ============================================================================
// Geometry Types
// ============================================================================

export type GeometryCategory = 'Point' | 'LineString' | 'Polygon'

export const FILL_PATTERNS = ['solid', 'hatch', 'crosshatch', 'dots'] as const
export type FillPattern = (typeof FILL_PATTERNS)[number]

export const LABEL_PLACEMENTS = ['centroid', 'line'] as const
export type LabelPlacement = (typeof LABEL_PLACEMENTS)[number]

export const BUILTIN_LINE_STAMP_IDS = [
	'triangle',
	'semicircle',
	'chevron',
	'tick',
	'cross',
] as const
export type BuiltinLineStampId = (typeof BUILTIN_LINE_STAMP_IDS)[number]

export const LINE_SYMBOL_SIDES = ['center', 'left', 'right'] as const
export type LineSymbolSide = (typeof LINE_SYMBOL_SIDES)[number]

export interface LineSymbolStyle {
	icon: BuiltinLineStampId | string
	spacingPx?: number
	side?: LineSymbolSide
	alternateIcon?: BuiltinLineStampId | string
	size?: number
}

export const MARKER_SHAPES = ['circle', 'square', 'rect', 'none'] as const
export type MarkerShape = (typeof MARKER_SHAPES)[number]

// ============================================================================
// Style Properties by Geometry Type
// ============================================================================

export interface PointStyleProperties {
	color: string
	strokeColor: string
	strokeWidth: number
	radius: number
	label?: string
	/**
	 * Namespaced icon id rendered as an automatically contrasted glyph on a
	 * `color`-filled backing disc with a `strokeColor` ring. Phase 1 accepts
	 * only bundled Lucide ids (`lucide:<name>`, e.g. `lucide:anchor`) — see
	 * `src/features/geo-editor/icons/`. The namespace keeps the value
	 * forward-compatible with remote URL icons in a later phase.
	 */
	displayIcon?: string
	/** Optional point backing geometry shape (default `'circle'`). */
	markerShape?: MarkerShape
	/** Optional clockwise rotation in degrees applied to `displayIcon` / shaped markers. */
	iconRotation?: number
}

export interface LineStringStyleProperties {
	strokeColor: string
	strokeWidth: number
	strokeOpacity: number
	lineDash: 'solid' | 'dashed' | 'dotted'
	arrowStart: boolean
	arrowEnd: boolean
	label?: string
	/** Label placement strategy (`'centroid'` default, or `'line'` for curved along-line labels). */
	labelPlacement?: LabelPlacement
	/** Pixel spacing between repeated along-line labels when `labelPlacement === 'line'`. */
	labelSpacingPx?: number
	/** Repeated geometric stamp or icon placed along the line (weather fronts, trenches, rails). */
	lineSymbol?: LineSymbolStyle
}

export interface PolygonStyleProperties {
	fillColor: string
	fillOpacity: number
	strokeColor: string
	strokeWidth: number
	label?: string
	/** Optional procedural fill pattern (default `'solid'`). */
	fillPattern?: FillPattern
}

export type StyleProperties =
	| PointStyleProperties
	| LineStringStyleProperties
	| PolygonStyleProperties

// Union of all possible style property keys
export type StylePropertyKey =
	| keyof PointStyleProperties
	| keyof LineStringStyleProperties
	| keyof PolygonStyleProperties

// ============================================================================
// Style Property Keys (for filtering from custom properties)
// ============================================================================

export const STYLE_PROPERTY_KEYS: StylePropertyKey[] = [
	'color',
	'strokeColor',
	'strokeWidth',
	'radius',
	'fillColor',
	'fillOpacity',
	'strokeOpacity',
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
]

export function isStyleProperty(key: string): key is StylePropertyKey {
	return STYLE_PROPERTY_KEYS.includes(key as StylePropertyKey)
}

// ============================================================================
// Default Style Values
// ============================================================================

export const DEFAULT_POINT_STYLE: PointStyleProperties = {
	color: '#1d4ed8',
	strokeColor: '#ffffff',
	strokeWidth: 2,
	radius: 6,
}

export const DEFAULT_LINESTRING_STYLE: LineStringStyleProperties = {
	strokeColor: '#1d4ed8',
	strokeWidth: 2,
	strokeOpacity: 1,
	lineDash: 'solid',
	arrowStart: false,
	arrowEnd: false,
}

export const DEFAULT_POLYGON_STYLE: PolygonStyleProperties = {
	fillColor: '#1d4ed8',
	fillOpacity: 0.15,
	strokeColor: '#1d4ed8',
	strokeWidth: 2,
}

export function getDefaultStyles(geometryType: GeometryCategory | string): StyleProperties {
	switch (geometryType) {
		case 'Point':
		case 'MultiPoint':
			return { ...DEFAULT_POINT_STYLE }
		case 'LineString':
		case 'MultiLineString':
			return { ...DEFAULT_LINESTRING_STYLE }
		case 'Polygon':
		case 'MultiPolygon':
			return { ...DEFAULT_POLYGON_STYLE }
		default:
			return { ...DEFAULT_POLYGON_STYLE }
	}
}

export function getGeometryCategory(geometryType: string): GeometryCategory {
	if (geometryType === 'Point' || geometryType === 'MultiPoint') return 'Point'
	if (geometryType === 'LineString' || geometryType === 'MultiLineString') return 'LineString'
	return 'Polygon'
}

// ============================================================================
// Line Dash Patterns for MapLibre
// ============================================================================

export const LINE_DASH_PATTERNS: Record<LineStringStyleProperties['lineDash'], number[]> = {
	solid: [],
	dashed: [4, 2],
	dotted: [1, 2],
}
