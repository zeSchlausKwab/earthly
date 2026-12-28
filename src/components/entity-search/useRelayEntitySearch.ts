import { castEvent } from 'applesauce-core/casts'
import type { Filter } from 'nostr-tools'
import { useEffect, useMemo, useRef, useState } from 'react'
import { merge, type Subscription } from 'rxjs'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import { eventStore, pool, readRelaysFor, relayAuthOptions } from '@/lib/nostr'
import { Article } from '@/lib/nostr/article'
import { isExpired } from '@/lib/nostr/expiry'
import { GeoDataset } from '@/lib/nostr/geo-event'
import { LiveBeacon } from '@/lib/nostr/live-beacon'
import { MapContext } from '@/lib/nostr/map-context'
import { TemporalSighting } from '@/lib/nostr/temporal-sighting'
import { isTimeMap, TimeMap } from '@/lib/nostr/time-map'
import {
	extractTaxonomy,
	isSnapshotDataset,
	normalizeHashtag,
	normalizeIsoCountryCode,
} from '@/lib/nostr/tags'
import { matchesTaxonomyFilter, toSearchQueryTaxonomy } from '@/components/taxonomy/taxonomyState'
import { buildSearchString, type SearchQuery } from '@/lib/search'
import {
	type EntitySearchResult,
	type EntityType,
	beaconToSearchResult,
	contextToSearchResult,
	datasetToSearchResult,
	sightingToSearchResult,
	storyToSearchResult,
	timeMapToSearchResult,
	personToSearchResult,
} from './types'

const PROFILE_KIND = 0

const TYPE_TO_KIND: Partial<Record<EntityType, number>> = {
	dataset: GEO_EVENT_KIND,
	timemap: TIME_MAP_KIND,
	context: MAP_CONTEXT_KIND,
	story: ARTICLE_KIND,
	beacon: LIVE_BEACON_KIND,
	sighting: TEMPORAL_SIGHTING_KIND,
	person: PROFILE_KIND,
}

const KIND_TO_TYPE: Partial<Record<number, EntityType>> = {
	[GEO_EVENT_KIND]: 'dataset',
	[TIME_MAP_KIND]: 'timemap',
	[MAP_CONTEXT_KIND]: 'context',
	[ARTICLE_KIND]: 'story',
	[LIVE_BEACON_KIND]: 'beacon',
	[TEMPORAL_SIGHTING_KIND]: 'sighting',
	[PROFILE_KIND]: 'person',
}

const DEBOUNCE_MS = 300
const DEFAULT_RELAY_ENTITY_TYPES: EntityType[] = ['dataset', 'context']

interface UseRelayEntitySearchOptions {
	query: string
	entityTypes?: EntityType[]
	limit?: number
	enabled?: boolean
	getDatasetName?: (event: GeoDataset) => string
	/**
	 * Extra search constraints (viewport bbox, labels, temporal range, …)
	 * serialized through the src/lib/search facade into the Earthly NIP-50
	 * extension grammar. Foreign relays ignore unknown tokens.
	 */
	geo?: Omit<SearchQuery, 'text'>
	/** Structured `earthly:topic` filters (serialized as `label:earthly:topic/<t>`). */
	topics?: string[]
	/** Structured `ISO-3166-1` region filters (serialized as `label:ISO-3166-1/<code>`). */
	regions?: string[]
	/** Freeform `#t` hashtag filters (serialized as `tag:<h>`). */
	hashtags?: string[]
	/** When false (default), Maps tagged `earthly:role/snapshot` are hidden from results. */
	includeSnapshots?: boolean
}

export function buildRelaySearchQuery(options: {
	query: string
	geo?: Omit<SearchQuery, 'text'>
	topics?: string[]
	regions?: string[]
	hashtags?: string[]
}): SearchQuery | null {
	const trimmed = options.query.trim()
	const taxonomyQuery = toSearchQueryTaxonomy({
		topics: options.topics,
		regions: options.regions,
		hashtags: options.hashtags,
	})
	const mergedLabels = [
		...new Set([...(options.geo?.labels ?? []), ...(taxonomyQuery.labels ?? [])]),
	]
	const mergedHashtags = [
		...new Set([
			...(options.geo?.hashtags ?? [])
				.map((tag) => normalizeHashtag(tag))
				.filter((tag): tag is string => tag !== null),
			...(taxonomyQuery.hashtags ?? []),
		]),
	]

	const combined: SearchQuery = {
		...options.geo,
		...(trimmed ? { text: trimmed } : {}),
		...(mergedLabels.length > 0 ? { labels: mergedLabels } : {}),
		...(mergedHashtags.length > 0 ? { hashtags: mergedHashtags } : {}),
	}
	const hasAnyConstraint =
		Boolean(trimmed) ||
		Boolean(options.geo) ||
		mergedLabels.length > 0 ||
		mergedHashtags.length > 0
	return hasAnyConstraint ? combined : null
}

/**
 * NIP-50 (relay-side search) across the Earthly entity kinds. Uses
 * `pool.request` for bounded group requests (one-shot search).
 *
 * The search string is built by the src/lib/search facade — free text plus
 * optional extension tokens (docs/GEO_SEARCH_REWRITE.md §4 Lane 2). Expired
 * beacons/sightings and default-collapsed `earthly:role/snapshot` Maps are
 * filtered on read regardless of relay behavior.
 */
export function useRelayEntitySearch({
	query,
	entityTypes,
	limit = 20,
	enabled = true,
	getDatasetName,
	geo,
	topics,
	regions,
	hashtags,
	includeSnapshots = false,
}: UseRelayEntitySearchOptions) {
	const [results, setResults] = useState<EntitySearchResult[]>([])
	const [loading, setLoading] = useState(false)
	const [eose, setEose] = useState(false)
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
	const subRef = useRef<Subscription | null>(null)

	const activeTypesKey = (entityTypes ?? DEFAULT_RELAY_ENTITY_TYPES).join(',')
	const kinds = useMemo(
		() =>
			activeTypesKey
				.split(',')
				.filter(Boolean)
				.map((t) => TYPE_TO_KIND[t as EntityType])
				.filter((k): k is number => typeof k === 'number'),
		[activeTypesKey],
	)

	const topicsKey = (topics ?? [])
		.map((value) => value.trim().toLowerCase())
		.filter(Boolean)
		.join('\u0000')
	const normalizedTopics = useMemo(
		() => (topicsKey ? topicsKey.split('\u0000') : []),
		[topicsKey],
	)
	const regionsKey = (regions ?? [])
		.map((value) => normalizeIsoCountryCode(value))
		.filter((value): value is string => value !== null)
		.join('\u0000')
	const normalizedRegions = useMemo(
		() => (regionsKey ? regionsKey.split('\u0000') : []),
		[regionsKey],
	)
	const hashtagsKey = (hashtags ?? [])
		.map((value) => normalizeHashtag(value))
		.filter((value): value is string => value !== null)
		.join('\u0000')
	const normalizedHashtags = useMemo(
		() => (hashtagsKey ? hashtagsKey.split('\u0000') : []),
		[hashtagsKey],
	)

	// biome-ignore lint/correctness/useExhaustiveDependencies: geo is compared by serialized value
	const search = useMemo(() => {
		const searchQuery = buildRelaySearchQuery({
			query,
			geo,
			topics: normalizedTopics,
			regions: normalizedRegions,
			hashtags: normalizedHashtags,
		})
		if (!searchQuery) return ''
		try {
			return buildSearchString(searchQuery)
		} catch {
			return query.trim()
		}
	}, [query, JSON.stringify(geo ?? null), normalizedTopics, normalizedRegions, normalizedHashtags])

	useEffect(() => {
		if (debounceRef.current) clearTimeout(debounceRef.current)
		subRef.current?.unsubscribe()
		subRef.current = null

		if (!search || !enabled || kinds.length === 0) {
			setResults((prev) => (prev.length === 0 ? prev : []))
			setLoading((prev) => (prev ? false : prev))
			setEose((prev) => (prev ? false : prev))
			return
		}

		setLoading(true)
		setEose(false)

		debounceRef.current = setTimeout(() => {
			const resultMap = new Map<string, EntitySearchResult>()
			// Newest created_at seen per replaceable coordinate — some relays return
			// the full replaceable HISTORY for a search, and keying results by event
			// id would render one row per stale version of the same entity.
			const newestByCoordinate = new Map<string, number>()
			// Profiles use the profile relay bucket; Earthly content remains on the
			// content bucket. Merging the one-shot requests preserves a single EOSE
			// lifecycle without leaking content queries to public profile relays.
			const contentKinds = kinds.filter((kind) => kind !== PROFILE_KIND)
			const profileKinds = kinds.filter((kind) => kind === PROFILE_KIND)
			const requests = [
				...(contentKinds.length
					? [
							pool.request(
								readRelaysFor('content'),
								{
									kinds: contentKinds,
									search,
									limit,
								} as Filter & { search: string },
								{ ...relayAuthOptions(), timeout: 10_000 },
							),
						]
					: []),
				...(profileKinds.length
					? [
							pool.request(
								readRelaysFor('profile'),
								{
									kinds: profileKinds,
									search,
									limit,
								} as Filter & { search: string },
								{ ...relayAuthOptions(), timeout: 10_000 },
							),
						]
					: []),
			]

			const hasTaxonomyConstraints =
				normalizedTopics.length > 0 ||
				normalizedRegions.length > 0 ||
				normalizedHashtags.length > 0

			subRef.current = merge(...requests).subscribe({
				next: (event) => {
					const kind = event.kind as number
					const dTag = (event.tags as string[][]).find((t) => t[0] === 'd')?.[1]
					const coordinate =
						kind === PROFILE_KIND
							? `${PROFILE_KIND}:${event.pubkey}`
							: `${kind}:${event.pubkey}:${dTag ?? event.id}`
					const newest = newestByCoordinate.get(coordinate)
					if (newest !== undefined && newest >= (event.created_at as number)) return
					newestByCoordinate.set(coordinate, event.created_at as number)

					const entityType = KIND_TO_TYPE[kind]
					if (!entityType) return

					// SPEC §10: expired beacons/sightings never reach the UI,
					// regardless of relay behavior.
					if (isExpired(event, Math.floor(Date.now() / 1000))) return

					// Collapse Time Map child snapshots (`earthly:role/snapshot`) by default.
					const snapshot = entityType === 'dataset' && isSnapshotDataset(event)
					if (snapshot && !includeSnapshots) return

					// Client-side taxonomy verification for relays that ignore Earthly NIP-50 tokens.
					if (hasTaxonomyConstraints && entityType !== 'person') {
						const taxonomy = extractTaxonomy(event)
						if (
							!matchesTaxonomyFilter(
								taxonomy,
								{
									topics: normalizedTopics,
									regions: normalizedRegions,
									hashtags: normalizedHashtags,
									includeSnapshots,
								},
								{ isSnapshot: snapshot },
							)
						) {
							return
						}
					}

					let result: EntitySearchResult | null = null
					if (entityType === 'dataset') {
						const wrapped = castEvent(event, GeoDataset, eventStore)
						result = datasetToSearchResult(wrapped, getDatasetName)
					} else if (entityType === 'timemap') {
						if (!isTimeMap(event)) return
						const wrapped = castEvent(event, TimeMap, eventStore)
						result = timeMapToSearchResult(wrapped)
					} else if (entityType === 'context') {
						const wrapped = castEvent(event, MapContext, eventStore)
						result = contextToSearchResult(wrapped)
					} else if (entityType === 'story') {
						const wrapped = castEvent(event, Article, eventStore)
						result = storyToSearchResult(wrapped)
					} else if (entityType === 'beacon') {
						const wrapped = castEvent(event, LiveBeacon, eventStore)
						result = beaconToSearchResult(wrapped)
					} else if (entityType === 'sighting') {
						const wrapped = castEvent(event, TemporalSighting, eventStore)
						result = sightingToSearchResult(wrapped)
					} else if (entityType === 'person') {
						result = personToSearchResult(event)
					}

					if (result) {
						resultMap.set(coordinate, result)
						setResults(Array.from(resultMap.values()))
					}
				},
				complete: () => {
					setLoading(false)
					setEose(true)
				},
				error: (err) => {
					console.error('[entity-search] subscription error', err)
					setLoading(false)
				},
			})
		}, DEBOUNCE_MS)

		return () => {
			if (debounceRef.current) clearTimeout(debounceRef.current)
			subRef.current?.unsubscribe()
			subRef.current = null
		}
	}, [
		search,
		kinds,
		limit,
		enabled,
		getDatasetName,
		includeSnapshots,
		normalizedTopics,
		normalizedRegions,
		normalizedHashtags,
	])

	return { results, loading, eose }
}
