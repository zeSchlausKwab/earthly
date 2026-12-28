import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { parseVideoEmbed } from '@/lib/markdown/videoEmbeds'
import { CompanionVideoEmbed } from './CompanionVideoEmbed'

const originalGlobals = new Map(
	['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	),
)
let container: HTMLDivElement
let root: Root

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
	await act(() => root.unmount())
	container.remove()
})

afterAll(() => {
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

describe('CompanionVideoEmbed', () => {
	test('renders a privacy click-to-load YouTube facade and mounts youtube-nocookie iframe only on click', async () => {
		const embed = parseVideoEmbed('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
		if (!embed) throw new Error('expected youtube embed')

		await act(() =>
			root.render(
				<CompanionVideoEmbed embed={embed} title="Cuba Energy Grid Briefing" label="video" />,
			),
		)

		// Before click: zero iframes, accessible facade button + poster thumbnail + external fallback link.
		expect(container.querySelector('iframe')).toBeNull()
		const playButton = container.querySelector('button[type="button"]')
		expect(playButton).not.toBeNull()
		expect(playButton?.getAttribute('aria-label')).toBe(
			'Play YouTube video: Cuba Energy Grid Briefing',
		)
		expect(playButton?.className).toContain('focus-visible:outline')

		const poster = container.querySelector('img')
		expect(poster?.getAttribute('src')).toBe('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg')
		expect(poster?.getAttribute('alt')).toBe('YouTube video thumbnail: Cuba Energy Grid Briefing')
		expect(poster?.getAttribute('loading')).toBe('lazy')

		const externalLink = container.querySelector(
			'a[href="https://www.youtube.com/watch?v=dQw4w9WgXcQ"]',
		)
		expect(externalLink?.getAttribute('target')).toBe('_blank')
		expect(externalLink?.getAttribute('rel')).toBe('noopener noreferrer')

		// Click the facade button -> iframe mounts cleanly without scrolling="no" or overflow-hidden.
		await act(() => {
			;(playButton as HTMLButtonElement | null)?.click()
		})

		expect(container.querySelector('button[type="button"]')).toBeNull()
		const iframe = container.querySelector('iframe')
		expect(iframe).not.toBeNull()
		expect(iframe?.getAttribute('src')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ')
		expect(iframe?.getAttribute('title')).toBe('YouTube video: Cuba Energy Grid Briefing')
		expect(iframe?.getAttribute('allow')).toContain('picture-in-picture')
		expect(iframe?.getAttribute('scrolling')).toBeNull()
		expect(iframe?.className).not.toContain('overflow-hidden')
		expect(iframe?.parentElement?.className).not.toContain('overflow-hidden')
		expect(iframe?.hasAttribute('allowfullscreen') || iframe?.hasAttribute('allowFullScreen')).toBe(
			true,
		)
	})

	test('renders YouTube Shorts in a compact 9:16 portrait frame', () => {
		const embed = parseVideoEmbed('https://www.youtube.com/shorts/abcDEF_1234')
		if (!embed) throw new Error('expected youtube shorts embed')

		const html = renderToStaticMarkup(<CompanionVideoEmbed embed={embed} title="Day 14 Update" />)

		expect(html).toContain('data-video-aspect="portrait"')
		expect(html).toContain('aspect-[9/16]')
		expect(html).toContain('max-w-[240px]')
		expect(html).toContain('Play YouTube Short: Day 14 Update')
		expect(html).toContain('YouTube Shorts')
		expect(html).not.toContain('<iframe')
	})

	test('renders direct MP4/Blossom video with explicit integer dimensions, controls, preload="metadata", loading="lazy", and playsInline', () => {
		const landscapeEmbed = parseVideoEmbed(`https://blossom.earthly.city/${'a'.repeat(64)}.mp4`)
		const portraitEmbed = parseVideoEmbed(
			`https://blossom.earthly.city/${'b'.repeat(64)}.webm#portrait`,
		)
		if (!landscapeEmbed || !portraitEmbed) throw new Error('expected direct video embeds')

		const landscapeHtml = renderToStaticMarkup(
			<CompanionVideoEmbed embed={landscapeEmbed} title="Port Approaches" />,
		)
		expect(landscapeHtml).toContain('<video')
		expect(landscapeHtml).toContain('controls=""')
		expect(landscapeHtml).toContain('preload="metadata"')
		expect(landscapeHtml).toContain('loading="lazy"')
		expect(landscapeHtml).toContain('playsInline=""')
		expect(landscapeHtml).toContain('width="800"')
		expect(landscapeHtml).toContain('height="450"')
		expect(landscapeHtml).toContain('type="video/mp4"')
		expect(landscapeHtml).toContain('Blossom Video')
		expect(landscapeHtml).not.toContain('autoplay')
		expect(landscapeHtml).not.toContain('autoPlay')

		const portraitHtml = renderToStaticMarkup(<CompanionVideoEmbed embed={portraitEmbed} />)
		expect(portraitHtml).toContain('width="360"')
		expect(portraitHtml).toContain('height="640"')
		expect(portraitHtml).toContain('data-video-aspect="portrait"')
		expect(portraitHtml).toContain('type="video/webm"')

		// Above-the-fold eager videos must omit `loading` entirely (never `loading="eager"`).
		const eagerHtml = renderToStaticMarkup(<CompanionVideoEmbed embed={landscapeEmbed} eager />)
		expect(eagerHtml).not.toContain('loading=')
	})

	test('renders X, TikTok, and NIP-71 companion links as script-free cards', () => {
		const xEmbed = parseVideoEmbed('https://x.com/earthlycity/status/1900123456789')
		const tiktokEmbed = parseVideoEmbed('https://www.tiktok.com/@earthlycity/video/7400123456789')
		if (!xEmbed || !tiktokEmbed) throw new Error('expected video cards')

		const xHtml = renderToStaticMarkup(
			<CompanionVideoEmbed embed={xEmbed} title="Havana Port Thread" />,
		)
		expect(xHtml).toContain('data-video-embed="video-card"')
		expect(xHtml).toContain('Havana Port Thread')
		expect(xHtml).toContain('@earthlycity')
		expect(xHtml).toContain('Watch on X')
		expect(xHtml).not.toContain('<iframe')
		expect(xHtml).not.toContain('<script')
		expect(xHtml).not.toContain('<video')

		const tiktokHtml = renderToStaticMarkup(<CompanionVideoEmbed embed={tiktokEmbed} />)
		expect(tiktokHtml).toContain('data-video-provider="tiktok"')
		expect(tiktokHtml).toContain('9:16')
		expect(tiktokHtml).toContain('Watch on TikTok')
		expect(tiktokHtml).not.toContain('<iframe')
		expect(tiktokHtml).not.toContain('<script')
	})

	test('falls back to a direct external link if inline direct-video playback errors', async () => {
		const embed = parseVideoEmbed('https://cdn.example.com/briefing.mp4')
		if (!embed) throw new Error('expected direct video embed')

		await act(() => root.render(<CompanionVideoEmbed embed={embed} title="Radar Clip" />))

		const video = container.querySelector('video')
		expect(video).not.toBeNull()
		await act(() => {
			video?.dispatchEvent(new window.Event('error'))
		})

		expect(container.querySelector('video')).toBeNull()
		expect(container.textContent).toContain('Unable to play this video inline.')
		expect(container.querySelector('a[href="https://cdn.example.com/briefing.mp4"]')).not.toBeNull()
	})
})
