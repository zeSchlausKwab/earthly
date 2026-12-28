import { describe, expect, test } from 'bun:test'
import { EventStore } from 'applesauce-core'
import type { NostrEvent } from 'applesauce-core/helpers/event'
import { finalizeEvent, generateSecretKey, nip19 } from 'nostr-tools'
import { ARTICLE_KIND, GEO_EVENT_KIND, MAP_CONTEXT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	collectTimeMapReferencedAddresses,
	getTimeMapContent,
	getTimeMapRegions,
	getTimeMapRoles,
	getTimeMapSteps,
	getTimeMapTaxonomy,
	getTimeMapTopics,
	isTimeMap,
	isValidTimeMapContent,
	TimeMap,
	TimeMapCast,
	TimeMapFactory,
	type TimeMapContentV1,
} from '.'

const AUTHOR = 'a'.repeat(64)
const BASE_MAP = `${GEO_EVENT_KIND}:${AUTHOR}:cuba-base` as const
const SNAP_JAN = `${GEO_EVENT_KIND}:${AUTHOR}:cuba-2026-01-03` as const
const SNAP_DEC = `${GEO_EVENT_KIND}:${AUTHOR}:cuba-2026-12-27` as const
const STORY_COORD = `${ARTICLE_KIND}:${AUTHOR}:caribbean-briefing`
const ATLAS_COORD = `${MAP_CONTEXT_KIND}:${AUTHOR}:caribbean-atlas`
const OTHER_TM_COORD = `${TIME_MAP_KIND}:${AUTHOR}:venezuela-2026`

const STORY_NADDR = nip19.naddrEncode({
	kind: ARTICLE_KIND,
	pubkey: AUTHOR,
	identifier: 'caribbean-briefing',
})
const OTHER_TM_NADDR = nip19.naddrEncode({
	kind: TIME_MAP_KIND,
	pubkey: AUTHOR,
	identifier: 'venezuela-2026',
})

function signTemplate(template: Omit<NostrEvent, 'id' | 'pubkey' | 'sig'>): NostrEvent {
	return {
		...template,
		id: '1'.repeat(64),
		pubkey: AUTHOR,
		sig: '2'.repeat(128),
	}
}

function makeSampleContent(): TimeMapContentV1 {
	return {
		modelVersion: MODEL_VERSION,
		version: 1,
		title: 'Cuba Crisis 2026',
		summary: 'Daily situational timeline across the Caribbean.',
		image: 'https://cdn.example/cuba-cover.jpg',
		defaultLanding: 'latest',
		initialView: { center: [-79.5, 21.5], zoom: 5.5 },
		baseLayers: [
			{
				id: 'base-grid',
				source: BASE_MAP,
				visible: true,
				opacityMultiplier: 0.85,
			},
		],
		steps: [
			{
				id: 'day-14',
				at: '2026-12-27',
				label: 'Day 14 · Guantánamo Standoff',
				layers: [
					{
						id: 'snap-dec',
						source: SNAP_DEC,
						visible: true,
						opacityMultiplier: 1,
					},
				],
				baseLayerOverrides: {
					'base-grid': { opacityMultiplier: 0.4 },
				},
				camera: { center: [-75.1, 19.9], zoom: 8 },
				content: `Related story nostr:${STORY_NADDR} and series nostr:${OTHER_TM_NADDR}#at=2026-01-03.`,
			},
			{
				id: 'caracas-raid',
				at: '2026-01-03',
				end: '2026-01-05',
				label: 'Caracas Opening Phase',
				layers: [
					{
						id: 'snap-jan',
						source: SNAP_JAN,
						visible: true,
						opacityMultiplier: 1,
					},
				],
				content: `\`\`\`\nnostr:${STORY_NADDR}\n\`\`\`\nInitial buildup.`,
			},
		],
	}
}

describe('TimeMap (kind 37528) guard & validation', () => {
	test('accepts a valid Time Map event and rejects invalid/malformed variants without throwing', async () => {
		const valid = await TimeMapFactory.create(makeSampleContent()).sign(signTemplate)
		expect(isTimeMap(valid)).toBe(true)

		// Wrong kind
		expect(isTimeMap({ ...valid, kind: ARTICLE_KIND })).toBe(false)
		// Missing or empty d tag
		expect(isTimeMap({ ...valid, tags: valid.tags.filter((t) => t[0] !== 'd') })).toBe(false)
		expect(isTimeMap({ ...valid, tags: [['d', '']] })).toBe(false)
		// Malformed JSON
		expect(isTimeMap({ ...valid, content: '{not-json' })).toBe(false)
		// Stale modelVersion
		expect(
			isTimeMap({
				...valid,
				content: JSON.stringify({ ...makeSampleContent(), modelVersion: 'earthly/1' }),
			}),
		).toBe(false)
		// Wrong content schema version
		expect(
			isTimeMap({
				...valid,
				content: JSON.stringify({ ...makeSampleContent(), version: 2 }),
			}),
		).toBe(false)
		// Invalid calendar timestamp in step (Feb 30)
		const badDate = makeSampleContent()
		expect(
			isValidTimeMapContent({
				...badDate,
				steps: [{ ...badDate.steps[0]!, at: '2026-02-30' }],
			}),
		).toBe(false)
		// end earlier than at
		expect(
			isValidTimeMapContent({
				...badDate,
				steps: [{ ...badDate.steps[0]!, at: '2026-12-27', end: '2026-12-20' }],
			}),
		).toBe(false)
		// Duplicate step ids
		expect(
			isValidTimeMapContent({
				...badDate,
				steps: [badDate.steps[0]!, { ...badDate.steps[1]!, id: badDate.steps[0]!.id }],
			}),
		).toBe(false)
		// Nested 37528 inside Time Map's own baseLayers is rejected
		expect(
			isValidTimeMapContent({
				...badDate,
				baseLayers: [{ id: 'nested', source: OTHER_TM_COORD, visible: true, opacityMultiplier: 1 }],
			}),
		).toBe(false)
	})
})

describe('TimeMapFactory', () => {
	test('create() stamps modelVersion/version, sorts steps, mirrors all a tags, and sets discovery tags', async () => {
		const signed = await TimeMapFactory.create(makeSampleContent())
			.dTag('cuba-crisis-2026')
			.slug('Cuba Crisis 2026')
			.hashtags(['cuba', 'caribbean', 'energy-grid'])
			.labels(['infrastructure'])
			.bbox([-85, 19, -74, 24])
			.geohash([-79.5, 21.5])
			.contextRefs([ATLAS_COORD])
			.images([{ url: 'https://cdn.example/cuba-cover.jpg', type: 'image/jpeg', alt: 'Cuba map' }])
			.sign(signTemplate)

		expect(signed.kind).toBe(TIME_MAP_KIND)
		expect(isTimeMap(signed)).toBe(true)

		const parsed = getTimeMapContent(signed)
		expect(parsed.modelVersion).toBe(MODEL_VERSION)
		expect(parsed.version).toBe(1)
		// Steps sorted chronologically on create
		expect(parsed.steps.map((s) => s.id)).toEqual(['caracas-raid', 'day-14'])

		// Mirrored `a` tags: baseLayers + step.layers + inline Markdown mentions (deduplicated)
		const aTags = signed.tags
			.filter((t) => t[0] === 'a')
			.map((t) => t[1])
			.filter((v): v is string => typeof v === 'string')
		expect(aTags).toEqual([BASE_MAP, SNAP_JAN, SNAP_DEC, STORY_COORD, OTHER_TM_COORD])
		expect(collectTimeMapReferencedAddresses(parsed)).toEqual(aTags)

		// Cast round-trip
		expect(TimeMap).toBe(TimeMapCast)
		const cast = new TimeMapCast(signed, undefined as never)
		expect(cast.dTag).toBe('cuba-crisis-2026')
		expect(cast.timeMapId).toBe('cuba-crisis-2026')
		expect(cast.coordinate).toBe(`${TIME_MAP_KIND}:${AUTHOR}:cuba-crisis-2026`)
		expect(cast.timeMapCoordinate).toBe(`${TIME_MAP_KIND}:${AUTHOR}:cuba-crisis-2026`)
		expect(cast.slug).toBe('cuba-crisis-2026')
		expect(cast.title).toBe('Cuba Crisis 2026')
		expect(cast.defaultLanding).toBe('latest')
		expect(cast.steps.map((s) => s.id)).toEqual(['caracas-raid', 'day-14'])
		expect(cast.resolveStep()?.id).toBe('day-14')
		expect(cast.resolveStep({ at: '2026-01' })?.id).toBe('caracas-raid')
		expect(cast.hashtags).toEqual(['cuba', 'caribbean', 'energy-grid'])
		expect(cast.labels).toEqual(['infrastructure'])
		expect(cast.boundingBox).toEqual([-85, 19, -74, 24])
		expect(cast.geohash).toBeTruthy()
		expect(cast.contextReferences).toEqual([ATLAS_COORD])
		expect(cast.referencedAddresses).toEqual(aTags)
		expect(cast.primaryImage?.url).toBe('https://cdn.example/cuba-cover.jpg')
	})

	test('modify() preserves d-tag lineage, bumps created_at, and re-mirrors a tags on .timeMap()', async () => {
		const secret = generateSecretKey()
		const initial = await TimeMapFactory.create(makeSampleContent())
			.dTag('cuba-crisis-2026')
			.sign((template) =>
				finalizeEvent({ ...template, created_at: Math.floor(Date.now() / 1000) + 60 }, secret),
			)
		if (!isTimeMap(initial)) throw new Error('expected valid TimeMap')

		// Remove the second step (drops SNAP_DEC, STORY_COORD, OTHER_TM_COORD from mirrored `a` tags)
		const keptStep = getTimeMapSteps(initial)[0]!
		const updated = await TimeMapFactory.modify(initial)
			.timeMap({
				title: 'Cuba Crisis 2026 (Revised)',
				steps: [keptStep],
			})
			.sign((template) => finalizeEvent(template, secret))

		expect(updated.created_at).toBe(initial.created_at + 1)
		expect(updated.tags).toContainEqual(['d', 'cuba-crisis-2026'])
		expect(updated.tags.filter((t) => t[0] === 'a').map((t) => t[1])).toEqual([BASE_MAP, SNAP_JAN])

		const store = new EventStore()
		store.add(initial)
		store.add(updated)
		expect(store.getReplaceable(TIME_MAP_KIND, initial.pubkey, 'cuba-crisis-2026')?.id).toBe(
			updated.id,
		)
	})

	test('round-trips topics, regions, roles, labels, and normalized hashtags through TimeMapFactory + TimeMapCast', async () => {
		const signed = await TimeMapFactory.create(makeSampleContent())
			.dTag('cuba-crisis-2026')
			.labels(['boundary'])
			.topics(['geopolitics', 'osint', 'energy'])
			.regions(['cu', 'us', 've'])
			.roles(['snapshot'])
			.hashtags(['#Cuba', 'Caribbean Sea', 'osint', 'cu', 'energy-grid'])
			.sign(signTemplate)

		expect(getTimeMapTopics(signed)).toEqual(['geopolitics', 'osint', 'energy'])
		expect(getTimeMapRegions(signed)).toEqual(['CU', 'US', 'VE'])
		expect(getTimeMapRoles(signed)).toEqual(['snapshot'])
		expect(getTimeMapTaxonomy(signed)).toEqual({
			categories: ['boundary'],
			topics: ['geopolitics', 'osint', 'energy'],
			regions: ['CU', 'US', 'VE'],
			roles: ['snapshot'],
			hashtags: ['cuba', 'caribbean-sea', 'energy-grid'],
		})

		const cast = new TimeMapCast(signed, undefined as never)
		expect(cast.labels).toEqual(['boundary'])
		expect(cast.topics).toEqual(['geopolitics', 'osint', 'energy'])
		expect(cast.regions).toEqual(['CU', 'US', 'VE'])
		expect(cast.roles).toEqual(['snapshot'])
		expect(cast.hashtags).toEqual(['cuba', 'caribbean-sea', 'energy-grid'])
		expect(cast.taxonomy).toEqual({
			categories: ['boundary'],
			topics: ['geopolitics', 'osint', 'energy'],
			regions: ['CU', 'US', 'VE'],
			roles: ['snapshot'],
			hashtags: ['cuba', 'caribbean-sea', 'energy-grid'],
		})
	})

	test('refuses to sign a Time Map that still references local drafts', async () => {
		const withLocalLayer = TimeMapFactory.create({
			title: 'Draft Leak',
			steps: [
				{
					id: 'step-1',
					at: '2026-12-27',
					layers: [
						{
							id: 'local',
							source: { kind: 'local-map', workspaceId: 'ws-1' },
							visible: true,
							opacityMultiplier: 1,
						},
					],
					content: 'Draft',
				},
			],
		})
		await expect(withLocalLayer.sign(signTemplate)).rejects.toThrow(/local/i)
	})
})
