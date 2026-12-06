import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act, createElement } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { EditorFeature, EditorMode, GeoEditor } from '@/features/geo-editor/core'
import {
	computeMapEditorStats,
	createMapEditorStore,
	DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS,
	MapEditorStoreProvider,
	useMapEditorStore,
	useMapEditorStoreApi,
	useOptionalMapEditorStoreApi,
} from './store'

function makePoint(id: string, coords: [number, number] = [13.4, 52.5]): EditorFeature {
	return {
		type: 'Feature',
		id,
		geometry: { type: 'Point', coordinates: coords },
		properties: { name: id },
	}
}

function makeLine(id: string): EditorFeature {
	return {
		type: 'Feature',
		id,
		geometry: {
			type: 'LineString',
			coordinates: [
				[13.4, 52.5],
				[13.5, 52.6],
			],
		},
		properties: { name: id },
	}
}

function makePolygon(id: string): EditorFeature {
	return {
		type: 'Feature',
		id,
		geometry: {
			type: 'Polygon',
			coordinates: [
				[
					[0, 0],
					[1, 0],
					[1, 1],
					[0, 1],
					[0, 0],
				],
			],
		},
		properties: { name: id },
	}
}

function makeMockEditor(initialMode: EditorMode = 'select') {
	let currentMode: EditorMode = initialMode
	const setMode = mock((next: EditorMode) => {
		currentMode = next
	})
	const setSnapping = mock((_enabled: boolean) => {})
	const setPanLocked = mock((_locked: boolean) => {})

	const editor = {
		getMode: () => currentMode,
		setMode,
		setSnapping,
		setPanLocked,
	} as unknown as GeoEditor

	return { editor, setMode, setSnapping, setPanLocked }
}

describe('createMapEditorStore isolation and pure editor state', () => {
	test('two independent store instances maintain completely isolated mode, features, selection, and display options', () => {
		const storeA = createMapEditorStore()
		const storeB = createMapEditorStore()

		const pointA = makePoint('a-1')
		const lineA = makeLine('a-2')
		const polygonB = makePolygon('b-1')

		// Mutate storeA across every core slice field
		storeA.getState().setMode('draw_polygon')
		storeA.getState().setFeatures([pointA, lineA])
		storeA.getState().setSelectedFeatureIds(['a-1'])
		storeA.getState().setSnappingEnabled(false)
		storeA.getState().setHistoryState(true, true)
		storeA.getState().setInspectorActive(true)
		storeA.getState().setDisplayOptions({
			backgroundMode: 'satellite',
			calloutsEnabled: false,
			calloutDisplayMode: 'compact',
			popupsEnabled: false,
			popupPlacement: 'dock',
			theme: 'dark',
		})

		// Verify storeB remains completely unaffected
		const stateB = storeB.getState()
		expect(stateB.mode).toBe('select')
		expect(stateB.features).toEqual([])
		expect(stateB.stats).toEqual({ points: 0, lines: 0, polygons: 0, total: 0 })
		expect(stateB.selectedFeatureIds).toEqual([])
		expect(stateB.snappingEnabled).toBe(true)
		expect(stateB.history).toEqual({ canUndo: false, canRedo: false })
		expect(stateB.inspectorActive).toBe(false)
		expect(stateB.displayOptions).toEqual(DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS)

		// Now mutate storeB differently and verify storeA retains its own state
		storeB.getState().setMode('draw_point')
		storeB.getState().setFeatures([polygonB])
		storeB.getState().setSelectedFeatureIds(['b-1'])
		storeB.getState().setBackgroundMode('combined')
		storeB.getState().setCalloutDisplayMode('collapsed')
		storeB.getState().setTheme('light')

		const stateA = storeA.getState()
		expect(stateA.mode).toBe('draw_polygon')
		expect(stateA.features).toEqual([pointA, lineA])
		expect(stateA.stats).toEqual({ points: 1, lines: 1, polygons: 0, total: 2 })
		expect(stateA.selectedFeatureIds).toEqual(['a-1'])
		expect(stateA.snappingEnabled).toBe(false)
		expect(stateA.history).toEqual({ canUndo: true, canRedo: true })
		expect(stateA.inspectorActive).toBe(true)
		expect(stateA.displayOptions).toEqual({
			backgroundMode: 'satellite',
			calloutsEnabled: false,
			calloutDisplayMode: 'compact',
			popupsEnabled: false,
			popupPlacement: 'dock',
			theme: 'dark',
		})

		expect(storeB.getState().mode).toBe('draw_point')
		expect(storeB.getState().features).toEqual([polygonB])
		expect(storeB.getState().stats).toEqual({ points: 0, lines: 0, polygons: 1, total: 1 })
		expect(storeB.getState().selectedFeatureIds).toEqual(['b-1'])
		expect(storeB.getState().displayOptions).toEqual({
			...DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS,
			backgroundMode: 'combined',
			calloutDisplayMode: 'collapsed',
			theme: 'light',
		})
	})

	test('merges partial initial state, computes initial stats, and resets cleanly', () => {
		const initialFeature = makePoint('init-1')
		const store = createMapEditorStore({
			mode: 'edit',
			features: [initialFeature],
			selectedFeatureIds: ['init-1'],
			snappingEnabled: false,
			inspectorActive: true,
			history: { canUndo: true },
			displayOptions: { backgroundMode: 'satellite', theme: 'dark' },
		})

		expect(store.getState().mode).toBe('edit')
		expect(store.getState().stats).toEqual({ points: 1, lines: 0, polygons: 0, total: 1 })
		expect(store.getState().history).toEqual({ canUndo: true, canRedo: false })
		expect(store.getState().displayOptions).toEqual({
			...DEFAULT_MAP_EDITOR_DISPLAY_OPTIONS,
			backgroundMode: 'satellite',
			theme: 'dark',
		})

		store.getState().setMode('static')
		store.getState().setFeatures([])
		store.getState().toggleCallouts()
		store.getState().togglePopups()
		store.getState().toggleInspectorActive()

		expect(store.getState().displayOptions.calloutsEnabled).toBe(false)
		expect(store.getState().displayOptions.popupsEnabled).toBe(false)
		expect(store.getState().inspectorActive).toBe(false)

		store.getState().reset()
		expect(store.getState().mode).toBe('edit')
		expect(store.getState().features).toEqual([initialFeature])
		expect(store.getState().stats).toEqual({ points: 1, lines: 0, polygons: 0, total: 1 })
		expect(store.getState().inspectorActive).toBe(true)
		expect(store.getState().displayOptions.backgroundMode).toBe('satellite')
		expect(store.getState().displayOptions.calloutsEnabled).toBe(true)
	})

	test('synchronizes mode, snapping, and pan lock only with its own attached GeoEditor', () => {
		const mockA = makeMockEditor('select')
		const mockB = makeMockEditor('select')
		const storeA = createMapEditorStore({ editor: mockA.editor })
		const storeB = createMapEditorStore({ editor: mockB.editor })

		storeA.getState().setMode('draw_linestring')
		storeA.getState().setPanLocked(true)
		storeA.getState().setSnappingEnabled(false)

		expect(mockA.setMode).toHaveBeenCalledWith('draw_linestring')
		expect(mockA.setPanLocked).toHaveBeenCalledWith(true)
		expect(mockA.setSnapping).toHaveBeenCalledWith(false)
		expect(mockB.setMode).not.toHaveBeenCalled()
		expect(mockB.setPanLocked).not.toHaveBeenCalled()
		expect(mockB.setSnapping).not.toHaveBeenCalled()

		// Leaving a drawing mode automatically releases panLocked on that editor only
		storeA.getState().setMode('select')
		expect(storeA.getState().panLocked).toBe(false)
		expect(mockA.setPanLocked).toHaveBeenLastCalledWith(false)
		expect(mockB.setPanLocked).not.toHaveBeenCalled()
		expect(storeB.getState().mode).toBe('select')
		expect(storeB.getState().panLocked).toBe(false)
		expect(storeB.getState().snappingEnabled).toBe(true)
	})

	test('computeMapEditorStats counts single and multi geometries accurately', () => {
		const stats = computeMapEditorStats([
			makePoint('p1'),
			{
				type: 'Feature',
				id: 'mp1',
				geometry: { type: 'MultiPoint', coordinates: [[0, 0]] },
				properties: {},
			},
			makeLine('l1'),
			makePolygon('poly1'),
		])
		expect(stats).toEqual({ points: 2, lines: 1, polygons: 1, total: 4 })
	})
})

describe('MapEditorStoreProvider and useMapEditorStore React context', () => {
	const originalGlobals = new Map(
		['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'].map(
			(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
		),
	)

	let createRoot: typeof import('react-dom/client').createRoot
	let container: HTMLElement
	let root: Root | null = null

	beforeAll(async () => {
		const { window } = parseHTML('<html><body></body></html>')
		Object.assign(globalThis, {
			window,
			document: window.document,
			HTMLElement: window.HTMLElement,
			Node: window.Node,
			IS_REACT_ACT_ENVIRONMENT: true,
		})
		;({ createRoot } = await import('react-dom/client'))
	})

	beforeEach(() => {
		container = document.createElement('div')
		document.body.append(container)
		root = createRoot(container)
	})

	afterEach(async () => {
		await act(() => root?.unmount())
		root = null
		container.remove()
	})

	afterAll(() => {
		for (const [key, descriptor] of originalGlobals) {
			if (descriptor) Object.defineProperty(globalThis, key, descriptor)
			else Reflect.deleteProperty(globalThis, key)
		}
	})

	test('renders two sibling MapEditorStoreProviders with completely independent reactive state', async () => {
		const storeA = createMapEditorStore({
			mode: 'select',
			displayOptions: { backgroundMode: 'osm' },
		})
		const storeB = createMapEditorStore({
			mode: 'draw_point',
			displayOptions: { backgroundMode: 'satellite' },
		})

		function Readout({ id }: { id: string }) {
			const mode = useMapEditorStore((state) => state.mode)
			const featureCount = useMapEditorStore((state) => state.features.length)
			const bg = useMapEditorStore((state) => state.displayOptions.backgroundMode)
			const api = useMapEditorStoreApi()
			return createElement(
				'div',
				{
					'data-id': id,
					'data-mode': mode,
					'data-count': String(featureCount),
					'data-bg': bg,
					'data-has-api': String(typeof api.getState === 'function'),
				},
				`${id}:${mode}:${featureCount}:${bg}`,
			)
		}

		await act(() =>
			root?.render(
				createElement(
					'div',
					null,
					createElement(
						MapEditorStoreProvider,
						{ store: storeA },
						createElement(Readout, { id: 'A' }),
					),
					createElement(
						MapEditorStoreProvider,
						{ store: storeB },
						createElement(Readout, { id: 'B' }),
					),
				),
			),
		)

		expect(container.querySelector('[data-id="A"]')?.textContent).toBe('A:select:0:osm')
		expect(container.querySelector('[data-id="B"]')?.textContent).toBe('B:draw_point:0:satellite')

		// Update only storeA and confirm only subtree A re-renders with new values
		await act(() => {
			storeA.getState().setMode('draw_polygon')
			storeA.getState().setFeatures([makePoint('p-a')])
			storeA.getState().setBackgroundMode('combined')
		})

		expect(container.querySelector('[data-id="A"]')?.textContent).toBe('A:draw_polygon:1:combined')
		expect(container.querySelector('[data-id="B"]')?.textContent).toBe('B:draw_point:0:satellite')
	})

	test('allocates an isolated store automatically when store prop is omitted', async () => {
		function SelfContained({ id }: { id: string }) {
			const mode = useMapEditorStore((s) => s.mode)
			const setMode = useMapEditorStore((s) => s.setMode)
			return createElement(
				'button',
				{
					type: 'button',
					'data-id': id,
					onClick: () => setMode('draw_linestring'),
				},
				`${id}:${mode}`,
			)
		}

		await act(() =>
			root?.render(
				createElement(
					'div',
					null,
					createElement(
						MapEditorStoreProvider,
						{ initialState: { mode: 'select' } },
						createElement(SelfContained, { id: 'left' }),
					),
					createElement(
						MapEditorStoreProvider,
						{ initialState: { mode: 'edit' } },
						createElement(SelfContained, { id: 'right' }),
					),
				),
			),
		)

		const leftBtn = container.querySelector<HTMLButtonElement>('[data-id="left"]')
		const rightBtn = container.querySelector<HTMLButtonElement>('[data-id="right"]')
		expect(leftBtn?.textContent).toBe('left:select')
		expect(rightBtn?.textContent).toBe('right:edit')

		await act(() => {
			leftBtn?.click()
		})

		expect(leftBtn?.textContent).toBe('left:draw_linestring')
		expect(rightBtn?.textContent).toBe('right:edit')
	})

	test('useOptionalMapEditorStoreApi returns null outside provider and useMapEditorStore throws', async () => {
		let optionalApi: unknown = 'unset'
		function OptionalProbe() {
			optionalApi = useOptionalMapEditorStoreApi()
			return null
		}

		await act(() => root?.render(createElement(OptionalProbe)))
		expect(optionalApi).toBeNull()

		function MissingProviderProbe() {
			const mode = useMapEditorStore((s) => s.mode)
			return createElement('span', null, mode)
		}

		expect(() => renderToStaticMarkup(createElement(MissingProviderProbe))).toThrow(
			'MapEditorStoreProvider',
		)
	})
})
