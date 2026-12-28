import { describe, expect, test } from 'bun:test'
import { nip19, type NostrEvent } from 'nostr-tools'
import { stringifyStoryViewMarkdownBlock } from '@/lib/map-presentation'
import type { Article } from '@/lib/nostr/article'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map'
import {
	buildStoryRefFilters,
	buildStoryTimeMapChildFilters,
	parseStoryRefs,
} from './useStoryMapRefs'

// A Story exposes its `a`-tag coordinates via `referencedAddresses`. parseStoryRefs
// turns those into map-stack identities. The key derivation MUST match
// getDatasetKey(dataset) === `${pubkey}:${datasetId}` so the explicit inline
// eye-toggle and the map operate on the same entry.

const PK = 'a'.repeat(64)
const PK_2 = 'b'.repeat(64)

function mapAddress(identifier: string, pubkey = PK): string {
	return nip19.naddrEncode({ kind: GEO_EVENT_KIND, pubkey, identifier })
}

function fakeStory(referencedAddresses: string[], title = 'A Story', content = ''): Article {
	return {
		referencedAddresses,
		pubkey: PK,
		dTag: 'story-1',
		article: { title, content },
	} as unknown as Article
}

/** The carrier provenance every parsed ref carries — see MapStackEntryVia. */
const STORY_VIA = {
	entityType: 'story' as const,
	entityKey: `${PK}:story-1`,
	title: 'A Story',
}

describe('parseStoryRefs', () => {
	test('returns [] for a null story', () => {
		expect(parseStoryRefs(null)).toEqual([])
	})

	test('keeps exact feature selectors from inline Story references', () => {
		const naddr = nip19.naddrEncode({
			kind: GEO_EVENT_KIND,
			pubkey: PK,
			identifier: 'east-german-travel',
		})
		const coordinate = `${GEO_EVENT_KIND}:${PK}:east-german-travel`
		const refs = parseStoryRefs(
			fakeStory(
				[coordinate],
				'A Story',
				`Crossing nostr:${naddr}#relation%2F62504 and nostr:${naddr}#checkpoint-alpha.`,
			),
		)
		expect(refs.map((ref) => ref.featureId)).toEqual(['relation/62504', 'checkpoint-alpha'])
		expect(refs[0]?.entryId).toContain('relation%2F62504')
	})

	test('derives dataset key + entry id from a 37515 coordinate', () => {
		const refs = parseStoryRefs(
			fakeStory(
				[`${GEO_EVENT_KIND}:${PK}:river-segments`],
				'A Story',
				`See nostr:${mapAddress('river-segments')}.`,
			),
		)
		expect(refs).toHaveLength(1)
		expect(refs[0]).toEqual({
			coord: `${GEO_EVENT_KIND}:${PK}:river-segments`,
			pubkey: PK,
			identifier: 'river-segments',
			datasetKey: `${PK}:river-segments`,
			entryId: `dataset:${PK}:river-segments`,
			via: STORY_VIA,
		})
	})

	test('stamps carrier provenance (via) so the Map Stack nests refs under the story', () => {
		const refs = parseStoryRefs(
			fakeStory(
				[`${GEO_EVENT_KIND}:${PK}:x`, `${GEO_EVENT_KIND}:${PK}:y`],
				'A Story',
				`nostr:${mapAddress('x')} nostr:${mapAddress('y')}`,
			),
		)
		expect(refs).toHaveLength(2)
		for (const ref of refs) {
			expect(ref.via).toEqual(STORY_VIA)
		}
	})

	test('via title falls back to the d-tag when the story has no title', () => {
		const refs = parseStoryRefs(
			fakeStory([`${GEO_EVENT_KIND}:${PK}:x`], '', `nostr:${mapAddress('x')}`),
		)
		expect(refs[0]?.via.title).toBe('story-1')
	})

	test('preserves d-tags that contain colons', () => {
		const refs = parseStoryRefs(
			fakeStory([`${GEO_EVENT_KIND}:${PK}:a:b:c`], 'A Story', `nostr:${mapAddress('a:b:c')}`),
		)
		expect(refs[0]?.identifier).toBe('a:b:c')
		expect(refs[0]?.datasetKey).toBe(`${PK}:a:b:c`)
	})

	test('drops non-37515 inline references and ignores mirrored tags absent from the body', () => {
		const wrongKind = nip19.naddrEncode({ kind: 37518, pubkey: PK, identifier: 'some-context' })
		const refs = parseStoryRefs(
			fakeStory(
				[
					`37518:${PK}:some-context`,
					`${GEO_EVENT_KIND}:${PK}:keep`,
					`${GEO_EVENT_KIND}:${PK}:tag-only`,
				],
				'A Story',
				`nostr:${wrongKind} nostr:${mapAddress('keep')}`,
			),
		)
		expect(refs.map((r) => r.identifier)).toEqual(['keep'])
	})

	test('does not treat references inside fenced or inline code as semantic', () => {
		const address = mapAddress('examples')
		const refs = parseStoryRefs(
			fakeStory(
				[`${GEO_EVENT_KIND}:${PK}:examples`],
				'A Story',
				['```md', `nostr:${address}`, '```', `\`nostr:${address}\``].join('\n'),
			),
		)
		expect(refs).toEqual([])
	})

	test('builds exact per-coordinate filters rather than a Cartesian author×d query', () => {
		const refs = parseStoryRefs(
			fakeStory([], 'A Story', `nostr:${mapAddress('one')} nostr:${mapAddress('two', PK_2)}`),
		)
		expect(buildStoryRefFilters(refs)).toEqual([
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['one'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK_2], '#d': ['two'] },
		])
	})

	test('parses kind-37528 Time Map mentions (#at= and #step=) and builds exact 37528 + child 37515 filters', () => {
		const tmNaddr = nip19.naddrEncode({
			kind: TIME_MAP_KIND,
			pubkey: PK,
			identifier: 'cuba-crisis-2026',
		})
		const body = [
			`See nostr:${tmNaddr}#at=2026-01-03 and nostr:${tmNaddr}#step=phase-2 and nostr:${mapAddress('extra')}.`,
			'',
			stringifyStoryViewMarkdownBlock({
				version: 1,
				type: 'view',
				id: 'v-dec',
				title: 'December',
				display: 'cue',
				layers: { 'reference-1': { at: '2026-12-27' } },
			}),
		].join('\n')
		const story = fakeStory([], 'Cuba Story', body)

		const refs = parseStoryRefs(story)
		expect(refs).toHaveLength(3)
		expect(refs[0]).toMatchObject({
			coord: `${TIME_MAP_KIND}:${PK}:cuba-crisis-2026`,
			entryId: `timemap:${PK}:cuba-crisis-2026#at=2026-01-03`,
			at: '2026-01-03',
		})
		expect(refs[1]).toMatchObject({
			coord: `${TIME_MAP_KIND}:${PK}:cuba-crisis-2026`,
			entryId: `timemap:${PK}:cuba-crisis-2026#step=phase-2`,
			step: 'phase-2',
		})

		// Deduplicated exact kind-37528 and kind-37515 filters
		expect(buildStoryRefFilters(refs)).toEqual([
			{ kinds: [TIME_MAP_KIND], authors: [PK], '#d': ['cuba-crisis-2026'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['extra'] },
		])

		const tmContent: TimeMapContentV1 = {
			modelVersion: MODEL_VERSION,
			version: 1,
			title: 'Cuba Crisis 2026',
			baseLayers: [
				{
					id: 'base',
					source: `${GEO_EVENT_KIND}:${PK}:cuba-base`,
					visible: true,
					opacityMultiplier: 1,
				},
			],
			steps: [
				{
					id: 'phase-1',
					at: '2026-01-03',
					layers: [
						{
							id: 's1',
							source: `${GEO_EVENT_KIND}:${PK}:cuba-jan`,
							visible: true,
							opacityMultiplier: 1,
						},
					],
					content: '',
				},
				{
					id: 'phase-2',
					at: '2026-12-27',
					layers: [
						{
							id: 's2',
							source: `${GEO_EVENT_KIND}:${PK}:cuba-dec`,
							visible: true,
							opacityMultiplier: 1,
						},
					],
					content: '',
				},
			],
		}
		const tmEvent: NostrEvent = {
			id: '1'.repeat(64),
			kind: TIME_MAP_KIND,
			pubkey: PK,
			created_at: 1_780_000_000,
			tags: [['d', 'cuba-crisis-2026']],
			content: JSON.stringify(tmContent),
			sig: '0'.repeat(128),
		}
		const unreferencedEvent: NostrEvent = {
			...tmEvent,
			id: '2'.repeat(64),
			pubkey: PK_2,
			tags: [['d', 'unrelated-tm']],
		}

		expect(buildStoryTimeMapChildFilters(story, [tmEvent, unreferencedEvent])).toEqual([
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-base'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-jan'] },
			{ kinds: [GEO_EVENT_KIND], authors: [PK], '#d': ['cuba-dec'] },
		])
	})
})
