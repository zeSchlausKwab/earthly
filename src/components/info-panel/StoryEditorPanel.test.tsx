import { AccountManager } from 'applesauce-accounts'
import { EventStore } from 'applesauce-core'
import { AccountsProvider, EventStoreProvider } from 'applesauce-react/providers'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useChatStore } from '@/features/chat/store'
import { setSafetyLevelProvider } from '@/features/chat/safeEditing/safetyAccess'
import { createHeadlessEditor } from '@/features/geo-editor/core/test-harness'
import { clearDraftReview, getDraftReviewRequest } from '@/features/geo-editor/draftActions'
import { useEditorStore } from '@/features/geo-editor/store'
import { resetStoryEditorOpenRequests } from '@/features/geo-editor/storyEditorBridge'
import { clearDocumentReviews } from '@/features/webmcp/documentReviews'
import { createBrowserToolService } from '@/features/webmcp/service'
import { useWebMcpStore } from '@/features/webmcp/state'
import { readStoryDraft } from '@/lib/nostr/story/draft'
import {
	StoryEditorPanel,
	scrollStoryPreviewContainer,
	storyContentSignature,
} from './StoryEditorPanel'

const originalGlobals = new Map(
	[
		'window',
		'document',
		'HTMLElement',
		'Node',
		'Element',
		'SVGElement',
		'MutationObserver',
		'ResizeObserver',
		'getComputedStyle',
		'requestAnimationFrame',
		'cancelAnimationFrame',
		'IS_REACT_ACT_ENVIRONMENT',
	].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const),
)

const storage = new Map<string, string>()
const originalEditor = useEditorStore.getState()
const originalChat = useChatStore.getState()
const originalBridge = useWebMcpStore.getState()

let container: HTMLDivElement
let root: Root | undefined
let controller: AbortController
let mountedEditor: ReturnType<typeof createHeadlessEditor> | undefined

beforeAll(() => {
	const { window } = parseHTML('<html><body></body></html>')
	const localStorageStub = {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => void storage.set(key, value),
		removeItem: (key: string) => void storage.delete(key),
	}
	Object.defineProperty(window, 'localStorage', { value: localStorageStub, configurable: true })
	const getComputedStyleStub =
		typeof window.getComputedStyle === 'function'
			? window.getComputedStyle.bind(window)
			: (((el: Element) => ({
					overflowY: (el as HTMLElement).style?.overflowY ?? '',
					animationName: 'none',
				})) as unknown as typeof window.getComputedStyle)
	Object.assign(window, {
		getComputedStyle: getComputedStyleStub,
		requestAnimationFrame: (callback: FrameRequestCallback) => {
			callback(0)
			return 1
		},
		cancelAnimationFrame: () => {},
	})
	Object.assign(globalThis, {
		window,
		document: window.document,
		HTMLElement: window.HTMLElement,
		Node: window.Node,
		Element: window.Element,
		SVGElement: window.SVGElement ?? window.HTMLElement,
		MutationObserver: window.MutationObserver,
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		getComputedStyle: getComputedStyleStub,
		requestAnimationFrame: window.requestAnimationFrame,
		cancelAnimationFrame: window.cancelAnimationFrame,
		IS_REACT_ACT_ENVIRONMENT: true,
	})
})

beforeEach(() => {
	storage.clear()
	clearDocumentReviews()
	resetStoryEditorOpenRequests()
	const pending = getDraftReviewRequest()
	if (pending) clearDraftReview(pending)
	mountedEditor = createHeadlessEditor()
	useEditorStore.setState({ workspaces: {}, geoEditDrafts: {}, editor: mountedEditor })
	useChatStore.setState({ isStreaming: false, safetyLevel: 3 })
	setSafetyLevelProvider(() => useChatStore.getState().safetyLevel)
	useWebMcpStore.setState({ enabled: true, externalQueriesEnabled: false, activities: [] })
	controller = new AbortController()
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})

afterEach(async () => {
	controller.abort()
	if (root) await act(() => root?.unmount())
	container.remove()
	mountedEditor?.destroy()
	mountedEditor = undefined
	clearDocumentReviews()
	const pending = getDraftReviewRequest()
	if (pending) clearDraftReview(pending)
	resetStoryEditorOpenRequests()
	useEditorStore.setState(originalEditor, true)
	useChatStore.setState(originalChat, true)
	useWebMcpStore.setState(originalBridge, true)
})

afterAll(() => {
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

describe('StoryEditorPanel preview semantics and scroll', () => {
	test('storyContentSignature ignores UI-only tab toggles while detecting any editable change', () => {
		const base = {
			title: 'Southern Ocean',
			summary: 'Expedition log',
			image: '',
			body: 'Opening paragraph.',
			presentation: { version: 1, layers: [] },
		}
		expect(storyContentSignature(base)).toBe(storyContentSignature({ ...base }))
		expect(storyContentSignature({ ...base, title: 'Southern Ocean 2' })).not.toBe(
			storyContentSignature(base),
		)
		expect(storyContentSignature({ ...base, summary: 'Edited summary' })).not.toBe(
			storyContentSignature(base),
		)
		expect(storyContentSignature({ ...base, body: 'Edited body.' })).not.toBe(
			storyContentSignature(base),
		)
	})

	test('scrollStoryPreviewContainer scrolls past Cover details to Preview and back to top', () => {
		const scroller = document.createElement('div')
		scroller.className = 'min-h-0 flex-1 overflow-y-auto'
		Object.defineProperty(scroller, 'scrollHeight', { value: 1200, configurable: true })
		Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true })
		scroller.scrollTop = 20
		const scrollCalls: Array<ScrollToOptions | undefined> = []
		scroller.scrollTo = ((options?: ScrollToOptions) => {
			scrollCalls.push(options)
			if (typeof options?.top === 'number') scroller.scrollTop = options.top
		}) as typeof scroller.scrollTo
		scroller.getBoundingClientRect = () =>
			({ top: 100, bottom: 600, left: 0, right: 400, width: 400, height: 500 }) as DOMRect

		const preview = document.createElement('div')
		preview.getBoundingClientRect = () =>
			({ top: 540, bottom: 900, left: 0, right: 400, width: 400, height: 360 }) as DOMRect
		scroller.append(preview)
		document.body.append(scroller)
		try {
			expect(scrollStoryPreviewContainer(preview, 'preview')).toBe(true)
			// 20 + (540 - 100) = 460px past Cover details directly to preview content.
			expect(scroller.scrollTop).toBe(460)
			expect(scrollCalls[0]).toEqual({ top: 460, behavior: 'instant' })

			expect(scrollStoryPreviewContainer(preview, 'top')).toBe(true)
			expect(scroller.scrollTop).toBe(0)
			expect(scrollCalls[1]).toEqual({ top: 0, behavior: 'instant' })
		} finally {
			scroller.remove()
		}
	})

	test('scrollStoryPreviewContainer falls back to scrollIntoView when no scrollable ancestor exists', () => {
		const preview = document.createElement('div')
		const calls: unknown[] = []
		preview.scrollIntoView = (arg?: boolean | ScrollIntoViewOptions) => calls.push(arg)
		document.body.append(preview)
		try {
			expect(scrollStoryPreviewContainer(preview, 'preview')).toBe(true)
			expect(calls).toEqual([{ behavior: 'instant', block: 'start' }])
		} finally {
			preview.remove()
		}
	})

	test('mounted StoryEditorPanel switches to Preview, scrolls past Cover details, and allows immediate write with the preview draftToken', async () => {
		const tools = createBrowserToolService(controller.signal, () => null)
		const call = async (name: string, args: Record<string, unknown> = {}) => {
			const tool = tools.find((item) => item.name === `earthly_${name}`)
			if (!tool) throw new Error(`Missing earthly_${name}`)
			return (await tool.execute(args)) as Record<string, unknown>
		}

		const list = await call('list_local_drafts')
		const created = await call('write_story_draft', {
			createNew: true,
			creationToken: list.creationToken,
			title: 'Antarctic Voyage',
			markdown: 'First draft narrative.',
		})
		expect(created.ok).toBe(true)
		const draftKey = String(created.draftKey)
		const beforePreview = readStoryDraft(draftKey, null)

		const preview = await call('preview_story_draft', {
			draftTarget: draftKey,
			draftToken: created.draftToken,
		})
		expect(preview).toMatchObject({ ok: true, view: 'story-preview', scrollTo: 'preview' })

		// Mount StoryEditorPanel right after preview_story_draft queues its open + preview requests.
		await act(() => {
			root?.render(
				<TooltipProvider>
					<EventStoreProvider eventStore={new EventStore()}>
						<AccountsProvider manager={new AccountManager()}>
							<StoryEditorPanel onClose={() => {}} onSave={() => {}} />
						</AccountsProvider>
					</EventStoreProvider>
				</TooltipProvider>,
			)
		})

		const previewTab = container.querySelector('[role="tab"][data-state="active"]')
		expect(previewTab?.textContent).toBe('Preview')
		expect(container.querySelector('[data-story-preview-content="true"]')).not.toBeNull()
		// Preview must not have mutated storage or dirtied the mounted form.
		expect(readStoryDraft(draftKey, null)).toEqual(beforePreview)

		// Now wire layout geometry on EntityPanelShell's scroll container and re-trigger preview scroll.
		const scroller = container.querySelector('.overflow-y-auto') as HTMLElement | null
		const previewEl = container.querySelector(
			'[data-story-preview-content="true"]',
		) as HTMLElement | null
		if (!scroller || !previewEl) throw new Error('Expected StoryEditorPanel scroll & preview nodes')
		Object.defineProperty(scroller, 'scrollHeight', { value: 1100, configurable: true })
		Object.defineProperty(scroller, 'clientHeight', { value: 500, configurable: true })
		scroller.scrollTop = 0
		scroller.getBoundingClientRect = () =>
			({ top: 80, bottom: 580, left: 0, right: 400, width: 400, height: 500 }) as DOMRect
		previewEl.getBoundingClientRect = () =>
			({
				top: 500 - scroller.scrollTop,
				bottom: 860 - scroller.scrollTop,
				left: 0,
				right: 400,
				width: 400,
				height: 360,
			}) as DOMRect

		// Immediate write using the exact draftToken from preview_story_draft must succeed cleanly!
		let updated!: Record<string, unknown>
		await act(async () => {
			updated = await call('write_story_draft', {
				draftTarget: draftKey,
				draftToken: preview.draftToken,
				markdown: 'Revised narrative right after preview.',
			})
		})
		expect(updated).toMatchObject({ ok: true, draftKey })
		expect(readStoryDraft(draftKey, null)?.content).toBe('Revised narrative right after preview.')

		// Subsequent preview scrolls directly to Preview (420px) and scrollTo:"top" scrolls back to 0.
		let previewAgain!: Record<string, unknown>
		await act(async () => {
			previewAgain = await call('preview_story_draft', {
				draftTarget: draftKey,
				draftToken: updated.draftToken,
			})
		})
		expect(previewAgain.ok).toBe(true)
		expect(scroller.scrollTop).toBe(420)

		await act(async () => {
			const top = await call('preview_story_draft', {
				draftTarget: draftKey,
				draftToken: previewAgain.draftToken,
				scrollTo: 'top',
			})
			expect(top).toMatchObject({ ok: true, scrollTo: 'top' })
		})
		expect(scroller.scrollTop).toBe(0)
	})
})
