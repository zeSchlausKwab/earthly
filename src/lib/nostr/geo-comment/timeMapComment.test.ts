import { describe, expect, test } from 'bun:test'
import type { EventSigner } from 'applesauce-core/factories/types'
import type { NostrEvent } from 'applesauce-core/helpers/event'
import { GEO_COMMENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import {
	ALLOWED_COMMENT_ROOT_KINDS,
	GeoComment,
	GeoCommentFactory,
	getCommentStepId,
	isAllowedCommentRootKind,
	isGeoComment,
} from '.'

const COMMENTER = 'e'.repeat(64)
const AUTHOR = 'a'.repeat(64)
const TIME_MAP_ADDRESS = `${TIME_MAP_KIND}:${AUTHOR}:cuba-crisis-2026`

const mockSigner: EventSigner = {
	getPublicKey: () => COMMENTER,
	signEvent: (draft) =>
		({
			...draft,
			pubkey: COMMENTER,
			id: 'b'.repeat(64),
			sig: 'c'.repeat(128),
		}) as NostrEvent,
}

describe('GeoComment (kind 37517) on Time Maps (kind 37528) with step anchor', () => {
	test('includes TIME_MAP_KIND = 37528 in allowed root kinds', () => {
		expect(ALLOWED_COMMENT_ROOT_KINDS).toContain(TIME_MAP_KIND)
		expect(isAllowedCommentRootKind(TIME_MAP_KIND)).toBe(true)
		expect(isAllowedCommentRootKind(99999)).toBe(false)
	})

	test('roots on kind 37528 and supports .step(stepId) setter, replace, clear, getter, and cast', async () => {
		const anchored = await GeoCommentFactory.root(
			{ text: 'Ship positions updated at Guantánamo.' },
			{
				kind: TIME_MAP_KIND,
				address: TIME_MAP_ADDRESS,
				authorPubkey: AUTHOR,
			},
		)
			.step('day-14')
			.sign(mockSigner)

		expect(isGeoComment(anchored)).toBe(true)
		expect(anchored.kind).toBe(GEO_COMMENT_KIND)
		expect(anchored.tags.find((t) => t[0] === 'K')?.[1]).toBe('37528')
		expect(anchored.tags.find((t) => t[0] === 'k')?.[1]).toBe('37528')
		expect(anchored.tags.find((t) => t[0] === 'A')?.[1]).toBe(TIME_MAP_ADDRESS)
		expect(anchored.tags.find((t) => t[0] === 'step')).toEqual(['step', 'day-14'])
		expect(getCommentStepId(anchored)).toBe('day-14')

		const cast = new GeoComment(anchored, undefined as never)
		expect(cast.stepId).toBe('day-14')

		// Replacing .step() keeps a single step tag; clearing removes it
		const replaced = await GeoCommentFactory.root(
			{ text: 'Moved step.' },
			{ kind: TIME_MAP_KIND, address: TIME_MAP_ADDRESS, authorPubkey: AUTHOR, stepId: 'day-14' },
		)
			.step('day-15')
			.sign(mockSigner)
		expect(replaced.tags.filter((t) => t[0] === 'step')).toEqual([['step', 'day-15']])
		expect(getCommentStepId(replaced)).toBe('day-15')

		const cleared = await GeoCommentFactory.root(
			{ text: 'Series-level comment.' },
			{ kind: TIME_MAP_KIND, address: TIME_MAP_ADDRESS, authorPubkey: AUTHOR, stepId: 'day-14' },
		)
			.step(undefined)
			.sign(mockSigner)
		expect(cleared.tags.filter((t) => t[0] === 'step')).toEqual([])
		expect(getCommentStepId(cleared)).toBeUndefined()
		expect(new GeoComment(cleared, undefined as never).stepId).toBeUndefined()
	})

	test('supports step-anchored Geo Annotations (with GeoJSON + derived metadata) and replies', async () => {
		const annotation = await GeoCommentFactory.root(
			{
				text: 'Observed radar emplacement.',
				geojson: {
					type: 'FeatureCollection',
					features: [
						{
							type: 'Feature',
							id: 'pt-1',
							properties: { name: 'Radar' },
							geometry: { type: 'Point', coordinates: [-75.12, 19.91] },
						},
					],
				},
			},
			{ kind: TIME_MAP_KIND, address: TIME_MAP_ADDRESS, authorPubkey: AUTHOR },
		)
			.step('day-14')
			.withDerivedMetadata()
			.sign(mockSigner)

		expect(getCommentStepId(annotation)).toBe('day-14')
		expect(annotation.tags.some((t) => t[0] === 'bbox')).toBe(true)
		expect(annotation.tags.some((t) => t[0] === 'g')).toBe(true)

		const reply = await GeoCommentFactory.reply(
			{ text: 'Confirmed via satellite imagery.' },
			{
				rootKind: TIME_MAP_KIND,
				rootAddress: TIME_MAP_ADDRESS,
				rootPubkey: AUTHOR,
				parent: annotation,
				stepId: 'day-14',
			},
		).sign(mockSigner)

		expect(reply.tags.find((t) => t[0] === 'K')?.[1]).toBe('37528')
		expect(reply.tags.find((t) => t[0] === 'k')?.[1]).toBe(String(GEO_COMMENT_KIND))
		expect(getCommentStepId(reply)).toBe('day-14')
	})
})
