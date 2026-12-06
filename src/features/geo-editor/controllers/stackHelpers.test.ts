import { describe, expect, test } from 'bun:test'
import type { MapPresentationLayerV1 } from '@/lib/map-presentation'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import type { MapStackEntry, MapStackEntryType } from '../store'
import {
	buildPresentationShelfItems,
	buildStackShelfItems,
	computeMapStackStats,
	deriveShelfReorder,
	deriveVisibleGeoEvents,
	mergeShelfItems,
} from './stackHelpers'

function makeEntry(
	entityType: MapStackEntryType,
	entityKey: string,
	overrides: Partial<MapStackEntry> = {},
): MapStackEntry {
	return {
		id: overrides.id ?? `${entityType}:${entityKey}`,
		entityType,
		entityKey,
		title: overrides.title ?? entityKey,
		source: overrides.source ?? 'manual',
		visible: overrides.visible ?? true,
		pinned: false,
		isolated: overrides.isolated ?? false,
		exclusions: overrides.exclusions ?? [],
		addedAt: 0,
		...overrides,
	}
}

function makeDataset(key: string, name = key): GeoDataset {
	return {
		id: `id-${key}`,
		kind: 37515,
		pubkey: 'a'.repeat(64),
		datasetId: key,
		dTag: key,
		featureCollection: { type: 'FeatureCollection', features: [] },
		event: { tags: [['name', name]] },
	} as unknown as GeoDataset
}

describe('stackHelpers', () => {
	const dsA = makeDataset('alpha', 'Alpha Map')
	const dsB = makeDataset('beta', 'Beta Map')
	const dsC = makeDataset('gamma', 'Gamma Map')
	const getKey = (d: GeoDataset) => d.datasetId
	const getName = (d: GeoDataset) => (d.event.tags[0]?.[1] as string) ?? d.datasetId

	test('deriveVisibleGeoEvents respects stack order, visibility, isolation, and active draft replacement', () => {
		const eA = makeEntry('dataset', 'alpha')
		const eB = makeEntry('dataset', 'beta')
		const eC = makeEntry('dataset', 'gamma', { visible: false })
		const entries = { [eA.id]: eA, [eB.id]: eB, [eC.id]: eC }

		// Stack order [beta, alpha] determines output order
		const visible = deriveVisibleGeoEvents({
			mapGeoEvents: [dsA, dsB, dsC],
			geoEvents: [dsA, dsB, dsC],
			mapContextEvents: [],
			mapStackEntries: entries,
			mapStackOrder: [eB.id, eA.id, eC.id],
			draftGeometryVisible: false,
			activeDatasetKey: 'beta',
			getDatasetKey: getKey,
		})
		expect(visible.map(getKey)).toEqual(['beta', 'alpha'])

		// When draft geometry is visible, the active draft replaces its published source
		const withDraftReplacement = deriveVisibleGeoEvents({
			mapGeoEvents: [dsA, dsB, dsC],
			geoEvents: [dsA, dsB, dsC],
			mapContextEvents: [],
			mapStackEntries: entries,
			mapStackOrder: [eB.id, eA.id, eC.id],
			draftGeometryVisible: true,
			activeDatasetKey: 'beta',
			getDatasetKey: getKey,
		})
		expect(withDraftReplacement.map(getKey)).toEqual(['alpha'])

		// Isolated dataset renders solo
		const isolatedB = makeEntry('dataset', 'beta', { isolated: true })
		const solo = deriveVisibleGeoEvents({
			mapGeoEvents: [dsA, dsB],
			geoEvents: [dsA, dsB],
			mapContextEvents: [],
			mapStackEntries: { [eA.id]: eA, [isolatedB.id]: isolatedB },
			mapStackOrder: [eA.id, isolatedB.id],
			draftGeometryVisible: false,
			activeDatasetKey: null,
			getDatasetKey: getKey,
		})
		expect(solo.map(getKey)).toEqual(['beta'])

		// Isolated draft produces [] for published datasets
		const isolatedDraft = makeEntry('draft', 'ws-1', { isolated: true })
		const draftSolo = deriveVisibleGeoEvents({
			mapGeoEvents: [dsA, dsB],
			geoEvents: [dsA, dsB],
			mapContextEvents: [],
			mapStackEntries: { [eA.id]: eA, [isolatedDraft.id]: isolatedDraft },
			mapStackOrder: [eA.id, isolatedDraft.id],
			draftGeometryVisible: true,
			activeDatasetKey: null,
			getDatasetKey: getKey,
		})
		expect(draftSolo).toEqual([])
	})

	test('computeMapStackStats counts existing entries and visible entries', () => {
		const e1 = makeEntry('dataset', 'a', { visible: true })
		const e2 = makeEntry('dataset', 'b', { visible: false })
		expect(computeMapStackStats({ [e1.id]: e1, [e2.id]: e2 }, [e1.id, 'missing', e2.id])).toEqual({
			total: 2,
			visible: 1,
		})
	})

	test('deriveShelfReorder reorders before/after target and rejects unknown ids', () => {
		const valid = new Set(['a', 'b', 'c'])
		expect(deriveShelfReorder(['a', 'b', 'c'], valid, 'c', 'a', 'before')).toEqual(['c', 'a', 'b'])
		expect(deriveShelfReorder(['a', 'b', 'c'], valid, 'a', 'b', 'after')).toEqual(['b', 'a', 'c'])
		expect(deriveShelfReorder(['a', 'b', 'c'], valid, 'x', 'b', 'before')).toBeNull()
	})

	test('buildStackShelfItems omits aggregate live entries and annotates private/draft items', () => {
		const liveLayer = makeEntry('sighting-layer', 'all')
		const privateDs = makeEntry('dataset', 'alpha', { source: 'private-group' })
		const draftEntry = makeEntry('draft', 'draft', { title: 'Fallback' })

		const items = buildStackShelfItems({
			orderedShelfEntries: [liveLayer, privateDs, draftEntry],
			isolatedShelfEntry: null,
			mapGeoEvents: [dsA],
			mapContextEvents: [],
			collectionMetaName: 'My Working Map',
			geoEditDrafts: {},
			activeWorkspaceId: 'ws-42',
			getDatasetKey: getKey,
			getDatasetName: getName,
		})
		expect(items).toHaveLength(2)
		expect(items[0]).toMatchObject({
			id: privateDs.id,
			title: 'Alpha Map',
			locked: true,
			lockLabel: 'Private Circle map',
		})
		expect(items[1]).toMatchObject({
			id: draftEntry.id,
			title: 'My Working Map',
			editing: true,
			mapSourceId: 'earthly-draft:ws-42',
		})
	})

	test('buildPresentationShelfItems and mergeShelfItems suppress duplicate claimed workspaces', () => {
		const localLayer: MapPresentationLayerV1 = {
			id: 'layer-1',
			source: { kind: 'local-map', workspaceId: 'ws-1' },
			visible: true,
			opacityMultiplier: 1,
		}
		const unauthorizedLayer: MapPresentationLayerV1 = {
			id: 'layer-2',
			source: `37515:${'a'.repeat(64)}:alpha`,
			visible: true,
			opacityMultiplier: 1,
		}
		const presentationItems = buildPresentationShelfItems({
			kind: 'story',
			carrierId: 'story-carrier',
			layers: [localLayer, unauthorizedLayer],
			authorizedLayerIds: new Set(['layer-1']),
			sourceEvents: [],
			getDatasetName: getName,
			resolveLocalLabel: (ws) => `Draft ${ws}`,
			visibilityOverrides: { 'layer-1': false },
			activeLayerIds: new Set(['layer-1']),
		})
		expect(presentationItems).toHaveLength(1)
		expect(presentationItems[0]).toMatchObject({
			id: 'presentation:story:story-carrier:layer-1',
			title: 'Draft ws-1',
			visible: false,
			active: true,
			reorderable: false,
		})

		const draftEntry = makeEntry('draft', 'active')
		const dsEntry = makeEntry('dataset', 'alpha')
		const stackItems = buildStackShelfItems({
			orderedShelfEntries: [draftEntry, dsEntry],
			isolatedShelfEntry: null,
			mapGeoEvents: [dsA],
			mapContextEvents: [],
			geoEditDrafts: {},
			activeWorkspaceId: 'ws-1',
			getDatasetKey: getKey,
			getDatasetName: getName,
		})
		const merged = mergeShelfItems(
			presentationItems,
			stackItems,
			new Map([
				[draftEntry.id, draftEntry],
				[dsEntry.id, dsEntry],
			]),
			'ws-1',
			new Set(['ws-1']),
		)
		// Draft entry claimed by ws-1 is withheld; presentation item + dataset entry remain
		expect(merged.map((i) => i.id)).toEqual([
			'presentation:story:story-carrier:layer-1',
			dsEntry.id,
		])
	})
})
