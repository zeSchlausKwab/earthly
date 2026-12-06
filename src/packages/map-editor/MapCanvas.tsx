/**
 * MapCanvas — pure, standalone MapLibre canvas component layered over
 * `@/components/ui/map`.
 *
 * Accepts explicit style(s), viewport, controls configuration, geolocation
 * callbacks, and optional `displayOptions` (integrated `MapDisplayPopover`)
 * with zero Nostr, Blossom, router, or app-domain dependencies.
 */

import type * as maplibregl from 'maplibre-gl'
import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import {
	ControlGroup,
	Map as McnMap,
	MapControls,
	useMap,
	type LocateCoords,
	type MapViewport,
} from '@/components/ui/map'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
	MapDisplayPopover,
	type MapDisplayPopoverProps,
	type MapDisplayTheme,
} from '@/features/geo-editor/components/map/MapDisplayPopover'

export type MapCanvasStyleOption = string | maplibregl.StyleSpecification

export interface MapCanvasStyles {
	light?: MapCanvasStyleOption
	dark?: MapCanvasStyleOption
}

export type MapCanvasControlsPosition = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'

/**
 * Geolocation coordinate payload emitted by `MapCanvas`'s locate control,
 * aligned with Earthly's `{ lon, lat, accuracy }` coordinate shape.
 */
export type MapCanvasLocate = {
	lon: number
	lat: number
	accuracy?: number
} | null

export interface MapCanvasProps {
	/** Single style URL or MapLibre StyleSpecification applied to both light and dark themes. */
	style?: MapCanvasStyleOption
	/** Theme-aware styles for light and dark modes (takes precedence over `style`). */
	styles?: MapCanvasStyles
	/** Explicit theme override. Falls back to `displayOptions.theme` or document/system theme. */
	theme?: MapDisplayTheme
	/** Initial or controlled map viewport (`center`, `zoom`, `bearing`, `pitch`). */
	viewport?: Partial<MapViewport>
	/** Fired when the map viewport changes; pair with `viewport` for controlled mode. */
	onViewportChange?: (viewport: MapViewport) => void
	/** Optional MapLibre projection specification (e.g. `{ type: 'globe' }`). */
	projection?: maplibregl.ProjectionSpecification
	/** Show the loading status banner on the canvas. */
	loading?: boolean
	/** Additional CSS classes for the map container. Default: `'w-full h-full'`. */
	className?: string
	/** Child layers/overlays mounted inside the `<Map>` context (can call `useMap()`). */
	children?: ReactNode
	/** Fired exactly once per mounted map instance when its style first loads. */
	onLoad?: (map: maplibregl.Map) => void
	/** Render built-in MapControls (zoom, compass, locate, pitch, globe, fullscreen). Default: true. */
	showControls?: boolean
	/** Include zoom in/out buttons when `showControls` is true. Default: true. */
	showZoom?: boolean
	/** Include reset-north compass button when `showControls` is true. Default: true. */
	showCompass?: boolean
	/** Include fullscreen toggle when `showControls` is true. Default: true. */
	showFullscreen?: boolean
	/** Include 3D pitch toggle when `showControls` is true. Default: true. */
	showPitch?: boolean
	/** Include mercator/globe projection toggle when `showControls` is true. Default: true. */
	showGlobe?: boolean
	/** Include locate control when `showControls` is true. Default: true. */
	showLocate?: boolean
	/** Use continuous watchPosition tracking for the locate control. Default: true. */
	enableLocateTracking?: boolean
	/** Corner where the MapControls column is anchored. Default: `'bottom-right'`. */
	controlsPosition?: MapCanvasControlsPosition
	/** Extra CSS classes for positioning/clearance on the MapControls container. */
	controlsClassName?: string
	/** Additional controls appended inside the MapControls column. */
	controlsChildren?: ReactNode
	/** Fired by the locate control with tracked coordinates, or `null` when stopped. */
	onLocate?: (coords: MapCanvasLocate) => void
	/** Fired when geolocation fails or is denied by the browser/OS. */
	onLocateError?: (error: GeolocationPositionError | Error) => void
	/**
	 * Optional pure `MapDisplayPopover` configuration rendered inside the
	 * MapControls column when `showControls` is true.
	 */
	displayOptions?: MapDisplayPopoverProps
	/** Collapse MapLibre attribution behind its compact info toggle. Default: true. */
	attributionCompact?: boolean
	/** Render horizontal world copies when zoomed out. Default: true. */
	renderWorldCopies?: boolean
	/** Maximum zoom level. Default: 22. */
	maxZoom?: number
	/** Minimum zoom level. */
	minZoom?: number
	/** Whether map pan/zoom/rotate interactions are enabled. Default: true. */
	interactive?: boolean
	/** Preserve WebGL drawing buffer for canvas snapshot export. Default: true. */
	preserveDrawingBuffer?: boolean
}

const DEFAULT_VIEWPORT: MapViewport = {
	center: [0, 0],
	zoom: 2,
	bearing: 0,
	pitch: 0,
}

/**
 * Resolve `style` and `styles` props into the `{ light, dark }` slot object
 * expected by `@/components/ui/map`.
 */
export function resolveMapCanvasStyles(
	style?: MapCanvasStyleOption,
	styles?: MapCanvasStyles,
): MapCanvasStyles | undefined {
	if (styles) {
		if (style === undefined) return styles
		return {
			light: styles.light ?? style,
			dark: styles.dark ?? style,
		}
	}
	if (style !== undefined) {
		return { light: style, dark: style }
	}
	return undefined
}

/**
 * Translate mapcn's `{ longitude, latitude, accuracy }` locate payload into
 * Earthly's `{ lon, lat, accuracy }` shape.
 */
export function adaptLocateCoords(coords: LocateCoords | null): MapCanvasLocate {
	if (!coords) return null
	return {
		lon: coords.longitude,
		lat: coords.latitude,
		...(coords.accuracy !== undefined ? { accuracy: coords.accuracy } : {}),
	}
}

export function MapCanvas({
	style,
	styles,
	theme,
	viewport,
	onViewportChange,
	projection,
	loading = false,
	className = 'w-full h-full',
	children,
	onLoad,
	showControls = true,
	showZoom = true,
	showCompass = true,
	showFullscreen = true,
	showPitch = true,
	showGlobe = true,
	showLocate = true,
	enableLocateTracking = true,
	controlsPosition = 'bottom-right',
	controlsClassName,
	controlsChildren,
	onLocate,
	onLocateError,
	displayOptions,
	attributionCompact = true,
	renderWorldCopies = true,
	maxZoom = 22,
	minZoom,
	interactive = true,
	preserveDrawingBuffer = true,
}: MapCanvasProps) {
	const resolvedStyles = useMemo(() => resolveMapCanvasStyles(style, styles), [style, styles])
	const resolvedViewport = viewport ?? DEFAULT_VIEWPORT
	const resolvedTheme = theme ?? displayOptions?.theme

	const handleLocate = useMemo(() => {
		if (!onLocate) return undefined
		return (coords: LocateCoords | null) => {
			onLocate(adaptLocateCoords(coords))
		}
	}, [onLocate])

	const canvasContextAttributes = useMemo(
		() => (preserveDrawingBuffer ? { preserveDrawingBuffer: true } : undefined),
		[preserveDrawingBuffer],
	)

	const attributionControl = useMemo(() => ({ compact: attributionCompact }), [attributionCompact])

	return (
		<McnMap
			styles={resolvedStyles}
			theme={resolvedTheme}
			viewport={resolvedViewport}
			onViewportChange={onViewportChange}
			projection={projection}
			loading={loading}
			className={className}
			renderWorldCopies={renderWorldCopies}
			maxZoom={maxZoom}
			minZoom={minZoom}
			interactive={interactive}
			attributionControl={attributionControl}
			canvasContextAttributes={canvasContextAttributes}
		>
			<MapCanvasInternals onLoad={onLoad} attributionCompact={attributionCompact} />
			{showControls ? (
				<TooltipProvider>
					<MapControls
						position={controlsPosition}
						className={controlsClassName}
						showZoom={showZoom}
						showCompass={showCompass}
						showLocate={showLocate}
						showFullscreen={showFullscreen}
						showPitch={showPitch}
						showProjection={showGlobe}
						enableLocateTracking={enableLocateTracking}
						onLocate={handleLocate}
						onLocateError={onLocateError}
					>
						{displayOptions ? (
							<ControlGroup>
								<MapDisplayPopover {...displayOptions} />
							</ControlGroup>
						) : null}
						{controlsChildren}
					</MapControls>
				</TooltipProvider>
			) : null}
			{children}
		</McnMap>
	)
}

function MapCanvasInternals({
	onLoad,
	attributionCompact,
}: {
	onLoad?: (map: maplibregl.Map) => void
	attributionCompact: boolean
}) {
	const { map, isLoaded } = useMap()

	// Normalize the initial populated state of MapLibre's compact attribution
	// control so late-arriving tile credits do not auto-expand into a wide bar.
	useEffect(() => {
		if (!map || !attributionCompact || typeof MutationObserver === 'undefined') return
		const mapContainer = map.getContainer?.()
		if (!mapContainer) return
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

	// Fire onLoad exactly once per map instance when its style first loads.
	const firedForMapRef = useRef<maplibregl.Map | null>(null)
	const onLoadRef = useRef(onLoad)
	useEffect(() => {
		onLoadRef.current = onLoad
	}, [onLoad])

	useEffect(() => {
		if (!map || !isLoaded) return
		if (firedForMapRef.current === map) return
		firedForMapRef.current = map
		onLoadRef.current?.(map)
	}, [map, isLoaded])

	return null
}
