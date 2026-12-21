import { describe, expect, it } from 'bun:test'
import {
	BLOSSOM_NAMESPACE,
	BLOSSOM_SHA256_RE,
	BUILTIN_SYMBOL_PACKS,
	CUSTOM_SHORTCODE_RE,
	EARTHLY_SYMBOLS_PROPERTY,
	EMOJI_NAMESPACE,
	MAX_CUSTOM_SVG_BYTES,
	NIP30_EMOJI_SET_KIND,
	buildNip30EmojiTags,
	extractNip30EmojiTags,
	isValidCustomSymbolUrl,
	mergeCustomSymbols,
	parseDatasetCustomSymbols,
	parseNip30EmojiSetEvent,
	sanitizeSvgForRasterization,
} from './symbolPacks'

const SAMPLE_SHA = 'a1b2c3d4'.repeat(8)

describe('symbolPacks constants & built-in starter packs', () => {
	it('exports the canonical Phase 2 constants and regexes', () => {
		expect(EMOJI_NAMESPACE).toBe('emoji')
		expect(BLOSSOM_NAMESPACE).toBe('blossom')
		expect(EARTHLY_SYMBOLS_PROPERTY).toBe('earthly:symbols')
		expect(NIP30_EMOJI_SET_KIND).toBe(30030)

		expect(CUSTOM_SHORTCODE_RE.test('cold_front')).toBe(true)
		expect(CUSTOM_SHORTCODE_RE.test('unit-1')).toBe(true)
		expect(CUSTOM_SHORTCODE_RE.test('a'.repeat(48))).toBe(true)
		expect(CUSTOM_SHORTCODE_RE.test('a'.repeat(49))).toBe(false)
		expect(CUSTOM_SHORTCODE_RE.test('-leading')).toBe(false)
		expect(CUSTOM_SHORTCODE_RE.test('UpperCase')).toBe(false)
		expect(CUSTOM_SHORTCODE_RE.test('foo:bar')).toBe(false)

		expect(BLOSSOM_SHA256_RE.test(SAMPLE_SHA)).toBe(true)
		expect(BLOSSOM_SHA256_RE.test(SAMPLE_SHA.toUpperCase())).toBe(false)
		expect(BLOSSOM_SHA256_RE.test(SAMPLE_SHA.slice(0, 63))).toBe(false)
	})

	it('ships 3 offline-safe built-in starter packs with expected presets', () => {
		expect(BUILTIN_SYMBOL_PACKS.map((pack) => pack.id)).toEqual([
			'meteorology',
			'military-history',
			'editorial-story',
		])

		const meteo = BUILTIN_SYMBOL_PACKS.find((p) => p.id === 'meteorology')
		expect(meteo?.presets.map((p) => p.name)).toEqual([
			'Cold Front',
			'Warm Front',
			'Occluded Front',
			'Isobar',
			'Storm Cell',
		])
		expect(meteo?.presets.find((p) => p.id === 'occluded-front')?.style).toEqual({
			strokeColor: '#7c3aed',
			lineSymbol: {
				icon: 'triangle',
				alternateIcon: 'semicircle',
				side: 'right',
				spacingPx: 28,
			},
		})
		expect(meteo?.presets.find((p) => p.id === 'isobar')?.style).toEqual({
			strokeColor: '#334155',
			lineDash: 'dashed',
			labelPlacement: 'line',
			labelSpacingPx: 220,
			label: '1012 hPa',
		})

		const military = BUILTIN_SYMBOL_PACKS.find((p) => p.id === 'military-history')
		expect(military?.presets.map((p) => p.name)).toEqual([
			'Infantry Unit',
			'Recon/Air Unit',
			'Trench/Frontline',
			'Barbed Wire',
			'Contested Zone',
		])
		expect(military?.presets.find((p) => p.id === 'infantry-unit')?.style).toEqual({
			markerShape: 'rect',
			displayIcon: 'lucide:shield',
			color: '#1d4ed8',
		})
		expect(military?.presets.find((p) => p.id === 'recon-air-unit')?.style).toEqual({
			markerShape: 'none',
			displayIcon: 'lucide:plane',
			color: '#dc2626',
		})

		const editorial = BUILTIN_SYMBOL_PACKS.find((p) => p.id === 'editorial-story')
		expect(editorial?.presets.map((p) => p.name)).toEqual([
			'Highlight Zone',
			'Movement Corridor',
			'Route Label',
		])
	})
})

describe('isValidCustomSymbolUrl', () => {
	it('accepts clean https:// URLs up to 2000 chars', () => {
		expect(isValidCustomSymbolUrl('https://blossom.example/abc123.svg')).toBe(true)
		expect(isValidCustomSymbolUrl(`https://cdn.example/${'a'.repeat(1975)}.png`)).toBe(true)
	})

	it('rejects non-https schemes, whitespace, credentials, and overlong URLs', () => {
		expect(isValidCustomSymbolUrl('http://insecure.example/icon.svg')).toBe(false)
		expect(isValidCustomSymbolUrl('javascript:alert(1)')).toBe(false)
		expect(isValidCustomSymbolUrl('data:image/svg+xml,<svg/>')).toBe(false)
		expect(isValidCustomSymbolUrl('https://cdn.example/has space.svg')).toBe(false)
		expect(isValidCustomSymbolUrl('https://cdn.example/newline\n.svg')).toBe(false)
		expect(isValidCustomSymbolUrl('https://user:pass@cdn.example/icon.svg')).toBe(false)
		expect(isValidCustomSymbolUrl('https://cdn.example\\icon.svg')).toBe(false)
		expect(isValidCustomSymbolUrl(`https://cdn.example/${'a'.repeat(2000)}`)).toBe(false)
		expect(isValidCustomSymbolUrl('')).toBe(false)
	})
})

describe('NIP-30 emoji tag & dataset symbol helpers', () => {
	it('extracts valid NIP-30 emoji tags, deduplicates by shortcode, and drops unsafe ones', () => {
		const tags: string[][] = [
			['d', 'my-map'],
			['emoji', 'bunker', 'https://blossom.example/bunker.svg'],
			['emoji', 'bunker', 'https://blossom.example/duplicate.svg'],
			['emoji', 'BAD_UPPER', 'https://blossom.example/upper.svg'],
			['emoji', 'insecure', 'http://blossom.example/insecure.svg'],
			['emoji', 'xss', 'javascript:alert(1)'],
			['emoji', 'radar_station', 'https://blossom.example/radar.png'],
		]

		expect(extractNip30EmojiTags(tags)).toEqual([
			{ shortcode: 'bunker', url: 'https://blossom.example/bunker.svg', source: 'event' },
			{ shortcode: 'radar_station', url: 'https://blossom.example/radar.png', source: 'event' },
		])
	})

	it('builds deduplicated NIP-30 emoji tags and skips invalid entries', () => {
		const tags = buildNip30EmojiTags([
			{ shortcode: 'bunker', url: 'https://blossom.example/bunker.svg', sdf: true },
			{ shortcode: 'bunker', url: 'https://blossom.example/second.svg' },
			{ shortcode: 'invalid!', url: 'https://blossom.example/bad.svg' },
			{ shortcode: 'badurl', url: 'data:image/svg+xml,<svg/>' },
			{ shortcode: 'harbor-1', url: 'https://blossom.example/harbor.png' },
		])

		expect(tags).toEqual([
			['emoji', 'bunker', 'https://blossom.example/bunker.svg'],
			['emoji', 'harbor-1', 'https://blossom.example/harbor.png'],
		])
	})

	it('parses dataset custom symbols from array, JSON string, or record forms', () => {
		const fromArray = parseDatasetCustomSymbols({
			[EARTHLY_SYMBOLS_PROPERTY]: [
				{
					shortcode: 'radar',
					url: 'https://blossom.example/radar.svg',
					sha256: SAMPLE_SHA,
					sdf: true,
					alt: 'Radar station',
					source: 'blossom',
				},
				{ shortcode: 'bad', url: 'http://insecure.example/x.svg' },
			],
		})
		expect(fromArray).toEqual([
			{
				shortcode: 'radar',
				url: 'https://blossom.example/radar.svg',
				sha256: SAMPLE_SHA,
				sdf: true,
				alt: 'Radar station',
				source: 'blossom',
			},
		])

		const fromJsonString = parseDatasetCustomSymbols({
			[EARTHLY_SYMBOLS_PROPERTY]: JSON.stringify([
				{ shortcode: 'buoy', url: 'https://blossom.example/buoy.png', sdf: false },
			]),
		})
		expect(fromJsonString).toEqual([
			{ shortcode: 'buoy', url: 'https://blossom.example/buoy.png', sdf: false },
		])

		const fromRecord = parseDatasetCustomSymbols({
			[EARTHLY_SYMBOLS_PROPERTY]: {
				camp: 'https://blossom.example/camp.svg',
			},
		})
		expect(fromRecord).toEqual([{ shortcode: 'camp', url: 'https://blossom.example/camp.svg' }])

		expect(parseDatasetCustomSymbols(null)).toEqual([])
		expect(parseDatasetCustomSymbols(undefined)).toEqual([])
		expect(parseDatasetCustomSymbols({ [EARTHLY_SYMBOLS_PROPERTY]: '{not-json' })).toEqual([])
	})

	it('merges custom symbols preserving metadata for matching URLs and overriding changed URLs', () => {
		const merged = mergeCustomSymbols(
			[
				{
					shortcode: 'radar',
					url: 'https://blossom.example/radar.svg',
					sha256: SAMPLE_SHA,
					sdf: true,
					alt: 'Radar',
				},
				{
					shortcode: 'bunker',
					url: 'https://blossom.example/bunker-v1.svg',
					sha256: SAMPLE_SHA,
				},
			],
			[
				{
					shortcode: 'radar',
					url: 'https://blossom.example/radar.svg',
					source: 'event',
				},
				{
					shortcode: 'bunker',
					url: 'https://blossom.example/bunker-v2.svg',
					source: 'blossom',
				},
			],
		)

		expect(merged).toEqual([
			{
				shortcode: 'radar',
				url: 'https://blossom.example/radar.svg',
				sha256: SAMPLE_SHA,
				sdf: true,
				alt: 'Radar',
				source: 'event',
			},
			{
				shortcode: 'bunker',
				url: 'https://blossom.example/bunker-v2.svg',
				source: 'blossom',
			},
		])
	})

	it('parses standard NIP-30 kind 30030 Emoji Set events into SymbolPacks', () => {
		const pack = parseNip30EmojiSetEvent({
			kind: NIP30_EMOJI_SET_KIND,
			pubkey: 'f'.repeat(64),
			tags: [
				['d', 'alpine-trails'],
				['title', 'Alpine Trails'],
				['description', 'Mountain huts and trail markers'],
				['emoji', 'hut', 'https://blossom.example/hut.svg'],
				['emoji', 'summit', 'https://blossom.example/summit.png'],
				['emoji', 'unsafe', 'http://evil.example/x.svg'],
			],
			content: 'nip44-private-ciphertext-should-not-become-description',
		})

		expect(pack).toEqual({
			id: 'alpine-trails',
			name: 'Alpine Trails',
			description: 'Mountain huts and trail markers',
			author: 'f'.repeat(64),
			icons: [
				{ shortcode: 'hut', url: 'https://blossom.example/hut.svg', source: 'pack' },
				{ shortcode: 'summit', url: 'https://blossom.example/summit.png', source: 'pack' },
			],
			presets: [],
		})

		// Falls back to `d` when `title` is missing
		const untitled = parseNip30EmojiSetEvent({
			kind: 30030,
			tags: [['d', 'minimal-pack']],
		})
		expect(untitled?.name).toBe('minimal-pack')
		expect(untitled?.icons).toEqual([])

		// Rejects wrong kind or missing d-tag
		expect(parseNip30EmojiSetEvent({ kind: 1, tags: [['d', 'not-a-set']] })).toBeNull()
		expect(
			parseNip30EmojiSetEvent({
				kind: 30030,
				tags: [['emoji', 'hut', 'https://blossom.example/hut.svg']],
			}),
		).toBeNull()
	})
})

describe('sanitizeSvgForRasterization', () => {
	it('preserves clean vector SVG markup, standard xmlns, safe styles, and local #id refs', () => {
		const clean =
			'<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style>.s{fill:#2563eb}</style><defs><path id="p1" d="M2 12h20"/></defs><use href="#p1" class="s"/><circle cx="12" cy="12" r="5" style="fill: #fff; stroke: #000"/></svg>'
		const sanitized = sanitizeSvgForRasterization(clean)
		expect(sanitized.startsWith('<svg')).toBe(true)
		expect(sanitized).toContain('xmlns="http://www.w3.org/2000/svg"')
		expect(sanitized).toContain('<style>.s{fill:#2563eb}</style>')
		expect(sanitized).toContain('href="#p1"')
		expect(sanitized).toContain('style="fill: #fff; stroke: #000"')
	})

	it('throws when exceeding 65536 bytes or missing an <svg> root element', () => {
		const oversized = `<svg xmlns="http://www.w3.org/2000/svg"><path d="${'M0 0 '.repeat(14_000)}"/></svg>`
		expect(new TextEncoder().encode(oversized).byteLength).toBeGreaterThan(MAX_CUSTOM_SVG_BYTES)
		expect(() => sanitizeSvgForRasterization(oversized)).toThrow(/65536 bytes/)

		expect(() => sanitizeSvgForRasterization('<div>not svg</div>')).toThrow(/missing <svg> root/)
		expect(() => sanitizeSvgForRasterization('')).toThrow(/empty/)
	})

	it('strips dangerous elements, nested scripts, foreignObject, iframe/object/embed, and external images', () => {
		const malicious = `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <script>alert(1)</script>
  <scr<script></script>ipt>alert(2)</script>
  <foreignObject width="24" height="24"><body xmlns="http://www.w3.org/1999/xhtml"><script>alert(3)</script></body></foreignObject>
  <iframe src="https://evil.example"></iframe>
  <object data="https://evil.example/a.swf"></object>
  <embed src="https://evil.example/a.svg"/>
  <image href="https://evil.example/tracker.png" width="24" height="24"/>
  <feImage xlink:href="https://evil.example/track2.png"/>
  <path d="M0 0h24v24H0z"/>
</svg>`
		const sanitized = sanitizeSvgForRasterization(malicious)
		expect(sanitized).not.toMatch(/<script/i)
		expect(sanitized).not.toMatch(/<foreignObject/i)
		expect(sanitized).not.toMatch(/<iframe/i)
		expect(sanitized).not.toMatch(/<object/i)
		expect(sanitized).not.toMatch(/<embed/i)
		expect(sanitized).not.toMatch(/<image/i)
		expect(sanitized).not.toMatch(/<feImage/i)
		expect(sanitized).not.toMatch(/<!DOCTYPE/i)
		expect(sanitized).not.toContain('evil.example')
		expect(sanitized).toContain('<path d="M0 0h24v24H0z" />')
	})

	it('strips event handlers, unsafe href/src/xlink:href, and CSS @import / url(...)', () => {
		const malicious = `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" data-label="a>b" onclick = 'evil()'>
  <style>@import url('https://evil.example/x.css');</style>
  <style>.x { background: u/**/rl(https://evil.example/bg.png); }</style>
  <a href="javascript:alert(1)" xlink:href="https://evil.example/x.svg#a">
    <rect width="10" height="10" onmouseover=alert(2) src="https://evil.example/s" fill="url(https://evil.example/g)" style="fill: #1d4ed8; background: url(https://evil.example/p.png)"/>
  </a>
  <a href="java&#x09;script:alert(3)"><circle cx="5" cy="5" r="3"/></a>
</svg>`
		const sanitized = sanitizeSvgForRasterization(malicious)
		expect(sanitized).not.toMatch(/\bon[a-z]+\s*=/i)
		expect(sanitized).not.toMatch(/javascript:/i)
		expect(sanitized).not.toMatch(/url\s*\(/i)
		expect(sanitized).not.toMatch(/@import/i)
		expect(sanitized).not.toContain('evil.example')
		expect(sanitized).toContain('style="fill: #1d4ed8"')
		expect(sanitized).toContain('<circle cx="5" cy="5" r="3" />')
	})
})
