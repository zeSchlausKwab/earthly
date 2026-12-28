import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { EventStore } from 'applesauce-core'
import { castEvent } from 'applesauce-core/casts'
import type { FeatureCollection } from 'geojson'
import { parseHTML } from 'linkedom'
import { finalizeEvent, generateSecretKey, getPublicKey, type EventTemplate } from 'nostr-tools'
import { act, useState } from 'react'
import type { Root } from 'react-dom/client'
import { DEFAULT_FILTER_STATE, type FilterState } from '@/components/data-filter/types'
import { useFilterState } from '@/components/data-filter/useFilterState'
import { useSortedFilteredItems } from '@/components/data-filter/useSortedFilteredItems'
import { createDatasetFilterConfig, storyFilterConfig } from '@/components/entity-search/types'
import { useEntitySearch } from '@/components/entity-search/useEntitySearch'
import { buildRelaySearchQuery } from '@/components/entity-search/useRelayEntitySearch'
import { Article, ArticleFactory } from '@/lib/nostr/article'
import { GeoDataset, GeoDatasetFactory } from '@/lib/nostr/geo-event'
import { GroupFactory } from '@/lib/nostr/group'
import {
	EARTHLY_ROLE_NAMESPACE,
	EARTHLY_TOPIC_NAMESPACE,
	EARTHLY_TOPIC_VOCAB,
	ISO_COUNTRY_NAMESPACE,
	isSnapshotDataset,
} from '@/lib/nostr/tags'
import { TemporalSightingFactory } from '@/lib/nostr/temporal-sighting'
import { buildSearchString } from '@/lib/search'
import { EntityTaxonomyChips } from './EntityTaxonomyChips'
import { EntityTaxonomyPicker } from './EntityTaxonomyPicker'
import { TaxonomyFilterBar } from './TaxonomyFilterBar'
import {
	DEFAULT_TAXONOMY_FILTER,
	EMPTY_TAXONOMY_SELECTION,
	MAP_TAXONOMY_CUSTOM_PROP,
	matchesTaxonomyFilter,
	readMapDraftTaxonomy,
	readTaxonomyFilterFromSearchParams,
	resetSharedTaxonomyFilterForTests,
	stripInternalMapTaxonomyProp,
	toSearchQueryTaxonomy,
	toggleSharedTaxonomyHashtag,
	toggleSharedTaxonomyRegion,
	toggleSharedTaxonomyTopic,
	writeMapDraftTaxonomy,
	writeTaxonomyFilterToSearchParams,
	type TaxonomyFilterValue,
	type TaxonomySelection,
} from './taxonomyState'

const originalGlobals = new Map(
	[
		'window',
		'document',
		'HTMLElement',
		'HTMLInputElement',
		'Node',
		'Element',
		'SVGElement',
		'Event',
		'KeyboardEvent',
		'IS_REACT_ACT_ENVIRONMENT',
	].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const),
)

let container: HTMLDivElement
let root: Root | undefined
let createRootFn: typeof import('react-dom/client').createRoot

const secretKey = generateSecretKey()
const pubkey = getPublicKey(secretKey)
const signer = {
	getPublicKey: async () => pubkey,
	signEvent: async (tpl: EventTemplate) => finalizeEvent(tpl, secretKey),
}
const signEvent = async (tpl: EventTemplate) => finalizeEvent(tpl, secretKey)

const SAMPLE_FC: FeatureCollection = {
	type: 'FeatureCollection',
	features: [
		{
			type: 'Feature',
			id: 'pt-1',
			geometry: { type: 'Point', coordinates: [-82.3666, 23.1136] },
			properties: { name: 'Havana' },
		},
	],
}

function focusElement(target: HTMLElement) {
	target.focus?.()
	target.dispatchEvent(new window.Event('focusin', { bubbles: true }))
	target.dispatchEvent(new window.Event('focus', { bubbles: false }))
}

function setInputValue(input: HTMLInputElement, value: string) {
	focusElement(input)
	const tracker = (input as unknown as { _valueTracker?: { setValue: (v: string) => void } })
		._valueTracker
	const previous = input.value
	input.value = value
	tracker?.setValue(previous === value ? '' : previous)
	input.dispatchEvent(new window.Event('input', { bubbles: true }))
	input.dispatchEvent(new window.Event('change', { bubbles: true }))
	input.dispatchEvent(new window.Event('keyup', { bubbles: true }))
}

function getAttrCaseInsensitive(el: Element, name: string): string | null {
	return el.getAttribute(name) ?? el.getAttribute(name.toLowerCase()) ??
		Array.from(el.attributes).find((attr) => attr.name.toLowerCase() === name.toLowerCase())?.value ??
		null
}

function dispatchKeyDown(
	target: HTMLElement,
	props: { key: string; isComposing?: boolean; keyCode?: number },
) {
	focusElement(target)
	const event = new window.Event('keydown', { bubbles: true, cancelable: true })
	Object.assign(event, props)
	target.dispatchEvent(event)
}

beforeAll(async () => {
	const { window } = parseHTML('<!doctype html><html><body></body></html>')
	// When react-dom/client initializes before a DOM exists (e.g. shared bun test
	// process), ChangeEventPlugin uses the legacy focusin/selectionchange fallback
	// which calls IE-era attachEvent/detachEvent on the focused input.
	if (!('oninput' in window.document)) {
		Object.defineProperty(window.document, 'oninput', { value: null, configurable: true })
	}
	const inputProto = window.HTMLInputElement.prototype as unknown as Record<string, unknown>
	if (typeof inputProto.attachEvent !== 'function') {
		inputProto.attachEvent = () => {}
		inputProto.detachEvent = () => {}
	}
	Object.assign(globalThis, {
		window,
		document: window.document,
		HTMLElement: window.HTMLElement,
		HTMLInputElement: window.HTMLInputElement,
		Node: window.Node,
		Element: window.Element,
		SVGElement: window.SVGElement ?? window.HTMLElement,
		Event: window.Event,
		KeyboardEvent: window.KeyboardEvent,
		IS_REACT_ACT_ENVIRONMENT: true,
	})
	;({ createRoot: createRootFn } = await import('react-dom/client'))
})

beforeEach(() => {
	resetSharedTaxonomyFilterForTests()
	container = document.createElement('div')
	document.body.append(container)
	root = createRootFn(container)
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

describe('EntityTaxonomyPicker', () => {
	test('renders all EARTHLY_TOPIC_VOCAB toggles, region/hashtag labels, datalist autocomplete, and updates selection', async () => {
		let latest: TaxonomySelection = EMPTY_TAXONOMY_SELECTION

		function Harness() {
			const [value, setValue] = useState<TaxonomySelection>(EMPTY_TAXONOMY_SELECTION)
			return (
				<EntityTaxonomyPicker
					idPrefix="test-tax"
					value={value}
					suggestedHashtags={['cuba', 'caribbean', 'energy-grid']}
					onChange={(next) => {
						latest = next
						setValue(next)
					}}
				/>
			)
		}

		await act(() => {
			root?.render(<Harness />)
		})

		// Every structured topic renders as a native <button type="button" aria-pressed>
		const topicButtons = Array.from(container.querySelectorAll('button[aria-pressed]'))
		expect(topicButtons.length).toBe(EARTHLY_TOPIC_VOCAB.length)
		for (const button of topicButtons) {
			expect(button.getAttribute('type')).toBe('button')
			expect(button.getAttribute('aria-pressed')).toBe('false')
		}

		// Toggle Geopolitics + OSINT
		const geopoliticsBtn = topicButtons.find((btn) => btn.textContent?.includes('Geopolitics'))
		const osintBtn = topicButtons.find((btn) => btn.textContent?.includes('OSINT'))
		expect(geopoliticsBtn).toBeDefined()
		expect(osintBtn).toBeDefined()

		await act(() => {
			geopoliticsBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		await act(() => {
			osintBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(latest.topics).toEqual(['geopolitics', 'osint'])
		expect(geopoliticsBtn?.getAttribute('aria-pressed')).toBe('true')

		// Verify explicit label htmlFor + id, non-prose input attributes, and <datalist>
		const regionInput = container.querySelector('#test-tax-region-input') as HTMLInputElement
		const regionLabel = container.querySelector('label[for="test-tax-region-input"]')
		const hashtagInput = container.querySelector('#test-tax-hashtag-input') as HTMLInputElement
		const hashtagLabel = container.querySelector('label[for="test-tax-hashtag-input"]')
		expect(regionInput).not.toBeNull()
		expect(regionLabel).not.toBeNull()
		expect(hashtagInput).not.toBeNull()
		expect(hashtagLabel).not.toBeNull()

		expect(getAttrCaseInsensitive(regionInput, 'autocorrect')).toBe('off')
		expect(getAttrCaseInsensitive(regionInput, 'autocapitalize')).toBe('none')
		expect(getAttrCaseInsensitive(regionInput, 'spellcheck')).toBe('false')
		expect(getAttrCaseInsensitive(hashtagInput, 'autocorrect')).toBe('off')
		expect(getAttrCaseInsensitive(hashtagInput, 'autocapitalize')).toBe('none')
		expect(getAttrCaseInsensitive(hashtagInput, 'spellcheck')).toBe('false')

		const regionList = container.querySelector(`#${regionInput.getAttribute('list')}`)
		const hashtagList = container.querySelector(`#${hashtagInput.getAttribute('list')}`)
		expect(regionList?.querySelectorAll('option').length).toBeGreaterThan(20)
		expect(
			Array.from(hashtagList?.querySelectorAll('option') ?? []).map((opt) =>
				opt.getAttribute('value'),
			),
		).toEqual(['cuba', 'caribbean', 'energy-grid'])

		// Add ISO-3166-1 region (lowercase normalized to uppercase)
		await act(() => {
			setInputValue(regionInput, 'cu')
		})
		const addRegionBtn = regionInput.parentElement?.querySelector('button[type="button"]')
		await act(() => {
			addRegionBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(latest.regions).toEqual(['CU'])

		// Add #t hashtag normalized via normalizeHashtag
		await act(() => {
			setInputValue(hashtagInput, '#Energy Grid!!')
		})
		const addTagBtn = hashtagInput.parentElement?.querySelector('button[type="button"]')
		await act(() => {
			addTagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(latest.hashtags).toEqual(['energy-grid'])

		// Remove buttons carry explicit accessible names
		const removeTagBtn = container.querySelector('button[aria-label="Remove tag #energy-grid"]')
		const removeRegionBtn = container.querySelector('button[aria-label="Remove region CU"]')
		expect(removeTagBtn?.getAttribute('type')).toBe('button')
		expect(removeRegionBtn?.getAttribute('type')).toBe('button')

		await act(() => {
			removeTagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(latest.hashtags).toEqual([])
	})

	test('rejects duplicate hashtags, invalid regions, and TAX-01 controlled-label collisions with inline errors', async () => {
		let latest: TaxonomySelection = {
			topics: ['geopolitics'],
			regions: ['CU'],
			hashtags: ['cuba'],
		}

		function Harness() {
			const [value, setValue] = useState<TaxonomySelection>(latest)
			return (
				<EntityTaxonomyPicker
					idPrefix="err-tax"
					value={value}
					onChange={(next) => {
						latest = next
						setValue(next)
					}}
				/>
			)
		}

		await act(() => {
			root?.render(<Harness />)
		})

		const regionInput = container.querySelector('#err-tax-region-input') as HTMLInputElement
		const addRegionBtn = regionInput.parentElement?.querySelector('button[type="button"]')
		const hashtagInput = container.querySelector('#err-tax-hashtag-input') as HTMLInputElement
		const addTagBtn = hashtagInput.parentElement?.querySelector('button[type="button"]')

		// Invalid region code
		await act(() => {
			setInputValue(regionInput, 'INVALID99')
		})
		await act(() => {
			addRegionBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(regionInput.getAttribute('aria-invalid')).toBe('true')
		expect(container.querySelector('#err-tax-region-error')?.textContent).toContain('ISO-3166-1')

		// Duplicate hashtag
		await act(() => {
			setInputValue(hashtagInput, '#Cuba')
		})
		await act(() => {
			addTagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(hashtagInput.getAttribute('aria-invalid')).toBe('true')
		expect(container.querySelector('#err-tax-hashtag-error')?.textContent).toContain('already added')

		// Controlled topic collision
		await act(() => {
			setInputValue(hashtagInput, 'geopolitics')
		})
		await act(() => {
			addTagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(container.querySelector('#err-tax-hashtag-error')?.textContent).toContain('Topic')

		// Controlled region collision
		await act(() => {
			setInputValue(hashtagInput, 'cu')
		})
		await act(() => {
			addTagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(container.querySelector('#err-tax-hashtag-error')?.textContent).toContain('CU')

		// Controlled role collision
		await act(() => {
			setInputValue(hashtagInput, 'snapshot')
		})
		await act(() => {
			addTagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(container.querySelector('#err-tax-hashtag-error')?.textContent).toContain('role')
		expect(latest.hashtags).toEqual(['cuba'])
	})

	test('ignores Enter during IME composition (isComposing / keyCode 229) and commits on normal Enter', async () => {
		let latest: TaxonomySelection = EMPTY_TAXONOMY_SELECTION

		function Harness() {
			const [value, setValue] = useState<TaxonomySelection>(EMPTY_TAXONOMY_SELECTION)
			return (
				<EntityTaxonomyPicker
					idPrefix="ime-tax"
					value={value}
					onChange={(next) => {
						latest = next
						setValue(next)
					}}
				/>
			)
		}

		await act(() => {
			root?.render(<Harness />)
		})

		const hashtagInput = container.querySelector('#ime-tax-hashtag-input') as HTMLInputElement
		await act(() => {
			setInputValue(hashtagInput, 'havana')
		})

		// Simulated IME confirming Enter (isComposing: true) must NOT add the tag
		await act(() => {
			dispatchKeyDown(hashtagInput, { key: 'Enter', isComposing: true })
		})
		expect(latest.hashtags).toEqual([])

		// Safari fallback keyCode 229 must ALSO NOT add the tag
		await act(() => {
			dispatchKeyDown(hashtagInput, { key: 'Enter', isComposing: false, keyCode: 229 })
		})
		expect(latest.hashtags).toEqual([])

		// Normal Enter commits cleanly
		await act(() => {
			dispatchKeyDown(hashtagInput, { key: 'Enter', isComposing: false, keyCode: 13 })
		})
		expect(latest.hashtags).toEqual(['havana'])
	})
})

describe('EntityTaxonomyChips', () => {
	test('renders clickable filter buttons when callbacks are supplied and static spans otherwise', async () => {
		const clicks: string[] = []

		await act(() => {
			root?.render(
				<div>
					<div id="interactive">
						<EntityTaxonomyChips
							topics={['geopolitics']}
							regions={['CU']}
							hashtags={['caribbean']}
							roles={['snapshot']}
							showRoles
							activeTopics={['geopolitics']}
							onSelectTopic={(t) => clicks.push(`topic:${t}`)}
							onSelectRegion={(r) => clicks.push(`region:${r}`)}
							onSelectTag={(h) => clicks.push(`tag:${h}`)}
						/>
					</div>
					<div id="static">
						<EntityTaxonomyChips
							topics={['energy']}
							regions={['DE']}
							hashtags={['grid', 'solar', 'wind']}
							maxItems={3}
						/>
					</div>
				</div>,
			)
		})

		const interactive = container.querySelector('#interactive')!
		const topicBtn = interactive.querySelector('button[aria-label="Filter by topic Geopolitics"]')
		const regionBtn = interactive.querySelector('button[aria-label*="CU"]')
		const tagBtn = interactive.querySelector('button[aria-label="Filter by tag #caribbean"]')
		expect(topicBtn?.getAttribute('aria-pressed')).toBe('true')
		expect(regionBtn?.getAttribute('type')).toBe('button')
		expect(tagBtn?.getAttribute('type')).toBe('button')
		expect(interactive.textContent).toContain('Snapshot')

		await act(() => {
			topicBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
			regionBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
			tagBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(clicks).toEqual(['topic:geopolitics', 'region:CU', 'tag:caribbean'])

		const staticSection = container.querySelector('#static')!
		expect(staticSection.querySelectorAll('button').length).toBe(0)
		expect(staticSection.textContent).toContain('+2')
	})
})

describe('TaxonomyFilterBar, URL sync, snapshot collapsing & relay search query', () => {
	test('wraps controls in <search>, toggles topics/snapshots, and round-trips URL query params', async () => {
		let state: TaxonomyFilterValue = DEFAULT_TAXONOMY_FILTER

		function Harness() {
			const [value, setValue] = useState<TaxonomyFilterValue>(DEFAULT_TAXONOMY_FILTER)
			return (
				<TaxonomyFilterBar
					idPrefix="bar"
					value={value}
					showSnapshotToggle
					hiddenSnapshotCount={3}
					suggestedHashtags={['cuba', 'guantanamo']}
					onTopicsChange={(topics) => {
						const next = { ...value, topics }
						state = next
						setValue(next)
					}}
					onRegionsChange={(regions) => {
						const next = { ...value, regions }
						state = next
						setValue(next)
					}}
					onHashtagsChange={(hashtags) => {
						const next = { ...value, hashtags }
						state = next
						setValue(next)
					}}
					onIncludeSnapshotsChange={(includeSnapshots) => {
						const next = { ...value, includeSnapshots }
						state = next
						setValue(next)
					}}
				/>
			)
		}

		await act(() => {
			root?.render(<Harness />)
		})

		const searchLandmark = container.querySelector('search')
		expect(searchLandmark).not.toBeNull()

		const snapshotCheckbox = container.querySelector(
			'#bar-include-snapshots',
		) as HTMLInputElement
		const snapshotLabel = container.querySelector('label[for="bar-include-snapshots"]')
		expect(snapshotCheckbox?.type).toBe('checkbox')
		expect(snapshotCheckbox?.checked).toBe(false)
		expect(snapshotLabel?.textContent).toContain('Include snapshots (3)')

		await act(() => {
			snapshotCheckbox.checked = true
			snapshotCheckbox.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(state.includeSnapshots).toBe(true)

		// Expand topics & tags drawer
		const expandBtn = container.querySelector('button[aria-controls="bar-panel"]')
		await act(() => {
			expandBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		const conflictBtn = Array.from(container.querySelectorAll('#bar-panel button[aria-pressed]')).find(
			(btn) => btn.textContent?.includes('Conflict'),
		)
		await act(() => {
			conflictBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(state.topics).toEqual(['conflict'])

		// URL query param round-trip
		const params = new URLSearchParams('?other=keep')
		writeTaxonomyFilterToSearchParams(params, {
			topics: ['geopolitics', 'conflict'],
			regions: ['CU'],
			hashtags: ['cuba'],
			includeSnapshots: true,
		})
		expect(params.get('other')).toBe('keep')
		expect(params.getAll('topic')).toEqual(['geopolitics', 'conflict'])
		expect(params.getAll('region')).toEqual(['CU'])
		expect(params.getAll('tag')).toEqual(['cuba'])
		expect(params.get('snapshots')).toBe('1')

		expect(readTaxonomyFilterFromSearchParams(params)).toEqual({
			topics: ['geopolitics', 'conflict'],
			regions: ['CU'],
			hashtags: ['cuba'],
			includeSnapshots: true,
		})

		// Comma-separated params also parse cleanly
		expect(
			readTaxonomyFilterFromSearchParams(
				new URLSearchParams('?topic=geopolitics,osint&region=cu,us&tag=Cuba,Energy%20Grid'),
			),
		).toEqual({
			topics: ['geopolitics', 'osint'],
			regions: ['CU', 'US'],
			hashtags: ['cuba', 'energy-grid'],
			includeSnapshots: false,
		})
	})

	test('collapses earthly:role/snapshot Maps by default and filters Maps/Stories by topic, region, and tag', async () => {
		const store = new EventStore()
		const normalMapEvent = await GeoDatasetFactory.create(SAMPLE_FC)
			.topics(['geopolitics', 'energy'])
			.regions(['CU'])
			.hashtags(['cuba', 'power-grid'])
			.sign(signer)
		const snapshotMapEvent = await GeoDatasetFactory.create(SAMPLE_FC)
			.topics(['geopolitics'])
			.regions(['CU'])
			.roles(['snapshot'])
			.hashtags(['cuba'])
			.sign(signer)
		const otherMapEvent = await GeoDatasetFactory.create(SAMPLE_FC)
			.topics(['nature'])
			.regions(['DE'])
			.hashtags(['alps'])
			.sign(signer)
		const storyEvent = await ArticleFactory.create({
			title: 'Cuba Power Grid Report',
			content: 'Detailed narrative.',
		})
			.topics(['geopolitics', 'energy'])
			.regions(['CU'])
			.hashtags(['cuba'])
			.sign(signEvent)

		expect(isSnapshotDataset(snapshotMapEvent)).toBe(true)
		expect(isSnapshotDataset(normalMapEvent)).toBe(false)

		const normalMap = castEvent(normalMapEvent, GeoDataset, store)
		const snapshotMap = castEvent(snapshotMapEvent, GeoDataset, store)
		const otherMap = castEvent(otherMapEvent, GeoDataset, store)
		const story = castEvent(storyEvent, Article, store)

		let latestDatasetFilterResult!: ReturnType<typeof useSortedFilteredItems<GeoDataset>>
		let latestEntitySearch!: ReturnType<typeof useEntitySearch>

		function FilterHarness({ filterState }: { filterState: FilterState }) {
			const datasetConfig = createDatasetFilterConfig((d) => d.dTag ?? 'Map')
			latestDatasetFilterResult = useSortedFilteredItems(
				[normalMap, snapshotMap, otherMap],
				datasetConfig,
				filterState,
			)
			latestEntitySearch = useEntitySearch({
				sources: {
					datasets: [normalMap, snapshotMap, otherMap],
					stories: [story],
				},
				entityTypes: ['dataset', 'story'],
				filterState,
				getDatasetName: (d) => d.dTag ?? 'Map',
			})
			return null
		}

		// Default: snapshot Map is collapsed out of view
		await act(() => {
			root?.render(<FilterHarness filterState={DEFAULT_FILTER_STATE} />)
		})
		expect(latestDatasetFilterResult.items.map((d) => d.id).sort()).toEqual(
			[normalMap.id, otherMap.id].sort(),
		)
		expect(latestDatasetFilterResult.hiddenSnapshotCount).toBe(1)
		expect(latestEntitySearch.results.map((r) => r.id)).not.toContain(snapshotMap.id)

		// Toggle includeSnapshots: true reveals the snapshot Map
		await act(() => {
			root?.render(
				<FilterHarness filterState={{ ...DEFAULT_FILTER_STATE, includeSnapshots: true }} />,
			)
		})
		expect(latestDatasetFilterResult.items.map((d) => d.id)).toContain(snapshotMap.id)
		expect(latestDatasetFilterResult.hiddenSnapshotCount).toBe(0)
		expect(latestEntitySearch.results.map((r) => r.id)).toContain(snapshotMap.id)

		// Filter by topic + region + hashtag (AND semantics)
		await act(() => {
			root?.render(
				<FilterHarness
					filterState={{
						...DEFAULT_FILTER_STATE,
						topics: ['geopolitics'],
						regions: ['CU'],
						hashtags: ['cuba'],
						includeSnapshots: false,
					}}
				/>,
			)
		})
		expect(latestDatasetFilterResult.items.map((d) => d.id)).toEqual([normalMap.id])
		expect(latestEntitySearch.results.map((r) => r.id)).toEqual([normalMap.id, story.id])

		// Story filter config directly matches taxonomy
		expect(
			matchesTaxonomyFilter(storyFilterConfig.getTaxonomy?.(story), {
				topics: ['energy'],
				regions: ['CU'],
				hashtags: ['cuba'],
				includeSnapshots: false,
			}),
		).toBe(true)
	})

	test('serializes scoped labels and tags for relay NIP-50 search via formatScopedLabel', () => {
		const taxonomyPart = toSearchQueryTaxonomy({
			topics: ['geopolitics'],
			regions: ['cu'],
			hashtags: ['#Energy Grid'],
		})
		expect(taxonomyPart).toEqual({
			labels: [`${EARTHLY_TOPIC_NAMESPACE}/geopolitics`, `${ISO_COUNTRY_NAMESPACE}/CU`],
			hashtags: ['energy-grid'],
		})

		const relayQuery = buildRelaySearchQuery({
			query: 'havana',
			topics: ['geopolitics'],
			regions: ['CU'],
			hashtags: ['cuba'],
		})
		expect(relayQuery).not.toBeNull()
		expect(buildSearchString(relayQuery!)).toBe(
			`havana label:${EARTHLY_TOPIC_NAMESPACE}/geopolitics label:${ISO_COUNTRY_NAMESPACE}/CU tag:cuba`,
		)
	})

	test('Map draft taxonomy strips internal custom property before GeoJSON publish and entities emit L/l + t tags', async () => {
		const initialMeta = {
			name: 'Cuba Grid',
			description: 'Power infrastructure',
			color: '#3b82f6',
			customProperties: { source: 'osint-feed' },
		}
		const updatedMeta = writeMapDraftTaxonomy(initialMeta, {
			topics: ['geopolitics', 'energy'],
			regions: ['cu'],
			hashtags: ['#Cuba', 'Power Grid'],
		})
		expect(updatedMeta.customProperties[MAP_TAXONOMY_CUSTOM_PROP]).toBeDefined()
		expect(readMapDraftTaxonomy(updatedMeta, null)).toEqual({
			topics: ['geopolitics', 'energy'],
			regions: ['CU'],
			hashtags: ['cuba', 'power-grid'],
		})
		const stripped = stripInternalMapTaxonomyProp(updatedMeta.customProperties)
		expect(stripped).toEqual({ source: 'osint-feed' })
		expect(MAP_TAXONOMY_CUSTOM_PROP in stripped).toBe(false)

		// Verify Atlas (GroupFactory) and Sighting (TemporalSightingFactory) emit canonical L/l + t tags
		const atlasEvent = await GroupFactory.create({ name: 'Caribbean Watch', governance: 'open' })
			.topics(['geopolitics'])
			.regions(['CU', 'VE'])
			.hashtags(['#Caribbean', 'geopolitics'])
			.sign(signEvent)
		expect(atlasEvent.tags).toContainEqual(['L', EARTHLY_TOPIC_NAMESPACE])
		expect(atlasEvent.tags).toContainEqual(['l', 'geopolitics', EARTHLY_TOPIC_NAMESPACE])
		expect(atlasEvent.tags).toContainEqual(['L', ISO_COUNTRY_NAMESPACE])
		expect(atlasEvent.tags).toContainEqual(['l', 'CU', ISO_COUNTRY_NAMESPACE])
		expect(atlasEvent.tags).toContainEqual(['l', 'VE', ISO_COUNTRY_NAMESPACE])
		expect(atlasEvent.tags).toContainEqual(['t', 'caribbean'])
		expect(atlasEvent.tags).not.toContainEqual(['t', 'geopolitics'])

		const sightingEvent = await TemporalSightingFactory.create({
			title: 'Port activity',
			geometry: { type: 'Point', coordinates: [-82.35, 23.13] },
		})
			.topics(['maritime'])
			.regions(['CU'])
			.roles([])
			.hashtags(['#Havana Port'])
			.sign(signEvent)
		expect(sightingEvent.tags).toContainEqual(['l', 'maritime', EARTHLY_TOPIC_NAMESPACE])
		expect(sightingEvent.tags).toContainEqual(['l', 'CU', ISO_COUNTRY_NAMESPACE])
		expect(sightingEvent.tags).toContainEqual(['t', 'havana-port'])
		expect(sightingEvent.tags).not.toContainEqual(['L', EARTHLY_ROLE_NAMESPACE])
	})

	test('promoting an existing hashtag to a Topic or Region removes the colliding hashtag for TAX-01 safety', async () => {
		let latest: TaxonomySelection = {
			topics: [],
			regions: [],
			hashtags: ['conflict', 'cu', 'havana'],
		}

		function Harness() {
			const [value, setValue] = useState<TaxonomySelection>(latest)
			return (
				<EntityTaxonomyPicker
					idPrefix="promo-tax"
					value={value}
					onChange={(next) => {
						latest = next
						setValue(next)
					}}
				/>
			)
		}

		await act(() => {
			root?.render(<Harness />)
		})

		const conflictBtn = Array.from(container.querySelectorAll('button[aria-pressed]')).find(
			(btn) => btn.textContent?.includes('Conflict'),
		)
		await act(() => {
			conflictBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(latest.topics).toEqual(['conflict'])
		expect(latest.hashtags).toEqual(['cu', 'havana'])
		expect(container.querySelector('[role="status"]')?.textContent).toContain('Promoted #conflict')

		const regionInput = container.querySelector('#promo-tax-region-input') as HTMLInputElement
		const addRegionBtn = regionInput.parentElement?.querySelector('button[type="button"]')
		await act(() => {
			setInputValue(regionInput, 'CU')
		})
		await act(() => {
			addRegionBtn?.dispatchEvent(new window.Event('click', { bubbles: true }))
		})
		expect(latest.regions).toEqual(['CU'])
		expect(latest.hashtags).toEqual(['havana'])
	})

	test('useFilterState({ syncUrl: true }) shares chip clicks and reflects URL query updates', async () => {
		const historyUrls: string[] = []
		Object.defineProperty(window, 'location', {
			value: { pathname: '/browse', search: '', hash: '' },
			configurable: true,
		})
		Object.defineProperty(window, 'history', {
			value: {
				state: null,
				replaceState: (_state: unknown, _title: string, url: string) => {
					historyUrls.push(url)
					const [, query = ''] = url.split('?')
					window.location.search = query ? `?${query}` : ''
				},
			},
			configurable: true,
		})

		let observed!: ReturnType<typeof useFilterState>
		function FilterSyncHarness() {
			observed = useFilterState({ syncUrl: true })
			return null
		}

		await act(() => {
			root?.render(<FilterSyncHarness />)
		})
		expect(observed.topics).toEqual([])

		await act(() => {
			toggleSharedTaxonomyTopic('geopolitics')
			toggleSharedTaxonomyRegion('CU')
			toggleSharedTaxonomyHashtag('#Cuba')
		})
		expect(observed.topics).toEqual(['geopolitics'])
		expect(observed.regions).toEqual(['CU'])
		expect(observed.hashtags).toEqual(['cuba'])
		expect(historyUrls.at(-1)).toBe('/browse?topic=geopolitics&region=CU&tag=cuba')

		await act(() => {
			observed.setIncludeSnapshots(true)
		})
		expect(observed.includeSnapshots).toBe(true)
		expect(historyUrls.at(-1)).toBe('/browse?topic=geopolitics&region=CU&tag=cuba&snapshots=1')

		await act(() => {
			observed.resetFilters()
		})
		expect(observed.topics).toEqual([])
		expect(observed.regions).toEqual([])
		expect(observed.hashtags).toEqual([])
		expect(observed.includeSnapshots).toBe(false)
		expect(historyUrls.at(-1)).toBe('/browse')
	})
})
