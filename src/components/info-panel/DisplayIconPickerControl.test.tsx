import { describe, expect, test } from 'bun:test'
import { nip19, type NostrEvent } from 'nostr-tools'
import { renderToStaticMarkup } from 'react-dom/server'
import type { CollectionMeta } from '@/features/geo-editor/types'
import {
	EARTHLY_SYMBOLS_PROPERTY,
	NIP30_EMOJI_SET_KIND,
	parseDatasetCustomSymbols,
} from '@/lib/geo/symbolPacks'
import {
	decodeNip30EmojiSetNaddr,
	deriveShortcodeFromFilename,
	DisplayIconPickerControl,
	DisplayIconPickerPanel,
	fetchNip30EmojiSetPack,
	prepareCustomSymbolBlob,
	registerCustomSymbolsInCollectionMeta,
	uploadCustomSymbolBlob,
	validateShortcodeInput,
} from './DisplayIconPickerControl'

const TEST_PUBKEY = 'a'.repeat(64)
const TEST_SHA256 = 'b'.repeat(64)

function makeCollectionMeta(
	customProperties: CollectionMeta['customProperties'] = {},
): CollectionMeta {
	return {
		name: 'Test Map',
		description: '',
		color: '#1d4ed8',
		customProperties,
	}
}

describe('DisplayIconPickerControl', () => {
	test('renders trigger cleanly for bundled Lucide, NIP-30 emoji, Blossom hash, and empty values', () => {
		const bundledHtml = renderToStaticMarkup(
			<DisplayIconPickerControl value="lucide:anchor" onChange={() => {}} />,
		)
		expect(bundledHtml).toContain('anchor')
		expect(bundledHtml).toContain('aria-label="Remove icon"')

		const emojiHtml = renderToStaticMarkup(
			<DisplayIconPickerControl value="emoji:radar_station" onChange={() => {}} />,
		)
		expect(emojiHtml).toContain(':radar_station:')
		expect(emojiHtml).not.toContain('Unknown')

		const blossomHtml = renderToStaticMarkup(
			<DisplayIconPickerControl value={`blossom:${TEST_SHA256}`} onChange={() => {}} />,
		)
		expect(blossomHtml).toContain(`blossom:${TEST_SHA256.slice(0, 8)}`)
		expect(blossomHtml).not.toContain('Unknown')

		const noneHtml = renderToStaticMarkup(
			<DisplayIconPickerControl value={undefined} onChange={() => {}} />,
		)
		expect(noneHtml).toContain('None')
		expect(noneHtml).not.toContain('aria-label="Remove icon"')
	})

	test('renders Icons, Custom, and Packs tabs with fast bundled Lucide icons as default', () => {
		const iconsHtml = renderToStaticMarkup(
			<DisplayIconPickerPanel
				value="lucide:anchor"
				onSelect={() => {}}
				customSymbols={[]}
				onRegisterSymbols={() => {}}
			/>,
		)
		expect(iconsHtml).toContain('Icons')
		expect(iconsHtml).toContain('Custom')
		expect(iconsHtml).toContain('Packs')
		expect(iconsHtml).toContain('Search icons...')
		expect(iconsHtml).toContain('aria-label="anchor"')
	})

	test('renders Custom tab with map custom symbols and Upload SVG/PNG form', () => {
		const html = renderToStaticMarkup(
			<DisplayIconPickerPanel
				value="emoji:trench_bunker"
				onSelect={() => {}}
				defaultTab="custom"
				customSymbols={[
					{
						shortcode: 'trench_bunker',
						url: 'https://blossom.earthly.city/trench.svg',
						sdf: true,
						source: 'blossom',
					},
				]}
				onRegisterSymbols={() => {}}
			/>,
		)

		expect(html).toContain('Custom (1)')
		expect(html).toContain(':trench_bunker:')
		expect(html).toContain('https://blossom.earthly.city/trench.svg')
		expect(html).toContain('Upload SVG/PNG')
		expect(html).toContain('Shortcode')
		expect(html).toContain('Monochrome (tintable)')
		expect(html).toContain('accept=".svg,.png,image/svg+xml,image/png"')
	})

	test('renders Packs tab with Meteorology, Military History, Editorial Story, and NIP-30 importer', () => {
		const html = renderToStaticMarkup(
			<DisplayIconPickerPanel
				value={undefined}
				onSelect={() => {}}
				defaultTab="packs"
				customSymbols={[]}
				onRegisterSymbols={() => {}}
			/>,
		)

		expect(html).toContain('Meteorology')
		expect(html).toContain('Military History')
		expect(html).toContain('Editorial Story')
		expect(html).toContain('Infantry Unit')
		expect(html).toContain('Recon/Air Unit')
		expect(html).toContain('Import Nostr pack (NIP-30 kind 30030)')
		expect(html).toContain('placeholder="naddr1..."')
	})

	test('derives and validates custom symbol shortcodes', () => {
		expect(deriveShortcodeFromFilename('My Radar-Icon (2).svg')).toBe('my_radar-icon_2')
		expect(deriveShortcodeFromFilename('___bunker.PNG')).toBe('bunker')

		expect(validateShortcodeInput('Radar_01')).toEqual({ ok: true, shortcode: 'radar_01' })
		expect(validateShortcodeInput('')).toMatchObject({ ok: false })
		expect(validateShortcodeInput('_leading_underscore')).toMatchObject({ ok: false })
		expect(validateShortcodeInput('bad space')).toMatchObject({ ok: false })
	})

	test('sanitizes uploaded SVG files and validates PNG files before Blossom upload', async () => {
		const dirtySvg =
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)"><script>alert(2)</script><path d="M2 2h20v20H2z"/></svg>'
		const svgFile = new File([dirtySvg], 'bunker.svg', { type: 'image/svg+xml' })
		const preparedSvg = await prepareCustomSymbolBlob(svgFile)
		expect(preparedSvg.ok).toBe(true)
		if (preparedSvg.ok) {
			const cleanText = await preparedSvg.blob.text()
			expect(cleanText).not.toContain('<script')
			expect(cleanText).not.toContain('onload')
			expect(cleanText).toContain('<path')
		}

		const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'pin.png', {
			type: 'image/png',
		})
		const preparedPng = await prepareCustomSymbolBlob(pngFile)
		expect(preparedPng.ok).toBe(true)

		const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
		const rejected = await prepareCustomSymbolBlob(badFile)
		expect(rejected.ok).toBe(false)
	})

	test('handles signed-out and unreachable Blossom upload errors gracefully', async () => {
		const blob = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], {
			type: 'image/svg+xml',
		})

		await expect(uploadCustomSymbolBlob(blob, 'radar', { signer: null })).rejects.toThrow(
			/Sign in with a Nostr account/i,
		)

		const mockSigner = async () => {
			throw new Error('should not sign')
		}
		await expect(
			uploadCustomSymbolBlob(blob, 'radar', {
				signer: mockSigner,
				uploadImpl: async () => {
					throw new TypeError('Failed to fetch')
				},
			}),
		).rejects.toThrow(/Blossom server is unreachable/i)

		const uploaded = await uploadCustomSymbolBlob(blob, 'radar', {
			signer: mockSigner,
			uploadImpl: async () => ({
				url: `https://blossom.earthly.city/${TEST_SHA256}.svg`,
				sha256: TEST_SHA256,
				size: blob.size,
				type: 'image/svg+xml',
				uploaded: 1700000000,
			}),
		})
		expect(uploaded.url).toBe(`https://blossom.earthly.city/${TEST_SHA256}.svg`)
		expect(uploaded.sha256).toBe(TEST_SHA256)
	})

	test('registers custom symbols into dataset collectionMeta earthly:symbols without clobbering existing metadata', () => {
		const initial = makeCollectionMeta({ authorNote: 'keep-me' })
		const first = registerCustomSymbolsInCollectionMeta(initial, [
			{
				shortcode: 'radar',
				url: 'https://blossom.earthly.city/radar.svg',
				sha256: TEST_SHA256,
				sdf: true,
				source: 'blossom',
			},
		])

		expect(first.addedCount).toBe(1)
		expect(first.nextMeta.customProperties.authorNote).toBe('keep-me')
		expect(typeof first.nextMeta.customProperties[EARTHLY_SYMBOLS_PROPERTY]).toBe('string')
		expect(parseDatasetCustomSymbols(first.nextMeta.customProperties)).toEqual([
			{
				shortcode: 'radar',
				url: 'https://blossom.earthly.city/radar.svg',
				sha256: TEST_SHA256,
				sdf: true,
				source: 'blossom',
			},
		])

		const second = registerCustomSymbolsInCollectionMeta(first.nextMeta, [
			{
				shortcode: 'bunker',
				url: 'https://blossom.earthly.city/bunker.png',
				sdf: false,
				source: 'pack',
			},
		])
		expect(second.addedCount).toBe(1)
		expect(second.merged.map((entry) => entry.shortcode)).toEqual(['radar', 'bunker'])
	})

	test('decodes NIP-30 kind 30030 naddr and imports emoji set icons from store or relays', async () => {
		const validNaddr = nip19.naddrEncode({
			kind: NIP30_EMOJI_SET_KIND,
			pubkey: TEST_PUBKEY,
			identifier: 'weather-icons',
			relays: ['wss://relay.earthly.city'],
		})
		const wrongKindNaddr = nip19.naddrEncode({
			kind: 37515,
			pubkey: TEST_PUBKEY,
			identifier: 'map-1',
		})

		expect(decodeNip30EmojiSetNaddr(`nostr:${validNaddr}`)).toEqual({
			ok: true,
			address: {
				pubkey: TEST_PUBKEY,
				identifier: 'weather-icons',
				relays: ['wss://relay.earthly.city'],
			},
		})
		expect(decodeNip30EmojiSetNaddr(wrongKindNaddr)).toMatchObject({
			ok: false,
			error: expect.stringContaining('kind 30030'),
		})
		expect(decodeNip30EmojiSetNaddr('not-an-naddr')).toMatchObject({ ok: false })

		const mockEvent: NostrEvent = {
			id: 'c'.repeat(64),
			pubkey: TEST_PUBKEY,
			created_at: 1730000000,
			kind: NIP30_EMOJI_SET_KIND,
			tags: [
				['d', 'weather-icons'],
				['title', 'Synoptic Weather Symbols'],
				['emoji', 'cyclone', 'https://blossom.earthly.city/cyclone.svg'],
				['emoji', 'bad_url', 'javascript:alert(1)'],
			],
			content: '',
			sig: 'd'.repeat(128),
		}

		const fetched = await fetchNip30EmojiSetPack(validNaddr, {
			getReplaceable: () => undefined,
			getReadRelays: () => ['wss://relay.earthly.city'],
			allowRelay: () => true,
			readEvents: async () => [
				{ relay: 'wss://relay.earthly.city', ok: true, events: [mockEvent] },
			],
		})

		expect(fetched.ok).toBe(true)
		if (fetched.ok) {
			expect(fetched.pack.name).toBe('Synoptic Weather Symbols')
			expect(fetched.pack.icons).toEqual([
				{
					shortcode: 'cyclone',
					url: 'https://blossom.earthly.city/cyclone.svg',
					source: 'pack',
				},
			])
		}

		const notFound = await fetchNip30EmojiSetPack(validNaddr, {
			getReplaceable: () => undefined,
			getReadRelays: () => ['wss://relay.earthly.city'],
			allowRelay: () => true,
			readEvents: async () => [{ relay: 'wss://relay.earthly.city', ok: true, events: [] }],
		})
		expect(notFound).toEqual({
			ok: false,
			error: 'Emoji pack not found on connected relays.',
		})
	})
})
