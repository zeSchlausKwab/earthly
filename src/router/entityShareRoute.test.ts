import { describe, expect, test } from 'bun:test'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
} from '@/lib/nostr/kinds'
import { getEntityShareRouteSegment } from './entityShareRoute'

describe('canonical entity share routes', () => {
	test('maps every public Earthly kind to its canonical route segment', () => {
		expect(getEntityShareRouteSegment(ARTICLE_KIND)).toBe('read')
		expect(getEntityShareRouteSegment(GEO_EVENT_KIND)).toBe('map')
		expect(getEntityShareRouteSegment(MAP_CONTEXT_KIND)).toBe('atlas')
		expect(getEntityShareRouteSegment(TEMPORAL_SIGHTING_KIND)).toBe('sighting')
		expect(getEntityShareRouteSegment(LIVE_BEACON_KIND)).toBe('live')
	})

	test('does not manufacture a route for unsupported event kinds', () => {
		expect(getEntityShareRouteSegment(1)).toBeNull()
	})
})
