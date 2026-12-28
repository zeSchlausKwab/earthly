import { nip19, type Filter, type NostrEvent } from 'nostr-tools'
import { useCallback, useMemo } from 'react'
import {
	buildFallbackStoryPresentation,
	deriveStoryPresentationAuthorization,
	extractSemanticStoryMapReferences,
	getUsableMapPresentation,
	parseMapPresentationSource,
	reduceStoryMarkdownViews,
} from '@/lib/map-presentation'
import { getArticleMapPresentation, type Article } from '@/lib/nostr/article'
import { useTimelineWithEose } from '@/lib/nostr/hooks'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { naddrToCoordinate } from '@/lib/nostr/references'
import {
	buildStoryTimeMapChildRequests,
	indexStoryTimeMaps,
} from '../map-presentation/storySource'
import { useEditorStore, type MapStackEntryVia } from '../store'
import { datasetReferenceEntryId } from '../referenceMapStack'

/**
 * Resolve a Story's inline geo-references for map presentation and inline actions.
 * When a Story is open this hook:
 *
 *  1. **Fetches on demand** — pulls referenced kind-37515 Maps AND kind-37528
 *     Time Maps (plus all referenced child kind-37515 base/snapshot Maps) into
 *     the event store by exact `kind:pubkey:d`, so they land in `geoEvents` and
 *     can render even when the broad timeline was relay-capped and omitted them.
 *  2. **Exposes `isMentionVisible`** — the inline ref eye-toggles derive their
 *     state from map-stack membership instead of a private local boolean, so the
 *     chip and the map can never drift.
 *
 * Membership is keyed by `dataset:<pubkey>:<d>`, identical to the key
 * `useMentionActions` and shared-route hydration compute, so the inline toggle
 * and the Map Stack always operate on the same entry.
 */

export interface ParsedStoryRef {
	/** Canonical `kind:pubkey:d` coordinate derived from semantic body prose. */
	coord: string
	pubkey: string
	identifier: string
	/** `pubkey:d` — matches `getDatasetKey(dataset)`. */
	datasetKey: string
	/** `dataset:pubkey:d` (or `timemap:pubkey:d...`) — the map-stack entry id. */
	entryId: string
	/** Exact feature selector, absent for a whole-dataset reference. */
	featureId?: string
	/** Optional Time Map temporal target (`#at=<ts>`) for kind-37528 mentions. */
	at?: string
	/** Optional Time Map step selector (`#step=<id>`) for kind-37528 mentions. */
	step?: string
	/**
	 * Carrier provenance stamped onto the auto-stacked entry: the Map Stack
	 * panel nests these entries under the Story's own row instead of showing
	 * them as mystery top-level datasets (see `MapStackEntryVia`).
	 */
	via: MapStackEntryVia
}

function timeMapReferenceEntryId(
	datasetKey: string,
	at?: string,
	step?: string,
): string {
	if (at) return `timemap:${datasetKey}#at=${at}`
	if (step) return `timemap:${datasetKey}#step=${step}`
	return `timemap:${datasetKey}`
}

export function parseStoryRefs(story: Article | null): ParsedStoryRef[] {
	if (!story) return []
	const via: MapStackEntryVia = {
		entityType: 'story',
		entityKey: `${story.pubkey}:${story.dTag ?? ''}`,
		title: story.article.title?.trim() || story.dTag || 'Story',
	}
	const out: ParsedStoryRef[] = []
	const seenEntryIds = new Set<string>()
	for (const reference of extractSemanticStoryMapReferences(story.article.content)) {
		const coordinate = naddrToCoordinate(reference.address)
		const parsed = parseMapPresentationSource(coordinate)
		if (!parsed) continue
		const { kind, pubkey, identifier } = parsed
		const coord = parsed.coordinate
		const datasetKey = `${pubkey}:${identifier}`
		const isTimeMapRef = kind === TIME_MAP_KIND
		const entryId = isTimeMapRef
			? timeMapReferenceEntryId(datasetKey, reference.at, reference.step)
			: datasetReferenceEntryId(datasetKey, reference.featureId)
		if (seenEntryIds.has(entryId)) continue
		seenEntryIds.add(entryId)
		out.push({
			coord,
			pubkey,
			identifier,
			datasetKey,
			entryId,
			featureId: reference.featureId,
			...(isTimeMapRef && reference.at !== undefined ? { at: reference.at } : {}),
			...(isTimeMapRef && reference.step !== undefined ? { step: reference.step } : {}),
			via,
		})
	}
	return out
}

/** One exact relay filter per referenced coordinate (37515 or 37528); never an author×d-tag product. */
export function buildStoryRefFilters(refs: readonly ParsedStoryRef[]): Filter[] {
	const seen = new Set<string>()
	return refs.flatMap((ref) => {
		if (seen.has(ref.coord)) return []
		seen.add(ref.coord)
		const kind = parseMapPresentationSource(ref.coord)?.kind ?? GEO_EVENT_KIND
		return [{ kinds: [kind], authors: [ref.pubkey], '#d': [ref.identifier] }]
	})
}

/**
 * Plan exact kind-37515 relay filters for all child base/snapshot Maps
 * referenced by loaded kind-37528 Time Maps inside a Story.
 */
export function buildStoryTimeMapChildFilters(
	story: Article | null,
	rawTimeMapEvents: readonly NostrEvent[],
): Filter[] {
	if (!story || rawTimeMapEvents.length === 0) return []
	const indexed = indexStoryTimeMaps(rawTimeMapEvents)
	if (indexed.contentBySource.size === 0) return []

	const markdown = story.article.content
	const authorization = deriveStoryPresentationAuthorization(markdown)
	const stored = story.event ? getArticleMapPresentation(story.event) : { status: 'absent' as const, issues: [] as const }
	const basePresentation =
		getUsableMapPresentation(stored) ?? buildFallbackStoryPresentation(markdown)
	const viewReduction = reduceStoryMarkdownViews(basePresentation, markdown)

	return [
		...buildStoryTimeMapChildRequests({
			basePresentation,
			viewReduction,
			authorization,
			timeMaps: indexed.contentBySource,
			includeAllReferencedSteps: true,
		}).map((request) => request.filter),
	]
}

export function useStoryMapRefs(story: Article | null) {
	const mapStackEntries = useEditorStore((state) => state.mapStackEntries)

	const refs = useMemo(() => parseStoryRefs(story), [story])
	const presentationAuthorization = useMemo(
		() => deriveStoryPresentationAuthorization(story?.article.content),
		[story],
	)

	// (1) Fetch-on-demand: subscribe to referenced 37515 Maps and 37528 Time Maps
	// so they enter the event store. `null` when there are no refs → no subscription.
	const fetchFilters = useMemo(() => {
		if (refs.length === 0) return null
		return buildStoryRefFilters(refs)
	}, [refs])
	const { events: refEvents } = useTimelineWithEose(fetchFilters)

	// (1b) Hydrate child 37515 base/snapshot Maps for every loaded 37528 Time Map.
	const indexedTimeMaps = useMemo(() => indexStoryTimeMaps(refEvents), [refEvents])
	const childFilters = useMemo(() => {
		const filters = buildStoryTimeMapChildFilters(story, refEvents)
		return filters.length > 0 ? filters : null
	}, [refEvents, story])
	useTimelineWithEose(childFilters)

	// Fetching alone never changes membership. Story activation and the inline
	// eye / "Show on map" actions are the explicit Map Stack entry points.

	// (2) Single source of truth for an inline ref's eye state: is the resolved
	// dataset present and visible in the map stack?
	const isMentionVisible = useCallback(
		(address: string, featureId: string | undefined) => {
			if (address.startsWith('geo:')) {
				const entry = mapStackEntries[`coordinate:${address}`]
				return !!entry && entry.visible !== false
			}
			if (!address?.startsWith('naddr1')) return false
			try {
				const decoded = nip19.decode(address)
				if (decoded.type !== 'naddr') return false
				const { kind, pubkey, identifier } = decoded.data
				if (!pubkey || !identifier) return false
				const datasetKey = `${pubkey}:${identifier}`
				if (kind === TIME_MAP_KIND) {
					const entry = mapStackEntries[`timemap:${datasetKey}`]
					return !!entry && entry.visible !== false
				}
				if (kind !== GEO_EVENT_KIND) return false
				const exact = mapStackEntries[datasetReferenceEntryId(datasetKey, featureId)]
				if (exact) return exact.visible !== false
				const whole = mapStackEntries[datasetReferenceEntryId(datasetKey)]
				return !!whole && whole.visible !== false
			} catch {
				return false
			}
		},
		[mapStackEntries],
	)

	return {
		isMentionVisible,
		refs,
		presentationAuthorization,
		timeMaps: indexedTimeMaps.contentBySource,
		timeMapEvents: indexedTimeMaps.eventsBySource,
	}
}
