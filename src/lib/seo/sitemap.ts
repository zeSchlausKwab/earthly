import { createHash } from 'node:crypto'
import { nip19 } from 'nostr-tools'
import type { SeoCatalogSnapshot } from './catalog'

const STATIC_SITEMAP_PATHS = [
	'/',
	'/tour',
	'/browse/stories',
	'/browse/maps',
	'/browse/atlases',
	'/browse/sightings',
	'/browse/people',
] as const

function escapeXml(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;')
}

export function buildRobotsTxt(baseUrl: string): string {
	const origin = baseUrl.replace(/\/+$/u, '')
	return [
		'User-agent: *',
		'Allow: /',
		'Allow: /og/image/',
		'Allow: /static/',
		'Disallow: /api/',
		'Disallow: /drafts',
		'Disallow: /inbox',
		'Disallow: /me',
		'Disallow: /circle/',
		'Disallow: /nearby/',
		'Disallow: /ask',
		'Disallow: /shelf',
		'Disallow: /settings',
		'Disallow: /wallet',
		'',
		`Sitemap: ${origin}/sitemap.xml`,
		'',
	].join('\n')
}

export function createRobotsResponse(request: Request, baseUrl: string): Response {
	const body = buildRobotsTxt(baseUrl)
	return new Response(request.method === 'HEAD' ? null : body, {
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'public, max-age=300',
			'X-Content-Type-Options': 'nosniff',
		},
	})
}

export function buildSitemapXml(baseUrl: string, catalog: SeoCatalogSnapshot): string {
	const origin = baseUrl.replace(/\/+$/u, '')
	const nowMs = Date.now()
	const entries = new Map<string, number | undefined>()

	const latestItemTime = catalog.items[0]?.createdAt
	for (const path of STATIC_SITEMAP_PATHS) {
		entries.set(path, latestItemTime)
	}

	const authorLastMod = new Map<string, number>()
	for (const item of catalog.items) {
		const prev = entries.get(item.path)
		if (prev === undefined || item.createdAt > prev) {
			entries.set(item.path, item.createdAt)
		}
		const prevAuthor = authorLastMod.get(item.pubkey)
		if (prevAuthor === undefined || item.createdAt > prevAuthor) {
			authorLastMod.set(item.pubkey, item.createdAt)
		}
	}

	for (const [pubkey, lastMod] of authorLastMod) {
		entries.set(`/person/${nip19.npubEncode(pubkey)}`, lastMod)
	}

	const urlLines = Array.from(entries.entries()).map(([path, lastModSeconds]) => {
		const lastmod =
			lastModSeconds !== undefined && lastModSeconds * 1000 <= nowMs
				? `<lastmod>${new Date(lastModSeconds * 1000).toISOString()}</lastmod>`
				: ''
		return `  <url><loc>${escapeXml(`${origin}${path}`)}</loc>${lastmod}</url>`
	})

	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
		...urlLines,
		'</urlset>',
		'',
	].join('\n')
}

export function createSitemapResponse(
	request: Request,
	baseUrl: string,
	catalog: SeoCatalogSnapshot,
): Response {
	const body = buildSitemapXml(baseUrl, catalog)
	const etag = `"${createHash('sha256').update(body).digest('hex')}"`
	const headers = {
		'Content-Type': 'application/xml; charset=utf-8',
		'Cache-Control': catalog.items.length > 0 ? 'public, max-age=300' : 'no-store',
		'X-Content-Type-Options': 'nosniff',
		ETag: etag,
	}

	if (request.headers.get('if-none-match') === etag) {
		return new Response(null, { status: 304, headers })
	}

	return new Response(request.method === 'HEAD' ? null : body, { headers })
}
