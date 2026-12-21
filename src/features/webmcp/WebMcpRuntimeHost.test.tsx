import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useChatStore } from '@/features/chat/store'
import { useEditorStore } from '@/features/geo-editor/store'
import { clearPendingDiffs } from '@/features/chat/safeEditing/pendingDiffStore'
import { clearDocumentReviews } from './documentReviews'
import { createBrowserToolService } from './service'
import { useWebMcpStore } from './state'
import { DesktopAgentActivity } from './WebMcpRuntimeHost'

const originalGlobals = new Map(
	['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	),
)
const originalBridge = useWebMcpStore.getState()
const originalEditor = useEditorStore.getState()
const originalChat = useChatStore.getState()

let container: HTMLDivElement
let root: Root | undefined
let controller: AbortController

beforeAll(() => {
	const { window } = parseHTML('<html><body></body></html>')
	Object.assign(globalThis, {
		window,
		document: window.document,
		HTMLElement: window.HTMLElement,
		Node: window.Node,
		IS_REACT_ACT_ENVIRONMENT: true,
	})
})

beforeEach(() => {
	clearPendingDiffs()
	clearDocumentReviews()
	useChatStore.setState({ isStreaming: false })
	useWebMcpStore.setState({
		enabled: true,
		status: 'ready',
		panelOpen: true,
		activities: [{ id: 'a1', tool: 'earthly_get_map', status: 'finished' }],
	})
	controller = new AbortController()
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})

afterEach(async () => {
	controller.abort()
	if (root) await act(() => root?.unmount())
	container.remove()
	clearPendingDiffs()
	clearDocumentReviews()
	useWebMcpStore.setState(originalBridge, true)
	useEditorStore.setState(originalEditor, true)
	useChatStore.setState(originalChat, true)
})

afterAll(() => {
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

describe('DesktopAgentActivity WebMCP drawer control', () => {
	test('earthly_set_activity_panel collapses and reopens the rendered Desktop agent activity drawer', async () => {
		const tools = createBrowserToolService(controller.signal, () => null)
		const setActivityPanel = tools.find((tool) => tool.name === 'earthly_set_activity_panel')
		if (!setActivityPanel) throw new Error('Missing earthly_set_activity_panel tool')

		await act(() => {
			root?.render(
				<TooltipProvider>
					<DesktopAgentActivity />
				</TooltipProvider>,
			)
		})
		expect(container.querySelector('aside[aria-label="Desktop agent activity"]')).not.toBeNull()

		await act(async () => {
			const res = await setActivityPanel.execute({ open: false })
			expect(res).toEqual({ ok: true, open: false, sideEffectsApplied: false })
		})
		expect(container.querySelector('aside[aria-label="Desktop agent activity"]')).toBeNull()
		expect(container.querySelector('button[aria-label="Desktop agent"]')).not.toBeNull()

		await act(async () => {
			const res = await setActivityPanel.execute({ open: true })
			expect(res).toEqual({ ok: true, open: true, sideEffectsApplied: false })
		})
		expect(container.querySelector('aside[aria-label="Desktop agent activity"]')).not.toBeNull()
	})
})
