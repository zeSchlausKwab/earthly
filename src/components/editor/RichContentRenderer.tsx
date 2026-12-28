import { Clock, ExternalLink, Eye, EyeOff, LocateFixed, MapPin, Maximize2, X } from 'lucide-react'
import { nip19 } from 'nostr-tools'
import { useMemo, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { geoReferenceLabel, parseGeoReference, stringifyGeoReference } from '@/lib/geo/reference'
import { parseMarkdownTableAt, type MarkdownTableAlignment } from '@/lib/markdown/table'
import { parseVideoEmbed, type VideoEmbed } from '@/lib/markdown/videoEmbeds'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { decodeNostrFeatureId, stringifyNostrAddressReference } from '@/lib/nostr/references'
import { parseStoryViewBlock, type StoryViewBlockV1 } from '@/lib/map-presentation'
import { hasEarthlyNavigator, navigateEarthly } from '@/router/navigation'
import { CompanionVideoEmbed } from '../markdown/CompanionVideoEmbed'
import type { GeoFeatureItem } from './GeoRichTextEditor'
import { Button } from '../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip'

export interface TimeMapMentionTarget {
	address: string
	at?: string
	step?: string
	href: string
}

export interface RichContentRendererProps {
	content: string
	availableFeatures?: GeoFeatureItem[]
	onMentionVisibilityToggle?: (
		address: string,
		featureId: string | undefined,
		visible: boolean,
	) => void
	onMentionZoomTo?: (address: string, featureId: string | undefined) => void
	isMentionVisible?: (address: string, featureId: string | undefined) => boolean
	/** Optional handler when a reader activates an inline Time Map (`kind 37528`) chip. */
	onTimeMapNavigate?: (target: TimeMapMentionTarget) => void
	className?: string
	emptyState?: string | null
	/** Apply a driving cue/both view to the shared main canvas. */
	onStoryViewActivate?: (view: StoryViewBlockV1, index: number) => void
	/** Render the live in-flow map for figure/both views using the caller's map runtime. */
	renderStoryViewFigure?: (view: StoryViewBlockV1, index: number) => ReactNode
	activeStoryViewId?: string | null
}

interface InlineTokenBase {
	value: string
	/** Nested inline tokens (strong/emphasis wrap other inline content, incl. mentions) */
	children?: InlineToken[]
}

interface BaseInlineToken extends InlineTokenBase {
	type: 'text' | 'strong' | 'emphasis' | 'code'
}

interface MentionInlineToken extends InlineTokenBase {
	type: 'mention'
	address: string
	featureId?: string
	/** Decoded replaceable-event kind when `address` is a valid `naddr1…` (e.g. `37528`). */
	entityKind?: number
	/** Parsed `#at=<ts>` temporal selector for kind-37528 Time Map links. */
	timeMapAt?: string
	/** Parsed `#step=<id>` step selector for kind-37528 Time Map links. */
	timeMapStep?: string
	displayName?: string
}

interface LinkInlineToken extends InlineTokenBase {
	type: 'link'
	url: string
}

type InlineToken = BaseInlineToken | MentionInlineToken | LinkInlineToken

interface ParagraphBlock {
	type: 'paragraph'
	tokens: InlineToken[]
}

interface HeadingBlock {
	type: 'heading'
	level: number
	tokens: InlineToken[]
}

interface QuoteBlock {
	type: 'quote'
	tokens: InlineToken[]
}

interface ListBlock {
	type: 'list'
	ordered: boolean
	items: InlineToken[][]
}

interface CodeBlock {
	type: 'codeblock'
	code: string
}

interface StoryViewContentBlock {
	type: 'story-view'
	view: StoryViewBlockV1
	viewIndex: number
}

interface ImageMediaBlock {
	type: 'image'
	url: string
	label?: string
	/** Authored image description, independent of a visible media label. */
	alt?: string
}

interface VideoEmbedBlock {
	type: 'video-embed'
	embed: VideoEmbed
	title?: string
	label?: string
}

interface ImagePreview {
	url: string
	alt: string
}

interface TableBlock {
	type: 'table'
	header: InlineToken[][]
	alignments: MarkdownTableAlignment[]
	rows: InlineToken[][][]
}

interface ThematicBreakBlock {
	type: 'thematic-break'
}

type ContentBlock =
	| ParagraphBlock
	| HeadingBlock
	| QuoteBlock
	| ListBlock
	| CodeBlock
	| StoryViewContentBlock
	| ImageMediaBlock
	| VideoEmbedBlock
	| TableBlock
	| ThematicBreakBlock

const EDTF_AT_PATTERN =
	/^(-?\d{4,6})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?Z)?)?)?$/
const IMAGE_EXTENSIONS = /\.(jpg|jpeg|png|gif|webp|svg|avif)(\?.*)?$/i
const MEDIA_LINE_PATTERN = /^(https?:\/\/[^\s<>"{}|\\^`[\]]+)$/i
const STANDALONE_NOSTR_LINE_PATTERN = /^nostr:(?:nevent1|naddr1)[a-z0-9]+$/i
const LABELED_MEDIA_PATTERN = /^(image|video|media)\s*:\s*(https?:\/\/[^\s<>"{}|\\^`[\]]+)\s*$/i
const MEDIA_LABEL_ONLY_PATTERN = /^(image|video|media)\s*:\s*$/i
const MARKDOWN_IMAGE_PATTERN = /^!\[([^\]]*)\]\((https?:\/\/[^\s<>"{}|\\^`()[\]]+)\)\s*$/i
const STANDALONE_MARKDOWN_LINK_PATTERN = /^\[([^\]]+)\]\(([^)\s]+)\)$/
const THEMATIC_BREAK_PATTERN = /^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const NADDR_FRAGMENT_PATTERN =
	'(?:at=-?\\d{4,6}(?:-\\d{2}(?:-\\d{2}(?:T\\d{2}(?::|%3A)\\d{2}(?:(?::|%3A)\\d{2})?Z)?)?)?|step=[a-zA-Z0-9_%~-]+|[a-zA-Z0-9_%~-]+)'
const ATOMIC_INLINE_TOKEN_PATTERN = new RegExp(
	`(?<localLink>\\[(?<localLabel>[^\\]]+)\\]\\((?<localLinkAddress>earthly-draft:[a-zA-Z0-9_%~-]+)(?:#(?<localLinkFeatureId>[a-zA-Z0-9_%~-]+))?\\))|(?<localMention>(?<localAddress>earthly-draft:[a-zA-Z0-9_%~-]+)(?:#(?<localFeatureId>[a-zA-Z0-9_%~-]+))?)|(?<mentionLink>\\[(?<mentionLinkLabel>[^\\]]+)\\]\\(nostr:(?<mentionLinkAddress>naddr1[a-z0-9]+)(?:#(?<mentionLinkFeatureId>${NADDR_FRAGMENT_PATTERN}))?\\))|(?<spatial>geo:[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+),[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)|https?:\\/\\/(?:www\\.)?openstreetmap\\.org\\/(?:node|way|relation)\\/\\d+\\/?)|(?<link>\\[(?<linkLabel>[^\\]]+)\\]\\((?<linkUrl>https?:\\/\\/[^\\s)]+)\\))|(?<mention>nostr:(?<mentionAddress>naddr1[a-z0-9]+)(?:#(?<mentionFeatureId>${NADDR_FRAGMENT_PATTERN}))?)|(?<url>https?:\\/\\/[^\\s<>"{}|\\\\^\`[\\]]+)|(?<code>\`[^\`]+\`)`,
	'gi',
)

type InlineNode =
	| { kind: 'token'; token: InlineToken }
	| {
			kind: 'delim'
			char: '*' | '_'
			length: number
			origLength: number
			canOpen: boolean
			canClose: boolean
	  }

const WHITESPACE_CHAR = /\s/u
const PUNCTUATION_CHAR = /[\p{P}\p{S}]/u

function isWhitespaceChar(char: string | undefined): boolean {
	return char === undefined || WHITESPACE_CHAR.test(char)
}

function isPunctuationChar(char: string | undefined): boolean {
	return char !== undefined && PUNCTUATION_CHAR.test(char)
}

function classifyDelimiterRun(
	char: '*' | '_',
	before: string | undefined,
	after: string | undefined,
): { canOpen: boolean; canClose: boolean } {
	const beforeWs = isWhitespaceChar(before)
	const afterWs = isWhitespaceChar(after)
	const beforePunct = isPunctuationChar(before)
	const afterPunct = isPunctuationChar(after)

	const leftFlanking = !afterWs && (!afterPunct || beforeWs || beforePunct)
	const rightFlanking = !beforeWs && (!beforePunct || afterWs || afterPunct)

	if (char === '_') {
		return {
			canOpen: leftFlanking && (!rightFlanking || beforePunct),
			canClose: rightFlanking && (!leftFlanking || afterPunct),
		}
	}

	return {
		canOpen: leftFlanking,
		canClose: rightFlanking,
	}
}

function pushTextWithDelimiters(
	nodes: InlineNode[],
	fullText: string,
	segmentStart: number,
	segmentEnd: number,
): void {
	let textBuffer = ''
	const flushText = () => {
		if (!textBuffer) return
		nodes.push({ kind: 'token', token: { type: 'text', value: textBuffer } })
		textBuffer = ''
	}

	let index = segmentStart
	while (index < segmentEnd) {
		const ch = fullText[index]
		if (ch === '\\' && index + 1 < segmentEnd) {
			const next = fullText[index + 1]
			if (next === '*' || next === '_') {
				textBuffer += next
				index += 2
				continue
			}
		}
		if (ch === '*' || ch === '_') {
			let runEnd = index + 1
			while (runEnd < segmentEnd && fullText[runEnd] === ch) {
				runEnd += 1
			}
			const before = index > 0 ? fullText[index - 1] : undefined
			const after = runEnd < fullText.length ? fullText[runEnd] : undefined
			const { canOpen, canClose } = classifyDelimiterRun(ch, before, after)
			if (canOpen || canClose) {
				flushText()
				const length = runEnd - index
				nodes.push({
					kind: 'delim',
					char: ch,
					length,
					origLength: length,
					canOpen,
					canClose,
				})
			} else {
				textBuffer += fullText.slice(index, runEnd)
			}
			index = runEnd
			continue
		}
		textBuffer += ch
		index += 1
	}

	flushText()
}

function toPlainToken(node: InlineNode): InlineToken {
	if (node.kind === 'token') return node.token
	return { type: 'text', value: node.char.repeat(node.length) }
}

function mergeAdjacentTextTokens(tokens: InlineToken[]): InlineToken[] {
	const merged: InlineToken[] = []
	for (const token of tokens) {
		const prev = merged.at(-1)
		if (token.type === 'text' && prev?.type === 'text') {
			prev.value += token.value
		} else {
			merged.push(token)
		}
	}
	return merged
}

function resolveEmphasisNodes(nodes: InlineNode[]): InlineToken[] {
	const working = [...nodes]
	let closerIndex = 0

	while (closerIndex < working.length) {
		const closer = working[closerIndex]
		if (closer?.kind !== 'delim' || !closer.canClose || closer.length === 0) {
			closerIndex += 1
			continue
		}

		let openerIndex = -1
		for (let candidateIndex = closerIndex - 1; candidateIndex >= 0; candidateIndex -= 1) {
			const candidate = working[candidateIndex]
			if (
				candidate?.kind !== 'delim' ||
				!candidate.canOpen ||
				candidate.length === 0 ||
				candidate.char !== closer.char
			) {
				continue
			}
			// CommonMark rules 9 & 10: when either run can both open and close,
			// the sum of original lengths cannot be a multiple of 3 unless both are.
			if (
				(candidate.canClose || closer.canOpen) &&
				(candidate.origLength + closer.origLength) % 3 === 0 &&
				(candidate.origLength % 3 !== 0 || closer.origLength % 3 !== 0)
			) {
				continue
			}
			openerIndex = candidateIndex
			break
		}

		if (openerIndex === -1) {
			if (!closer.canOpen) {
				working[closerIndex] = { kind: 'token', token: toPlainToken(closer) }
			}
			closerIndex += 1
			continue
		}

		const opener = working[openerIndex]
		if (opener?.kind !== 'delim') {
			closerIndex += 1
			continue
		}

		const useDelims = opener.length >= 2 && closer.length >= 2 ? 2 : 1
		opener.length -= useDelims
		closer.length -= useDelims

		const innerNodes = working.slice(openerIndex + 1, closerIndex)
		const children = mergeAdjacentTextTokens(innerNodes.map(toPlainToken))
		const wrappedToken: InlineToken = {
			type: useDelims === 2 ? 'strong' : 'emphasis',
			value: children.map((child) => child.value).join(''),
			children,
		}

		const replacement: InlineNode[] = []
		if (opener.length > 0) replacement.push(opener)
		replacement.push({ kind: 'token', token: wrappedToken })
		if (closer.length > 0) replacement.push(closer)

		working.splice(openerIndex, closerIndex - openerIndex + 1, ...replacement)
		closerIndex =
			closer.length > 0 ? openerIndex + replacement.length - 1 : openerIndex + replacement.length
	}

	return mergeAdjacentTextTokens(working.map(toPlainToken))
}

function isValidEdtfAtTimestamp(value: string): boolean {
	const match = value.match(EDTF_AT_PATTERN)
	if (!match) return false
	const year = Number.parseInt(match[1] ?? '', 10)
	const month = match[2] ? Number.parseInt(match[2], 10) : undefined
	const day = match[3] ? Number.parseInt(match[3], 10) : undefined
	if (!Number.isFinite(year)) return false
	if (month !== undefined && day !== undefined) {
		const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
		const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
			month - 1
		]
		if (!daysInMonth || day > daysInMonth) return false
	}
	return true
}

function normalizeEdtfAtTimestamp(value: string): string | null {
	const normalized = value.replace(/t/i, 'T').replace(/z$/i, 'Z')
	return isValidEdtfAtTimestamp(normalized) ? normalized : null
}

function decodeNaddrKind(address: string): number | null {
	if (!address.startsWith('naddr1')) return null
	try {
		const decoded = nip19.decode(address)
		return decoded.type === 'naddr' ? decoded.data.kind : null
	} catch {
		return null
	}
}

function buildTimeMapHref(address: string, at?: string, step?: string): string {
	const params = new URLSearchParams()
	if (at) params.set('at', at)
	else if (step) params.set('step', step)
	const query = params.toString()
	return `/timemap/${address}${query ? `?${query}` : ''}`
}

function resolveMentionLabel(
	address: string,
	featureId: string | undefined,
	availableFeatures: GeoFeatureItem[],
): string {
	if (featureId) {
		const exactMatch = availableFeatures.find(
			(feature) => feature.address === address && feature.featureId === featureId,
		)
		return exactMatch?.name ?? `Feature ${featureId}`
	}

	const match = availableFeatures.find((feature) => feature.address === address)
	return match?.name ?? 'Reference'
}

function buildNaddrMentionToken(options: {
	rawValue: string
	address: string
	rawFragment?: string
	authoredLabel?: string
	availableFeatures: GeoFeatureItem[]
}): MentionInlineToken {
	const { rawValue, address, rawFragment, authoredLabel, availableFeatures } = options
	const entityKind = decodeNaddrKind(address) ?? undefined
	const isTimeMap = entityKind === TIME_MAP_KIND

	let featureId: string | undefined
	let timeMapAt: string | undefined
	let timeMapStep: string | undefined

	if (rawFragment) {
		if (isTimeMap && /^at=/i.test(rawFragment)) {
			const decodedAt = decodeNostrFeatureId(rawFragment.slice(3))
			const validAt = decodedAt ? normalizeEdtfAtTimestamp(decodedAt) : null
			if (validAt) timeMapAt = validAt
		} else if (isTimeMap && /^step=/i.test(rawFragment)) {
			const decodedStep = decodeNostrFeatureId(rawFragment.slice(5))
			if (decodedStep) timeMapStep = decodedStep
		} else if (!isTimeMap) {
			featureId = decodeNostrFeatureId(rawFragment) ?? undefined
		}
	}

	const trimmedLabel = authoredLabel?.trim()
	let displayName: string
	if (trimmedLabel && !/^nostr:naddr1/i.test(trimmedLabel)) {
		displayName = trimmedLabel
	} else if (isTimeMap) {
		const match = availableFeatures.find((feature) => feature.address === address)
		displayName = match?.name ?? 'Time Map'
	} else {
		displayName = resolveMentionLabel(address, featureId, availableFeatures)
	}

	return {
		type: 'mention',
		value: rawValue,
		address,
		...(featureId ? { featureId } : {}),
		...(entityKind !== undefined ? { entityKind } : {}),
		...(timeMapAt ? { timeMapAt } : {}),
		...(timeMapStep ? { timeMapStep } : {}),
		displayName,
	}
}

export function parseInlineTokens(
	text: string,
	availableFeatures: GeoFeatureItem[],
): InlineToken[] {
	if (!text) return []

	const nodes: InlineNode[] = []
	let cursor = 0
	const matches = Array.from(text.matchAll(ATOMIC_INLINE_TOKEN_PATTERN))

	for (const match of matches) {
		const matchedValue = match[0]
		if (!matchedValue) continue
		const groups = match.groups ?? {}

		if (match.index > cursor) {
			pushTextWithDelimiters(nodes, text, cursor, match.index)
		}

		let consumedLength = matchedValue.length

		if (groups.localLink || groups.localMention) {
			const address = groups.localLinkAddress ?? groups.localAddress!
			const rawFeatureId = groups.localLinkFeatureId ?? groups.localFeatureId
			const featureId = rawFeatureId ? (decodeNostrFeatureId(rawFeatureId) ?? undefined) : undefined
			const workspaceId = decodeNostrFeatureId(address.slice('earthly-draft:'.length))
			if (
				!workspaceId ||
				(rawFeatureId && !featureId) ||
				(match.index > 0 && text[match.index - 1] === '\\')
			) {
				nodes.push({ kind: 'token', token: { type: 'text', value: matchedValue } })
			} else {
				const label = resolveMentionLabel(address, featureId, availableFeatures)
				nodes.push({
					kind: 'token',
					token: {
						type: 'mention',
						value: matchedValue,
						address,
						featureId,
						displayName: groups.localLabel ?? (label === 'Reference' ? 'Local Map draft' : label),
					},
				})
			}
		} else if (groups.mentionLink && groups.mentionLinkAddress) {
			// Markdown link targeting a nostr reference: [Anchorage lanes](nostr:naddr1…#feat)
			// or Time Map reference: [Cuba Day 14](nostr:naddr1…#at=2026-12-27)
			nodes.push({
				kind: 'token',
				token: buildNaddrMentionToken({
					rawValue: matchedValue,
					address: groups.mentionLinkAddress,
					rawFragment: groups.mentionLinkFeatureId,
					authoredLabel: groups.mentionLinkLabel,
					availableFeatures,
				}),
			})
		} else if (groups.spatial) {
			const reference = parseGeoReference(groups.spatial)
			if (reference) {
				nodes.push({
					kind: 'token',
					token: {
						type: 'mention',
						value: matchedValue,
						address: stringifyGeoReference(reference),
						displayName: geoReferenceLabel(reference),
					},
				})
			}
		} else if (groups.link && groups.linkUrl) {
			nodes.push({
				kind: 'token',
				token: {
					type: 'link',
					value: groups.linkLabel ?? groups.link,
					url: groups.linkUrl,
				},
			})
		} else if (groups.mention && groups.mentionAddress) {
			nodes.push({
				kind: 'token',
				token: buildNaddrMentionToken({
					rawValue: matchedValue,
					address: groups.mentionAddress,
					rawFragment: groups.mentionFeatureId,
					availableFeatures,
				}),
			})
		} else if (groups.url) {
			// Leave trailing sentence punctuation and emphasis delimiters in the stream so
			// wrapped bare URLs like **https://example.com/x**. close cleanly.
			const cleanUrl = groups.url.replace(/[.,;:!?)*_]+$/, '')
			consumedLength = cleanUrl.length
			nodes.push({
				kind: 'token',
				token: {
					type: 'link',
					value: cleanUrl,
					url: cleanUrl,
				},
			})
		} else if (groups.code) {
			const codeValue = groups.code.slice(1, -1)
			// AI-composed prose habitually wraps references in backticks
			// (`nostr:naddr1…`). A code span that is EXACTLY one reference renders
			// as the mention pill; mixed-content code spans stay code.
			const trimmedCode = codeValue.trim()
			const parsedCodeReference = parseGeoReference(
				trimmedCode.startsWith('naddr1') ? `nostr:${trimmedCode}` : trimmedCode,
			)
			if (parsedCodeReference) {
				if (parsedCodeReference.kind === 'nostr') {
					const hashIndex = trimmedCode.indexOf('#')
					const rawFragment = hashIndex >= 0 ? trimmedCode.slice(hashIndex + 1) : undefined
					nodes.push({
						kind: 'token',
						token: buildNaddrMentionToken({
							rawValue: matchedValue,
							address: parsedCodeReference.address,
							rawFragment,
							availableFeatures,
						}),
					})
				} else {
					nodes.push({
						kind: 'token',
						token: {
							type: 'mention',
							value: matchedValue,
							address: stringifyGeoReference(parsedCodeReference),
							displayName: geoReferenceLabel(parsedCodeReference),
						},
					})
				}
			} else {
				nodes.push({
					kind: 'token',
					token: {
						type: 'code',
						value: codeValue,
					},
				})
			}
		}

		cursor = match.index + consumedLength
	}

	if (cursor < text.length) {
		pushTextWithDelimiters(nodes, text, cursor, text.length)
	}

	return resolveEmphasisNodes(nodes)
}

function pushParagraph(
	lines: string[],
	blocks: ContentBlock[],
	availableFeatures: GeoFeatureItem[],
) {
	if (lines.length === 0) return

	// Promote a standalone Markdown link paragraph (e.g. `[Briefing](https://youtube.com/shorts/...)`
	// or `Video:\n[Briefing](https://blossom.earthly.city/<sha256>)`) to a CompanionVideoEmbed.
	if (lines.length === 1 || (lines.length === 2 && MEDIA_LABEL_ONLY_PATTERN.test(lines[0] ?? ''))) {
		const mediaLabel =
			lines.length === 2 ? lines[0]?.trim().match(MEDIA_LABEL_ONLY_PATTERN)?.[1] : undefined
		const linkCandidate = (lines.at(-1) ?? '').trim()
		const linkMatch = linkCandidate.match(STANDALONE_MARKDOWN_LINK_PATTERN)
		if (linkMatch?.[1] && linkMatch[2]) {
			const videoEmbed = parseVideoEmbed(linkMatch[2], {
				assumeBlossomVideo: mediaLabel?.toLowerCase() === 'video',
			})
			if (videoEmbed) {
				const caption = linkMatch[1].trim()
				blocks.push({
					type: 'video-embed',
					embed: videoEmbed,
					title: caption && caption !== linkMatch[2] ? caption : undefined,
					label: mediaLabel,
				})
				lines.length = 0
				return
			}
		}
	}

	blocks.push({
		type: 'paragraph',
		tokens: parseInlineTokens(lines.join(' '), availableFeatures),
	})
	lines.length = 0
}

function peekTrailingMediaLabel(lines: string[]): string | undefined {
	const lastLine = lines.at(-1)?.trim()
	if (!lastLine) return undefined
	const match = lastLine.match(MEDIA_LABEL_ONLY_PATTERN)
	return match?.[1]
}

function takeTrailingMediaLabel(lines: string[]): string | undefined {
	const label = peekTrailingMediaLabel(lines)
	if (!label) return undefined
	lines.pop()
	return label
}

function parseContent(text: string, availableFeatures: GeoFeatureItem[]): ContentBlock[] {
	const trimmed = text.trim()
	if (!trimmed) return []

	const lines = text.split('\n')
	const blocks: ContentBlock[] = []
	const paragraphLines: string[] = []
	let activeList: ListBlock | null = null
	let inCodeBlock = false
	let codeFence: { marker: '`' | '~'; length: number; language: string } | null = null
	const codeLines: string[] = []
	let storyViewIndex = 0

	const flushList = () => {
		if (activeList) {
			blocks.push(activeList)
			activeList = null
		}
	}

	const flushCodeBlock = (closed: boolean) => {
		if (!inCodeBlock) return
		let parsedAsView = false
		if (closed && codeFence?.language === 'earthly-view') {
			try {
				const parsed = parseStoryViewBlock(JSON.parse(codeLines.join('\n').trim()))
				if (parsed.status === 'valid') {
					blocks.push({ type: 'story-view', view: parsed.value, viewIndex: storyViewIndex })
					storyViewIndex += 1
					parsedAsView = true
				}
			} catch {
				// Malformed/future view blocks remain visible as inert code, never as map commands.
			}
		}
		if (!parsedAsView) {
			blocks.push({
				type: 'codeblock',
				code: codeLines.join('\n'),
			})
		}
		inCodeBlock = false
		codeFence = null
		codeLines.length = 0
	}

	for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
		const rawLine = lines[lineIndex] ?? ''
		const line = rawLine.trimEnd()
		const trimmedLine = line.trim()

		if (inCodeBlock) {
			const closingRun = trimmedLine.match(/^(`+|~+)$/u)?.[1]
			if (
				closingRun &&
				codeFence &&
				closingRun[0] === codeFence.marker &&
				closingRun.length >= codeFence.length
			) {
				flushCodeBlock(true)
				continue
			}
			codeLines.push(line)
			continue
		}

		const opening = trimmedLine.match(/^(`{3,}|~{3,})(.*)$/u)
		const openingRun = opening?.[1]
		const openingMarker = openingRun?.[0]
		const openingInfo = (opening?.[2] ?? '').trim()
		if (
			openingRun &&
			(openingMarker === '`' || openingMarker === '~') &&
			!(openingMarker === '`' && openingInfo.includes('`'))
		) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			flushList()
			inCodeBlock = true
			codeFence = {
				marker: openingMarker,
				length: openingRun.length,
				language: openingInfo.split(/\s+/u)[0]?.toLowerCase() ?? '',
			}
			continue
		}

		if (!trimmedLine) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			flushList()
			continue
		}

		const table = parseMarkdownTableAt(lines, lineIndex)
		if (table) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			flushList()
			blocks.push({
				type: 'table',
				header: table.header.map((cell) => parseInlineTokens(cell, availableFeatures)),
				alignments: table.alignments,
				rows: table.rows.map((row) =>
					row.map((cell) => parseInlineTokens(cell, availableFeatures)),
				),
			})
			lineIndex = table.endIndex
			continue
		}

		const labeledMediaMatch = trimmedLine.match(LABELED_MEDIA_PATTERN)
		if (labeledMediaMatch?.[1] && labeledMediaMatch[2]) {
			const label = labeledMediaMatch[1]
			const url = labeledMediaMatch[2]
			const videoEmbed = parseVideoEmbed(url, {
				assumeBlossomVideo: label.toLowerCase() === 'video',
			})
			if (videoEmbed) {
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'video-embed',
					embed: videoEmbed,
					label,
				})
				continue
			}
			if (IMAGE_EXTENSIONS.test(url)) {
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'image',
					url,
					label,
				})
				continue
			}
		}

		const markdownImageMatch = trimmedLine.match(MARKDOWN_IMAGE_PATTERN)
		if (markdownImageMatch?.[2]) {
			const alt = markdownImageMatch[1] ?? ''
			const url = markdownImageMatch[2]
			const videoEmbed = parseVideoEmbed(url)
			if (videoEmbed) {
				const mediaLabel = takeTrailingMediaLabel(paragraphLines)
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'video-embed',
					embed: videoEmbed,
					title: alt.trim() || undefined,
					label: mediaLabel,
				})
				continue
			}
			if (IMAGE_EXTENSIONS.test(url)) {
				const mediaLabel = takeTrailingMediaLabel(paragraphLines)
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'image',
					url,
					label: mediaLabel ?? (alt || undefined),
					alt,
				})
				continue
			}
		}

		const mediaMatch = trimmedLine.match(MEDIA_LINE_PATTERN)
		if (mediaMatch?.[1]) {
			const url = mediaMatch[1]
			const pendingLabel = peekTrailingMediaLabel(paragraphLines)
			const videoEmbed = parseVideoEmbed(url, {
				assumeBlossomVideo: pendingLabel?.toLowerCase() === 'video',
			})
			if (videoEmbed) {
				const mediaLabel = takeTrailingMediaLabel(paragraphLines)
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'video-embed',
					embed: videoEmbed,
					label: mediaLabel,
				})
				continue
			}
			if (IMAGE_EXTENSIONS.test(url)) {
				const mediaLabel = takeTrailingMediaLabel(paragraphLines)
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'image',
					url,
					label: mediaLabel,
				})
				continue
			}
		}

		if (STANDALONE_NOSTR_LINE_PATTERN.test(trimmedLine)) {
			const videoEmbed = parseVideoEmbed(trimmedLine)
			if (videoEmbed) {
				const mediaLabel = takeTrailingMediaLabel(paragraphLines)
				pushParagraph(paragraphLines, blocks, availableFeatures)
				flushList()
				blocks.push({
					type: 'video-embed',
					embed: videoEmbed,
					label: mediaLabel,
				})
				continue
			}
		}

		const headingMatch = trimmedLine.match(/^(#{1,6})\s+(.+)$/)
		if (headingMatch?.[1] && headingMatch[2]) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			flushList()
			blocks.push({
				type: 'heading',
				level: headingMatch[1].length,
				tokens: parseInlineTokens(headingMatch[2], availableFeatures),
			})
			continue
		}

		const quoteMatch = trimmedLine.match(/^>\s?(.*)$/)
		if (quoteMatch) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			flushList()
			blocks.push({
				type: 'quote',
				tokens: parseInlineTokens(quoteMatch[1] ?? '', availableFeatures),
			})
			continue
		}

		if (THEMATIC_BREAK_PATTERN.test(trimmedLine)) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			flushList()
			blocks.push({ type: 'thematic-break' })
			continue
		}

		const orderedListMatch = trimmedLine.match(/^\d+\.\s+(.+)$/)
		const unorderedListMatch = trimmedLine.match(/^[-*]\s+(.+)$/)
		const listItemText = orderedListMatch?.[1] ?? unorderedListMatch?.[1]
		if (listItemText) {
			pushParagraph(paragraphLines, blocks, availableFeatures)
			const ordered = Boolean(orderedListMatch)
			if (!activeList || activeList.ordered !== ordered) {
				flushList()
				activeList = {
					type: 'list',
					ordered,
					items: [],
				}
			}
			activeList.items.push(parseInlineTokens(listItemText, availableFeatures))
			continue
		}

		flushList()
		paragraphLines.push(trimmedLine)
	}

	pushParagraph(paragraphLines, blocks, availableFeatures)
	flushList()
	flushCodeBlock(false)

	return blocks
}

function tokenKey(token: InlineToken): string {
	const base = `${token.type}:${token.value}`
	if (token.type === 'mention') {
		return `${base}:${token.address}:${token.featureId ?? ''}:${token.timeMapAt ?? ''}:${token.timeMapStep ?? ''}`
	}
	if (token.type === 'link') {
		return `${base}:${token.url}`
	}
	return base
}

type MentionCallbacks = Pick<
	RichContentRendererProps,
	'onMentionVisibilityToggle' | 'onMentionZoomTo' | 'isMentionVisible' | 'onTimeMapNavigate'
>

function renderInlineToken(token: InlineToken, callbacks: MentionCallbacks, index: number) {
	const key = `${tokenKey(token)}:${index}`
	if (token.type === 'text') {
		return (
			<span key={key} className="whitespace-pre-wrap break-words">
				{token.value}
			</span>
		)
	}

	if (token.type === 'strong') {
		return (
			<strong key={key} className="font-semibold text-foreground">
				{token.children?.length ? renderInlineTokens(token.children, callbacks) : token.value}
			</strong>
		)
	}

	if (token.type === 'emphasis') {
		return (
			<em key={key} className="italic">
				{token.children?.length ? renderInlineTokens(token.children, callbacks) : token.value}
			</em>
		)
	}

	if (token.type === 'code') {
		return (
			<code
				key={key}
				className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em] text-foreground"
			>
				{token.value}
			</code>
		)
	}

	if (token.type === 'link') {
		return (
			<a
				key={key}
				href={token.url}
				target="_blank"
				rel="noopener noreferrer"
				className="inline-flex items-center gap-1 break-all text-info underline underline-offset-2 hover:text-info"
			>
				<span>{token.value}</span>
				<ExternalLink className="h-3 w-3 flex-shrink-0" />
			</a>
		)
	}

	if (token.type === 'mention') {
		return <GeoMentionChip key={key} token={token} {...callbacks} />
	}
	return null
}

function GeoMentionChip({
	token,
	onMentionVisibilityToggle,
	onMentionZoomTo,
	isMentionVisible,
	onTimeMapNavigate,
}: { token: MentionInlineToken } & MentionCallbacks) {
	const [localVisible, setLocalVisible] = useState(false)
	const address = token.address ?? ''
	const featureId = token.featureId

	if (token.entityKind === TIME_MAP_KIND) {
		const href = buildTimeMapHref(address, token.timeMapAt, token.timeMapStep)
		const selectorLabel =
			token.timeMapAt ?? (token.timeMapStep ? `step:${token.timeMapStep}` : undefined)
		const displayName = token.displayName ?? 'Time Map'
		const accessibleLabel = selectorLabel ? `${displayName} (${selectorLabel})` : displayName

		return (
			<a
				href={href}
				data-time-map-address={address}
				data-time-map-at={token.timeMapAt}
				data-time-map-step={token.timeMapStep}
				aria-label={accessibleLabel}
				onClick={(event) => {
					if (
						event.defaultPrevented ||
						event.button !== 0 ||
						event.metaKey ||
						event.ctrlKey ||
						event.shiftKey ||
						event.altKey
					) {
						return
					}
					if (onTimeMapNavigate) {
						event.preventDefault()
						onTimeMapNavigate({
							address,
							...(token.timeMapAt ? { at: token.timeMapAt } : {}),
							...(token.timeMapStep ? { step: token.timeMapStep } : {}),
							href,
						})
					} else if (hasEarthlyNavigator()) {
						event.preventDefault()
						navigateEarthly(href)
					}
				}}
				className="mx-0.5 inline-flex items-center gap-1 rounded-md border border-primary/45 bg-primary/15 px-1.5 py-0.5 align-middle text-xs font-medium text-foreground no-underline hover:border-primary hover:bg-primary/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
			>
				<Clock className="h-3 w-3 flex-shrink-0 text-primary" aria-hidden="true" />
				<span className="max-w-[180px] truncate">{displayName}</span>
				{selectorLabel && (
					<span className="rounded-[2px] border border-primary/30 bg-background/80 px-1 py-0 font-mono text-[10px] text-muted-foreground">
						{selectorLabel}
					</span>
				)}
			</a>
		)
	}

	const reference = parseGeoReference(
		address.startsWith('naddr1') ? stringifyNostrAddressReference({ address, featureId }) : address,
	)
	const isLocalDraft = address.startsWith('earthly-draft:')
	const isOsmReference = reference?.kind === 'osm'
	const isCoordinateReference = reference?.kind === 'coordinate'
	const isVisible = isMentionVisible?.(address, featureId) ?? localVisible

	const handleToggle = () => {
		const next = !isVisible
		setLocalVisible(next)
		onMentionVisibilityToggle?.(address, featureId, next)
	}

	return (
		<span className="mx-0.5 inline-flex items-center gap-0.5 rounded-md border border-info/40 bg-info/15 px-1.5 py-0.5 align-middle text-xs font-medium text-info">
			{isCoordinateReference ? (
				<LocateFixed className="h-3 w-3 flex-shrink-0" />
			) : (
				<MapPin className="h-3 w-3 flex-shrink-0" />
			)}
			<span
				className="max-w-[180px] truncate"
				title={isLocalDraft ? 'Saved on this device' : address}
			>
				{token.displayName ?? 'Reference'}
			</span>
			{onMentionVisibilityToggle && !isOsmReference && !isLocalDraft && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							onClick={handleToggle}
							aria-label={
								isVisible ? 'Hide referenced geometry on map' : 'Show referenced geometry on map'
							}
							className={`h-4 w-4 p-0 ${isVisible ? 'text-info' : 'text-muted-foreground'} hover:text-info`}
						>
							{isVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
						</Button>
					</TooltipTrigger>
					<TooltipContent>{isVisible ? 'Hide on map' : 'Show on map'}</TooltipContent>
				</Tooltip>
			)}
			{onMentionZoomTo && !isOsmReference && !isLocalDraft && (
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							onClick={() => onMentionZoomTo?.(address, featureId)}
							aria-label="Zoom to referenced geometry"
							className="h-4 w-4 p-0 text-muted-foreground hover:text-info"
						>
							<Maximize2 className="h-3 w-3" />
						</Button>
					</TooltipTrigger>
					<TooltipContent>Zoom to feature</TooltipContent>
				</Tooltip>
			)}
			{isOsmReference && reference && (
				<Tooltip>
					<TooltipTrigger asChild>
						<a
							href={stringifyGeoReference(reference)}
							target="_blank"
							rel="noopener noreferrer"
							className="inline-flex h-4 w-4 items-center justify-center text-muted-foreground hover:text-info"
						>
							<ExternalLink className="h-3 w-3" />
						</a>
					</TooltipTrigger>
					<TooltipContent>Open on OpenStreetMap</TooltipContent>
				</Tooltip>
			)}
		</span>
	)
}

function renderMediaBlock(
	block: ImageMediaBlock | VideoEmbedBlock,
	index: number,
	onImageOpen?: (image: ImagePreview) => void,
) {
	if (block.type === 'video-embed') {
		return (
			<CompanionVideoEmbed
				key={`video-embed:${block.embed.url}:${index}`}
				embed={block.embed}
				title={block.title}
				label={block.label}
			/>
		)
	}

	const label = block.label ? `${block.label.charAt(0).toUpperCase()}${block.label.slice(1)}` : null

	return (
		<div key={`image-${index}`} className="space-y-2">
			{label && (
				<div className="text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
					{label}
				</div>
			)}
			<button
				type="button"
				onClick={() => onImageOpen?.({ url: block.url, alt: block.alt ?? '' })}
				aria-label={block.alt ? `Open image preview: ${block.alt}` : 'Open image preview'}
				className="block w-full overflow-hidden rounded-xl border border-primary/40 bg-primary/10 text-left"
			>
				<img
					src={block.url}
					alt={block.alt ?? ''}
					loading="lazy"
					className="block max-h-[320px] w-full object-contain"
				/>
			</button>
		</div>
	)
}

function renderInlineTokens(tokens: InlineToken[], callbacks: MentionCallbacks) {
	return tokens.map((token, index) => renderInlineToken(token, callbacks, index))
}

function storyViewSummary(view: StoryViewBlockV1): string {
	const shown: string[] = []
	const hidden: string[] = []
	let styled = 0
	for (const [layerId, patch] of Object.entries(view.layers ?? {})) {
		if (patch.visible === true) shown.push(layerId)
		if (patch.visible === false) hidden.push(layerId)
		if (patch.opacityMultiplier !== undefined || patch.style) styled += 1
	}
	return [
		shown.length > 0 ? `Shows ${shown.join(', ')}` : '',
		hidden.length > 0 ? `Hides ${hidden.join(', ')}` : '',
		styled > 0 ? `Restyles ${styled} layer${styled === 1 ? '' : 's'}` : '',
		view.camera ? (view.display === 'figure' ? 'Figure camera' : 'Moves the camera') : '',
	]
		.filter(Boolean)
		.join(' · ')
}

function renderStoryView(
	block: StoryViewContentBlock,
	options: Pick<
		RichContentRendererProps,
		'onStoryViewActivate' | 'renderStoryViewFigure' | 'activeStoryViewId'
	>,
) {
	const { view, viewIndex } = block
	const drivesCanvas = view.display === 'cue' || view.display === 'both'
	const showsFigure = view.display === 'figure' || view.display === 'both'
	const isActive = options.activeStoryViewId === view.id
	const summary = storyViewSummary(view) || 'Continues the current map state'
	return (
		<section
			key={`story-view-${view.id}-${viewIndex}`}
			data-story-view-id={view.id}
			data-story-view-index={viewIndex}
			className={`scroll-mt-14 overflow-hidden border ${isActive ? 'border-primary bg-primary/10' : 'border-border bg-muted/30'}`}
		>
			{drivesCanvas ? (
				<button
					type="button"
					onClick={() => options.onStoryViewActivate?.(view, viewIndex)}
					disabled={!options.onStoryViewActivate}
					className="flex w-full items-start gap-3 px-3 py-2.5 text-left enabled:hover:bg-primary/5 disabled:cursor-default"
				>
					<span className="flex h-7 w-7 flex-shrink-0 items-center justify-center border border-primary/30 bg-background font-mono text-[10px] font-semibold text-primary">
						{viewIndex + 1}
					</span>
					<span className="min-w-0 flex-1">
						<span className="block text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
							Map view
						</span>
						<span className="block font-medium text-foreground">{view.title}</span>
						<span className="mt-0.5 block text-[11px] text-muted-foreground">{summary}</span>
					</span>
					<LocateFixed className="mt-1 h-4 w-4 flex-shrink-0 text-primary" />
				</button>
			) : (
				<div className="flex items-start gap-3 px-3 py-2.5">
					<MapPin className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" />
					<div className="min-w-0 flex-1">
						<div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-muted-foreground">
							Map figure
						</div>
						<div className="font-medium text-foreground">{view.title}</div>
						<div className="text-[11px] text-muted-foreground">{summary}</div>
					</div>
				</div>
			)}
			{showsFigure && (
				<figure className="border-t border-border bg-background">
					{options.renderStoryViewFigure ? (
						options.renderStoryViewFigure(view, viewIndex)
					) : (
						<div className="flex aspect-[16/9] items-center justify-center gap-2 bg-muted/40 text-xs text-muted-foreground">
							<LocateFixed className="h-4 w-4" />
							Live map figure
						</div>
					)}
					{view.caption && (
						<figcaption className="border-t border-border px-3 py-2 text-xs text-muted-foreground">
							{view.caption}
						</figcaption>
					)}
				</figure>
			)}
		</section>
	)
}

export function RichContentRenderer({
	content,
	availableFeatures = [],
	onMentionVisibilityToggle,
	onMentionZoomTo,
	isMentionVisible,
	onTimeMapNavigate,
	className = '',
	emptyState = null,
	onStoryViewActivate,
	renderStoryViewFigure,
	activeStoryViewId,
}: RichContentRendererProps) {
	const blocks = useMemo(
		() => parseContent(content, availableFeatures),
		[content, availableFeatures],
	)
	const [lightboxImage, setLightboxImage] = useState<ImagePreview | null>(null)
	const mentionCallbacks: MentionCallbacks = {
		onMentionVisibilityToggle,
		onMentionZoomTo,
		isMentionVisible,
		onTimeMapNavigate,
	}

	if (blocks.length === 0) {
		return emptyState ? <div className={className}>{emptyState}</div> : null
	}

	return (
		<div className={`space-y-3 text-sm leading-relaxed text-foreground ${className}`}>
			{blocks.map((block, index) => {
				if (block.type === 'story-view') {
					return renderStoryView(block, {
						onStoryViewActivate,
						renderStoryViewFigure,
						activeStoryViewId,
					})
				}
				if (block.type === 'paragraph') {
					return (
						<p key={`paragraph-${index}`} className="break-words">
							{renderInlineTokens(block.tokens, mentionCallbacks)}
						</p>
					)
				}

				if (block.type === 'heading') {
					const headingContent = renderInlineTokens(block.tokens, mentionCallbacks)
					if (block.level <= 1) {
						return (
							<h1 key={`heading-${index}`} className="font-serif text-2xl text-foreground">
								{headingContent}
							</h1>
						)
					}
					if (block.level === 2) {
						return (
							<h2 key={`heading-${index}`} className="font-serif text-2xl text-foreground">
								{headingContent}
							</h2>
						)
					}
					if (block.level === 3) {
						return (
							<h3 key={`heading-${index}`} className="font-serif text-xl text-foreground">
								{headingContent}
							</h3>
						)
					}
					return (
						<h4 key={`heading-${index}`} className="text-base font-semibold text-foreground">
							{headingContent}
						</h4>
					)
				}

				if (block.type === 'quote') {
					return (
						<blockquote
							key={`quote-${index}`}
							className="border-l-2 border-primary/40 bg-primary/10 px-4 py-2 text-foreground"
						>
							{renderInlineTokens(block.tokens, mentionCallbacks)}
						</blockquote>
					)
				}

				if (block.type === 'list') {
					const ListTag = block.ordered ? 'ol' : 'ul'
					return (
						<ListTag
							key={`list-${index}`}
							className={`space-y-1 pl-5 ${block.ordered ? 'list-decimal' : 'list-disc'}`}
						>
							{block.items.map((item, itemIndex) => (
								<li key={`list-item-${index}-${itemIndex}`} className="pl-1">
									{renderInlineTokens(item, mentionCallbacks)}
								</li>
							))}
						</ListTag>
					)
				}

				if (block.type === 'thematic-break') {
					return (
						<hr
							// biome-ignore lint/suspicious/noArrayIndexKey: Markdown blocks are positional in the immutable source text.
							key={`thematic-break-${index}`}
							className="my-4 border-0 border-t border-border"
						/>
					)
				}

				if (block.type === 'codeblock') {
					return (
						<pre
							key={`code-${index}`}
							className="overflow-x-auto rounded-2xl border border-border bg-background/95 p-4 font-mono text-xs text-foreground"
						>
							<code>{block.code}</code>
						</pre>
					)
				}

				if (block.type === 'table') {
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: Markdown blocks are positional in the immutable source text.
							key={`table-${index}`}
							className="max-w-full overflow-x-auto border border-border bg-background"
						>
							<table className="min-w-full border-collapse text-left text-xs">
								<thead className="bg-muted/70">
									<tr>
										{block.header.map((cell, cellIndex) => (
											<th
												// biome-ignore lint/suspicious/noArrayIndexKey: Table columns are positional by definition.
												key={`table-${index}-heading-${cellIndex}`}
												scope="col"
												className="border-b border-border px-2.5 py-2 align-top font-semibold text-foreground"
												style={{ textAlign: block.alignments[cellIndex] ?? 'left' }}
											>
												{renderInlineTokens(cell, mentionCallbacks)}
											</th>
										))}
									</tr>
								</thead>
								<tbody className="divide-y divide-border/70">
									{block.rows.map((row, rowIndex) => (
										// biome-ignore lint/suspicious/noArrayIndexKey: Table rows are positional in the immutable source text.
										<tr key={`table-${index}-row-${rowIndex}`}>
											{row.map((cell, cellIndex) => (
												<td
													// biome-ignore lint/suspicious/noArrayIndexKey: Table columns are positional by definition.
													key={`table-${index}-row-${rowIndex}-cell-${cellIndex}`}
													className="min-w-24 break-words px-2.5 py-2 align-top text-foreground"
													style={{ textAlign: block.alignments[cellIndex] ?? 'left' }}
												>
													{renderInlineTokens(cell, mentionCallbacks)}
												</td>
											))}
										</tr>
									))}
								</tbody>
							</table>
						</div>
					)
				}

				return renderMediaBlock(block, index, setLightboxImage)
			})}
			{lightboxImage &&
				typeof document !== 'undefined' &&
				createPortal(
					<div
						role="dialog"
						aria-modal="true"
						aria-label="Image preview"
						tabIndex={-1}
						className="fixed inset-0 z-[200] flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm"
						onClick={(event) => {
							if (event.target === event.currentTarget) setLightboxImage(null)
						}}
						onKeyDown={(event) => {
							if (event.key === 'Escape') setLightboxImage(null)
						}}
					>
						<Button
							type="button"
							variant="ghost"
							size="icon-lg"
							className="absolute right-4 top-4 rounded-full bg-card/10 text-white hover:bg-card/20 hover:text-white"
							onClick={() => setLightboxImage(null)}
							aria-label="Close image preview"
						>
							<X className="h-5 w-5" />
						</Button>
						<img
							src={lightboxImage.url}
							alt={lightboxImage.alt}
							className="max-h-[90vh] max-w-[90vw] object-contain shadow-2xl"
						/>
					</div>,
					document.body,
				)}
		</div>
	)
}
