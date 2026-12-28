/**
 * Wave-0 Nyquist baseline — pins the shared tag-helper contract (`tags.ts`).
 *
 * SPEC-02: every kind's tag reads/writes route through ONE shared module, so a
 * `geo-event`-shaped and a `map-context`-shaped event round-trip bbox/`t`/`c`/`a`
 * identically via the same helpers.
 * TAX-01: the NIP-32 `L`/`l` paired-emit helper lives here — `setLabels` emits a
 * single `["L","earthly"]` namespace marker plus one `["l", value, "earthly"]` per
 * value, strips all `L`/`l` on an empty set, reads back only `earthly`-namespaced
 * values, round-trips stably, and flags `t`/`l` disjointness violations.
 *
 * RED-BASELINE: `@/lib/nostr/tags` does not exist yet (lands in Plan 02/03). These
 * imports fail to resolve — that is the intended Nyquist sampling baseline.
 */

import { describe, expect, test } from 'bun:test'
import type { NostrEvent } from 'applesauce-core/helpers/event'
import {
	EARTHLY_LABEL_NAMESPACE,
	EARTHLY_ROLE_NAMESPACE,
	EARTHLY_ROLE_VOCAB,
	EARTHLY_TOPIC_NAMESPACE,
	EARTHLY_TOPIC_VOCAB,
	FEATURE_CATEGORY_VOCAB,
	ISO_COUNTRY_NAMESPACE,
	MAX_HASHTAG_LENGTH,
	extractTaxonomy,
	getBbox,
	getContextRefs,
	getGeohash,
	getHashtags,
	getLabels,
	getReferencedAddresses,
	getRegions,
	getRoles,
	getScopedLabels,
	getTopics,
	isSnapshotDataset,
	normalizeHashtag,
	setBbox,
	setContextRefs,
	setHashtags,
	setLabels,
	setReferencedAddresses,
	setRegions,
	setRoles,
	setScopedLabels,
	setTopics,
} from '@/lib/nostr/tags'

function makeEvent(kind: number, tags: string[][]): NostrEvent {
	return {
		id: 'a'.repeat(64),
		pubkey: 'b'.repeat(64),
		created_at: 1_700_000_000,
		kind,
		tags,
		content: '',
		sig: 'c'.repeat(128),
	}
}

describe('tags.ts — SPEC-02 shared-helper round-trips', () => {
	test('bbox/t/c/a round-trip identically through the shared setters/getters', () => {
		const bbox: [number, number, number, number] = [-1, -2, 3, 4]
		const hashtags = ['nature', 'route']
		const contextRefs = ['37518:abc:ctx-1']
		const addresses = ['37515:def:ds-1']

		let tags: string[][] = []
		tags = setBbox(tags, bbox)
		tags = setHashtags(tags, hashtags)
		tags = setContextRefs(tags, contextRefs)
		tags = setReferencedAddresses(tags, addresses)

		const event = makeEvent(37520, tags)
		expect(getBbox(event)).toEqual(bbox)
		expect(getHashtags(event)).toEqual(hashtags)
		expect(getContextRefs(event)).toEqual(contextRefs)
		expect(getReferencedAddresses(event)).toEqual(addresses)
	})

	test('getHashtags returns equal arrays for geo-event-shaped and map-context-shaped events', () => {
		const tTags = [
			['t', 'nature'],
			['t', 'route'],
		]
		const geoEvent = makeEvent(37515, [['d', 'geo-1'], ...tTags])
		const mapContextEvent = makeEvent(37518, [['d', 'ctx-1'], ...tTags])
		expect(getHashtags(geoEvent)).toEqual(getHashtags(mapContextEvent))
	})

	test('getGeohash routes through the shared helper', () => {
		const event = makeEvent(37515, [['g', 'u4pruyd']])
		expect(getGeohash(event)).toBe('u4pruyd')
	})
})

describe('tags.ts — TAX-01 NIP-32 L/l pairing + vocab + disjointness', () => {
	test('setLabels emits one ["L","earthly"] plus one ["l", value, "earthly"] per value', () => {
		const tags = setLabels([], ['natural', 'route'])
		const namespaceMarkers = tags.filter((t) => t[0] === 'L' && t[1] === EARTHLY_LABEL_NAMESPACE)
		const labels = tags.filter((t) => t[0] === 'l')
		expect(namespaceMarkers).toHaveLength(1)
		expect(labels).toHaveLength(2)
		expect(labels).toContainEqual(['l', 'natural', EARTHLY_LABEL_NAMESPACE])
		expect(labels).toContainEqual(['l', 'route', EARTHLY_LABEL_NAMESPACE])
	})

	test('setLabels with an empty set strips all L/l tags', () => {
		const seeded = setLabels([], ['natural'])
		const cleared = setLabels(seeded, [])
		expect(cleared.some((t) => t[0] === 'L' || t[0] === 'l')).toBe(false)
	})

	test('getLabels reads back only earthly-namespaced l values', () => {
		const tags = [
			['L', EARTHLY_LABEL_NAMESPACE],
			['l', 'natural', EARTHLY_LABEL_NAMESPACE],
			['l', 'other', 'some.foreign.namespace'],
		]
		const event = makeEvent(37520, tags)
		expect(getLabels(event)).toEqual(['natural'])
	})

	test('label round-trip is stable', () => {
		const values = ['natural', 'route']
		const tags = setLabels([], values)
		const event = makeEvent(37520, tags)
		expect(getLabels(event).slice().sort()).toEqual(values.slice().sort())
	})

	test('a t value equal to an l value is flagged (t/l disjointness)', () => {
		// A category value MUST NOT live in both the freeform `t` lane and the
		// controlled `l` lane — setLabels rejects (or the helper flags) the overlap.
		const tags = setHashtags([], ['natural'])
		expect(() => setLabels(tags, ['natural'])).toThrow()
	})

	test('FEATURE_CATEGORY_VOCAB is the controlled label vocabulary', () => {
		expect(Array.isArray(FEATURE_CATEGORY_VOCAB)).toBe(true)
		expect(FEATURE_CATEGORY_VOCAB.length).toBeGreaterThan(0)
	})
})

describe('tags.ts — normalizeHashtag & setHashtags normalization', () => {
	test('normalizeHashtag trims, strips leading #, lowercases, and collapses separators to -', () => {
		expect(normalizeHashtag('  #Energy Grid  ')).toBe('energy-grid')
		expect(normalizeHashtag('###Cuba_2026!!')).toBe('cuba-2026')
		expect(normalizeHashtag('OSINT / SIGINT & Imagery')).toBe('osint-sigint-imagery')
		expect(normalizeHashtag('---leading---and---trailing---')).toBe('leading-and-trailing')
		expect(normalizeHashtag('  #  Guantánamo Bay  ')).toBe('guantánamo-bay')
		expect(normalizeHashtag('node.js')).toBe('node-js')
	})

	test('normalizeHashtag caps at 48 chars and strips trailing hyphen left by truncation', () => {
		const longWord = 'a'.repeat(60)
		expect(normalizeHashtag(longWord)).toBe('a'.repeat(MAX_HASHTAG_LENGTH))

		const hyphenAtBoundary = `${'a'.repeat(47)}-bbbb`
		expect(normalizeHashtag(hyphenAtBoundary)).toBe('a'.repeat(47))
	})

	test('normalizeHashtag returns null for empty or punctuation-only values', () => {
		expect(normalizeHashtag('')).toBeNull()
		expect(normalizeHashtag('   ')).toBeNull()
		expect(normalizeHashtag('#')).toBeNull()
		expect(normalizeHashtag('###   --- ___ !!!')).toBeNull()
	})

	test('setHashtags normalizes, deduplicates preserving order, and drops nulls', () => {
		const tags = setHashtags(
			[],
			['#Cuba', '   ', 'Energy Grid', 'cuba', 'energy_grid', '###', 'Caribbean!'],
		)
		expect(tags).toEqual([
			['t', 'cuba'],
			['t', 'energy-grid'],
			['t', 'caribbean'],
		])
	})

	test('setHashtags enforces TAX-01 disjointness across ALL controlled namespaces', () => {
		let tags: string[][] = []
		tags = setLabels(tags, ['natural'])
		tags = setTopics(tags, ['geopolitics', 'energy'])
		tags = setRegions(tags, ['CU', 'US'])
		tags = setRoles(tags, ['snapshot'])
		// Foreign non-controlled namespace should NOT block freeform hashtags.
		tags = [
			...tags,
			['L', 'some.foreign.namespace'],
			['l', 'foreign-tag', 'some.foreign.namespace'],
		]

		const next = setHashtags(tags, [
			'#Natural',
			'Geopolitics',
			'energy',
			'cu',
			'US',
			'snapshot',
			'cuba',
			'foreign-tag',
		])
		const event = makeEvent(37515, next)
		expect(getHashtags(event)).toEqual(['cuba', 'foreign-tag'])
	})
})

describe('tags.ts — multi-axis NIP-32 controlled namespaces & taxonomy extraction', () => {
	test('exports expected controlled namespace constants and starter vocabularies', () => {
		expect(EARTHLY_TOPIC_NAMESPACE).toBe('earthly:topic')
		expect(EARTHLY_TOPIC_VOCAB).toEqual([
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
		])
		expect(ISO_COUNTRY_NAMESPACE).toBe('ISO-3166-1')
		expect(EARTHLY_ROLE_NAMESPACE).toBe('earthly:role')
		expect(EARTHLY_ROLE_VOCAB).toEqual(['snapshot'])
	})

	test('multi-axis setScopedLabels / setLabels / setTopics / setRegions / setRoles coexist without clobbering', () => {
		let tags: string[][] = [
			['L', 'custom.ns'],
			['l', 'keep-me', 'custom.ns'],
		]
		tags = setLabels(tags, ['natural', 'infrastructure'])
		tags = setTopics(tags, ['Geopolitics', 'infrastructure', 'geopolitics'])
		tags = setRegions(tags, ['cu', ' us ', 'invalid', '123', 'CU'])
		tags = setRoles(tags, ['snapshot'])
		tags = setHashtags(tags, ['Cuba', 'Caribbean', 'geopolitics'])

		// Updating one namespace preserves all others.
		tags = setLabels(tags, ['boundary'])

		const event = makeEvent(37515, tags)
		expect(getLabels(event)).toEqual(['boundary'])
		expect(getTopics(event)).toEqual(['geopolitics', 'infrastructure'])
		expect(getRegions(event)).toEqual(['CU', 'US'])
		expect(getRoles(event)).toEqual(['snapshot'])
		expect(getScopedLabels(event, 'custom.ns')).toEqual(['keep-me'])
		expect(getHashtags(event)).toEqual(['cuba', 'caribbean'])

		// Exactly one L marker per active namespace.
		expect(tags.filter((t) => t[0] === 'L' && t[1] === EARTHLY_LABEL_NAMESPACE)).toHaveLength(1)
		expect(tags.filter((t) => t[0] === 'L' && t[1] === EARTHLY_TOPIC_NAMESPACE)).toHaveLength(1)
		expect(tags.filter((t) => t[0] === 'L' && t[1] === ISO_COUNTRY_NAMESPACE)).toHaveLength(1)
		expect(tags.filter((t) => t[0] === 'L' && t[1] === EARTHLY_ROLE_NAMESPACE)).toHaveLength(1)
		expect(tags.filter((t) => t[0] === 'L' && t[1] === 'custom.ns')).toHaveLength(1)

		// Clearing one namespace removes ONLY its L and l tags.
		const clearedLabels = setLabels(tags, [])
		const clearedEvent = makeEvent(37515, clearedLabels)
		expect(getLabels(clearedEvent)).toEqual([])
		expect(clearedLabels.some((t) => t[0] === 'L' && t[1] === EARTHLY_LABEL_NAMESPACE)).toBe(false)
		expect(getTopics(clearedEvent)).toEqual(['geopolitics', 'infrastructure'])
		expect(getRegions(clearedEvent)).toEqual(['CU', 'US'])
		expect(getRoles(clearedEvent)).toEqual(['snapshot'])
		expect(getScopedLabels(clearedEvent, 'custom.ns')).toEqual(['keep-me'])
	})

	test('setScopedLabels enforces TAX-01 disjointness against existing t tags (case-insensitive)', () => {
		const withTopicTag = setHashtags([], ['geopolitics'])
		expect(() => setTopics(withTopicTag, ['geopolitics'])).toThrow('TAX-01')

		const withCountryTag = setHashtags([], ['cu'])
		expect(() => setRegions(withCountryTag, ['CU'])).toThrow('TAX-01')

		const withRoleTag = setHashtags([], ['snapshot'])
		expect(() => setRoles(withRoleTag, ['snapshot'])).toThrow('TAX-01')
	})

	test('extractTaxonomy returns unified { categories, topics, regions, roles, hashtags }', () => {
		let tags: string[][] = []
		tags = setLabels(tags, ['route'])
		tags = setTopics(tags, ['maritime', 'energy'])
		tags = setRegions(tags, ['cu', 've'])
		tags = setRoles(tags, ['snapshot'])
		tags = setHashtags(tags, ['#Caracas', 'tanker_routes'])

		const event = makeEvent(37515, tags)
		expect(extractTaxonomy(event)).toEqual({
			categories: ['route'],
			topics: ['maritime', 'energy'],
			regions: ['CU', 'VE'],
			roles: ['snapshot'],
			hashtags: ['caracas', 'tanker-routes'],
		})
	})

	test('isSnapshotDataset is true only when earthly:role includes snapshot', () => {
		const snapEvent = makeEvent(37515, setRoles([], ['snapshot']))
		const regularEvent = makeEvent(37515, setTopics([], ['geopolitics']))
		const taggedSnapshot = makeEvent(37515, setHashtags([], ['snapshot']))

		expect(isSnapshotDataset(snapEvent)).toBe(true)
		expect(isSnapshotDataset(regularEvent)).toBe(false)
		expect(isSnapshotDataset(taggedSnapshot)).toBe(false)
	})
})
