import { describe, expect, test } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import { nip19 } from 'nostr-tools'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import type { TimeMapContentV1, TimeMapEvent } from '@/lib/nostr/time-map/types'
import {
	authorizePresentationLayer,
	buildFallbackStoryPresentation,
	buildPresentationSourceRequests,
	buildTimeMapChildSourceRequests,
	composeTimeMapStepPresentation,
	deriveStoryPresentationAuthorization,
	expandTimeMapLayer,
	extractSemanticStoryMapReferences,
	extractSemanticStoryReferencedCoordinates,
	getPresentationTimeMapSource,
	indexPresentationTimeMapEvents,
	normalizeMapPresentation,
	parseMapPresentation,
	parseMapPresentationSource,
	parseStoryViewBlock,
	reduceStoryViewBlocks,
	resolvePresentationLayers,
	resolveTimeMapStepLayers,
	type MapPresentationMapSource,
	type MapPresentationTimeMapSource,
	type PresentationSourceResolution,
} from '.'

const ALICE = 'a'.repeat(64)
const BOB = 'b'.repeat(64)
const BASE_SOURCE = `${GEO_EVENT_KIND}:${ALICE}:cuba-base` as MapPresentationMapSource
const SNAP_1_SOURCE = `${GEO_EVENT_KIND}:${ALICE}:cuba-2026-01-03` as MapPresentationMapSource
const SNAP_2_SOURCE = `${GEO_EVENT_KIND}:${ALICE}:cuba-2026-12-27` as MapPresentationMapSource
const TIME_MAP_SOURCE = `${TIME_MAP_KIND}:${ALICE}:cuba-crisis-2026` as MapPresentationTimeMapSource
const OTHER_TIME_MAP = `${TIME_MAP_KIND}:${BOB}:thirty-years-war` as MapPresentationTimeMapSource

const TIME_MAP_NADDR = nip19.naddrEncode({
	kind: TIME_MAP_KIND,
	pubkey: ALICE,
	identifier: 'cuba-crisis-2026',
})
const BASE_MAP_NADDR = nip19.naddrEncode({
	kind: GEO_EVENT_KIND,
	pubkey: ALICE,
	identifier: 'cuba-base',
})

function sampleTimeMapContent(): TimeMapContentV1 {
	return {
		modelVersion: MODEL_VERSION,
		version: 1,
		title: 'Cuba Crisis 2026',
		defaultLanding: 'latest',
		initialView: { center: [-79.5, 21.5], zoom: 5 },
		baseLayers: [
			{
				id: 'grid',
				source: BASE_SOURCE,
				visible: true,
				opacityMultiplier: 0.8,
				style: { strokeColor: '#224466', strokeWidth: 2 },
			},
		],
		steps: [
			{
				id: 'phase-1',
				at: '2026-01-03',
				label: 'Caracas Opening',
				layers: [
					{
						id: 'snap-1',
						source: SNAP_1_SOURCE,
						visible: true,
						opacityMultiplier: 1,
					},
				],
				content: 'Phase 1 briefing.',
			},
			{
				id: 'phase-2',
				at: '2026-12-27',
				label: 'Guantánamo Standoff',
				layers: [
					{
						id: 'snap-2',
						source: SNAP_2_SOURCE,
						visible: true,
						opacityMultiplier: 0.9,
						style: { color: '#cc0000' },
					},
					{
						// Deliberately collides with base layer id 'grid' to verify deterministic disambiguation
						id: 'grid',
						source: SNAP_1_SOURCE,
						featureIds: ['f-a'],
						visible: true,
						opacityMultiplier: 0.5,
					},
				],
				baseLayerOverrides: {
					grid: { visible: true, opacityMultiplier: 0.35, style: { strokeWidth: 4 } },
				},
				camera: { center: [-75.1, 19.9], zoom: 8.5 },
				content: 'Phase 2 briefing.',
			},
		],
	}
}

describe('MapPresentationV1 kind-37528 Time Map codec & Story view patches', () => {
	test('accepts 37528 sources with optional at / step and rejects invalid targets', () => {
		expect(parseMapPresentationSource(`37528:${ALICE.toUpperCase()}:series:2026`)).toEqual({
			kind: TIME_MAP_KIND,
			pubkey: ALICE,
			identifier: 'series:2026',
			coordinate: `37528:${ALICE}:series:2026`,
		})

		const valid = parseMapPresentation({
			version: 1,
			layers: [
				{ id: 'cuba-latest', source: TIME_MAP_SOURCE },
				{ id: 'cuba-pinned', source: TIME_MAP_SOURCE, at: '2026-12-27' },
				{ id: 'cuba-bce', source: TIME_MAP_SOURCE, at: '-0044-03-15' },
				{ id: 'cuba-step', source: TIME_MAP_SOURCE, step: 'phase-2' },
			],
		})
		expect(valid.status).toBe('valid')
		if (valid.status !== 'valid') return
		expect(valid.issues).toEqual([])
		expect(valid.value.layers[0]).toEqual({
			id: 'cuba-latest',
			source: TIME_MAP_SOURCE,
			visible: true,
			opacityMultiplier: 1,
		})
		expect(valid.value.layers[1]?.at).toBe('2026-12-27')
		expect(valid.value.layers[3]?.step).toBe('phase-2')

		// Invalid at/step or at/step on a 37515 layer are rejected with diagnostics
		const invalid = parseMapPresentation({
			version: 1,
			layers: [
				{ id: 'bad-date', source: TIME_MAP_SOURCE, at: '2026-02-30' },
				{ id: 'bad-step', source: TIME_MAP_SOURCE, step: 'has spaces' },
				{ id: 'map-with-at', source: BASE_SOURCE, at: '2026-12-27' },
				{ id: 'map-with-step', source: BASE_SOURCE, step: 'phase-1' },
			],
		})
		expect(invalid.status).toBe('valid')
		if (invalid.status !== 'valid') return
		expect(invalid.value.layers).toEqual([])
		expect(invalid.issues.map((i) => i.code)).toEqual([
			'invalid-temporal-target',
			'invalid-step-id',
			'invalid-temporal-target',
			'invalid-step-id',
		])
	})

	test('StoryViewBlockV1 patches at and step cumulatively without stale target shadowing', () => {
		const presentation = normalizeMapPresentation({
			version: 1,
			layers: [{ id: 'cuba', source: TIME_MAP_SOURCE, at: '2026-01-03' }],
		})

		const badView = parseStoryViewBlock({
			version: 1,
			type: 'view',
			id: 'v-bad',
			title: 'Bad date',
			display: 'cue',
			layers: { cuba: { at: '2026-04-31', step: 'bad step!' } },
		})
		expect(badView.status).toBe('valid')
		expect(badView.issues.map((i) => i.code)).toEqual([
			'invalid-temporal-target',
			'invalid-step-id',
		])

		const reduced = reduceStoryViewBlocks(presentation, [
			{
				version: 1,
				type: 'view',
				id: 'v1',
				title: 'Jump to step id',
				display: 'cue',
				layers: { cuba: { step: 'phase-2' } },
			},
			{
				version: 1,
				type: 'view',
				id: 'v2-figure',
				title: 'Figure comparison',
				display: 'figure',
				layers: { cuba: { at: 'latest', opacityMultiplier: 0.5 } },
			},
			{
				version: 1,
				type: 'view',
				id: 'v3',
				title: 'Dim without changing step',
				display: 'cue',
				layers: { cuba: { opacityMultiplier: 0.75 } },
			},
			{
				version: 1,
				type: 'view',
				id: 'v4',
				title: 'Switch back to timestamp',
				display: 'both',
				layers: { cuba: { at: '2026-01-03' } },
			},
		])

		// v1 sets step and clears stale at
		expect(reduced.snapshots[0]?.state.layers[0]).toMatchObject({ step: 'phase-2' })
		expect(reduced.snapshots[0]?.state.layers[0]?.at).toBeUndefined()

		// v2 figure sees its own delta without changing driving state
		expect(reduced.snapshots[1]?.state.layers[0]).toMatchObject({
			at: 'latest',
			opacityMultiplier: 0.5,
		})
		expect(reduced.snapshots[1]?.state.layers[0]?.step).toBeUndefined()

		// v3 keeps v1's driving step
		expect(reduced.snapshots[2]?.state.layers[0]).toMatchObject({
			step: 'phase-2',
			opacityMultiplier: 0.75,
		})
		expect(reduced.snapshots[2]?.state.layers[0]?.at).toBeUndefined()

		// v4 switches to at and clears stale step so resolveTimeMapStep respects at
		expect(reduced.snapshots[3]?.state.layers[0]).toMatchObject({
			at: '2026-01-03',
			opacityMultiplier: 0.75,
		})
		expect(reduced.snapshots[3]?.state.layers[0]?.step).toBeUndefined()
	})
})

describe('Story Markdown & authorization for kind-37528 Time Maps', () => {
	test('authorizes inline 37528 mentions including #at= and #step= fragments without swallowing punctuation', () => {
		const markdown = [
			`Timeline at nostr:${TIME_MAP_NADDR}#at=2026-12-27T14:00Z. Also see (nostr:${TIME_MAP_NADDR}#step=phase-2).`,
			'```md',
			`nostr:${nip19.naddrEncode({ kind: TIME_MAP_KIND, pubkey: BOB, identifier: 'thirty-years-war' })}`,
			'```',
			`Escaped \\nostr:${nip19.naddrEncode({ kind: TIME_MAP_KIND, pubkey: BOB, identifier: 'thirty-years-war' })}#at=1618.`,
		].join('\n')

		const refs = extractSemanticStoryMapReferences(markdown)
		expect(refs).toEqual([
			{ address: TIME_MAP_NADDR, featureId: undefined, at: '2026-12-27T14:00Z' },
			{ address: TIME_MAP_NADDR, featureId: undefined, step: 'phase-2' },
		])
		expect(extractSemanticStoryReferencedCoordinates(markdown)).toEqual([TIME_MAP_SOURCE])

		const auth = deriveStoryPresentationAuthorization(markdown)
		expect([...auth.keys()]).toEqual([TIME_MAP_SOURCE])
		expect(auth.get(TIME_MAP_SOURCE)).toEqual({ source: TIME_MAP_SOURCE, scope: 'whole' })
		expect(
			authorizePresentationLayer(
				{
					id: 'tm',
					source: TIME_MAP_SOURCE,
					at: '2026-01-03',
					visible: true,
					opacityMultiplier: 1,
				},
				auth,
			),
		).toEqual({ status: 'authorized' })
		expect(
			authorizePresentationLayer(
				{ id: 'other', source: OTHER_TIME_MAP, visible: true, opacityMultiplier: 1 },
				auth,
			),
		).toEqual({ status: 'unauthorized-source' })

		// Fallback presentation preserves the first pinned hint when no bare mention exists
		const fallback = buildFallbackStoryPresentation(`See nostr:${TIME_MAP_NADDR}#at=2026-12-27.`)
		expect(fallback.layers[0]).toMatchObject({
			source: TIME_MAP_SOURCE,
			at: '2026-12-27',
		})

		// buildPresentationSourceRequests emits exact kind-37528 filter
		const parsed = parseMapPresentation({
			version: 1,
			layers: [
				{ id: 'tm-1', source: TIME_MAP_SOURCE, at: '2026-01-03' },
				{ id: 'tm-2', source: TIME_MAP_SOURCE, step: 'phase-2' },
			],
		})
		expect(buildPresentationSourceRequests(parsed, auth)).toEqual([
			{
				source: TIME_MAP_SOURCE,
				filter: { kinds: [TIME_MAP_KIND], authors: [ALICE], '#d': ['cuba-crisis-2026'] },
			},
		])
	})

	test('does NOT let #at= on a kind-37515 Map mention escalate to whole-map authorization', () => {
		const auth = deriveStoryPresentationAuthorization(`Feature nostr:${BASE_MAP_NADDR}#at=2026`)
		expect(auth.get(BASE_SOURCE)).toEqual({
			source: BASE_SOURCE,
			scope: 'features',
			featureIds: ['at=2026'],
		})
	})
})

describe('resolveTimeMapStepLayers & composeTimeMapStepPresentation', () => {
	test('combines baseLayers + baseLayerOverrides + step.layers and effective camera', () => {
		const content = sampleTimeMapContent()

		// Step 2: has its own camera, baseLayerOverrides, and colliding layer id 'grid'
		const composedLatest = composeTimeMapStepPresentation(content)
		expect(composedLatest.step?.id).toBe('phase-2')
		expect(composedLatest.camera).toEqual({ center: [-75.1, 19.9], zoom: 8.5 })
		expect(composedLatest.initialView).toEqual(composedLatest.camera)
		expect(composedLatest.layers.map((l) => l.id)).toEqual(['grid', 'snap-2', 'phase-2:grid'])
		expect(composedLatest.layers[0]).toMatchObject({
			id: 'grid',
			source: BASE_SOURCE,
			visible: true,
			opacityMultiplier: 0.35,
			style: { strokeColor: '#224466', strokeWidth: 4 },
		})
		expect(composedLatest.layers[1]).toMatchObject({
			id: 'snap-2',
			source: SNAP_2_SOURCE,
			opacityMultiplier: 0.9,
			style: { color: '#cc0000' },
		})
		// Valid MapPresentationV1 with zero codec issues
		const reparsed = parseMapPresentation(composedLatest)
		expect(reparsed.status).toBe('valid')
		expect(reparsed.issues).toEqual([])

		// Step 1: omits camera -> falls back to content.initialView
		const composedFirst = composeTimeMapStepPresentation(content, 'phase-1')
		expect(composedFirst.step?.id).toBe('phase-1')
		expect(composedFirst.camera).toEqual(content.initialView)
		expect(composedFirst.layers.map((l) => l.id)).toEqual(['grid', 'snap-1'])
		expect(composedFirst.layers[0]?.opacityMultiplier).toBe(0.8)

		// Direct step object, prefix string, and empty steps
		expect(resolveTimeMapStepLayers(content, content.steps[0]!).map((l) => l.id)).toEqual([
			'grid',
			'snap-1',
		])
		expect(composeTimeMapStepPresentation(content, '2026-01').step?.id).toBe('phase-1')
		const empty = composeTimeMapStepPresentation({ ...content, steps: [] })
		expect(empty.step).toBeUndefined()
		expect(empty.camera).toEqual(content.initialView)
		expect(empty.layers.map((l) => l.id)).toEqual(['grid'])
	})
})

describe('Story runtime resolution of kind-37528 Time Map layers', () => {
	test('plans child 37515 requests and expands authorized 37528 layers with inherited visibility/opacity/style', () => {
		const content = sampleTimeMapContent()
		const parsed = parseMapPresentation({
			version: 1,
			layers: [
				{
					id: 'story-cuba',
					source: TIME_MAP_SOURCE,
					step: 'phase-1',
					visible: true,
					opacityMultiplier: 0.5,
					style: { strokeColor: '#ff0000' },
				},
			],
		})
		const auth = deriveStoryPresentationAuthorization(`Timeline nostr:${TIME_MAP_NADDR}.`)

		// Child fetch planning for active step ('phase-1' uses BASE_SOURCE + SNAP_1_SOURCE)
		const childRequests = buildTimeMapChildSourceRequests(
			parsed,
			auth,
			new Map([[TIME_MAP_SOURCE, content]]),
		)
		expect(childRequests.map((r) => r.source)).toEqual([BASE_SOURCE, SNAP_1_SOURCE])

		const expanded = expandTimeMapLayer(
			parsed.status === 'valid' ? parsed.value.layers[0]! : (null as never),
			content,
		)
		expect(expanded.map((l) => l.id)).toEqual(['story-cuba:grid', 'story-cuba:snap-1'])
		expect(expanded[0]?.opacityMultiplier).toBeCloseTo(0.4) // 0.5 * 0.8
		expect(expanded[0]?.style).toEqual({ strokeColor: '#ff0000', strokeWidth: 2 })
		expect(expanded[1]?.opacityMultiplier).toBeCloseTo(0.5)

		const fcBase: FeatureCollection = {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					id: 'b1',
					properties: {},
					geometry: { type: 'Point', coordinates: [-79, 21] },
				},
			],
		}
		const fcSnap1: FeatureCollection = {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					id: 's1',
					properties: {},
					geometry: { type: 'Point', coordinates: [-66.9, 10.5] },
				},
			],
		}
		const sources = new Map<string, PresentationSourceResolution>([
			[TIME_MAP_SOURCE, { status: 'time-map', timeMap: content }],
			[BASE_SOURCE, { status: 'resolved', featureCollection: fcBase }],
			[SNAP_1_SOURCE, { status: 'resolved', featureCollection: fcSnap1 }],
		])

		const resolved = resolvePresentationLayers(parsed, auth, sources)
		expect(resolved.layers.map((l) => [l.layer.id, l.status])).toEqual([
			['story-cuba:grid', 'resolved'],
			['story-cuba:snap-1', 'resolved'],
		])
		expect(resolved.layers[0]?.featureCollection.features.map((f) => f.id)).toEqual(['b1'])
		expect(resolved.layers[1]?.featureCollection.features.map((f) => f.id)).toEqual(['s1'])
	})

	test('indexes Time Map events deterministically by latest created_at then id', () => {
		const makeEv = (id: string, created_at: number): TimeMapEvent =>
			({
				id,
				kind: TIME_MAP_KIND,
				pubkey: ALICE,
				created_at,
				tags: [['d', 'cuba-crisis-2026']],
				content: '{}',
				sig: '0'.repeat(128),
			}) as TimeMapEvent

		const older = makeEv('a'.repeat(64), 10)
		const tieLow = makeEv('b'.repeat(64), 20)
		const tieHigh = makeEv('c'.repeat(64), 20)
		expect(getPresentationTimeMapSource(older)).toBe(TIME_MAP_SOURCE)
		expect(indexPresentationTimeMapEvents([tieLow, older, tieHigh]).get(TIME_MAP_SOURCE)).toBe(
			tieHigh,
		)
	})
})
