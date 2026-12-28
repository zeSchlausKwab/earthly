import type * as maplibregl from 'maplibre-gl'
import { PanelLeftOpen } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { CommentAnnotationPopup } from '@/features/geo-editor/components/CommentAnnotationPopup'
import { useCommentGeometry } from '@/features/geo-editor/hooks/useCommentGeometry'
import { usePresentationSources } from '@/features/geo-editor/hooks/usePresentationSources'
import type { PresentationLayerMaterializationInput } from '@/features/geo-editor/map-presentation/materialize'
import { setBasemapStyle } from '@/lib/basemap'
import { parseGeoReference } from '@/lib/geo/reference'
import { useAvailableGeoFeatures } from '@/lib/hooks/useAvailableGeoFeatures'
import {
	composeTimeMapStepPresentation,
	MAP_PRESENTATION_VERSION,
	parseMapPresentationSource,
	type MapPresentationCameraV1,
	type MapPresentationLayerV1,
	type MapPresentationParseResult,
	type MapPresentationSource,
	type PresentationLayerResolution,
} from '@/lib/map-presentation'
import type { GeoComment } from '@/lib/nostr/geo-comment'
import { naddrToCoordinate } from '@/lib/nostr/references'
import {
	formatTemporalRange,
	resolveTimeMapStep,
	type TimeMap,
	type TimeMapStepQuery,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import { setMapBackground } from '@/lib/satellite'
import { useTheme } from '@/lib/theme'
import { PresentationCanvas } from '@/pages/read/PresentationCanvas'
import {
	applyStageMarkups,
	applyStageRouteOverlay,
	buildProgressiveRouteData,
	clearStageMarkups,
	clearStageRouteOverlay,
	waitForMapIdle,
	type EarthlyStageHandle,
} from '@/pages/read/stageDirector'
import { TimeMapEditorPanel } from './TimeMapEditorPanel'
import { TimeMapMarginPanel, type TimeMapMarginTab } from './TimeMapMarginPanel'
import { TimeMapScrubberDock } from './TimeMapScrubberDock'
import {
	deriveTimeMapPresentationAuthorization,
	usePrefersReducedMotion,
} from './useTimeMapData'
import './timeMap.css'

interface ViewerReferenceLayer {
	readonly key: string
	readonly id: string
	readonly address: string
	readonly featureId?: string
	readonly source: MapPresentationSource
}

function mentionKey(address: string, featureId: string | undefined): string {
	return JSON.stringify([address, featureId ?? null])
}

function toMaterializationInputs(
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

export interface TimeMapViewerProps {
	readonly timeMap: TimeMap
	/** Initial URL query (`?at=`, `?step=`) used to pick the initial active step. */
	readonly initialQuery?: TimeMapStepQuery
	/** Clean capture presentation mode (`?stage=1`). */
	readonly stageMode?: boolean
	/** Hide all surrounding UI chrome (`?chrome=0`), leaving full-bleed map + minimal caption pill. */
	readonly chromeless?: boolean
	/** Whether the Time Map editor/proposal drawer is open (`/timemap/$id/edit`). */
	readonly editMode?: boolean
	/** Optional deep-linked comment d-tag (`/timemap/$id/comment/$commentId`). */
	readonly focusCommentId?: string
	/** Initial drawer tab (`briefing` | `steps` | `comments` | `proposals`). */
	readonly initialTab?: TimeMapMarginTab
	/** Fired whenever the viewed step changes (scrubber, keyboard, play, or stage director). */
	readonly onActiveStepChange?: (step: TimeMapStepV1, index: number) => void
	readonly onEditOrPropose?: () => void
	readonly onExitEdit?: () => void
	readonly onPublished?: (updated: TimeMap) => void
}

/**
 * Full Time Map (`kind 37528`) viewer:
 * - Composes active step layers (`composeTimeMapStepPresentation`) onto Earthly's MapLibre `PresentationCanvas`
 * - Floating chronological scrubber dock (`TimeMapScrubberDock`) with Play/Pause respecting `prefers-reduced-motion`
 * - Collapsible margin drawer (`TimeMapMarginPanel`) or authoring drawer (`TimeMapEditorPanel`)
 * - Borderless `?stage=1&chrome=0` capture view + `window.__earthlyStage` director hook for `devdirector`
 */
export function TimeMapViewer({
	timeMap,
	initialQuery,
	stageMode: initialStageMode = false,
	chromeless = false,
	editMode = false,
	focusCommentId,
	initialTab = 'briefing',
	onActiveStepChange,
	onEditOrPropose,
	onExitEdit,
	onPublished,
}: TimeMapViewerProps) {
	const prefersReducedMotion = usePrefersReducedMotion()
	const [, setTheme] = useTheme()
	const mapRef = useRef<maplibregl.Map | null>(null)
	const mapContainerRef = useRef<HTMLDivElement>(null)
	const [mapReady, setMapReady] = useState(false)
	const [stageMode, setStageMode] = useState(initialStageMode)
	const [stageCalloutsVisible, setStageCalloutsVisible] = useState(!chromeless)
	const [marginCollapsed, setMarginCollapsed] = useState(false)
	const [isPlaying, setIsPlaying] = useState(false)
	const [cadenceMs, setCadenceMs] = useState(3000)
	const [cameraRevision, setCameraRevision] = useState(0)
	const [cameraTransition, setCameraTransition] = useState<{
		readonly durationMs?: number
		readonly animated?: boolean
	}>({})
	const [layerVisibilityOverrides, setLayerVisibilityOverrides] = useState<
		Readonly<Record<string, boolean>>
	>({})
	const [referenceLayers, setReferenceLayers] = useState<readonly ViewerReferenceLayer[]>([])
	const [pendingReferenceZoom, setPendingReferenceZoom] = useState<string | null>(null)
	const referenceOrdinalRef = useRef(0)

	const steps = timeMap.steps

	const initialResolvedIndex = useMemo(() => {
		if (steps.length === 0) return 0
		const resolved = resolveTimeMapStep(steps, initialQuery ?? {}, timeMap.defaultLanding)
		if (!resolved) return 0
		const idx = steps.findIndex((step) => step.id === resolved.id)
		return idx >= 0 ? idx : 0
	}, [initialQuery?.at, initialQuery?.step, steps, timeMap.defaultLanding])

	const [activeIndex, setActiveIndex] = useState(initialResolvedIndex)
	const activeIndexRef = useRef(activeIndex)
	activeIndexRef.current = activeIndex

	// Re-sync when URL query or Time Map identity changes.
	const identityKey = `${timeMap.timeMapCoordinate ?? timeMap.id}:${initialQuery?.at ?? ''}:${initialQuery?.step ?? ''}`
	const lastIdentityKeyRef = useRef(identityKey)
	useEffect(() => {
		if (lastIdentityKeyRef.current === identityKey) return
		lastIdentityKeyRef.current = identityKey
		setActiveIndex(initialResolvedIndex)
		setIsPlaying(false)
	}, [identityKey, initialResolvedIndex])

	useEffect(() => {
		setStageMode(initialStageMode)
		setStageCalloutsVisible(!chromeless)
	}, [chromeless, initialStageMode])

	// Keep activeIndex in bounds if steps shrink during an edit/proposal accept.
	const clampedIndex = steps.length > 0 ? Math.min(Math.max(0, activeIndex), steps.length - 1) : 0
	const activeStep = steps[clampedIndex]

	const selectStepIndex = useCallback(
		(nextIndex: number, options?: { keepPlaying?: boolean; durationMs?: number; animated?: boolean }) => {
			if (steps.length === 0) return
			const bounded = Math.min(Math.max(0, nextIndex), steps.length - 1)
			if (!options?.keepPlaying) {
				setIsPlaying(false)
			}
			setCameraTransition({
				durationMs: options?.durationMs,
				animated: options?.animated,
			})
			setActiveIndex(bounded)
			setCameraRevision((rev) => rev + 1)
			const step = steps[bounded]
			if (step) onActiveStepChange?.(step, bounded)
		},
		[onActiveStepChange, steps],
	)

	// Stop auto-advance if reduced motion becomes enabled.
	useEffect(() => {
		if (prefersReducedMotion && isPlaying) {
			setIsPlaying(false)
		}
	}, [isPlaying, prefersReducedMotion])

	// Auto-advance timer while playing.
	useEffect(() => {
		if (!isPlaying || steps.length < 2) return undefined
		const timer = window.setInterval(() => {
			const next = activeIndexRef.current + 1
			if (next >= steps.length) {
				setIsPlaying(false)
				return
			}
			selectStepIndex(next, { keepPlaying: true })
		}, cadenceMs)
		return () => window.clearInterval(timer)
	}, [cadenceMs, isPlaying, selectStepIndex, steps.length])

	const handleTogglePlay = useCallback(() => {
		if (steps.length < 2) return
		if (isPlaying) {
			setIsPlaying(false)
			return
		}
		if (clampedIndex >= steps.length - 1) {
			// Restart from the first step when clicking Play at the end.
			selectStepIndex(0, { keepPlaying: true })
		}
		setIsPlaying(true)
	}, [clampedIndex, isPlaying, selectStepIndex, steps.length])

	// Keyboard Left/Right arrows scrub steps when not typing in a form field.
	useEffect(() => {
		if (editMode || steps.length < 2) return undefined
		const handleKeyDown = (event: KeyboardEvent) => {
			const target = event.target as HTMLElement | null
			if (
				target &&
				(target.tagName === 'INPUT' ||
					target.tagName === 'TEXTAREA' ||
					target.tagName === 'SELECT' ||
					target.isContentEditable)
			) {
				return
			}
			if (event.key === 'ArrowLeft' && clampedIndex > 0) {
				event.preventDefault()
				selectStepIndex(clampedIndex - 1)
			} else if (event.key === 'ArrowRight' && clampedIndex < steps.length - 1) {
				event.preventDefault()
				selectStepIndex(clampedIndex + 1)
			}
		}
		window.addEventListener('keydown', handleKeyDown)
		return () => window.removeEventListener('keydown', handleKeyDown)
	}, [clampedIndex, editMode, selectStepIndex, steps.length])

	// Compose active step MapPresentationV1 via Wave 1 pure helper.
	const composedPresentation = useMemo(
		() => composeTimeMapStepPresentation(timeMap.timeMap, activeStep),
		[activeStep, timeMap.timeMap],
	)

	const composedLayers = useMemo(() => {
		const usedIds = new Set(composedPresentation.layers.map((layer) => layer.id))
		const mentionLayers: MapPresentationLayerV1[] = []
		for (const refLayer of referenceLayers) {
			if (usedIds.has(refLayer.id)) continue
			usedIds.add(refLayer.id)
			mentionLayers.push({
				id: refLayer.id,
				source: refLayer.source,
				...(refLayer.featureId ? { featureIds: [refLayer.featureId] } : {}),
				visible: true,
				opacityMultiplier: 1,
			})
		}
		const merged = [...composedPresentation.layers, ...mentionLayers]
		if (Object.keys(layerVisibilityOverrides).length === 0) return Object.freeze(merged)
		return Object.freeze(
			merged.map((layer) =>
				layer.id in layerVisibilityOverrides
					? { ...layer, visible: Boolean(layerVisibilityOverrides[layer.id]) }
					: layer,
			),
		)
	}, [composedPresentation.layers, layerVisibilityOverrides, referenceLayers])

	const runtimePresentation = useMemo<MapPresentationParseResult>(
		() => ({
			status: 'valid',
			value: {
				version: MAP_PRESENTATION_VERSION,
				...(composedPresentation.camera ? { initialView: composedPresentation.camera } : {}),
				layers: composedLayers,
			},
			issues: [],
		}),
		[composedLayers, composedPresentation.camera],
	)

	const authorization = useMemo(
		() =>
			deriveTimeMapPresentationAuthorization(
				timeMap.timeMap,
				referenceLayers.map((ref) => ref.source),
			),
		[referenceLayers, timeMap.timeMap],
	)

	const runtime = usePresentationSources({
		presentation: runtimePresentation,
		authorization,
	})

	const carrierId = `${timeMap.kind}:${timeMap.pubkey}:${timeMap.dTag ?? timeMap.id}`
	const presentationLayers = useMemo(
		() => toMaterializationInputs(carrierId, timeMap.pubkey, runtime.layers),
		[carrierId, runtime.layers, timeMap.pubkey],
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

	const availableFeatures = useAvailableGeoFeatures(runtime.sourceEvents, (event) =>
		resolvedCollections.get(event.event.id),
	)

	// Comment geo-annotations on MapLibre (scoped to active step + unanchored series annotations by CommentsPanel).
	const {
		annotationPopupData,
		setAnnotationPopupData,
		handleCommentGeometryVisibility,
	} = useCommentGeometry(mapRef, mapReady)
	const [visibleGeojsonCommentIds, setVisibleGeojsonCommentIds] = useState<Set<string>>(
		() => new Set(),
	)

	const handleToggleCommentGeojson = useCallback(
		(comment: GeoComment, visible: boolean) => {
			const commentId = comment.commentId ?? comment.id ?? ''
			if (!commentId) return
			handleCommentGeometryVisibility(comment, visible)
			setVisibleGeojsonCommentIds((prev) => {
				const alreadyHas = prev.has(commentId)
				if (visible && alreadyHas) return prev
				if (!visible && !alreadyHas) return prev
				const next = new Set(prev)
				if (visible) next.add(commentId)
				else next.delete(commentId)
				return next
			})
		},
		[handleCommentGeometryVisibility],
	)

	const handleZoomToCommentGeojson = useCallback(
		(comment: GeoComment) => {
			if (!comment.geojson || comment.geojson.features.length === 0 || !mapRef.current) return
			void import('@turf/turf').then(({ bbox }) => {
				const bounds = bbox(comment.geojson!)
				if (!mapRef.current || bounds.length !== 4) return
				const [west, south, east, north] = bounds
				if ([west, south, east, north].some((v) => !Number.isFinite(v))) return
				const duration = prefersReducedMotion ? 0 : 450
				if (west === east && south === north) {
					mapRef.current.flyTo({ center: [west, south], zoom: 15, duration })
				} else {
					mapRef.current.fitBounds(
						[
							[west, south],
							[east, north],
						],
						{ padding: 48, duration },
					)
				}
			})
		},
		[prefersReducedMotion],
	)

	// Inline Markdown mention visibility / zoom support.
	const ensureReferenceLayer = useCallback(
		(address: string, featureId: string | undefined) => {
			const source = parseMapPresentationSource(naddrToCoordinate(address))?.coordinate
			if (!source) return null
			const key = mentionKey(address, featureId)
			const existing = referenceLayers.find((entry) => entry.key === key)
			if (existing) return existing.id
			referenceOrdinalRef.current += 1
			const id = `tm-reference-${referenceOrdinalRef.current}`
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
					duration: prefersReducedMotion ? 0 : 500,
				})
				return
			}
			const layerId = ensureReferenceLayer(address, featureId)
			if (layerId) setPendingReferenceZoom(layerId)
		},
		[ensureReferenceLayer, prefersReducedMotion],
	)

	useEffect(() => {
		if (!pendingReferenceZoom || !mapReady || !mapRef.current) return
		const resolved = runtime.layers.find((entry) => entry.layer.id === pendingReferenceZoom)
		if (!resolved || resolved.featureCollection.features.length === 0) return
		void import('@turf/turf').then(({ bbox }) => {
			const bounds = bbox(resolved.featureCollection)
			if (!mapRef.current || bounds.length !== 4) return
			const [west, south, east, north] = bounds
			if ([west, south, east, north].some((v) => !Number.isFinite(v))) return
			const duration = prefersReducedMotion ? 0 : 500
			if (west === east && south === north) {
				mapRef.current.flyTo({ center: [west, south], zoom: 15, duration })
			} else {
				mapRef.current.fitBounds(
					[
						[west, south],
						[east, north],
					],
					{ padding: 48, duration },
				)
			}
			setPendingReferenceZoom(null)
		})
	}, [mapReady, pendingReferenceZoom, prefersReducedMotion, runtime.layers])

	const isMentionVisible = useCallback(
		(address: string, featureId: string | undefined) =>
			referenceLayers.some((entry) => entry.key === mentionKey(address, featureId)),
		[referenceLayers],
	)

	const captureCurrentCamera = useCallback((): MapPresentationCameraV1 | null => {
		const map = mapRef.current
		if (!map) return null
		const center = map.getCenter()
		return {
			center: [center.lng, center.lat],
			zoom: map.getZoom(),
			bearing: map.getBearing(),
			pitch: map.getPitch(),
		}
	}, [])

	// Stage director handle for `devdirector` Playwright recording (`?stage=1&chrome=0`).
	useEffect(() => {
		const runtimeLayersRef = runtime.layers
		const allFeatures = runtimeLayersRef.flatMap((entry) => entry.featureCollection.features)
		const handle: EarthlyStageHandle = {
			isReady: () =>
				Boolean(
					mapReady &&
						mapRef.current &&
						runtimeLayersRef.every((entry) => entry.status === 'resolved'),
				),
			getStoryInfo: () => ({
				id: timeMap.dTag,
				title: timeMap.title.trim() || timeMap.dTag || 'Untitled Time Map',
				...(timeMap.summary?.trim() ? { summary: timeMap.summary.trim() } : {}),
				...(timeMap.image?.trim() ? { image: timeMap.image.trim() } : {}),
				views: steps.map((step, index) => ({
					index,
					id: step.id,
					title: formatTemporalRange(step.at, step.end),
					...(step.label?.trim() ? { caption: step.label.trim() } : {}),
					...(step.camera ? { camera: step.camera } : {}),
				})),
				activeViewIndex: steps.length > 0 ? activeIndexRef.current : null,
				layerIds: composedLayers.map((layer) => layer.id),
			}),
			setStageMode: (enabled) => setStageMode(enabled),
			goToView: (viewIdOrIndex, options) => {
				if (viewIdOrIndex === null) {
					selectStepIndex(0, options)
					return true
				}
				const idx =
					typeof viewIdOrIndex === 'number'
						? viewIdOrIndex
						: steps.findIndex(
								(step) => step.id === viewIdOrIndex || step.at === viewIdOrIndex,
							)
				if (idx < 0 || idx >= steps.length) return false
				selectStepIndex(idx, options)
				return true
			},
			setLayerVisibility: (overrides) => {
				setLayerVisibilityOverrides((current) => ({ ...current, ...overrides }))
			},
			clearLayerOverrides: () => setLayerVisibilityOverrides({}),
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
				if (camera.animated === false || camera.durationMs === 0 || prefersReducedMotion) {
					map.jumpTo(target)
					return
				}
				await new Promise<void>((resolve) => {
					const done = () => {
						map.off('moveend', done)
						resolve()
					}
					map.once('moveend', done)
					map.easeTo({ ...target, duration: camera.durationMs ?? 1000 })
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
				if (prefersReducedMotion) {
					map.jumpTo({
						center: [options.center[0], options.center[1]],
						zoom: options.zoom,
						bearing: options.bearing ?? 0,
						pitch: options.pitch ?? 0,
						padding,
					})
					return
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
						duration: options.durationMs ?? 1500,
						...(options.curve !== undefined ? { curve: options.curve } : {}),
						...(options.speed !== undefined ? { speed: options.speed } : {}),
						essential: true,
					})
				})
			},
			setProjection: (type) => {
				mapRef.current?.setProjection({ type })
			},
			setTheme: (nextTheme) => setTheme(nextTheme),
			setBasemapStyle: (nextStyle) => setBasemapStyle(nextStyle),
			setBackground: (mode) => setMapBackground(mode),
			setCalloutsVisible: (visible) => setStageCalloutsVisible(visible),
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
			clearRouteOverlay: () => clearStageRouteOverlay(mapRef.current),
			setMarkups: (markups) => {
				const map = mapRef.current
				if (!map) return false
				return applyStageMarkups(map, markups)
			},
			clearMarkups: () => clearStageMarkups(mapRef.current),
			setPinHighlight: () => {},
			waitForIdle: (timeoutMs) => waitForMapIdle(mapRef.current, timeoutMs),
			getMap: () => mapRef.current,
		}
		window.__earthlyStage = handle
		return () => {
			if (window.__earthlyStage === handle) delete window.__earthlyStage
		}
	}, [
		composedLayers,
		mapReady,
		prefersReducedMotion,
		runtime.layers,
		selectStepIndex,
		setTheme,
		steps,
		timeMap.dTag,
		timeMap.image,
		timeMap.summary,
		timeMap.title,
	])

	const isCaptureStage = stageMode && chromeless
	const showMargin = !stageMode && !marginCollapsed
	const activeDateLabel = activeStep ? formatTemporalRange(activeStep.at, activeStep.end) : ''
	const cameraAnimated =
		prefersReducedMotion ? false : (cameraTransition.animated ?? true)

	return (
		<main
			className={[
				'tm-viewer',
				stageMode ? 'tm-viewer--stage' : '',
				isCaptureStage ? 'tm-viewer--chromeless' : '',
				!stageMode && marginCollapsed ? 'tm-viewer--margin-collapsed' : '',
			]
				.filter(Boolean)
				.join(' ')}
			data-earthly-route-surface="timemap"
			data-earthly-stage={stageMode ? 'true' : 'false'}
			data-earthly-chromeless={isCaptureStage ? 'true' : 'false'}
		>
			{/* Margin drawer or Editor drawer */}
			{showMargin ? (
				editMode ? (
					<TimeMapEditorPanel
						timeMap={timeMap}
						onCaptureCamera={captureCurrentCamera}
						onCancel={() => onExitEdit?.()}
						onPublished={(updated) => {
							onPublished?.(updated)
							onExitEdit?.()
						}}
						onProposalSubmitted={() => onExitEdit?.()}
					/>
				) : (
					<TimeMapMarginPanel
						timeMap={timeMap}
						steps={steps}
						activeStep={activeStep}
						activeIndex={clampedIndex}
						onSelectStepIndex={(index) => selectStepIndex(index)}
						onEditOrPropose={() => onEditOrPropose?.()}
						onCollapseMargin={() => setMarginCollapsed(true)}
						onProposalAccepted={(updated) => onPublished?.(updated)}
						availableFeatures={availableFeatures}
						onMentionVisibilityToggle={handleMentionVisibilityToggle}
						onMentionZoomTo={handleMentionZoomTo}
						isMentionVisible={isMentionVisible}
						onCommentGeojsonVisibilityChange={handleToggleCommentGeojson}
						onZoomToCommentGeojson={handleZoomToCommentGeojson}
						visibleGeojsonCommentIds={visibleGeojsonCommentIds}
						focusCommentId={focusCommentId}
						initialTab={initialTab}
					/>
				)
			) : null}

			{/* Interactive MapLibre Canvas + Floating Scrubber Dock / Clean Capture Caption */}
			<section className="tm-stage" aria-label="Time map canvas">
				{!stageMode && marginCollapsed ? (
					<div className="pointer-events-auto absolute left-3 top-3 z-20">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							onClick={() => setMarginCollapsed(false)}
							aria-label="Show details panel"
							className="min-h-8 gap-1.5 rounded-none border border-border bg-card/90 shadow-md backdrop-blur"
						>
							<PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
							<span>Details</span>
						</Button>
					</div>
				) : null}

				<PresentationCanvas
					carrierId={carrierId}
					mapRef={mapRef}
					containerRef={mapContainerRef}
					layers={presentationLayers}
					camera={composedPresentation.camera}
					cameraIntentId={`timemap:${activeStep?.id ?? 'empty'}:${cameraRevision}`}
					cameraAnimated={cameraAnimated}
					cameraDuration={prefersReducedMotion ? 0 : cameraTransition.durationMs}
					interactive={!isCaptureStage}
					showControls={!isCaptureStage}
					showCallouts={stageCalloutsVisible}
					ariaLabel={`${timeMap.title || 'Time Map'} interactive map`}
					className="h-full w-full"
					onMapReadyChange={setMapReady}
					overlay={
						<>
							{annotationPopupData ? (
								<CommentAnnotationPopup
									data={annotationPopupData}
									containerRef={mapContainerRef}
									onClose={() => setAnnotationPopupData(null)}
								/>
							) : null}

							{/* Borderless capture caption pill (?stage=1&chrome=0) for devdirector */}
							{isCaptureStage ? (
								<div className="tm-stage-caption" data-testid="timemap-stage-caption">
									<div className="font-mono text-xs font-semibold text-primary">
										{activeDateLabel || 'Time Map'}
									</div>
									<div className="text-sm font-semibold text-foreground">
										{activeStep?.label?.trim()
											? `${timeMap.title.trim() || 'Time Map'} · ${activeStep.label.trim()}`
											: timeMap.title.trim() || 'Time Map'}
									</div>
								</div>
							) : !editMode ? (
								<TimeMapScrubberDock
									steps={steps}
									activeIndex={clampedIndex}
									onSelectIndex={(index) => selectStepIndex(index)}
									isPlaying={isPlaying}
									onTogglePlay={handleTogglePlay}
									cadenceMs={cadenceMs}
									onCadenceChange={setCadenceMs}
									prefersReducedMotion={prefersReducedMotion}
								/>
							) : null}
						</>
					}
				/>
			</section>
		</main>
	)
}
