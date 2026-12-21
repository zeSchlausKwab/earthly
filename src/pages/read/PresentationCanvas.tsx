import type { Feature, FeatureCollection, Geometry } from 'geojson'
import type * as maplibregl from 'maplibre-gl'
import {
	lazy,
	Suspense,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
	type RefObject,
} from 'react'
import { ControlGroup } from '@/components/ui/map'
import { FeaturePopup, type FeaturePopupData } from '@/features/geo-editor/components/FeaturePopup'
import {
	GeometryChoiceMenu,
	type GeometryChoiceItem,
} from '@/features/geo-editor/components/GeometryChoiceMenu'
import {
	GeoEditorMap,
	MapDisplayPopover,
	type MapDisplayBackground,
	type MapDisplayCalloutMode,
	type MapDisplayTheme,
} from '@/features/geo-editor/components/map'
import type { MapSource } from '@/features/geo-editor/components/map/types'
import type { EditorFeature } from '@/features/geo-editor/core/types'
import {
	exactPresentationBounds,
	usePresentationCamera,
} from '@/features/geo-editor/hooks/usePresentationCamera'
import { usePresentationMapLayers } from '@/features/geo-editor/hooks/usePresentationMapLayers'
import {
	presentationGeometryChoiceId,
	readPresentationFeatureProvenance,
	type PresentationFeatureProvenance,
} from '@/features/geo-editor/map-presentation/ids'
import {
	materializePresentationLayers,
	type MaterializedPresentationLayer,
	type PresentationLayerMaterializationInput,
} from '@/features/geo-editor/map-presentation/materialize'
import { getFeatureCallouts } from '@/lib/geo/callouts'
import { getMapBackground, setMapBackground, useSatelliteSettings } from '@/lib/satellite'
import { useTheme } from '@/lib/theme'

const LazyMapCallouts = lazy(() =>
	import('@/features/geo-editor/callouts/MapCallouts').then((m) => ({ default: m.MapCallouts })),
)

const EMPTY_DRAFT_FEATURES: EditorFeature[] = []
const EMPTY_SELECTED_FEATURE_IDS: string[] = []
const NOOP_CALLOUTS_CHANGE = () => {}

export interface PresentationCalloutDataset {
	readonly key: string
	readonly collection: FeatureCollection
}

/** Collect visible authored features (excluding derived line arrowheads) for Reader callouts. */
export function collectPresentationCalloutDatasets(
	materializedLayers: readonly MaterializedPresentationLayer[],
): PresentationCalloutDataset[] {
	return materializedLayers
		.filter((entry) => entry.layer.visible)
		.map((entry) => ({
			key: entry.instanceId,
			collection: {
				...entry.featureCollection,
				features: entry.featureCollection.features.slice(0, entry.sourceFeatureCount),
			},
		}))
}

export interface PresentationMapDisplayControlsProps {
	readonly backgroundMode: MapDisplayBackground
	readonly onBackgroundModeChange: (mode: MapDisplayBackground) => void
	readonly calloutsEnabled: boolean
	readonly calloutDisplayMode: MapDisplayCalloutMode
	readonly onToggleCallouts: () => void
	readonly onCalloutDisplayModeChange: (mode: MapDisplayCalloutMode) => void
	readonly theme: MapDisplayTheme
	readonly onThemeChange: (theme: MapDisplayTheme) => void
}

export function PresentationMapDisplayControls({
	backgroundMode,
	onBackgroundModeChange,
	calloutsEnabled,
	calloutDisplayMode,
	onToggleCallouts,
	onCalloutDisplayModeChange,
	theme,
	onThemeChange,
}: PresentationMapDisplayControlsProps) {
	return (
		<ControlGroup>
			<MapDisplayPopover
				backgroundMode={backgroundMode}
				onBackgroundModeChange={onBackgroundModeChange}
				calloutsEnabled={calloutsEnabled}
				calloutDisplayMode={calloutDisplayMode}
				onToggleCallouts={onToggleCallouts}
				onCalloutDisplayModeChange={onCalloutDisplayModeChange}
				theme={theme}
				onThemeChange={onThemeChange}
			/>
		</ControlGroup>
	)
}

export interface PresentationCanvasGeometryChoice {
	readonly id: string
	readonly feature: Feature<Geometry>
	readonly provenance: PresentationFeatureProvenance
	readonly entry: PresentationLayerMaterializationInput
}

interface PresentationCanvasGeometryChoiceRequest {
	readonly point: { readonly x: number; readonly y: number }
	readonly choices: readonly PresentationCanvasGeometryChoice[]
}

export function presentationFitCollection(
	layers: readonly PresentationLayerMaterializationInput[],
): FeatureCollection {
	const materialized = materializePresentationLayers(layers)
	return {
		type: 'FeatureCollection',
		features: materialized.flatMap((entry) =>
			entry.layer.visible
				? entry.featureCollection.features.slice(0, entry.sourceFeatureCount)
				: [],
		),
	}
}

/**
 * Seed MapLibre's initial viewport directly from the figure/Story camera (or
 * the fit collection's center) so basemap tiles load for the target region on
 * frame 0 instead of fetching stale workspace tiles and aborting after style.load.
 */
export function resolvePresentationInitialViewport(
	camera: import('@/lib/map-presentation').MapPresentationCameraV1 | undefined,
	fitFeatureCollection: FeatureCollection | undefined,
): {
	readonly center?: [number, number]
	readonly zoom?: number
	readonly bearing?: number
	readonly pitch?: number
} {
	if (camera) {
		return {
			center: [camera.center[0], camera.center[1]],
			zoom: camera.zoom,
			bearing: camera.bearing ?? 0,
			pitch: camera.pitch ?? 0,
		}
	}
	const bounds = exactPresentationBounds(fitFeatureCollection)
	if (bounds) {
		return {
			center: [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2],
		}
	}
	return {}
}

/** Collapse duplicate style-sublayer hits, but retain each authored instance. */
export function collectPresentationCanvasGeometryChoices(
	features: readonly Feature<Geometry>[],
	layers: readonly PresentationLayerMaterializationInput[],
): readonly PresentationCanvasGeometryChoice[] {
	const seen = new Set<string>()
	const choices: PresentationCanvasGeometryChoice[] = []
	for (const feature of features) {
		const provenance = readPresentationFeatureProvenance(feature.properties)
		if (!provenance) continue
		const id = presentationGeometryChoiceId(provenance)
		if (seen.has(id)) continue
		const entry = layers.find(
			(candidate) =>
				candidate.carrierId === provenance.carrierId &&
				candidate.layer.id === provenance.layerId &&
				candidate.layer.source === provenance.source &&
				candidate.sourceEvent,
		)
		if (!entry?.sourceEvent) continue
		seen.add(id)
		choices.push({ id, feature, provenance, entry })
	}
	return choices
}

function datasetName(entry: PresentationLayerMaterializationInput): string {
	const collection = entry.sourceEvent
		? (entry.featureCollection as FeatureCollection & {
				name?: string
				properties?: { name?: string }
			})
		: null
	return (
		collection?.name ??
		collection?.properties?.name ??
		entry.sourceEvent?.datasetId ??
		(typeof entry.layer.source === 'string' ? entry.layer.source.split(':').at(-1) : 'Local Map') ??
		'Map'
	)
}

function featureChoiceName(choice: PresentationCanvasGeometryChoice): string {
	const properties = (choice.feature.properties ?? {}) as Record<string, unknown>
	for (const candidate of [properties.name, properties.title, properties.label, properties.text]) {
		if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
	}
	return `${choice.feature.geometry.type} · ${choice.provenance.sourceFeatureId.slice(0, 8)}`
}

export interface PresentationCanvasProps {
	readonly carrierId: string
	readonly mapRef: RefObject<maplibregl.Map | null>
	readonly layers: readonly PresentationLayerMaterializationInput[]
	readonly camera?: import('@/lib/map-presentation').MapPresentationCameraV1
	readonly cameraIntentId: string
	readonly cameraDuration?: number
	readonly cameraAnimated?: boolean
	readonly interactive?: boolean
	readonly compact?: boolean
	readonly showControls?: boolean
	readonly showCallouts?: boolean
	readonly mapSource?: MapSource
	readonly persistViewport?: boolean
	readonly className?: string
	readonly ariaLabel?: string
	readonly overlay?: ReactNode
	readonly containerRef?: RefObject<HTMLDivElement | null>
	readonly onMapReadyChange?: (ready: boolean) => void
}

/** The shared live presentation canvas used by the large Reader map and in-flow figures. */
export function PresentationCanvas({
	carrierId,
	mapRef,
	layers,
	camera,
	cameraIntentId,
	cameraDuration,
	cameraAnimated,
	interactive = true,
	compact = false,
	showControls,
	showCallouts,
	mapSource,
	persistViewport = false,
	className = '',
	ariaLabel = compact ? 'Story figure map' : 'Story map',
	overlay,
	containerRef,
	onMapReadyChange,
}: PresentationCanvasProps) {
	const controlsVisible = showControls ?? !compact
	const calloutsVisible = showCallouts ?? !compact
	const internalContainerRef = useRef<HTMLDivElement>(null)
	const popupContainerRef = containerRef ?? internalContainerRef
	const loadedMapRef = useRef<maplibregl.Map | null>(null)
	const [mounted, setMounted] = useState(false)
	const [featurePopup, setFeaturePopup] = useState<FeaturePopupData | null>(null)
	const [geometryChoice, setGeometryChoice] =
		useState<PresentationCanvasGeometryChoiceRequest | null>(null)
	const [satelliteSettings] = useSatelliteSettings()
	const backgroundMode = getMapBackground(satelliteSettings)
	const [theme, setTheme] = useTheme()
	const [calloutsEnabled, setCalloutsEnabled] = useState(true)
	const [calloutDisplayMode, setCalloutDisplayMode] = useState<MapDisplayCalloutMode>('full')
	const { ready, materializedLayers, interactiveLayerIds } = usePresentationMapLayers({
		mapRef,
		mounted,
		layers,
	})
	const visibleCalloutDatasets = useMemo(
		() => collectPresentationCalloutDatasets(materializedLayers),
		[materializedLayers],
	)
	const hasCallouts = useMemo(
		() =>
			visibleCalloutDatasets.some((dataset) =>
				dataset.collection.features.some((feature) => getFeatureCallouts(feature).length > 0),
			),
		[visibleCalloutDatasets],
	)
	const fitFeatureCollection = useMemo(() => presentationFitCollection(layers), [layers])
	const initialViewport = useMemo(
		() => resolvePresentationInitialViewport(camera, fitFeatureCollection),
		[camera, fitFeatureCollection],
	)
	usePresentationCamera({
		mapRef,
		mounted,
		intent: {
			carrierId,
			intentId: cameraIntentId,
			...(camera ? { camera } : { fitFeatureCollection }),
			animated: cameraAnimated ?? !compact,
			...(cameraDuration !== undefined ? { duration: cameraDuration } : {}),
			padding: compact ? 14 : 48,
			fitMaxZoom: compact ? 14 : 16,
		},
	})

	useEffect(() => {
		return () => {
			if (loadedMapRef.current && mapRef.current === loadedMapRef.current) {
				mapRef.current = null
			}
			loadedMapRef.current = null
		}
	}, [mapRef])

	useEffect(() => {
		if (!mounted || typeof ResizeObserver === 'undefined') return
		const container = popupContainerRef.current
		const map = mapRef.current
		if (!container || !map) return
		const observer = new ResizeObserver(() => {
			try {
				map.resize()
			} catch {
				// Map may already be removed.
			}
		})
		observer.observe(container)
		return () => observer.disconnect()
	}, [mapRef, mounted, popupContainerRef])

	useEffect(() => {
		onMapReadyChange?.(mounted && ready)
		return () => onMapReadyChange?.(false)
	}, [mounted, onMapReadyChange, ready])

	useEffect(() => {
		if (process.env.NODE_ENV === 'production' || !mounted) return
		const container = popupContainerRef.current as
			| (HTMLDivElement & { __earthlyMap?: maplibregl.Map })
			| null
		const map = mapRef.current
		if (!container || !map) return
		// Scope the development inspection handle to this canvas; figures coexist with the Reader map.
		container.__earthlyMap = map
		return () => {
			if (container.__earthlyMap === map) delete container.__earthlyMap
		}
	}, [mapRef, mounted, popupContainerRef])

	useEffect(() => {
		if (!interactive || !mounted || !ready) return
		const map = mapRef.current
		if (!map) return

		const handleClick = (event: maplibregl.MapMouseEvent) => {
			const liveLayerIds = interactiveLayerIds.filter((id) => map.getLayer(id))
			if (liveLayerIds.length === 0) {
				setFeaturePopup(null)
				setGeometryChoice(null)
				return
			}
			const rendered = map.queryRenderedFeatures(event.point, { layers: liveLayerIds })
			const choices = collectPresentationCanvasGeometryChoices(
				rendered as unknown as Feature<Geometry>[],
				layers,
			)
			if (choices.length === 0) {
				setFeaturePopup(null)
				setGeometryChoice(null)
				return
			}
			if (choices.length > 1) {
				setFeaturePopup(null)
				setGeometryChoice({ point: { x: event.point.x, y: event.point.y }, choices })
				return
			}
			const selected = choices[0]
			if (!selected?.entry.sourceEvent) return
			setGeometryChoice(null)
			setFeaturePopup({
				dataset: selected.entry.sourceEvent as import('@/lib/nostr/geo-event').GeoDataset,
				feature: selected.feature,
				sourceCollection: selected.entry.featureCollection,
				clickPosition: { x: event.point.x, y: event.point.y },
				isOwner: false,
				datasetName: datasetName(selected.entry),
				presentation: selected.provenance,
			})
		}
		const handleMouseMove = (event: maplibregl.MapMouseEvent) => {
			const liveLayerIds = interactiveLayerIds.filter((id) => map.getLayer(id))
			const hit =
				liveLayerIds.length > 0
					? map.queryRenderedFeatures(event.point, { layers: liveLayerIds }).length > 0
					: false
			map.getCanvas().style.cursor = hit ? 'pointer' : ''
		}
		const handleMouseLeave = () => {
			map.getCanvas().style.cursor = ''
		}

		map.on('click', handleClick)
		map.on('mousemove', handleMouseMove)
		map.on('mouseout', handleMouseLeave)
		return () => {
			map.off('click', handleClick)
			map.off('mousemove', handleMouseMove)
			map.off('mouseout', handleMouseLeave)
			map.getCanvas().style.cursor = ''
		}
	}, [interactive, interactiveLayerIds, layers, mapRef, mounted, ready])

	return (
		// biome-ignore lint/a11y/useSemanticElements: Shared map/popover APIs require an HTMLDivElement container ref.
		<div
			ref={popupContainerRef}
			role="region"
			aria-label={ariaLabel}
			className={`earthly-reader-map relative min-h-0 overflow-hidden bg-muted ${className}`}
			data-presentation-ready={ready ? 'true' : 'false'}
		>
			<GeoEditorMap
				className="h-full w-full"
				mapSource={mapSource}
				center={initialViewport.center}
				zoom={initialViewport.zoom}
				bearing={initialViewport.bearing}
				pitch={initialViewport.pitch}
				persistViewport={persistViewport}
				showControls={controlsVisible}
				showBackgroundControl={false}
				showFullscreen={false}
				showLocate={controlsVisible}
				showPitch={controlsVisible}
				showGlobe={controlsVisible}
				controlsPosition="bottom-right"
				controlsChildren={
					controlsVisible ? (
						<PresentationMapDisplayControls
							backgroundMode={backgroundMode}
							onBackgroundModeChange={setMapBackground}
							calloutsEnabled={calloutsEnabled}
							calloutDisplayMode={calloutDisplayMode}
							onToggleCallouts={() => setCalloutsEnabled((current) => !current)}
							onCalloutDisplayModeChange={setCalloutDisplayMode}
							theme={theme}
							onThemeChange={setTheme}
						/>
					) : undefined
				}
				onLoad={(map) => {
					loadedMapRef.current = map
					mapRef.current = map
					setMounted(true)
				}}
			/>
			{interactive ? (
				<>
					{calloutsVisible && calloutsEnabled && hasCallouts ? (
						<Suspense fallback={null}>
							<LazyMapCallouts
								mapRef={mapRef}
								mounted={mounted}
								enabled={calloutsEnabled}
								displayMode={calloutDisplayMode}
								draftFeatures={EMPTY_DRAFT_FEATURES}
								draftVisible={false}
								selectedFeatureIds={EMPTY_SELECTED_FEATURE_IDS}
								authoringFeatureId={null}
								canAuthor={false}
								visibleDatasets={visibleCalloutDatasets}
								onCalloutsChange={NOOP_CALLOUTS_CHANGE}
							/>
						</Suspense>
					) : null}
					<FeaturePopup
						data={featurePopup}
						containerRef={popupContainerRef}
						placementMode="geometry"
						toolbarOffset={12}
						interactive
						onClose={() => setFeaturePopup(null)}
					/>
					{geometryChoice ? (
						<GeometryChoiceMenu
							items={geometryChoice.choices.map(
								(choice): GeometryChoiceItem => ({
									id: choice.id,
									name: featureChoiceName(choice),
									geometry: choice.feature.geometry,
									context: datasetName(choice.entry),
									presentationLayer: choice.provenance.layerId,
								}),
							)}
							point={geometryChoice.point}
							container={popupContainerRef.current}
							onChoose={(id) => {
								const selected = geometryChoice.choices.find((choice) => choice.id === id)
								setGeometryChoice(null)
								if (!selected?.entry.sourceEvent) return
								setFeaturePopup({
									dataset: selected.entry.sourceEvent as import('@/lib/nostr/geo-event').GeoDataset,
									feature: selected.feature,
									sourceCollection: selected.entry.featureCollection,
									clickPosition: geometryChoice.point,
									isOwner: false,
									datasetName: datasetName(selected.entry),
									presentation: selected.provenance,
								})
							}}
							onClose={() => setGeometryChoice(null)}
						/>
					) : null}
				</>
			) : null}
			{overlay}
		</div>
	)
}
