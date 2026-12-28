import type { FeatureCollection } from 'geojson'
import type { Article } from '@/lib/nostr/article'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import type { MapContext } from '@/lib/nostr/map-context'
import type { LiveBeacon } from '@/lib/nostr/live-beacon'
import type { TemporalSighting } from '@/lib/nostr/temporal-sighting'
import type { ContextFilterMode } from '@/lib/context/validation'
import type { ContextMapScopeMode } from '@/lib/context/scope'
import type { PmtilesKind } from '@/lib/localPmtiles'
import type { MapChunkAnnouncementRecord } from '@/lib/nostr/map-layer-set'
import type { EditorFeature, EditorMode, GeoEditor } from '../core'
import type { CollectionMeta, EditorBlobReference, GeoSearchResult } from '../types'

export type SidebarViewMode =
	| 'datasets'
	| 'timemaps'
	| 'drafts'
	| 'map-stack'
	| 'contexts'
	| 'field-sessions'
	| 'private-groups'
	| 'context-editor'
	| 'stories'
	| 'sightings'
	| 'beacons'
	| 'combined'
	| 'edit'
	| 'posts'
	| 'settings'
	| 'help'
	| 'user'
	| 'wallet'
	| 'chat'
	| 'delivery'

export type SettingsTab = 'map' | 'profile' | 'relays' | 'offline' | 'chat' | 'sessions'

export type ChatDock = 'left' | 'right'

/**
 * The last explicitly inspected authored entity. This is retained independently
 * from the currently visible route/surface so catalog and editor navigation can
 * never leave several stale per-kind subjects competing for the Inspector.
 */
export type InspectionSubject =
	| { kind: 'dataset'; entity: GeoDataset }
	| { kind: 'context'; entity: MapContext }
	| { kind: 'story'; entity: Article }
	| { kind: 'sighting'; entity: TemporalSighting }
	| { kind: 'beacon'; entity: LiveBeacon }

/**
 * Phase 1.3: the minimal parsed-route shape consumed by `applyRouteState`. A
 * structural subset of useRouting's `RouteState`, declared here so the store
 * slice doesn't import the routing hook (which imports the store → cycle).
 */
export interface RouteSnapshot {
	/** Explicit authoring destination, distinct from read-only object focus. */
	edit?: boolean
	sidebarView: SidebarViewMode
	browseOpen?: boolean
	focusType: 'none' | 'geoevent' | 'mapcontext' | 'story' | 'sighting' | 'beacon'
	tab?: 'details' | 'comments' | 'thread'
	naddr?: string
	contextNaddr?: string
	contextCoordinate?: string
	fieldSessionId?: string
	privateGroupId?: string
}

export interface ApplyRouteStateOptions {
	/**
	 * Derive `mobilePanelTab` (and surface the sheet) from the route. True only
	 * for browser-driven navigation — initial load, Back/Forward, hashchange —
	 * where the URL is the sole source of truth. In-app navigations skip this:
	 * their handlers already set the tab they want (e.g. the `edit` overlay tab
	 * during an inspect flow), and deriving from the route would clobber it.
	 */
	syncMobileTab?: boolean
}

export interface EditorStats {
	points: number
	lines: number
	polygons: number
	total: number
}

export interface AnnouncementSourceMeta {
	eventId: string | null
	name: string | null
	about: string | null
	pubkey: string | null
	createdAt: number | null
	trusted: boolean
}

export interface MapLayerState {
	id: string
	title: string
	kind: string
	enabled: boolean
	opacity: number
	blossomServer?: string
	blossomServers?: string[]
	/** Mirrors authenticated by the signed layer announcement, without runtime fallbacks. */
	signedBlossomServers?: string[]
	file?: string
	pmtilesType?: string
	announcement?: MapChunkAnnouncementRecord
}

/**
 * Round C.3: the in-edit draft is also represented as a map-stack entry so the
 * panel honestly reflects what's contributing to the map render. The draft is
 * rendered by the editor's draft layer, not by `visibleGeoEvents`; this entry
 * gates that layer while the retained editor model stays intact.
 */
export type MapStackEntryType =
	| 'maplet'
	| 'dataset'
	| 'coordinate'
	| 'context'
	| 'comment'
	| 'proposal'
	| 'draft'
	| 'ai-result'
	/** Phase 13 (SPEC §3.1): an individual Temporal Sighting (37522) pinned to the
	 * stack by its naddr/dTag. Reuses `isolated` for deep-link-solo. */
	| 'sighting'
	/** Phase 13 (SPEC §3.1): an individual Live Beacon (37521) pinned to the stack
	 * by its naddr/dTag. Reuses `isolated` for deep-link-solo. */
	| 'beacon'
	/** Phase 13 (SPEC §3.1): the aggregate "Sightings" layer (entityKey: 'all')
	 * whose `visible` flag gates the whole 37522 subscription-driven layer. */
	| 'sighting-layer'
	/** Phase 13 (SPEC §3.1): the aggregate "Live beacons" layer (entityKey: 'all')
	 * whose `visible` flag gates the whole 37521 subscription-driven layer. */
	| 'beacon-layer'
export type MapStackEntrySource =
	| 'manual'
	| 'route'
	| 'context-curated'
	| 'context-foreign'
	| 'child-context'
	| 'chat'
	| 'comment'
	| 'proposal'
	| 'workspace'
	| 'private-group'
	| 'field-session'
	/** Round C.4: auto-populated on cold-start Browse so the user lands on
	 * something instead of a blank map. Distinguishable from `manual` so we
	 * can avoid re-triggering after a clear and so future Clear UX can opt
	 * to wipe only these. */
	| 'browse-default'
	/** Phase 13 (13-uat): the sharer's OWN live beacon, auto-added to the Map
	 * Stack the moment it starts publishing so the creator doesn't have to click
	 * "Add to map stack". Behaves like `manual` for rendering (individual pin via
	 * addedBeaconCacheRef, discovery untouched — T-13-06-01 privacy invariant) but
	 * is non-toasting and non-isolating (the user didn't click anything). */
	| 'own'
	/** Phase 10: a dataset referenced by an opened Story, auto-stacked (visible)
	 * so the article's geometry shows on the map. The inline ref eye-toggles read
	 * membership of these entries as their single source of truth. */
	| 'story'
	/** Query-by-view: found by the viewport relay geo query (Map Stack header
	 * toggle, useGeoQueryByView). These entries live in the panel's "Geo query"
	 * section and are RECONCILED on every pan/zoom — results leaving the
	 * viewport disappear. Pinning one graduates it out of the section and it
	 * then survives both Clear and viewport changes like any pinned entry. */
	| 'geo-query'

/**
 * Provenance of a CARRIED entry — set when a carrier entity (a Story's
 * narrative refs today; a context's curated set if it ever surfaces individual
 * entries) auto-stacks this entry on the user's behalf. The Map Stack panel
 * nests carried entries under a synthetic carrier row so the user immediately
 * sees WHY the dataset is on the map ("this story references it") instead of
 * mystery top-level dataset rows. Purely presentational: map visibility
 * semantics ignore it, and entries without it render as plain rows (back-compat
 * for anything added before the field existed).
 */
export interface MapStackEntryVia {
	/** The carrier's kind — what put this entry on the stack. */
	entityType: 'story' | 'context'
	/** Carrier identity (`pubkey:d` for a story), stable across renders. */
	entityKey: string
	/** Human-readable carrier title for the nested group's header row. */
	title: string
}

export interface MapStackEntry {
	id: string
	entityType: MapStackEntryType
	entityKey: string
	title: string
	/** Present on a dataset entry when it represents only these feature ids. */
	featureIds?: string[]
	/** Exact local revision shown by an AI-created Map preview; never a publication. */
	draftId?: string
	source: MapStackEntrySource
	/** Set when a carrier entity auto-stacked this entry — see MapStackEntryVia. */
	via?: MapStackEntryVia
	visible: boolean
	pinned: boolean
	/**
	 * When true, ONLY this entry renders on the map — all other map-stack
	 * entries + context-scope filters are bypassed. Mutually exclusive: setting
	 * one entry's `isolated=true` clears it on all others.
	 */
	isolated: boolean
	/**
	 * For context entries (Round C.2): dataset keys the user has unchecked in
	 * the inline expand panel. The map skips these when rendering the context's
	 * curated set. Unused for dataset entries (kept on every entry to avoid a
	 * second optional discriminant).
	 */
	exclusions: string[]
	addedAt: number
}

export type MobilePanelTab =
	| 'datasets'
	| 'timemaps'
	| 'drafts'
	| 'map-stack'
	| 'contexts'
	| 'field-sessions'
	| 'private-groups'
	| 'context-editor'
	| 'edit'
	| 'sightings'
	| 'beacons'
	| 'stories'
	| 'chat'
	| 'profile'
	| 'posts'
	| 'delivery'
	| 'wallet'
	| 'settings'
	| 'help'

/**
 * The entity surface selected inside the mobile Edit/Inspect sheet.
 *
 * This is deliberately only a presentation pointer. Selecting one of these
 * values must not create an entity, activate a Dataset workspace, or change a
 * Chat target. Product-level Dataset activation additionally restores its
 * mandatory visible draft row; that invariant is owned by the editor workflow,
 * not this discriminant.
 *
 * Sightings and Beacons are transient entries in this union. They may own the
 * visible sheet while their create/control/inspect flow is active, but they are
 * not advertised as durable authoring tasks after that flow closes.
 */
export type MobileEntitySurface =
	| 'inspector'
	| 'dataset'
	| 'story'
	| 'context'
	| 'sighting'
	| 'beacon'

export type MobileEntitySurfaceAvailability = Record<MobileEntitySurface, boolean>

/** Mobile bottom-sheet detents (redesign §5a "one sheet, three detents"):
 *  peek = 96px (62px while drawing), half = 50% (Browse and properties),
 *  full ≈ 92% (the outliner, full height). */
export type MobilePanelSnap = 'peek' | 'half' | 'full'

/** The mobile navigation drawer has a compact destination menu and a wider
 * content state for lists/account surfaces. */
export type MobileSidebarMode = 'menu' | 'content'

export interface MobilePanelResume {
	tab: MobilePanelTab
	snap: MobilePanelSnap
}

/**
 * The transport boundary a draft will be published through. This is persisted
 * with the draft instead of inferred from the current route so reopening a
 * private or field draft outside its original screen cannot silently turn it
 * into a public publish.
 */
export type PublishChannel =
	| { kind: 'public' }
	| { kind: 'private-group'; id: string }
	| { kind: 'field-session'; id: string }
	| { kind: 'unresolved'; reason: 'legacy' | 'invalid' }

export interface GeoCollectionEditDraft {
	/** Local authoring intent is independent of the publish audience. Missing on legacy drafts. */
	authoringIntent?: import('@/components/info-panel/mapProposalPresentation').MapAuthoringIntent
	/** Original target/base for proposals; retained attribution for independent forks. */
	sourceDataset?: import('@/components/info-panel/mapProposalPresentation').MapDraftSource
	/**
	 * Version 1 is a legacy draft that predates persisted destination/context
	 * state. Any write upgrades it to version 2.
	 */
	persistenceVersion: 1 | 2
	id: string
	sourceId: string
	name: string
	description: string
	collectionMeta: CollectionMeta
	features: EditorFeature[]
	selectedFeatureIds: string[]
	publishChannel: PublishChannel
	contextRefs: string[]
	blobReferences: EditorBlobReference[]
	createdAt: number
	updatedAt: number
}

export interface GeoEditorWorkspace {
	id: string
	sourceId: string
	label: string
	kind: 'dataset' | 'scratch'
	datasetKey: string | null
	/** Exact published revision the retained draft was opened from. */
	baseRevisionId?: string | null
	/** Semantic content submitted in the last successful publication; local only. */
	publishedContentFingerprint?: string | null
	activeDraftId: string | null
	chatSessionId: string | null
	createdAt: number
	updatedAt: number
}

// --- Slice State Interfaces ---

export interface EditorCoreSlice {
	editor: GeoEditor | null
	features: EditorFeature[]
	stats: EditorStats
	mode: EditorMode
	selectedFeatureIds: string[]
	snappingEnabled: boolean
	panLocked: boolean
	canFinishDrawing: boolean
	history: { canUndo: boolean; canRedo: boolean }
	geometryOperation: import('../core/types').ActiveGeometryInteraction | null

	setEditor: (editor: GeoEditor | null) => void
	setFeatures: (features: EditorFeature[]) => void
	setMode: (mode: EditorMode) => void
	setSelectedFeatureIds: (ids: string[]) => void
	setSnappingEnabled: (enabled: boolean) => void
	setPanLocked: (locked: boolean) => void
	setCanFinishDrawing: (canFinish: boolean) => void
	setHistoryState: (canUndo: boolean, canRedo: boolean) => void
	setGeometryOperation: (
		operation: import('../core/types').ActiveGeometryInteraction | null,
	) => void
	updateStats: () => void
}

export interface DraftSlice {
	geoEditDrafts: Record<string, GeoCollectionEditDraft>
	activeGeoEditDraftId: string | null
	/** Volatile: account hydration restored this identity, but not its live editor payload yet. */
	pendingHydratedDraftId: string | null

	createGeoEditDraft: (
		sourceId: string,
		seed?: Partial<
			Pick<
				GeoCollectionEditDraft,
				| 'name'
				| 'description'
				| 'collectionMeta'
				| 'features'
				| 'selectedFeatureIds'
				| 'publishChannel'
				| 'contextRefs'
				| 'blobReferences'
				| 'authoringIntent'
				| 'sourceDataset'
			>
		>,
		options?: { activate?: boolean },
	) => string
	setActiveGeoEditDraftId: (id: string | null) => void
	saveGeoEditDraft: (
		id: string,
		updates: Partial<
			Pick<
				GeoCollectionEditDraft,
				| 'sourceId'
				| 'name'
				| 'description'
				| 'collectionMeta'
				| 'features'
				| 'selectedFeatureIds'
				| 'publishChannel'
				| 'contextRefs'
				| 'blobReferences'
				| 'authoringIntent'
				| 'sourceDataset'
			>
		>,
	) => void
	loadGeoEditDraft: (id: string) => void
	deleteGeoEditDraft: (id: string) => void
	deleteGeoEditDraftsBySourceId: (sourceId: string) => void
}

export interface WorkspaceSlice {
	workspaces: Record<string, GeoEditorWorkspace>
	activeWorkspaceId: string | null

	createWorkspace: (input: {
		sourceId: string
		label: string
		kind: GeoEditorWorkspace['kind']
		datasetKey?: string | null
		baseRevisionId?: string | null
		activeDraftId?: string | null
		chatSessionId?: string | null
		/** Retain the workspace without changing the visible editor surface. */
		activate?: boolean
	}) => string
	updateWorkspace: (
		id: string,
		updates: Partial<Omit<GeoEditorWorkspace, 'id' | 'createdAt'>>,
	) => void
	deleteWorkspace: (id: string) => void
	setActiveWorkspaceId: (id: string | null) => void
	touchActiveWorkspace: (
		updates?: Partial<
			Pick<
				GeoEditorWorkspace,
				'label' | 'activeDraftId' | 'chatSessionId' | 'datasetKey' | 'baseRevisionId'
			>
		>,
	) => void
}

export interface MetadataSlice {
	collectionMeta: CollectionMeta
	activeDataset: GeoDataset | null
	activeDatasetContextRefs: string[]
	resolvingDatasets: Set<string>
	resolvingProgress: Map<string, { loaded: number; total: number }>
	isDirty: boolean

	setCollectionMeta: (meta: CollectionMeta) => void
	setActiveDataset: (dataset: GeoDataset | null) => void
	setIsDirty: (isDirty: boolean) => void
	setActiveDatasetContextRefs: (refs: string[]) => void
	setDatasetResolving: (datasetKey: string, resolving: boolean) => void
	setDatasetResolvingProgress: (datasetKey: string, loaded: number, total: number) => void
}

export interface PublishingSlice {
	isPublishing: boolean
	publishMessage: string | null
	publishError: string | null
	blossomUploadDialogOpen: boolean
	pendingPublishCollection: FeatureCollection | null

	blobReferences: EditorBlobReference[]
	blobDraftUrl: string
	blobDraftStatus: 'idle' | 'loading' | 'error'
	blobDraftError: string | null
	previewingBlobReferenceId: string | null
	blobPreviewCollection: FeatureCollection | null

	setIsPublishing: (isPublishing: boolean) => void
	setPublishMessage: (message: string | null) => void
	setPublishError: (error: string | null) => void
	setBlossomUploadDialogOpen: (open: boolean) => void
	setPendingPublishCollection: (collection: FeatureCollection | null) => void

	setBlobReferences: (refs: EditorBlobReference[]) => void
	setBlobDraftUrl: (url: string) => void
	setBlobDraftStatus: (status: 'idle' | 'loading' | 'error') => void
	setBlobDraftError: (error: string | null) => void
	setPreviewingBlobReferenceId: (id: string | null) => void
	setBlobPreviewCollection: (collection: FeatureCollection | null) => void

	fetchBlobReference: () => Promise<void>
	previewBlobReference: (id: string) => Promise<void>
	removeBlobReference: (id: string) => void
}

export interface ViewModeSlice {
	viewMode: 'edit' | 'view'
	inspectionSubject: InspectionSubject | null
	viewDataset: GeoDataset | null
	viewContext: MapContext | null
	viewStory: Article | null
	viewContextDatasets: GeoDataset[]
	contextFilterMode: ContextFilterMode
	contextMapScopeMode: ContextMapScopeMode
	activeContextScopeNaddr: string | null
	activeContextScopeCoordinate: string | null

	focusedNaddr: string | null
	focusedType: 'geoevent' | 'mapcontext' | 'story' | 'sighting' | 'beacon' | null
	focusedMapGeometry: {
		bbox: [number, number, number, number]
		datasetId?: string
		sourceEventId?: string
		featureId?: string
	} | null

	setViewMode: (mode: 'edit' | 'view') => void
	setInspectionSubject: (subject: InspectionSubject | null) => void
	setViewDataset: (dataset: GeoDataset | null) => void
	setViewContext: (context: MapContext | null) => void
	setViewStory: (story: Article | null) => void
	setViewContextDatasets: (events: GeoDataset[]) => void
	setContextFilterMode: (mode: ContextFilterMode) => void
	setContextMapScopeMode: (mode: ContextMapScopeMode) => void
	setActiveContextScope: (naddr: string | null, coordinate: string | null) => void
	clearActiveContextScope: () => void

	setFocused: (type: 'geoevent' | 'mapcontext' | 'story' | 'sighting', naddr: string) => void
	clearFocused: () => void
	setFocusedMapGeometry: (focused: ViewModeSlice['focusedMapGeometry']) => void
	clearFocusedMapGeometry: () => void

	/**
	 * Phase 1.3: the single atomic writer of navigation-derived state. Given a
	 * parsed route it reconciles `sidebarViewMode`, focus, context scope,
	 * `viewMode`, and `stance` in one `set()` so they can never drift into the
	 * contradictory combinations the verification report flagged (rec #1).
	 *
	 * Subjects (`viewDataset`/`viewContext`) are cleared here when the route has
	 * no focus — that is the Back/Forward stale-inspector fix (report 7.4). When
	 * focus IS present they are left untouched: the resolver effect in
	 * GeoEditorView fills them once the matching event has streamed in (so this
	 * reducer stays free of event-data lookups).
	 *
	 * It never directly mutates the active draft, workspace, or `draft:active`
	 * row. The Dataset authoring invariant reconciles that row after route state.
	 */
	applyRouteState: (route: RouteSnapshot, options?: ApplyRouteStateOptions) => void
}

export interface MapStackSlice {
	mapStackEntries: Record<string, MapStackEntry>
	mapStackOrder: string[]
	/** Explicit canvas removal; saved work and Thread permissions are unchanged. */
	dismissedDraftMapId: string | null

	addMapStackEntry: (
		entry: Omit<MapStackEntry, 'id' | 'addedAt' | 'isolated' | 'exclusions'> & {
			id?: string
			addedAt?: number
			isolated?: boolean
			exclusions?: string[]
		},
	) => string
	removeMapStackEntry: (id: string) => void
	setMapStackEntryVisible: (id: string, visible: boolean) => void
	toggleMapStackEntryVisible: (id: string) => void
	/**
	 * Mutually exclusive: setting `isolated=true` on one entry clears it on
	 * all others. Setting `isolated=false` clears just that entry.
	 */
	setMapStackEntryIsolated: (id: string, isolated: boolean) => void
	/** Clears the `isolated` flag on every entry. */
	clearMapStackIsolation: () => void
	/**
	 * Round C.2: toggle whether a curated dataset (by its dataset key) is
	 * excluded from a context entry's render. No-op for non-context entries.
	 */
	toggleMapStackEntryExclusion: (id: string, datasetKey: string) => void
	/** Replace the full exclusions list for a context entry. */
	setMapStackEntryExclusions: (id: string, exclusions: string[]) => void
	/** Round G.1: pinned entries survive Clear. */
	toggleMapStackEntryPinned: (id: string) => void
	/**
	 * Round G.1: replace the stack order (drag-to-reorder). Must contain
	 * exactly the current ids — otherwise the call is ignored.
	 */
	setMapStackOrder: (order: string[]) => void
	/** Removes all entries except pinned ones. Map Stack is visibility-only. */
	clearMapStack: () => void
}

export interface UISlice {
	newCollectionProp: { key: string; value: string }
	newFeatureProp: { key: string; value: string }

	showTips: boolean
	showDatasetsPanel: boolean
	showInfoPanel: boolean
	mobileDatasetsOpen: boolean
	mobileInfoOpen: boolean
	mobileToolsOpen: boolean
	mobileSearchOpen: boolean
	mobileActionsOpen: boolean
	mobilePanelOpen: boolean
	mobilePanelTab: MobilePanelTab
	mobilePanelSnap: MobilePanelSnap
	mobileSidebarOpen: boolean
	mobileSidebarMode: MobileSidebarMode
	mobilePanelResumeOnSidebarClose: MobilePanelResume | null
	/** Last entity surface explicitly selected by the user on mobile. */
	mobileEntitySurface: MobileEntitySurface | null
	inspectorActive: boolean
	sidebarViewMode: SidebarViewMode
	sidebarExpanded: boolean
	/** Desktop right-side assistant/chat panel open state (single source of truth,
	 *  read by the shell + the two explicit dock toggles). */
	chatOpen: boolean
	/** Which side owns the single mounted desktop Chat panel. */
	chatDock: ChatDock
	/** Desktop floating Map Stack panel open state. */
	mapStackOpen: boolean
	/** Deep-link target tab for the settings panel (e.g. from the status-bar
	 *  relay indicator). Consumed by MapSettingsPanel; null = its own default. */
	settingsTab: SettingsTab | null

	setNewCollectionProp: (prop: { key: string; value: string }) => void
	setNewFeatureProp: (prop: { key: string; value: string }) => void

	setShowTips: (show: boolean | ((prev: boolean) => boolean)) => void
	setShowDatasetsPanel: (show: boolean | ((prev: boolean) => boolean)) => void
	setShowInfoPanel: (show: boolean | ((prev: boolean) => boolean)) => void
	setMobileDatasetsOpen: (open: boolean) => void
	setMobileInfoOpen: (open: boolean) => void
	setMobileToolsOpen: (open: boolean) => void
	setMobileSearchOpen: (open: boolean) => void
	setMobileActionsOpen: (open: boolean) => void
	setMobileActiveState: (state: 'datasets' | 'info' | 'tools' | 'search' | 'actions' | null) => void
	setMobilePanelOpen: (open: boolean) => void
	setMobilePanelTab: (tab: MobilePanelTab) => void
	setMobilePanelSnap: (snap: MobilePanelSnap) => void
	openMobilePanel: (tab?: MobilePanelTab) => void
	closeMobilePanel: () => void
	openMobileSidebar: (tab?: MobilePanelTab) => void
	showMobileSidebarMenu: () => void
	selectMobileSidebarDestination: (
		tab: MobilePanelTab,
		options?: { preserveSuspendedPanel?: boolean },
	) => void
	closeMobileSidebar: () => void
	/** Presentation-only selection; never mutates authoring or visibility state. */
	selectMobileEntitySurface: (surface: MobileEntitySurface | null) => void
	/**
	 * Explicitly activate one retained mobile entity surface. Unlike a sheet-tab
	 * switch, this transition updates the editor interaction stance. It validates
	 * the target first and never creates, closes, retargets, or changes Map Stack
	 * visibility.
	 */
	activateMobileEntitySurface: (
		surface: MobileEntitySurface,
		availability: MobileEntitySurfaceAvailability,
	) => boolean
	setInspectorActive: (active: boolean) => void
	setSidebarViewMode: (mode: SidebarViewMode) => void
	setSettingsTab: (tab: SettingsTab | null) => void
	setSidebarExpanded: (expanded: boolean) => void
	toggleSidebarExpanded: () => void
	setChatOpen: (open: boolean) => void
	toggleChat: () => void
	setChatDock: (dock: ChatDock) => void
	/**
	 * Toggle Chat at an explicit side. Selecting the other side moves the same
	 * mounted panel and keeps it open; selecting its current side closes it.
	 */
	toggleChatAtDock: (dock: ChatDock) => void
	setMapStackOpen: (open: boolean) => void
	toggleMapStack: () => void
}

export interface SearchSlice {
	searchQuery: string
	searchResults: GeoSearchResult[]
	searchLoading: boolean
	searchError: string | null
	/**
	 * True once a search has completed for the current query (P2.1). Lets the
	 * dropdown distinguish "no results found" from "haven't searched yet" so an
	 * empty/failed geocode shows feedback instead of silently rendering nothing
	 * (report 8.1). Reset on every query edit and on clear.
	 */
	searchPerformed: boolean

	osmQueryMode: 'idle' | 'click' | 'loading'
	osmQueryFilter: string
	osmQueryPosition: { x: number; y: number; lat: number; lon: number } | null
	osmQueryResults: GeoJSON.Feature[]
	osmQueryError: string | null
	osmQuerySelectedIds: Set<string>

	setSearchQuery: (query: string) => void
	setSearchResults: (results: GeoSearchResult[]) => void
	setSearchLoading: (loading: boolean) => void
	setSearchError: (error: string | null) => void
	performSearch: () => Promise<void>
	clearSearch: () => void

	setOsmQueryMode: (mode: 'idle' | 'click' | 'loading') => void
	setOsmQueryFilter: (filter: string) => void
	setOsmQueryPosition: (position: { x: number; y: number; lat: number; lon: number } | null) => void
	setOsmQueryResults: (results: GeoJSON.Feature[]) => void
	setOsmQueryError: (error: string | null) => void
	toggleOsmQuerySelection: (id: string) => void
	clearOsmQuery: () => void
}

export interface MapSourceSlice {
	mapSource: {
		type: 'default' | 'pmtiles' | 'blossom'
		location: 'remote' | 'local'
		url?: string
		file?: File
		localBlobHash?: string
		pmtilesKind?: PmtilesKind
		blossomServer?: string
		boundsLocked?: boolean
	}
	showMapSettings: boolean
	pointClusteringEnabled: boolean
	/** Local presentation toggle; does not mutate authored callout content. */
	calloutsEnabled: boolean
	/** Collapse tiny remote polygons/lines to point proxies at far zoom (OFF by default). */
	geometryPointProxyEnabled: boolean

	mapLayers: MapLayerState[]
	announcementSource: AnnouncementSourceMeta | null

	currentBbox: [number, number, number, number] | null
	mapAreaRect: {
		bbox: [number, number, number, number]
		areaSqKm: number
	} | null
	isDrawingMapArea: boolean

	setMapSource: (source: MapSourceSlice['mapSource']) => void
	setShowMapSettings: (show: boolean) => void
	setPointClusteringEnabled: (enabled: boolean) => void
	setCalloutsEnabled: (enabled: boolean) => void
	setGeometryPointProxyEnabled: (enabled: boolean) => void
	setMapLayers: (layers: MapLayerState[]) => void
	updateMapLayerState: (
		id: string,
		updates: Partial<Pick<MapLayerState, 'enabled' | 'opacity'>>,
	) => void
	reorderMapLayers: (fromIndex: number, toIndex: number) => void
	setAnnouncementSource: (meta: AnnouncementSourceMeta | null) => void
	setCurrentBbox: (bbox: [number, number, number, number] | null) => void
	setMapAreaRect: (rect: MapSourceSlice['mapAreaRect']) => void
	clearMapAreaRect: () => void
	setIsDrawingMapArea: (drawing: boolean) => void
}

export interface SessionSyncSlice {
	hydrateEditorSessionForPubkey: (pubkey: string | null) => void
}

/** The user's explicit top-level intent — drives UI affordances + transitions. */
export type Stance = 'browse' | 'focus' | 'author'

export interface StanceSlice {
	stance: Stance
	setStance: (stance: Stance) => void
}

/** Round G.2: a recently inspected/loaded catalog entity. */
export interface RecentEntity {
	/** `dataset:<pubkey>:<d>` or `context:<coordinate>` — stack-entry id convention. */
	id: string
	at: number
}

export interface CatalogSlice {
	/** Catalog-level pins (favorites) — distinct from map-stack entry pins. */
	pinnedEntityIds: string[]
	recentEntities: RecentEntity[]
	togglePinnedEntity: (entityId: string) => void
	recordRecentEntity: (entityId: string) => void
	hydrateCatalogPrefsForPubkey: (pubkey: string | null) => void
}

/**
 * Query-by-view (Map Stack header toggle): viewport relay geo queries on
 * pan/zoom, surfaced in the "Geo query" stack section. The status object is
 * the TRANSPARENCY readout — the queried area (geohash cells), in-flight
 * state, and match count — so the map changing on pan is always explainable.
 * The query loop lives in hooks/useGeoQueryByView; this slice holds mode +
 * status only.
 */
export interface GeoQueryStatus {
	/** Geohash cells covering the queried viewport (human-readable area). */
	cells: string[]
	loading: boolean
	matchCount: number
	/** Epoch ms of the last completed query; null before the first run. */
	updatedAt: number | null
}

export interface GeoQuerySlice {
	geoQueryEnabled: boolean
	geoQueryStatus: GeoQueryStatus
	setGeoQueryEnabled: (enabled: boolean) => void
	setGeoQueryStatus: (status: Partial<GeoQueryStatus>) => void
}

/** Combined state — intersection of all slices */
export type EditorState = EditorCoreSlice &
	DraftSlice &
	WorkspaceSlice &
	MetadataSlice &
	PublishingSlice &
	ViewModeSlice &
	MapStackSlice &
	UISlice &
	SearchSlice &
	MapSourceSlice &
	SessionSyncSlice &
	StanceSlice &
	CatalogSlice &
	GeoQuerySlice
