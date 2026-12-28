/**
 * Shared tag read/write seam for every Earthly entity kind (SPEC-02).
 *
 * Before this module each kind's `helpers.ts` / `factory.ts` carried its own
 * byte-near-identical copy of the bbox/`t`/`c`/`a` getters and the
 * filter-out-then-append setters. Centralising them here means a `geo-event`-shaped
 * and a `map-context`-shaped event round-trip those tags through the EXACT same
 * code path — proving no drift — and the four new Phase 8 kinds inherit the seam
 * instead of multiplying the copy-paste.
 *
 * Read getters keep the house caching discipline (`getOrComputeCachedValue` with
 * ONE shared `Symbol.for(...)` per tag NAME — not per entity kind). Write setters
 * are pure `string[][] -> string[][]` transformers the factories delegate to.
 */

import {
	createImetaTagForAttachment,
	getMediaAttachments,
	type MediaAttachment,
} from 'applesauce-common/helpers/file-metadata'
import { getOrComputeCachedValue } from 'applesauce-core/helpers/cache'
import { getTagValue, type NostrEvent } from 'applesauce-core/helpers/event'
import type { GeoBoundingBox } from '@/lib/nostr/geo-event'
import { lonLatToWorldGeohash } from '@/lib/worldGeohash'

// One memo symbol per tag NAME, shared across every entity kind.
const BboxSymbol = Symbol.for('earthly-tag-bbox')
const HashtagsSymbol = Symbol.for('earthly-tag-hashtags')
const ContextRefsSymbol = Symbol.for('earthly-tag-context-refs')
const ReferencedAddrsSymbol = Symbol.for('earthly-tag-referenced-addrs')
const ScopedLabelsSymbol = Symbol.for('earthly-tag-scoped-labels')
const TaxonomySymbol = Symbol.for('earthly-tag-taxonomy')

/** Maximum character length of a normalized freeform `#t` hashtag (SPEC §7.2). */
export const MAX_HASHTAG_LENGTH = 48

/**
 * Normalize a freeform `#t` hashtag into canonical lowercase kebab-case (SPEC §7.2):
 * trim → strip leading `#` → lowercase → collapse whitespace/underscores/repeated
 * punctuation to `-` → strip leading/trailing `-` → cap at 48 chars → null if empty.
 */
export function normalizeHashtag(raw: string): string | null {
	if (typeof raw !== 'string') return null
	const collapsed = raw
		.normalize('NFC')
		.trim()
		.replace(/^[\s#]+/, '')
		.toLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
		.replace(/^-+|-+$/g, '')
	if (!collapsed) return null
	const capped = Array.from(collapsed).slice(0, MAX_HASHTAG_LENGTH).join('').replace(/-+$/g, '')
	return capped.length > 0 ? capped : null
}

/** Normalize an ISO-3166-1 alpha-2 country/region code to uppercase 2-letter form. */
export function normalizeIsoCountryCode(raw: string): string | null {
	if (typeof raw !== 'string') return null
	const code = raw.trim().toUpperCase()
	return /^[A-Z]{2}$/.test(code) ? code : null
}

// =====================================================================
// Read getters (pure, cached) — every kind routes through these.
// =====================================================================

/** Read the `bbox` tag as a `[w,s,e,n]` tuple. Malformed/absent ⇒ undefined. */
export function getBbox(event: NostrEvent): GeoBoundingBox | undefined {
	return getOrComputeCachedValue(event, BboxSymbol, () => {
		const raw = getTagValue(event, 'bbox')
		if (!raw) return undefined
		const parts = raw.split(',').map((part) => Number.parseFloat(part.trim()))
		if (parts.length !== 4 || parts.some((value) => Number.isNaN(value))) return undefined
		return parts as GeoBoundingBox
	})
}

/**
 * Read the `g` geohash tag. Events publish multi-precision `g` tags (one per
 * prefix, see `setGeohash`) — this returns the most precise one.
 */
export function getGeohash(event: NostrEvent): string | undefined {
	let best: string | undefined
	for (const tag of event.tags) {
		if (tag[0] === 'g' && tag[1] && (!best || tag[1].length > best.length)) {
			best = tag[1]
		}
	}
	return best
}

/** Read freeform `t` hashtags. */
export function getHashtags(event: NostrEvent): string[] {
	return getOrComputeCachedValue(event, HashtagsSymbol, () =>
		event.tags
			.filter((tag) => tag[0] === 't' && typeof tag[1] === 'string')
			.map((tag) => tag[1] as string),
	)
}

/** Read `c` context references (coordinates of attached MapContexts). */
export function getContextRefs(event: NostrEvent): string[] {
	return getOrComputeCachedValue(event, ContextRefsSymbol, () =>
		event.tags
			.filter((tag) => tag[0] === 'c' && typeof tag[1] === 'string' && tag[1])
			.map((tag) => tag[1] as string),
	)
}

/** Read `a` referenced addressable-event coordinates. */
export function getReferencedAddresses(event: NostrEvent): string[] {
	return getOrComputeCachedValue(event, ReferencedAddrsSymbol, () =>
		event.tags
			.filter((tag) => tag[0] === 'a' && typeof tag[1] === 'string' && tag[1])
			.map((tag) => tag[1] as string),
	)
}

// =====================================================================
// Write setters (pure `string[][] -> string[][]`, filter-out-then-append).
// Factories delegate to these so the write shape never drifts per kind.
// =====================================================================

/** Replace the `bbox` tag. Undefined removes it. */
export function setBbox(tags: string[][], box: GeoBoundingBox | undefined): string[][] {
	const filtered = tags.filter((t) => t[0] !== 'bbox')
	return box ? [...filtered, ['bbox', box.join(',')]] : filtered
}

/**
 * Replace the `g` geohash tags, derived from a `[lon, lat]` centroid via
 * `lonLatToWorldGeohash`. Undefined centroid removes them.
 *
 * Emits ONE TAG PER PRECISION 1..N (most precise first) so relays can answer
 * viewport queries at any zoom level with exact `#g` tag matches, and
 * filter-verifying clients (which drop events that don't literally match the
 * filter) accept the results. See docs/GEO_SEARCH_REWRITE.md §4 Lane 1.
 */
export function setGeohash(
	tags: string[][],
	centroid: [number, number] | undefined,
	precision = 6,
): string[][] {
	const filtered = tags.filter((t) => t[0] !== 'g')
	if (!centroid) return filtered
	const [lon, lat] = centroid
	if (typeof lon !== 'number' || typeof lat !== 'number') return filtered
	if (Number.isNaN(lon) || Number.isNaN(lat)) return filtered
	const clamped = Math.min(7, Math.max(5, precision))
	const full = lonLatToWorldGeohash(clamped, lon, lat)
	return [...filtered, ...geohashPrefixes(full).map((prefix) => ['g', prefix])]
}

/**
 * All prefixes of a geohash, most precise first — the multi-precision `g`
 * tag set (see `setGeohash`). Factories that compute their geohash from a
 * FeatureCollection (geo-event/geo-proposal/geo-comment) route their tag
 * writes through this so every published geo event matches viewport `#g`
 * filters at any zoom level.
 */
export function geohashPrefixes(hash: string): string[] {
	const prefixes: string[] = []
	for (let p = hash.length; p >= 1; p--) {
		prefixes.push(hash.slice(0, p))
	}
	return prefixes
}

/**
 * Replace freeform `t` hashtags.
 *
 * Normalizes via `normalizeHashtag`, deduplicates (preserving first-seen order),
 * drops null/empty values, and enforces TAX-01 disjointness against ALL
 * controlled `l` label values across controlled NIP-32 namespaces (`earthly`,
 * `earthly:topic`, `ISO-3166-1`, `earthly:role`). Governed values are stripped
 * from the incoming set so the two lanes never overlap.
 */
export function setHashtags(tags: string[][], values: string[]): string[][] {
	const governed = controlledLabelValuesIn(tags)
	const seen = new Set<string>()
	const allowed: string[] = []
	for (const raw of values) {
		const normalized = normalizeHashtag(raw)
		if (!normalized) continue
		if (governed.has(normalized)) continue
		if (seen.has(normalized)) continue
		seen.add(normalized)
		allowed.push(normalized)
	}
	return [...tags.filter((t) => t[0] !== 't'), ...allowed.map((value) => ['t', value])]
}

/** Replace `c` context references. */
export function setContextRefs(tags: string[][], values: string[]): string[][] {
	return [
		...tags.filter((t) => t[0] !== 'c'),
		...values.filter(Boolean).map((value) => ['c', value]),
	]
}

/** Replace `a` referenced addresses. */
export function setReferencedAddresses(tags: string[][], values: string[]): string[][] {
	return [
		...tags.filter((t) => t[0] !== 'a'),
		...values.filter(Boolean).map((value) => ['a', value]),
	]
}

/**
 * Replace the `schema-hash` tag (the canonical hash of a Group's contribution
 * schema). Undefined/empty removes it. Mirrors `setReferencedAddresses`'s
 * filter-out-then-append shape so the Group factory delegates here instead of
 * inlining the write (no per-kind drift).
 */
export function setSchemaHash(tags: string[][], value: string | undefined): string[][] {
	const filtered = tags.filter((t) => t[0] !== 'schema-hash')
	return value ? [...filtered, ['schema-hash', value]] : filtered
}

// =====================================================================
// NIP-32 controlled-vocabulary labels (TAX-01 / SPEC §7.1)
// =====================================================================

/** Flat Earthly feature-category label namespace (D-06) for the `L`/`l` pair. */
export const EARTHLY_LABEL_NAMESPACE = 'earthly'

/** Starter controlled vocabulary for feature categories (D-07). */
export const FEATURE_CATEGORY_VOCAB = [
	'natural',
	'infrastructure',
	'amenity',
	'route',
	'boundary',
] as const

export type FeatureCategory = (typeof FEATURE_CATEGORY_VOCAB)[number]

/** Primary domain/topic facet namespace across Maps, Stories, Atlases, Sightings, Time Maps. */
export const EARTHLY_TOPIC_NAMESPACE = 'earthly:topic'

/** Starter controlled vocabulary for `earthly:topic` domain facets. */
export const EARTHLY_TOPIC_VOCAB = [
	'geopolitics',
	'conflict',
	'history',
	'osint',
	'energy',
	'maritime',
	'infrastructure',
	'transit',
	'urban',
	'nature',
	'environment',
	'economy',
	'climate',
	'culture',
] as const

export type EarthlyTopic = (typeof EARTHLY_TOPIC_VOCAB)[number]

/** Standardized ISO-3166-1 alpha-2 country/region facet namespace (direct NIP-32 precedent). */
export const ISO_COUNTRY_NAMESPACE = 'ISO-3166-1'

/** Catalog organization role namespace (e.g. Time Map child `37515` snapshots). */
export const EARTHLY_ROLE_NAMESPACE = 'earthly:role'

/** Controlled vocabulary for `earthly:role` catalog roles. */
export const EARTHLY_ROLE_VOCAB = ['snapshot'] as const

export type EarthlyRole = (typeof EARTHLY_ROLE_VOCAB)[number]

/** All Earthly-governed NIP-32 label namespaces enforced for TAX-01 disjointness. */
export const CONTROLLED_LABEL_NAMESPACES = [
	EARTHLY_LABEL_NAMESPACE,
	EARTHLY_TOPIC_NAMESPACE,
	ISO_COUNTRY_NAMESPACE,
	EARTHLY_ROLE_NAMESPACE,
] as const

export type ControlledLabelNamespace = (typeof CONTROLLED_LABEL_NAMESPACES)[number]

const CONTROLLED_NAMESPACE_SET = new Set<string>(CONTROLLED_LABEL_NAMESPACES)
const LOWERCASE_CONTROLLED_NAMESPACES = new Set<string>([
	EARTHLY_LABEL_NAMESPACE,
	EARTHLY_TOPIC_NAMESPACE,
	EARTHLY_ROLE_NAMESPACE,
])

/** Unified taxonomy projection across all controlled NIP-32 axes + freeform `#t`. */
export interface EntityTaxonomy {
	categories: string[]
	topics: string[]
	regions: string[]
	roles: string[]
	hashtags: string[]
}

function normalizeScopedLabelValue(namespace: string, raw: string): string | null {
	if (typeof raw !== 'string') return null
	if (namespace === ISO_COUNTRY_NAMESPACE) {
		return normalizeIsoCountryCode(raw)
	}
	const trimmed = raw.trim()
	if (!trimmed) return null
	if (LOWERCASE_CONTROLLED_NAMESPACES.has(namespace)) {
		return trimmed.toLowerCase()
	}
	return trimmed
}

/**
 * Lowercased values of all controlled `l` labels across Earthly's controlled
 * NIP-32 namespaces (`earthly`, `earthly:topic`, `ISO-3166-1`, `earthly:role`).
 */
function controlledLabelValuesIn(tags: string[][]): Set<string> {
	const values = new Set<string>()
	for (const tag of tags) {
		if (
			tag[0] !== 'l' ||
			typeof tag[1] !== 'string' ||
			!tag[1] ||
			typeof tag[2] !== 'string' ||
			!CONTROLLED_NAMESPACE_SET.has(tag[2])
		) {
			continue
		}
		values.add(tag[1].trim().toLowerCase())
		const normalized = normalizeHashtag(tag[1])
		if (normalized) values.add(normalized)
	}
	return values
}

function getScopedLabelsMap(event: NostrEvent): Map<string, string[]> {
	return getOrComputeCachedValue(event, ScopedLabelsSymbol, () => {
		const byNamespace = new Map<string, string[]>()
		for (const tag of event.tags) {
			if (tag[0] !== 'l' || typeof tag[1] !== 'string' || typeof tag[2] !== 'string' || !tag[2]) {
				continue
			}
			const ns = tag[2]
			const normalized = normalizeScopedLabelValue(ns, tag[1])
			if (!normalized) continue
			let list = byNamespace.get(ns)
			if (!list) {
				list = []
				byNamespace.set(ns, list)
			}
			if (!list.includes(normalized)) {
				list.push(normalized)
			}
		}
		return byNamespace
	})
}

/**
 * Read back `l` label values scoped to a single NIP-32 namespace without mixing
 * values from other namespaces.
 */
export function getScopedLabels(event: NostrEvent, namespace: string): string[] {
	const map = getScopedLabelsMap(event)
	const existing = map.get(namespace)
	if (existing) return existing
	const empty: string[] = []
	map.set(namespace, empty)
	return empty
}

/**
 * Replace a single NIP-32 `L`/`l` namespace slice without clobbering OTHER
 * namespaces (TAX-01 / SPEC §7.1).
 *
 * Emits exactly one `['L', namespace]` marker plus one `['l', value, namespace]`
 * per normalized unique value (preserving order). An empty normalized set strips
 * ONLY that namespace's `L`/`l` tags. Normalizes `ISO-3166-1` values to uppercase
 * 2-letter codes and Earthly-controlled namespaces to lowercase. Enforces `t`/`l`
 * disjointness against existing freeform `t` tags (throws on overlap).
 */
export function setScopedLabels(tags: string[][], namespace: string, values: string[]): string[][] {
	const trimmedNamespace = namespace.trim()
	if (!trimmedNamespace) {
		throw new Error('setScopedLabels: namespace must be non-empty')
	}

	const normalizedValues: string[] = []
	const seen = new Set<string>()
	for (const raw of values) {
		const normalized = normalizeScopedLabelValue(trimmedNamespace, raw)
		if (!normalized || seen.has(normalized)) continue
		seen.add(normalized)
		normalizedValues.push(normalized)
	}

	const existingHashtags = new Set<string>()
	for (const tag of tags) {
		if (tag[0] !== 't' || typeof tag[1] !== 'string') continue
		existingHashtags.add(tag[1].trim().toLowerCase())
		const normalizedTag = normalizeHashtag(tag[1])
		if (normalizedTag) existingHashtags.add(normalizedTag)
	}

	for (const value of normalizedValues) {
		const lower = value.toLowerCase()
		const normalizedAsTag = normalizeHashtag(value)
		if (existingHashtags.has(lower) || (normalizedAsTag && existingHashtags.has(normalizedAsTag))) {
			throw new Error(
				`Label "${value}" is already a freeform t hashtag — t/l disjointness violated (TAX-01)`,
			)
		}
	}

	const cleaned = tags.filter(
		(t) =>
			!(t[0] === 'L' && t[1] === trimmedNamespace) && !(t[0] === 'l' && t[2] === trimmedNamespace),
	)
	if (normalizedValues.length === 0) return cleaned
	return [
		...cleaned,
		['L', trimmedNamespace],
		...normalizedValues.map((value) => ['l', value, trimmedNamespace]),
	]
}

/**
 * Replace the `earthly` feature-category NIP-32 `L`/`l` label pair (TAX-01).
 * Backward-compatible alias over `setScopedLabels(tags, EARTHLY_LABEL_NAMESPACE, values)`
 * — operates on `earthly` ONLY without clobbering other namespaces.
 */
export function setLabels(tags: string[][], values: string[]): string[][] {
	return setScopedLabels(tags, EARTHLY_LABEL_NAMESPACE, values)
}

/** Read back only `earthly`-namespaced `l` label values. */
export function getLabels(event: NostrEvent): string[] {
	return getScopedLabels(event, EARTHLY_LABEL_NAMESPACE)
}

/** Replace `earthly:topic` NIP-32 domain/topic facet labels. */
export function setTopics(tags: string[][], values: string[]): string[][] {
	return setScopedLabels(tags, EARTHLY_TOPIC_NAMESPACE, values)
}

/** Read back `earthly:topic` NIP-32 domain/topic facet labels. */
export function getTopics(event: NostrEvent): string[] {
	return getScopedLabels(event, EARTHLY_TOPIC_NAMESPACE)
}

/** Replace `ISO-3166-1` NIP-32 country/region facet labels (uppercase 2-letter codes). */
export function setRegions(tags: string[][], values: string[]): string[][] {
	return setScopedLabels(tags, ISO_COUNTRY_NAMESPACE, values)
}

/** Read back `ISO-3166-1` NIP-32 country/region facet labels. */
export function getRegions(event: NostrEvent): string[] {
	return getScopedLabels(event, ISO_COUNTRY_NAMESPACE)
}

/** Replace `earthly:role` NIP-32 catalog role labels (e.g. `snapshot`). */
export function setRoles(tags: string[][], values: string[]): string[][] {
	return setScopedLabels(tags, EARTHLY_ROLE_NAMESPACE, values)
}

/** Read back `earthly:role` NIP-32 catalog role labels. */
export function getRoles(event: NostrEvent): string[] {
	return getScopedLabels(event, EARTHLY_ROLE_NAMESPACE)
}

/** Extract the complete hybrid taxonomy across all controlled axes + freeform hashtags. */
export function extractTaxonomy(event: NostrEvent): EntityTaxonomy {
	return getOrComputeCachedValue(event, TaxonomySymbol, () => ({
		categories: getLabels(event),
		topics: getTopics(event),
		regions: getRegions(event),
		roles: getRoles(event),
		hashtags: getHashtags(event),
	}))
}

/** True when the event carries `earthly:role` = `'snapshot'` (Time Map child snapshot). */
export function isSnapshotDataset(event: NostrEvent): boolean {
	return getRoles(event).includes('snapshot')
}

// =====================================================================
// NIP-92 `imeta` media attachments (SPEC §7.3)
// =====================================================================

/**
 * Read `imeta` media attachments in tag order. **The first attachment is the
 * primary image** (SPEC §7.3) — reordering tags is how a publisher changes the
 * primary. Delegates to the official applesauce parser; entries without a
 * `url` field are dropped (unrenderable).
 */
export function getImages(event: NostrEvent): MediaAttachment[] {
	return getMediaAttachments(event).filter((attachment) => Boolean(attachment.url))
}

/** The primary image (first `imeta` tag), if any. */
export function getPrimaryImage(event: NostrEvent): MediaAttachment | undefined {
	return getImages(event)[0]
}

/**
 * Replace the `imeta` tag set. Order is meaningful (first = primary). An empty
 * array strips all attachments; entries without a `url` are refused.
 */
export function setImages(tags: string[][], attachments: MediaAttachment[]): string[][] {
	for (const attachment of attachments) {
		if (!attachment.url) throw new Error('setImages: every media attachment needs a url')
	}
	return [
		...tags.filter((t) => t[0] !== 'imeta'),
		...attachments.map((attachment) => createImetaTagForAttachment(attachment)),
	]
}
