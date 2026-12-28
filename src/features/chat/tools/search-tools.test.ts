import { describe, expect, test } from 'bun:test'
import type { NostrEvent } from 'nostr-tools'
import {
	bboxFromFeatureCollection,
	buildEntitySearchQuery,
	compactEntity,
	filterSearchEvents,
	parseBboxArg,
	parseEntityTypes,
	parseStringList,
} from './search-tools'
import { buildSearchString } from '@/lib/search'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { setHashtags, setRegions, setRoles, setTopics } from '@/lib/nostr/tags'

describe('search-tools arg parsing', () => {
	test('parseEntityTypes defaults to all six kinds including TIME_MAP_KIND (37528)', () => {
		expect(parseEntityTypes(undefined).sort()).toEqual([37515, 37518, 37520, 37521, 37522, 37528])
	})

	test('parseEntityTypes maps names and time-map/timemap aliases to kinds', () => {
		expect(parseEntityTypes(['sighting', 'beacon']).sort()).toEqual([37521, 37522])
		expect(parseEntityTypes(['time-map'])).toEqual([TIME_MAP_KIND])
		expect(parseEntityTypes(['timemap', 'time-map'])).toEqual([TIME_MAP_KIND])
	})

	test('parseEntityTypes rejects unknown names', () => {
		expect(() => parseEntityTypes(['radio-station'])).toThrow()
	})

	test('parseBboxArg validates shape', () => {
		expect(parseBboxArg([16.1, 48.1, 16.7, 48.4])).toEqual([16.1, 48.1, 16.7, 48.4])
		expect(() => parseBboxArg([16.1, 48.1, 16.7])).toThrow()
		expect(() => parseBboxArg('16.1,48.1,16.7,48.4')).toThrow()
	})

	test('parseStringList rejects mixed arrays', () => {
		expect(() => parseStringList(['a', 1], 'labels')).toThrow()
		expect(parseStringList(['a'], 'labels')).toEqual(['a'])
		expect(parseStringList(undefined, 'labels')).toBeUndefined()
	})
})

describe('bboxFromFeatureCollection', () => {
	test('derives bounds from a drawn polygon', () => {
		const fc: GeoJSON.FeatureCollection = {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					properties: {},
					geometry: {
						type: 'Polygon',
						coordinates: [
							[
								[16.35, 48.2],
								[16.39, 48.2],
								[16.39, 48.22],
								[16.35, 48.22],
								[16.35, 48.2],
							],
						],
					},
				},
			],
		}
		expect(bboxFromFeatureCollection(fc)).toEqual([16.35, 48.2, 16.39, 48.22])
	})

	test('throws on empty geometry', () => {
		const fc: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }
		expect(() => bboxFromFeatureCollection(fc)).toThrow()
	})
})

describe('compactEntity', () => {
	const base = {
		id: 'a'.repeat(64),
		pubkey: 'b'.repeat(64),
		created_at: 1780000000,
		sig: '',
	}

	test('shapes a sighting with naddr and bbox', () => {
		const event: NostrEvent = {
			...base,
			kind: 37522,
			content: JSON.stringify({
				modelVersion: 'earthly/2',
				title: 'Heron at the pond',
				description: 'Grey heron, morning',
				start: 1780000000,
			}),
			tags: [
				['d', 'sight1'],
				['bbox', '16.37,48.21,16.37,48.21'],
				['t', 'birds'],
			],
		}
		const result = compactEntity(event)
		expect(result.type).toBe('sighting')
		expect(result.name).toBe('Heron at the pond')
		expect(result.summary).toBe('Grey heron, morning')
		expect(result.naddr).toStartWith('naddr1')
		expect(result.bbox).toEqual([16.37, 48.21, 16.37, 48.21])
		expect(result.hashtags).toEqual(['birds'])
	})

	test('survives unparseable content', () => {
		const event: NostrEvent = {
			...base,
			kind: 37515,
			content: 'not json',
			tags: [['d', 'ds1']],
		}
		const result = compactEntity(event)
		expect(result.type).toBe('dataset')
		expect(result.name).toBe('ds1')
		expect(result.naddr).toStartWith('naddr1')
		expect(result.taxonomy).toEqual({ hashtags: [], topics: [], regions: [], roles: [] })
	})

	test('shapes a kind-37528 Time Map with structured taxonomy, stepCount, and defaultLanding', () => {
		let tags: string[][] = [['d', 'cuba-crisis-2026']]
		tags = setTopics(tags, ['geopolitics', 'energy'])
		tags = setRegions(tags, ['CU', 'US'])
		tags = setHashtags(tags, ['cuba', 'caribbean'])
		const event: NostrEvent = {
			...base,
			kind: TIME_MAP_KIND,
			tags,
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				version: 1,
				title: 'Cuba Crisis 2026',
				summary: 'Daily progression',
				defaultLanding: 'latest',
				steps: [
					{
						id: 'd1',
						at: '2026-12-27',
						layers: [{ id: 'snap1', source: `37515:${'b'.repeat(64)}:snap1` }],
						content: 'Day 1',
					},
				],
			}),
		}
		const result = compactEntity(event)
		expect(result.type).toBe('time-map')
		expect(result.name).toBe('Cuba Crisis 2026')
		expect(result.stepCount).toBe(1)
		expect(result.defaultLanding).toBe('latest')
		expect(result.topics).toEqual(['geopolitics', 'energy'])
		expect(result.regions).toEqual(['CU', 'US'])
		expect(result.hashtags).toEqual(['cuba', 'caribbean'])
		expect(result.roles).toEqual([])
		expect(result.taxonomy).toEqual({
			topics: ['geopolitics', 'energy'],
			regions: ['CU', 'US'],
			hashtags: ['cuba', 'caribbean'],
			roles: [],
		})
	})
})

describe('hybrid taxonomy query serialization & snapshot filtering', () => {
	test('buildEntitySearchQuery maps topics and regions to namespaced NIP-32 labels and normalizes hashtags', () => {
		const query = buildEntitySearchQuery(
			{
				labels: ['natural'],
				topics: ['Geopolitics', 'energy'],
				regions: ['cu', 'US'],
				hashtags: ['#Energy Grid', 'cuba'],
			},
			{ text: 'caribbean' },
		)
		expect(query.labels).toEqual([
			'natural',
			'earthly:topic/geopolitics',
			'earthly:topic/energy',
			'ISO-3166-1/CU',
			'ISO-3166-1/US',
		])
		expect(query.hashtags).toEqual(['energy-grid', 'cuba'])
		const serialized = buildSearchString(query)
		expect(serialized).toContain('label:earthly:topic/geopolitics')
		expect(serialized).toContain('label:ISO-3166-1/CU')
		expect(serialized).toContain('tag:energy-grid')
	})

	test('buildEntitySearchQuery rejects invalid topics and invalid region codes', () => {
		expect(() => buildEntitySearchQuery({ topics: ['bogus'] })).toThrow(/Valid earthly:topic values/)
		expect(() => buildEntitySearchQuery({ regions: ['CUBA'] })).toThrow(/ISO-3166-1 alpha-2/)
	})

	test('filterSearchEvents hides earthly:role/snapshot maps by default and includes them when includeSnapshots=true', () => {
		const base = {
			pubkey: 'b'.repeat(64),
			created_at: 1780000000,
			sig: '',
			kind: 37515,
			content: '{}',
		}
		const normalMap: NostrEvent = { ...base, id: '1'.repeat(64), tags: [['d', 'normal']] }
		const snapshotMap: NostrEvent = {
			...base,
			id: '2'.repeat(64),
			tags: setRoles([['d', 'snap-1']], ['snapshot']),
		}

		const defaultFiltered = filterSearchEvents([normalMap, snapshotMap], false)
		expect(defaultFiltered.events.map((e) => e.id)).toEqual([normalMap.id])
		expect(defaultFiltered.filteredSnapshotCount).toBe(1)

		const included = filterSearchEvents([normalMap, snapshotMap], true)
		expect(included.events.map((e) => e.id)).toEqual([normalMap.id, snapshotMap.id])
		expect(included.filteredSnapshotCount).toBe(0)
	})
})
