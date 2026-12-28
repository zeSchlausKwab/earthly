import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { finalizeEvent } from 'nostr-tools'
import { eventStore } from '@/lib/nostr'
import { GEO_EVENT_KIND } from '@/lib/nostr/kinds'
import { GeoDatasetFactory } from '@/lib/nostr/geo-event/datasetFactory'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { EARTHLY_SYMBOLS_PROPERTY, parseDatasetCustomSymbols } from '@/lib/geo/symbolPacks'
import { buildFeatureCollection } from '@/features/geo-editor/datasetDraftPayload'
import { createHeadlessEditor } from '@/features/geo-editor/core/test-harness'
import type { GeoEditor, EditorFeature } from '@/features/geo-editor/core'
import { useEditorStore } from '@/features/geo-editor/store'
import { createDefaultCollectionMeta } from '@/features/geo-editor/utils'
import { useChatStore } from '@/features/chat/store'
import {
	isExternalToolExecutionActive,
	retainChatToolExecution,
} from '@/features/chat/tools/externalExecution'
import { releaseToolExecutionRun } from '@/features/chat/tools/executionTarget'
import { registry, type ToolEntry } from '@/features/chat/tools/registry'
import {
	clearPendingDiffs,
	getAllPendingDiffs,
	resolvePendingDiff,
	subscribePendingDiffs,
	type PendingDiffEntry,
} from '@/features/chat/safeEditing/pendingDiffStore'
import { undoPendingDiff } from '@/features/chat/safeEditing/targetBoundUndo'
import { createBrowserToolService } from './service'
import type { BrowserTool } from './platform'
import { featurePage } from './mapContext'
import { useWebMcpStore } from './state'
import {
	BROWSER_EDITOR_TOOLS,
	BROWSER_EXTERNAL_TOOLS,
	BROWSER_MARKUP_TOOLS,
	BROWSER_SYMBOL_TOOLS,
	BROWSER_TIME_MAP_TOOLS,
} from './catalog'
import { BROWSER_ENTITY_TOOLS } from './lifecycleService'
import { BROWSER_DOCUMENT_TOOLS } from './documentService'
import { BROWSER_PUBLICATION_TOOLS } from './publicationService'
import { setSafetyLevelProvider } from '@/features/chat/safeEditing/safetyAccess'

const initialEditor = useEditorStore.getState()
const initialChat = useChatStore.getState()
const initialBridge = useWebMcpStore.getState()
let editor: GeoEditor
let controller: AbortController
let tools: BrowserTool[]
const changedEntries = new Map<string, ToolEntry>()
const nativeOnlyNames = [
	'get_map',
	'read_features',
	'set_activity_panel',
	...BROWSER_MARKUP_TOOLS,
	...BROWSER_SYMBOL_TOOLS,
	...BROWSER_TIME_MAP_TOOLS,
	...BROWSER_ENTITY_TOOLS,
	...BROWSER_DOCUMENT_TOOLS,
	...BROWSER_PUBLICATION_TOOLS,
	'list_local_drafts',
	'preview_story_draft',
	'open_map_draft',
	'create_map_draft',
	'edit_entity',
	'prepare_document_rebase',
	'apply_document_rebase',
]
const line: EditorFeature = {
	type: 'Feature',
	id: 'line',
	geometry: {
		type: 'LineString',
		coordinates: [
			[10, 40],
			[11, 41],
			[12, 40],
		],
	},
	properties: { name: 'Flow' },
}

beforeEach(() => {
	editor = createHeadlessEditor()
	editor.setFeatures([line])
	const collectionMeta = createDefaultCollectionMeta()
	useEditorStore.setState({
		editor,
		features: [line],
		collectionMeta,
		selectedFeatureIds: [],
		activeWorkspaceId: 'workspace',
		activeGeoEditDraftId: 'draft',
		pendingHydratedDraftId: null,
		workspaces: {
			workspace: {
				id: 'workspace',
				sourceId: 'scratch:map',
				label: 'Map',
				kind: 'scratch',
				datasetKey: null,
				baseRevisionId: null,
				activeDraftId: 'draft',
				chatSessionId: null,
				createdAt: 1,
				updatedAt: 1,
			},
		},
		geoEditDrafts: {
			draft: {
				persistenceVersion: 2,
				id: 'draft',
				sourceId: 'scratch:map',
				name: '',
				description: '',
				collectionMeta,
				features: [line],
				selectedFeatureIds: [],
				publishChannel: { kind: 'public' },
				contextRefs: [],
				blobReferences: [],
				createdAt: 1,
				updatedAt: 1,
			},
		},
	})
	useChatStore.setState({ isStreaming: false, safetyLevel: 3 })
	setSafetyLevelProvider(() => useChatStore.getState().safetyLevel)
	useWebMcpStore.setState({
		enabled: true,
		externalQueriesEnabled: false,
		panelOpen: false,
		activities: [],
	})
	controller = new AbortController()
	tools = createBrowserToolService(controller.signal)
})

afterEach(() => {
	controller.abort()
	for (const [name, entry] of changedEntries) registry.set(name, entry)
	changedEntries.clear()
	releaseToolExecutionRun()
	clearPendingDiffs()
	editor.destroy()
	useEditorStore.setState(initialEditor, true)
	useChatStore.setState(initialChat, true)
	useWebMcpStore.setState(initialBridge, true)
})

async function call(name: string, input: Record<string, unknown> = {}, signal?: AbortSignal) {
	const tool = tools.find((item) => item.name === name)
	if (!tool) throw new Error(`Missing ${name}`)
	return (await tool.execute(input, { signal })) as Record<string, unknown>
}

function nextReview(): Promise<PendingDiffEntry> {
	return new Promise((resolve) => {
		const unsubscribe = subscribePendingDiffs(() => {
			const diff = getAllPendingDiffs().find((entry) => entry.status === 'pending')
			if (diff) {
				unsubscribe()
				resolve(diff)
			}
		})
	})
}

function deferred<T>() {
	let resolve!: (value: T) => void
	const promise = new Promise<T>((finish) => {
		resolve = finish
	})
	return { promise, resolve }
}

function stubEntry(name: string, handler: ToolEntry['handler']) {
	const entry = registry.get(name)
	if (!entry) throw new Error(`Missing shared tool ${name}`)
	if (!changedEntries.has(name)) changedEntries.set(name, entry)
	registry.set(name, { ...entry, handler })
}

function publicMapFixture() {
	const event = finalizeEvent(
		{
			kind: GEO_EVENT_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', crypto.randomUUID()]],
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				type: 'FeatureCollection',
				features: [line],
			}),
		},
		new Uint8Array(32).fill(37),
	)
	eventStore.add(event)
	return { event, reference: `${event.kind}:${event.pubkey}:${event.tags[0]?.[1]}` }
}

describe('desktop agent editor bridge', () => {
	test('public search, area query and entity read run together while authoring and view calls stay exclusive', async () => {
		const source = publicMapFixture()
		const pending = BROWSER_ENTITY_TOOLS.map((name) => ({
			name,
			started: deferred<void>(),
			finished: deferred<unknown>(),
		}))
		for (const operation of pending)
			stubEntry(operation.name, () => {
				operation.started.resolve()
				return operation.finished.promise
			})
		tools = createBrowserToolService(controller.signal)
		const map = await call('earthly_get_map')
		const operations = [
			call('earthly_search_entities', { query: 'Belt and Road' }),
			call('earthly_query_entities_in_area', { bbox: [10, 40, 12, 41] }),
			call('earthly_read_entity', { reference: source.reference }),
		]
		const result = { ok: true, revisionId: source.event.id, features: [{ id: 'line' }] }
		try {
			await Promise.all(pending.map((operation) => operation.started.promise))
			expect(isExternalToolExecutionActive()).toBe(true)
			expect(
				await call('earthly_extrude_line', {
					mapToken: map.mapToken,
					featureId: 'line',
					width: 500,
				}),
			).toMatchObject({ ok: false, code: 'editor_busy' })
			// A read-only hint alone never grants concurrent execution.
			expect(await call('earthly_get_map')).toMatchObject({ code: 'editor_busy' })
			expect(await call('earthly_list_local_drafts')).toMatchObject({ code: 'editor_busy' })
			expect(editor.getAllFeatures()).toEqual([line])
			expect(getAllPendingDiffs()).toEqual([])
			const firstOperation = pending[0]
			if (!firstOperation) throw new Error('Missing public search operation')
			firstOperation.finished.resolve(result)
			expect(await operations[0]).toMatchObject({ ok: true })
			expect(isExternalToolExecutionActive()).toBe(true)
			for (const operation of pending.slice(1)) operation.finished.resolve(result)
			expect(await Promise.all(operations)).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ ok: true, sourceRevisionId: source.event.id }),
				]),
			)
			expect(isExternalToolExecutionActive()).toBe(false)
			expect((await call('earthly_get_map')).ok).toBe(true)
		} finally {
			for (const operation of pending) operation.finished.resolve(result)
			await Promise.allSettled(operations)
		}
	})
	test('cancelling one public read retains the other read lease and releases both without edits', async () => {
		const firstStarted = deferred<void>(),
			secondStarted = deferred<void>()
		const firstFinished = deferred<unknown>(),
			secondFinished = deferred<unknown>()
		stubEntry('search_entities', (args) => {
			const first = args.query === 'First'
			;(first ? firstStarted : secondStarted).resolve()
			return (first ? firstFinished : secondFinished).promise
		})
		tools = createBrowserToolService(controller.signal)
		const abort = new AbortController()
		const first = call('earthly_search_entities', { query: 'First' }, abort.signal)
		const second = call('earthly_search_entities', { query: 'Second' })
		try {
			await Promise.all([firstStarted.promise, secondStarted.promise])
			abort.abort()
			expect(await first).toMatchObject({ ok: false, code: 'cancelled' })
			expect(isExternalToolExecutionActive()).toBe(true)
			expect((await call('earthly_get_map')).code).toBe('editor_busy')
			secondFinished.resolve({ ok: true, results: [] })
			expect(await second).toMatchObject({ ok: true })
			expect(isExternalToolExecutionActive()).toBe(false)
			expect(getAllPendingDiffs()).toEqual([])
		} finally {
			firstFinished.resolve({ ok: true, results: [] })
			secondFinished.resolve({ ok: true, results: [] })
			await Promise.allSettled([first, second])
		}
	})
	test('session revocation cancels every concurrent public read and does not leave execution busy', async () => {
		const started = [deferred<void>(), deferred<void>()]
		const finished = [deferred<unknown>(), deferred<unknown>()]
		let count = 0
		stubEntry('search_entities', () => {
			const index = count++
			const began = started[index],
				completed = finished[index]
			if (!began || !completed) throw new Error('Unexpected public search')
			began.resolve()
			return completed.promise
		})
		tools = createBrowserToolService(controller.signal)
		const operations = [
			call('earthly_search_entities', { query: 'First' }),
			call('earthly_search_entities', { query: 'Second' }),
		]
		try {
			await Promise.all(started.map((entry) => entry.promise))
			controller.abort()
			for (const result of await Promise.all(operations))
				expect(result).toMatchObject({ ok: false, code: 'cancelled' })
			expect(isExternalToolExecutionActive()).toBe(false)
			expect(getAllPendingDiffs()).toEqual([])
		} finally {
			for (const entry of finished) entry.resolve({ ok: true, results: [] })
			await Promise.allSettled(operations)
		}
	})
	test('an account change during concurrent public reads rejects their results without granting sources', async () => {
		const source = publicMapFixture()
		const started = [deferred<void>(), deferred<void>()]
		const finished = [deferred<unknown>(), deferred<unknown>()]
		let count = 0
		stubEntry('read_entity', () => {
			const index = count++
			const began = started[index],
				completed = finished[index]
			if (!began || !completed) throw new Error('Unexpected public read')
			began.resolve()
			return completed.promise
		})
		let owner: string | null = null
		tools = createBrowserToolService(controller.signal, () => owner)
		const operations = [
			call('earthly_read_entity', { reference: source.reference }),
			call('earthly_read_entity', { reference: source.reference }),
		]
		const result = { ok: true, revisionId: source.event.id, features: [{ id: 'line' }] }
		try {
			await Promise.all(started.map((entry) => entry.promise))
			owner = 'a'.repeat(64)
			for (const entry of finished) entry.resolve(result)
			for (const response of await Promise.all(operations))
				expect(response).toMatchObject({ ok: false, code: 'access_disabled' })
			expect(isExternalToolExecutionActive()).toBe(false)
			owner = null
			const drafts = await call('earthly_list_local_drafts')
			expect(drafts.ok).toBe(true)
			expect(JSON.stringify(drafts.sources)).not.toContain(source.reference)
		} finally {
			for (const entry of finished) entry.resolve(result)
			await Promise.allSettled(operations)
		}
	})
	test('public reads cannot redirect into a granted authoring tool while holding a shared lease', async () => {
		let authored = false
		stubEntry('extrude_line', () => {
			authored = true
			return { ok: true }
		})
		stubEntry('search_entities', () => ({
			ok: false,
			kind: 'tool_redirect',
			toolName: 'search_entities',
			message: 'Try another tool',
			redirectTool: 'extrude_line',
			redirectArguments: { featureId: 'line', width: 500 },
		}))
		tools = createBrowserToolService(controller.signal)
		expect(await call('earthly_search_entities', { query: 'Belt and Road' })).toMatchObject({
			ok: false,
			code: 'tool_not_granted',
			sideEffectsApplied: false,
		})
		expect(authored).toBe(false)
		expect(editor.getAllFeatures()).toEqual([line])
		expect(isExternalToolExecutionActive()).toBe(false)
	})
	test('advertises authoring, lifecycle and explicit publication, with remote queries separately granted', () => {
		expect(tools).toHaveLength(BROWSER_EDITOR_TOOLS.length + nativeOnlyNames.length)
		expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length)
		for (const name of nativeOnlyNames)
			expect(tools.some((tool) => tool.name === `earthly_${name}`)).toBe(true)
		expect(tools.some((tool) => tool.name === 'earthly_extrude_line')).toBe(true)
		expect(tools.some((tool) => tool.name === 'earthly_add_feature_callout')).toBe(true)
		for (const markupName of BROWSER_MARKUP_TOOLS) {
			const found = tools.find((tool) => tool.name === `earthly_${markupName}`)
			expect(found).toBeDefined()
			expect(found?.annotations).toMatchObject({ readOnlyHint: false, consequentialHint: false })
		}
		expect(
			tools.find((tool) => tool.name === 'earthly_list_symbol_packs')?.annotations,
		).toMatchObject({ readOnlyHint: true, consequentialHint: false })
		expect(
			tools.find((tool) => tool.name === 'earthly_register_custom_symbol')?.annotations,
		).toMatchObject({ readOnlyHint: false, consequentialHint: false })
		expect(tools.some((tool) => /run_code|query_osm|fetch_url/.test(tool.name))).toBe(false)
		expect(
			tools.find((tool) => tool.name === 'earthly_prepare_publication')?.annotations.readOnlyHint,
		).toBe(true)
		expect(
			tools.find((tool) => tool.name === 'earthly_publish_publication')?.annotations
				.consequentialHint,
		).toBe(true)
		expect(
			tools.find((tool) => tool.name === 'earthly_read_time_map')?.annotations,
		).toMatchObject({ readOnlyHint: true, consequentialHint: false })
		expect(
			tools.find((tool) => tool.name === 'earthly_publish_time_map')?.annotations,
		).toMatchObject({ readOnlyHint: false, consequentialHint: true })
		expect(
			tools.find((tool) => tool.name === 'earthly_set_activity_panel')?.annotations,
		).toMatchObject({ readOnlyHint: true, consequentialHint: false })
	})
	test('earthly_set_activity_panel toggles the Desktop agent activity drawer without requiring a Map or mapToken', async () => {
		useEditorStore.setState({ editor: null })
		useWebMcpStore.setState({ panelOpen: true })
		const collapsed = await call('earthly_set_activity_panel', { open: false })
		expect(collapsed).toEqual({ ok: true, open: false, sideEffectsApplied: false })
		expect(useWebMcpStore.getState().panelOpen).toBe(false)

		const reopened = await call('earthly_set_activity_panel', { open: true })
		expect(reopened).toEqual({ ok: true, open: true, sideEffectsApplied: false })
		expect(useWebMcpStore.getState().panelOpen).toBe(true)

		expect((await call('earthly_set_activity_panel', {})).code).toBe('invalid_arguments')
		expect((await call('earthly_set_activity_panel', { open: 'false' })).code).toBe(
			'invalid_arguments',
		)
	})
	test('advertised contracts use native tools and supported document targets', () => {
		const sharedStorySchema = JSON.stringify(registry.get('write_story_draft')?.schema)
		for (const externalQueries of [false, true]) {
			const catalog = createBrowserToolService(controller.signal, () => null, externalQueries)
			for (const tool of catalog) {
				const contract = JSON.stringify({ description: tool.description, schema: tool.inputSchema })
				expect(contract).not.toMatch(
					/\b(get_editor_state|get_working_set|create_map_draft|read_entity|run_code|workingTarget|storyReference)\b/,
				)
				for (const reference of contract.match(/\bearthly_[a-z_]+\b/g) ?? []) {
					if (!catalog.some((candidate) => candidate.name === reference)) {
						expect(BROWSER_EXTERNAL_TOOLS.map((name) => `earthly_${name}`)).toContain(reference)
						expect(tool.description).toContain('External queries')
					}
				}
			}
			const readStory = catalog.find((tool) => tool.name === 'earthly_read_story_draft')
			expect(readStory?.description).toContain('draftTarget')
			expect(readStory?.description).toContain('earthly_list_local_drafts')
			expect(readStory?.description).not.toContain('published Story')
		}
		expect(JSON.stringify(registry.get('write_story_draft')?.schema)).toBe(sharedStorySchema)
	})
	test('Map reads give desktop agents point-first facility and coordinate precision guidance', async () => {
		const map = await call('earthly_get_map')
		expect(map.ok).toBe(true)
		expect(map.authoringGuidance).toMatch(/inventories.+default to Point/i)
		expect(map.authoringGuidance).toMatch(/Lucide icons.+screen-sized.+zoom levels/i)
		expect(map.authoringGuidance).toMatch(/sourced footprint only when physical extent matters/i)
		expect(map.authoringGuidance).toMatch(/retain a Point for the overview/i)
		expect(map.authoringGuidance).toContain('locationPrecision')
		expect(map.authoringGuidance).toContain('locationNote')
		expect(map.authoringGuidance).toMatch(/never invent a parcel or footprint/i)
	})
	test('camera and framing are reversible view changes and reads keep activity closed', async () => {
		const map = await call('earthly_get_map')
		expect(useWebMcpStore.getState().panelOpen).toBe(false)
		const result = await call('earthly_set_map_view', {
			mapToken: map.mapToken,
			center: [44, 36],
			zoom: 5,
			bearing: 10,
			pitch: 20,
		})
		expect(result.ok).toBe(true)
		expect(result.camera).toMatchObject({ center: [44, 36], zoom: 5, bearing: 10, pitch: 20 })
		expect(result.mapToken).toBe(map.mapToken)
		expect(
			(await call('earthly_set_map_view', { mapToken: map.mapToken, center: [200, 36] })).ok,
		).toBe(false)
		const fitted = await call('earthly_fit_map_view', { mapToken: map.mapToken, scope: 'dataset' })
		expect(fitted.fittedBbox).toEqual([10, 40, 12, 41])
		expect(editor.getAllFeatures()).toHaveLength(1)
		expect(getAllPendingDiffs()).toHaveLength(0)
	})
	test('Map details are reviewed before applying and metadata has exact Undo', async () => {
		useChatStore.setState({ safetyLevel: 1 })
		const map = await call('earthly_get_map')
		const review = nextReview()
		const pending = call('earthly_set_dataset_metadata', {
			mapToken: map.mapToken,
			name: 'Historical regions',
			description: 'Digitized source',
			properties: { year: 1986 },
		})
		const diff = await review
		expect(diff.metadataChanges?.find((change) => change.field === 'name')?.after).toBe(
			'Historical regions',
		)
		expect(useEditorStore.getState().geoEditDrafts.draft?.name).toBe('')
		resolvePendingDiff(diff.id, 'cancelled')
		expect((await pending).cancelled).toBe(true)
		useChatStore.setState({ safetyLevel: 3 })
		const result = await call('earthly_set_dataset_metadata', {
			mapToken: map.mapToken,
			name: 'Historical regions',
		})
		expect(result.ok).toBe(true)
		expect(result.mapToken).not.toBe(map.mapToken)
		expect(useEditorStore.getState().geoEditDrafts.draft?.name).toBe('Historical regions')
		const applied = getAllPendingDiffs().find((entry) => entry.status === 'applied')
		if (!applied) throw new Error('Missing metadata Undo')
		expect(undoPendingDiff(applied.id)).toBe('undone')
		expect(useEditorStore.getState().geoEditDrafts.draft?.name).toBe('')
	})
	test('network routing imports through review while external queries are off', async () => {
		useChatStore.setState({ safetyLevel: 1 })
		const map = await call('earthly_get_map')
		const review = nextReview()
		const pending = call('earthly_route_over_network', {
			mapToken: map.mapToken,
			network: 'editor_lines',
			from: [10, 40],
			to: [12, 40],
			toEditor: true,
		})
		const diff = await review
		expect(editor.getAllFeatures()).toHaveLength(1)
		resolvePendingDiff(diff.id, 'applied')
		const result = await pending
		expect(result.cancelled).toBe(false)
		expect(editor.getAllFeatures()).toHaveLength(2)
		expect(undoPendingDiff(diff.id)).toBe('undone')
		expect(editor.getAllFeatures()).toHaveLength(1)
	})
	test('circles and buffers honor the preview gate', async () => {
		useChatStore.setState({ safetyLevel: 1 })
		const map = await call('earthly_get_map')
		for (const [name, args] of [
			['draw_circle', { center: [11, 40], radius: 500, units: 'meters' }],
			['buffer_feature', { featureId: 'line', distance: 500, units: 'meters' }],
		] as const) {
			const review = nextReview()
			const pending = call(`earthly_${name}`, { ...args, mapToken: map.mapToken })
			const diff = await review
			expect(editor.getAllFeatures()).toHaveLength(1)
			resolvePendingDiff(diff.id, 'cancelled')
			expect((await pending).cancelled).toBe(true)
			expect(editor.getAllFeatures()).toHaveLength(1)
		}
	})
	test('external grant controls discovery, direct calls and admin-boundary requests', async () => {
		const map = await call('earthly_get_map')
		expect(
			(
				await call('earthly_get_reference_boundaries', {
					mapToken: map.mapToken,
					level: 'admin1',
					names: ['Erbil'],
				})
			).code,
		).toBe('external_queries_disabled')
		useWebMcpStore.setState({ externalQueriesEnabled: true })
		tools = createBrowserToolService(controller.signal)
		expect(tools).toHaveLength(
			BROWSER_EDITOR_TOOLS.length + BROWSER_EXTERNAL_TOOLS.length + nativeOnlyNames.length,
		)
		expect(tools.some((tool) => tool.name === 'earthly_valhalla_route')).toBe(true)
		const next = await call('earthly_get_map')
		useWebMcpStore.setState({ externalQueriesEnabled: false })
		expect(
			(await call('earthly_search_location', { mapToken: next.mapToken, query: 'Erbil' })).code,
		).toBe('external_queries_disabled')
	})
	test('remote geometry is reviewed, can be cancelled, and revocation blocks its commit', async () => {
		const original = registry.get('valhalla_route')
		if (!original) throw new Error('Missing routing tool')
		try {
			registry.set('valhalla_route', {
				...original,
				handler: () => ({ feature: { ...line, id: 'remote-route' } }),
			})
			useWebMcpStore.setState({ externalQueriesEnabled: true })
			tools = createBrowserToolService(controller.signal)
			useChatStore.setState({ safetyLevel: 1 })
			const map = await call('earthly_get_map')
			const review = nextReview()
			const pending = call('earthly_valhalla_route', {
				mapToken: map.mapToken,
				locations: [
					{ lat: 40, lon: 10 },
					{ lat: 40, lon: 12 },
				],
				toEditor: true,
			})
			const diff = await review
			expect(editor.getAllFeatures()).toHaveLength(1)
			useWebMcpStore.setState({ externalQueriesEnabled: false })
			resolvePendingDiff(diff.id, 'applied')
			expect((await pending).code).toBe('external_queries_disabled')
			expect(editor.getAllFeatures()).toHaveLength(1)
		} finally {
			registry.set('valhalla_route', original)
		}
	})
	test('host redirects cannot invoke tools outside the curated grant', async () => {
		const original = registry.get('find_features')
		if (!original) throw new Error('Missing search tool')
		try {
			for (const redirectTool of ['run_code', 'write_story_draft']) {
				registry.set('find_features', {
					...original,
					handler: () => ({
						ok: false,
						kind: 'tool_redirect',
						toolName: 'find_features',
						message: 'test',
						redirectTool,
						redirectArguments: { code: 'throw new Error()' },
					}),
				})
				tools = createBrowserToolService(controller.signal)
				const map = await call('earthly_get_map')
				expect(
					(await call('earthly_find_features', { mapToken: map.mapToken, predicate: { all: [] } }))
						.code,
				).toBe('tool_not_granted')
			}
		} finally {
			registry.set('find_features', original)
		}
	})
	test('returns full GeoJSON and refuses missing, invalid, or stale arguments before writes', async () => {
		const map = await call('earthly_get_map')
		const page = await call('earthly_read_features', { mapToken: map.mapToken, limit: 1 })
		expect((page.geojson as GeoJSON.FeatureCollection).features[0]?.geometry).toEqual(line.geometry)
		expect(page.nextOffset).toBeNull()
		expect((await call('earthly_extrude_line', { featureId: 'line', width: 100 })).code).toBe(
			'invalid_arguments',
		)
		expect((await call('earthly_read_features', { mapToken: map.mapToken, limit: 0 })).code).toBe(
			'invalid_arguments',
		)
		expect(
			(await call('earthly_extrude_line', { mapToken: 'wrong', featureId: 'line', width: 100 }))
				.code,
		).toBe('stale_map')
		expect(editor.getAllFeatures()).toHaveLength(1)
	})
	test('timestamp-only autosaves retain the token; selection invalidates it', async () => {
		const before = await call('earthly_get_map')
		useEditorStore.getState().saveGeoEditDraft('draft', {})
		expect((await call('earthly_get_map')).mapToken).toBe(before.mapToken)
		useEditorStore.getState().setSelectedFeatureIds(['line'])
		expect((await call('earthly_get_map')).mapToken).not.toBe(before.mapToken)
	})
	test('commits extrusion through shared execution and attaches an exact Undo', async () => {
		const map = await call('earthly_get_map')
		const result = await call('earthly_extrude_line', {
			mapToken: map.mapToken,
			featureId: 'line',
			shape: 'arrow',
			width: 500,
			units: 'meters',
		})
		expect(result.ok).not.toBe(false)
		expect(result.mapToken).not.toBe(map.mapToken)
		expect(useEditorStore.getState().geoEditDrafts.draft?.features).toHaveLength(2)
		const diff = getAllPendingDiffs()[0]
		expect(diff?.commit).toBeDefined()
		if (!diff) throw new Error('Expected a desktop agent edit preview')
		expect(undoPendingDiff(diff.id)).toBe('undone')
		expect(editor.getAllFeatures()).toHaveLength(1)
		expect(isExternalToolExecutionActive()).toBe(false)
	})
	test('preview holds writes; agent cancellation settles the gate and releases execution', async () => {
		useChatStore.setState({ safetyLevel: 1 })
		const map = await call('earthly_get_map')
		const review = nextReview()
		const abort = new AbortController()
		const pending = call(
			'earthly_extrude_line',
			{ mapToken: map.mapToken, featureId: 'line', width: 500 },
			abort.signal,
		)
		const diff = await review
		expect(editor.getAllFeatures()).toHaveLength(1)
		expect(isExternalToolExecutionActive()).toBe(true)
		useChatStore.getState().cancelStream()
		useChatStore.getState().reset()
		expect(getAllPendingDiffs().find((item) => item.id === diff.id)?.status).toBe('pending')
		expect((await call('earthly_get_map')).code).toBe('editor_busy')
		expect((await call('earthly_search_entities', { query: 'Belt and Road' })).code).toBe(
			'editor_busy',
		)
		abort.abort()
		expect((await pending).code).toBe('cancelled')
		expect(getAllPendingDiffs().find((item) => item.id === diff.id)?.status).toBe('cancelled')
		expect(editor.getAllFeatures()).toHaveLength(1)
		expect(isExternalToolExecutionActive()).toBe(false)
		expect((await call('earthly_get_map')).ok).toBe(true)
	})
	test('refuses a map changed while approval was pending without overwriting the user', async () => {
		useChatStore.setState({ safetyLevel: 1 })
		const map = await call('earthly_get_map')
		const review = nextReview()
		const pending = call('earthly_extrude_line', {
			mapToken: map.mapToken,
			featureId: 'line',
			width: 500,
		})
		const diff = await review
		useEditorStore.getState().setSelectedFeatureIds(['line'])
		resolvePendingDiff(diff.id, 'applied')
		expect((await pending).sideEffectsApplied).toBe(false)
		expect(editor.getAllFeatures()).toHaveLength(1)
		expect(useEditorStore.getState().selectedFeatureIds).toEqual(['line'])
		expect(getAllPendingDiffs()[0]?.status).toBe('failed')
	})
	test('revoking access before approval prevents persistence and streaming chat blocks calls', async () => {
		useChatStore.setState({ isStreaming: true })
		expect((await call('earthly_get_map')).code).toBe('editor_busy')
		expect((await call('earthly_search_entities', { query: 'Belt and Road' })).code).toBe(
			'editor_busy',
		)
		useChatStore.setState({ isStreaming: false, safetyLevel: 1 })
		const map = await call('earthly_get_map')
		const review = nextReview()
		const pending = call('earthly_extrude_line', {
			mapToken: map.mapToken,
			featureId: 'line',
			width: 500,
		})
		const diff = await review
		useWebMcpStore.setState({ enabled: false })
		resolvePendingDiff(diff.id, 'applied')
		expect((await pending).ok).toBe(false)
		expect(editor.getAllFeatures()).toHaveLength(1)
	})
	test('feature pages preserve image URLs and stop on count and byte budgets', () => {
		const media = {
			...line,
			properties: {
				callout: { media: [{ url: 'https://example.test/photo.png', type: 'image' }] },
			},
		}
		expect(featurePage([media, { ...line, id: 'second' }], { limit: 1 }).nextOffset).toBe(1)
		expect(featurePage([media], {}).geojson.features[0]?.properties).toEqual(media.properties)
		const large = { ...line, properties: { text: 'x'.repeat(300_000) } }
		expect(featurePage([large, large], {}).geojson.features).toHaveLength(1)
		expect(() => featurePage([{ ...line, properties: { text: 'x'.repeat(600_000) } }], {})).toThrow(
			'512 KiB',
		)
	})
	test('a cancelled chat still unwinding blocks browser calls until its lease is released', async () => {
		const release = retainChatToolExecution()
		try {
			expect((await call('earthly_get_map')).code).toBe('editor_busy')
			expect((await call('earthly_search_entities', { query: 'Belt and Road' })).code).toBe(
				'editor_busy',
			)
		} finally {
			release()
		}
		expect((await call('earthly_get_map')).ok).toBe(true)
	})
	test('an account change invalidates the session grant before any map data is read', async () => {
		let owner = 'first'
		tools = createBrowserToolService(controller.signal, () => owner)
		owner = 'second'
		expect((await call('earthly_get_map')).code).toBe('account_changed')
		expect(useWebMcpStore.getState().activities).toHaveLength(0)
	})
	test('live registry replacement cannot turn a granted local tool into a remote call', async () => {
		const map = await call('earthly_get_map')
		const original = registry.get('extrude_line')
		if (!original) throw new Error('Missing extrusion tool')
		let invoked = false
		try {
			registry.set('extrude_line', {
				...original,
				kind: 'remote-mcp',
				handler: () => {
					invoked = true
					return {}
				},
			})
			expect(
				(
					await call('earthly_extrude_line', {
						mapToken: map.mapToken,
						featureId: 'line',
						width: 100,
					})
				).code,
			).toBe('tool_changed')
			expect(invoked).toBe(false)
			expect(() => createBrowserToolService(controller.signal)).toThrow(
				'Expected a local editor tool',
			)
		} finally {
			registry.set('extrude_line', original)
		}
	})

	test('earthly_draw_circle stamps geodesic-circle earthly:markup while remaining backwards compatible', async () => {
		const map = await call('earthly_get_map')
		const result = await call('earthly_draw_circle', {
			mapToken: map.mapToken,
			center: [11, 40],
			radius: 2,
			units: 'kilometers',
			id: 'ring-circle',
			properties: { name: '2 km Zone', fillPattern: 'hatch' },
		})
		expect(result).toMatchObject({
			ok: true,
			featureId: 'ring-circle',
			cancelled: false,
		})
		const created = editor.getFeature('ring-circle')
		expect(created?.geometry.type).toBe('Polygon')
		expect(created?.properties?.name).toBe('2 km Zone')
		expect(created?.properties?.fillPattern).toBe('hatch')
		expect(created?.properties?.['earthly:markup']).toEqual({
			kind: 'geodesic-circle',
			center: [11, 40],
			radiusMeters: 2000,
		})
	})

	test('cartographic markup tools create RFC 7946 features, refresh mapToken, and support exact Undo', async () => {
		let mapToken = (await call('earthly_get_map')).mapToken as string

		const arrowRes = await call('earthly_draw_curved_arrow', {
			mapToken,
			start: [10, 40],
			end: [12, 41],
			bendRatio: 0.25,
			id: 'arrow-1',
			properties: { name: 'Advance', stroke: '#ef4444' },
		})
		expect(arrowRes).toMatchObject({ ok: true, featureId: 'arrow-1', cancelled: false })
		expect(arrowRes.mapToken).not.toBe(mapToken)
		mapToken = arrowRes.mapToken as string
		const arrow = editor.getFeature('arrow-1')
		expect(arrow?.geometry.type).toBe('LineString')
		expect(arrow?.properties?.arrowEnd).toBe(true)
		expect(arrow?.properties?.strokeColor).toBe('#ef4444')
		expect(arrow?.properties?.['earthly:markup']).toMatchObject({
			kind: 'curved-arrow',
			start: [10, 40],
			end: [12, 41],
		})

		const ringsRes = await call('earthly_draw_range_rings', {
			mapToken,
			center: [11, 40.5],
			radii: [5, 10, 20],
			units: 'kilometers',
			id: 'rings-1',
			properties: { name: 'Radar' },
		})
		expect(ringsRes).toMatchObject({ ok: true, featureId: 'rings-1', cancelled: false })
		mapToken = ringsRes.mapToken as string
		const rings = editor.getFeature('rings-1')
		expect(rings?.geometry.type).toBe('MultiLineString')
		expect(rings?.properties?.['earthly:markup']).toEqual({
			kind: 'range-rings',
			center: [11, 40.5],
			radiiMeters: [5000, 10000, 20000],
			unit: 'km',
		})

		const dimRes = await call('earthly_draw_dimension', {
			mapToken,
			start: [10, 40],
			end: [10.05, 40],
			offsetMeters: 300,
			units: 'm',
			id: 'dim-1',
		})
		expect(dimRes).toMatchObject({ ok: true, featureId: 'dim-1', cancelled: false })
		mapToken = dimRes.mapToken as string
		const dim = editor.getFeature('dim-1')
		if (!dim || dim.geometry.type !== 'LineString') throw new Error('Expected LineString dim-1')
		expect(dim.geometry.coordinates).toHaveLength(4)
		expect(dim.properties?.arrowStart).toBe(true)
		expect(dim.properties?.arrowEnd).toBe(true)
		expect(String(dim.properties?.label)).toMatch(/m$/)
		expect(dim.properties?.['earthly:markup']).toMatchObject({
			kind: 'dimension',
			start: [10, 40],
			end: [10.05, 40],
			offsetMeters: 300,
			unit: 'm',
		})

		const spotCircleRes = await call('earthly_draw_spotlight', {
			mapToken,
			center: [11, 40.5],
			radius: 2,
			units: 'kilometers',
			dimOpacity: 0.5,
			id: 'spot-1',
		})
		expect(spotCircleRes).toMatchObject({ ok: true, featureId: 'spot-1', cancelled: false })
		mapToken = spotCircleRes.mapToken as string
		const spotCircle = editor.getFeature('spot-1')
		if (!spotCircle || spotCircle.geometry.type !== 'Polygon')
			throw new Error('Expected Polygon spot-1')
		expect(spotCircle.geometry.coordinates).toHaveLength(2)
		expect(spotCircle.properties?.['earthly:markup']).toMatchObject({
			kind: 'spotlight',
			center: [11, 40.5],
			radiusMeters: 2000,
			dimOpacity: 0.5,
		})

		// Undo the spotlight cleanly
		const spotDiff = getAllPendingDiffs().at(-1)
		if (!spotDiff) throw new Error('Expected spotlight diff')
		expect(spotDiff.commit).toBeDefined()
		expect(undoPendingDiff(spotDiff.id)).toBe('undone')
		expect(editor.getFeature('spot-1')).toBeUndefined()
		expect(editor.getAllFeatures()).toHaveLength(4)
	})

	test('earthly_draw_spotlight cuts out around an existing Polygon featureId and validates errors', async () => {
		const map0 = await call('earthly_get_map')
		const circleRes = await call('earthly_draw_circle', {
			mapToken: map0.mapToken,
			center: [11, 40.5],
			radius: 1000,
			units: 'meters',
			id: 'target-zone',
		})
		const token = circleRes.mapToken as string

		const polySpot = await call('earthly_draw_spotlight', {
			mapToken: token,
			featureId: 'target-zone',
			dimOpacity: 0.6,
			id: 'poly-spot',
		})
		expect(polySpot).toMatchObject({ ok: true, featureId: 'poly-spot', cancelled: false })
		const created = editor.getFeature('poly-spot')
		if (!created || created.geometry.type !== 'Polygon')
			throw new Error('Expected Polygon poly-spot')
		expect(created.geometry.coordinates).toHaveLength(2)
		expect(created.properties?.fillOpacity).toBe(0.6)
		expect(created.properties?.['earthly:markup']).toMatchObject({
			kind: 'spotlight',
			dimOpacity: 0.6,
		})

		const nextToken = polySpot.mapToken as string
		// Non-polygon featureId rejected
		expect(
			await call('earthly_draw_spotlight', { mapToken: nextToken, featureId: 'line' }),
		).toMatchObject({ ok: false, code: 'invalid_arguments', sideEffectsApplied: false })
		// Missing featureId rejected
		expect(
			await call('earthly_draw_spotlight', { mapToken: nextToken, featureId: 'missing' }),
		).toMatchObject({ ok: false, code: 'feature_not_found', sideEffectsApplied: false })
		// Both featureId and center/radius rejected
		expect(
			await call('earthly_draw_spotlight', {
				mapToken: nextToken,
				featureId: 'target-zone',
				center: [11, 40.5],
				radius: 500,
			}),
		).toMatchObject({ ok: false, code: 'invalid_arguments', sideEffectsApplied: false })
		// Duplicate id rejected
		expect(
			await call('earthly_draw_curved_arrow', {
				mapToken: nextToken,
				start: [10, 40],
				end: [11, 41],
				id: 'line',
			}),
		).toMatchObject({ ok: false, code: 'invalid_arguments', sideEffectsApplied: false })
	})

	test('cartographic markup tools honor Level 1 review gate, cancel, abort, and stale-map protection', async () => {
		useChatStore.setState({ safetyLevel: 1 })
		const map = await call('earthly_get_map')

		// 1. Cancel during review leaves zero side effects
		for (const [name, args] of [
			['draw_curved_arrow', { start: [10, 40], end: [11, 41] }],
			['draw_range_rings', { center: [11, 40], radii: [500, 1000] }],
			['draw_dimension', { start: [10, 40], end: [11, 40] }],
			['draw_spotlight', { center: [11, 40], radius: 500 }],
		] as const) {
			const review = nextReview()
			const pending = call(`earthly_${name}`, { ...args, mapToken: map.mapToken })
			const diff = await review
			expect(editor.getAllFeatures()).toHaveLength(1)
			resolvePendingDiff(diff.id, 'cancelled')
			expect((await pending).cancelled).toBe(true)
			expect(editor.getAllFeatures()).toHaveLength(1)
		}

		// 2. Map selection change while approval is pending refuses commit
		const review2 = nextReview()
		const pending2 = call('earthly_draw_curved_arrow', {
			mapToken: map.mapToken,
			start: [10, 40],
			end: [11, 41],
		})
		const diff2 = await review2
		useEditorStore.getState().setSelectedFeatureIds(['line'])
		resolvePendingDiff(diff2.id, 'applied')
		expect(await pending2).toMatchObject({
			ok: false,
			code: 'stale_map',
			sideEffectsApplied: false,
		})
		expect(editor.getAllFeatures()).toHaveLength(1)
		expect(getAllPendingDiffs().find((entry) => entry.id === diff2.id)?.status).toBe('failed')
	})

	test('earthly_style_by_attribute advertises, validates, and applies Phase 1 symbology keys', async () => {
		const sharedBefore = JSON.stringify(registry.get('style_by_attribute')?.schema)
		const styleTool = tools.find((item) => item.name === 'earthly_style_by_attribute')
		expect(styleTool).toBeDefined()
		const bucketStyleSchema =
			styleTool?.inputSchema.properties?.buckets?.items?.properties?.style?.properties ?? {}
		for (const key of [
			'fillPattern',
			'labelPlacement',
			'labelSpacingPx',
			'lineSymbol',
			'markerShape',
			'iconRotation',
		]) {
			expect(bucketStyleSchema[key]).toBeDefined()
		}
		expect(bucketStyleSchema.fillPattern?.enum).toEqual(['solid', 'hatch', 'crosshatch', 'dots'])
		expect(bucketStyleSchema.labelPlacement?.enum).toEqual(['centroid', 'line'])
		expect(bucketStyleSchema.markerShape?.enum).toEqual(['circle', 'square', 'rect', 'none'])
		expect(bucketStyleSchema.lineSymbol?.properties?.side?.enum).toEqual([
			'center',
			'left',
			'right',
		])
		const lineIconAnyOf = bucketStyleSchema.lineSymbol?.properties?.icon?.anyOf as
			| Array<{ enum?: string[]; pattern?: string }>
			| undefined
		expect(lineIconAnyOf?.[0]?.enum).toContain('triangle')
		expect(lineIconAnyOf?.[0]?.enum).toContain('lucide:anchor')
		expect(lineIconAnyOf?.some((branch) => branch.pattern?.startsWith('^emoji:'))).toBe(true)
		expect(lineIconAnyOf?.some((branch) => branch.pattern?.startsWith('^blossom:'))).toBe(true)

		const displayIconAnyOf = bucketStyleSchema.displayIcon?.anyOf as
			| Array<{ enum?: string[]; pattern?: string }>
			| undefined
		expect(displayIconAnyOf?.[0]?.enum).toContain('lucide:anchor')
		expect(displayIconAnyOf?.some((branch) => branch.pattern?.startsWith('^emoji:'))).toBe(true)
		expect(displayIconAnyOf?.some((branch) => branch.pattern?.startsWith('^blossom:'))).toBe(true)

		// Shared registry schema untouched
		expect(JSON.stringify(registry.get('style_by_attribute')?.schema)).toBe(sharedBefore)

		const map = await call('earthly_get_map')
		// Apply Phase 1 line symbology
		const styled = await call('earthly_style_by_attribute', {
			mapToken: map.mapToken,
			buckets: [
				{
					predicate: { all: [{ field: '$id', op: 'eq', value: 'line' }] },
					style: {
						strokeColor: '#2563eb',
						label: 'Cold Front',
						labelPlacement: 'line',
						labelSpacingPx: 200,
						lineSymbol: {
							icon: 'triangle',
							side: 'right',
							spacingPx: 42,
							alternateIcon: 'semicircle',
							size: 1.1,
						},
					},
				},
			],
		})
		expect(styled.ok).not.toBe(false)
		expect(styled.restyled).toBe(1)
		expect(styled.mapToken).not.toBe(map.mapToken)
		const updatedLine = editor.getFeature('line')
		expect(updatedLine?.properties?.labelPlacement).toBe('line')
		expect(updatedLine?.properties?.labelSpacingPx).toBe(200)
		expect(updatedLine?.properties?.lineSymbol).toEqual({
			icon: 'triangle',
			side: 'right',
			spacingPx: 42,
			alternateIcon: 'semicircle',
			size: 1.1,
		})

		// Invalid values rejected with helpful self-correcting error messages
		const token = styled.mapToken as string
		const badFill = await call('earthly_style_by_attribute', {
			mapToken: token,
			buckets: [{ predicate: { all: [] }, style: { fillPattern: 'stripes' } }],
		})
		expect(badFill).toMatchObject({
			ok: false,
			code: 'invalid_arguments',
			sideEffectsApplied: false,
		})
		expect(String(badFill.message)).toContain('hatch')

		const badSymbol = await call('earthly_style_by_attribute', {
			mapToken: token,
			buckets: [
				{ predicate: { all: [] }, style: { lineSymbol: { icon: 'https://evil.test/x.svg' } } },
			],
		})
		expect(badSymbol).toMatchObject({
			ok: false,
			code: 'invalid_arguments',
			sideEffectsApplied: false,
		})
		expect(String(badSymbol.message)).toContain('triangle')

		const badSpacing = await call('earthly_style_by_attribute', {
			mapToken: token,
			buckets: [{ predicate: { all: [] }, style: { labelSpacingPx: 0 } }],
		})
		expect(badSpacing).toMatchObject({
			ok: false,
			code: 'invalid_arguments',
			sideEffectsApplied: false,
		})

		const badShape = await call('earthly_style_by_attribute', {
			mapToken: token,
			buckets: [{ predicate: { all: [] }, style: { markerShape: 'star' } }],
		})
		expect(badShape).toMatchObject({
			ok: false,
			code: 'invalid_arguments',
			sideEffectsApplied: false,
		})
		expect(String(badShape.message)).toContain('square')

		// Phase 2 custom icons accepted on displayIcon and lineSymbol
		const blossomHash = 'ab12cd34'.repeat(8)
		const customStyled = await call('earthly_style_by_attribute', {
			mapToken: token,
			buckets: [
				{
					predicate: { all: [{ field: '$id', op: 'eq', value: 'line' }] },
					style: {
						displayIcon: 'emoji:weather_radar',
						lineSymbol: {
							icon: 'emoji:cold_tooth',
							alternateIcon: `blossom:${blossomHash}`,
							side: 'right',
							spacingPx: 28,
						},
					},
				},
			],
		})
		expect(customStyled.ok).not.toBe(false)
		expect(customStyled.restyled).toBe(1)
		expect(editor.getFeature('line')?.properties?.displayIcon).toBe('emoji:weather_radar')
		expect(editor.getFeature('line')?.properties?.lineSymbol).toEqual({
			icon: 'emoji:cold_tooth',
			alternateIcon: `blossom:${blossomHash}`,
			side: 'right',
			spacingPx: 28,
		})

		// Phase 2 invalid custom displayIcon / lineSymbol values rejected before writes
		const token2 = customStyled.mapToken as string
		for (const badStyle of [
			{ displayIcon: 'https://evil.test/icon.svg' },
			{ displayIcon: 'emoji:Bad_Caps' },
			{ displayIcon: 'blossom:deadbeef' },
			{ lineSymbol: { icon: 'emoji:-bad' } },
			{ lineSymbol: { icon: 'triangle', alternateIcon: 'blossom:short' } },
		]) {
			const res = await call('earthly_style_by_attribute', {
				mapToken: token2,
				buckets: [{ predicate: { all: [] }, style: badStyle }],
			})
			expect(res).toMatchObject({
				ok: false,
				code: 'invalid_arguments',
				sideEffectsApplied: false,
			})
		}
	})

	test('earthly_list_symbol_packs returns built-in starter packs and open map custom symbols', async () => {
		const map = await call('earthly_get_map')
		const initial = await call('earthly_list_symbol_packs', { mapToken: map.mapToken })
		expect(initial).toMatchObject({
			ok: true,
			symbolCount: 0,
			customSymbols: [],
			mapToken: map.mapToken,
		})
		const packs = initial.packs as Array<{
			id: string
			name: string
			presets: Array<{ id: string; style: Record<string, unknown> }>
		}>
		expect(packs.map((pack) => pack.id)).toEqual([
			'meteorology',
			'military-history',
			'editorial-story',
		])
		const coldFront = packs
			.find((pack) => pack.id === 'meteorology')
			?.presets.find((preset) => preset.id === 'cold-front')
		expect(coldFront?.style).toEqual({
			strokeColor: '#2563eb',
			lineSymbol: { icon: 'triangle', side: 'right', spacingPx: 28 },
		})

		// Stale mapToken rejected when explicitly provided
		expect((await call('earthly_list_symbol_packs', { mapToken: 'stale' })).code).toBe('stale_map')

		// Still works read-only without a mapToken even when no editable Map is open
		useEditorStore.setState({ editor: null })
		const headless = await call('earthly_list_symbol_packs', {})
		expect(headless).toMatchObject({
			ok: true,
			customSymbols: [],
			symbolCount: 0,
			mapToken: null,
		})
		expect((headless.packs as unknown[]).length).toBe(3)
	})

	test('earthly_register_custom_symbol validates, merges into earthly:symbols for NIP-30 publishing, honors review, and supports Undo', async () => {
		const map0 = await call('earthly_get_map')
		const validHash = '0123456789abcdef'.repeat(4)

		// Validation rejections before any mutation
		for (const badArgs of [
			{ shortcode: 'Bad_Caps', url: 'https://cdn.example.com/icon.svg' },
			{ shortcode: '-leading', url: 'https://cdn.example.com/icon.svg' },
			{ shortcode: 'a'.repeat(49), url: 'https://cdn.example.com/icon.svg' },
			{ shortcode: 'radar', url: 'http://cdn.example.com/icon.svg' },
			{ shortcode: 'radar', url: 'javascript:alert(1)' },
			{ shortcode: 'radar', url: 'data:image/svg+xml,<svg/>' },
			{ shortcode: 'radar', url: 'https://user:pass@cdn.example.com/icon.svg' },
			{ shortcode: 'radar', url: 'https://cdn.example.com/has space.svg' },
			{ shortcode: 'radar', url: 'https://cdn.example.com/icon.svg', sha256: 'not-a-hash' },
			{ shortcode: 'radar', url: 'https://cdn.example.com/icon.svg', alt: '   ' },
		]) {
			const res = await call('earthly_register_custom_symbol', {
				mapToken: map0.mapToken,
				...badArgs,
			})
			expect(res).toMatchObject({
				ok: false,
				code: 'invalid_arguments',
				sideEffectsApplied: false,
			})
		}
		expect(
			(
				await call('earthly_register_custom_symbol', {
					mapToken: 'stale',
					shortcode: 'radar',
					url: 'https://cdn.example.com/radar.svg',
				})
			).code,
		).toBe('stale_map')
		expect(
			useEditorStore.getState().geoEditDrafts.draft?.collectionMeta.customProperties[
				EARTHLY_SYMBOLS_PROPERTY
			],
		).toBeUndefined()

		// Level 1 review gate: cancel leaves zero side effects
		useChatStore.setState({ safetyLevel: 1 })
		const review = nextReview()
		const pendingCancel = call('earthly_register_custom_symbol', {
			mapToken: map0.mapToken,
			shortcode: 'radar',
			url: 'https://cdn.example.com/radar.svg',
		})
		const cancelDiff = await review
		expect(
			cancelDiff.metadataChanges?.some(
				(change) => change.field === `Property: ${EARTHLY_SYMBOLS_PROPERTY}`,
			),
		).toBe(true)
		resolvePendingDiff(cancelDiff.id, 'cancelled')
		expect(await pendingCancel).toMatchObject({
			ok: true,
			iconId: 'emoji:radar',
			symbolCount: 0,
			cancelled: true,
		})
		expect(
			useEditorStore.getState().geoEditDrafts.draft?.collectionMeta.customProperties[
				EARTHLY_SYMBOLS_PROPERTY
			],
		).toBeUndefined()

		// Level 1 review gate: map change while pending refuses commit
		const reviewStale = nextReview()
		const pendingStale = call('earthly_register_custom_symbol', {
			mapToken: map0.mapToken,
			shortcode: 'radar',
			url: 'https://cdn.example.com/radar.svg',
		})
		const staleDiff = await reviewStale
		useEditorStore.getState().setSelectedFeatureIds(['line'])
		resolvePendingDiff(staleDiff.id, 'applied')
		expect(await pendingStale).toMatchObject({
			ok: false,
			code: 'stale_map',
			sideEffectsApplied: false,
		})
		expect(
			useEditorStore.getState().geoEditDrafts.draft?.collectionMeta.customProperties[
				EARTHLY_SYMBOLS_PROPERTY
			],
		).toBeUndefined()
		expect(getAllPendingDiffs().find((entry) => entry.id === staleDiff.id)?.status).toBe('failed')

		// Level 3: register two symbols, verify listing, kind-37515 NIP-30 tag emission, and exact Undo
		useChatStore.setState({ safetyLevel: 3 })
		const map1 = await call('earthly_get_map')
		const first = await call('earthly_register_custom_symbol', {
			mapToken: map1.mapToken,
			shortcode: 'weather_radar',
			url: 'https://blossom.earthly.city/radar.svg',
			sha256: validHash,
			sdf: true,
			alt: 'Weather Radar Station',
		})
		expect(first).toMatchObject({
			ok: true,
			iconId: 'emoji:weather_radar',
			symbolCount: 1,
			cancelled: false,
		})
		expect(first.mapToken).not.toBe(map1.mapToken)

		const second = await call('earthly_register_custom_symbol', {
			mapToken: first.mapToken,
			shortcode: 'bunker-1',
			url: 'https://cdn.example.com/bunker.png',
			alt: 'Bunker',
		})
		expect(second).toMatchObject({
			ok: true,
			iconId: 'emoji:bunker-1',
			symbolCount: 2,
			cancelled: false,
		})
		expect(second.mapToken).not.toBe(first.mapToken)

		// earthly_list_symbol_packs reflects both map-local custom symbols
		const listed = await call('earthly_list_symbol_packs', { mapToken: second.mapToken })
		expect(listed).toMatchObject({
			ok: true,
			symbolCount: 2,
			mapToken: second.mapToken,
		})
		expect(listed.customSymbols).toEqual([
			{
				shortcode: 'weather_radar',
				url: 'https://blossom.earthly.city/radar.svg',
				sha256: validHash,
				sdf: true,
				alt: 'Weather Radar Station',
				source: 'blossom',
				iconId: 'emoji:weather_radar',
			},
			{
				shortcode: 'bunker-1',
				url: 'https://cdn.example.com/bunker.png',
				alt: 'Bunker',
				source: 'event',
				iconId: 'emoji:bunker-1',
			},
		])

		// Publishing draft via GeoDatasetFactory automatically emits NIP-30 emoji tags on kind 37515
		const draft = useEditorStore.getState().geoEditDrafts.draft
		if (!draft) throw new Error('Expected open draft')
		const fc = buildFeatureCollection(draft)
		const template = await GeoDatasetFactory.create(fc)
		expect(template.tags).toEqual(
			expect.arrayContaining([
				['emoji', 'weather_radar', 'https://blossom.earthly.city/radar.svg'],
				['emoji', 'bunker-1', 'https://cdn.example.com/bunker.png'],
			]),
		)

		// Exact target-bound Undo removes second symbol, then first symbol
		const appliedDiffs = getAllPendingDiffs().filter((entry) => entry.status === 'applied')
		expect(appliedDiffs).toHaveLength(2)
		const [firstDiff, secondDiff] = appliedDiffs
		if (!firstDiff || !secondDiff) throw new Error('Expected two applied symbol diffs')
		expect(undoPendingDiff(secondDiff.id)).toBe('undone')
		expect(
			parseDatasetCustomSymbols(
				useEditorStore.getState().geoEditDrafts.draft?.collectionMeta.customProperties,
			),
		).toHaveLength(1)
		expect(undoPendingDiff(firstDiff.id)).toBe('undone')
		expect(
			parseDatasetCustomSymbols(
				useEditorStore.getState().geoEditDrafts.draft?.collectionMeta.customProperties,
			),
		).toEqual([])
	})

	test('exposes Time Map tools and taxonomy editing via WebMCP with strict validation and confirm gate', async () => {
		const backing = new Map<string, string>()
		const priorWindow = (globalThis as unknown as { window?: Record<string, unknown> }).window
		Object.assign(globalThis, {
			window: {
				...(priorWindow ?? {}),
				addEventListener: priorWindow?.addEventListener ?? (() => {}),
				removeEventListener: priorWindow?.removeEventListener ?? (() => {}),
				localStorage: {
					getItem: (key: string) => backing.get(key) ?? null,
					setItem: (key: string, value: string) => backing.set(key, value),
					removeItem: (key: string) => backing.delete(key),
				},
			},
		})
		try {
			// 1. Set Map taxonomy via earthly_set_dataset_metadata & inspect via earthly_get_map
			const map = await call('earthly_get_map')
			const tagged = await call('earthly_set_dataset_metadata', {
				mapToken: map.mapToken,
				name: 'Cuba Power Grid',
				topics: ['energy', 'infrastructure'],
				regions: ['CU'],
				hashtags: ['#Power Grid', 'cuba'],
			})
			expect(tagged).toMatchObject({
				ok: true,
				taxonomy: {
					topics: ['energy', 'infrastructure'],
					regions: ['CU'],
					hashtags: ['power-grid', 'cuba'],
				},
			})
			const updatedMap = await call('earthly_get_map')
			expect((updatedMap.metadata as { taxonomy: unknown }).taxonomy).toEqual({
				topics: ['energy', 'infrastructure'],
				regions: ['CU'],
				hashtags: ['power-grid', 'cuba'],
			})

			// Reject invalid topic via Ajv schema
			expect(
				await call('earthly_set_dataset_metadata', {
					mapToken: updatedMap.mapToken,
					topics: ['not-a-canonical-topic'],
				}),
			).toMatchObject({ ok: false, code: 'invalid_arguments' })

			// 2. Author Time Map draft, upsert step, enforce confirm:true on earthly_publish_time_map
			const snapCoord = `${GEO_EVENT_KIND}:${'a'.repeat(64)}:snap-1`
			const created = await call('earthly_write_time_map_draft', {
				title: 'Cuba Live',
				topics: ['geopolitics'],
				regions: ['CU'],
				hashtags: ['cuba'],
			})
			expect(created.ok).toBe(true)
			const draftKey = String(created.draftKey)

			const upserted = await call('earthly_upsert_time_map_step', {
				draftKey,
				id: 'day-1',
				at: '2026-12-27',
				layers: [{ id: 's1', source: snapCoord }],
				content: 'Update 1.',
			})
			expect(upserted).toMatchObject({ ok: true, action: 'added', stepCount: 1 })

			// dryRun previews without confirm
			expect(
				await call('earthly_publish_time_map', { draftKey, dryRun: true }),
			).toMatchObject({ ok: true, dryRun: true, sideEffectsApplied: false })

			// Without confirm=true and without dryRun, refuses to publish
			expect(await call('earthly_publish_time_map', { draftKey })).toMatchObject({
				ok: false,
				code: 'confirmation_required',
			})

			// Remove step works cleanly
			expect(
				await call('earthly_remove_time_map_step', { draftKey, stepId: 'day-1' }),
			).toMatchObject({ ok: true, removedStepId: 'day-1', stepCount: 0 })
		} finally {
			if (priorWindow === undefined) delete (globalThis as { window?: unknown }).window
			else Object.assign(globalThis, { window: priorWindow })
		}
	})
})
