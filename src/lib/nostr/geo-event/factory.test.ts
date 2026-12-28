import { describe, expect, test } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import { EARTHLY_SYMBOLS_PROPERTY } from '@/lib/geo/symbolPacks'
import { GeoDataset } from './cast'
import { getDatasetEmojiSymbols, type GeoDatasetEvent } from './helpers'
import { GeoDatasetFactory } from './factory'
import { GEO_EVENT_KIND } from '@/lib/nostr/kinds'

const featureCollection: FeatureCollection = {
	type: 'FeatureCollection',
	features: [],
}

describe('GeoDatasetFactory.update', () => {
	test('creates a strictly newer addressable replacement', async () => {
		const previous = {
			id: 'a'.repeat(64),
			pubkey: 'b'.repeat(64),
			sig: 'c'.repeat(128),
			kind: GEO_EVENT_KIND,
			created_at: 2_000_000_000,
			content: JSON.stringify(featureCollection),
			tags: [
				['d', 'dataset-lineage'],
				['v', '4'],
			],
		} satisfies GeoDatasetEvent

		const update = await GeoDatasetFactory.update(previous, featureCollection)

		expect(update.created_at).toBe(previous.created_at + 1)
		expect(update.tags).toContainEqual(['d', 'dataset-lineage'])
		expect(update.tags).toContainEqual(['v', '5'])
		expect(update.tags).toContainEqual(['p', previous.id])
	})

	test('mirrors structured callout media into NIP-92 imeta tags', async () => {
		const withCalloutMedia: FeatureCollection = {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					geometry: { type: 'Point', coordinates: [16.37, 48.21] },
					properties: {
						'earthly:callouts': [
							{
								id: 'callout-1',
								text: 'A view',
								media: [
									{
										url: 'https://media.example/view.jpg',
										mimeType: 'image/jpeg',
										sha256: 'f'.repeat(64),
										alt: 'Mountain view',
									},
								],
							},
						],
					},
				},
			],
		}

		const created = await GeoDatasetFactory.create(withCalloutMedia)
		expect(created.tags).toContainEqual([
			'imeta',
			'url https://media.example/view.jpg',
			'm image/jpeg',
			`x ${'f'.repeat(64)}`,
			'alt Mountain view',
		])
	})

	test('emits NIP-30 emoji tags from dataset earthly:symbols and reads them back via getDatasetEmojiSymbols', async () => {
		const withSymbols = {
			type: 'FeatureCollection',
			properties: {
				[EARTHLY_SYMBOLS_PROPERTY]: [
					{ shortcode: 'bunker', url: 'https://blossom.example/bunker.svg', sdf: true },
					{ shortcode: 'radar_1', url: 'https://blossom.example/radar.png' },
					{ shortcode: 'unsafe', url: 'http://insecure.example/x.svg' },
				],
			},
			features: [],
		} as FeatureCollection

		const created = await GeoDatasetFactory.create(withSymbols, [
			{ shortcode: 'radar_1', url: 'https://blossom.example/radar-v2.png' },
			{ shortcode: 'harbor', url: 'https://blossom.example/harbor.svg' },
		])

		expect(created.tags).toContainEqual(['emoji', 'bunker', 'https://blossom.example/bunker.svg'])
		expect(created.tags).toContainEqual([
			'emoji',
			'radar_1',
			'https://blossom.example/radar-v2.png',
		])
		expect(created.tags).toContainEqual(['emoji', 'harbor', 'https://blossom.example/harbor.svg'])
		expect(created.tags.filter((tag) => tag[0] === 'emoji')).toHaveLength(3)

		const signedEvent = {
			...created,
			id: '1'.repeat(64),
			pubkey: '2'.repeat(64),
			sig: '3'.repeat(128),
		} satisfies GeoDatasetEvent

		expect(getDatasetEmojiSymbols(signedEvent)).toEqual([
			{ shortcode: 'bunker', url: 'https://blossom.example/bunker.svg', source: 'event' },
			{ shortcode: 'radar_1', url: 'https://blossom.example/radar-v2.png', source: 'event' },
			{ shortcode: 'harbor', url: 'https://blossom.example/harbor.svg', source: 'event' },
		])

		// Updates also extract JSON-stringified earthly:symbols and support .customSymbols()
		const updatedFc = {
			type: 'FeatureCollection',
			properties: {
				[EARTHLY_SYMBOLS_PROPERTY]: JSON.stringify([
					{ shortcode: 'storm', url: 'https://blossom.example/storm.svg' },
				]),
			},
			features: [],
		} as FeatureCollection

		const updated = await GeoDatasetFactory.update(signedEvent, updatedFc)
		expect(updated.tags.filter((tag) => tag[0] === 'emoji')).toEqual([
			['emoji', 'storm', 'https://blossom.example/storm.svg'],
		])

		const replaced = await GeoDatasetFactory.create(featureCollection).customSymbols([
			{ shortcode: 'flag_post', url: 'https://blossom.example/flag.svg' },
		])
		expect(replaced.tags.filter((tag) => tag[0] === 'emoji')).toEqual([
			['emoji', 'flag_post', 'https://blossom.example/flag.svg'],
		])
	})

	test('wires labels, topics, regions, roles, and normalized hashtags through the shared tags.ts seam', async () => {
		const created = await GeoDatasetFactory.create(featureCollection)
			.labels(['infrastructure'])
			.topics(['geopolitics', 'energy'])
			.regions(['cu', 'us'])
			.roles(['snapshot'])
			.hashtags(['#Cuba', 'Energy Grid', 'geopolitics', 'cu'])

		const signedEvent = {
			...created,
			id: '1'.repeat(64),
			pubkey: '2'.repeat(64),
			sig: '3'.repeat(128),
		} satisfies GeoDatasetEvent

		const dataset = new GeoDataset(signedEvent, undefined as never)
		expect(dataset.labels).toEqual(['infrastructure'])
		expect(dataset.topics).toEqual(['geopolitics', 'energy'])
		expect(dataset.regions).toEqual(['CU', 'US'])
		expect(dataset.roles).toEqual(['snapshot'])
		expect(dataset.hashtags).toEqual(['cuba', 'energy-grid'])
		expect(dataset.isSnapshot).toBe(true)
		expect(dataset.taxonomy).toEqual({
			categories: ['infrastructure'],
			topics: ['geopolitics', 'energy'],
			regions: ['CU', 'US'],
			roles: ['snapshot'],
			hashtags: ['cuba', 'energy-grid'],
		})
	})
})
