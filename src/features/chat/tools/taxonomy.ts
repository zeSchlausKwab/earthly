/**
 * Shared Hybrid Tag Taxonomy helpers for Chat & WebMCP entity authoring,
 * discovery, and publication (Phase A.4 + Phase B.4).
 *
 * Centralizes validation against `EARTHLY_TOPIC_VOCAB`, ISO-3166-1 alpha-2
 * region code normalization, `#t` hashtag normalization via `normalizeHashtag`,
 * TAX-01 disjointness enforcement, scoped local draft taxonomy persistence,
 * and non-blocking untagged public entity publish warnings.
 */

import type { FeatureCollection } from 'geojson'
import type { NostrEvent } from 'nostr-tools'
import { readScopedStorage, writeScopedStorage } from '@/features/geo-editor/store/persistence'
import {
	EARTHLY_TOPIC_VOCAB,
	extractTaxonomy,
	normalizeHashtag,
	normalizeIsoCountryCode,
	type EarthlyTopic,
} from '@/lib/nostr/tags'
import type { ToolJsonSchema } from './types'

/** FeatureCollection customProperties key holding Map draft taxonomy JSON. */
export const EARTHLY_TAXONOMY_PROPERTY = 'earthly:taxonomy'

/** Scoped localStorage key holding Story & Atlas draft taxonomy sidecars. */
const DOCUMENT_TAXONOMY_STORAGE_KEY = 'earthly:document:taxonomy-drafts:v1'

const VALID_TOPICS = new Set<string>(EARTHLY_TOPIC_VOCAB)

/** Comma-separated canonical `earthly:topic` vocabulary for LLM tool descriptions. */
export const EARTHLY_TOPIC_VOCAB_TEXT = EARTHLY_TOPIC_VOCAB.join(', ')

export interface NormalizedTaxonomy {
	topics: string[]
	regions: string[]
	hashtags: string[]
}

export interface CompactEntityTaxonomy {
	hashtags: string[]
	topics: string[]
	regions: string[]
	roles: string[]
}

export const EMPTY_TAXONOMY: Readonly<NormalizedTaxonomy> = Object.freeze({
	topics: [],
	regions: [],
	hashtags: [],
})

/** Reusable JSON Schema properties for entity authoring tools (Maps, Stories, Atlases, Time Maps). */
export const TAXONOMY_AUTHORING_SCHEMA_PROPERTIES: Record<string, ToolJsonSchema> = {
	topics: {
		type: 'array',
		maxItems: EARTHLY_TOPIC_VOCAB.length,
		items: { type: 'string', enum: [...EARTHLY_TOPIC_VOCAB] },
		description: `Optional structured domain/topic facets (NIP-32 earthly:topic). Choose canonical values from: ${EARTHLY_TOPIC_VOCAB_TEXT}.`,
	},
	regions: {
		type: 'array',
		maxItems: 50,
		items: { type: 'string', pattern: '^[A-Za-z]{2}$' },
		description:
			'Optional ISO-3166-1 alpha-2 country/region codes (e.g. "CU", "US", "VE", "DE"). Normalized to uppercase.',
	},
	hashtags: {
		type: 'array',
		maxItems: 50,
		items: { type: 'string', maxLength: 64 },
		description:
			'Optional freeform discovery hashtags (#t). Normalized to lowercase kebab-case (max 48 chars), deduplicated, and kept disjoint from controlled topics/regions (TAX-01).',
	},
}

/** Reusable JSON Schema properties for search/area query tools. */
export const TAXONOMY_SEARCH_SCHEMA_PROPERTIES: Record<string, ToolJsonSchema> = {
	topics: {
		type: 'array',
		maxItems: EARTHLY_TOPIC_VOCAB.length,
		items: { type: 'string', enum: [...EARTHLY_TOPIC_VOCAB] },
		description: `Filter by structured NIP-32 earthly:topic facets (maps to label:earthly:topic/<topic>). Canonical vocabulary: ${EARTHLY_TOPIC_VOCAB_TEXT}. AND semantics.`,
	},
	regions: {
		type: 'array',
		maxItems: 50,
		items: { type: 'string', pattern: '^[A-Za-z]{2}$' },
		description:
			'Filter by ISO-3166-1 alpha-2 country/region codes (maps to label:ISO-3166-1/<CODE>, e.g. "CU", "US", "DE"). AND semantics.',
	},
	hashtags: {
		type: 'array',
		maxItems: 50,
		items: { type: 'string', maxLength: 64 },
		description:
			'Freeform discovery hashtags (#t) the entity must carry (normalized to lowercase kebab-case). AND semantics.',
	},
}

export function isValidEarthlyTopic(value: string): value is EarthlyTopic {
	return VALID_TOPICS.has(value)
}

/**
 * Validate and normalize an optional `topics` array against `EARTHLY_TOPIC_VOCAB`.
 * Throws a descriptive error listing all valid canonical topics on invalid input.
 */
export function parseTopicsArg(value: unknown, fieldName = 'topics'): string[] | undefined {
	if (value === undefined) return undefined
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
		throw new Error(
			`${fieldName} must be an array of canonical earthly:topic strings: ${EARTHLY_TOPIC_VOCAB_TEXT}.`,
		)
	}
	const invalid: string[] = []
	const out: string[] = []
	const seen = new Set<string>()
	for (const raw of value as string[]) {
		const normalized = raw.trim().toLowerCase()
		if (!normalized) continue
		if (!VALID_TOPICS.has(normalized)) {
			invalid.push(raw)
			continue
		}
		if (!seen.has(normalized)) {
			seen.add(normalized)
			out.push(normalized)
		}
	}
	if (invalid.length > 0) {
		throw new Error(
			`Invalid ${fieldName} value(s): ${invalid.map((v) => JSON.stringify(v)).join(', ')}. Valid earthly:topic values: ${EARTHLY_TOPIC_VOCAB_TEXT}.`,
		)
	}
	return out
}

/**
 * Validate and normalize an optional `regions` array as ISO-3166-1 alpha-2 codes.
 * Throws a descriptive error if any code is not a 2-letter ASCII country code.
 */
export function parseRegionsArg(value: unknown, fieldName = 'regions'): string[] | undefined {
	if (value === undefined) return undefined
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
		throw new Error(
			`${fieldName} must be an array of ISO-3166-1 alpha-2 two-letter country codes (e.g. "CU", "US", "DE").`,
		)
	}
	const invalid: string[] = []
	const out: string[] = []
	const seen = new Set<string>()
	for (const raw of value as string[]) {
		const trimmed = raw.trim()
		if (!trimmed) continue
		const code = normalizeIsoCountryCode(trimmed)
		if (!code) {
			invalid.push(raw)
			continue
		}
		if (!seen.has(code)) {
			seen.add(code)
			out.push(code)
		}
	}
	if (invalid.length > 0) {
		throw new Error(
			`Invalid ${fieldName} code(s): ${invalid.map((v) => JSON.stringify(v)).join(', ')}. Expected ISO-3166-1 alpha-2 two-letter country codes (e.g. "CU", "US", "DE").`,
		)
	}
	return out
}

/**
 * Normalize an optional `hashtags` array via `normalizeHashtag`, deduplicate preserving
 * order, and filter out any values that overlap governed controlled labels (TAX-01).
 */
export function parseHashtagsArg(
	value: unknown,
	options: { controlledValues?: Iterable<string>; fieldName?: string } = {},
): string[] | undefined {
	if (value === undefined) return undefined
	const fieldName = options.fieldName ?? 'hashtags'
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
		throw new Error(`${fieldName} must be an array of strings.`)
	}
	const governed = new Set<string>()
	if (options.controlledValues) {
		for (const label of options.controlledValues) {
			const lower = label.trim().toLowerCase()
			if (lower) governed.add(lower)
			const normalized = normalizeHashtag(label)
			if (normalized) governed.add(normalized)
		}
	}
	const out: string[] = []
	const seen = new Set<string>()
	for (const raw of value as string[]) {
		const normalized = normalizeHashtag(raw)
		if (!normalized) continue
		if (governed.has(normalized)) continue
		if (!seen.has(normalized)) {
			seen.add(normalized)
			out.push(normalized)
		}
	}
	return out
}

/**
 * Filter freeform hashtags so they stay disjoint from all controlled labels
 * (`topics`, `regions`, `labels`, `roles`) per TAX-01.
 */
export function enforceTaxonomyDisjointness(
	taxonomy: NormalizedTaxonomy,
	extraControlled: readonly string[] = [],
): NormalizedTaxonomy {
	const controlled = [...taxonomy.topics, ...taxonomy.regions, ...extraControlled]
	return {
		topics: [...taxonomy.topics],
		regions: [...taxonomy.regions],
		hashtags: parseHashtagsArg(taxonomy.hashtags, { controlledValues: controlled }) ?? [],
	}
}

/**
 * Parse optional `topics`, `regions`, and `hashtags` fields from tool arguments,
 * merging over `base` for omitted fields and enforcing TAX-01 disjointness.
 */
export function normalizeTaxonomyInput(
	args: Record<string, unknown>,
	base?: Partial<NormalizedTaxonomy> | null,
	extraControlled: readonly string[] = [],
): { provided: boolean; taxonomy: NormalizedTaxonomy } {
	const hasTopics = Object.hasOwn(args, 'topics') && args.topics !== undefined
	const hasRegions = Object.hasOwn(args, 'regions') && args.regions !== undefined
	const hasHashtags = Object.hasOwn(args, 'hashtags') && args.hashtags !== undefined
	const provided = hasTopics || hasRegions || hasHashtags

	const topics = hasTopics
		? (parseTopicsArg(args.topics) ?? [])
		: [...(base?.topics ?? [])]
	const regions = hasRegions
		? (parseRegionsArg(args.regions) ?? [])
		: [...(base?.regions ?? [])]
	const rawHashtags = hasHashtags
		? (parseHashtagsArg(args.hashtags) ?? [])
		: [...(base?.hashtags ?? [])]

	const taxonomy = enforceTaxonomyDisjointness(
		{ topics, regions, hashtags: rawHashtags },
		extraControlled,
	)
	return { provided, taxonomy }
}

/** Merge two taxonomies (e.g. parent Time Map + child snapshot), deduplicating in order. */
export function mergeTaxonomies(
	primary: Partial<NormalizedTaxonomy>,
	secondary: Partial<NormalizedTaxonomy>,
	extraControlled: readonly string[] = [],
): NormalizedTaxonomy {
	const dedupe = (a: readonly string[] = [], b: readonly string[] = []) => {
		const seen = new Set<string>()
		const out: string[] = []
		for (const item of [...a, ...b]) {
			if (!item || seen.has(item)) continue
			seen.add(item)
			out.push(item)
		}
		return out
	}
	return enforceTaxonomyDisjointness(
		{
			topics: dedupe(primary.topics, secondary.topics),
			regions: dedupe(primary.regions, secondary.regions),
			hashtags: dedupe(primary.hashtags, secondary.hashtags),
		},
		extraControlled,
	)
}

export function hasAnyTaxonomy(taxonomy: Partial<NormalizedTaxonomy> | null | undefined): boolean {
	if (!taxonomy) return false
	return Boolean(
		(taxonomy.topics && taxonomy.topics.length > 0) ||
			(taxonomy.regions && taxonomy.regions.length > 0) ||
			(taxonomy.hashtags && taxonomy.hashtags.length > 0),
	)
}

/**
 * Non-blocking warning encouraging consistent tagging whenever a public entity
 * is published with zero `topics` and zero `hashtags`.
 */
export function publicTaxonomyWarning(
	taxonomy: { topics?: readonly string[]; hashtags?: readonly string[] } | null | undefined,
): string | undefined {
	const topicCount = taxonomy?.topics?.length ?? 0
	const hashtagCount = taxonomy?.hashtags?.length ?? 0
	if (topicCount > 0 || hashtagCount > 0) return undefined
	return `Published without topics or hashtags. Adding canonical earthly:topic values (${EARTHLY_TOPIC_VOCAB_TEXT}) and #t hashtags improves discovery across Browse and Search.`
}

/** Extract compact `{ hashtags, topics, regions, roles }` taxonomy for search & read results. */
export function compactEventTaxonomy(event: NostrEvent): CompactEntityTaxonomy {
	const full = extractTaxonomy(event)
	return {
		hashtags: [...full.hashtags],
		topics: [...full.topics],
		regions: [...full.regions],
		roles: [...full.roles],
	}
}

export interface TaxonomyFactoryLike {
	hashtags(values: string[]): this
	topics(values: string[]): this
	regions(values: string[]): this
	labels?(values: string[]): this
	roles?(values: string[]): this
}

/**
 * Apply NIP-32 facets (`labels`, `topics`, `regions`, `roles`) and freeform
 * `#t` hashtags to any Earthly entity factory safely:
 *   1. Clears existing `t` tags first so upgrading a legacy `#topic` tag into a
 *      controlled `l` label on `modify()` never triggers a TAX-01 throw.
 *   2. Applies controlled `L`/`l` axes.
 *   3. Applies normalized `#t` hashtags last (stripping any governed overlap).
 */
export function applyTaxonomyToFactory<T extends TaxonomyFactoryLike>(
	factory: T,
	taxonomy: {
		topics?: readonly string[]
		regions?: readonly string[]
		hashtags?: readonly string[]
		labels?: readonly string[]
		roles?: readonly string[]
	},
): T {
	let next = factory.hashtags([])
	if (taxonomy.labels !== undefined && typeof next.labels === 'function') {
		next = next.labels([...taxonomy.labels])
	}
	if (taxonomy.topics !== undefined) {
		next = next.topics([...taxonomy.topics])
	}
	if (taxonomy.regions !== undefined) {
		next = next.regions([...taxonomy.regions])
	}
	if (taxonomy.roles !== undefined && typeof next.roles === 'function') {
		next = next.roles([...taxonomy.roles])
	}
	if (taxonomy.hashtags !== undefined) {
		next = next.hashtags([...taxonomy.hashtags])
	}
	return next
}

// ---------------------------------------------------------------------------
// Map draft taxonomy helpers (`collectionMeta.customProperties['earthly:taxonomy']`)
// ---------------------------------------------------------------------------

function parseStoredTaxonomyRecord(raw: unknown): NormalizedTaxonomy | null {
	let obj: unknown = raw
	if (typeof raw === 'string') {
		try {
			obj = JSON.parse(raw)
		} catch {
			return null
		}
	}
	if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null
	const record = obj as Record<string, unknown>
	const topics: string[] = []
	const regions: string[] = []
	const hashtags: string[] = []

	if (Array.isArray(record.topics)) {
		for (const item of record.topics) {
			if (typeof item !== 'string') continue
			const norm = item.trim().toLowerCase()
			if (VALID_TOPICS.has(norm) && !topics.includes(norm)) topics.push(norm)
		}
	}
	if (Array.isArray(record.regions)) {
		for (const item of record.regions) {
			if (typeof item !== 'string') continue
			const code = normalizeIsoCountryCode(item)
			if (code && !regions.includes(code)) regions.push(code)
		}
	}
	if (Array.isArray(record.hashtags)) {
		for (const item of record.hashtags) {
			if (typeof item !== 'string') continue
			const norm = normalizeHashtag(item)
			if (norm && !hashtags.includes(norm)) hashtags.push(norm)
		}
	}
	return enforceTaxonomyDisjointness({ topics, regions, hashtags })
}

export function hasMapMetaTaxonomy(customProperties: Record<string, unknown> | undefined): boolean {
	if (!customProperties) return false
	return typeof customProperties[EARTHLY_TAXONOMY_PROPERTY] === 'string'
}

export function readMapMetaTaxonomy(
	customProperties: Record<string, unknown> | undefined,
): NormalizedTaxonomy {
	if (!customProperties) return { topics: [], regions: [], hashtags: [] }
	return (
		parseStoredTaxonomyRecord(customProperties[EARTHLY_TAXONOMY_PROPERTY]) ?? {
			topics: [],
			regions: [],
			hashtags: [],
		}
	)
}

export function serializeMapMetaTaxonomy(taxonomy: NormalizedTaxonomy): string {
	const clean = enforceTaxonomyDisjointness(taxonomy)
	return JSON.stringify({
		topics: clean.topics,
		regions: clean.regions,
		hashtags: clean.hashtags,
	})
}

export function extractTaxonomyFromCollection(fc: FeatureCollection): NormalizedTaxonomy | null {
	const candidate = (fc as FeatureCollection & { properties?: unknown }).properties
	if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null
	const props = candidate as Record<string, unknown>
	if (!(EARTHLY_TAXONOMY_PROPERTY in props)) return null
	return parseStoredTaxonomyRecord(props[EARTHLY_TAXONOMY_PROPERTY])
}

/**
 * Return a shallow copy of `fc` with the internal `earthly:taxonomy` property
 * removed from `fc.properties` so the wire event carries taxonomy strictly in
 * Nostr `L`/`l` and `t` tags without polluting GeoJSON properties.
 */
export function stripTaxonomyFromCollection(fc: FeatureCollection): FeatureCollection {
	const candidate = (fc as FeatureCollection & { properties?: unknown }).properties
	if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return fc
	const props = candidate as Record<string, unknown>
	if (!(EARTHLY_TAXONOMY_PROPERTY in props)) return fc
	const { [EARTHLY_TAXONOMY_PROPERTY]: _removed, ...restProps } = props
	const clone = { ...fc } as FeatureCollection & { properties?: Record<string, unknown> }
	if (Object.keys(restProps).length > 0) {
		clone.properties = restProps
	} else {
		delete clone.properties
	}
	return clone
}

// ---------------------------------------------------------------------------
// Scoped Story / Atlas draft taxonomy sidecar storage
// ---------------------------------------------------------------------------

export type DocumentTaxonomyKind = 'story' | 'atlas'

function draftTaxonomyKey(kind: DocumentTaxonomyKind, draftKey: string): string {
	return `${kind}:${draftKey}`
}

function readDraftTaxonomyMap(pubkey?: string | null): Record<string, NormalizedTaxonomy> {
	const parsed = readScopedStorage<unknown>(DOCUMENT_TAXONOMY_STORAGE_KEY, null, pubkey)
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
	const out: Record<string, NormalizedTaxonomy> = {}
	for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
		const taxonomy = parseStoredTaxonomyRecord(value)
		if (taxonomy) out[key] = taxonomy
	}
	return out
}

export function readDraftTaxonomy(
	kind: DocumentTaxonomyKind,
	draftKey: string,
	pubkey?: string | null,
): NormalizedTaxonomy | null {
	const map = readDraftTaxonomyMap(pubkey)
	return map[draftTaxonomyKey(kind, draftKey)] ?? null
}

export function writeDraftTaxonomy(
	kind: DocumentTaxonomyKind,
	draftKey: string,
	taxonomy: NormalizedTaxonomy | null,
	pubkey?: string | null,
): void {
	const map = readDraftTaxonomyMap(pubkey)
	const storageKey = draftTaxonomyKey(kind, draftKey)
	if (!taxonomy || !hasAnyTaxonomy(taxonomy)) {
		if (!(storageKey in map)) return
		delete map[storageKey]
	} else {
		map[storageKey] = enforceTaxonomyDisjointness(taxonomy)
	}
	writeScopedStorage(DOCUMENT_TAXONOMY_STORAGE_KEY, map, pubkey)
}

export function clearDraftTaxonomy(
	kind: DocumentTaxonomyKind,
	draftKey: string,
	pubkey?: string | null,
): void {
	writeDraftTaxonomy(kind, draftKey, null, pubkey)
}
