import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import type * as maplibregl from 'maplibre-gl'
import { act } from 'react'
import type { Root } from 'react-dom/client'

interface FakeMapInstance {
	options: Record<string, unknown>
	emit: (event: string, payload?: unknown) => void
	setStyleCalls: unknown[]
	setProjectionCalls: unknown[]
	flyToCalls: unknown[]
	removed: boolean
}

const createdMaps: FakeMapInstance[] = []

class FakeMapLibreMap {
	readonly options: Record<string, unknown>
	readonly listeners = new Map<string, Set<(event?: unknown) => void>>()
	readonly setStyleCalls: unknown[] = []
	readonly setProjectionCalls: unknown[] = []
	readonly flyToCalls: unknown[] = []
	removed = false
	private center: [number, number]
	private zoom: number
	private bearing: number
	private pitch: number
	private container: HTMLElement

	constructor(options: Record<string, unknown>) {
		this.options = options
		const initialCenter = Array.isArray(options.center)
			? ([Number(options.center[0]), Number(options.center[1])] as [number, number])
			: ([0, 0] as [number, number])
		this.center = initialCenter
		this.zoom = typeof options.zoom === 'number' ? options.zoom : 2
		this.bearing = typeof options.bearing === 'number' ? options.bearing : 0
		this.pitch = typeof options.pitch === 'number' ? options.pitch : 0
		this.container = options.container as HTMLElement
		createdMaps.push(this)
	}

	on(event: string, handler: (event?: unknown) => void) {
		const bucket = this.listeners.get(event) ?? new Set()
		bucket.add(handler)
		this.listeners.set(event, bucket)
	}

	off(event: string, handler: (event?: unknown) => void) {
		this.listeners.get(event)?.delete(handler)
	}

	emit(event: string, payload?: unknown) {
		for (const handler of this.listeners.get(event) ?? []) {
			handler(payload)
		}
	}

	getStyle() {
		return { sources: {} }
	}

	setStyle(style: unknown) {
		this.setStyleCalls.push(style)
	}

	setProjection(projection: unknown) {
		this.setProjectionCalls.push(projection)
	}

	getCenter() {
		return { lng: this.center[0], lat: this.center[1], wrap: () => this.getCenter() }
	}

	getZoom() {
		return this.zoom
	}

	getBearing() {
		return this.bearing
	}

	getPitch() {
		return this.pitch
	}

	getContainer() {
		return this.container
	}

	isMoving() {
		return false
	}

	jumpTo(next: { center?: [number, number]; zoom?: number; bearing?: number; pitch?: number }) {
		if (next.center) this.center = next.center
		if (next.zoom !== undefined) this.zoom = next.zoom
		if (next.bearing !== undefined) this.bearing = next.bearing
		if (next.pitch !== undefined) this.pitch = next.pitch
	}

	zoomTo(zoom: number) {
		this.zoom = zoom
	}

	easeTo(next: { pitch?: number }) {
		if (next.pitch !== undefined) this.pitch = next.pitch
	}

	flyTo(options: unknown) {
		this.flyToCalls.push(options)
	}

	resetNorthPitch() {
		this.bearing = 0
		this.pitch = 0
	}

	remove() {
		this.removed = true
	}
}

mock.module('maplibre-gl', () => ({
	Map: FakeMapLibreMap,
	Marker: class {},
	Popup: class {},
	setWorkerUrl: () => {},
	default: {
		Map: FakeMapLibreMap,
		Marker: class {},
		Popup: class {},
		setWorkerUrl: () => {},
	},
}))

const { MapCanvas, adaptLocateCoords, resolveMapCanvasStyles } = await import('./MapCanvas')

describe('MapCanvas pure helpers', () => {
	test('resolveMapCanvasStyles resolves single style, styles object, and combined fallbacks', () => {
		const singleStyle = 'https://tiles.example.test/style.json'
		expect(resolveMapCanvasStyles(singleStyle, undefined)).toEqual({
			light: singleStyle,
			dark: singleStyle,
		})

		const dualStyles = {
			light: 'https://tiles.example.test/light.json',
			dark: 'https://tiles.example.test/dark.json',
		}
		expect(resolveMapCanvasStyles(undefined, dualStyles)).toBe(dualStyles)

		expect(resolveMapCanvasStyles(singleStyle, { dark: dualStyles.dark })).toEqual({
			light: singleStyle,
			dark: dualStyles.dark,
		})

		expect(resolveMapCanvasStyles(undefined, undefined)).toBeUndefined()
	})

	test('adaptLocateCoords translates LocateCoords to { lon, lat, accuracy } | null', () => {
		expect(adaptLocateCoords(null)).toBeNull()
		expect(adaptLocateCoords({ longitude: 13.4, latitude: 52.5, accuracy: 12 })).toEqual({
			lon: 13.4,
			lat: 52.5,
			accuracy: 12,
		})
		expect(adaptLocateCoords({ longitude: -122.4, latitude: 37.8 })).toEqual({
			lon: -122.4,
			lat: 37.8,
		})
	})
})

describe('MapCanvas React component', () => {
	const originalGlobals = new Map(
		[
			'window',
			'document',
			'HTMLElement',
			'Element',
			'Node',
			'MutationObserver',
			'navigator',
			'IS_REACT_ACT_ENVIRONMENT',
		].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const),
	)

	let createRoot: typeof import('react-dom/client').createRoot
	let container: HTMLElement
	let root: Root | null = null

	beforeAll(async () => {
		const { window } = parseHTML('<html><body></body></html>')
		const matchMedia = () => ({
			matches: false,
			media: '(prefers-color-scheme: dark)',
			addEventListener: () => {},
			removeEventListener: () => {},
		})
		Object.assign(window, { matchMedia })
		class FakeMutationObserver {
			observe() {}
			disconnect() {}
		}
		Object.assign(globalThis, {
			window,
			document: window.document,
			HTMLElement: window.HTMLElement,
			Element: window.Element,
			Node: window.Node,
			MutationObserver: FakeMutationObserver,
			IS_REACT_ACT_ENVIRONMENT: true,
		})
		;({ createRoot } = await import('react-dom/client'))
	})

	beforeEach(() => {
		createdMaps.length = 0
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

	test('mounts MapLibre with style, viewport, controls, and fires onLoad exactly once on style.load', async () => {
		const onLoad = mock((_map: maplibregl.Map) => {})
		const customStyle = 'https://tiles.example.test/liberty.json'

		await act(() =>
			root?.render(
				<MapCanvas
					style={customStyle}
					viewport={{ center: [13.4, 52.5], zoom: 11, bearing: 15, pitch: 20 }}
					onLoad={onLoad}
					controlsPosition="top-right"
					controlsClassName="custom-controls-rail"
					controlsChildren={
						<button type="button" data-testid="custom-extra-control">
							Extra
						</button>
					}
				/>,
			),
		)

		expect(createdMaps).toHaveLength(1)
		const instance = createdMaps[0]
		if (!instance) throw new Error('Expected MapLibre instance to be created')
		expect(instance.options.style).toBe(customStyle)
		expect(instance.options.center).toEqual([13.4, 52.5])
		expect(instance.options.zoom).toBe(11)
		expect(instance.options.bearing).toBe(15)
		expect(instance.options.pitch).toBe(20)
		expect(instance.options.canvasContextAttributes).toEqual({ preserveDrawingBuffer: true })

		// Controls render with requested position, class, built-in toggles, and controlsChildren
		const controls = container.querySelector('[role="group"][aria-label="Map controls"]')
		expect(controls).not.toBeNull()
		expect(controls?.className).toContain('top-2 right-2')
		expect(controls?.className).toContain('custom-controls-rail')
		expect(container.querySelector('[aria-label="Zoom in"]')).not.toBeNull()
		expect(container.querySelector('[aria-label="Toggle fullscreen"]')).not.toBeNull()
		// Initial viewport pitch is 20 (> 1), so pitch toggle offers resetting to top-down view
		expect(container.querySelector('[aria-label="Reset to top-down view"]')).not.toBeNull()
		expect(container.querySelector('[aria-label="Switch to globe projection"]')).not.toBeNull()
		expect(container.querySelector('[aria-label="Track my location"]')).not.toBeNull()
		expect(container.querySelector('[data-testid="custom-extra-control"]')).not.toBeNull()

		// onLoad fires exactly once when style.load fires (not again on subsequent style.load)
		expect(onLoad).not.toHaveBeenCalled()
		await act(() => {
			instance.emit('style.load')
		})
		expect(onLoad).toHaveBeenCalledTimes(1)
		await act(() => {
			instance.emit('style.load')
		})
		expect(onLoad).toHaveBeenCalledTimes(1)
	})

	test('respects showControls, showFullscreen, showPitch, showGlobe, and showLocate toggles', async () => {
		await act(() =>
			root?.render(
				<MapCanvas
					showControls={true}
					showFullscreen={false}
					showPitch={false}
					showGlobe={false}
					showLocate={false}
				/>,
			),
		)

		expect(container.querySelector('[aria-label="Zoom in"]')).not.toBeNull()
		expect(container.querySelector('[aria-label="Toggle fullscreen"]')).toBeNull()
		expect(container.querySelector('[aria-label="Switch to 3D view"]')).toBeNull()
		expect(container.querySelector('[aria-label="Switch to globe projection"]')).toBeNull()
		expect(container.querySelector('[aria-label="Track my location"]')).toBeNull()

		await act(() => root?.render(<MapCanvas showControls={false} />))
		expect(container.querySelector('[role="group"][aria-label="Map controls"]')).toBeNull()
	})

	test('integrates MapDisplayPopover when displayOptions is provided and forwards callbacks', async () => {
		const onBackgroundModeChange = mock(() => {})
		const onToggleCallouts = mock(() => {})
		const onCalloutDisplayModeChange = mock(() => {})
		const onThemeChange = mock(() => {})

		await act(() =>
			root?.render(
				<MapCanvas
					styles={{
						light: 'https://tiles.example.test/light.json',
						dark: 'https://tiles.example.test/dark.json',
					}}
					displayOptions={{
						backgroundMode: 'osm',
						onBackgroundModeChange,
						calloutsEnabled: true,
						calloutDisplayMode: 'full',
						onToggleCallouts,
						onCalloutDisplayModeChange,
						theme: 'dark',
						onThemeChange,
					}}
				/>,
			),
		)

		// Theme from displayOptions propagates to MapLibre initial style selection
		expect(createdMaps[0]?.options.style).toBe('https://tiles.example.test/dark.json')

		expect(container.querySelector('[data-testid="map-display-trigger"]')).not.toBeNull()
		const popover = container.querySelector('[data-testid="map-display-popover"]')
		expect(popover).not.toBeNull()

		const satelliteBtn = Array.from(popover?.querySelectorAll('button') ?? []).find((btn) =>
			btn.textContent?.includes('Satellite'),
		)
		const lightBtn = Array.from(popover?.querySelectorAll('button') ?? []).find((btn) =>
			btn.textContent?.includes('Light'),
		)

		await act(() => {
			satelliteBtn?.click()
			lightBtn?.click()
		})

		expect(onBackgroundModeChange).toHaveBeenCalledWith('satellite')
		expect(onThemeChange).toHaveBeenCalledWith('light')
	})

	test('wires onLocate and onLocateError through the built-in locate control', async () => {
		const onLocate = mock(() => {})
		const onLocateError = mock(() => {})
		const clearWatch = mock(() => {})
		let watchSuccess: ((pos: GeolocationPosition) => void) | undefined
		let watchFailure: ((error: GeolocationPositionError) => void) | undefined

		Object.defineProperty(globalThis, 'navigator', {
			configurable: true,
			value: {
				geolocation: {
					watchPosition: (
						success: (pos: GeolocationPosition) => void,
						failure: (error: GeolocationPositionError) => void,
					) => {
						watchSuccess = success
						watchFailure = failure
						return 42
					},
					clearWatch,
				},
			},
		})

		await act(() => root?.render(<MapCanvas onLocate={onLocate} onLocateError={onLocateError} />))

		const locateBtn = container.querySelector<HTMLButtonElement>('[aria-label="Track my location"]')
		expect(locateBtn).not.toBeNull()

		await act(() => {
			locateBtn?.click()
		})

		await act(() => {
			watchSuccess?.({
				coords: { longitude: 11.58, latitude: 48.14, accuracy: 9 },
			} as GeolocationPosition)
		})

		expect(onLocate).toHaveBeenCalledWith({ lon: 11.58, lat: 48.14, accuracy: 9 })

		// Clicking while tracking stops the watch and emits null
		const stopBtn = container.querySelector<HTMLButtonElement>(
			'[aria-label="Stop tracking location"]',
		)
		await act(() => {
			stopBtn?.click()
		})
		expect(clearWatch).toHaveBeenCalledWith(42)
		expect(onLocate).toHaveBeenLastCalledWith(null)

		// Restarting and receiving a geolocation error forwards to onLocateError
		const retryBtn = container.querySelector<HTMLButtonElement>('[aria-label="Track my location"]')
		await act(() => {
			retryBtn?.click()
		})
		const geoErr = { code: 1, message: 'Permission denied' } as GeolocationPositionError
		await act(() => {
			watchFailure?.(geoErr)
		})
		expect(onLocateError).toHaveBeenCalledWith(geoErr)
	})
})
