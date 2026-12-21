import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
} from '@/lib/nostr/kinds'

export type EntityShareRouteSegment = 'map' | 'atlas' | 'read' | 'sighting' | 'live'

/** Map an event kind to its canonical public route segment. */
export function getEntityShareRouteSegment(kind: number): EntityShareRouteSegment | null {
	switch (kind) {
		case GEO_EVENT_KIND:
			return 'map'
		case MAP_CONTEXT_KIND:
			return 'atlas'
		case ARTICLE_KIND:
			return 'read'
		case TEMPORAL_SIGHTING_KIND:
			return 'sighting'
		case LIVE_BEACON_KIND:
			return 'live'
		default:
			return null
	}
}
