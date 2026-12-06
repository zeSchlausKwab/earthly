import { castEvent } from 'applesauce-core/casts'
import type { FeatureCollection } from 'geojson'
import type * as maplibregl from 'maplibre-gl'
import { nip19, type NostrEvent } from 'nostr-tools'
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
	type RefObject,
} from 'react'
import { toast } from 'sonner'
import {
	mapDraftSourceId,
	type DatasetEditOptions,
} from '@/components/info-panel/mapProposalPresentation'
import {
	fieldSessionDatasetFactory,
	fieldSessionIdForEvent,
} from '@/features/field-sessions/events'
import {
	getGroupEditorDraftRevision,
	listNewGroupEditorDrafts,
	subscribeGroupEditorDrafts,
} from '@/features/groups/editorDraft'
import { copyMapletSnapshot } from '@/features/maplets/snapshot'
import { getContextCoordinate } from '@/lib/context/validation'
import { bboxFromGeometry } from '@/lib/geo/bbox'
import { getFeatureCallouts, withFeatureCallouts, type MapCallout } from '@/lib/geo/callouts'
import { accounts, eventStore } from '@/lib/nostr'
import type { Article } from '@/lib/nostr/article'
import { GeoDataset } from '@/lib/nostr/geo-event'
import type { LiveBeacon } from '@/lib/nostr/live-beacon'
import { deleteMapContext, type MapContext } from '@/lib/nostr/map-context'
import { deleteStory } from '@/lib/nostr/story'
import {
	getStoryDraftRevision,
	listNewStoryDrafts,
	subscribeStoryDrafts,
} from '@/lib/nostr/story/draft'
import {
	deleteSighting,
	formatExpiryCountdown,
	type TemporalSighting,
} from '@/lib/nostr/temporal-sighting'
import {
	privateWorkspaceIdForDataset,
	projectPrivateWorkspaceDatasets,
} from '@/lib/private-workspace'
import { createAuthoring } from '../api'
import {
	registerChatMapPreparer,
	registerChatWorkspaceOpener,
	registerDatasetDraftEnsurer,
	type DatasetDraftRequest,
} from '../authoringTaskBridge'
import { executeEditorCommand } from '../commands'
import { publishChannelMatchesDatasetScope } from '../components/authoringDestination'
import type { PublishAudienceOption } from '../components/toolbar/PublishDropdown'
import type { EditorEvent, EditorFeature } from '../core'
import { registerMapDraftActions, removeDraftEditingAccess } from '../draftActions'
import { getGeoJsonPasteCandidate } from '../geoJsonPaste'
import {
	useBeaconController,
	useContextEditor,
	useOsmQuery,
	usePublishing,
	useSightingEditor,
	useStoryEditor,
} from '../hooks'
import { buildRoutePath, navigateToRoute } from '../hooks/useRouting'
import { isDrawingEditorMode } from '../mobileDrawingGuidance'
import {
	ensureActiveDraftMapPresentation,
	getRetainedDatasetSurfaceTarget,
	resolveDraftEditorOpenPlan,
	useEditorStore,
	type PublishChannel,
} from '../store'
import { getStoryEditorTarget, subscribeStoryEditorOpenRequests } from '../storyEditorBridge'
import { ensureFeatureCollection, extractCollectionMeta, toEditorFeature } from '../utils'
import { switchWorkspaceFromView } from '../workspaceSwitchPresentation'
import {
	buildCurrentAuthoringDestination,
	publishChannelOptionId,
	resolveContextNaddrFromCoordinate,
} from './catalogHelpers'
import type { EarthlyCatalogController, EarthlyRouting } from './useEarthlyCatalogController'

export interface UseEarthlyAuthoringControllerOptions {
	mapRef: RefObject<maplibregl.Map | null>
	mounted: boolean
	isMobile: boolean
	currentUserPubkey: string | null
	routing: EarthlyRouting
	catalog: EarthlyCatalogController
	ensureInfoPanelVisible: () => void
	handleZoomToBounds: (bounds: [number, number, number, number]) => void
	handleZoomToFeature: (feature: EditorFeature) => void
}

export function useEarthlyAuthoringController({
	mapRef,
	mounted,
	isMobile,
	currentUserPubkey,
	routing,
	catalog,
	ensureInfoPanelVisible,
	handleZoomToBounds,
	handleZoomToFeature,
}: UseEarthlyAuthoringControllerOptions) {
	const {
		route,
		navigateTo,
		navigateToContext,
		navigateToView,
		navigateToUnscopedView,
		navigateToPrivateGroup,
		navigateToFieldSession,
		clearFocus,
		clearContextScope,
		encodeGeoEventNaddr,
		encodeContextNaddr,
		contextNaddr,
		contextCoordinate,
		privateGroupId,
		fieldSessionId,
	} = routing

	const {
		privateWorkspaceRuntime,
		authoringPrivateWorkspace,
		privateGeoEvents,
		authoringFieldSession,
		authoringFieldSessionWritable,
		fieldTransport,
		fieldGeoEvents,
		geoEvents,
		mapContextEvents,
		groups,
		beacons,
		routedBeacons,
		localDraftDestinationOptions,
		routePublishChannel,
		authoringPublishChannel,
		authoringPrivateGroupId,
		authoringFieldSessionId,
		datasetPublishMode,
		datasetManagement,
		navigateToEntityFocus,
		navigateToEphemeralInspectFocus,
		viewModeController: { exitViewMode, handleInspectDataset },
		encodeStoryNaddr,
		encodeSightingNaddr,
		encodeBeaconNaddr,
		getContextKey,
		maplets,
	} = catalog

	const {
		getDatasetKey,
		getDatasetName,
		resolvedCollectionResolver,
		zoomToDataset,
		loadDatasetForEditing,
		switchToWorkspace,
		deleteWorkspace,
		createDraftInWorkspace,
		loadDraftInWorkspace,
		deleteDraftInWorkspace,
		tearDownEditSession,
		startNewDataset: startNewDatasetWithOptions,
	} = datasetManagement

	// Store reads
	const editor = useEditorStore((state) => state.editor)
	const features = useEditorStore((state) => state.features)
	const stats = useEditorStore((state) => state.stats)
	const selectedFeatureIds = useEditorStore((state) => state.selectedFeatureIds)
	const setSelectedFeatureIds = useEditorStore((state) => state.setSelectedFeatureIds)
	const setViewModeState = useEditorStore((state) => state.setViewMode)
	const setViewDatasetState = useEditorStore((state) => state.setViewDataset)
	const activeDataset = useEditorStore((state) => state.activeDataset)
	const setActiveDataset = useEditorStore((state) => state.setActiveDataset)
	const setIsDirty = useEditorStore((state) => state.setIsDirty)
	const activeDatasetContextRefs = useEditorStore((state) => state.activeDatasetContextRefs)
	const setActiveDatasetContextRefs = useEditorStore((state) => state.setActiveDatasetContextRefs)
	const activeDraftPublishChannel = useEditorStore((state) => {
		const activeDraftId = state.activeGeoEditDraftId
		return activeDraftId ? (state.geoEditDrafts[activeDraftId]?.publishChannel ?? null) : null
	})
	const activeMapDraft = useEditorStore((state) =>
		state.activeGeoEditDraftId ? state.geoEditDrafts[state.activeGeoEditDraftId] : undefined,
	)
	const pendingHydratedDraftId = useEditorStore((state) => state.pendingHydratedDraftId)
	const activeWorkspaceDatasetKey = useEditorStore((state) => {
		const workspace = state.activeWorkspaceId ? state.workspaces[state.activeWorkspaceId] : null
		return workspace?.datasetKey ?? null
	})
	const stance = useEditorStore((state) => state.stance)
	const viewMode = useEditorStore((state) => state.viewMode)
	const focusedType = useEditorStore((state) => state.focusedType)
	const isPublishing = useEditorStore((state) => state.isPublishing)
	const removeMapStackEntry = useEditorStore((state) => state.removeMapStackEntry)
	const setCollectionMeta = useEditorStore((state) => state.setCollectionMeta)
	const setFocusedMapGeometry = useEditorStore((state) => state.setFocusedMapGeometry)
	const openMobilePanel = useEditorStore((state) => state.openMobilePanel)
	const setMobilePanelOpen = useEditorStore((state) => state.setMobilePanelOpen)
	const setMobilePanelSnap = useEditorStore((state) => state.setMobilePanelSnap)
	const selectMobileSidebarDestination = useEditorStore(
		(state) => state.selectMobileSidebarDestination,
	)
	const closeMobileSidebar = useEditorStore((state) => state.closeMobileSidebar)
	const mobileEntitySurface = useEditorStore((state) => state.mobileEntitySurface)
	const panLocked = useEditorStore((state) => state.panLocked)
	const setPanLocked = useEditorStore((state) => state.setPanLocked)
	const currentMode = useEditorStore((state) => state.mode)
	const isDrawingMode = isDrawingEditorMode(currentMode)
	const setCalloutsEnabled = useEditorStore((state) => state.setCalloutsEnabled)
	const blossomUploadDialogOpen = useEditorStore((state) => state.blossomUploadDialogOpen)
	const setBlossomUploadDialogOpen = useEditorStore((state) => state.setBlossomUploadDialogOpen)
	const pendingPublishCollection = useEditorStore((state) => state.pendingPublishCollection)
	const draftThreadWorkspaceId = useEditorStore(
		(state) => getRetainedDatasetSurfaceTarget(state)?.workspace.id ?? null,
	)
	const retainedMapDraftCount = useEditorStore((state) => Object.keys(state.geoEditDrafts).length)
	useSyncExternalStore(subscribeStoryDrafts, getStoryDraftRevision, () => 0)
	useSyncExternalStore(subscribeGroupEditorDrafts, getGroupEditorDraftRevision, () => 0)
	const retainedDraftCount =
		retainedMapDraftCount +
		listNewStoryDrafts(currentUserPubkey).length +
		listNewGroupEditorDrafts(currentUserPubkey).length

	// Local UI state
	const [deletingKey, setDeletingKey] = useState<string | null>(null)
	const [importOsmDialogOpen, setImportOsmDialogOpen] = useState(false)
	const [calloutAuthoringFeatureId, setCalloutAuthoringFeatureId] = useState<string | null>(null)
	const [calloutAnchorDrawing, setCalloutAnchorDrawing] = useState(false)
	const calloutAnchorExistingFeatureIdsRef = useRef<Set<string>>(new Set())
	const sightingPlacementArmedRef = useRef(false)

	useEffect(() => {
		if (!isMobile || !isDrawingMode || sightingPlacementArmedRef.current) return
		editor?.setTouchTapDrawEnabled(true)
		return () => {
			editor?.setTouchTapDrawEnabled(false)
		}
	}, [editor, isDrawingMode, isMobile])

	// Hydrate pending saved draft into editor
	useEffect(() => {
		if (
			!editor ||
			!pendingHydratedDraftId ||
			route.focusType !== 'none' ||
			route.sidebarView !== 'edit'
		)
			return
		const state = useEditorStore.getState()
		const retained = getRetainedDatasetSurfaceTarget(state)
		if (!retained || retained.draft.id !== pendingHydratedDraftId) return
		const channel = retained.draft.publishChannel
		if (privateGroupId && (channel.kind !== 'private-group' || channel.id !== privateGroupId))
			return
		if (fieldSessionId && (channel.kind !== 'field-session' || channel.id !== fieldSessionId))
			return
		loadDraftInWorkspace(retained.workspace.id, retained.draft.id)
		state.selectMobileEntitySurface('dataset')
		if (isMobile && route.tab === 'thread') state.openMobilePanel('chat')
	}, [
		editor,
		isMobile,
		pendingHydratedDraftId,
		route.focusType,
		route.sidebarView,
		route.tab,
		privateGroupId,
		fieldSessionId,
		loadDraftInWorkspace,
	])

	// Sync active draft's identity/title on the Map Stack
	useEffect(() => {
		const repair = () => ensureActiveDraftMapPresentation(useEditorStore.getState())
		repair()
		return useEditorStore.subscribe(repair)
	}, [])

	// Callout authoring lifecycle effects
	useEffect(() => {
		if (!calloutAuthoringFeatureId) return
		if (
			selectedFeatureIds.length !== 1 ||
			selectedFeatureIds[0] !== calloutAuthoringFeatureId ||
			stance !== 'author' ||
			viewMode !== 'edit'
		) {
			setCalloutAuthoringFeatureId(null)
		}
	}, [calloutAuthoringFeatureId, selectedFeatureIds, stance, viewMode])

	useEffect(() => {
		if (!calloutAnchorDrawing) return
		const anchor = features.find(
			(feature) =>
				feature.geometry.type === 'Point' &&
				!calloutAnchorExistingFeatureIdsRef.current.has(feature.id),
		)
		if (!anchor) return
		setSelectedFeatureIds([anchor.id])
		setCalloutAuthoringFeatureId(anchor.id)
		setCalloutAnchorDrawing(false)
		executeEditorCommand('set_mode', { mode: 'select' })
	}, [calloutAnchorDrawing, features, setSelectedFeatureIds])

	useEffect(() => {
		if (calloutAnchorDrawing && currentMode !== 'draw_point') {
			setCalloutAnchorDrawing(false)
		}
	}, [calloutAnchorDrawing, currentMode])

	// Draft & workspace navigation/lifecycle callbacks
	const navigateToDraftEditor = useCallback((channel: PublishChannel) => {
		navigateToRoute(
			buildRoutePath({
				sidebarView: 'edit',
				privateGroupId: channel.kind === 'private-group' ? channel.id : undefined,
				fieldSessionId: channel.kind === 'field-session' ? channel.id : undefined,
			}),
			{ preserveThread: true },
		)
	}, [])

	const surfaceDraftEditorOnMobile = useCallback(() => {
		if (!isMobile) return
		const state = useEditorStore.getState()
		const retained = getRetainedDatasetSurfaceTarget(state)
		if (!retained) return
		navigateToDraftEditor(retained.draft.publishChannel)
		state.selectMobileEntitySurface('dataset')
		closeMobileSidebar()
		openMobilePanel('edit')
		setMobilePanelSnap('half')
	}, [closeMobileSidebar, isMobile, navigateToDraftEditor, openMobilePanel, setMobilePanelSnap])

	const startNewDataset = useCallback(() => {
		const workspaceId = startNewDatasetWithOptions({ publishChannel: routePublishChannel })
		if (!workspaceId) return
		if (isMobile) surfaceDraftEditorOnMobile()
		else navigateToDraftEditor(routePublishChannel)
	}, [
		isMobile,
		navigateToDraftEditor,
		routePublishChannel,
		startNewDatasetWithOptions,
		surfaceDraftEditorOnMobile,
	])

	const ensureAiDatasetDraft = useCallback(
		(request?: DatasetDraftRequest) => {
			const state = useEditorStore.getState()
			if (!request?.forceNew && (state.activeGeoEditDraftId || state.features.length > 0)) {
				return state.activeWorkspaceId
			}
			return startNewDatasetWithOptions({
				publishChannel: routePublishChannel,
				chatSessionId: request?.chatSessionId ?? null,
				activate: request?.activate,
			})
		},
		[routePublishChannel, startNewDatasetWithOptions],
	)

	useEffect(() => registerDatasetDraftEnsurer(ensureAiDatasetDraft), [ensureAiDatasetDraft])

	const syncRouteToDraftChannel = useCallback(
		(publishChannel: PublishChannel | null) => {
			if (publishChannel?.kind === 'private-group') {
				if (privateGroupId !== publishChannel.id) {
					navigateToPrivateGroup(publishChannel.id)
				}
				return
			}
			if (publishChannel?.kind === 'field-session') {
				if (fieldSessionId !== publishChannel.id) {
					navigateToFieldSession(publishChannel.id)
				}
				return
			}
			if (privateGroupId || fieldSessionId) {
				navigateToUnscopedView('drafts')
			}
		},
		[
			fieldSessionId,
			navigateToFieldSession,
			navigateToPrivateGroup,
			navigateToUnscopedView,
			privateGroupId,
		],
	)

	const readActiveWorkspaceDraftChannel = useCallback((workspaceId: string) => {
		const state = useEditorStore.getState()
		if (state.activeWorkspaceId !== workspaceId) return null
		const workspace = state.workspaces[workspaceId]
		const draftId = workspace?.activeDraftId ?? state.activeGeoEditDraftId
		return draftId ? (state.geoEditDrafts[draftId]?.publishChannel ?? null) : null
	}, [])

	const handleSwitchWorkspace = useCallback(
		async (workspaceId: string, options?: { preserveMobileRoute?: boolean }) => {
			await switchWorkspaceFromView({
				workspaceId,
				options,
				isMobile,
				routePublishChannel,
				switchToWorkspace,
				readActiveWorkspaceDraftChannel,
				syncRouteToDraftChannel,
				surfaceDraftEditorOnMobile,
			})
		},
		[
			isMobile,
			readActiveWorkspaceDraftChannel,
			routePublishChannel,
			surfaceDraftEditorOnMobile,
			switchToWorkspace,
			syncRouteToDraftChannel,
		],
	)

	const handleAddDraftToWorkspace = useCallback(
		async (workspaceId: string) => {
			await createDraftInWorkspace(workspaceId, { publishChannel: routePublishChannel })
			syncRouteToDraftChannel(readActiveWorkspaceDraftChannel(workspaceId))
			if (readActiveWorkspaceDraftChannel(workspaceId)) surfaceDraftEditorOnMobile()
		},
		[
			createDraftInWorkspace,
			readActiveWorkspaceDraftChannel,
			routePublishChannel,
			surfaceDraftEditorOnMobile,
			syncRouteToDraftChannel,
		],
	)

	const handleLoadDraft = useCallback(
		(workspaceId: string, draftId: string) => {
			loadDraftInWorkspace(workspaceId, draftId)
			syncRouteToDraftChannel(readActiveWorkspaceDraftChannel(workspaceId))
			if (readActiveWorkspaceDraftChannel(workspaceId)) surfaceDraftEditorOnMobile()
		},
		[
			loadDraftInWorkspace,
			readActiveWorkspaceDraftChannel,
			surfaceDraftEditorOnMobile,
			syncRouteToDraftChannel,
		],
	)

	const handleDeleteDraft = useCallback(
		(workspaceId: string, draftId: string) => {
			const before = useEditorStore.getState()
			const workspace = before.workspaces[workspaceId]
			const deletingActiveDraft =
				before.activeWorkspaceId === workspaceId &&
				(workspace?.activeDraftId === draftId || before.activeGeoEditDraftId === draftId)
			deleteDraftInWorkspace(workspaceId, draftId)
			if (workspace?.activeDraftId === draftId) {
				void removeDraftEditingAccess(
					{ kind: 'dataset', workspaceId, title: workspace.label },
					accounts.active?.pubkey,
				)
			}
			if (!deletingActiveDraft) return
			syncRouteToDraftChannel(readActiveWorkspaceDraftChannel(workspaceId))
		},
		[deleteDraftInWorkspace, readActiveWorkspaceDraftChannel, syncRouteToDraftChannel],
	)

	const handleDeleteWorkspace = useCallback(
		async (workspaceId: string) => {
			const wasActive = useEditorStore.getState().activeWorkspaceId === workspaceId
			const deletionOwner = accounts.active?.pubkey
			await deleteWorkspace(workspaceId)
			void removeDraftEditingAccess({ kind: 'dataset', workspaceId, title: '' }, deletionOwner)
			if (!wasActive) return
			const nextWorkspaceId = useEditorStore.getState().activeWorkspaceId
			syncRouteToDraftChannel(
				nextWorkspaceId ? readActiveWorkspaceDraftChannel(nextWorkspaceId) : null,
			)
		},
		[deleteWorkspace, readActiveWorkspaceDraftChannel, syncRouteToDraftChannel],
	)

	const handleResolveDraftDestination = useCallback(
		(workspaceId: string, draftId: string, publishChannel: PublishChannel) => {
			const state = useEditorStore.getState()
			const workspace = state.workspaces[workspaceId]
			const draft = state.geoEditDrafts[draftId]
			if (!workspace || !draft || draft.sourceId !== workspace.sourceId) return
			if (draft.authoringIntent === 'propose' && publishChannel.kind !== 'public') {
				toast.error('Proposals target the original public Map. Choose Everyone or start a fork.')
				return
			}
			state.saveGeoEditDraft(draftId, { publishChannel })
			if (
				state.activeWorkspaceId === workspaceId &&
				(workspace.activeDraftId === draftId || state.activeGeoEditDraftId === draftId)
			) {
				syncRouteToDraftChannel(publishChannel)
			}
			toast.success('Draft audience set', {
				description:
					publishChannel.kind === 'public'
						? 'This draft can now be published publicly.'
						: publishChannel.kind === 'private-group'
							? 'This draft will be saved to the selected Circle.'
							: 'This draft will be shared with the selected Nearby session.',
			})
		},
		[syncRouteToDraftChannel],
	)

	const loadDatasetForCurrentChannel = useCallback(
		async (event: GeoDataset, options?: DatasetEditOptions) => {
			const privateWorkspaceId = privateWorkspaceIdForDataset(event)
			const nearbySessionId = fieldSessionIdForEvent(event.event)
			const publishChannel: PublishChannel = privateWorkspaceId
				? { kind: 'private-group', id: privateWorkspaceId }
				: nearbySessionId
					? { kind: 'field-session', id: nearbySessionId }
					: { kind: 'public' }
			const loaded = await loadDatasetForEditing(event, { ...options, publishChannel })
			if (loaded && options?.intent) {
				useEditorStore.getState().selectMobileEntitySurface('dataset')
				if (options.intent === 'fork') {
					navigateToRoute('/edit')
				} else if (privateWorkspaceId) {
					navigateToRoute(`/circle/${encodeURIComponent(privateWorkspaceId)}/edit`)
				} else if (nearbySessionId) {
					navigateToRoute(`/nearby/${encodeURIComponent(nearbySessionId)}/edit`)
				} else {
					const naddr = nip19.naddrEncode({
						kind: event.kind,
						pubkey: event.pubkey,
						identifier: event.datasetId,
					})
					navigateToRoute(`/map/${naddr}/edit`)
				}
			}
			return loaded
		},
		[loadDatasetForEditing],
	)

	const activeDatasetKey = useMemo(
		() => (activeDataset ? getDatasetKey(activeDataset) : null),
		[activeDataset, getDatasetKey],
	)

	useEffect(
		() =>
			registerChatMapPreparer(async (event, fork) => {
				const privateId = privateWorkspaceIdForDataset(event)
				const nearbyId = fieldSessionIdForEvent(event.event)
				const intent = fork ? 'fork' : event.pubkey === accounts.active?.pubkey ? 'edit' : 'propose'
				const loaded = await loadDatasetForEditing(event, {
					activate: false,
					intent,
					publishChannel: privateId
						? { kind: 'private-group', id: privateId }
						: nearbyId
							? { kind: 'field-session', id: nearbyId }
							: { kind: 'public' },
				})
				if (!loaded)
					throw new Error(
						'This map could not be added. Private maps from another author require an explicit copy.',
					)
				const sourceId = mapDraftSourceId(getDatasetKey(event), intent)
				const workspace = Object.values(useEditorStore.getState().workspaces).find(
					(item) => item.sourceId === sourceId,
				)
				if (!workspace?.activeDraftId) throw new Error('The map draft is unavailable.')
				return workspace.id
			}),
		[loadDatasetForEditing, getDatasetKey],
	)

	const activeDatasetMatchesDraftChannel = useMemo(() => {
		if (!activeDataset || !activeDraftPublishChannel) return false
		return publishChannelMatchesDatasetScope(activeDraftPublishChannel, {
			privateGroupId: privateWorkspaceIdForDataset(activeDataset) ?? undefined,
			fieldSessionId: fieldSessionIdForEvent(activeDataset.event) ?? undefined,
		})
	}, [activeDataset, activeDraftPublishChannel])
	const materializedFork =
		activeMapDraft?.authoringIntent === 'fork' && Boolean(activeMapDraft.sourceDataset)
	const draftSourceNeedsResolution = Boolean(
		activeDraftPublishChannel &&
			activeWorkspaceDatasetKey &&
			(activeDatasetKey !== activeWorkspaceDatasetKey ||
				(!materializedFork && !activeDatasetMatchesDraftChannel)),
	)
	const draftSourceIdentityPending = draftSourceNeedsResolution && !materializedFork
	const draftSourceCandidates = useMemo(() => {
		if (materializedFork) return [...geoEvents, ...privateGeoEvents, ...fieldGeoEvents]
		if (activeDraftPublishChannel?.kind === 'private-group') return privateGeoEvents
		if (activeDraftPublishChannel?.kind === 'field-session') return fieldGeoEvents
		if (activeDraftPublishChannel?.kind === 'public') return geoEvents
		return []
	}, [activeDraftPublishChannel, fieldGeoEvents, geoEvents, privateGeoEvents, materializedFork])

	useEffect(() => {
		if (!activeWorkspaceDatasetKey || !draftSourceNeedsResolution) return
		const sourceDataset = draftSourceCandidates.find((event) =>
			materializedFork
				? event.event.id === activeMapDraft?.sourceDataset?.eventId
				: getDatasetKey(event) === activeWorkspaceDatasetKey,
		)
		if (!sourceDataset) return
		setActiveDataset(sourceDataset)
		setIsDirty(true)
	}, [
		activeWorkspaceDatasetKey,
		draftSourceCandidates,
		draftSourceNeedsResolution,
		materializedFork,
		activeMapDraft?.sourceDataset?.eventId,
		getDatasetKey,
		setActiveDataset,
		setIsDirty,
	])

	// Publish channel handlers (private group + field session + public)
	const publishPrivateDataset = useCallback(
		async (collection: FeatureCollection, options?: { datasetId?: string; name?: string }) => {
			if (!privateWorkspaceRuntime || !authoringPrivateGroupId) {
				throw new Error('The Circle is not available in this browser profile')
			}
			const envelope = await privateWorkspaceRuntime.perform((service) =>
				service.sendDataset(authoringPrivateGroupId, collection, options),
			)
			const workspace = privateWorkspaceRuntime
				.getSnapshot()
				.workspaces.find((item) => item.workspaceId === authoringPrivateGroupId)
			const dataset = workspace
				? projectPrivateWorkspaceDatasets(workspace).find((item) => item.event.id === envelope.id)
				: undefined
			if (!dataset) throw new Error('The encrypted Map could not be opened after saving')
			return dataset
		},
		[privateWorkspaceRuntime, authoringPrivateGroupId],
	)

	const publishFieldDataset = useCallback(
		async (
			collection: FeatureCollection,
			options?: { datasetId?: string; name?: string; previous?: GeoDataset },
		) => {
			if (!authoringFieldSession || !authoringFieldSessionId) {
				throw new Error('Nearby is not available on this device')
			}
			if (authoringFieldSession.role === 'participant' && !authoringFieldSession.allowPeerWrites) {
				throw new Error('This Nearby session is read-only on participant phones')
			}
			const signer = accounts.signer
			if (!signer) throw new Error('Sign in before saving nearby geometry')

			let factory = fieldSessionDatasetFactory(
				collection,
				authoringFieldSessionId,
				options?.previous,
			)
			if (options?.datasetId && !options.previous) {
				factory = factory.modifyPublicTags((tags) => [
					...tags.filter((tag) => tag[0] !== 'd'),
					['d', options.datasetId as string],
				])
			}
			const signed = (await factory.sign(signer)) as NostrEvent
			if (fieldSessionIdForEvent(signed) !== authoringFieldSessionId) {
				throw new Error('The Nearby Map lost its session scope before signing')
			}
			await fieldTransport.publishEvent(signed)
			return castEvent(signed, GeoDataset, eventStore)
		},
		[authoringFieldSession, authoringFieldSessionId, fieldTransport.publishEvent],
	)

	const publishing = usePublishing({
		currentUserPubkey: currentUserPubkey ?? undefined,
		getDatasetName,
		getDatasetKey,
		groups,
		resolvedCollectionResolver,
		navigateTo,
		encodeGeoEventNaddr,
		privateWorkspaceId: authoringPrivateGroupId,
		publishPrivateDataset:
			authoringPrivateGroupId && authoringPrivateWorkspace && privateWorkspaceRuntime
				? publishPrivateDataset
				: undefined,
		fieldSessionId: authoringFieldSessionId,
		publishFieldDataset:
			authoringFieldSessionId && authoringFieldSessionWritable ? publishFieldDataset : undefined,
		publishBoundaryResolved:
			authoringPublishChannel.kind !== 'unresolved' && !draftSourceIdentityPending,
		publishBoundaryMessage:
			authoringPublishChannel.kind === 'unresolved'
				? 'Choose where to publish this legacy draft.'
				: draftSourceIdentityPending
					? 'Wait for Earthly to restore the original Map before publishing this draft.'
					: undefined,
	})
	const {
		authoringIntent: mapAuthoringIntent,
		handleDeleteDataset,
		buildCollectionFromEditor,
	} = publishing

	const handleBlobUploadComplete = useCallback(
		(result: { sha256: string; url: string; size: number }) => {
			const newRef = {
				id: crypto.randomUUID(),
				scope: 'collection' as const,
				url: result.url,
				sha256: result.sha256,
				size: result.size,
				mimeType: 'application/geo+json',
				status: 'ready' as const,
			}
			useEditorStore
				.getState()
				.setBlobReferences([...useEditorStore.getState().blobReferences, newRef])
		},
		[],
	)

	const memoizedFeatureCollection = useMemo(() => {
		if (viewMode !== 'edit') return null
		return buildCollectionFromEditor()
	}, [buildCollectionFromEditor, viewMode])

	const openDraftEditor = useCallback(
		async (workspaceId?: string): Promise<boolean> => {
			const initialState = useEditorStore.getState()
			const plan = resolveDraftEditorOpenPlan(initialState, workspaceId, isMobile)
			if (!plan) {
				toast.error(
					workspaceId
						? 'This Thread has no retained Map draft to open.'
						: 'No retained Map draft is available to open.',
				)
				return false
			}

			try {
				const retainedDraft = getRetainedDatasetSurfaceTarget(initialState, plan.workspaceId)?.draft
				if (
					plan.switchWorkspace ||
					initialState.activeGeoEditDraftId !== retainedDraft?.id ||
					initialState.pendingHydratedDraftId === retainedDraft?.id
				) {
					await switchToWorkspace(plan.workspaceId)
				}

				const state = useEditorStore.getState()
				if (
					state.activeWorkspaceId !== plan.workspaceId ||
					(state.pendingHydratedDraftId != null &&
						state.pendingHydratedDraftId === state.activeGeoEditDraftId) ||
					!getRetainedDatasetSurfaceTarget(state, plan.workspaceId)
				) {
					toast.error('The Thread\u2019s Map draft could not be opened.')
					return false
				}

				const activated = state.activateMobileEntitySurface('dataset', {
					inspector: state.inspectionSubject != null,
					dataset: true,
					story: false,
					context: false,
					sighting: false,
					beacon: false,
				})
				if (!activated) return false
				ensureActiveDraftMapPresentation(useEditorStore.getState(), { reveal: true })

				if (!plan.navigateToEditRoute) {
					closeMobileSidebar()
					openMobilePanel('edit')
					setMobilePanelSnap('half')
				}
				const channel = getRetainedDatasetSurfaceTarget(state, plan.workspaceId)?.draft
					.publishChannel
				navigateToRoute(
					channel?.kind === 'private-group'
						? `/circle/${encodeURIComponent(channel.id)}/edit`
						: channel?.kind === 'field-session'
							? `/nearby/${encodeURIComponent(channel.id)}/edit`
							: '/edit',
					{ preserveThread: true },
				)
				return true
			} catch {
				toast.error('The Thread\u2019s Map draft could not be opened.')
				return false
			}
		},
		[closeMobileSidebar, isMobile, openMobilePanel, setMobilePanelSnap, switchToWorkspace],
	)

	useEffect(
		() =>
			registerChatWorkspaceOpener(async (workspaceId) => {
				if (!(await openDraftEditor(workspaceId)))
					throw new Error('This map draft could not be opened.')
			}),
		[openDraftEditor],
	)
	useEffect(
		() =>
			registerMapDraftActions({
				discard: handleDeleteDraft,
				view: async (workspaceId) => {
					if (!(await openDraftEditor(workspaceId)))
						throw new Error('This map draft could not be opened.')
					const state = useEditorStore.getState()
					const draftId = state.workspaces[workspaceId]?.activeDraftId
					const draftFeatures = draftId ? state.geoEditDrafts[draftId]?.features : null
					if (!draftFeatures?.length) return
					const { bbox } = await import('@turf/turf')
					const bounds = bbox({ type: 'FeatureCollection', features: draftFeatures })
					if (bounds.length === 4 && bounds.every(Number.isFinite))
						handleZoomToBounds(bounds as [number, number, number, number])
				},
			}),
		[handleDeleteDraft, openDraftEditor, handleZoomToBounds],
	)

	const zoomToDraft = useCallback(async () => {
		const drawn = (features ?? []).filter((feature) => feature.geometry !== null)
		if (drawn.length === 0) {
			if (activeDataset) zoomToDataset(activeDataset)
			return
		}
		try {
			const turf = await import('@turf/turf')
			const bbox = turf.bbox({ type: 'FeatureCollection', features: drawn })
			if (Array.isArray(bbox) && bbox.length === 4 && bbox.every((v) => Number.isFinite(v))) {
				handleZoomToBounds(bbox as [number, number, number, number])
			}
		} catch {
			// bbox calc failed — keep the current camera.
		}
	}, [features, activeDataset, zoomToDataset, handleZoomToBounds])

	// Publish destination & audience controls
	const destinationContextCoordinate =
		authoringPublishChannel.kind === 'public'
			? activeDraftPublishChannel
				? (activeDatasetContextRefs[0] ?? null)
				: (contextCoordinate ?? null)
			: null
	const destinationContext = useMemo(
		() =>
			destinationContextCoordinate
				? (mapContextEvents.find(
						(context) => getContextCoordinate(context) === destinationContextCoordinate,
					) ?? null)
				: null,
		[destinationContextCoordinate, mapContextEvents],
	)
	const destinationContextNaddr = useMemo(
		() =>
			resolveContextNaddrFromCoordinate(
				destinationContext,
				destinationContextCoordinate,
				encodeContextNaddr,
			),
		[destinationContext, destinationContextCoordinate, encodeContextNaddr],
	)
	const currentDestination = useMemo(
		() =>
			buildCurrentAuthoringDestination({
				authoringPublishChannel,
				authoringPrivateWorkspace,
				authoringFieldSession,
				authoringFieldSessionWritable,
				destinationContextCoordinate,
				destinationContext,
				activeDatasetContextRefCount: activeDatasetContextRefs.length,
			}),
		[
			authoringPublishChannel,
			authoringPrivateWorkspace,
			authoringFieldSession,
			authoringFieldSessionWritable,
			destinationContextCoordinate,
			destinationContext,
			activeDatasetContextRefs.length,
		],
	)
	const selectedAudienceId = publishChannelOptionId(authoringPublishChannel)
	const publishAudienceOptions = useMemo<PublishAudienceOption[]>(() => {
		if (!activeDraftPublishChannel || mapAuthoringIntent === 'propose') return []
		const options = localDraftDestinationOptions.map((option) => ({ ...option }))
		if (
			selectedAudienceId &&
			!options.some((option) => option.id === selectedAudienceId) &&
			authoringPublishChannel.kind !== 'unresolved'
		) {
			options.push({
				id: selectedAudienceId,
				label: currentDestination.label,
				publishChannel: authoringPublishChannel,
			})
		}
		return options
	}, [
		activeDraftPublishChannel,
		authoringPublishChannel,
		currentDestination.label,
		localDraftDestinationOptions,
		selectedAudienceId,
		mapAuthoringIntent,
	])

	const handleAudienceChange = useCallback(
		(publishChannel: PublishChannel) => {
			const state = useEditorStore.getState()
			const draftId = state.activeGeoEditDraftId
			if (!draftId || !state.geoEditDrafts[draftId]) return
			if (
				state.geoEditDrafts[draftId]?.authoringIntent === 'propose' ||
				mapAuthoringIntent === 'propose'
			) {
				toast.error(
					'A proposal stays with the original Map. Start a fork to choose another audience.',
				)
				return
			}
			state.saveGeoEditDraft(draftId, { publishChannel })
			syncRouteToDraftChannel(publishChannel)
			const optionId = publishChannelOptionId(publishChannel)
			const option = localDraftDestinationOptions.find((candidate) => candidate.id === optionId)
			toast.success('Audience updated', {
				description: option ? `This working copy is now for ${option.label}.` : undefined,
			})
		},
		[localDraftDestinationOptions, syncRouteToDraftChannel, mapAuthoringIntent],
	)

	const openCurrentDestination = useCallback(() => {
		if (currentDestination.kind === 'unresolved') {
			navigateToUnscopedView('drafts')
			if (isMobile) selectMobileSidebarDestination('drafts')
			return
		}
		if (currentDestination.kind === 'private-group') {
			navigateToPrivateGroup(currentDestination.target.id)
			if (isMobile) selectMobileSidebarDestination('private-groups')
			return
		}
		if (currentDestination.kind === 'field-session') {
			navigateToFieldSession(currentDestination.target.id)
			if (isMobile) selectMobileSidebarDestination('field-sessions')
			return
		}
		if (currentDestination.kind === 'public-context' && destinationContextNaddr) {
			navigateToContext(destinationContextNaddr, 'contexts')
			if (isMobile) selectMobileSidebarDestination('contexts')
			return
		}
		navigateToView('contexts')
		if (isMobile) selectMobileSidebarDestination('contexts')
	}, [
		currentDestination,
		destinationContextNaddr,
		isMobile,
		navigateToContext,
		navigateToFieldSession,
		navigateToPrivateGroup,
		navigateToUnscopedView,
		navigateToView,
		selectMobileSidebarDestination,
	])

	const leaveCurrentDestination = useCallback(() => {
		if (
			currentDestination.kind === 'private-group' ||
			currentDestination.kind === 'field-session' ||
			currentDestination.kind === 'unresolved'
		) {
			if (activeDraftPublishChannel) {
				tearDownEditSession()
				toast.success('Draft retained in Local drafts')
			}
			navigateToUnscopedView('datasets')
			if (isMobile) {
				closeMobileSidebar()
				setMobilePanelOpen(false)
			}
			return
		}

		if (currentDestination.kind === 'public-context') {
			setActiveDatasetContextRefs([])
			if (contextNaddr) clearContextScope()
			if (focusedType === 'mapcontext') clearFocus()
		}
	}, [
		activeDraftPublishChannel,
		clearContextScope,
		clearFocus,
		closeMobileSidebar,
		contextNaddr,
		currentDestination,
		focusedType,
		isMobile,
		navigateToUnscopedView,
		setActiveDatasetContextRefs,
		setMobilePanelOpen,
		tearDownEditSession,
	])

	// Clipboard GeoJSON paste
	const handlePaste = useCallback(
		async (e: ClipboardEvent) => {
			if (!editor) return
			const target = e.target
			if (
				target instanceof HTMLInputElement ||
				target instanceof HTMLTextAreaElement ||
				(target instanceof HTMLElement && target.isContentEditable)
			) {
				return
			}
			const text = e.clipboardData?.getData('text/plain')
			const candidate = getGeoJsonPasteCandidate(text)
			if (!candidate) return

			try {
				const json = JSON.parse(candidate)
				const collection = ensureFeatureCollection(json)
				const newFeatures = collection.features.map((f) => {
					const featureId = f.id != null ? String(f.id) : crypto.randomUUID()
					const { name, description, meta, featureId: _, ...restProperties } = f.properties || {}

					return {
						...f,
						id: featureId,
						properties: {
							name: name ?? f.properties?.name,
							description: description ?? f.properties?.description,
							meta: 'feature',
							featureId,
							customProperties: Object.keys(restProperties).length > 0 ? restProperties : undefined,
						},
					}
				})
				createAuthoring(editor).writeGeoJSON(newFeatures as EditorFeature[], { replace: false })
			} catch (error) {
				console.error('Failed to paste GeoJSON:', error)
			}
		},
		[editor],
	)

	useEffect(() => {
		document.addEventListener('paste', handlePaste)
		return () => {
			document.removeEventListener('paste', handlePaste)
		}
	}, [handlePaste])

	// Export / Import (preserving dynamic ./shapefile & ./csvImport code splits)
	const exportGeoJSON = useCallback(() => {
		const geojson = buildCollectionFromEditor()
		if (!geojson) return

		const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/json' })
		const url = URL.createObjectURL(blob)
		const a = document.createElement('a')
		a.href = url
		a.download = 'features.geojson'
		a.click()
		URL.revokeObjectURL(url)
	}, [buildCollectionFromEditor])

	const exportSHP = useCallback(async () => {
		const collection = buildCollectionFromEditor()
		if (!collection) return

		try {
			const { exportShapefile } = await import('../shapefile')
			const { blob, skippedCount, downloadName } = await exportShapefile(collection, 'features')
			const url = URL.createObjectURL(blob)
			const a = document.createElement('a')
			a.href = url
			a.download = downloadName
			a.click()
			URL.revokeObjectURL(url)

			if (skippedCount > 0) {
				toast.warning(`Exported SHP ZIP. Skipped ${skippedCount} unsupported feature(s).`)
			} else {
				toast.success('Exported SHP ZIP.')
			}
		} catch (error) {
			console.error('Failed to export SHP:', error)
			toast.error(error instanceof Error ? error.message : 'Failed to export SHP.')
		}
	}, [buildCollectionFromEditor])

	const handleImport = useCallback(
		async (file: File) => {
			if (!editor) return

			const extension = file.name.split('.').pop()?.toLowerCase()
			try {
				let collection: GeoJSON.FeatureCollection
				let importSource = 'geojson'

				if (extension === 'zip' || extension === 'shp') {
					const { importShapefile } = await import('../shapefile')
					collection = await importShapefile(file)
					importSource = 'shapefile'
				} else if (extension === 'csv' || extension === 'tsv') {
					const { importCsvAsFeatureCollection } = await import('../csvImport')
					collection = await importCsvAsFeatureCollection(file)
					importSource = 'csv'
				} else if (extension === 'geojson' || extension === 'json') {
					const json = JSON.parse(await file.text())
					collection = ensureFeatureCollection(json)
				} else {
					toast.error('Unsupported import format. Use GeoJSON, CSV/TSV, zipped SHP, or .shp.')
					return
				}

				const newFeatures = collection.features.map((feature) =>
					toEditorFeature(feature, importSource),
				)

				createAuthoring(editor).writeGeoJSON(newFeatures as EditorFeature[], { replace: false })

				const meta = extractCollectionMeta(collection)
				if (!meta.name) {
					meta.name = file.name.replace(/\.[^.]+$/, '')
				}
				if (meta) setCollectionMeta(meta)
				toast.success(`Imported ${newFeatures.length} feature(s) from ${file.name}.`)
			} catch (e) {
				console.error('Failed to import file:', e)
				toast.error(e instanceof Error ? e.message : 'Failed to import file.')
			}
		},
		[editor, setCollectionMeta],
	)

	// Maplet host actions
	const handleCopyMaplet = useCallback(
		(instanceId: string, featureIds?: string[]) => {
			if (!editor) {
				toast.error('The map editor is still loading.')
				return
			}
			const instance = maplets.instances.find((candidate) => candidate.id === instanceId)
			if (!instance) return
			const collection = copyMapletSnapshot(
				instance.collection,
				{
					instanceId,
					title: instance.title,
					...instance.artifact.identity,
					publisher: instance.artifact.manifest?.event.pubkey,
					manifestId: instance.artifact.manifest?.event.id,
					updatedAt: instance.updatedAt,
				},
				featureIds,
			)
			if (collection.features.length === 0) {
				toast.error('Select geometry to copy.')
				return
			}
			const workspaceId = startNewDatasetWithOptions({ publishChannel: routePublishChannel })
			if (!workspaceId) return
			createAuthoring(editor).writeGeoJSON(
				collection.features.map((feature) => toEditorFeature(feature, 'maplet')),
				{ replace: false },
			)
			setCollectionMeta({
				...useEditorStore.getState().collectionMeta,
				name: `${instance.title} — snapshot`,
				description:
					'Independent geometry copied from a Maplet. Source attribution is retained on each feature. Review and edit before publishing.',
			})
			if (isMobile) surfaceDraftEditorOnMobile()
			else navigateToDraftEditor(routePublishChannel)
			toast.success(`Copied ${collection.features.length} feature(s) into a new draft.`)
		},
		[
			editor,
			maplets.instances,
			startNewDatasetWithOptions,
			routePublishChannel,
			setCollectionMeta,
			isMobile,
			surfaceDraftEditorOnMobile,
			navigateToDraftEditor,
		],
	)

	const handleFitMaplet = useCallback(
		(instanceId: string) => {
			const instance = maplets.instances.find((candidate) => candidate.id === instanceId)
			if (!instance) return
			const bounds = instance.collection.features.flatMap((feature) => {
				const featureBounds = feature.geometry ? bboxFromGeometry(feature.geometry) : null
				return featureBounds ? [featureBounds] : []
			})
			if (bounds.length)
				handleZoomToBounds([
					Math.min(...bounds.map((b) => b[0])),
					Math.min(...bounds.map((b) => b[1])),
					Math.max(...bounds.map((b) => b[2])),
					Math.max(...bounds.map((b) => b[3])),
				])
		},
		[maplets.instances, handleZoomToBounds],
	)

	const handleSelectMapletFeature = useCallback(
		(instanceId: string, featureId: string) => {
			maplets.selectFeature(instanceId, featureId)
			const feature = maplets.instances
				.find((instance) => instance.id === instanceId)
				?.collection.features.find((candidate) => String(candidate.id) === featureId)
			const bbox = feature?.geometry ? bboxFromGeometry(feature.geometry) : null
			if (bbox) setFocusedMapGeometry({ bbox })
			navigateToRoute('/browse/maplets')
			if (isMobile) setMobilePanelOpen(true)
		},
		[maplets.selectFeature, maplets.instances, setFocusedMapGeometry, isMobile, setMobilePanelOpen],
	)

	const handleInspectMaplet = useCallback(
		(id: string) => {
			maplets.openWorkspace(id)
			navigateToRoute('/browse/maplets')
			if (isMobile) setMobilePanelOpen(true)
		},
		[maplets.openWorkspace, isMobile, setMobilePanelOpen],
	)

	useEffect(() => {
		maplets.setHostActions({
			copy: handleCopyMaplet,
			fit: handleFitMaplet,
			select: handleSelectMapletFeature,
		})
	}, [maplets.setHostActions, handleCopyMaplet, handleFitMaplet, handleSelectMapletFeature])

	// OSM query hook
	const osmQuery = useOsmQuery(mapRef, editor)

	// Context editor
	const contextEditor = useContextEditor({
		isMobile,
		ensureInfoPanelVisible,
		encodeContextNaddr,
		navigateTo,
		navigateToView,
		clearFocus,
		loadDatasetForEditing: loadDatasetForCurrentChannel,
		startNewDataset,
		switchToWorkspace: handleSwitchWorkspace,
		handleInspectDataset,
	})

	const handleDatasetSelect = useCallback(
		(event: GeoDataset, options?: DatasetEditOptions) => {
			contextEditor.handleLoadDatasetForEditing(event, options)
		},
		[contextEditor.handleLoadDatasetForEditing],
	)

	const handleProposalAccepted = useCallback(
		(dataset: GeoDataset) => {
			setViewModeState('view')
			setViewDatasetState(dataset)
		},
		[setViewModeState, setViewDatasetState],
	)

	const handleClear = useCallback(() => {
		if (!editor) return
		const all = editor.getAllFeatures()
		editor.deleteFeatures(all.map((f) => f.id))
		setSelectedFeatureIds([])
	}, [editor, setSelectedFeatureIds])

	const onDeleteDataset = useCallback(
		async (event: GeoDataset) => {
			const key = getDatasetKey(event)
			setDeletingKey(key)
			try {
				await handleDeleteDataset(event, tearDownEditSession)
			} finally {
				setDeletingKey(null)
			}
		},
		[getDatasetKey, handleDeleteDataset, tearDownEditSession],
	)

	const onDeleteContext = useCallback(
		async (context: MapContext) => {
			if (!accounts.signer) {
				toast.error('No active account.')
				return
			}

			const contextId = getContextKey(context)
			if (!contextId) {
				toast.error('Atlas is missing a d tag and cannot be deleted.')
				return
			}

			const targetCoordinate = context.contextCoordinate
			setDeletingKey(`context:${contextId}`)
			try {
				const signer = accounts.signer
				if (!signer) throw new Error('No active account')
				await deleteMapContext(context.event, signer)
				if (targetCoordinate) removeMapStackEntry(`context:${targetCoordinate}`)

				const viewedContext = useEditorStore.getState().viewContext
				const viewedContextId = viewedContext ? getContextKey(viewedContext) : null
				if (viewedContextId === contextId) {
					exitViewMode()
				}
				if (targetCoordinate && contextCoordinate === targetCoordinate) {
					clearContextScope()
				}

				toast.success(`Deleted "${context.context.name || context.contextId || 'Atlas'}".`)
			} catch (error) {
				console.error('Failed to delete context', error)
				toast.error('Failed to delete Atlas. Check console for details.')
			} finally {
				setDeletingKey(null)
			}
		},
		[getContextKey, exitViewMode, clearContextScope, contextCoordinate, removeMapStackEntry],
	)

	// Story editor
	const storyEditor = useStoryEditor({
		isMobile,
		ensureInfoPanelVisible,
		encodeStoryNaddr,
		navigateTo: navigateToEntityFocus,
		navigateToView,
		clearFocus,
	})
	const { storyEditorMode, storyEditorRevealNonce, editingStory } = storyEditor

	const consumedStoryRevealNonceRef = useRef(0)
	useEffect(() => {
		if (!isMobile || storyEditorMode === 'none') {
			consumedStoryRevealNonceRef.current = storyEditorRevealNonce
			return
		}
		if (
			!storyEditorRevealNonce ||
			consumedStoryRevealNonceRef.current === storyEditorRevealNonce ||
			route.sidebarView !== 'stories' ||
			(storyEditorMode === 'create'
				? route.focusType !== 'none'
				: !(
						route.focusType === 'story' &&
						route.edit &&
						editingStory &&
						encodeStoryNaddr(editingStory) === route.naddr
					))
		)
			return
		consumedStoryRevealNonceRef.current = storyEditorRevealNonce
		const state = useEditorStore.getState()
		state.selectMobileEntitySurface('story')
		state.openMobilePanel('edit')
	}, [
		isMobile,
		route.sidebarView,
		route.focusType,
		route.edit,
		route.naddr,
		storyEditorMode,
		storyEditorRevealNonce,
		editingStory,
		encodeStoryNaddr,
	])

	const [foregroundStoryEditor, setForegroundStoryEditor] = useState<{
		owner: 'desktop' | 'mobile'
		draftKey: string
		account: string | null
	} | null>(null)
	const handleDesktopStoryEditorActiveChange = useCallback(
		(draftKey: string, active: boolean) => {
			setForegroundStoryEditor((current) =>
				active
					? { owner: 'desktop', draftKey, account: currentUserPubkey ?? null }
					: current?.owner === 'desktop' && current.draftKey === draftKey
						? null
						: current,
			)
		},
		[currentUserPubkey],
	)
	const handleMobileStoryEditorActiveChange = useCallback(
		(draftKey: string, active: boolean) => {
			setForegroundStoryEditor((current) =>
				active
					? { owner: 'mobile', draftKey, account: currentUserPubkey ?? null }
					: current?.owner === 'mobile' && current.draftKey === draftKey
						? null
						: current,
			)
		},
		[currentUserPubkey],
	)
	const selectedStoryDraftKey = useSyncExternalStore(
		subscribeStoryEditorOpenRequests,
		() => getStoryEditorTarget()?.draftKey ?? null,
		() => null,
	)
	const retainedStoryDraftKey =
		storyEditorMode !== 'none' ? (selectedStoryDraftKey ?? editingStory?.dTag ?? 'new-story') : null
	const storyAuthoringKey =
		foregroundStoryEditor?.draftKey === retainedStoryDraftKey &&
		foregroundStoryEditor.account === (currentUserPubkey ?? null) &&
		foregroundStoryEditor.owner === (isMobile ? 'mobile' : 'desktop')
			? retainedStoryDraftKey
			: null

	const handleDeleteStory = useCallback(
		async (story: Article) => {
			const signer = accounts.signer
			if (!signer) {
				toast.error('No active account.')
				return
			}
			const storyKey = story.dTag ?? story.id
			if (!storyKey) {
				toast.error('Story is missing a d tag and cannot be deleted.')
				return
			}
			setDeletingKey(`story:${storyKey}`)
			try {
				await deleteStory(story.event, signer)
				const viewedStory = useEditorStore.getState().viewStory
				const viewedKey = viewedStory ? (viewedStory.dTag ?? viewedStory.id) : null
				if (viewedKey === storyKey) {
					exitViewMode()
				}
				toast.success(`Deleted "${story.article.title || 'story'}".`)
			} catch (error) {
				console.error('Failed to delete story', error)
				toast.error('Failed to delete story. Check console for details.')
			} finally {
				setDeletingKey(null)
			}
		},
		[exitViewMode],
	)

	// Sighting create/edit + map-first pin-drop
	const armSightingPlacement = useCallback(() => {
		sightingPlacementArmedRef.current = true
		editor?.setTouchTapDrawEnabled(true)
		editor?.setTransientDrawingVisible(true)
		editor?.setInteractionEnabled(true)
		editor?.setMode('draw_point')
	}, [editor])

	const disarmSightingPlacement = useCallback(() => {
		sightingPlacementArmedRef.current = false
		editor?.setTouchTapDrawEnabled(false)
		editor?.setTransientDrawingVisible(false)
		editor?.setInteractionEnabled(false)
		if (editor && editor.getMode() !== 'select') editor.setMode('select')
	}, [editor])

	const sightingEditor = useSightingEditor({
		isMobile,
		ensureInfoPanelVisible,
		navigateToView,
		navigateTo: navigateToEphemeralInspectFocus,
		encodeSightingNaddr,
		clearFocus,
		armPlacement: armSightingPlacement,
		disarmPlacement: disarmSightingPlacement,
	})
	const {
		sightingEditorMode,
		viewSighting,
		placedGeometry: placedSightingGeometry,
		placementArmed: sightingPlacementArmed,
		rearmPlacement: rearmSightingPlacement,
		clearSightingEditorModes,
		handleGeometryPlaced,
		cancelPlacement: cancelSightingPlacement,
	} = sightingEditor

	useEffect(() => {
		sightingPlacementArmedRef.current = sightingPlacementArmed
	}, [sightingPlacementArmed])

	useEffect(() => {
		if (!editor || !sightingPlacementArmed || (isMobile && mobileEntitySurface !== 'sighting')) {
			return
		}
		sightingPlacementArmedRef.current = true
		editor.setTouchTapDrawEnabled(true)
		editor.setTransientDrawingVisible(true)
		editor.setInteractionEnabled(true)
		if (editor.getMode() !== 'draw_point') editor.setMode('draw_point')
	}, [editor, isMobile, mobileEntitySurface, sightingPlacementArmed])

	useEffect(() => {
		if (!editor) return
		const handleCreate = (event: EditorEvent) => {
			if (!sightingPlacementArmedRef.current) return
			const feature = event.features?.[0]
			if (!feature?.geometry) return
			if (
				feature.geometry.type !== 'Point' &&
				feature.geometry.type !== 'LineString' &&
				feature.geometry.type !== 'Polygon'
			) {
				return
			}
			sightingPlacementArmedRef.current = false
			handleGeometryPlaced(feature.geometry)
			try {
				if (feature.id) editor.deleteFeature(feature.id)
			} catch {
				// best-effort cleanup
			}
		}
		editor.on('create', handleCreate)
		return () => {
			editor.off('create', handleCreate)
		}
	}, [editor, handleGeometryPlaced])

	useEffect(() => {
		if (!sightingPlacementArmed) return
		const onKey = (event: KeyboardEvent) => {
			if (event.key === 'Escape') cancelSightingPlacement()
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [sightingPlacementArmed, cancelSightingPlacement])

	const handleDeleteSighting = useCallback(
		async (sighting: TemporalSighting) => {
			const signer = accounts.signer
			if (!signer) {
				toast.error('No active account.')
				return
			}
			const sightingKey = sighting.dTag ?? sighting.id
			if (!sightingKey) {
				toast.error('Sighting is missing a d tag and cannot be deleted.')
				return
			}
			setDeletingKey(`sighting:${sightingKey}`)
			try {
				await deleteSighting(sighting.event, signer)
				if (viewSighting && (viewSighting.dTag ?? viewSighting.id) === sightingKey) {
					clearSightingEditorModes()
					exitViewMode()
				}
				toast.success(`Deleted "${sighting.sighting.title || 'sighting'}".`)
			} catch (error) {
				console.error('Failed to delete sighting', error)
				toast.error('Failed to delete sighting. Check console for details.')
			} finally {
				setDeletingKey(null)
			}
		},
		[exitViewMode, viewSighting, clearSightingEditorModes],
	)

	const handleDrawSightingArea = useCallback(() => {
		rearmSightingPlacement()
		sightingPlacementArmedRef.current = true
		editor?.setTouchTapDrawEnabled(true)
		editor?.setTransientDrawingVisible(true)
		editor?.setInteractionEnabled(true)
		editor?.setMode('draw_polygon')
	}, [editor, rearmSightingPlacement])

	const sightingPlacementActive = sightingEditorMode === 'create' && placedSightingGeometry == null
	const prevSightingPlacementRef = useRef(false)
	useEffect(() => {
		if (!isMobile) {
			prevSightingPlacementRef.current = sightingPlacementActive
			return
		}
		const wasActive = prevSightingPlacementRef.current
		prevSightingPlacementRef.current = sightingPlacementActive
		if (!wasActive && sightingPlacementActive) {
			setMobilePanelOpen(false)
		} else if (wasActive && !sightingPlacementActive && placedSightingGeometry != null) {
			openMobilePanel('edit')
			setMobilePanelSnap('half')
		}
	}, [
		isMobile,
		sightingPlacementActive,
		placedSightingGeometry,
		openMobilePanel,
		setMobilePanelOpen,
		setMobilePanelSnap,
	])

	// Live Beacon controller & follow mode
	const beaconController = useBeaconController({
		ensureInfoPanelVisible,
		navigateToView,
		navigateTo: navigateToEphemeralInspectFocus,
		encodeBeaconNaddr,
		clearFocus,
	})
	const { session: beaconSession, viewBeacon } = beaconController

	const [followingBeaconKey, setFollowingBeaconKey] = useState<string | null>(null)
	const viewBeaconKey = viewBeacon ? (viewBeacon.dTag ?? viewBeacon.id) : null
	const isFollowingBeacon = !!followingBeaconKey && followingBeaconKey === viewBeaconKey
	const toggleFollowBeacon = useCallback(() => {
		setFollowingBeaconKey((current) =>
			current && current === viewBeaconKey ? null : viewBeaconKey,
		)
	}, [viewBeaconKey])
	useEffect(() => {
		if (followingBeaconKey && followingBeaconKey !== viewBeaconKey) setFollowingBeaconKey(null)
	}, [followingBeaconKey, viewBeaconKey])

	const followedBeaconCoords = useMemo(() => {
		if (!followingBeaconKey) return null
		const match = [...beacons, ...routedBeacons].find(
			(b) => (b.dTag ?? b.id) === followingBeaconKey,
		)
		const geometry = match?.geometry
		if (geometry?.type !== 'Point') return null
		return geometry.coordinates as [number, number]
	}, [followingBeaconKey, beacons, routedBeacons])

	useEffect(() => {
		if (!followingBeaconKey || !followedBeaconCoords || !mapRef.current) return
		mapRef.current.easeTo({ center: followedBeaconCoords, duration: 600 })
	}, [followingBeaconKey, followedBeaconCoords, mapRef])

	useEffect(() => {
		const m = mapRef.current
		if (!mounted || !m) return
		const stopFollow = () => setFollowingBeaconKey(null)
		m.on('dragstart', stopFollow)
		return () => {
			m.off('dragstart', stopFollow)
		}
	}, [mounted, mapRef])

	const ownLiveBeacon = useMemo<LiveBeacon | null>(() => {
		if (!beaconSession || !currentUserPubkey) return null
		const sessionPubkey = beaconSession.sk ? undefined : currentUserPubkey
		return (
			beacons.find(
				(b) =>
					b.dTag === beaconSession.d && (sessionPubkey === undefined || b.pubkey === sessionPubkey),
			) ?? null
		)
	}, [beacons, beaconSession, currentUserPubkey])

	const beaconBannerCountdown = useMemo(() => {
		if (!ownLiveBeacon?.expiresAt) return null
		return formatExpiryCountdown(ownLiveBeacon.expiresAt, Math.floor(Date.now() / 1000))
	}, [ownLiveBeacon])

	// Pan lock & callout authoring
	const togglePanLock = useCallback(() => {
		if (!editor) return
		const next = !panLocked
		editor.setPanLocked(next)
		setPanLocked(next)
	}, [editor, panLocked, setPanLocked])

	const multiSelectModifierLabel = editor?.getMultiSelectModifierLabel() ?? 'Shift'
	const calloutComposerActive =
		selectedFeatureIds.length === 1 && calloutAuthoringFeatureId === selectedFeatureIds[0]
	const selectedFeatureHasCallout = useMemo(() => {
		if (selectedFeatureIds.length !== 1) return false
		const feature = features.find((item) => item.id === selectedFeatureIds[0])
		return feature ? getFeatureCallouts(feature).length > 0 : false
	}, [features, selectedFeatureIds])

	const handleOpenSelectedCallout = useCallback(() => {
		if (calloutAnchorDrawing) {
			setCalloutAnchorDrawing(false)
			executeEditorCommand('set_mode', { mode: 'select' })
			return
		}
		if (selectedFeatureIds.length === 0) {
			setCalloutsEnabled(true)
			setCalloutAuthoringFeatureId(null)
			calloutAnchorExistingFeatureIdsRef.current = new Set(features.map((feature) => feature.id))
			setCalloutAnchorDrawing(true)
			executeEditorCommand('set_mode', { mode: 'draw_point' })
			toast.info('Place the callout anchor', {
				description: 'Click the map to add a point and write its callout.',
			})
			return
		}
		if (selectedFeatureIds.length > 1) {
			toast.info('Select a single geometry', {
				description: 'A map callout belongs to one geometry.',
			})
			return
		}
		const selectedFeatureId = selectedFeatureIds[0] ?? ''
		const feature = editor?.getFeature(selectedFeatureId)
		if (!feature) return
		if (calloutAuthoringFeatureId === selectedFeatureId) {
			setCalloutAuthoringFeatureId(null)
			return
		}
		setCalloutsEnabled(true)
		executeEditorCommand('set_mode', { mode: 'select' })
		setCalloutAuthoringFeatureId(selectedFeatureId)
		handleZoomToFeature(feature)
	}, [
		calloutAuthoringFeatureId,
		calloutAnchorDrawing,
		editor,
		features,
		handleZoomToFeature,
		selectedFeatureIds,
		setCalloutsEnabled,
	])

	const handleCalloutsChange = useCallback(
		(featureId: string, callouts: MapCallout[]) => {
			const feature = editor?.getFeature(featureId)
			if (!editor || !feature) return
			editor.updateFeature(featureId, withFeatureCallouts(feature, callouts))
		},
		[editor],
	)

	return {
		editor,
		features,
		stats,
		selectedFeatureIds,
		activeDataset,
		activeDatasetKey,
		activeDraftPublishChannel,
		authoringPublishChannel,
		datasetPublishMode,
		isPublishing,
		deletingKey,
		retainedDraftCount,
		draftThreadWorkspaceId,
		panLocked,
		togglePanLock,
		multiSelectModifierLabel,
		// Draft / workspace lifecycle
		startNewDataset,
		tearDownEditSession,
		handleSwitchWorkspace,
		handleAddDraftToWorkspace,
		handleLoadDraft,
		handleDeleteDraft,
		handleDeleteWorkspace,
		handleResolveDraftDestination,
		loadDatasetForCurrentChannel,
		openDraftEditor,
		zoomToDraft,
		// Destination & audience
		currentDestination,
		selectedAudienceId,
		publishAudienceOptions,
		handleAudienceChange,
		openCurrentDestination,
		leaveCurrentDestination,
		// Publishing & Blossom
		publishing,
		mapAuthoringIntent,
		blossomUploadDialogOpen,
		setBlossomUploadDialogOpen,
		pendingPublishCollection,
		handleBlobUploadComplete,
		memoizedFeatureCollection,
		// Import / export / clear / OSM / maplets
		exportGeoJSON,
		exportSHP,
		handleImport,
		handleClear,
		handleDatasetSelect,
		handleProposalAccepted,
		onDeleteDataset,
		onDeleteContext,
		handleDeleteStory,
		handleDeleteSighting,
		handleCopyMaplet,
		handleFitMaplet,
		handleSelectMapletFeature,
		handleInspectMaplet,
		importOsmDialogOpen,
		setImportOsmDialogOpen,
		osmQuery,
		// Entity editors
		contextEditor,
		storyEditor,
		retainedStoryDraftKey,
		storyAuthoringKey,
		handleDesktopStoryEditorActiveChange,
		handleMobileStoryEditorActiveChange,
		sightingEditor,
		sightingPlacementArmedRef,
		handleDrawSightingArea,
		beaconController,
		isFollowingBeacon,
		toggleFollowBeacon,
		ownLiveBeacon,
		beaconBannerCountdown,
		// Callout authoring
		calloutAuthoringFeatureId,
		setCalloutAuthoringFeatureId,
		calloutAnchorDrawing,
		calloutComposerActive,
		selectedFeatureHasCallout,
		handleOpenSelectedCallout,
		handleCalloutsChange,
	}
}

export type EarthlyAuthoringController = ReturnType<typeof useEarthlyAuthoringController>
