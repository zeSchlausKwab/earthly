import { describe, expect, test } from 'bun:test'
import { nip19 } from 'nostr-tools'
import { parseSafeHttpUrl, parseVideoEmbed } from './videoEmbeds'

const SAMPLE_PUBKEY = 'a'.repeat(64)
const SAMPLE_EVENT_ID = 'b'.repeat(64)
const SAMPLE_SHA256 = '0123456789abcdef'.repeat(4)

describe('parseSafeHttpUrl', () => {
	test('accepts standard http and https URLs', () => {
		expect(parseSafeHttpUrl('https://example.com/video.mp4')?.href).toBe(
			'https://example.com/video.mp4',
		)
		expect(parseSafeHttpUrl('http://127.0.0.1:8080/clip.webm')?.href).toBe(
			'http://127.0.0.1:8080/clip.webm',
		)
	})

	test('strictly rejects non-http(s) schemes, credentials, and malformed input', () => {
		for (const bad of [
			'',
			'   ',
			'javascript:alert(1)',
			'JAVASCRIPT:alert(1)//https://youtube.com/watch?v=dQw4w9WgXcQ',
			'data:video/mp4;base64,AAAA',
			'vbscript:msgbox(1)',
			'file:///tmp/video.mp4',
			'ftp://example.com/video.mp4',
			'blob:https://example.com/1234',
			'mailto:test@example.com',
			'//youtu.be/dQw4w9WgXcQ',
			'/relative/video.mp4',
			'https://user:pass@example.com/video.mp4',
			'https://example.com/has space.mp4',
			'https://example.com/bad\nline.mp4',
		]) {
			expect(parseSafeHttpUrl(bad)).toBeNull()
			expect(parseVideoEmbed(bad)).toBeNull()
		}
	})
})

describe('parseVideoEmbed — YouTube & YouTube Shorts', () => {
	test('classifies watch, short, embed, and live YouTube URLs as landscape youtube-nocookie embeds', () => {
		const id = 'dQw4w9WgXcQ'
		for (const url of [
			`https://www.youtube.com/watch?v=${id}`,
			`https://youtube.com/watch?v=${id}&feature=share`,
			`https://m.youtube.com/watch?v=${id}`,
			`https://youtu.be/${id}`,
			`https://www.youtube.com/embed/${id}`,
			`https://www.youtube-nocookie.com/embed/${id}`,
			`https://www.youtube.com/live/${id}`,
		]) {
			const result = parseVideoEmbed(url)
			expect(result).toEqual({
				kind: 'youtube',
				provider: 'youtube',
				url: new URL(url).toString(),
				videoId: id,
				embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
				thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
				aspect: 'landscape',
				isShorts: false,
			})
		}
	})

	test('marks YouTube Shorts URLs as portrait 9:16', () => {
		const id = 'abcDEF_1234'
		const result = parseVideoEmbed(`https://www.youtube.com/shorts/${id}?feature=share`)
		expect(result).toEqual({
			kind: 'youtube',
			provider: 'youtube',
			url: `https://www.youtube.com/shorts/${id}?feature=share`,
			videoId: id,
			embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
			thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
			aspect: 'portrait',
			isShorts: true,
		})
	})

	test('preserves start timestamp parameters (t and start)', () => {
		expect(parseVideoEmbed('https://youtu.be/dQw4w9WgXcQ?t=90')).toMatchObject({
			embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90',
			startSeconds: 90,
		})
		expect(parseVideoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m23s')).toMatchObject({
			embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=83',
			startSeconds: 83,
		})
		expect(parseVideoEmbed('https://www.youtube.com/embed/dQw4w9WgXcQ?start=120')).toMatchObject({
			embedUrl: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=120',
			startSeconds: 120,
		})
	})

	test('rejects spoofed hosts and invalid YouTube video IDs', () => {
		expect(parseVideoEmbed('https://evil.com/youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull()
		expect(parseVideoEmbed('https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ')).toBeNull()
		expect(parseVideoEmbed('https://www.youtube.com/watch?v=short')).toBeNull()
		expect(parseVideoEmbed('https://www.youtube.com/shorts/not-eleven-chars')).toBeNull()
		expect(parseVideoEmbed('https://youtu.be/dQw4w9WgXcQ/extra')).toBeNull()
	})
})

describe('parseVideoEmbed — direct video & Blossom URLs', () => {
	test('classifies mp4, webm, mov, and m4v direct video URLs with MIME types', () => {
		expect(parseVideoEmbed('https://cdn.example.com/briefing.mp4?v=1')).toEqual({
			kind: 'direct-video',
			provider: 'direct',
			url: 'https://cdn.example.com/briefing.mp4?v=1',
			mime: 'video/mp4',
			aspect: 'landscape',
		})
		expect(parseVideoEmbed('https://cdn.example.com/briefing.webm')).toMatchObject({
			kind: 'direct-video',
			mime: 'video/webm',
		})
		expect(parseVideoEmbed('https://cdn.example.com/briefing.mov')).toMatchObject({
			kind: 'direct-video',
			mime: 'video/quicktime',
		})
		expect(parseVideoEmbed('https://cdn.example.com/briefing.m4v')).toMatchObject({
			kind: 'direct-video',
			mime: 'video/mp4',
		})
	})

	test('classifies Nostr media hosts and explicit Blossom video URLs without misclassifying arbitrary blobs', () => {
		expect(parseVideoEmbed(`https://blossom.earthly.city/${SAMPLE_SHA256}.mp4`)).toEqual({
			kind: 'direct-video',
			provider: 'blossom',
			url: `https://blossom.earthly.city/${SAMPLE_SHA256}.mp4`,
			mime: 'video/mp4',
			aspect: 'landscape',
		})
		expect(
			parseVideoEmbed(`https://blossom.earthly.city/${SAMPLE_SHA256}?mime=video/webm`),
		).toEqual({
			kind: 'direct-video',
			provider: 'blossom',
			url: `https://blossom.earthly.city/${SAMPLE_SHA256}?mime=video/webm`,
			mime: 'video/webm',
			aspect: 'landscape',
		})
		expect(parseVideoEmbed(`https://blossom.earthly.city/video/${SAMPLE_SHA256}`)).toEqual({
			kind: 'direct-video',
			provider: 'blossom',
			url: `https://blossom.earthly.city/video/${SAMPLE_SHA256}`,
			aspect: 'landscape',
		})
		expect(parseVideoEmbed('https://video.nostr.build/clip123')).toMatchObject({
			kind: 'direct-video',
			provider: 'nostr-media',
		})

		// Extensionless Blossom blob without video hint must NOT be assumed to be video (could be image/GeoJSON).
		expect(parseVideoEmbed(`https://blossom.earthly.city/${SAMPLE_SHA256}`)).toBeNull()
		// Explicit `assumeBlossomVideo` hint (e.g. from `Video:` Markdown prefix) activates Blossom video.
		expect(
			parseVideoEmbed(`https://blossom.earthly.city/${SAMPLE_SHA256}`, {
				assumeBlossomVideo: true,
			}),
		).toEqual({
			kind: 'direct-video',
			provider: 'blossom',
			url: `https://blossom.earthly.city/${SAMPLE_SHA256}`,
			aspect: 'landscape',
		})
	})

	test('detects vertical/portrait hints on direct video URLs', () => {
		expect(
			parseVideoEmbed(`https://blossom.earthly.city/${SAMPLE_SHA256}.mp4#portrait`),
		).toMatchObject({ kind: 'direct-video', aspect: 'portrait' })
		expect(parseVideoEmbed('https://cdn.example.com/cuba-day14-vertical.mp4')).toMatchObject({
			kind: 'direct-video',
			aspect: 'portrait',
		})
		expect(parseVideoEmbed('https://cdn.example.com/shorts/clip.webm')).toMatchObject({
			kind: 'direct-video',
			aspect: 'portrait',
		})
		expect(parseVideoEmbed('https://cdn.example.com/clip.mp4?aspect=9:16')).toMatchObject({
			kind: 'direct-video',
			aspect: 'portrait',
		})
	})
})

describe('parseVideoEmbed — NIP-71 / Nostr, X, and TikTok companion video cards', () => {
	test('classifies NIP-71 kind 21/22 nevent and kind 34235/34236 naddr links cleanly', () => {
		const neventNormal = nip19.neventEncode({ id: SAMPLE_EVENT_ID, kind: 21 })
		const neventShort = nip19.neventEncode({ id: SAMPLE_EVENT_ID, kind: 22 })
		const naddrNormal = nip19.naddrEncode({
			kind: 34235,
			pubkey: SAMPLE_PUBKEY,
			identifier: 'cuba-day-14',
		})
		const naddrShort = nip19.naddrEncode({
			kind: 34236,
			pubkey: SAMPLE_PUBKEY,
			identifier: 'cuba-day-14-short',
		})

		expect(parseVideoEmbed(`https://njump.me/${neventNormal}`)).toEqual({
			kind: 'video-card',
			provider: 'nostr-nip71',
			providerLabel: 'Nostr · NIP-71 Video',
			url: `https://njump.me/${neventNormal}`,
			aspect: 'landscape',
			nostrUri: `nostr:${neventNormal}`,
			nostrKind: 21,
		})
		expect(parseVideoEmbed(`https://primal.net/e/${neventShort}`)).toEqual({
			kind: 'video-card',
			provider: 'nostr-nip71',
			providerLabel: 'Nostr · NIP-71 Short',
			url: `https://primal.net/e/${neventShort}`,
			aspect: 'portrait',
			nostrUri: `nostr:${neventShort}`,
			nostrKind: 22,
		})
		expect(parseVideoEmbed(`nostr:${naddrNormal}`)).toEqual({
			kind: 'video-card',
			provider: 'nostr-nip71',
			providerLabel: 'Nostr · NIP-71 Video',
			url: `https://njump.me/${naddrNormal}`,
			aspect: 'landscape',
			nostrUri: `nostr:${naddrNormal}`,
			nostrKind: 34235,
		})
		expect(parseVideoEmbed(`nostr:${naddrShort}`)).toEqual({
			kind: 'video-card',
			provider: 'nostr-nip71',
			providerLabel: 'Nostr · NIP-71 Short',
			url: `https://njump.me/${naddrShort}`,
			aspect: 'portrait',
			nostrUri: `nostr:${naddrShort}`,
			nostrKind: 34236,
		})
		expect(parseVideoEmbed('https://flare.pub/v/cuba-update')).toMatchObject({
			kind: 'video-card',
			provider: 'nostr-nip71',
			providerLabel: 'Nostr Video · Flare',
		})
	})

	test('ignores non-video Nostr entities (maps, time maps, profiles)', () => {
		const mapNaddr = nip19.naddrEncode({
			kind: 37515,
			pubkey: SAMPLE_PUBKEY,
			identifier: 'cuba-base',
		})
		const timeMapNaddr = nip19.naddrEncode({
			kind: 37528,
			pubkey: SAMPLE_PUBKEY,
			identifier: 'cuba-2026',
		})
		const npub = nip19.npubEncode(SAMPLE_PUBKEY)

		expect(parseVideoEmbed(`nostr:${mapNaddr}`)).toBeNull()
		expect(parseVideoEmbed(`nostr:${timeMapNaddr}`)).toBeNull()
		expect(parseVideoEmbed(`nostr:${npub}`)).toBeNull()
		expect(parseVideoEmbed(`https://njump.me/${mapNaddr}`)).toBeNull()
	})

	test('classifies X and TikTok companion video URLs as script-free cards', () => {
		expect(parseVideoEmbed('https://x.com/earthlycity/status/1900123456789')).toEqual({
			kind: 'video-card',
			provider: 'x',
			providerLabel: 'X',
			url: 'https://x.com/earthlycity/status/1900123456789',
			aspect: 'landscape',
			handle: '@earthlycity',
		})
		expect(
			parseVideoEmbed('https://twitter.com/earthlycity/status/1900123456789/video/1'),
		).toMatchObject({
			kind: 'video-card',
			provider: 'x',
			handle: '@earthlycity',
		})
		expect(parseVideoEmbed('https://x.com/home')).toBeNull()
		expect(parseVideoEmbed('https://x.com/earthlycity')).toBeNull()

		expect(parseVideoEmbed('https://www.tiktok.com/@earthlycity/video/7400123456789')).toEqual({
			kind: 'video-card',
			provider: 'tiktok',
			providerLabel: 'TikTok',
			url: 'https://www.tiktok.com/@earthlycity/video/7400123456789',
			aspect: 'portrait',
			handle: '@earthlycity',
		})
		expect(parseVideoEmbed('https://vm.tiktok.com/ZM8abc123/')).toMatchObject({
			kind: 'video-card',
			provider: 'tiktok',
			aspect: 'portrait',
		})
		expect(parseVideoEmbed('https://www.tiktok.com/@earthlycity')).toBeNull()
	})
})
