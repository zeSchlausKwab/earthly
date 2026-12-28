/**
 * Entity suggestions for the $-mention picker.
 *
 * Combines:
 *   1. Loaded kind-37528 Time Maps in `eventStore` (whole Time Map `nostr:<naddr>`
 *      plus chronological step sub-items `nostr:<naddr>#at=<step.at>` with
 *      formatted date + label preview).
 *   2. Relay NIP-50 search (`src/lib/search`) for unloaded datasets, contexts,
 *      stories, and Time Maps.
 *
 * Entity mentions insert GeoMention nodes whose serialized NIP-27 text is what
 * the Story `naddr` -> `a` mirror and `RichContentRenderer` consume (SPEC §4.1).
 */

import { nip19, type NostrEvent } from 'nostr-tools'
import { indexPresentationTimeMapEvents } from '@/lib/map-presentation/runtime'
import { ARTICLE_KIND, GEO_EVENT_KIND, MAP_CONTEXT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { eventStore } from '@/lib/nostr/store'
import {
	formatTemporalRange,
	getTimeMapContent,
	getTimeMapId,
	getTimeMapTaxonomy,
	isTimeMap,
	parseTimeMapContent,
	sortTimeMapSteps,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import { searchEntityEvents } from '@/lib/search'
import type { GeoFeatureItem } from './GeoRichTextEditor'

/**
 * Kinds surfaced as mention suggestions. Beacons/sightings are excluded —
 * they are ephemeral and their chips would dangle after expiry.
 */
export const MENTIONABLE_KINDS = [GEO_EVENT_KIND, MAP_CONTEXT_KIND, ARTICLE_KIND, TIME_MAP_KIND]

const KIND_TO_MENTION_TYPE: Record<
	number,
	{ entityType: GeoFeatureItem['entityType']; label: string }
> = {
	[GEO_EVENT_KIND]: { entityType: 'dataset', label: 'Dataset' },
	[MAP_CONTEXT_KIND]: { entityType: 'context', label: 'Context' },
	[ARTICLE_KIND]: { entityType: 'story', label: 'Story' },
	[TIME_MAP_KIND]: { entityType: 'dataset', label: 'Time Map' },
}

const MIN_QUERY_LENGTH = 2
const RELAY_SUGGESTION_LIMIT = 6
const RELAY_TIMEOUT_MS = 4000
const DEFAULT_MAX_TIME_MAP_STEPS = 12

export interface SearchMentionEntitiesOptions {
	/** Deterministic test seam overriding `eventStore.getTimeline({ kinds: [TIME_MAP_KIND] })`. */
	readonly loadedTimeMaps?: readonly NostrEvent[]
	/** Deterministic test seam overriding relay NIP-50 lookup. */
	readonly searchRelay?: typeof searchEntityEvents
	/** Max chronological step sub-items expanded per Time Map. */
	readonly maxStepsPerTimeMap?: number
}

function encodeEntityAddress(event: NostrEvent, dTag: string): string | null {
	try {
		return nip19.naddrEncode({ kind: event.kind, pubkey: event.pubkey, identifier: dTag })
	} catch {
		return null
	}
}

function parseTimeMapTitle(event: NostrEvent, dTag: string): string {
	const parsed = parseTimeMapContent(event.content)
	if (parsed?.title.trim()) return parsed.title.trim()
	try {
		const raw = JSON.parse(event.content) as Record<string, unknown>
		if (typeof raw.title === 'string' && raw.title.trim()) return raw.title.trim()
		if (typeof raw.name === 'string' && raw.name.trim()) return raw.name.trim()
	} catch {
		// fall back to dTag
	}
	return dTag
}

/** Build the formatted date + optional editorial label preview for a Time Map step. */
export function formatTimeMapStepPreview(step: Pick<TimeMapStepV1, 'at' | 'end' | 'label'>): string {
	const datePreview = formatTemporalRange(step.at, step.end)
	const stepLabel = step.label?.trim()
	return stepLabel ? `${datePreview} · ${stepLabel}` : datePreview
}

function buildTimeMapStepMentionItem(
	naddr: string,
	timeMapTitle: string,
	step: TimeMapStepV1,
): GeoFeatureItem {
	// Store the `#at=<step.at>` fragment on `address` (with `featureId` omitted) so
	// TipTap's `stringifyNostrAddressReference` emits literal `nostr:<naddr>#at=<step.at>`
	// without percent-encoding `=` or UTC colons.
	const stepAddress = `${naddr}#at=${step.at}`
	return {
		id: stepAddress,
		name: formatTimeMapStepPreview(step),
		address: stepAddress,
		entityType: 'dataset',
		datasetName: `Time Map · ${timeMapTitle}`,
		geometryType: 'Time Map Step',
	}
}

/** Map a relay entity event to a single address-only mention item (null when not addressable). */
export function entityEventToMentionItem(event: NostrEvent): GeoFeatureItem | null {
	const mapping = KIND_TO_MENTION_TYPE[event.kind]
	const dTag = event.tags.find((t) => t[0] === 'd')?.[1]
	if (!mapping || !dTag) return null

	const address = encodeEntityAddress(event, dTag)
	if (!address) return null

	if (event.kind === TIME_MAP_KIND) {
		const title = parseTimeMapTitle(event, dTag)
		return {
			id: address,
			name: title,
			address,
			entityType: mapping.entityType,
			datasetName: mapping.label,
			geometryType: 'Time Map',
		}
	}

	let content: Record<string, unknown> = {}
	try {
		content = JSON.parse(event.content) as Record<string, unknown>
	} catch {
		// name falls back to the d tag
	}
	const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
	const name = str(content.name) ?? str(content.title) ?? dTag

	return {
		id: address,
		name,
		address,
		entityType: mapping.entityType,
		// Rendered as the dropdown subtitle — tells the user this is a
		// relay-wide entity, not a loaded feature.
		datasetName: mapping.label,
	}
}

/**
 * Expand a kind-37528 Time Map event into the whole Time Map item (`nostr:<naddr>`)
 * followed by chronological step sub-items (`nostr:<naddr>#at=<step.at>`).
 */
export function timeMapEventToMentionItems(
	event: NostrEvent,
	options: { readonly maxSteps?: number } = {},
): GeoFeatureItem[] {
	if (event.kind !== TIME_MAP_KIND) return []
	const dTag = getTimeMapId(event)
	if (!dTag) return []

	const wholeItem = entityEventToMentionItem(event)
	if (!wholeItem) return []

	const parsed = parseTimeMapContent(event.content)
	if (!parsed || parsed.steps.length === 0) return [wholeItem]

	const sortedSteps = sortTimeMapSteps(parsed.steps)
	const stepItems: GeoFeatureItem[] = []
	const seenAt = new Set<string>()
	const maxSteps = options.maxSteps ?? sortedSteps.length

	for (const step of sortedSteps) {
		if (stepItems.length >= maxSteps) break
		if (seenAt.has(step.at)) continue
		seenAt.add(step.at)
		stepItems.push(buildTimeMapStepMentionItem(wholeItem.address, wholeItem.name, step))
	}

	return [wholeItem, ...stepItems]
}

/** Expand any mentionable entity event into one or more `$` suggestion items. */
export function entityEventToMentionItems(
	event: NostrEvent,
	options: { readonly maxStepsPerTimeMap?: number } = {},
): GeoFeatureItem[] {
	if (event.kind === TIME_MAP_KIND) {
		return timeMapEventToMentionItems(event, {
			maxSteps: options.maxStepsPerTimeMap ?? DEFAULT_MAX_TIME_MAP_STEPS,
		})
	}
	const item = entityEventToMentionItem(event)
	return item ? [item] : []
}

function stepMatchesQuery(step: TimeMapStepV1, lowerQuery: string): boolean {
	return (
		step.at.toLowerCase().includes(lowerQuery) ||
		(step.end?.toLowerCase().includes(lowerQuery) ?? false) ||
		step.id.toLowerCase().includes(lowerQuery) ||
		(step.label?.toLowerCase().includes(lowerQuery) ?? false) ||
		formatTimeMapStepPreview(step).toLowerCase().includes(lowerQuery)
	)
}

/**
 * Search loaded kind-37528 Time Maps in memory (defaulting to `eventStore`),
 * returning the whole Time Map item (`nostr:<naddr>`) plus matching chronological
 * step sub-items (`nostr:<naddr>#at=<step.at>`).
 */
export function searchLoadedTimeMapMentions(
	query: string,
	events: readonly NostrEvent[] = eventStore.getTimeline({ kinds: [TIME_MAP_KIND] }),
	options: { readonly maxStepsPerTimeMap?: number } = {},
): GeoFeatureItem[] {
	const trimmed = query.trim()
	const lowerQuery = trimmed.toLowerCase()
	const indexed = indexPresentationTimeMapEvents(events.filter(isTimeMap))
	const sortedEvents = [...indexed.values()].sort(
		(left, right) => right.created_at - left.created_at || right.id.localeCompare(left.id),
	)
	const maxSteps = options.maxStepsPerTimeMap ?? DEFAULT_MAX_TIME_MAP_STEPS
	const items: GeoFeatureItem[] = []

	for (const event of sortedEvents) {
		const dTag = getTimeMapId(event)
		if (!dTag) continue
		const wholeItem = entityEventToMentionItem(event)
		if (!wholeItem) continue

		const content = getTimeMapContent(event)
		const taxonomy = getTimeMapTaxonomy(event)
		const sortedSteps = sortTimeMapSteps(content.steps)

		const headerMatches =
			!lowerQuery ||
			wholeItem.name.toLowerCase().includes(lowerQuery) ||
			dTag.toLowerCase().includes(lowerQuery) ||
			(content.summary?.toLowerCase().includes(lowerQuery) ?? false) ||
			taxonomy.hashtags.some((tag) => tag.toLowerCase().includes(lowerQuery)) ||
			taxonomy.topics.some((topic) => topic.toLowerCase().includes(lowerQuery)) ||
			taxonomy.regions.some((region) => region.toLowerCase().includes(lowerQuery))

		const matchingSteps = lowerQuery
			? sortedSteps.filter((step) => stepMatchesQuery(step, lowerQuery))
			: sortedSteps

		if (!headerMatches && matchingSteps.length === 0) continue

		const stepsToEmit = headerMatches ? sortedSteps : matchingSteps
		items.push(wholeItem)
		const seenAt = new Set<string>()
		let addedSteps = 0
		for (const step of stepsToEmit) {
			if (addedSteps >= maxSteps) break
			if (seenAt.has(step.at)) continue
			seenAt.add(step.at)
			items.push(buildTimeMapStepMentionItem(wholeItem.address, wholeItem.name, step))
			addedSteps += 1
		}
	}

	return items
}

/** One-shot lookup combining loaded Time Maps and relay NIP-50 entity search. Never throws. */
export async function searchMentionEntities(
	query: string,
	options: SearchMentionEntitiesOptions = {},
): Promise<GeoFeatureItem[]> {
	const trimmed = query.trim()
	if (trimmed.length < MIN_QUERY_LENGTH) return []

	const loadedTimeMaps = searchLoadedTimeMapMentions(trimmed, options.loadedTimeMaps, {
		maxStepsPerTimeMap: options.maxStepsPerTimeMap,
	})

	let relayItems: GeoFeatureItem[] = []
	try {
		const searchRelay = options.searchRelay ?? searchEntityEvents
		const events = await searchRelay(
			{ text: trimmed },
			{ kinds: MENTIONABLE_KINDS, limit: RELAY_SUGGESTION_LIMIT, timeoutMs: RELAY_TIMEOUT_MS },
		)
		relayItems = events.flatMap((event) =>
			entityEventToMentionItems(event, { maxStepsPerTimeMap: options.maxStepsPerTimeMap }),
		)
	} catch {
		// Relay lookup is best-effort; keep loaded Time Map suggestions intact.
	}

	return mergeMentionItems(
		loadedTimeMaps,
		relayItems,
		Math.max(10, loadedTimeMaps.length + relayItems.length),
	)
}

/**
 * Merge local (loaded) matches with relay results: local first, relay
 * deduped against local, capped for the dropdown.
 *
 * The dedup key includes the featureId: a loaded FEATURE mention shares the
 * dataset's naddr but targets a different thing than the relay's
 * dataset-level (address-only) mention — both belong in the list.
 * Time Map step mentions embed `#at=<step.at>` in `address`, so each step
 * remains distinct from the whole Time Map and from sibling steps.
 */
export function mergeMentionItems(
	local: GeoFeatureItem[],
	relay: GeoFeatureItem[],
	cap = 10,
): GeoFeatureItem[] {
	const key = (item: GeoFeatureItem) => `${item.address}#${item.featureId ?? ''}`
	const seen = new Set(local.map(key))
	const merged = [...local]
	for (const item of relay) {
		if (seen.has(key(item))) continue
		seen.add(key(item))
		merged.push(item)
	}
	return merged.slice(0, cap)
}
