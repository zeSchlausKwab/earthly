import { describe, expect, test } from 'bun:test'
import {
	ARTICLE_KIND,
	GEO_EVENT_KIND,
	LIVE_BEACON_KIND,
	MAP_CONTEXT_KIND,
	SHORTLINK_REGISTRY_KIND,
	TIME_MAP_KIND,
} from './nostr/kinds'
import {
	buildEntityShortlinkPath,
	buildShortlinkRedirectLocation,
	canonicalPathForCoordinate,
	computeShortId,
	extractShortIdFromSlug,
	parseShortlinkRegistryEvent,
	resolveShortlinkTarget,
	SHORTLINK_REGISTRY_DTAG,
	slugifyShortlinkTitle,
} from './shortlinks'

const AUTHOR_A = '6ef777a78b2405fad6b4db2a619116441123b03cf148688084280db15439dac4'
const AUTHOR_B = '1111111111111111111111111111111111111111111111111111111111111111'

describe('Earthly Nostr-native shortlinks', () => {
	test('computes deterministic 6-char base36 short IDs for existing coordinates', () => {
		const coord = `${ARTICLE_KIND}:${AUTHOR_A}:Rxh75MBkWbfcxh7HJL2ug`
		const id = computeShortId(coord)
		expect(id).toMatch(/^[0-9a-z]{6}$/)
		expect(computeShortId(coord)).toBe(id)
		expect(computeShortId(`${GEO_EVENT_KIND}:${AUTHOR_A}:Rxh75MBkWbfcxh7HJL2ug`)).not.toBe(id)
	})

	test('requires a hyphen before <id6> so 6-letter vanity words never collide with hash IDs', () => {
		expect(extractShortIdFromSlug('bushby')).toBeNull()
		expect(extractShortIdFromSlug('karl-bushby-k7m2p9')).toBe('k7m2p9')
		expect(extractShortIdFromSlug('story-00a1z9')).toBe('00a1z9')
		expect(extractShortIdFromSlug('story-toolong1')).toBeNull()
	})

	test('resolves bootstrap curated vanity slugs across Stories', () => {
		expect(resolveShortlinkTarget('bushby')).toStartWith('/read/naddr1')
		expect(resolveShortlinkTarget('  BUSHBY  ')).toBe(resolveShortlinkTarget('bushby'))
		expect(resolveShortlinkTarget('exclaves')).toStartWith('/read/naddr1')
		expect(resolveShortlinkTarget('bri')).toStartWith('/read/naddr1')
	})

	test('parses operator-signed kind-37527 registry and lets it feature any author and entity kind', () => {
		const mapCoord = `${GEO_EVENT_KIND}:${AUTHOR_B}:roman-ruins-map`
		const atlasCoord = `${MAP_CONTEXT_KIND}:${AUTHOR_B}:alpine-atlas`
		const parsed = parseShortlinkRegistryEvent(
			{
				kind: SHORTLINK_REGISTRY_KIND,
				pubkey: AUTHOR_A,
				created_at: 1791800000,
				tags: [
					['d', SHORTLINK_REGISTRY_DTAG],
					['a', mapCoord, 'wss://relay.earthly.city', 'roman-ruins'],
					['a', atlasCoord, 'wss://relay.earthly.city', 'alps'],
					['a', atlasCoord, 'wss://relay.earthly.city', 'alpine-atlas'],
				],
			},
			[AUTHOR_A],
		)
		expect(parsed).not.toBeNull()
		expect(parsed?.bySlug['roman-ruins']).toBe(mapCoord)
		expect(parsed?.bySlug.alps).toBe(atlasCoord)
		expect(parsed?.primarySlugByAddress[atlasCoord]).toBe('alps')

		expect(
			resolveShortlinkTarget('roman-ruins', { registryBySlug: parsed?.bySlug }),
		).toStartWith('/map/naddr1')
		expect(resolveShortlinkTarget('alps', { registryBySlug: parsed?.bySlug })).toStartWith(
			'/atlas/naddr1',
		)
		// Rejects untrusted signers
		expect(
			parseShortlinkRegistryEvent(
				{
					kind: SHORTLINK_REGISTRY_KIND,
					pubkey: AUTHOR_B,
					created_at: 1791800000,
					tags: [
						['d', SHORTLINK_REGISTRY_DTAG],
						['a', mapCoord, '', 'hijacked'],
					],
				},
				[AUTHOR_A],
			),
		).toBeNull()
	})

	test('resolves open user <slug>-<id6> across Stories, Maps, and Atlases and survives title renames', () => {
		const storyAddress = `${ARTICLE_KIND}:${AUTHOR_B}:opaque-story-id`
		const mapAddress = `${GEO_EVENT_KIND}:${AUTHOR_B}:opaque-map-id`
		const storyId6 = computeShortId(storyAddress)
		const mapId6 = computeShortId(mapAddress)

		const catalogItems = [
			{
				address: storyAddress,
				path: canonicalPathForCoordinate(storyAddress)!,
				shortId: storyId6,
			},
			{
				address: mapAddress,
				path: canonicalPathForCoordinate(mapAddress)!,
				shortId: mapId6,
			},
		]

		// Works with original title slug AND after renaming slug prefix
		expect(resolveShortlinkTarget(`my-story-${storyId6}`, { catalogItems })).toBe(
			catalogItems[0]!.path,
		)
		expect(resolveShortlinkTarget(`renamed-completely-${storyId6}`, { catalogItems })).toBe(
			catalogItems[0]!.path,
		)
		expect(resolveShortlinkTarget(`vienna-trails-${mapId6}`, { catalogItems })).toBe(
			catalogItems[1]!.path,
		)

		// Bare unscoped title slugs never resolve without an admin kind-37527 entry (prevents squatting)
		expect(
			resolveShortlinkTarget('my-story', { catalogItems, includeBootstrap: false }),
		).toBeNull()
	})

	test('builds clean share paths: curated vanity when present, <slug>-<id6> otherwise, /live for beacons', () => {
		const address = `${ARTICLE_KIND}:${AUTHOR_B}:opaque-1`
		const id6 = computeShortId(address)
		expect(
			buildEntityShortlinkPath({
				kind: ARTICLE_KIND,
				pubkey: AUTHOR_B,
				dTag: 'opaque-1',
				title: 'Roman Ruins in Carinthia',
			}),
		).toBe(`/s/roman-ruins-in-carinthia-${id6}`)

		expect(
			buildEntityShortlinkPath({
				kind: ARTICLE_KIND,
				pubkey: AUTHOR_B,
				dTag: 'opaque-1',
				title: 'Roman Ruins in Carinthia',
				slugTag: 'carinthia-ruins',
			}),
		).toBe(`/s/carinthia-ruins-${id6}`)

		expect(
			buildEntityShortlinkPath({
				kind: ARTICLE_KIND,
				pubkey: AUTHOR_B,
				dTag: 'opaque-1',
				title: 'Roman Ruins in Carinthia',
				curatedSlugByAddress: { [address]: 'carinthia' },
			}),
		).toBe('/s/carinthia')

		expect(
			buildEntityShortlinkPath({
				kind: LIVE_BEACON_KIND,
				pubkey: AUTHOR_B,
				dTag: 'live-1',
				title: 'On trail',
			}),
		).toStartWith('/live/naddr1')
	})

	test('slugifies diacritics and truncates long titles cleanly on word boundaries', () => {
		expect(slugifyShortlinkTitle("Karl Bushby’s Darién Gap — 1998")).toBe(
			'karl-bushby-s-darien-gap-1998',
		)
		const longSlug = slugifyShortlinkTitle(
			'The Very Long Geographic Narrative About Many Intersecting Alpine Border Anomalies',
			40,
		)
		expect(longSlug.length).toBeLessThanOrEqual(40)
		expect(longSlug.endsWith('-')).toBe(false)
	})

	test('preserves query parameters such as stage=1 on redirect', () => {
		const location = buildShortlinkRedirectLocation(
			'/read/naddr1abc',
			new URL('https://earthly.city/s/bushby?stage=1&chrome=0'),
		)
		expect(location).toBe('/read/naddr1abc?stage=1&chrome=0')
	})

	test('supports kind-37528 Time Maps -> /timemap/<naddr> in open, curated, and query-preserving redirects', () => {
		const timeMapCoord = `${TIME_MAP_KIND}:${AUTHOR_B}:cuba-crisis-2026`
		const id6 = computeShortId(timeMapCoord)
		const canonical = canonicalPathForCoordinate(timeMapCoord)
		expect(canonical).toStartWith('/timemap/naddr1')

		// Open share path with title, slugTag, fallback, and curated vanity
		expect(
			buildEntityShortlinkPath({
				kind: TIME_MAP_KIND,
				pubkey: AUTHOR_B,
				dTag: 'cuba-crisis-2026',
				title: 'Cuba Crisis 2026',
			}),
		).toBe(`/s/cuba-crisis-2026-${id6}`)
		expect(
			buildEntityShortlinkPath({
				kind: TIME_MAP_KIND,
				pubkey: AUTHOR_B,
				dTag: 'cuba-crisis-2026',
			}),
		).toBe(`/s/timemap-${id6}`)
		expect(
			buildEntityShortlinkPath({
				kind: TIME_MAP_KIND,
				pubkey: AUTHOR_B,
				dTag: 'cuba-crisis-2026',
				curatedSlugByAddress: { [timeMapCoord]: 'cuba-live' },
			}),
		).toBe('/s/cuba-live')

		// Kind-37527 operator registry supports 37528 Time Maps
		const registry = parseShortlinkRegistryEvent(
			{
				kind: SHORTLINK_REGISTRY_KIND,
				pubkey: AUTHOR_A,
				created_at: 1791800000,
				tags: [
					['d', SHORTLINK_REGISTRY_DTAG],
					['a', timeMapCoord, 'wss://relay.earthly.city', 'cuba-live'],
				],
			},
			[AUTHOR_A],
		)
		expect(registry?.bySlug['cuba-live']).toBe(timeMapCoord)
		expect(resolveShortlinkTarget('cuba-live', { registryBySlug: registry?.bySlug })).toBe(
			canonical,
		)

		// Open <slug>-<id6> catalog resolution survives title renames
		expect(
			resolveShortlinkTarget(`renamed-cuba-${id6}`, {
				catalogItems: [{ address: timeMapCoord, path: '', shortId: id6 }],
			}),
		).toBe(canonical)

		// Preserves ?at=... / ?step=... / ?stage=1&chrome=0 query parameters
		expect(
			buildShortlinkRedirectLocation(
				canonical!,
				new URL('https://earthly.city/s/cuba-live?at=2026-12-27&stage=1&chrome=0'),
			),
		).toBe(`${canonical}?at=2026-12-27&stage=1&chrome=0`)
		expect(
			buildShortlinkRedirectLocation(
				canonical!,
				new URL('https://earthly.city/s/cuba-live?step=day-14'),
			),
		).toBe(`${canonical}?step=day-14`)
	})
})
