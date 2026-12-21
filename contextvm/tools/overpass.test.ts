import { afterEach, describe, expect, test } from 'bun:test'
import { queryBbox } from './overpass'

const originalFetch = globalThis.fetch

afterEach(() => {
	globalThis.fetch = originalFetch
})

function extractOverpassQuery(init?: RequestInit): string {
	const raw = String(init?.body ?? '')
	const prefix = 'data='
	const encoded = raw.startsWith(prefix) ? raw.slice(prefix.length) : raw
	return decodeURIComponent(encoded)
}

describe('Overpass queryBbox', () => {
	test('filters out untagged nodes in Overpass QL and post-processing when filters and filterSets are omitted', async () => {
		const queries: string[] = []
		const untaggedNodes = Array.from({ length: 60 }, (_, index) => ({
			type: 'node' as const,
			id: 1000 + index,
			lat: 28.1 + index * 0.0001,
			lon: 85.2 + index * 0.0001,
			...(index % 2 === 0 ? {} : { tags: {} }),
		}))
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			queries.push(extractOverpassQuery(init))
			return Response.json({
				version: 0.6,
				generator: 'test',
				elements: [
					...untaggedNodes,
					{
						type: 'node',
						id: 5001,
						lat: 28.15,
						lon: 85.25,
						tags: { amenity: 'cafe', name: 'Himalayan Coffee' },
					},
					{
						type: 'node',
						id: 5002,
						lat: 28.16,
						lon: 85.26,
						tags: { tourism: 'viewpoint', name: 'Ridge Overlook' },
					},
					{
						type: 'way',
						id: 9001,
						tags: { highway: 'primary', name: 'Pasang Lhamu Highway' },
						geometry: [
							{ lat: 28.1, lon: 85.2 },
							{ lat: 28.2, lon: 85.3 },
						],
					},
				],
			})
		}) as unknown as typeof fetch

		const result = await queryBbox(85.1, 28.0, 85.4, 28.3, undefined, undefined, 50)

		expect(queries).toHaveLength(1)
		expect(queries[0]).toContain('node[~"."~"."](28,85.1,28.3,85.4);')
		expect(queries[0]).not.toContain('  node(28,85.1,28.3,85.4);')
		expect(queries[0]).toContain('  way(28,85.1,28.3,85.4);')

		expect(result.count).toBe(3)
		expect(result.features.map((feature) => feature.id)).toEqual([
			'node/5001',
			'node/5002',
			'way/9001',
		])
	})

	test('treats empty filters ({}) and empty filterSets ([], [{}]) as unfiltered', async () => {
		const queries: string[] = []
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			queries.push(extractOverpassQuery(init))
			return Response.json({
				version: 0.6,
				generator: 'test',
				elements: [
					{ type: 'node', id: 1, lat: 10, lon: 20 },
					{ type: 'node', id: 2, lat: 10.1, lon: 20.1, tags: {} },
					{ type: 'node', id: 3, lat: 10.2, lon: 20.2, tags: { natural: 'peak', name: 'Summit' } },
				],
			})
		}) as unknown as typeof fetch

		const emptyObject = await queryBbox(20, 10, 21, 11, {}, [], 50)
		const emptyFilterSetEntry = await queryBbox(20, 10, 21, 11, undefined, [{}], 50)

		expect(queries).toHaveLength(2)
		for (const query of queries) {
			expect(query).toContain('node[~"."~"."](10,20,11,21);')
			expect(query).not.toContain('  node(10,20,11,21);')
		}
		expect(emptyObject.features.map((feature) => feature.id)).toEqual(['node/3'])
		expect(emptyFilterSetEntry.features.map((feature) => feature.id)).toEqual(['node/3'])
	})

	test('keeps explicitly filtered queries unchanged for filters and filterSets', async () => {
		const queries: string[] = []
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			queries.push(extractOverpassQuery(init))
			return Response.json({
				version: 0.6,
				generator: 'test',
				elements: [
					{
						type: 'node',
						id: 7001,
						lat: 48.2,
						lon: 16.37,
						tags: { amenity: 'cafe', name: 'Cafe Central' },
					},
				],
			})
		}) as unknown as typeof fetch

		const singleFilter = await queryBbox(16.3, 48.1, 16.4, 48.3, { amenity: 'cafe' }, undefined, 10)
		const multiFilterSets = await queryBbox(
			16.3,
			48.1,
			16.4,
			48.3,
			undefined,
			[{ amenity: 'cafe' }, { shop: 'bakery' }],
			10,
		)

		expect(queries).toHaveLength(2)
		expect(queries[0]).not.toContain('[~"."~"."]')
		expect(queries[0]).toContain('  node["amenity"="cafe"](48.1,16.3,48.3,16.4);')
		expect(queries[0]).toContain('  way["amenity"="cafe"](48.1,16.3,48.3,16.4);')
		expect(queries[1]).not.toContain('[~"."~"."]')
		expect(queries[1]).toContain('  node["amenity"="cafe"](48.1,16.3,48.3,16.4);')
		expect(queries[1]).toContain('  node["shop"="bakery"](48.1,16.3,48.3,16.4);')
		expect(singleFilter.count).toBe(1)
		expect(multiFilterSets.count).toBe(1)
	})

	test('preserves relation queries when includeRelations is true on an unfiltered bbox', async () => {
		const queries: string[] = []
		globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
			queries.push(extractOverpassQuery(init))
			return Response.json({
				version: 0.6,
				generator: 'test',
				elements: [],
			})
		}) as unknown as typeof fetch

		await queryBbox(10, 45, 11, 46, undefined, undefined, 20, true)

		expect(queries).toHaveLength(1)
		expect(queries[0]).toContain('  node[~"."~"."](45,10,46,11);')
		expect(queries[0]).toContain('  way(45,10,46,11);')
		expect(queries[0]).toContain('  relation(45,10,46,11);')
	})
})
