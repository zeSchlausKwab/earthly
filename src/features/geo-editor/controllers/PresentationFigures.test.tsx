import { AccountManager } from 'applesauce-accounts'
import { EventStore } from 'applesauce-core'
import { AccountsProvider, EventStoreProvider } from 'applesauce-react/providers'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
	getPmworldMaxZoom,
	hasPmworldAnnouncement,
	setPmworldState,
} from '../components/map/pmtilesProtocols'
import type { MapSource } from '../components/map/types'
import { useNostrMapLayerAnnouncements } from '../components/map/useNostrMapLayerAnnouncements'
import { useEditorStore } from '../store'
import { resolveFigureMapSource } from './PresentationFigures'

const originalGlobals = new Map(
	['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	),
)
const originalEditor = useEditorStore.getState()

let container: HTMLDivElement
let root: Root | undefined

beforeAll(() => {
	const { window } = parseHTML('<html><body></body></html>')
	Object.assign(globalThis, {
		window,
		document: window.document,
		HTMLElement: window.HTMLElement,
		Node: window.Node,
		IS_REACT_ACT_ENVIRONMENT: true,
	})
})

beforeEach(() => {
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})

afterEach(async () => {
	if (root) await act(() => root?.unmount())
	container.remove()
	setPmworldState({ announcement: null, maxZoom: 8 })
	useEditorStore.setState(originalEditor, true)
})

afterAll(() => {
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

describe('Story inline figure basemap initialization', () => {
	test('resolveFigureMapSource preserves default/blossom sources and unlocks PMTiles bounds so figure cameras stay exact', () => {
		const defaultSource: MapSource = { type: 'default', location: 'remote' }
		expect(resolveFigureMapSource(defaultSource)).toBe(defaultSource)

		const blossomSource: MapSource = { type: 'blossom', location: 'remote' }
		expect(resolveFigureMapSource(blossomSource)).toBe(blossomSource)

		const pmtilesSource: MapSource = {
			type: 'pmtiles',
			location: 'local',
			url: 'blob:local-basemap',
			pmtilesKind: 'vector',
			boundsLocked: true,
		}
		expect(resolveFigureMapSource(pmtilesSource)).toEqual({
			...pmtilesSource,
			boundsLocked: false,
		})
	})

	test('secondary default-source canvases do not wipe active Blossom pmworld tiles, and Blossom figures hydrate maxZoom immediately', async () => {
		const observedZooms: Array<number | null> = []
		function Probe({ mapSource }: { mapSource: MapSource }) {
			const maxZoom = useNostrMapLayerAnnouncements(mapSource)
			observedZooms.push(maxZoom)
			return null
		}

		// Simulate an active Blossom workspace with an already-resolved pmworld announcement.
		useEditorStore.setState({
			mapSource: { type: 'blossom', location: 'remote' },
			mapLayers: [
				{ id: 'world', title: 'World', kind: 'chunked-vector', enabled: true, opacity: 1 },
			],
		})
		setPmworldState({
			announcement: { u: { bbox: [0, 0, 45, 45], file: 'world-u.pmtiles', maxZoom: 11 } },
			maxZoom: 11,
		})
		expect(hasPmworldAnnouncement()).toBe(true)
		expect(getPmworldMaxZoom()).toBe(11)

		// Mounting a secondary default-source canvas while workspace is in Blossom mode must NOT wipe pmworldState.
		await act(() => {
			root?.render(
				<EventStoreProvider eventStore={new EventStore()}>
					<AccountsProvider manager={new AccountManager()}>
						<Probe key="default-secondary" mapSource={{ type: 'default', location: 'remote' }} />
					</AccountsProvider>
				</EventStoreProvider>,
			)
		})
		expect(hasPmworldAnnouncement()).toBe(true)
		expect(useEditorStore.getState().mapLayers).toHaveLength(1)

		// Mounting a fresh Blossom figure canvas must initialize tileSourceMaxZoom synchronously
		// from pmworldState and keep pmworldState intact while its own subscription resolves.
		observedZooms.length = 0
		await act(() => {
			root?.render(
				<EventStoreProvider eventStore={new EventStore()}>
					<AccountsProvider manager={new AccountManager()}>
						<Probe key="blossom-figure" mapSource={{ type: 'blossom', location: 'remote' }} />
					</AccountsProvider>
				</EventStoreProvider>,
			)
		})
		expect(observedZooms[0]).toBe(11)
		expect(observedZooms.at(-1)).toBe(11)
		expect(hasPmworldAnnouncement()).toBe(true)
		expect(useEditorStore.getState().mapLayers).toHaveLength(1)

		// Switching the workspace itself away from Blossom still clears shared pmworld state cleanly.
		useEditorStore.setState({ mapSource: { type: 'default', location: 'remote' } })
		await act(() => {
			root?.render(
				<EventStoreProvider eventStore={new EventStore()}>
					<AccountsProvider manager={new AccountManager()}>
						<Probe key="default-workspace" mapSource={{ type: 'default', location: 'remote' }} />
					</AccountsProvider>
				</EventStoreProvider>,
			)
		})
		expect(hasPmworldAnnouncement()).toBe(false)
		expect(useEditorStore.getState().mapLayers).toEqual([])
	})
})
