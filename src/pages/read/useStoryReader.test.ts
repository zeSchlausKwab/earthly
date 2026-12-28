import { describe, expect, test } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import { nip19, type NostrEvent } from 'nostr-tools'
import {
	MAP_PRESENTATION_VERSION,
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
import { installEarthlyNavigator } from '@/router/navigation'
import { navigateToStoryTimeMap } from './ReadRoute'
import {
	decodeStoryAddress,
	planStoryReaderTimeMapHydration,
	resolveStoryReaderRelays,
	resolveStoryReaderViewLayers,
} from './useStoryReader'

const PK = '11'.repeat(32)
const BASE_SOURCE = `${GEO_EVENT_KIND}:${PK}:cuba-base` as MapPresentationMapSource
const SNAP_JAN = `${GEO_EVENT_KIND}:${PK}:cuba-jan` as MapPresentationMapSource
const SNAP_JUN = `${GEO_EVENT_KIND}:${PK}:cuba-jun` as MapPresentationMapSource
const SNAP_DEC = `${GEO_EVENT_KIND}:${PK}:cuba-dec` as MapPresentationMapSource
const TM_SOURCE = `${TIME_MAP_KIND}:${PK}:cuba-crisis-2026` as MapPresentationTimeMapSource
const TM_NADDR = nip19.naddrEncode({
	kind: TIME_MAP_KIND,
	pubkey: PK,
	identifier: 'cuba-crisis-2026',
})

function makeFakeDataset(
	datasetId: string,
	featureId: string,
	coords: [number, number],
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
		id: `ev-${datasetId}`,
		kind: GEO_EVENT_KIND,
		pubkey: PK,
		datasetId,
		dTag: datasetId,
		created_at: 1_780_000_000,
		featureCollection,
		event: { id: `ev-${datasetId}` },
	} as unknown as GeoDataset
}

function makeFakeStoryWithTimeMap(): Article {
	const presentation: MapPresentationV1 = {
		version: MAP_PRESENTATION_VERSION,
		initialView: { center: [-79.5, 21.5], zoom: 5 },
		layers: [
			{
				id: 'cuba-series',
				source: TM_SOURCE,
				at: '2026-01-03',
				visible: true,
				opacityMultiplier: 1,
			},
		],
	}
	const markdown = [
		`Opening with nostr:${TM_NADDR}#at=2026-01-03.`,
		'',
		stringifyStoryViewMarkdownBlock({
			version: 1,
			type: 'view',
			id: 'view-summer',
			title: 'June Maritime Build-up',
			display: 'cue',
			layers: { 'cuba-series': { at: '2026-06-15' } },
		}),
		'',
		'Summer developments.',
		'',
		stringifyStoryViewMarkdownBlock({
			version: 1,
			type: 'view',
			id: 'view-winter',
			title: 'December Standoff',
			display: 'both',
			layers: { 'cuba-series': { step: 'day-14', opacityMultiplier: 0.7 } },
		}),
	].join('\n')

	const articleContent = {
		modelVersion: MODEL_VERSION,
		title: 'Cuba 2026 Narrative',
		content: markdown,
		presentation,
	}
	const rawEvent: NostrEvent = {
		id: 'a'.repeat(64),
		kind: ARTICLE_KIND,
		pubkey: PK,
		created_at: 1_780_000_100,
		tags: [
			['d', 'cuba-2026-story'],
			['a', TM_SOURCE],
		],
		content: JSON.stringify(articleContent),
		sig: '0'.repeat(128),
	}
	return {
		id: rawEvent.id,
		kind: ARTICLE_KIND,
		pubkey: PK,
		dTag: 'cuba-2026-story',
		created_at: rawEvent.created_at,
		event: rawEvent,
		article: articleContent,
	} as unknown as Article
}

function makeTimeMapEvent(): NostrEvent {
	const content: TimeMapContentV1 = {
		modelVersion: MODEL_VERSION,
		version: 1,
		title: 'Cuba Crisis 2026',
		defaultLanding: 'latest',
		baseLayers: [{ id: 'base', source: BASE_SOURCE, visible: true, opacityMultiplier: 0.8 }],
		steps: [
			{
				id: 'opening',
				at: '2026-01-03',
				label: 'Caracas Opening',
				layers: [{ id: 'snap-jan', source: SNAP_JAN, visible: true, opacityMultiplier: 1 }],
				content: 'Jan.',
			},
			{
				id: 'summer',
				at: '2026-06-15',
				label: 'Summer Patrols',
				layers: [{ id: 'snap-jun', source: SNAP_JUN, visible: true, opacityMultiplier: 1 }],
				content: 'Jun.',
			},
			{
				id: 'day-14',
				at: '2026-12-27',
				label: 'Guantánamo Standoff',
				layers: [{ id: 'snap-dec', source: SNAP_DEC, visible: true, opacityMultiplier: 1 }],
				baseLayerOverrides: { base: { opacityMultiplier: 0.5 } },
				content: 'Dec.',
			},
		],
	}
	return {
		id: 'b'.repeat(64),
		kind: TIME_MAP_KIND,
		pubkey: PK,
		created_at: 1_780_000_050,
		tags: [['d', 'cuba-crisis-2026']],
		content: JSON.stringify(content),
		sig: '0'.repeat(128),
	}
}

describe('canonical Story reader address', () => {
	test('decodes one exact kind-37520 coordinate and keeps WebSocket hints', () => {
		const naddr = nip19.naddrEncode({
			kind: ARTICLE_KIND,
			pubkey: PK,
			identifier: 'western-front',
			relays: ['wss://relay.example', 'https://not-a-relay.example'],
		})
		expect(decodeStoryAddress(naddr)).toEqual({
			naddr,
			pubkey: PK,
			identifier: 'western-front',
			relays: ['wss://relay.example'],
		})
	})

	test('rejects malformed and wrong-kind addresses', () => {
		expect(decodeStoryAddress('not-an-naddr')).toBeNull()
		expect(
			decodeStoryAddress(
				nip19.naddrEncode({
					kind: GEO_EVENT_KIND,
					pubkey: '22'.repeat(32),
					identifier: 'a-map',
				}),
			),
		).toBeNull()
	})

	test('uses allowed hints first but always retains configured content relays', () => {
		expect(
			resolveStoryReaderRelays(
				{ relays: ['wss://hint.example', 'wss://blocked.example'] },
				['wss://content.example', 'wss://hint.example'],
				(relay) => relay !== 'wss://blocked.example',
			),
		).toEqual(['wss://hint.example', 'wss://content.example'])
	})
})

describe('Story reader Time Map hydration across multiple earthly-view dates', () => {
	test('plans 37528 Time Map fetch and hydrates all child 37515 base/snapshot Maps across every view date', () => {
		const story = makeFakeStoryWithTimeMap()

		// Stage 1: before 37528 event arrives, plan exact 37528 subscription
		const stage1 = planStoryReaderTimeMapHydration(story, [])
		expect(stage1.timeMapFilters).toEqual([
			{ kinds: [TIME_MAP_KIND], authors: [PK], '#d': ['cuba-crisis-2026'] },
		])
		expect(stage1.childSourceFilters).toEqual([])

		// Stage 2: once 37528 arrives, plan exact child 37515 filters for base + all 3 snapshots
		const tmEvent = makeTimeMapEvent()
		const stage2 = planStoryReaderTimeMapHydration(story, [tmEvent])
		expect(stage2.timeMaps.get(TM_SOURCE)?.title).toBe('Cuba Crisis 2026')
		expect(stage2.childSourceFilters).toEqual([
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-base'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-jan'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-jun'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-dec'] },
		])
	})

	test('resolves concrete 37515 layers as the reader scrolls across earthly-view blocks advancing at/step', () => {
		const story = makeFakeStoryWithTimeMap()
		const tmEvent = makeTimeMapEvent()
		const datasets = [
			makeFakeDataset('cuba-base', 'base-grid', [-79.5, 21.5]),
			makeFakeDataset('cuba-jan', 'jan-event', [-66.9, 10.5]),
			makeFakeDataset('cuba-jun', 'jun-patrol', [-77.2, 22.1]),
			makeFakeDataset('cuba-dec', 'dec-standoff', [-75.1, 19.9]),
		]

		// Opening state (`at: '2026-01-03'`)
		const opening = resolveStoryReaderViewLayers({
			story,
			viewIndex: null,
			timeMapEvents: [tmEvent],
			datasetEvents: datasets,
		})
		expect(
			opening.layers.map((l) => [
				l.layer.id,
				l.status,
				l.featureCollection.features.map((f) => f.id),
			]),
		).toEqual([
			['cuba-series:base', 'resolved', ['base-grid']],
			['cuba-series:snap-jan', 'resolved', ['jan-event']],
		])

		// Scrolling to earthly-view #0 (`at: '2026-06-15'`)
		const summer = resolveStoryReaderViewLayers({
			story,
			viewIndex: 0,
			timeMapEvents: [tmEvent],
			datasetEvents: datasets,
		})
		expect(
			summer.layers.map((l) => [
				l.layer.id,
				l.status,
				l.featureCollection.features.map((f) => f.id),
			]),
		).toEqual([
			['cuba-series:base', 'resolved', ['base-grid']],
			['cuba-series:snap-jun', 'resolved', ['jun-patrol']],
		])

		// Scrolling to earthly-view #1 (`step: 'day-14'`, `opacityMultiplier: 0.7`, base override `0.5`)
		const winter = resolveStoryReaderViewLayers({
			story,
			viewIndex: 1,
			timeMapEvents: [tmEvent],
			datasetEvents: datasets,
		})
		expect(
			winter.layers.map((l) => [
				l.layer.id,
				l.status,
				l.featureCollection.features.map((f) => f.id),
				Number(l.layer.opacityMultiplier.toFixed(2)),
			]),
		).toEqual([
			['cuba-series:base', 'resolved', ['base-grid'], 0.35], // 0.7 * 0.5
			['cuba-series:snap-dec', 'resolved', ['dec-standoff'], 0.7],
		])
	})

	test('ReadRoute inline Time Map chip navigation routes smoothly to /timemap/<naddr> with ?at= / ?step=', () => {
		const navigated: string[] = []
		const uninstall = installEarthlyNavigator((href) => {
			navigated.push(href)
		})
		try {
			navigateToStoryTimeMap({ address: TM_NADDR, href: `/timemap/${TM_NADDR}` })
			navigateToStoryTimeMap({
				address: TM_NADDR,
				at: '2026-12-27',
				href: `/timemap/${TM_NADDR}?at=2026-12-27`,
			})
			navigateToStoryTimeMap({
				address: TM_NADDR,
				step: 'day-14',
				href: `/timemap/${TM_NADDR}?step=day-14`,
			})
			expect(navigated).toEqual([
				`/timemap/${TM_NADDR}`,
				`/timemap/${TM_NADDR}?at=2026-12-27`,
				`/timemap/${TM_NADDR}?step=day-14`,
			])
		} finally {
			uninstall()
		}
	})
})
