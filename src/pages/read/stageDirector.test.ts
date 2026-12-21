import { describe, expect, test } from 'bun:test'
import type { Feature } from 'geojson'
import { buildProgressiveRouteData } from './stageDirector'

const lineFeature: Feature = {
	type: 'Feature',
	id: 'route-1',
	properties: {},
	geometry: {
		type: 'LineString',
		coordinates: [
			[0, 0],
			[0, 1],
			[0, 2],
		],
	},
}

describe('Earthly stage progressive route slicing', () => {
	test('returns empty lines and start point at progress 0', () => {
		const res = buildProgressiveRouteData([lineFeature], 0)
		expect(res.lines.features).toHaveLength(0)
		expect(res.head).toEqual([0, 0])
	})

	test('slices halfway along the route at progress 0.5', () => {
		const res = buildProgressiveRouteData([lineFeature], 0.5)
		expect(res.lines.features).toHaveLength(1)
		expect(res.head?.[0]).toBeCloseTo(0, 3)
		expect(res.head?.[1]).toBeCloseTo(1, 2)
	})

	test('returns complete route and endpoint at progress 1', () => {
		const res = buildProgressiveRouteData([lineFeature], 1)
		expect(res.lines.features).toHaveLength(1)
		expect(res.head).toEqual([0, 2])
	})
})
