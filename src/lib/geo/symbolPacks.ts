/**
 * Custom symbols, NIP-30 emoji tags / kind-30030 Emoji Set symbol packs,
 * built-in offline starter packs, and strict SVG sanitization for Phase 2
 * cartographic symbology.
 *
 * Zero new Nostr event kinds:
 * - Map-local custom symbols are published as standard NIP-30
 *   `["emoji", shortcode, url]` tags on `kind 37515` Map events and mirrored
 *   in dataset metadata under `properties['earthly:symbols']`.
 * - Shareable symbol packs reuse standard NIP-30 `kind 30030` Emoji Set events.
 */

export const EMOJI_NAMESPACE = 'emoji'
export const BLOSSOM_NAMESPACE = 'blossom'
export const EARTHLY_SYMBOLS_PROPERTY = 'earthly:symbols'
export const NIP30_EMOJI_SET_KIND = 30030

export const CUSTOM_SHORTCODE_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/
export const BLOSSOM_SHA256_RE = /^[0-9a-f]{64}$/

export const MAX_CUSTOM_SYMBOL_URL_LENGTH = 2000
export const MAX_CUSTOM_SVG_BYTES = 65_536

export type CustomSymbolSource = 'event' | 'blossom' | 'pack'

export interface CustomSymbolEntry {
	shortcode: string
	url: string
	sha256?: string
	sdf?: boolean
	alt?: string
	source?: CustomSymbolSource
}

export interface SymbolPackPreset {
	id: string
	name: string
	geometryType: 'Point' | 'LineString' | 'Polygon'
	style: Record<string, unknown>
	description?: string
}

export interface SymbolPack {
	id: string
	name: string
	description?: string
	author?: string
	naddr?: string
	icons: CustomSymbolEntry[]
	presets: SymbolPackPreset[]
}

export const BUILTIN_SYMBOL_PACKS: readonly SymbolPack[] = Object.freeze([
	{
		id: 'meteorology',
		name: 'Meteorology',
		description: 'Synoptic weather fronts, pressure isobars, and storm cells.',
		icons: [],
		presets: [
			{
				id: 'cold-front',
				name: 'Cold Front',
				geometryType: 'LineString',
				description: 'Advancing cold front with triangular teeth',
				style: {
					strokeColor: '#2563eb',
					lineSymbol: { icon: 'triangle', side: 'right', spacingPx: 28 },
				},
			},
			{
				id: 'warm-front',
				name: 'Warm Front',
				geometryType: 'LineString',
				description: 'Advancing warm front with semicircular bumps',
				style: {
					strokeColor: '#dc2626',
					lineSymbol: { icon: 'semicircle', side: 'right', spacingPx: 28 },
				},
			},
			{
				id: 'occluded-front',
				name: 'Occluded Front',
				geometryType: 'LineString',
				description: 'Alternating cold and warm front teeth and bumps',
				style: {
					strokeColor: '#7c3aed',
					lineSymbol: {
						icon: 'triangle',
						alternateIcon: 'semicircle',
						side: 'right',
						spacingPx: 28,
					},
				},
			},
			{
				id: 'isobar',
				name: 'Isobar',
				geometryType: 'LineString',
				description: 'Dashed pressure contour with curved inline label',
				style: {
					strokeColor: '#334155',
					lineDash: 'dashed',
					labelPlacement: 'line',
					labelSpacingPx: 220,
					label: '1012 hPa',
				},
			},
			{
				id: 'storm-cell',
				name: 'Storm Cell',
				geometryType: 'Polygon',
				description: 'Crosshatched convective storm zone',
				style: {
					fillColor: '#dc2626',
					fillPattern: 'crosshatch',
					fillOpacity: 0.35,
				},
			},
		],
	},
	{
		id: 'military-history',
		name: 'Military History',
		description: 'Tactical unit frames, trenches, barbed wire barriers, and contested sectors.',
		icons: [],
		presets: [
			{
				id: 'infantry-unit',
				name: 'Infantry Unit',
				geometryType: 'Point',
				description: 'Rectangular tactical frame with shield emblem',
				style: {
					markerShape: 'rect',
					displayIcon: 'lucide:shield',
					color: '#1d4ed8',
				},
			},
			{
				id: 'recon-air-unit',
				name: 'Recon/Air Unit',
				geometryType: 'Point',
				description: 'Unbacked aircraft icon for rotatable air tracks',
				style: {
					markerShape: 'none',
					displayIcon: 'lucide:plane',
					color: '#dc2626',
				},
			},
			{
				id: 'trench-frontline',
				name: 'Trench/Frontline',
				geometryType: 'LineString',
				description: 'Fortified line with centered perpendicular ticks',
				style: {
					strokeColor: '#334155',
					strokeWidth: 3,
					lineSymbol: { icon: 'tick', side: 'center', spacingPx: 18 },
				},
			},
			{
				id: 'barbed-wire',
				name: 'Barbed Wire',
				geometryType: 'LineString',
				description: 'Defensive barrier line with cross markers',
				style: {
					strokeColor: '#7f1d1d',
					lineSymbol: { icon: 'cross', side: 'center', spacingPx: 20 },
				},
			},
			{
				id: 'contested-zone',
				name: 'Contested Zone',
				geometryType: 'Polygon',
				description: 'Diagonally hatched disputed or contested territory',
				style: {
					fillColor: '#dc2626',
					fillPattern: 'hatch',
					fillOpacity: 0.3,
				},
			},
		],
	},
	{
		id: 'editorial-story',
		name: 'Editorial Story',
		description: 'Clean narrative callout zones, movement corridors, and inline route labels.',
		icons: [],
		presets: [
			{
				id: 'highlight-zone',
				name: 'Highlight Zone',
				geometryType: 'Polygon',
				description: 'Stippled focus area for editorial emphasis',
				style: {
					fillColor: '#f59e0b',
					fillPattern: 'dots',
					fillOpacity: 0.28,
				},
			},
			{
				id: 'movement-corridor',
				name: 'Movement Corridor',
				geometryType: 'LineString',
				description: 'Directional flow corridor with centered chevrons',
				style: {
					strokeColor: '#0284c7',
					strokeWidth: 3.5,
					lineSymbol: { icon: 'chevron', side: 'center', spacingPx: 34 },
				},
			},
			{
				id: 'route-label',
				name: 'Route Label',
				geometryType: 'LineString',
				description: 'Curved inline route or river label placement',
				style: {
					labelPlacement: 'line',
					labelSpacingPx: 220,
				},
			},
		],
	},
])

const VALID_SOURCES = new Set<CustomSymbolSource>(['event', 'blossom', 'pack'])

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasControlCharacter(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index)
		if (code <= 31 || code === 127) return true
	}
	return false
}

/**
 * Strict URL check for custom symbol assets:
 * - `https://` only (rejects `http:`, `javascript:`, `data:`, `blob:`, `file:`, relative URLs)
 * - No whitespace or ASCII control characters
 * - No embedded userinfo (`user:pass@`)
 * - Bounded to 2000 characters
 */
export function isValidCustomSymbolUrl(url: unknown): url is string {
	if (typeof url !== 'string') return false
	if (url.length === 0 || url.length > MAX_CUSTOM_SYMBOL_URL_LENGTH) return false
	if (/\s/.test(url) || hasControlCharacter(url)) return false
	if (!url.startsWith('https://')) return false
	if (url.includes('\\')) return false
	try {
		const parsed = new URL(url)
		if (parsed.protocol !== 'https:') return false
		if (!parsed.hostname) return false
		if (parsed.username || parsed.password) return false
		return true
	} catch {
		return false
	}
}

function normalizeCustomSymbolEntry(
	raw: unknown,
	fallbackShortcode?: string,
): CustomSymbolEntry | null {
	if (typeof raw === 'string' && fallbackShortcode) {
		if (!CUSTOM_SHORTCODE_RE.test(fallbackShortcode) || !isValidCustomSymbolUrl(raw)) return null
		return { shortcode: fallbackShortcode, url: raw }
	}
	if (!isRecord(raw)) return null

	const shortcode = typeof raw.shortcode === 'string' ? raw.shortcode : fallbackShortcode
	if (typeof shortcode !== 'string' || !CUSTOM_SHORTCODE_RE.test(shortcode)) return null
	if (!isValidCustomSymbolUrl(raw.url)) return null

	const entry: CustomSymbolEntry = {
		shortcode,
		url: raw.url,
	}
	if (typeof raw.sha256 === 'string' && BLOSSOM_SHA256_RE.test(raw.sha256)) {
		entry.sha256 = raw.sha256
	}
	if (typeof raw.sdf === 'boolean') {
		entry.sdf = raw.sdf
	}
	if (typeof raw.alt === 'string') {
		const alt = raw.alt.trim()
		if (alt.length > 0 && alt.length <= 200) entry.alt = alt
	}
	if (typeof raw.source === 'string' && VALID_SOURCES.has(raw.source as CustomSymbolSource)) {
		entry.source = raw.source as CustomSymbolSource
	}
	return entry
}

/**
 * Extract valid NIP-30 `["emoji", shortcode, url]` tags from a Nostr tag array.
 * Invalid shortcodes and unsafe URLs are dropped defensively; duplicates keep the first entry.
 */
export function extractNip30EmojiTags(tags: readonly string[][]): CustomSymbolEntry[] {
	const seen = new Set<string>()
	const entries: CustomSymbolEntry[] = []
	for (const tag of tags) {
		if (!Array.isArray(tag) || tag[0] !== 'emoji') continue
		const shortcode = tag[1]
		const url = tag[2]
		if (typeof shortcode !== 'string' || !CUSTOM_SHORTCODE_RE.test(shortcode)) continue
		if (!isValidCustomSymbolUrl(url)) continue
		if (seen.has(shortcode)) continue
		seen.add(shortcode)
		entries.push({ shortcode, url, source: 'event' })
	}
	return entries
}

/**
 * Build standard NIP-30 `["emoji", shortcode, url]` tags from custom symbol entries,
 * skipping invalid entries and deduplicating by shortcode.
 */
export function buildNip30EmojiTags(symbols: readonly CustomSymbolEntry[]): string[][] {
	const seen = new Set<string>()
	const tags: string[][] = []
	for (const raw of symbols) {
		const entry = normalizeCustomSymbolEntry(raw)
		if (!entry || seen.has(entry.shortcode)) continue
		seen.add(entry.shortcode)
		tags.push(['emoji', entry.shortcode, entry.url])
	}
	return tags
}

/**
 * Parse map-local custom symbols from GeoJSON dataset `properties['earthly:symbols']`.
 * Accepts either a JSON-encoded string, an array of `CustomSymbolEntry` objects, or
 * a `{ [shortcode]: url | entry }` map. Invalid entries are dropped defensively.
 */
export function parseDatasetCustomSymbols(
	properties: Record<string, unknown> | null | undefined,
): CustomSymbolEntry[] {
	if (!properties || !isRecord(properties)) return []
	let raw = properties[EARTHLY_SYMBOLS_PROPERTY]
	if (typeof raw === 'string') {
		try {
			raw = JSON.parse(raw)
		} catch {
			return []
		}
	}

	const seen = new Set<string>()
	const entries: CustomSymbolEntry[] = []

	if (Array.isArray(raw)) {
		for (const item of raw) {
			const entry = normalizeCustomSymbolEntry(item)
			if (!entry || seen.has(entry.shortcode)) continue
			seen.add(entry.shortcode)
			entries.push(entry)
		}
		return entries
	}

	if (isRecord(raw)) {
		for (const [shortcode, value] of Object.entries(raw)) {
			const entry = normalizeCustomSymbolEntry(value, shortcode)
			if (!entry || seen.has(entry.shortcode)) continue
			seen.add(entry.shortcode)
			entries.push(entry)
		}
	}

	return entries
}

/**
 * Merge multiple custom symbol lists, deduplicating by shortcode.
 * Later entries win when URLs differ; when URLs match, optional metadata
 * (`sha256`, `sdf`, `alt`, `source`) is preserved/enriched instead of dropped.
 */
export function mergeCustomSymbols(
	...lists: readonly (readonly CustomSymbolEntry[])[]
): CustomSymbolEntry[] {
	const byShortcode = new Map<string, CustomSymbolEntry>()
	for (const list of lists) {
		if (!Array.isArray(list)) continue
		for (const raw of list) {
			const entry = normalizeCustomSymbolEntry(raw)
			if (!entry) continue
			const existing = byShortcode.get(entry.shortcode)
			if (!existing) {
				byShortcode.set(entry.shortcode, entry)
				continue
			}
			if (existing.url === entry.url) {
				const merged: CustomSymbolEntry = {
					shortcode: entry.shortcode,
					url: entry.url,
					...((entry.sha256 ?? existing.sha256) ? { sha256: entry.sha256 ?? existing.sha256 } : {}),
					...(entry.sdf !== undefined || existing.sdf !== undefined
						? { sdf: entry.sdf ?? existing.sdf }
						: {}),
					...((entry.alt ?? existing.alt) ? { alt: entry.alt ?? existing.alt } : {}),
					...((entry.source ?? existing.source) ? { source: entry.source ?? existing.source } : {}),
				}
				byShortcode.set(entry.shortcode, merged)
			} else {
				byShortcode.set(entry.shortcode, entry)
			}
		}
	}
	return Array.from(byShortcode.values())
}

/**
 * Parse a standard NIP-30 `kind 30030` Emoji Set Nostr event into a `SymbolPack`.
 * Returns `null` if the event is not `kind 30030` or lacks a non-empty `d` tag.
 */
export function parseNip30EmojiSetEvent(event: {
	kind: number
	pubkey?: string
	tags: string[][]
	content?: string
}): SymbolPack | null {
	if (!event || event.kind !== NIP30_EMOJI_SET_KIND || !Array.isArray(event.tags)) {
		return null
	}
	const dTag = event.tags.find(
		(tag) => Array.isArray(tag) && tag[0] === 'd' && typeof tag[1] === 'string' && tag[1].trim(),
	)?.[1]
	const id = dTag?.trim()
	if (!id) return null

	const titleTag = event.tags.find(
		(tag) =>
			Array.isArray(tag) && tag[0] === 'title' && typeof tag[1] === 'string' && tag[1].trim(),
	)?.[1]
	const name = titleTag?.trim() || id

	const descriptionTag = event.tags.find(
		(tag) =>
			Array.isArray(tag) &&
			(tag[0] === 'description' || tag[0] === 'summary') &&
			typeof tag[1] === 'string' &&
			tag[1].trim(),
	)?.[1]
	const description = descriptionTag?.trim()
	const author =
		typeof event.pubkey === 'string' && event.pubkey.trim() ? event.pubkey.trim() : undefined

	const icons = extractNip30EmojiTags(event.tags).map((entry) => ({
		...entry,
		source: 'pack' as const,
	}))

	return {
		id,
		name,
		...(description ? { description } : {}),
		...(author ? { author } : {}),
		icons,
		presets: [],
	}
}

// ============================================================================
// Strict SVG sanitizer for safe offscreen canvas rasterization
// ============================================================================

const FORBIDDEN_SVG_ELEMENTS = [
	'script',
	'foreignobject',
	'iframe',
	'object',
	'embed',
	'applet',
	'base',
	'link',
	'meta',
	'image',
	'feimage',
	'handler',
	'set',
	'audio',
	'video',
	'source',
	'canvas',
] as const

const FORBIDDEN_SVG_ATTRS = new Set([
	'src',
	'srcdoc',
	'action',
	'formaction',
	'ping',
	'dynsrc',
	'lowsrc',
	'background',
	'poster',
	'codebase',
	'data',
])

const SAFE_XMLNS_VALUES = new Map<string, string>([
	['xmlns', 'http://www.w3.org/2000/svg'],
	['xmlns:xlink', 'http://www.w3.org/1999/xlink'],
])

const SAFE_FRAGMENT_HREF_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/
const DANGEROUS_CSS_RE =
	/@import\b|url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:|behavior\s*:|-moz-binding|\\/i
const DANGEROUS_ATTR_VALUE_RE = /url\s*\(|expression\s*\(|javascript\s*:|vbscript\s*:/i

function decodeHtmlEntities(value: string): string {
	return value
		.replace(/&#x([0-9a-f]+);?/gi, (_, hex: string) => {
			const code = Number.parseInt(hex, 16)
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
		})
		.replace(/&#([0-9]+);?/g, (_, dec: string) => {
			const code = Number.parseInt(dec, 10)
			return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
		})
		.replace(/&colon;/gi, ':')
		.replace(/&tab;/gi, '\t')
		.replace(/&newline;/gi, '\n')
		.replace(/&quot;/gi, '"')
		.replace(/&apos;/gi, "'")
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&amp;/gi, '&')
}

function stripCssComments(value: string): string {
	return value.replace(/\/\*[\s\S]*?\*\//g, '')
}

function stripAsciiControlAndSpace(value: string): string {
	let result = ''
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index)
		if (code > 32 && code !== 127) result += value[index]
	}
	return result
}

function stripForbiddenElements(svg: string): string {
	let current = svg
	let previous = ''
	const tagGroup = FORBIDDEN_SVG_ELEMENTS.join('|')
	const pairedRe = new RegExp(
		`<(?:[a-z0-9_-]+:)?(?:${tagGroup})(?=[\\s/>])[^>]*>[\\s\\S]*?<\\/(?:[a-z0-9_-]+:)?(?:${tagGroup})\\s*>`,
		'gi',
	)
	const singleRe = new RegExp(`<(?:[a-z0-9_-]+:)?(?:${tagGroup})(?=[\\s/>])[^>]*\\/?>`, 'gi')
	const styleBlockRe =
		/<(?:[a-z0-9_-]+:)?style(?=[\s/>])[^>]*>([\s\S]*?)<\/(?:[a-z0-9_-]+:)?style\s*>/gi
	const unclosedStyleRe = /<(?:[a-z0-9_-]+:)?style(?=[\s/>])[^>]*>/gi

	while (current !== previous) {
		previous = current
		current = current.replace(pairedRe, '')
		current = current.replace(singleRe, '')
		current = current.replace(styleBlockRe, (match, body: string) => {
			const normalized = stripCssComments(decodeHtmlEntities(body))
			return DANGEROUS_CSS_RE.test(normalized) ? '' : match
		})
		// Drop dangling unclosed <style> tags (closing tags were already matched above).
		if (!/<\/(?:[a-z0-9_-]+:)?style\s*>/i.test(current)) {
			current = current.replace(unclosedStyleRe, '')
		}
	}
	return current
}

function sanitizeInlineStyle(rawStyle: string): string | null {
	const declarations = rawStyle.split(';')
	const kept: string[] = []
	for (const rawDecl of declarations) {
		const trimmed = rawDecl.trim()
		if (!trimmed) continue
		const normalized = stripCssComments(decodeHtmlEntities(trimmed))
		const compact = stripAsciiControlAndSpace(normalized)
		if (DANGEROUS_CSS_RE.test(normalized) || DANGEROUS_CSS_RE.test(compact)) continue
		kept.push(trimmed)
	}
	return kept.length > 0 ? kept.join('; ') : null
}

function escapeAttrValue(value: string): string {
	return value.replace(/"/g, '&quot;')
}

function sanitizeTagAttributes(tagName: string, rawAttrs: string, selfClosing: boolean): string {
	const keptAttrs: string[] = []
	let index = 0
	const length = rawAttrs.length

	while (index < length) {
		while (index < length && /\s/.test(rawAttrs[index] ?? '')) index += 1
		if (index >= length) break

		const nameStart = index
		while (index < length && !/[\s=/>]/.test(rawAttrs[index] ?? '')) index += 1
		const attrName = rawAttrs.slice(nameStart, index)
		if (!attrName) {
			index += 1
			continue
		}

		while (index < length && /\s/.test(rawAttrs[index] ?? '')) index += 1

		let hasValue = false
		let attrValue = ''
		if (rawAttrs[index] === '=') {
			hasValue = true
			index += 1
			while (index < length && /\s/.test(rawAttrs[index] ?? '')) index += 1
			const quote = rawAttrs[index]
			if (quote === '"' || quote === "'") {
				index += 1
				const valStart = index
				while (index < length && rawAttrs[index] !== quote) index += 1
				attrValue = rawAttrs.slice(valStart, index)
				if (rawAttrs[index] === quote) index += 1
			} else {
				const valStart = index
				while (index < length && !/[\s>]/.test(rawAttrs[index] ?? '')) index += 1
				attrValue = rawAttrs.slice(valStart, index)
			}
		}

		const lowerName = attrName.toLowerCase()
		const localName = lowerName.includes(':')
			? lowerName.slice(lowerName.lastIndexOf(':') + 1)
			: lowerName

		// Drop all event handlers (onload, onclick, onerror, onbegin, etc.)
		if (/^on[a-z0-9_-]*$/.test(lowerName) || /^on[a-z0-9_-]*$/.test(localName)) continue

		// Drop src / external loader attributes
		if (FORBIDDEN_SVG_ATTRS.has(lowerName) || FORBIDDEN_SVG_ATTRS.has(localName)) continue

		// Restrict xmlns / xmlns:* to standard SVG/XLink namespaces
		if (lowerName === 'xmlns' || lowerName.startsWith('xmlns:')) {
			const expected = SAFE_XMLNS_VALUES.get(lowerName)
			if (!expected || decodeHtmlEntities(attrValue).trim() !== expected) continue
			keptAttrs.push(`${attrName}="${expected}"`)
			continue
		}

		const decoded = decodeHtmlEntities(attrValue)
		const commentStripped = stripCssComments(decoded)
		const compact = stripAsciiControlAndSpace(commentStripped)

		// Restrict href / xlink:href strictly to same-document fragment references (#id)
		if (lowerName === 'href' || localName === 'href') {
			const trimmedHref = decoded.trim()
			if (!SAFE_FRAGMENT_HREF_RE.test(trimmedHref)) continue
			keptAttrs.push(`${attrName}="${escapeAttrValue(trimmedHref)}"`)
			continue
		}

		// Sanitize inline style declarations individually
		if (lowerName === 'style') {
			const safeStyle = sanitizeInlineStyle(attrValue)
			if (safeStyle) keptAttrs.push(`style="${escapeAttrValue(safeStyle)}"`)
			continue
		}

		// Reject javascript:, vbscript:, expression(, and CSS url(...) in every remaining attribute
		if (DANGEROUS_ATTR_VALUE_RE.test(commentStripped) || DANGEROUS_ATTR_VALUE_RE.test(compact)) {
			continue
		}

		if (hasValue) {
			keptAttrs.push(`${attrName}="${escapeAttrValue(attrValue)}"`)
		} else {
			keptAttrs.push(attrName)
		}
	}

	const attrPart = keptAttrs.length > 0 ? ` ${keptAttrs.join(' ')}` : ''
	return `<${tagName}${attrPart}${selfClosing ? ' />' : '>'}`
}

function sanitizeAllTags(svg: string): string {
	let output = ''
	let index = 0
	const length = svg.length

	while (index < length) {
		const lt = svg.indexOf('<', index)
		if (lt === -1) {
			output += svg.slice(index)
			break
		}
		output += svg.slice(index, lt)

		// Closing tag: </tagName>
		if (svg[lt + 1] === '/') {
			const gt = svg.indexOf('>', lt + 2)
			if (gt === -1) break
			output += svg.slice(lt, gt + 1)
			index = gt + 1
			continue
		}

		// Drop any leftover CDATA / declaration blocks
		if (svg[lt + 1] === '!') {
			if (svg.startsWith('<![CDATA[', lt)) {
				const endCdata = svg.indexOf(']]>', lt + 9)
				index = endCdata === -1 ? length : endCdata + 3
			} else {
				const gt = svg.indexOf('>', lt + 2)
				index = gt === -1 ? length : gt + 1
			}
			continue
		}

		// Opening or self-closing tag: scan to unquoted '>'
		let cursor = lt + 1
		let quote: '"' | "'" | null = null
		while (cursor < length) {
			const ch = svg[cursor]
			if (quote) {
				if (ch === quote) quote = null
			} else if (ch === '"' || ch === "'") {
				quote = ch
			} else if (ch === '>') {
				break
			}
			cursor += 1
		}
		if (cursor >= length) break

		const inner = svg.slice(lt + 1, cursor)
		const selfClosing = inner.trimEnd().endsWith('/')
		const body = selfClosing ? inner.trimEnd().slice(0, -1) : inner
		const match = /^([A-Za-z][A-Za-z0-9:_-]*)([\s\S]*)$/.exec(body.trimStart())
		if (!match) {
			index = cursor + 1
			continue
		}
		const tagName = match[1] as string
		const rawAttrs = match[2] ?? ''
		output += sanitizeTagAttributes(tagName, rawAttrs, selfClosing)
		index = cursor + 1
	}

	return output
}

/**
 * Strictly sanitize raw SVG markup before rasterizing it onto an offscreen canvas.
 *
 * Enforces:
 * - UTF-8 byte cap of 65,536 bytes (throws descriptive Error if exceeded)
 * - Valid `<svg` root element (throws descriptive Error if missing)
 * - Strips XML declarations, DOCTYPE/ENTITY blocks, comments, `<script>`,
 *   `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, `<image>`, `<feImage>`,
 *   unsafe `<style>` blocks (`@import`, `url(`, etc.), all `on*` event handlers,
 *   unsafe `href`/`xlink:href`/`src` values, and any CSS `url(...)` in attributes.
 */
export function sanitizeSvgForRasterization(rawSvg: string): string {
	if (typeof rawSvg !== 'string') {
		throw new Error('SVG markup must be a string.')
	}
	const byteLength = new TextEncoder().encode(rawSvg).byteLength
	if (byteLength === 0) {
		throw new Error('SVG markup is empty.')
	}
	if (byteLength > MAX_CUSTOM_SVG_BYTES) {
		throw new Error(
			`SVG exceeds maximum allowed size of ${MAX_CUSTOM_SVG_BYTES} bytes (got ${byteLength} bytes).`,
		)
	}

	let cleaned = rawSvg
		.replace(/^\uFEFF/, '')
		.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/<\?[\s\S]*?\?>/g, '')
		.replace(/<!DOCTYPE\b[\s\S]*?(?:\[[\s\S]*?\])?\s*>/gi, '')
		.replace(/<!(?:ENTITY|ELEMENT|ATTLIST|NOTATION)\b[^>]*>/gi, '')
		.trim()

	if (!/^<svg(?=[\s/>])/i.test(cleaned)) {
		throw new Error('Invalid SVG: missing <svg> root element.')
	}

	cleaned = stripForbiddenElements(cleaned)
	cleaned = sanitizeAllTags(cleaned).trim()
	// Second pass catches any forbidden tag exposed after attribute/CDATA stripping.
	cleaned = stripForbiddenElements(cleaned).trim()

	if (!/^<svg(?=[\s/>])/i.test(cleaned)) {
		throw new Error('Invalid SVG: missing <svg> root element after sanitization.')
	}

	return cleaned
}
