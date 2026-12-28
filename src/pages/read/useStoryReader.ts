import { castEvent } from 'applesauce-core/casts'
import type { FeatureCollection } from 'geojson'
import { nip19, type Filter, type NostrEvent } from 'nostr-tools'
import { useMemo } from 'react'
import {
	buildStoryTimeMapChildRequests,
	buildStoryTimeMapRequests,
	indexStoryTimeMaps,
	resolveStoryPresentationWithTimeMaps,
} from '@/features/geo-editor/map-presentation/storySource'
import {
	buildFallbackStoryPresentation,
	deriveStoryPresentationAuthorization,
	getUsableMapPresentation,
	MAP_PRESENTATION_VERSION,
	reduceStoryMarkdownViews,
	type MapPresentationAuthorization,
	type MapPresentationParseResult,
	type MapPresentationV1,
	type PresentationSourceRequest,
	type StoryViewReductionResultV1,
} from '@/lib/map-presentation'
import { eventStore } from '@/lib/nostr'
import { Article, getArticleMapPresentation, isArticle } from '@/lib/nostr/article'
import { GeoDataset, isGeoDataset } from '@/lib/nostr/geo-event'
import { useTimelineWithEose } from '@/lib/nostr/hooks'
import { ARTICLE_KIND } from '@/lib/nostr/kinds'
import { isRelayAllowed, readRelaysFor } from '@/lib/nostr/relay-router'
import type { TimeMapContentV1, TimeMapEvent } from '@/lib/nostr/time-map'
import type { MapPresentationTimeMapSource } from '@/lib/map-presentation/types'

const ABSENT_PRESENTATION: MapPresentationParseResult = Object.freeze({
	status: 'absent',
	issues: [] as const,
})

export interface StoryAddress {
	readonly naddr: string
	readonly pubkey: string
	readonly identifier: string
	readonly relays: readonly string[]
}

/** Decode only an exact kind-37520 address. Invalid and wrong-kind links fail closed. */
export function decodeStoryAddress(naddr: string | undefined): StoryAddress | null {
	if (!naddr) return null
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr' || decoded.data.kind !== ARTICLE_KIND) return null
		const relays = (decoded.data.relays ?? []).filter(
			(relay, index, values) =>
				(relay.startsWith('wss://') || relay.startsWith('ws://')) &&
				values.indexOf(relay) === index,
		)
		return Object.freeze({
			naddr,
			pubkey: decoded.data.pubkey,
			identifier: decoded.data.identifier,
			relays: Object.freeze(relays),
		})
	} catch {
		return null
	}
}

function latestStory(events: readonly Article[]): Article | null {
	let latest: Article | null = null
	for (const story of events) {
		if (
			!latest ||
			story.created_at > latest.created_at ||
			(story.created_at === latest.created_at && story.event.id > latest.event.id)
		) {
			latest = story
		}
	}
	return latest
}

/**
 * Relay hints are accelerators, never the only place a canonical Story is read.
 * The configured content relays remain present, and the development guard is
 * applied before a hinted relay reaches the pool.
 */
export function resolveStoryReaderRelays(
	address: Pick<StoryAddress, 'relays'> | null,
	contentRelays: readonly string[],
	allowRelay: (relay: string) => boolean = () => true,
): string[] {
	const relays = [...(address?.relays ?? []), ...contentRelays].filter(allowRelay)
	return relays.filter((relay, index) => relays.indexOf(relay) === index)
}

export interface StoryReaderTimeMapHydrationPlan {
	readonly storyPresentation: MapPresentationParseResult
	readonly storyAuthorization: MapPresentationAuthorization
	readonly basePresentation: MapPresentationV1
	readonly viewReduction: StoryViewReductionResultV1
	readonly timeMapRequests: readonly PresentationSourceRequest[]
	readonly timeMapFilters: readonly Filter[]
	readonly timeMapEvents: ReadonlyMap<MapPresentationTimeMapSource, TimeMapEvent>
	readonly timeMaps: ReadonlyMap<MapPresentationTimeMapSource, TimeMapContentV1>
	readonly childSourceRequests: readonly PresentationSourceRequest[]
	readonly childSourceFilters: readonly Filter[]
}

/**
 * Pure two-stage Time Map hydration planner for a Story reader:
 *   1. Plans exact kind-37528 filters for Time Maps referenced in the Story.
 *   2. Indexes loaded kind-37528 events and plans exact kind-37515 child
 *      base/snapshot filters across the opening state, every `earthly-view`
 *      snapshot, and all referenced Time Map steps.
 */
export function planStoryReaderTimeMapHydration(
	story: Article | null,
	rawTimeMapEvents: readonly NostrEvent[] = [],
): StoryReaderTimeMapHydrationPlan {
	const markdown = story?.article.content
	const storyPresentation = story?.event
		? getArticleMapPresentation(story.event)
		: ABSENT_PRESENTATION
	const storyAuthorization = deriveStoryPresentationAuthorization(markdown)
	const basePresentation =
		getUsableMapPresentation(storyPresentation) ?? buildFallbackStoryPresentation(markdown)
	const viewReduction = reduceStoryMarkdownViews(basePresentation, markdown)
	const timeMapRequests = story
		? buildStoryTimeMapRequests(markdown, basePresentation, storyAuthorization)
		: Object.freeze([])
	const indexed = indexStoryTimeMaps(rawTimeMapEvents)
	const childSourceRequests = story
		? buildStoryTimeMapChildRequests({
				basePresentation,
				viewReduction,
				authorization: storyAuthorization,
				timeMaps: indexed.contentBySource,
				includeAllReferencedSteps: true,
			})
		: Object.freeze([])

	return Object.freeze({
		storyPresentation,
		storyAuthorization,
		basePresentation,
		viewReduction,
		timeMapRequests,
		timeMapFilters: Object.freeze(timeMapRequests.map((request) => request.filter)),
		timeMapEvents: indexed.eventsBySource,
		timeMaps: indexed.contentBySource,
		childSourceRequests,
		childSourceFilters: Object.freeze(childSourceRequests.map((request) => request.filter)),
	})
}

/**
 * Purely resolve the renderable kind-37515 layers for a Story at the opening
 * state (`viewIndex === null`) or at a specific `earthly-view` block index.
 */
export function resolveStoryReaderViewLayers({
	story,
	viewIndex = null,
	timeMapEvents,
	datasetEvents,
	resolvedCollections,
	timeMapEose = true,
	datasetEose = true,
}: {
	readonly story: Article
	readonly viewIndex?: number | null
	readonly timeMapEvents: readonly NostrEvent[]
	readonly datasetEvents: readonly GeoDataset[]
	readonly resolvedCollections?: ReadonlyMap<string, FeatureCollection>
	readonly timeMapEose?: boolean
	readonly datasetEose?: boolean
}) {
	const plan = planStoryReaderTimeMapHydration(story, timeMapEvents)
	const state =
		viewIndex === null
			? plan.viewReduction.initialState
			: (plan.viewReduction.snapshots[viewIndex]?.state ?? plan.viewReduction.initialState)
	const runtimePresentation: MapPresentationParseResult = {
		status: 'valid',
		value: {
			version: MAP_PRESENTATION_VERSION,
			...(state.camera ? { initialView: state.camera } : {}),
			layers: state.layers,
		},
		issues: plan.storyPresentation.issues,
	}
	return resolveStoryPresentationWithTimeMaps({
		presentation: runtimePresentation,
		authorization: plan.storyAuthorization,
		timeMapEvents,
		datasetEvents,
		resolvedCollections,
		timeMapEose,
		datasetEose,
	})
}

/** Exact-address Story subscription + Time Map & child snapshot hydration for the canonical reader. */
export function useStoryReader(naddr: string | undefined) {
	const address = useMemo(() => decodeStoryAddress(naddr), [naddr])
	const filter = useMemo<Filter | null>(
		() =>
			address
				? {
						kinds: [ARTICLE_KIND],
						authors: [address.pubkey],
						'#d': [address.identifier],
					}
				: null,
		[address],
	)
	const relays = useMemo(
		() => resolveStoryReaderRelays(address, readRelaysFor('content'), isRelayAllowed),
		[address],
	)
	const { events, eose } = useTimelineWithEose(filter, relays)
	const story = useMemo(
		() =>
			latestStory(events.filter(isArticle).map((event) => castEvent(event, Article, eventStore))),
		[events],
	)

	const timeMapPlan = useMemo(() => planStoryReaderTimeMapHydration(story), [story])
	const timeMapFilters = useMemo<Filter[] | null>(
		() => (timeMapPlan.timeMapFilters.length > 0 ? [...timeMapPlan.timeMapFilters] : null),
		[timeMapPlan.timeMapFilters],
	)
	const { events: rawTimeMapEvents, eose: timeMapsEose } = useTimelineWithEose(
		timeMapFilters,
		relays,
	)

	const hydratedPlan = useMemo(
		() => planStoryReaderTimeMapHydration(story, rawTimeMapEvents),
		[rawTimeMapEvents, story],
	)
	const childDatasetFilters = useMemo<Filter[] | null>(
		() =>
			hydratedPlan.childSourceFilters.length > 0 ? [...hydratedPlan.childSourceFilters] : null,
		[hydratedPlan.childSourceFilters],
	)
	const { events: rawChildDatasetEvents, eose: timeMapChildDatasetsEose } = useTimelineWithEose(
		childDatasetFilters,
		relays,
	)
	const timeMapChildDatasets = useMemo(
		() =>
			rawChildDatasetEvents
				.filter(isGeoDataset)
				.map((event) => castEvent(event, GeoDataset, eventStore)),
		[rawChildDatasetEvents],
	)

	return Object.freeze({
		address,
		story,
		loading: Boolean(address) && !eose && !story,
		notFound: Boolean(address) && eose && !story,
		invalidAddress: !address,
		timeMapEvents: hydratedPlan.timeMapEvents,
		timeMaps: hydratedPlan.timeMaps,
		timeMapsEose,
		timeMapChildDatasets,
		timeMapChildDatasetsEose,
	})
}
