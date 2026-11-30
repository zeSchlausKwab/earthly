import { nip19 } from 'nostr-tools'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
} from '../nostr/kinds'
import { escapeHtml, sanitizeSafeUrl } from './escape'

export interface MarkdownRenderOptions {
	/** Optional lookup from canonical `kind:pubkey:dTag` or `naddr` to human title. */
	resolveTitle?: (addressOrNaddr: string) => string | undefined
	/** Soft limit on emitted HTML characters so huge stories stay fast to crawl. */
	maxChars?: number
}

function naddrToPathAndLabel(
	naddr: string,
	resolveTitle?: (addressOrNaddr: string) => string | undefined,
): { href: string; label: string } | null {
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr') return null
		const { kind, pubkey, identifier } = decoded.data
		const address = `${kind}:${pubkey}:${identifier}`
		const bare = nip19.naddrEncode({ kind, pubkey, identifier })
		const knownTitle = resolveTitle?.(address) ?? resolveTitle?.(bare) ?? resolveTitle?.(naddr)

		if (kind === GEO_EVENT_KIND) {
			return { href: `/map/${bare}`, label: knownTitle || 'Explore linked map' }
		}
		if (kind === ARTICLE_KIND) {
			return { href: `/read/${bare}`, label: knownTitle || 'Read linked story' }
		}
		if (kind === MAP_CONTEXT_KIND) {
			return { href: `/atlas/${bare}`, label: knownTitle || 'Explore linked atlas' }
		}
		if (kind === TEMPORAL_SIGHTING_KIND) {
			return { href: `/sighting/${bare}`, label: knownTitle || 'View sighting' }
		}
		if (kind === LIVE_BEACON_KIND) {
			return { href: `/live/${bare}`, label: knownTitle || 'View live location' }
		}
		return null
	} catch {
		return null
	}
}

function renderInline(raw: string, resolveTitle?: (id: string) => string | undefined): string {
	// Tokenize inline code first so code spans aren't transformed by link/emphasis rules.
	const codeTokens: string[] = []
	let text = raw.replace(/`([^`\n]+)`/g, (_match, code: string) => {
		const index = codeTokens.length
		codeTokens.push(`<code>${escapeHtml(code)}</code>`)
		return `@@EARTHLY_CODE_${index}@@`
	})

	// Escape all raw HTML before turning safe markdown constructs into tags.
	text = escapeHtml(text)

	// Images: ![alt](url)
	text = text.replace(
		/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
		(_match, alt: string, rawUrl: string) => {
			const safe = sanitizeSafeUrl(rawUrl.replaceAll('&amp;', '&'))
			if (!safe) return ''
			return `<img src="${escapeHtml(safe)}" alt="${alt || 'Story illustration'}" loading="lazy">`
		},
	)

	// Links: [label](url)
	text = text.replace(
		/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
		(_match, label: string, rawUrl: string) => {
			const unescaped = rawUrl.replaceAll('&amp;', '&')
			if (unescaped.startsWith('nostr:naddr1')) {
				const resolved = naddrToPathAndLabel(unescaped.slice('nostr:'.length), resolveTitle)
				if (resolved) {
					return `<a href="${escapeHtml(resolved.href)}">${label}</a>`
				}
			}
			const safe = sanitizeSafeUrl(unescaped)
			if (!safe) return label
			const external = safe.startsWith('http://') || safe.startsWith('https://')
			return `<a href="${escapeHtml(safe)}"${external ? ' rel="noopener noreferrer ugc"' : ''}>${label}</a>`
		},
	)

	// Bare nostr:naddr1... references
	text = text.replace(/\bnostr:(naddr1[0-9a-z]+)\b/gi, (_match, naddr: string) => {
		const resolved = naddrToPathAndLabel(naddr, resolveTitle)
		if (!resolved) return escapeHtml(`nostr:${naddr}`)
		return `<a href="${escapeHtml(resolved.href)}">${escapeHtml(resolved.label)}</a>`
	})

	// Strong & emphasis
	text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
	text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s.,;:!?)]|$)/g, '$1<em>$2</em>')

	// Restore inline code tokens
	return text.replace(/@@EARTHLY_CODE_(\d+)@@/g, (_match, index: string) => {
		return codeTokens[Number(index)] ?? ''
	})
}

/**
 * Render untrusted Nostr Story Markdown into clean, XSS-safe semantic HTML for
 * initial pre-JS crawlability. Headings start at `<h2>` so the Story's own title
 * remains the sole `<h1>` on the page.
 */
export function renderSafeMarkdownToHtml(
	markdown: string,
	options: MarkdownRenderOptions = {},
): string {
	const maxChars = options.maxChars ?? 60_000
	const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
	const blocks: string[] = []
	let paragraph: string[] = []
	let listItems: string[] = []
	let listTag: 'ul' | 'ol' | null = null
	let quoteLines: string[] = []
	let inCodeFence = false
	let codeLines: string[] = []
	let totalChars = 0

	const pushBlock = (html: string) => {
		if (!html || totalChars >= maxChars) return
		blocks.push(html)
		totalChars += html.length
	}

	const flushParagraph = () => {
		if (paragraph.length === 0) return
		const joined = paragraph.join(' ').trim()
		paragraph = []
		if (joined) {
			pushBlock(`<p>${renderInline(joined, options.resolveTitle)}</p>`)
		}
	}

	const flushList = () => {
		if (!listTag || listItems.length === 0) return
		const items = listItems
			.map((item) => `<li>${renderInline(item, options.resolveTitle)}</li>`)
			.join('')
		pushBlock(`<${listTag}>${items}</${listTag}>`)
		listItems = []
		listTag = null
	}

	const flushQuote = () => {
		if (quoteLines.length === 0) return
		const text = quoteLines.join(' ').trim()
		quoteLines = []
		if (text) {
			pushBlock(`<blockquote><p>${renderInline(text, options.resolveTitle)}</p></blockquote>`)
		}
	}

	for (const line of lines) {
		if (totalChars >= maxChars) break

		if (line.trim().startsWith('```')) {
			flushParagraph()
			flushList()
			flushQuote()
			if (inCodeFence) {
				pushBlock(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
				codeLines = []
				inCodeFence = false
			} else {
				inCodeFence = true
			}
			continue
		}

		if (inCodeFence) {
			codeLines.push(line)
			continue
		}

		const trimmed = line.trim()
		if (trimmed.length === 0) {
			flushParagraph()
			flushList()
			flushQuote()
			continue
		}

		// Skip Earthly map-view presentation directives if serialized as standalone markers
		if (/^:::(?:view|map|camera|layer)\b/i.test(trimmed) || trimmed === ':::') {
			flushParagraph()
			flushList()
			flushQuote()
			continue
		}

		const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/)
		if (headingMatch?.[1] && headingMatch[2]) {
			flushParagraph()
			flushList()
			flushQuote()
			// Shift # -> h2, ## -> h2, ### -> h3, ####+ -> h4 so document keeps single <h1>
			const level = Math.min(4, Math.max(2, headingMatch[1].length))
			pushBlock(
				`<h${level}>${renderInline(headingMatch[2].trim(), options.resolveTitle)}</h${level}>`,
			)
			continue
		}

		if (/^[-*_]{3,}$/.test(trimmed)) {
			flushParagraph()
			flushList()
			flushQuote()
			pushBlock('<hr>')
			continue
		}

		const quoteMatch = trimmed.match(/^>\s?(.*)$/)
		if (quoteMatch) {
			flushParagraph()
			flushList()
			quoteLines.push(quoteMatch[1] ?? '')
			continue
		}
		flushQuote()

		const ulMatch = trimmed.match(/^[-*+]\s+(.+)$/)
		if (ulMatch?.[1]) {
			flushParagraph()
			if (listTag && listTag !== 'ul') flushList()
			listTag = 'ul'
			listItems.push(ulMatch[1])
			continue
		}

		const olMatch = trimmed.match(/^\d+\.\s+(.+)$/)
		if (olMatch?.[1]) {
			flushParagraph()
			if (listTag && listTag !== 'ol') flushList()
			listTag = 'ol'
			listItems.push(olMatch[1])
			continue
		}

		flushList()
		paragraph.push(trimmed)
	}

	if (inCodeFence && codeLines.length > 0) {
		pushBlock(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
	}
	flushParagraph()
	flushList()
	flushQuote()

	return blocks.join('\n')
}
