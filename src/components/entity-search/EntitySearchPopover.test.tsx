import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { EntitySearchPopover } from './EntitySearchPopover'

const originalGlobals = new Map(
	['window', 'document', 'HTMLElement', 'Node', 'Element', 'SVGElement', 'ResizeObserver', 'IS_REACT_ACT_ENVIRONMENT'].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	),
)

let container: HTMLDivElement
let root: Root | undefined

beforeAll(() => {
	const { window } = parseHTML('<html><body></body></html>')
	Object.assign(globalThis, {
		window,
		document: window.document,
		HTMLElement: window.HTMLElement,
		Node: window.Node,
		Element: window.Element,
		SVGElement: window.SVGElement ?? window.HTMLElement,
		ResizeObserver: class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
		IS_REACT_ACT_ENVIRONMENT: true,
	})
})

beforeEach(() => {
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})

afterEach(async () => {
	if (root) await act(() => root?.unmount())
	container.remove()
})

afterAll(() => {
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

describe('EntitySearchPopover render stability', () => {
	test('mounting with searchMode="both" and inline entityTypes does not trigger an infinite render loop', async () => {
		let renderCount = 0

		function Harness() {
			renderCount += 1
			return (
				<EntitySearchPopover
					searchMode="both"
					entityTypes={['dataset', 'timemap', 'story']}
					onSelect={() => {}}
					placeholder="Search maps, time maps…"
				/>
			)
		}

		await act(() => {
			root?.render(<Harness />)
		})

		expect(renderCount).toBeLessThanOrEqual(3)
		expect(container.querySelector('input[placeholder="Search maps, time maps…"]')).not.toBeNull()
	})
})
