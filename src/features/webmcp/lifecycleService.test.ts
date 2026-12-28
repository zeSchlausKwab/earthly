import { afterAll, afterEach, beforeAll, beforeEach, expect, test, spyOn } from 'bun:test'
import Ajv from 'ajv'
import { finalizeEvent, getPublicKey, type NostrEvent } from 'nostr-tools'
import { eventStore, pool } from '@/lib/nostr'
import { of } from 'rxjs'
import {
	GEO_EVENT_KIND,
	ARTICLE_KIND,
	MAP_CONTEXT_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { setHashtags, setRegions, setTopics } from '@/lib/nostr/tags'
import { TimeMapFactory } from '@/lib/nostr/time-map'
import { readDraftTaxonomy, readMapMetaTaxonomy } from '@/features/chat/tools/taxonomy'
import { registerDocumentDraftForm } from '@/features/chat/tools/documentDraftForms'
import { getCurrentPubkey, setCurrentPubkey } from '@/lib/wallet/currentUser'
import { registry, type ToolEntry } from '@/features/chat/tools/registry'
import { useEditorStore } from '@/features/geo-editor/store'
import { createHeadlessEditor } from '@/features/geo-editor/core/test-harness'
import {
	registerChatMapPreparer,
	registerChatWorkspaceOpener,
} from '@/features/geo-editor/authoringTaskBridge'
import {
	resetStoryEditorOpenRequests,
	getStoryEditorTarget,
} from '@/features/geo-editor/storyEditorBridge'
import {
	resetAtlasEditorOpenRequests,
	getAtlasEditorTarget,
} from '@/features/groups/atlasEditorBridge'
import { readStoryDraft, writeStoryDraft } from '@/lib/nostr/story/draft'
import { readGroupEditorDraft, writeGroupEditorDraft } from '@/features/groups/editorDraft'
import { useWebMcpStore } from './state'
import { BrowserToolError } from './mapContext'
import { createLifecycleTools, type BrowserPublicDocumentSource } from './lifecycleService'
import type { BrowserTool } from './platform'

// Deterministic development fixtures; never a user account or relay.
const secret = new Uint8Array(32).fill(37)
const owner = getPublicKey(secret)
const originalEditor = useEditorStore.getState()
const originalBridge = useWebMcpStore.getState()
const originalOwner = getCurrentPubkey()
const storage = new Map<string, string>()
const changedEntries = new Map<string, ToolEntry>()
let priorWindow: unknown
let controller: AbortController
let account: string | null
let tools: BrowserTool[]
let cleanupOpener: () => void
let cleanupPreparer: () => void
let opened: string[]
let mountedEditor: ReturnType<typeof createHeadlessEditor>
const ajv = new Ajv({ strict: false })

function createTools(
	bindMap?: () => unknown,
	onPublicSource?: (source: BrowserPublicDocumentSource) => void,
) {
	return createLifecycleTools({
		owner,
		getOwner: () => account,
		sessionSignal: controller.signal,
		bindMap,
		onPublicSource,
		tool(name, description, inputSchema, readOnly, handler) {
			const validate = ajv.compile(inputSchema)
			return {
				name,
				description,
				inputSchema,
				annotations: {
					readOnlyHint: readOnly,
					untrustedContentHint: true,
					consequentialHint: !readOnly,
				},
				async execute(input, context) {
					try {
						if (!validate(input)) throw new BrowserToolError('invalid_input', 'Invalid input')
						return await handler(
							input as Record<string, unknown>,
							context?.signal ?? controller.signal,
							crypto.randomUUID(),
						)
					} catch (error) {
						return {
							ok: false,
							code:
								error instanceof BrowserToolError
									? error.code
									: error instanceof Error
										? error.name
										: 'error',
							message: String(error),
						}
					}
				},
			}
		},
	})
}
function call(name: string, args: Record<string, unknown> = {}) {
	return tools.find((tool) => tool.name === `earthly_${name}`)!.execute(args) as Promise<any>
}
function fixture(kind: number, content: Record<string, unknown>, tags: string[][] = []) {
	const identifier = crypto.randomUUID()
	const event = finalizeEvent(
		{
			kind,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', identifier], ...tags],
			content: JSON.stringify({ modelVersion: MODEL_VERSION, ...content }),
		},
		secret,
	)
	eventStore.add(event)
	return { event, reference: `${kind}:${owner}:${identifier}`, identifier }
}
function replace(source: NostrEvent) {
	const next = finalizeEvent(
		{
			kind: source.kind,
			created_at: source.created_at + 1,
			tags: source.tags,
			content: source.content,
		},
		secret,
	)
	eventStore.add(next)
	return next
}
function mapFixture(tags: string[][] = []) {
	return fixture(
		GEO_EVENT_KIND,
		{
			type: 'FeatureCollection',
			name: 'Published Map',
			features: [
				{
					type: 'Feature',
					id: 'one',
					geometry: { type: 'Point', coordinates: [16, 48] },
					properties: { name: 'A point' },
				},
			],
		},
		tags,
	)
}
function stubEntry(name: string, handler: ToolEntry['handler']) {
	const prior = registry.get(name)!
	if (!changedEntries.has(name)) changedEntries.set(name, prior)
	registry.set(name, { ...prior, handler })
}
beforeAll(() => {
	priorWindow = globalThis.window
	Object.assign(globalThis, {
		window: {
			addEventListener: () => {},
			removeEventListener: () => {},
			setTimeout,
			clearTimeout,
			localStorage: {
				getItem: (key: string) => storage.get(key) ?? null,
				setItem: (key: string, value: string) => storage.set(key, value),
				removeItem: (key: string) => storage.delete(key),
			},
		},
	})
})
afterAll(() => {
	if (priorWindow === undefined) delete (globalThis as Record<string, unknown>).window
	else Object.assign(globalThis, { window: priorWindow })
})
beforeEach(() => {
	storage.clear()
	account = owner
	setCurrentPubkey(owner)
	controller = new AbortController()
	opened = []
	useWebMcpStore.setState({ enabled: true })
	mountedEditor = createHeadlessEditor()
	useEditorStore.setState({
		workspaces: {},
		geoEditDrafts: {},
		editor: mountedEditor,
		mode: 'static',
		features: [],
		canFinishDrawing: false,
		geometryOperation: null,
		activeWorkspaceId: null,
		activeGeoEditDraftId: null,
		pendingHydratedDraftId: null,
	})
	cleanupOpener = registerChatWorkspaceOpener(async (id) => {
		opened.push(id)
	})
	cleanupPreparer = registerChatMapPreparer(async () => {
		throw new Error('Unexpected reseeding')
	})
	tools = createTools()
})
afterEach(() => {
	controller.abort()
	mountedEditor.destroy()
	cleanupOpener()
	cleanupPreparer()
	resetStoryEditorOpenRequests()
	resetAtlasEditorOpenRequests()
	for (const [name, entry] of changedEntries) registry.set(name, entry)
	changedEntries.clear()
	setCurrentPubkey(originalOwner)
	useEditorStore.setState(originalEditor, true)
	useWebMcpStore.setState(originalBridge, true)
})

test('creates distinct recoverable empty Maps and uses the host binding', async () => {
	const source = mapFixture()
	useEditorStore.setState({
		features: [
			{
				type: 'Feature',
				id: 'secret-visible',
				geometry: { type: 'Point', coordinates: [0, 0] },
				properties: {},
			},
		],
		activeDatasetContextRefs: [source.reference],
		blobReferences: [
			{
				id: 'visible-blob',
				scope: 'collection',
				url: 'https://example.invalid/visible',
				status: 'ready',
			},
		],
	})
	let bindings = 0
	tools = createTools(() => ({ mapToken: `fresh-${++bindings}` }))
	const first = await call('create_map_draft', { title: 'New Map', audience: 'public' })
	const second = await call('create_map_draft', { title: 'New Map', audience: 'public' })
	expect(first).toMatchObject({ ok: true, kind: 'map', map: { mapToken: 'fresh-1' } })
	expect(second.workspaceId).not.toBe(first.workspaceId)
	expect(opened).toEqual([first.workspaceId, second.workspaceId])
	const draft = useEditorStore.getState().geoEditDrafts[first.draftId]!
	expect(draft.features).toEqual([])
	expect(draft.contextRefs).toEqual([])
	expect(draft.blobReferences).toEqual([])
	expect(draft.publishChannel).toEqual({ kind: 'public' })
	expect(first.source.reference).toBe(`earthly-draft:${first.workspaceId}`)
})

test('opens only retained current-account public drafts and refuses transient drawing', async () => {
	const created = await call('create_map_draft', { title: 'Retained', audience: 'public' })
	expect((await call('open_map_draft', { workspaceId: created.workspaceId })).ok).toBe(true)
	useEditorStore.setState({ mode: 'draw_linestring' })
	expect(await call('open_map_draft', { workspaceId: created.workspaceId })).toMatchObject({
		ok: false,
		code: 'drawing_in_progress',
	})
	useEditorStore.setState({ mode: 'static' })
	useEditorStore
		.getState()
		.saveGeoEditDraft(created.draftId, { publishChannel: { kind: 'private-group', id: 'private' } })
	expect(await call('open_map_draft', { workspaceId: created.workspaceId })).toMatchObject({
		ok: false,
		code: 'draft_unavailable',
	})
	expect(await call('open_map_draft', { workspaceId: 'missing' })).toMatchObject({
		ok: false,
		code: 'draft_unavailable',
	})
	setCurrentPubkey('a'.repeat(64))
	expect(
		await call('create_map_draft', { title: 'Wrong account', audience: 'public' }),
	).toMatchObject({ ok: false, code: 'access_disabled' })
})

test('Reader Map entry calls require the mounted editor and leave retained drafts unchanged', async () => {
	const created = await call('create_map_draft', { title: 'Retained Map', audience: 'public' })
	const published = mapFixture()
	const read = await call('read_entity', { reference: published.reference })
	expect(read).toMatchObject({ ok: true, revisionId: published.event.id })
	useEditorStore.setState({ editor: null })
	const before = structuredClone({
		workspaces: useEditorStore.getState().workspaces,
		drafts: useEditorStore.getState().geoEditDrafts,
	})
	const beforeOpened = [...opened]
	for (const [name, args] of [
		['create_map_draft', { title: 'Reader Map', audience: 'public' }],
		['open_map_draft', { workspaceId: created.workspaceId }],
		[
			'edit_entity',
			{ reference: published.reference, revisionId: read.revisionId, intent: 'edit' },
		],
		[
			'edit_entity',
			{ reference: published.reference, revisionId: read.revisionId, intent: 'fork' },
		],
	] as const) {
		expect(await call(name, args)).toMatchObject({ ok: false, code: 'map_required' })
	}
	expect(useEditorStore.getState().workspaces).toEqual(before.workspaces)
	expect(useEditorStore.getState().geoEditDrafts).toEqual(before.drafts)
	expect(opened).toEqual(beforeOpened)
})

test('public search is headless, bounded and never changes its shared schema', async () => {
	useEditorStore.setState({ editor: null })
	const originalSchema = JSON.stringify(registry.get('search_entities')!.schema)
	let received: Record<string, unknown> | undefined
	stubEntry('search_entities', (args) => {
		received = args
		return { ok: true, results: [] }
	})
	tools = createTools()
	expect((await call('search_entities', { query: 'Vienna' })).ok).toBe(true)
	expect(received).toMatchObject({ entityTypes: ['dataset', 'story', 'group', 'time-map'], limit: 20 })
	expect(JSON.stringify(registry.get('search_entities')!.schema)).toBe(originalSchema)
	expect(await call('query_entities_in_area', {})).toMatchObject({
		ok: false,
		code: 'invalid_input',
	})
	expect(await call('search_entities', { query: 'Vienna', limit: 51 })).toMatchObject({
		ok: false,
		code: 'invalid_input',
	})
	expect(await call('search_entities', { query: 'Vienna', entityTypes: ['beacon'] })).toMatchObject(
		{ ok: false, code: 'invalid_input' },
	)
})

test('headless published read grants an exact revision; local/private/unknown references are rejected', async () => {
	const source = mapFixture()
	const result = await call('read_entity', { reference: source.reference })
	expect(result).toMatchObject({
		ok: true,
		revisionId: source.event.id,
		sourceRevisionId: source.event.id,
		source: { reference: source.reference },
	})
	expect(result.source.citeReference).toStartWith('nostr:naddr1')
	expect(await call('read_entity', { reference: 'earthly-draft:local' })).toMatchObject({
		ok: false,
		code: 'invalid_reference',
	})
	expect(await call('read_entity', { reference: `30023:${owner}:unknown` })).toMatchObject({
		ok: false,
		code: 'unsupported_reference',
	})
	const scoped = mapFixture([['h', 'nearby']])
	expect(await call('read_entity', { reference: scoped.reference })).toMatchObject({
		ok: false,
		code: 'public_source_required',
	})
})

test('edit/fork requires a read in this session and rejects a superseded source', async () => {
	const source = mapFixture()
	const args = { reference: source.reference, revisionId: source.event.id, intent: 'edit' }
	expect(await call('edit_entity', args)).toMatchObject({ ok: false, code: 'source_read_required' })
	await call('read_entity', { reference: source.reference })
	replace(source.event)
	expect(await call('edit_entity', args)).toMatchObject({ ok: false, code: 'source_changed' })
	expect(useEditorStore.getState().workspaces).toEqual({})
})

test('a refresh reads the newest public source once and forwards a cached shared read', async () => {
	const source = mapFixture()
	const latest = finalizeEvent(
		{
			kind: source.event.kind,
			created_at: source.event.created_at + 1,
			tags: source.event.tags,
			content: JSON.stringify({ ...JSON.parse(source.event.content), name: 'Updated source' }),
		},
		secret,
	)
	const request = spyOn(pool, 'request').mockImplementation(() => of(latest))
	const shared = registry.get('read_entity')?.handler
	if (!shared) throw new Error('Shared read_entity handler is unavailable')
	let forwarded: Record<string, unknown> | undefined
	stubEntry('read_entity', (args, context) => {
		forwarded = args
		return shared(args, context)
	})
	const grants: BrowserPublicDocumentSource[] = []
	tools = createTools(undefined, (grant) => grants.push(grant))
	try {
		expect(await call('read_entity', { reference: source.reference, refresh: true })).toMatchObject(
			{
				ok: true,
				name: 'Updated source',
				revisionId: latest.id,
				sourceRevisionId: latest.id,
			},
		)
		expect(request).toHaveBeenCalledTimes(1)
		expect(forwarded).toMatchObject({ reference: source.reference, refresh: false })
		expect(grants).toMatchObject([{ revisionId: latest.id, wholeSource: true }])
	} finally {
		request.mockRestore()
	}
})

test('a refreshed private source cannot reach shared public reading or grant permissions', async () => {
	const source = mapFixture()
	const privateRevision = finalizeEvent(
		{
			kind: source.event.kind,
			created_at: source.event.created_at + 1,
			tags: [...source.event.tags, ['h', 'private-group']],
			content: source.event.content,
		},
		secret,
	)
	const request = spyOn(pool, 'request').mockImplementation(() => of(privateRevision))
	let sharedReads = 0
	stubEntry('read_entity', () => {
		sharedReads++
		return { ok: true }
	})
	const grants: BrowserPublicDocumentSource[] = []
	tools = createTools(undefined, (grant) => grants.push(grant))
	try {
		expect(await call('read_entity', { reference: source.reference, refresh: true })).toMatchObject(
			{ ok: false, code: 'public_source_required' },
		)
		expect(request).toHaveBeenCalledTimes(1)
		expect(sharedReads).toBe(0)
		expect(grants).toHaveLength(0)
	} finally {
		request.mockRestore()
	}
})

test('an empty native refresh returns not_found without querying the missing source twice', async () => {
	const source = mapFixture()
	eventStore.remove(source.event.id)
	const request = spyOn(pool, 'request').mockImplementation(() => of())
	try {
		expect(await call('read_entity', { reference: source.reference, refresh: true })).toMatchObject(
			{
				ok: false,
				error: 'not_found',
			},
		)
		expect(request).toHaveBeenCalledTimes(1)
	} finally {
		request.mockRestore()
	}
})

test('a refresh preserves the exact revision guard on native inventory pages', async () => {
	const source = mapFixture()
	const latest = finalizeEvent(
		{
			kind: source.event.kind,
			created_at: source.event.created_at + 1,
			tags: source.event.tags,
			content: source.event.content,
		},
		secret,
	)
	const request = spyOn(pool, 'request').mockImplementation(() => of(latest))
	try {
		expect(
			await call('read_entity', {
				reference: source.reference,
				refresh: true,
				revisionId: source.event.id,
				offset: 150,
			}),
		).toMatchObject({ ok: false, error: 'stale_revision' })
		expect(request).toHaveBeenCalledTimes(1)
	} finally {
		request.mockRestore()
	}
})

test('public read callback grants a whole Map or exactly the requested feature', async () => {
	const grants: BrowserPublicDocumentSource[] = []
	tools = createTools(undefined, (source) => grants.push(source))
	const featureId = 'north/A.B!'
	const map = fixture(GEO_EVENT_KIND, {
		type: 'FeatureCollection',
		name: 'Public inventory',
		features: [
			{
				type: 'Feature',
				id: featureId,
				geometry: { type: 'Point', coordinates: [16, 48] },
				properties: {},
			},
			{
				type: 'Feature',
				id: 'south',
				geometry: { type: 'Point', coordinates: [17, 47] },
				properties: {},
			},
		],
	})
	const full = await call('read_entity', { reference: map.reference })
	expect(grants).toEqual([
		{
			kind: 'map',
			reference: map.reference,
			title: 'Public inventory',
			revisionId: map.event.id,
			wholeSource: true,
			featureIds: [featureId, 'south'],
			citeReference: full.source.citeReference,
		},
	])
	grants.length = 0
	const selectedReference = `${full.source.citeReference}#${encodeURIComponent(featureId)}`
	expect((await call('read_entity', { reference: selectedReference })).ok).toBe(true)
	expect(grants).toEqual([
		{
			kind: 'map',
			reference: map.reference,
			title: map.identifier,
			revisionId: map.event.id,
			wholeSource: false,
			featureIds: [featureId],
			citeReference: selectedReference,
		},
	])
	grants.length = 0
	expect((await call('read_entity', { reference: selectedReference, featureId: 'south' })).ok).toBe(
		true,
	)
	expect(grants[0]).toMatchObject({
		wholeSource: false,
		featureIds: ['south'],
		citeReference: `${full.source.citeReference}#south`,
	})
	grants.length = 0
	expect((await call('read_entity', { reference: map.reference, featureId: 'missing' })).ok).toBe(
		true,
	)
	expect(grants).toEqual([])
})

test('Story reads grant only the Story; Atlas and oversized reads grant no source', async () => {
	const grants: BrowserPublicDocumentSource[] = []
	tools = createTools(undefined, (source) => grants.push(source))
	const map = mapFixture()
	const mapRead = await call('read_entity', { reference: map.reference })
	grants.length = 0
	const story = fixture(ARTICLE_KIND, {
		title: 'Cites a Map',
		content: `Source: ${mapRead.source.citeReference}`,
	})
	const read = await call('read_entity', { reference: story.reference })
	expect(grants).toEqual([
		{
			kind: 'story',
			reference: story.reference,
			title: 'Cites a Map',
			revisionId: story.event.id,
			wholeSource: true,
			citeReference: read.source.citeReference,
		},
	])
	grants.length = 0
	const atlas = fixture(MAP_CONTEXT_KIND, { name: 'Public Atlas', governance: 'closed' }, [
		['a', map.reference],
	])
	expect((await call('read_entity', { reference: atlas.reference })).ok).toBe(true)
	expect(grants).toEqual([])
	stubEntry('read_entity', () => ({
		ok: true,
		revisionId: map.event.id,
		name: 'x'.repeat(600_000),
	}))
	tools = createTools(undefined, (source) => grants.push(source))
	expect(await call('read_entity', { reference: map.reference })).toMatchObject({
		ok: false,
		code: 'result_too_large',
	})
	expect(grants).toEqual([])
	expect(
		await call('edit_entity', {
			reference: map.reference,
			revisionId: map.event.id,
			intent: 'fork',
		}),
	).toMatchObject({ ok: false, code: 'source_read_required' })
})

test('public read callbacks cannot grant after an account change during the read', async () => {
	const grants: BrowserPublicDocumentSource[] = []
	const map = mapFixture()
	stubEntry('read_entity', () => {
		account = 'a'.repeat(64)
		return { ok: true, revisionId: map.event.id, name: 'Public Map', features: [] }
	})
	tools = createTools(undefined, (source) => grants.push(source))
	expect(await call('read_entity', { reference: map.reference })).toMatchObject({
		ok: false,
		code: 'access_disabled',
	})
	expect(grants).toEqual([])
})

test('repeated public Map forks are independent provenance copies', async () => {
	const source = mapFixture()
	await call('read_entity', { reference: source.reference })
	const args = { reference: source.reference, revisionId: source.event.id, intent: 'fork' }
	const first = await call('edit_entity', args)
	const second = await call('edit_entity', args)
	expect(first.ok).toBe(true)
	expect(second.ok).toBe(true)
	expect(second.workspaceId).not.toBe(first.workspaceId)
	const state = useEditorStore.getState()
	const draft = state.geoEditDrafts[first.draftId]!
	expect(draft).toMatchObject({
		authoringIntent: 'fork',
		sourceDataset: { address: source.reference, eventId: source.event.id },
	})
	expect(state.workspaces[first.workspaceId]!.baseRevisionId).toBe(source.event.id)
	expect(draft.features[0]!.geometry).toEqual({ type: 'Point', coordinates: [16, 48] })
	expect(draft.features[0]!.geometry).not.toBe(
		state.geoEditDrafts[second.draftId]!.features[0]!.geometry,
	)
})

test('owner Map entry reuses a dirty retained draft without reseeding', async () => {
	const source = mapFixture()
	await call('read_entity', { reference: source.reference })
	const entered = await call('edit_entity', {
		reference: source.reference,
		revisionId: source.event.id,
		intent: 'edit',
	})
	expect(entered.ok).toBe(true)
	useEditorStore.getState().saveGeoEditDraft(entered.draftId, { name: 'Dirty local title' })
	cleanupPreparer()
	cleanupPreparer = registerChatMapPreparer(async () => entered.workspaceId)
	const again = await call('edit_entity', {
		reference: source.reference,
		revisionId: source.event.id,
		intent: 'edit',
	})
	expect(again.workspaceId).toBe(entered.workspaceId)
	expect(useEditorStore.getState().geoEditDrafts[entered.draftId]!.name).toBe('Dirty local title')
})

test('Story entry retains dirty content, raw presentations and separate attributed forks', async () => {
	const source = fixture(ARTICLE_KIND, {
		title: 'Published Story',
		content: 'Narrative',
		presentation: { version: 999, opaque: ['preserve'] },
	})
	await call('read_entity', { reference: source.reference })
	writeStoryDraft(source.identifier, { title: 'Dirty title', content: 'Dirty narrative' }, owner)
	const edited = await call('edit_entity', {
		reference: source.reference,
		revisionId: source.event.id,
		intent: 'edit',
	})
	expect(edited).toMatchObject({
		ok: true,
		draftTarget: source.identifier,
		sourceRevisionId: source.event.id,
	})
	expect(readStoryDraft(source.identifier, owner)?.title).toBe('Dirty title')
	expect(getStoryEditorTarget()?.mode).toBe('edit')
	const forked = await call('edit_entity', {
		reference: source.reference,
		revisionId: source.event.id,
		intent: 'fork',
	})
	expect(forked.draftKey).toStartWith('thread-story:')
	expect(readStoryDraft(forked.draftKey, owner)).toMatchObject({
		title: 'Published Story (my copy)',
		presentation: { version: 999, opaque: ['preserve'] },
	})
	expect(readStoryDraft(forked.draftKey, owner)?.content).toContain(forked.source.citeReference)
	expect(readStoryDraft(forked.draftKey, owner)?.publication).toBeUndefined()
})

test('Reader Story and Atlas entry refuses before form flushes, retained writes or UI requests', async () => {
	const story = fixture(ARTICLE_KIND, { title: 'Reader Story', content: 'Published narrative' })
	const atlas = fixture(MAP_CONTEXT_KIND, {
		name: 'Reader Atlas',
		description: 'Overview',
		governance: 'closed',
	})
	for (const source of [story, atlas])
		expect(await call('read_entity', { reference: source.reference })).toMatchObject({ ok: true })
	useEditorStore.setState({ editor: null })
	const before = new Map(storage)
	const storyTargetBefore = getStoryEditorTarget()
	const atlasTargetBefore = getAtlasEditorTarget()
	let flushes = 0
	const unregisterForms = [
		registerDocumentDraftForm({
			kind: 'story',
			draftKey: story.identifier,
			ownerPubkey: owner,
			flush: () => {
				flushes++
			},
			suppress: () => {},
		}),
		registerDocumentDraftForm({
			kind: 'atlas',
			draftKey: `edit:${owner}:${atlas.identifier}`,
			ownerPubkey: owner,
			flush: () => {
				flushes++
			},
			suppress: () => {},
		}),
	]
	try {
		for (const source of [story, atlas]) {
			for (const intent of ['edit', 'fork'])
				expect(
					await call('edit_entity', {
						reference: source.reference,
						revisionId: source.event.id,
						intent,
					}),
				).toMatchObject({ ok: false, code: 'editor_required' })
		}
		expect(flushes).toBe(0)
		expect(storage).toEqual(before)
		expect(getStoryEditorTarget()).toEqual(storyTargetBefore)
		expect(getAtlasEditorTarget()).toEqual(atlasTargetBefore)
		expect(readStoryDraft(story.identifier, owner)).toBeNull()
		expect(readGroupEditorDraft(`edit:${owner}:${atlas.identifier}`, owner)).toBeNull()
	} finally {
		for (const unregister of unregisterForms) unregister()
	}
})

test('Atlas entry preserves dirty snapshots and makes independently attributed copies', async () => {
	const source = fixture(
		MAP_CONTEXT_KIND,
		{
			name: 'Published Atlas',
			governance: 'closed',
			description: 'Overview',
			presentation: { version: 999, opaque: true },
		},
		[['a', `${GEO_EVENT_KIND}:${owner}:map`]],
	)
	await call('read_entity', { reference: source.reference })
	const snapshot = {
		name: 'Dirty Atlas',
		description: 'Dirty description',
		curatedReferences: [],
		image: '',
		governance: 'closed' as const,
		schemaMode: 'advanced' as const,
		allowedGeometryTypes: [],
		rows: [],
		advancedJson: '{}',
		sampleJson: '{}',
	}
	const draftKey = `edit:${owner}:${source.identifier}`
	writeGroupEditorDraft(draftKey, snapshot, owner)
	const edited = await call('edit_entity', {
		reference: source.reference,
		revisionId: source.event.id,
		intent: 'edit',
	})
	expect(edited.ok).toBe(true)
	expect(edited.draftTarget).toBe(draftKey)
	expect(readGroupEditorDraft(draftKey, owner)?.name).toBe('Dirty Atlas')
	expect(readGroupEditorDraft(draftKey, owner)?.sourceRevisionId).toBeUndefined()
	expect(getAtlasEditorTarget()?.context?.id).toBe(source.event.id)
	const forked = await call('edit_entity', {
		reference: source.reference,
		revisionId: source.event.id,
		intent: 'fork',
	})
	expect(readGroupEditorDraft(forked.draftKey, owner)).toMatchObject({
		name: 'Published Atlas (my copy)',
		curatedReferences: [`${GEO_EVENT_KIND}:${owner}:map`],
		presentation: { version: 999, opaque: true },
	})
	expect(readGroupEditorDraft(forked.draftKey, owner)?.description).toContain(
		forked.source.citeReference,
	)
})

test('mounted Story inputs flush before retained edit entry', async () => {
	const source = fixture(ARTICLE_KIND, { title: 'Published', content: 'Original' })
	await call('read_entity', { reference: source.reference })
	const dispose = registerDocumentDraftForm({
		kind: 'story',
		draftKey: source.identifier,
		ownerPubkey: owner,
		suppress() {},
		flush() {
			writeStoryDraft(
				source.identifier,
				{ title: 'Pending human title', content: 'Pending human content' },
				owner,
			)
		},
	})
	try {
		expect(
			(
				await call('edit_entity', {
					reference: source.reference,
					revisionId: source.event.id,
					intent: 'edit',
				})
			).ok,
		).toBe(true)
		expect(readStoryDraft(source.identifier, owner)).toMatchObject({
			title: 'Pending human title',
			content: 'Pending human content',
		})
	} finally {
		dispose()
	}
})

test('new document edit slots retain exact publisher source baselines', async () => {
	const story = fixture(ARTICLE_KIND, { title: 'Published', content: 'Original' })
	await call('read_entity', { reference: story.reference })
	const storyEntry = await call('edit_entity', {
		reference: story.reference,
		revisionId: story.event.id,
		intent: 'edit',
	})
	expect(storyEntry.ok).toBe(true)
	expect(readStoryDraft(story.identifier, owner)?.publication).toMatchObject({
		reference: storyEntry.publishedSource.citeReference,
		eventId: story.event.id,
	})
	const atlas = fixture(MAP_CONTEXT_KIND, { name: 'Published Atlas', governance: 'closed' })
	await call('read_entity', { reference: atlas.reference })
	const atlasEntry = await call('edit_entity', {
		reference: atlas.reference,
		revisionId: atlas.event.id,
		intent: 'edit',
	})
	expect(atlasEntry.ok).toBe(true)
	expect(readGroupEditorDraft(atlasEntry.draftKey, owner)?.sourceRevisionId).toBe(atlas.event.id)
	const latest = replace(atlas.event)
	await call('read_entity', { reference: atlas.reference })
	expect(
		(
			await call('edit_entity', {
				reference: atlas.reference,
				revisionId: latest.id,
				intent: 'edit',
			})
		).ok,
	).toBe(true)
	expect(readGroupEditorDraft(atlasEntry.draftKey, owner)?.sourceRevisionId).toBe(atlas.event.id)
})

test('another author can fork a public entity but cannot enter owner edit mode', async () => {
	const event = finalizeEvent(
		{
			kind: ARTICLE_KIND,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', crypto.randomUUID()]],
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				title: 'Someone else',
				content: 'Public',
			}),
		},
		new Uint8Array(32).fill(38),
	)
	eventStore.add(event)
	const reference = `${event.kind}:${event.pubkey}:${event.tags[0]![1]}`
	await call('read_entity', { reference })
	expect(
		await call('edit_entity', { reference, revisionId: event.id, intent: 'edit' }),
	).toMatchObject({ ok: false, code: 'owner_required' })
	expect((await call('edit_entity', { reference, revisionId: event.id, intent: 'fork' })).ok).toBe(
		true,
	)
})

test('source CAS after delayed Map blob resolution prevents stale local creation', async () => {
	const source = mapFixture([['blob', 'collection', 'https://example.invalid/lifecycle-cas']])
	await call('read_entity', { reference: source.reference })
	const priorFetch = globalThis.fetch
	let finish!: (value: Response) => void
	let started!: () => void
	const fetching = new Promise<void>((resolve) => {
		started = resolve
	})
	globalThis.fetch = ((input: RequestInfo | URL) => {
		if (String(input).includes('/lifecycle-cas')) {
			started()
			return new Promise<Response>((resolve) => {
				finish = resolve
			})
		}
		return priorFetch(input)
	}) as typeof fetch
	try {
		const pending = call('edit_entity', {
			reference: source.reference,
			revisionId: source.event.id,
			intent: 'fork',
		})
		await fetching
		replace(source.event)
		finish(
			new Response(JSON.stringify({ type: 'FeatureCollection', features: [] }), {
				headers: { 'content-type': 'application/json' },
			}),
		)
		expect(await pending).toMatchObject({ ok: false, code: 'source_changed' })
		expect(useEditorStore.getState().workspaces).toEqual({})
		expect(useEditorStore.getState().geoEditDrafts).toEqual({})
	} finally {
		globalThis.fetch = priorFetch
	}
})

test('read cancellation/account changes and registry replacement cannot grant stale entry', async () => {
	let finish!: (result: unknown) => void
	stubEntry(
		'search_entities',
		() =>
			new Promise((resolve) => {
				finish = resolve
			}),
	)
	tools = createTools()
	const inFlight = call('search_entities', { query: 'Waiting' })
	await Promise.resolve()
	account = 'a'.repeat(64)
	finish({ ok: true, results: [] })
	expect(await inFlight).toMatchObject({ ok: false, code: 'access_disabled' })
	account = owner
	stubEntry('read_entity', () => ({ ok: true }))
	expect(await call('read_entity', { reference: mapFixture().reference })).toMatchObject({
		ok: false,
		code: 'tool_changed',
	})
	controller.abort()
	expect((await call('create_map_draft', { title: 'Cancelled', audience: 'public' })).ok).toBe(
		false,
	)
	expect(useEditorStore.getState().workspaces).toEqual({})
})

test('earthly_read_entity reads kind-37528 Time Maps with taxonomy and edit_entity seeds taxonomy onto Map/Story/Atlas drafts', async () => {
	const baseMapCoord = `${GEO_EVENT_KIND}:${owner}:base` as const
	const timeMapEvent = await TimeMapFactory.create({
		title: 'Cuba 2026',
		defaultLanding: 'latest',
		steps: [
			{
				id: 'day-1',
				at: '2026-12-27',
				layers: [{ id: 'snap-1', source: baseMapCoord, visible: true, opacityMultiplier: 1 }],
				content: 'Initial day.',
			},
		],
	})
		.dTag('cuba-2026')
		.topics(['geopolitics', 'energy'])
		.regions(['CU'])
		.hashtags(['cuba'])
		.sign((tpl) => finalizeEvent(tpl, secret))
	eventStore.add(timeMapEvent)

	const tmRef = `${TIME_MAP_KIND}:${owner}:cuba-2026`
	const tmRead = await call('read_entity', { reference: tmRef })
	expect(tmRead).toMatchObject({
		ok: true,
		type: 'time-map',
		title: 'Cuba 2026',
		stepCount: 1,
		topics: ['geopolitics', 'energy'],
		regions: ['CU'],
		hashtags: ['cuba'],
		sourceRevisionId: timeMapEvent.id,
	})
	expect(
		await call('edit_entity', { reference: tmRef, revisionId: timeMapEvent.id, intent: 'edit' }),
	).toMatchObject({ ok: false, code: 'unsupported_reference' })

	// Editing a tagged Map seeds customProperties['earthly:taxonomy']
	let mapTags: string[][] = []
	mapTags = setTopics(mapTags, ['maritime'])
	mapTags = setRegions(mapTags, ['CU'])
	mapTags = setHashtags(mapTags, ['caribbean'])
	const taggedMap = mapFixture(mapTags)
	const mapRead = await call('read_entity', { reference: taggedMap.reference })
	expect(mapRead.taxonomy).toEqual({
		topics: ['maritime'],
		regions: ['CU'],
		hashtags: ['caribbean'],
		roles: [],
	})
	const editedMap = await call('edit_entity', {
		reference: taggedMap.reference,
		revisionId: taggedMap.event.id,
		intent: 'edit',
	})
	expect(editedMap.ok).toBe(true)
	const draft = useEditorStore.getState().geoEditDrafts[editedMap.draftId]!
	expect(readMapMetaTaxonomy(draft.collectionMeta.customProperties)).toEqual({
		topics: ['maritime'],
		regions: ['CU'],
		hashtags: ['caribbean'],
	})

	// Editing a tagged Story seeds scoped Story taxonomy
	let storyTags: string[][] = []
	storyTags = setTopics(storyTags, ['history'])
	storyTags = setRegions(storyTags, ['DE'])
	storyTags = setHashtags(storyTags, ['westphalia'])
	const taggedStory = fixture(
		ARTICLE_KIND,
		{ title: 'Tagged Story', content: 'Body text.' },
		storyTags,
	)
	await call('read_entity', { reference: taggedStory.reference })
	const editedStory = await call('edit_entity', {
		reference: taggedStory.reference,
		revisionId: taggedStory.event.id,
		intent: 'edit',
	})
	expect(editedStory.ok).toBe(true)
	expect(readDraftTaxonomy('story', editedStory.draftKey, owner)).toEqual({
		topics: ['history'],
		regions: ['DE'],
		hashtags: ['westphalia'],
	})
})
