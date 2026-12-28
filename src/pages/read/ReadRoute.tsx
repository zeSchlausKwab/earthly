import { useActiveAccount } from 'applesauce-react/hooks'
import type { FeatureCollection } from 'geojson'
import type * as maplibregl from 'maplibre-gl'
import {
	AlertTriangle,
	ChevronLeft,
	ChevronRight,
	Clock,
	Layers3,
	Loader2,
	MapPinned,
	Maximize2,
	Minimize2,
	Pause,
	Pencil,
	Play,
} from 'lucide-react'
import { nip19 } from 'nostr-tools'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import squareLogoRose from '@/assets/square_logo_rose.svg'
import { RichContentRenderer, type GeoFeatureItem } from '@/components/editor'
import type { TimeMapMentionTarget } from '@/components/editor/RichContentRenderer'
import { UserProfile } from '@/components/user-profile'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { CommentAnnotationPopup } from '@/features/geo-editor/components/CommentAnnotationPopup'
import { useCommentGeometry } from '@/features/geo-editor/hooks/useCommentGeometry'
import { usePresentationSources } from '@/features/geo-editor/hooks/usePresentationSources'
import type { PresentationLayerMaterializationInput } from '@/features/geo-editor/map-presentation/materialize'
import {
	buildStoryTimeMapHref,
	hydrateStoryTimeMapPresentation,
	resolveSnapshotLayerInputs,
} from '@/features/geo-editor/map-presentation/storySource'
import { CommentsPanel } from '@/features/social/comments'
import { ZapDialogHost } from '@/features/social/comments/GeoSocialActions'
import { CurrentUserReactionSync } from '@/features/social/reactions/CurrentUserReactionSync'
import { parseGeoReference } from '@/lib/geo/reference'
import { useAvailableGeoFeatures } from '@/lib/hooks/useAvailableGeoFeatures'
import { useGeoDatasets } from '@/lib/hooks/useGeoDatasets'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { getArticleMapPresentation, type Article } from '@/lib/nostr/article'
import type { GeoComment } from '@/lib/nostr/geo-comment'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { naddrToCoordinate } from '@/lib/nostr/references'
import { catalogWindows } from '@/lib/nostr/catalogWindow'
import { formatRelativeDate } from '@/lib/nostr/temporal-sighting'
import { formatTemporalRange, type TimeMapContentV1 } from '@/lib/nostr/time-map'
import {
	applyAmbientSourcesToLayers,
	buildFallbackStoryPresentation,
	deriveStoryPresentationAuthorization,
	drivingStoryViewIndexes,
	getPresentationDatasetSource,
	getUsableMapPresentation,
	MAP_PRESENTATION_VERSION,
	parseAmbientOn,
	parseMapPresentationSource,
	reduceStoryMarkdownViews,
	resolveAmbientOn,
	scrollStoryViewIntoView,
	storyViewAtReadingLine,
	type MapPresentationAuthorization,
	type MapPresentationLayerV1,
	type MapPresentationParseResult,
	type MapPresentationSource,
	type PresentationLayerResolution,
	type PresentationSourceAuthorization,
	type StoryViewBlockV1,
	type StoryViewSnapshotV1,
} from '@/lib/map-presentation'
import { setBasemapStyle } from '@/lib/basemap'
import { setMapBackground } from '@/lib/satellite'
import { useTheme } from '@/lib/theme'
import { hasEarthlyNavigator, navigateEarthly } from '@/router/navigation'
import { useEarthlyRouteState } from '@/router/routeState'
import { PresentationCanvas } from './PresentationCanvas'
import { DeferredMapFigure } from './DeferredMapFigure'
import {
	applyStageMarkups,
	applyStageRouteOverlay,
	buildProgressiveRouteData,
	clearStageMarkups,
	clearStageRouteOverlay,
	computeStagePinLayout,
	estimateStagePinCardSize,
	STAGE_PIN_DOT_RADIUS_PX,
	waitForMapIdle,
	type EarthlyStageHandle,
	type StagePinHighlight,
} from './stageDirector'
import { useStoryReader } from './useStoryReader'
import './reader.css'

const ABSENT_PRESENTATION: MapPresentationParseResult = Object.freeze({
	status: 'absent',
	issues: [] as const,
})

interface ReaderReferenceLayer {
	readonly key: string
	readonly id: string
	readonly address: string
	readonly featureId?: string
	readonly source: MapPresentationSource
}

function mentionKey(address: string, featureId: string | undefined): string {
	return JSON.stringify([address, featureId ?? null])
}

function articleDate(story: Article): string {
	const timestamp = story.article.publishedAt ?? story.created_at
	const date = new Date(timestamp * 1000)
	return Number.isNaN(date.getTime())
		? formatRelativeDate(story.created_at)
		: date.toLocaleDateString()
}

function layerInputs(
	carrierId: string,
	presentationAuthor: string | undefined,
	layers: readonly PresentationLayerResolution[],
): readonly PresentationLayerMaterializationInput[] {
	return Object.freeze(
		layers.map((resolution) => ({
			carrierId,
			layer: resolution.layer,
			featureCollection: resolution.featureCollection,
			...(resolution.sourceEvent ? { sourceEvent: resolution.sourceEvent } : {}),
			...(presentationAuthor ? { presentationAuthor } : {}),
		})),
	)
}

function ReaderFigure({
	carrierId,
	story,
	snapshot,
	resolved,
	authorization,
	timeMaps,
	childDatasets,
}: {
	carrierId: string
	story: Article
	snapshot: StoryViewSnapshotV1
	resolved: readonly PresentationLayerResolution[]
	authorization: MapPresentationAuthorization
	timeMaps: ReadonlyMap<string, TimeMapContentV1>
	childDatasets: readonly GeoDataset[]
}) {
	const mapRef = useRef<maplibregl.Map | null>(null)
	const inputs = useMemo(
		() =>
			resolveSnapshotLayerInputs({
				carrierId,
				presentationAuthor: story.pubkey,
				state: snapshot.state,
				authorization,
				timeMaps,
				resolvedLayers: resolved,
				childDatasets,
			}),
		[authorization, carrierId, childDatasets, resolved, snapshot.state, story.pubkey, timeMaps],
	)
	return (
		<DeferredMapFigure>
		<PresentationCanvas
			carrierId={`${carrierId}:figure:${snapshot.view.id}`}
			mapRef={mapRef}
			layers={inputs}
			camera={snapshot.state.camera}
			cameraIntentId={`figure:${JSON.stringify(snapshot.state)}`}
			compact
			interactive={false}
			className="earthly-reader__figure-map"
		/>
		</DeferredMapFigure>
	)
}

function ReaderState({
	icon,
	title,
	detail,
}: {
	icon: 'loading' | 'warning'
	title: string
	detail: string
}) {
	return (
		<main className="earthly-reader-state">
			<a href="/" className="earthly-reader-state__brand" aria-label="Open Earthly">
				<img src={squareLogoRose} alt="" />
			</a>
			<div className="earthly-reader-state__card" role={icon === 'warning' ? 'alert' : 'status'}>
				{icon === 'loading' ? (
					<Loader2 className="size-5 animate-spin" />
				) : (
					<AlertTriangle className="size-5" />
				)}
				<div>
					<h1>{title}</h1>
					<p>{detail}</p>
				</div>
			</div>
		</main>
	)
}

function mapSourceAddress(datasetId: string, pubkey: string): string | null {
	try {
		return nip19.naddrEncode({ kind: GEO_EVENT_KIND, pubkey, identifier: datasetId })
	} catch {
		return null
	}
}

function timeMapSourceAddress(timeMapId: string, pubkey: string): string | null {
	try {
		return nip19.naddrEncode({ kind: TIME_MAP_KIND, pubkey, identifier: timeMapId })
	} catch {
		return null
	}
}

/** Navigate smoothly to a referenced Time Map route (preserving `?at=` or `?step=`). */
export function navigateToStoryTimeMap(target: TimeMapMentionTarget): string {
	const href = buildStoryTimeMapHref(target)
	if (hasEarthlyNavigator()) {
		navigateEarthly(href)
	} else if (typeof window !== 'undefined') {
		window.location.assign(href)
	}
	return href
}

/** Canonical, public, half-article/half-map Story reader. */
export function ReadRoute() {
	const route = useEarthlyRouteState()
	const currentUser = useActiveAccount()
	const isMobile = useIsMobile()
	const {
		story,
		loading,
		notFound,
		invalidAddress,
		timeMaps,
		timeMapsEose,
		timeMapChildDatasets,
	} = useStoryReader(route.id)
	const content = story?.article
	const storyPresentation = useMemo(
		() => (story ? getArticleMapPresentation(story.event) : ABSENT_PRESENTATION),
		[story],
	)
	const storyAuthorization = useMemo(
		() => deriveStoryPresentationAuthorization(content?.content),
		[content?.content],
	)
	const basePresentation = useMemo(
		() =>
			getUsableMapPresentation(storyPresentation) ??
			buildFallbackStoryPresentation(content?.content),
		[content?.content, storyPresentation],
	)
	const viewReduction = useMemo(
		() => reduceStoryMarkdownViews(basePresentation, content?.content),
		[basePresentation, content?.content],
	)
	const [activeViewIndex, setActiveViewIndex] = useState<number | null>(null)
	const activeViewIndexRef = useRef<number | null>(null)
	const [cameraRevision, setCameraRevision] = useState(0)
	const [cameraTransition, setCameraTransition] = useState<{
		readonly durationMs?: number
		readonly animated?: boolean
	}>({})
	const [stageMode, setStageMode] = useState(Boolean(route.stage))
	const hideStageChrome = route.chrome === false
	const [stageCalloutsVisible, setStageCalloutsVisible] = useState(!hideStageChrome)
	const [layerVisibilityOverrides, setLayerVisibilityOverrides] = useState<
		Readonly<Record<string, boolean>>
	>({})
	const [stagePin, setStagePin] = useState<StagePinHighlight | null>(null)
	const [stagePinPoint, setStagePinPoint] = useState<{
		readonly x: number
		readonly y: number
		readonly containerWidth: number
		readonly containerHeight: number
	} | null>(null)
	const [stagePinCardSize, setStagePinCardSize] = useState<{
		readonly width: number
		readonly height: number
	} | null>(null)
	const stagePinCardRef = useRef<HTMLDivElement>(null)
	const [, setTheme] = useTheme()
	const [followText, setFollowText] = useState(!route.stage)
	const articleScrollRef = useRef<HTMLDivElement>(null)
	const mapRef = useRef<maplibregl.Map | null>(null)
	const mapContainerRef = useRef<HTMLDivElement>(null)
	const [mapReady, setMapReady] = useState(false)
	const activeStoryRouteRef = useRef(route.id)
	const referenceOrdinalRef = useRef(0)
	const [referenceLayers, setReferenceLayers] = useState<readonly ReaderReferenceLayer[]>([])
	const [pendingReferenceZoom, setPendingReferenceZoom] = useState<string | null>(null)

	const parsedAmbient = useMemo(() => parseAmbientOn(route.on.join(',')), [route.on])
	const needsLegacyAmbientCatalog = parsedAmbient.tokens.some((token) => token.kind === 'legacy')
	useEffect(() => { if (needsLegacyAmbientCatalog) catalogWindows.all(GEO_EVENT_KIND) }, [needsLegacyAmbientCatalog])
	const { events: ambientCatalog } = useGeoDatasets(needsLegacyAmbientCatalog ? [{}] : null)
	const ambient = useMemo(
		() =>
			resolveAmbientOn(
				parsedAmbient,
				ambientCatalog
					.map(getPresentationDatasetSource)
					.filter((source): source is MapPresentationSource => Boolean(source)),
			),
		[ambientCatalog, parsedAmbient],
	)

	const effectiveState =
		activeViewIndex === null
			? viewReduction.initialState
			: (viewReduction.snapshots[activeViewIndex]?.state ?? viewReduction.initialState)
	const composedLayers = useMemo(() => {
		const withAmbient = applyAmbientSourcesToLayers(effectiveState.layers, ambient.sources)
		const usedIds = new Set(withAmbient.layers.map((layer) => layer.id))
		const mentions: MapPresentationLayerV1[] = []
		for (const reference of referenceLayers) {
			if (usedIds.has(reference.id)) continue
			usedIds.add(reference.id)
			mentions.push({
				id: reference.id,
				source: reference.source,
				...(reference.featureId ? { featureIds: [reference.featureId] } : {}),
				visible: true,
				opacityMultiplier: 1,
			})
		}
		const merged = [...withAmbient.layers, ...mentions]
		if (Object.keys(layerVisibilityOverrides).length === 0) return Object.freeze(merged)
		return Object.freeze(
			merged.map((layer) =>
				layer.id in layerVisibilityOverrides
					? { ...layer, visible: Boolean(layerVisibilityOverrides[layer.id]) }
					: layer,
			),
		)
	}, [ambient.sources, effectiveState.layers, layerVisibilityOverrides, referenceLayers])

	const runtimePresentation = useMemo<MapPresentationParseResult>(
		() => ({
			status: 'valid',
			value: {
				version: MAP_PRESENTATION_VERSION,
				...(effectiveState.camera ? { initialView: effectiveState.camera } : {}),
				layers: composedLayers,
			},
			issues: storyPresentation.issues,
		}),
		[composedLayers, effectiveState.camera, storyPresentation.issues],
	)
	const authorization = useMemo<MapPresentationAuthorization>(() => {
		const next = new Map<string, PresentationSourceAuthorization>(
			story ? storyAuthorization : [],
		)
		for (const source of ambient.sources) {
			next.set(source, Object.freeze({ source, scope: 'whole' as const }))
		}
		return next
	}, [ambient.sources, story, storyAuthorization])
	const hydratedPresentation = useMemo(
		() =>
			hydrateStoryTimeMapPresentation(runtimePresentation, authorization, timeMaps, {
				timeMapEose: timeMapsEose,
				layerVisibilityOverrides,
			}),
		[authorization, layerVisibilityOverrides, runtimePresentation, timeMaps, timeMapsEose],
	)
	const runtime = usePresentationSources({
		presentation: hydratedPresentation.presentation,
		authorization: hydratedPresentation.authorization,
	})
	const carrierId = story
		? `${story.kind}:${story.pubkey}:${story.dTag ?? route.id ?? 'story'}`
		: `reader:${route.id ?? 'invalid'}`
	const presentationLayers = useMemo(
		() => layerInputs(carrierId, story?.pubkey, runtime.layers),
		[carrierId, runtime.layers, story?.pubkey],
	)
	const resolvedCollections = useMemo(
		() =>
			new Map(
				runtime.layers.flatMap((entry) =>
					entry.sourceEvent ? [[entry.sourceEvent.event.id, entry.featureCollection] as const] : [],
				),
			),
		[runtime.layers],
	)
	const datasetFeatures = useAvailableGeoFeatures(runtime.sourceEvents, (event) =>
		resolvedCollections.get(event.event.id),
	)
	const availableFeatures = useMemo(() => {
		if (timeMaps.size === 0) return datasetFeatures
		const timeMapItems: GeoFeatureItem[] = []
		for (const [source, timeMap] of timeMaps) {
			const parsed = parseMapPresentationSource(source)
			if (!parsed) continue
			const address = timeMapSourceAddress(parsed.identifier, parsed.pubkey)
			if (!address) continue
			timeMapItems.push({
				id: `timemap:${source}`,
				name: timeMap.title?.trim() || parsed.identifier,
				address,
				entityType: 'dataset',
				datasetName: 'Time Map',
				geometryType: 'Time Map',
			})
		}
		return [...datasetFeatures, ...timeMapItems]
	}, [datasetFeatures, timeMaps])
	const { annotationPopupData, setAnnotationPopupData, handleCommentGeometryVisibility } =
		useCommentGeometry(mapRef, mapReady)

	const activateView = useCallback((view: StoryViewBlockV1, index: number) => {
		if (view.display === 'figure') return
		activeViewIndexRef.current = index
		setActiveViewIndex(index)
		setCameraRevision((revision) => revision + 1)
	}, [])
	const drivingIndexes = useMemo(
		() => drivingStoryViewIndexes(viewReduction.snapshots),
		[viewReduction.snapshots],
	)
	const presentView = (index: number | undefined) => {
		if (index === undefined) return
		const snapshot = viewReduction.snapshots[index]
		if (!snapshot || snapshot.view.display === 'figure') return
		setFollowText(false)
		activateView(snapshot.view, index)
		scrollStoryViewIntoView(articleScrollRef.current, index)
	}

	useEffect(() => {
		if (activeStoryRouteRef.current === route.id) return
		activeStoryRouteRef.current = route.id
		activeViewIndexRef.current = null
		setActiveViewIndex(null)
		setCameraRevision(0)
		setReferenceLayers([])
		setPendingReferenceZoom(null)
	}, [route.id])

	useEffect(() => {
		setStageMode(Boolean(route.stage))
		if (route.stage) setFollowText(false)
		setStageCalloutsVisible(route.chrome !== false)
	}, [route.chrome, route.stage])

	useEffect(() => {
		if (!stagePin || !mapReady || !mapRef.current) {
			setStagePinPoint(null)
			return
		}
		const map = mapRef.current
		const sync = () => {
			const projected = map.project([stagePin.lngLat[0], stagePin.lngLat[1]])
			if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) {
				setStagePinPoint(null)
				return
			}
			const container = mapContainerRef.current
			const canvas = map.getCanvas()
			const containerWidth = container?.clientWidth || canvas.clientWidth || 0
			const containerHeight = container?.clientHeight || canvas.clientHeight || 0
			setStagePinPoint({
				x: projected.x,
				y: projected.y,
				containerWidth,
				containerHeight,
			})
		}
		sync()
		map.on('move', sync)
		map.on('resize', sync)
		return () => {
			map.off('move', sync)
			map.off('resize', sync)
		}
	}, [mapReady, stagePin])

	useLayoutEffect(() => {
		if (!stagePin || !stagePinPoint) {
			setStagePinCardSize(null)
			return
		}
		const el = stagePinCardRef.current
		if (!el) return
		const width = Math.ceil(el.offsetWidth)
		const height = Math.ceil(el.offsetHeight)
		if (width <= 0 || height <= 0) return
		setStagePinCardSize((prev) =>
			prev && prev.width === width && prev.height === height ? prev : { width, height },
		)
	}, [stagePin, stagePinPoint])

	const stagePinLayout = useMemo(() => {
		if (!stagePin || !stagePinPoint) return null
		const fallbackSize = estimateStagePinCardSize(stagePin)
		return computeStagePinLayout({
			x: stagePinPoint.x,
			y: stagePinPoint.y,
			containerWidth: stagePinPoint.containerWidth,
			containerHeight: stagePinPoint.containerHeight,
			placement: stagePin.placement,
			cardWidth: stagePinCardSize?.width ?? fallbackSize.width,
			cardHeight: stagePinCardSize?.height ?? fallbackSize.height,
		})
	}, [stagePin, stagePinCardSize, stagePinPoint])

	useEffect(() => {
		const runtimeLayersRef = runtime.layers
		const unresolvedTimeMapsRef = hydratedPresentation.unresolvedTimeMapLayers
		const allFeatures = runtimeLayersRef.flatMap((entry) => entry.featureCollection.features)
		const handle: EarthlyStageHandle = {
			isReady: () =>
				Boolean(
					!loading &&
						story &&
						mapReady &&
						mapRef.current &&
						unresolvedTimeMapsRef.length === 0 &&
						runtimeLayersRef.every((entry) => entry.status === 'resolved'),
				),
			getStoryInfo: () => ({
				id: route.id,
				title: content?.title?.trim() || story?.dTag || 'Untitled Story',
				...(content?.summary?.trim() ? { summary: content.summary.trim() } : {}),
				...(content?.image?.trim() ? { image: content.image.trim() } : {}),
				views: viewReduction.snapshots.map((snapshot, index) => ({
					index,
					id: snapshot.view.id,
					title: snapshot.view.title,
					...(snapshot.view.caption ? { caption: snapshot.view.caption } : {}),
					...(snapshot.state.camera ? { camera: snapshot.state.camera } : {}),
				})),
				activeViewIndex: activeViewIndexRef.current,
				layerIds: composedLayers.map((layer) => layer.id),
			}),
			setStageMode: (enabled) => {
				setStageMode(enabled)
				if (enabled) setFollowText(false)
			},
			goToView: (viewIdOrIndex, options) => {
				setFollowText(false)
				setCameraTransition({
					durationMs: options?.durationMs,
					animated: options?.animated,
				})
				if (viewIdOrIndex === null) {
					activeViewIndexRef.current = null
					setActiveViewIndex(null)
					setCameraRevision((revision) => revision + 1)
					return true
				}
				const index =
					typeof viewIdOrIndex === 'number'
						? viewIdOrIndex
						: viewReduction.snapshots.findIndex((snapshot) => snapshot.view.id === viewIdOrIndex)
				const snapshot = viewReduction.snapshots[index]
				if (!snapshot) return false
				activeViewIndexRef.current = index
				setActiveViewIndex(index)
				setCameraRevision((revision) => revision + 1)
				return true
			},
			setLayerVisibility: (overrides) => {
				setLayerVisibilityOverrides((current) => ({ ...current, ...overrides }))
			},
			clearLayerOverrides: () => {
				setLayerVisibilityOverrides({})
			},
			setCamera: async (camera) => {
				const map = mapRef.current
				if (!map) return
				const padding = {
					top: camera.padding?.top ?? 0,
					bottom: camera.padding?.bottom ?? 0,
					left: camera.padding?.left ?? 0,
					right: camera.padding?.right ?? 0,
				}
				const target = {
					center: [camera.center[0], camera.center[1]] as [number, number],
					zoom: camera.zoom,
					bearing: camera.bearing ?? 0,
					pitch: camera.pitch ?? 0,
					padding,
				}
				if (camera.animated === false || camera.durationMs === 0) {
					map.jumpTo(target)
					return
				}
				await new Promise<void>((resolve) => {
					const done = () => {
						map.off('moveend', done)
						resolve()
					}
					map.once('moveend', done)
					map.easeTo({ ...target, duration: camera.durationMs ?? 1200 })
				})
			},
			flyTo: async (options) => {
				const map = mapRef.current
				if (!map) return
				const padding = {
					top: options.padding?.top ?? 0,
					bottom: options.padding?.bottom ?? 0,
					left: options.padding?.left ?? 0,
					right: options.padding?.right ?? 0,
				}
				await new Promise<void>((resolve) => {
					const done = () => {
						map.off('moveend', done)
						resolve()
					}
					map.once('moveend', done)
					map.flyTo({
						center: [options.center[0], options.center[1]],
						zoom: options.zoom,
						bearing: options.bearing ?? 0,
						pitch: options.pitch ?? 0,
						padding,
						duration: options.durationMs ?? 1800,
						...(options.curve !== undefined ? { curve: options.curve } : {}),
						...(options.speed !== undefined ? { speed: options.speed } : {}),
						essential: true,
					})
				})
			},
			setProjection: (type) => {
				const map = mapRef.current
				if (!map) return
				map.setProjection({ type })
			},
			setTheme: (nextTheme) => {
				setTheme(nextTheme)
			},
			setBasemapStyle: (nextStyle) => {
				setBasemapStyle(nextStyle)
			},
			setBackground: (mode) => {
				setMapBackground(mode)
			},
			setCalloutsVisible: (visible) => {
				setStageCalloutsVisible(visible)
			},
			setRouteProgress: (featureIds, progress, options) => {
				const map = mapRef.current
				if (!map) return false
				const ids = Array.isArray(featureIds) ? featureIds : [featureIds]
				const selected = ids.flatMap((id) =>
					allFeatures.filter((feature) => String(feature.id ?? '') === id),
				)
				if (selected.length === 0) return false
				const { lines, head } = buildProgressiveRouteData(selected, progress)
				applyStageRouteOverlay(map, lines, head, options)
				return true
			},
			clearRouteOverlay: () => {
				clearStageRouteOverlay(mapRef.current)
			},
			setMarkups: (markups) => {
				const map = mapRef.current
				if (!map) return false
				return applyStageMarkups(map, markups)
			},
			clearMarkups: () => {
				clearStageMarkups(mapRef.current)
			},
			setPinHighlight: (pin) => {
				setStagePin(pin)
			},
			waitForIdle: (timeoutMs) => waitForMapIdle(mapRef.current, timeoutMs),
			getMap: () => mapRef.current,
		}
		window.__earthlyStage = handle
		return () => {
			if (window.__earthlyStage === handle) delete window.__earthlyStage
		}
	}, [
		composedLayers,
		content?.image,
		content?.summary,
		content?.title,
		hydratedPresentation.unresolvedTimeMapLayers,
		loading,
		mapReady,
		route.id,
		runtime.layers,
		setTheme,
		story,
		viewReduction.snapshots,
	])

	useEffect(() => {
		if (!followText || stageMode || !articleScrollRef.current || drivingIndexes.length === 0) return
		const root = articleScrollRef.current
		let frame: number | undefined
		const update = () => {
			frame = undefined
			const bounds = root.getBoundingClientRect()
			const positions = drivingIndexes.flatMap((index) => {
				const element = root.querySelector<HTMLElement>(`[data-story-view-index="${index}"]`)
				return element ? [{ index, top: element.getBoundingClientRect().top }] : []
			})
			const index = storyViewAtReadingLine(
				positions,
				bounds.top + Math.min(bounds.height * 0.2, 120),
			)
			// Font/figure layout and scroll events can repeat without changing the
			// effective stage. Never take the camera back on those notifications.
			if (index === activeViewIndexRef.current) return
			activeViewIndexRef.current = index
			setActiveViewIndex(index)
			setCameraRevision((revision) => revision + 1)
		}
		const schedule = () => {
			if (frame === undefined) frame = window.requestAnimationFrame(update)
		}
		root.addEventListener('scroll', schedule, { passive: true })
		const observer = new ResizeObserver(schedule)
		observer.observe(root)
		const body = root.querySelector('.earthly-reader__body')
		if (body) observer.observe(body)
		schedule()
		return () => {
			root.removeEventListener('scroll', schedule)
			observer.disconnect()
			if (frame !== undefined) window.cancelAnimationFrame(frame)
		}
	}, [followText, drivingIndexes])

	const ensureReferenceLayer = useCallback(
		(address: string, featureId: string | undefined) => {
			const source = parseMapPresentationSource(naddrToCoordinate(address))?.coordinate
			if (!source) return null
			const key = mentionKey(address, featureId)
			const existing = referenceLayers.find((entry) => entry.key === key)
			if (existing) return existing.id
			referenceOrdinalRef.current += 1
			const id = `reader-reference-${referenceOrdinalRef.current}`
			setReferenceLayers((current) =>
				current.some((entry) => entry.key === key)
					? current
					: Object.freeze([...current, { key, id, address, featureId, source }]),
			)
			return id
		},
		[referenceLayers],
	)

	const handleMentionVisibilityToggle = useCallback(
		(address: string, featureId: string | undefined, visible: boolean) => {
			const key = mentionKey(address, featureId)
			if (!visible) {
				setReferenceLayers((current) => current.filter((entry) => entry.key !== key))
				return
			}
			ensureReferenceLayer(address, featureId)
		},
		[ensureReferenceLayer],
	)

	const handleMentionZoomTo = useCallback(
		(address: string, featureId: string | undefined) => {
			const reference = parseGeoReference(
				address.startsWith('naddr1')
					? `nostr:${address}${featureId ? `#${encodeURIComponent(featureId)}` : ''}`
					: address,
			)
			if (reference?.kind === 'coordinate') {
				mapRef.current?.flyTo({
					center: [reference.longitude, reference.latitude],
					zoom: 15,
					duration: 500,
				})
				return
			}
			const layerId = ensureReferenceLayer(address, featureId)
			if (layerId) setPendingReferenceZoom(layerId)
		},
		[ensureReferenceLayer],
	)

	useEffect(() => {
		if (!pendingReferenceZoom || !mapReady || !mapRef.current) return
		const matchingLayers = runtime.layers.filter(
			(entry) =>
				entry.layer.id === pendingReferenceZoom ||
				entry.layer.id.startsWith(`${pendingReferenceZoom}:`),
		)
		const features = matchingLayers.flatMap((entry) => entry.featureCollection.features)
		if (features.length === 0) return
		void import('@turf/turf').then(({ bbox }) => {
			const bounds = bbox({ type: 'FeatureCollection', features })
			if (!mapRef.current || bounds.length !== 4) return
			const [west, south, east, north] = bounds
			if ([west, south, east, north].some((value) => !Number.isFinite(value))) return
			if (west === east && south === north) {
				mapRef.current.flyTo({ center: [west, south], zoom: 15, duration: 500 })
			} else {
				mapRef.current.fitBounds(
					[
						[west, south],
						[east, north],
					],
					{ padding: 48, duration: 500 },
				)
			}
			setPendingReferenceZoom(null)
		})
	}, [mapReady, pendingReferenceZoom, runtime.layers])

	const handleTimeMapNavigate = useCallback((target: TimeMapMentionTarget) => {
		navigateToStoryTimeMap(target)
	}, [])

	const isMentionVisible = useCallback(
		(address: string, featureId: string | undefined) =>
			referenceLayers.some((entry) => entry.key === mentionKey(address, featureId)),
		[referenceLayers],
	)

	const handleZoomToBounds = useCallback((bounds: [number, number, number, number]) => {
		const map = mapRef.current
		if (!map) return
		const [west, south, east, north] = bounds
		if (west === east && south === north) map.flyTo({ center: [west, south], zoom: 15 })
		else
			map.fitBounds(
				[
					[west, south],
					[east, north],
				],
				{ padding: 48, duration: 500 },
			)
	}, [])

	const footerTimeMaps = useMemo(() => {
		const activeBySource = new Map(
			hydratedPresentation.resolvedTimeMaps.map((entry) => [entry.source, entry.activeStep]),
		)
		const entries: Array<{
			readonly source: string
			readonly address: string
			readonly title: string
			readonly stepCount: number
			readonly activeAt?: string
		}> = []
		for (const [source, timeMap] of timeMaps) {
			const parsed = parseMapPresentationSource(source)
			if (!parsed) continue
			const address = timeMapSourceAddress(parsed.identifier, parsed.pubkey)
			if (!address) continue
			const activeStep = activeBySource.get(source)
			entries.push({
				source,
				address,
				title: timeMap.title?.trim() || parsed.identifier,
				stepCount: timeMap.steps.length,
				...(activeStep ? { activeAt: activeStep.at } : {}),
			})
		}
		return entries
	}, [hydratedPresentation.resolvedTimeMaps, timeMaps])

	if (invalidAddress) {
		return (
			<ReaderState
				icon="warning"
				title="This Story address is not valid"
				detail="The reading route needs a kind-37520 naddr. Check the copied link and try again."
			/>
		)
	}
	if (loading) {
		return (
			<ReaderState
				icon="loading"
				title="Opening the Story"
				detail="Resolving the exact Story address and its referenced Maps…"
			/>
		)
	}
	if (notFound || !story || !content) {
		return (
			<ReaderState
				icon="warning"
				title="Story not found"
				detail="No current Story was available for this address. It may have been removed or its relay may be offline."
			/>
		)
	}

	const currentDrivingPosition =
		activeViewIndex === null ? -1 : drivingIndexes.indexOf(activeViewIndex)
	const activeSnapshot =
		activeViewIndex === null ? null : (viewReduction.snapshots[activeViewIndex] ?? null)
	const runtimeProblems = [
		...hydratedPresentation.unresolvedTimeMapLayers,
		...runtime.layers,
	].filter((entry) => entry.status !== 'resolved' && entry.status !== 'loading')
	const allIssues = [
		...runtime.issues,
		...viewReduction.issues,
		...ambient.issues.map((issue) => ({ path: 'on=', message: issue.message })),
	]
	const editLabel = currentUser?.pubkey === story.pubkey ? 'Edit Story' : 'Propose a Story edit'

	return (
		<TooltipProvider>
			<main
				className={`earthly-reader${stageMode ? ' earthly-reader--stage' : ''}${stageMode && hideStageChrome ? ' earthly-reader--chromeless' : ''}`}
				data-earthly-route-surface="reader"
				data-earthly-stage={stageMode ? 'true' : 'false'}
			>
				{!stageMode ? (
					<section ref={articleScrollRef} className="earthly-reader__article" aria-label="Story">
					<div className="earthly-reader__chrome">
						<a href="/" className="earthly-reader__mark" aria-label="Open Earthly">
							<img src={squareLogoRose} alt="" />
						</a>
						<Button
							type="button"
							variant="outline"
							size="icon-sm"
							className="earthly-reader__edit"
							onClick={() => navigateEarthly(`/story/${route.id}/edit`)}
							aria-label={editLabel}
							title={editLabel}
						>
							<Pencil className="size-3.5" />
						</Button>
					</div>

					<article className="earthly-reader__prose">
						<header className="earthly-reader__header">
							<p className="earthly-reader__kicker">Story · {articleDate(story)}</p>
							<h1>{content.title?.trim() || story.dTag || 'Untitled Story'}</h1>
							{content.summary?.trim() ? (
								<p className="earthly-reader__dek">{content.summary}</p>
							) : null}
							<div className="earthly-reader__byline">
								<UserProfile pubkey={story.pubkey} mode="avatar-name" size="sm" />
								<span>{formatRelativeDate(story.created_at)}</span>
								{viewReduction.snapshots.length > 0 ? (
									<span className="earthly-reader__map-hint">
										<MapPinned className="size-3" /> The map follows the Story
									</span>
								) : null}
							</div>
						</header>

						{content.image?.trim() ? (
							<img
								className="earthly-reader__cover"
								src={content.image}
								alt={content.title?.trim() || 'Story cover'}
								loading="eager"
							/>
						) : null}

						{drivingIndexes.length > 0 ? (
							<nav className="earthly-reader__presenter" aria-label="Story map presentation">
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="rounded-none"
									onClick={() => setFollowText((value) => !value)}
									aria-pressed={followText}
								>
									{followText ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
									{followText ? 'Pause follow' : 'Follow text'}
								</Button>
								<span className="earthly-reader__presenter-rule" />
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									className="rounded-none"
									disabled={currentDrivingPosition <= 0}
									onClick={() => presentView(drivingIndexes[currentDrivingPosition - 1])}
									aria-label="Previous map view"
								>
									<ChevronLeft className="size-3.5" />
								</Button>
								<span className="earthly-reader__presenter-count">
									{currentDrivingPosition < 0 ? 'Opening' : currentDrivingPosition + 1} /{' '}
									{drivingIndexes.length}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="rounded-none"
									disabled={currentDrivingPosition >= drivingIndexes.length - 1}
									onClick={() => presentView(drivingIndexes[currentDrivingPosition + 1])}
								>
									{currentDrivingPosition < 0 ? 'Present' : 'Next'}{' '}
									<ChevronRight className="size-3.5" />
								</Button>
								<span className="earthly-reader__presenter-rule" />
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									className="rounded-none"
									onClick={() => {
										setFollowText(false)
										setStageMode(true)
									}}
									aria-label="Fullscreen map stage"
									title="Fullscreen map stage"
								>
									<Maximize2 className="size-3.5" />
								</Button>
							</nav>
						) : null}
						{drivingIndexes.length > 0 && (
							<ol className="earthly-reader__timeline" aria-label="Story timeline">
								{drivingIndexes.map((index, step) => (
									<li key={viewReduction.snapshots[index]?.view.id}>
										<button
											type="button"
											onClick={() => presentView(index)}
											aria-current={index === activeViewIndex ? 'step' : undefined}
										>
											<span>{step + 1}</span>
											{viewReduction.snapshots[index]?.view.title}
										</button>
									</li>
								))}
							</ol>
						)}

						<RichContentRenderer
							content={content.content ?? ''}
							availableFeatures={availableFeatures}
							onMentionVisibilityToggle={handleMentionVisibilityToggle}
							onMentionZoomTo={handleMentionZoomTo}
							isMentionVisible={isMentionVisible}
							onTimeMapNavigate={handleTimeMapNavigate}
							onStoryViewActivate={activateView}
							activeStoryViewId={activeSnapshot?.view.id}
							renderStoryViewFigure={(_, index) => {
								const snapshot = viewReduction.snapshots[index]
								return snapshot ? (
									<ReaderFigure
										carrierId={carrierId}
										story={story}
										snapshot={snapshot}
										resolved={runtime.layers}
										authorization={authorization}
										timeMaps={timeMaps}
										childDatasets={timeMapChildDatasets}
									/>
								) : null
							}}
							emptyState="This Story has no narrative yet."
							className="earthly-reader__body"
						/>

						{footerTimeMaps.length > 0 || runtime.sourceEvents.length > 0 ? (
							<footer className="earthly-reader__sources">
								<h2>
									<Layers3 className="size-4" /> Maps in this Story
								</h2>
								<div>
									{footerTimeMaps.map((entry) => {
										const href = buildStoryTimeMapHref({
											address: entry.address,
											...(entry.activeAt ? { at: entry.activeAt } : {}),
										})
										return (
											<a
												key={entry.source}
												href={href}
												onClick={(event) => {
													if (
														event.defaultPrevented ||
														event.button !== 0 ||
														event.metaKey ||
														event.ctrlKey ||
														event.shiftKey ||
														event.altKey
													) {
														return
													}
													event.preventDefault()
													navigateToStoryTimeMap({
														address: entry.address,
														...(entry.activeAt ? { at: entry.activeAt } : {}),
														href,
													})
												}}
												className="earthly-reader__source"
											>
												<strong className="inline-flex items-center gap-1">
													<Clock className="size-3.5 shrink-0" aria-hidden="true" />
													{entry.title}
												</strong>
												<span>
													Time Map · {entry.stepCount} {entry.stepCount === 1 ? 'step' : 'steps'}
													{entry.activeAt ? ` · ${formatTemporalRange(entry.activeAt)}` : ''}
												</span>
											</a>
										)
									})}
									{runtime.sourceEvents.map((dataset) => {
										const address = mapSourceAddress(dataset.datasetId, dataset.pubkey)
										const collection = dataset.featureCollection as FeatureCollection & {
											name?: string
											properties?: { name?: string }
										}
										return (
											<a
												key={dataset.event.id}
												href={address ? `/map/${address}` : undefined}
												className="earthly-reader__source"
											>
												<strong>
													{collection.name ?? collection.properties?.name ?? dataset.datasetId}
												</strong>
												<span>{dataset.featureCollection.features.length} features</span>
											</a>
										)
									})}
								</div>
							</footer>
						) : null}

						{runtimeProblems.length > 0 || allIssues.length > 0 ? (
							<aside className="earthly-reader__diagnostics" aria-label="Map presentation notices">
								<AlertTriangle className="size-4" />
								<div>
									<strong>Some map material could not be shown.</strong>
									{runtimeProblems.map((problem) => (
										<p key={problem.layer.id}>{problem.error ?? problem.status}</p>
									))}
									{allIssues.slice(0, 4).map((issue) => (
										<p key={`${issue.path}:${issue.message}`}>{issue.message}</p>
									))}
								</div>
							</aside>
						) : null}

						<section className="earthly-reader__comments" aria-labelledby="reader-comments-title">
							<h2 id="reader-comments-title">Discussion</h2>
							<p>Comments and attached places stay rooted to this Story.</p>
							<CommentsPanel
								layout="flow"
								target={story}
								focusCommentId={route.commentId}
								availableFeatures={availableFeatures}
								onCommentGeojsonVisibilityChange={(comment: GeoComment, visible) =>
									handleCommentGeometryVisibility(comment, visible)
								}
								onZoomToCommentGeojson={(comment) => {
									if (comment.boundingBox) handleZoomToBounds(comment.boundingBox)
								}}
								onMentionVisibilityToggle={handleMentionVisibilityToggle}
								onMentionZoomTo={handleMentionZoomTo}
							/>
						</section>
					</article>
				</section>
				) : null}

				<PresentationCanvas
					carrierId={carrierId}
					mapRef={mapRef}
					containerRef={mapContainerRef}
					layers={presentationLayers}
					camera={effectiveState.camera}
					cameraIntentId={`${activeSnapshot?.view.id ?? 'opening'}:${cameraRevision}`}
					cameraDuration={cameraTransition.durationMs}
					cameraAnimated={cameraTransition.animated}
					showControls={!stageMode}
					showCallouts={stageMode ? stageCalloutsVisible : true}
					onMapReadyChange={setMapReady}
					className="earthly-reader__canvas"
					overlay={
						<>
							{stageMode && !hideStageChrome ? (
								<div className="earthly-stage-chrome">
									<div className="earthly-stage-chrome__top">
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => setStageMode(false)}
										>
											<Minimize2 className="size-3.5" />
											Back to Story
										</Button>
									</div>
									{drivingIndexes.length > 0 ? (
										<nav className="earthly-stage-chrome__bar" aria-label="Stage view navigation">
											<Button
												type="button"
												variant="ghost"
												size="icon-sm"
												disabled={currentDrivingPosition <= 0}
												onClick={() => presentView(drivingIndexes[currentDrivingPosition - 1])}
												aria-label="Previous map view"
											>
												<ChevronLeft className="size-4" />
											</Button>
											<div className="earthly-stage-chrome__title">
												<strong>
													{activeSnapshot?.view.title ?? (content.title?.trim() || 'Opening')}
												</strong>
												<span>
													{currentDrivingPosition < 0 ? 'Opening' : currentDrivingPosition + 1} /{' '}
													{drivingIndexes.length}
												</span>
											</div>
											<Button
												type="button"
												variant="ghost"
												size="icon-sm"
												disabled={currentDrivingPosition >= drivingIndexes.length - 1}
												onClick={() => presentView(drivingIndexes[currentDrivingPosition + 1])}
												aria-label="Next map view"
											>
												<ChevronRight className="size-4" />
											</Button>
										</nav>
									) : null}
								</div>
							) : null}
							{stagePin && stagePinPoint && stagePinLayout ? (
								<div
									className={`earthly-stage-pin earthly-stage-pin--${stagePinLayout.placement}`}
									data-placement={stagePinLayout.placement}
									style={{
										left: `${stagePinPoint.x}px`,
										top: `${stagePinPoint.y}px`,
										['--stage-pin-color' as string]: stagePin.color ?? '#f59e0b',
										['--stage-pin-dot-radius' as string]: `${STAGE_PIN_DOT_RADIUS_PX}px`,
										['--stage-pin-offset' as string]: `${stagePinLayout.offsetPx}px`,
										['--stage-pin-stem' as string]: `${stagePinLayout.stemLengthPx}px`,
										['--stage-pin-shift-x' as string]: `${stagePinLayout.shiftX}px`,
										['--stage-pin-shift-y' as string]: `${stagePinLayout.shiftY}px`,
									}}
								>
									<span className="earthly-stage-pin__dot" />
									{stagePinLayout.showStem ? <span className="earthly-stage-pin__stem" /> : null}
									<div ref={stagePinCardRef} className="earthly-stage-pin__card">
										<strong>{stagePin.label}</strong>
										{stagePin.subtitle ? <span>{stagePin.subtitle}</span> : null}
									</div>
								</div>
							) : null}
							<CommentAnnotationPopup
								data={annotationPopupData}
								containerRef={mapContainerRef}
								placementMode={isMobile ? 'dock' : 'geometry'}
								toolbarOffset={12}
								availableFeatures={availableFeatures}
								onMentionVisibilityToggle={handleMentionVisibilityToggle}
								onMentionZoomTo={handleMentionZoomTo}
								onClose={() => setAnnotationPopupData(null)}
							/>
						</>
					}
				/>
			</main>
			<CurrentUserReactionSync />
			<ZapDialogHost />
			<Toaster position={isMobile ? 'top-center' : 'bottom-center'} />
		</TooltipProvider>
	)
}
