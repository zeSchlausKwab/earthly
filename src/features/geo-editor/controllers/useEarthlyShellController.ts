import {
	BookOpen,
	CircleHelp,
	Database,
	FilePenLine,
	Globe,
	Inbox,
	MessageSquare,
	Radio,
	UserRound,
} from 'lucide-react'
import type * as maplibregl from 'maplibre-gl'
import { createElement, useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { EARTHLY_ZAPSTORE_URL } from '@/config/app-downloads'
import type { DiscoveryItemKind } from '@/features/discovery/DiscoverDialog'
import {
	getDiscoverWelcomeStorage,
	markDiscoverWelcomeSeen,
} from '@/features/discovery/welcomeState'
import { buildSavedViewAtlasSeed } from '@/features/groups/creationSeed'
import { normalizePairingInvitation } from '@/features/offline/pairingQr'
import { useTourStore } from '@/features/tour/store'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { getMapBackground, useSatelliteSettings } from '@/lib/satellite'
import { useTheme } from '@/lib/theme'
import { navigateToEarthlyAppLinkInPlace } from '@/platform/nativeAppLink'
import { earthlyPublicUrl } from '@/platform/publicUrl'
import {
	consumePendingNativeDeepLink,
	getPendingNativeDeepLink,
	NATIVE_DEEP_LINK_EVENT,
	type NativeDeepLinkDetail,
} from '@/platform/registry'
import { executeEditorCommand } from '../commands'
import { canUploadToPublicBlossom } from '../components/authoringDestination'
import type { BrowseMapToolId } from '../components/BrowseMapToolsHost'
import type { MobilePanelProps } from '../components/MobilePanel'
import { mobilePanelHeightPx } from '../components/mobileSheetPresentation'
import type { ActivityTickerItem, TopBarAction } from '../components/margin-shell'
import type { EditorEvent, EditorFeature } from '../core'
import { useDesktopThread } from '../hooks/useDesktopThread'
import { navigateToRoute, type RouteState } from '../hooks/useRouting'
import { getRetainedDatasetSurfaceTarget, useEditorStore } from '../store'
import { discoveryDate } from './catalogHelpers'
import {
	computeMobileMapEditing,
	readDesktopMarginCollapsed,
	resolveRouteThreadDescriptor,
	writeDesktopMarginCollapsed,
} from './shellHelpers'
import type { EarthlyAuthoringController } from './useEarthlyAuthoringController'
import type { EarthlyCatalogController, EarthlyRouting } from './useEarthlyCatalogController'
import type { EarthlyPresentationController } from './useEarthlyPresentationController'

export interface UseEarthlyShellLayoutOptions {
	mapRef: RefObject<maplibregl.Map | null>
	mounted: boolean
	isMobile: boolean
	routeTab: RouteState['tab']
}

/**
 * Early-mounted shell layout state (collapsible left margin + MapLibre resize
 * sync + info-panel reveal) consumed by both lower controllers and the shell.
 */
export function useEarthlyShellLayout({
	mapRef,
	mounted,
	isMobile,
	routeTab,
}: UseEarthlyShellLayoutOptions) {
	const [desktopMarginCollapsed, setDesktopMarginCollapsed] = useState<boolean>(() =>
		readDesktopMarginCollapsed(),
	)
	const setMarginCollapsed = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
		setDesktopMarginCollapsed((prev) => {
			const resolved = typeof next === 'function' ? next(prev) : next
			writeDesktopMarginCollapsed(resolved)
			return resolved
		})
	}, [])
	const expandDesktopMargin = useCallback(() => {
		setMarginCollapsed(false)
	}, [setMarginCollapsed])

	useEffect(() => {
		void desktopMarginCollapsed
		if (!mounted || isMobile) return
		const frame = window.requestAnimationFrame(() => {
			mapRef.current?.resize()
		})
		return () => window.cancelAnimationFrame(frame)
	}, [desktopMarginCollapsed, isMobile, mapRef, mounted])

	const openMobilePanel = useEditorStore((state) => state.openMobilePanel)
	const setShowInfoPanel = useEditorStore((state) => state.setShowInfoPanel)
	const ensureInfoPanelVisible = useCallback(() => {
		if (isMobile) {
			openMobilePanel(routeTab === 'thread' ? 'chat' : 'edit')
		} else {
			setShowInfoPanel(true)
		}
	}, [isMobile, openMobilePanel, routeTab, setShowInfoPanel])

	return {
		desktopMarginCollapsed,
		setMarginCollapsed,
		expandDesktopMargin,
		ensureInfoPanelVisible,
	}
}

export type EarthlyShellLayout = ReturnType<typeof useEarthlyShellLayout>

export interface UseEarthlyShellControllerOptions {
	mapRef: RefObject<maplibregl.Map | null>
	mapContainerRef: RefObject<HTMLDivElement | null>
	mounted: boolean
	isMobile: boolean
	currentUserPubkey: string | null
	routing: EarthlyRouting
	shellLayout: EarthlyShellLayout
	catalog: EarthlyCatalogController
	authoring: EarthlyAuthoringController
	presentation: EarthlyPresentationController
	handleZoomToBounds: (bounds: [number, number, number, number]) => void
	handleZoomToFeature: (feature: EditorFeature) => void
}

export function useEarthlyShellController({
	mapRef,
	mapContainerRef,
	mounted,
	isMobile,
	currentUserPubkey,
	routing,
	shellLayout,
	catalog,
	authoring,
	presentation,
	handleZoomToBounds,
	handleZoomToFeature,
}: UseEarthlyShellControllerOptions) {
	const {
		route,
		navigateToView,
		navigateToTab,
		navigateToUnscopedView,
		navigateHome,
		contextNaddr,
	} = routing
	const { desktopMarginCollapsed, setMarginCollapsed, expandDesktopMargin } = shellLayout
	const {
		recentDiscoveryDatasets,
		recentDiscoveryStories,
		recentDiscoveryContexts,
		datasetManagement: { getDatasetKey, getDatasetName, zoomToDataset },
		viewModeController: { viewingDataset },
	} = catalog
	const {
		editor,
		deletingKey,
		retainedDraftCount,
		draftThreadWorkspaceId,
		loadDatasetForCurrentChannel,
		handleDatasetSelect,
		handleDeleteStory,
		handleDeleteSighting,
		contextEditor: {
			handleInspectContext,
			handleCreateContext,
			handleInspectDatasetWithModeSwitch,
		},
		storyEditor: { handleInspectStory, handleCreateStory, handleEditStory },
		retainedStoryDraftKey,
		sightingEditor: {
			viewSighting,
			lastInspectedSightingKey,
			handleInspectSighting,
			handleCreateSighting,
			handleEditSighting,
		},
		beaconController: {
			viewBeacon,
			lastInspectedBeaconKey,
			handleShareLocation,
			handleStopBeacon,
			handleAdjustBeacon,
			handleInspectBeacon,
		},
		ownLiveBeacon,
	} = authoring
	const {
		addDatasetToMapStack,
		addPrivateDatasetToMapStack,
		addFieldDatasetToMapStack,
		addSightingToMapStack,
		addBeaconToMapStack,
		removePrivateDatasetFromMapStack,
		removeFieldDatasetFromMapStack,
		captureMapPresentation,
		handleZoomToSighting,
		handleZoomToBeacon,
		inspector: { disableInspector },
	} = presentation

	// Store reads
	const collectionMeta = useEditorStore((state) => state.collectionMeta)
	const stance = useEditorStore((state) => state.stance)
	const currentMode = useEditorStore((state) => state.mode)
	const viewStory = useEditorStore((state) => state.viewStory)
	const viewContext = useEditorStore((state) => state.viewContext)
	const addMapStackEntry = useEditorStore((state) => state.addMapStackEntry)
	const setSettingsTab = useEditorStore((state) => state.setSettingsTab)
	const setShowDatasetsPanel = useEditorStore((state) => state.setShowDatasetsPanel)
	const setShowInfoPanel = useEditorStore((state) => state.setShowInfoPanel)
	const setShowTips = useEditorStore((state) => state.setShowTips)
	const setMapSource = useEditorStore((state) => state.setMapSource)
	const mobilePanelOpen = useEditorStore((state) => state.mobilePanelOpen)
	const mobilePanelSnap = useEditorStore((state) => state.mobilePanelSnap)
	const mobileEntitySurface = useEditorStore((state) => state.mobileEntitySurface)
	const openMobilePanel = useEditorStore((state) => state.openMobilePanel)
	const setMobilePanelOpen = useEditorStore((state) => state.setMobilePanelOpen)
	const setMobilePanelSnap = useEditorStore((state) => state.setMobilePanelSnap)
	const mobileSidebarOpen = useEditorStore((state) => state.mobileSidebarOpen)
	const selectMobileSidebarDestination = useEditorStore(
		(state) => state.selectMobileSidebarDestination,
	)
	const closeMobileSidebar = useEditorStore((state) => state.closeMobileSidebar)
	const mobileSearchOpen = useEditorStore((state) => state.mobileSearchOpen)
	const setMobileSearchOpen = useEditorStore((state) => state.setMobileSearchOpen)
	const inspectorActive = useEditorStore((state) => state.inspectorActive)
	const setInspectorActive = useEditorStore((state) => state.setInspectorActive)
	const showMapSettings = useEditorStore((state) => state.showMapSettings)
	const setShowMapSettings = useEditorStore((state) => state.setShowMapSettings)

	// Local shell state
	const [discoverOpen, setDiscoverOpen] = useState(false)
	const [inboxUnreadCount, setInboxUnreadCount] = useState(0)
	const [, setShowToolbar] = useState(true)
	const startTour = useTourStore((state) => state.startTour)

	// Browse vs Author display & tools state
	const [theme, setTheme] = useTheme()
	const [satelliteSettings] = useSatelliteSettings()
	const mapBackgroundMode = getMapBackground(satelliteSettings)
	const [browseMapTool, setBrowseMapTool] = useState<BrowseMapToolId>(null)

	const toggleBrowseInspector = useCallback(() => {
		if (inspectorActive) {
			setInspectorActive(false)
			disableInspector()
			return
		}
		setInspectorActive(true)
		if (currentMode !== 'select') executeEditorCommand('set_mode', { mode: 'select' })
	}, [currentMode, disableInspector, inspectorActive, setInspectorActive])

	const toolbarMapStackOpen = route.sidebarView === 'map-stack'
	const toggleToolbarMapStack = useCallback(() => {
		navigateToView(toolbarMapStackOpen ? 'datasets' : 'map-stack')
	}, [navigateToView, toolbarMapStackOpen])

	// Platform chrome init, pmtiles URL param, mobile scroll lock, native deep link
	useEffect(() => {
		if (isMobile) {
			setShowToolbar(false)
			setShowTips(false)
		} else {
			setShowDatasetsPanel(true)
			setShowInfoPanel(true)
			setShowToolbar(true)
			setShowTips(true)
		}
	}, [isMobile, setShowTips, setShowDatasetsPanel, setShowInfoPanel])

	useEffect(() => {
		const url = new URL(window.location.href)
		const pmtilesUrl = url.searchParams.get('pmtiles')
		if (pmtilesUrl) {
			setMapSource({
				type: 'pmtiles',
				location: 'remote',
				url: pmtilesUrl,
			})
		}
	}, [setMapSource])

	useEffect(() => {
		if (!isMobile) return
		const root = document.documentElement
		const body = document.body
		const previous = {
			rootOverflow: root.style.overflow,
			rootOverscroll: root.style.overscrollBehavior,
			bodyOverflow: body.style.overflow,
			bodyOverscroll: body.style.overscrollBehavior,
		}

		root.style.overflow = 'hidden'
		root.style.overscrollBehavior = 'none'
		body.style.overflow = 'hidden'
		body.style.overscrollBehavior = 'none'

		return () => {
			root.style.overflow = previous.rootOverflow
			root.style.overscrollBehavior = previous.rootOverscroll
			body.style.overflow = previous.bodyOverflow
			body.style.overscrollBehavior = previous.bodyOverscroll
		}
	}, [isMobile])

	useEffect(() => {
		const openNativeUrl = (url: string) => {
			if (normalizePairingInvitation(url)) {
				setSettingsTab('offline')
				navigateToView('settings')
				if (isMobile) selectMobileSidebarDestination('settings')
				return
			}
			if (navigateToEarthlyAppLinkInPlace(url)) {
				consumePendingNativeDeepLink(url)
				return
			}
			consumePendingNativeDeepLink(url)
		}
		const pending = getPendingNativeDeepLink()
		if (pending) openNativeUrl(pending)
		const onNativeLink = (event: Event) => {
			openNativeUrl((event as CustomEvent<NativeDeepLinkDetail>).detail.url)
		}
		window.addEventListener(NATIVE_DEEP_LINK_EVENT, onNativeLink)
		return () => window.removeEventListener(NATIVE_DEEP_LINK_EVENT, onNativeLink)
	}, [isMobile, navigateToView, selectMobileSidebarDestination, setSettingsTab])

	// Mobile user-selection sheet snap & MapLibre bottom padding sync
	useEffect(() => {
		if (!isMobile || !editor) return
		const handleUserSelection = (event: EditorEvent) => {
			if (event.origin !== 'user') return
			const state = useEditorStore.getState()
			if ((event.features?.length ?? 0) > 0) {
				if (!getRetainedDatasetSurfaceTarget(state)) return
				state.selectMobileEntitySurface('dataset')
				state.openMobilePanel('edit')
				state.setMobilePanelSnap('half')
				return
			}
			if (
				state.mobilePanelOpen &&
				state.mobilePanelTab === 'edit' &&
				state.mobileEntitySurface === 'dataset'
			) {
				state.setMobilePanelSnap('peek')
			}
		}
		editor.on('selection.change', handleUserSelection)
		return () => editor.off('selection.change', handleUserSelection)
	}, [editor, isMobile])

	useEffect(() => {
		const mapInstance = mapRef.current
		const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 0
		const rawBottom =
			isMobile && mobilePanelOpen
				? Math.round(
						mobilePanelHeightPx(
							mobilePanelSnap,
							window.innerHeight,
							stance === 'author' && mobileEntitySurface === 'dataset',
						),
					)
				: 0
		mapContainerRef.current?.style.setProperty('--mobile-sheet-height', `${rawBottom}px`)
		if (!mapInstance || !mounted) return
		const bottom = Math.max(0, Math.min(rawBottom, viewportHeight - 80))
		mapInstance.easeTo({ padding: { top: 0, right: 0, bottom, left: 0 }, duration: 200 })
		return () => {
			mapContainerRef.current?.style.setProperty('--mobile-sheet-height', '0px')
		}
	}, [
		isMobile,
		mapContainerRef,
		mapRef,
		mobilePanelOpen,
		mobilePanelSnap,
		mounted,
		stance,
		mobileEntitySurface,
	])

	// Desktop & Mobile thread state
	const threadDescriptor = useMemo(
		() =>
			resolveRouteThreadDescriptor({
				route,
				draftThreadWorkspaceId,
				retainedStoryDraftKey,
				collectionMetaName: collectionMeta.name,
				viewingDatasetTitle: viewingDataset ? getDatasetName(viewingDataset) : undefined,
				viewingDatasetPubkey: viewingDataset?.pubkey,
				currentUserPubkey,
				viewStoryTitle: viewStory?.article.title,
				viewContextName: viewContext?.context.name,
				viewSightingTitle: viewSighting?.sighting.title,
				viewBeaconLabel: viewBeacon?.beacon.label,
			}),
		[
			route,
			draftThreadWorkspaceId,
			retainedStoryDraftKey,
			collectionMeta.name,
			viewingDataset,
			getDatasetName,
			currentUserPubkey,
			viewStory?.article.title,
			viewContext?.context.name,
			viewSighting?.sighting.title,
			viewBeacon?.beacon.label,
		],
	)
	const {
		routedAskOpen,
		routedObjectThreadOpen,
		routedDraftThreadOpen,
		routedThreadOpen,
		routeThreadKey,
		routeThreadTitle,
		readOnly: threadReadOnly,
		canEnsureAuthoringTarget,
		authoringActionLabel: threadAuthoringActionLabel,
	} = threadDescriptor

	const desktopThread = useDesktopThread(route, isMobile)
	const threadVisible = isMobile ? routedAskOpen || routedThreadOpen : desktopThread.open
	const compactThreadLayout = useIsMobile(1100)

	const handleToggleThread = useCallback(() => {
		if (!isMobile) {
			const state = useEditorStore.getState()
			if (desktopThread.open) {
				if (!compactThreadLayout && state.chatDock === 'left') state.setChatDock('right')
				else desktopThread.close()
				return
			}
			state.setChatDock('right')
			state.setChatOpen(true)
			navigateToTab('thread')
			return
		}
		if (route.focusType !== 'none') {
			navigateToTab(route.tab === 'thread' ? 'details' : 'thread')
			return
		}
		if (draftThreadWorkspaceId) {
			navigateToRoute(route.tab === 'thread' ? '/edit' : '/edit?tab=thread')
			return
		}
		navigateToView(routedAskOpen ? 'datasets' : 'chat')
	}, [
		compactThreadLayout,
		draftThreadWorkspaceId,
		navigateToTab,
		navigateToView,
		route.focusType,
		route.tab,
		routedAskOpen,
		isMobile,
		desktopThread.open,
		desktopThread.close,
	])

	const ensureRouteThreadMapTarget = useCallback(async (): Promise<string | null> => {
		if (routedDraftThreadOpen) {
			const state = useEditorStore.getState()
			const workspaceId = state.activeWorkspaceId
			if (!workspaceId || !getRetainedDatasetSurfaceTarget(state, workspaceId)) return null
			return workspaceId
		}
		if (!routedObjectThreadOpen || route.focusType !== 'geoevent' || !viewingDataset) return null
		const loaded = await loadDatasetForCurrentChannel(viewingDataset)
		if (!loaded) return null
		const state = useEditorStore.getState()
		const workspaceId = state.activeWorkspaceId
		if (!workspaceId) return null
		const workspace = state.workspaces[workspaceId]
		if (!workspace?.activeDraftId || !state.geoEditDrafts[workspace.activeDraftId]) return null
		return workspaceId
	}, [
		loadDatasetForCurrentChannel,
		route.focusType,
		routedDraftThreadOpen,
		routedObjectThreadOpen,
		viewingDataset,
	])

	const askInitialPrompt =
		routedAskOpen && typeof window !== 'undefined'
			? (new URLSearchParams(window.location.search).get('q') ?? undefined)
			: undefined

	// Discover dialog actions
	const handleDiscoverOpenChange = useCallback((open: boolean) => {
		setDiscoverOpen(open)
		if (!open) markDiscoverWelcomeSeen(getDiscoverWelcomeStorage())
	}, [])

	const handleOpenDiscover = useCallback(() => {
		setDiscoverOpen(true)
	}, [])

	const handleSelectDiscoveryItem = useCallback(
		(kind: DiscoveryItemKind, id: string) => {
			if (kind === 'dataset') {
				const dataset = recentDiscoveryDatasets.find((event) => event.id === id)
				if (!dataset) return
				addDatasetToMapStack(dataset, 'manual')
				handleInspectDatasetWithModeSwitch(dataset)
				zoomToDataset(dataset)
				return
			}
			if (kind === 'story') {
				const story = recentDiscoveryStories.find((event) => event.id === id)
				if (story) handleInspectStory(story)
				return
			}
			const context = recentDiscoveryContexts.find((event) => event.id === id)
			if (context) handleInspectContext(context)
		},
		[
			addDatasetToMapStack,
			handleInspectContext,
			handleInspectDatasetWithModeSwitch,
			handleInspectStory,
			recentDiscoveryContexts,
			recentDiscoveryDatasets,
			recentDiscoveryStories,
			zoomToDataset,
		],
	)

	const handleBrowseDiscoverSightings = useCallback(() => {
		const state = useEditorStore.getState()
		if (
			!state.mapStackOrder.some((id) => state.mapStackEntries[id]?.entityType === 'sighting-layer')
		) {
			addMapStackEntry({
				entityType: 'sighting-layer',
				entityKey: 'all',
				title: 'All sightings',
				source: 'manual',
				visible: true,
				pinned: false,
			})
		}
		navigateToUnscopedView('sightings')
		if (isMobile) selectMobileSidebarDestination('sightings')
	}, [addMapStackEntry, isMobile, navigateToUnscopedView, selectMobileSidebarDestination])

	const handleCreateDiscoverPrivateGroup = useCallback(() => {
		navigateToUnscopedView('private-groups')
		if (isMobile) selectMobileSidebarDestination('private-groups')
	}, [isMobile, navigateToUnscopedView, selectMobileSidebarDestination])

	const handleGetEarthlyApp = useCallback(() => {
		window.open(EARTHLY_ZAPSTORE_URL, '_blank', 'noopener,noreferrer')
	}, [])

	const handleTakeDiscoverTour = useCallback(() => {
		window.requestAnimationFrame(() => startTour())
	}, [startTour])

	// TopBar activity ticker & actions
	const topBarActivityItems = useMemo<readonly ActivityTickerItem[]>(() => {
		const items: ActivityTickerItem[] = []
		if (ownLiveBeacon) {
			items.push({
				id: `live:${ownLiveBeacon.id}`,
				actor: 'You',
				verb: 'are sharing',
				title: ownLiveBeacon.beacon.label?.trim() || 'live location',
				ageLabel: 'now',
				icon: createElement(Radio),
				live: true,
				onActivate: () => handleInspectBeacon(ownLiveBeacon),
			})
		}
		const latestStory = recentDiscoveryStories[0]
		if (latestStory) {
			items.push({
				id: `story:${latestStory.id}`,
				actor: 'Public',
				verb: 'published',
				title: latestStory.article.title || latestStory.dTag || 'a story',
				ageLabel: discoveryDate(latestStory.created_at) || 'recently',
				icon: createElement(BookOpen),
				onActivate: () => handleInspectStory(latestStory),
			})
		}
		const latestMap = recentDiscoveryDatasets[0]
		if (latestMap) {
			items.push({
				id: `map:${latestMap.id}`,
				actor: 'Public',
				verb: 'mapped',
				title: getDatasetName(latestMap),
				ageLabel: discoveryDate(latestMap.created_at) || 'recently',
				icon: createElement(Database),
				onActivate: () => {
					addDatasetToMapStack(latestMap, 'manual')
					handleInspectDatasetWithModeSwitch(latestMap)
					zoomToDataset(latestMap)
				},
			})
		}
		return Object.freeze(items)
	}, [
		addDatasetToMapStack,
		getDatasetName,
		handleInspectBeacon,
		handleInspectDatasetWithModeSwitch,
		handleInspectStory,
		ownLiveBeacon,
		recentDiscoveryDatasets,
		recentDiscoveryStories,
		zoomToDataset,
	])

	const topBarActions = useMemo<readonly TopBarAction[]>(
		() => [
			{
				id: 'browse',
				label: 'Browse',
				icon: createElement(Globe),
				active: ['datasets', 'timemaps', 'stories', 'contexts', 'sightings', 'beacons'].includes(
					route.sidebarView,
				),
				onActivate: () => {
					expandDesktopMargin()
					navigateToView('stories')
				},
			},
			{
				id: 'drafts',
				label: 'Drafts',
				icon: createElement(FilePenLine),
				badge: retainedDraftCount,
				active: route.sidebarView === 'drafts',
				onActivate: () => {
					expandDesktopMargin()
					navigateToView('drafts')
				},
			},
			{
				id: 'inbox',
				label: 'Inbox',
				icon: createElement(Inbox),
				badge: inboxUnreadCount,
				badgeTone: inboxUnreadCount > 0 ? 'warning' : 'default',
				active: route.sidebarView === 'delivery',
				onActivate: () => {
					expandDesktopMargin()
					navigateToView('delivery')
				},
			},
			{
				id: 'ask',
				label: 'Ask',
				icon: createElement(MessageSquare),
				active: route.sidebarView === 'chat',
				onActivate: () => navigateToView('chat'),
			},
			{
				id: 'me',
				label: 'Me',
				icon: createElement(UserRound),
				active: route.sidebarView === 'user',
				onActivate: () => {
					expandDesktopMargin()
					navigateToView('user')
				},
			},
			{
				id: 'help',
				label: '?',
				ariaLabel: 'Help',
				icon: createElement(CircleHelp),
				active: route.sidebarView === 'help',
				onActivate: () => {
					expandDesktopMargin()
					navigateToView('help')
				},
			},
		],
		[expandDesktopMargin, inboxUnreadCount, navigateToView, retainedDraftCount, route.sidebarView],
	)

	const handleShareRoutedAtlas = useCallback(() => {
		void (async () => {
			try {
				if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
				const atlasAppLink = contextNaddr
					? earthlyPublicUrl(`/in/${encodeURIComponent(contextNaddr)}`)
					: window.location.href
				await navigator.clipboard.writeText(atlasAppLink)
				toast.success('Atlas app link copied.')
			} catch {
				toast.error("Couldn't copy the Atlas link.")
			}
		})()
	}, [contextNaddr])

	const handleSaveShelfView = useCallback(() => {
		const captured = captureMapPresentation()
		if (!captured) {
			toast.error("Couldn't capture this canvas yet. Wait for the map to finish loading.")
			return
		}
		expandDesktopMargin()
		handleCreateContext(buildSavedViewAtlasSeed(captured))
		toast.success('Canvas captured in a new personal Atlas draft.')
	}, [captureMapPresentation, expandDesktopMargin, handleCreateContext])

	// Mobile panel prop bundles & dock/sheet helpers
	const mobileSightingsPanelProps = useMemo(
		() =>
			({
				currentUserPubkey: currentUserPubkey ?? undefined,
				onOpenSighting: (sighting) => handleInspectSighting(sighting),
				onCreateSighting: handleCreateSighting,
				onEditSighting: handleEditSighting,
				onDeleteSighting: handleDeleteSighting,
				onZoomToSighting: handleZoomToSighting,
				onAddToMapStack: addSightingToMapStack,
				deletingKey,
				selectedKey: lastInspectedSightingKey ?? null,
			}) satisfies NonNullable<MobilePanelProps['sightingsPanelProps']>,
		[
			addSightingToMapStack,
			currentUserPubkey,
			deletingKey,
			handleCreateSighting,
			handleDeleteSighting,
			handleEditSighting,
			handleInspectSighting,
			handleZoomToSighting,
			lastInspectedSightingKey,
		],
	)

	const mobileBeaconsPanelProps = useMemo(
		() =>
			({
				currentUserPubkey: currentUserPubkey ?? undefined,
				onShareLocation: handleShareLocation,
				onOpenBeacon: (beacon) => handleInspectBeacon(beacon),
				onWatchOnMap: handleZoomToBeacon,
				onAddToMapStack: addBeaconToMapStack,
				onStopBeacon: () => void handleStopBeacon(),
				onAdjustBeacon: handleAdjustBeacon,
				selectedKey: lastInspectedBeaconKey ?? null,
			}) satisfies NonNullable<MobilePanelProps['beaconsPanelProps']>,
		[
			addBeaconToMapStack,
			currentUserPubkey,
			handleAdjustBeacon,
			handleInspectBeacon,
			handleShareLocation,
			handleStopBeacon,
			handleZoomToBeacon,
			lastInspectedBeaconKey,
		],
	)

	const mobileStoriesPanelProps = useMemo(
		() =>
			({
				currentUserPubkey: currentUserPubkey ?? undefined,
				onOpenStory: (story) => handleInspectStory(story),
				onCreateStory: handleCreateStory,
				onEditStory: handleEditStory,
				onDeleteStory: handleDeleteStory,
				deletingKey,
			}) satisfies NonNullable<MobilePanelProps['storiesPanelProps']>,
		[
			currentUserPubkey,
			deletingKey,
			handleCreateStory,
			handleDeleteStory,
			handleEditStory,
			handleInspectStory,
		],
	)

	const privateDatasetActions = useMemo(
		() => ({
			getDatasetKey,
			getDatasetName,
			onAddToMap: addPrivateDatasetToMapStack,
			onRemoveFromMap: removePrivateDatasetFromMapStack,
			onZoomTo: zoomToDataset,
			onLoadIntoEditor: handleDatasetSelect,
		}),
		[
			addPrivateDatasetToMapStack,
			getDatasetKey,
			getDatasetName,
			handleDatasetSelect,
			removePrivateDatasetFromMapStack,
			zoomToDataset,
		],
	)

	const fieldDatasetActions = useMemo(
		() => ({
			getDatasetKey,
			getDatasetName,
			onAddToMap: addFieldDatasetToMapStack,
			onRemoveFromMap: removeFieldDatasetFromMapStack,
			onZoomTo: zoomToDataset,
			onLoadIntoEditor: handleDatasetSelect,
		}),
		[
			addFieldDatasetToMapStack,
			getDatasetKey,
			getDatasetName,
			handleDatasetSelect,
			removeFieldDatasetFromMapStack,
			zoomToDataset,
		],
	)

	const startCreate = useCallback(
		(create: () => void) => {
			if (isMobile) {
				closeMobileSidebar()
				setMobilePanelOpen(false)
				setMobileSearchOpen(false)
			}
			create()
		},
		[closeMobileSidebar, isMobile, setMobilePanelOpen, setMobileSearchOpen],
	)

	const mobileMapIsCovered = mobileSidebarOpen || mobilePanelOpen || mobileSearchOpen
	const mobileBrowseIsOpen = mobilePanelOpen && route.browseOpen === true && stance === 'browse'
	const mobileMapEditing = computeMobileMapEditing({
		isMobile,
		route,
		stance,
		routedThreadOpen,
		mobileEntitySurface,
		draftThreadWorkspaceId,
	})

	useEffect(() => {
		if (!mobileMapEditing || !draftThreadWorkspaceId) return
		openMobilePanel('edit')
		setMobilePanelSnap('peek')
	}, [mobileMapEditing, draftThreadWorkspaceId, openMobilePanel, setMobilePanelSnap])

	const finishMobileMapEdit = useCallback(() => {
		editor?.setMode('select')
		useEditorStore.getState().setStance('browse')
		closeMobileSidebar()
		setMobilePanelOpen(false)
		setMobileSearchOpen(false)
		navigateHome()
	}, [closeMobileSidebar, editor, navigateHome, setMobilePanelOpen, setMobileSearchOpen])

	const showBareMobileMap = useCallback(() => {
		closeMobileSidebar()
		setMobilePanelOpen(false)
		setMobileSearchOpen(false)
		navigateHome()
	}, [closeMobileSidebar, navigateHome, setMobilePanelOpen, setMobileSearchOpen])

	const showMobileBrowse = useCallback(() => {
		closeMobileSidebar()
		setMobileSearchOpen(false)
		navigateToView('stories')
		openMobilePanel('stories')
		setMobilePanelSnap('half')
	}, [closeMobileSidebar, navigateToView, openMobilePanel, setMobilePanelSnap, setMobileSearchOpen])

	const navigateFromMobileMe = useCallback(
		(href: string) => {
			closeMobileSidebar()
			setMobilePanelOpen(false)
			setMobileSearchOpen(false)
			navigateToRoute(href)
		},
		[closeMobileSidebar, setMobilePanelOpen, setMobileSearchOpen],
	)

	const handleMobileChatClick = useCallback(() => {
		closeMobileSidebar()
		setMobileSearchOpen(false)
		handleToggleThread()
	}, [closeMobileSidebar, handleToggleThread, setMobileSearchOpen])

	const featureCollectionForUpload = canUploadToPublicBlossom(authoring.authoringPublishChannel)
		? authoring.memoizedFeatureCollection
		: undefined

	const sharedEntityPanelProps = {
		mapGroups: catalog.groups,
		mapStories: catalog.stories,
		onOpenDiscover: handleOpenDiscover,
		geoEvents: catalog.scopedGeoEvents,
		mapContextEvents: catalog.mapContextEvents,
		activeDataset: authoring.activeDataset,
		userPubkey: routing.userPubkey,
		datasetVisibility: presentation.effectiveVisibility,
		isPublishing: authoring.isPublishing,
		deletingKey: authoring.deletingKey,
		isFocused: routing.isFocused,
		multiSelectModifier: authoring.multiSelectModifierLabel,
		onStartNewDataset: authoring.startNewDataset,
		privateDatasetActions,
		fieldDatasetActions,
		fieldSessionEvents: catalog.fieldTransport.events,
		onPublishFieldSessionEvent: catalog.fieldTransport.publishEvent,
		onRefreshFieldSessionEvents: catalog.fieldTransport.refresh,
		onSwitchWorkspace: authoring.handleSwitchWorkspace,
		onDeleteWorkspace: authoring.handleDeleteWorkspace,
		onAddDraftToWorkspace: authoring.handleAddDraftToWorkspace,
		onLoadDraft: authoring.handleLoadDraft,
		onDeleteDraft: authoring.handleDeleteDraft,
		draftDestinationOptions: catalog.localDraftDestinationOptions,
		onResolveDraftDestination: authoring.handleResolveDraftDestination,
		onToggleVisibility: presentation.mentionActions.handleToggleVisibilityWithExitFocus,
		onToggleAllVisibility: presentation.mentionActions.handleToggleAllVisibilityWithExitFocus,
		onZoomToDataset: zoomToDataset,
		onAddDatasetToMap: presentation.addDatasetToMapStack,
		onRemoveDatasetFromMap: presentation.removeDatasetFromMapStack,
		onDeleteDataset: authoring.onDeleteDataset,
		onDeleteContext: authoring.onDeleteContext,
		getDatasetKey,
		getDatasetName,
		onInspectDataset: authoring.contextEditor.handleInspectDatasetWithModeSwitch,
		onExitFocus: routing.clearFocus,
		onInspectContext: authoring.contextEditor.handleInspectContext,
		onCreateContext: authoring.contextEditor.handleCreateContext,
		onEditContext: authoring.contextEditor.handleEditContext,
		onOpenDebug: catalog.viewModeController.handleOpenDebug,
		onExitViewMode: catalog.viewModeController.exitViewMode,
		onCommentGeometryVisibility: presentation.handleCommentGeometryVisibility,
		onZoomToBounds: handleZoomToBounds,
		onZoomToSighting: presentation.handleZoomToSighting,
		availableFeatures: catalog.availableFeatures,
		onMentionVisibilityToggle: presentation.mentionActions.handleMentionVisibilityToggle,
		onMentionZoomTo: presentation.mentionActions.handleMentionZoomTo,
		isMentionVisible: presentation.isMentionVisible,
		captureMapPresentation: presentation.captureMapPresentation,
		captureStoryView: presentation.captureStoryView,
		onStoryViewActivate: presentation.handleStoryViewActivate,
		onStoryViewPreviewReset: presentation.handleStoryViewPreviewReset,
		renderStoryViewFigure: presentation.renderStoryViewFigure,
		activeStoryViewId: presentation.activeStoryView?.snapshot.view.id ?? null,
		contextEditorMode: authoring.contextEditor.contextEditorMode,
		editingContext: authoring.contextEditor.editingContext,
		contextCreationSeed: authoring.contextEditor.contextCreationSeed,
		onSaveContext: authoring.contextEditor.handleSaveContext,
		onCloseContextEditor: authoring.contextEditor.handleCloseContextEditor,
		storyEditorMode: authoring.storyEditor.storyEditorMode,
		editingStory: authoring.storyEditor.editingStory,
		onEditStory: authoring.storyEditor.handleEditStory,
		onSaveStory: authoring.storyEditor.handleSaveStory,
		onCloseStoryEditor: authoring.storyEditor.handleCloseStoryEditor,
		onDeleteStory: authoring.handleDeleteStory,
		onStoryUpdated: authoring.storyEditor.handleInspectStory,
		sightingEditorMode: authoring.sightingEditor.sightingEditorMode,
		editingSighting: authoring.sightingEditor.editingSighting,
		viewSighting: authoring.sightingEditor.viewSighting,
		sightingFocusCommentId: authoring.sightingEditor.sightingFocusCommentId,
		beaconFocusCommentId: authoring.beaconController.beaconFocusCommentId,
		placedSightingGeometry: authoring.sightingEditor.placedGeometry,
		onEditSighting: authoring.sightingEditor.handleEditSighting,
		onSaveSighting: authoring.sightingEditor.handleSaveSighting,
		onCloseSightingEditor: authoring.sightingEditor.handleCloseSightingEditor,
		onDeleteSighting: authoring.handleDeleteSighting,
		onDrawSightingArea: authoring.handleDrawSightingArea,
		beaconControlMode: authoring.beaconController.beaconControlMode,
		adjustingBeacon: authoring.beaconController.adjustingBeacon,
		viewBeacon: authoring.beaconController.viewBeacon,
		isFollowingBeacon: authoring.isFollowingBeacon,
		onToggleFollowBeacon: authoring.toggleFollowBeacon,
		beaconIsStarting:
			authoring.beaconController.subState === 'searching' && !authoring.beaconController.isLive,
		onStartBeacon: authoring.beaconController.handleStartBeacon,
		onCloseBeaconControl: authoring.beaconController.handleCloseBeaconControl,
		onWatchOnMapBeacon: presentation.handleZoomToBeacon,
		onAddBeaconToMapStack: presentation.addBeaconToMapStack,
		onAddSightingToMapStack: presentation.addSightingToMapStack,
		onStopBeacon: () => authoring.beaconController.handleStopBeacon(),
		onAdjustBeacon: authoring.beaconController.handleAdjustBeacon,
		onZoomToFeature: handleZoomToFeature,
		featureCollectionForUpload,
		onBlossomUploadComplete: authoring.handleBlobUploadComplete,
		onPublishNew: authoring.publishing.handlePublishNew,
		canPublishNew: authoring.publishing.canPublishNew,
		focusCommentId: routing.commentId,
		onFilteredDatasetKeysChange: catalog.handleFilteredDatasetKeysChange,
		onToggleProposalOverlay: presentation.handleToggleProposalOverlay,
		onProposalAccepted: authoring.handleProposalAccepted,
		visibleProposalIds: presentation.visibleProposalIds,
	}

	return {
		desktopMarginCollapsed,
		setMarginCollapsed,
		expandDesktopMargin,
		inboxUnreadCount,
		setInboxUnreadCount,
		// Discover
		discoverOpen,
		handleDiscoverOpenChange,
		handleOpenDiscover,
		handleSelectDiscoveryItem,
		handleBrowseDiscoverSightings,
		handleCreateDiscoverPrivateGroup,
		handleGetEarthlyApp,
		handleTakeDiscoverTour,
		// Browse vs Author tools & theme
		theme,
		setTheme,
		mapBackgroundMode,
		browseMapTool,
		setBrowseMapTool,
		inspectorActive,
		toggleBrowseInspector,
		showMapSettings,
		setShowMapSettings,
		toolbarMapStackOpen,
		toggleToolbarMapStack,
		// Thread
		desktopThread,
		threadVisible,
		handleToggleThread,
		ensureRouteThreadMapTarget,
		routeThreadKey,
		routeThreadTitle,
		askInitialPrompt,
		threadReadOnly,
		canEnsureAuthoringTarget,
		threadAuthoringActionLabel,
		// TopBar & shelf/lens helpers
		topBarActivityItems,
		topBarActions,
		handleShareRoutedAtlas,
		handleSaveShelfView,
		// Mobile dock/sheet state & helpers
		mobilePanelOpen,
		mobilePanelSnap,
		mobileSearchOpen,
		mobileMapIsCovered,
		mobileBrowseIsOpen,
		mobileMapEditing,
		startCreate,
		finishMobileMapEdit,
		showBareMobileMap,
		showMobileBrowse,
		navigateFromMobileMe,
		handleMobileChatClick,
		mobileSightingsPanelProps,
		mobileBeaconsPanelProps,
		mobileStoriesPanelProps,
		privateDatasetActions,
		fieldDatasetActions,
		sharedEntityPanelProps,
		onRelaySettingsClick: useCallback(() => {
			setSettingsTab('relays')
			navigateToView('settings')
		}, [navigateToView, setSettingsTab]),
	}
}

export type EarthlyShellController = ReturnType<typeof useEarthlyShellController>
