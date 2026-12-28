import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { parseHTML } from 'linkedom'
import { finalizeEvent, generateSecretKey, getPublicKey } from 'nostr-tools'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type {
	MapPresentationLayerV1,
	MapPresentationV1,
	StoryViewBlockV1,
} from '@/lib/map-presentation'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { eventStore } from '@/lib/nostr/store'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map'
import {
	StoryViewBlockEditor,
	StoryViewLayersContext,
	StoryViewTimeMapsContext,
	TimeMapStepSelector,
} from './StoryViewBlockEditor'
import {
	acceptPresentationEdit,
	updatePresentationTimeMapLayerTarget,
} from './storyViewEditing'

const originalGlobals = new Map(
	['window', 'document', 'HTMLElement', 'Node', 'IS_REACT_ACT_ENVIRONMENT'].map(
		(key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const,
	),
)
let container: HTMLDivElement
let root: Root
let saved: StoryViewBlockV1[]
const view: StoryViewBlockV1 = {
	version: 1,
	type: 'view',
	id: 'front-view',
	title: 'The line freezes',
	caption: 'Before the offensive',
	display: 'both',
	layers: { front: { visible: true, opacityMultiplier: 0.4, style: { strokeColor: '#225577' } } },
}
const layer: MapPresentationLayerV1 = {
	id: 'front',
	source: `37515:${'a'.repeat(64)}:western-front`,
	visible: false,
	opacityMultiplier: 1,
}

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
	saved = []
	container = document.createElement('div')
	document.body.append(container)
	root = createRoot(container)
})
afterEach(async () => {
	await act(() => root.unmount())
	container.remove()
})
afterAll(() => {
	for (const [key, descriptor] of originalGlobals) {
		if (descriptor) Object.defineProperty(globalThis, key, descriptor)
		else Reflect.deleteProperty(globalThis, key)
	}
})

function Harness({
	initial = view,
	layers = [layer],
	editable = true,
	timeMaps = new Map<string, TimeMapContentV1>(),
}: {
	initial?: StoryViewBlockV1
	layers?: readonly MapPresentationLayerV1[]
	editable?: boolean
	timeMaps?: ReadonlyMap<string, TimeMapContentV1>
}) {
	const [current, setCurrent] = useState(initial)
	return (
		<StoryViewLayersContext.Provider value={layers}>
			<StoryViewTimeMapsContext.Provider value={timeMaps}>
				<StoryViewBlockEditor
					view={current}
					editable={editable}
					canMoveUp
					canMoveDown
					onChange={(next) => {
						saved.push(next)
						setCurrent(next)
					}}
					onCapture={() => ({
						camera: { center: [4.4, 49.6], zoom: 7 },
						layers: { front: { visible: false } },
					})}
					onActivate={() => {}}
				/>
			</StoryViewTimeMapsContext.Provider>
		</StoryViewLayersContext.Provider>
	)
}

async function render(props: Parameters<typeof Harness>[0] = {}) {
	await act(() => root.render(<Harness {...props} />))
}
function button(name: string) {
	const result = Array.from(container.querySelectorAll('button')).find(
		(candidate) =>
			candidate.textContent?.trim() === name || candidate.getAttribute('aria-label') === name,
	)
	if (!result) throw new Error(`Missing button: ${name}`)
	return result
}
async function click(name: string) {
	await act(() => button(name).click())
}
function select(label: string) {
	const result = Array.from(container.querySelectorAll('label'))
		.find((candidate) => candidate.querySelector('span')?.textContent === label)
		?.querySelector('select')
	if (!result) throw new Error(`Missing select: ${label}`)
	return result
}
async function choose(label: string, value: string) {
	await act(() => {
		const field = select(label)
		for (const option of Array.from(field.options)) option.removeAttribute('selected')
		field.querySelector(`option[value="${value}"]`)?.setAttribute('selected', '')
		field.dispatchEvent(new window.Event('change', { bubbles: true }))
	})
}

describe('manual Story view controls', () => {
	test('opens current stable layers without materializing inherited values or changing the body', async () => {
		await render()
		await click('Camera and layers')
		expect(container.textContent).toContain('front')
		expect(container.textContent).toContain('Use the preceding main-map cue or opening camera.')
		expect(select('Visibility').value).toBe('show')
		expect(saved).toHaveLength(0)
		await render({ layers: [layer, { ...layer, id: 'battles' }] })
		expect(
			Array.from(container.querySelectorAll('legend')).map((legend) => legend.textContent),
		).toContain('battles')
		expect(saved).toHaveLength(0)
	})

	test('changes cue/figure/both and makes figure-only behavior explicit', async () => {
		await render()
		await choose('Display', 'figure')
		expect(saved.at(-1)?.display).toBe('figure')
		expect(container.textContent).toContain('does not change the main map or later views')
		expect(button('Preview figure')).toBeDefined()
		await choose('Display', 'cue')
		expect(saved.at(-1)?.display).toBe('cue')
		await choose('Display', 'both')
		expect(saved.at(-1)?.display).toBe('both')
		expect(saved.at(-1)?.caption).toBe(view.caption)
	})

	test('visibility and style inheritance remove only those sparse keys', async () => {
		await render()
		await click('Camera and layers')
		await choose('Visibility', 'inherit')
		expect(saved.at(-1)?.layers?.front).toEqual({
			opacityMultiplier: 0.4,
			style: { strokeColor: '#225577' },
		})
		await click('Style overrides · 1')
		expect(container.textContent).toContain('Point radius')
		expect(container.textContent).toContain('Display icon')
		await choose('Line dash', 'dashed')
		expect(saved.at(-1)?.layers?.front?.style).toEqual({
			strokeColor: '#225577',
			lineDash: 'dashed',
		})
		await click('Inherit styling')
		expect(saved.at(-1)?.layers?.front).toEqual({ opacityMultiplier: 0.4 })
		await click('Inherit all layer settings')
		expect(saved.at(-1)).not.toHaveProperty('layers')
	})

	test('captures and clears camera without losing caption, identity or unrelated layer changes', async () => {
		await render()
		await click('Capture current map')
		expect(saved.at(-1)?.camera).toEqual({ center: [4.4, 49.6], zoom: 7 })
		await click('Camera and layers')
		expect(container.textContent).toContain('Longitude')
		expect(container.textContent).toContain('Bearing')
		await click('Inherit camera')
		expect(saved.at(-1)).not.toHaveProperty('camera')
		expect(saved.at(-1)?.layers).toEqual({ front: { visible: false } })
		expect(saved.at(-1)?.id).toBe(view.id)
		expect(saved.at(-1)?.caption).toBe(view.caption)
	})

	test('retains orphaned layer changes with an explanation instead of silently dropping them', async () => {
		await render({ layers: [] })
		await click('Camera and layers')
		expect(container.textContent).toContain('missing from the opening map')
		expect(select('Visibility').value).toBe('show')
		expect(saved).toHaveLength(0)
	})

	test('read-only blocks expose inspection but not mutation actions', async () => {
		await render({ editable: false })
		await click('Camera and layers')
		expect(select('Display').disabled).toBe(true)
		expect(select('Visibility').disabled).toBe(true)
		expect(container.querySelector('button[aria-label="Remove Story view"]')).toBeNull()
		expect(container.querySelector('button[aria-label="Move Story view up"]')).toBeNull()
		expect(container.textContent).not.toContain('Capture current map')
	})

	test('populates a Time Map step dropdown for 37528 layers and patches at, latest, step, and inherit', async () => {
		const PK = 'a'.repeat(64)
		const tmSource = `${TIME_MAP_KIND}:${PK}:cuba-crisis-2026` as const
		const snap1 = `${GEO_EVENT_KIND}:${PK}:cuba-jan` as const
		const snap2 = `${GEO_EVENT_KIND}:${PK}:cuba-dec` as const
		const tmLayer: MapPresentationLayerV1 = {
			id: 'cuba-tm',
			source: tmSource,
			at: '2026-01-03',
			visible: true,
			opacityMultiplier: 1,
		}
		const tmContent: TimeMapContentV1 = {
			modelVersion: MODEL_VERSION,
			version: 1,
			title: 'Cuba Crisis 2026',
			defaultLanding: 'latest',
			steps: [
				{
					id: 'phase-2',
					at: '2026-12-27',
					label: 'Guantánamo Standoff',
					layers: [{ id: 's2', source: snap2, visible: true, opacityMultiplier: 1 }],
					content: '',
				},
				{
					id: 'phase-1',
					at: '2026-01-03',
					label: 'Caracas Opening',
					layers: [{ id: 's1', source: snap1, visible: true, opacityMultiplier: 1 }],
					content: '',
				},
			],
		}
		const tmView: StoryViewBlockV1 = {
			version: 1,
			type: 'view',
			id: 'cuba-ch2',
			title: 'Chapter 2',
			display: 'cue',
		}

		await render({
			initial: tmView,
			layers: [tmLayer],
			timeMaps: new Map([[tmSource, tmContent]]),
		})
		await click('Camera and layers')
		expect(container.textContent).toContain('Time Map · Cuba Crisis 2026')

		const stepSelect = select('Time Map step')
		const optionLabels = Array.from(stepSelect.options).map((option) => option.textContent)
		expect(optionLabels).toContain('Latest')
		expect(optionLabels).toContain('First')
		expect(optionLabels).toContain('Jan 3, 2026 · Caracas Opening')
		expect(optionLabels).toContain('Dec 27, 2026 · Guantánamo Standoff')

		// Choose a specific chronological step by date (`at`)
		await choose('Time Map step', 'at:2026-12-27')
		expect(saved.at(-1)?.layers?.['cuba-tm']).toEqual({ at: '2026-12-27' })

		// Switch to Latest
		await choose('Time Map step', 'at:latest')
		expect(saved.at(-1)?.layers?.['cuba-tm']).toEqual({ at: 'latest' })

		// Switch to step ID (`step`) — clears `at`
		await choose('Time Map step', 'step:phase-2')
		expect(saved.at(-1)?.layers?.['cuba-tm']).toEqual({ step: 'phase-2' })

		// Inherit cleans out the patch completely
		await choose('Time Map step', '')
		expect(saved.at(-1)).not.toHaveProperty('layers')
	})

	test('does not render Time Map step selector for ordinary 37515 Map layers', async () => {
		await render()
		await click('Camera and layers')
		expect(container.textContent).not.toContain('Time Map step')
	})

	test('TimeMapStepSelector supports presentation-layer mode for opening Story presentations', async () => {
		const PK = 'a'.repeat(64)
		const tmSource = `${TIME_MAP_KIND}:${PK}:cuba-crisis-2026` as const
		const snap1 = `${GEO_EVENT_KIND}:${PK}:cuba-jan` as const
		const tmContent: TimeMapContentV1 = {
			modelVersion: MODEL_VERSION,
			version: 1,
			title: 'Cuba Crisis 2026',
			defaultLanding: 'latest',
			steps: [
				{
					id: 'phase-1',
					at: '2026-01-03',
					label: 'Caracas Opening',
					layers: [{ id: 's1', source: snap1, visible: true, opacityMultiplier: 1 }],
					content: '',
				},
			],
		}
		let presentation: MapPresentationV1 = {
			version: 1,
			layers: [{ id: 'cuba', source: tmSource, visible: true, opacityMultiplier: 1 }],
		}

		function PresentationHarness() {
			const [current, setCurrent] = useState<MapPresentationV1>(presentation)
			return (
				<TimeMapStepSelector
					mode="presentation-layer"
					value={current.layers[0]}
					timeMap={tmContent}
					onChange={(target) => {
						const candidate = updatePresentationTimeMapLayerTarget(current, 'cuba', target)
						const accepted = acceptPresentationEdit(candidate)
						if (!accepted) return false
						presentation = accepted
						setCurrent(accepted)
						return true
					}}
				/>
			)
		}

		await act(() => root.render(<PresentationHarness />))
		await choose('Time Map step', 'at:2026-01-03')
		expect(presentation.layers[0]?.at).toBe('2026-01-03')
		await choose('Time Map step', '')
		expect(presentation.layers[0]?.at).toBeUndefined()
		expect(presentation.layers[0]?.step).toBeUndefined()
	})

	test('reads loaded 37528 Time Maps reactively from eventStore when no context map is supplied', async () => {
		const sk = generateSecretKey()
		const PK = getPublicKey(sk)
		const tmSource = `${TIME_MAP_KIND}:${PK}:store-series` as const
		const snap1 = `${GEO_EVENT_KIND}:${PK}:store-snap-1` as const
		const tmContent: TimeMapContentV1 = {
			modelVersion: MODEL_VERSION,
			version: 1,
			title: 'Store Loaded Series',
			steps: [
				{
					id: 'step-1',
					at: '2026-05-01',
					label: 'May Snapshot',
					layers: [{ id: 's1', source: snap1, visible: true, opacityMultiplier: 1 }],
					content: '',
				},
			],
		}
		const signed = finalizeEvent(
			{
				kind: TIME_MAP_KIND,
				created_at: 1_780_000_000,
				tags: [['d', 'store-series']],
				content: JSON.stringify(tmContent),
			},
			sk,
		)
		eventStore.add(signed)
		const tmLayer: MapPresentationLayerV1 = {
			id: 'store-tm',
			source: tmSource,
			visible: true,
			opacityMultiplier: 1,
		}
		const tmView: StoryViewBlockV1 = {
			version: 1,
			type: 'view',
			id: 'store-view',
			title: 'Store view',
			display: 'cue',
		}

		try {
			await act(() =>
				root.render(
					<StoryViewLayersContext.Provider value={[tmLayer]}>
						<StoryViewBlockEditor
							view={tmView}
							editable
							onChange={(next) => {
								saved.push(next)
							}}
						/>
					</StoryViewLayersContext.Provider>,
				),
			)
			await click('Camera and layers')
			expect(container.textContent).toContain('Time Map · Store Loaded Series')
			await choose('Time Map step', 'at:2026-05-01')
			expect(saved.at(-1)?.layers?.['store-tm']).toEqual({ at: '2026-05-01' })
		} finally {
			await act(() => {
				eventStore.remove(signed.id)
			})
		}
	})
})
