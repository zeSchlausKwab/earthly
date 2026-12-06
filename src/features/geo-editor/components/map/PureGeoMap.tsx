import type * as maplibregl from 'maplibre-gl'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
// Aliased so we don't shadow the JS built-in `Map` constructor in this module.
import { Map as McnMap, MapControls, useMap, type LocateCoords } from '@/components/ui/map'
import { readStoredMapViewport, writeStoredMapViewport } from '@/lib/mapSession'
import { useDisplayIconImages } from './useDisplayIconImages'
import { useStyleImageMissingHandler } from './useStyleImageMissingHandler'

const DEFAULT_CENTER: [number, number] = [0, 0]
const DEFAULT_ZOOM = 2

/**
 * Subset of locate coordinates surfaced to consumers. We translate mapcn's
 * `{longitude, latitude, accuracy}` to the project's existing `{lon, lat,
 * accuracy}` shape so the existing `userLocation` state + `UserLocationMarker`
 * keep working unchanged.
 */
export type GeoEditorLocate = { lon: number; lat: number; accuracy?: number } | null

export type PureGeoMapStyle = string | maplibregl.StyleSpecification

export interface PureGeoMapStyles {
	light?: PureGeoMapStyle
	dark?: PureGeoMapStyle
}

export interface PureGeoMapProps {
	/** Explicit MapLibre style used for both light and dark themes when `styles` is omitted. */
	style?: PureGeoMapStyle
	/** Theme-aware `{ light, dark }` MapLibre style pair. Takes precedence over `style`. */
	styles?: PureGeoMapStyles
	center?: [number, number]
	zoom?: number
	bearing?: number
	pitch?: number
	/** Persist and restore the viewport via localStorage. Default: false. */
	persistViewport?: boolean
	children?: ReactNode
	className?: string
	/** Fired exactly once when the map is fully loaded. */
	onLoad?: (map: maplibregl.Map) => void
	/**
	 * Whether to render mapcn's built-in MapControls (zoom + compass + locate +
	 * fullscreen + pitch + globe). Default: true. Set false to render your own
	 * controls inside `children`.
	 */
	showControls?: boolean
	/** Position of the controls group. Default: 'bottom-right'. */
	controlsPosition?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
	/** Composition-specific clearance around the shared map controls. */
	controlsClassName?: string
	/** Include the fullscreen toggle. Default: true when showControls is true. */
	showFullscreen?: boolean
	/** Include the pitch (3D) toggle. Default: true when showControls is true. */
	showPitch?: boolean
	/** Include the mercator/globe projection toggle. Default: true when showControls is true. */
	showGlobe?: boolean
	/** Include the built-in locate control. Default: true. */
	showLocate?: boolean
	/** Collapse MapLibre attribution behind its info button. Default: true. */
	attributionCompact?: boolean
	/**
	 * Extra controls rendered inside the MapControls column, after the built-in
	 * groups. Use `ControlGroup` + `ControlButton` from `@/components/ui/map`
	 * to match the visual style.
	 */
	controlsChildren?: ReactNode
	/**
	 * Fired by the locate control with the user's tracked position, or `null`
	 * when tracking stops. Continuous tracking + accuracy preserved from the
	 * pre-swap LocateButton — see the `enableLocateTracking` flag in
	 * `@/components/ui/map`.
	 */
	onLocate?: (coords: GeoEditorLocate) => void
	/** Fired when the browser or operating system rejects a location request. */
	onLocateError?: (error: GeolocationPositionError | Error) => void
}

/**
 * Pure, host-agnostic MapLibre canvas layered over mapcn's `<Map>` primitive.
 *
 * Owns only MapLibre lifecycle concerns:
 *   - style / theme pass-through (`styles` or `style`)
 *   - initial viewport (+ optional localStorage persistence)
 *   - missing-sprite fallback + bundled display icon registration
 *   - compact attribution normalization
 *   - shared `MapControls` + `controlsChildren` slot
 *
 * Contains zero Nostr, Blossom, PMTiles announcement, or Earthly store imports.
 */
export function PureGeoMap({
	style,
	styles,
	center: centerProp,
	zoom: zoomProp,
	bearing: bearingProp,
	pitch: pitchProp,
	persistViewport = false,
	children,
	className = 'w-full h-full',
	onLoad,
	showControls = true,
	controlsPosition = 'bottom-right',
	controlsClassName,
	showFullscreen = true,
	showPitch = true,
	showGlobe = true,
	showLocate = true,
	attributionCompact = true,
	controlsChildren,
	onLocate,
	onLocateError,
}: PureGeoMapProps) {
	const storedViewport = useMemo(
		() => (persistViewport ? readStoredMapViewport() : null),
		[persistViewport],
	)
	const center = centerProp ?? storedViewport?.center ?? DEFAULT_CENTER
	const zoom = zoomProp ?? storedViewport?.zoom ?? DEFAULT_ZOOM
	const bearing = bearingProp ?? storedViewport?.bearing ?? 0
	const pitch = pitchProp ?? storedViewport?.pitch ?? 0

	const resolvedStyles = useMemo(() => {
		if (styles) return styles
		if (style !== undefined) return { light: style, dark: style }
		return undefined
	}, [styles, style])

	// Initial viewport (uncontrolled — mapcn's controlled mode requires
	// onViewportChange, which we don't expose). Memoised so identity stays
	// stable across renders and mapcn's init reads it once.
	const initialViewport = useMemo(
		() => ({
			center,
			zoom,
			bearing,
			pitch,
		}),
		[center, zoom, bearing, pitch],
	)

	// Adapt mapcn's `{longitude, latitude, accuracy}` to our existing
	// `{lon, lat, accuracy}` shape so consumers don't need to change.
	const handleLocate = useMemo(() => {
		if (!onLocate) return undefined
		return (coords: LocateCoords | null) => {
			if (!coords) {
				onLocate(null)
				return
			}
			onLocate({
				lon: coords.longitude,
				lat: coords.latitude,
				accuracy: coords.accuracy,
			})
		}
	}, [onLocate])

	return (
		<McnMap
			styles={resolvedStyles}
			viewport={initialViewport}
			className={className}
			renderWorldCopies={true}
			maxZoom={22}
			attributionControl={{ compact: attributionCompact }}
			// preserveDrawingBuffer moved into canvasContextAttributes in
			// maplibre-gl 5.x. Required for canvas snapshot export (share image).
			canvasContextAttributes={{ preserveDrawingBuffer: true }}
		>
			<PureMapInternals
				onLoad={onLoad}
				attributionCompact={attributionCompact}
				persistViewport={persistViewport}
			/>
			{showControls ? (
				<MapControls
					position={controlsPosition}
					className={controlsClassName}
					showZoom
					showCompass
					showLocate={showLocate}
					showFullscreen={showFullscreen}
					showPitch={showPitch}
					showProjection={showGlobe}
					// Preserves the pre-swap LocateButton behavior: continuous
					// watchPosition, accuracy surfaced, click-again-to-stop.
					enableLocateTracking
					onLocate={handleLocate}
					onLocateError={onLocateError}
				>
					{controlsChildren}
				</MapControls>
			) : null}
			{children}
		</McnMap>
	)
}

/**
 * Internal sentinel that runs pure MapLibre lifecycle effects depending on the
 * live map instance. Renders nothing. Lives inside `<Map>` so it can call
 * `useMap()`.
 */
function PureMapInternals({
	onLoad,
	attributionCompact,
	persistViewport,
}: {
	onLoad?: (map: maplibregl.Map) => void
	attributionCompact: boolean
	persistViewport: boolean
}) {
	const { map, isLoaded } = useMap()

	useStyleImageMissingHandler(map)
	useDisplayIconImages(map, isLoaded)

	// MapLibre briefly opens a compact AttributionControl when source credits
	// arrive after the control was created empty. On mobile that late auto-open
	// becomes a wide white bar above the sheet. Normalize only the first populated
	// state; the native summary remains fully interactive afterwards.
	useEffect(() => {
		if (!map || !attributionCompact) return
		const mapContainer = map.getContainer()
		let normalized = false
		const normalizeInitialState = () => {
			if (normalized) return
			const attribution = mapContainer.querySelector<HTMLElement>('.maplibregl-ctrl-attrib')
			if (
				!attribution ||
				attribution.classList.contains('maplibregl-attrib-empty') ||
				!attribution.classList.contains('maplibregl-compact')
			) {
				return
			}
			attribution.classList.remove('maplibregl-compact-show')
			attribution.removeAttribute('open')
			normalized = true
			observer.disconnect()
		}
		const observer = new MutationObserver(normalizeInitialState)
		observer.observe(mapContainer, {
			attributes: true,
			childList: true,
			subtree: true,
		})
		normalizeInitialState()
		return () => observer.disconnect()
	}, [map, attributionCompact])

	useEffect(() => {
		if (!map || !isLoaded || !persistViewport) return
		const persistCurrentViewport = () => {
			const center = map.getCenter().wrap()
			writeStoredMapViewport({
				version: 1,
				center: [center.lng, center.lat],
				zoom: map.getZoom(),
				bearing: map.getBearing(),
				pitch: map.getPitch(),
			})
		}
		persistCurrentViewport()
		map.on('moveend', persistCurrentViewport)
		return () => {
			map.off('moveend', persistCurrentViewport)
		}
	}, [map, isLoaded, persistViewport])

	// Fire onLoad exactly once when the map first becomes loaded.
	const onLoadFiredRef = useRef(false)
	const onLoadRef = useRef(onLoad)
	useEffect(() => {
		onLoadRef.current = onLoad
	}, [onLoad])
	useEffect(() => {
		if (!map || !isLoaded) return
		if (onLoadFiredRef.current) return
		onLoadFiredRef.current = true
		onLoadRef.current?.(map)
	}, [map, isLoaded])

	return null
}
