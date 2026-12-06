import { describe, expect, test } from 'bun:test'
import { nip19 } from 'nostr-tools'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import type { MapContext } from '@/lib/nostr/map-context'
import {
	buildCurrentAuthoringDestination,
	buildLocalDraftDestinationOptions,
	decodeRouteNaddrPointer,
	deriveScopedGeoEvents,
	discoveryDate,
	discoverySummary,
	matchesRoutePointer,
	naddrTargetsSameEntity,
	publishChannelOptionId,
	resolveContextNaddrFromCoordinate,
	resolveEffectiveMapScopes,
} from './catalogHelpers'

const PUBKEY_A = 'a'.repeat(64)
const PUBKEY_B = 'b'.repeat(64)

describe('catalogHelpers', () => {
	test('resolveEffectiveMapScopes lets active draft channel own scope only in author stance', () => {
		const authorScopes = resolveEffectiveMapScopes({
			privateGroupId: 'route-circle',
			fieldSessionId: undefined,
			activeDraftPublishChannel: { kind: 'field-session', id: 'draft-nearby' },
			stance: 'author',
		})
		expect(authorScopes.draftChannelOwnsMapScope).toBe(true)
		expect(authorScopes.authoringPublishChannel).toEqual({
			kind: 'field-session',
			id: 'draft-nearby',
		})
		expect(authorScopes.fieldSessionScopeId).toBe('draft-nearby')
		expect(authorScopes.privateWorkspaceScopeId).toBeUndefined()
		expect(authorScopes.datasetPublishMode).toBe('field')

		const browseScopes = resolveEffectiveMapScopes({
			privateGroupId: 'route-circle',
			fieldSessionId: undefined,
			activeDraftPublishChannel: { kind: 'field-session', id: 'draft-nearby' },
			stance: 'browse',
		})
		expect(browseScopes.draftChannelOwnsMapScope).toBe(false)
		expect(browseScopes.privateWorkspaceScopeId).toBe('route-circle')
		expect(browseScopes.fieldSessionScopeId).toBeUndefined()
	})

	test('resolveEffectiveMapScopes maps unresolved drafts to private publish mode', () => {
		const scopes = resolveEffectiveMapScopes({
			activeDraftPublishChannel: { kind: 'unresolved', reason: 'legacy' },
			stance: 'author',
		})
		expect(scopes.datasetPublishMode).toBe('private')
		expect(publishChannelOptionId(scopes.authoringPublishChannel)).toBeUndefined()
	})

	test('buildLocalDraftDestinationOptions includes only active circles and field sessions', () => {
		const options = buildLocalDraftDestinationOptions(
			[
				{ workspaceId: 'ws-active-1234', status: 'active', metadata: { name: 'Alpha Circle' } },
				{ workspaceId: 'ws-unnamed-9999', status: 'active', metadata: {} },
				{ workspaceId: 'ws-archived', status: 'archived', metadata: { name: 'Old' } },
			],
			[
				{ id: 'fs-1', name: 'Ridge Walk', state: 'active' },
				{ id: 'fs-2', name: 'Ended Walk', state: 'ended' },
			],
		)
		expect(options.map((o) => o.id)).toEqual([
			'public',
			'private-group:ws-active-1234',
			'private-group:ws-unnamed-9999',
			'field-session:fs-1',
		])
		expect(options[1]?.label).toBe('Circle: Alpha Circle')
		expect(options[2]?.label).toBe('Circle: ws-unnam')
		expect(options[3]?.label).toBe('Nearby: Ridge Walk')
	})

	test('naddrTargetsSameEntity matches across relay hint differences', () => {
		const bare = nip19.naddrEncode({ kind: 37515, pubkey: PUBKEY_A, identifier: 'rivers' })
		const withRelays = nip19.naddrEncode({
			kind: 37515,
			pubkey: PUBKEY_A,
			identifier: 'rivers',
			relays: ['wss://relay.example.com'],
		})
		const other = nip19.naddrEncode({ kind: 37515, pubkey: PUBKEY_B, identifier: 'rivers' })

		expect(naddrTargetsSameEntity(bare, withRelays)).toBe(true)
		expect(naddrTargetsSameEntity(bare, other)).toBe(false)
		expect(naddrTargetsSameEntity('not-an-naddr', bare)).toBe(false)
	})

	test('decodeRouteNaddrPointer and matchesRoutePointer validate coordinates', () => {
		const naddr = nip19.naddrEncode({ kind: 37520, pubkey: PUBKEY_A, identifier: 'story-1' })
		const pointer = decodeRouteNaddrPointer(naddr)
		expect(pointer).not.toBeNull()
		expect(
			matchesRoutePointer(pointer, { kind: 37520, pubkey: PUBKEY_A, identifier: 'story-1' }),
		).toBe(true)
		expect(
			matchesRoutePointer(pointer, { kind: 37520, pubkey: PUBKEY_A, identifier: 'story-2' }),
		).toBe(false)
		expect(decodeRouteNaddrPointer('invalid')).toBeNull()
		expect(
			matchesRoutePointer(null, { kind: 37520, pubkey: PUBKEY_A, identifier: 'story-1' }),
		).toBe(false)
	})

	test('resolveContextNaddrFromCoordinate encodes fallback coordinate when context is absent', () => {
		const coord = `37518:${PUBKEY_A}:parks`
		const naddr = resolveContextNaddrFromCoordinate(null, coord, () => null)
		expect(naddr).not.toBeNull()
		if (!naddr) throw new Error('expected naddr')
		const decoded = decodeRouteNaddrPointer(naddr)
		expect(decoded).toMatchObject({ kind: 37518, pubkey: PUBKEY_A, identifier: 'parks' })
		expect(resolveContextNaddrFromCoordinate(null, 'malformed', () => null)).toBeNull()
	})

	test('buildCurrentAuthoringDestination formats public context, circle, field, and unresolved states', () => {
		const fakeContext = {
			context: { name: 'Alpine Atlas' },
			contextId: 'alpine',
			dTag: 'alpine',
		} as unknown as MapContext
		const publicWithMulti = buildCurrentAuthoringDestination({
			authoringPublishChannel: { kind: 'public' },
			authoringFieldSessionWritable: false,
			destinationContextCoordinate: `37518:${PUBKEY_A}:alpine`,
			destinationContext: fakeContext,
			activeDatasetContextRefCount: 3,
		})
		expect(publicWithMulti.kind).toBe('public-context')
		expect(publicWithMulti.detailLabel).toBe('Alpine Atlas +2')

		const fieldReadOnly = buildCurrentAuthoringDestination({
			authoringPublishChannel: { kind: 'field-session', id: 's1' },
			authoringFieldSession: { name: 'Field 1' },
			authoringFieldSessionWritable: false,
			destinationContextCoordinate: null,
			destinationContext: null,
			activeDatasetContextRefCount: 0,
		})
		expect(fieldReadOnly.kind).toBe('field-session')
		expect(fieldReadOnly.availability).toBe('unavailable')
	})

	test('deriveScopedGeoEvents honors unscoped, taxonomy, and strict validation modes', () => {
		const dsA = { id: 'a' } as unknown as GeoDataset
		const dsB = { id: 'b' } as unknown as GeoDataset
		const getKey = (d: GeoDataset) => d.id

		expect(
			deriveScopedGeoEvents({
				mapFilterContext: null,
				mapFilterContextCoordinate: null,
				mapGeoEvents: [dsA, dsB],
				activeContextDatasets: [dsA],
				activeContextValidationByDatasetKey: new Map(),
				contextFilterMode: 'strict',
				getDatasetKey: getKey,
			}),
		).toEqual([dsA, dsB])

		const taxonomyCtx = { context: { contextUse: 'taxonomy' } } as unknown as MapContext
		expect(
			deriveScopedGeoEvents({
				mapFilterContext: taxonomyCtx,
				mapFilterContextCoordinate: '37518:p:tax',
				mapGeoEvents: [dsA, dsB],
				activeContextDatasets: [dsA],
				activeContextValidationByDatasetKey: new Map(),
				contextFilterMode: 'strict',
				getDatasetKey: getKey,
			}),
		).toEqual([dsA])

		const schemaCtx = { context: { contextUse: 'schema' } } as unknown as MapContext
		expect(
			deriveScopedGeoEvents({
				mapFilterContext: schemaCtx,
				mapFilterContextCoordinate: '37518:p:sch',
				mapGeoEvents: [dsA, dsB],
				activeContextDatasets: [dsA, dsB],
				activeContextValidationByDatasetKey: new Map(),
				contextFilterMode: 'strict',
				getDatasetKey: getKey,
			}),
		).toEqual([])
	})

	test('discoverySummary and discoveryDate handle empty and non-finite inputs', () => {
		expect(discoverySummary(null, '', '  First valid summary  ', 'Second')).toBe(
			'First valid summary',
		)
		expect(discoverySummary(null, undefined, '   ')).toBeUndefined()
		expect(discoveryDate(Number.NaN)).toBeUndefined()
		expect(typeof discoveryDate(1700000000)).toBe('string')
	})
})
