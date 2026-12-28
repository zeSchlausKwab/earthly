import { castEvent } from 'applesauce-core/casts'
import type * as maplibregl from 'maplibre-gl'
import { nip19 } from 'nostr-tools'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import type { EntitySearchResult, PlaceSearchEntity } from '@/components/entity-search'
import { config } from '@/config/env.client'
import {
	isRenderableDiscoveryDataset,
	selectLatestEligibleDataset,
	selectRecentDiscoveryItems,
	shouldSeedLandingDataset,
} from '@/features/discovery/landingModel'
import { latestFieldSessionDatasetEvents } from '@/features/field-sessions/events'
import { useFieldSessions } from '@/features/field-sessions/model'
import { useFieldSessionTransport } from '@/features/field-sessions/useFieldSessionTransport'
import { useMaplets } from '@/features/maplets/useMaplets'
import { useSavedRegionHydration } from '@/features/offline/saved-regions/useSavedRegionHydration'
import { usePrivateWorkspaceRuntime } from '@/features/private-maps/usePrivateWorkspaceRuntime'
import { getDefaultContextMapScopeMode, resolveContextMapScope } from '@/lib/context/scope'
import {
	defaultContextFilterMode,
	getContextCoordinate,
	validateDatasetForContext,
} from '@/lib/context/validation'
import { useAvailableGeoFeatures } from '@/lib/hooks/useAvailableGeoFeatures'
import { useBeacons } from '@/lib/hooks/useBeacons'
import {
	useCatalogRoutePriority,
	useCatalogStackPriority,
} from '@/lib/hooks/useCatalogRoutePriority'
import { useGeoDatasets, useMapContexts } from '@/lib/hooks/useGeoDatasets'
import { useGroups } from '@/lib/hooks/useGroups'
import { useSightings } from '@/lib/hooks/useSightings'
import { useStories } from '@/lib/hooks/useStories'
import { encodeTimeMapNaddr, useTimeMaps } from '@/features/time-map/useTimeMapData'
import { eventStore } from '@/lib/nostr'
import type { Article } from '@/lib/nostr/article'
import { GeoDataset } from '@/lib/nostr/geo-event'
import { LIVE_BEACON_KIND } from '@/lib/nostr/kinds'
import type { LiveBeacon } from '@/lib/nostr/live-beacon'
import type { MapContext } from '@/lib/nostr/map-context'
import type { TemporalSighting } from '@/lib/nostr/temporal-sighting'
import type { TimeMap } from '@/lib/nostr/time-map'
import { projectPrivateWorkspaceDatasets } from '@/lib/private-workspace'
import { getPendingNativeDeepLink } from '@/platform/registry'
import { useBlobResolution, useDatasetManagement, useViewMode, type useRouting } from '../hooks'
import { navigateToRoute } from '../hooks/useRouting'
import {
	consumeInAppInspectRoute,
	inspectRouteKey,
	markInAppInspectRoute,
} from '../inspectRouteOrigin'
import { encodeBeaconNaddrPure, encodeSightingNaddrPure } from '../mapStackEntityKeys'
import { useEditorStore, type SidebarViewMode } from '../store'
import type { GeoSearchResult } from '../types'
import {
	buildDiscoveryContexts,
	buildDiscoveryDatasets,
	buildDiscoveryStories,
	buildLocalDraftDestinationOptions,
	decodeRouteNaddrPointer,
	deriveScopedGeoEvents,
	encodeStoryNaddrPure,
	getContextKeyPure,
	matchesRoutePointer,
	naddrTargetsSameEntity,
	resolveEffectiveMapScopes,
} from './catalogHelpers'

export type EarthlyRouting = ReturnType<typeof useRouting>

export interface UseEarthlyCatalogControllerOptions {
	mapRef: RefObject<maplibregl.Map | null>
	isMobile: boolean
	currentUserPubkey: string | null
	routing: EarthlyRouting
	ensureInfoPanelVisible: () => void
}

export function useEarthlyCatalogController({
	mapRef,
	isMobile,
	currentUserPubkey,
	routing,
	ensureInfoPanelVisible,
}: UseEarthlyCatalogControllerOptions) {
	const {
		route,
		navigateTo,
		clearFocus,
		contextNaddr,
		contextCoordinate,
		userPubkey,
		privateGroupId,
		fieldSessionId,
	} = routing

	const savedRegionHydration = useSavedRegionHydration()
	useEffect(() => {
		if (savedRegionHydration.state === 'ready' && savedRegionHydration.missing > 0) {
			toast.warning('Some saved Earthly content is incomplete', {
				id: 'saved-region-content-incomplete',
				description: `${savedRegionHydration.missing} signed ${savedRegionHydration.missing === 1 ? 'record is' : 'records are'} missing or damaged. The saved map remains available; replace the affected saved area while online to restore its content.`,
			})
		} else if (
			savedRegionHydration.state === 'ready' &&
			savedRegionHydration.deferredRegionIds.length > 0
		) {
			toast.info('Some saved Earthly content was left unloaded', {
				id: 'saved-region-content-deferred',
				description: `${savedRegionHydration.deferredRegionIds.length} saved ${savedRegionHydration.deferredRegionIds.length === 1 ? 'area exceeded' : 'areas exceeded'} the safe startup memory budget. Their map files remain available offline.`,
			})
		} else if (savedRegionHydration.state === 'failed') {
			toast.error('Saved Earthly content could not be restored', {
				id: 'saved-region-content-hydration-failed',
				description: savedRegionHydration.message,
			})
		}
	}, [savedRegionHydration])

	useCatalogRoutePriority(route.naddr, contextNaddr, userPubkey)

	const {
		account: privateWorkspaceAccount,
		runtime: privateWorkspaceRuntime,
		snapshot: privateWorkspaceSnapshot,
	} = usePrivateWorkspaceRuntime()

	const activeDraftPublishChannel = useEditorStore((state) => {
		const activeDraftId = state.activeGeoEditDraftId
		return activeDraftId ? (state.geoEditDrafts[activeDraftId]?.publishChannel ?? null) : null
	})
	const stance = useEditorStore((state) => state.stance)
	const mapStackEntries = useEditorStore((state) => state.mapStackEntries)
	const mapStackOrder = useEditorStore((state) => state.mapStackOrder)
	const setViewContextDatasets = useEditorStore((state) => state.setViewContextDatasets)
	const contextFilterMode = useEditorStore((state) => state.contextFilterMode)
	const contextMapScopeMode = useEditorStore((state) => state.contextMapScopeMode)
	const setContextMapScopeMode = useEditorStore((state) => state.setContextMapScopeMode)
	const setContextFilterMode = useEditorStore((state) => state.setContextFilterMode)
	const activeDataset = useEditorStore((state) => state.activeDataset)
	const featuresLength = useEditorStore((state) => state.features.length)
	const activeDatasetContextRefs = useEditorStore((state) => state.activeDatasetContextRefs)
	const setActiveDatasetContextRefs = useEditorStore((state) => state.setActiveDatasetContextRefs)
	const hydrateEditorSessionForPubkey = useEditorStore(
		(state) => state.hydrateEditorSessionForPubkey,
	)
	const hydrateCatalogPrefsForPubkey = useEditorStore((state) => state.hydrateCatalogPrefsForPubkey)

	const maplets = useMaplets()
	useEffect(() => {
		if (maplets.settingsRequest) navigateToRoute('/browse/maplets')
	}, [maplets.settingsRequest])
	useCatalogStackPriority(mapStackEntries, mapStackOrder)

	const [resolvedCollectionsVersion, setResolvedCollectionsVersion] = useState(0)

	// External catalog subscriptions
	const { events: geoEvents, eose: geoEventsSettled } = useGeoDatasets()
	const fieldSessions = useFieldSessions()

	const localDraftDestinationOptions = useMemo(
		() => buildLocalDraftDestinationOptions(privateWorkspaceSnapshot.workspaces, fieldSessions),
		[privateWorkspaceSnapshot.workspaces, fieldSessions],
	)

	const scopes = useMemo(
		() =>
			resolveEffectiveMapScopes({
				privateGroupId,
				fieldSessionId,
				activeDraftPublishChannel,
				stance,
			}),
		[privateGroupId, fieldSessionId, activeDraftPublishChannel, stance],
	)
	const {
		routePublishChannel,
		authoringPublishChannel,
		authoringPrivateGroupId,
		authoringFieldSessionId,
		privateWorkspaceScopeId,
		fieldSessionScopeId,
		datasetPublishMode,
	} = scopes

	const fieldSession = useMemo(
		() => fieldSessions.find((session) => session.id === fieldSessionScopeId),
		[fieldSessionScopeId, fieldSessions],
	)
	const authoringFieldSession = useMemo(
		() => fieldSessions.find((session) => session.id === authoringFieldSessionId),
		[authoringFieldSessionId, fieldSessions],
	)
	const authoringFieldSessionWritable = Boolean(
		authoringFieldSession &&
			(authoringFieldSession.role !== 'participant' || authoringFieldSession.allowPeerWrites),
	)
	const fieldTransport = useFieldSessionTransport(fieldSession)
	const fieldGeoEvents = useMemo(
		() =>
			fieldSessionScopeId
				? latestFieldSessionDatasetEvents(fieldTransport.events, fieldSessionScopeId).map((event) =>
						castEvent(event, GeoDataset, eventStore),
					)
				: [],
		[fieldSessionScopeId, fieldTransport.events],
	)

	const privateWorkspace = useMemo(
		() =>
			privateWorkspaceScopeId
				? privateWorkspaceSnapshot.workspaces.find(
						(workspace) => workspace.workspaceId === privateWorkspaceScopeId,
					)
				: undefined,
		[privateWorkspaceScopeId, privateWorkspaceSnapshot.workspaces],
	)
	const authoringPrivateWorkspace = useMemo(
		() =>
			authoringPrivateGroupId
				? privateWorkspaceSnapshot.workspaces.find(
						(workspace) => workspace.workspaceId === authoringPrivateGroupId,
					)
				: undefined,
		[authoringPrivateGroupId, privateWorkspaceSnapshot.workspaces],
	)
	const privateWorkspaceId = privateWorkspace?.workspaceId
	const privateGeoEvents = useMemo(
		() => (privateWorkspace ? projectPrivateWorkspaceDatasets(privateWorkspace) : []),
		[privateWorkspace],
	)
	const mapGeoEvents = useMemo(
		() => [...geoEvents, ...privateGeoEvents, ...fieldGeoEvents],
		[geoEvents, privateGeoEvents, fieldGeoEvents],
	)

	useEffect(() => {
		if (!privateWorkspaceRuntime || !privateWorkspaceScopeId || !privateWorkspaceId) return
		return privateWorkspaceRuntime.watchWorkspace(privateWorkspaceScopeId)
	}, [privateWorkspaceRuntime, privateWorkspaceScopeId, privateWorkspaceId])

	const { events: mapContextEvents, eose: mapContextsSettled } = useMapContexts()
	const { events: groups } = useGroups()
	const { events: stories, eose: storiesSettled } = useStories()
	const { events: timeMaps } = useTimeMaps()
	const { events: sightings } = useSightings()
	const sightingsRef = useRef<TemporalSighting[]>([])
	useEffect(() => {
		sightingsRef.current = sightings
	}, [sightings])

	const { events: beacons } = useBeacons()
	const beaconsRef = useRef<LiveBeacon[]>([])
	useEffect(() => {
		beaconsRef.current = beacons
	}, [beacons])

	// Targeted subscription for every context entry on the stack so foreign attachments arrive.
	const stackedContextCoordinates = useMemo(() => {
		const coords: string[] = []
		for (const id of mapStackOrder) {
			const entry = mapStackEntries[id]
			if (entry?.entityType === 'context') coords.push(entry.entityKey)
		}
		return coords
	}, [mapStackEntries, mapStackOrder])
	useGeoDatasets(
		stackedContextCoordinates.length > 0 ? [{ '#c': stackedContextCoordinates }] : null,
	)

	// Targeted {authors,#d} subscription for routed/link-only beacons.
	const routedBeaconAddress = useMemo(() => {
		if (route.focusType !== 'beacon' || !route.naddr) return null
		try {
			const decoded = nip19.decode(route.naddr)
			if (decoded.type !== 'naddr' || decoded.data.kind !== LIVE_BEACON_KIND) return null
			return { pubkey: decoded.data.pubkey, identifier: decoded.data.identifier }
		} catch {
			return null
		}
	}, [route.focusType, route.naddr])
	const { events: routedBeacons } = useBeacons(
		routedBeaconAddress
			? [{ authors: [routedBeaconAddress.pubkey], '#d': [routedBeaconAddress.identifier] }]
			: [],
	)

	const focusHandledRef = useRef<string | null>(null)
	const inAppDatasetInspectRouteRef = useRef<string | null>(null)
	const inAppEphemeralInspectRouteRef = useRef<string | null>(null)

	useEffect(() => {
		focusHandledRef.current = null
		inAppDatasetInspectRouteRef.current = null
		inAppEphemeralInspectRouteRef.current = null
		hydrateEditorSessionForPubkey(currentUserPubkey)
	}, [currentUserPubkey, hydrateEditorSessionForPubkey])

	useEffect(() => {
		hydrateCatalogPrefsForPubkey(currentUserPubkey)
	}, [currentUserPubkey, hydrateCatalogPrefsForPubkey])

	const datasetManagement = useDatasetManagement(mapRef, mapGeoEvents)
	const {
		getDatasetKey,
		getDatasetName,
		resolvedCollectionResolver,
		ensureResolvedFeatureCollection,
		isMountedRef,
	} = datasetManagement

	useBlobResolution({
		geoEvents,
		ensureResolvedFeatureCollection,
		isMountedRef,
		onResolved: useCallback(() => setResolvedCollectionsVersion((v) => v + 1), []),
	})

	// Discovery item selection
	const discoverySelectionOptions = useMemo(
		() => ({
			featuredPubkeys: config.discoveryFeaturedPubkeys,
			allowUnfeaturedFallback: !config.isProduction,
		}),
		[],
	)
	const recentDiscoveryDatasets = useMemo(
		() =>
			selectRecentDiscoveryItems(
				geoEvents.filter(isRenderableDiscoveryDataset),
				discoverySelectionOptions,
				3,
			),
		[geoEvents, discoverySelectionOptions],
	)
	const recentDiscoveryStories = useMemo(
		() => selectRecentDiscoveryItems(stories, discoverySelectionOptions, 3),
		[stories, discoverySelectionOptions],
	)
	const recentDiscoveryContexts = useMemo(
		() => selectRecentDiscoveryItems(mapContextEvents, discoverySelectionOptions, 3),
		[mapContextEvents, discoverySelectionOptions],
	)
	const latestDiscoveryDataset = useMemo(
		() => selectLatestEligibleDataset(geoEvents, discoverySelectionOptions),
		[geoEvents, discoverySelectionOptions],
	)
	const discoveryDatasets = useMemo(
		() => buildDiscoveryDatasets(recentDiscoveryDatasets, getDatasetName),
		[getDatasetName, recentDiscoveryDatasets],
	)
	const discoveryStories = useMemo(
		() => buildDiscoveryStories(recentDiscoveryStories),
		[recentDiscoveryStories],
	)
	const discoveryContexts = useMemo(
		() => buildDiscoveryContexts(recentDiscoveryContexts),
		[recentDiscoveryContexts],
	)
	const discoveryLoading = !geoEventsSettled || !storiesSettled || !mapContextsSettled

	// Inspect / focus navigation callbacks
	const navigateToEntityFocus = useCallback(
		(
			focusType: 'geoevent' | 'mapcontext' | 'story',
			naddr: string,
			sidebarView?: SidebarViewMode,
			edit = false,
		) => {
			if ((privateWorkspaceScopeId || fieldSessionScopeId) && focusType === 'geoevent') return
			if (
				!edit &&
				!route.edit &&
				route.focusType === focusType &&
				route.naddr &&
				naddrTargetsSameEntity(route.naddr, naddr)
			) {
				return
			}
			if (focusType === 'geoevent') {
				const nextRouteKey = `${focusType}:${naddr}`
				const currentRouteKey =
					route.focusType !== 'none' && route.naddr ? `${route.focusType}:${route.naddr}` : null
				inAppDatasetInspectRouteRef.current = currentRouteKey === nextRouteKey ? null : nextRouteKey
			}
			navigateTo(focusType, naddr, sidebarView, edit)
		},
		[
			privateWorkspaceScopeId,
			fieldSessionScopeId,
			navigateTo,
			route.edit,
			route.focusType,
			route.naddr,
		],
	)

	const navigateToEphemeralInspectFocus = useCallback(
		(focusType: 'sighting' | 'beacon', naddr: string, sidebarView?: SidebarViewMode) => {
			const nextRouteKey = inspectRouteKey(focusType, naddr)
			const currentRouteKey =
				route.focusType === 'sighting' || route.focusType === 'beacon'
					? route.naddr
						? inspectRouteKey(route.focusType, route.naddr)
						: null
					: null
			markInAppInspectRoute(inAppEphemeralInspectRouteRef, currentRouteKey, nextRouteKey)
			navigateTo(focusType, naddr, sidebarView)
		},
		[navigateTo, route.focusType, route.naddr],
	)

	const viewModeController = useViewMode({
		geoEvents: mapGeoEvents,
		onEnsureInfoPanelVisible: ensureInfoPanelVisible,
		onNavigateToFocus: navigateToEntityFocus,
		onClearRouteFocus: clearFocus,
	})

	const [_filteredDatasetKeys, setFilteredDatasetKeys] = useState<Set<string> | null>(null)
	const handleFilteredDatasetKeysChange = useCallback((keys: Set<string> | null) => {
		setFilteredDatasetKeys(keys ? new Set(keys) : null)
	}, [])
	useEffect(() => {
		if (isMobile) {
			setFilteredDatasetKeys(null)
		}
	}, [isMobile])

	// Context scope filtering & validation
	const activeContextScope = useMemo(() => {
		if (!contextCoordinate) return null
		return (
			mapContextEvents.find((context) => getContextCoordinate(context) === contextCoordinate) ??
			null
		)
	}, [contextCoordinate, mapContextEvents])

	const routedLensAtlas = useMemo(
		() =>
			contextCoordinate
				? (groups.find((group) => group.groupCoordinate === contextCoordinate) ?? null)
				: null,
		[contextCoordinate, groups],
	)

	const mapFilterContext = activeContextScope
	const mapFilterContextCoordinate = useMemo(() => {
		if (activeContextScope && contextCoordinate) return contextCoordinate
		if (!mapFilterContext) return null
		return getContextCoordinate(mapFilterContext)
	}, [activeContextScope, contextCoordinate, mapFilterContext])

	const resolvedActiveContextScope = useMemo(
		() =>
			resolveContextMapScope(mapFilterContext, geoEvents, mapContextEvents, contextMapScopeMode),
		[mapFilterContext, geoEvents, mapContextEvents, contextMapScopeMode],
	)
	const activeContextDatasets = useMemo(
		() => resolvedActiveContextScope.datasets.map((entry) => entry.dataset),
		[resolvedActiveContextScope],
	)
	const validationModeForActiveContext = contextFilterMode === 'off' ? 'warn' : contextFilterMode

	const activeContextValidationByDatasetKey = useMemo(() => {
		const map = new Map<string, ReturnType<typeof validateDatasetForContext>>()
		if (!mapFilterContext || !mapFilterContextCoordinate) return map
		if (mapFilterContext.context.contextUse === 'taxonomy') return map

		activeContextDatasets.forEach((event) => {
			const collection = resolvedCollectionResolver(event) ?? event.featureCollection
			map.set(
				getDatasetKey(event),
				validateDatasetForContext(
					event,
					mapFilterContext,
					collection,
					validationModeForActiveContext,
				),
			)
		})

		return map
	}, [
		mapFilterContext,
		mapFilterContextCoordinate,
		activeContextDatasets,
		resolvedCollectionResolver,
		getDatasetKey,
		validationModeForActiveContext,
	])

	const scopedGeoEvents = useMemo(
		() =>
			deriveScopedGeoEvents({
				mapFilterContext,
				mapFilterContextCoordinate,
				mapGeoEvents,
				activeContextDatasets,
				activeContextValidationByDatasetKey,
				contextFilterMode,
				getDatasetKey,
			}),
		[
			mapFilterContext,
			mapFilterContextCoordinate,
			activeContextDatasets,
			activeContextValidationByDatasetKey,
			getDatasetKey,
			contextFilterMode,
			mapGeoEvents,
		],
	)

	const lastContextCoordinateRef = useRef<string | null>(null)
	useEffect(() => {
		if (!mapFilterContext) {
			lastContextCoordinateRef.current = null
			setViewContextDatasets([])
			return
		}

		const coordinate = getContextCoordinate(mapFilterContext)
		setViewContextDatasets(activeContextDatasets)

		if (coordinate && lastContextCoordinateRef.current !== coordinate) {
			lastContextCoordinateRef.current = coordinate
			setContextFilterMode(defaultContextFilterMode(mapFilterContext))
			setContextMapScopeMode(getDefaultContextMapScopeMode(mapFilterContext))
		}
	}, [
		mapFilterContext,
		activeContextDatasets,
		setViewContextDatasets,
		setContextFilterMode,
		setContextMapScopeMode,
	])

	// Auto-attach scope context for fresh geometry creation only.
	useEffect(() => {
		if (activeDataset) return
		if (featuresLength > 0) return

		const canAutoAttachToContext = mapFilterContext?.context.allowForeignAttachments ?? false

		if (mapFilterContextCoordinate && canAutoAttachToContext) {
			if (
				activeDatasetContextRefs.length === 1 &&
				activeDatasetContextRefs[0] === mapFilterContextCoordinate
			) {
				return
			}
			setActiveDatasetContextRefs([mapFilterContextCoordinate])
			return
		}

		if (activeDatasetContextRefs.length > 0) {
			setActiveDatasetContextRefs([])
		}
	}, [
		activeDataset,
		featuresLength,
		mapFilterContextCoordinate,
		mapFilterContext?.context.allowForeignAttachments,
		activeDatasetContextRefs,
		setActiveDatasetContextRefs,
	])

	// Available features for $ mentions in comments
	const { viewingDataset } = viewModeController
	const geoEventsForMentions = useMemo(() => {
		if (!viewingDataset) return mapGeoEvents
		if (mapGeoEvents.some((ev) => ev.id === viewingDataset.id)) return mapGeoEvents
		return [...mapGeoEvents, viewingDataset]
	}, [mapGeoEvents, viewingDataset])

	const availableFeatures = useAvailableGeoFeatures(
		geoEventsForMentions,
		resolvedCollectionResolver,
		mapContextEvents,
	)

	const encodeStoryNaddr = useCallback(
		(story: Article): string | null => encodeStoryNaddrPure(story),
		[],
	)
	const encodeSightingNaddr = useCallback(
		(sighting: TemporalSighting): string | null => encodeSightingNaddrPure(sighting),
		[],
	)
	const encodeBeaconNaddr = useCallback(
		(beacon: LiveBeacon): string | null => encodeBeaconNaddrPure(beacon),
		[],
	)
	const getContextKey = useCallback((context: MapContext): string => getContextKeyPure(context), [])

	return {
		savedRegionHydration,
		privateWorkspaceAccount,
		privateWorkspaceRuntime,
		privateWorkspaceSnapshot,
		privateWorkspace,
		authoringPrivateWorkspace,
		privateGeoEvents,
		fieldSessions,
		fieldSession,
		authoringFieldSession,
		authoringFieldSessionWritable,
		fieldTransport,
		fieldGeoEvents,
		geoEvents,
		geoEventsSettled,
		mapGeoEvents,
		scopedGeoEvents,
		mapContextEvents,
		mapContextsSettled,
		groups,
		stories,
		storiesSettled,
		timeMaps,
		sightings,
		sightingsRef,
		beacons,
		beaconsRef,
		routedBeacons,
		activeContextScope,
		routedLensAtlas,
		localDraftDestinationOptions,
		routePublishChannel,
		authoringPublishChannel,
		authoringPrivateGroupId,
		authoringFieldSessionId,
		privateWorkspaceScopeId,
		fieldSessionScopeId,
		datasetPublishMode,
		resolvedCollectionsVersion,
		datasetManagement,
		recentDiscoveryDatasets,
		recentDiscoveryStories,
		recentDiscoveryContexts,
		latestDiscoveryDataset,
		discoveryDatasets,
		discoveryStories,
		discoveryContexts,
		discoveryLoading,
		focusHandledRef,
		inAppDatasetInspectRouteRef,
		inAppEphemeralInspectRouteRef,
		navigateToEntityFocus,
		navigateToEphemeralInspectFocus,
		viewModeController,
		handleFilteredDatasetKeysChange,
		availableFeatures,
		encodeStoryNaddr,
		encodeSightingNaddr,
		encodeBeaconNaddr,
		getContextKey,
		maplets,
	}
}

export type EarthlyCatalogController = ReturnType<typeof useEarthlyCatalogController>

export interface UseEarthlyCatalogRouteSyncOptions {
	mounted: boolean
	currentUserPubkey: string | null
	routing: EarthlyRouting
	catalog: EarthlyCatalogController
	routedPresentationStory: Article | null
	stackUrlHydrated: boolean
	contextEditorMode: 'none' | 'create' | 'edit'
	editingContext: MapContext | null
	storyEditorMode: 'none' | 'create' | 'edit'
	editingStory: Article | null
	ensureInfoPanelVisible: () => void
	expandDesktopMargin: () => void
	addDatasetToMapStack: (event: GeoDataset, source?: 'manual' | 'route' | 'browse-default') => void
	addSightingToMapStack: (
		sighting: TemporalSighting,
		source?: 'manual' | 'route' | 'browse-default',
	) => void
	addBeaconToMapStack: (
		beacon: LiveBeacon,
		source?: 'manual' | 'route' | 'browse-default' | 'own',
	) => void
	loadDatasetForCurrentChannel: (event: GeoDataset) => Promise<boolean>
	handleInspectDatasetWithModeSwitch: (event: GeoDataset) => void
	handleInspectContext: (context: MapContext) => void
	handleEditContext: (context: MapContext) => void
	handleInspectStory: (story: Article, options?: { preserveRoute?: boolean }) => void
	handleEditStory: (story: Article) => void
	handleInspectSighting: (sighting: TemporalSighting, commentId?: string) => void
	handleInspectBeacon: (beacon: LiveBeacon, commentId?: string) => void
	handleMentionZoomTo: (address: string, featureId?: string) => void
	zoomToSearchResult: (result: GeoSearchResult) => void
}

/**
 * Coordinates landing-dataset seeding, deep-link route focus dispatch, and global
 * entity search selection across catalog, authoring, presentation, and shell layers.
 */
export function useEarthlyCatalogRouteSync({
	mounted,
	currentUserPubkey,
	routing,
	catalog,
	routedPresentationStory,
	stackUrlHydrated,
	contextEditorMode,
	editingContext,
	storyEditorMode,
	editingStory,
	ensureInfoPanelVisible,
	expandDesktopMargin,
	addDatasetToMapStack,
	addSightingToMapStack,
	addBeaconToMapStack,
	loadDatasetForCurrentChannel,
	handleInspectDatasetWithModeSwitch,
	handleInspectContext,
	handleEditContext,
	handleInspectStory,
	handleEditStory,
	handleInspectSighting,
	handleInspectBeacon,
	handleMentionZoomTo,
	zoomToSearchResult,
}: UseEarthlyCatalogRouteSyncOptions) {
	const { route, encodeGeoEventNaddr, encodeContextNaddr } = routing
	const {
		geoEvents,
		geoEventsSettled,
		mapContextEvents,
		stories,
		sightings,
		beacons,
		routedBeacons,
		latestDiscoveryDataset,
		focusHandledRef,
		inAppDatasetInspectRouteRef,
		inAppEphemeralInspectRouteRef,
		encodeSightingNaddr,
		encodeBeaconNaddr,
		datasetManagement: { zoomToDataset },
		viewModeController: { handleInspectDataset },
	} = catalog

	const landingDatasetSeededRef = useRef(false)
	const landingDatasetFitPendingRef = useRef<GeoDataset | null>(null)

	// A plain, unscoped `/` starts with the newest eligible featured map.
	useEffect(() => {
		if (landingDatasetSeededRef.current || !latestDiscoveryDataset || getPendingNativeDeepLink())
			return
		const state = useEditorStore.getState()
		const shouldSeed = shouldSeedLandingDataset({
			pathname: window.location.pathname,
			search: window.location.search,
			hash: window.location.hash,
			route,
			stance: state.stance,
			stackUrlHydrated,
			catalogSettled: geoEventsSettled,
			activeDraftId: state.activeGeoEditDraftId,
			activeWorkspaceId: state.activeWorkspaceId,
			hasEditorFeatures: state.features.length > 0,
			hasDraftStackEntry: state.mapStackOrder.some(
				(id) => state.mapStackEntries[id]?.entityType === 'draft',
			),
			mapStackSize: state.mapStackOrder.length,
		})
		if (!shouldSeed) return
		addDatasetToMapStack(latestDiscoveryDataset, 'browse-default')
		landingDatasetSeededRef.current = true
		landingDatasetFitPendingRef.current = latestDiscoveryDataset
	}, [addDatasetToMapStack, geoEventsSettled, latestDiscoveryDataset, route, stackUrlHydrated])

	useEffect(() => {
		if (!mounted || !landingDatasetFitPendingRef.current) return
		zoomToDataset(landingDatasetFitPendingRef.current)
		landingDatasetFitPendingRef.current = null
	}, [mounted, zoomToDataset])

	// Handle initial route on page load (direct URL navigation)
	useEffect(() => {
		const routeKey =
			route.focusType !== 'none' && route.naddr ? `${route.focusType}:${route.naddr}` : null
		if (!routeKey) {
			focusHandledRef.current = null
			inAppDatasetInspectRouteRef.current = null
			inAppEphemeralInspectRouteRef.current = null
			return
		}
		if (
			inAppEphemeralInspectRouteRef.current &&
			inAppEphemeralInspectRouteRef.current !== routeKey
		) {
			inAppEphemeralInspectRouteRef.current = null
		}

		if (route.focusType === 'none' || !route.naddr) return
		if (
			geoEvents.length === 0 &&
			mapContextEvents.length === 0 &&
			stories.length === 0 &&
			sightings.length === 0 &&
			beacons.length === 0 &&
			routedBeacons.length === 0
		)
			return

		const routePointer = decodeRouteNaddrPointer(route.naddr)

		if (route.focusType === 'geoevent') {
			const dataset = geoEvents.find(
				(event) =>
					matchesRoutePointer(routePointer, {
						kind: event.kind,
						pubkey: event.pubkey,
						identifier: event.datasetId ?? event.dTag,
					}) || encodeGeoEventNaddr(event) === route.naddr,
			)
			if (dataset) {
				const handledKey = `${routeKey}:${route.edit ? 'edit' : 'view'}:${dataset.id}`
				if (focusHandledRef.current === handledKey) return
				if (route.edit) {
					focusHandledRef.current = handledKey
					void loadDatasetForCurrentChannel(dataset).then(
						(loaded) => {
							if (focusHandledRef.current !== handledKey) return
							if (!loaded) focusHandledRef.current = null
							else {
								useEditorStore.getState().selectMobileEntitySurface('dataset')
								ensureInfoPanelVisible()
							}
						},
						() => {
							if (focusHandledRef.current === handledKey) focusHandledRef.current = null
						},
					)
					return
				}
				if (inAppDatasetInspectRouteRef.current === routeKey) {
					inAppDatasetInspectRouteRef.current = null
					focusHandledRef.current = handledKey
					return
				}
				addDatasetToMapStack(dataset, 'route')
				handleInspectDataset(dataset)
				zoomToDataset(dataset)
				focusHandledRef.current = handledKey
			}
		} else if (route.focusType === 'mapcontext') {
			const context = mapContextEvents.find(
				(ctx) =>
					matchesRoutePointer(routePointer, {
						kind: ctx.kind,
						pubkey: ctx.pubkey,
						identifier: ctx.contextId ?? ctx.dTag,
					}) || encodeContextNaddr(ctx) === route.naddr,
			)
			if (context) {
				const handledKey = `${routeKey}:${route.edit ? 'edit' : 'view'}:${context.id}`
				if (focusHandledRef.current === handledKey) return
				if (route.edit && currentUserPubkey === context.pubkey) {
					if (
						contextEditorMode === 'edit' &&
						editingContext?.pubkey === context.pubkey &&
						(editingContext.contextId ?? editingContext.dTag) ===
							(context.contextId ?? context.dTag)
					)
						ensureInfoPanelVisible()
					else handleEditContext(context)
				} else handleInspectContext(context)
				focusHandledRef.current = handledKey
			}
		} else if (route.focusType === 'story') {
			const story = routedPresentationStory
			if (story) {
				const handledKey = `${routeKey}:${route.edit ? 'edit' : 'view'}:${story.id}`
				if (focusHandledRef.current === handledKey) return
				if (route.edit) {
					if (
						storyEditorMode === 'edit' &&
						editingStory?.pubkey === story.pubkey &&
						editingStory.dTag === story.dTag
					)
						ensureInfoPanelVisible()
					else handleEditStory(story)
				} else handleInspectStory(story, { preserveRoute: route.edit })
				focusHandledRef.current = handledKey
			}
		} else if (route.focusType === 'sighting') {
			const sighting = sightings.find(
				(s) =>
					matchesRoutePointer(routePointer, {
						kind: s.kind,
						pubkey: s.pubkey,
						identifier: s.dTag,
					}) || encodeSightingNaddr(s) === route.naddr,
			)
			if (sighting) {
				const handledKey = `${routeKey}:${sighting.id}`
				if (focusHandledRef.current === handledKey) return
				if (consumeInAppInspectRoute(inAppEphemeralInspectRouteRef, routeKey)) {
					focusHandledRef.current = handledKey
					return
				}
				addSightingToMapStack(sighting, 'route')
				handleInspectSighting(sighting, route.commentId)
				focusHandledRef.current = handledKey
			}
		} else if (route.focusType === 'beacon') {
			const matchesBeacon = (b: (typeof beacons)[number]) =>
				matchesRoutePointer(routePointer, { kind: b.kind, pubkey: b.pubkey, identifier: b.dTag }) ||
				encodeBeaconNaddr(b) === route.naddr
			const beacon = beacons.find(matchesBeacon) ?? routedBeacons.find(matchesBeacon)
			if (beacon) {
				const handledKey = `${routeKey}:${beacon.id}`
				if (focusHandledRef.current === handledKey) return
				if (consumeInAppInspectRoute(inAppEphemeralInspectRouteRef, routeKey)) {
					focusHandledRef.current = handledKey
					return
				}
				addBeaconToMapStack(beacon, 'route')
				handleInspectBeacon(beacon, route.commentId)
				focusHandledRef.current = handledKey
			}
		}
	}, [
		route.focusType,
		route.naddr,
		route.commentId,
		route.edit,
		currentUserPubkey,
		contextEditorMode,
		editingContext,
		storyEditorMode,
		editingStory,
		geoEvents,
		mapContextEvents,
		stories,
		routedPresentationStory,
		sightings,
		beacons,
		routedBeacons,
		encodeGeoEventNaddr,
		encodeContextNaddr,
		encodeSightingNaddr,
		encodeBeaconNaddr,
		addDatasetToMapStack,
		addSightingToMapStack,
		addBeaconToMapStack,
		handleInspectDataset,
		loadDatasetForCurrentChannel,
		ensureInfoPanelVisible,
		handleInspectContext,
		handleEditContext,
		handleInspectStory,
		handleEditStory,
		handleInspectSighting,
		handleInspectBeacon,
		zoomToDataset,
		focusHandledRef,
		inAppDatasetInspectRouteRef,
		inAppEphemeralInspectRouteRef,
	])

	const handleGlobalEntitySearchSelect = useCallback(
		(result: EntitySearchResult) => {
			if (result.type !== 'place' && result.type !== 'timemap') expandDesktopMargin()
			switch (result.type) {
				case 'dataset': {
					const dataset = result.entity as GeoDataset
					addDatasetToMapStack(dataset, 'manual')
					handleInspectDatasetWithModeSwitch(dataset)
					zoomToDataset(dataset)
					break
				}
				case 'timemap': {
					const timeMap = result.entity as TimeMap
					if (timeMap.pubkey && timeMap.dTag) {
						navigateToRoute(`/timemap/${encodeTimeMapNaddr(timeMap.pubkey, timeMap.dTag)}`)
					}
					break
				}
				case 'context':
					handleInspectContext(result.entity as MapContext)
					break
				case 'story':
					handleInspectStory(result.entity as Article)
					break
				case 'sighting':
					handleInspectSighting(result.entity as TemporalSighting)
					break
				case 'beacon':
					handleInspectBeacon(result.entity as LiveBeacon)
					break
				case 'feature': {
					const feature = result.entity as import('@/components/editor').GeoFeatureItem
					handleMentionZoomTo(feature.address, feature.featureId)
					break
				}
				case 'person':
					if (result.pubkey) navigateToRoute(`/person/${nip19.npubEncode(result.pubkey)}`)
					break
				case 'place': {
					const place = result.entity as PlaceSearchEntity
					zoomToSearchResult({
						...place,
						boundingbox:
							place.boundingbox?.length === 4
								? (place.boundingbox as [number, number, number, number])
								: null,
					})
					break
				}
			}
		},
		[
			addDatasetToMapStack,
			expandDesktopMargin,
			handleInspectBeacon,
			handleInspectContext,
			handleInspectDatasetWithModeSwitch,
			handleInspectSighting,
			handleInspectStory,
			handleMentionZoomTo,
			zoomToSearchResult,
			zoomToDataset,
		],
	)

	return {
		handleGlobalEntitySearchSelect,
	}
}
