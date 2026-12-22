/**
 * First-party GoatCounter analytics proxy for Earthly (`/_a/s.js` and `/_a/c`).
 *
 * Proxies only the script and hit-collection endpoints to the VPS-isolated
 * GoatCounter collector while forwarding the real client IP via
 * `X-Analytics-Client-IP`. Fails open (204) so analytics outages never impact
 * the app, and can be disabled with `ANALYTICS_UPSTREAM_URL=off`.
 */

const DEFAULT_UPSTREAM = 'https://schlaustronics.com/_gc/earthly'
const SCRIPT_CACHE_TTL_MS = 60 * 60 * 1000
const UPSTREAM_TIMEOUT_MS = 3000

let cachedScript: { body: string; fetchedAt: number } | null = null

function getUpstreamBase(): string | null {
	const raw = (process.env.ANALYTICS_UPSTREAM_URL ?? DEFAULT_UPSTREAM).trim()
	if (!raw || raw.toLowerCase() === 'off' || raw.toLowerCase() === 'none') return null
	return raw.replace(/\/+$/, '')
}

export function extractClientIp(req: Request): string {
	const xff = req.headers.get('x-forwarded-for')
	if (xff) {
		const first = xff.split(',')[0]?.trim()
		if (first) return first
	}
	return req.headers.get('x-real-ip')?.trim() ?? ''
}

export async function handleAnalyticsScript(req: Request): Promise<Response> {
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
	}
	const upstream = getUpstreamBase()
	if (!upstream) {
		return new Response('/* analytics disabled */\n', {
			status: 200,
			headers: {
				'Content-Type': 'text/javascript; charset=utf-8',
				'Cache-Control': 'no-store',
				'X-Content-Type-Options': 'nosniff',
				'X-Robots-Tag': 'noindex, nofollow',
			},
		})
	}

	const now = Date.now()
	if (!cachedScript || now - cachedScript.fetchedAt > SCRIPT_CACHE_TTL_MS) {
		try {
			const res = await fetch(`${upstream}/count.js`, {
				signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
			})
			if (res.ok) {
				cachedScript = { body: await res.text(), fetchedAt: now }
			}
		} catch {
			// Keep stale cached script if available; otherwise fail silently.
		}
	}

	const body = cachedScript?.body ?? '/* analytics unavailable */\n'
	return new Response(req.method === 'HEAD' ? null : body, {
		status: 200,
		headers: {
			'Content-Type': 'text/javascript; charset=utf-8',
			'Cache-Control': cachedScript ? 'public, max-age=86400' : 'no-store',
			'X-Content-Type-Options': 'nosniff',
			'X-Robots-Tag': 'noindex, nofollow',
		},
	})
}

export async function handleAnalyticsCount(req: Request): Promise<Response> {
	if (req.method !== 'GET' && req.method !== 'HEAD') {
		return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } })
	}
	const baseHeaders: Record<string, string> = {
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		'X-Robots-Tag': 'noindex, nofollow',
	}
	const upstream = getUpstreamBase()
	if (!upstream || req.method === 'HEAD') {
		return new Response(null, { status: 204, headers: baseHeaders })
	}

	const url = new URL(req.url)
	const forwardHeaders = new Headers()
	const clientIp = extractClientIp(req)
	if (clientIp) forwardHeaders.set('X-Analytics-Client-IP', clientIp)
	for (const name of ['user-agent', 'referer', 'accept-language', 'accept']) {
		const value = req.headers.get(name)
		if (value) forwardHeaders.set(name, value)
	}

	try {
		const res = await fetch(`${upstream}/count${url.search}`, {
			method: 'GET',
			headers: forwardHeaders,
			signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
		})
		const contentType = res.headers.get('content-type')
		if (contentType) baseHeaders['Content-Type'] = contentType
		return new Response(await res.arrayBuffer(), {
			status: res.ok ? res.status : 204,
			headers: baseHeaders,
		})
	} catch {
		return new Response(null, { status: 204, headers: baseHeaders })
	}
}
