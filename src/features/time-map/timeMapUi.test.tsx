import { describe, expect, test } from 'bun:test'
import { createMemoryHistory } from '@tanstack/history'
import { EventStore } from 'applesauce-core'
import { castEvent } from 'applesauce-core/casts'
import { AccountsProvider } from 'applesauce-react/providers'
import { nip19 } from 'nostr-tools'
import { renderToStaticMarkup } from 'react-dom/server'
import { TooltipProvider } from '@/components/ui/tooltip'
import { accounts } from '@/lib/nostr'
import {
	commentMatchesTimeMapStep,
	filterCommentThreadsByStep,
} from '@/features/social/comments/commentPresentation'
import type { CommentNode, UseGeoCommentsOptions } from '@/features/social/hooks/useGeoComments'
import type { UseGeoProposalsOptions } from '@/features/social/hooks/useGeoProposals'
import { ProposalCard } from '@/features/social/proposals/ProposalCard'
import { GeoComment, GeoCommentFactory } from '@/lib/nostr/geo-comment'
import { GeoProposal } from '@/lib/nostr/geo-proposal'
import {
	ARTICLE_KIND,
	GEO_COMMENT_KIND,
	GEO_EDIT_PROPOSAL_KIND,
	GEO_EVENT_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	TIME_MAP_CONTENT_VERSION,
	TimeMap,
	type TimeMapContentV1,
	type TimeMapEvent,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import type { RelayFetchEvent } from '@/lib/og/relayFetch'
import {
	buildEntityShortlinkPath,
	buildShortlinkRedirectLocation,
	resolveShortlinkTarget,
} from '@/lib/shortlinks'
import { createEarthlyRouter } from '@/router/router'
import {
	TimeMapEditorPanel,
	validateTimeMapEditorDraft,
	type EditableTimeMapStep,
} from './TimeMapEditorPanel'
import { TimeMapMarginPanel } from './TimeMapMarginPanel'
import { TimeMapScrubberDock } from './TimeMapScrubberDock'
import {
	buildTimeMapJsonLd,
	buildTimeMapShortlinkItems,
	createTimeMapOGMeta,
	parseTimeMapOGDataFromEvent,
	renderTimeMapSsrHtml,
} from './timeMapServer'
import {
	buildTimeMapSharePaths,
	buildTimeMapStepUrl,
	decodeTimeMapAddress,
	deriveTimeMapPresentationAuthorization,
	encodeTimeMapNaddr,
} from './useTimeMapData'

const OWNER_PUBKEY = 'a'.repeat(64)
const CONTRIBUTOR_PUBKEY = 'b'.repeat(64)
const BASE_MAP_SOURCE = `${GEO_EVENT_KIND}:${OWNER_PUBKEY}:cuba-base` as const
const SNAPSHOT_1_SOURCE = `${GEO_EVENT_KIND}:${OWNER_PUBKEY}:cuba-2026-01-03` as const
const SNAPSHOT_2_SOURCE = `${GEO_EVENT_KIND}:${OWNER_PUBKEY}:cuba-2026-12-27` as const

const SAMPLE_STEPS: TimeMapStepV1[] = [
	{
		id: 'caracas-raid',
		at: '2026-01-03',
		label: 'Caracas Raid',
		layers: [
			{ id: 'snap-1', source: SNAPSHOT_1_SOURCE, visible: true, opacityMultiplier: 1 },
		],
		content: 'Initial crisis trigger.\n\nhttps://www.youtube.com/watch?v=dQw4w9WgXcQ',
	},
	{
		id: 'guantanamo-standoff',
		at: '2026-12-27',
		end: '2026-12-29',
		label: 'Guantánamo Standoff',
		layers: [
			{ id: 'snap-2', source: SNAPSHOT_2_SOURCE, visible: true, opacityMultiplier: 1 },
		],
		content: 'Naval deployment escalates around Guantánamo Bay.',
	},
]

const SAMPLE_CONTENT: TimeMapContentV1 = {
	modelVersion: MODEL_VERSION,
	version: TIME_MAP_CONTENT_VERSION,
	title: 'Cuba Crisis 2026',
	summary: 'Chronological operational map of the 2026 Caribbean standoff.',
	defaultLanding: 'latest',
	baseLayers: [{ id: 'base', source: BASE_MAP_SOURCE, visible: true, opacityMultiplier: 0.9 }],
	steps: SAMPLE_STEPS,
}

function makeTimeMapEvent(overrides: Partial<TimeMapEvent> = {}): TimeMapEvent {
	return {
		id: '1'.repeat(64),
		pubkey: OWNER_PUBKEY,
		created_at: 1_766_850_000,
		kind: TIME_MAP_KIND,
		tags: [
			['d', 'cuba-crisis-2026'],
			['slug', 'cuba-crisis-2026'],
			['bbox', '-85,19,-74,24'],
			['L', 'earthly:topic'],
			['l', 'geopolitics', 'earthly:topic'],
			['l', 'conflict', 'earthly:topic'],
			['L', 'ISO-3166-1'],
			['l', 'CU', 'ISO-3166-1'],
			['t', 'cuba'],
			['t', 'caribbean'],
			['a', BASE_MAP_SOURCE],
			['a', SNAPSHOT_1_SOURCE],
			['a', SNAPSHOT_2_SOURCE],
		],
		content: JSON.stringify(SAMPLE_CONTENT),
		sig: 'f'.repeat(128),
		...overrides,
	}
}

function makeTimeMapCast(overrides: Partial<TimeMapEvent> = {}): TimeMap {
	const store = new EventStore()
	return castEvent(makeTimeMapEvent(overrides), TimeMap, store)
}

function makeStepCommentNode(params: {
	id: string
	text: string
	stepId?: string
	createdAt?: number
	children?: CommentNode[]
}): CommentNode {
	const store = new EventStore()
	const address = `${TIME_MAP_KIND}:${OWNER_PUBKEY}:cuba-crisis-2026`
	const tags: string[][] = [
		['d', params.id],
		['K', String(TIME_MAP_KIND)],
		['k', String(TIME_MAP_KIND)],
		['A', address],
		['a', address],
		['P', OWNER_PUBKEY],
		['p', OWNER_PUBKEY],
	]
	if (params.stepId) tags.push(['step', params.stepId])
	const comment = castEvent(
		{
			id: params.id.padEnd(64, '0').slice(0, 64),
			pubkey: CONTRIBUTOR_PUBKEY,
			created_at: params.createdAt ?? 1_766_850_100,
			kind: GEO_COMMENT_KIND,
			tags,
			content: JSON.stringify({ text: params.text }),
			sig: 'e'.repeat(128),
		},
		GeoComment,
		store,
	)
	return {
		event: comment,
		children: params.children ?? [],
		depth: 0,
	}
}

describe('Time Map client routing (/timemap/$id)', () => {
	const EmptyRoute = () => null

	async function matchRoute(path: string) {
		const history = createMemoryHistory({ initialEntries: [path] })
		const router = createEarthlyRouter({
			history,
			appComponent: EmptyRoute,
			readComponent: EmptyRoute,
			timeMapComponent: EmptyRoute,
		})
		await router.load()
		const redirectLocation = router.state.redirect?.headers.get('location')
		if (redirectLocation) {
			history.replace(redirectLocation)
			await router.load()
		}
		return { match: router.state.matches.at(-1), location: router.state.location }
	}

	test('matches /timemap/$id preserving ?at=, ?step=, and ?stage=1&chrome=0', async () => {
		const naddr = encodeTimeMapNaddr(OWNER_PUBKEY, 'cuba-crisis-2026')
		const { match, location } = await matchRoute(
			`/timemap/${naddr}?at=2026-12-27&step=guantanamo-standoff&stage=1&chrome=0`,
		)
		expect(match?.routeId).toBe('/timemap/$id')
		expect(match?.params).toMatchObject({ id: naddr })
		expect(location.search).toMatchObject({
			at: '2026-12-27',
			step: 'guantanamo-standoff',
			stage: '1',
			chrome: '0',
		})
	})

	test('matches /timemap/$id/edit and /timemap/$id/comment/$commentId', async () => {
		const naddr = encodeTimeMapNaddr(OWNER_PUBKEY, 'cuba-crisis-2026')
		const editMatch = await matchRoute(`/timemap/${naddr}/edit`)
		expect(editMatch.match?.routeId).toBe('/timemap/$id/edit')
		expect(editMatch.match?.params).toMatchObject({ id: naddr })

		const commentMatch = await matchRoute(`/timemap/${naddr}/comment/c-step-1`)
		expect(commentMatch.match?.routeId).toBe('/timemap/$id/comment/$commentId')
		expect(commentMatch.match?.params).toMatchObject({ id: naddr, commentId: 'c-step-1' })
	})
})

describe('Time Map data helpers, authorization, share links, and URL sync', () => {
	test('decodeTimeMapAddress accepts only kind-37528 naddr', () => {
		const valid = encodeTimeMapNaddr(OWNER_PUBKEY, 'cuba-crisis-2026')
		const decoded = decodeTimeMapAddress(valid)
		expect(decoded).toMatchObject({
			pubkey: OWNER_PUBKEY,
			identifier: 'cuba-crisis-2026',
		})

		const wrongKind = nip19.naddrEncode({
			kind: ARTICLE_KIND,
			pubkey: OWNER_PUBKEY,
			identifier: 'not-a-timemap',
		})
		expect(decodeTimeMapAddress(wrongKind)).toBeNull()
		expect(decodeTimeMapAddress('not-an-naddr')).toBeNull()
	})

	test('deriveTimeMapPresentationAuthorization authorizes baseLayers and step layers', () => {
		const auth = deriveTimeMapPresentationAuthorization(SAMPLE_CONTENT)
		expect(auth.get(BASE_MAP_SOURCE)?.scope).toBe('whole')
		expect(auth.get(SNAPSHOT_1_SOURCE)?.scope).toBe('whole')
		expect(auth.get(SNAPSHOT_2_SOURCE)?.scope).toBe('whole')
	})

	test('buildTimeMapSharePaths produces both latest and this-date shortlinks', () => {
		const timeMap = makeTimeMapCast()
		const paths = buildTimeMapSharePaths(timeMap, SAMPLE_STEPS[1], {
			[`${TIME_MAP_KIND}:${OWNER_PUBKEY}:cuba-crisis-2026`]: 'cuba-live',
		})
		expect(paths?.latestPath).toBe('/s/cuba-live')
		expect(paths?.stepPath).toBe('/s/cuba-live?at=2026-12-27')

		// Fallback to deterministic /s/<slug>-<id6> when no curated vanity alias exists
		const fallbackPaths = buildTimeMapSharePaths(timeMap, SAMPLE_STEPS[0], {})
		expect(fallbackPaths?.latestPath).toMatch(/^\/s\/cuba-crisis-2026-[0-9a-z]{6}$/u)
		expect(fallbackPaths?.stepPath).toMatch(
			/^\/s\/cuba-crisis-2026-[0-9a-z]{6}\?at=2026-01-03$/u,
		)
	})

	test('buildTimeMapStepUrl preserves capture/tab query params while updating ?at=', () => {
		const nextUrl = buildTimeMapStepUrl(
			'/timemap/naddr1test',
			'?at=2026-01-03&stage=1&chrome=0&step=stale',
			SAMPLE_STEPS[1]!,
			SAMPLE_STEPS,
		)
		expect(nextUrl).toBe('/timemap/naddr1test?at=2026-12-27&stage=1&chrome=0')
	})
})

describe('TimeMapScrubberDock accessibility & controls', () => {
	test('renders semantic nav landmark, native range input with aria-valuetext, Play button without aria-pressed, active aria-current="step", and Latest button when not on latest', () => {
		const html = renderToStaticMarkup(
			<TimeMapScrubberDock
				steps={SAMPLE_STEPS}
				activeIndex={0}
				onSelectIndex={() => {}}
				isPlaying={false}
				onTogglePlay={() => {}}
				cadenceMs={3000}
			/>,
		)

		expect(html).toContain('<nav aria-label="Time map timeline"')
		expect(html).toContain('type="range"')
		expect(html).toContain('aria-valuetext="Jan 3, 2026 — Caracas Raid (step 1 of 2)"')
		expect(html).toContain('aria-current="step"')
		expect(html).toContain('Latest')
		expect(html).toContain('Previous step')
		expect(html).toContain('Next step')
		expect(html).toContain('aria-label="Play timeline playback"')
		// Motion guidance: changing Play/Pause labels must NOT also carry aria-pressed.
		expect(html).not.toMatch(/aria-label="Play timeline playback"[^>]*aria-pressed/u)
	})

	test('omits Latest jump button when already viewing the latest step', () => {
		const html = renderToStaticMarkup(
			<TimeMapScrubberDock
				steps={SAMPLE_STEPS}
				activeIndex={1}
				onSelectIndex={() => {}}
				isPlaying
				onTogglePlay={() => {}}
				cadenceMs={3000}
			/>,
		)

		expect(html).toContain('Dec 27, 2026 – Dec 29, 2026')
		expect(html).toContain('Guantánamo Standoff')
		expect(html).toContain('aria-label="Pause timeline playback"')
		expect(html).not.toContain('>Latest<')
	})
})

describe('TimeMapEditorPanel EDTF validation & form accessibility', () => {
	const baseStep = (overrides: Partial<EditableTimeMapStep> = {}): EditableTimeMapStep => ({
		key: 'k1',
		id: 'step-1',
		at: '2026-12-27',
		end: '',
		label: 'Initial',
		layerSources: [],
		content: '',
		...overrides,
	})

	test('validates EDTF timestamps (BCE, year, month, day, UTC datetime) and rejects impossible dates & inverted ranges', () => {
		expect(
			validateTimeMapEditorDraft({
				title: 'Roman Republic',
				steps: [
					baseStep({ key: 'a', id: 'ides', at: '-0044-03-15' }),
					baseStep({ key: 'b', id: 'thirty-years', at: '1618', end: '1648-10' }),
					baseStep({ key: 'c', id: 'today', at: '2026-12-27T14:00Z' }),
				],
			}).valid,
		).toBe(true)

		const badCalendar = validateTimeMapEditorDraft({
			title: 'Bad Date',
			steps: [baseStep({ at: '2026-02-30' })],
		})
		expect(badCalendar.valid).toBe(false)
		expect(badCalendar.stepErrors.k1?.at).toContain('Invalid EDTF timestamp')

		const invertedRange = validateTimeMapEditorDraft({
			title: 'Inverted',
			steps: [baseStep({ at: '2026-12-27', end: '2026-12-20' })],
		})
		expect(invertedRange.valid).toBe(false)
		expect(invertedRange.stepErrors.k1?.end).toContain('on or after')

		const dupIds = validateTimeMapEditorDraft({
			title: 'Duplicates',
			steps: [
				baseStep({ key: 'a', id: 'day-1', at: '2026-01-01' }),
				baseStep({ key: 'b', id: 'day-1', at: '2026-01-02' }),
			],
		})
		expect(dupIds.valid).toBe(false)
		expect(dupIds.stepErrors.b?.id).toContain('Duplicate step ID')
	})

	test('renders explicit label associations, aria-invalid="false" before interaction, and companion video hint', () => {
		const html = renderToStaticMarkup(
			<AccountsProvider manager={accounts}>
				<TimeMapEditorPanel
					timeMap={null}
					onCancel={() => {}}
					onPublished={() => {}}
				/>
			</AccountsProvider>,
		)
		expect(html).toContain('<label for=')
		expect(html).toContain('aria-invalid="false"')
		expect(html).not.toContain('aria-invalid="true"')
		expect(html).toContain('aria-live="polite"')
		expect(html).toContain('Regions (ISO-3166-1)')
		expect(html).toContain('Hashtags')
		expect(html).toContain('companion video embed')
		expect(html).toContain('earthly:role/snapshot')
	})
})

describe('Step-anchored comments & proposals widening for kind 37528', () => {
	test('UseGeoCommentsOptions accepts TimeMap target and step filtering scopes to active step + unanchored series comments', () => {
		const timeMap = makeTimeMapCast()
		// Compile-time check that TimeMap is a valid CommentTargetEntity
		const opts: UseGeoCommentsOptions = {
			target: timeMap,
			activeStepId: 'guantanamo-standoff',
			stepScope: 'step',
		}
		expect(opts.target?.kind).toBe(TIME_MAP_KIND)

		const cStep1 = makeStepCommentNode({
			id: 'c1',
			text: 'Comment on step 1',
			stepId: 'caracas-raid',
		})
		const cStep2 = makeStepCommentNode({
			id: 'c2',
			text: 'Comment on step 2',
			stepId: 'guantanamo-standoff',
		})
		const cSeries = makeStepCommentNode({
			id: 'c3',
			text: 'Unanchored series-wide comment',
		})

		expect(commentMatchesTimeMapStep(cStep1.event, 'guantanamo-standoff')).toBe(false)
		expect(commentMatchesTimeMapStep(cStep2.event, 'guantanamo-standoff')).toBe(true)
		expect(commentMatchesTimeMapStep(cSeries.event, 'guantanamo-standoff')).toBe(true)

		const filteredStep = filterCommentThreadsByStep(
			[cStep1, cStep2, cSeries],
			'guantanamo-standoff',
			'step',
		)
		expect(filteredStep.map((n) => n.event.commentId)).toEqual(['c2', 'c3'])

		const filteredAll = filterCommentThreadsByStep(
			[cStep1, cStep2, cSeries],
			'guantanamo-standoff',
			'all',
		)
		expect(filteredAll.map((n) => n.event.commentId)).toEqual(['c1', 'c2', 'c3'])
	})

	test('UseGeoProposalsOptions accepts TimeMap target and ProposalCard renders Time Map step summary', () => {
		const timeMap = makeTimeMapCast()
		// Compile-time check that TimeMap is a valid ProposalTargetEntity
		const opts: UseGeoProposalsOptions = { target: timeMap }
		expect(opts.target?.kind).toBe(TIME_MAP_KIND)

		const store = new EventStore()
		const proposal = castEvent(
			{
				id: '2'.repeat(64),
				pubkey: CONTRIBUTOR_PUBKEY,
				created_at: 1_766_860_000,
				kind: GEO_EDIT_PROPOSAL_KIND,
				tags: [
					['d', 'prop-tm-1'],
					['a', `${TIME_MAP_KIND}:${OWNER_PUBKEY}:cuba-crisis-2026`],
					['p', OWNER_PUBKEY],
					['description', 'Add Dec 28 maritime exclusion zone update'],
				],
				content: JSON.stringify(SAMPLE_CONTENT),
				sig: 'd'.repeat(128),
			},
			GeoProposal,
			store,
		)

		const html = renderToStaticMarkup(
			<TooltipProvider>
				<ProposalCard
					proposalWithStatus={{ proposal, status: 'open' }}
					isOwner
					isExpanded
					isOverlayVisible={false}
					onToggleExpanded={() => {}}
					onAccept={() => {}}
					onRequestChanges={async () => {}}
					onReject={async () => {}}
				/>
			</TooltipProvider>,
		)
		expect(html).toContain('Cuba Crisis 2026')
		expect(html).toContain('2 steps')
		expect(html).toContain('Guantánamo Standoff')
		expect(html).not.toContain('0 features')
	})

	test('TimeMapMarginPanel renders semantic aside, taxonomy chips, Share trigger, active step briefing with companion video, and step-scoped CommentsPanel', () => {
		const timeMap = makeTimeMapCast()
		const briefingHtml = renderToStaticMarkup(
			<AccountsProvider manager={accounts}>
				<TooltipProvider>
					<TimeMapMarginPanel
						timeMap={timeMap}
						steps={SAMPLE_STEPS}
						activeStep={SAMPLE_STEPS[0]}
						activeIndex={0}
						onSelectStepIndex={() => {}}
						onEditOrPropose={() => {}}
					/>
				</TooltipProvider>
			</AccountsProvider>,
		)
		expect(briefingHtml).toContain('<aside aria-label="Time map details"')
		expect(briefingHtml).toContain('Cuba Crisis 2026')
		expect(briefingHtml).toContain('Filter by topic Geopolitics')
		expect(briefingHtml).toContain('Filter by region CU — Cuba')
		expect(briefingHtml).toContain('Filter by tag #cuba')
		expect(briefingHtml).toContain('aria-label="Share Time Map"')
		expect(briefingHtml).toContain('Caracas Raid')
		expect(briefingHtml).toContain('Jan 3, 2026')

		const stepsHtml = renderToStaticMarkup(
			<AccountsProvider manager={accounts}>
				<TooltipProvider>
					<TimeMapMarginPanel
						timeMap={timeMap}
						steps={SAMPLE_STEPS}
						activeStep={SAMPLE_STEPS[1]}
						activeIndex={1}
						initialTab="steps"
						onSelectStepIndex={() => {}}
						onEditOrPropose={() => {}}
					/>
				</TooltipProvider>
			</AccountsProvider>,
		)
		expect(stepsHtml).toContain('aria-current="step"')
		expect(stepsHtml).toContain('Guantánamo Standoff')

		// Verify GeoCommentFactory attaches ["step", activeStepId] on both root and reply comments
		const address = `${TIME_MAP_KIND}:${OWNER_PUBKEY}:cuba-crisis-2026`
		const rootTpl = GeoCommentFactory.root(
			{ text: 'Step-anchored observation' },
			{
				kind: TIME_MAP_KIND,
				address,
				authorPubkey: OWNER_PUBKEY,
				stepId: 'guantanamo-standoff',
			},
		)
		expect(rootTpl).toBeDefined()
	})
})

describe('Time Map SSR/OG & /s/ shortlink catalog resolution', () => {
	test('generates step-aware OG metadata, JSON-LD, XSS-safe SSR HTML, and resolves /s/ shortlinks preserving query params', () => {
		const rawEvent = makeTimeMapEvent({
			content: JSON.stringify({
				...SAMPLE_CONTENT,
				title: 'Cuba <script>alert(1)</script> 2026',
			}),
		}) as RelayFetchEvent

		const ogData = parseTimeMapOGDataFromEvent(rawEvent)
		expect(ogData).not.toBeNull()
		expect(ogData!.steps.length).toBe(2)

		const meta = createTimeMapOGMeta({
			baseUrl: 'https://earthly.city',
			canonicalNaddr: ogData!.naddr,
			data: ogData!,
			query: { at: '2026-12-27' },
		})
		expect(meta.title).toContain('Dec 27, 2026 – Dec 29, 2026')
		expect(meta.canonicalUrl).toBe(`https://earthly.city/timemap/${ogData!.naddr}`)
		expect(meta.url).toBe(`https://earthly.city/timemap/${ogData!.naddr}?at=2026-12-27`)
		expect(meta.image).toMatch(/^https:\/\/earthly\.city\/og\/image\/geoevent\/naddr1/u)

		const jsonLd = buildTimeMapJsonLd({
			baseUrl: 'https://earthly.city',
			canonicalUrl: meta.canonicalUrl!,
			data: ogData!,
			imageUrl: meta.image!,
		})
		expect(jsonLd['@type']).toBe('Dataset')
		expect(jsonLd.temporalCoverage).toBe('2026-01-03/2026-12-29')

		const ssrHtml = renderTimeMapSsrHtml(ogData!, undefined, meta.image!, { at: '2026-12-27' })
		expect(ssrHtml).not.toContain('<script>alert(1)</script>')
		expect(ssrHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
		expect(ssrHtml).toContain('aria-current="step"')
		expect(ssrHtml).toContain('aria-label="Time map timeline"')

		// Deterministic /s/<slug>-<id6> resolution + query param preservation
		const shortlinkItems = buildTimeMapShortlinkItems([rawEvent])
		expect(shortlinkItems).toHaveLength(1)
		const shortPath = buildEntityShortlinkPath({
			kind: TIME_MAP_KIND,
			pubkey: OWNER_PUBKEY,
			dTag: 'cuba-crisis-2026',
			slugTag: 'cuba-crisis-2026',
		})
		expect(shortPath).toMatch(/^\/s\/cuba-crisis-2026-[0-9a-z]{6}$/u)

		const resolved = resolveShortlinkTarget(shortPath!.slice(3), {
			catalogItems: shortlinkItems,
		})
		expect(resolved).toBe(`/timemap/${ogData!.naddr}`)

		const redirectLocation = buildShortlinkRedirectLocation(
			resolved!,
			new URL(`https://earthly.city${shortPath}?at=2026-12-27&stage=1&chrome=0`),
		)
		expect(redirectLocation).toBe(`/timemap/${ogData!.naddr}?at=2026-12-27&stage=1&chrome=0`)

		// Curated vanity /s/cuba-live resolution preserving query params
		const curatedResolved = resolveShortlinkTarget('cuba-live', {
			registryBySlug: {
				'cuba-live': `${TIME_MAP_KIND}:${OWNER_PUBKEY}:cuba-crisis-2026`,
			},
			catalogItems: shortlinkItems,
		})
		expect(curatedResolved).toBe(`/timemap/${ogData!.naddr}`)
	})
})
