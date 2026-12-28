import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import Ajv from 'ajv'
import { PrivateKeyAccount } from 'applesauce-accounts/accounts'
import { finalizeEvent, generateSecretKey, getPublicKey, nip19, type NostrEvent } from 'nostr-tools'
import { accounts, eventStore } from '@/lib/nostr'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	EARTHLY_TOPIC_VOCAB,
	extractTaxonomy,
	getBbox,
	getReferencedAddresses,
	isSnapshotDataset,
} from '@/lib/nostr/tags'
import { GeoDatasetFactory } from '@/lib/nostr/geo-event/datasetFactory'
import {
	TimeMapFactory,
	getTimeMapContent,
	getTimeMapId,
	getTimeMapSteps,
	isTimeMap,
} from '@/lib/nostr/time-map'
import { useEditorStore, type GeoCollectionEditDraft } from '@/features/geo-editor/store'
import { createDefaultCollectionMeta } from '@/features/geo-editor/utils'
import { advertise, dispatch, registry, type ToolEntry } from './registry'
import {
	clearTimeMapDraft,
	executePublishTimeMap,
	executeReadTimeMap,
	executeRemoveTimeMapStep,
	executeUpsertTimeMapStep,
	executeWriteTimeMapDraft,
	readTimeMapDraft,
	registerTimeMapTools,
} from './time-map-tools'

const backing = new Map<string, string>()
let priorWindow: unknown
const originalAccount = accounts.active
const originalEditor = useEditorStore.getState()
const secret = generateSecretKey()
const owner = getPublicKey(secret)
const otherSecret = generateSecretKey()
const otherPubkey = getPublicKey(otherSecret)
const account = PrivateKeyAccount.fromKey<{ ephemeral?: boolean }>(secret)

const BASE_MAP_D = 'cuba-base-grid'
const SNAP_1_D = 'cuba-snap-jan03'
const SNAP_2_D = 'cuba-snap-dec27'
const BASE_MAP_COORD = `${GEO_EVENT_KIND}:${owner}:${BASE_MAP_D}`
const SNAP_1_COORD = `${GEO_EVENT_KIND}:${owner}:${SNAP_1_D}`
const SNAP_2_COORD = `${GEO_EVENT_KIND}:${owner}:${SNAP_2_D}`
const FOREIGN_SNAP_COORD = `${GEO_EVENT_KIND}:${otherPubkey}:foreign-snap`

const addedEventIds: string[] = []

async function seedMapEvent(
	key: Uint8Array,
	dTag: string,
	bboxCoords: [number, number],
	name: string,
): Promise<NostrEvent> {
	const fc: GeoJSON.FeatureCollection = {
		type: 'FeatureCollection',
		features: [
			{
				type: 'Feature',
				id: `pt-${dTag}`,
				geometry: { type: 'Point', coordinates: bboxCoords },
				properties: { name },
			},
		],
	}
	const signer = PrivateKeyAccount.fromKey<{ ephemeral?: boolean }>(key).signer
	const signed = await GeoDatasetFactory.create(fc)
		.modifyPublicTags((tags) => [...tags.filter((t) => t[0] !== 'd'), ['d', dTag]])
		.withDerivedMetadata()
		.sign(signer)
	eventStore.add(signed)
	addedEventIds.push(signed.id)
	return signed
}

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

beforeEach(() => {
	backing.clear()
	accounts.active$.next(account)
	useEditorStore.setState({
		workspaces: {},
		geoEditDrafts: {},
		activeWorkspaceId: null,
		activeGeoEditDraftId: null,
	})
})

afterEach(() => {
	for (const id of addedEventIds.splice(0)) eventStore.remove(id)
	accounts.active$.next(originalAccount)
	useEditorStore.setState(originalEditor, true)
})

describe('Time Map tools registration & Ajv schemas', () => {
	const EXPECTED_TOOLS = [
		'read_time_map',
		'write_time_map_draft',
		'upsert_time_map_step',
		'remove_time_map_step',
		'publish_time_map',
	] as const

	test('registers all five Time Map tools in the unified registry with valid Ajv schemas', () => {
		const advertisedNames = advertise().map((t) => t.function.name)
		const ajv = new Ajv({ strict: false, allowUnionTypes: true })
		for (const name of EXPECTED_TOOLS) {
			const entry = registry.get(name)
			expect(entry?.kind).toBe('host-builtin')
			expect(advertisedNames).toContain(name)
			expect(() => ajv.compile(entry!.schema.function.parameters)).not.toThrow()
		}
		const writeSchema = registry.get('write_time_map_draft')!.schema.function
		for (const topic of EARTHLY_TOPIC_VOCAB) {
			expect(writeSchema.description).toContain(topic)
		}
	})
})

describe('Time Map draft authoring & strict validation', () => {
	test('creates a draft, normalizes naddr 37515 layer sources, sorts BCE/modern steps, and reads back', async () => {
		const naddrSnap1 = nip19.naddrEncode({
			kind: GEO_EVENT_KIND,
			pubkey: owner,
			identifier: SNAP_1_D,
		})
		const created = await executeWriteTimeMapDraft({
			dTag: 'cuba-crisis-2026',
			slug: 'cuba-crisis-2026',
			title: 'Cuba 2026 Crisis Timeline',
			summary: 'Chronological situation series across Cuba and the Caribbean.',
			defaultLanding: 'latest',
			baseLayers: [{ id: 'power-grid', source: BASE_MAP_COORD }],
			topics: ['Geopolitics', 'conflict', 'energy', 'osint'],
			regions: ['cu', 'us', 've'],
			hashtags: ['#Cuba', 'Energy Grid', 'conflict'],
			steps: [
				{
					id: 'dec-27',
					at: '2026-12-27T14:00Z',
					label: 'Day 14 · Guantánamo Standoff',
					layers: [{ id: 'snap-dec', source: SNAP_2_COORD }],
					content: 'Situation update for Dec 27.',
				},
				{
					id: 'classical-prelude',
					at: '-0044-03-15',
					label: 'Historical reference',
					layers: [{ id: 'snap-ancient', source: `nostr:${naddrSnap1}` }],
					content: 'BCE sorting verification.',
				},
			],
		})

		expect(created.ok).toBe(true)
		expect(created.mode).toBe('create')
		expect(created.stepCount).toBe(2)
		expect(created.taxonomy).toEqual({
			topics: ['geopolitics', 'conflict', 'energy', 'osint'],
			regions: ['CU', 'US', 'VE'],
			hashtags: ['cuba', 'energy-grid'], // 'conflict' stripped by TAX-01
		})
		expect(created.taxonomyWarning).toBeUndefined()

		const draftKey = String(created.draftKey)
		const saved = readTimeMapDraft(draftKey, owner)!
		// Chronological order: BCE -0044 comes before 2026-12-27T14:00Z.
		expect(saved.steps.map((s) => s.id)).toEqual(['classical-prelude', 'dec-27'])
		// naddr source normalized to canonical 37515:<pubkey>:<d>.
		expect(saved.steps[0]?.layers[0]?.source).toBe(SNAP_1_COORD as any)

		// Read back via read_time_map with ?at= resolution.
		const inspected = await executeReadTimeMap({ draftKey, at: '2026-12-27' })
		expect(inspected.ok).toBe(true)
		expect(inspected.source).toBe('draft')
		expect(inspected.resolvedStep).toMatchObject({
			id: 'dec-27',
			at: '2026-12-27T14:00Z',
		})

		clearTimeMapDraft(draftKey, owner)
	})

	test('upserts, appends companion video Markdown, and removes steps cleanly', async () => {
		const created = await executeWriteTimeMapDraft({
			title: 'Daily Briefing',
			baseLayers: [{ id: 'base', source: BASE_MAP_COORD }],
			topics: ['osint'],
		})
		const draftKey = String(created.draftKey)

		const added = await executeUpsertTimeMapStep({
			draftKey,
			id: 'day-01',
			at: '2026-12-26',
			end: '2026-12-27',
			label: 'Opening Buildup',
			layers: [{ id: 'snap-1', source: SNAP_1_COORD }],
			baseLayerOverrides: { base: { opacityMultiplier: 0.7 } },
			content: 'Initial satellite imagery summary.',
		})
		expect(added).toMatchObject({ ok: true, action: 'added', stepCount: 1 })

		// Update same step by appending a companion video URL without replacing prose or layers.
		const appended = await executeUpsertTimeMapStep({
			draftKey,
			id: 'day-01',
			appendContent: 'Watch briefing: https://www.youtube.com/shorts/dQw4w9WgXcQ',
		})
		expect(appended).toMatchObject({ ok: true, action: 'updated', stepCount: 1 })
		expect((appended.step as { content: string }).content).toContain(
			'Initial satellite imagery summary.',
		)
		expect((appended.step as { content: string }).content).toContain('youtube.com/shorts/')
		expect((appended.step as { layers: unknown[] }).layers).toHaveLength(1)

		// Remove step
		const removed = await executeRemoveTimeMapStep({ draftKey, stepId: 'day-01' })
		expect(removed).toMatchObject({ ok: true, removedStepId: 'day-01', stepCount: 0 })
		await expect(executeRemoveTimeMapStep({ draftKey, stepId: 'nonexistent' })).rejects.toThrow(
			/does not exist/,
		)
	})

	test('strictly rejects invalid EDTF timestamps, end < at, non-37515 layers, and invalid topics/regions', async () => {
		const created = await executeWriteTimeMapDraft({
			title: 'Validation Target',
			baseLayers: [{ id: 'base', source: BASE_MAP_COORD }],
		})
		const draftKey = String(created.draftKey)

		// Invalid calendar date (Feb 30)
		await expect(
			executeUpsertTimeMapStep({
				draftKey,
				id: 'bad-date',
				at: '2026-02-30',
				layers: [{ id: 's1', source: SNAP_1_COORD }],
			}),
		).rejects.toThrow(/Invalid EDTF/)

		// end < at
		await expect(
			executeUpsertTimeMapStep({
				draftKey,
				id: 'reversed-range',
				at: '2026-12-27',
				end: '2026-12-20',
				layers: [{ id: 's1', source: SNAP_1_COORD }],
			}),
		).rejects.toThrow(/must be at or after/)

		// Non-37515 source (Story 37520)
		await expect(
			executeUpsertTimeMapStep({
				draftKey,
				id: 'wrong-kind',
				at: '2026-12-27',
				layers: [{ id: 's1', source: `37520:${owner}:a-story` }],
			}),
		).rejects.toThrow(/kind-37515/)

		// Unknown baseLayerOverrides key
		await expect(
			executeUpsertTimeMapStep({
				draftKey,
				id: 'bad-override',
				at: '2026-12-27',
				layers: [{ id: 's1', source: SNAP_1_COORD }],
				baseLayerOverrides: { missingBase: { visible: false } },
			}),
		).rejects.toThrow(/unknown base layer/)

		// Invalid topic & region
		await expect(
			executeWriteTimeMapDraft({ title: 'Bad Topic', topics: ['not-a-topic'] }),
		).rejects.toThrow(/Valid earthly:topic values/)
		await expect(
			executeWriteTimeMapDraft({ title: 'Bad Region', regions: ['CUBA'] }),
		).rejects.toThrow(/ISO-3166-1 alpha-2/)
	})
})

describe('Time Map publishing, d-tag lineage preservation, and child 37515 snapshot inheritance', () => {
	test('publishes kind-37528 via TimeMapFactory, preserves d on edit, derives union bbox, and warns when untagged', async () => {
		await seedMapEvent(secret, BASE_MAP_D, [-82.36, 23.11], 'Havana')
		await seedMapEvent(secret, SNAP_1_D, [-75.15, 19.9], 'Guantánamo')

		const publishedEvents: NostrEvent[] = []
		const fakePublish = async (event: NostrEvent) => {
			publishedEvents.push(event)
			return [{ ok: true, from: 'ws://localhost:3334' }]
		}

		// 1. Untagged publish produces non-blocking taxonomyWarning
		const untaggedDraft = await executeWriteTimeMapDraft({
			dTag: 'untagged-series',
			title: 'Untagged Series',
			steps: [
				{
					id: 's1',
					at: '2026-01-03',
					layers: [{ id: 'snap1', source: SNAP_1_COORD }],
					content: 'Day 1.',
				},
			],
		})
		const dryPreview = await executePublishTimeMap(
			{ draftKey: untaggedDraft.draftKey, dryRun: true },
			undefined,
			{ publishEvent: fakePublish as any },
		)
		expect(dryPreview).toMatchObject({ ok: true, dryRun: true, sideEffectsApplied: false })
		expect(dryPreview.taxonomyWarning).toContain('Published without topics or hashtags')
		expect(publishedEvents).toHaveLength(0)

		const firstPub = await executePublishTimeMap(
			{ draftKey: untaggedDraft.draftKey },
			undefined,
			{ publishEvent: fakePublish as any },
		)
		expect(firstPub.ok).toBe(true)
		expect(firstPub.mode).toBe('create')
		expect(firstPub.dTag).toBe('untagged-series')
		expect(firstPub.taxonomyWarning).toContain('Published without topics or hashtags')
		expect(publishedEvents).toHaveLength(1)

		const initialEvent = publishedEvents[0]!
		expect(isTimeMap(initialEvent)).toBe(true)
		expect(getTimeMapId(initialEvent)).toBe('untagged-series')
		expect(getBbox(initialEvent)).toEqual([-75.15, 19.9, -75.15, 19.9])

		// 2. Edit via write_time_map_draft + publish preserves exact d-tag lineage & adds taxonomy
		await executeWriteTimeMapDraft({
			draftKey: untaggedDraft.draftKey,
			title: 'Cuba 2026 (Updated)',
			baseLayers: [{ id: 'base', source: BASE_MAP_COORD }],
			topics: ['geopolitics', 'energy'],
			regions: ['CU', 'US'],
			hashtags: ['cuba', 'caribbean'],
		})
		const secondPub = await executePublishTimeMap(
			{ draftKey: untaggedDraft.draftKey },
			undefined,
			{ publishEvent: fakePublish as any },
		)
		expect(secondPub.ok).toBe(true)
		expect(secondPub.mode).toBe('update')
		expect(secondPub.dTag).toBe('untagged-series')
		expect(secondPub.coordinate).toBe(`${TIME_MAP_KIND}:${owner}:untagged-series`)
		expect(secondPub.taxonomyWarning).toBeUndefined()
		expect(publishedEvents).toHaveLength(2)

		const updatedEvent = publishedEvents[1]!
		expect(getTimeMapId(updatedEvent)).toBe('untagged-series')
		expect(updatedEvent.created_at).toBeGreaterThan(initialEvent.created_at)
		expect(getTimeMapContent(updatedEvent).title).toBe('Cuba 2026 (Updated)')
		expect(extractTaxonomy(updatedEvent)).toEqual({
			categories: [],
			topics: ['geopolitics', 'energy'],
			regions: ['CU', 'US'],
			roles: [],
			hashtags: ['cuba', 'caribbean'],
		})
		// Spatial union across Havana (-82.36, 23.11) and Guantánamo (-75.15, 19.9)
		expect(getBbox(updatedEvent)).toEqual([-82.36, 19.9, -75.15, 23.11])
		// Mirrored `a` tags contain both base and step 37515 maps
		expect(getReferencedAddresses(updatedEvent)).toEqual(
			expect.arrayContaining([BASE_MAP_COORD, SNAP_1_COORD]),
		)
	})

	test('tagSnapshots=true updates owned child 37515 snapshots with inherited taxonomy, earthly:role/snapshot, and parent a-tag', async () => {
		await seedMapEvent(secret, SNAP_1_D, [-82.36, 23.11], 'Owned Snapshot')
		await seedMapEvent(otherSecret, 'foreign-snap', [-80, 22], 'Foreign Map')

		const publishedEvents: NostrEvent[] = []
		const fakePublish = async (event: NostrEvent) => {
			publishedEvents.push(event)
			return [{ ok: true, from: 'ws://localhost:3334' }]
		}

		const created = await executeWriteTimeMapDraft({
			dTag: 'cuba-crisis-2026',
			title: 'Cuba Crisis 2026',
			topics: ['geopolitics', 'osint'],
			regions: ['CU', 'VE'],
			hashtags: ['cuba', 'guantanamo'],
			steps: [
				{
					id: 'day-01',
					at: '2026-01-03',
					layers: [
						{ id: 'owned', source: SNAP_1_COORD },
						{ id: 'foreign', source: FOREIGN_SNAP_COORD },
					],
					content: 'Day 1 update.',
				},
			],
		})

		const result = await executePublishTimeMap(
			{ draftKey: created.draftKey, tagSnapshots: true },
			undefined,
			{ publishEvent: fakePublish as any },
		)

		expect(result.ok).toBe(true)
		expect(result.taggedSnapshots).toHaveLength(1)
		expect(result.skippedSnapshots).toEqual([
			expect.objectContaining({ coordinate: FOREIGN_SNAP_COORD }),
		])

		// First published event is the updated owned snapshot 37515; second is the 37528 Time Map.
		const snapEvent = publishedEvents.find((e) => e.kind === GEO_EVENT_KIND)!
		const tmEvent = publishedEvents.find((e) => e.kind === TIME_MAP_KIND)!
		expect(snapEvent).toBeDefined()
		expect(tmEvent).toBeDefined()
		expect(isSnapshotDataset(snapEvent)).toBe(true)
		expect(extractTaxonomy(snapEvent)).toEqual({
			categories: [],
			topics: ['geopolitics', 'osint'],
			regions: ['CU', 'VE'],
			roles: ['snapshot'],
			hashtags: ['cuba', 'guantanamo'],
		})
		expect(getReferencedAddresses(snapEvent)).toContain(`${TIME_MAP_KIND}:${owner}:cuba-crisis-2026`)
	})

	test('snapshotWorkspaces publishes a local Map draft as a child 37515 snapshot, inherits taxonomy, and attaches to step', async () => {
		const localDraft: GeoCollectionEditDraft = {
			persistenceVersion: 2,
			id: 'draft-snap-local',
			sourceId: 'session:cuba-day2',
			name: 'Cuba Day 2 Positions',
			description: 'Naval vessels',
			collectionMeta: {
				...createDefaultCollectionMeta(),
				name: 'Cuba Day 2 Positions',
				description: 'Naval vessels',
			},
			features: [
				{
					type: 'Feature',
					id: 'vessel-1',
					geometry: { type: 'Point', coordinates: [-79.5, 21.8] },
					properties: { name: 'Patrol vessel' },
				},
			],
			selectedFeatureIds: [],
			publishChannel: { kind: 'public' },
			contextRefs: [],
			blobReferences: [],
			createdAt: 1,
			updatedAt: 2,
		}
		useEditorStore.setState({
			workspaces: {
				'ws-snap-local': {
					id: 'ws-snap-local',
					sourceId: localDraft.sourceId,
					label: localDraft.name,
					kind: 'scratch',
					datasetKey: null,
					baseRevisionId: null,
					activeDraftId: localDraft.id,
					chatSessionId: null,
					createdAt: 1,
					updatedAt: 2,
				},
			},
			geoEditDrafts: { [localDraft.id]: localDraft },
		})

		const publishedEvents: NostrEvent[] = []
		const fakePublish = async (event: NostrEvent) => {
			publishedEvents.push(event)
			return [{ ok: true, from: 'ws://localhost:3334' }]
		}

		const created = await executeWriteTimeMapDraft({
			dTag: 'cuba-local-snap-test',
			title: 'Cuba Live Series',
			topics: ['maritime', 'osint'],
			regions: ['CU'],
			hashtags: ['caribbean'],
			steps: [
				{
					id: 'day-02',
					at: '2026-12-28',
					layers: [],
					content: 'Day 2 naval snapshot.',
				},
			],
		})

		const pub = await executePublishTimeMap(
			{
				draftKey: created.draftKey,
				snapshotWorkspaces: [{ workspaceId: 'ws-snap-local', stepId: 'day-02' }],
			},
			undefined,
			{ publishEvent: fakePublish as any },
		)

		expect(pub.ok).toBe(true)
		expect(pub.publishedSnapshots).toHaveLength(1)
		const snapEvent = publishedEvents.find((e) => e.kind === GEO_EVENT_KIND)!
		const tmEvent = publishedEvents.find((e) => e.kind === TIME_MAP_KIND)!
		expect(isSnapshotDataset(snapEvent)).toBe(true)
		expect(extractTaxonomy(snapEvent)).toEqual({
			categories: [],
			topics: ['maritime', 'osint'],
			regions: ['CU'],
			roles: ['snapshot'],
			hashtags: ['caribbean'],
		})
		const expectedParentCoord = `${TIME_MAP_KIND}:${owner}:cuba-local-snap-test`
		expect(getReferencedAddresses(snapEvent)).toContain(expectedParentCoord)

		// The Time Map step now has the newly published 37515 layer attached AND mirrored into `a` tags!
		const tmSteps = getTimeMapSteps(tmEvent)
		const attachedCoord = tmSteps[0]?.layers[0]?.source
		expect(attachedCoord).toMatch(new RegExp(`^${GEO_EVENT_KIND}:${owner}:`))
		expect(getReferencedAddresses(tmEvent)).toContain(attachedCoord as string)
	})

	test('read_time_map fetches and inspects a published 37528 event via dispatch', async () => {
		const signed = await TimeMapFactory.create({
			title: 'Published Time Map',
			summary: 'Historical boundaries',
			defaultLanding: 'first',
			baseLayers: [
				{ id: 'base', source: BASE_MAP_COORD as any, visible: true, opacityMultiplier: 1 },
			],
			steps: [
				{
					id: 'y1618',
					at: '1618',
					label: 'Bohemian Phase',
					layers: [
						{ id: 'snap-1618', source: SNAP_1_COORD as any, visible: true, opacityMultiplier: 1 },
					],
					content: 'Outbreak in Prague.',
				},
				{
					id: 'y1648',
					at: '1648',
					label: 'Peace of Westphalia',
					layers: [
						{ id: 'snap-1648', source: SNAP_2_COORD as any, visible: true, opacityMultiplier: 1 },
					],
					content: 'Treaties signed.',
				},
			],
		})
			.dTag('thirty-years-war')
			.topics(['history', 'conflict'])
			.regions(['DE'])
			.hashtags(['westphalia'])
			.sign((tpl) => finalizeEvent(tpl, secret))
		eventStore.add(signed)
		addedEventIds.push(signed.id)

		const naddr = nip19.naddrEncode({
			kind: TIME_MAP_KIND,
			pubkey: owner,
			identifier: 'thirty-years-war',
		})
		const read = (await dispatch('read_time_map', {
			reference: `nostr:${naddr}`,
			at: '1648',
		})) as Record<string, unknown>

		expect(read).toMatchObject({
			ok: true,
			source: 'published',
			title: 'Published Time Map',
			defaultLanding: 'first',
			stepCount: 2,
			topics: ['history', 'conflict'],
			regions: ['DE'],
			hashtags: ['westphalia'],
			taxonomy: {
				topics: ['history', 'conflict'],
				regions: ['DE'],
				hashtags: ['westphalia'],
				roles: [],
			},
			resolvedStep: {
				id: 'y1648',
				at: '1648',
				content: 'Treaties signed.',
			},
		})
	})

	test('isolated registration exposes all 5 tools with injected dependencies', () => {
		const map = new Map<string, ToolEntry>()
		registerTimeMapTools((entry) => map.set(entry.name, entry))
		expect([...map.keys()].sort()).toEqual([
			'publish_time_map',
			'read_time_map',
			'remove_time_map_step',
			'upsert_time_map_step',
			'write_time_map_draft',
		])
	})
})
