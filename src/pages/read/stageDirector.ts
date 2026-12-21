import { length as turfLength, lineSliceAlong } from '@turf/turf'
import type { Feature, FeatureCollection, LineString, MultiLineString, Position } from 'geojson'
import type * as maplibregl from 'maplibre-gl'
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

export interface StageCameraOptions {
	readonly center: readonly [number, number]
	readonly zoom: number
	readonly bearing?: number
	readonly pitch?: number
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
 * Returns the sliced LineString features plus the leading tip coordinate.
 */
export function buildProgressiveRouteData(
	features: readonly Feature[],
	rawProgress: number,
): {
	readonly lines: FeatureCollection<LineString>
	readonly head: Position | null
} {
	const progress = clampProgress(rawProgress)
	const segments = features.flatMap(extractLineStrings)
	if (segments.length === 0 || progress <= 0) {
		const startCoord = segments[0]?.geometry.coordinates[0] ?? null
		return {
			lines: { type: 'FeatureCollection', features: [] },
			head: progress === 0 ? startCoord : null,
		}
	}

	const lengths = segments.map((seg) => Math.max(0, turfLength(seg, { units: 'kilometers' })))
	const totalKm = lengths.reduce((sum, len) => sum + len, 0)
	if (totalKm <= 0) {
		const lastSeg = segments[segments.length - 1]
		const head = lastSeg?.geometry.coordinates[lastSeg.geometry.coordinates.length - 1] ?? null
		return { lines: { type: 'FeatureCollection', features: segments }, head }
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

	return {
		lines: { type: 'FeatureCollection', features: out },
		head,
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

	const existingRoute = map.getSource(STAGE_ROUTE_SOURCE_ID) as
		| maplibregl.GeoJSONSource
		| undefined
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

	const headData: FeatureCollection =
		showHead && head
			? {
					type: 'FeatureCollection',
					features: [
						{
							type: 'Feature',
							properties: {},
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
}

export function clearStageRouteOverlay(map: maplibregl.Map | null): void {
	if (!map || !map.getStyle()) return
	for (const layerId of [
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
