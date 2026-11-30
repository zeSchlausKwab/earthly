import { nip19 } from 'nostr-tools'
import { EARTHLY_BROWSE_KINDS, type EarthlyBrowseKind } from '../../router/routeContract'

const BROWSE_KIND_SET = new Set<string>(EARTHLY_BROWSE_KINDS)

const LEGACY_SIDEBAR_PREFIXES = new Set<string>([
	'drafts',
	'datasets',
	'map-stack',
	'contexts',
	'field-sessions',
	'private-groups',
	'context-editor',
	'stories',
	'sightings',
	'beacons',
	'combined',
	'edit',
	'posts',
	'shoutbox',
	'delivery',
	'settings',
	'help',
	'wallet',
	'chat',
])

const PRIVATE_PREFIXES = new Set<string>([
	'ask',
	'shelf',
	'inbox',
	'me',
	'circle',
	'nearby',
	'privategroup',
	'private-group',
	'fieldsession',
	'field-session',
	'user',
])

const HEX_PUBKEY_PATTERN = /^[0-9a-f]{64}$/i

export type FallbackRouteClassification = { kind: 'noindex-app' } | { kind: 'not-found' }

export function isBrowseKind(value: string): value is EarthlyBrowseKind {
	return BROWSE_KIND_SET.has(value)
}

/** Decode `npub1...`, `nprofile1...`, or 64-char hex into a normalized lowercase hex pubkey. */
export function decodePersonPubkey(raw: string): string | null {
	const value = raw.trim()
	if (!value) return null
	if (HEX_PUBKEY_PATTERN.test(value)) return value.toLowerCase()
	try {
		const decoded = nip19.decode(value)
		if (decoded.type === 'npub') return decoded.data.toLowerCase()
		if (decoded.type === 'nprofile') return decoded.data.pubkey.toLowerCase()
		return null
	} catch {
		return null
	}
}

/**
 * Classify paths that reach the SPA catch-all after static files and dedicated
 * public routes have been checked. Known private/editor/legacy SPA routes return
 * HTTP 200 with `noindex`; unknown paths return genuine HTTP 404 with `noindex`
 * to eliminate Soft 404s.
 */
export function classifyFallbackRoute(pathname: string): FallbackRouteClassification {
	const segments = pathname.split('/').filter(Boolean)
	if (segments.length === 0) return { kind: 'noindex-app' }

	const [first = '', second = '', third = '', fourth = '', fifth = ''] = segments

	// Object editor sub-routes: /map/:id/edit, /story/:id/edit, /atlas/:id/edit
	if (
		(first === 'map' || first === 'story' || first === 'atlas') &&
		second &&
		third === 'edit' &&
		segments.length === 3
	) {
		return { kind: 'noindex-app' }
	}

	// Private workspace routes: /ask, /shelf, /inbox, /me, /me/:section, /circle/:id(/:view), /nearby/:id(/:view)
	if ((first === 'ask' || first === 'shelf' || first === 'inbox') && segments.length === 1) {
		return { kind: 'noindex-app' }
	}
	if (first === 'me' && segments.length <= 2) {
		return { kind: 'noindex-app' }
	}
	if (PRIVATE_PREFIXES.has(first) && second && segments.length <= 3) {
		return { kind: 'noindex-app' }
	}

	// Legacy sidebar routes: /:view, /:view/:focusType/:naddr, /:view/:focusType/:naddr/comment/:commentId
	if (LEGACY_SIDEBAR_PREFIXES.has(first)) {
		if (segments.length === 1) return { kind: 'noindex-app' }
		if (segments.length === 3 && second && third) return { kind: 'noindex-app' }
		if (segments.length === 5 && second && third && fourth === 'comment' && fifth) {
			return { kind: 'noindex-app' }
		}
	}

	// Legacy context-scoped routes: /context/:contextNaddr/:view...
	if (first === 'context' && second && third && segments.length >= 3 && segments.length <= 7) {
		return { kind: 'noindex-app' }
	}

	return { kind: 'not-found' }
}

/**
 * Check whether an incoming request targets the `www.` alias of the canonical
 * apex host (e.g. `www.earthly.city` when `publicBaseUrl` is `https://earthly.city`).
 */
export function getApexRedirectUrl(request: Request, publicBaseUrl: string): string | null {
	try {
		const canonicalOrigin = new URL(publicBaseUrl)
		const canonicalHost = canonicalOrigin.hostname.toLowerCase()
		if (canonicalHost.startsWith('www.')) return null
		const requestUrl = new URL(request.url)
		const rawHost = (
			request.headers.get('x-forwarded-host') ??
			request.headers.get('host') ??
			requestUrl.host
		)
			.split(',')[0]
			?.trim()
			.toLowerCase()
			.replace(/:\d+$/, '')
		if (rawHost !== `www.${canonicalHost}`) return null
		return `${canonicalOrigin.origin}${requestUrl.pathname}${requestUrl.search}`
	} catch {
		return null
	}
}
