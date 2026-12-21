import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test'
import { useChatStore } from '@/features/chat/store'
import { useEditorStore } from '@/features/geo-editor/store'
import { createHeadlessEditor } from '@/features/geo-editor/core/test-harness'
import { setSafetyLevelProvider } from '@/features/chat/safeEditing/safetyAccess'
import { readStoryDraft, writeStoryDraft } from '@/lib/nostr/story/draft'
import { registry } from '@/features/chat/tools/registry'
import { readGroupEditorDraft } from '@/features/groups/editorDraft'
import { createDefaultCollectionMeta } from '@/features/geo-editor/utils'
import { canonicalDocumentReference } from '@/features/chat/tools/document-authoring'
import { registerDocumentDraftForm } from '@/features/chat/tools/documentDraftForms'
import { createBrowserToolService } from './service'
import { useWebMcpStore } from './state'
import {
	clearDocumentReviews,
	getDocumentReviews,
	resolveDocumentReview,
	subscribeDocumentReviews,
	undoDocumentReview,
} from './documentReviews'
import type { BrowserTool } from './platform'
import { finalizeEvent } from 'nostr-tools'
import { eventStore } from '@/lib/nostr'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { getDraftReviewRequest, clearDraftReview } from '@/features/geo-editor/draftActions'
import {
	getStoryEditorOpenRequest,
	resetStoryEditorOpenRequests,
	subscribeStoryEditorOpenRequests,
} from '@/features/geo-editor/storyEditorBridge'

const backing = new Map<string, string>()
const originalEditor = useEditorStore.getState()
const originalChat = useChatStore.getState()
const originalBridge = useWebMcpStore.getState()
let priorWindow: unknown
let controller: AbortController
let tools: BrowserTool[]
let mountedEditor: ReturnType<typeof createHeadlessEditor> | undefined
beforeAll(() => {
	priorWindow = globalThis.window
	Object.assign(globalThis, {
		window: {
			addEventListener: () => {},
			removeEventListener: () => {},
			setTimeout,
			clearTimeout,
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
	clearDocumentReviews()
	useEditorStore.setState({ workspaces: {}, geoEditDrafts: {}, editor: null })
	useChatStore.setState({ isStreaming: false, safetyLevel: 3 })
	setSafetyLevelProvider(() => useChatStore.getState().safetyLevel)
	useWebMcpStore.setState({ enabled: true, externalQueriesEnabled: false, activities: [] })
	controller = new AbortController()
	tools = createBrowserToolService(controller.signal)
	resetStoryEditorOpenRequests()
})
afterEach(() => {
	controller.abort()
	mountedEditor?.destroy()
	mountedEditor = undefined
	clearDocumentReviews()
	useEditorStore.setState(originalEditor, true)
	useChatStore.setState(originalChat, true)
	useWebMcpStore.setState(originalBridge, true)
	const request = getDraftReviewRequest()
	if (request) clearDraftReview(request)
	resetStoryEditorOpenRequests()
})
async function call(name: string, args: Record<string, unknown> = {}) {
	const tool = tools.find((tool) => tool.name === `earthly_${name}`)!
	return (await tool.execute(args)) as any
}
async function createStory(title = 'A retained Story') {
	const inventory = await call('list_local_drafts')
	return call('write_story_draft', {
		createNew: true,
		creationToken: inventory.creationToken,
		title,
		markdown: 'The narrative.',
	})
}
function mountEditor() {
	mountedEditor = createHeadlessEditor()
	useEditorStore.setState({ editor: mountedEditor })
}
function pending() {
	return new Promise<string>((resolve) => {
		const check = () => {
			const entry = getDocumentReviews().find((entry) => entry.status === 'pending')
			if (entry) {
				stop()
				resolve(entry.id)
			}
		}
		const stop = subscribeDocumentReviews(check)
		check()
	})
}

test('discovers and creates distinct documents without requiring an open Map', async () => {
	const first = await createStory()
	const second = await createStory()
	expect(first.ok).toBe(true)
	expect(second.draftKey).not.toBe(first.draftKey)
	expect(getDocumentReviews()).toHaveLength(2)
	const list = await call('list_local_drafts')
	const atlas = await call('write_atlas_draft', {
		createNew: true,
		creationToken: list.creationToken,
		name: 'A companion Atlas',
		description: 'A curated overview.',
		curatedReferences: [first.reference],
	})
	expect(atlas.ok).toBe(true)
	expect(readGroupEditorDraft(atlas.draftKey, null)?.curatedReferences).toEqual([first.reference])
	expect((await call('list_local_drafts')).drafts).toHaveLength(3)
	expect(await call('write_atlas_draft', { createNew: true, name: 'No token' })).toMatchObject({
		ok: false,
		code: 'creation_token_required',
	})
})

test('rendered Story preview is a token-bound view action without content changes or edit review', async () => {
	mountEditor()
	const created = await createStory('Rendered Story')
	const before = readStoryDraft(created.draftKey, null)
	const reviewsBefore = getDocumentReviews().length
	const result = await call('preview_story_draft', {
		draftTarget: created.draftKey,
		draftToken: created.draftToken,
	})
	expect(result).toMatchObject({
		ok: true,
		view: 'story-preview',
		scrollTo: 'preview',
		draftTarget: created.draftKey,
		sideEffectsApplied: false,
	})
	expect(getStoryEditorOpenRequest()).toMatchObject({ draftKey: created.draftKey, reveal: true })
	expect(getDraftReviewRequest()).toMatchObject({
		key: `story:${created.draftKey}`,
		action: 'preview',
		scrollTo: 'preview',
	})
	expect(readStoryDraft(created.draftKey, null)).toEqual(before)
	expect(getDocumentReviews()).toHaveLength(reviewsBefore)
	expect(
		tools.find((tool) => tool.name === 'earthly_preview_story_draft')?.annotations,
	).toMatchObject({ readOnlyHint: true, consequentialHint: false })
	const another = await createStory('Another Story')
	expect(
		await call('preview_story_draft', {
			draftTarget: another.draftKey,
			draftToken: created.draftToken,
		}),
	).toMatchObject({ ok: false, code: 'draft_token_required' })
	writeStoryDraft(created.draftKey, { ...before, content: 'Changed by a human' }, null)
	expect(
		await call('preview_story_draft', {
			draftTarget: created.draftKey,
			draftToken: result.draftToken,
		}),
	).toMatchObject({ ok: false, code: 'stale_draft' })
	useWebMcpStore.setState({ enabled: false })
	expect(
		await call('preview_story_draft', {
			draftTarget: created.draftKey,
			draftToken: result.draftToken,
		}),
	).toMatchObject({ ok: false, code: 'access_disabled' })
})

test('preview does not flush a form newly mounted by its view request', async () => {
	mountEditor()
	const created = await createStory('A Story about to mount')
	let newFormFlushes = 0
	let unregisterForm: (() => void) | undefined
	const unsubscribe = subscribeStoryEditorOpenRequests(() => {
		unregisterForm = registerDocumentDraftForm({
			kind: 'story',
			draftKey: created.draftKey,
			ownerPubkey: null,
			flush: () => {
				newFormFlushes++
			},
			suppress: () => {},
		})
	})
	try {
		expect(
			await call('preview_story_draft', {
				draftTarget: created.draftKey,
				draftToken: created.draftToken,
			}),
		).toMatchObject({ ok: true, view: 'story-preview', scrollTo: 'preview' })
		expect(newFormFlushes).toBe(0)
	} finally {
		unsubscribe()
		unregisterForm?.()
	}
})

test('preview supports explicit scrollTo:"top" and rejects invalid scroll targets', async () => {
	mountEditor()
	const created = await createStory('Scrollable Story')
	const topPreview = await call('preview_story_draft', {
		draftTarget: created.draftKey,
		draftToken: created.draftToken,
		scrollTo: 'top',
	})
	expect(topPreview).toMatchObject({
		ok: true,
		view: 'story-preview',
		scrollTo: 'top',
		sideEffectsApplied: false,
	})
	expect(getDraftReviewRequest()).toMatchObject({
		key: `story:${created.draftKey}`,
		action: 'preview',
		scrollTo: 'top',
	})
	expect(
		await call('preview_story_draft', {
			draftTarget: created.draftKey,
			draftToken: topPreview.draftToken,
			scrollTo: 'bottom',
		}),
	).toMatchObject({ ok: false, code: 'invalid_arguments' })
})

test('preview-then-write succeeds with the preview draftToken even when a newly mounted form normalizes view metadata, while still rejecting real edits', async () => {
	mountEditor()
	const created = await createStory('Story before preview')
	let flushes = 0
	let needsHydrationFlush = false
	let pendingHumanTitle: string | null = null
	let unregisterForm: (() => void) | undefined
	const unsubscribe = subscribeStoryEditorOpenRequests(() => {
		if (!getStoryEditorOpenRequest()?.reveal) return
		unregisterForm?.()
		needsHydrationFlush = true
		unregisterForm = registerDocumentDraftForm({
			kind: 'story',
			draftKey: created.draftKey,
			ownerPubkey: null,
			flush: () => {
				flushes++
				if (!needsHydrationFlush && pendingHumanTitle === null) return
				const stored = readStoryDraft(created.draftKey, null)
				if (!stored) return
				// Reproduce a mounted Story form normalizing optional empty strings,
				// switching bodyTab to 'preview', and bumping updatedAt on first flush
				// (clean afterwards until a real human edit occurs).
				writeStoryDraft(
					created.draftKey,
					{
						title: pendingHumanTitle ?? stored.title ?? '',
						summary: stored.summary ?? '',
						image: stored.image ?? '',
						content: stored.content ?? '',
						presentation: stored.presentation,
						bodyTab: 'preview',
						updatedAt: stored.updatedAt + 50,
					},
					null,
				)
				needsHydrationFlush = false
				pendingHumanTitle = null
			},
			suppress: () => {},
		})
	})
	try {
		const preview = await call('preview_story_draft', {
			draftTarget: created.draftKey,
			draftToken: created.draftToken,
		})
		expect(preview).toMatchObject({ ok: true, view: 'story-preview', scrollTo: 'preview' })
		expect(flushes).toBe(0)

		const updated = await call('write_story_draft', {
			draftTarget: created.draftKey,
			draftToken: preview.draftToken,
			markdown: 'Updated narrative right after preview.',
		})
		expect(updated).toMatchObject({ ok: true, draftKey: created.draftKey })
		expect(flushes).toBeGreaterThanOrEqual(1)
		expect(readStoryDraft(created.draftKey, null)?.content).toBe(
			'Updated narrative right after preview.',
		)

		// A real human edit after preview must STILL fail with stale_draft and never be overwritten.
		const preview2 = await call('preview_story_draft', {
			draftTarget: created.draftKey,
			draftToken: updated.draftToken,
		})
		expect(preview2.ok).toBe(true)
		pendingHumanTitle = 'Human title after preview'
		expect(
			await call('write_story_draft', {
				draftTarget: created.draftKey,
				draftToken: preview2.draftToken,
				markdown: 'Should not overwrite human title.',
			}),
		).toMatchObject({ ok: false, code: 'stale_draft' })
		expect(readStoryDraft(created.draftKey, null)?.title).toBe('Human title after preview')

		// A human edit during review after preview hydration must ALSO fail CAS.
		const freshRead = await call('read_story_draft', { draftTarget: created.draftKey })
		const preview3 = await call('preview_story_draft', {
			draftTarget: created.draftKey,
			draftToken: freshRead.draftToken,
		})
		expect(preview3.ok).toBe(true)
		useChatStore.setState({ safetyLevel: 2 })
		const ready = pending()
		const inReview = call('write_story_draft', {
			draftTarget: created.draftKey,
			draftToken: preview3.draftToken,
			title: 'AI replacement during review',
		})
		const reviewId = await ready
		writeStoryDraft(
			created.draftKey,
			{ ...readStoryDraft(created.draftKey, null)!, title: 'Concurrent human edit' },
			null,
		)
		resolveDocumentReview(reviewId, true)
		expect((await inReview).code).toBe('stale_draft')
		expect(readStoryDraft(created.draftKey, null)?.title).toBe('Concurrent human edit')
	} finally {
		unsubscribe()
		unregisterForm?.()
	}
})

test('Reader preview refuses an unmounted editor before form flushes or queued UI requests', async () => {
	const created = await createStory('A retained Reader Story')
	const before = readStoryDraft(created.draftKey, null)
	const reviewsBefore = getDocumentReviews().length
	resetStoryEditorOpenRequests()
	const reviewBefore = getDraftReviewRequest()
	let flushes = 0
	const unregisterForm = registerDocumentDraftForm({
		kind: 'story',
		draftKey: created.draftKey,
		ownerPubkey: null,
		flush: () => {
			flushes++
		},
		suppress: () => {},
	})
	try {
		expect(
			await call('preview_story_draft', {
				draftTarget: created.draftKey,
				draftToken: created.draftToken,
			}),
		).toMatchObject({ ok: false, code: 'editor_required', sideEffectsApplied: false })
		expect(flushes).toBe(0)
		expect(getStoryEditorOpenRequest()).toBeNull()
		expect(getDraftReviewRequest()).toEqual(reviewBefore)
		expect(readStoryDraft(created.draftKey, null)).toEqual(before)
		expect(getDocumentReviews()).toHaveLength(reviewsBefore)
	} finally {
		unregisterForm()
	}
})

test('published Map inventory pagination grants all 165 feature citations without widening unread pages', async () => {
	const event = finalizeEvent(
		{
			kind: 37515,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', crypto.randomUUID()]],
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				type: 'FeatureCollection',
				name: 'Large public Map',
				features: Array.from({ length: 165 }, (_, index) => ({
					type: 'Feature',
					id: `place-${index}`,
					properties: {},
					geometry: { type: 'Point', coordinates: [16, 48] },
				})),
			}),
		},
		new Uint8Array(32).fill(54),
	)
	eventStore.add(event)
	const reference = `37515:${event.pubkey}:${event.tags[0]![1]}`
	const first = await call('read_entity', { reference })
	expect(first.nextOffset).toBe(150)
	const inventory = await call('list_local_drafts')
	const source = inventory.sources.find(
		(source: { reference: string }) => source.reference === reference,
	)
	const create = {
		createNew: true,
		creationToken: inventory.creationToken,
		title: 'Last feature',
		markdown: `${source.citeReference}#place-164`,
	}
	expect((await call('write_story_draft', create)).ok).toBe(false)
	const second = await call('read_entity', {
		reference,
		offset: first.nextOffset,
		revisionId: first.revisionId,
	})
	expect(second).toMatchObject({ ok: true, nextOffset: null, revisionId: first.revisionId })
	expect(
		(await call('list_local_drafts')).sources.find(
			(source: { reference: string }) => source.reference === reference,
		).featureIds,
	).toHaveLength(165)
	expect((await call('write_story_draft', create)).ok).toBe(true)
})

test('verified public reads grant exact document sources without widening feature-only access', async () => {
	const secret = new Uint8Array(32).fill(53) // Disposable fixture identity.
	const identifier = crypto.randomUUID()
	const map = finalizeEvent(
		{
			kind: 37515,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', identifier]],
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				type: 'FeatureCollection',
				name: 'Public source',
				features: [
					{
						type: 'Feature',
						id: 'one',
						geometry: { type: 'Point', coordinates: [16, 48] },
						properties: {},
					},
					{
						type: 'Feature',
						id: 'two',
						geometry: { type: 'Point', coordinates: [17, 49] },
						properties: {},
					},
				],
			}),
		},
		secret,
	)
	eventStore.add(map)
	const reference = `37515:${map.pubkey}:${identifier}`
	const first = await call('read_entity', { reference, featureId: 'one' })
	expect(first.ok).toBe(true)
	let inventory = await call('list_local_drafts')
	const scoped = inventory.sources.find(
		(source: { reference: string }) => source.reference === reference,
	)
	expect(scoped.wholeSource).toBe(false)
	expect(scoped.citeReference).toEndWith('#one')
	const base = {
		createNew: true,
		creationToken: inventory.creationToken,
		title: 'Source-bound Story',
	}
	expect((await call('write_story_draft', { ...base, markdown: scoped.citeReference })).ok).toBe(
		true,
	)
	expect(
		(
			await call('write_story_draft', {
				...base,
				markdown: scoped.citeReference.replace('#one', ''),
			})
		).code,
	).toBe('source_not_granted')
	expect(
		(
			await call('write_story_draft', {
				...base,
				markdown: scoped.citeReference.replace('#one', '#two'),
			})
		).code,
	).toBe('feature_not_granted')
	expect((await call('read_entity', { reference })).ok).toBe(true)
	inventory = await call('list_local_drafts')
	const whole = inventory.sources.find(
		(source: { reference: string }) => source.reference === reference,
	)
	expect(whole.wholeSource).toBe(true)
	expect(whole.citeReference).not.toContain('#')
	expect(
		(
			await call('write_story_draft', {
				...base,
				markdown: whole.citeReference,
				presentation: {
					version: 1,
					layers: [{ id: 'places', source: reference, featureIds: ['two'] }],
				},
			})
		).ok,
	).toBe(true)
	const storyId = crypto.randomUUID()
	const story = finalizeEvent(
		{
			kind: 37520,
			created_at: map.created_at,
			tags: [['d', storyId]],
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				title: 'Public Story',
				content: whole.citeReference,
			}),
		},
		secret,
	)
	eventStore.add(story)
	const storyRef = `37520:${story.pubkey}:${storyId}`
	expect((await call('read_entity', { reference: storyRef })).ok).toBe(true)
	expect(
		(
			await call('write_atlas_draft', {
				createNew: true,
				creationToken: inventory.creationToken,
				name: 'Public source Atlas',
				curatedReferences: [reference, storyRef],
			})
		).ok,
	).toBe(true)
	// Public grants are tied to the exact read revision, rather than silently adopting new content.
	eventStore.add(
		finalizeEvent(
			{ kind: map.kind, created_at: map.created_at + 1, tags: map.tags, content: map.content },
			secret,
		),
	)
	expect((await call('write_story_draft', { ...base, markdown: whole.citeReference })).code).toBe(
		'source_not_granted',
	)
})

test('published source discovery supplies a citable Map without inventing published feature references', async () => {
	const feature = {
		type: 'Feature' as const,
		id: 'relation/62504.!',
		geometry: { type: 'Point' as const, coordinates: [4, 50] },
		properties: { name: 'A battlefield' },
	}
	const event = finalizeEvent(
		{
			kind: 37515,
			created_at: Math.floor(Date.now() / 1000),
			tags: [['d', `western:front:${crypto.randomUUID()}`]],
			content: JSON.stringify({
				modelVersion: MODEL_VERSION,
				type: 'FeatureCollection',
				features: [feature],
			}),
		},
		new Uint8Array(32).fill(54),
	)
	eventStore.add(event)
	const datasetKey = `${event.pubkey}:${event.tags[0]![1]}`
	const coordinate = `37515:${datasetKey}`
	useEditorStore.setState({
		workspaces: {
			map: {
				id: 'map',
				sourceId: `dataset:${datasetKey}`,
				label: 'Front',
				kind: 'dataset',
				datasetKey,
				baseRevisionId: null,
				activeDraftId: 'map-draft',
				chatSessionId: null,
				createdAt: 1,
				updatedAt: 1,
			},
		},
		geoEditDrafts: {
			'map-draft': {
				persistenceVersion: 2,
				id: 'map-draft',
				sourceId: `dataset:${datasetKey}`,
				name: 'Front',
				description: '',
				collectionMeta: createDefaultCollectionMeta(),
				features: [feature],
				selectedFeatureIds: [],
				publishChannel: { kind: 'public' },
				contextRefs: [],
				blobReferences: [],
				createdAt: 1,
				updatedAt: 1,
			},
		},
	})
	const inventory = await call('list_local_drafts')
	const published = inventory.sources.find(
		(source: { reference: string }) => source.reference === coordinate,
	)
	expect(published.citeReference).toStartWith('nostr:naddr1')
	expect(canonicalDocumentReference(published.citeReference)).toBe(coordinate)
	expect(published.featureIds).toEqual([])
	expect(published.retainedFeatureIds).toEqual([feature.id])
	expect(published.featureReferences).toBeUndefined()
	expect(
		inventory.sources.find(
			(source: { reference: string }) => source.reference === 'earthly-draft:map',
		).citeReference,
	).toBeUndefined()
	const content = {
		createNew: true,
		creationToken: inventory.creationToken,
		title: 'A source-led Story',
		markdown: published.citeReference,
		presentation: {
			version: 1,
			layers: [{ id: 'battle', source: coordinate, featureIds: [feature.id] }],
		},
	}
	expect((await call('write_story_draft', content)).code).toBe('feature_not_granted')
	// A dirty retained Map neither grants its unpublished IDs nor hides published features.
	const draft = useEditorStore.getState().geoEditDrafts['map-draft']!
	useEditorStore.setState({
		geoEditDrafts: { 'map-draft': { ...draft, features: [{ ...feature, id: 'unpublished' }] } },
	})
	expect((await call('read_entity', { reference: coordinate })).ok).toBe(true)
	const created = await call('write_story_draft', content)
	expect(created.ok).toBe(true)
	expect(created.draft.mapAuthoring.presentationStatus).toBe('valid')
	expect(
		(
			await call('write_story_draft', {
				...content,
				markdown: `${published.citeReference}#unpublished`,
				presentation: undefined,
			})
		).code,
	).toBe('feature_not_granted')
})

test('updates require a kind-specific exact read token and preserve omitted fields', async () => {
	const created = await createStory()
	expect(
		await call('write_story_draft', { draftTarget: created.draftKey, title: 'No read' }),
	).toMatchObject({ ok: false, code: 'draft_token_required' })
	const read = await call('read_story_draft', { draftTarget: created.draftKey })
	const saved = await call('write_story_draft', {
		draftTarget: read.draftKey,
		draftToken: read.draftToken,
		description: 'Named description',
	})
	expect(saved.ok).toBe(true)
	expect(readStoryDraft(created.draftKey, null)).toMatchObject({
		title: 'A retained Story',
		content: 'The narrative.',
		summary: 'Named description',
	})
	expect(
		await call('write_story_draft', {
			draftTarget: read.draftKey,
			draftToken: read.draftToken,
			title: 'Stale',
		}),
	).toMatchObject({ ok: false, code: 'stale_draft' })
	expect(
		await call('write_atlas_draft', {
			draftTarget: read.draftKey,
			draftToken: saved.draftToken,
			name: 'Wrong kind',
		}),
	).toMatchObject({ ok: false, code: 'draft_token_required' })
	const noOp = await call('write_story_draft', {
		draftTarget: saved.draftKey,
		draftToken: saved.draftToken,
		description: 'Named description',
	})
	expect(noOp.status).toBe('unchanged')
	expect(getDocumentReviews()).toHaveLength(2)
})

test('unknown sources and account-private slots are never accepted implicitly', async () => {
	const list = await call('list_local_drafts')
	expect(
		await call('write_story_draft', {
			createNew: true,
			creationToken: list.creationToken,
			title: 'Hidden Map',
			markdown: 'earthly-draft:missing',
		}),
	).toMatchObject({ ok: false, code: 'source_not_granted' })
	writeStoryDraft(
		'thread-story:hidden',
		{ title: 'Other account', content: 'Private' },
		'a'.repeat(64),
	)
	expect(await call('read_story_draft', { draftTarget: 'thread-story:hidden' })).toMatchObject({
		ok: false,
		code: 'draft_not_granted',
	})
	expect(getDocumentReviews()).toHaveLength(0)
})

test('preview cancel and revocation settle writes before they become durable', async () => {
	useChatStore.setState({ safetyLevel: 1 })
	const ready = pending()
	const write = createStory('Cancelled Story')
	resolveDocumentReview(await ready, false)
	expect((await write).ok).toBe(false)
	expect((await call('list_local_drafts')).drafts).toHaveLength(0)
	const ready2 = pending()
	const revoked = createStory('Revoked Story')
	const id = await ready2
	useWebMcpStore.getState().setEnabled(false)
	resolveDocumentReview(id, true)
	expect((await revoked).ok).toBe(false)
	expect(getDocumentReviews().at(-1)?.status).toBe('failed')
})

test('human edits made during review and after commit are protected by CAS', async () => {
	const created = await createStory()
	useChatStore.setState({ safetyLevel: 2 })
	const read = await call('read_story_draft', { draftTarget: created.draftKey })
	const ready = pending()
	const updating = call('write_story_draft', {
		draftTarget: read.draftKey,
		draftToken: read.draftToken,
		title: 'AI replacement',
	})
	const id = await ready
	writeStoryDraft(read.draftKey, { title: 'Human edit', content: 'User prose' }, null)
	resolveDocumentReview(id, true)
	expect((await updating).code).toBe('stale_draft')
	expect(readStoryDraft(read.draftKey, null)?.title).toBe('Human edit')
	expect(undoDocumentReview(getDocumentReviews()[0]!.id)).toBe(false)
})

test('pending mounted human input is read and invalidates a previous native token', async () => {
	const created = await createStory()
	let pendingTitle: string | null = 'Human input before read'
	const unregister = registerDocumentDraftForm({
		kind: 'story',
		draftKey: created.draftKey,
		ownerPubkey: null,
		flush: () => {
			if (pendingTitle === null) return
			writeStoryDraft(
				created.draftKey,
				{ ...readStoryDraft(created.draftKey, null)!, title: pendingTitle },
				null,
			)
			pendingTitle = null
		},
		suppress: () => {},
	})
	try {
		const read = await call('read_story_draft', { draftTarget: created.draftKey })
		expect(read.draft.title).toBe('Human input before read')
		pendingTitle = 'Human input after read'
		expect(
			await call('write_story_draft', {
				draftTarget: read.draftKey,
				draftToken: read.draftToken,
				title: 'AI replacement',
			}),
		).toMatchObject({ ok: false, code: 'stale_draft' })
		expect(readStoryDraft(created.draftKey, null)?.title).toBe('Human input after read')
		expect(getDocumentReviews()).toHaveLength(1)
	} finally {
		unregister()
	}
})

test('Undo removes only the exact created slot and cancellation releases the global execution lease', async () => {
	const first = await createStory('First')
	const second = await createStory('Second')
	expect(undoDocumentReview(getDocumentReviews()[0]!.id)).toBe(true)
	expect(readStoryDraft(first.draftKey, null)).toBeNull()
	expect(readStoryDraft(second.draftKey, null)?.title).toBe('Second')
	useChatStore.setState({ safetyLevel: 1 })
	const ready = pending()
	const writing = createStory('Interrupted')
	await ready
	controller.abort()
	expect((await writing).ok).toBe(false)
	controller = new AbortController()
	tools = createBrowserToolService(controller.signal)
	expect((await call('list_local_drafts')).ok).toBe(true)
})

test('a document token cannot redirect into another granted Map operation', async () => {
	const created = await createStory()
	const original = registry.get('read_story_draft')!
	try {
		registry.set('read_story_draft', {
			...original,
			handler: () => ({
				ok: false,
				kind: 'tool_redirect',
				toolName: 'read_story_draft',
				message: 'test',
				redirectTool: 'set_dataset_metadata',
				redirectArguments: { name: 'Implicit Map edit' },
			}),
		})
		tools = createBrowserToolService(controller.signal)
		expect(await call('read_story_draft', { draftTarget: created.draftKey })).toMatchObject({
			ok: false,
			code: 'tool_not_granted',
		})
	} finally {
		registry.set('read_story_draft', original)
	}
})
