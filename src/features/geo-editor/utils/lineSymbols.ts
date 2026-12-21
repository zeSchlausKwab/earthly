/**
 * Along-line repeated symbol (`lineSymbol`) and curved inline line label
 * (`labelPlacement: 'line'`) helpers shared across Editor (`LayerManager`),
 * Browse/Read (`useMapLayers`), MapPresentationV1 (`layerSpecs`), and Public
 * Map Viewer.
 *
 * Rendering strategy:
 * - MapLibre `symbol-placement: 'line'` with `icon-rotation-alignment: 'map'`
 *   and `icon-keep-upright: false` provides zoom-invariant screen-pixel spacing
 *   along curved paths without emitting thousands of GeoJSON point copies.
 * - Built-in geometric stamps (`triangle`, `semicircle`, `chevron`, `tick`,
 *   `cross`) encode `side: 'center' | 'left' | 'right'` and `alternateIcon`
 *   alternating pairs directly in analytical SDF images (`markupPatterns.ts`),
 *   so weather-front teeth sit flush on the line stroke with zero seam and
 *   perfect alternating rhythm.
 * - Adaptive contrast SDF halos (`icon-halo-color` derived from `strokeColor`
 *   luminance) keep cold fronts, warm fronts, occluded fronts, and trenches
 *   razor-sharp on both light Liberty and dark basemaps.
 * - A pure geodesic projection utility (`projectLineSymbolFeatures`) is also
 *   provided for static/non-MapLibre renderers and geometry verification.
 */

import { along, bearing, destination, length as turfLength } from '@turf/turf'
import type { Feature, LineString, MultiLineString, Point, Position } from 'geojson'
import type {
	DataDrivenPropertyValueSpecification,
	ExpressionSpecification,
	FilterSpecification,
} from 'maplibre-gl'
import {
	copyPresentationProvenanceProperties,
	PRESENTATION_PROPERTY_KEYS,
} from '../map-presentation/ids'
import {
	BUILTIN_LINE_STAMP_IDS,
	type LineSymbolSide,
	type LineSymbolStyle,
} from '../types/styleProperties'
import {
	MARKUP_STAMP_IMAGE_PREFIX,
	MARKUP_STAMP_PAIR_IMAGE_PREFIX,
	formatBuiltinStampImageId,
	formatStampPairImageId,
	isBuiltinLineStampId,
	isLineSymbolSide,
} from './markupPatterns'

export const DEFAULT_LINE_SYMBOL_SPACING_PX = 34
export const DEFAULT_LINE_SYMBOL_SIZE = 1
export const DEFAULT_INLINE_LABEL_SPACING_PX = 220

const LUCIDE_LINE_SYMBOL_SCALE = 0.34
const LUCIDE_LINE_SYMBOL_SIDE_OFFSET_PX = 16
const HALO_LUMINANCE_THRESHOLD = 160
const LIGHT_CONTRAST_HALO = 'rgba(255, 255, 255, 0.92)'
const DARK_CONTRAST_HALO = 'rgba(15, 23, 42, 0.88)'

export type LineSymbolTierId = 'dense' | 'normal' | 'wide' | 'pair'

export interface LineSymbolTierSpec {
	readonly id: LineSymbolTierId
	readonly symbolSpacing: number
}

/**
 * Spacing tiers for MapLibre `symbol-placement: 'line'` (`symbol-spacing` is a
 * layer-level constant in MapLibre, so 4 disjoint, exhaustive tiers cover tight
 * trenches/rails, standard weather fronts, wide corridors, and alternating pairs).
 */
export const LINE_SYMBOL_TIERS: readonly LineSymbolTierSpec[] = Object.freeze([
	{ id: 'dense', symbolSpacing: 18 },
	{ id: 'normal', symbolSpacing: 34 },
	{ id: 'wide', symbolSpacing: 64 },
	// Pair canvas places primary & alternate at ±13 logical px → 26px inter-stamp rhythm.
	{ id: 'pair', symbolSpacing: 52 },
])

export type InlineLineLabelTierId = 'dense' | 'normal' | 'wide'

export interface InlineLineLabelTierSpec {
	readonly id: InlineLineLabelTierId
	readonly symbolSpacing: number
}

export const INLINE_LINE_LABEL_TIERS: readonly InlineLineLabelTierSpec[] = Object.freeze([
	{ id: 'dense', symbolSpacing: 120 },
	{ id: 'normal', symbolSpacing: DEFAULT_INLINE_LABEL_SPACING_PX },
	{ id: 'wide', symbolSpacing: 360 },
])

export interface NormalizedLineSymbolStyle {
	readonly icon: string
	readonly spacingPx: number
	readonly side: LineSymbolSide
	readonly alternateIcon?: string
	readonly size: number
}

export type LineSymbolPointFeature = Feature<
	Point,
	{
		meta: 'line-symbol'
		sourceFeatureId: string
		symbolImageId: string
		symbolBearing: number
		symbolIndex: number
		symbolSize: number
		symbolSide: LineSymbolSide
		strokeColor?: string
		strokeWidth?: number
		strokeOpacity?: number
		active?: boolean
	} & Record<string, unknown>
>

function stripBuiltinPrefix(icon: string): string {
	return icon.startsWith(MARKUP_STAMP_IMAGE_PREFIX)
		? icon.slice(MARKUP_STAMP_IMAGE_PREFIX.length)
		: icon
}

/** Normalize an untrusted GeoJSON `lineSymbol` property into a clean descriptor. */
export function normalizeLineSymbolStyle(raw: unknown): NormalizedLineSymbolStyle | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
	const record = raw as Partial<LineSymbolStyle>
	if (typeof record.icon !== 'string') return null
	const icon = record.icon.trim()
	if (icon.length === 0) return null

	const spacingPx =
		typeof record.spacingPx === 'number' &&
		Number.isFinite(record.spacingPx) &&
		record.spacingPx > 0
			? record.spacingPx
			: DEFAULT_LINE_SYMBOL_SPACING_PX
	const side: LineSymbolSide = isLineSymbolSide(record.side) ? record.side : 'center'
	const alternateRaw = typeof record.alternateIcon === 'string' ? record.alternateIcon.trim() : ''
	const alternateIcon = alternateRaw.length > 0 ? alternateRaw : undefined
	const size =
		typeof record.size === 'number' && Number.isFinite(record.size) && record.size > 0
			? Math.max(0.25, Math.min(4, record.size))
			: DEFAULT_LINE_SYMBOL_SIZE

	return {
		icon,
		spacingPx,
		side,
		...(alternateIcon ? { alternateIcon } : {}),
		size,
	}
}

/**
 * Resolve the exact MapLibre style-image ID for a `lineSymbol` specification.
 * Mirrors {@link lineSymbolImageExpression} 1:1.
 */
export function resolveLineSymbolImageId(style: LineSymbolStyle): string {
	const normalized = normalizeLineSymbolStyle(style)
	if (!normalized) return formatBuiltinStampImageId('triangle', 'center')

	const primaryBare = stripBuiltinPrefix(normalized.icon)
	const altBare = normalized.alternateIcon
		? stripBuiltinPrefix(normalized.alternateIcon)
		: undefined

	if (altBare && isBuiltinLineStampId(primaryBare) && isBuiltinLineStampId(altBare)) {
		return formatStampPairImageId(primaryBare, altBare, normalized.side)
	}

	if (isBuiltinLineStampId(primaryBare)) {
		return formatBuiltinStampImageId(primaryBare, normalized.side)
	}

	if (normalized.icon.includes(':')) {
		return normalized.icon
	}

	return `${MARKUP_STAMP_IMAGE_PREFIX}${normalized.icon}`
}

export function resolveLineSymbolTier(style: LineSymbolStyle): LineSymbolTierId {
	const normalized = normalizeLineSymbolStyle(style)
	if (!normalized) return 'normal'
	const primaryBare = stripBuiltinPrefix(normalized.icon)
	const altBare = normalized.alternateIcon
		? stripBuiltinPrefix(normalized.alternateIcon)
		: undefined
	if (altBare && isBuiltinLineStampId(primaryBare) && isBuiltinLineStampId(altBare)) {
		return 'pair'
	}
	if (normalized.spacingPx < 24) return 'dense'
	if (normalized.spacingPx >= 48) return 'wide'
	return 'normal'
}

export function resolveInlineLineLabelTier(labelSpacingPx: unknown): InlineLineLabelTierId {
	const spacing =
		typeof labelSpacingPx === 'number' && Number.isFinite(labelSpacingPx) && labelSpacingPx > 0
			? labelSpacingPx
			: DEFAULT_INLINE_LABEL_SPACING_PX
	if (spacing < 160) return 'dense'
	if (spacing > 300) return 'wide'
	return 'normal'
}

export function collectRequiredLineSymbolImageIds(features: readonly Feature[]): string[] {
	const ids = new Set<string>()
	for (const feature of features) {
		const props = feature.properties as Record<string, unknown> | null | undefined
		const normalized = normalizeLineSymbolStyle(props?.lineSymbol)
		if (!normalized) continue
		ids.add(resolveLineSymbolImageId(normalized))
	}
	return [...ids]
}

// ============================================================================
// Shared MapLibre Filter & Expression Builders for `lineSymbol`
// ============================================================================

const BUILTIN_STAMP_LIST: readonly string[] = [...BUILTIN_LINE_STAMP_IDS]

function normalizedBuiltinNameExpression(
	rawExpr: ExpressionSpecification,
): ExpressionSpecification {
	const prefixLen = MARKUP_STAMP_IMAGE_PREFIX.length
	return [
		'case',
		['==', ['slice', rawExpr, 0, prefixLen], MARKUP_STAMP_IMAGE_PREFIX],
		['slice', rawExpr, prefixLen],
		rawExpr,
	]
}

function isBuiltinStampExpression(rawExpr: ExpressionSpecification): ExpressionSpecification {
	return ['in', normalizedBuiltinNameExpression(rawExpr), ['literal', BUILTIN_STAMP_LIST]]
}

function hasBuiltinPairExpression(): ExpressionSpecification {
	const iconStr: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'icon', ['get', 'lineSymbol']], ''],
	]
	const altStr: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'alternateIcon', ['get', 'lineSymbol']], ''],
	]
	return [
		'all',
		['!=', altStr, ''],
		isBuiltinStampExpression(iconStr),
		isBuiltinStampExpression(altStr),
	]
}

/** Disjoint, exhaustive filter for one of the 4 `lineSymbol` spacing tiers. */
export function lineSymbolTierFilter(
	tier: LineSymbolTierId,
	extraClauses: readonly ExpressionSpecification[] = [],
): FilterSpecification {
	const baseClauses: ExpressionSpecification[] = [
		['any', ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'MultiLineString']],
		['==', ['typeof', ['get', 'lineSymbol']], 'object'],
		['has', 'icon', ['get', 'lineSymbol']],
		['!=', ['to-string', ['coalesce', ['get', 'icon', ['get', 'lineSymbol']], '']], ''],
		...extraClauses,
	]

	const isPair = hasBuiltinPairExpression()
	if (tier === 'pair') {
		return ['all', ...baseClauses, isPair]
	}

	const spacingExpr: ExpressionSpecification = [
		'to-number',
		['coalesce', ['get', 'spacingPx', ['get', 'lineSymbol']], DEFAULT_LINE_SYMBOL_SPACING_PX],
		DEFAULT_LINE_SYMBOL_SPACING_PX,
	]

	if (tier === 'dense') {
		return ['all', ...baseClauses, ['!', isPair], ['<', spacingExpr, 24]]
	}
	if (tier === 'wide') {
		return ['all', ...baseClauses, ['!', isPair], ['>=', spacingExpr, 48]]
	}
	return ['all', ...baseClauses, ['!', isPair], ['>=', spacingExpr, 24], ['<', spacingExpr, 48]]
}

/**
 * `icon-image` expression resolving built-in single stamps, built-in paired
 * alternating stamps (`alternateIcon`), or bundled `lucide:<name>` icons.
 */
export function lineSymbolImageExpression(): DataDrivenPropertyValueSpecification<string> {
	const iconStr: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'icon', ['get', 'lineSymbol']], ''],
	]
	const altStr: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'alternateIcon', ['get', 'lineSymbol']], ''],
	]
	const sideRaw: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'side', ['get', 'lineSymbol']], 'center'],
	]
	const safeSide: ExpressionSpecification = [
		'case',
		['in', sideRaw, ['literal', ['center', 'left', 'right']]],
		sideRaw,
		'center',
	]
	const primaryBare = normalizedBuiltinNameExpression(iconStr)
	const altBare = normalizedBuiltinNameExpression(altStr)

	return [
		'case',
		hasBuiltinPairExpression(),
		['concat', MARKUP_STAMP_PAIR_IMAGE_PREFIX, primaryBare, ':', altBare, ':', safeSide],
		isBuiltinStampExpression(iconStr),
		[
			'case',
			['==', safeSide, 'center'],
			['concat', MARKUP_STAMP_IMAGE_PREFIX, primaryBare],
			['concat', MARKUP_STAMP_IMAGE_PREFIX, primaryBare, ':', safeSide],
		],
		['in', ':', iconStr],
		iconStr,
		['concat', MARKUP_STAMP_IMAGE_PREFIX, iconStr],
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

/** `icon-size` expression calibrated for both 32px built-in stamps and 48px Lucide glyphs. */
export function lineSymbolSizeExpression(options?: {
	activeBoost?: boolean
}): DataDrivenPropertyValueSpecification<number> {
	const iconStr: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'icon', ['get', 'lineSymbol']], ''],
	]
	const clampedSize: ExpressionSpecification = [
		'max',
		0.25,
		[
			'min',
			4,
			[
				'to-number',
				['coalesce', ['get', 'size', ['get', 'lineSymbol']], DEFAULT_LINE_SYMBOL_SIZE],
				DEFAULT_LINE_SYMBOL_SIZE,
			],
		],
	]
	const base: ExpressionSpecification = [
		'*',
		clampedSize,
		['case', ['in', 'lucide:', iconStr], LUCIDE_LINE_SYMBOL_SCALE, 1],
	]
	if (!options?.activeBoost) {
		return base as unknown as DataDrivenPropertyValueSpecification<number>
	}
	return [
		'case',
		['==', ['get', 'active'], true],
		['*', base, 1.15],
		base,
	] as unknown as DataDrivenPropertyValueSpecification<number>
}

/**
 * `icon-offset` expression: built-in SDF stamps already bake flush side
 * geometry into the bitmap (`[0, 0]`); external `lucide:*` icons offset cleanly
 * to the left or right of the line.
 */
export function lineSymbolOffsetExpression(): DataDrivenPropertyValueSpecification<
	[number, number]
> {
	const iconStr: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'icon', ['get', 'lineSymbol']], ''],
	]
	const sideRaw: ExpressionSpecification = [
		'to-string',
		['coalesce', ['get', 'side', ['get', 'lineSymbol']], 'center'],
	]
	return [
		'case',
		['in', 'lucide:', iconStr],
		[
			'match',
			sideRaw,
			'right',
			['literal', [0, LUCIDE_LINE_SYMBOL_SIDE_OFFSET_PX]],
			'left',
			['literal', [0, -LUCIDE_LINE_SYMBOL_SIDE_OFFSET_PX]],
			['literal', [0, 0]],
		],
		['literal', [0, 0]],
	] as unknown as DataDrivenPropertyValueSpecification<[number, number]>
}

export function lineSymbolColorExpression(options?: {
	defaultColor?: string
	activeColor?: string
}): DataDrivenPropertyValueSpecification<string> {
	const defaultColor = options?.defaultColor ?? '#1d4ed8'
	const base: ExpressionSpecification = [
		'coalesce',
		['get', 'strokeColor'],
		['get', 'color'],
		defaultColor,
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

/**
 * Adaptive SDF halo color derived from the resolved stroke luminance so dark
 * and saturated fronts (`#2563eb`, `#dc2626`, `#7c3aed`) get a crisp white halo
 * while bright lines on dark basemaps (`#fbbf24`, `#38bdf8`, `#ffffff`) get a
 * dark slate halo.
 */
export function lineSymbolHaloColorExpression(options?: {
	defaultColor?: string
	activeColor?: string
}): DataDrivenPropertyValueSpecification<string> {
	const defaultColor = options?.defaultColor ?? '#1d4ed8'
	const resolvedStroke: ExpressionSpecification = options?.activeColor
		? [
				'case',
				['==', ['get', 'active'], true],
				options.activeColor,
				['coalesce', ['get', 'strokeColor'], ['get', 'color'], defaultColor],
			]
		: ['coalesce', ['get', 'strokeColor'], ['get', 'color'], defaultColor]

	const rgba: ExpressionSpecification = ['to-rgba', ['to-color', resolvedStroke]]
	const channel = (index: number): ExpressionSpecification => ['at', index, ['var', 'line_sym_rgb']]
	const luminance: ExpressionSpecification = [
		'+',
		['*', channel(0), 0.299],
		['*', channel(1), 0.587],
		['*', channel(2), 0.114],
	]

	return [
		'let',
		'line_sym_rgb',
		rgba,
		['case', ['>', luminance, HALO_LUMINANCE_THRESHOLD], DARK_CONTRAST_HALO, LIGHT_CONTRAST_HALO],
	] as unknown as DataDrivenPropertyValueSpecification<string>
}

// ============================================================================
// Shared MapLibre Filters for Curved Inline Line Labels (`labelPlacement: 'line'`)
// ============================================================================

/** Filter for centroid / line-center line labels (excludes `labelPlacement === 'line'`). */
export function lineCenterLabelFilter(
	extraClauses: readonly ExpressionSpecification[] = [],
): FilterSpecification {
	return [
		'all',
		['has', 'label'],
		['any', ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'MultiLineString']],
		['!=', ['get', 'labelPlacement'], 'line'],
		...extraClauses,
	]
}

/** Disjoint, exhaustive filter for one of the 3 curved inline line label spacing tiers. */
export function inlineLineLabelTierFilter(
	tier: InlineLineLabelTierId,
	extraClauses: readonly ExpressionSpecification[] = [],
): FilterSpecification {
	const baseClauses: ExpressionSpecification[] = [
		['has', 'label'],
		['any', ['==', ['geometry-type'], 'LineString'], ['==', ['geometry-type'], 'MultiLineString']],
		['==', ['get', 'labelPlacement'], 'line'],
		...extraClauses,
	]

	const spacingExpr: ExpressionSpecification = [
		'to-number',
		['coalesce', ['get', 'labelSpacingPx'], DEFAULT_INLINE_LABEL_SPACING_PX],
		DEFAULT_INLINE_LABEL_SPACING_PX,
	]

	if (tier === 'dense') {
		return ['all', ...baseClauses, ['<', spacingExpr, 160]]
	}
	if (tier === 'wide') {
		return ['all', ...baseClauses, ['>', spacingExpr, 300]]
	}
	return ['all', ...baseClauses, ['>=', spacingExpr, 160], ['<=', spacingExpr, 300]]
}

// ============================================================================
// Optional Pure Geodesic Point Sampler (for static exporters & geometry tests)
// ============================================================================

function normalizeBearing(degrees: number): number {
	const mod = ((degrees % 360) + 360) % 360
	return mod === 360 ? 0 : mod
}

function resolveSingleStampImageId(icon: string, side: LineSymbolSide): string {
	const bare = stripBuiltinPrefix(icon)
	if (isBuiltinLineStampId(bare)) {
		return formatBuiltinStampImageId(bare, side)
	}
	return icon.includes(':') ? icon : `${MARKUP_STAMP_IMAGE_PREFIX}${icon}`
}

/**
 * Project a LineString or MultiLineString carrying `properties.lineSymbol` into
 * oriented geodesic Point features spaced every `spacingMeters`, alternating
 * between `icon` and `alternateIcon` when configured and optionally offsetting
 * perpendicularly for `side: 'left' | 'right'`.
 */
export function projectLineSymbolFeatures(
	feature: Feature<LineString | MultiLineString>,
	options?: { spacingMeters?: number; sideOffsetMeters?: number },
): LineSymbolPointFeature[] {
	const properties = feature.properties as Record<string, unknown> | null | undefined
	const style = normalizeLineSymbolStyle(properties?.lineSymbol)
	if (!style) return []

	const spacingMeters =
		options?.spacingMeters && Number.isFinite(options.spacingMeters) && options.spacingMeters > 0
			? options.spacingMeters
			: style.spacingPx * 25
	const sideOffsetMeters =
		options?.sideOffsetMeters && Number.isFinite(options.sideOffsetMeters)
			? Math.max(0, options.sideOffsetMeters)
			: 0

	const sourceFeatureId = String(properties?.featureId ?? feature.id ?? properties?.id ?? 'line')
	const sourceRenderId = properties?.[PRESENTATION_PROPERTY_KEYS.renderId]
	const baseId = typeof sourceRenderId === 'string' ? sourceRenderId : sourceFeatureId
	const lines: Position[][] =
		feature.geometry.type === 'LineString'
			? [feature.geometry.coordinates]
			: feature.geometry.coordinates

	const result: LineSymbolPointFeature[] = []

	lines.forEach((coordinates, lineIndex) => {
		if (coordinates.length < 2) return
		const lineFeature: Feature<LineString> = {
			type: 'Feature',
			geometry: { type: 'LineString', coordinates },
			properties: {},
		}
		const totalKm = turfLength(lineFeature, { units: 'kilometers' })
		const spacingKm = spacingMeters / 1000
		if (!Number.isFinite(totalKm) || totalKm <= 0 || spacingKm <= 0) return

		const sampleDeltaKm = Math.min(totalKm * 0.05, Math.max(spacingKm * 0.05, 0.0005))
		let symbolIndex = 0
		for (let distKm = spacingKm * 0.5; distKm < totalKm; distKm += spacingKm) {
			const samplePoint = along(lineFeature, distKm, { units: 'kilometers' })
			const prevPoint = along(lineFeature, Math.max(0, distKm - sampleDeltaKm), {
				units: 'kilometers',
			})
			const nextPoint = along(lineFeature, Math.min(totalKm, distKm + sampleDeltaKm), {
				units: 'kilometers',
			})
			const tangentBearing = normalizeBearing(bearing(prevPoint, nextPoint))

			let pointCoords = samplePoint.geometry.coordinates
			if (sideOffsetMeters > 0 && style.side !== 'center') {
				const normalBearing = normalizeBearing(tangentBearing + (style.side === 'right' ? 90 : -90))
				pointCoords = destination(samplePoint, sideOffsetMeters / 1000, normalBearing, {
					units: 'kilometers',
				}).geometry.coordinates
			}

			const activeIcon =
				style.alternateIcon && symbolIndex % 2 === 1 ? style.alternateIcon : style.icon
			const pointId = `${baseId}:line-symbol:${lineIndex}:${symbolIndex}`

			result.push({
				type: 'Feature',
				id: pointId,
				geometry: { type: 'Point', coordinates: pointCoords },
				properties: {
					meta: 'line-symbol',
					sourceFeatureId,
					...(properties?.featureId != null ? { featureId: properties.featureId } : {}),
					...(properties?.datasetId != null ? { datasetId: properties.datasetId } : {}),
					...(properties?.sourceEventId != null ? { sourceEventId: properties.sourceEventId } : {}),
					strokeColor:
						typeof properties?.strokeColor === 'string' ? properties.strokeColor : undefined,
					strokeWidth:
						typeof properties?.strokeWidth === 'number' ? properties.strokeWidth : undefined,
					strokeOpacity:
						typeof properties?.strokeOpacity === 'number' ? properties.strokeOpacity : undefined,
					active: properties?.active === true ? true : undefined,
					...copyPresentationProvenanceProperties(properties),
					...(typeof sourceRenderId === 'string'
						? { [PRESENTATION_PROPERTY_KEYS.renderId]: pointId }
						: {}),
					symbolImageId: resolveSingleStampImageId(activeIcon, style.side),
					symbolBearing: tangentBearing,
					symbolIndex,
					symbolSize: style.size,
					symbolSide: style.side,
				},
			})

			symbolIndex += 1
		}
	})

	return result
}

export function collectLineSymbolFeatures(
	features: readonly Feature[],
	options?: { spacingMeters?: number; sideOffsetMeters?: number },
): LineSymbolPointFeature[] {
	return features.flatMap((feature) => {
		if (feature.geometry?.type !== 'LineString' && feature.geometry?.type !== 'MultiLineString') {
			return []
		}
		return projectLineSymbolFeatures(feature as Feature<LineString | MultiLineString>, options)
	})
}
