import { describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, type NostrEvent } from 'nostr-tools'
import { extractSemanticStoryMapReferences } from '@/lib/map-presentation'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { eventStore } from '@/lib/nostr/store'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map'
import { serializeToText } from './GeoMentionExtension'
import type { GeoFeatureItem } from './GeoRichTextEditor'
import {
	entityEventToMentionItem,
	formatTimeMapStepPreview,
	MENTIONABLE_KINDS,
	mergeMentionItems,
	searchLoadedTimeMapMentions,
	searchMentionEntities,
	timeMapEventToMentionItems,
} from './mentionSearch'

const base = {
	id: 'a'.repeat(64),
	pubkey: 'b'.repeat(64),
	created_at: 1780000000,
	sig: '',
}

const SNAP_1 = `${GEO_EVENT_KIND}:${base.pubkey}:cuba-jan` as const
const SNAP_2 = `${GEO_EVENT_KIND}:${base.pubkey}:cuba-dec` as const
const SNAP_BCE = `${GEO_EVENT_KIND}:${base.pubkey}:ides` as const

function makeTimeMapEvent(
	overrides: Partial<NostrEvent> = {},
	contentOverrides: Partial<TimeMapContentV1> = {},
): NostrEvent {
	const content: TimeMapContentV1 = {
		modelVersion: MODEL_VERSION,
		version: 1,
		title: 'Cuba Crisis 2026',
		summary: 'Caribbean escalation timeline',
		steps: [
			{
				id: 'day-14',
				at: '2026-12-27',
				label: 'Guantánamo Standoff',
				layers: [{ id: 's2', source: SNAP_2, visible: true, opacityMultiplier: 1 }],
				content: 'Day 14 briefing.',
			},
			{
				id: 'opening',
				at: '2026-01-03',
				label: 'Caracas Opening',
				layers: [{ id: 's1', source: SNAP_1, visible: true, opacityMultiplier: 1 }],
				content: 'Opening briefing.',
			},
		],
		...contentOverrides,
	}
	return {
		...base,
		kind: TIME_MAP_KIND,
		content: JSON.stringify(content),
		tags: [
			['d', 'cuba-crisis-2026'],
			['L', 'earthly:topic'],
			['l', 'geopolitics', 'earthly:topic'],
			['t', 'caribbean'],
		],
		...overrides,
	}
}

describe('entityEventToMentionItem', () => {
	test('maps a story to an address-only mention item', () => {
		const event: NostrEvent = {
			...base,
			kind: 37520,
			content: JSON.stringify({ modelVersion: 'earthly/2', title: 'Danube Walk' }),
			tags: [['d', 'walk1']],
		}
		const item = entityEventToMentionItem(event)
		expect(item).not.toBeNull()
		expect(item?.name).toBe('Danube Walk')
		expect(item?.entityType).toBe('story')
		expect(item?.datasetName).toBe('Story')
		expect(item?.address).toStartWith('naddr1')
		expect(item?.featureId).toBeUndefined()
	})

	test('maps a dataset via content name', () => {
		const event: NostrEvent = {
			...base,
			kind: 37515,
			content: JSON.stringify({ type: 'FeatureCollection', name: 'Vienna Parks', features: [] }),
			tags: [['d', 'parks1']],
		}
		const item = entityEventToMentionItem(event)
		expect(item?.name).toBe('Vienna Parks')
		expect(item?.entityType).toBe('dataset')
	})

	test('maps a Time Map (kind 37528) to a whole Time Map mention item', () => {
		const event = makeTimeMapEvent()
		const item = entityEventToMentionItem(event)
		const expectedAddress = nip19.naddrEncode({
			kind: TIME_MAP_KIND,
			pubkey: base.pubkey,
			identifier: 'cuba-crisis-2026',
		})
		expect(item).toEqual({
			id: expectedAddress,
			name: 'Cuba Crisis 2026',
			address: expectedAddress,
			entityType: 'dataset',
			datasetName: 'Time Map',
			geometryType: 'Time Map',
		})
	})

	test('rejects non-mentionable kinds and missing d tags', () => {
		const beacon: NostrEvent = { ...base, kind: 37521, content: '{}', tags: [['d', 'b1']] }
		expect(entityEventToMentionItem(beacon)).toBeNull()

		const noD: NostrEvent = { ...base, kind: 37515, content: '{}', tags: [] }
		expect(entityEventToMentionItem(noD)).toBeNull()
	})

	test('falls back to d tag on unparseable content', () => {
		const event: NostrEvent = { ...base, kind: 37515, content: 'not json', tags: [['d', 'raw1']] }
		expect(entityEventToMentionItem(event)?.name).toBe('raw1')
	})
})

describe('Time Map ($) mention suggestions', () => {
	test('expands a Time Map into nostr:<naddr> plus chronological #at= step sub-items with date + label preview', () => {
		const event = makeTimeMapEvent(
			{},
			{
				steps: [
					{
						id: 'utc-evening',
						at: '2026-12-27T14:00Z',
						label: 'Evening Update',
						layers: [{ id: 's2', source: SNAP_2, visible: true, opacityMultiplier: 1 }],
						content: '',
					},
					{
						id: 'ides',
						at: '-0044-03-15',
						layers: [{ id: 'sb', source: SNAP_BCE, visible: true, opacityMultiplier: 1 }],
						content: '',
					},
					{
						id: 'jan-phase',
						at: '2026-01-03',
						end: '2026-01-10',
						label: 'Opening Phase',
						layers: [{ id: 's1', source: SNAP_1, visible: true, opacityMultiplier: 1 }],
						content: '',
					},
				],
			},
		)
		const naddr = nip19.naddrEncode({
			kind: TIME_MAP_KIND,
			pubkey: base.pubkey,
			identifier: 'cuba-crisis-2026',
		})

		const items = timeMapEventToMentionItems(event)
		expect(items).toHaveLength(4)

		// Whole Time Map first
		expect(items[0]).toMatchObject({
			name: 'Cuba Crisis 2026',
			address: naddr,
			datasetName: 'Time Map',
		})

		// Chronological order: BCE -> Jan 2026 range -> Dec 2026 UTC datetime
		expect(items[1]).toMatchObject({
			address: `${naddr}#at=-0044-03-15`,
			name: 'Mar 15, 44 BCE',
			datasetName: 'Time Map · Cuba Crisis 2026',
		})
		expect(items[2]).toMatchObject({
			address: `${naddr}#at=2026-01-03`,
			name: 'Jan 3, 2026 – Jan 10, 2026 · Opening Phase',
			datasetName: 'Time Map · Cuba Crisis 2026',
		})
		expect(items[3]).toMatchObject({
			address: `${naddr}#at=2026-12-27T14:00Z`,
			name: 'Dec 27, 2026, 14:00 UTC · Evening Update',
			datasetName: 'Time Map · Cuba Crisis 2026',
		})

		// Verify TipTap serialization produces exact `nostr:<naddr>` and `nostr:<naddr>#at=<step.at>`
		const serialized = serializeToText({
			type: 'doc',
			content: [
				{
					type: 'paragraph',
					content: [
						{ type: 'text', text: 'Series ' },
						{
							type: 'geoMention',
							attrs: { address: items[0]!.address, featureId: items[0]!.featureId },
						},
						{ type: 'text', text: ' and step ' },
						{
							type: 'geoMention',
							attrs: { address: items[3]!.address, featureId: items[3]!.featureId },
						},
					],
				},
			],
		})
		expect(serialized).toBe(`Series nostr:${naddr} and step nostr:${naddr}#at=2026-12-27T14:00Z`)
		expect(extractSemanticStoryMapReferences(serialized)).toEqual([
			{ address: naddr, featureId: undefined },
			{ address: naddr, featureId: undefined, at: '2026-12-27T14:00Z' },
		])
	})

	test('searches loaded Time Maps by title, step label, raw ISO date, and formatted date, deduplicating replaceable revisions', () => {
		const older = makeTimeMapEvent(
			{ id: '1'.repeat(64), created_at: 100 },
			{ title: 'Cuba Old Title' },
		)
		const newer = makeTimeMapEvent({ id: '2'.repeat(64), created_at: 200 })
		const malformed: NostrEvent = {
			...base,
			id: '3'.repeat(64),
			kind: TIME_MAP_KIND,
			content: '{"broken":true}',
			tags: [['d', 'broken']],
		}

		// Matching by Time Map title returns whole + all steps chronologically
		const byTitle = searchLoadedTimeMapMentions('cuba', [older, newer, malformed])
		expect(byTitle.map((item) => item.name)).toEqual([
			'Cuba Crisis 2026',
			'Jan 3, 2026 · Caracas Opening',
			'Dec 27, 2026 · Guantánamo Standoff',
		])

		// Matching by step label returns whole Time Map + only the matching step
		const byLabel = searchLoadedTimeMapMentions('guantánamo', [newer])
		expect(byLabel.map((item) => item.name)).toEqual([
			'Cuba Crisis 2026',
			'Dec 27, 2026 · Guantánamo Standoff',
		])

		// Matching by raw ISO date or formatted date works
		const byRawDate = searchLoadedTimeMapMentions('2026-01-03', [newer])
		expect(byRawDate.map((item) => item.name)).toEqual([
			'Cuba Crisis 2026',
			'Jan 3, 2026 · Caracas Opening',
		])
		const byFormattedDate = searchLoadedTimeMapMentions('Dec 27', [newer])
		expect(byFormattedDate.map((item) => item.name)).toEqual([
			'Cuba Crisis 2026',
			'Dec 27, 2026 · Guantánamo Standoff',
		])
	})

	test('searchMentionEntities merges loaded Time Maps with relay results and survives relay failure', async () => {
		const loaded = makeTimeMapEvent()
		let capturedKinds: number[] = []
		const relayStory: NostrEvent = {
			...base,
			id: '9'.repeat(64),
			kind: 37520,
			content: JSON.stringify({ modelVersion: MODEL_VERSION, title: 'Cuba Briefing Story' }),
			tags: [['d', 'cuba-briefing']],
		}

		const merged = await searchMentionEntities('cuba', {
			loadedTimeMaps: [loaded],
			searchRelay: async (_query, opts) => {
				capturedKinds = opts.kinds
				// Returning the same Time Map again from relay must not duplicate entries
				return [loaded, relayStory]
			},
		})
		expect(capturedKinds).toEqual(MENTIONABLE_KINDS)
		expect(capturedKinds).toContain(TIME_MAP_KIND)
		expect(merged.map((item) => item.name)).toEqual([
			'Cuba Crisis 2026',
			'Jan 3, 2026 · Caracas Opening',
			'Dec 27, 2026 · Guantánamo Standoff',
			'Cuba Briefing Story',
		])

		// Offline/failed relay still serves loaded Time Maps + step sub-items
		const offline = await searchMentionEntities('cuba', {
			loadedTimeMaps: [loaded],
			searchRelay: async () => {
				throw new Error('relay offline')
			},
		})
		expect(offline.map((item) => item.name)).toEqual([
			'Cuba Crisis 2026',
			'Jan 3, 2026 · Caracas Opening',
			'Dec 27, 2026 · Guantánamo Standoff',
		])
	})

	test('formatTimeMapStepPreview handles date-only and labeled steps', () => {
		expect(formatTimeMapStepPreview({ at: '1618' })).toBe('1618')
		expect(formatTimeMapStepPreview({ at: '1618-05', label: 'Bohemian Revolt' })).toBe(
			'May 1618 · Bohemian Revolt',
		)
	})

	test('reads loaded kind-37528 Time Maps from eventStore by default', () => {
		const sk = generateSecretKey()
		const pubkey = getPublicKey(sk)
		const snap = `${GEO_EVENT_KIND}:${pubkey}:store-snap` as const
		const signed = finalizeEvent(
			{
				kind: TIME_MAP_KIND,
				created_at: 1_780_000_000,
				tags: [['d', 'store-loaded-timemap']],
				content: JSON.stringify({
					modelVersion: MODEL_VERSION,
					version: 1,
					title: 'Baltic Cables 2026',
					steps: [
						{
							id: 'cut-1',
							at: '2026-11-18',
							label: 'First Outage',
							layers: [{ id: 's1', source: snap, visible: true, opacityMultiplier: 1 }],
							content: '',
						},
					],
				} satisfies TimeMapContentV1),
			},
			sk,
		)
		eventStore.add(signed)
		try {
			const results = searchLoadedTimeMapMentions('baltic')
			const expectedNaddr = nip19.naddrEncode({
				kind: TIME_MAP_KIND,
				pubkey,
				identifier: 'store-loaded-timemap',
			})
			expect(results.map((item) => [item.name, item.address])).toEqual([
				['Baltic Cables 2026', expectedNaddr],
				['Nov 18, 2026 · First Outage', `${expectedNaddr}#at=2026-11-18`],
			])
		} finally {
			eventStore.remove(signed.id)
		}
	})
})

describe('mergeMentionItems', () => {
	const item = (id: string, address: string, featureId?: string): GeoFeatureItem => ({
		id,
		name: id,
		address,
		featureId,
	})

	test('local first, relay deduped by address+featureId, capped', () => {
		const local = [item('l1', 'naddr1aaa'), item('l2', 'naddr1bbb')]
		const relay = [item('r1', 'naddr1bbb'), item('r2', 'naddr1ccc')]
		const merged = mergeMentionItems(local, relay)
		expect(merged.map((m) => m.id)).toEqual(['l1', 'l2', 'r2'])

		const many = Array.from({ length: 20 }, (_, i) => item(`r${i}`, `naddr1x${i}`))
		expect(mergeMentionItems(local, many, 10)).toHaveLength(10)
	})

	test('a loaded feature does not swallow the relay dataset-level mention', () => {
		// Local feature mention shares the dataset naddr but has a featureId;
		// the relay's address-only dataset mention must still appear.
		const local = [item('feat', 'naddr1aaa', 'stephansdom')]
		const relay = [item('dataset', 'naddr1aaa')]
		const merged = mergeMentionItems(local, relay)
		expect(merged.map((m) => m.id)).toEqual(['feat', 'dataset'])
	})

	test('keeps whole Time Map and its #at= step sub-items distinct', () => {
		const local = [item('whole', 'naddr1tm')]
		const relay = [
			item('whole-dup', 'naddr1tm'),
			item('step-1', 'naddr1tm#at=2026-01-03'),
			item('step-2', 'naddr1tm#at=2026-12-27'),
		]
		const merged = mergeMentionItems(local, relay)
		expect(merged.map((m) => m.id)).toEqual(['whole', 'step-1', 'step-2'])
	})
})
