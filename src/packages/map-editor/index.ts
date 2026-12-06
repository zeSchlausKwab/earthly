/**
 * Public API for Earthly's standalone, Nostr-agnostic pure map-editor library.
 *
 * This module defines the library boundary: every export here is pure
 * MapLibre/GeoJSON/React/Zustand and carries zero Nostr, Blossom, router,
 * auth, wallet, chat, or host-singleton dependencies.
 */

export {
	ControlButton,
	ControlGroup,
	MapControls,
	useMap,
	type LocateCoords,
	type MapRef,
	type MapViewport,
} from '@/components/ui/map'

export {
	MapDisplayPopover,
	type MapDisplayBackground,
	type MapDisplayCalloutMode,
	type MapDisplayPopoverProps,
	type MapDisplayPopupPlacement,
	type MapDisplayTheme,
} from '@/features/geo-editor/components/map/MapDisplayPopover'

export {
	GeoEditor,
	HistoryManager,
	LayerManager,
	RenderingManager,
	SelectionManager,
	SnapManager,
	TransformManager,
	type DrawFeatureType,
	type EditorEvent,
	type EditorEventHandler,
	type EditorEventType,
	type EditorFeature,
	type EditorMode,
	type EditorStyles,
	type FittedMapSnapshotOptions,
	type FittedMapSnapshotResult,
	type GeoEditorOptions,
	type HistoryAction,
	type PrimitiveShape,
	type SelectionBounds,
	type SnapResult,
	type TransformOptions,
} from '@/features/geo-editor/core'

export type {
	ActiveGeometryInteraction,
	GeometryInteractionKind,
	MapCallout,
	MapCalloutLeader,
	MapCalloutMedia,
	MapCalloutSide,
	SelectionCandidateRequest,
} from '@/features/geo-editor/core/types'

export {
	adaptLocateCoords,
	MapCanvas,
	resolveMapCanvasStyles,
	type MapCanvasControlsPosition,
	type MapCanvasLocate,
	type MapCanvasProps,
	type MapCanvasStyleOption,
	type MapCanvasStyles,
} from './MapCanvas'

export {
	computeMapEditorStats,
	createMapEditorStore,
	DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS,
	MapEditorStoreProvider,
	useMapEditorStore,
	useMapEditorStoreApi,
	useOptionalMapEditorStoreApi,
	type MapEditorDisplayOptions,
	type MapEditorHistoryState,
	type MapEditorInitialState,
	type MapEditorStats,
	type MapEditorStoreActions,
	type MapEditorStoreApi,
	type MapEditorStoreProviderProps,
	type MapEditorStoreSnapshot,
	type MapEditorStoreState,
} from './store'

export {
	detectImportFormat,
	exportCsv,
	exportGeoJson,
	exportShapefile,
	featuresToFeatureCollection,
	getGeoJsonPasteCandidate,
	importCsv,
	importCsvAsFeatureCollection,
	importGeoFile,
	importGeoJsonFile,
	importShapefile,
	parseGeoJson,
	serializeGeoJson,
	triggerBlobDownload,
	type CsvExportResult,
	type GeoJsonExportResult,
	type ImportedGeoFileResult,
	type MapEditorImportFormat,
	type ShapefileExportResult,
} from './io'
