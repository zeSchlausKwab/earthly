import { useActiveAccount } from 'applesauce-react/hooks'
import { Hexagon, MessageSquarePlus, PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import type * as maplibregl from 'maplibre-gl'
import { lazy, Suspense, useRef, useState } from 'react'
import { AppSidebar } from '@/components/AppSidebar'
import { EntitySearchPopover, type EntityType } from '@/components/entity-search'
import { MapStackPanel } from '@/components/MapStackPanel'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { ControlGroup } from '@/components/ui/map'
import { AccountMenuButton } from '@/features/auth/AccountMenuButton'
import { ReferencePublishDialog } from '@/features/chat/referencePublishing'
import { StoryPublicationDialog } from '@/features/chat/referencePublishing/StoryPublicationDialog'
import { StoryTargetDialog } from '@/features/chat/storyTargeting'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { setMapBackground } from '@/lib/satellite'
import { cn } from '@/lib/utils'
import { createAuthoring } from './api'
import { AssistantSidebar } from './components/AssistantSidebar'
import { Editor } from './components/Editor'
import { GeoEditorMap as MapComponent, MapDisplayPopover } from './components/map'
import { LensBar, ShelfStrip, TopBar, TopBarActionControl } from './components/margin-shell'
import { MeMenu } from './components/margin-shell/MeMenu'
import { OsmResultsPanel } from './components/OsmResultsPanel'
import { StudioShell } from './components/StudioShell'
import { StudioStatusBar } from './components/StudioStatusBar'
import { PublishDropdown } from './components/toolbar/PublishDropdown'
import {
	GeoEditorCanvasOverlays,
	GeoEditorMapOverlays,
	GeoEditorMobileDock,
	resolveAtlasPolicyLabel,
	SavedRegionDeletionMonitor,
	useEarthlyAuthoringController,
	useEarthlyCatalogController,
	useEarthlyCatalogRouteSync,
	useEarthlyPresentationController,
	useEarthlyShellController,
	useEarthlyShellLayout,
	useMapBoundsCamera,
} from './controllers'
import { useRouting } from './hooks'
import { navigateToRoute } from './hooks/useRouting'
import { useEditorStore } from './store'

// Re-export pure stack predicates consumed by existing unit tests.
export { deriveVisibleEntitiesFromStack, shouldSweepStackEntry } from './controllers'

const LazyMapletsPanel = lazy(() =>
	import('@/features/maplets/MapletsPanel').then((m) => ({ default: m.MapletsPanel })),
)
const LazyDiscoverDialog = lazy(() =>
	import('@/features/discovery/DiscoverDialog').then((m) => ({ default: m.DiscoverDialog })),
)
const LazyBlossomUploadDialog = lazy(() =>
	import('@/components/BlossomUploadDialog').then((m) => ({ default: m.BlossomUploadDialog })),
)
const LazyDebugDialog = lazy(() =>
	import('@/components/DebugDialog').then((m) => ({ default: m.DebugDialog })),
)
const LazyImportOsmDialog = lazy(() =>
	import('./components/ImportOsmDialog').then((m) => ({ default: m.ImportOsmDialog })),
)
const LazyMobilePanel = lazy(() =>
	import('./components/MobilePanel').then((m) => ({ default: m.MobilePanel })),
)
const LazyMobileDrawingChrome = lazy(() =>
	import('./components/MobileDrawingChrome').then((m) => ({ default: m.MobileDrawingChrome })),
)
const LazyMobileToolMenu = lazy(() =>
	import('./components/MobileToolMenu').then((m) => ({ default: m.MobileToolMenu })),
)
const LazyMobileMapActions = lazy(() =>
	import('./components/MobileMapActions').then((m) => ({ default: m.MobileMapActions })),
)
const LazyToolbar = lazy(() => import('./components/Toolbar').then((m) => ({ default: m.Toolbar })))
const LazyBrowseMapToolsHost = lazy(() =>
	import('./components/BrowseMapToolsHost').then((m) => ({ default: m.BrowseMapToolsHost })),
)

const GLOBAL_SEARCH_ENTITY_TYPES: EntityType[] = [
	'dataset',
	'timemap',
	'story',
	'context',
	'sighting',
	'person',
	'place',
	'beacon',
	'feature',
]

export function GeoEditorView() {
	const map = useRef<maplibregl.Map | null>(null)
	const mapContainerRef = useRef<HTMLDivElement>(null)
	const [mounted, setMounted] = useState(false)
	const [loadedMap, setLoadedMap] = useState<maplibregl.Map | null>(null)
	const isMobile = useIsMobile()
	const currentUser = useActiveAccount()
	const currentUserPubkey = currentUser?.pubkey ?? null
	const stance = useEditorStore((state) => state.stance)
	const geometryOperation = useEditorStore((state) => state.geometryOperation)

	const routing = useRouting({ reconcileStore: true })
	const { handleZoomToBounds, handleZoomToFeature } = useMapBoundsCamera(map)

	const shellLayout = useEarthlyShellLayout({
		mapRef: map,
		mounted,
		isMobile,
		routeTab: routing.route.tab,
	})

	const catalog = useEarthlyCatalogController({
		mapRef: map,
		isMobile,
		currentUserPubkey,
		routing,
		ensureInfoPanelVisible: shellLayout.ensureInfoPanelVisible,
	})

	const authoring = useEarthlyAuthoringController({
		mapRef: map,
		mounted,
		isMobile,
		currentUserPubkey,
		routing,
		catalog,
		ensureInfoPanelVisible: shellLayout.ensureInfoPanelVisible,
		handleZoomToBounds,
		handleZoomToFeature,
	})

	const presentation = useEarthlyPresentationController({
		mapRef: map,
		loadedMap,
		mounted,
		isMobile,
		currentUserPubkey,
		routing,
		catalog,
		authoring,
		handleZoomToBounds,
	})

	const { handleGlobalEntitySearchSelect } = useEarthlyCatalogRouteSync({
		mounted,
		currentUserPubkey,
		routing,
		catalog,
		routedPresentationStory: presentation.routedPresentationStory,
		stackUrlHydrated: presentation.stackUrlHydrated,
		contextEditorMode: authoring.contextEditor.contextEditorMode,
		editingContext: authoring.contextEditor.editingContext,
		storyEditorMode: authoring.storyEditor.storyEditorMode,
		editingStory: authoring.storyEditor.editingStory,
		ensureInfoPanelVisible: shellLayout.ensureInfoPanelVisible,
		expandDesktopMargin: shellLayout.expandDesktopMargin,
		addDatasetToMapStack: presentation.addDatasetToMapStack,
		addSightingToMapStack: presentation.addSightingToMapStack,
		addBeaconToMapStack: presentation.addBeaconToMapStack,
		loadDatasetForCurrentChannel: authoring.loadDatasetForCurrentChannel,
		handleInspectDatasetWithModeSwitch: authoring.contextEditor.handleInspectDatasetWithModeSwitch,
		handleInspectContext: authoring.contextEditor.handleInspectContext,
		handleEditContext: authoring.contextEditor.handleEditContext,
		handleInspectStory: authoring.storyEditor.handleInspectStory,
		handleEditStory: authoring.storyEditor.handleEditStory,
		handleInspectSighting: authoring.sightingEditor.handleInspectSighting,
		handleInspectBeacon: authoring.beaconController.handleInspectBeacon,
		handleMentionZoomTo: presentation.mentionActions.handleMentionZoomTo,
		zoomToSearchResult: presentation.zoomToSearchResult,
	})

	const shell = useEarthlyShellController({
		mapRef: map,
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
	})

	const {
		datasetManagement: { getDatasetKey, getDatasetName, zoomToDataset },
		viewModeController: { debugEvent, debugDialogOpen, setDebugDialogOpen },
		maplets,
	} = catalog
	const { publishing, contextEditor, storyEditor, sightingEditor, beaconController, osmQuery } =
		authoring
	const { magnifier, inspector } = presentation
	const selectionCount = authoring.selectedFeatureIds.length

	const mapletsPanel = (
		<Suspense fallback={null}>
			<LazyMapletsPanel
				catalog={maplets.catalog}
				instances={maplets.instances}
				onAdd={maplets.add}
				onRemove={maplets.remove}
				onToggleVisibility={maplets.toggleVisibility}
				onRefresh={maplets.refresh}
				onConfigure={maplets.configure}
				onCopy={authoring.handleCopyMaplet}
				onFit={authoring.handleFitMaplet}
				onOpenWorkspace={maplets.openWorkspace}
				appOpen={maplets.appOpen}
				onSurface={maplets.surfaceMounted}
				onDiscover={maplets.discover}
				discovering={maplets.discovering}
				discoveryError={maplets.discoveryError}
				selectedFeature={maplets.selectedFeature}
				onSelectFeature={authoring.handleSelectMapletFeature}
				settingsRequest={maplets.settingsRequest}
			/>
		</Suspense>
	)

	const topBarSlot = (
		<TopBar
			leadingControl={
				<button
					type="button"
					className="earthly-topbar__lead-toggle"
					aria-label="Sidebar panel"
					aria-expanded={!shell.desktopMarginCollapsed}
					aria-controls="earthly-margin-panel"
					title={shell.desktopMarginCollapsed ? 'Show sidebar panel' : 'Hide sidebar panel'}
					data-testid="toggle-left-margin"
					onClick={() => shell.setMarginCollapsed((current) => !current)}
				>
					{shell.desktopMarginCollapsed ? (
						<PanelLeftOpen aria-hidden="true" />
					) : (
						<PanelLeftClose aria-hidden="true" />
					)}
				</button>
			}
			search={
				<EntitySearchPopover
					sources={{
						datasets: catalog.scopedGeoEvents,
						timeMaps: catalog.timeMaps,
						contexts: catalog.mapContextEvents,
						features: catalog.availableFeatures,
						stories: catalog.stories,
						sightings: catalog.sightings,
						beacons: catalog.beacons,
					}}
					entityTypes={GLOBAL_SEARCH_ENTITY_TYPES}
					onSelect={handleGlobalEntitySearchSelect}
					onAsk={(query) => navigateToRoute(`/ask?q=${encodeURIComponent(query)}`)}
					placeholder={
						catalog.routedLensAtlas
							? `Search in ${catalog.routedLensAtlas.group.name || 'this atlas'}…`
							: 'Search maps, time maps, stories, atlases, places…'
					}
					searchMode="both"
					compact
					getDatasetName={getDatasetName}
				/>
			}
			activityItems={shell.topBarActivityItems}
			navigation={shell.topBarActions.map((action) =>
				action.id === 'me' ? (
					<MeMenu
						key="me"
						currentUserPubkey={currentUserPubkey}
						draftCount={authoring.retainedDraftCount}
						unreadCount={shell.inboxUnreadCount}
						onNavigate={navigateToRoute}
						onShareLive={beaconController.handleShareLocation}
						onDiscover={shell.handleOpenDiscover}
						onTakeTour={shell.handleTakeDiscoverTour}
						trigger={<AccountMenuButton pubkey={currentUserPubkey} />}
					/>
				) : (
					<TopBarActionControl key={action.id} action={action} />
				),
			)}
			onBrandActivate={() => {
				shell.expandDesktopMargin()
				routing.navigateToUnscopedView('stories')
			}}
		/>
	)

	const activeContextScope = catalog.activeContextScope
	const lensBarSlot = catalog.routedLensAtlas ? (
		<LensBar
			emblem={<Hexagon />}
			title={catalog.routedLensAtlas.group.name || catalog.routedLensAtlas.groupId || 'Atlas'}
			itemCount={catalog.routedLensAtlas.referencedAddresses.length}
			itemNoun="map"
			policyLabel={resolveAtlasPolicyLabel(catalog.routedLensAtlas.group.governance)}
			authorLabel={`${catalog.routedLensAtlas.pubkey.slice(0, 8)}…`}
			onOpenAbout={
				activeContextScope
					? () => contextEditor.handleInspectContext(activeContextScope)
					: undefined
			}
			onShare={shell.handleShareRoutedAtlas}
			onLeave={routing.clearContextScope}
		/>
	) : null

	const shelfSlot = presentation.hasShelfContent ? (
		<ShelfStrip
			items={presentation.shelfItems}
			live={presentation.liveShelfItem}
			onOpenItem={presentation.handleShelfOpenItem}
			onToggleItem={presentation.handleShelfToggleItem}
			onRemoveItem={presentation.handleShelfRemoveItem}
			onReorderItem={presentation.handleShelfReorderItem}
			onOpenShelf={() => {
				shell.expandDesktopMargin()
				routing.navigateToView('map-stack')
			}}
			onClearMap={presentation.handleShelfClearMap}
			onSaveView={shell.handleSaveShelfView}
		/>
	) : null

	const shelfPanelSlot = (
		<MapStackPanel
			geoEvents={catalog.mapGeoEvents}
			mapContextEvents={catalog.mapContextEvents}
			getDatasetKey={getDatasetKey}
			getDatasetName={getDatasetName}
			onAddDatasetToMap={presentation.addDatasetToMapStack}
			onInspectDataset={contextEditor.handleInspectDatasetWithModeSwitch}
			onZoomToDataset={zoomToDataset}
			onLoadDataset={authoring.handleDatasetSelect}
			onInspectContext={contextEditor.handleInspectContext}
			onInspectMaplet={authoring.handleInspectMaplet}
			onZoomToMaplet={authoring.handleFitMaplet}
			onSetEntryVisible={presentation.setMapStackVisibility}
			onSetEntryIsolated={presentation.setMapStackIsolation}
			onRemoveEntry={presentation.removeFromMapStack}
			onOpenDraftEditor={(workspaceId) => void authoring.openDraftEditor(workspaceId)}
			onZoomToDraft={authoring.zoomToDraft}
			onClear={presentation.clearMapStackAndVisibility}
			onClose={() => routing.navigateToView('datasets')}
		/>
	)

	const canvasToolbarSlot =
		!isMobile && stance === 'author' ? (
			<Suspense fallback={null}>
				<LazyToolbar
					datasetActions={{
						authoringIntent: authoring.mapAuthoringIntent,
						onExportGeoJSON: authoring.exportGeoJSON,
						onExportSHP: authoring.exportSHP,
						canExport: authoring.stats.total > 0,
						onImport: authoring.handleImport,
						onClear: authoring.handleClear,
						onPublishNew: publishing.handlePublishNew,
						canPublishNew: publishing.canPublishNew,
						onPublishUpdate: publishing.handlePublishUpdate,
						canPublishUpdate: publishing.canPublishUpdate,
						onPublishCopy: publishing.handlePublishCopy,
						canPublishCopy: publishing.canPublishCopy,
						onProposeEdit: publishing.handleProposeEdit,
						canProposeEdit: publishing.canProposeEdit,
						publishMode: authoring.datasetPublishMode,
						isPublishing: authoring.isPublishing,
					}}
					showSidebarTrigger={false}
					onSearchResultSelect={presentation.handleSearchResultSelect}
					onInspectorDeactivate={inspector.disableInspector}
					onStartNewDataset={authoring.startNewDataset}
					onCancelEditing={authoring.tearDownEditSession}
					onOsmQueryClick={osmQuery.handleOsmQueryClick}
					onOsmQueryView={osmQuery.handleOsmQueryView}
					onOsmAdvanced={() => authoring.setImportOsmDialogOpen(true)}
					mapStackOpen={shell.toolbarMapStackOpen}
					mapStackEntryCount={presentation.mapStackStats.total}
					mapStackVisibleCount={presentation.mapStackStats.visible}
					chatOpen={shell.threadVisible}
					onToggleMapStack={shell.toggleToolbarMapStack}
					onToggleChat={shell.handleToggleThread}
					onOpenSelectedCallout={authoring.handleOpenSelectedCallout}
					selectedFeatureCount={selectionCount}
					selectedFeatureHasCallout={authoring.selectedFeatureHasCallout}
					calloutComposerActive={authoring.calloutComposerActive}
					calloutAnchorDrawing={authoring.calloutAnchorDrawing}
					destination={
						authoring.activeDraftPublishChannel ? authoring.currentDestination : undefined
					}
					audienceOptions={authoring.publishAudienceOptions}
					selectedAudienceId={authoring.selectedAudienceId}
					onAudienceChange={authoring.handleAudienceChange}
					onActivateDestination={authoring.openCurrentDestination}
					onLeaveDestination={authoring.leaveCurrentDestination}
				/>
			</Suspense>
		) : null

	const statusBarSlot = (
		<StudioStatusBar
			mapRef={map}
			mapReady={mounted}
			sightingsCount={catalog.sightings.length}
			beaconsCount={catalog.beacons.length}
			onRelayClick={shell.onRelaySettingsClick}
		/>
	)

	const chatSlot = !isMobile ? (
		<AssistantSidebar
			open={shell.desktopThread.open}
			geoEvents={catalog.geoEvents}
			mapContextEvents={catalog.mapContextEvents}
			availableFeatures={catalog.availableFeatures}
			getDatasetName={getDatasetName}
			onOpenSettings={() => routing.navigateToView('settings')}
			threadKey={shell.routeThreadKey}
			threadTitle={shell.routeThreadTitle}
			readOnly={shell.threadReadOnly}
			initialPrompt={shell.askInitialPrompt}
			onEnsureAuthoringTarget={
				shell.canEnsureAuthoringTarget ? shell.ensureRouteThreadMapTarget : undefined
			}
			authoringActionLabel={shell.threadAuthoringActionLabel}
			onClose={shell.desktopThread.close}
		/>
	) : null

	return (
		<StudioShell
			mapContainerRef={mapContainerRef}
			topBar={topBarSlot}
			banners={lensBarSlot}
			mobileTop={lensBarSlot}
			canvasToolbar={canvasToolbarSlot}
			shelf={shelfSlot}
			marginCollapsed={shell.desktopMarginCollapsed}
			marginId="earthly-margin-panel"
			statusBar={statusBarSlot}
			chat={chatSlot}
			threadOpen={shell.desktopThread.open}
			sidebar={
				<AppSidebar
					{...shell.sharedEntityPanelProps}
					mapletsPanel={mapletsPanel}
					isMobile={isMobile}
					layout="margin"
					onInboxUnreadCountChange={shell.setInboxUnreadCount}
					shelfPanel={shelfPanelSlot}
					discoverOpen={shell.discoverOpen}
					currentUserPubkey={currentUserPubkey ?? undefined}
					onLoadDataset={authoring.handleDatasetSelect}
					onOpenGeometryEditor={() => void contextEditor.handleOpenGeometryEditor()}
					onStoryEditorActiveChange={
						isMobile ? undefined : authoring.handleDesktopStoryEditorActiveChange
					}
					onCreateStory={storyEditor.handleCreateStory}
					onInspectStory={storyEditor.handleInspectStory}
					onCreateSighting={sightingEditor.handleCreateSighting}
					selectedSightingKey={sightingEditor.lastInspectedSightingKey}
					onInspectSighting={sightingEditor.handleInspectSighting}
					onClearSightingView={sightingEditor.clearSightingView}
					selectedBeaconKey={beaconController.lastInspectedBeaconKey}
					onShareLocation={beaconController.handleShareLocation}
					onInspectBeacon={beaconController.handleInspectBeacon}
					onClearBeaconView={beaconController.clearBeaconView}
				/>
			}
		>
			{shell.discoverOpen ? (
				<Suspense fallback={null}>
					<LazyDiscoverDialog
						open={shell.discoverOpen}
						onOpenChange={shell.handleDiscoverOpenChange}
						datasets={catalog.discoveryDatasets}
						stories={catalog.discoveryStories}
						contexts={catalog.discoveryContexts}
						onSelectItem={shell.handleSelectDiscoveryItem}
						onBrowseSightings={shell.handleBrowseDiscoverSightings}
						onCreatePrivateGroup={shell.handleCreateDiscoverPrivateGroup}
						onGetApp={shell.handleGetEarthlyApp}
						onTakeTour={shell.handleTakeDiscoverTour}
						tourReady
						loading={catalog.discoveryLoading}
					/>
				</Suspense>
			) : null}
			{catalog.savedRegionHydration.state === 'ready'
				? Object.entries(catalog.savedRegionHydration.regionDeletionTargets).map(
						([regionId, targets]) => (
							<SavedRegionDeletionMonitor key={regionId} regionId={regionId} targets={targets} />
						),
					)
				: null}
			<MapComponent
				className={cn(
					'w-full h-full touch-none',
					presentation.coordinatePickRequestId !== null && 'earthly-coordinate-pick-active',
				)}
				onLoad={(m) => {
					map.current = m
					setLoadedMap(m)
					setMounted(true)
					if (process.env.NODE_ENV !== 'production' && typeof window !== 'undefined') {
						;(window as unknown as Record<string, unknown>).__earthlyMap = m
					}
				}}
				mapSource={presentation.mapSource}
				onLocate={presentation.handleLocate}
				onLocateError={presentation.handleLocateError}
				attributionCompact
				showFullscreen={false}
				showBackgroundControl={false}
				controlsPosition={isMobile && !shell.mobileMapEditing ? 'top-right' : 'bottom-right'}
				controlsClassName={
					!isMobile
						? 'earthly-desktop-map-controls'
						: shell.mobileMapEditing
							? selectionCount > 0
								? 'bottom-[calc(var(--mobile-dock-height)+env(safe-area-inset-bottom)+114px)]'
								: 'bottom-[calc(var(--mobile-dock-height)+env(safe-area-inset-bottom)+70px)]'
							: undefined
				}
				controlsChildren={
					!isMobile ? (
						<ControlGroup>
							<MapDisplayPopover
								backgroundMode={
									presentation.mapSource.type === 'default' ? shell.mapBackgroundMode : undefined
								}
								onBackgroundModeChange={
									presentation.mapSource.type === 'default' ? setMapBackground : undefined
								}
								calloutsEnabled={presentation.calloutsEnabled}
								calloutDisplayMode={presentation.calloutDisplayMode}
								onToggleCallouts={() =>
									presentation.setCalloutsEnabled(!presentation.calloutsEnabled)
								}
								onCalloutDisplayModeChange={presentation.setCalloutDisplayMode}
								popupsEnabled={presentation.mapPopupsEnabled}
								popupPlacement={presentation.mapPopupPlacement}
								onTogglePopups={() => presentation.setMapPopupsEnabled((current) => !current)}
								onPopupPlacementChange={presentation.setMapPopupPlacement}
								theme={shell.theme}
								onThemeChange={shell.setTheme}
								inspectorActive={stance !== 'author' ? shell.inspectorActive : undefined}
								onToggleInspector={stance !== 'author' ? shell.toggleBrowseInspector : undefined}
								onOpenMeasure={
									stance !== 'author' ? () => shell.setBrowseMapTool('measure') : undefined
								}
								onOpenExcerpt={
									stance !== 'author' ? () => shell.setBrowseMapTool('excerpt') : undefined
								}
								onOpenShare={
									stance !== 'author' ? () => shell.setBrowseMapTool('share') : undefined
								}
								onOpenMapSettings={() => shell.setShowMapSettings(true)}
							/>
						</ControlGroup>
					) : stance !== 'author' ? (
						<Suspense fallback={null}>
							<LazyMobileMapActions
								onSearchResultSelect={presentation.handleSearchResultSelect}
								showBackgroundControl={presentation.mapSource.type === 'default'}
								calloutsEnabled={presentation.calloutsEnabled}
								calloutDisplayMode={presentation.calloutDisplayMode}
								onToggleCallouts={() =>
									presentation.setCalloutsEnabled(!presentation.calloutsEnabled)
								}
								onCalloutDisplayModeChange={presentation.setCalloutDisplayMode}
							/>
						</Suspense>
					) : null
				}
			>
				{presentation.coordinatePickRequestId !== null && loadedMap && (
					<button
						type="button"
						className="absolute inset-0 z-30 cursor-crosshair border-0 bg-transparent p-0"
						onClick={presentation.handleCoordinateReferenceMapClick}
						aria-label="Choose coordinate on map; press Enter to use the map center"
					/>
				)}
				<Editor />
			</MapComponent>
			<GeoEditorCanvasOverlays
				coordinatePickRequestId={presentation.coordinatePickRequestId}
				mapLoaded={Boolean(loadedMap)}
				geometryOperation={geometryOperation}
				isMobile={isMobile}
				stance={stance}
				activeDraftPublishChannel={authoring.activeDraftPublishChannel}
				mobileMapEditing={shell.mobileMapEditing}
				mapAuthoringIntent={authoring.mapAuthoringIntent}
				currentDestination={authoring.currentDestination}
				publishAudienceOptions={authoring.publishAudienceOptions}
				selectedAudienceId={authoring.selectedAudienceId}
				onAudienceChange={authoring.handleAudienceChange}
				onOpenPublishingScope={authoring.openCurrentDestination}
				onLeavePublishingScope={authoring.leaveCurrentDestination}
				mapError={presentation.mapError}
				sightingPlacementArmed={sightingEditor.placementArmed}
				mobileSearchOpen={shell.mobileSearchOpen}
				onCancelSightingPlacement={sightingEditor.cancelPlacement}
				multiSelectModifierLabel={authoring.multiSelectModifierLabel}
				selectionCount={selectionCount}
			/>
			<GeoEditorMapOverlays
				mapRef={map}
				mapContainerRef={mapContainerRef}
				mounted={mounted}
				currentUserPubkey={currentUser?.pubkey}
				catalog={catalog}
				authoring={authoring}
				presentation={presentation}
				shell={shell}
			/>
			{!isMobile &&
			stance !== 'author' &&
			(shell.browseMapTool !== null || shell.showMapSettings) ? (
				<Suspense fallback={null}>
					<LazyBrowseMapToolsHost
						activeTool={shell.browseMapTool}
						onActiveToolChange={shell.setBrowseMapTool}
						showMapSettings={shell.showMapSettings}
						onShowMapSettingsChange={shell.setShowMapSettings}
					/>
				</Suspense>
			) : null}
			{isMobile && (
				<Suspense fallback={null}>
					<LazyMobilePanel
						{...shell.sharedEntityPanelProps}
						mapletsPanel={mapletsPanel}
						currentUserPubkey={currentUser?.pubkey}
						onLoadDataset={authoring.loadDatasetForCurrentChannel}
						onOpenGeometryEditor={contextEditor.handleOpenGeometryEditor}
						onStoryEditorActiveChange={
							isMobile ? authoring.handleMobileStoryEditorActiveChange : undefined
						}
						onInspectMaplet={authoring.handleInspectMaplet}
						onZoomToMaplet={authoring.handleFitMaplet}
						onSetMapStackEntryVisible={presentation.setMapStackVisibility}
						onSetMapStackEntryIsolated={presentation.setMapStackIsolation}
						onRemoveMapStackEntry={presentation.removeFromMapStack}
						onOpenDraftEditor={authoring.openDraftEditor}
						onZoomToDraft={authoring.zoomToDraft}
						onClearMapStack={presentation.clearMapStackAndVisibility}
						mapEditPublishAction={
							<PublishDropdown
								authoringIntent={authoring.mapAuthoringIntent}
								canPublishNew={publishing.canPublishNew}
								canPublishUpdate={publishing.canPublishUpdate}
								canPublishCopy={publishing.canPublishCopy}
								canProposeEdit={publishing.canProposeEdit}
								onPublishNew={publishing.handlePublishNew}
								onPublishUpdate={publishing.handlePublishUpdate}
								onPublishCopy={publishing.handlePublishCopy}
								onProposeEdit={publishing.handleProposeEdit}
								isPublishing={authoring.isPublishing}
								publishMode={authoring.datasetPublishMode}
								publishingScope={authoring.currentDestination}
								audienceOptions={authoring.publishAudienceOptions}
								selectedAudienceId={authoring.selectedAudienceId}
								onAudienceChange={authoring.handleAudienceChange}
								onOpenPublishingScope={authoring.openCurrentDestination}
								onLeavePublishingScope={authoring.leaveCurrentDestination}
							/>
						}
						sightingsPanelProps={shell.mobileSightingsPanelProps}
						beaconsPanelProps={shell.mobileBeaconsPanelProps}
						storiesPanelProps={shell.mobileStoriesPanelProps}
					/>
				</Suspense>
			)}
			{shell.mobileMapEditing && (
				<Suspense fallback={null}>
					<LazyMobileDrawingChrome
						showStatus={!shell.mobilePanelOpen || shell.mobilePanelSnap === 'peek'}
						onDone={shell.finishMobileMapEdit}
						onAsk={shell.handleToggleThread}
						moreTools={
							<LazyMobileToolMenu
								dock
								additionalActions={
									<DropdownMenuItem onSelect={authoring.handleOpenSelectedCallout}>
										<MessageSquarePlus className="h-4 w-4" />
										{authoring.calloutAnchorDrawing || authoring.calloutComposerActive
											? 'Cancel map callout'
											: 'Add map callout'}
									</DropdownMenuItem>
								}
								panLocked={authoring.panLocked}
								onTogglePanLock={authoring.togglePanLock}
								magnifierEnabled={magnifier.magnifierEnabled}
								onToggleMagnifier={magnifier.toggleMagnifier}
								onExportGeoJSON={authoring.exportGeoJSON}
								onExportSHP={authoring.exportSHP}
								onImport={authoring.handleImport}
								onClear={authoring.handleClear}
								onCancelEditing={shell.finishMobileMapEdit}
								canExport={authoring.stats.total > 0}
								canClear={authoring.stats.total > 0}
								onPublishUpdate={publishing.handlePublishUpdate}
								canPublishUpdate={publishing.canPublishUpdate}
								onPublishCopy={publishing.handlePublishCopy}
								canPublishCopy={publishing.canPublishCopy}
								onProposeEdit={publishing.handleProposeEdit}
								canProposeEdit={publishing.canProposeEdit}
								isPublishing={authoring.isPublishing}
								publishMode={authoring.datasetPublishMode}
								onOsmClick={osmQuery.handleOsmQueryClick}
								onOsmView={osmQuery.handleOsmQueryView}
								onOsmAdvanced={() => authoring.setImportOsmDialogOpen(true)}
								calloutsEnabled={presentation.calloutsEnabled}
								calloutDisplayMode={presentation.calloutDisplayMode}
								onToggleCallouts={() =>
									presentation.setCalloutsEnabled(!presentation.calloutsEnabled)
								}
								onCycleCalloutDisplayMode={presentation.cycleCalloutDisplayMode}
							/>
						}
					/>
				</Suspense>
			)}
			{isMobile && !shell.mobileMapEditing && (
				<GeoEditorMobileDock
					mobileMapIsCovered={shell.mobileMapIsCovered}
					mobileBrowseIsOpen={shell.mobileBrowseIsOpen}
					threadVisible={shell.threadVisible}
					mobilePanelOpen={shell.mobilePanelOpen}
					currentUserPubkey={currentUserPubkey}
					retainedDraftCount={authoring.retainedDraftCount}
					inboxUnreadCount={shell.inboxUnreadCount}
					onShowBareMobileMap={shell.showBareMobileMap}
					onShowMobileBrowse={shell.showMobileBrowse}
					onStartCreate={shell.startCreate}
					onStartNewDataset={authoring.startNewDataset}
					onCreateTimeMap={() => navigateToRoute('/timemap/new/edit')}
					onCreateContext={contextEditor.handleCreateContext}
					onCreateStory={storyEditor.handleCreateStory}
					onCreateSighting={sightingEditor.handleCreateSighting}
					onShareLocation={beaconController.handleShareLocation}
					onChatClick={shell.handleMobileChatClick}
					onNavigateFromMobileMe={shell.navigateFromMobileMe}
					onOpenDiscover={shell.handleOpenDiscover}
					onTakeDiscoverTour={shell.handleTakeDiscoverTour}
				/>
			)}
			{debugEvent && debugDialogOpen && (
				<Suspense fallback={null}>
					<LazyDebugDialog
						event={debugEvent}
						open={debugDialogOpen}
						onOpenChange={setDebugDialogOpen}
					/>
				</Suspense>
			)}
			<ReferencePublishDialog />
			<StoryPublicationDialog />
			<StoryTargetDialog />
			{authoring.blossomUploadDialogOpen ? (
				<Suspense fallback={null}>
					<LazyBlossomUploadDialog
						open={authoring.blossomUploadDialogOpen}
						onOpenChange={authoring.setBlossomUploadDialogOpen}
						geojson={authoring.pendingPublishCollection ?? authoring.memoizedFeatureCollection}
						onUploadComplete={authoring.handleBlobUploadComplete}
						onPublishWithUpload={publishing.handlePublishWithBlossomUpload}
						onSkip={publishing.handlePublishNew}
						allowSkip={false}
						title="Map Size Warning"
					/>
				</Suspense>
			) : null}
			{authoring.importOsmDialogOpen ? (
				<Suspense fallback={null}>
					<LazyImportOsmDialog
						open={authoring.importOsmDialogOpen}
						onOpenChange={authoring.setImportOsmDialogOpen}
						mapCenter={
							map.current
								? (() => {
										const center = map.current.getCenter()
										return { lat: center.lat, lon: center.lng }
									})()
								: undefined
						}
						mapBounds={
							map.current
								? (() => {
										const bounds = map.current.getBounds()
										return {
											west: bounds.getWest(),
											south: bounds.getSouth(),
											east: bounds.getEast(),
											north: bounds.getNorth(),
										}
									})()
								: undefined
						}
						onImport={(features) => {
							if (!authoring.editor) return
							createAuthoring(authoring.editor).writeGeoJSON(features, { replace: false })
						}}
					/>
				</Suspense>
			) : null}
			<OsmResultsPanel onImport={osmQuery.handleOsmImport} onClose={osmQuery.clearOsmQuery} />
			{maplets.runtimes}
		</StudioShell>
	)
}
