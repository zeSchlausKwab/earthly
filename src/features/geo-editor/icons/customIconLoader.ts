/**
 * Safe async loader, sanitizer, rasterizer, and MapLibre dynamic registration
 * for Phase 2 custom symbols (`emoji:<shortcode>` and `blossom:<64-hex-sha256>`).
 *
 * Security & resilience invariants:
 * - `emoji:<shortcode>` resolves STRICTLY from the in-memory registry populated
 *   from signed Nostr NIP-30 `emoji` tags and dataset `'earthly:symbols'` metadata
 *   — arbitrary/unregistered URLs are NEVER fetched.
 * - `blossom:<64-hex-sha256>` resolves strictly to `${blossomServer}/${sha256}`
 *   over `https://`.
 * - Every fetch enforces a strict timeout (default 5s), streaming byte cap
 *   (`<= 256 KB`), `credentials: 'omit'`, redirect HTTPS validation, and strict
 *   MIME allowlist (`image/png`, `image/webp`, `image/svg+xml`).
 * - Every `image/svg+xml` payload passes through `sanitizeSvgForRasterization`
 *   before creating a Blob URL and drawing onto an offscreen canvas (`<= 128×128`,
 *   preserving aspect ratio).
 * - Monochrome symbols (`sdf: true`) are converted through `alphaMaskToSdfData`
 *   so MapLibre tints them cleanly with `icon-color`.
 * - Any error returns `null` without throwing, leaving MapLibre's visible
 *   fallback marker (`earthly:icon-fallback`) in place.
 */

import type { Map as MapLibreMap } from 'maplibre-gl'
import {
	BLOSSOM_NAMESPACE,
	CUSTOM_SHORTCODE_RE,
	EMOJI_NAMESPACE,
	type CustomSymbolEntry,
	isValidCustomSymbolUrl,
	sanitizeSvgForRasterization,
} from '@/lib/geo/symbolPacks'
import { getBlossomServerUrl } from '../constants'
import {
	CUSTOM_COLOR_ICON_IMAGE_PREFIX,
	DISPLAY_ICON_GLYPH_LOGICAL_PX,
	isBlossomDisplayIcon,
	isCustomDisplayIcon,
	isEmojiDisplayIcon,
	parseDisplayIcon,
} from './displayIcon'
import { alphaMaskToSdfData } from './sdf'

/** Custom icons register at 2× pixelRatio to match bundled Lucide icons. */
export const CUSTOM_ICON_PIXEL_RATIO = 2
/** Hard maximum payload size accepted from remote custom icon fetches (256 KB). */
export const CUSTOM_ICON_MAX_BYTES = 256 * 1024
/** Hard maximum raster canvas width/height in pixels. */
export const CUSTOM_ICON_MAX_DIMENSION_PX = 128
/** Default fetch timeout in milliseconds. */
export const CUSTOM_ICON_FETCH_TIMEOUT_MS = 5_000
/** Maximum number of decoded custom icon bitmaps retained in the LRU cache. */
export const CUSTOM_ICON_CACHE_MAX_ENTRIES = 128

/** Default raster glyph box (48 logical px @ 2× = 96px) matching Lucide scaling. */
const CUSTOM_ICON_DEFAULT_GLYPH_PX = DISPLAY_ICON_GLYPH_LOGICAL_PX * CUSTOM_ICON_PIXEL_RATIO
const CUSTOM_ICON_SDF_CUTOFF = 0.25

/** Fallback dot geometry matching `registerDisplayIconImages.ts` (pure Uint8ClampedArray, no canvas). */
const FALLBACK_SDF_SIZE_PX = 144
const FALLBACK_SDF_DOT_RADIUS_PX = 28
const FALLBACK_SDF_SPREAD_PX = 32

export const ALLOWED_CUSTOM_ICON_MIME_TYPES: ReadonlySet<string> = new Set([
	'image/png',
	'image/webp',
	'image/svg+xml',
])

export interface CustomIconImageData {
	readonly width: number
	readonly height: number
	readonly data: Uint8ClampedArray
	readonly sdf: boolean
}

export interface LoadCustomIconOptions {
	/** Override the Blossom server base URL (defaults to `getBlossomServerUrl()`). */
	blossomServer?: string
	/** Override SDF generation (defaults to registered entry's `sdf`, else `false`). */
	sdf?: boolean
	/** Fetch & decode timeout in milliseconds (default 5000, max 30000). */
	timeoutMs?: number
	/** Maximum allowed response payload in bytes (default & hard cap 256 KB). */
	maxBytes?: number
	/** Maximum output canvas width/height in raster px (default & hard cap 128). */
	maxDimensionPx?: number
	/** Optional cancellation signal for this caller. */
	signal?: AbortSignal
	/** Optional fetch override (primarily for unit tests). */
	fetchImpl?: typeof fetch
}

export interface HandleMissingCustomIconOptions extends LoadCustomIconOptions {
	/** Optional pre-rendered visible SDF fallback image to display while loading. */
	fallbackImageData?: CustomIconImageData | ImageData | null
}

export interface CustomIconDimensions {
	readonly canvasWidth: number
	readonly canvasHeight: number
	readonly drawWidth: number
	readonly drawHeight: number
	readonly offsetX: number
	readonly offsetY: number
	readonly sdfRadiusPx: number
}

/** Canonical `emoji:<shortcode>` icon id. */
export function emojiIconId(shortcode: string): string {
	return `${EMOJI_NAMESPACE}:${shortcode}`
}

/** Canonical `blossom:<64-hex-sha256>` icon id. */
export function blossomIconId(sha256: string): string {
	return `${BLOSSOM_NAMESPACE}:${sha256}`
}

/** Sibling non-SDF (full-color RGBA) MapLibre style-image id for a custom icon. */
export function customColorIconImageId(iconId: string): string {
	return `${CUSTOM_COLOR_ICON_IMAGE_PREFIX}${iconId}`
}

/**
 * Parse a MapLibre missing-image id into its canonical custom icon id
 * (`emoji:<shortcode>` or `blossom:<64-hex-sha256>`) and whether it targets
 * the sibling non-SDF full-color slot (`earthly:rgba:<iconId>`).
 */
export function parseCustomIconImageRequest(
	imageId: string,
): { iconId: string; isColorSlot: boolean } | null {
	if (imageId.startsWith(CUSTOM_COLOR_ICON_IMAGE_PREFIX)) {
		const iconId = imageId.slice(CUSTOM_COLOR_ICON_IMAGE_PREFIX.length)
		return isCustomDisplayIcon(iconId) ? { iconId, isColorSlot: true } : null
	}
	return isCustomDisplayIcon(imageId) ? { iconId: imageId, isColorSlot: false } : null
}

/** 1×1 transparent sentinel used to mute the inactive SDF or RGBA slot. */
const TRANSPARENT_1X1_IMAGE = Object.freeze({
	width: 1,
	height: 1,
	data: new Uint8ClampedArray([0, 0, 0, 0]),
})

/** In-memory registry mapping `emoji:<shortcode>` -> normalized `CustomSymbolEntry`. */
const customSymbolRegistry = new Map<string, CustomSymbolEntry>()

/** Bounded LRU cache mapping cache key -> decoded raster/SDF image. */
const decodedIconCache = new Map<string, CustomIconImageData>()

/** Deduplicated in-flight fetch/decode promises keyed by cache key. */
const inFlightIconLoads = new Map<string, Promise<CustomIconImageData | null>>()

/** Maps that requested a custom `emoji:<shortcode>` before it was registered or before its definition changed. */
const trackedMapsByIconId = new Map<
	string,
	Set<{ ref: WeakRef<MapLibreMap>; signal?: AbortSignal }>
>()

/** Tracks active async map installations per map to avoid duplicate remove/add swaps. */
const pendingMapInstalls = new WeakMap<MapLibreMap, Set<string>>()

let pureFallbackImageData: CustomIconImageData | null = null

function getPureFallbackImageData(): CustomIconImageData {
	if (pureFallbackImageData) return pureFallbackImageData
	const size = FALLBACK_SDF_SIZE_PX
	const center = size / 2
	const r = FALLBACK_SDF_DOT_RADIUS_PX
	const mask = new Uint8ClampedArray(size * size * 4)
	for (let y = 0; y < size; y += 1) {
		const dy = y + 0.5 - center
		for (let x = 0; x < size; x += 1) {
			const dx = x + 0.5 - center
			const dist = Math.hypot(dx, dy)
			const coverage = Math.max(0, Math.min(1, r + 0.5 - dist))
			if (coverage > 0) {
				mask[(y * size + x) * 4 + 3] = Math.round(coverage * 255)
			}
		}
	}
	const sdf = alphaMaskToSdfData(mask, size, size, {
		radius: FALLBACK_SDF_SPREAD_PX,
		cutoff: CUSTOM_ICON_SDF_CUTOFF,
	})
	pureFallbackImageData = {
		width: size,
		height: size,
		data: sdf,
		sdf: true,
	}
	return pureFallbackImageData
}

function cacheKeyFor(
	iconId: string,
	url: string,
	sdf: boolean,
	maxDimensionPx: number,
	explicitMaxDimension: boolean,
): string {
	return `${iconId}|${url}|${sdf ? 'sdf' : 'rgba'}|${explicitMaxDimension ? maxDimensionPx : 'default'}`
}

function getCachedIcon(key: string): CustomIconImageData | undefined {
	const cached = decodedIconCache.get(key)
	if (!cached) return undefined
	// Promote to most-recently-used.
	decodedIconCache.delete(key)
	decodedIconCache.set(key, cached)
	return cached
}

function setCachedIcon(key: string, image: CustomIconImageData): void {
	decodedIconCache.delete(key)
	decodedIconCache.set(key, image)
	while (decodedIconCache.size > CUSTOM_ICON_CACHE_MAX_ENTRIES) {
		const oldestKey = decodedIconCache.keys().next().value
		if (oldestKey === undefined) break
		decodedIconCache.delete(oldestKey)
	}
}

function invalidateCacheForIcon(iconId: string): void {
	const prefix = `${iconId}|`
	for (const key of Array.from(decodedIconCache.keys())) {
		if (key.startsWith(prefix)) decodedIconCache.delete(key)
	}
	for (const key of Array.from(inFlightIconLoads.keys())) {
		if (key.startsWith(prefix)) inFlightIconLoads.delete(key)
	}
}

function trackMapForIcon(iconId: string, map: MapLibreMap, signal?: AbortSignal): void {
	let entries = trackedMapsByIconId.get(iconId)
	if (!entries) {
		entries = new Set()
		trackedMapsByIconId.set(iconId, entries)
	}
	for (const entry of Array.from(entries)) {
		const existing = entry.ref.deref()
		if (!existing || entry.signal?.aborted) {
			entries.delete(entry)
		} else if (existing === map) {
			entry.signal = signal
			return
		}
	}
	entries.add({ ref: new WeakRef(map), signal })
}

function getLiveTrackedMaps(iconId: string): Array<{ map: MapLibreMap; signal?: AbortSignal }> {
	const entries = trackedMapsByIconId.get(iconId)
	if (!entries) return []
	const live: Array<{ map: MapLibreMap; signal?: AbortSignal }> = []
	for (const entry of Array.from(entries)) {
		const map = entry.ref.deref()
		if (!map || entry.signal?.aborted) {
			entries.delete(entry)
		} else {
			live.push({ map, signal: entry.signal })
		}
	}
	if (entries.size === 0) trackedMapsByIconId.delete(iconId)
	return live
}

function getPendingInstalls(map: MapLibreMap): Set<string> {
	let set = pendingMapInstalls.get(map)
	if (!set) {
		set = new Set()
		pendingMapInstalls.set(map, set)
	}
	return set
}

function normalizeEntry(entry: CustomSymbolEntry): CustomSymbolEntry | null {
	if (!entry || typeof entry !== 'object') return null
	if (typeof entry.shortcode !== 'string' || !CUSTOM_SHORTCODE_RE.test(entry.shortcode)) return null
	if (!isValidCustomSymbolUrl(entry.url)) return null
	return {
		shortcode: entry.shortcode,
		url: entry.url,
		...(entry.sha256 ? { sha256: entry.sha256 } : {}),
		...(typeof entry.sdf === 'boolean' ? { sdf: entry.sdf } : {}),
		...(entry.alt ? { alt: entry.alt } : {}),
		...(entry.source ? { source: entry.source } : {}),
	}
}

/**
 * Register map-local NIP-30 / `'earthly:symbols'` custom symbols in memory so
 * `resolveCustomIconUrl` and MapLibre's missing-image handler can resolve
 * `emoji:<shortcode>` safely. Invalid entries are dropped defensively.
 */
export function registerCustomSymbols(entries: readonly CustomSymbolEntry[]): CustomSymbolEntry[] {
	if (!Array.isArray(entries) || entries.length === 0) return []
	const registered: CustomSymbolEntry[] = []

	for (const raw of entries) {
		const entry = normalizeEntry(raw)
		if (!entry) continue

		const key = emojiIconId(entry.shortcode)
		const existing = customSymbolRegistry.get(key)

		let next: CustomSymbolEntry
		let shouldRefreshMaps = false

		if (!existing) {
			next = entry
			shouldRefreshMaps = true
		} else if (existing.url === entry.url) {
			const nextSdf = entry.sdf !== undefined ? entry.sdf : existing.sdf
			next = {
				shortcode: entry.shortcode,
				url: entry.url,
				...((entry.sha256 ?? existing.sha256) ? { sha256: entry.sha256 ?? existing.sha256 } : {}),
				...(nextSdf !== undefined ? { sdf: nextSdf } : {}),
				...((entry.alt ?? existing.alt) ? { alt: entry.alt ?? existing.alt } : {}),
				...((entry.source ?? existing.source) ? { source: entry.source ?? existing.source } : {}),
			}
			if (Boolean(nextSdf) !== Boolean(existing.sdf)) {
				invalidateCacheForIcon(key)
				shouldRefreshMaps = true
			}
		} else {
			next = entry
			invalidateCacheForIcon(key)
			shouldRefreshMaps = true
		}

		customSymbolRegistry.set(key, next)
		registered.push(next)

		if (shouldRefreshMaps) {
			const tracked = getLiveTrackedMaps(key)
			for (const { map, signal } of tracked) {
				scheduleCustomIconInstall(map, key, signal ? { signal } : undefined)
			}
		}
	}

	return registered
}

/** Look up a registered `emoji:<shortcode>` custom symbol entry. */
export function getRegisteredCustomSymbol(iconId: string): CustomSymbolEntry | undefined {
	if (!isEmojiDisplayIcon(iconId)) return undefined
	return customSymbolRegistry.get(iconId)
}

/** Return a snapshot of all currently registered custom symbol entries. */
export function getRegisteredCustomSymbols(): CustomSymbolEntry[] {
	return Array.from(customSymbolRegistry.values())
}

/** Clear all registered custom symbols, cached decoded bitmaps, and in-flight fetches. */
export function clearCustomSymbols(): void {
	customSymbolRegistry.clear()
	decodedIconCache.clear()
	inFlightIconLoads.clear()
	trackedMapsByIconId.clear()
}

/**
 * Resolve a custom display icon id to its verified HTTPS asset URL:
 * - `emoji:<shortcode>`: resolved strictly from the in-memory registry.
 * - `blossom:<64-hex-sha256>`: resolved to `${blossomServer}/${sha256}`.
 * Returns `null` for unknown shortcodes, invalid ids, or non-HTTPS URLs.
 */
export function resolveCustomIconUrl(
	iconId: string,
	options?: { blossomServer?: string },
): string | null {
	if (isEmojiDisplayIcon(iconId)) {
		const entry = customSymbolRegistry.get(iconId)
		if (!entry || !isValidCustomSymbolUrl(entry.url)) return null
		return entry.url
	}

	if (isBlossomDisplayIcon(iconId)) {
		const parsed = parseDisplayIcon(iconId)
		if (!parsed) return null
		const baseServer = (options?.blossomServer ?? getBlossomServerUrl()).trim().replace(/\/+$/, '')
		const candidate = `${baseServer}/${parsed.name}`
		return isValidCustomSymbolUrl(candidate) ? candidate : null
	}

	return null
}

function parseMimeType(contentType: string | null): string | null {
	if (!contentType) return null
	const primary = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? ''
	return primary.length > 0 ? primary : null
}

async function readResponseBytesWithCap(
	response: Response,
	maxBytes: number,
): Promise<Uint8Array | null> {
	const contentLengthHeader = response.headers.get('content-length')
	if (contentLengthHeader) {
		const declared = Number.parseInt(contentLengthHeader, 10)
		if (Number.isFinite(declared) && declared > maxBytes) {
			await response.body?.cancel?.().catch(() => {})
			return null
		}
	}

	if (response.body && typeof response.body.getReader === 'function') {
		const reader = response.body.getReader()
		const chunks: Uint8Array[] = []
		let total = 0
		try {
			while (true) {
				const { done, value } = await reader.read()
				if (done) break
				if (!value) continue
				total += value.byteLength
				if (total > maxBytes) {
					await reader.cancel().catch(() => {})
					return null
				}
				chunks.push(value)
			}
		} finally {
			reader.releaseLock()
		}
		if (total === 0) return null
		const combined = new Uint8Array(total)
		let offset = 0
		for (const chunk of chunks) {
			combined.set(chunk, offset)
			offset += chunk.byteLength
		}
		return combined
	}

	const buffer = await response.arrayBuffer()
	if (buffer.byteLength === 0 || buffer.byteLength > maxBytes) return null
	return new Uint8Array(buffer)
}

function extractSvgViewBoxDimensions(svg: string): { width: number; height: number } | null {
	const match =
		/viewBox\s*=\s*["']\s*[-+0-9.eE]+[\s,]+[-+0-9.eE]+[\s,]+([0-9.eE]+)[\s,]+([0-9.eE]+)\s*["']/i.exec(
			svg,
		)
	if (!match) return null
	const width = Number(match[1])
	const height = Number(match[2])
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
		return null
	}
	return { width, height }
}

/**
 * Compute target offscreen canvas and draw dimensions preserving source aspect
 * ratio while strictly clamping output to `<= 128×128` raster pixels.
 */
export function computeCustomIconDimensions(
	sourceWidth: number,
	sourceHeight: number,
	options: { sdf: boolean; maxDimensionPx?: number; explicitMaxDimension?: boolean },
): CustomIconDimensions {
	const safeSourceW =
		Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : CUSTOM_ICON_DEFAULT_GLYPH_PX
	const safeSourceH =
		Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : CUSTOM_ICON_DEFAULT_GLYPH_PX
	const canvasCap = Math.max(
		16,
		Math.min(
			Math.round(options.maxDimensionPx ?? CUSTOM_ICON_MAX_DIMENSION_PX),
			CUSTOM_ICON_MAX_DIMENSION_PX,
		),
	)

	if (options.sdf) {
		const padding = Math.max(4, Math.round(canvasCap / 8))
		const glyphCap = Math.max(8, canvasCap - padding * 2)
		const scale = glyphCap / Math.max(safeSourceW, safeSourceH)
		const drawWidth = Math.max(1, Math.min(glyphCap, Math.round(safeSourceW * scale)))
		const drawHeight = Math.max(1, Math.min(glyphCap, Math.round(safeSourceH * scale)))
		const canvasWidth = Math.min(canvasCap, drawWidth + padding * 2)
		const canvasHeight = Math.min(canvasCap, drawHeight + padding * 2)
		const offsetX = Math.floor((canvasWidth - drawWidth) / 2)
		const offsetY = Math.floor((canvasHeight - drawHeight) / 2)
		const sdfRadiusPx = Math.max(4, Math.round(padding / (1 - CUSTOM_ICON_SDF_CUTOFF)))
		return {
			canvasWidth,
			canvasHeight,
			drawWidth,
			drawHeight,
			offsetX,
			offsetY,
			sdfRadiusPx,
		}
	}

	const targetCap = options.explicitMaxDimension
		? canvasCap
		: Math.min(canvasCap, CUSTOM_ICON_DEFAULT_GLYPH_PX)
	const scale = targetCap / Math.max(safeSourceW, safeSourceH)
	const drawWidth = Math.max(1, Math.min(canvasCap, Math.round(safeSourceW * scale)))
	const drawHeight = Math.max(1, Math.min(canvasCap, Math.round(safeSourceH * scale)))
	return {
		canvasWidth: drawWidth,
		canvasHeight: drawHeight,
		drawWidth,
		drawHeight,
		offsetX: 0,
		offsetY: 0,
		sdfRadiusPx: 0,
	}
}

function canRasterizeInDom(): boolean {
	return typeof document !== 'undefined' && typeof Image !== 'undefined'
}

function decodeBlobToImage(blob: Blob, timeoutMs: number): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const hasObjectUrl = typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
		if (!hasObjectUrl) {
			reject(new Error('URL.createObjectURL is not available'))
			return
		}

		const objectUrl = URL.createObjectURL(blob)
		const image = new Image()
		let settled = false

		const cleanup = () => {
			image.onload = null
			image.onerror = null
			clearTimeout(timer)
			if (typeof URL.revokeObjectURL === 'function') {
				try {
					URL.revokeObjectURL(objectUrl)
				} catch {
					// Ignore revoke failures in mock environments.
				}
			}
		}

		const timer = setTimeout(() => {
			if (settled) return
			settled = true
			cleanup()
			reject(new Error('Timed out decoding custom icon image'))
		}, timeoutMs)

		image.onload = () => {
			if (settled) return
			settled = true
			cleanup()
			resolve(image)
		}
		image.onerror = () => {
			if (settled) return
			settled = true
			cleanup()
			reject(new Error('Failed to decode custom icon image'))
		}
		image.src = objectUrl
	})
}

async function rasterizeCustomIconPayload(
	bytes: Uint8Array,
	mimeType: string,
	options: {
		sdf: boolean
		maxDimensionPx: number
		explicitMaxDimension: boolean
		timeoutMs: number
	},
): Promise<CustomIconImageData | null> {
	if (!canRasterizeInDom()) return null

	let blob: Blob
	let svgFallbackDims: { width: number; height: number } | null = null

	if (mimeType === 'image/svg+xml') {
		const rawSvg = new TextDecoder().decode(bytes)
		// ALWAYS sanitize SVG before creating any Blob URL or drawing to canvas.
		const sanitizedSvg = sanitizeSvgForRasterization(rawSvg)
		svgFallbackDims = extractSvgViewBoxDimensions(sanitizedSvg)
		const preparedSvg = options.sdf ? sanitizedSvg.replaceAll('currentColor', '#000') : sanitizedSvg
		blob = new Blob([preparedSvg], { type: 'image/svg+xml;charset=utf-8' })
	} else {
		// Copy into a plain ArrayBuffer-backed Uint8Array for strict BlobPart compatibility.
		const copy = new Uint8Array(bytes.byteLength)
		copy.set(bytes)
		blob = new Blob([copy], { type: mimeType })
	}

	const image = await decodeBlobToImage(blob, options.timeoutMs)
	const naturalWidth = image.naturalWidth || image.width || svgFallbackDims?.width || 0
	const naturalHeight = image.naturalHeight || image.height || svgFallbackDims?.height || 0
	const sourceWidth =
		naturalWidth > 0
			? naturalWidth
			: mimeType === 'image/svg+xml'
				? CUSTOM_ICON_DEFAULT_GLYPH_PX
				: 0
	const sourceHeight =
		naturalHeight > 0
			? naturalHeight
			: mimeType === 'image/svg+xml'
				? CUSTOM_ICON_DEFAULT_GLYPH_PX
				: 0
	if (sourceWidth <= 0 || sourceHeight <= 0) return null

	const dims = computeCustomIconDimensions(sourceWidth, sourceHeight, {
		sdf: options.sdf,
		maxDimensionPx: options.maxDimensionPx,
		explicitMaxDimension: options.explicitMaxDimension,
	})

	const canvas = document.createElement('canvas')
	canvas.width = dims.canvasWidth
	canvas.height = dims.canvasHeight
	const ctx = canvas.getContext('2d')
	if (!ctx) return null

	ctx.clearRect?.(0, 0, dims.canvasWidth, dims.canvasHeight)
	ctx.drawImage(image, dims.offsetX, dims.offsetY, dims.drawWidth, dims.drawHeight)

	const imageData = ctx.getImageData(0, 0, dims.canvasWidth, dims.canvasHeight)
	const rgba = new Uint8ClampedArray(imageData.data)

	if (options.sdf) {
		const sdfData = alphaMaskToSdfData(rgba, dims.canvasWidth, dims.canvasHeight, {
			radius: dims.sdfRadiusPx,
			cutoff: CUSTOM_ICON_SDF_CUTOFF,
		})
		return {
			width: dims.canvasWidth,
			height: dims.canvasHeight,
			data: sdfData,
			sdf: true,
		}
	}

	return {
		width: dims.canvasWidth,
		height: dims.canvasHeight,
		data: rgba,
		sdf: false,
	}
}

async function fetchAndDecodeCustomIcon(
	url: string,
	options: {
		sdf: boolean
		timeoutMs: number
		maxBytes: number
		maxDimensionPx: number
		explicitMaxDimension: boolean
		fetchImpl: typeof fetch
	},
): Promise<CustomIconImageData | null> {
	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), options.timeoutMs)
	const { fetchImpl } = options

	try {
		const response = await fetchImpl(url, {
			mode: 'cors',
			credentials: 'omit',
			redirect: 'follow',
			signal: controller.signal,
		})
		if (!response.ok) return null
		// Defense in depth: reject redirects that downgrade away from HTTPS.
		if (response.url && !isValidCustomSymbolUrl(response.url)) {
			await response.body?.cancel?.().catch(() => {})
			return null
		}

		const mimeType = parseMimeType(response.headers.get('content-type'))
		if (!mimeType || !ALLOWED_CUSTOM_ICON_MIME_TYPES.has(mimeType)) {
			await response.body?.cancel?.().catch(() => {})
			return null
		}

		const bytes = await readResponseBytesWithCap(response, options.maxBytes)
		if (!bytes) return null

		return await rasterizeCustomIconPayload(bytes, mimeType, {
			sdf: options.sdf,
			maxDimensionPx: options.maxDimensionPx,
			explicitMaxDimension: options.explicitMaxDimension,
			timeoutMs: options.timeoutMs,
		})
	} catch {
		return null
	} finally {
		clearTimeout(timer)
	}
}

/**
 * Safely fetch, validate, sanitize (SVG), rasterize, and optionally SDF-encode
 * a custom icon (`emoji:<shortcode>` or `blossom:<64-hex-sha256>`).
 *
 * Deduplicates concurrent in-flight fetches and caches decoded bitmaps in a
 * bounded LRU cache (max 128 icons). Never throws — returns `null` on any error.
 */
export async function loadCustomIconImageData(
	iconId: string,
	options?: LoadCustomIconOptions,
): Promise<CustomIconImageData | null> {
	if (options?.signal?.aborted) return null

	const url = resolveCustomIconUrl(iconId, { blossomServer: options?.blossomServer })
	if (!url) return null

	const registered = isEmojiDisplayIcon(iconId) ? customSymbolRegistry.get(iconId) : undefined
	const sdf = options?.sdf ?? registered?.sdf ?? false
	const timeoutMs = Math.max(
		50,
		Math.min(options?.timeoutMs ?? CUSTOM_ICON_FETCH_TIMEOUT_MS, 30_000),
	)
	const maxBytes = Math.max(
		1,
		Math.min(options?.maxBytes ?? CUSTOM_ICON_MAX_BYTES, CUSTOM_ICON_MAX_BYTES),
	)
	const explicitMaxDimension = typeof options?.maxDimensionPx === 'number'
	const maxDimensionPx = Math.max(
		16,
		Math.min(
			Math.round(options?.maxDimensionPx ?? CUSTOM_ICON_MAX_DIMENSION_PX),
			CUSTOM_ICON_MAX_DIMENSION_PX,
		),
	)
	const fetchImpl =
		options?.fetchImpl ??
		(typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined)
	if (typeof fetchImpl !== 'function') return null

	const key = cacheKeyFor(iconId, url, sdf, maxDimensionPx, explicitMaxDimension)
	const cached = getCachedIcon(key)
	if (cached) return cached

	let pending = inFlightIconLoads.get(key)
	if (!pending) {
		pending = fetchAndDecodeCustomIcon(url, {
			sdf,
			timeoutMs,
			maxBytes,
			maxDimensionPx,
			explicitMaxDimension,
			fetchImpl,
		})
			.then((result) => {
				if (result) setCachedIcon(key, result)
				return result
			})
			.catch(() => null)
			.finally(() => {
				if (inFlightIconLoads.get(key) === pending) {
					inFlightIconLoads.delete(key)
				}
			})
		inFlightIconLoads.set(key, pending)
	}

	const result = await pending
	if (options?.signal?.aborted) return null
	return result
}

function installImageOnMap(
	map: MapLibreMap,
	id: string,
	image: { width: number; height: number; data: Uint8ClampedArray },
	sdf: boolean,
	triggerRepaint: boolean,
): void {
	try {
		if (map.hasImage(id)) {
			map.removeImage(id)
		}
		map.addImage(
			id,
			{ width: image.width, height: image.height, data: image.data },
			{ pixelRatio: CUSTOM_ICON_PIXEL_RATIO, sdf },
		)
		if (triggerRepaint) {
			map.triggerRepaint?.()
		}
	} catch {
		// Map may have been removed mid-flight.
	}
}

function safeMapHasImage(map: MapLibreMap, id: string): boolean {
	try {
		return map.hasImage(id)
	} catch {
		return true
	}
}

/**
 * Install BOTH MapLibre slots for a decoded custom icon so SDF and non-SDF
 * icons never share a MapLibre symbol buffer:
 * - Canonical `iconId` is ALWAYS `sdf: true` (real SDF glyph when `loaded.sdf`,
 *   or 1×1 transparent SDF sentinel when full-color).
 * - `earthly:rgba:<iconId>` is ALWAYS `sdf: false` (real full-color RGBA when
 *   `!loaded.sdf`, or 1×1 transparent RGBA sentinel when monochrome SDF).
 */
function installDualCustomIconSlots(
	map: MapLibreMap,
	iconId: string,
	loaded: CustomIconImageData,
	triggerRepaint: boolean,
): void {
	const colorId = customColorIconImageId(iconId)
	if (loaded.sdf) {
		installImageOnMap(map, iconId, loaded, true, false)
		installImageOnMap(map, colorId, TRANSPARENT_1X1_IMAGE, false, triggerRepaint)
	} else {
		installImageOnMap(map, iconId, TRANSPARENT_1X1_IMAGE, true, false)
		installImageOnMap(map, colorId, loaded, false, triggerRepaint)
	}
}

function scheduleCustomIconInstall(
	map: MapLibreMap,
	iconId: string,
	options?: HandleMissingCustomIconOptions,
): void {
	const url = resolveCustomIconUrl(iconId, { blossomServer: options?.blossomServer })
	if (!url) return

	const registered = isEmojiDisplayIcon(iconId) ? customSymbolRegistry.get(iconId) : undefined
	const sdf = options?.sdf ?? registered?.sdf ?? false
	const explicitMaxDimension = typeof options?.maxDimensionPx === 'number'
	const maxDimensionPx = Math.max(
		16,
		Math.min(
			Math.round(options?.maxDimensionPx ?? CUSTOM_ICON_MAX_DIMENSION_PX),
			CUSTOM_ICON_MAX_DIMENSION_PX,
		),
	)
	const key = cacheKeyFor(iconId, url, sdf, maxDimensionPx, explicitMaxDimension)

	const pending = getPendingInstalls(map)
	if (pending.has(key)) return
	pending.add(key)

	void loadCustomIconImageData(iconId, options)
		.then((loaded) => {
			if (!loaded || options?.signal?.aborted) return
			installDualCustomIconSlots(map, iconId, loaded, true)
		})
		.finally(() => {
			pending.delete(key)
		})
}

function normalizeHandleOptions(
	signalOrOptions?: AbortSignal | HandleMissingCustomIconOptions,
): HandleMissingCustomIconOptions {
	if (!signalOrOptions) return {}
	if (typeof AbortSignal !== 'undefined' && signalOrOptions instanceof AbortSignal) {
		return { signal: signalOrOptions }
	}
	return signalOrOptions as HandleMissingCustomIconOptions
}

/**
 * MapLibre `styleimagemissing` bridge for Phase 2 custom icons in BOTH slots:
 * - Canonical `emoji:<shortcode>` / `blossom:<64-hex-sha256>` (always `sdf: true`)
 * - Sibling `earthly:rgba:<iconId>` (always `sdf: false`)
 *
 * - Returns `false` for non-custom icon ids.
 * - On LRU cache hit, registers both slots synchronously.
 * - Otherwise registers the visible SDF fallback dot on canonical `iconId` and
 *   a 1×1 transparent RGBA sentinel on `earthly:rgba:<iconId>`, kicks off safe
 *   async loading once, and installs both slots + `map.triggerRepaint()` when decoded.
 */
export function handleMissingCustomIconImage(
	map: MapLibreMap,
	id: string,
	signalOrOptions?: AbortSignal | HandleMissingCustomIconOptions,
): boolean {
	const parsed = parseCustomIconImageRequest(id)
	if (!parsed) return false

	const options = normalizeHandleOptions(signalOrOptions)
	if (options.signal?.aborted) return true

	const { iconId, isColorSlot } = parsed
	const colorId = customColorIconImageId(iconId)

	if (isEmojiDisplayIcon(iconId)) {
		trackMapForIcon(iconId, map, options.signal)
	}

	const url = resolveCustomIconUrl(iconId, { blossomServer: options.blossomServer })
	if (url) {
		const registered = isEmojiDisplayIcon(iconId) ? customSymbolRegistry.get(iconId) : undefined
		const sdf = options.sdf ?? registered?.sdf ?? false
		const explicitMaxDimension = typeof options.maxDimensionPx === 'number'
		const maxDimensionPx = Math.max(
			16,
			Math.min(
				Math.round(options.maxDimensionPx ?? CUSTOM_ICON_MAX_DIMENSION_PX),
				CUSTOM_ICON_MAX_DIMENSION_PX,
			),
		)
		const cached = getCachedIcon(
			cacheKeyFor(iconId, url, sdf, maxDimensionPx, explicitMaxDimension),
		)
		if (cached) {
			installDualCustomIconSlots(map, iconId, cached, false)
			return true
		}
	}

	// Register strictly homogeneous placeholders immediately:
	// - canonical slot (`sdf: true`) gets the visible SDF fallback dot
	// - sibling color slot (`sdf: false`) gets a 1×1 transparent RGBA sentinel
	const fallback = options.fallbackImageData ?? getPureFallbackImageData()
	if (isColorSlot) {
		installImageOnMap(map, colorId, TRANSPARENT_1X1_IMAGE, false, false)
		if (!safeMapHasImage(map, iconId)) {
			installImageOnMap(map, iconId, fallback, true, false)
		}
	} else {
		installImageOnMap(map, iconId, fallback, true, false)
		if (!safeMapHasImage(map, colorId)) {
			installImageOnMap(map, colorId, TRANSPARENT_1X1_IMAGE, false, false)
		}
	}

	if (url) {
		scheduleCustomIconInstall(map, iconId, options)
	}

	return true
}
