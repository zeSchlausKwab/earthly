/**
 * Instantiable pure map-editor store + React context.
 *
 * Designed on the standalone map-editor library seam so multiple independent
 * map editors can coexist in the same application without sharing a
 * process-wide singleton, browser storage, or host domain state.
 */

import { createContext, createElement, useContext, useRef, type ReactNode } from 'react'
import { useStore } from 'zustand'
import { createStore, type StoreApi } from 'zustand/vanilla'
import type {
	MapDisplayBackground,
	MapDisplayCalloutMode,
	MapDisplayPopupPlacement,
	MapDisplayTheme,
} from '@/features/geo-editor/components/map/MapDisplayPopover'
import type { EditorFeature, EditorMode, GeoEditor } from '@/features/geo-editor/core'
import type { ActiveGeometryInteraction } from '@/features/geo-editor/core/types'
import { isDrawingEditorMode } from '@/features/geo-editor/mobileDrawingGuidance'

export interface MapEditorStats {
	points: number
	lines: number
	polygons: number
	total: number
}

export interface MapEditorHistoryState {
	canUndo: boolean
	canRedo: boolean
}

export interface MapEditorDisplayOptions {
	backgroundMode: MapDisplayBackground
	calloutsEnabled: boolean
	calloutDisplayMode: MapDisplayCalloutMode
	popupsEnabled: boolean
	popupPlacement: MapDisplayPopupPlacement
	theme?: MapDisplayTheme
}

export const DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS: Readonly<MapEditorDisplayOptions> = Object.freeze({
	backgroundMode: 'osm',
	calloutsEnabled: true,
	calloutDisplayMode: 'full',
	popupsEnabled: true,
	popupPlacement: 'geometry',
})

export interface MapEditorInitialState {
	editor?: GeoEditor | null
	mode?: EditorMode
	features?: EditorFeature[]
	selectedFeatureIds?: string[]
	snappingEnabled?: boolean
	panLocked?: boolean
	canFinishDrawing?: boolean
	history?: Partial<MapEditorHistoryState>
	geometryOperation?: ActiveGeometryInteraction | null
	inspectorActive?: boolean
	displayOptions?: Partial<MapEditorDisplayOptions>
}

export interface MapEditorStoreSnapshot {
	editor: GeoEditor | null
	mode: EditorMode
	features: EditorFeature[]
	stats: MapEditorStats
	selectedFeatureIds: string[]
	snappingEnabled: boolean
	panLocked: boolean
	canFinishDrawing: boolean
	history: MapEditorHistoryState
	geometryOperation: ActiveGeometryInteraction | null
	inspectorActive: boolean
	displayOptions: MapEditorDisplayOptions
}

export interface MapEditorStoreActions {
	setEditor: (editor: GeoEditor | null) => void
	setMode: (mode: EditorMode) => void
	setFeatures: (features: EditorFeature[]) => void
	setSelectedFeatureIds: (ids: string[]) => void
	setSnappingEnabled: (enabled: boolean) => void
	setPanLocked: (locked: boolean) => void
	setCanFinishDrawing: (canFinish: boolean) => void
	setHistory: (history: MapEditorHistoryState) => void
	setHistoryState: (canUndo: boolean, canRedo: boolean) => void
	setGeometryOperation: (operation: ActiveGeometryInteraction | null) => void
	setInspectorActive: (active: boolean) => void
	toggleInspectorActive: () => void
	setDisplayOptions: (
		updates:
			| Partial<MapEditorDisplayOptions>
			| ((previous: MapEditorDisplayOptions) => MapEditorDisplayOptions),
	) => void
	setBackgroundMode: (backgroundMode: MapDisplayBackground) => void
	setCalloutsEnabled: (calloutsEnabled: boolean) => void
	toggleCallouts: () => void
	setCalloutDisplayMode: (calloutDisplayMode: MapDisplayCalloutMode) => void
	setPopupsEnabled: (popupsEnabled: boolean) => void
	togglePopups: () => void
	setPopupPlacement: (popupPlacement: MapDisplayPopupPlacement) => void
	setTheme: (theme: MapDisplayTheme | undefined) => void
	updateStats: () => void
	reset: () => void
}

export type MapEditorStoreState = MapEditorStoreSnapshot & MapEditorStoreActions
export type MapEditorStoreApi = StoreApi<MapEditorStoreState>

export function computeMapEditorStats(features: readonly EditorFeature[]): MapEditorStats {
	let points = 0
	let lines = 0
	let polygons = 0

	for (const feature of features) {
		const geometryType = feature.geometry?.type
		if (geometryType === 'Point' || geometryType === 'MultiPoint') {
			points += 1
		} else if (geometryType === 'LineString' || geometryType === 'MultiLineString') {
			lines += 1
		} else if (geometryType === 'Polygon' || geometryType === 'MultiPolygon') {
			polygons += 1
		}
	}

	return {
		points,
		lines,
		polygons,
		total: features.length,
	}
}

function buildInitialSnapshot(initial?: MapEditorInitialState): MapEditorStoreSnapshot {
	const features = initial?.features ? [...initial.features] : []
	const selectedFeatureIds = initial?.selectedFeatureIds ? [...initial.selectedFeatureIds] : []
	const displayOptions: MapEditorDisplayOptions = {
		...DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS,
		...initial?.displayOptions,
	}

	return {
		editor: initial?.editor ?? null,
		mode: initial?.mode ?? 'select',
		features,
		stats: computeMapEditorStats(features),
		selectedFeatureIds,
		snappingEnabled: initial?.snappingEnabled ?? true,
		panLocked: initial?.panLocked ?? false,
		canFinishDrawing: initial?.canFinishDrawing ?? false,
		history: {
			canUndo: initial?.history?.canUndo ?? false,
			canRedo: initial?.history?.canRedo ?? false,
		},
		geometryOperation: initial?.geometryOperation ?? null,
		inspectorActive: initial?.inspectorActive ?? false,
		displayOptions,
	}
}

/**
 * Create a fresh, isolated pure map-editor Zustand store instance.
 * Each call produces an independent store so multiple maps/editors can be
 * mounted simultaneously without colliding on global state.
 */
export function createMapEditorStore(initial?: MapEditorInitialState): MapEditorStoreApi {
	return createStore<MapEditorStoreState>((set, get) => ({
		...buildInitialSnapshot(initial),

		setEditor: (editor) => set({ editor }),

		setMode: (mode) => {
			const { editor, mode: previousMode, panLocked } = get()
			if (editor && editor.getMode() !== mode) {
				editor.setMode(mode)
			}
			const shouldUnlockPan =
				panLocked && isDrawingEditorMode(previousMode) && !isDrawingEditorMode(mode)
			if (shouldUnlockPan) {
				editor?.setPanLocked(false)
			}
			set({ mode, ...(shouldUnlockPan ? { panLocked: false } : {}) })
		},

		setFeatures: (features) => {
			const nextFeatures = [...features]
			set({
				features: nextFeatures,
				stats: computeMapEditorStats(nextFeatures),
			})
		},

		setSelectedFeatureIds: (selectedFeatureIds) =>
			set({ selectedFeatureIds: [...selectedFeatureIds] }),

		setSnappingEnabled: (snappingEnabled) => {
			const { editor } = get()
			editor?.setSnapping(snappingEnabled)
			set({ snappingEnabled })
		},

		setPanLocked: (panLocked) => {
			const { editor } = get()
			editor?.setPanLocked(panLocked)
			set({ panLocked })
		},

		setCanFinishDrawing: (canFinishDrawing) => set({ canFinishDrawing }),

		setHistory: (history) => set({ history: { ...history } }),

		setHistoryState: (canUndo, canRedo) => set({ history: { canUndo, canRedo } }),

		setGeometryOperation: (geometryOperation) => set({ geometryOperation }),

		setInspectorActive: (inspectorActive) => set({ inspectorActive }),

		toggleInspectorActive: () => set((state) => ({ inspectorActive: !state.inspectorActive })),

		setDisplayOptions: (updates) =>
			set((state) => ({
				displayOptions:
					typeof updates === 'function'
						? updates(state.displayOptions)
						: { ...state.displayOptions, ...updates },
			})),

		setBackgroundMode: (backgroundMode) =>
			set((state) => ({
				displayOptions: { ...state.displayOptions, backgroundMode },
			})),

		setCalloutsEnabled: (calloutsEnabled) =>
			set((state) => ({
				displayOptions: { ...state.displayOptions, calloutsEnabled },
			})),

		toggleCallouts: () =>
			set((state) => ({
				displayOptions: {
					...state.displayOptions,
					calloutsEnabled: !state.displayOptions.calloutsEnabled,
				},
			})),

		setCalloutDisplayMode: (calloutDisplayMode) =>
			set((state) => ({
				displayOptions: { ...state.displayOptions, calloutDisplayMode },
			})),

		setPopupsEnabled: (popupsEnabled) =>
			set((state) => ({
				displayOptions: { ...state.displayOptions, popupsEnabled },
			})),

		togglePopups: () =>
			set((state) => ({
				displayOptions: {
					...state.displayOptions,
					popupsEnabled: !state.displayOptions.popupsEnabled,
				},
			})),

		setPopupPlacement: (popupPlacement) =>
			set((state) => ({
				displayOptions: { ...state.displayOptions, popupPlacement },
			})),

		setTheme: (theme) =>
			set((state) => ({
				displayOptions: { ...state.displayOptions, theme },
			})),

		updateStats: () => set((state) => ({ stats: computeMapEditorStats(state.features) })),

		reset: () => set(buildInitialSnapshot(initial)),
	}))
}

const MapEditorStoreContext = createContext<MapEditorStoreApi | null>(null)

export interface MapEditorStoreProviderProps {
	/** Optional externally created store instance (from `createMapEditorStore`). */
	store?: MapEditorStoreApi
	/** Initial state used when the provider creates its own isolated store instance. */
	initialState?: MapEditorInitialState
	children?: ReactNode
}

/**
 * Provides an isolated map-editor store to a React subtree.
 * Pass `store` to share an explicit instance created via `createMapEditorStore()`,
 * or omit `store` to allocate one scoped to this provider's mount lifecycle.
 */
export function MapEditorStoreProvider({
	store,
	initialState,
	children,
}: MapEditorStoreProviderProps) {
	const internalStoreRef = useRef<MapEditorStoreApi | null>(null)
	if (!store && !internalStoreRef.current) {
		internalStoreRef.current = createMapEditorStore(initialState)
	}
	const activeStore = store ?? internalStoreRef.current
	if (!activeStore) {
		throw new Error('MapEditorStoreProvider failed to initialize a store instance.')
	}
	return createElement(MapEditorStoreContext.Provider, { value: activeStore }, children)
}

/** Access the raw contextual `MapEditorStoreApi` or `null` when rendered outside a provider. */
export function useOptionalMapEditorStoreApi(): MapEditorStoreApi | null {
	return useContext(MapEditorStoreContext)
}

/** Access the raw contextual `MapEditorStoreApi` (for imperative `getState`/`subscribe`). */
export function useMapEditorStoreApi(): MapEditorStoreApi {
	const store = useContext(MapEditorStoreContext)
	if (!store) {
		throw new Error('useMapEditorStoreApi must be used within a MapEditorStoreProvider')
	}
	return store
}

const identitySelector = <T>(state: T): T => state

/**
 * Subscribe to pure map-editor state from the nearest `MapEditorStoreProvider`.
 */
export function useMapEditorStore(): MapEditorStoreState
export function useMapEditorStore<T>(selector: (state: MapEditorStoreState) => T): T
export function useMapEditorStore<T = MapEditorStoreState>(
	selector?: (state: MapEditorStoreState) => T,
): T {
	const store = useContext(MapEditorStoreContext)
	if (!store) {
		throw new Error('useMapEditorStore must be used within a MapEditorStoreProvider')
	}
	return useStore(
		store,
		selector ?? (identitySelector as unknown as (state: MapEditorStoreState) => T),
	)
}
