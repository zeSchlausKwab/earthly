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
	LineString,
	MultiLineString,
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
export const STAGE_MARKUP_LINE_SOURCE_ID = 'earthly-stage-markup-line-source'
export const STAGE_MARKUP_ARROWS_SOURCE_ID = 'earthly-stage-markup-arrows-source'
export const STAGE_MARKUP_LABELS_SOURCE_ID = 'earthly-stage-markup-labels-source'

export const STAGE_MARKUP_FILL_LAYER_ID = 'earthly-stage-markup-fill'
export const STAGE_MARKUP_CASING_LAYER_ID = 'earthly-stage-markup-casing'
export const STAGE_MARKUP_LINE_LAYER_ID = 'earthly-stage-markup-line'
export const STAGE_MARKUP_ARROWS_LAYER_ID = 'earthly-stage-markup-arrows'
export const STAGE_MARKUP_LABELS_LAYER_ID = 'earthly-stage-markup-labels'

const STAGE_MARKUP_LAYER_ORDER = [
	STAGE_MARKUP_FILL_LAYER_ID,
	STAGE_MARKUP_CASING_LAYER_ID,
	STAGE_MARKUP_LINE_LAYER_ID,
	STAGE_MARKUP_ARROWS_LAYER_ID,
	STAGE_MARKUP_LABELS_LAYER_ID,
] as const

const STAGE_MARKUP_SOURCE_IDS = [
	STAGE_MARKUP_FILL_SOURCE_ID,
	STAGE_MARKUP_LINE_SOURCE_ID,
	STAGE_MARKUP_ARROWS_SOURCE_ID,
	STAGE_MARKUP_LABELS_SOURCE_ID,
] as const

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

export interface StageRouteProgressOptions {
	readonly color?: string
	readonly glowColor?: string
	readonly casingColor?: string
	readonly width?: number
	readonly showHead?: boolean
	readonly showArrowHead?: boolean
}

export interface StageCurvedArrowMarkupSpec {
	readonly id: string
	readonly kind: 'curved-arrow'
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
}

export interface StageDimensionMarkupSpec {
	readonly id: string
	readonly kind: 'dimension'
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
	readonly center: readonly [number, number]
	readonly radiusMeters: number
	readonly dimOpacity?: number
	readonly strokeColor?: string
	readonly animate?: 'fade' | 'expand'
}

export type StageMarkupSpec =
	| StageCurvedArrowMarkupSpec
	| StageCircleMarkupSpec
	| StageDimensionMarkupSpec
	| StageSpotlightMarkupSpec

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
}

export interface StagePinHighlight {
	readonly lngLat: readonly [number, number]
	readonly label: string
	readonly subtitle?: string
	readonly color?: string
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
	const showHead = options.showHead !== false
	const showArrowHead = options.showArrowHead === true
	const headBearing = trailingBearingOfLines(lines)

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
				'line-color': glowColor,
				'line-width': width * 2.8,
				'line-opacity': 0.32,
				'line-blur': 4,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_GLOW_LAYER_ID, 'line-color', glowColor)
		map.setPaintProperty(STAGE_ROUTE_GLOW_LAYER_ID, 'line-width', width * 2.8)
	}

	if (!map.getLayer(STAGE_ROUTE_CASING_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_CASING_LAYER_ID,
			type: 'line',
			source: STAGE_ROUTE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': casingColor,
				'line-width': width + 4,
				'line-opacity': 0.9,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_CASING_LAYER_ID, 'line-color', casingColor)
		map.setPaintProperty(STAGE_ROUTE_CASING_LAYER_ID, 'line-width', width + 4)
	}

	if (!map.getLayer(STAGE_ROUTE_LINE_LAYER_ID)) {
		map.addLayer({
			id: STAGE_ROUTE_LINE_LAYER_ID,
			type: 'line',
			source: STAGE_ROUTE_SOURCE_ID,
			layout: { 'line-cap': 'round', 'line-join': 'round' },
			paint: {
				'line-color': color,
				'line-width': width,
				'line-opacity': 0.98,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_LINE_LAYER_ID, 'line-color', color)
		map.setPaintProperty(STAGE_ROUTE_LINE_LAYER_ID, 'line-width', width)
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
				'circle-radius': 13,
				'circle-color': glowColor,
				'circle-opacity': 0.38,
				'circle-blur': 0.5,
			},
		})
	} else {
		map.setPaintProperty(STAGE_ROUTE_HEAD_HALO_LAYER_ID, 'circle-color', glowColor)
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

function buildCircleOrRangeRingsMarkup(
	spec: StageCircleMarkupSpec,
	progress: number,
	opacity: number,
	phase: number,
	fills: Feature<Polygon>[],
	lines: Feature<LineString>[],
	labels: Feature<Point>[],
): void {
	const isRings = spec.kind === 'range-rings'
	const color = spec.color ?? (isRings ? '#0284c7' : '#f59e0b')
	const fillColor = spec.fillColor ?? color
	const fillOpacity = spec.fillOpacity ?? (isRings ? 0 : 0.16)
	const casingColor = '#ffffff'
	const width = spec.width ?? (isRings ? 2.5 : 3)
	const animate = spec.animate ?? 'expand'

	let radiusScale: number
	let effOpacity: number
	if (animate === 'fade') {
		radiusScale = 1
		effOpacity = progress * opacity
	} else if (animate === 'pulse') {
		const baseScale = 0.08 + 0.92 * progress
		const pulseFactor = 1 + 0.06 * Math.sin(phase * Math.PI * 4) * progress
		radiusScale = Math.max(0.08, baseScale * pulseFactor)
		effOpacity = opacity
	} else {
		radiusScale = 0.08 + 0.92 * progress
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
			fills.push({
				type: 'Feature',
				id: `${spec.id}:fill`,
				geometry: poly.geometry,
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					fillColor,
					fillOpacity: fillOpacity * effOpacity,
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

	const scaledRadii = sortedBaseRadii.map((r) => clampRadiusMeters(r * radiusScale))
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
			fills.push({
				type: 'Feature',
				id: `${spec.id}:fill`,
				geometry: outerPoly.geometry,
				properties: {
					markupId: spec.id,
					kind: spec.kind,
					fillColor,
					fillOpacity: fillOpacity * effOpacity,
				},
			})
		}
	}

	ringsFeature.geometry.coordinates.forEach((ringCoords, index) => {
		if (ringCoords.length < 2) return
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
				strokeOpacity: 0.92 * effOpacity,
				casingOpacity: 0.8 * effOpacity,
			},
		})
	})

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

/**
 * Pure GeoJSON compiler for ephemeral Stage Mode animated markups.
 */
export function buildStageMarkupData(
	markups: readonly StageMarkupRenderItem[],
): StageMarkupDataBundle {
	const fills: Feature<Polygon>[] = []
	const lines: Feature<LineString>[] = []
	const arrows: Feature<Point>[] = []
	const labels: Feature<Point>[] = []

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
					buildCircleOrRangeRingsMarkup(item.spec, progress, opacity, phase, fills, lines, labels)
					break
				}
				case 'dimension':
					buildDimensionMarkup(item.spec, progress, opacity, lines, arrows, labels)
					break
				case 'spotlight':
					buildSpotlightMarkup(item.spec, progress, opacity, fills, lines)
					break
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
	if (!hasNonStageLayerAbove) return

	for (const layerId of STAGE_MARKUP_LAYER_ORDER) {
		if (map.getLayer(layerId)) {
			map.moveLayer(layerId)
		}
	}
}

export function applyStageMarkups(
	map: maplibregl.Map | null,
	markups: readonly StageMarkupRenderItem[],
): boolean {
	if (!map?.getStyle()) return false

	const bundle = buildStageMarkupData(markups)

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
