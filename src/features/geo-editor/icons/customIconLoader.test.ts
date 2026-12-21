import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import { parseHTML } from 'linkedom'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { EARTHLY_SYMBOLS_PROPERTY } from '@/lib/geo/symbolPacks'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { BLOSSOM_SERVER_URL } from '../constants'
import { collectDatasetCustomSymbols } from '../hooks/useMapLayers'
import {
	CUSTOM_ICON_CACHE_MAX_ENTRIES,
	CUSTOM_ICON_MAX_BYTES,
	CUSTOM_ICON_MAX_DIMENSION_PX,
	blossomIconId,
	clearCustomSymbols,
	computeCustomIconDimensions,
	customColorIconImageId,
	emojiIconId,
	getRegisteredCustomSymbol,
	getRegisteredCustomSymbols,
	handleMissingCustomIconImage,
	loadCustomIconImageData,
	parseCustomIconImageRequest,
	registerCustomSymbols,
	resolveCustomIconUrl,
} from './customIconLoader'

interface CapturedBlob {
	url: string
	blob: Blob
	revoked: boolean
}

let capturedBlobs: CapturedBlob[] = []
let nextImageDims: { width: number; height: number } = { width: 64, height: 64 }
let failNextImageDecode = false
let drawnCalls: Array<{
	canvasWidth: number
	canvasHeight: number
	offsetX: number
	offsetY: number
	drawWidth: number
	drawHeight: number
}> = []

class MockImage {
	naturalWidth = 0
	naturalHeight = 0
	width = 0
	height = 0
	onload: (() => void) | null = null
	onerror: (() => void) | null = null
	private _src = ''

	get src(): string {
		return this._src
	}

	set src(value: string) {
		this._src = value
		this.naturalWidth = nextImageDims.width
		this.naturalHeight = nextImageDims.height
		this.width = nextImageDims.width
		this.height = nextImageDims.height
		queueMicrotask(() => {
			if (failNextImageDecode) {
				this.onerror?.()
			} else {
				this.onload?.()
			}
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

type RegisteredMapImage = {
	bitmap: { width: number; height: number; data: Uint8ClampedArray }
	options?: { pixelRatio?: number; sdf?: boolean }
}

function createFakeMap() {
	const images = new Map<string, RegisteredMapImage>()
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
const originalCreateObjectURL = URL.createObjectURL
const originalRevokeObjectURL = URL.revokeObjectURL
const originalFetch = globalThis.fetch

beforeAll(() => {
	const { window } = parseHTML('<html><body></body></html>')
	const createElement = window.document.createElement.bind(window.document)
	window.document.createElement = (name: string, options?: ElementCreationOptions) => {
		const element = createElement(name, options)
		if (name === 'canvas') {
			const canvas = element as HTMLCanvasElement
			Object.assign(canvas, {
				getContext: () => ({
					clearRect() {},
					drawImage(
						_img: unknown,
						offsetX: number,
						offsetY: number,
						drawWidth: number,
						drawHeight: number,
					) {
						drawnCalls.push({
							canvasWidth: canvas.width,
							canvasHeight: canvas.height,
							offsetX,
							offsetY,
							drawWidth,
							drawHeight,
						})
					},
					getImageData(_x: number, _y: number, width: number, height: number) {
						const data = new Uint8ClampedArray(width * height * 4)
						const cx = Math.floor(width / 2)
						const cy = Math.floor(height / 2)
						const idx = (cy * width + cx) * 4
						data[idx] = 220
						data[idx + 1] = 38
						data[idx + 2] = 38
						data[idx + 3] = 255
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
		Image: MockImage,
		ImageData: MockImageData,
	})

	URL.createObjectURL = ((blob: Blob) => {
		const url = `blob:test-${capturedBlobs.length + 1}`
		capturedBlobs.push({ url, blob, revoked: false })
		return url
	}) as typeof URL.createObjectURL

	URL.revokeObjectURL = ((url: string) => {
		const match = capturedBlobs.find((entry) => entry.url === url)
		if (match) match.revoked = true
	}) as typeof URL.revokeObjectURL
})

beforeEach(() => {
	clearCustomSymbols()
	capturedBlobs = []
	drawnCalls = []
	nextImageDims = { width: 64, height: 64 }
	failNextImageDecode = false
	globalThis.fetch = originalFetch
})

afterEach(() => {
	clearCustomSymbols()
	globalThis.fetch = originalFetch
})

afterAll(() => {
	URL.createObjectURL = originalCreateObjectURL
	URL.revokeObjectURL = originalRevokeObjectURL
	globalThis.fetch = originalFetch
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

const SAMPLE_SHA256 = 'a'.repeat(64)

function mockFetchOf(
	handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
): typeof fetch {
	return handler as unknown as typeof fetch
}

describe('customIconLoader registry and URL resolution', () => {
	it('registers valid NIP-30 custom symbols and drops unsafe or invalid entries', () => {
		const registered = registerCustomSymbols([
			{
				shortcode: 'trench_bunker',
				url: 'https://cdn.example.org/bunker.svg',
				sdf: true,
				alt: 'Bunker',
			},
			{
				shortcode: 'INVALID UPPER',
				url: 'https://cdn.example.org/bad.svg',
			},
			{
				shortcode: 'http_only',
				url: 'http://insecure.example.org/icon.png',
			},
			{
				shortcode: 'js_scheme',
				url: 'javascript:alert(1)',
			},
			{
				shortcode: 'data_uri',
				url: 'data:image/svg+xml,<svg/>',
			},
		])

		expect(registered).toHaveLength(1)
		expect(getRegisteredCustomSymbol(emojiIconId('trench_bunker'))).toEqual({
			shortcode: 'trench_bunker',
			url: 'https://cdn.example.org/bunker.svg',
			sdf: true,
			alt: 'Bunker',
		})
		expect(getRegisteredCustomSymbols()).toHaveLength(1)
		expect(getRegisteredCustomSymbol('emoji:http_only')).toBeUndefined()
		expect(getRegisteredCustomSymbol('lucide:anchor')).toBeUndefined()
	})

	it('merges metadata when the same shortcode and URL are re-registered', () => {
		registerCustomSymbols([
			{ shortcode: 'radar', url: 'https://cdn.example.org/radar.svg', sdf: true },
		])
		// NIP-30 event tag arrives without `sdf` metadata — must preserve `sdf: true`.
		registerCustomSymbols([
			{ shortcode: 'radar', url: 'https://cdn.example.org/radar.svg', source: 'event' },
		])

		expect(getRegisteredCustomSymbol('emoji:radar')).toEqual({
			shortcode: 'radar',
			url: 'https://cdn.example.org/radar.svg',
			sdf: true,
			source: 'event',
		})
	})

	it('resolves emoji:<shortcode> strictly from registry and blossom:<sha256> via Blossom server', () => {
		registerCustomSymbols([{ shortcode: 'radar', url: 'https://cdn.example.org/radar.png' }])

		expect(resolveCustomIconUrl('emoji:radar')).toBe('https://cdn.example.org/radar.png')
		expect(resolveCustomIconUrl('emoji:unregistered')).toBeNull()
		expect(resolveCustomIconUrl(blossomIconId(SAMPLE_SHA256))).toBe(
			`${BLOSSOM_SERVER_URL}/${SAMPLE_SHA256}`,
		)
		expect(
			resolveCustomIconUrl(blossomIconId(SAMPLE_SHA256), {
				blossomServer: 'https://media.example.net///',
			}),
		).toBe(`https://media.example.net/${SAMPLE_SHA256}`)

		// Strictly rejects raw URLs, bad hashes, non-HTTPS servers, and Lucide ids.
		expect(resolveCustomIconUrl('https://evil.example/icon.png')).toBeNull()
		expect(resolveCustomIconUrl('data:image/png;base64,AA==')).toBeNull()
		expect(resolveCustomIconUrl('lucide:anchor')).toBeNull()
		expect(resolveCustomIconUrl('blossom:not-a-sha256')).toBeNull()
		expect(
			resolveCustomIconUrl(blossomIconId(SAMPLE_SHA256), {
				blossomServer: 'http://insecure.example.net',
			}),
		).toBeNull()
	})
})

describe('computeCustomIconDimensions', () => {
	it('preserves aspect ratio and clamps output to <= 128x128 for both RGBA and SDF', () => {
		const wideRgba = computeCustomIconDimensions(512, 256, {
			sdf: false,
			maxDimensionPx: 128,
			explicitMaxDimension: true,
		})
		expect(wideRgba.canvasWidth).toBe(128)
		expect(wideRgba.canvasHeight).toBe(64)
		expect(wideRgba.drawWidth).toBe(128)
		expect(wideRgba.drawHeight).toBe(64)

		const tallSdf = computeCustomIconDimensions(100, 200, { sdf: true })
		expect(tallSdf.canvasWidth).toBeLessThanOrEqual(CUSTOM_ICON_MAX_DIMENSION_PX)
		expect(tallSdf.canvasHeight).toBeLessThanOrEqual(CUSTOM_ICON_MAX_DIMENSION_PX)
		expect(tallSdf.drawHeight / tallSdf.drawWidth).toBeCloseTo(2, 1)
		expect(tallSdf.offsetX).toBeGreaterThanOrEqual(16)
		expect(tallSdf.offsetY).toBeGreaterThanOrEqual(16)
		expect(tallSdf.sdfRadiusPx * 0.75).toBeLessThanOrEqual(tallSdf.offsetX)
	})
})

describe('loadCustomIconImageData', () => {
	it('loads PNG/WebP safely with credentials omitted, preserves aspect ratio, and revokes Blob URLs', async () => {
		let receivedInit: RequestInit | undefined
		nextImageDims = { width: 400, height: 200 }
		const fetchImpl = mockFetchOf(async (_input, init) => {
			receivedInit = init
			return new Response(new Uint8Array([137, 80, 78, 71]), {
				status: 200,
				headers: { 'content-type': 'image/png' },
			})
		})

		const loaded = await loadCustomIconImageData(blossomIconId(SAMPLE_SHA256), {
			fetchImpl,
			maxDimensionPx: 128,
		})

		expect(receivedInit?.credentials).toBe('omit')
		expect(loaded).not.toBeNull()
		expect(loaded?.sdf).toBe(false)
		expect(loaded?.width).toBe(128)
		expect(loaded?.height).toBe(64)
		expect(loaded?.data).toBeInstanceOf(Uint8ClampedArray)
		expect(capturedBlobs).toHaveLength(1)
		expect(capturedBlobs[0]?.revoked).toBe(true)
		expect(drawnCalls[0]).toEqual({
			canvasWidth: 128,
			canvasHeight: 64,
			offsetX: 0,
			offsetY: 0,
			drawWidth: 128,
			drawHeight: 64,
		})
	})

	it('binds default globalThis.fetch cleanly so real browsers never throw Illegal invocation', async () => {
		registerCustomSymbols([
			{ shortcode: 'window_fetch_check', url: 'https://cdn.example.org/window-fetch.png' },
		])
		let called = false
		globalThis.fetch = function strictWindowFetch(
			this: unknown,
			_input: string | URL | Request,
		): Promise<Response> {
			if (this !== globalThis && this !== undefined) {
				throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation")
			}
			called = true
			return Promise.resolve(
				new Response(new Uint8Array([137, 80, 78, 71]), {
					status: 200,
					headers: { 'content-type': 'image/png' },
				}),
			)
		} as unknown as typeof fetch

		const loaded = await loadCustomIconImageData('emoji:window_fetch_check')
		expect(called).toBe(true)
		expect(loaded).not.toBeNull()
		expect(loaded?.sdf).toBe(false)
	})

	it('sanitizes SVG markup BEFORE creating Blob URL and converts to SDF when sdf=true', async () => {
		registerCustomSymbols([
			{
				shortcode: 'unit_badge',
				url: 'https://cdn.example.org/unit.svg',
				sdf: true,
			},
		])

		const dirtySvg =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)">' +
			'<script>evil()</script>' +
			'<foreignObject><div>xss</div></foreignObject>' +
			'<image href="https://tracker.evil/pixel.png" />' +
			'<path d="M2 2h20v20H2z" fill="currentColor" onclick="steal()" />' +
			'</svg>'

		const fetchImpl = mockFetchOf(
			async () =>
				new Response(dirtySvg, {
					status: 200,
					headers: { 'content-type': 'image/svg+xml; charset=utf-8' },
				}),
		)

		const loaded = await loadCustomIconImageData('emoji:unit_badge', { fetchImpl })
		expect(loaded).not.toBeNull()
		expect(loaded?.sdf).toBe(true)
		expect(loaded?.width).toBeLessThanOrEqual(128)
		expect(loaded?.height).toBeLessThanOrEqual(128)

		// Verify the sanitized SVG written into the Blob has zero dangerous constructs.
		expect(capturedBlobs).toHaveLength(1)
		expect(capturedBlobs[0]?.revoked).toBe(true)
		const blobText = (await capturedBlobs[0]?.blob.text()) ?? ''
		expect(blobText).not.toContain('<script')
		expect(blobText).not.toContain('foreignObject')
		expect(blobText).not.toContain('onload')
		expect(blobText).not.toContain('onclick')
		expect(blobText).not.toContain('tracker.evil')
		expect(blobText).toContain('#000')

		// Verify SDF encoding: RGB channels are zeroed and alpha holds distance field.
		expect(loaded?.data.some((value, idx) => idx % 4 === 3 && value > 0)).toBe(true)
		const sdfBytes = loaded?.data ?? new Uint8ClampedArray()
		for (let i = 0; i < sdfBytes.length; i += 4) {
			expect(sdfBytes[i]).toBe(0)
			expect(sdfBytes[i + 1]).toBe(0)
			expect(sdfBytes[i + 2]).toBe(0)
		}
	})

	it('deduplicates concurrent in-flight fetches and caches decoded bitmaps', async () => {
		registerCustomSymbols([{ shortcode: 'port', url: 'https://cdn.example.org/port.webp' }])
		let fetchCount = 0
		const fetchImpl = mockFetchOf(async () => {
			fetchCount += 1
			await new Promise((resolve) => setTimeout(resolve, 15))
			return new Response(new Uint8Array([82, 73, 70, 70]), {
				status: 200,
				headers: { 'content-type': 'image/webp' },
			})
		})

		const [first, second, third] = await Promise.all([
			loadCustomIconImageData('emoji:port', { fetchImpl }),
			loadCustomIconImageData('emoji:port', { fetchImpl }),
			loadCustomIconImageData('emoji:port', { fetchImpl }),
		])

		expect(fetchCount).toBe(1)
		expect(first).not.toBeNull()
		expect(second).toBe(first)
		expect(third).toBe(first)

		// Subsequent call hits LRU cache with zero extra fetches.
		const fourth = await loadCustomIconImageData('emoji:port', { fetchImpl })
		expect(fetchCount).toBe(1)
		expect(fourth).toBe(first)
	})

	it('enforces bounded LRU eviction at CUSTOM_ICON_CACHE_MAX_ENTRIES', async () => {
		let fetchCalls = 0
		const fetchImpl = mockFetchOf(async () => {
			fetchCalls += 1
			return new Response(new Uint8Array([1, 2, 3, 4]), {
				status: 200,
				headers: { 'content-type': 'image/png' },
			})
		})

		// Fill cache to capacity + 2 extra icons; promote icon-0 so icon-1 is the LRU victim.
		const entries = Array.from({ length: CUSTOM_ICON_CACHE_MAX_ENTRIES + 2 }, (_, idx) => ({
			shortcode: `sym_${idx}`,
			url: `https://cdn.example.org/sym_${idx}.png`,
		}))
		registerCustomSymbols(entries)

		for (let i = 0; i < CUSTOM_ICON_CACHE_MAX_ENTRIES; i += 1) {
			const res = await loadCustomIconImageData(`emoji:sym_${i}`, { fetchImpl })
			expect(res).not.toBeNull()
		}
		expect(fetchCalls).toBe(CUSTOM_ICON_CACHE_MAX_ENTRIES)

		// Touch sym_0 so it becomes most-recently-used.
		await loadCustomIconImageData('emoji:sym_0', { fetchImpl })
		expect(fetchCalls).toBe(CUSTOM_ICON_CACHE_MAX_ENTRIES)

		// Insert 2 more -> evicts sym_1 and sym_2, keeps sym_0.
		await loadCustomIconImageData(`emoji:sym_${CUSTOM_ICON_CACHE_MAX_ENTRIES}`, { fetchImpl })
		await loadCustomIconImageData(`emoji:sym_${CUSTOM_ICON_CACHE_MAX_ENTRIES + 1}`, { fetchImpl })
		expect(fetchCalls).toBe(CUSTOM_ICON_CACHE_MAX_ENTRIES + 2)

		// sym_0 is still cached (0 extra fetch), sym_1 was evicted (1 extra fetch).
		await loadCustomIconImageData('emoji:sym_0', { fetchImpl })
		expect(fetchCalls).toBe(CUSTOM_ICON_CACHE_MAX_ENTRIES + 2)
		await loadCustomIconImageData('emoji:sym_1', { fetchImpl })
		expect(fetchCalls).toBe(CUSTOM_ICON_CACHE_MAX_ENTRIES + 3)
	})

	it('enforces strict byte cap (Content-Length and streaming body), MIME allowlist, invalid SVG, network errors, and timeout without throwing', async () => {
		registerCustomSymbols([
			{ shortcode: 'oversized_hdr', url: 'https://cdn.example.org/big1.png' },
			{ shortcode: 'oversized_stream', url: 'https://cdn.example.org/big2.png' },
			{ shortcode: 'bad_mime', url: 'https://cdn.example.org/page.html' },
			{ shortcode: 'bad_svg', url: 'https://cdn.example.org/not-svg.svg' },
			{ shortcode: 'offline', url: 'https://cdn.example.org/offline.png' },
			{ shortcode: 'slow', url: 'https://cdn.example.org/slow.png' },
			{ shortcode: 'bad_decode', url: 'https://cdn.example.org/corrupt.png' },
		])

		// 1. Declared Content-Length > 256 KB
		const bigHeaderRes = await loadCustomIconImageData('emoji:oversized_hdr', {
			fetchImpl: mockFetchOf(
				async () =>
					new Response(new Uint8Array(10), {
						status: 200,
						headers: {
							'content-type': 'image/png',
							'content-length': String(CUSTOM_ICON_MAX_BYTES + 1),
						},
					}),
			),
		})
		expect(bigHeaderRes).toBeNull()

		// 2. Streaming body > 256 KB with no Content-Length header
		const bigStreamRes = await loadCustomIconImageData('emoji:oversized_stream', {
			fetchImpl: mockFetchOf(async () => {
				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						controller.enqueue(new Uint8Array(200_000))
						controller.enqueue(new Uint8Array(100_000))
						controller.close()
					},
				})
				return new Response(stream, {
					status: 200,
					headers: { 'content-type': 'image/png' },
				})
			}),
		})
		expect(bigStreamRes).toBeNull()

		// 3. Disallowed MIME type
		const badMimeRes = await loadCustomIconImageData('emoji:bad_mime', {
			fetchImpl: mockFetchOf(
				async () =>
					new Response('<html><body>nope</body></html>', {
						status: 200,
						headers: { 'content-type': 'text/html' },
					}),
			),
		})
		expect(badMimeRes).toBeNull()

		// 4. Invalid SVG (missing <svg> root)
		const badSvgRes = await loadCustomIconImageData('emoji:bad_svg', {
			fetchImpl: mockFetchOf(
				async () =>
					new Response('<div>not an svg</div>', {
						status: 200,
						headers: { 'content-type': 'image/svg+xml' },
					}),
			),
		})
		expect(badSvgRes).toBeNull()

		// 5. Network / CORS failure
		const offlineRes = await loadCustomIconImageData('emoji:offline', {
			fetchImpl: mockFetchOf(async () => {
				throw new TypeError('Failed to fetch')
			}),
		})
		expect(offlineRes).toBeNull()

		// 6. Timeout enforcement
		const slowRes = await loadCustomIconImageData('emoji:slow', {
			timeoutMs: 60,
			fetchImpl: mockFetchOf(
				(_input, init) =>
					new Promise<Response>((_resolve, reject) => {
						init?.signal?.addEventListener('abort', () => {
							reject(new DOMException('Aborted', 'AbortError'))
						})
					}),
			),
		})
		expect(slowRes).toBeNull()

		// 7. Image decode error
		failNextImageDecode = true
		const decodeErrRes = await loadCustomIconImageData('emoji:bad_decode', {
			fetchImpl: mockFetchOf(
				async () =>
					new Response(new Uint8Array([1, 2, 3]), {
						status: 200,
						headers: { 'content-type': 'image/png' },
					}),
			),
		})
		expect(decodeErrRes).toBeNull()

		// 8. Unregistered shortcode returns null without throwing
		expect(await loadCustomIconImageData('emoji:does_not_exist')).toBeNull()
	})
})

describe('handleMissingCustomIconImage MapLibre bridge', () => {
	it('ignores non-custom ids and installs dual SDF/RGBA slots + repaint for full-color custom icons', async () => {
		const { map, images, getRepaints } = createFakeMap()
		expect(handleMissingCustomIconImage(map, 'lucide:anchor')).toBe(false)
		expect(handleMissingCustomIconImage(map, 'missing-basemap-icon')).toBe(false)
		expect(handleMissingCustomIconImage(map, 'https://evil.example/x.png')).toBe(false)
		expect(parseCustomIconImageRequest('earthly:rgba:emoji:radar')).toEqual({
			iconId: 'emoji:radar',
			isColorSlot: true,
		})
		expect(parseCustomIconImageRequest('earthly:rgba:lucide:anchor')).toBeNull()

		registerCustomSymbols([
			{ shortcode: 'radar', url: 'https://cdn.example.org/radar.png', sdf: false },
		])

		let resolveFetch!: (res: Response) => void
		const fetchImpl = mockFetchOf(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve
				}),
		)

		const colorId = customColorIconImageId('emoji:radar')
		expect(handleMissingCustomIconImage(map, 'emoji:radar', { fetchImpl })).toBe(true)

		// Immediately registers a visible SDF fallback dot on canonical slot (sdf: true)
		// and a 1x1 transparent RGBA sentinel on the color slot (sdf: false).
		const placeholder = images.get('emoji:radar')
		const colorPlaceholder = images.get(colorId)
		expect(placeholder).toBeDefined()
		expect(placeholder?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(placeholder?.bitmap.width).toBeGreaterThan(1)
		expect(colorPlaceholder?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(colorPlaceholder?.bitmap.width).toBe(1)
		expect(getRepaints()).toBe(0)

		// Resolve fetch -> canonical slot becomes 1x1 transparent SDF sentinel (sdf: true)
		// while sibling color slot receives the full-color RGBA bitmap (sdf: false)!
		resolveFetch(
			new Response(new Uint8Array([137, 80, 78, 71]), {
				status: 200,
				headers: { 'content-type': 'image/png' },
			}),
		)
		await new Promise((resolve) => setTimeout(resolve, 20))

		const installedCanonical = images.get('emoji:radar')
		const installedColor = images.get(colorId)
		expect(installedCanonical?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(installedCanonical?.bitmap.width).toBe(1)
		expect(installedColor?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(installedColor?.bitmap.width).toBeGreaterThan(1)
		expect(getRepaints()).toBe(1)

		// After style reload clears images, requesting EITHER slot installs BOTH synchronously from cache!
		images.clear()
		expect(handleMissingCustomIconImage(map, colorId, { fetchImpl })).toBe(true)
		expect(images.get('emoji:radar')?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get('emoji:radar')?.bitmap.width).toBe(1)
		expect(images.get(colorId)?.bitmap.data).toBe(installedColor?.bitmap.data)
		expect(images.get(colorId)?.options).toEqual({ pixelRatio: 2, sdf: false })
	})

	it('upgrades both SDF and RGBA slots automatically when requested via color slot first or registered later', async () => {
		const { map, images, getRepaints } = createFakeMap()
		globalThis.fetch = mockFetchOf(
			async () =>
				new Response(
					'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>',
					{
						status: 200,
						headers: { 'content-type': 'image/svg+xml' },
					},
				),
		)

		const colorId = customColorIconImageId('emoji:late_symbol')
		// Requested via earthly:rgba: slot before registration -> installs both placeholders & tracks map.
		expect(handleMissingCustomIconImage(map, colorId)).toBe(true)
		const placeholder = images.get('emoji:late_symbol')
		expect(placeholder?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(placeholder?.bitmap.width).toBeGreaterThan(1)
		expect(images.get(colorId)?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(images.get(colorId)?.bitmap.width).toBe(1)
		expect(getRepaints()).toBe(0)

		// Dataset registers sdf: true -> canonical slot upgrades to real SDF glyph, color slot stays 1x1 transparent RGBA!
		registerCustomSymbols([
			{ shortcode: 'late_symbol', url: 'https://cdn.example.org/late.svg', sdf: true },
		])
		await new Promise((resolve) => setTimeout(resolve, 25))

		const upgraded = images.get('emoji:late_symbol')
		expect(upgraded?.bitmap).not.toBe(placeholder?.bitmap)
		expect(upgraded?.bitmap.width).toBeGreaterThan(1)
		expect(upgraded?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get(colorId)?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(images.get(colorId)?.bitmap.width).toBe(1)
		expect(getRepaints()).toBe(1)

		// Toggling sdf: true -> false flips active bitmap cleanly to the color slot without SDF mixing!
		registerCustomSymbols([
			{ shortcode: 'late_symbol', url: 'https://cdn.example.org/late.svg', sdf: false },
		])
		await new Promise((resolve) => setTimeout(resolve, 25))

		expect(map.hasImage('emoji:late_symbol')).toBe(true)
		expect(map.hasImage(colorId)).toBe(true)
		expect(images.get('emoji:late_symbol')?.options).toEqual({ pixelRatio: 2, sdf: true })
		expect(images.get('emoji:late_symbol')?.bitmap.width).toBe(1)
		expect(images.get(colorId)?.options).toEqual({ pixelRatio: 2, sdf: false })
		expect(images.get(colorId)?.bitmap.width).toBeGreaterThan(1)
		expect(getRepaints()).toBe(2)
	})

	it('leaves fallback placeholder in place when aborted before load completes', async () => {
		const { map, images, getRepaints } = createFakeMap()
		registerCustomSymbols([{ shortcode: 'aborted_icon', url: 'https://cdn.example.org/a.png' }])
		const controller = new AbortController()
		let resolveFetch!: (res: Response) => void
		const fetchImpl = mockFetchOf(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve
				}),
		)

		expect(
			handleMissingCustomIconImage(map, 'emoji:aborted_icon', {
				signal: controller.signal,
				fetchImpl,
			}),
		).toBe(true)
		const placeholder = images.get('emoji:aborted_icon')
		controller.abort()

		resolveFetch(
			new Response(new Uint8Array([1, 2, 3]), {
				status: 200,
				headers: { 'content-type': 'image/png' },
			}),
		)
		await new Promise((resolve) => setTimeout(resolve, 20))

		expect(images.get('emoji:aborted_icon')).toBe(placeholder)
		expect(getRepaints()).toBe(0)
	})
})

describe('useMapLayers custom symbol collection (NIP-30 emoji tags + earthly:symbols)', () => {
	it('merges kind 37515 NIP-30 emoji tags with inline and resolved dataset earthly:symbols', () => {
		const inlineCollection: FeatureCollection & { properties?: Record<string, unknown> } = {
			type: 'FeatureCollection',
			properties: {
				[EARTHLY_SYMBOLS_PROPERTY]: [
					{
						shortcode: 'bunker',
						url: 'https://blossom.earthly.city/bunker.svg',
						sdf: true,
						alt: 'Fortified bunker',
					},
				],
			},
			features: [],
		}
		const resolvedCollection: FeatureCollection & { properties?: Record<string, unknown> } = {
			type: 'FeatureCollection',
			properties: {
				[EARTHLY_SYMBOLS_PROPERTY]: [
					{
						shortcode: 'supply_depot',
						url: 'https://blossom.earthly.city/depot.png',
					},
				],
			},
			features: [],
		}
		const fakeDataset = {
			event: {
				id: '1'.repeat(64),
				pubkey: '2'.repeat(64),
				kind: 37515,
				created_at: 1_700_000_000,
				content: '',
				sig: '3'.repeat(128),
				tags: [
					['d', 'frontline-map'],
					['emoji', 'bunker', 'https://blossom.earthly.city/bunker.svg'],
					['emoji', 'artillery', 'https://blossom.earthly.city/artillery.png'],
				],
			},
			featureCollection: inlineCollection,
		} as unknown as GeoDataset

		const collected = collectDatasetCustomSymbols([fakeDataset], () => resolvedCollection)
		registerCustomSymbols(collected)

		expect(getRegisteredCustomSymbol('emoji:bunker')).toEqual({
			shortcode: 'bunker',
			url: 'https://blossom.earthly.city/bunker.svg',
			sdf: true,
			alt: 'Fortified bunker',
			source: 'event',
		})
		expect(getRegisteredCustomSymbol('emoji:artillery')).toEqual({
			shortcode: 'artillery',
			url: 'https://blossom.earthly.city/artillery.png',
			source: 'event',
		})
		expect(getRegisteredCustomSymbol('emoji:supply_depot')).toEqual({
			shortcode: 'supply_depot',
			url: 'https://blossom.earthly.city/depot.png',
		})
		expect(resolveCustomIconUrl('emoji:artillery')).toBe(
			'https://blossom.earthly.city/artillery.png',
		)
	})
})
