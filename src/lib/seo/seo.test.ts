import { describe, expect, test } from 'bun:test'
import { nip19 } from 'nostr-tools'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
} from '../nostr/kinds'
import { generateEntityAppShell } from '../og/appShell'
import type { RelayFetchEvent } from '../og/relayFetch'
import { buildSeoCatalogItems, parseIndexableSeoEvent, type SeoCatalogSnapshot } from './catalog'
import { buildHomeJsonLd, buildMapJsonLd, buildStoryJsonLd } from './jsonLd'
import { renderSafeMarkdownToHtml } from './markdown'
import {
	classifyFallbackRoute,
	decodePersonPubkey,
	getApexRedirectUrl,
} from './routeClassification'
import {
	buildRobotsTxt,
	buildSitemapXml,
	createRobotsResponse,
	createSitemapResponse,
} from './sitemap'
import { renderHomeSsrHtml, renderMapSsrHtml, renderStorySsrHtml } from './ssrHtml'

const PUBKEY = 'a'.repeat(64)
const NPUB = nip19.npubEncode(PUBKEY)

function makeEvent(overrides: Partial<RelayFetchEvent> & { kind: number }): RelayFetchEvent {
	return {
		id: '1'.repeat(64),
		pubkey: PUBKEY,
		created_at: 1_760_000_000,
		tags: [['d', 'sample-slug']],
		content: '{}',
		sig: '2'.repeat(128),
		...overrides,
	}
}

describe('SEO robots.txt and sitemap.xml', () => {
	test('robots.txt advertises sitemap and keeps OG images crawlable', async () => {
		const txt = buildRobotsTxt('https://earthly.city/')
		expect(txt).toContain('Allow: /')
		expect(txt).toContain('Allow: /og/image/')
		expect(txt).toContain('Disallow: /api/')
		expect(txt).toContain('Disallow: /drafts')
		expect(txt).toContain('Sitemap: https://earthly.city/sitemap.xml')

		const headRes = createRobotsResponse(
			new Request('https://earthly.city/robots.txt', { method: 'HEAD' }),
			'https://earthly.city',
		)
		expect(headRes.status).toBe(200)
		expect(headRes.headers.get('content-type')).toBe('text/plain; charset=utf-8')
		expect(await headRes.text()).toBe('')
	})

	test('sitemap.xml includes static pages, stories on /read, maps on /map, and authors with ETag 304', async () => {
		const storyNaddr = nip19.naddrEncode({ kind: ARTICLE_KIND, pubkey: PUBKEY, identifier: 's1' })
		const mapNaddr = nip19.naddrEncode({ kind: GEO_EVENT_KIND, pubkey: PUBKEY, identifier: 'm1' })
		const catalog: SeoCatalogSnapshot = {
			fetchedAt: Date.now(),
			profiles: {},
			items: [
				{
					type: 'story',
					kind: ARTICLE_KIND,
					eventId: 'a'.repeat(64),
					pubkey: PUBKEY,
					dTag: 's1',
					address: `${ARTICLE_KIND}:${PUBKEY}:s1`,
					naddr: storyNaddr,
					path: `/read/${storyNaddr}`,
					title: 'Story One',
					description: 'Summary',
					createdAt: 1_760_000_000,
				},
				{
					type: 'map',
					kind: GEO_EVENT_KIND,
					eventId: 'b'.repeat(64),
					pubkey: PUBKEY,
					dTag: 'm1',
					address: `${GEO_EVENT_KIND}:${PUBKEY}:m1`,
					naddr: mapNaddr,
					path: `/map/${mapNaddr}`,
					title: 'Map One',
					description: 'Summary',
					createdAt: 1_750_000_000,
				},
			],
		}

		const xml = buildSitemapXml('https://earthly.city', catalog)
		expect(xml).toContain('<loc>https://earthly.city/</loc>')
		expect(xml).toContain('<loc>https://earthly.city/tour</loc>')
		expect(xml).toContain('<loc>https://earthly.city/browse/stories</loc>')
		expect(xml).toContain(`<loc>https://earthly.city/read/${storyNaddr}</loc>`)
		expect(xml).toContain(`<loc>https://earthly.city/map/${mapNaddr}</loc>`)
		expect(xml).toContain(`<loc>https://earthly.city/person/${NPUB}</loc>`)
		expect(xml).toContain('<lastmod>2025-10-09T08:53:20.000Z</lastmod>')

		const first = createSitemapResponse(
			new Request('https://earthly.city/sitemap.xml'),
			'https://earthly.city',
			catalog,
		)
		expect(first.status).toBe(200)
		const etag = first.headers.get('etag')
		expect(etag).toBeTruthy()

		const cached = createSitemapResponse(
			new Request('https://earthly.city/sitemap.xml', {
				headers: { 'if-none-match': etag ?? '' },
			}),
			'https://earthly.city',
			catalog,
		)
		expect(cached.status).toBe(304)
	})
})

describe('SEO catalog quality and deduplication', () => {
	test('filters expired events, placeholder maps, and unversioned stories while keeping newest replaceable revisions', () => {
		const now = 1_770_000_000
		const olderStory = makeEvent({
			id: '1'.repeat(64),
			kind: ARTICLE_KIND,
			created_at: now - 100,
			tags: [['d', 'story-1']],
			content: JSON.stringify({
				modelVersion: 'earthly/2',
				title: 'Old Title',
				summary: 'Old summary',
				content: 'A'.repeat(80),
			}),
		})
		const newerStory = makeEvent({
			id: '2'.repeat(64),
			kind: ARTICLE_KIND,
			created_at: now - 50,
			tags: [['d', 'story-1']],
			content: JSON.stringify({
				modelVersion: 'earthly/2',
				title: 'New Title',
				summary: 'New summary',
				content: 'B'.repeat(80),
			}),
		})
		const placeholderMap = makeEvent({
			id: '3'.repeat(64),
			kind: GEO_EVENT_KIND,
			tags: [['d', 'field-1795895241']],
			content: JSON.stringify({
				type: 'FeatureCollection',
				name: 'Untitled Map',
				features: [
					{ type: 'Feature', geometry: { type: 'Point', coordinates: [0, 0] }, properties: {} },
				],
			}),
		})
		const goodMap = makeEvent({
			id: '4'.repeat(64),
			kind: GEO_EVENT_KIND,
			created_at: now - 60,
			tags: [
				['d', 'milford-track'],
				['title', 'Milford Track'],
			],
			content: JSON.stringify({
				type: 'FeatureCollection',
				description: 'Classic alpine walk in Fiordland.',
				features: [
					{
						type: 'Feature',
						geometry: { type: 'Point', coordinates: [167.8, -44.8] },
						properties: { name: 'Mackinnon Pass' },
					},
				],
			}),
		})
		const expiredSighting = makeEvent({
			id: '5'.repeat(64),
			kind: TEMPORAL_SIGHTING_KIND,
			tags: [
				['d', 'old-sighting'],
				['expiration', String(now - 5)],
			],
			content: JSON.stringify({ modelVersion: 'earthly/2', title: 'Expired', description: 'Gone' }),
		})
		const goodAtlas = makeEvent({
			id: '6'.repeat(64),
			kind: MAP_CONTEXT_KIND,
			created_at: now - 70,
			tags: [['d', 'hiking-atlas']],
			content: JSON.stringify({
				modelVersion: 'earthly/2',
				name: 'Global Hiking Trails',
				description: 'Great walks',
			}),
		})

		const items = buildSeoCatalogItems(
			[olderStory, newerStory, placeholderMap, goodMap, expiredSighting, goodAtlas],
			now,
		)
		expect(items.map((item) => item.title)).toEqual([
			'New Title',
			'Milford Track',
			'Global Hiking Trails',
		])
		expect(parseIndexableSeoEvent(placeholderMap, now)).toBeNull()
		expect(parseIndexableSeoEvent(expiredSighting, now)).toBeNull()
	})
})

describe('safe Markdown SSR renderer', () => {
	test('escapes XSS, shifts headings to h2+, and converts nostr:naddr links into internal anchors', () => {
		const mapNaddr = nip19.naddrEncode({
			kind: GEO_EVENT_KIND,
			pubkey: PUBKEY,
			identifier: 'goliath',
		})
		const md = [
			'# Section One',
			'',
			`Explore **Goliath**: nostr:${mapNaddr}`,
			'',
			'<script>alert(1)</script> [bad](javascript:alert(2)) [good](https://example.com/a?x=1&y=2)',
		].join('\n')

		const html = renderSafeMarkdownToHtml(md, {
			resolveTitle: (key) => (key === mapNaddr ? 'Goliath Expedition' : undefined),
		})
		expect(html).toContain('<h2>Section One</h2>')
		expect(html).not.toContain('<h1>')
		expect(html).not.toContain('<script>')
		expect(html).not.toContain('javascript:alert')
		expect(html).toContain(`<a href="/map/${mapNaddr}">Goliath Expedition</a>`)
		expect(html).toContain(
			'<a href="https://example.com/a?x=1&amp;y=2" rel="noopener noreferrer ugc">good</a>',
		)
	})
})

describe('route classification, apex redirect, and app shell SSR injection', () => {
	test('classifies private app routes vs unknown 404 routes accurately', () => {
		expect(classifyFallbackRoute('/drafts')).toEqual({ kind: 'noindex-app' })
		expect(classifyFallbackRoute('/me/circles')).toEqual({ kind: 'noindex-app' })
		expect(classifyFallbackRoute('/map/naddr1abc/edit')).toEqual({ kind: 'noindex-app' })
		expect(classifyFallbackRoute('/ask')).toEqual({ kind: 'noindex-app' })
		expect(classifyFallbackRoute('/this-does-not-exist')).toEqual({ kind: 'not-found' })
		expect(classifyFallbackRoute('/browse/unknown-tab')).toEqual({ kind: 'not-found' })
	})

	test('redirects www alias to canonical apex origin without affecting apex requests', () => {
		expect(
			getApexRedirectUrl(
				new Request('https://www.earthly.city/tour?ref=1', {
					headers: { host: 'www.earthly.city' },
				}),
				'https://earthly.city',
			),
		).toBe('https://earthly.city/tour?ref=1')
		expect(
			getApexRedirectUrl(
				new Request('https://earthly.city/tour', { headers: { host: 'earthly.city' } }),
				'https://earthly.city',
			),
		).toBeNull()
	})

	test('decodes npub, nprofile, and hex person identifiers', () => {
		expect(decodePersonPubkey(NPUB)).toBe(PUBKEY)
		expect(decodePersonPubkey(PUBKEY)).toBe(PUBKEY)
		expect(decodePersonPubkey(nip19.nprofileEncode({ pubkey: PUBKEY }))).toBe(PUBKEY)
		expect(decodePersonPubkey('not-a-person')).toBeNull()
	})

	test('injects JSON-LD and pre-JS SSR content safely into src/index.html', async () => {
		const appShell = await Bun.file(new URL('../../index.html', import.meta.url)).text()
		const catalog: SeoCatalogSnapshot = { fetchedAt: Date.now(), items: [], profiles: {} }
		const html = generateEntityAppShell(
			appShell,
			{
				title: 'Earthly — Collaborative Maps on Nostr',
				fullTitle: 'Earthly — Collaborative Maps on Nostr',
				description: 'Test </script><script>alert(1)</script>',
				url: 'https://earthly.city/',
				jsonLd: [
					...buildHomeJsonLd('https://earthly.city'),
					...buildStoryJsonLd({
						baseUrl: 'https://earthly.city',
						canonicalUrl: 'https://earthly.city/read/naddr1x',
						title: 'Breakout </script>',
						description: 'Safe',
						imageUrl: 'https://earthly.city/static/og-default.png',
						createdAt: 1_760_000_000,
					}),
					...buildMapJsonLd({
						baseUrl: 'https://earthly.city',
						canonicalUrl: 'https://earthly.city/map/naddr1y',
						title: 'Map',
						description: 'Safe',
						imageUrl: 'https://earthly.city/static/og-default.png',
						createdAt: 1_760_000_000,
						bbox: [10, 45, 16, 49],
					}),
				],
			},
			renderHomeSsrHtml(catalog),
		)
		expect(html).not.toBeNull()
		expect(html).toContain('<title>Earthly — Collaborative Maps on Nostr</title>')
		expect(html).not.toContain('Earthly | Earthly')
		expect(html).toContain('application/ld+json')
		expect(html).not.toContain('Breakout </script>')
		expect(html).toContain('<h1>Maps become shared places.</h1>')
		expect(html).toContain('href="/tour"')
	})

	test('renders Story and Map SSR bodies with prose and named features', () => {
		const catalog: SeoCatalogSnapshot = { fetchedAt: Date.now(), items: [], profiles: {} }
		const storyHtml = renderStorySsrHtml(
			{
				eventId: '1'.repeat(64),
				createdAt: 1_760_000_000,
				title: 'A Journey',
				description: 'Walk across continents',
				markdownBody: '## Chapter 1\n\nStepped onto Dover beach.',
				referencedAddresses: [],
			},
			catalog,
			'https://earthly.city/og/image/story/naddr1test',
		)
		expect(storyHtml).toContain('<h1>A Journey</h1>')
		expect(storyHtml).toContain('<h2>Chapter 1</h2>')
		expect(storyHtml).toContain('Stepped onto Dover beach.')

		const mapHtml = renderMapSsrHtml(
			{
				eventId: '2'.repeat(64),
				createdAt: 1_760_000_000,
				title: 'Fiordland',
				description: 'Great Walks',
				featureCount: 2,
				featureSummaries: [{ name: 'Milford Sound', geometryType: 'Point', description: 'Fjord' }],
				bbox: [167, -45, 168, -44],
			},
			catalog,
			'https://earthly.city/og/image/geoevent/naddr1test',
		)
		expect(mapHtml).toContain('<h1>Fiordland</h1>')
		expect(mapHtml).toContain('Milford Sound')
		expect(mapHtml).toContain('Mapped Places &amp; Features')
		expect(mapHtml).toContain('earthly-ssr--studio')
		expect(mapHtml).toContain('earthly-ssr-canvas')
		expect(storyHtml).toContain('earthly-ssr--document')

		const studioStoryHtml = renderStorySsrHtml(
			{
				eventId: '1'.repeat(64),
				createdAt: 1_760_000_000,
				title: 'A Journey',
				description: 'Walk across continents',
				markdownBody: '## Chapter 1\n\nStepped onto Dover beach.',
				referencedAddresses: [],
			},
			catalog,
			'https://earthly.city/og/image/story/naddr1test',
			'studio',
		)
		expect(studioStoryHtml).toContain('earthly-ssr--studio')
	})
})
