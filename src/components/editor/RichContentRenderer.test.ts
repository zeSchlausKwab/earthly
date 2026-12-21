import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { GeoFeatureItem } from './GeoRichTextEditor'
import { parseInlineTokens, RichContentRenderer } from './RichContentRenderer'
import { stringifyStoryViewMarkdownBlock } from '@/lib/map-presentation'

const NADDR = 'naddr1qqxnzd3exgmrsvfkxymnyd3jqgsxyz9'
const OTHER_NADDR = 'naddr1zzz8kwvfexgmrsvfkxymnyd3jqgsabc2'

const availableFeatures: GeoFeatureItem[] = [
	{
		id: 'ds-1',
		name: 'Anchorage Lanes',
		address: NADDR,
		entityType: 'dataset',
	},
	{
		id: 'ds-1-f1',
		name: 'Lane Three',
		address: NADDR,
		featureId: 'feat-12',
		entityType: 'feature',
	},
]

type ParsedInlineToken = ReturnType<typeof parseInlineTokens>[number]
type MentionToken = Extract<ParsedInlineToken, { type: 'mention' }>

function mentions(tokens: ReturnType<typeof parseInlineTokens>): MentionToken[] {
	return tokens.filter((token): token is MentionToken => token.type === 'mention')
}

function textOf(tokens: ReturnType<typeof parseInlineTokens>) {
	return tokens
		.filter((token) => token.type === 'text')
		.map((token) => token.value)
		.join('')
}

describe('parseInlineTokens nostr:naddr references', () => {
	test('bare reference in prose becomes a mention token', () => {
		const tokens = parseInlineTokens(`See nostr:${NADDR} for details`, availableFeatures)
		const [mention] = mentions(tokens)
		if (!mention) throw new Error('expected mention')
		expect(mention.address).toBe(NADDR)
		expect(mention.featureId).toBeUndefined()
		expect(mention.displayName).toBe('Anchorage Lanes')
		expect(textOf(tokens)).toBe('See  for details')
	})

	test('reference followed by sentence punctuation excludes the punctuation', () => {
		for (const punctuation of ['.', ',', ';', ':', ')']) {
			const tokens = parseInlineTokens(`Go to nostr:${NADDR}${punctuation}`, availableFeatures)
			const [mention] = mentions(tokens)
			expect(mention?.address).toBe(NADDR)
			expect(tokens.at(-1)).toMatchObject({ type: 'text', value: punctuation })
		}
	})

	test('reference inside parentheses becomes a mention token', () => {
		const tokens = parseInlineTokens(`the route (nostr:${NADDR}) here`, availableFeatures)
		expect(mentions(tokens)).toHaveLength(1)
		expect(textOf(tokens)).toBe('the route () here')
	})

	test('reference with #featureId fragment resolves the feature', () => {
		const tokens = parseInlineTokens(`See nostr:${NADDR}#feat-12 now`, availableFeatures)
		const [mention] = mentions(tokens)
		expect(mention?.address).toBe(NADDR)
		expect(mention?.featureId).toBe('feat-12')
		expect(mention?.displayName).toBe('Lane Three')
	})

	test('markdown link with nostr target becomes a single mention using the link text', () => {
		const tokens = parseInlineTokens(
			`Check [Anchorage lanes](nostr:${NADDR}) today`,
			availableFeatures,
		)
		const [mention] = mentions(tokens)
		if (!mention) throw new Error('expected mention')
		expect(mention.address).toBe(NADDR)
		expect(mention.displayName).toBe('Anchorage lanes')
		// No leftover markdown syntax around the pill
		expect(textOf(tokens)).toBe('Check  today')
		expect(tokens.some((token) => token.type === 'link')).toBe(false)
	})

	test('markdown link with nostr target and #featureId fragment', () => {
		const tokens = parseInlineTokens(`[Lane 3](nostr:${NADDR}#feat-12).`, availableFeatures)
		const [mention] = mentions(tokens)
		expect(mention?.address).toBe(NADDR)
		expect(mention?.featureId).toBe('feat-12')
		expect(mention?.displayName).toBe('Lane 3')
		expect(tokens.at(-1)).toMatchObject({ type: 'text', value: '.' })
	})

	test('markdown link whose label is itself a raw reference falls back to the resolved name', () => {
		const tokens = parseInlineTokens(`[nostr:${NADDR}](nostr:${NADDR})`, availableFeatures)
		const [mention] = mentions(tokens)
		expect(mention?.displayName).toBe('Anchorage Lanes')
	})

	test('reference inside emphasis renders a mention nested in the emphasis token', () => {
		const tokens = parseInlineTokens(`intro *see nostr:${NADDR} here* outro`, availableFeatures)
		const emphasis = tokens.find((token) => token.type === 'emphasis')
		expect(emphasis).toBeDefined()
		const nested = mentions(emphasis?.children ?? [])
		expect(nested).toHaveLength(1)
		expect(nested[0]?.address).toBe(NADDR)
		expect(nested[0]?.displayName).toBe('Anchorage Lanes')
	})

	test('reference inside strong renders a mention nested in the strong token', () => {
		const tokens = parseInlineTokens(`**Important: nostr:${NADDR}#feat-12**`, availableFeatures)
		const strong = tokens.find((token) => token.type === 'strong')
		expect(strong).toBeDefined()
		const nested = mentions(strong?.children ?? [])
		expect(nested).toHaveLength(1)
		expect(nested[0]?.featureId).toBe('feat-12')
	})

	test('markdown link with nostr target inside emphasis', () => {
		const tokens = parseInlineTokens(`*[Anchorage lanes](nostr:${NADDR})*`, availableFeatures)
		const emphasis = tokens.find((token) => token.type === 'emphasis')
		const nested = mentions(emphasis?.children ?? [])
		expect(nested).toHaveLength(1)
		expect(nested[0]?.displayName).toBe('Anchorage lanes')
	})

	test('unresolved reference still becomes a mention with a generic label', () => {
		const tokens = parseInlineTokens(`nostr:${OTHER_NADDR}`, availableFeatures)
		const [mention] = mentions(tokens)
		expect(mention?.address).toBe(OTHER_NADDR)
		expect(mention?.displayName).toBe('Reference')
	})

	test('plain emphasis and strong without references keep their text', () => {
		const tokens = parseInlineTokens('a *b* and **c**', availableFeatures)
		const emphasis = tokens.find((token) => token.type === 'emphasis')
		const strong = tokens.find((token) => token.type === 'strong')
		expect(emphasis?.value).toBe('b')
		expect(strong?.value).toBe('c')
	})

	test('regular https markdown links are unaffected', () => {
		const tokens = parseInlineTokens('[docs](https://example.com/a) end', availableFeatures)
		expect(tokens[0]).toMatchObject({ type: 'link', value: 'docs', url: 'https://example.com/a' })
		expect(mentions(tokens)).toHaveLength(0)
	})

	test('inline code and bare urls are unaffected', () => {
		const tokens = parseInlineTokens('`code` https://example.com/x.', availableFeatures)
		expect(tokens.some((token) => token.type === 'code' && token.value === 'code')).toBe(true)
		expect(
			tokens.some((token) => token.type === 'link' && token.url === 'https://example.com/x'),
		).toBe(true)
	})

	test('a code span that is exactly one reference renders as a mention pill', () => {
		const tokens = parseInlineTokens(`the network: \`nostr:${NADDR}\` .`, availableFeatures)
		const [mention] = mentions(tokens)
		expect(mention).toMatchObject({ address: NADDR, displayName: 'Anchorage Lanes' })
		expect(tokens.some((token) => token.type === 'code')).toBe(false)
	})

	test('backticked reference variants: bare naddr and #featureId fragment', () => {
		const bare = mentions(parseInlineTokens(`\`${NADDR}\``, availableFeatures))
		expect(bare[0]).toMatchObject({ address: NADDR })

		const withFeature = mentions(parseInlineTokens(`\`nostr:${NADDR}#feat-12\``, availableFeatures))
		expect(withFeature[0]).toMatchObject({ address: NADDR, featureId: 'feat-12' })
	})

	test('mixed-content code spans stay code', () => {
		const tokens = parseInlineTokens(`\`load nostr:${NADDR} now\``, availableFeatures)
		expect(tokens.some((token) => token.type === 'code')).toBe(true)
		expect(mentions(tokens)).toHaveLength(0)
	})

	test('encoded OSM-style feature ids render as feature mentions', () => {
		const token = mentions(
			parseInlineTokens(`nostr:${NADDR}#relation%2F62504`, availableFeatures),
		)[0]
		expect(token?.featureId).toBe('relation/62504')
	})

	test('coordinates and OSM element URLs render as spatial mention chips', () => {
		const spatialMentions = mentions(
			parseInlineTokens(
				'At geo:52.516275,13.377704 near https://www.openstreetmap.org/relation/62422.',
				availableFeatures,
			),
		)
		expect(spatialMentions).toHaveLength(2)
		expect(spatialMentions[0]?.address).toBe('geo:52.516275,13.377704')
		expect(spatialMentions[1]?.displayName).toBe('OSM relation 62422')
	})
})

describe('RichContentRenderer tables', () => {
	test('renders a GFM table with inline formatting and geo references', () => {
		const html = renderToStaticMarkup(
			createElement(RichContentRenderer, {
				content: [
					'| Time | Event | Mapped location |',
					'| :--- | :--- | ---: |',
					`| 08:37 | **Collapse** | nostr:${NADDR}#feat-12 |`,
				].join('\n'),
				availableFeatures,
			}),
		)

		expect(html).toContain('<table')
		expect(html).toContain('<th scope="col"')
		expect(html).toContain('<strong')
		expect(html).toContain('Lane Three')
		expect(html).not.toContain(':---')
	})
})

describe('RichContentRenderer image descriptions', () => {
	function renderImage(content: string) {
		return renderToStaticMarkup(createElement(RichContentRenderer, { content }))
	}
	test('preserves and escapes authored Markdown alt text in the image and preview control', () => {
		const html = renderImage('![River crossing & "old" bridge](https://images.test/bridge.jpg)')
		expect(html).toContain('alt="River crossing &amp; &quot;old&quot; bridge"')
		expect(html).toContain(
			'aria-label="Open image preview: River crossing &amp; &quot;old&quot; bridge"',
		)
	})

	test('keeps authored alt text when a separate visible media label precedes it', () => {
		const html = renderImage('Image:\n![A cargo ship at the quay](https://images.test/port.png)')
		expect(html).toContain('alt="A cargo ship at the quay"')
		expect(html).not.toContain('alt="Image"')
	})

	test('preserves intentionally empty descriptions without leaving an unnamed preview button', () => {
		for (const content of [
			'![](https://images.test/decorative.png)',
			'https://images.test/photo.jpg',
		]) {
			const html = renderImage(content)
			expect(html).toContain('alt=""')
			expect(html).toContain('aria-label="Open image preview"')
		}
	})
})

describe('RichContentRenderer Story views', () => {
	test('renders cue and figure blocks physically while leaving malformed blocks inert', () => {
		const cue = stringifyStoryViewMarkdownBlock({
			version: 1,
			type: 'view',
			id: 'verdun',
			title: 'Verdun and the Somme',
			display: 'cue',
			camera: { center: [3.9, 49.7], zoom: 6.6 },
		})
		const figure = stringifyStoryViewMarkdownBlock({
			version: 1,
			type: 'view',
			id: 'armistice',
			title: 'Armistice',
			display: 'figure',
			caption: 'The line on 11 November 1918.',
		})
		const html = renderToStaticMarkup(
			createElement(RichContentRenderer, {
				content: ['Before', cue, figure, '```earthly-view', 'not-json', '```'].join('\n\n'),
				renderStoryViewFigure: (view) => createElement('div', null, `figure:${view.id}`),
			}),
		)

		expect(html).toContain('data-story-view-id="verdun"')
		expect(html).toContain('Moves the camera')
		expect(html).toContain('data-story-view-id="armistice"')
		expect(html).toContain('figure:armistice')
		expect(html).toContain('The line on 11 November 1918.')
		expect(html).toContain('not-json')
	})

	test('never activates an unclosed view fence or a nested example', () => {
		const viewJson = JSON.stringify({
			version: 1,
			type: 'view',
			id: 'example-only',
			title: 'Example only',
			display: 'cue',
		})
		const html = renderToStaticMarkup(
			createElement(RichContentRenderer, {
				content: [
					`\`\`\`\`markdown\n\`\`\`earthly-view\n${viewJson}\n\`\`\`\n\`\`\`\``,
					`\`\`\`earthly-view\n${viewJson}`,
				].join('\n\n'),
			}),
		)

		expect(html).not.toContain('data-story-view-id="example-only"')
		expect(html).toContain('Example only')
	})
})

describe('draft Map reference rendering', () => {
	const localFeatures: GeoFeatureItem[] = [
		{
			id: 'local-map',
			name: 'Regional overview',
			address: 'earthly-draft:workspace',
			entityType: 'dataset',
		},
		{
			id: 'local-feature',
			name: 'A named region',
			address: 'earthly-draft:workspace',
			featureId: 'region/one',
			entityType: 'feature',
		},
	]
	test('resolves Map and percent-decoded feature names while preserving punctuation', () => {
		const tokens = parseInlineTokens(
			'See earthly-draft:workspace and earthly-draft:workspace#region%2Fone.',
			localFeatures,
		)
		expect(mentions(tokens).map((token) => token.displayName)).toEqual([
			'Regional overview',
			'A named region',
		])
		expect(mentions(tokens)[1]?.featureId).toBe('region/one')
		expect(textOf(tokens)).toBe('See  and .')
	})
	test('supports authored display labels without turning draft references into external links', () => {
		const tokens = parseInlineTokens('[Read the overview](earthly-draft:workspace)', localFeatures)
		expect(mentions(tokens)[0]?.displayName).toBe('Read the overview')
		expect(tokens.some((token) => token.type === 'link')).toBe(false)
	})
	test('keeps code examples and escaped references literal', () => {
		expect(mentions(parseInlineTokens('`earthly-draft:workspace`', localFeatures))).toHaveLength(0)
		expect(mentions(parseInlineTokens('\\earthly-draft:workspace', localFeatures))).toHaveLength(0)
	})
	test('unknown draft mentions use a useful label and no published geometry controls', () => {
		const html = renderToStaticMarkup(
			createElement(RichContentRenderer, {
				content: 'earthly-draft:unknown',
				onMentionZoomTo: () => {},
				onMentionVisibilityToggle: () => {},
			}),
		)
		expect(html).toContain('Local Map draft')
		expect(html).toContain('Saved on this device')
		expect(html).not.toContain('Zoom to referenced geometry')
		expect(html).not.toContain('Show referenced geometry')
		expect(html).not.toContain('earthly-draft:unknown')
	})
})

describe('RichContentRenderer thematic breaks', () => {
	function renderMarkdown(content: string) {
		return renderToStaticMarkup(createElement(RichContentRenderer, { content, availableFeatures }))
	}

	test('renders standard Markdown thematic breaks as <hr /> dividers', () => {
		for (const divider of ['---', '***', '___', '----', '- - -', '* * *', '_ _ _']) {
			const html = renderMarkdown(['First section.', '', divider, '', 'Second section.'].join('\n'))
			expect(html).toContain('<hr')
			expect(html).toContain('First section.')
			expect(html).toContain('Second section.')
			expect(html).not.toContain(divider)
			expect(html).not.toContain('<ul')
		}
	})

	test('flushes preceding paragraphs and lists cleanly around thematic breaks and mentions', () => {
		const html = renderMarkdown(
			[`- Inspect nostr:${NADDR}#feat-12`, '---', `Continue along nostr:${NADDR}.`].join('\n'),
		)
		expect(html).toContain('<ul')
		expect(html).toContain('Lane Three')
		expect(html).toContain('<hr')
		expect(html).toContain('Anchorage Lanes')
		expect(html).not.toContain('---')
	})

	test('keeps thematic-break syntax literal inside fenced code blocks', () => {
		const html = renderMarkdown(['```markdown', '---', '***', '___', '```'].join('\n'))
		expect(html).not.toContain('<hr')
		expect(html).toContain('<pre')
		expect(html).toContain('---')
		expect(html).toContain('***')
		expect(html).toContain('___')
	})

	test('does not treat short dashes, mixed markers, or bold-italic words as thematic breaks', () => {
		const html = renderMarkdown(['--', '-*-', '***Zarya***'].join('\n\n'))
		expect(html).not.toContain('<hr')
		expect(html).toContain('--')
		expect(html).toContain('-*-')
		expect(html).toContain('<strong')
		expect(html).toContain('<em')
		expect(html).toContain('Zarya')
	})
})

describe('RichContentRenderer nested bold and italic emphasis', () => {
	function renderMarkdown(content: string) {
		return renderToStaticMarkup(createElement(RichContentRenderer, { content, availableFeatures }))
	}

	test('renders **R/V *Southern Surveyor*** cleanly without leaking emphasis into following text', () => {
		const input =
			'**R/V *Southern Surveyor*** mapped the Kermadec ridge, and later **R/V *Investigator*** returned.'
		const tokens = parseInlineTokens(input, availableFeatures)
		expect(tokens.map((token) => token.type)).toEqual(['strong', 'text', 'strong', 'text'])
		expect(tokens[0]?.children?.map((child) => child.type)).toEqual(['text', 'emphasis'])
		expect(tokens[1]).toEqual({
			type: 'text',
			value: ' mapped the Kermadec ridge, and later ',
		})
		expect(tokens[2]?.children?.map((child) => child.type)).toEqual(['text', 'emphasis'])
		expect(tokens[3]).toEqual({ type: 'text', value: ' returned.' })

		const html = renderMarkdown(input)
		expect(html).toContain(
			'<strong class="font-semibold text-foreground"><span class="whitespace-pre-wrap break-words">R/V </span><em class="italic"><span class="whitespace-pre-wrap break-words">Southern Surveyor</span></em></strong>',
		)
		expect(html).toContain(
			'<span class="whitespace-pre-wrap break-words"> mapped the Kermadec ridge, and later </span>',
		)
		expect(html).not.toContain('*')
	})

	test('renders ***Zarya*** cleanly without leaking bold or italic into following text', () => {
		const input = '***Zarya*** sailed north, and *another vessel* followed.'
		const tokens = parseInlineTokens(input, availableFeatures)
		expect(tokens.map((token) => token.type)).toEqual(['emphasis', 'text', 'emphasis', 'text'])
		expect(tokens[0]?.children?.[0]?.type).toBe('strong')
		expect(tokens[0]?.children?.[0]?.value).toBe('Zarya')
		expect(tokens[1]).toEqual({ type: 'text', value: ' sailed north, and ' })
		expect(tokens[2]?.value).toBe('another vessel')
		expect(tokens[3]).toEqual({ type: 'text', value: ' followed.' })

		const html = renderMarkdown(input)
		expect(html).toContain('<strong')
		expect(html).toContain('<em')
		expect(html).not.toContain('*')
	})

	test('supports italic at the start, middle, or multiple spans inside bold, and bold inside italic', () => {
		const startItalic = parseInlineTokens('***Southern Surveyor* expedition**', availableFeatures)
		expect(startItalic).toHaveLength(1)
		expect(startItalic[0]?.type).toBe('strong')
		expect(startItalic[0]?.children?.map((child) => child.type)).toEqual(['emphasis', 'text'])

		const middleItalic = parseInlineTokens('**bold with *italic* inside** tail', availableFeatures)
		expect(middleItalic.map((token) => token.type)).toEqual(['strong', 'text'])
		expect(middleItalic[0]?.children?.map((child) => child.type)).toEqual([
			'text',
			'emphasis',
			'text',
		])
		expect(middleItalic[1]).toEqual({ type: 'text', value: ' tail' })

		const multiItalic = parseInlineTokens(
			'***Southern Surveyor* and *Investigator***',
			availableFeatures,
		)
		expect(multiItalic).toHaveLength(1)
		expect(multiItalic[0]?.type).toBe('strong')
		expect(multiItalic[0]?.children?.map((child) => child.type)).toEqual([
			'emphasis',
			'text',
			'emphasis',
		])

		const boldInsideItalic = parseInlineTokens(
			'*italic with **bold** inside* end',
			availableFeatures,
		)
		expect(boldInsideItalic.map((token) => token.type)).toEqual(['emphasis', 'text'])
		expect(boldInsideItalic[0]?.children?.map((child) => child.type)).toEqual([
			'text',
			'strong',
			'text',
		])
		expect(boldInsideItalic[1]).toEqual({ type: 'text', value: ' end' })
	})

	test('handles punctuation, mentions, code spans, and bare urls inside nested emphasis', () => {
		const quoted = parseInlineTokens('“**R/V *Southern Surveyor***,” she noted.', availableFeatures)
		expect(quoted.map((token) => token.type)).toEqual(['text', 'strong', 'text'])
		expect(quoted[0]).toEqual({ type: 'text', value: '“' })
		expect(quoted[2]).toEqual({ type: 'text', value: ',” she noted.' })

		const withMention = parseInlineTokens(
			`**Survey *nostr:${NADDR}#feat-12*** complete`,
			availableFeatures,
		)
		expect(withMention.map((token) => token.type)).toEqual(['strong', 'text'])
		const nestedEm = withMention[0]?.children?.find((child) => child.type === 'emphasis')
		expect(mentions(nestedEm?.children ?? [])[0]?.displayName).toBe('Lane Three')

		const withCode = parseInlineTokens('**bold `a*b*c` still bold**', availableFeatures)
		expect(withCode).toHaveLength(1)
		expect(withCode[0]?.type).toBe('strong')
		expect(
			withCode[0]?.children?.some((child) => child.type === 'code' && child.value === 'a*b*c'),
		).toBe(true)

		const withUrl = parseInlineTokens('See **https://example.com/x**.', availableFeatures)
		expect(withUrl.map((token) => token.type)).toEqual(['text', 'strong', 'text'])
		expect(withUrl[1]?.children?.[0]).toMatchObject({
			type: 'link',
			url: 'https://example.com/x',
		})
		expect(withUrl[2]).toEqual({ type: 'text', value: '.' })
	})

	test('leaves multiplication, unclosed markers, escaped asterisks, and intraword underscores intact', () => {
		expect(parseInlineTokens('2 * 3 * 4', availableFeatures)).toEqual([
			{ type: 'text', value: '2 * 3 * 4' },
		])

		const unclosed = parseInlineTokens('**unclosed bold and *valid italic*', availableFeatures)
		expect(unclosed.map((token) => token.type)).toEqual(['text', 'emphasis'])
		expect(unclosed[0]).toEqual({ type: 'text', value: '**unclosed bold and ' })
		expect(unclosed[1]?.value).toBe('valid italic')

		expect(parseInlineTokens('\\*not italic\\*', availableFeatures)).toEqual([
			{ type: 'text', value: '*not italic*' },
		])

		expect(
			parseInlineTokens('earthly_write_story_draft and foo_bar_baz', availableFeatures),
		).toEqual([{ type: 'text', value: 'earthly_write_story_draft and foo_bar_baz' }])

		const underscoreNested = parseInlineTokens('**R/V _Southern Surveyor_**', availableFeatures)
		expect(underscoreNested).toHaveLength(1)
		expect(underscoreNested[0]?.type).toBe('strong')
		expect(underscoreNested[0]?.children?.map((child) => child.type)).toEqual(['text', 'emphasis'])
	})
})
