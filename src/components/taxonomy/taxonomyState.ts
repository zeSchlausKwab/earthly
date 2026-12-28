import type { IEventStore } from 'applesauce-core'
import { useSyncExternalStore } from 'react'
import { readScopedStorage, writeScopedStorage } from '@/features/geo-editor/store/persistence'
import type { CollectionMeta } from '@/features/geo-editor/types'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	MAP_CONTEXT_KIND,
	TEMPORAL_SIGHTING_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import {
	EARTHLY_ROLE_VOCAB,
	EARTHLY_TOPIC_NAMESPACE,
	EARTHLY_TOPIC_VOCAB,
	type EntityTaxonomy,
	ISO_COUNTRY_NAMESPACE,
	normalizeHashtag,
	normalizeIsoCountryCode,
} from '@/lib/nostr/tags'
import { formatScopedLabel, type SearchQuery } from '@/lib/search'
import { hasEarthlyNavigator, replaceEarthlySearch } from '@/router/navigation'

/** Structured + freeform taxonomy fields authored on Earthly entities. */
export interface TaxonomySelection {
	topics: string[]
	regions: string[]
	hashtags: string[]
}

/** Browse / Explore / Search taxonomy filter state (synced with URL query params). */
export interface TaxonomyFilterValue extends TaxonomySelection {
	includeSnapshots: boolean
}

export const EMPTY_TAXONOMY_SELECTION: TaxonomySelection = {
	topics: [],
	regions: [],
	hashtags: [],
}

export const DEFAULT_TAXONOMY_FILTER: TaxonomyFilterValue = {
	topics: [],
	regions: [],
	hashtags: [],
	includeSnapshots: false,
}

export interface IsoCountryOption {
	readonly code: string
	readonly name: string
}

/** Curated ISO-3166-1 alpha-2 suggestions for `<datalist>` autocomplete. */
export const COMMON_ISO_COUNTRIES: readonly IsoCountryOption[] = [
	{ code: 'AF', name: 'Afghanistan' },
	{ code: 'AR', name: 'Argentina' },
	{ code: 'AT', name: 'Austria' },
	{ code: 'AU', name: 'Australia' },
	{ code: 'BD', name: 'Bangladesh' },
	{ code: 'BE', name: 'Belgium' },
	{ code: 'BR', name: 'Brazil' },
	{ code: 'CA', name: 'Canada' },
	{ code: 'CH', name: 'Switzerland' },
	{ code: 'CL', name: 'Chile' },
	{ code: 'CN', name: 'China' },
	{ code: 'CO', name: 'Colombia' },
	{ code: 'CU', name: 'Cuba' },
	{ code: 'CZ', name: 'Czechia' },
	{ code: 'DE', name: 'Germany' },
	{ code: 'DK', name: 'Denmark' },
	{ code: 'DZ', name: 'Algeria' },
	{ code: 'EC', name: 'Ecuador' },
	{ code: 'EG', name: 'Egypt' },
	{ code: 'ES', name: 'Spain' },
	{ code: 'ET', name: 'Ethiopia' },
	{ code: 'FI', name: 'Finland' },
	{ code: 'FR', name: 'France' },
	{ code: 'GB', name: 'United Kingdom' },
	{ code: 'GR', name: 'Greece' },
	{ code: 'HU', name: 'Hungary' },
	{ code: 'ID', name: 'Indonesia' },
	{ code: 'IE', name: 'Ireland' },
	{ code: 'IL', name: 'Israel' },
	{ code: 'IN', name: 'India' },
	{ code: 'IQ', name: 'Iraq' },
	{ code: 'IR', name: 'Iran' },
	{ code: 'IT', name: 'Italy' },
	{ code: 'JP', name: 'Japan' },
	{ code: 'KE', name: 'Kenya' },
	{ code: 'KP', name: 'North Korea' },
	{ code: 'KR', name: 'South Korea' },
	{ code: 'LB', name: 'Lebanon' },
	{ code: 'LY', name: 'Libya' },
	{ code: 'MA', name: 'Morocco' },
	{ code: 'MM', name: 'Myanmar' },
	{ code: 'MX', name: 'Mexico' },
	{ code: 'MY', name: 'Malaysia' },
	{ code: 'NG', name: 'Nigeria' },
	{ code: 'NL', name: 'Netherlands' },
	{ code: 'NO', name: 'Norway' },
	{ code: 'NZ', name: 'New Zealand' },
	{ code: 'PA', name: 'Panama' },
	{ code: 'PE', name: 'Peru' },
	{ code: 'PH', name: 'Philippines' },
	{ code: 'PK', name: 'Pakistan' },
	{ code: 'PL', name: 'Poland' },
	{ code: 'PS', name: 'Palestine' },
	{ code: 'PT', name: 'Portugal' },
	{ code: 'RO', name: 'Romania' },
	{ code: 'RU', name: 'Russia' },
	{ code: 'SA', name: 'Saudi Arabia' },
	{ code: 'SD', name: 'Sudan' },
	{ code: 'SE', name: 'Sweden' },
	{ code: 'SG', name: 'Singapore' },
	{ code: 'SY', name: 'Syria' },
	{ code: 'TH', name: 'Thailand' },
	{ code: 'TR', name: 'Turkey' },
	{ code: 'TW', name: 'Taiwan' },
	{ code: 'UA', name: 'Ukraine' },
	{ code: 'US', name: 'United States' },
	{ code: 'VE', name: 'Venezuela' },
	{ code: 'VN', name: 'Vietnam' },
	{ code: 'YE', name: 'Yemen' },
	{ code: 'ZA', name: 'South Africa' },
]

const COUNTRY_NAME_BY_CODE = new Map(
	COMMON_ISO_COUNTRIES.map((entry) => [entry.code, entry.name]),
)
const COUNTRY_CODE_BY_NAME = new Map(
	COMMON_ISO_COUNTRIES.map((entry) => [entry.name.toLowerCase(), entry.code]),
)
const TOPIC_VOCAB_SET = new Set<string>(EARTHLY_TOPIC_VOCAB)
const ROLE_VOCAB_SET = new Set<string>(EARTHLY_ROLE_VOCAB)

/** Format an `earthly:topic` token for human-readable chips and buttons. */
export function formatTopicLabel(topic: string): string {
	const trimmed = topic.trim().toLowerCase()
	if (trimmed === 'osint') return 'OSINT'
	if (!trimmed) return ''
	return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
}

/** Resolve a human-readable country name for a 2-letter ISO code when known. */
export function getCountryName(code: string): string | undefined {
	return COUNTRY_NAME_BY_CODE.get(code.trim().toUpperCase())
}

/** Deduplicate and normalize a taxonomy selection while preserving TAX-01 disjointness. */
export function normalizeTaxonomySelection(
	selection?: Partial<TaxonomySelection> | null,
): TaxonomySelection {
	const topics: string[] = []
	const topicSet = new Set<string>()
	for (const raw of selection?.topics ?? []) {
		const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
		if (!value || topicSet.has(value)) continue
		topicSet.add(value)
		topics.push(value)
	}

	const regions: string[] = []
	const regionSet = new Set<string>()
	for (const raw of selection?.regions ?? []) {
		const code = normalizeIsoCountryCode(raw)
		if (!code || regionSet.has(code)) continue
		regionSet.add(code)
		regions.push(code)
	}

	const blockedHashtags = new Set<string>([
		...topics,
		...regions.map((code) => code.toLowerCase()),
		...ROLE_VOCAB_SET,
	])
	const hashtags: string[] = []
	const hashtagSet = new Set<string>()
	for (const raw of selection?.hashtags ?? []) {
		const normalized = normalizeHashtag(raw)
		if (!normalized || hashtagSet.has(normalized) || blockedHashtags.has(normalized)) continue
		hashtagSet.add(normalized)
		hashtags.push(normalized)
	}

	return { topics, regions, hashtags }
}

export type TaxonomyCandidateResult =
	| { ok: true; value: string; removedHashtag?: string }
	| { ok: false; error: string }

/**
 * Parse and validate an ISO-3166-1 alpha-2 region candidate.
 * Accepts 2-letter codes (`CU`, `cu`), datalist strings (`CU — Cuba`), or common names (`Cuba`).
 */
export function validateRegionCandidate(
	raw: string,
	existingRegions: readonly string[],
	existingHashtags: readonly string[] = [],
): TaxonomyCandidateResult {
	const trimmed = raw.trim()
	if (!trimmed) {
		return { ok: false, error: 'Enter a 2-letter country code (e.g. CU, US, DE).' }
	}
	let code = normalizeIsoCountryCode(trimmed)
	if (!code) {
		const prefixMatch = /^([A-Za-z]{2})\s*[-—–:]/.exec(trimmed)
		if (prefixMatch?.[1]) {
			code = normalizeIsoCountryCode(prefixMatch[1])
		}
	}
	if (!code) {
		code = COUNTRY_CODE_BY_NAME.get(trimmed.toLowerCase()) ?? null
	}
	if (!code) {
		return {
			ok: false,
			error: 'Use a 2-letter ISO-3166-1 country code (e.g. CU, US, DE).',
		}
	}
	if (existingRegions.some((entry) => entry.toUpperCase() === code)) {
		return { ok: false, error: `Region ${code} is already added.` }
	}
	const collidingHashtag = existingHashtags.find((tag) => tag.toLowerCase() === code.toLowerCase())
	return { ok: true, value: code, removedHashtag: collidingHashtag }
}

/**
 * Normalize and validate a freeform `#t` hashtag candidate.
 * Rejects empty values, duplicates, and TAX-01 controlled-label collisions with actionable feedback.
 */
export function validateHashtagCandidate(
	raw: string,
	context: {
		hashtags: readonly string[]
		topics: readonly string[]
		regions: readonly string[]
		categories?: readonly string[]
	},
): TaxonomyCandidateResult {
	const normalized = normalizeHashtag(raw)
	if (!normalized) {
		return { ok: false, error: 'Enter letters or numbers for a hashtag.' }
	}
	if (context.hashtags.includes(normalized)) {
		return { ok: false, error: `#${normalized} is already added.` }
	}
	if (context.topics.some((topic) => topic.toLowerCase() === normalized)) {
		return {
			ok: false,
			error: `"${normalized}" is already selected as a Topic.`,
		}
	}
	if (TOPIC_VOCAB_SET.has(normalized)) {
		return {
			ok: false,
			error: `"${normalized}" is a structured Topic — select it under Topics instead.`,
		}
	}
	const matchingRegion = context.regions.find((region) => region.toLowerCase() === normalized)
	if (matchingRegion) {
		return {
			ok: false,
			error: `"${normalized}" matches selected region ${matchingRegion} — keep it under Regions.`,
		}
	}
	if (ROLE_VOCAB_SET.has(normalized)) {
		return {
			ok: false,
			error: `"${normalized}" is a reserved catalog role label.`,
		}
	}
	if (context.categories?.some((category) => category.toLowerCase() === normalized)) {
		return {
			ok: false,
			error: `"${normalized}" is already used as a feature category label.`,
		}
	}
	return { ok: true, value: normalized }
}

/** True when any structured facet, hashtag, or snapshot toggle differs from default. */
export function hasActiveTaxonomyFilter(filter: TaxonomyFilterValue): boolean {
	return (
		filter.topics.length > 0 ||
		filter.regions.length > 0 ||
		filter.hashtags.length > 0 ||
		filter.includeSnapshots
	)
}

/** Count of active topic + region + hashtag constraints. */
export function countActiveTaxonomyFacets(filter: TaxonomySelection): number {
	return filter.topics.length + filter.regions.length + filter.hashtags.length
}

/**
 * Evaluate whether an entity's extracted taxonomy satisfies the active filter.
 * Applies AND semantics across topics, regions, and hashtags, and hides
 * `earthly:role/snapshot` Maps by default unless `filter.includeSnapshots` is true.
 */
export function matchesTaxonomyFilter(
	taxonomy: Partial<EntityTaxonomy> | undefined,
	filter: TaxonomyFilterValue,
	options?: { isSnapshot?: boolean },
): boolean {
	const snapshot = Boolean(options?.isSnapshot || taxonomy?.roles?.includes('snapshot'))
	if (snapshot && !filter.includeSnapshots) return false

	if (filter.topics.length > 0) {
		const entityTopics = new Set((taxonomy?.topics ?? []).map((value) => value.toLowerCase()))
		for (const topic of filter.topics) {
			if (!entityTopics.has(topic.toLowerCase())) return false
		}
	}

	if (filter.regions.length > 0) {
		const entityRegions = new Set((taxonomy?.regions ?? []).map((value) => value.toUpperCase()))
		for (const region of filter.regions) {
			if (!entityRegions.has(region.toUpperCase())) return false
		}
	}

	if (filter.hashtags.length > 0) {
		const entityTags = new Set(
			(taxonomy?.hashtags ?? [])
				.map((value) => normalizeHashtag(value))
				.filter((value): value is string => value !== null),
		)
		for (const rawTag of filter.hashtags) {
			const tag = normalizeHashtag(rawTag)
			if (!tag || !entityTags.has(tag)) return false
		}
	}

	return true
}

/** Convert taxonomy filter facets into NIP-50 Earthly search extension constraints. */
export function toSearchQueryTaxonomy(
	filter?: Partial<TaxonomySelection>,
): Pick<SearchQuery, 'labels' | 'hashtags'> {
	const normalized = normalizeTaxonomySelection(filter)
	const labels: string[] = [
		...normalized.topics.map((topic) => formatScopedLabel(EARTHLY_TOPIC_NAMESPACE, topic)),
		...normalized.regions.map((region) => formatScopedLabel(ISO_COUNTRY_NAMESPACE, region)),
	]
	return {
		...(labels.length > 0 ? { labels } : {}),
		...(normalized.hashtags.length > 0 ? { hashtags: normalized.hashtags } : {}),
	}
}

/** Collect unique normalized catalog hashtags sorted by frequency, then alphabetically. */
export function collectCatalogHashtags(
	sources: Iterable<readonly string[] | undefined>,
	maxCount = 60,
): string[] {
	const counts = new Map<string, number>()
	for (const list of sources) {
		if (!list) continue
		for (const raw of list) {
			const normalized = normalizeHashtag(raw)
			if (!normalized || TOPIC_VOCAB_SET.has(normalized) || ROLE_VOCAB_SET.has(normalized)) {
				continue
			}
			counts.set(normalized, (counts.get(normalized) ?? 0) + 1)
		}
	}
	return [...counts.entries()]
		.sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
		.slice(0, maxCount)
		.map(([tag]) => tag)
}

/** Collect live catalog `#t` hashtags from loaded Earthly entities in the event store. */
export function collectStoreCatalogHashtags(
	store: Pick<IEventStore, 'getByFilters'>,
	maxCount = 60,
): string[] {
	try {
		const events = store.getByFilters({
			kinds: [
				GEO_EVENT_KIND,
				MAP_CONTEXT_KIND,
				ARTICLE_KIND,
				TEMPORAL_SIGHTING_KIND,
				TIME_MAP_KIND,
			],
		})
		return collectCatalogHashtags(
			events.map((event) =>
				event.tags
					.filter((tag) => tag[0] === 't' && typeof tag[1] === 'string')
					.map((tag) => tag[1] as string),
			),
			maxCount,
		)
	} catch {
		return []
	}
}

// =====================================================================
// URL query parameter serialization (`?topic=...&region=...&tag=...`)
// =====================================================================

function splitParamValues(values: string[]): string[] {
	return values.flatMap((entry) =>
		entry
			.split(',')
			.map((part) => part.trim())
			.filter(Boolean),
	)
}

export function readTaxonomyFilterFromSearchParams(params: URLSearchParams): TaxonomyFilterValue {
	const rawTopics = splitParamValues(params.getAll('topic'))
	const rawRegions = splitParamValues(params.getAll('region'))
	const rawTags = splitParamValues(params.getAll('tag'))
	const normalized = normalizeTaxonomySelection({
		topics: rawTopics,
		regions: rawRegions,
		hashtags: rawTags,
	})
	const snapParam = params.get('snapshots') ?? params.get('includeSnapshots')
	const includeSnapshots = snapParam === '1' || snapParam === 'true'
	return { ...normalized, includeSnapshots }
}

export function writeTaxonomyFilterToSearchParams(
	params: URLSearchParams,
	filter: TaxonomyFilterValue,
): void {
	params.delete('topic')
	params.delete('region')
	params.delete('tag')
	params.delete('snapshots')
	params.delete('includeSnapshots')

	const normalized = normalizeTaxonomySelection(filter)
	for (const topic of normalized.topics) params.append('topic', topic)
	for (const region of normalized.regions) params.append('region', region)
	for (const tag of normalized.hashtags) params.append('tag', tag)
	if (filter.includeSnapshots) params.set('snapshots', '1')
}

export function syncTaxonomyFilterToUrl(filter: TaxonomyFilterValue): void {
	if (typeof window === 'undefined' || !window.location) return
	if (hasEarthlyNavigator()) {
		replaceEarthlySearch((search) => writeTaxonomyFilterToSearchParams(search, filter))
		return
	}
	try {
		const search = new URLSearchParams(window.location.search)
		writeTaxonomyFilterToSearchParams(search, filter)
		const query = search.toString()
		const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`
		window.history?.replaceState?.(window.history.state, '', nextUrl)
	} catch {
		// Non-browser / read-only location test harness
	}
}

// =====================================================================
// Shared URL-backed taxonomy filter store (Browse + Chip click sync)
// =====================================================================

let sharedFilterInitialized = false
let sharedTaxonomyFilter: TaxonomyFilterValue = DEFAULT_TAXONOMY_FILTER
const sharedFilterListeners = new Set<() => void>()
let popstateAttached = false

function filtersEqual(left: TaxonomyFilterValue, right: TaxonomyFilterValue): boolean {
	return (
		left.includeSnapshots === right.includeSnapshots &&
		left.topics.length === right.topics.length &&
		left.regions.length === right.regions.length &&
		left.hashtags.length === right.hashtags.length &&
		left.topics.every((value, index) => value === right.topics[index]) &&
		left.regions.every((value, index) => value === right.regions[index]) &&
		left.hashtags.every((value, index) => value === right.hashtags[index])
	)
}

function ensureSharedFilterInitialized(): void {
	if (sharedFilterInitialized) return
	sharedFilterInitialized = true
	if (typeof window !== 'undefined' && window.location) {
		sharedTaxonomyFilter = readTaxonomyFilterFromSearchParams(
			new URLSearchParams(window.location.search),
		)
		if (!popstateAttached && typeof window.addEventListener === 'function') {
			popstateAttached = true
			window.addEventListener('popstate', syncSharedTaxonomyFilterFromLocation)
		}
	}
}

function emitSharedFilterChange(): void {
	for (const listener of sharedFilterListeners) listener()
}

export function syncSharedTaxonomyFilterFromLocation(): void {
	if (typeof window === 'undefined' || !window.location) return
	const next = readTaxonomyFilterFromSearchParams(new URLSearchParams(window.location.search))
	if (filtersEqual(sharedTaxonomyFilter, next)) return
	sharedTaxonomyFilter = next
	emitSharedFilterChange()
}

export function getSharedTaxonomyFilter(): TaxonomyFilterValue {
	ensureSharedFilterInitialized()
	return sharedTaxonomyFilter
}

export function subscribeSharedTaxonomyFilter(listener: () => void): () => void {
	ensureSharedFilterInitialized()
	sharedFilterListeners.add(listener)
	return () => {
		sharedFilterListeners.delete(listener)
	}
}

export function setSharedTaxonomyFilter(
	next:
		| TaxonomyFilterValue
		| ((current: TaxonomyFilterValue) => TaxonomyFilterValue),
	options: { syncUrl?: boolean } = {},
): void {
	ensureSharedFilterInitialized()
	const resolved = typeof next === 'function' ? next(sharedTaxonomyFilter) : next
	const normalized: TaxonomyFilterValue = {
		...normalizeTaxonomySelection(resolved),
		includeSnapshots: Boolean(resolved.includeSnapshots),
	}
	if (filtersEqual(sharedTaxonomyFilter, normalized)) return
	sharedTaxonomyFilter = normalized
	if (options.syncUrl !== false) syncTaxonomyFilterToUrl(normalized)
	emitSharedFilterChange()
}

export function toggleSharedTaxonomyTopic(topic: string): void {
	const value = topic.trim().toLowerCase()
	if (!value) return
	setSharedTaxonomyFilter((current) => {
		const exists = current.topics.includes(value)
		return {
			...current,
			topics: exists
				? current.topics.filter((entry) => entry !== value)
				: [...current.topics, value],
		}
	})
}

export function toggleSharedTaxonomyRegion(region: string): void {
	const code = normalizeIsoCountryCode(region)
	if (!code) return
	setSharedTaxonomyFilter((current) => {
		const exists = current.regions.includes(code)
		return {
			...current,
			regions: exists
				? current.regions.filter((entry) => entry !== code)
				: [...current.regions, code],
		}
	})
}

export function toggleSharedTaxonomyHashtag(tag: string): void {
	const normalized = normalizeHashtag(tag)
	if (!normalized) return
	setSharedTaxonomyFilter((current) => {
		const exists = current.hashtags.includes(normalized)
		return {
			...current,
			hashtags: exists
				? current.hashtags.filter((entry) => entry !== normalized)
				: [...current.hashtags, normalized],
		}
	})
}

export function resetSharedTaxonomyFilter(options: { syncUrl?: boolean } = {}): void {
	setSharedTaxonomyFilter(DEFAULT_TAXONOMY_FILTER, options)
}

/** Test-only reset to isolate URL-synced state across unit tests. */
export function resetSharedTaxonomyFilterForTests(): void {
	sharedFilterInitialized = false
	sharedTaxonomyFilter = DEFAULT_TAXONOMY_FILTER
	emitSharedFilterChange()
}

export function useSharedTaxonomyFilter(): TaxonomyFilterValue {
	return useSyncExternalStore(
		subscribeSharedTaxonomyFilter,
		getSharedTaxonomyFilter,
		() => DEFAULT_TAXONOMY_FILTER,
	)
}

// =====================================================================
// Editor draft taxonomy persistence helpers (Maps, Stories, Sightings)
// =====================================================================

/**
 * Reserved key inside `collectionMeta.customProperties` that holds unpublished
 * Map taxonomy edits until publish strips it from GeoJSON properties and writes
 * canonical NIP-32 `L`/`l` + `#t` Nostr tags.
 */
export const MAP_TAXONOMY_CUSTOM_PROP = 'earthly:taxonomy'

export function parseTaxonomyJson(raw: unknown): TaxonomySelection | null {
	if (typeof raw !== 'string') return null
	try {
		const parsed: unknown = JSON.parse(raw)
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
		const record = parsed as Record<string, unknown>
		const toStrings = (value: unknown) =>
			Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
		return normalizeTaxonomySelection({
			topics: toStrings(record.topics),
			regions: toStrings(record.regions),
			hashtags: toStrings(record.hashtags),
		})
	} catch {
		return null
	}
}

export function readMapDraftTaxonomy(
	collectionMeta: CollectionMeta,
	activeDataset?: { topics?: string[]; regions?: string[]; hashtags?: string[] } | null,
): TaxonomySelection {
	const stored = parseTaxonomyJson(collectionMeta.customProperties[MAP_TAXONOMY_CUSTOM_PROP])
	if (stored) return stored
	if (activeDataset) {
		return normalizeTaxonomySelection({
			topics: activeDataset.topics,
			regions: activeDataset.regions,
			hashtags: activeDataset.hashtags,
		})
	}
	return EMPTY_TAXONOMY_SELECTION
}

export function writeMapDraftTaxonomy(
	collectionMeta: CollectionMeta,
	selection: TaxonomySelection,
): CollectionMeta {
	const normalized = normalizeTaxonomySelection(selection)
	return {
		...collectionMeta,
		customProperties: {
			...collectionMeta.customProperties,
			[MAP_TAXONOMY_CUSTOM_PROP]: JSON.stringify(normalized),
		},
	}
}

export function stripInternalMapTaxonomyProp(
	customProperties: Record<string, unknown>,
): Record<string, unknown> {
	if (!(MAP_TAXONOMY_CUSTOM_PROP in customProperties)) return customProperties
	const next = { ...customProperties }
	delete next[MAP_TAXONOMY_CUSTOM_PROP]
	return next
}

const STORY_TAXONOMY_DRAFTS_KEY = 'earthly:story:taxonomy-drafts:v1'
const SIGHTING_TAXONOMY_DRAFTS_KEY = 'earthly:sighting:taxonomy-drafts:v1'

function readTaxonomyDraftMap(
	storageKey: string,
	pubkey?: string | null,
): Record<string, TaxonomySelection> {
	const parsed = readScopedStorage<unknown>(storageKey, null, pubkey)
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
	const out: Record<string, TaxonomySelection> = {}
	for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
		const record = raw as Record<string, unknown>
		const toStrings = (value: unknown) =>
			Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
		out[key] = normalizeTaxonomySelection({
			topics: toStrings(record.topics),
			regions: toStrings(record.regions),
			hashtags: toStrings(record.hashtags),
		})
	}
	return out
}

export function readStoryTaxonomyDraft(
	draftKey: string,
	pubkey?: string | null,
): TaxonomySelection | null {
	return readTaxonomyDraftMap(STORY_TAXONOMY_DRAFTS_KEY, pubkey)[draftKey] ?? null
}

export function writeStoryTaxonomyDraft(
	draftKey: string,
	selection: TaxonomySelection,
	pubkey?: string | null,
): void {
	const map = readTaxonomyDraftMap(STORY_TAXONOMY_DRAFTS_KEY, pubkey)
	map[draftKey] = normalizeTaxonomySelection(selection)
	writeScopedStorage(STORY_TAXONOMY_DRAFTS_KEY, map, pubkey)
}

export function clearStoryTaxonomyDraft(draftKey: string, pubkey?: string | null): void {
	const map = readTaxonomyDraftMap(STORY_TAXONOMY_DRAFTS_KEY, pubkey)
	if (!(draftKey in map)) return
	delete map[draftKey]
	writeScopedStorage(STORY_TAXONOMY_DRAFTS_KEY, map, pubkey)
}

export function readSightingTaxonomyDraft(
	draftKey: string,
	pubkey?: string | null,
): TaxonomySelection | null {
	return readTaxonomyDraftMap(SIGHTING_TAXONOMY_DRAFTS_KEY, pubkey)[draftKey] ?? null
}

export function writeSightingTaxonomyDraft(
	draftKey: string,
	selection: TaxonomySelection,
	pubkey?: string | null,
): void {
	const map = readTaxonomyDraftMap(SIGHTING_TAXONOMY_DRAFTS_KEY, pubkey)
	map[draftKey] = normalizeTaxonomySelection(selection)
	writeScopedStorage(SIGHTING_TAXONOMY_DRAFTS_KEY, map, pubkey)
}

export function clearSightingTaxonomyDraft(draftKey: string, pubkey?: string | null): void {
	const map = readTaxonomyDraftMap(SIGHTING_TAXONOMY_DRAFTS_KEY, pubkey)
	if (!(draftKey in map)) return
	delete map[draftKey]
	writeScopedStorage(SIGHTING_TAXONOMY_DRAFTS_KEY, map, pubkey)
}
