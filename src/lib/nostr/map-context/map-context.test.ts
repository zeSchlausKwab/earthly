import { describe, expect, test } from 'bun:test'
import { MapContext, MapContextFactory, type MapContextEvent } from '@/lib/nostr/map-context'

describe('map-context — hybrid taxonomy wiring', () => {
	test('MapContextFactory + MapContext cast round-trip labels, topics, regions, roles, and normalized hashtags', async () => {
		const tpl = await MapContextFactory.create({ name: 'Legacy Context' })
			.labels(['natural'])
			.topics(['climate', 'environment'])
			.regions(['cu', 'us'])
			.roles(['snapshot'])
			.hashtags(['#Caribbean Basin', 'climate', 'cu'])

		const signed: MapContextEvent = {
			...tpl,
			id: 'a'.repeat(64),
			pubkey: 'b'.repeat(64),
			sig: 'c'.repeat(128),
		}

		const ctx = new MapContext(signed, undefined as never)
		expect(ctx.labels).toEqual(['natural'])
		expect(ctx.topics).toEqual(['climate', 'environment'])
		expect(ctx.regions).toEqual(['CU', 'US'])
		expect(ctx.roles).toEqual(['snapshot'])
		expect(ctx.hashtags).toEqual(['caribbean-basin'])
		expect(ctx.taxonomy).toEqual({
			categories: ['natural'],
			topics: ['climate', 'environment'],
			regions: ['CU', 'US'],
			roles: ['snapshot'],
			hashtags: ['caribbean-basin'],
		})
	})
})
