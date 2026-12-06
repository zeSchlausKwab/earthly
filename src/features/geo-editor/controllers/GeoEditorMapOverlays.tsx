import type * as maplibregl from 'maplibre-gl'
import type { RefObject } from 'react'
import { RunningBeaconBanner } from '@/components/RunningBeaconBanner'
import { MapCallouts } from '../callouts/MapCallouts'
import { CommentAnnotationPopup } from '../components/CommentAnnotationPopup'
import { LocationInspectorPopup } from '../components/LocationInspectorPopup'
import { Magnifier } from '../components/Magnifier'
import { EntityPinBubbles } from '../components/map/EntityPinBubbles'
import { MapFeatureHoverOverlay } from '../components/MapFeatureHoverOverlay'
import { SightingPlacementPreview } from '../components/SightingPlacementPreview'
import { UserLocationMarker } from '../components/UserLocationMarker'
import { MAGNIFIER_SIZE } from '../hooks'
import type { EarthlyAuthoringController } from './useEarthlyAuthoringController'
import type { EarthlyCatalogController } from './useEarthlyCatalogController'
import type { EarthlyPresentationController } from './useEarthlyPresentationController'
import type { EarthlyShellController } from './useEarthlyShellController'

export interface GeoEditorMapOverlaysProps {
	mapRef: RefObject<maplibregl.Map | null>
	mapContainerRef: RefObject<HTMLDivElement | null>
	mounted: boolean
	currentUserPubkey: string | undefined
	catalog: EarthlyCatalogController
	authoring: EarthlyAuthoringController
	presentation: EarthlyPresentationController
	shell: EarthlyShellController
}

/**
 * Interactive map-surface overlays (markers, pin bubbles, callouts, magnifier,
 * location inspector, hover/annotation popups, and live beacon banner).
 */
export function GeoEditorMapOverlays({
	mapRef,
	mapContainerRef,
	mounted,
	currentUserPubkey,
	catalog,
	authoring,
	presentation,
	shell,
}: GeoEditorMapOverlaysProps) {
	const {
		datasetManagement: { getDatasetName },
		viewModeController: { handleInspectDatasetWithoutFocus },
	} = catalog
	const { sightingEditor, beaconController } = authoring
	const { magnifier, inspector, mentionActions } = presentation

	return (
		<>
			<UserLocationMarker
				map={mapRef.current}
				coordinates={presentation.userLocation}
				accuracy={presentation.userLocation?.accuracy}
			/>
			<EntityPinBubbles
				mapRef={mapRef}
				mounted={mounted}
				sightings={presentation.visibleSightingsFromStack}
				beacons={presentation.visibleBeaconsFromStack}
				onInspectSighting={sightingEditor.handleInspectSighting}
				onInspectBeacon={beaconController.handleInspectBeacon}
			/>
			<MapCallouts
				mapRef={mapRef}
				mounted={mounted}
				enabled={presentation.calloutsEnabled}
				displayMode={presentation.calloutDisplayMode}
				draftFeatures={authoring.features}
				draftVisible={presentation.ordinaryDraftGeometryVisible}
				selectedFeatureIds={authoring.selectedFeatureIds}
				authoringFeatureId={authoring.calloutAuthoringFeatureId}
				canAuthor={presentation.datasetMapInteractionEnabled}
				visibleDatasets={presentation.visibleCalloutDatasets}
				availableFeatures={catalog.availableFeatures}
				onCalloutsChange={authoring.handleCalloutsChange}
				onComposerComplete={() => authoring.setCalloutAuthoringFeatureId(null)}
				onMentionVisibilityToggle={mentionActions.handleMentionVisibilityToggle}
				onMentionZoomTo={mentionActions.handleMentionZoomTo}
			/>
			<SightingPlacementPreview
				map={mapRef.current}
				geometry={
					sightingEditor.sightingEditorMode !== 'none'
						? (sightingEditor.placedGeometry ?? null)
						: null
				}
				mapReady={mounted}
			/>
			<Magnifier
				enabled={magnifier.magnifierEnabled}
				visible={magnifier.magnifierVisible}
				position={magnifier.magnifierPosition}
				center={magnifier.magnifierCenter}
				mainMap={mapRef.current}
				size={MAGNIFIER_SIZE}
				zoomOffset={magnifier.magnifierZoomOffset}
			/>
			<LocationInspectorPopup
				isOpen={shell.inspectorActive && inspector.inspectorClickPosition !== null}
				loading={inspector.reverseLookupStatus === 'loading'}
				error={inspector.reverseLookupError}
				result={inspector.reverseLookupResult}
				clickPosition={inspector.inspectorClickPosition}
				containerRef={mapContainerRef}
				onClose={() => {
					inspector.setInspectorClickPosition(null)
					inspector.setReverseLookupResult(null)
					inspector.setReverseLookupError(null)
				}}
			/>
			<MapFeatureHoverOverlay
				mapletLayerIds={presentation.mapletLayerIds}
				mapletLayersReady={presentation.mapletLayersReady}
				onInspectMaplet={authoring.handleSelectMapletFeature}
				mapRef={mapRef}
				containerRef={mapContainerRef}
				remoteLayersReady={presentation.remoteLayersReady}
				clusteredSourceId={presentation.clusteredSourceId}
				geoEventsRef={presentation.mapInteractionGeoEventsRef}
				currentUserPubkey={currentUserPubkey}
				getDatasetName={getDatasetName}
				handleInspectDatasetWithoutFocus={handleInspectDatasetWithoutFocus}
				resolveSourceCollection={presentation.resolveInspectedSourceCollection}
				sightingsRef={catalog.sightingsRef}
				onInspectSighting={sightingEditor.handleInspectSighting}
				popupsEnabled={presentation.mapPopupsEnabled}
				placementMode={presentation.mapPopupPlacement}
				toolbarOffset={presentation.mapPopupToolbarOffset}
				suppressed={
					presentation.mapPopupPlacement === 'dock' &&
					Boolean(presentation.displayedAnnotationPopupData)
				}
				presentationLayerIds={presentation.presentationLayerIds}
				presentationLayersReady={presentation.presentationLayersReady}
			/>
			{presentation.mapPopupsEnabled && (
				<CommentAnnotationPopup
					data={presentation.displayedAnnotationPopupData}
					containerRef={mapContainerRef}
					placementMode={presentation.mapPopupPlacement}
					toolbarOffset={presentation.mapPopupToolbarOffset}
					onHoverChange={presentation.handleAnnotationPopupHoverChange}
					availableFeatures={catalog.availableFeatures}
					onMentionVisibilityToggle={mentionActions.handleMentionVisibilityToggle}
					onMentionZoomTo={mentionActions.handleMentionZoomTo}
					onClose={presentation.handleCloseAnnotationPopup}
				/>
			)}
			{beaconController.isLive && (
				<RunningBeaconBanner
					subState={beaconController.subState}
					countdown={authoring.beaconBannerCountdown}
					onStop={beaconController.handleStopBeacon}
				/>
			)}
		</>
	)
}
