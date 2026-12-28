import { nip19 } from 'nostr-tools'

export type VideoAspect = 'landscape' | 'portrait'

export interface YouTubeVideoEmbed {
	readonly kind: 'youtube'
	readonly provider: 'youtube'
	readonly url: string
	readonly videoId: string
	readonly embedUrl: string
	readonly thumbnailUrl: string
	readonly aspect: VideoAspect
	readonly isShorts: boolean
	readonly startSeconds?: number
}

export interface DirectVideoEmbed {
	readonly kind: 'direct-video'
	readonly provider: 'blossom' | 'nostr-media' | 'direct'
	readonly url: string
	readonly mime?: string
	readonly aspect: VideoAspect
}

export interface CompanionVideoCardEmbed {
	readonly kind: 'video-card'
	readonly provider: 'nostr-nip71' | 'x' | 'tiktok'
	readonly providerLabel: string
	readonly url: string
	readonly aspect: VideoAspect
	readonly handle?: string
	readonly nostrUri?: string
	readonly nostrKind?: number
}

export type VideoEmbed = YouTubeVideoEmbed | DirectVideoEmbed | CompanionVideoCardEmbed

export interface ParseVideoEmbedOptions {
	/**
	 * When true (for example after an explicit `Video:` Markdown label), allow
	 * extensionless Blossom content-addressed blob URLs to be classified as
	 * direct videos.
	 */
	assumeBlossomVideo?: boolean
}

const YOUTUBE_ID_PATTERN = /^[a-zA-Z0-9_-]{11}$/
const YOUTUBE_MAIN_HOSTS = new Set([
	'youtube.com',
	'www.youtube.com',
	'm.youtube.com',
	'music.youtube.com',
	'youtube-nocookie.com',
	'www.youtube-nocookie.com',
])
const YOUTUBE_SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be'])

const DIRECT_VIDEO_EXTENSION_MIME: Readonly<Record<string, string>> = {
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime',
}

const SAFE_VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'])

const NOSTR_DIRECT_VIDEO_HOSTS = new Set(['video.nostr.build', 'v.nostr.build'])
const NOSTR_VIDEO_PAGE_HOSTS = new Set([
	'flare.pub',
	'www.flare.pub',
	'nostr.build',
	'www.nostr.build',
])

const X_HOSTS = new Set([
	'x.com',
	'www.x.com',
	'mobile.x.com',
	'twitter.com',
	'www.twitter.com',
	'mobile.twitter.com',
])
const X_RESERVED_SEGMENTS = new Set([
	'home',
	'explore',
	'search',
	'settings',
	'notifications',
	'messages',
	'compose',
	'login',
	'signup',
	'intent',
	'hashtag',
	'share',
])

const TIKTOK_MAIN_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'])
const TIKTOK_SHORT_HOSTS = new Set(['vm.tiktok.com', 'vt.tiktok.com'])

/** NIP-71 Video event kinds: 21/34235 normal (landscape), 22/34236 short (portrait). */
const NIP71_NORMAL_KINDS = new Set([21, 34235])
const NIP71_SHORT_KINDS = new Set([22, 34236])

const SHA256_HEX_SEGMENT = /^[0-9a-f]{64}$/i

function hasControlOrWhitespace(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i)
		if (code <= 0x20 || code === 0x7f) return true
	}
	return /\s/.test(value)
}

/**
 * Strictly validate an http(s) URL, rejecting `javascript:`, `data:`, `file:`,
 * `ftp:`, `blob:`, control characters, and embedded credentials.
 */
export function parseSafeHttpUrl(rawUrl: string): URL | null {
	const trimmed = rawUrl.trim()
	if (!trimmed || hasControlOrWhitespace(trimmed)) return null

	let parsed: URL
	try {
		parsed = new URL(trimmed)
	} catch {
		return null
	}

	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
	if (!parsed.hostname) return null
	if (parsed.username || parsed.password) return null

	return parsed
}

function parseYouTubeStartSeconds(raw: string | null): number | undefined {
	if (!raw) return undefined
	const trimmed = raw.trim().toLowerCase()
	if (!trimmed) return undefined

	if (/^\d+s?$/.test(trimmed)) {
		const seconds = Number.parseInt(trimmed, 10)
		return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
	}

	const hmsMatch = trimmed.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/)
	if (!hmsMatch) return undefined
	const hours = hmsMatch[1] ? Number.parseInt(hmsMatch[1], 10) : 0
	const minutes = hmsMatch[2] ? Number.parseInt(hmsMatch[2], 10) : 0
	const seconds = hmsMatch[3] ? Number.parseInt(hmsMatch[3], 10) : 0
	const total = hours * 3600 + minutes * 60 + seconds
	return Number.isFinite(total) && total > 0 ? total : undefined
}

function parseYouTubeUrl(parsed: URL): YouTubeVideoEmbed | null {
	const host = parsed.hostname.toLowerCase()
	const segments = parsed.pathname.split('/').filter(Boolean)

	let videoId: string | null = null
	let isShorts = false

	if (YOUTUBE_SHORT_HOSTS.has(host)) {
		if (segments.length === 1 && segments[0] && YOUTUBE_ID_PATTERN.test(segments[0])) {
			videoId = segments[0]
		}
	} else if (YOUTUBE_MAIN_HOSTS.has(host)) {
		if (segments.length === 1 && segments[0] === 'watch') {
			const candidate = parsed.searchParams.get('v')
			if (candidate && YOUTUBE_ID_PATTERN.test(candidate)) {
				videoId = candidate
			}
		} else if (segments.length >= 2 && segments[1] && YOUTUBE_ID_PATTERN.test(segments[1])) {
			const route = segments[0]?.toLowerCase()
			if (route === 'shorts') {
				videoId = segments[1]
				isShorts = true
			} else if (route === 'embed' || route === 'live') {
				videoId = segments[1]
			}
		}
	}

	if (!videoId) return null

	const startSeconds =
		parseYouTubeStartSeconds(parsed.searchParams.get('t')) ??
		parseYouTubeStartSeconds(parsed.searchParams.get('start'))
	const embedUrl = startSeconds
		? `https://www.youtube-nocookie.com/embed/${videoId}?start=${startSeconds}`
		: `https://www.youtube-nocookie.com/embed/${videoId}`

	return {
		kind: 'youtube',
		provider: 'youtube',
		url: parsed.toString(),
		videoId,
		embedUrl,
		thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
		aspect: isShorts ? 'portrait' : 'landscape',
		isShorts,
		...(startSeconds ? { startSeconds } : {}),
	}
}

function inferDirectVideoAspect(parsed: URL): VideoAspect {
	const aspectParam = (
		parsed.searchParams.get('aspect') ??
		parsed.searchParams.get('orientation') ??
		''
	)
		.trim()
		.toLowerCase()
	if (aspectParam === 'portrait' || aspectParam === 'vertical' || aspectParam === '9:16') {
		return 'portrait'
	}

	const hash = parsed.hash.replace(/^#/, '').trim().toLowerCase()
	if (
		hash === 'portrait' ||
		hash === 'vertical' ||
		hash === 'shorts' ||
		hash === '9:16' ||
		hash.includes('aspect=portrait') ||
		hash.includes('aspect=9:16')
	) {
		return 'portrait'
	}

	const lowerPath = parsed.pathname.toLowerCase()
	if (
		lowerPath.includes('/shorts/') ||
		/[_-](?:short|shorts|vertical|9x16)\.(?:mp4|webm|mov|m4v)$/i.test(lowerPath)
	) {
		return 'portrait'
	}

	return 'landscape'
}

function normalizeSafeVideoMime(raw: string | null | undefined): string | undefined {
	if (!raw) return undefined
	const normalized = raw.trim().toLowerCase().split(';')[0]?.trim()
	return normalized && SAFE_VIDEO_MIMES.has(normalized) ? normalized : undefined
}

function isBlossomLikeUrl(parsed: URL): boolean {
	const host = parsed.hostname.toLowerCase()
	if (host === 'blossom' || host.startsWith('blossom.') || host.includes('.blossom.')) {
		return true
	}
	const segments = parsed.pathname.split('/').filter(Boolean)
	const lastSegment = segments.at(-1)
	if (!lastSegment) return false
	const stem = lastSegment.includes('.')
		? lastSegment.slice(0, lastSegment.lastIndexOf('.'))
		: lastSegment
	return SHA256_HEX_SEGMENT.test(stem)
}

function parseDirectVideoUrl(
	parsed: URL,
	options?: ParseVideoEmbedOptions,
): DirectVideoEmbed | null {
	const host = parsed.hostname.toLowerCase()
	const lowerPath = parsed.pathname.toLowerCase()
	const segments = parsed.pathname.split('/').filter(Boolean)
	const isBlossom = isBlossomLikeUrl(parsed)

	for (const [ext, mime] of Object.entries(DIRECT_VIDEO_EXTENSION_MIME)) {
		if (lowerPath.endsWith(ext)) {
			const provider: DirectVideoEmbed['provider'] = isBlossom
				? 'blossom'
				: NOSTR_DIRECT_VIDEO_HOSTS.has(host) || host === 'cdn.satellite.earth'
					? 'nostr-media'
					: 'direct'
			return {
				kind: 'direct-video',
				provider,
				url: parsed.toString(),
				mime,
				aspect: inferDirectVideoAspect(parsed),
			}
		}
	}

	if (NOSTR_DIRECT_VIDEO_HOSTS.has(host) && segments.length > 0) {
		return {
			kind: 'direct-video',
			provider: 'nostr-media',
			url: parsed.toString(),
			aspect: inferDirectVideoAspect(parsed),
		}
	}

	if (isBlossom && segments.length > 0) {
		const explicitQueryMime =
			normalizeSafeVideoMime(parsed.searchParams.get('mime')) ??
			normalizeSafeVideoMime(parsed.searchParams.get('type')) ??
			normalizeSafeVideoMime(parsed.searchParams.get('m'))

		const hash = parsed.hash.replace(/^#/, '').trim()
		const hashMimeMatch = hash.match(/(?:^|&)mime=(video\/[a-z0-9.+-]+)/i)
		const explicitHashMime = normalizeSafeVideoMime(hashMimeMatch?.[1])
		const hasVideoHashMarker = /^video(?:$|&)/i.test(hash)
		const hasVideoPathPrefix =
			segments.length >= 2 &&
			(segments[0]?.toLowerCase() === 'video' || segments[0]?.toLowerCase() === 'videos')

		if (
			explicitQueryMime ||
			explicitHashMime ||
			hasVideoHashMarker ||
			hasVideoPathPrefix ||
			options?.assumeBlossomVideo
		) {
			const mime = explicitQueryMime ?? explicitHashMime
			return {
				kind: 'direct-video',
				provider: 'blossom',
				url: parsed.toString(),
				...(mime ? { mime } : {}),
				aspect: inferDirectVideoAspect(parsed),
			}
		}
	}

	return null
}

function decodeNip71Entity(entity: string): { kind: number; aspect: VideoAspect } | null {
	try {
		const decoded = nip19.decode(entity)
		const kind =
			decoded.type === 'nevent' || decoded.type === 'naddr' ? decoded.data.kind : undefined
		if (kind === undefined) return null
		if (NIP71_NORMAL_KINDS.has(kind)) return { kind, aspect: 'landscape' }
		if (NIP71_SHORT_KINDS.has(kind)) return { kind, aspect: 'portrait' }
		return null
	} catch {
		return null
	}
}

function parseDirectNip71Uri(trimmed: string): CompanionVideoCardEmbed | null {
	const match = trimmed.match(/^nostr:((?:nevent1|naddr1)[a-z0-9]+)$/i)
	const entity = match?.[1]
	if (!entity) return null

	const nip71 = decodeNip71Entity(entity)
	if (!nip71) return null

	return {
		kind: 'video-card',
		provider: 'nostr-nip71',
		providerLabel: nip71.aspect === 'portrait' ? 'Nostr · NIP-71 Short' : 'Nostr · NIP-71 Video',
		url: `https://njump.me/${entity}`,
		aspect: nip71.aspect,
		nostrUri: `nostr:${entity}`,
		nostrKind: nip71.kind,
	}
}

function parseNostrVideoWebUrl(parsed: URL): CompanionVideoCardEmbed | null {
	const segments = parsed.pathname.split('/').filter(Boolean)

	for (const segment of segments) {
		const cleaned = segment.startsWith('nostr:') ? segment.slice('nostr:'.length) : segment
		if (!/^(?:nevent1|naddr1)[a-z0-9]+$/i.test(cleaned)) continue
		const nip71 = decodeNip71Entity(cleaned)
		if (nip71) {
			return {
				kind: 'video-card',
				provider: 'nostr-nip71',
				providerLabel:
					nip71.aspect === 'portrait' ? 'Nostr · NIP-71 Short' : 'Nostr · NIP-71 Video',
				url: parsed.toString(),
				aspect: nip71.aspect,
				nostrUri: `nostr:${cleaned}`,
				nostrKind: nip71.kind,
			}
		}
	}

	const host = parsed.hostname.toLowerCase()
	if (NOSTR_VIDEO_PAGE_HOSTS.has(host) && segments.length >= 2) {
		const first = segments[0]?.toLowerCase()
		if ((host.includes('flare.pub') && (first === 'v' || first === 'video')) || first === 'v') {
			return {
				kind: 'video-card',
				provider: 'nostr-nip71',
				providerLabel: host.includes('flare.pub') ? 'Nostr Video · Flare' : 'Nostr Video',
				url: parsed.toString(),
				aspect: 'landscape',
			}
		}
	}

	return null
}

function parseXVideoUrl(parsed: URL): CompanionVideoCardEmbed | null {
	const host = parsed.hostname.toLowerCase()
	if (!X_HOSTS.has(host)) return null

	const segments = parsed.pathname.split('/').filter(Boolean)

	// https://x.com/<handle>/status/<id> or /<handle>/status/<id>/video/1
	if (
		segments.length >= 3 &&
		segments[0] &&
		!X_RESERVED_SEGMENTS.has(segments[0].toLowerCase()) &&
		/^[a-zA-Z0-9_]{1,15}$/.test(segments[0]) &&
		segments[1]?.toLowerCase() === 'status' &&
		segments[2] &&
		/^\d+$/.test(segments[2]) &&
		(segments.length === 3 ||
			(segments.length === 5 &&
				segments[3]?.toLowerCase() === 'video' &&
				/^\d+$/.test(segments[4] ?? '')))
	) {
		return {
			kind: 'video-card',
			provider: 'x',
			providerLabel: 'X',
			url: parsed.toString(),
			aspect: 'landscape',
			handle: `@${segments[0]}`,
		}
	}

	// https://x.com/i/status/<id> or /i/web/status/<id> or /i/broadcasts/<id>
	if (segments[0]?.toLowerCase() === 'i') {
		const isStatus =
			(segments.length === 3 && segments[1] === 'status' && /^\d+$/.test(segments[2] ?? '')) ||
			(segments.length === 4 &&
				segments[1] === 'web' &&
				segments[2] === 'status' &&
				/^\d+$/.test(segments[3] ?? ''))
		const isBroadcast =
			segments.length === 3 &&
			segments[1] === 'broadcasts' &&
			/^[a-zA-Z0-9_-]+$/.test(segments[2] ?? '')
		if (isStatus || isBroadcast) {
			return {
				kind: 'video-card',
				provider: 'x',
				providerLabel: 'X',
				url: parsed.toString(),
				aspect: 'landscape',
			}
		}
	}

	return null
}

function parseTikTokVideoUrl(parsed: URL): CompanionVideoCardEmbed | null {
	const host = parsed.hostname.toLowerCase()
	const segments = parsed.pathname.split('/').filter(Boolean)

	if (TIKTOK_SHORT_HOSTS.has(host)) {
		if (segments.length === 1 && /^[a-zA-Z0-9_-]+$/.test(segments[0] ?? '')) {
			return {
				kind: 'video-card',
				provider: 'tiktok',
				providerLabel: 'TikTok',
				url: parsed.toString(),
				aspect: 'portrait',
			}
		}
		return null
	}

	if (!TIKTOK_MAIN_HOSTS.has(host)) return null

	// https://www.tiktok.com/@handle/video/<id>
	if (
		segments.length >= 3 &&
		segments[0]?.startsWith('@') &&
		segments[0].length > 1 &&
		segments[1]?.toLowerCase() === 'video' &&
		/^\d+$/.test(segments[2] ?? '')
	) {
		return {
			kind: 'video-card',
			provider: 'tiktok',
			providerLabel: 'TikTok',
			url: parsed.toString(),
			aspect: 'portrait',
			handle: segments[0],
		}
	}

	// https://www.tiktok.com/t/<shortcode>
	if (
		segments.length === 2 &&
		segments[0]?.toLowerCase() === 't' &&
		/^[a-zA-Z0-9_-]+$/.test(segments[1] ?? '')
	) {
		return {
			kind: 'video-card',
			provider: 'tiktok',
			providerLabel: 'TikTok',
			url: parsed.toString(),
			aspect: 'portrait',
		}
	}

	return null
}

/**
 * Pure URL classifier for Markdown companion video embeds.
 *
 * Recognizes:
 * - YouTube watch / short / Shorts (9:16 portrait) / embed / live URLs
 * - Direct video files (`.mp4`, `.webm`, `.mov`, `.m4v`), Nostr video hosts, and explicit Blossom video URLs
 * - NIP-71 / Nostr video links and X / TikTok companion video links (privacy-safe card, zero 3rd-party scripts)
 *
 * Strictly rejects non-http(s) URLs (`javascript:`, `data:`, `file:`, `ftp:`, etc.)
 * except canonical NIP-71 `nostr:nevent1...` / `nostr:naddr1...` references whose decoded
 * kind is 21, 22, 34235, or 34236 (which resolve to a safe `https://njump.me/...` link).
 */
export function parseVideoEmbed(url: string, options?: ParseVideoEmbedOptions): VideoEmbed | null {
	if (typeof url !== 'string') return null
	const trimmed = url.trim()
	if (!trimmed || hasControlOrWhitespace(trimmed)) return null

	if (/^nostr:/i.test(trimmed)) {
		return parseDirectNip71Uri(trimmed)
	}

	const parsed = parseSafeHttpUrl(trimmed)
	if (!parsed) return null

	return (
		parseYouTubeUrl(parsed) ??
		parseDirectVideoUrl(parsed, options) ??
		parseNostrVideoWebUrl(parsed) ??
		parseXVideoUrl(parsed) ??
		parseTikTokVideoUrl(parsed)
	)
}
