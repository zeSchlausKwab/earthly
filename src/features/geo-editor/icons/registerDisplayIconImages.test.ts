import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import { parseHTML } from 'linkedom'
import type { Map as MapLibreMap } from 'maplibre-gl'
import {
	clearCustomSymbols,
	customColorIconImageId,
	registerCustomSymbols,
} from './customIconLoader'
import { handleMissingDisplayIconImage } from './registerDisplayIconImages'

type RegisteredImage = {
	bitmap: { width: number; height: number; data: Uint8ClampedArray }
	options?: { pixelRatio?: number; sdf?: boolean }
}

class ImmediateMockImage {
	naturalWidth = 64
	naturalHeight = 64
	width = 64
	height = 64
	onload: (() => void) | null = null
	onerror: (() => void) | null = null

	set src(_value: string) {
		queueMicrotask(() => {
			this.onload?.()
		})
	}
}

class MockImageData {
	constructor(
		readonly data: Uint8ClampedArray,
		readonly width: number,
		readonly height: number,
	) {}
}

function createFakeMap() {
	const images = new Map<string, RegisteredImage>()
	let repaints = 0
	const map = {
		hasImage: (id: string) => images.has(id),
		addImage: (
			id: string,
			bitmap: { width: number; height: number; data: Uint8ClampedArray },
			options?: { pixelRatio?: number; sdf?: boolean },
		) => {
			if (images.has(id)) throw new Error(`Duplicate image ${id}`)
			images.set(id, { bitmap, options })
		},
		removeImage: (id: string) => {
			images.delete(id)
		},
		triggerRepaint: () => {
			repaints += 1
		},
	} as unknown as MapLibreMap
	return { map, images, getRepaints: () => repaints }
}

const originalGlobals = new Map(
	['window', 'document', 'Image', 'ImageData'].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	),
)
const originalFetch = globalThis.fetch
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL

beforeAll(() => {
	const { window } = parseHTML('<html><body></body></html>')
	const createElement = window.document.createElement.bind(window.document)
	window.document.createElement = (name: string, options?: ElementCreationOptions) => {
		const element = createElement(name, options)
		if (name === 'canvas') {
			Object.assign(element, {
				getContext: () => ({
					beginPath() {},
					arc() {},
					fill() {},
					moveTo() {},
					lineTo() {},
					closePath() {},
					stroke() {},
					clearRect() {},
					drawImage() {},
					getImageData(_x: number, _y: number, width: number, height: number) {
						const data = new Uint8ClampedArray(width * height * 4)
						data[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 3] = 255
						return new MockImageData(data, width, height)
					},
				}),
			})
		}
		return element
	}

	Object.assign(globalThis, {
		window,
		document: window.document,
		Image: ImmediateMockImage,
		ImageData: MockImageData,
	})
	URL.createObjectURL = (() => 'blob:mock-icon') as typeof URL.createObjectURL
	URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL
})

beforeEach(() => {
	clearCustomSymbols()
	globalThis.fetch = originalFetch
})

afterEach(() => {
	clearCustomSymbols()
	globalThis.fetch = originalFetch
})

afterAll(() => {
	globalThis.fetch = originalFetch
	URL.createObjectURL = originalCreateObjectURL
	URL.revokeObjectURL = originalRevokeObjectURL
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

describe('handleMissingDisplayIconImage Phase 2 custom icon wiring', () => {
	it('resolves registered emoji:<shortcode> (SDF) and blossom:<sha256> (full-color RGBA) into separate SDF/non-SDF slots', async () => {
		const { map, images, getRepaints } = createFakeMap()
		const requestedUrls: string[] = []
		globalThis.fetch = (async (input: string | URL | Request) => {
			requestedUrls.push(String(input))
			return new Response(new Uint8Array([137, 80, 78, 71]), {
				status: 200,
				headers: { 'content-type': 'image/png' },
			})
		}) as unknown as typeof fetch

		registerCustomSymbols([
			{ shortcode: 'bunker', url: 'https://cdn.example.org/bunker.png', sdf: true },
		])
		const blossomId = `blossom:${'b'.repeat(64)}`
		const bunkerColorId = customColorIconImageId('emoji:bunker')
		const blossomColorId = customColorIconImageId(blossomId)

		expect(handleMissingDisplayIconImage(map, 'emoji:bunker')).toBe(true)
		expect(handleMissingDisplayIconImage(map, blossomId)).toBe(true)

		// Visible SDF fallback dots installed on canonical slots; 1x1 transparent RGBA on color slots.
		const emojiPlaceholder = images.get('emoji:bunker')
		const blossomPlaceholder = images.get(blossomId)
		expect(emojiPlaceholder?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(blossomPlaceholder?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get(bunkerColorId)?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(images.get(blossomColorId)?.options).toEqual({ pixelRatio: 2, sdf: false })

		await new Promise((resolve) => setTimeout(resolve, 25))

		expect(requestedUrls).toEqual([
			'https://cdn.example.org/bunker.png',
			`https://blossom.earthly.city/${'b'.repeat(64)}`,
		])
		// SDF icon lives in canonical slot (sdf: true) while color slot stays 1x1 transparent RGBA (sdf: false).
		expect(images.get('emoji:bunker')?.bitmap).not.toBe(emojiPlaceholder?.bitmap)
		expect(images.get('emoji:bunker')?.bitmap.width).toBeGreaterThan(1)
		expect(images.get('emoji:bunker')?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get(bunkerColorId)?.bitmap.width).toBe(1)
		expect(images.get(bunkerColorId)?.options).toEqual({ pixelRatio: 2, sdf: false })

		// Full-color Blossom icon mutes canonical SDF slot (1x1 transparent sdf: true) and renders in color slot (sdf: false).
		expect(images.get(blossomId)?.bitmap.width).toBe(1)
		expect(images.get(blossomId)?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get(blossomColorId)?.bitmap.width).toBeGreaterThan(1)
		expect(images.get(blossomColorId)?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(getRepaints()).toBe(2)
	})

	it('falls back visibly without fetching for unknown or malformed emoji/blossom/rgba ids, and ignores basemap sprites', () => {
		const { map, images } = createFakeMap()
		let fetchCalls = 0
		globalThis.fetch = (async () => {
			fetchCalls += 1
			return new Response('', { status: 404 })
		}) as unknown as typeof fetch

		expect(handleMissingDisplayIconImage(map, 'emoji:missing_shortcode')).toBe(true)
		expect(handleMissingDisplayIconImage(map, 'emoji:BAD!SHORTCODE')).toBe(true)
		expect(handleMissingDisplayIconImage(map, 'blossom:not-64-hex')).toBe(true)
		expect(handleMissingDisplayIconImage(map, 'earthly:rgba:emoji:BAD!SHORTCODE')).toBe(true)
		expect(handleMissingDisplayIconImage(map, 'basemap-poi-park')).toBe(false)

		expect(fetchCalls).toBe(0)
		expect(images.get('emoji:missing_shortcode')?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get('emoji:BAD!SHORTCODE')?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get('blossom:not-64-hex')?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get('earthly:rgba:emoji:BAD!SHORTCODE')?.options).toEqual({
			pixelRatio: 2,
			sdf: false,
		})
		expect(images.has('basemap-poi-park')).toBe(false)
	})
})
