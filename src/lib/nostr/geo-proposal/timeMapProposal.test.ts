import { describe, expect, test } from 'bun:test'
import type { EventSigner } from 'applesauce-core/factories/types'
import type { NostrEvent } from 'applesauce-core/helpers/event'
import {
	ARTICLE_KIND,
	GEO_EDIT_PROPOSAL_KIND,
	GEO_EVENT_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map'
import { GeoProposal } from './cast'
import { GeoProposalFactory } from './factory'
import {
	ALLOWED_PROPOSAL_TARGET_KINDS,
	getProposalTargetKind,
	getProposalTimeMapContent,
	isAllowedProposalTargetKind,
} from './helpers'

const OWNER = 'a'.repeat(64)
const PROPOSER = 'b'.repeat(64)
const TIME_MAP_ADDRESS = `${TIME_MAP_KIND}:${OWNER}:cuba-crisis-2026`

const mockSigner: EventSigner = {
	getPublicKey: () => PROPOSER,
	signEvent: (draft) =>
		({
			...draft,
			pubkey: PROPOSER,
			id: 'c'.repeat(64),
			sig: 'd'.repeat(128),
		}) as NostrEvent,
}

const PROPOSED_TIME_MAP: TimeMapContentV1 = {
	modelVersion: MODEL_VERSION,
	version: 1,
	title: 'Cuba Crisis 2026',
	defaultLanding: 'latest',
	steps: [
		{
			id: 'day-15',
			at: '2026-12-28',
			label: 'Day 15 · Diplomatic Backchannel',
			layers: [
				{
					id: 'snap-15',
					source: `${GEO_EVENT_KIND}:${PROPOSER}:cuba-2026-12-28`,
					visible: true,
					opacityMultiplier: 1,
				},
			],
			content: 'Added Day 15 update with revised naval positions.',
		},
	],
}

describe('GeoProposal (kind 37519) targeting Time Map (kind 37528)', () => {
	test('widens allowed target kinds to include TIME_MAP_KIND = 37528', () => {
		expect(ALLOWED_PROPOSAL_TARGET_KINDS).toEqual([GEO_EVENT_KIND, ARTICLE_KIND, TIME_MAP_KIND])
		expect(isAllowedProposalTargetKind(TIME_MAP_KIND)).toBe(true)
		expect(isAllowedProposalTargetKind(GEO_EVENT_KIND)).toBe(true)
		expect(isAllowedProposalTargetKind(ARTICLE_KIND)).toBe(true)
		expect(isAllowedProposalTargetKind(99999)).toBe(false)
	})

	test('createForTimeMap emits kind 37519 carrying TimeMapContentV1 and round-trips through helpers & cast', async () => {
		const signed = (await GeoProposalFactory.createForTimeMap(
			{
				address: TIME_MAP_ADDRESS,
				ownerPubkey: OWNER,
				baseVersion: 'e'.repeat(64),
			},
			PROPOSED_TIME_MAP,
		)
			.description('Add Day 15 briefing')
			.hashtags(['cuba', 'osint'])
			.sign(mockSigner)) as NostrEvent

		expect(signed.kind).toBe(GEO_EDIT_PROPOSAL_KIND)
		expect(getProposalTargetKind(signed)).toBe(TIME_MAP_KIND)
		expect(getProposalTimeMapContent(signed)).toEqual(PROPOSED_TIME_MAP)

		const proposal = new GeoProposal(signed, undefined as never)
		expect(proposal.targetKind).toBe(TIME_MAP_KIND)
		expect(proposal.targetAddress).toBe(TIME_MAP_ADDRESS)
		expect(proposal.targetPubkey).toBe(OWNER)
		expect(proposal.targetDatasetId).toBe('cuba-crisis-2026')
		expect(proposal.ownerPubkey).toBe(OWNER)
		expect(proposal.baseVersion).toBe('e'.repeat(64))
		expect(proposal.description).toBe('Add Day 15 briefing')
		expect(proposal.hashtags).toEqual(['cuba', 'osint'])
		expect(proposal.timeMapContent).toEqual(PROPOSED_TIME_MAP)
	})

	test('rejects invalid target addresses or invalid TimeMapContentV1 in createForTimeMap', () => {
		expect(() =>
			GeoProposalFactory.createForTimeMap(
				{ address: `${GEO_EVENT_KIND}:${OWNER}:not-a-timemap`, ownerPubkey: OWNER },
				PROPOSED_TIME_MAP,
			),
		).toThrow()

		expect(() =>
			GeoProposalFactory.createForTimeMap(
				{ address: TIME_MAP_ADDRESS, ownerPubkey: OWNER },
				{ ...PROPOSED_TIME_MAP, version: 2 as never },
			),
		).toThrow()
	})

	test('getProposalTimeMapContent returns undefined cleanly on malformed, Story, or Dataset proposals', () => {
		const malformed: NostrEvent = {
			kind: GEO_EDIT_PROPOSAL_KIND,
			pubkey: PROPOSER,
			created_at: 1,
			tags: [
				['d', 'p1'],
				['a', TIME_MAP_ADDRESS],
			],
			content: '{broken',
			id: '1'.repeat(64),
			sig: '2'.repeat(128),
		}
		expect(getProposalTimeMapContent(malformed)).toBeUndefined()

		const markdownStory: NostrEvent = {
			...malformed,
			tags: [
				['d', 'p2'],
				['a', `${ARTICLE_KIND}:${OWNER}:story-1`],
			],
			content: '# Heading\n\nBody',
		}
		expect(getProposalTimeMapContent(markdownStory)).toBeUndefined()

		const datasetFc: NostrEvent = {
			...malformed,
			tags: [
				['d', 'p3'],
				['a', `${GEO_EVENT_KIND}:${OWNER}:map-1`],
			],
			content: JSON.stringify({ type: 'FeatureCollection', features: [] }),
		}
		expect(getProposalTimeMapContent(datasetFc)).toBeUndefined()
	})
})
