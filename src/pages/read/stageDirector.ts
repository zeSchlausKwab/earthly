import {
	bearing as turfBearing,
	destination as turfDestination,
	distance as turfDistance,
	length as turfLength,
	lineSliceAlong,
	midpoint as turfMidpoint,
} from '@turf/turf'
import type {
	Feature,
	FeatureCollection,
	Geometry,
	GeometryCollection,
	LineString,
	MultiLineString,
	MultiPolygon,
	Point,
	Polygon,
	Position,
} from 'geojson'
import type * as maplibregl from 'maplibre-gl'
import {
	buildCurvedArrowFeature,
	buildDimensionBracketFeature,
	buildGeodesicCircleFeature,
	buildRangeRingLabels,
	buildRangeRingsFeature,
	buildSpotlightMaskFeature,
	DEFAULT_SPOTLIGHT_DIM_OPACITY,
	formatGeodesicDistance,
	MAX_MARKUP_RADIUS_METERS,
	type MarkupDistanceUnit,
} from '@/features/geo-editor/utils/markupGeometry'
import type { BasemapStyleId } from '@/lib/basemap'
import type { MapPresentationCameraV1 } from '@/lib/map-presentation'
import type { MapBackground } from '@/lib/satellite'
import {
	blendColorTowardWhite,
	ensureStageMarkupIconImages,
	isStageMarkupIconName,
	resolveStageIconPalette,
	STAGE_MARKUP_ICON_NAMES,
	STAGE_MARKUP_ICON_SVGS,
	stageMarkupIconImageId,
	type StageMarkupIconName,
} from './stageMarkupIcons'

export { STAGE_MARKUP_ICON_NAMES, STAGE_MARKUP_ICON_SVGS, type StageMarkupIconName }

const STAGE_ROUTE_SOURCE_ID = 'earthly-stage-route-overlay'
const STAGE_ROUTE_GLOW_LAYER_ID = 'earthly-stage-route-glow'
const STAGE_ROUTE_CASING_LAYER_ID = 'earthly-stage-route-casing'
const STAGE_ROUTE_LINE_LAYER_ID = 'earthly-stage-route-line'
const STAGE_ROUTE_HEAD_SOURCE_ID = 'earthly-stage-route-head'
const STAGE_ROUTE_HEAD_HALO_LAYER_ID = 'earthly-stage-route-head-halo'
const STAGE_ROUTE_HEAD_DOT_LAYER_ID = 'earthly-stage-route-head-dot'
const STAGE_ROUTE_HEAD_ARROW_LAYER_ID = 'earthly-stage-route-head-arrow'
/** Matches `LINE_ARROW_IMAGE_ID` registered synchronously by `PureGeoMap`. */
const STAGE_ARROW_IMAGE_ID = 'earthly:line-arrowhead'
const STAGE_FALLBACK_TEXT_FONT = ['Open Sans Regular', 'Arial Unicode MS Regular'] as const

export const STAGE_MARKUP_FILL_SOURCE_ID = 'earthly-stage-markup-fill-source'
export const STAGE_MARKUP_GLOW_SOURCE_ID = 'earthly-stage-markup-glow-source'
export const STAGE_MARKUP_LINE_SOURCE_ID = 'earthly-stage-markup-line-source'
export const STAGE_MARKUP_ARROWS_SOURCE_ID = 'earthly-stage-markup-arrows-source'
export const STAGE_MARKUP_ICONS_SOURCE_ID = 'earthly-stage-markup-icons-source'
export const STAGE_MARKUP_LABELS_SOURCE_ID = 'earthly-stage-markup-labels-source'

export const STAGE_MARKUP_FILL_LAYER_ID = 'earthly-stage-markup-fill'
export const STAGE_MARKUP_GLOW_OUTER_LAYER_ID = 'earthly-stage-markup-glow-outer'
export const STAGE_MARKUP_GLOW_MID_LAYER_ID = 'earthly-stage-markup-glow-mid'
export const STAGE_MARKUP_GLOW_CORE_LAYER_ID = 'earthly-stage-markup-glow-core'
export const STAGE_MARKUP_CASING_LAYER_ID = 'earthly-stage-markup-casing'
export const STAGE_MARKUP_LINE_LAYER_ID = 'earthly-stage-markup-line'
export const STAGE_MARKUP_ARROWS_LAYER_ID = 'earthly-stage-markup-arrows'
export const STAGE_MARKUP_ICONS_LAYER_ID = 'earthly-stage-markup-icons'
export const STAGE_MARKUP_LABELS_LAYER_ID = 'earthly-stage-markup-labels'

const STAGE_MARKUP_LAYER_ORDER = [
	STAGE_MARKUP_FILL_LAYER_ID,
	STAGE_MARKUP_GLOW_OUTER_LAYER_ID,
	STAGE_MARKUP_GLOW_MID_LAYER_ID,
	STAGE_MARKUP_GLOW_CORE_LAYER_ID,
	STAGE_MARKUP_CASING_LAYER_ID,
	STAGE_MARKUP_LINE_LAYER_ID,
	STAGE_MARKUP_ARROWS_LAYER_ID,
	STAGE_MARKUP_ICONS_LAYER_ID,
	STAGE_MARKUP_LABELS_LAYER_ID,
] as const

const STAGE_MARKUP_SOURCE_IDS = [
	STAGE_MARKUP_FILL_SOURCE_ID,
	STAGE_MARKUP_GLOW_SOURCE_ID,
	STAGE_MARKUP_LINE_SOURCE_ID,
	STAGE_MARKUP_ARROWS_SOURCE_ID,
	STAGE_MARKUP_ICONS_SOURCE_ID,
	STAGE_MARKUP_LABELS_SOURCE_ID,
] as const

const DEFAULT_PULSE_SPEED_CYCLES = 2.5
const DEFAULT_FEATURE_GLOW_COLOR = '#f59e0b'
const DEFAULT_FEATURE_GLOW_FILL_OPACITY = 0.28

export interface StageStoryViewInfo {
	readonly index: number
	readonly id: string
	readonly title: string
	readonly caption?: string
	readonly camera?: MapPresentationCameraV1
}

export interface StageStoryInfo {
	readonly id: string | undefined
	readonly title: string
	readonly summary?: string
	readonly image?: string
	readonly views: readonly StageStoryViewInfo[]
	readonly activeViewIndex: number | null
	readonly layerIds: readonly string[]
}

export interface StageCameraPadding {
	readonly top?: number
	readonly bottom?: number
	readonly left?: number
	readonly right?: number
}

export interface StageCameraOptions {
	readonly center: readonly [number, number]
	readonly zoom: number
	readonly bearing?: number
	readonly pitch?: number
	readonly padding?: StageCameraPadding
	readonly durationMs?: number
	readonly animated?: boolean
	readonly curve?: number
	readonly speed?: number
}

export type StageGlowStyle = 'subtle' | 'neon'

export interface StageRouteProgressOptions {
	readonly color?: string
	readonly glowColor?: string
	readonly casingColor?: string
	readonly width?: number
	readonly glowStyle?: StageGlowStyle
	readonly showHead?: boolean
	readonly showArrowHead?: boolean
}

export interface StageCurvedArrowMarkupSpec {
	readonly id: string
	readonly kind: 'curved-arrow'
	readonly enterAt?: number
	readonly exitAt?: number
	readonly start: readonly [number, number]
	readonly end: readonly [number, number]
	readonly control?: readonly [number, number]
	readonly bendRatio?: number
	readonly color?: string
	readonly casingColor?: string
	readonly width?: number
	readonly label?: string
	readonly animate?: 'draw' | 'fade'
}

export interface StageCircleMarkupSpec {
	readonly id: string
	readonly kind: 'circle' | 'range-rings'
	readonly enterAt?: number
	readonly exitAt?: number
	readonly center: readonly [number, number]
	readonly radiusMeters?: number
	readonly radiiMeters?: readonly number[]
	readonly color?: string
	readonly fillColor?: string
	readonly fillOpacity?: number
	readonly width?: number
	readonly label?: string
	readonly unit?: MarkupDistanceUnit
	readonly animate?: 'expand' | 'pulse' | 'fade'
	readonly icon?: StageMarkupIconName
	readonly iconColor?: string
	readonly pulseSpeed?: number
}

export interface StageDimensionMarkupSpec {
	readonly id: string
	readonly kind: 'dimension'
	readonly enterAt?: number
	readonly exitAt?: number
	readonly start: readonly [number, number]
	readonly end: readonly [number, number]
	readonly offsetMeters?: number
	readonly unit?: MarkupDistanceUnit
	readonly customLabel?: string
	readonly color?: string
	readonly casingColor?: string
	readonly width?: number
	readonly animate?: 'stretch' | 'fade'
}

export interface StageSpotlightMarkupSpec {
	readonly id: string
	readonly kind: 'spotlight'
	readonly enterAt?: number
	readonly exitAt?: number
	readonly center: readonly [number, number]
	readonly radiusMeters: number
	readonly dimOpacity?: number
	readonly strokeColor?: string
	readonly animate?: 'fade' | 'expand'
}

export type StageFeatureGlowGeoJSON =
	| Feature
	| FeatureCollection
	| Polygon
	| MultiPolygon
	| LineString
	| MultiLineString
	| GeometryCollection

export interface StageFeatureGlowMarkupSpec {
	readonly id: string
	readonly kind: 'feature-glow'
	readonly enterAt?: number
	readonly exitAt?: number
	readonly featureIds?: readonly string[]
	readonly geojson?: StageFeatureGlowGeoJSON | Record<string, unknown>
	readonly color?: string
	readonly fillOpacity?: number
	readonly glowStyle?: StageGlowStyle
	readonly animate?: 'fade' | 'pulse' | 'draw'
	readonly pulseSpeed?: number
}

export type StageMarkupSpec =
	| StageCurvedArrowMarkupSpec
	| StageCircleMarkupSpec
	| StageDimensionMarkupSpec
	| StageSpotlightMarkupSpec
	| StageFeatureGlowMarkupSpec

export interface StageMarkupRenderItem {
	readonly spec: StageMarkupSpec
	readonly progress: number
	readonly opacity?: number
	/** Optional normalized active-window time [0..1] for continuous pulse animation. */
	readonly phase?: number
}

export interface StageMarkupDataBundle {
	readonly fills: FeatureCollection<Polygon>
	readonly lines: FeatureCollection<LineString>
	readonly arrows: FeatureCollection<Point>
	readonly labels: FeatureCollection<Point>
	readonly glowLines: FeatureCollection<LineString>
	readonly icons: FeatureCollection<Point>
}

export type StagePinPlacement = 'auto' | 'top' | 'bottom' | 'left' | 'right'
export type ResolvedStagePinPlacement = 'top' | 'bottom' | 'left' | 'right'

export interface StagePinHighlight {
	readonly lngLat: readonly [number, number]
	readonly label: string
	readonly subtitle?: string
	readonly color?: string
	readonly placement?: StagePinPlacement
}

export const STAGE_PIN_DOT_RADIUS_PX = 7
export const STAGE_PIN_STEM_PX = 12
export const STAGE_PIN_OFFSET_PX = STAGE_PIN_DOT_RADIUS_PX + STAGE_PIN_STEM_PX
export const STAGE_PIN_MAX_CARD_WIDTH_PX = 250

export interface StagePinLayoutInput {
	readonly x: number
	readonly y: number
	readonly containerWidth: number
	readonly containerHeight: number
	readonly placement?: StagePinPlacement
	readonly cardWidth?: number
	readonly cardHeight?: number
}

export interface StagePinLayout {
	readonly placement: ResolvedStagePinPlacement
	readonly offsetPx: number
	readonly stemLengthPx: number
	readonly shiftX: number
	readonly shiftY: number
	readonly cardRect: {
		readonly left: number
		readonly top: number
		readonly right: number
		readonly bottom: number
	}
	readonly showStem: boolean
}

export function estimateStagePinCardSize(
	pin: Pick<StagePinHighlight, 'label' | 'subtitle'>,
): { readonly width: number; readonly height: number } {
	const titleWidth = pin.label.length * 8.2 + 24
	const subtitleWidth = pin.subtitle ? pin.subtitle.length * 6.4 + 24 : 0
	const rawWidth = Math.max(88, titleWidth, subtitleWidth)
	const width = Math.min(STAGE_PIN_MAX_CARD_WIDTH_PX, Math.ceil(rawWidth))
	const innerMax = Math.max(1, STAGE_PIN_MAX_CARD_WIDTH_PX - 22)
	const titleLines = Math.max(1, Math.ceil((titleWidth - 22) / innerMax))
	const subtitleLines = pin.subtitle
		? Math.max(1, Math.ceil((subtitleWidth - 22) / innerMax))
		: 0
	const height = 14 + titleLines * 17 + (subtitleLines > 0 ? 2 + subtitleLines * 13 : 0)
	return { width, height }
}

/**
 * Compute deterministic card placement, connector stem length, and safe-zone
 * clamping around a zero-size `(x, y)` coordinate anchor so the pin dot stays
 * locked at 0px error on `map.project(lngLat)` and the card never clips off
 * screen edges or overlaps the dot/island.
 */
export function computeStagePinLayout(input: StagePinLayoutInput): StagePinLayout {
	const { x, y, containerWidth, containerHeight } = input
	const requested = input.placement ?? 'auto'
	const cardWidth = Math.max(1, input.cardWidth ?? 220)
	const cardHeight = Math.max(1, input.cardHeight ?? 46)
	const offsetPx = STAGE_PIN_OFFSET_PX

	if (containerWidth <= 0 || containerHeight <= 0) {
		const fallbackPlacement: ResolvedStagePinPlacement =
			requested === 'auto' ? 'top' : requested
		const left =
			fallbackPlacement === 'right'
				? x + offsetPx
				: fallbackPlacement === 'left'
					? x - offsetPx - cardWidth
					: x - cardWidth / 2
		const top =
			fallbackPlacement === 'top'
				? y - offsetPx - cardHeight
				: fallbackPlacement === 'bottom'
					? y + offsetPx
					: y - cardHeight / 2
		return {
			placement: fallbackPlacement,
			offsetPx,
			stemLengthPx: STAGE_PIN_STEM_PX,
			shiftX: 0,
			shiftY: 0,
			cardRect: { left, top, right: left + cardWidth, bottom: top + cardHeight },
			showStem: true,
		}
	}

	const isPortrait = containerHeight > containerWidth
	const safeLeft = 16
	const safeRight = isPortrait
		? Math.max(safeLeft + 40, containerWidth - 90)
		: Math.max(safeLeft + 40, containerWidth - 16)
	const safeTop = isPortrait
		? Math.min(96, Math.max(16, containerHeight * 0.1))
		: 16
	const safeBottom = isPortrait
		? Math.max(safeTop + 40, containerHeight - 260)
		: Math.max(safeTop + 40, containerHeight - 16)
	const explicitBottomLimit = isPortrait
		? Math.max(safeTop + 40, containerHeight - 220)
		: safeBottom

	const fitsTop = y - offsetPx - cardHeight >= 12
	const fitsBottom = y + offsetPx + cardHeight <= explicitBottomLimit
	const fitsLeft = x - offsetPx - cardWidth >= safeLeft
	const fitsRight = x + offsetPx + cardWidth <= safeRight

	let resolved: ResolvedStagePinPlacement
	if (requested === 'auto') {
		if (isPortrait) {
			if (y > 260) {
				resolved = fitsTop || !fitsBottom ? 'top' : 'bottom'
			} else {
				resolved = fitsBottom || !fitsTop ? 'bottom' : 'top'
			}
		} else if (fitsRight) {
			resolved = 'right'
		} else if (fitsLeft) {
			resolved = 'left'
		} else if (fitsTop) {
			resolved = 'top'
		} else {
			resolved = 'bottom'
		}
	} else if (requested === 'top') {
		resolved = !fitsTop && fitsBottom ? 'bottom' : 'top'
	} else if (requested === 'bottom') {
		resolved = !fitsBottom && fitsTop ? 'top' : 'bottom'
	} else if (requested === 'left') {
		if (fitsLeft) {
			resolved = 'left'
		} else if (fitsRight) {
			resolved = 'right'
		} else if (isPortrait) {
			resolved = y > 260 ? 'top' : 'bottom'
		} else {
			resolved = fitsTop ? 'top' : 'bottom'
		}
	} else {
		if (fitsRight) {
			resolved = 'right'
		} else if (fitsLeft) {
			resolved = 'left'
		} else if (isPortrait) {
			resolved = y > 260 ? 'top' : 'bottom'
		} else {
			resolved = fitsTop ? 'top' : 'bottom'
		}
	}

	if (resolved === 'top' || resolved === 'bottom') {
		const rawLeft = x - cardWidth / 2
		const maxLeft = Math.max(safeLeft, safeRight - cardWidth)
		const clampedLeft = Math.max(safeLeft, Math.min(maxLeft, rawLeft))
		const shiftX = clampedLeft - rawLeft

		const rawTop = resolved === 'top' ? y - offsetPx - cardHeight : y + offsetPx
		let clampedTop = rawTop
		if (resolved === 'top') {
			const maxTop = Math.max(12, safeBottom - cardHeight)
			clampedTop = Math.max(12, Math.min(maxTop, rawTop))
		} else {
			const minTop = safeTop
			const maxTop = Math.max(minTop, explicitBottomLimit - cardHeight)
			clampedTop = Math.max(minTop, Math.min(maxTop, Math.max(rawTop, minTop)))
		}
		const shiftY = clampedTop - rawTop

		const stemLengthPx =
			resolved === 'top'
				? Math.max(0, y - STAGE_PIN_DOT_RADIUS_PX - (clampedTop + cardHeight))
				: Math.max(0, clampedTop - (y + STAGE_PIN_DOT_RADIUS_PX))
		const showStem =
			stemLengthPx >= 4 && x >= clampedLeft + 6 && x <= clampedLeft + cardWidth - 6

		return {
			placement: resolved,
			offsetPx,
			stemLengthPx,
			shiftX,
			shiftY,
			cardRect: {
				left: clampedLeft,
				top: clampedTop,
				right: clampedLeft + cardWidth,
				bottom: clampedTop + cardHeight,
			},
			showStem,
		}
	}

	const rawLeft = resolved === 'right' ? x + offsetPx : x - offsetPx - cardWidth
	const rawTop = y - cardHeight / 2
	const maxTop = Math.max(safeTop, safeBottom - cardHeight)
	const clampedTop = Math.max(safeTop, Math.min(maxTop, rawTop))
	const shiftY = clampedTop - rawTop
	const showStem = y >= clampedTop + 6 && y <= clampedTop + cardHeight - 6

	return {
		placement: resolved,
		offsetPx,
		stemLengthPx: STAGE_PIN_STEM_PX,
		shiftX: 0,
		shiftY,
		cardRect: {
			left: rawLeft,
			top: clampedTop,
			right: rawLeft + cardWidth,
			bottom: clampedTop + cardHeight,
		},
		showStem,
	}
}

export interface EarthlyStageHandle {
	isReady(): boolean
	getStoryInfo(): StageStoryInfo
	setStageMode(enabled: boolean): void
	goToView(
		viewIdOrIndex: string | number | null,
		options?: { readonly durationMs?: number; readonly animated?: boolean },
	): boolean
	setLayerVisibility(overrides: Readonly<Record<string, boolean>>): void
	clearLayerOverrides(): void
	setCamera(camera: StageCameraOptions): Promise<void>
	flyTo(options: StageCameraOptions): Promise<void>
	setProjection(type: 'mercator' | 'globe'): void
	setTheme(theme: 'light' | 'dark'): void
	setBasemapStyle(style: BasemapStyleId): void
	setBackground(mode: MapBackground): void
	setCalloutsVisible(visible: boolean): void
	setRouteProgress(
		featureIds: string | readonly string[],
		progress: number,
		options?: StageRouteProgressOptions,
	): boolean
	clearRouteOverlay(): void
	setMarkups(markups: readonly StageMarkupRenderItem[]): boolean
	clearMarkups(): void
	setPinHighlight(pin: StagePinHighlight | null): void
	waitForIdle(timeoutMs?: number): Promise<boolean>
	getMap(): maplibregl.Map | null
}

declare global {
	interface Window {
		__earthlyStage?: EarthlyStageHandle
	}
}

function clampProgress(value: number): number {
	if (!Number.isFinite(value)) return 0
	return Math.max(0, Math.min(1, value))
}

function clampRadiusMeters(radiusMeters: number): number {
	if (!Number.isFinite(radiusMeters) || radiusMeters <= 0) return 0.5
	return Math.min(MAX_MARKUP_RADIUS_METERS - 1, Math.max(0.5, radiusMeters))
}

function samePosition(a: Position, b: Position): boolean {
	return a[0] === b[0] && a[1] === b[1]
}

function lastDistinctSegment(coordinates: readonly Position[]): [Position, Position] | null {
	const last = coordinates.at(-1)
	if (!last) return null
	for (let i = coordinates.length - 2; i >= 0; i -= 1) {
		const prev = coordinates[i]
		if (prev && !samePosition(prev, last)) return [prev, last]
	}
	return null
}

function trailingBearingOfLines(lines: FeatureCollection<LineString>): number | null {
	for (let i = lines.features.length - 1; i >= 0; i -= 1) {
		const feature = lines.features[i]
		if (!feature) continue
		const seg = lastDistinctSegment(feature.geometry.coordinates)
		if (seg) return turfBearing(seg[0], seg[1])
	}
	return null
}

function resolveStageTextFont(style: maplibregl.StyleSpecification | undefined): string[] {
	const isStringArray = (value: unknown): value is string[] =>
		Array.isArray(value) && value.every((entry) => typeof entry === 'string')

	const extract = (value: unknown): string[] | null => {
		if (typeof value === 'string') return [value]
		if (isStringArray(value)) return value
		if (!Array.isArray(value) || value.length === 0) return null
		const [operator, ...parts] = value
		if (operator === 'literal' && parts.length > 0 && isStringArray(parts[0])) return parts[0]
		if (operator === 'case') {
			for (const part of parts) {
				const extracted = extract(part)
				if (extracted) return extracted
			}
		}
		return null
	}

	try {
		for (const layer of style?.layers ?? []) {
			const layout = (layer as unknown as { layout?: Record<string, unknown> }).layout
			const extracted = extract(layout?.['text-font'])
			if (extracted) return extracted
		}
	} catch {
		return [...STAGE_FALLBACK_TEXT_FONT]
	}
	return [...STAGE_FALLBACK_TEXT_FONT]
}

function extractLineStrings(feature: Feature): Feature<LineString>[] {
	const geom = feature.geometry
	if (!geom) return []
	if (geom.type === 'LineString' && geom.coordinates.length >= 2) {
		return [{ type: 'Feature', properties: {}, geometry: geom }]
	}
	if (geom.type === 'MultiLineString') {
		return (geom as MultiLineString).coordinates
			.filter((coords) => coords.length >= 2)
			.map((coordinates) => ({
				type: 'Feature',
				properties: {},
				geometry: { type: 'LineString', coordinates },
			}))
	}
	return []
}

/**
 * Slice one or more GeoJSON LineStrings/MultiLineStrings progressively by `progress` in [0, 1].
 * Returns the sliced LineString features plus the leading tip coordinate and bearing.
 */
export function buildProgressiveRouteData(
	features: readonly Feature[],
	rawProgress: number,
): {
	readonly lines: FeatureCollection<LineString>
	readonly head: Position | null
	readonly headBearing: number | null
} {
	const progress = clampProgress(rawProgress)
	const segments = features.flatMap(extractLineStrings)
	if (segments.length === 0 || progress <= 0) {
		const startCoord = segments[0]?.geometry.coordinates[0] ?? null
		return {
			lines: { type: 'FeatureCollection', features: [] },
			head: progress === 0 ? startCoord : null,
			headBearing: null,
		}
	}

	const lengths = segments.map((seg) => Math.max(0, turfLength(seg, { units: 'kilometers' })))
	const totalKm = lengths.reduce((sum, len) => sum + len, 0)
	if (totalKm <= 0) {
		const lastSeg = segments[segments.length - 1]
		const head = lastSeg?.geometry.coordinates[lastSeg.geometry.coordinates.length - 1] ?? null
		const lines: FeatureCollection<LineString> = { type: 'FeatureCollection', features: segments }
		return { lines, head, headBearing: trailingBearingOfLines(lines) }
	}

	const targetKm = totalKm * progress
	let remainingKm = targetKm
	const out: Feature<LineString>[] = []
	let head: Position | null = segments[0]?.geometry.coordinates[0] ?? null

	for (let i = 0; i < segments.length; i += 1) {
		const seg = segments[i]
		const len = lengths[i] ?? 0
		if (!seg) continue
		if (remainingKm <= 0) break

		if (remainingKm >= len || len <= 0) {
			out.push(seg)
			head = seg.geometry.coordinates[seg.geometry.coordinates.length - 1] ?? head
			remainingKm -= len
		} else {
			try {
				const sliced = lineSliceAlong(seg, 0, remainingKm, { units: 'kilometers' })
				out.push(sliced)
				head = sliced.geometry.coordinates[sliced.geometry.coordinates.length - 1] ?? head
			} catch {
				out.push(seg)
				head = seg.geometry.coordinates[seg.geometry.coordinates.length - 1] ?? head
			}
			remainingKm = 0
		}
	}

	const lines: FeatureCollection<LineString> = { type: 'FeatureCollection', features: out }
	return {
		lines,
		head,
		headBearing: trailingBearingOfLines(lines),
	}
}

export function applyStageRouteOverlay(
	map: maplibregl.Map,
	lines: FeatureCollection<LineString>,
	head: Position | null,
	options: StageRouteProgressOptions = {},
): void {
	if (!map.getStyle()) return
	const color = options.color ?? '#f59e0b'
	const glowColor = options.glowColor ?? color
	const casingColor = options.casingColor ?? '#ffffff'
	const width = options.width ?? 5
	const isNeon = options.glowStyle === 'neon'
	const showHead = options.showHead !== false
	const showArrowHead = options.showArrowHead === true
	const headBearing = trailingBearingOfLines(lines)

	// 3-pass glow stack parameters:
	// - 'subtle' (default): soft ambient glow + crisp casing + main route line
	// - 'neon': wide blurred outer bloom + luminous mid halo + bright razor core
	const outerColor = glowColor
	const outerWidth = isNeon ? Math.max(14, width * 3.4) : width * 2.8
	const outerOpacity = isNeon ? 0.3 : 0.32
	const outerBlur = isNeon ? 10 : 4

	const midColor = isNeon ? glowColor : casingColor
	const midWidth = isNeon ? Math.max(7, width * 1.65) : width + 4
	const midOpacity = isNeon ? 0.6 : 0.9
	const midBlur = isNeon ? 4 : 0

	const coreColor = isNeon ? blendColorTowardWhite(color, 0.72) : color
	const coreWidth = isNeon ? Math.max(2.2, Math.min(3.5, width * 0.55)) : width
	const coreOpacity = 0.98
	const coreBlur = isNeon ? 0.4 : 0

	const headHaloRadius = isNeon ? 16 : 13
	const headHaloOpacity = isNeon ? 0.48 : 0.38
	const headHaloBlur = isNeon ? 0.7 : 0.5

	const existingRoute = map.getSource(STAGE_ROUTE_SOURCE_ID) as maplibregl.GeoJSONSource | undefined
	if (existingRoute) {
		existingRoute.setData(lines)
	} else {
		map.addSource(STAGE_ROUTE_SOURCE_ID, { type: 'geojson', data: lines })
	}

	if (!map.getLayer(STAGE_ROUTE_GLOW_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_GLOW_LAYER_ID,
			type: 'line',
			source: STAGE_ROUTE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': outerColor,
				'line-width': outerWidth,
				'line-opacity': outerOpacity,
				'line-blur': outerBlur,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_GLOW_LAYER_ID, 'line-color', outerColor)
		map.setPaintProperty(STAGE_ROUTE_GLOW_LAYER_ID, 'line-width', outerWidth)
		map.setPaintProperty(STAGE_ROUTE_GLOW_LAYER_ID, 'line-opacity', outerOpacity)
		map.setPaintProperty(STAGE_ROUTE_GLOW_LAYER_ID, 'line-blur', outerBlur)
	}

	if (!map.getLayer(STAGE_ROUTE_CASING_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_CASING_LAYER_ID,
			type: 'line',
			source: STAGE_ROUTE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': midColor,
				'line-width': midWidth,
				'line-opacity': midOpacity,
				'line-blur': midBlur,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_CASING_LAYER_ID, 'line-color', midColor)
		map.setPaintProperty(STAGE_ROUTE_CASING_LAYER_ID, 'line-width', midWidth)
		map.setPaintProperty(STAGE_ROUTE_CASING_LAYER_ID, 'line-opacity', midOpacity)
		map.setPaintProperty(STAGE_ROUTE_CASING_LAYER_ID, 'line-blur', midBlur)
	}

	if (!map.getLayer(STAGE_ROUTE_LINE_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_LINE_LAYER_ID,
			type: 'line',
			source: STAGE_ROUTE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': coreColor,
				'line-width': coreWidth,
				'line-opacity': coreOpacity,
				'line-blur': coreBlur,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_LINE_LAYER_ID, 'line-color', coreColor)
		map.setPaintProperty(STAGE_ROUTE_LINE_LAYER_ID, 'line-width', coreWidth)
		map.setPaintProperty(STAGE_ROUTE_LINE_LAYER_ID, 'line-opacity', coreOpacity)
		map.setPaintProperty(STAGE_ROUTE_LINE_LAYER_ID, 'line-blur', coreBlur)
	}

	const renderArrow = showHead && showArrowHead && head !== null && headBearing !== null
	const renderDot = showHead && !showArrowHead && head !== null
	const headData: FeatureCollection =
		head && (renderArrow || renderDot)
			? {
					type: 'FeatureCollection',
					features: [
						{
							type: 'Feature',
							properties: {
								headKind: renderArrow ? 'arrow' : 'dot',
								...(headBearing !== null ? { arrowBearing: headBearing } : {}),
							},
							geometry: { type: 'Point', coordinates: head },
						},
					],
				}
			: { type: 'FeatureCollection', features: [] }

	const existingHead = map.getSource(STAGE_ROUTE_HEAD_SOURCE_ID) as
		| maplibregl.GeoJSONSource
		| undefined
	if (existingHead) {
		existingHead.setData(headData)
	} else {
		map.addSource(STAGE_ROUTE_HEAD_SOURCE_ID, { type: 'geojson', data: headData })
	}

	if (!map.getLayer(STAGE_ROUTE_HEAD_HALO_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_HEAD_HALO_LAYER_ID,
			type: 'circle',
			source: STAGE_ROUTE_HEAD_SOURCE_ID,
			filter: ['!=', ['get', 'headKind'], 'arrow'],
			paint: {
				'circle-radius': headHaloRadius,
				'circle-color': glowColor,
				'circle-opacity': headHaloOpacity,
				'circle-blur': headHaloBlur,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_HEAD_HALO_LAYER_ID, 'circle-radius', headHaloRadius)
		map.setPaintProperty(STAGE_ROUTE_HEAD_HALO_LAYER_ID, 'circle-color', glowColor)
		map.setPaintProperty(STAGE_ROUTE_HEAD_HALO_LAYER_ID, 'circle-opacity', headHaloOpacity)
		map.setPaintProperty(STAGE_ROUTE_HEAD_HALO_LAYER_ID, 'circle-blur', headHaloBlur)
	}

	if (!map.getLayer(STAGE_ROUTE_HEAD_DOT_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_HEAD_DOT_LAYER_ID,
			type: 'circle',
			source: STAGE_ROUTE_HEAD_SOURCE_ID,
			filter: ['!=', ['get', 'headKind'], 'arrow'],
			paint: {
				'circle-radius': 5.5,
				'circle-color': '#ffffff',
				'circle-stroke-color': color,
				'circle-stroke-width': 3,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_HEAD_DOT_LAYER_ID, 'circle-stroke-color', color)
	}

	if (showArrowHead) {
		if (!map.getLayer(STAGE_ROUTE_HEAD_ARROW_LAYER_ID)) {
			map.addLayer({
				id: STAGE_ROUTE_HEAD_ARROW_LAYER_ID,
				type: 'symbol',
				source: STAGE_ROUTE_HEAD_SOURCE_ID,
				filter: ['==', ['get', 'headKind'], 'arrow'],
				layout: {
					'icon-image': STAGE_ARROW_IMAGE_ID,
					'icon-size': Math.max(0.55, Math.min(1.05, 0.48 + width * 0.06)),
					'icon-rotate': ['coalesce', ['get', 'arrowBearing'], 0],
					'icon-rotation-alignment': 'map',
					'icon-pitch-alignment': 'map',
					'icon-allow-overlap': true,
					'icon-ignore-placement': true,
				},
				paint: {
					'icon-color': color,
					'icon-halo-color': casingColor,
					'icon-halo-width': 1.5,
					'icon-opacity': 0.98,
				},
			})
		} else {
			map.setPaintProperty(STAGE_ROUTE_HEAD_ARROW_LAYER_ID, 'icon-color', color)
			map.setPaintProperty(STAGE_ROUTE_HEAD_ARROW_LAYER_ID, 'icon-halo-color', casingColor)
		}
	}
}

export function clearStageRouteOverlay(map: maplibregl.Map | null): void {
	if (!map?.getStyle()) return
	for (const layerId of [
		STAGE_ROUTE_HEAD_ARROW_LAYER_ID,
		STAGE_ROUTE_HEAD_DOT_LAYER_ID,
		STAGE_ROUTE_HEAD_HALO_LAYER_ID,
		STAGE_ROUTE_LINE_LAYER_ID,
		STAGE_ROUTE_CASING_LAYER_ID,
		STAGE_ROUTE_GLOW_LAYER_ID,
	]) {
		if (map.getLayer(layerId)) map.removeLayer(layerId)
	}
	for (const sourceId of [STAGE_ROUTE_HEAD_SOURCE_ID, STAGE_ROUTE_SOURCE_ID]) {
		if (map.getSource(sourceId)) map.removeSource(sourceId)
	}
}

// ============================================================================
// Ephemeral Beat-Level Animated Markups
// ============================================================================

function buildCurvedArrowMarkup(
	spec: StageCurvedArrowMarkupSpec,
	progress: number,
	opacity: number,
	lines: Feature<LineString>[],
	arrows: Feature<Point>[],
	labels: Feature<Point>[],
): void {
	const color = spec.color ?? '#dc2626'
	const casingColor = spec.casingColor ?? '#ffffff'
	const width = spec.width ?? 4
	const animate = spec.animate ?? 'draw'

	const fullCurve = buildCurvedArrowFeature({
		start: [spec.start[0], spec.start[1]],
		end: [spec.end[0], spec.end[1]],
		...(spec.control ? { control: [spec.control[0], spec.control[1]] } : {}),
		...(spec.bendRatio !== undefined ? { bendRatio: spec.bendRatio } : {}),
		id: spec.id,
	})

	const totalKm = Math.max(0, turfLength(fullCurve, { units: 'kilometers' }))
	if (totalKm <= 0) return

	let activeCurve: Feature<LineString>
	let effOpacity: number
	let labelOpacity: number

	if (animate === 'fade') {
		effOpacity = progress * opacity
		if (effOpacity <= 0) return
		activeCurve = fullCurve
		labelOpacity = effOpacity
	} else {
		if (progress <= 0) return
		effOpacity = opacity
		if (progress >= 1) {
			activeCurve = fullCurve
		} else {
			try {
				activeCurve = lineSliceAlong(fullCurve, 0, totalKm * progress, { units: 'kilometers' })
			} catch {
				activeCurve = fullCurve
			}
		}
		labelOpacity = clampProgress((progress - 0.35) / 0.35) * opacity
	}

	const coords = activeCurve.geometry.coordinates
	if (coords.length < 2) return

	lines.push({
		type: 'Feature',
		id: `${spec.id}:line`,
		geometry: activeCurve.geometry,
		properties: {
			markupId: spec.id,
			kind: spec.kind,
			strokeColor: color,
			casingColor,
			strokeWidth: width,
			casingWidth: width + 3.5,
			strokeOpacity: 0.98 * effOpacity,
			casingOpacity: 0.9 * effOpacity,
		},
	})

	const tipSegment = lastDistinctSegment(coords)
	if (tipSegment) {
		arrows.push({
			type: 'Feature',
			id: `${spec.id}:arrow`,
			geometry: { type: 'Point', coordinates: tipSegment[1] },
			properties: {
				markupId: spec.id,
				kind: spec.kind,
				arrowBearing: turfBearing(tipSegment[0], tipSegment[1]),
				strokeColor: color,
				casingColor,
				strokeWidth: width,
				strokeOpacity: 0.98 * effOpacity,
			},
		})
	}

	if (spec.label && labelOpacity > 0.01) {
		const fullCoords = fullCurve.geometry.coordinates
		const midCoord = fullCoords[Math.floor(fullCoords.length / 2)] ?? tipSegment?.[1]
		if (midCoord) {
			labels.push({
				type: 'Feature',
				id: `${spec.id}:label`,
				geometry: { type: 'Point', coordinates: midCoord },
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					label: spec.label,
					textColor: '#0f172a',
					haloColor: casingColor,
					textSize: 13,
					textOpacity: labelOpacity,
				},
			})
		}
	}
}

function resolvePulseSpeed(pulseSpeed: number | undefined): number {
	return typeof pulseSpeed === 'number' && Number.isFinite(pulseSpeed) && pulseSpeed > 0
		? pulseSpeed
		: DEFAULT_PULSE_SPEED_CYCLES
}

function appendCircleCenterIcon(
	spec: StageCircleMarkupSpec,
	center: readonly [number, number],
	accentColor: string,
	progress: number,
	opacity: number,
	phase: number,
	pulseSpeed: number,
	animate: 'expand' | 'pulse' | 'fade',
	icons: Feature<Point>[],
): void {
	if (!isStageMarkupIconName(spec.icon)) return
	const iconOpacity = animate === 'fade' ? progress * opacity : opacity
	if (iconOpacity <= 0.01) return

	const palette = resolveStageIconPalette(accentColor, spec.iconColor)
	const iconImage = stageMarkupIconImageId(spec.icon, palette)
	let iconSize: number
	if (animate === 'fade') {
		iconSize = 1
	} else if (animate === 'pulse') {
		const pulseBeat = Math.sin(phase * Math.PI * 2 * pulseSpeed)
		iconSize = (0.55 + 0.45 * progress) * (1 + 0.06 * pulseBeat * progress)
	} else {
		iconSize = 0.45 + 0.55 * progress
	}

	icons.push({
		type: 'Feature',
		id: `${spec.id}:icon`,
		geometry: { type: 'Point', coordinates: [center[0], center[1]] },
		properties: {
			markupId: spec.id,
			kind: spec.kind,
			icon: spec.icon,
			iconImage,
			iconColor: palette.iconColor,
			badgeFill: palette.badgeFill,
			badgeStroke: palette.badgeStroke,
			iconSize,
			iconOpacity,
		},
	})
}

function buildCircleOrRangeRingsMarkup(
	spec: StageCircleMarkupSpec,
	progress: number,
	opacity: number,
	phase: number,
	fills: Feature<Polygon>[],
	lines: Feature<LineString>[],
	labels: Feature<Point>[],
	icons: Feature<Point>[],
): void {
	const isRings = spec.kind === 'range-rings'
	const color = spec.color ?? (isRings ? '#0284c7' : '#f59e0b')
	const fillColor = spec.fillColor ?? color
	const fillOpacity = spec.fillOpacity ?? (isRings ? 0 : 0.16)
	const casingColor = '#ffffff'
	const width = spec.width ?? (isRings ? 2.5 : 3)
	const animate = spec.animate ?? 'expand'
	const pulseSpeed = resolvePulseSpeed(spec.pulseSpeed)

	const baseScale = animate === 'fade' ? 1 : 0.08 + 0.92 * progress
	const pulseWave = Math.sin(phase * Math.PI * 2 * pulseSpeed)
	const pulseWave01 = 0.5 + 0.5 * pulseWave

	let radiusScale: number
	let effOpacity: number
	if (animate === 'fade') {
		radiusScale = 1
		effOpacity = progress * opacity
	} else if (animate === 'pulse') {
		const pulseFactor = 1 + 0.09 * pulseWave * progress
		radiusScale = Math.max(0.08, baseScale * pulseFactor)
		effOpacity = opacity
	} else {
		radiusScale = baseScale
		effOpacity = opacity
	}

	if (effOpacity <= 0) return

	const center: [number, number] = [spec.center[0], spec.center[1]]
	const labelAlpha =
		animate === 'fade' ? effOpacity : clampProgress((progress - 0.25) / 0.4) * effOpacity

	if (!isRings) {
		const baseRadius = spec.radiusMeters ?? spec.radiiMeters?.[0]
		if (!baseRadius || !Number.isFinite(baseRadius) || baseRadius <= 0) return
		const currentRadius = clampRadiusMeters(baseRadius * radiusScale)
		const poly = buildGeodesicCircleFeature({
			center,
			radiusMeters: currentRadius,
			id: spec.id,
		})

		if (fillOpacity > 0) {
			const effectiveFillOpacity =
				animate === 'pulse'
					? clampProgress(fillOpacity * (0.78 + 0.34 * pulseWave01) * effOpacity)
					: fillOpacity * effOpacity
			fills.push({
				type: 'Feature',
				id: `${spec.id}:fill`,
				geometry: poly.geometry,
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					fillColor,
					fillOpacity: effectiveFillOpacity,
				},
			})
		}

		const ring = poly.geometry.coordinates[0]
		if (ring && ring.length >= 2) {
			lines.push({
				type: 'Feature',
				id: `${spec.id}:ring`,
				geometry: { type: 'LineString', coordinates: ring },
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					strokeColor: color,
					casingColor,
					strokeWidth: width,
					casingWidth: width + 2.5,
					strokeOpacity: 0.95 * effOpacity,
					casingOpacity: 0.85 * effOpacity,
				},
			})
		}

		// Deterministic outward-rippling sonar rings driven solely by normalized phase * pulseSpeed.
		if (animate === 'pulse' && progress > 0) {
			for (let k = 0; k < 2; k += 1) {
				const cyclePos = (((phase * pulseSpeed + k * 0.5) % 1) + 1) % 1
				const eased = 1 - (1 - cyclePos) ** 2
				const rippleRadius = clampRadiusMeters(baseRadius * baseScale * (0.55 + 0.95 * eased))
				const fadeIn = Math.min(1, cyclePos / 0.12)
				const fadeOut = (1 - cyclePos) ** 1.6
				const rippleAlpha = fadeIn * fadeOut * 0.78 * effOpacity * progress
				if (rippleAlpha <= 0.01) continue
				const ripplePoly = buildGeodesicCircleFeature({
					center,
					radiusMeters: rippleRadius,
					id: `${spec.id}:ripple:${k}`,
				})
				const rippleRing = ripplePoly.geometry.coordinates[0]
				if (!rippleRing || rippleRing.length < 2) continue
				const rippleWidth = Math.max(1.4, width * (1 - 0.38 * cyclePos))
				lines.push({
					type: 'Feature',
					id: `${spec.id}:ripple:${k}`,
					geometry: { type: 'LineString', coordinates: rippleRing },
					properties: {
						markupId: spec.id,
						kind: spec.kind,
						rippleIndex: k,
						rippleCycle: cyclePos,
						strokeColor: color,
						casingColor,
						strokeWidth: rippleWidth,
						casingWidth: rippleWidth + 2,
						strokeOpacity: rippleAlpha,
						casingOpacity: rippleAlpha * 0.45,
					},
				})
			}
		}

		appendCircleCenterIcon(
			spec,
			center,
			color,
			progress,
			opacity,
			phase,
			pulseSpeed,
			animate,
			icons,
		)

		if (spec.label && labelAlpha > 0.01) {
			const edge = turfDestination(center, currentRadius, 0, { units: 'meters' }).geometry
				.coordinates
			labels.push({
				type: 'Feature',
				id: `${spec.id}:label`,
				geometry: { type: 'Point', coordinates: edge },
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					label: spec.label,
					textColor: '#0f172a',
					haloColor: casingColor,
					textSize: 13,
					textOpacity: labelAlpha,
				},
			})
		}
		return
	}

	const rawRadii =
		spec.radiiMeters && spec.radiiMeters.length > 0
			? [...spec.radiiMeters]
			: spec.radiusMeters && spec.radiusMeters > 0
				? [spec.radiusMeters / 3, (spec.radiusMeters * 2) / 3, spec.radiusMeters]
				: []
	const sortedBaseRadii = rawRadii.filter((r) => Number.isFinite(r) && r > 0).sort((a, b) => a - b)
	if (sortedBaseRadii.length === 0) return

	const scaledRadii =
		animate === 'pulse'
			? sortedBaseRadii.map((r, index) => {
					const ringWave = Math.sin((phase * pulseSpeed - index * 0.22) * Math.PI * 2)
					const ringScale = Math.max(0.08, baseScale * (1 + 0.06 * ringWave * progress))
					return clampRadiusMeters(r * ringScale)
				})
			: sortedBaseRadii.map((r) => clampRadiusMeters(r * radiusScale))

	const ringsFeature = buildRangeRingsFeature({
		center,
		radiiMeters: scaledRadii,
		unit: spec.unit,
		id: spec.id,
	})

	if (fillOpacity > 0) {
		const outerRadius = scaledRadii[scaledRadii.length - 1]
		if (outerRadius) {
			const outerPoly = buildGeodesicCircleFeature({
				center,
				radiusMeters: outerRadius,
				id: `${spec.id}:fill`,
			})
			const effectiveFillOpacity =
				animate === 'pulse'
					? clampProgress(fillOpacity * (0.78 + 0.34 * pulseWave01) * effOpacity)
					: fillOpacity * effOpacity
			fills.push({
				type: 'Feature',
				id: `${spec.id}:fill`,
				geometry: outerPoly.geometry,
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					fillColor,
					fillOpacity: effectiveFillOpacity,
				},
			})
		}
	}

	ringsFeature.geometry.coordinates.forEach((ringCoords, index) => {
		if (ringCoords.length < 2) return
		const ringWave01 =
			animate === 'pulse'
				? 0.5 + 0.5 * Math.sin((phase * pulseSpeed - index * 0.22) * Math.PI * 2)
				: 1
		const ringStrokeOpacity =
			animate === 'pulse' ? (0.45 + 0.5 * ringWave01) * effOpacity : 0.92 * effOpacity
		const ringCasingOpacity =
			animate === 'pulse' ? (0.35 + 0.45 * ringWave01) * effOpacity : 0.8 * effOpacity
		lines.push({
			type: 'Feature',
			id: `${spec.id}:ring:${index}`,
			geometry: { type: 'LineString', coordinates: ringCoords },
			properties: {
				markupId: spec.id,
				kind: spec.kind,
				strokeColor: color,
				casingColor,
				strokeWidth: width,
				casingWidth: width + 2,
				strokeOpacity: ringStrokeOpacity,
				casingOpacity: ringCasingOpacity,
			},
		})
	})

	// Outward radar wave rippling across the concentric range rings in pulse mode.
	if (animate === 'pulse' && progress > 0) {
		const minR = sortedBaseRadii[0] ?? 1
		const maxR = sortedBaseRadii[sortedBaseRadii.length - 1] ?? minR
		const innerStart = minR * 0.35
		const outerEnd = maxR * 1.18
		for (let k = 0; k < 2; k += 1) {
			const cyclePos = (((phase * pulseSpeed + k * 0.5) % 1) + 1) % 1
			const eased = 1 - (1 - cyclePos) ** 1.8
			const rippleRadius = clampRadiusMeters(
				(innerStart + (outerEnd - innerStart) * eased) * baseScale,
			)
			const fadeIn = Math.min(1, cyclePos / 0.12)
			const fadeOut = (1 - cyclePos) ** 1.5
			const rippleAlpha = fadeIn * fadeOut * 0.72 * effOpacity * progress
			if (rippleAlpha <= 0.01) continue
			const ripplePoly = buildGeodesicCircleFeature({
				center,
				radiusMeters: rippleRadius,
				id: `${spec.id}:ripple:${k}`,
			})
			const rippleRing = ripplePoly.geometry.coordinates[0]
			if (!rippleRing || rippleRing.length < 2) continue
			const rippleWidth = Math.max(1.4, width * (1 - 0.35 * cyclePos))
			lines.push({
				type: 'Feature',
				id: `${spec.id}:ripple:${k}`,
				geometry: { type: 'LineString', coordinates: rippleRing },
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					rippleIndex: k,
					rippleCycle: cyclePos,
					strokeColor: color,
					casingColor,
					strokeWidth: rippleWidth,
					casingWidth: rippleWidth + 1.8,
					strokeOpacity: rippleAlpha,
					casingOpacity: rippleAlpha * 0.45,
				},
			})
		}
	}

	appendCircleCenterIcon(spec, center, color, progress, opacity, phase, pulseSpeed, animate, icons)

	if (labelAlpha > 0.01) {
		const ringLabels = buildRangeRingLabels({
			center,
			radiiMeters: scaledRadii,
			unit: spec.unit,
			idPrefix: spec.id,
		})
		ringLabels.forEach((pointFeature, index) => {
			const baseRadius = sortedBaseRadii[index] ?? scaledRadii[index] ?? 0
			const distText = formatGeodesicDistance(baseRadius, spec.unit)
			const isOuter = index === ringLabels.length - 1
			const text = isOuter && spec.label ? `${spec.label} · ${distText}` : distText
			labels.push({
				type: 'Feature',
				id: `${spec.id}:label:${index}`,
				geometry: pointFeature.geometry,
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					label: text,
					textColor: '#0f172a',
					haloColor: casingColor,
					textSize: 12,
					textOpacity: labelAlpha,
				},
			})
		})
	}
}

function buildDimensionMarkup(
	spec: StageDimensionMarkupSpec,
	progress: number,
	opacity: number,
	lines: Feature<LineString>[],
	arrows: Feature<Point>[],
	labels: Feature<Point>[],
): void {
	const color = spec.color ?? '#1d4ed8'
	const casingColor = spec.casingColor ?? '#ffffff'
	const width = spec.width ?? 3
	const animate = spec.animate ?? 'stretch'

	const bracket = buildDimensionBracketFeature({
		start: [spec.start[0], spec.start[1]],
		end: [spec.end[0], spec.end[1]],
		...(spec.offsetMeters !== undefined ? { offsetMeters: spec.offsetMeters } : {}),
		...(spec.unit !== undefined ? { unit: spec.unit } : {}),
		...(spec.customLabel !== undefined ? { customLabel: spec.customLabel } : {}),
		id: spec.id,
	})

	const coords = bracket.geometry.coordinates
	const hasOffsetTicks = coords.length === 4
	const spanStart = hasOffsetTicks ? coords[1] : coords[0]
	const spanEnd = hasOffsetTicks ? coords[2] : coords[1]
	if (!spanStart || !spanEnd) return

	const spanMeters = turfDistance(spanStart, spanEnd, { units: 'meters' })
	if (spanMeters <= 0) return

	const mid = turfMidpoint(spanStart, spanEnd).geometry.coordinates
	const label = String(bracket.properties?.label ?? formatGeodesicDistance(spanMeters, spec.unit))

	let curStart: Position
	let curEnd: Position
	let effOpacity: number
	let tickOpacity: number
	let labelOpacity: number

	if (animate === 'fade') {
		effOpacity = progress * opacity
		if (effOpacity <= 0) return
		curStart = spanStart
		curEnd = spanEnd
		tickOpacity = effOpacity
		labelOpacity = effOpacity
	} else {
		if (progress <= 0) return
		effOpacity = opacity
		if (progress >= 1) {
			curStart = spanStart
			curEnd = spanEnd
		} else {
			const halfDist = (spanMeters / 2) * progress
			const bearingToStart = turfBearing(mid, spanStart)
			const bearingToEnd = turfBearing(mid, spanEnd)
			curStart = turfDestination(mid, halfDist, bearingToStart, { units: 'meters' }).geometry
				.coordinates
			curEnd = turfDestination(mid, halfDist, bearingToEnd, { units: 'meters' }).geometry
				.coordinates
		}
		tickOpacity = clampProgress((progress - 0.55) / 0.35) * opacity
		labelOpacity = clampProgress((progress - 0.25) / 0.4) * opacity
	}

	if (hasOffsetTicks && tickOpacity > 0.01) {
		const rawStart = coords[0]
		const rawEnd = coords[3]
		if (rawStart && rawEnd) {
			const tickWidth = Math.max(1.5, width * 0.7)
			lines.push(
				{
					type: 'Feature',
					id: `${spec.id}:tick-start`,
					geometry: { type: 'LineString', coordinates: [rawStart, spanStart] },
					properties: {
						markupId: spec.id,
						kind: spec.kind,
						strokeColor: color,
						casingColor,
						strokeWidth: tickWidth,
						casingWidth: tickWidth + 2,
						strokeOpacity: 0.85 * tickOpacity,
						casingOpacity: 0.75 * tickOpacity,
					},
				},
				{
					type: 'Feature',
					id: `${spec.id}:tick-end`,
					geometry: { type: 'LineString', coordinates: [rawEnd, spanEnd] },
					properties: {
						markupId: spec.id,
						kind: spec.kind,
						strokeColor: color,
						casingColor,
						strokeWidth: tickWidth,
						casingWidth: tickWidth + 2,
						strokeOpacity: 0.85 * tickOpacity,
						casingOpacity: 0.75 * tickOpacity,
					},
				},
			)
		}
	}

	lines.push({
		type: 'Feature',
		id: `${spec.id}:bar`,
		geometry: { type: 'LineString', coordinates: [curStart, curEnd] },
		properties: {
			markupId: spec.id,
			kind: spec.kind,
			strokeColor: color,
			casingColor,
			strokeWidth: width,
			casingWidth: width + 3,
			strokeOpacity: 0.98 * effOpacity,
			casingOpacity: 0.92 * effOpacity,
		},
	})

	if (!samePosition(curStart, curEnd)) {
		arrows.push(
			{
				type: 'Feature',
				id: `${spec.id}:arrow-start`,
				geometry: { type: 'Point', coordinates: curStart },
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					arrowBearing: turfBearing(curEnd, curStart),
					strokeColor: color,
					casingColor,
					strokeWidth: width,
					strokeOpacity: 0.98 * effOpacity,
				},
			},
			{
				type: 'Feature',
				id: `${spec.id}:arrow-end`,
				geometry: { type: 'Point', coordinates: curEnd },
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					arrowBearing: turfBearing(curStart, curEnd),
					strokeColor: color,
					casingColor,
					strokeWidth: width,
					strokeOpacity: 0.98 * effOpacity,
				},
			},
		)
	}

	if (label && labelOpacity > 0.01) {
		labels.push({
			type: 'Feature',
			id: `${spec.id}:label`,
			geometry: { type: 'Point', coordinates: mid },
			properties: {
				markupId: spec.id,
				kind: spec.kind,
				label,
				textColor: '#0f172a',
				haloColor: casingColor,
				textSize: 13,
				textOpacity: labelOpacity,
			},
		})
	}
}

function buildSpotlightMarkup(
	spec: StageSpotlightMarkupSpec,
	progress: number,
	opacity: number,
	fills: Feature<Polygon>[],
	lines: Feature<LineString>[],
): void {
	const dimOpacity = spec.dimOpacity ?? DEFAULT_SPOTLIGHT_DIM_OPACITY
	const strokeColor = spec.strokeColor ?? '#f59e0b'
	const animate = spec.animate ?? 'fade'

	if (progress <= 0) return

	let currentRadius: number
	let effFillOpacity: number
	let effStrokeOpacity: number

	if (animate === 'expand') {
		currentRadius = clampRadiusMeters(spec.radiusMeters * (0.12 + 0.88 * progress))
		effFillOpacity = dimOpacity * Math.min(1, progress * 2) * opacity
		effStrokeOpacity = 0.95 * opacity
	} else {
		currentRadius = clampRadiusMeters(spec.radiusMeters)
		effFillOpacity = dimOpacity * progress * opacity
		effStrokeOpacity = 0.95 * progress * opacity
	}

	if (effFillOpacity <= 0 && effStrokeOpacity <= 0) return

	const mask = buildSpotlightMaskFeature({
		center: [spec.center[0], spec.center[1]],
		radiusMeters: currentRadius,
		dimOpacity,
		id: spec.id,
	})

	fills.push({
		type: 'Feature',
		id: `${spec.id}:mask`,
		geometry: mask.geometry,
		properties: {
			markupId: spec.id,
			kind: spec.kind,
			fillColor: '#0f172a',
			fillOpacity: effFillOpacity,
		},
	})

	const holeRing = mask.geometry.coordinates[1]
	if (holeRing && holeRing.length >= 2 && effStrokeOpacity > 0) {
		lines.push({
			type: 'Feature',
			id: `${spec.id}:rim`,
			geometry: { type: 'LineString', coordinates: holeRing },
			properties: {
				markupId: spec.id,
				kind: spec.kind,
				strokeColor,
				casingColor: '#ffffff',
				strokeWidth: 2.5,
				casingWidth: 4.5,
				strokeOpacity: effStrokeOpacity,
				casingOpacity: 0.65 * effStrokeOpacity,
			},
		})
	}
}

function isDerivedPresentationFeature(feature: Feature): boolean {
	const props = feature.properties as Record<string, unknown> | null | undefined
	if (!props) return false
	return props.proxyFeature === true || props.meta === 'arrowhead'
}

function collectFeaturesFromGeoJSON(raw: unknown): Feature[] {
	if (!raw || typeof raw !== 'object') return []
	const obj = raw as Record<string, unknown>
	if (obj.type === 'FeatureCollection' && Array.isArray(obj.features)) {
		return obj.features.filter(
			(item): item is Feature =>
				Boolean(item) &&
				typeof item === 'object' &&
				(item as { type?: unknown }).type === 'Feature' &&
				Boolean((item as { geometry?: unknown }).geometry),
		)
	}
	if (obj.type === 'Feature' && obj.geometry && typeof obj.geometry === 'object') {
		return [obj as unknown as Feature]
	}
	if (
		obj.type === 'Polygon' ||
		obj.type === 'MultiPolygon' ||
		obj.type === 'LineString' ||
		obj.type === 'MultiLineString' ||
		obj.type === 'GeometryCollection'
	) {
		return [
			{
				type: 'Feature',
				properties: {},
				geometry: obj as unknown as Geometry,
			},
		]
	}
	return []
}

function featureMatchesQueryId(feature: Feature, queryId: string): boolean {
	const trimmed = queryId.trim()
	if (!trimmed) return false
	if (feature.id !== undefined && feature.id !== null && String(feature.id) === trimmed) {
		return true
	}
	const props = feature.properties as Record<string, unknown> | null | undefined
	if (!props) return false
	for (const key of ['id', 'featureId', 'earthlyPresentationSourceFeatureId'] as const) {
		const value = props[key]
		if (value !== undefined && value !== null && String(value) === trimmed) {
			return true
		}
	}
	if (typeof props.name === 'string' && props.name.trim().toLowerCase() === trimmed.toLowerCase()) {
		return true
	}
	return false
}

function featureDedupKey(feature: Feature, fallbackIndex: number): string {
	const props = feature.properties as Record<string, unknown> | null | undefined
	const canonicalId =
		props?.earthlyPresentationSourceFeatureId ??
		props?.featureId ??
		props?.id ??
		feature.id ??
		`idx:${fallbackIndex}`
	const geomType = feature.geometry?.type ?? 'unknown'
	const coords = (feature.geometry as { coordinates?: unknown } | null)?.coordinates
	const firstSample = Array.isArray(coords) ? JSON.stringify(coords[0]).slice(0, 64) : ''
	return `${String(canonicalId)}::${geomType}::${firstSample}`
}

/**
 * Extract authored GeoJSON features from all non-stage GeoJSON sources currently
 * loaded in MapLibre's style (skipping derived geometry proxies and arrowheads).
 */
export function collectMapGeoJsonFeatures(map: maplibregl.Map | null): Feature[] {
	if (!map?.getStyle()) return []
	const style = map.getStyle()
	const sources = (style as { sources?: Record<string, unknown> } | undefined)?.sources
	if (!sources || typeof sources !== 'object') return []

	const collected: Feature[] = []
	for (const [sourceId, sourceSpec] of Object.entries(sources)) {
		if (sourceId.startsWith('earthly-stage-')) continue
		if (!sourceSpec || typeof sourceSpec !== 'object') continue
		const spec = sourceSpec as { type?: unknown; data?: unknown }
		if (spec.type !== 'geojson' || !spec.data || typeof spec.data !== 'object') continue
		for (const feature of collectFeaturesFromGeoJSON(spec.data)) {
			if (!isDerivedPresentationFeature(feature)) {
				collected.push(feature)
			}
		}
	}
	return collected
}

/**
 * Match loaded story/map GeoJSON features by `feature.id`, `properties.id`,
 * `properties.featureId`, `properties.earthlyPresentationSourceFeatureId`, or
 * case-insensitive `properties.name`.
 */
export function matchStoryFeaturesByIds(
	featureIds: readonly string[],
	availableFeatures: readonly Feature[],
): Feature[] {
	if (featureIds.length === 0 || availableFeatures.length === 0) return []
	const matched: Feature[] = []
	const seen = new Set<string>()
	for (const queryId of featureIds) {
		if (typeof queryId !== 'string' || !queryId.trim()) continue
		for (let i = 0; i < availableFeatures.length; i += 1) {
			const candidate = availableFeatures[i]
			if (!candidate?.geometry || isDerivedPresentationFeature(candidate)) continue
			if (!featureMatchesQueryId(candidate, queryId)) continue
			const key = featureDedupKey(candidate, i)
			if (seen.has(key)) continue
			seen.add(key)
			matched.push(candidate)
		}
	}
	return matched
}

function collectGlowGeometries(
	geometry: Geometry,
	polygons: Polygon[],
	lines: Feature<LineString | MultiLineString>[],
): void {
	switch (geometry.type) {
		case 'Polygon':
			if (geometry.coordinates.length > 0) polygons.push(geometry)
			break
		case 'MultiPolygon':
			for (const polyCoords of geometry.coordinates) {
				if (polyCoords.length > 0) {
					polygons.push({ type: 'Polygon', coordinates: polyCoords })
				}
			}
			break
		case 'LineString':
			if (geometry.coordinates.length >= 2) {
				lines.push({ type: 'Feature', properties: {}, geometry })
			}
			break
		case 'MultiLineString':
			if (geometry.coordinates.some((coords) => coords.length >= 2)) {
				lines.push({ type: 'Feature', properties: {}, geometry })
			}
			break
		case 'GeometryCollection':
			for (const child of geometry.geometries) {
				if (child) collectGlowGeometries(child, polygons, lines)
			}
			break
		default:
			break
	}
}

function sliceRingProgressively(ring: Position[], progress: number): Position[] {
	if (ring.length < 2) return []
	if (progress >= 1) return ring
	if (progress <= 0) return []
	const line: Feature<LineString> = {
		type: 'Feature',
		properties: {},
		geometry: { type: 'LineString', coordinates: ring },
	}
	const km = Math.max(0, turfLength(line, { units: 'kilometers' }))
	if (km <= 0) return ring
	try {
		return lineSliceAlong(line, 0, km * progress, { units: 'kilometers' }).geometry.coordinates
	} catch {
		return ring
	}
}

function buildFeatureGlowMarkup(
	spec: StageFeatureGlowMarkupSpec,
	progress: number,
	opacity: number,
	phase: number,
	availableFeatures: readonly Feature[],
	fills: Feature<Polygon>[],
	glowLines: Feature<LineString>[],
): void {
	const color = spec.color ?? DEFAULT_FEATURE_GLOW_COLOR
	const baseFillOpacity = spec.fillOpacity ?? DEFAULT_FEATURE_GLOW_FILL_OPACITY
	const glowStyle: StageGlowStyle = spec.glowStyle ?? 'neon'
	const animate = spec.animate ?? 'pulse'
	const pulseSpeed = resolvePulseSpeed(spec.pulseSpeed)

	let effOpacity: number
	let glowPulse = 1
	let resolvedFillOpacity: number

	if (animate === 'fade') {
		effOpacity = progress * opacity
		if (effOpacity <= 0) return
		resolvedFillOpacity = clampProgress(baseFillOpacity * effOpacity)
	} else if (animate === 'draw') {
		if (progress <= 0) return
		effOpacity = opacity
		const fillRamp = clampProgress((progress - 0.2) / 0.6)
		resolvedFillOpacity = clampProgress(baseFillOpacity * fillRamp * opacity)
	} else {
		effOpacity = progress * opacity
		if (effOpacity <= 0) return
		const wave = 0.5 + 0.5 * Math.sin(phase * Math.PI * 2 * pulseSpeed)
		glowPulse = 0.8 + 0.32 * wave
		const fillPulse = 0.68 + 0.52 * wave
		resolvedFillOpacity = clampProgress(baseFillOpacity * fillPulse * effOpacity)
	}

	const sourceFeatures: Feature[] = []
	if (spec.featureIds && spec.featureIds.length > 0) {
		sourceFeatures.push(...matchStoryFeaturesByIds(spec.featureIds, availableFeatures))
	}
	if (spec.geojson) {
		sourceFeatures.push(...collectFeaturesFromGeoJSON(spec.geojson))
	}
	if (sourceFeatures.length === 0) return

	const polygons: Polygon[] = []
	const lineFeatures: Feature<LineString | MultiLineString>[] = []
	for (const feature of sourceFeatures) {
		if (feature.geometry) collectGlowGeometries(feature.geometry, polygons, lineFeatures)
	}
	if (polygons.length === 0 && lineFeatures.length === 0) return

	const isNeon = glowStyle === 'neon'
	const glowProps = isNeon
		? {
				markupId: spec.id,
				kind: spec.kind,
				glowStyle,
				outerColor: color,
				outerWidth: 14,
				outerBlur: 10,
				outerOpacity: clampProgress(effOpacity * 0.28 * glowPulse),
				midColor: color,
				midWidth: 7,
				midBlur: 4,
				midOpacity: clampProgress(effOpacity * 0.58 * glowPulse),
				coreColor: blendColorTowardWhite(color, 0.72),
				coreWidth: 2.5,
				coreBlur: 0.4,
				coreOpacity: clampProgress(effOpacity * 0.95),
			}
		: {
				markupId: spec.id,
				kind: spec.kind,
				glowStyle,
				outerColor: color,
				outerWidth: 8,
				outerBlur: 5,
				outerOpacity: clampProgress(effOpacity * 0.16 * glowPulse),
				midColor: '#ffffff',
				midWidth: 4.5,
				midBlur: 1,
				midOpacity: clampProgress(effOpacity * 0.45),
				coreColor: color,
				coreWidth: 2.2,
				coreBlur: 0,
				coreOpacity: clampProgress(effOpacity * 0.9),
			}

	let lineOrdinal = 0
	polygons.forEach((polygon, polyIndex) => {
		if (resolvedFillOpacity > 0.001) {
			fills.push({
				type: 'Feature',
				id: `${spec.id}:fill:${polyIndex}`,
				geometry: polygon,
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					fillColor: color,
					fillOpacity: resolvedFillOpacity,
				},
			})
		}

		for (const ring of polygon.coordinates) {
			if (!ring || ring.length < 2) continue
			const coords = animate === 'draw' ? sliceRingProgressively(ring, progress) : ring
			if (coords.length < 2) continue
			glowLines.push({
				type: 'Feature',
				id: `${spec.id}:glow:${lineOrdinal}`,
				geometry: { type: 'LineString', coordinates: coords },
				properties: { ...glowProps },
			})
			lineOrdinal += 1
		}
	})

	for (const lineFeature of lineFeatures) {
		const segments =
			animate === 'draw'
				? buildProgressiveRouteData([lineFeature], progress).lines.features
				: extractLineStrings(lineFeature)
		for (const segment of segments) {
			if (segment.geometry.coordinates.length < 2) continue
			glowLines.push({
				type: 'Feature',
				id: `${spec.id}:glow:${lineOrdinal}`,
				geometry: segment.geometry,
				properties: { ...glowProps },
			})
			lineOrdinal += 1
		}
	}
}

/**
 * Pure GeoJSON compiler for ephemeral Stage Mode animated markups.
 */
export function buildStageMarkupData(
	markups: readonly StageMarkupRenderItem[],
	storyFeatures: readonly Feature[] = [],
): StageMarkupDataBundle {
	const fills: Feature<Polygon>[] = []
	const lines: Feature<LineString>[] = []
	const arrows: Feature<Point>[] = []
	const labels: Feature<Point>[] = []
	const glowLines: Feature<LineString>[] = []
	const icons: Feature<Point>[] = []

	for (const item of markups) {
		const progress = clampProgress(item.progress)
		const opacity = item.opacity === undefined ? 1 : clampProgress(item.opacity)
		if (opacity <= 0) continue

		try {
			switch (item.spec.kind) {
				case 'curved-arrow':
					buildCurvedArrowMarkup(item.spec, progress, opacity, lines, arrows, labels)
					break
				case 'circle':
				case 'range-rings': {
					const phase = item.phase === undefined ? progress : clampProgress(item.phase)
					buildCircleOrRangeRingsMarkup(
						item.spec,
						progress,
						opacity,
						phase,
						fills,
						lines,
						labels,
						icons,
					)
					break
				}
				case 'dimension':
					buildDimensionMarkup(item.spec, progress, opacity, lines, arrows, labels)
					break
				case 'spotlight':
					buildSpotlightMarkup(item.spec, progress, opacity, fills, lines)
					break
				case 'feature-glow': {
					const phase = item.phase === undefined ? progress : clampProgress(item.phase)
					buildFeatureGlowMarkup(
						item.spec,
						progress,
						opacity,
						phase,
						storyFeatures,
						fills,
						glowLines,
					)
					break
				}
			}
		} catch {
			// Skip malformed ephemeral specs rather than crashing frame capture.
		}
	}

	return {
		fills: { type: 'FeatureCollection', features: fills },
		lines: { type: 'FeatureCollection', features: lines },
		arrows: { type: 'FeatureCollection', features: arrows },
		labels: { type: 'FeatureCollection', features: labels },
		glowLines: { type: 'FeatureCollection', features: glowLines },
		icons: { type: 'FeatureCollection', features: icons },
	}
}

function upsertGeoJSONSource(map: maplibregl.Map, sourceId: string, data: FeatureCollection): void {
	const existing = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined
	if (existing) {
		existing.setData(data)
	} else {
		map.addSource(sourceId, { type: 'geojson', data })
	}
}

function ensureStageMarkupLayersAboveDatasets(map: maplibregl.Map): void {
	if (typeof map.moveLayer !== 'function') return
	const styleLayers = map.getStyle()?.layers
	if (!styleLayers || styleLayers.length === 0) return

	const fillIdx = styleLayers.findIndex((layer) => layer.id === STAGE_MARKUP_FILL_LAYER_ID)
	if (fillIdx < 0) return

	const hasNonStageLayerAbove = styleLayers
		.slice(fillIdx + 1)
		.some((layer) => !layer.id.startsWith('earthly-stage-'))

	let outOfCanonicalOrder = false
	let lastMountedPos = -1
	for (const layerId of STAGE_MARKUP_LAYER_ORDER) {
		const pos = styleLayers.findIndex((layer) => layer.id === layerId)
		if (pos < 0) continue
		if (pos < lastMountedPos) {
			outOfCanonicalOrder = true
			break
		}
		lastMountedPos = pos
	}

	if (!hasNonStageLayerAbove && !outOfCanonicalOrder) return

	for (const layerId of STAGE_MARKUP_LAYER_ORDER) {
		if (map.getLayer(layerId)) {
			map.moveLayer(layerId)
		}
	}
}

export function applyStageMarkups(
	map: maplibregl.Map | null,
	markups: readonly StageMarkupRenderItem[],
	storyFeatures?: readonly Feature[],
): boolean {
	if (!map?.getStyle()) return false

	const needsStoryFeatures = markups.some(
		(item) =>
			item.spec.kind === 'feature-glow' &&
			Array.isArray(item.spec.featureIds) &&
			item.spec.featureIds.length > 0,
	)
	const resolvedFeatures = needsStoryFeatures
		? [...(storyFeatures ?? []), ...collectMapGeoJsonFeatures(map)]
		: (storyFeatures ?? [])

	const bundle = buildStageMarkupData(markups, resolvedFeatures)

	upsertGeoJSONSource(map, STAGE_MARKUP_FILL_SOURCE_ID, bundle.fills)
	upsertGeoJSONSource(map, STAGE_MARKUP_LINE_SOURCE_ID, bundle.lines)
	upsertGeoJSONSource(map, STAGE_MARKUP_ARROWS_SOURCE_ID, bundle.arrows)
	upsertGeoJSONSource(map, STAGE_MARKUP_LABELS_SOURCE_ID, bundle.labels)

	if (!map.getLayer(STAGE_MARKUP_FILL_LAYER_ID)) {
		map.addLayer({
			id: STAGE_MARKUP_FILL_LAYER_ID,
			type: 'fill',
			source: STAGE_MARKUP_FILL_SOURCE_ID,
			paint: {
				'fill-color': ['coalesce', ['get', 'fillColor'], '#0f172a'],
				'fill-opacity': ['coalesce', ['get', 'fillOpacity'], DEFAULT_SPOTLIGHT_DIM_OPACITY],
			},
		})
	}

	const hasGlow =
		bundle.glowLines.features.length > 0 || Boolean(map.getSource(STAGE_MARKUP_GLOW_SOURCE_ID))
	if (hasGlow) {
		upsertGeoJSONSource(map, STAGE_MARKUP_GLOW_SOURCE_ID, bundle.glowLines)
		const beforeGlowAnchor = map.getLayer(STAGE_MARKUP_CASING_LAYER_ID)
			? STAGE_MARKUP_CASING_LAYER_ID
			: undefined

		if (!map.getLayer(STAGE_MARKUP_GLOW_OUTER_LAYER_ID)) {
			map.addLayer(
				{
					id: STAGE_MARKUP_GLOW_OUTER_LAYER_ID,
					type: 'line',
					source: STAGE_MARKUP_GLOW_SOURCE_ID,
					layout: { 'line-cap': 'round', 'line-join': 'round' },
					paint: {
						'line-color': ['coalesce', ['get', 'outerColor'], DEFAULT_FEATURE_GLOW_COLOR],
						'line-width': ['coalesce', ['get', 'outerWidth'], 14],
						'line-blur': ['coalesce', ['get', 'outerBlur'], 10],
						'line-opacity': ['coalesce', ['get', 'outerOpacity'], 0.28],
					},
				},
				beforeGlowAnchor,
			)
		}

		if (!map.getLayer(STAGE_MARKUP_GLOW_MID_LAYER_ID)) {
			map.addLayer(
				{
					id: STAGE_MARKUP_GLOW_MID_LAYER_ID,
					type: 'line',
					source: STAGE_MARKUP_GLOW_SOURCE_ID,
					layout: { 'line-cap': 'round', 'line-join': 'round' },
					paint: {
						'line-color': ['coalesce', ['get', 'midColor'], DEFAULT_FEATURE_GLOW_COLOR],
						'line-width': ['coalesce', ['get', 'midWidth'], 7],
						'line-blur': ['coalesce', ['get', 'midBlur'], 4],
						'line-opacity': ['coalesce', ['get', 'midOpacity'], 0.58],
					},
				},
				beforeGlowAnchor,
			)
		}

		if (!map.getLayer(STAGE_MARKUP_GLOW_CORE_LAYER_ID)) {
			map.addLayer(
				{
					id: STAGE_MARKUP_GLOW_CORE_LAYER_ID,
					type: 'line',
					source: STAGE_MARKUP_GLOW_SOURCE_ID,
					layout: { 'line-cap': 'round', 'line-join': 'round' },
					paint: {
						'line-color': ['coalesce', ['get', 'coreColor'], '#ffffff'],
						'line-width': ['coalesce', ['get', 'coreWidth'], 2.5],
						'line-blur': ['coalesce', ['get', 'coreBlur'], 0.4],
						'line-opacity': ['coalesce', ['get', 'coreOpacity'], 0.95],
					},
				},
				beforeGlowAnchor,
			)
		}
	}

	if (!map.getLayer(STAGE_MARKUP_CASING_LAYER_ID)) {
		map.addLayer({
			id: STAGE_MARKUP_CASING_LAYER_ID,
			type: 'line',
			source: STAGE_MARKUP_LINE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': ['coalesce', ['get', 'casingColor'], '#ffffff'],
				'line-width': ['coalesce', ['get', 'casingWidth'], 7],
				'line-opacity': ['coalesce', ['get', 'casingOpacity'], 0.9],
			},
		})
	}

	if (!map.getLayer(STAGE_MARKUP_LINE_LAYER_ID)) {
		map.addLayer({
			id: STAGE_MARKUP_LINE_LAYER_ID,
			type: 'line',
			source: STAGE_MARKUP_LINE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': ['coalesce', ['get', 'strokeColor'], '#dc2626'],
				'line-width': ['coalesce', ['get', 'strokeWidth'], 4],
				'line-opacity': ['coalesce', ['get', 'strokeOpacity'], 0.98],
			},
		})
	}

	if (!map.getLayer(STAGE_MARKUP_ARROWS_LAYER_ID)) {
		map.addLayer({
			id: STAGE_MARKUP_ARROWS_LAYER_ID,
			type: 'symbol',
			source: STAGE_MARKUP_ARROWS_SOURCE_ID,
			layout: {
				'icon-image': STAGE_ARROW_IMAGE_ID,
				'icon-size': [
					'interpolate',
					['linear'],
					['coalesce', ['get', 'strokeWidth'], 3],
					1,
					0.52,
					4,
					0.72,
					10,
					0.95,
				],
				'icon-rotate': ['coalesce', ['get', 'arrowBearing'], 0],
				'icon-rotation-alignment': 'map',
				'icon-pitch-alignment': 'map',
				'icon-allow-overlap': true,
				'icon-ignore-placement': true,
			},
			paint: {
				'icon-color': ['coalesce', ['get', 'strokeColor'], '#dc2626'],
				'icon-halo-color': ['coalesce', ['get', 'casingColor'], '#ffffff'],
				'icon-halo-width': 1.5,
				'icon-opacity': ['coalesce', ['get', 'strokeOpacity'], 0.98],
			},
		})
	}

	const hasIcons =
		bundle.icons.features.length > 0 || Boolean(map.getSource(STAGE_MARKUP_ICONS_SOURCE_ID))
	if (hasIcons) {
		ensureStageMarkupIconImages(map, bundle.icons)
		upsertGeoJSONSource(map, STAGE_MARKUP_ICONS_SOURCE_ID, bundle.icons)
		const beforeIconAnchor = map.getLayer(STAGE_MARKUP_LABELS_LAYER_ID)
			? STAGE_MARKUP_LABELS_LAYER_ID
			: undefined

		if (!map.getLayer(STAGE_MARKUP_ICONS_LAYER_ID)) {
			map.addLayer(
				{
					id: STAGE_MARKUP_ICONS_LAYER_ID,
					type: 'symbol',
					source: STAGE_MARKUP_ICONS_SOURCE_ID,
					layout: {
						'icon-image': ['get', 'iconImage'],
						'icon-size': ['coalesce', ['get', 'iconSize'], 1],
						'icon-anchor': 'center',
						'icon-rotation-alignment': 'viewport',
						'icon-pitch-alignment': 'viewport',
						'icon-allow-overlap': true,
						'icon-ignore-placement': true,
					},
					paint: {
						'icon-opacity': ['coalesce', ['get', 'iconOpacity'], 1],
					},
				},
				beforeIconAnchor,
			)
		}
	}

	if (!map.getLayer(STAGE_MARKUP_LABELS_LAYER_ID)) {
		const textFont = resolveStageTextFont(map.getStyle())
		map.addLayer({
			id: STAGE_MARKUP_LABELS_LAYER_ID,
			type: 'symbol',
			source: STAGE_MARKUP_LABELS_SOURCE_ID,
			layout: {
				'text-field': ['get', 'label'],
				'text-font': [...textFont],
				'text-size': ['coalesce', ['get', 'textSize'], 13],
				'text-anchor': 'center',
				'text-allow-overlap': true,
				'text-ignore-placement': true,
				'text-padding': 4,
			},
			paint: {
				'text-color': ['coalesce', ['get', 'textColor'], '#0f172a'],
				'text-halo-color': ['coalesce', ['get', 'haloColor'], '#ffffff'],
				'text-halo-width': 2.5,
				'text-halo-blur': 0.5,
				'text-opacity': ['coalesce', ['get', 'textOpacity'], 1],
			},
		})
	}

	ensureStageMarkupLayersAboveDatasets(map)
	return true
}

export function clearStageMarkups(map: maplibregl.Map | null): void {
	if (!map?.getStyle()) return
	for (let i = STAGE_MARKUP_LAYER_ORDER.length - 1; i >= 0; i -= 1) {
		const layerId = STAGE_MARKUP_LAYER_ORDER[i]
		if (layerId && map.getLayer(layerId)) map.removeLayer(layerId)
	}
	for (const sourceId of STAGE_MARKUP_SOURCE_IDS) {
		if (map.getSource(sourceId)) map.removeSource(sourceId)
	}
}

export function waitForMapIdle(map: maplibregl.Map | null, timeoutMs = 8000): Promise<boolean> {
	if (!map) return Promise.resolve(false)
	if (!map.isMoving() && map.loaded() && map.areTilesLoaded()) {
		return Promise.resolve(true)
	}
	return new Promise((resolve) => {
		let settled = false
		const finish = (ok: boolean) => {
			if (settled) return
			settled = true
			window.clearTimeout(timer)
			map.off('idle', onIdle)
			resolve(ok)
		}
		const onIdle = () => finish(true)
		const timer = window.setTimeout(() => finish(false), timeoutMs)
		map.once('idle', onIdle)
	})
}
