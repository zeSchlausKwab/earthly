import { afterEach, describe, expect, test } from 'bun:test'
import { PrivateKeyAccount } from 'applesauce-accounts/accounts'
import { generateSecretKey, getPublicKey, type NostrEvent } from 'nostr-tools'
import { accounts, eventStore } from '@/lib/nostr'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { extractTaxonomy, getReferencedAddresses, isSnapshotDataset } from '@/lib/nostr/tags'
import {
	EARTHLY_TAXONOMY_PROPERTY,
	serializeMapMetaTaxonomy,
} from '@/features/chat/tools/taxonomy'
import {
	capturedDatasetPublicationMode,
	capturedDatasetReferenceCoordinates,
	publishCapturedPublicDataset,
} from './publishCapturedDataset'
import type { CapturedDatasetPublication } from './types'

const owner = 'a'.repeat(64)
const sourceAddress = `${GEO_EVENT_KIND}:${owner}:original-map`
const captured: CapturedDatasetPublication = {
	binding: {
		chatId: 'chat-a',
		toolCallId: 'tool-a',
		workspaceId: 'workspace-a',
		draftId: 'draft-a',
		sourceId: `fork:${owner}:original-map`,
		draftUpdatedAt: 10,
		baseRevisionId: 'base-event',
		baseCoordinate: sourceAddress,
	},
	authoringIntent: 'fork',
	sourceDataset: {
		address: sourceAddress,
		pubkey: owner,
		identifier: 'original-map',
		eventId: 'base-event',
	},
	title: 'Independent fork',
	publishChannel: { kind: 'public' },
	featureCollection: { type: 'FeatureCollection', features: [] },
	contextReferences: [],
	blobReferences: [],
	featureIds: [],
	baseEvent: {
		id: 'base-event',
		pubkey: owner,
		kind: GEO_EVENT_KIND,
		created_at: 1,
		tags: [['d', 'original-map']],
		content: '{}',
		sig: '',
	} satisfies NostrEvent,
}

describe('captured Map publication intent (no signing or relay writes)', () => {
	test('an explicit fork always creates a copy, including an owner forking their own Map', () => {
		expect(capturedDatasetPublicationMode(captured, owner)).toBe('copy')
		expect(capturedDatasetPublicationMode(captured, 'b'.repeat(64))).toBe('copy')
	})

	test('proposal and foreign edit intents cannot fall through to independent publication', () => {
		expect(() =>
			capturedDatasetPublicationMode({ ...captured, authoringIntent: 'propose' }, owner),
		).toThrow('proposal')
		expect(() =>
			capturedDatasetPublicationMode({ ...captured, authoringIntent: 'edit' }, 'b'.repeat(64)),
		).toThrow('owner')
		expect(capturedDatasetPublicationMode({ ...captured, authoringIntent: 'edit' }, owner)).toBe(
			'update',
		)
	})

	test('copy and later owner updates retain original provenance without a self-reference', () => {
		expect(capturedDatasetReferenceCoordinates(captured, 'copy')).toEqual([sourceAddress])
		expect(
			capturedDatasetReferenceCoordinates({ ...captured, authoringIntent: 'edit' }, 'update'),
		).toEqual([])
		expect(
			capturedDatasetReferenceCoordinates(
				{
					...captured,
					authoringIntent: 'edit',
					binding: {
						...captured.binding,
						baseCoordinate: `${GEO_EVENT_KIND}:${owner}:published-copy`,
					},
				},
				'update',
			),
		).toEqual([sourceAddress])
	})
})

describe('publishCapturedPublicDataset taxonomy & Time Map snapshot inheritance', () => {
	const originalAccount = accounts.active
	const addedIds: string[] = []

	afterEach(() => {
		accounts.active$.next(originalAccount)
		for (const id of addedIds.splice(0)) eventStore.remove(id)
	})

	test('emits NIP-32 topics/regions and normalized #t, strips internal property, and supports snapshotOfTimeMap inheritance', async () => {
		const secret = generateSecretKey()
		const pubkey = getPublicKey(secret)
		accounts.active$.next(PrivateKeyAccount.fromKey<{ ephemeral?: boolean }>(secret))

		const signedEvents: NostrEvent[] = []
		const fakePublish = async (event: NostrEvent) => {
			signedEvents.push(event)
			addedIds.push(event.id)
			return [{ ok: true, from: 'ws://localhost:3334' }]
		}

		const fcWithTaxonomy = {
			type: 'FeatureCollection' as const,
			name: 'Cuba Snapshot Day 1',
			properties: {
				name: 'Cuba Snapshot Day 1',
				[EARTHLY_TAXONOMY_PROPERTY]: serializeMapMetaTaxonomy({
					topics: ['energy'],
					regions: ['CU'],
					hashtags: ['havana-grid'],
				}),
			},
			features: [
				{
					type: 'Feature' as const,
					id: 'substation-1',
					geometry: { type: 'Point' as const, coordinates: [-82.36, 23.11] },
					properties: { name: 'Havana Substation' },
				},
			],
		}

		const parentTimeMapCoord = `${TIME_MAP_KIND}:${pubkey}:cuba-crisis-2026`
		const published = await publishCapturedPublicDataset(
			{
				binding: {
					workspaceId: 'ws-1',
					draftId: 'draft-1',
					sourceId: 'session:snap-1',
					draftUpdatedAt: 10,
					baseCoordinate: null,
				},
				title: 'Cuba Snapshot Day 1',
				publishChannel: { kind: 'public' },
				featureCollection: fcWithTaxonomy,
				contextReferences: [],
				blobReferences: [],
				featureIds: ['substation-1'],
				baseEvent: null,
			},
			() => {},
			{
				publishEvent: fakePublish as any,
				snapshotOfTimeMap: {
					coordinate: parentTimeMapCoord,
					topics: ['geopolitics', 'osint'],
					regions: ['US', 'CU'],
					hashtags: ['cuba', 'caribbean'],
				},
			},
		)

		expect(published.taxonomyWarning).toBeUndefined()
		expect(signedEvents).toHaveLength(1)
		const event = signedEvents[0]!
		expect(isSnapshotDataset(event)).toBe(true)
		expect(extractTaxonomy(event)).toEqual({
			categories: [],
			topics: ['geopolitics', 'osint', 'energy'],
			regions: ['US', 'CU'],
			roles: ['snapshot'],
			hashtags: ['cuba', 'caribbean', 'havana-grid'],
		})
		expect(getReferencedAddresses(event)).toContain(parentTimeMapCoord)
		const wireContent = JSON.parse(event.content) as { properties?: Record<string, unknown> }
		expect(wireContent.properties?.[EARTHLY_TAXONOMY_PROPERTY]).toBeUndefined()

		// Publishing an untagged public Map emits a non-blocking taxonomyWarning
		const untagged = await publishCapturedPublicDataset(
			{
				binding: {
					workspaceId: 'ws-2',
					draftId: 'draft-2',
					sourceId: 'session:untagged',
					draftUpdatedAt: 10,
					baseCoordinate: null,
				},
				title: 'Untagged Map',
				publishChannel: { kind: 'public' },
				featureCollection: {
					type: 'FeatureCollection',
					features: [
						{
							type: 'Feature',
							id: 'p1',
							geometry: { type: 'Point', coordinates: [16, 48] },
							properties: { name: 'P1' },
						},
					],
				},
				contextReferences: [],
				blobReferences: [],
				featureIds: ['p1'],
				baseEvent: null,
			},
			() => {},
			{ publishEvent: fakePublish as any },
		)
		expect(untagged.taxonomyWarning).toContain('Published without topics or hashtags')
	})
})
