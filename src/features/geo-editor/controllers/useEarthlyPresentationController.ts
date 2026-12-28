import { unixNow } from 'applesauce-core/helpers/time'
import type * as maplibregl from 'maplibre-gl'
import {
	createElement,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type MouseEvent as ReactMouseEvent,
	type RefObject,
} from 'react'
import { toast } from 'sonner'
import type { StoryViewDraftContext } from '@/components/editor/StoryViewDraftContext'
import {
	fieldDatasetStackEntryId,
	planFieldDatasetStackReconciliation,
} from '@/features/field-sessions/fieldDatasetStack'
import {
	getAtlasEditorPresentation,
	subscribeAtlasEditorPresentation,
} from '@/features/groups/atlasEditorBridge'
import { useMapletLayers } from '@/features/maplets/useMapletLayers'
import {
	planPrivateDatasetStackReconciliation,
	privateDatasetStackEntryId,
} from '@/features/private-maps/privateDatasetStack'
import { getDefaultContextMapScopeMode, resolveContextMapScope } from '@/lib/context/scope'
import { getContextCoordinate } from '@/lib/context/validation'
import { bboxFromGeometry } from '@/lib/geo/bbox'
import {
	authorizePresentationLayer,
	buildFallbackAtlasPresentation,
	buildFallbackStoryPresentation,
	deriveAtlasPresentationAuthorization,
	deriveStoryPresentationAuthorization,
	getPresentationDatasetSource,
	getUsableMapPresentation,
	MAP_PRESENTATION_VERSION,
	mapPresentationSourceKey,
	parseAmbientOn,
	parseLocalMapPresentationReference,
	parseMapPresentation,
	resolveAmbientOn,
	type EffectiveStoryViewStateV1,
	type MapPresentationAuthorization,
	type MapPresentationLayerV1,
	type MapPresentationParseResult,
	type MapPresentationSource,
	type MapPresentationV1,
	type StoryViewSnapshotV1,
} from '@/lib/map-presentation'
import { getArticleMapPresentation } from '@/lib/nostr/article'
import { isExpired } from '@/lib/nostr/expiry'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { getGroupMapPresentation } from '@/lib/nostr/group'
import type { LiveBeacon } from '@/lib/nostr/live-beacon'
import type { MapContext } from '@/lib/nostr/map-context'
import type { TemporalSighting } from '@/lib/nostr/temporal-sighting'
import { privateWorkspaceIdForDataset } from '@/lib/private-workspace'
import { presentationFitCollection } from '@/pages/read/PresentationCanvas'
import { replaceEarthlySearch } from '@/router/navigation'
import { resolveAiMapPreviewDraft } from '../aiMapPreview'
import { nextCalloutDisplayMode, type CalloutDisplayMode } from '../callouts/layout'
import type { CommentAnnotationPopupData } from '../components/CommentAnnotationPopup'
import type { MapPopupPlacement } from '../components/map-popup-positioning'
import type { ShelfReorderPlacement, ShelfStripItem } from '../components/margin-shell'
import {
	cancelCoordinateReferencePick,
	completeCoordinateReferencePick,
	getCoordinateReferencePickRequest,
	subscribeCoordinateReferencePickRequests,
} from '../coordinateReferencePickerBridge'
import type { EditorFeature } from '../core'
import { isDraftGeometryVisible } from '../draftMapVisibility'
import {
	useCommentGeometry,
	useGeoQueryByView,
	useInspector,
	useMagnifier,
	useMapLayers,
	useMentionActions,
	usePresentationSources,
	useProposalGeometry,
	useStoryMapRefs,
} from '../hooks'
import { usePresentationCamera } from '../hooks/usePresentationCamera'
import { usePresentationMapLayers } from '../hooks/usePresentationMapLayers'
import type { PresentationFeatureProvenance } from '../map-presentation/ids'
import { localMapPresentationLabel } from '../map-presentation/localSources'
import { resolveRoutedStoryPresentation } from '../map-presentation/storySource'
import { getBeaconMapStackKey, getSightingMapStackKey } from '../mapStackEntityKeys'
import { isDatasetMapInteractionEnabled } from '../mobileDatasetInteraction'
import {
	deriveReferenceMapRenderState,
	featureMatchesReferenceSelector,
} from '../referenceMapStack'
import {
	applyShelfRouteIntentToSearch,
	convertLegacyShelfSearch,
	createPublicShelfMap,
	deriveShelfRouteIntent,
	planShelfRouteReconciliation,
	resolveShelfRouteIntent,
	SHELF_ROUTE_ENTRY_PREFIX,
	type ShelfRouteIntent,
} from '../shelfRouteState'
import { useEditorStore, type MapStackEntry } from '../store'
import type { GeoSearchResult } from '../types'
import { DraftStoryPresentationFigure, StoryPresentationFigure } from './PresentationFigures'
import {
	ABSENT_MAP_PRESENTATION,
	buildCapturedMapPresentation,
	buildCapturedStoryView,
	buildRuntimeStoryAuthorization,
	composeStoryPresentationLayers,
	presentationMaterializationInputs,
	storyPresentationCarrier,
} from './presentationHelpers'
import {
	buildPresentationShelfItems,
	buildStackShelfItems,
	computeMapStackStats,
	deriveShelfReorder,
	deriveVisibleEntitiesFromStack,
	deriveVisibleGeoEvents,
	mergeShelfItems,
	shouldSweepStackEntry,
} from './stackHelpers'
import type { EarthlyAuthoringController } from './useEarthlyAuthoringController'
import type { EarthlyCatalogController, EarthlyRouting } from './useEarthlyCatalogController'

export function useMapBoundsCamera(mapRef: RefObject<maplibregl.Map | null>) {
	const handleZoomToBounds = useCallback(
		(bounds: [number, number, number, number]) => {
			if (!mapRef.current) return
			const [west, south, east, north] = bounds
			if (west === east && south === north) {
				mapRef.current.flyTo({ center: [west, south], zoom: 15, duration: 500 })
				return
			}
			mapRef.current.fitBounds(
				[
					[west, south],
					[east, north],
				],
				{ padding: 50, duration: 500 },
			)
		},
		[mapRef],
	)

	const handleZoomToFeature = useCallback(
		(feature: EditorFeature) => {
			if (!mapRef.current || !feature.geometry) return
			import('@turf/turf')
				.then((turf) => {
					const bbox = turf.bbox(feature as GeoJSON.Feature) as [number, number, number, number]
					if (bbox.every((v) => Number.isFinite(v))) {
						handleZoomToBounds(bbox)
					}
				})
				.catch((err) => {
					console.warn('Failed to zoom to feature:', err)
				})
		},
		[mapRef, handleZoomToBounds],
	)

	return {
		handleZoomToBounds,
		handleZoomToFeature,
	}
}

export interface UseEarthlyPresentationControllerOptions {
	mapRef: RefObject<maplibregl.Map | null>
	loadedMap: maplibregl.Map | null
	mounted: boolean
	isMobile: boolean
	currentUserPubkey: string | null
	routing: EarthlyRouting
	catalog: EarthlyCatalogController
	authoring: EarthlyAuthoringController
	handleZoomToBounds: (bounds: [number, number, number, number]) => void
}

export function useEarthlyPresentationController({
	mapRef,
	loadedMap,
	mounted,
	isMobile,
	currentUserPubkey,
	routing,
	catalog,
	authoring,
	handleZoomToBounds,
}: UseEarthlyPresentationControllerOptions) {
	const { route, navigateToView, clearFocus, isFocused } = routing

	const {
		privateWorkspaceAccount,
		privateGeoEvents,
		fieldGeoEvents,
		geoEvents,
		geoEventsSettled,
		mapGeoEvents,
		mapContextEvents,
		mapContextsSettled,
		stories,
		sightings,
		beacons,
		routedBeacons,
		routedLensAtlas,
		privateWorkspaceScopeId,
		fieldSessionScopeId,
		resolvedCollectionsVersion,
		datasetManagement,
		maplets,
	} = catalog

	const {
		geoEventsRef,
		getDatasetKey,
		getDatasetName,
		resolvedCollectionResolver,
		zoomToDataset,
		toggleDatasetVisibility,
		toggleAllDatasetVisibility,
	} = datasetManagement

	const {
		editor,
		features,
		activeDataset,
		activeDatasetKey,
		openDraftEditor,
		handleInspectMaplet,
		contextEditor: { handleInspectContext, handleInspectDatasetWithModeSwitch },
		storyEditor: { editingStory },
		storyAuthoringKey,
		sightingEditor: { placementArmed: sightingPlacementArmed, handleInspectSighting },
		sightingPlacementArmedRef,
		beaconController: { handleInspectBeacon },
		ownLiveBeacon,
	} = authoring

	useGeoQueryByView(mapRef, mounted)

	// Store reads
	const collectionMeta = useEditorStore((state) => state.collectionMeta)
	const activeWorkspaceId = useEditorStore((state) => state.activeWorkspaceId)
	const geoEditDrafts = useEditorStore((state) => state.geoEditDrafts)
	const stance = useEditorStore((state) => state.stance)
	const viewMode = useEditorStore((state) => state.viewMode)
	const viewStory = useEditorStore((state) => state.viewStory)
	const mapSource = useEditorStore((state) => state.mapSource)
	const mapStackEntries = useEditorStore((state) => state.mapStackEntries)
	const mapStackOrder = useEditorStore((state) => state.mapStackOrder)
	const addMapStackEntry = useEditorStore((state) => state.addMapStackEntry)
	const setMapStackEntryVisible = useEditorStore((state) => state.setMapStackEntryVisible)
	const setMapStackEntryIsolated = useEditorStore((state) => state.setMapStackEntryIsolated)
	const removeMapStackEntry = useEditorStore((state) => state.removeMapStackEntry)
	const setMapStackOrder = useEditorStore((state) => state.setMapStackOrder)
	const clearMapStack = useEditorStore((state) => state.clearMapStack)
	const calloutsEnabled = useEditorStore((state) => state.calloutsEnabled)
	const setCalloutsEnabled = useEditorStore((state) => state.setCalloutsEnabled)
	const mobilePanelOpen = useEditorStore((state) => state.mobilePanelOpen)
	const mobilePanelTab = useEditorStore((state) => state.mobilePanelTab)
	const mobileEntitySurface = useEditorStore((state) => state.mobileEntitySurface)
	const setMobileSearchOpen = useEditorStore((state) => state.setMobileSearchOpen)
	const setFocusedMapGeometry = useEditorStore((state) => state.setFocusedMapGeometry)

	// Callout / hover-popup / coordinate-picker display state
	const [mapError, _setMapError] = useState<string | null>(null)
	const [mapPopupsEnabled, setMapPopupsEnabled] = useState(false)
	const [calloutDisplayMode, setCalloutDisplayMode] = useState<CalloutDisplayMode>('full')
	const cycleCalloutDisplayMode = useCallback(() => {
		setCalloutDisplayMode(nextCalloutDisplayMode)
	}, [])
	const [mapPopupPlacement, setMapPopupPlacement] = useState<MapPopupPlacement>('dock')
	const mapPopupToolbarOffset = 112

	const [coordinatePickRequestId, setCoordinatePickRequestId] = useState<number | null>(
		() => getCoordinateReferencePickRequest()?.id ?? null,
	)
	useEffect(
		() =>
			subscribeCoordinateReferencePickRequests(() => {
				setCoordinatePickRequestId(getCoordinateReferencePickRequest()?.id ?? null)
			}),
		[],
	)
	useEffect(() => {
		if (coordinatePickRequestId === null) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') cancelCoordinateReferencePick()
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [coordinatePickRequestId])

	const handleCoordinateReferenceMapClick = useCallback(
		(event: ReactMouseEvent<HTMLButtonElement>) => {
			if (!loadedMap || !getCoordinateReferencePickRequest()) return
			const lngLat =
				event.detail === 0
					? loadedMap.getCenter()
					: (() => {
							const canvasBounds = loadedMap.getCanvas().getBoundingClientRect()
							return loadedMap.unproject([
								event.clientX - canvasBounds.left,
								event.clientY - canvasBounds.top,
							])
						})()
			completeCoordinateReferencePick({ longitude: lngLat.lng, latitude: lngLat.lat })
		},
		[loadedMap],
	)

	// Magnifier, Inspector, Comment/Proposal geometry hooks
	const magnifier = useMagnifier(mapRef)
	const inspector = useInspector(mapRef)
	const {
		handleCommentGeometryVisibility,
		annotationPopupData,
		setAnnotationPopupData,
		pruneCommentGeometry,
	} = useCommentGeometry(mapRef, mounted)
	const { visibleProposalIds, handleToggleProposalOverlay } = useProposalGeometry(mapRef)

	const [displayedAnnotationPopupData, setDisplayedAnnotationPopupData] =
		useState<CommentAnnotationPopupData | null>(null)
	const annotationPopupHoverRef = useRef(false)
	const annotationPopupHideTimeoutRef = useRef<number | null>(null)

	const clearAnnotationPopupHideTimeout = useCallback(() => {
		if (annotationPopupHideTimeoutRef.current !== null) {
			window.clearTimeout(annotationPopupHideTimeoutRef.current)
			annotationPopupHideTimeoutRef.current = null
		}
	}, [])

	const scheduleAnnotationPopupHide = useCallback(() => {
		clearAnnotationPopupHideTimeout()
		annotationPopupHideTimeoutRef.current = window.setTimeout(() => {
			if (annotationPopupHoverRef.current) return
			setDisplayedAnnotationPopupData(null)
			annotationPopupHideTimeoutRef.current = null
		}, 1200)
	}, [clearAnnotationPopupHideTimeout])

	useEffect(() => {
		if (!mapPopupsEnabled) {
			clearAnnotationPopupHideTimeout()
			setAnnotationPopupData(null)
			setDisplayedAnnotationPopupData(null)
		}
	}, [clearAnnotationPopupHideTimeout, mapPopupsEnabled, setAnnotationPopupData])

	useEffect(() => {
		if (!mapPopupsEnabled) return
		if (annotationPopupData) {
			clearAnnotationPopupHideTimeout()
			setDisplayedAnnotationPopupData(annotationPopupData)
			return
		}
		if (
			mapPopupPlacement === 'dock' &&
			displayedAnnotationPopupData &&
			!displayedAnnotationPopupData.pinned
		) {
			scheduleAnnotationPopupHide()
			return
		}
		setDisplayedAnnotationPopupData(null)
	}, [
		annotationPopupData,
		clearAnnotationPopupHideTimeout,
		displayedAnnotationPopupData,
		mapPopupPlacement,
		mapPopupsEnabled,
		scheduleAnnotationPopupHide,
	])

	useEffect(() => {
		return () => clearAnnotationPopupHideTimeout()
	}, [clearAnnotationPopupHideTimeout])

	const handleAnnotationPopupHoverChange = useCallback(
		(hovered: boolean) => {
			annotationPopupHoverRef.current = hovered
			if (hovered) {
				clearAnnotationPopupHideTimeout()
				return
			}
			if (
				!annotationPopupData &&
				mapPopupPlacement === 'dock' &&
				displayedAnnotationPopupData &&
				!displayedAnnotationPopupData.pinned
			) {
				scheduleAnnotationPopupHide()
			}
		},
		[
			annotationPopupData,
			clearAnnotationPopupHideTimeout,
			displayedAnnotationPopupData,
			mapPopupPlacement,
			scheduleAnnotationPopupHide,
		],
	)

	const handleCloseAnnotationPopup = useCallback(() => {
		clearAnnotationPopupHideTimeout()
		setAnnotationPopupData(null)
		setDisplayedAnnotationPopupData(null)
	}, [clearAnnotationPopupHideTimeout, setAnnotationPopupData])

	// Camera / locate / search zoom helpers
	const [userLocation, setUserLocation] = useState<{
		lat: number
		lon: number
		accuracy?: number
	} | null>(null)
	const isFirstLocationUpdate = useRef(true)

	const handleZoomToSighting = useCallback(
		(sighting: TemporalSighting) => {
			const geometry = sighting.sighting.geometry
			const bbox = (geometry ? bboxFromGeometry(geometry) : null) ?? sighting.boundingBox
			if (!bbox) return
			handleZoomToBounds(bbox)
			setFocusedMapGeometry({ bbox })
		},
		[handleZoomToBounds, setFocusedMapGeometry],
	)

	const handleZoomToBeacon = useCallback(
		(beacon: LiveBeacon) => {
			const geometry = beacon.geometry
			const bbox = (geometry ? bboxFromGeometry(geometry) : null) ?? beacon.boundingBox
			if (!bbox) return
			handleZoomToBounds(bbox)
			setFocusedMapGeometry({ bbox })
		},
		[handleZoomToBounds, setFocusedMapGeometry],
	)

	const zoomToSearchResult = useCallback(
		(result: GeoSearchResult) => {
			if (!mapRef.current) return
			if (result.boundingbox) {
				const [west, south, east, north] = result.boundingbox
				mapRef.current.fitBounds(
					[
						[west, south],
						[east, north],
					],
					{ padding: 40, duration: 500 },
				)
				return
			}
			mapRef.current.flyTo({
				center: [result.coordinates.lon, result.coordinates.lat],
				zoom: 14,
				duration: 500,
			})
		},
		[mapRef],
	)

	const handleSearchResultSelect = useCallback(
		(result: GeoSearchResult) => {
			zoomToSearchResult(result)
		},
		[zoomToSearchResult],
	)

	const handleLocate = useCallback(
		(coords: { lat: number; lon: number; accuracy?: number } | null) => {
			setUserLocation(coords)
			if (coords && isFirstLocationUpdate.current && mapRef.current) {
				mapRef.current.flyTo({
					center: [coords.lon, coords.lat],
					zoom: 15,
					duration: 1000,
				})
				isFirstLocationUpdate.current = false
			}
			if (!coords) {
				isFirstLocationUpdate.current = true
			}
		},
		[mapRef],
	)

	const handleLocateError = useCallback(
		(error: GeolocationPositionError | Error) => {
			const permissionDenied = 'code' in error && error.code === 1
			toast.error(permissionDenied ? 'Location access blocked' : 'Location unavailable', {
				description: permissionDenied
					? 'Allow location access in your browser or app settings, then retry—or search for a place instead.'
					: 'Earthly could not determine your position. Retry or search for a place instead.',
				duration: 10_000,
				action: isMobile
					? {
							label: 'Search for a place',
							onClick: () => setMobileSearchOpen(true),
						}
					: undefined,
			})
		},
		[isMobile, setMobileSearchOpen],
	)

	const mentionActions = useMentionActions({
		geoEvents: mapGeoEvents,
		resolvedCollectionResolver,
		handleZoomToBounds,
		zoomToDataset,
		getDatasetKey,
		isFocused,
		clearFocus,
		toggleDatasetVisibility,
		toggleAllDatasetVisibility,
	})

	// Refocus viewport after map source swaps
	const featuresRef = useRef<EditorFeature[]>([])
	useEffect(() => {
		featuresRef.current = features
	}, [features])

	const mapSourceKey = useMemo(() => {
		const file = mapSource.file
		return [
			mapSource.type,
			mapSource.location,
			mapSource.url ?? '',
			mapSource.blossomServer ?? '',
			file ? `${file.name}:${file.size}:${file.lastModified}` : '',
		].join('|')
	}, [mapSource.type, mapSource.location, mapSource.url, mapSource.blossomServer, mapSource.file])

	useEffect(() => {
		if (!mapRef.current) return
		const mapInstance = mapRef.current
		void mapSourceKey

		let cancelled = false

		const zoomToCurrentGeometry = async () => {
			if (cancelled) return
			const currentFeatures = (featuresRef.current ?? []).filter(
				(
					feature,
				): feature is EditorFeature & { geometry: NonNullable<EditorFeature['geometry']> } =>
					feature.geometry !== null,
			)
			if (currentFeatures.length === 0) {
				if (activeDataset) zoomToDataset(activeDataset)
				return
			}

			try {
				const turf = await import('@turf/turf')
				const bbox = turf.bbox({
					type: 'FeatureCollection',
					features: currentFeatures,
				})
				if (!Array.isArray(bbox) || bbox.length !== 4) return
				const [west, south, east, north] = bbox
				if (![west, south, east, north].every((v) => Number.isFinite(v))) return
				mapInstance.fitBounds(
					[
						[west, south],
						[east, north],
					],
					{ padding: 60, duration: 450 },
				)
			} catch {
				// If bbox calc fails, keep current camera.
			}
		}

		const handleStyleLoad = () => {
			zoomToCurrentGeometry().catch(() => undefined)
		}

		mapInstance.once('style.load', handleStyleLoad)
		const timeoutId = window.setTimeout(() => {
			zoomToCurrentGeometry().catch(() => undefined)
		}, 0)

		return () => {
			cancelled = true
			window.clearTimeout(timeoutId)
			try {
				mapInstance.off('style.load', handleStyleLoad)
			} catch {
				// Map may have been removed
			}
		}
	}, [mapRef, mapSourceKey, activeDataset, zoomToDataset])

	// Map Stack operations & private/field reconciliation
	const dismissedPrivateDatasetIdsByAccountRef = useRef(new Map<string, Set<string>>())
	const dismissedPrivateDatasetIds = useCallback(() => {
		const accountKey = privateWorkspaceAccount?.pubkey ?? 'signed-out'
		let ids = dismissedPrivateDatasetIdsByAccountRef.current.get(accountKey)
		if (!ids) {
			ids = new Set<string>()
			dismissedPrivateDatasetIdsByAccountRef.current.set(accountKey, ids)
		}
		return ids
	}, [privateWorkspaceAccount?.pubkey])
	const dismissedFieldDatasetIdsRef = useRef(new Set<string>())

	const addedBeaconCacheRef = useRef<Map<string, LiveBeacon>>(new Map())
	const addedSightingCacheRef = useRef<Map<string, TemporalSighting>>(new Map())
	const [addedCacheTick, setAddedCacheTick] = useState(0)

	const addDatasetToMapStack = useCallback(
		(event: GeoDataset, source: 'manual' | 'route' | 'browse-default' = 'manual') => {
			const datasetKey = getDatasetKey(event)
			addMapStackEntry({
				entityType: 'dataset',
				entityKey: datasetKey,
				title: getDatasetName(event),
				source,
				visible: true,
				pinned: false,
			})
			if (source === 'manual') {
				toast.success(`Added "${getDatasetName(event)}" to the map.`)
			}
		},
		[addMapStackEntry, getDatasetKey, getDatasetName],
	)

	const addPrivateDatasetToMapStack = useCallback(
		(event: GeoDataset) => {
			const workspaceId = privateWorkspaceIdForDataset(event) ?? privateWorkspaceScopeId
			if (!workspaceId) return
			const datasetKey = getDatasetKey(event)
			const id = privateDatasetStackEntryId(workspaceId, datasetKey)
			dismissedPrivateDatasetIds().delete(id)
			const existing = useEditorStore.getState().mapStackEntries[id]
			addMapStackEntry({
				id,
				entityType: 'dataset',
				entityKey: datasetKey,
				title: getDatasetName(event),
				source: 'private-group',
				visible: existing?.visible ?? true,
				pinned: existing?.pinned ?? false,
				isolated: existing?.isolated,
				exclusions: existing?.exclusions,
			})
		},
		[
			privateWorkspaceScopeId,
			getDatasetKey,
			getDatasetName,
			addMapStackEntry,
			dismissedPrivateDatasetIds,
		],
	)

	useEffect(() => {
		const stack = useEditorStore.getState()
		const plan = planPrivateDatasetStackReconciliation({
			workspaceId: privateWorkspaceScopeId,
			datasets: privateGeoEvents.map((dataset) => ({
				datasetKey: getDatasetKey(dataset),
				title: getDatasetName(dataset),
			})),
			entries: stack.mapStackEntries,
			order: stack.mapStackOrder,
			dismissedIds: dismissedPrivateDatasetIds(),
		})

		for (const id of plan.remove) removeMapStackEntry(id)
		for (const item of plan.upsert) {
			addMapStackEntry({
				id: item.id,
				entityType: 'dataset',
				entityKey: item.datasetKey,
				title: item.title,
				source: 'private-group',
				visible: item.existing?.visible ?? true,
				pinned: item.existing?.pinned ?? false,
				isolated: item.existing?.isolated,
				exclusions: item.existing?.exclusions,
			})
		}
	}, [
		privateWorkspaceScopeId,
		privateGeoEvents,
		getDatasetKey,
		getDatasetName,
		addMapStackEntry,
		removeMapStackEntry,
		dismissedPrivateDatasetIds,
	])

	const addFieldDatasetToMapStack = useCallback(
		(event: GeoDataset) => {
			if (!fieldSessionScopeId) return
			const datasetKey = getDatasetKey(event)
			const id = fieldDatasetStackEntryId(fieldSessionScopeId, datasetKey)
			dismissedFieldDatasetIdsRef.current.delete(id)
			const existing = useEditorStore.getState().mapStackEntries[id]
			addMapStackEntry({
				id,
				entityType: 'dataset',
				entityKey: datasetKey,
				title: getDatasetName(event),
				source: 'field-session',
				visible: existing?.visible ?? true,
				pinned: existing?.pinned ?? false,
				isolated: existing?.isolated,
				exclusions: existing?.exclusions,
			})
		},
		[fieldSessionScopeId, getDatasetKey, getDatasetName, addMapStackEntry],
	)

	useEffect(() => {
		const stack = useEditorStore.getState()
		const plan = planFieldDatasetStackReconciliation({
			sessionId: fieldSessionScopeId,
			datasets: fieldGeoEvents.map((dataset) => ({
				datasetKey: getDatasetKey(dataset),
				title: getDatasetName(dataset),
			})),
			entries: stack.mapStackEntries,
			order: stack.mapStackOrder,
			dismissedIds: dismissedFieldDatasetIdsRef.current,
		})

		for (const id of plan.remove) removeMapStackEntry(id)
		for (const item of plan.upsert) {
			addMapStackEntry({
				id: item.id,
				entityType: 'dataset',
				entityKey: item.datasetKey,
				title: item.title,
				source: 'field-session',
				visible: item.existing?.visible ?? true,
				pinned: item.existing?.pinned ?? false,
				isolated: item.existing?.isolated,
				exclusions: item.existing?.exclusions,
			})
		}
	}, [
		fieldSessionScopeId,
		fieldGeoEvents,
		getDatasetKey,
		getDatasetName,
		addMapStackEntry,
		removeMapStackEntry,
	])

	const addSightingToMapStack = useCallback(
		(sighting: TemporalSighting, source: 'manual' | 'route' | 'browse-default' = 'manual') => {
			const entityKey = getSightingMapStackKey(sighting)
			if (!entityKey) {
				if (source === 'manual') toast.error("Couldn't add this sighting to the map.")
				return
			}
			addedSightingCacheRef.current.set(entityKey, sighting)
			setAddedCacheTick((t) => t + 1)
			addMapStackEntry({
				entityType: 'sighting',
				entityKey,
				title: sighting.sighting.title?.trim() || 'Sighting',
				source,
				visible: true,
				pinned: false,
				isolated: source === 'route',
			})
			if (source === 'manual') {
				toast.success('Added sighting to the map.')
			}
		},
		[addMapStackEntry],
	)

	const addBeaconToMapStack = useCallback(
		(beacon: LiveBeacon, source: 'manual' | 'route' | 'browse-default' | 'own' = 'manual') => {
			const entityKey = getBeaconMapStackKey(beacon)
			if (!entityKey) {
				if (source === 'manual') toast.error("Couldn't add this live position to the map.")
				return
			}
			addedBeaconCacheRef.current.set(entityKey, beacon)
			setAddedCacheTick((t) => t + 1)
			addMapStackEntry({
				entityType: 'beacon',
				entityKey,
				title: beacon.beacon.label?.trim() || 'Live location',
				source,
				visible: true,
				pinned: false,
				isolated: source === 'route',
			})
			if (source === 'manual') {
				toast.success('Added live position to the map.')
			}
		},
		[addMapStackEntry],
	)

	// Auto-add the sharer's own live beacon to the Map Stack once per session.
	const autoAddedOwnBeaconKeyRef = useRef<string | null>(null)
	useEffect(() => {
		if (!ownLiveBeacon) {
			autoAddedOwnBeaconKeyRef.current = null
			return
		}
		const key = getBeaconMapStackKey(ownLiveBeacon)
		if (!key || autoAddedOwnBeaconKeyRef.current === key) return
		autoAddedOwnBeaconKeyRef.current = key
		addBeaconToMapStack(ownLiveBeacon, 'own')
	}, [ownLiveBeacon, addBeaconToMapStack])

	const setMapStackVisibility = useCallback(
		(entry: MapStackEntry, visible: boolean) => {
			useEditorStore.getState().clearMapStackIsolation()
			setMapStackEntryVisible(entry.id, visible)
		},
		[setMapStackEntryVisible],
	)

	const setMapStackIsolation = useCallback(
		(entry: MapStackEntry, isolated: boolean) => {
			setMapStackEntryIsolated(entry.id, isolated)
			if (isolated && entry.entityType === 'dataset') {
				setMapStackEntryVisible(entry.id, true)
			}
		},
		[setMapStackEntryIsolated, setMapStackEntryVisible],
	)

	const removeFromMapStack = useCallback(
		(entry: MapStackEntry) => {
			if (entry.source === 'private-group') {
				dismissedPrivateDatasetIds().add(entry.id)
			}
			if (entry.source === 'field-session') {
				dismissedFieldDatasetIdsRef.current.add(entry.id)
			}
			removeMapStackEntry(entry.id)
		},
		[removeMapStackEntry, dismissedPrivateDatasetIds],
	)

	const removePrivateDatasetFromMapStack = useCallback(
		(event: GeoDataset) => {
			const workspaceId = privateWorkspaceIdForDataset(event) ?? privateWorkspaceScopeId
			if (!workspaceId) return
			const id = privateDatasetStackEntryId(workspaceId, getDatasetKey(event))
			const entry = useEditorStore.getState().mapStackEntries[id]
			if (entry) removeFromMapStack(entry)
		},
		[privateWorkspaceScopeId, getDatasetKey, removeFromMapStack],
	)

	const removeFieldDatasetFromMapStack = useCallback(
		(event: GeoDataset) => {
			if (!fieldSessionScopeId) return
			const id = fieldDatasetStackEntryId(fieldSessionScopeId, getDatasetKey(event))
			const entry = useEditorStore.getState().mapStackEntries[id]
			if (entry) removeFromMapStack(entry)
		},
		[fieldSessionScopeId, getDatasetKey, removeFromMapStack],
	)

	const removeDatasetFromMapStack = useCallback(
		(event: GeoDataset) => {
			const datasetKey = getDatasetKey(event)
			for (const entryId of mapStackOrder) {
				const entry = mapStackEntries[entryId]
				if (entry?.entityType === 'dataset' && entry.entityKey === datasetKey) {
					removeFromMapStack(entry)
					return
				}
			}
		},
		[getDatasetKey, mapStackOrder, mapStackEntries, removeFromMapStack],
	)

	const clearMapStackAndVisibility = useCallback(() => {
		const stack = useEditorStore.getState()
		for (const id of stack.mapStackOrder) {
			if (stack.mapStackEntries[id]?.source === 'private-group') {
				dismissedPrivateDatasetIds().add(id)
			}
		}
		clearMapStack()
	}, [clearMapStack, dismissedPrivateDatasetIds])

	// Ambient `?on=` & legacy `?ms=` Shelf route state & reconciliation
	const publicShelfMaps = useMemo(
		() =>
			geoEvents.flatMap((event) => {
				const map = createPublicShelfMap({
					kind: event.kind,
					pubkey: event.pubkey,
					identifier: event.datasetId,
					datasetKey: getDatasetKey(event),
					title: getDatasetName(event),
				})
				return map ? [map] : []
			}),
		[geoEvents, getDatasetKey, getDatasetName],
	)
	const canonicalShelfIntent = useMemo(
		() => resolveShelfRouteIntent(route.on ?? [], publicShelfMaps, route.live === true),
		[publicShelfMaps, route.live, route.on],
	)
	const currentShelfSearch = window.location.search
	const legacyShelfIntent = useMemo(() => {
		const publicMapByDatasetKey = new Map(
			publicShelfMaps.map((publicMap) => [publicMap.datasetKey, publicMap]),
		)
		const contextByKey = new Map<string, MapContext>()
		for (const context of mapContextEvents) {
			const key = context.contextCoordinate ?? context.id ?? context.contextId ?? context.dTag
			if (key) contextByKey.set(key, context)
		}
		return convertLegacyShelfSearch(
			currentShelfSearch,
			publicShelfMaps,
			(contextKey, exclusions) => {
				const context = contextByKey.get(contextKey)
				if (!context) return []
				const excluded = new Set(exclusions)
				return resolveContextMapScope(
					context,
					geoEvents,
					mapContextEvents,
					getDefaultContextMapScopeMode(context),
				).datasets.flatMap(({ dataset }) => {
					const datasetKey = getDatasetKey(dataset)
					if (excluded.has(datasetKey)) return []
					const source = publicMapByDatasetKey.get(datasetKey)?.source
					return source ? [source] : []
				})
			},
		)
	}, [currentShelfSearch, geoEvents, getDatasetKey, mapContextEvents, publicShelfMaps])

	const useLegacyShelfIntent =
		(route.on?.length ?? 0) === 0 && route.live !== true && legacyShelfIntent.hasLegacySearch
	const effectiveShelfIntent = useMemo<ShelfRouteIntent>(
		() =>
			useLegacyShelfIntent
				? { sources: legacyShelfIntent.sources, live: legacyShelfIntent.live }
				: { sources: canonicalShelfIntent.sources, live: canonicalShelfIntent.live },
		[canonicalShelfIntent, legacyShelfIntent, useLegacyShelfIntent],
	)
	const legacyShelfCatalogPending = Boolean(
		useLegacyShelfIntent &&
			(!geoEventsSettled || (legacyShelfIntent.needsContextCatalog && !mapContextsSettled)),
	)
	const canonicalLegacyAliasPending = Boolean(
		!useLegacyShelfIntent && canonicalShelfIntent.hasLegacyTokens && !geoEventsSettled,
	)
	const shelfCatalogPending = legacyShelfCatalogPending || canonicalLegacyAliasPending
	const [stackUrlHydrated, setStackUrlHydrated] = useState(
		() => !new URLSearchParams(window.location.search).has('ms'),
	)
	useEffect(() => {
		if (!shelfCatalogPending) setStackUrlHydrated(true)
	}, [shelfCatalogPending])

	const appliedShelfRouteSignatureRef = useRef<string | null>(null)
	const shelfRouteIntentSourcesRef = useRef(effectiveShelfIntent.sources)
	const skipNextShelfWriteRef = useRef(false)
	const resolvedShelfMapSignature = effectiveShelfIntent.sources
		.map((source) => {
			const map = publicShelfMaps.find((candidate) => candidate.source === source)
			return map ? `${source}:${map.datasetKey}:${map.title}` : `${source}:unresolved`
		})
		.join('\u0000')
	const shelfRouteApplySignature = `${effectiveShelfIntent.live ? 1 : 0}\u0001${resolvedShelfMapSignature}`

	useEffect(() => {
		shelfRouteIntentSourcesRef.current = effectiveShelfIntent.sources
		if (shelfCatalogPending) return
		if (appliedShelfRouteSignatureRef.current === shelfRouteApplySignature) return
		appliedShelfRouteSignatureRef.current = shelfRouteApplySignature
		const state = useEditorStore.getState()
		const plan = planShelfRouteReconciliation(
			effectiveShelfIntent,
			publicShelfMaps,
			state.mapStackEntries,
		)
		let mutated = plan.removeEntryIds.length > 0 || plan.upsertEntries.length > 0
		for (const id of plan.removeEntryIds) removeMapStackEntry(id)
		for (const entry of plan.upsertEntries) addMapStackEntry(entry)
		const reconciled = useEditorStore.getState()
		const nextOrder = [
			...reconciled.mapStackOrder.filter((id) => !id.startsWith(SHELF_ROUTE_ENTRY_PREFIX)),
			...plan.orderedOwnedEntryIds.filter((id) => reconciled.mapStackEntries[id]),
		]
		if (nextOrder.some((id, index) => reconciled.mapStackOrder[index] !== id)) {
			mutated = true
			setMapStackOrder(nextOrder)
		}
		if (mutated) skipNextShelfWriteRef.current = true
	}, [
		addMapStackEntry,
		effectiveShelfIntent,
		publicShelfMaps,
		removeMapStackEntry,
		setMapStackOrder,
		shelfCatalogPending,
		shelfRouteApplySignature,
	])

	useEffect(() => {
		if (shelfCatalogPending) return
		if (skipNextShelfWriteRef.current) {
			skipNextShelfWriteRef.current = false
			return
		}
		let cancelled = false
		const handle = window.requestAnimationFrame(() => {
			if (cancelled) return
			const nextIntent = deriveShelfRouteIntent(
				mapStackEntries,
				mapStackOrder,
				publicShelfMaps,
				shelfRouteIntentSourcesRef.current,
			)
			const current = new URLSearchParams(window.location.search)
			const next = new URLSearchParams(current)
			applyShelfRouteIntentToSearch(next, nextIntent)
			if (next.toString() === current.toString()) return
			replaceEarthlySearch((params) => applyShelfRouteIntentToSearch(params, nextIntent))
		})
		return () => {
			cancelled = true
			window.cancelAnimationFrame(handle)
		}
	}, [mapStackEntries, mapStackOrder, publicShelfMaps, shelfCatalogPending])

	// Stack-derived visible entities & stats
	const draftGeometryVisible = useMemo(
		() => isDraftGeometryVisible(mapStackEntries, mapStackOrder),
		[mapStackEntries, mapStackOrder],
	)
	const mapStackStats = useMemo(
		() => computeMapStackStats(mapStackEntries, mapStackOrder),
		[mapStackEntries, mapStackOrder],
	)
	const visibleGeoEvents = useMemo(
		() =>
			deriveVisibleGeoEvents({
				mapGeoEvents,
				geoEvents,
				mapContextEvents,
				mapStackEntries,
				mapStackOrder,
				draftGeometryVisible,
				activeDatasetKey,
				getDatasetKey,
			}),
		[
			activeDatasetKey,
			draftGeometryVisible,
			geoEvents,
			getDatasetKey,
			mapContextEvents,
			mapGeoEvents,
			mapStackEntries,
			mapStackOrder,
		],
	)
	const referenceMapRenderState = useMemo(
		() => deriveReferenceMapRenderState(mapStackOrder.map((entryId) => mapStackEntries[entryId])),
		[mapStackEntries, mapStackOrder],
	)
	const visibleCalloutDatasets = useMemo(() => {
		void resolvedCollectionsVersion
		return visibleGeoEvents.map((event) => {
			const key = getDatasetKey(event)
			const collection = resolvedCollectionResolver(event) ?? event.featureCollection
			const selector = referenceMapRenderState.datasetFeatureSelectors[key]
			return {
				key,
				collection:
					selector === undefined || selector === null
						? collection
						: {
								...collection,
								features: collection.features.filter((feature) =>
									featureMatchesReferenceSelector(feature, selector),
								),
							},
			}
		})
	}, [
		visibleGeoEvents,
		getDatasetKey,
		referenceMapRenderState,
		resolvedCollectionResolver,
		resolvedCollectionsVersion,
	])

	const effectiveVisibility = useMemo(() => {
		const effectiveMap: Record<string, boolean> = {}
		const visibleKeys = new Set(visibleGeoEvents.map((e) => getDatasetKey(e)))
		geoEvents.forEach((event) => {
			const key = getDatasetKey(event)
			effectiveMap[key] = visibleKeys.has(key)
		})
		return effectiveMap
	}, [geoEvents, visibleGeoEvents, getDatasetKey])

	// biome-ignore lint/correctness/useExhaustiveDependencies: addedCacheTick intentionally gates the ref-cache read.
	const sightingLookupSuperset = useMemo(() => {
		const added = Array.from(addedSightingCacheRef.current.values())
		return added.length ? [...sightings, ...added] : sightings
	}, [sightings, addedCacheTick])
	const visibleSightingsFromStack = useMemo(
		() =>
			deriveVisibleEntitiesFromStack(
				sightings,
				mapStackEntries,
				mapStackOrder,
				'sighting',
				'sighting-layer',
				getSightingMapStackKey,
				sightingLookupSuperset,
			),
		[sightings, mapStackEntries, mapStackOrder, sightingLookupSuperset],
	)
	const beaconLookupSuperset = useMemo(
		() => (routedBeacons.length ? [...beacons, ...routedBeacons] : beacons),
		[beacons, routedBeacons],
	)
	// biome-ignore lint/correctness/useExhaustiveDependencies: addedCacheTick intentionally gates the ref-cache read.
	const addedBeaconLookupSuperset = useMemo(() => {
		const added = Array.from(addedBeaconCacheRef.current.values())
		return added.length ? [...beaconLookupSuperset, ...added] : beaconLookupSuperset
	}, [beaconLookupSuperset, addedCacheTick])
	const visibleBeaconsFromStack = useMemo(
		() =>
			deriveVisibleEntitiesFromStack(
				beacons,
				mapStackEntries,
				mapStackOrder,
				'beacon',
				'beacon-layer',
				getBeaconMapStackKey,
				addedBeaconLookupSuperset,
			),
		[beacons, mapStackEntries, mapStackOrder, addedBeaconLookupSuperset],
	)

	// Pinned-entry expiry auto-remove sweep
	useEffect(() => {
		const now = unixNow()
		const sightingByKey = new Map<string, TemporalSighting>()
		for (const s of sightingLookupSuperset) {
			const key = getSightingMapStackKey(s)
			if (key) sightingByKey.set(key, s)
		}
		const beaconByKey = new Map<string, LiveBeacon>()
		for (const b of addedBeaconLookupSuperset) {
			const key = getBeaconMapStackKey(b)
			if (key) beaconByKey.set(key, b)
		}
		for (const id of mapStackOrder) {
			const entry = mapStackEntries[id]
			if (!entry) continue
			if (entry.entityType === 'sighting') {
				const resolved = sightingByKey.get(entry.entityKey)
				if (
					shouldSweepStackEntry({
						resolved: !!resolved,
						expired: !!resolved && isExpired(resolved.event, now),
					})
				) {
					addedSightingCacheRef.current.delete(entry.entityKey)
					removeMapStackEntry(id)
				}
			} else if (entry.entityType === 'beacon') {
				const resolved = beaconByKey.get(entry.entityKey)
				if (
					shouldSweepStackEntry({
						resolved: !!resolved,
						expired: !!resolved && isExpired(resolved.event, now),
					})
				) {
					addedBeaconCacheRef.current.delete(entry.entityKey)
					removeMapStackEntry(id)
				}
			}
		}
	}, [
		sightingLookupSuperset,
		addedBeaconLookupSuperset,
		mapStackEntries,
		mapStackOrder,
		removeMapStackEntry,
	])

	// Comment/annotation overlays follow stack membership
	useEffect(() => {
		const stackedContextCoords = new Set<string>()
		for (const id of mapStackOrder) {
			const entry = mapStackEntries[id]
			if (entry?.entityType === 'context') stackedContextCoords.add(entry.entityKey)
		}
		const visibleDatasetKeys = new Set(visibleGeoEvents.map((event) => getDatasetKey(event)))
		pruneCommentGeometry((comment) => {
			const root = comment.rootAddress
			if (!root) return true
			if (stackedContextCoords.has(root)) return true
			const parts = root.split(':')
			const datasetKey = parts.length >= 3 ? parts.slice(1).join(':') : root
			return visibleDatasetKeys.has(datasetKey)
		})
	}, [mapStackEntries, mapStackOrder, visibleGeoEvents, getDatasetKey, pruneCommentGeometry])

	// Story & Atlas map presentation runtime
	const routedPresentationStory = useMemo(
		() =>
			resolveRoutedStoryPresentation(
				{ focusType: route.focusType, naddr: route.naddr },
				stories,
				viewStory,
			),
		[route.focusType, route.naddr, stories, viewStory],
	)
	const presentationStory = storyAuthoringKey !== null ? editingStory : routedPresentationStory
	const presentationAuthor =
		storyAuthoringKey !== null ? (currentUserPubkey ?? undefined) : presentationStory?.pubkey
	const presentationCarrierId = useMemo(
		() =>
			storyAuthoringKey !== null
				? `draft-story:${currentUserPubkey ?? 'anonymous'}:${editingStory?.pubkey ?? ''}:${storyAuthoringKey}`
				: presentationStory
					? storyPresentationCarrier(presentationStory)
					: null,
		[currentUserPubkey, editingStory?.pubkey, presentationStory, storyAuthoringKey],
	)
	const presentationRevisionId =
		storyAuthoringKey !== null ? presentationCarrierId : presentationStory?.id

	const foregroundAtlasPresentation = useSyncExternalStore(
		subscribeAtlasEditorPresentation,
		getAtlasEditorPresentation,
		() => null,
	)
	const atlasDraftPresentation =
		!presentationCarrierId &&
		foregroundAtlasPresentation?.ownerPubkey === (currentUserPubkey ?? null)
			? foregroundAtlasPresentation
			: null
	const presentationAtlas = presentationCarrierId || atlasDraftPresentation ? null : routedLensAtlas
	const atlasPresentationCarrierId = atlasDraftPresentation
		? `draft-atlas:${currentUserPubkey ?? 'anonymous'}:${atlasDraftPresentation.draftKey}`
		: (presentationAtlas?.groupCoordinate ?? null)
	const atlasPresentationAuthor = atlasDraftPresentation
		? (currentUserPubkey ?? undefined)
		: presentationAtlas?.pubkey
	const atlasAcceptedReferences = useMemo(
		() =>
			atlasDraftPresentation?.acceptedReferences ?? presentationAtlas?.referencedAddresses ?? [],
		[atlasDraftPresentation, presentationAtlas],
	)
	const atlasPresentationRevisionId = atlasDraftPresentation
		? `${atlasDraftPresentation.instanceId}:${JSON.stringify(atlasDraftPresentation.presentation)}`
		: presentationAtlas?.id

	const { isMentionVisible, presentationAuthorization: publishedStoryAuthorization } =
		useStoryMapRefs(presentationStory)
	const storedStoryPresentation = useMemo(
		() =>
			presentationStory
				? getArticleMapPresentation(presentationStory.event)
				: ABSENT_MAP_PRESENTATION,
		[presentationStory],
	)
	const baseStoryPresentation = useMemo(
		() =>
			getUsableMapPresentation(storedStoryPresentation) ??
			buildFallbackStoryPresentation(presentationStory?.article.content),
		[presentationStory?.article.content, storedStoryPresentation],
	)
	const storedAtlasPresentation = useMemo(
		() =>
			atlasDraftPresentation
				? parseMapPresentation(atlasDraftPresentation.presentation)
				: presentationAtlas
					? getGroupMapPresentation(presentationAtlas.rawEvent())
					: ABSENT_MAP_PRESENTATION,
		[atlasDraftPresentation, presentationAtlas],
	)
	const atlasPresentationAuthorization = useMemo(
		() =>
			deriveAtlasPresentationAuthorization(atlasAcceptedReferences, {
				allowLocalDraftReferences: Boolean(atlasDraftPresentation),
			}),
		[atlasAcceptedReferences, atlasDraftPresentation],
	)

	const [activeStoryView, setActiveStoryView] = useState<{
		carrierId: string
		storyEventId: string
		snapshot: StoryViewSnapshotV1
		index: number
		revision: number
		draftContext?: StoryViewDraftContext
	} | null>(null)
	const activeDraftContext =
		activeStoryView?.carrierId === presentationCarrierId &&
		activeStoryView.storyEventId === presentationRevisionId
			? activeStoryView.draftContext
			: undefined
	const storyPresentationAuthorization = useMemo(
		() =>
			activeDraftContext
				? deriveStoryPresentationAuthorization(activeDraftContext.body, {
						allowLocalDraftReferences: true,
					})
				: publishedStoryAuthorization,
		[activeDraftContext, publishedStoryAuthorization],
	)
	const [presentationVisibilityOverrides, setPresentationVisibilityOverrides] = useState<
		Readonly<Record<string, boolean>>
	>({})
	const presentationResetKey = `${presentationCarrierId ?? ''}:${presentationRevisionId ?? ''}:${atlasPresentationCarrierId ?? ''}:${atlasPresentationRevisionId ?? ''}`
	useEffect(() => {
		void presentationResetKey
		setActiveStoryView(null)
		setPresentationVisibilityOverrides({})
	}, [presentationResetKey])

	const effectiveStoryState = useMemo<EffectiveStoryViewStateV1>(() => {
		if (
			activeStoryView &&
			presentationCarrierId &&
			activeStoryView.carrierId === presentationCarrierId &&
			activeStoryView.storyEventId === presentationRevisionId
		) {
			return activeStoryView.snapshot.state
		}
		return Object.freeze({
			...(baseStoryPresentation.initialView ? { camera: baseStoryPresentation.initialView } : {}),
			layers: baseStoryPresentation.layers,
		})
	}, [activeStoryView, baseStoryPresentation, presentationCarrierId, presentationRevisionId])

	const parsedAmbientOn = useMemo(() => parseAmbientOn((route.on ?? []).join(',')), [route.on])
	const resolvedAmbientOn = useMemo(
		() =>
			resolveAmbientOn(
				parsedAmbientOn,
				geoEvents
					.map(getPresentationDatasetSource)
					.filter((source): source is MapPresentationSource => Boolean(source)),
			),
		[geoEvents, parsedAmbientOn],
	)
	const visibleWholeMapSources = useMemo(() => {
		const sources: MapPresentationSource[] = []
		const seen = new Set<MapPresentationSource>()
		for (const event of visibleGeoEvents) {
			const selector = referenceMapRenderState.datasetFeatureSelectors[getDatasetKey(event)]
			if (Array.isArray(selector)) continue
			const source = getPresentationDatasetSource(event)
			if (!source || seen.has(source)) continue
			seen.add(source)
			sources.push(source)
		}
		return Object.freeze(sources)
	}, [getDatasetKey, referenceMapRenderState.datasetFeatureSelectors, visibleGeoEvents])
	const effectiveAmbientSources = useMemo(() => {
		const sources: MapPresentationSource[] = []
		const seen = new Set<MapPresentationSource>()
		for (const source of [...resolvedAmbientOn.sources, ...visibleWholeMapSources]) {
			if (seen.has(source)) continue
			seen.add(source)
			sources.push(source)
		}
		return Object.freeze(sources)
	}, [resolvedAmbientOn.sources, visibleWholeMapSources])
	const selectiveShelfLayers = useMemo<readonly MapPresentationLayerV1[]>(() => {
		const layers: MapPresentationLayerV1[] = []
		for (const event of visibleGeoEvents) {
			const featureIds = referenceMapRenderState.datasetFeatureSelectors[getDatasetKey(event)]
			if (!Array.isArray(featureIds)) continue
			const source = getPresentationDatasetSource(event)
			if (!source) continue
			layers.push(
				Object.freeze({
					id: `shelf-feature-${layers.length + 1}`,
					source,
					featureIds: Object.freeze([...featureIds]),
					visible: true,
					opacityMultiplier: 1,
				}),
			)
		}
		return Object.freeze(layers)
	}, [getDatasetKey, referenceMapRenderState.datasetFeatureSelectors, visibleGeoEvents])

	const authorizedStoryLayerIds = useMemo(
		() =>
			new Set(
				effectiveStoryState.layers
					.filter(
						(layer) =>
							authorizePresentationLayer(layer, storyPresentationAuthorization).status ===
							'authorized',
					)
					.map((layer) => layer.id),
			),
		[effectiveStoryState.layers, storyPresentationAuthorization],
	)
	const composedStoryLayers = useMemo<readonly MapPresentationLayerV1[]>(
		() =>
			composeStoryPresentationLayers({
				presentationCarrierId,
				effectiveStoryLayers: effectiveStoryState.layers,
				authorizedStoryLayerIds,
				effectiveAmbientSources,
				selectiveShelfLayers,
				presentationVisibilityOverrides,
			}),
		[
			effectiveAmbientSources,
			effectiveStoryState.layers,
			presentationCarrierId,
			presentationVisibilityOverrides,
			selectiveShelfLayers,
			authorizedStoryLayerIds,
		],
	)
	const runtimeStoryPresentation = useMemo<MapPresentationParseResult>(
		() =>
			presentationCarrierId
				? Object.freeze({
						status: 'valid' as const,
						value: Object.freeze({
							version: MAP_PRESENTATION_VERSION,
							...(effectiveStoryState.camera ? { initialView: effectiveStoryState.camera } : {}),
							layers: composedStoryLayers,
						}),
						issues: storedStoryPresentation.issues,
					})
				: ABSENT_MAP_PRESENTATION,
		[
			composedStoryLayers,
			effectiveStoryState.camera,
			presentationCarrierId,
			storedStoryPresentation,
		],
	)
	const runtimeStoryAuthorization = useMemo<MapPresentationAuthorization>(
		() =>
			buildRuntimeStoryAuthorization({
				storyPresentationAuthorization,
				effectiveAmbientSources,
				selectiveShelfLayers,
			}),
		[effectiveAmbientSources, selectiveShelfLayers, storyPresentationAuthorization],
	)
	const storyPresentationRuntime = usePresentationSources({
		presentation: runtimeStoryPresentation,
		authorization: runtimeStoryAuthorization,
	})

	const usableStoredAtlasPresentation = useMemo(
		() => getUsableMapPresentation(storedAtlasPresentation),
		[storedAtlasPresentation],
	)
	const canonicalAtlasLayerIds = useMemo(() => {
		if (!usableStoredAtlasPresentation) return new Set<string>()
		return new Set(
			usableStoredAtlasPresentation.layers
				.filter(
					(layer) =>
						authorizePresentationLayer(layer, atlasPresentationAuthorization).status ===
						'authorized',
				)
				.map((layer) => layer.id),
		)
	}, [atlasPresentationAuthorization, usableStoredAtlasPresentation])
	const runtimeAtlasPresentation = useMemo<MapPresentationParseResult>(() => {
		if (!atlasPresentationCarrierId) return ABSENT_MAP_PRESENTATION
		const baseLayers = usableStoredAtlasPresentation
			? usableStoredAtlasPresentation.layers
			: buildFallbackAtlasPresentation(atlasAcceptedReferences, {
					allowLocalDraftReferences: Boolean(atlasDraftPresentation),
				}).layers
		return Object.freeze({
			status: 'valid' as const,
			value: Object.freeze({
				version: MAP_PRESENTATION_VERSION,
				...(usableStoredAtlasPresentation?.initialView
					? { initialView: usableStoredAtlasPresentation.initialView }
					: {}),
				layers: Object.freeze(
					baseLayers.map((layer) => {
						const visible = presentationVisibilityOverrides[layer.id]
						return visible === undefined ? layer : Object.freeze({ ...layer, visible })
					}),
				),
			}),
			issues: storedAtlasPresentation.issues,
		})
	}, [
		atlasPresentationCarrierId,
		atlasAcceptedReferences,
		atlasDraftPresentation,
		presentationVisibilityOverrides,
		storedAtlasPresentation.issues,
		usableStoredAtlasPresentation,
	])
	const authorizedAtlasLayerIds = useMemo(() => {
		const presentation = getUsableMapPresentation(runtimeAtlasPresentation)
		if (!presentation) return new Set<string>()
		return new Set(
			presentation.layers
				.filter(
					(layer) =>
						authorizePresentationLayer(layer, atlasPresentationAuthorization).status ===
						'authorized',
				)
				.map((layer) => layer.id),
		)
	}, [atlasPresentationAuthorization, runtimeAtlasPresentation])
	const atlasPresentationRuntime = usePresentationSources({
		presentation: runtimeAtlasPresentation,
		authorization: atlasPresentationAuthorization,
	})
	const usableRuntimeAtlasPresentation = useMemo(
		() => getUsableMapPresentation(runtimeAtlasPresentation),
		[runtimeAtlasPresentation],
	)

	const mapInteractionGeoEventsRef = useRef<GeoDataset[]>([])
	mapInteractionGeoEventsRef.current = [
		...geoEventsRef.current,
		...[...storyPresentationRuntime.sourceEvents, ...atlasPresentationRuntime.sourceEvents].filter(
			(event, index, sourceEvents) =>
				!geoEventsRef.current.some((existing) => existing.id === event.id) &&
				sourceEvents.findIndex((candidate) => candidate.id === event.id) === index,
		),
	]

	const storyPresentationLayers = useMemo(
		() =>
			presentationCarrierId
				? presentationMaterializationInputs(
						presentationCarrierId,
						presentationAuthor,
						storyPresentationRuntime.layers,
						authorizedStoryLayerIds,
					)
				: Object.freeze([]),
		[
			authorizedStoryLayerIds,
			presentationCarrierId,
			presentationAuthor,
			storyPresentationRuntime.layers,
		],
	)
	const atlasPresentationLayers = useMemo(
		() =>
			atlasPresentationCarrierId
				? presentationMaterializationInputs(
						atlasPresentationCarrierId,
						atlasPresentationAuthor,
						atlasPresentationRuntime.layers.filter((resolution) =>
							authorizedAtlasLayerIds.has(resolution.layer.id),
						),
						canonicalAtlasLayerIds,
					)
				: Object.freeze([]),
		[
			atlasPresentationCarrierId,
			atlasPresentationRuntime.layers,
			authorizedAtlasLayerIds,
			canonicalAtlasLayerIds,
			atlasPresentationAuthor,
		],
	)
	const activePresentationLayers = useMemo(
		() => Object.freeze([...storyPresentationLayers, ...atlasPresentationLayers]),
		[atlasPresentationLayers, storyPresentationLayers],
	)
	const resolveInspectedSourceCollection = useCallback(
		(event: GeoDataset, presentation?: PresentationFeatureProvenance) =>
			(presentation
				? activePresentationLayers.find(
						(entry) =>
							entry.carrierId === presentation.carrierId &&
							entry.layer.id === presentation.layerId &&
							entry.sourceEvent?.id === event.id,
					)?.featureCollection
				: undefined) ??
			resolvedCollectionResolver(event) ??
			event.featureCollection,
		[activePresentationLayers, resolvedCollectionResolver],
	)

	const presentationClaimedSources = useMemo(
		() =>
			new Set([
				...composedStoryLayers.map((layer) => mapPresentationSourceKey(layer.source)),
				...(usableRuntimeAtlasPresentation?.layers ?? [])
					.filter((layer) => authorizedAtlasLayerIds.has(layer.id))
					.map((layer) => mapPresentationSourceKey(layer.source)),
			]),
		[authorizedAtlasLayerIds, composedStoryLayers, usableRuntimeAtlasPresentation?.layers],
	)
	const presentationClaimedLocalWorkspaces = useMemo(
		() =>
			new Set(
				[...presentationClaimedSources].flatMap((key) => {
					const source = parseLocalMapPresentationReference(key)
					return source ? [source.workspaceId] : []
				}),
			),
		[presentationClaimedSources],
	)
	const ordinaryDraftGeometryVisible =
		draftGeometryVisible &&
		(activeWorkspaceId === null || !presentationClaimedLocalWorkspaces.has(activeWorkspaceId))
	const ordinaryVisibleGeoEvents = useMemo(
		() =>
			presentationClaimedSources.size > 0
				? visibleGeoEvents.filter((event) => {
						const source = getPresentationDatasetSource(event)
						return !source || !presentationClaimedSources.has(source)
					})
				: visibleGeoEvents,
		[presentationClaimedSources, visibleGeoEvents],
	)

	const datasetMapInteractionEnabled = isDatasetMapInteractionEnabled({
		draftGeometryVisible,
		isMobile,
		mobilePanelOpen,
		mobilePanelTab,
		mobileEntitySurface,
		viewMode,
		stance,
	})

	useEffect(() => {
		const sightingSurfaceActive =
			sightingPlacementArmedRef.current && (!isMobile || mobileEntitySurface === 'sighting')
		editor?.setInteractionEnabled(datasetMapInteractionEnabled || sightingSurfaceActive)
	}, [
		datasetMapInteractionEnabled,
		editor,
		isMobile,
		mobileEntitySurface,
		sightingPlacementArmedRef,
	])

	useEffect(() => {
		editor?.setGeometryVisible(ordinaryDraftGeometryVisible)
		if (!ordinaryDraftGeometryVisible) editor?.dismissSelectionCandidates()
		editor?.setTransientDrawingVisible(sightingPlacementArmed)
	}, [ordinaryDraftGeometryVisible, editor, sightingPlacementArmed])

	// MapLibre layer hooks & camera runtime
	const { remoteLayersReady, CLUSTERED_SOURCE_ID } = useMapLayers({
		mapRef,
		mounted,
		visibleGeoEvents: ordinaryVisibleGeoEvents,
		visibleSightings: visibleSightingsFromStack,
		visibleBeacons: visibleBeaconsFromStack,
		resolvedCollectionResolver,
		resolvedCollectionsVersion,
		datasetFeatureSelectors: referenceMapRenderState.datasetFeatureSelectors,
		coordinateReferences: referenceMapRenderState.coordinates,
		claimedLocalWorkspaceIds: presentationClaimedLocalWorkspaces,
	})
	const { ready: presentationLayersReady, interactiveLayerIds: presentationLayerIds } =
		usePresentationMapLayers({
			mapRef,
			mounted,
			layers: activePresentationLayers,
		})
	const { ready: mapletLayersReady, interactiveLayerIds: mapletLayerIds } = useMapletLayers(
		mapRef,
		mounted,
		maplets.instances,
	)
	const presentationFitFeatureCollection = useMemo(
		() => presentationFitCollection(activePresentationLayers),
		[activePresentationLayers],
	)

	usePresentationCamera({
		mapRef,
		mounted,
		intent:
			presentationCarrierId &&
			(storyAuthoringKey === null || activeDraftContext || presentationStory)
				? {
						carrierId: presentationCarrierId,
						intentId: activeStoryView
							? `view:${activeStoryView.snapshot.view.id}:${activeStoryView.revision}`
							: `opening:${presentationRevisionId}`,
						...(effectiveStoryState.camera
							? { camera: effectiveStoryState.camera }
							: { fitFeatureCollection: presentationFitFeatureCollection }),
					}
				: atlasPresentationCarrierId
					? {
							carrierId: atlasPresentationCarrierId,
							intentId: `opening:${atlasPresentationRevisionId ?? atlasPresentationCarrierId}`,
							...(usableRuntimeAtlasPresentation?.initialView
								? {
										camera: usableRuntimeAtlasPresentation.initialView,
									}
								: { fitFeatureCollection: presentationFitFeatureCollection }),
						}
					: null,
	})

	const handleStoryViewActivate = useCallback(
		(snapshot: StoryViewSnapshotV1, index: number, draftContext?: StoryViewDraftContext) => {
			if (snapshot.view.display === 'figure') return
			if (!presentationCarrierId || !presentationRevisionId) return
			if (draftContext && draftContext.draftKey !== storyAuthoringKey) return
			setPresentationVisibilityOverrides({})
			setActiveStoryView((current) => ({
				carrierId: presentationCarrierId,
				storyEventId: presentationRevisionId,
				snapshot,
				index,
				revision: (current?.revision ?? 0) + 1,
				...(draftContext ? { draftContext } : {}),
			}))
		},
		[presentationCarrierId, presentationRevisionId, storyAuthoringKey],
	)

	const handleStoryViewPreviewReset = useCallback((draftKey: string) => {
		setActiveStoryView((current) => (current?.draftContext?.draftKey === draftKey ? null : current))
	}, [])

	const captureMapPresentation = useCallback(
		(
			accepted?: readonly MapPresentationSource[] | MapPresentationAuthorization,
		): MapPresentationV1 | null => {
			const mapInstance = mapRef.current
			if (!mapInstance) return null
			const center = mapInstance.getCenter()
			return buildCapturedMapPresentation({
				camera: {
					center: [center.lng, center.lat] as const,
					zoom: mapInstance.getZoom(),
					bearing: mapInstance.getBearing(),
					pitch: mapInstance.getPitch(),
				},
				accepted,
				presentationCarrierId,
				composedStoryLayers,
				atlasPresentationCarrierId,
				usableRuntimeAtlasPresentation,
				authorizedAtlasLayerIds,
				ordinaryVisibleGeoEvents,
				visibleGeoEvents,
				datasetFeatureSelectors: referenceMapRenderState.datasetFeatureSelectors,
				getDatasetKey,
			})
		},
		[
			mapRef,
			authorizedAtlasLayerIds,
			composedStoryLayers,
			getDatasetKey,
			ordinaryVisibleGeoEvents,
			atlasPresentationCarrierId,
			presentationCarrierId,
			referenceMapRenderState.datasetFeatureSelectors,
			usableRuntimeAtlasPresentation,
			visibleGeoEvents,
		],
	)

	const captureStoryView = useCallback(() => {
		const mapInstance = mapRef.current
		if (!mapInstance) return null
		const center = mapInstance.getCenter()
		return buildCapturedStoryView({
			camera: {
				center: [center.lng, center.lat] as const,
				zoom: mapInstance.getZoom(),
				bearing: mapInstance.getBearing(),
				pitch: mapInstance.getPitch(),
			},
			layers: effectiveStoryState.layers,
			visibilityOverrides: presentationVisibilityOverrides,
		})
	}, [mapRef, effectiveStoryState.layers, presentationVisibilityOverrides])

	const renderStoryViewFigure = useCallback(
		(snapshot: StoryViewSnapshotV1, _index: number, draftContext?: StoryViewDraftContext) =>
			draftContext && presentationCarrierId
				? createElement(DraftStoryPresentationFigure, {
						carrierId: presentationCarrierId,
						presentationAuthor,
						snapshot,
						context: draftContext,
					})
				: presentationStory && presentationCarrierId
					? createElement(StoryPresentationFigure, {
							carrierId: presentationCarrierId,
							presentationAuthor,
							snapshot,
							resolved: storyPresentationRuntime.layers,
						})
					: null,
		[presentationCarrierId, presentationAuthor, presentationStory, storyPresentationRuntime.layers],
	)

	// Shelf strip derivation & callbacks
	const orderedShelfEntries = useMemo(
		() =>
			mapStackOrder
				.map((id) => mapStackEntries[id])
				.filter((entry): entry is MapStackEntry => Boolean(entry)),
		[mapStackEntries, mapStackOrder],
	)
	const aggregateLiveEntries = useMemo(
		() =>
			orderedShelfEntries.filter(
				(entry) => entry.entityType === 'sighting-layer' || entry.entityType === 'beacon-layer',
			),
		[orderedShelfEntries],
	)
	const shelfEntryById = useMemo(
		() => new Map(orderedShelfEntries.map((entry) => [entry.id, entry] as const)),
		[orderedShelfEntries],
	)
	const isolatedShelfEntry = orderedShelfEntries.find((entry) => entry.isolated) ?? null

	const stackShelfItems = useMemo<readonly ShelfStripItem[]>(
		() =>
			buildStackShelfItems({
				orderedShelfEntries,
				isolatedShelfEntry,
				mapGeoEvents,
				mapContextEvents,
				collectionMetaName: collectionMeta.name,
				geoEditDrafts,
				activeWorkspaceId,
				getDatasetKey,
				getDatasetName,
			}),
		[
			activeWorkspaceId,
			collectionMeta.name,
			geoEditDrafts,
			getDatasetKey,
			getDatasetName,
			isolatedShelfEntry,
			mapContextEvents,
			mapGeoEvents,
			orderedShelfEntries,
		],
	)

	const storyPresentationShelfItems = useMemo<readonly ShelfStripItem[]>(() => {
		const activeLayerIds = activeStoryView
			? new Set(activeStoryView.snapshot.state.layers.map((layer) => layer.id))
			: undefined
		return buildPresentationShelfItems({
			kind: 'story',
			carrierId: presentationCarrierId,
			layers: effectiveStoryState.layers,
			authorizedLayerIds: authorizedStoryLayerIds,
			sourceEvents: storyPresentationRuntime.sourceEvents,
			getDatasetName,
			resolveLocalLabel: (workspaceId) =>
				localMapPresentationLabel(useEditorStore.getState(), workspaceId),
			visibilityOverrides: presentationVisibilityOverrides,
			activeLayerIds,
		})
	}, [
		activeStoryView,
		authorizedStoryLayerIds,
		effectiveStoryState.layers,
		getDatasetName,
		presentationCarrierId,
		presentationVisibilityOverrides,
		storyPresentationRuntime.sourceEvents,
	])

	const atlasPresentationShelfItems = useMemo<readonly ShelfStripItem[]>(
		() =>
			buildPresentationShelfItems({
				kind: 'atlas',
				carrierId: atlasPresentationCarrierId,
				layers: usableRuntimeAtlasPresentation?.layers ?? [],
				authorizedLayerIds: authorizedAtlasLayerIds,
				sourceEvents: atlasPresentationRuntime.sourceEvents,
				getDatasetName,
				resolveLocalLabel: (workspaceId) =>
					localMapPresentationLabel(useEditorStore.getState(), workspaceId),
			}),
		[
			atlasPresentationCarrierId,
			atlasPresentationRuntime.sourceEvents,
			authorizedAtlasLayerIds,
			getDatasetName,
			usableRuntimeAtlasPresentation,
		],
	)

	const presentationShelfItems = useMemo(
		() => Object.freeze([...storyPresentationShelfItems, ...atlasPresentationShelfItems]),
		[atlasPresentationShelfItems, storyPresentationShelfItems],
	)

	const shelfItems = useMemo(
		() =>
			mergeShelfItems(
				presentationShelfItems,
				stackShelfItems,
				shelfEntryById,
				activeWorkspaceId,
				presentationClaimedLocalWorkspaces,
			),
		[
			presentationShelfItems,
			stackShelfItems,
			shelfEntryById,
			activeWorkspaceId,
			presentationClaimedLocalWorkspaces,
		],
	)

	const presentationShelfTargets = useMemo(() => {
		const targets = new Map<
			string,
			{ layer: MapPresentationLayerV1; event: GeoDataset | undefined }
		>()
		if (presentationCarrierId) {
			for (const layer of effectiveStoryState.layers) {
				if (!authorizedStoryLayerIds.has(layer.id)) continue
				targets.set(`presentation:story:${presentationCarrierId}:${layer.id}`, {
					layer,
					event: storyPresentationRuntime.sourceEvents.find(
						(candidate) => getPresentationDatasetSource(candidate) === layer.source,
					),
				})
			}
		}
		if (atlasPresentationCarrierId && usableRuntimeAtlasPresentation) {
			for (const layer of usableRuntimeAtlasPresentation.layers) {
				if (!authorizedAtlasLayerIds.has(layer.id)) continue
				targets.set(`presentation:atlas:${atlasPresentationCarrierId}:${layer.id}`, {
					layer,
					event: atlasPresentationRuntime.sourceEvents.find(
						(candidate) => getPresentationDatasetSource(candidate) === layer.source,
					),
				})
			}
		}
		return targets
	}, [
		atlasPresentationCarrierId,
		atlasPresentationRuntime.sourceEvents,
		authorizedAtlasLayerIds,
		authorizedStoryLayerIds,
		effectiveStoryState.layers,
		presentationCarrierId,
		storyPresentationRuntime.sourceEvents,
		usableRuntimeAtlasPresentation,
	])

	const handleShelfOpenItem = useCallback(
		(item: ShelfStripItem) => {
			if (item.id.startsWith('presentation:')) {
				const event = presentationShelfTargets.get(item.id)?.event
				if (event) {
					handleInspectDatasetWithModeSwitch(event)
					zoomToDataset(event)
				}
				return
			}
			const entry = shelfEntryById.get(item.id)
			if (!entry) return
			switch (entry.entityType) {
				case 'dataset': {
					const dataset = mapGeoEvents.find(
						(candidate) => getDatasetKey(candidate) === entry.entityKey,
					)
					if (dataset) handleInspectDatasetWithModeSwitch(dataset)
					break
				}
				case 'context': {
					const context = mapContextEvents.find(
						(candidate) =>
							getContextCoordinate(candidate) === entry.entityKey ||
							candidate.id === entry.entityKey ||
							candidate.contextId === entry.entityKey ||
							candidate.dTag === entry.entityKey,
					)
					if (context) handleInspectContext(context)
					break
				}
				case 'draft':
					void openDraftEditor()
					break
				case 'ai-result':
					if (resolveAiMapPreviewDraft(useEditorStore.getState(), entry)) {
						void openDraftEditor(entry.entityKey)
					}
					break
				case 'maplet':
					handleInspectMaplet(entry.entityKey)
					break
				case 'sighting': {
					const sighting = sightingLookupSuperset.find(
						(candidate) => getSightingMapStackKey(candidate) === entry.entityKey,
					)
					if (sighting) handleInspectSighting(sighting)
					break
				}
				case 'beacon': {
					const beacon = addedBeaconLookupSuperset.find(
						(candidate) => getBeaconMapStackKey(candidate) === entry.entityKey,
					)
					if (beacon) handleInspectBeacon(beacon)
					break
				}
				case 'coordinate':
					mentionActions.handleMentionZoomTo(entry.entityKey, undefined)
					break
				default:
					navigateToView('map-stack')
			}
		},
		[
			addedBeaconLookupSuperset,
			getDatasetKey,
			handleInspectBeacon,
			handleInspectContext,
			handleInspectDatasetWithModeSwitch,
			handleInspectSighting,
			handleInspectMaplet,
			mentionActions.handleMentionZoomTo,
			mapContextEvents,
			mapGeoEvents,
			navigateToView,
			openDraftEditor,
			presentationShelfTargets,
			shelfEntryById,
			sightingLookupSuperset,
			zoomToDataset,
		],
	)

	const handleShelfToggleItem = useCallback(
		(item: ShelfStripItem, visible: boolean) => {
			if (item.id.startsWith('presentation:')) {
				const layer = presentationShelfTargets.get(item.id)?.layer
				if (!layer) return
				setPresentationVisibilityOverrides((current) => ({
					...current,
					[layer.id]: visible,
				}))
				return
			}
			const entry = shelfEntryById.get(item.id)
			if (!entry) return
			for (const candidate of orderedShelfEntries) {
				if (candidate.isolated) setMapStackEntryIsolated(candidate.id, false)
			}
			setMapStackEntryVisible(entry.id, visible)
		},
		[
			orderedShelfEntries,
			presentationShelfTargets,
			setMapStackEntryIsolated,
			setMapStackEntryVisible,
			shelfEntryById,
		],
	)

	const handleShelfRemoveItem = useCallback(
		(item: ShelfStripItem) => {
			if (item.id.startsWith('presentation:')) {
				handleShelfToggleItem(item, false)
				return
			}
			const entry = shelfEntryById.get(item.id)
			if (entry) removeFromMapStack(entry)
		},
		[handleShelfToggleItem, removeFromMapStack, shelfEntryById],
	)

	const handleShelfClearMap = useCallback(() => {
		clearMapStackAndVisibility()
		if (presentationShelfTargets.size > 0) {
			const hidden: Record<string, boolean> = {}
			for (const target of presentationShelfTargets.values()) {
				hidden[target.layer.id] = false
			}
			setPresentationVisibilityOverrides(hidden)
		}
		setActiveStoryView(null)
	}, [clearMapStackAndVisibility, presentationShelfTargets])

	const handleShelfReorderItem = useCallback(
		(draggedId: string, targetId: string, placement: ShelfReorderPlacement) => {
			const nextOrder = deriveShelfReorder(
				mapStackOrder,
				shelfEntryById,
				draggedId,
				targetId,
				placement,
			)
			if (nextOrder) setMapStackOrder(nextOrder)
		},
		[mapStackOrder, setMapStackOrder, shelfEntryById],
	)

	const liveShelfItem = useMemo(
		() => ({
			count: sightings.length + beacons.length,
			visible: isolatedShelfEntry
				? aggregateLiveEntries.some((entry) => entry.id === isolatedShelfEntry.id)
				: aggregateLiveEntries.some((entry) => entry.visible),
			onToggle: () => {
				const currentlyVisible = isolatedShelfEntry
					? aggregateLiveEntries.some((entry) => entry.id === isolatedShelfEntry.id)
					: aggregateLiveEntries.some((entry) => entry.visible)
				for (const entry of orderedShelfEntries) {
					if (entry.isolated) setMapStackEntryIsolated(entry.id, false)
				}
				if (currentlyVisible) {
					for (const entry of aggregateLiveEntries) {
						setMapStackEntryVisible(entry.id, false)
					}
					return
				}
				const existingTypes = new Set(aggregateLiveEntries.map((entry) => entry.entityType))
				for (const entry of aggregateLiveEntries) setMapStackEntryVisible(entry.id, true)
				if (!existingTypes.has('sighting-layer')) {
					addMapStackEntry({
						entityType: 'sighting-layer',
						entityKey: 'all',
						title: 'All sightings',
						source: 'manual',
						visible: true,
						pinned: false,
					})
				}
				if (!existingTypes.has('beacon-layer')) {
					addMapStackEntry({
						entityType: 'beacon-layer',
						entityKey: 'all',
						title: 'All live locations',
						source: 'manual',
						visible: true,
						pinned: false,
					})
				}
			},
		}),
		[
			addMapStackEntry,
			aggregateLiveEntries,
			beacons.length,
			isolatedShelfEntry,
			orderedShelfEntries,
			setMapStackEntryIsolated,
			setMapStackEntryVisible,
			sightings.length,
		],
	)

	return {
		mapError,
		mapSource,
		stackUrlHydrated,
		mapStackStats,
		effectiveVisibility,
		visibleSightingsFromStack,
		visibleBeaconsFromStack,
		visibleCalloutDatasets,
		ordinaryDraftGeometryVisible,
		datasetMapInteractionEnabled,
		routedPresentationStory,
		isMentionVisible,
		activeStoryView,
		mapInteractionGeoEventsRef,
		resolveInspectedSourceCollection,
		remoteLayersReady,
		clusteredSourceId: CLUSTERED_SOURCE_ID,
		presentationLayersReady,
		presentationLayerIds,
		mapletLayersReady,
		mapletLayerIds,
		// Map stack operations
		addDatasetToMapStack,
		addPrivateDatasetToMapStack,
		addFieldDatasetToMapStack,
		addSightingToMapStack,
		addBeaconToMapStack,
		setMapStackVisibility,
		setMapStackIsolation,
		removeFromMapStack,
		removePrivateDatasetFromMapStack,
		removeFieldDatasetFromMapStack,
		removeDatasetFromMapStack,
		clearMapStackAndVisibility,
		// Presentation callbacks
		handleStoryViewActivate,
		handleStoryViewPreviewReset,
		captureMapPresentation,
		captureStoryView,
		renderStoryViewFigure,
		// Shelf strip
		shelfItems,
		liveShelfItem,
		hasShelfContent: shelfItems.length > 0 || (liveShelfItem?.count ?? 0) > 0,
		handleShelfOpenItem,
		handleShelfToggleItem,
		handleShelfRemoveItem,
		handleShelfClearMap,
		handleShelfReorderItem,
		// Popups / callouts / coordinate picker / tools
		calloutsEnabled,
		setCalloutsEnabled,
		mapPopupsEnabled,
		setMapPopupsEnabled,
		calloutDisplayMode,
		setCalloutDisplayMode,
		cycleCalloutDisplayMode,
		mapPopupPlacement,
		setMapPopupPlacement,
		mapPopupToolbarOffset,
		displayedAnnotationPopupData,
		handleAnnotationPopupHoverChange,
		handleCloseAnnotationPopup,
		coordinatePickRequestId,
		handleCoordinateReferenceMapClick,
		handleCommentGeometryVisibility,
		visibleProposalIds,
		handleToggleProposalOverlay,
		magnifier,
		inspector,
		mentionActions,
		// Camera & locate
		userLocation,
		handleLocate,
		handleLocateError,
		zoomToSearchResult,
		handleSearchResultSelect,
		handleZoomToSighting,
		handleZoomToBeacon,
	}
}

export type EarthlyPresentationController = ReturnType<typeof useEarthlyPresentationController>
