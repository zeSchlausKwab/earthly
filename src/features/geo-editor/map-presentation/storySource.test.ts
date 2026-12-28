import { describe, expect, test } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import { nip19, type NostrEvent } from 'nostr-tools'
import {
	deriveStoryPresentationAuthorization,
	MAP_PRESENTATION_VERSION,
	reduceStoryMarkdownViews,
	stringifyStoryViewMarkdownBlock,
	type MapPresentationMapSource,
	type MapPresentationTimeMapSource,
	type MapPresentationV1,
} from '@/lib/map-presentation'
import type { Article } from '@/lib/nostr/article'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { ARTICLE_KIND, GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map'
import {
	buildStoryTimeMapChildRequests,
	buildStoryTimeMapHref,
	buildStoryTimeMapRequests,
	hydrateStoryTimeMapPresentation,
	indexStoryTimeMaps,
	resolveRoutedStoryPresentation,
	resolveSnapshotLayerInputs,
	resolveStoryPresentationWithTimeMaps,
} from './storySource'

const pubkey = 'a'.repeat(64)
const otherPubkey = 'b'.repeat(64)
const story = { kind: ARTICLE_KIND, pubkey, dTag: 'field:notes', id: 'original' } as Article
const naddr = nip19.naddrEncode({ kind: ARTICLE_KIND, pubkey, identifier: story.dTag ?? '' })
const route = { focusType: 'story' as const, naddr }

const BASE_SOURCE = `${GEO_EVENT_KIND}:${pubkey}:cuba-base` as MapPresentationMapSource
const SNAP_1_SOURCE = `${GEO_EVENT_KIND}:${pubkey}:cuba-2026-01-03` as MapPresentationMapSource
const SNAP_2_SOURCE = `${GEO_EVENT_KIND}:${pubkey}:cuba-2026-12-27` as MapPresentationMapSource
const TM_SOURCE = `${TIME_MAP_KIND}:${pubkey}:cuba-crisis-2026` as MapPresentationTimeMapSource
const OTHER_TM_SOURCE = `${TIME_MAP_KIND}:${otherPubkey}:unreferenced` as MapPresentationTimeMapSource
const TM_NADDR = nip19.naddrEncode({
	kind: TIME_MAP_KIND,
	pubkey,
	identifier: 'cuba-crisis-2026',
})

function sampleTimeMapContent(): TimeMapContentV1 {
	return {
		modelVersion: MODEL_VERSION,
		version: 1,
		title: 'Cuba Crisis 2026',
		defaultLanding: 'latest',
		initialView: { center: [-79.5, 21.5], zoom: 5 },
		baseLayers: [
			{
				id: 'grid',
				source: BASE_SOURCE,
				visible: true,
				opacityMultiplier: 0.8,
				style: { strokeColor: '#224466' },
			},
		],
		steps: [
			{
				id: 'phase-1',
				at: '2026-01-03',
				label: 'Caracas Opening',
				layers: [{ id: 'snap-1', source: SNAP_1_SOURCE, visible: true, opacityMultiplier: 1 }],
				content: 'Phase 1.',
			},
			{
				id: 'phase-2',
				at: '2026-12-27',
				label: 'Guantánamo Standoff',
				layers: [{ id: 'snap-2', source: SNAP_2_SOURCE, visible: true, opacityMultiplier: 0.9 }],
				baseLayerOverrides: {
					grid: { visible: true, opacityMultiplier: 0.4 },
				},
				content: 'Phase 2.',
			},
		],
	}
}

function makeTimeMapEvent(
	overrides: Partial<NostrEvent> = {},
	content: TimeMapContentV1 = sampleTimeMapContent(),
): NostrEvent {
	return {
		id: '1'.repeat(64),
		kind: TIME_MAP_KIND,
		pubkey,
		created_at: 1_780_000_000,
		tags: [['d', 'cuba-crisis-2026']],
		content: JSON.stringify(content),
		sig: '0'.repeat(128),
		...overrides,
	}
}

function fakeDataset(
	datasetId: string,
	featureId: string,
	coords: [number, number],
	id = `ev-${datasetId}`,
): GeoDataset {
	const featureCollection: FeatureCollection = {
		type: 'FeatureCollection',
		features: [
			{
				type: 'Feature',
				id: featureId,
				properties: { name: featureId },
				geometry: { type: 'Point', coordinates: coords },
			},
		],
	}
	return {
		id,
		kind: GEO_EVENT_KIND,
		pubkey,
		datasetId,
		dTag: datasetId,
		created_at: 1_780_000_000,
		featureCollection,
		event: { id },
	} as unknown as GeoDataset
}

describe('route-owned Story presentation', () => {
	test('keeps the source when geometry inspection clears the Story inspector', () => {
		expect(resolveRoutedStoryPresentation(route, [story], story)).toBe(story)
		expect(resolveRoutedStoryPresentation(route, [story], null)).toBe(story)
	})

	test('matches relay-hinted addresses by exact kind, author and identifier', () => {
		const hinted = nip19.naddrEncode({
			kind: ARTICLE_KIND,
			pubkey,
			identifier: story.dTag ?? '',
			relays: ['wss://example.test'],
		})
		expect(resolveRoutedStoryPresentation({ ...route, naddr: hinted }, [story], null)).toBe(story)
		expect(
			resolveRoutedStoryPresentation(
				route,
				[{ ...story, pubkey: 'b'.repeat(64) } as Article],
				null,
			),
		).toBeNull()
		expect(
			resolveRoutedStoryPresentation(route, [{ ...story, dTag: 'other' } as Article], null),
		).toBeNull()
	})

	test('uses the latest inventory revision over the previously inspected one', () => {
		const replacement = { ...story, id: 'replacement' } as Article
		expect(resolveRoutedStoryPresentation(route, [replacement], story)).toBe(replacement)
	})

	test('only bridges an explicitly inspected Story with the same address', () => {
		expect(resolveRoutedStoryPresentation(route, [], story)).toBe(story)
		expect(
			resolveRoutedStoryPresentation(route, [], { ...story, dTag: 'other' } as Article),
		).toBeNull()
	})

	test('releases the source when leaving the Story route', () => {
		expect(
			resolveRoutedStoryPresentation({ ...route, focusType: 'none' }, [story], story),
		).toBeNull()
		expect(resolveRoutedStoryPresentation({ focusType: 'story' }, [story], story)).toBeNull()
		expect(
			resolveRoutedStoryPresentation({ ...route, naddr: 'invalid' }, [story], story),
		).toBeNull()
		const mapAddress = nip19.naddrEncode({
			kind: GEO_EVENT_KIND,
			pubkey,
			identifier: story.dTag ?? '',
		})
		expect(
			resolveRoutedStoryPresentation({ ...route, naddr: mapAddress }, [story], story),
		).toBeNull()
	})
})

describe('Story Time Map (37528) hydration and expansion', () => {
	const basePresentation: MapPresentationV1 = {
		version: MAP_PRESENTATION_VERSION,
		layers: [
			{
				id: 'story-cuba',
				source: TM_SOURCE,
				at: '2026-01-03',
				visible: true,
				opacityMultiplier: 0.5,
				style: { color: '#ff0000' },
			},
		],
	}
	const markdown = [
		`Follow nostr:${TM_NADDR}#at=2026-01-03 through the year.`,
		'',
		stringifyStoryViewMarkdownBlock({
			version: 1,
			type: 'view',
			id: 'view-dec',
			title: 'December standoff',
			display: 'cue',
			layers: { 'story-cuba': { at: '2026-12-27' } },
		}),
	].join('\n')

	test('indexes valid 37528 events deterministically by latest created_at then id', () => {
		const older = makeTimeMapEvent({ id: 'a'.repeat(64), created_at: 100 })
		const newer = makeTimeMapEvent(
			{ id: 'c'.repeat(64), created_at: 200 },
			{ ...sampleTimeMapContent(), title: 'Cuba Crisis Updated' },
		)
		const tieLower = makeTimeMapEvent({ id: 'b'.repeat(64), created_at: 200 })
		const invalid: NostrEvent = {
			...older,
			id: 'f'.repeat(64),
			created_at: 999,
			content: '{"bad":true}',
		}

		const indexed = indexStoryTimeMaps([older, tieLower, newer, invalid])
		expect(indexed.eventsBySource.get(TM_SOURCE)?.id).toBe('c'.repeat(64))
		expect(indexed.contentBySource.get(TM_SOURCE)?.title).toBe('Cuba Crisis Updated')
	})

	test('plans exact 37528 fetch requests and all child 37515 base + snapshot requests across earthly-view dates', () => {
		const authorization = deriveStoryPresentationAuthorization(markdown)
		const viewReduction = reduceStoryMarkdownViews(basePresentation, markdown)

		const tmRequests = buildStoryTimeMapRequests(markdown, basePresentation, authorization)
		expect(tmRequests).toEqual([
			{
				source: TM_SOURCE,
				filter: { kinds: [TIME_MAP_KIND], authors: [pubkey], '#d': ['cuba-crisis-2026'] },
			},
		])

		const content = sampleTimeMapContent()
		const childRequests = buildStoryTimeMapChildRequests({
			basePresentation,
			viewReduction,
			authorization,
			timeMaps: new Map([
				[TM_SOURCE, content],
				[OTHER_TM_SOURCE, content], // unauthorized -> must be ignored
			]),
		})
		// Base + Jan snapshot (opening) + Dec snapshot (earthly-view block)
		expect(childRequests.map((r) => r.source)).toEqual([
			BASE_SOURCE,
			SNAP_1_SOURCE,
			SNAP_2_SOURCE,
		])
		expect(childRequests.map((r) => r.filter)).toEqual([
			{ kinds: [GEO_EVENT_KIND], authors: [pubkey], '#d': ['cuba-base'] },
			{ kinds: [GEO_EVENT_KIND], authors: [pubkey], '#d': ['cuba-2026-01-03'] },
			{ kinds: [GEO_EVENT_KIND], authors: [pubkey], '#d': ['cuba-2026-12-27'] },
		])
	})

	test('hydrates 37528 layers across earthly-view dates, advancing snapshots and baseLayerOverrides', () => {
		const authorization = deriveStoryPresentationAuthorization(markdown)
		const viewReduction = reduceStoryMarkdownViews(basePresentation, markdown)
		const timeMaps = new Map([[TM_SOURCE, sampleTimeMapContent()]])

		// Opening state (`at: '2026-01-03'`) -> base + snap-1
		const opening = hydrateStoryTimeMapPresentation(
			{ status: 'valid', value: basePresentation, issues: [] },
			authorization,
			timeMaps,
		)
		expect(opening.unresolvedTimeMapLayers).toEqual([])
		expect(opening.resolvedTimeMaps[0]?.activeStep?.id).toBe('phase-1')
		expect(
			opening.presentation.status === 'valid'
				? opening.presentation.value.layers.map((l) => [l.id, l.source, l.opacityMultiplier])
				: [],
		).toEqual([
			['story-cuba:grid', BASE_SOURCE, 0.4], // 0.5 * 0.8
			['story-cuba:snap-1', SNAP_1_SOURCE, 0.5],
		])
		expect(opening.authorization.has(BASE_SOURCE)).toBe(true)
		expect(opening.authorization.has(SNAP_1_SOURCE)).toBe(true)

		// After scrolling into `view-dec` (`at: '2026-12-27'`) -> base (overridden 0.4 * 0.5 = 0.2) + snap-2
		const decState = viewReduction.snapshots[0]!.state
		const dec = hydrateStoryTimeMapPresentation(
			{
				status: 'valid',
				value: { version: MAP_PRESENTATION_VERSION, layers: decState.layers },
				issues: [],
			},
			authorization,
			timeMaps,
		)
		expect(dec.resolvedTimeMaps[0]?.activeStep?.id).toBe('phase-2')
		expect(
			dec.presentation.status === 'valid'
				? dec.presentation.value.layers.map((l) => [l.id, l.source, Number(l.opacityMultiplier.toFixed(2))])
				: [],
		).toEqual([
			['story-cuba:grid', BASE_SOURCE, 0.2], // 0.5 * 0.4 override
			['story-cuba:snap-2', SNAP_2_SOURCE, 0.45], // 0.5 * 0.9
		])
	})

	test('reports loading/missing Time Maps cleanly and refuses unauthorized 37528 layers', () => {
		const authorization = deriveStoryPresentationAuthorization(markdown)
		const loading = hydrateStoryTimeMapPresentation(
			{ status: 'valid', value: basePresentation, issues: [] },
			authorization,
			new Map(),
			{ timeMapEose: false },
		)
		expect(loading.unresolvedTimeMapLayers.map((l) => l.status)).toEqual(['loading'])

		const missing = hydrateStoryTimeMapPresentation(
			{ status: 'valid', value: basePresentation, issues: [] },
			authorization,
			new Map(),
			{ timeMapEose: true },
		)
		expect(missing.unresolvedTimeMapLayers.map((l) => l.status)).toEqual(['missing-source'])

		// Unauthorized Time Map stays unexpanded and never gains child authorization
		const unauth = hydrateStoryTimeMapPresentation(
			{
				status: 'valid',
				value: {
					version: MAP_PRESENTATION_VERSION,
					layers: [{ id: 'sneaky', source: OTHER_TM_SOURCE, visible: true, opacityMultiplier: 1 }],
				},
				issues: [],
			},
			authorization,
			new Map([[OTHER_TM_SOURCE, sampleTimeMapContent()]]),
		)
		expect(unauth.resolvedTimeMaps).toEqual([])
		expect(unauth.authorization.has(BASE_SOURCE)).toBe(false)
	})

	test('resolves 37528 layers into concrete GeoJSON FeatureCollections and inline figures across dates', () => {
		const authorization = deriveStoryPresentationAuthorization(markdown)
		const viewReduction = reduceStoryMarkdownViews(basePresentation, markdown)
		const tmEvent = makeTimeMapEvent()
		const dsBase = fakeDataset('cuba-base', 'grid-1', [-79.5, 21.5])
		const dsSnap1 = fakeDataset('cuba-2026-01-03', 'jan-1', [-66.9, 10.5])
		const dsSnap2 = fakeDataset('cuba-2026-12-27', 'dec-1', [-75.1, 19.9])

		const resolvedOpening = resolveStoryPresentationWithTimeMaps({
			presentation: { status: 'valid', value: basePresentation, issues: [] },
			authorization,
			timeMapEvents: [tmEvent],
			datasetEvents: [dsBase, dsSnap1, dsSnap2],
		})
		expect(
			resolvedOpening.layers.map((l) => [
				l.layer.id,
				l.status,
				l.featureCollection.features.map((f) => f.id),
			]),
		).toEqual([
			['story-cuba:grid', 'resolved', ['grid-1']],
			['story-cuba:snap-1', 'resolved', ['jan-1']],
		])

		// Inline figure snapshot showing December while main stage shows January
		const figureInputs = resolveSnapshotLayerInputs({
			carrierId: 'story:cuba',
			presentationAuthor: pubkey,
			state: viewReduction.snapshots[0]!.state,
			authorization,
			timeMaps: new Map([[TM_SOURCE, sampleTimeMapContent()]]),
			resolvedLayers: resolvedOpening.layers,
			childDatasets: [dsBase, dsSnap1, dsSnap2],
		})
		expect(figureInputs.map((i) => [i.layer.id, i.featureCollection.features.map((f) => f.id)])).toEqual([
			['story-cuba:grid', ['grid-1']],
			['story-cuba:snap-2', ['dec-1']],
		])
	})

	test('buildStoryTimeMapHref builds canonical /timemap/<naddr> URLs with optional at/step', () => {
		expect(buildStoryTimeMapHref({ address: TM_NADDR })).toBe(`/timemap/${TM_NADDR}`)
		expect(buildStoryTimeMapHref({ address: TM_NADDR, at: '2026-12-27' })).toBe(
			`/timemap/${TM_NADDR}?at=2026-12-27`,
		)
		expect(buildStoryTimeMapHref({ address: TM_NADDR, step: 'phase-2' })).toBe(
			`/timemap/${TM_NADDR}?step=phase-2`,
		)
	})
})
