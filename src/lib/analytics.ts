/**
 * First-party GoatCounter SPA pageview tracker for earthly.city.
 *
 * Loads `/_a/s.js` lazily on the production web origin only, deduplicates
 * consecutive identical paths, and queues the initial pageview until the async
 * script finishes loading (zero race condition, zero dev/native noise).
 */

interface GoatCounterApi {
	no_onload?: boolean
	endpoint?: string
	count?: (vars?: { path?: string; title?: string; referrer?: string; event?: boolean }) => void
}

declare global {
	interface Window {
		goatcounter?: GoatCounterApi
	}
}

const ALLOWED_HOSTS = new Set(['earthly.city'])
const SCRIPT_ID = 'earthly-gc-script'

let lastTrackedPath: string | null = null
let pendingPath: string | null = null
let scriptRequested = false

function isProductionWebHost(): boolean {
	if (typeof window === 'undefined' || typeof document === 'undefined') return false
	return window.location.protocol === 'https:' && ALLOWED_HOSTS.has(window.location.hostname)
}

function sendCount(path: string): boolean {
	if (typeof window === 'undefined') return false
	const gc = window.goatcounter
	if (gc && typeof gc.count === 'function') {
		try {
			gc.count({ path })
			return true
		} catch {
			return false
		}
	}
	return false
}

function ensureScriptLoaded(): void {
	if (scriptRequested || typeof window === 'undefined' || typeof document === 'undefined') return
	scriptRequested = true
	window.goatcounter = {
		...(window.goatcounter ?? {}),
		no_onload: true,
		endpoint: '/_a/c',
	}
	if (document.getElementById(SCRIPT_ID)) return
	const script = document.createElement('script')
	script.id = SCRIPT_ID
	script.async = true
	script.src = '/_a/s.js'
	script.setAttribute('data-goatcounter', '/_a/c')
	script.addEventListener('load', () => {
		if (pendingPath) {
			const next = pendingPath
			pendingPath = null
			sendCount(next)
		}
	})
	document.head.appendChild(script)
}

export function trackPageview(pathname: string): void {
	try {
		if (!isProductionWebHost()) return
		const normalized = pathname && pathname.startsWith('/') ? pathname : `/${pathname || ''}`
		if (normalized === lastTrackedPath) return
		lastTrackedPath = normalized
		ensureScriptLoaded()
		if (!sendCount(normalized)) {
			pendingPath = normalized
		}
	} catch {
		// Analytics must never interrupt navigation.
	}
}
