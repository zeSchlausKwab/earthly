import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { finalizeEvent, generateSecretKey } from 'nostr-tools'
import { ArticleFactory } from '@/lib/nostr/article'
import { ARTICLE_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { EARTHLY_TOPIC_VOCAB, extractTaxonomy } from '@/lib/nostr/tags'
import {
	EARTHLY_TAXONOMY_PROPERTY,
	applyTaxonomyToFactory,
	clearDraftTaxonomy,
	extractTaxonomyFromCollection,
	mergeTaxonomies,
	normalizeTaxonomyInput,
	parseHashtagsArg,
	parseRegionsArg,
	parseTopicsArg,
	publicTaxonomyWarning,
	readDraftTaxonomy,
	readMapMetaTaxonomy,
	serializeMapMetaTaxonomy,
	stripTaxonomyFromCollection,
	writeDraftTaxonomy,
} from './taxonomy'

const backing = new Map<string, string>()
let priorWindow: unknown

beforeAll(() => {
	priorWindow = globalThis.window
	Object.assign(globalThis, {
		window: {
			localStorage: {
				getItem: (key: string) => backing.get(key) ?? null,
				setItem: (key: string, value: string) => backing.set(key, value),
				removeItem: (key: string) => backing.delete(key),
			},
		},
	})
})

afterAll(() => {
	if (priorWindow === undefined) delete (globalThis as Record<string, unknown>).window
	else Object.assign(globalThis, { window: priorWindow })
})

beforeEach(() => backing.clear())

describe('taxonomy validation and normalization', () => {
	test('parseTopicsArg normalizes case, dedupes, and lists valid values on error', () => {
		expect(parseTopicsArg(['Geopolitics', 'energy', 'geopolitics'])).toEqual([
			'geopolitics',
			'energy',
		])
		expect(parseTopicsArg([])).toEqual([])
		expect(parseTopicsArg(undefined)).toBeUndefined()
		expect(() => parseTopicsArg(['geopolitics', 'aliens'])).toThrow(EARTHLY_TOPIC_VOCAB.join(', '))
	})

	test('parseRegionsArg normalizes ISO-3166-1 alpha-2 codes and rejects invalid codes', () => {
		expect(parseRegionsArg(['cu', 'US', 'cu', 've'])).toEqual(['CU', 'US', 'VE'])
		expect(() => parseRegionsArg(['USA'])).toThrow(/ISO-3166-1 alpha-2/)
		expect(() => parseRegionsArg(['12'])).toThrow(/ISO-3166-1 alpha-2/)
	})

	test('parseHashtagsArg normalizes kebab-case and enforces TAX-01 disjointness', () => {
		expect(
			parseHashtagsArg(['#Energy Grid!', 'Cuba_2026', 'geopolitics', 'CU', 'cuba-2026'], {
				controlledValues: ['geopolitics', 'CU'],
			}),
		).toEqual(['energy-grid', 'cuba-2026'])
	})

	test('normalizeTaxonomyInput merges partial updates over base and strips overlaps', () => {
		const base = { topics: ['history'], regions: ['DE'], hashtags: ['cold-war'] }
		const updated = normalizeTaxonomyInput(
			{ topics: ['geopolitics', 'conflict'], hashtags: ['#Conflict', 'Cuba Crisis'] },
			base,
		)
		expect(updated.provided).toBe(true)
		expect(updated.taxonomy).toEqual({
			topics: ['geopolitics', 'conflict'],
			regions: ['DE'],
			hashtags: ['cuba-crisis'],
		})
	})

	test('mergeTaxonomies unions parent and child values without TAX-01 collisions', () => {
		const merged = mergeTaxonomies(
			{ topics: ['geopolitics', 'energy'], regions: ['CU', 'US'], hashtags: ['cuba'] },
			{ topics: ['energy', 'osint'], regions: ['VE'], hashtags: ['osint', 'havana-grid'] },
			['snapshot'],
		)
		expect(merged).toEqual({
			topics: ['geopolitics', 'energy', 'osint'],
			regions: ['CU', 'US', 'VE'],
			hashtags: ['cuba', 'havana-grid'],
		})
	})

	test('publicTaxonomyWarning warns cleanly only when both topics and hashtags are empty', () => {
		expect(publicTaxonomyWarning({ topics: [], hashtags: [] })).toContain('geopolitics')
		expect(publicTaxonomyWarning({ topics: ['history'], hashtags: [] })).toBeUndefined()
		expect(publicTaxonomyWarning({ topics: [], hashtags: ['cuba'] })).toBeUndefined()
	})
})

describe('applyTaxonomyToFactory TAX-01 safe upgrade', () => {
	test('upgrades a legacy #geopolitics t-tag to earthly:topic/geopolitics without throwing', async () => {
		const secret = generateSecretKey()
		const legacyEvent = finalizeEvent(
			{
				kind: ARTICLE_KIND,
				created_at: 1000,
				tags: [
					['d', 'legacy-story'],
					['t', 'geopolitics'],
					['t', 'cuba'],
				],
				content: JSON.stringify({ modelVersion: MODEL_VERSION, title: 'Legacy', content: 'Body' }),
			},
			secret,
		)

		const factory = applyTaxonomyToFactory(ArticleFactory.modify(legacyEvent as Parameters<typeof ArticleFactory.modify>[0]), {
			topics: ['geopolitics', 'energy'],
			regions: ['CU'],
			hashtags: ['geopolitics', 'cuba', 'grid'],
		})
		const signed = await factory.sign((tpl) => finalizeEvent(tpl, secret))
		expect(extractTaxonomy(signed)).toEqual({
			categories: [],
			topics: ['geopolitics', 'energy'],
			regions: ['CU'],
			roles: [],
			hashtags: ['cuba', 'grid'],
		})
	})
})

describe('Map & document draft taxonomy persistence', () => {
	test('round-trips and strips Map collectionMeta taxonomy cleanly', () => {
		const encoded = serializeMapMetaTaxonomy({
			topics: ['maritime'],
			regions: ['CU'],
			hashtags: ['caribbean'],
		})
		expect(readMapMetaTaxonomy({ [EARTHLY_TAXONOMY_PROPERTY]: encoded })).toEqual({
			topics: ['maritime'],
			regions: ['CU'],
			hashtags: ['caribbean'],
		})

		const fc: GeoJSON.FeatureCollection & { properties?: Record<string, unknown> } = {
			type: 'FeatureCollection',
			features: [],
			properties: { name: 'Cuba Ports', [EARTHLY_TAXONOMY_PROPERTY]: encoded },
		}
		expect(extractTaxonomyFromCollection(fc)).toEqual({
			topics: ['maritime'],
			regions: ['CU'],
			hashtags: ['caribbean'],
		})
		const stripped = stripTaxonomyFromCollection(fc) as GeoJSON.FeatureCollection & {
			properties?: Record<string, unknown>
		}
		expect(stripped.properties).toEqual({ name: 'Cuba Ports' })
		// Original collection is not mutated.
		expect(fc.properties?.[EARTHLY_TAXONOMY_PROPERTY]).toBe(encoded)
	})

	test('scopes Story and Atlas sidecar taxonomy by pubkey', () => {
		const alice = 'a'.repeat(64)
		const bob = 'b'.repeat(64)
		writeDraftTaxonomy(
			'story',
			'draft-1',
			{ topics: ['osint'], regions: ['CU'], hashtags: ['cuba'] },
			alice,
		)
		expect(readDraftTaxonomy('story', 'draft-1', alice)).toEqual({
			topics: ['osint'],
			regions: ['CU'],
			hashtags: ['cuba'],
		})
		expect(readDraftTaxonomy('story', 'draft-1', bob)).toBeNull()
		clearDraftTaxonomy('story', 'draft-1', alice)
		expect(readDraftTaxonomy('story', 'draft-1', alice)).toBeNull()
	})
})
