import { describe, expect, test } from 'bun:test'
import { AccountManager } from 'applesauce-accounts'
import { AccountsProvider } from 'applesauce-react/providers'
import type * as maplibregl from 'maplibre-gl'
import { createElement, type RefObject } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MAP_CALLOUTS_PROPERTY, type MapCallout } from '@/lib/geo/callouts'
import type { EditorFeature } from '../core/types'
import { estimatedFullHeight, MapCallouts } from './MapCallouts'

function createMockMapRef(): RefObject<maplibregl.Map | null> {
	const mockMap = {
		getContainer: () => ({ clientWidth: 1200, clientHeight: 800 }),
		project: () => ({ x: 400, y: 300 }),
		getZoom: () => 6,
		on: () => {},
		off: () => {},
	} as unknown as maplibregl.Map
	return { current: mockMap }
}

function makeDraftFeature(callout: MapCallout): EditorFeature {
	return {
		id: 'feat-1',
		type: 'Feature',
		geometry: { type: 'Point', coordinates: [147.3, -42.9] },
		properties: {
			name: 'Survey station',
			[MAP_CALLOUTS_PROPERTY]: [callout],
		},
	}
}

describe('MapCallouts layout budgets and rendering', () => {
	const longText =
		'**R/V *Southern Surveyor*** logged multibeam transects across the Kermadec ridge before continuing south toward Hobart.'
	const sampleMedia = [
		{
			url: 'https://images.test/surveyor.jpg',
			alt: 'R/V Southern Surveyor',
		},
	]

	test('collapsed card heights leave full unclipped vertical room for clamped lines and media footer', () => {
		const borderAndPadding = 2 + 16
		const headerWithExpandButton = 22
		const openMediaFooter = 17
		const lineHeight = 11 * 1.35 // 14.85px

		const noMediaHeight = estimatedFullHeight({ id: 'c1', text: longText }, false, false)
		const noMediaBodyHeight = noMediaHeight - borderAndPadding - headerWithExpandButton
		// Three lines (plus a paragraph gap) fit without vertical slicing.
		expect(noMediaBodyHeight).toBeGreaterThanOrEqual(Math.ceil(lineHeight * 3 + 4))

		const withMediaHeight = estimatedFullHeight(
			{ id: 'c2', text: longText, media: sampleMedia },
			false,
			false,
		)
		const withMediaBodyHeight =
			withMediaHeight - borderAndPadding - headerWithExpandButton - openMediaFooter
		// Both the 44px thumbnail and 2 clamped lines fit comfortably above "Open media".
		expect(withMediaBodyHeight).toBeGreaterThanOrEqual(44)
		expect(withMediaBodyHeight).toBeGreaterThanOrEqual(Math.ceil(lineHeight * 2 + 8))
	})

	test('editable card height stays constant when attaching media and reserves room for thumbnail strip', () => {
		const withoutMedia = estimatedFullHeight({ id: 'c1', text: 'Station note' }, true, false)
		const withMedia = estimatedFullHeight(
			{ id: 'c1', text: 'Station note', media: sampleMedia },
			true,
			false,
		)
		expect(withMedia).toBe(withoutMedia)
		expect(withMedia).toBeGreaterThanOrEqual(296)
	})

	test('collapsed read-only callout with media uses line-clamp-2 with items-start above Open media', () => {
		const html = renderToStaticMarkup(
			createElement(MapCallouts, {
				mapRef: createMockMapRef(),
				mounted: true,
				enabled: true,
				displayMode: 'full',
				draftFeatures: [
					makeDraftFeature({
						id: 'c-media',
						title: 'Kermadec transect',
						text: longText,
						media: sampleMedia,
					}),
				],
				draftVisible: true,
				selectedFeatureIds: [],
				authoringFeatureId: null,
				canAuthor: false,
				visibleDatasets: [],
				onCalloutsChange: () => {},
			}),
		)

		expect(html).toContain('data-callout-state="full"')
		expect(html).toContain('data-callout-expanded="false"')
		expect(html).toContain('height:104px')
		expect(html).toContain('flex items-start gap-2 overflow-clip')
		expect(html).toContain('size-11 shrink-0')
		expect(html).toContain('line-clamp-2')
		expect(html).not.toContain('line-clamp-3')
		expect(html).toContain('Open media')
		// Nested bold + italic markdown renders cleanly inside the callout body.
		expect(html).toContain('<strong')
		expect(html).toContain('<em')
		expect(html).not.toContain('Southern Surveyor***')
	})

	test('collapsed read-only callout without media keeps line-clamp-3 with items-start', () => {
		const html = renderToStaticMarkup(
			createElement(MapCallouts, {
				mapRef: createMockMapRef(),
				mounted: true,
				enabled: true,
				displayMode: 'full',
				draftFeatures: [
					makeDraftFeature({
						id: 'c-text',
						title: 'Text-only callout',
						text: `${longText}\n\n---\n\nFollow-up note.`,
					}),
				],
				draftVisible: true,
				selectedFeatureIds: [],
				authoringFeatureId: null,
				canAuthor: false,
				visibleDatasets: [],
				onCalloutsChange: () => {},
			}),
		)

		expect(html).toContain('height:94px')
		expect(html).toContain('flex items-start gap-2 overflow-clip')
		expect(html).toContain('line-clamp-3')
		expect(html).not.toContain('line-clamp-2')
		expect(html).not.toContain('Open media')
		expect(html).toContain('<hr')
	})

	test('editable callout with media renders a compact thumbnail strip inside a scrollable body', () => {
		const renderEditable = (media?: MapCallout['media']) =>
			renderToStaticMarkup(
				createElement(
					AccountsProvider,
					{ manager: new AccountManager() },
					createElement(MapCallouts, {
						mapRef: createMockMapRef(),
						mounted: true,
						enabled: true,
						displayMode: 'full',
						draftFeatures: [
							makeDraftFeature({
								id: 'c-edit',
								title: 'Editable station',
								text: 'Notes here',
								media,
							}),
						],
						draftVisible: true,
						selectedFeatureIds: ['feat-1'],
						authoringFeatureId: null,
						canAuthor: true,
						visibleDatasets: [],
						onCalloutsChange: () => {},
					}),
				),
			)

		const withoutMediaHtml = renderEditable(undefined)
		const withMediaHtml = renderEditable(sampleMedia)

		expect(withoutMediaHtml).toContain('height:296px')
		expect(withoutMediaHtml).not.toContain('data-callout-edit-media')
		expect(withMediaHtml).toContain('height:296px')
		expect(withMediaHtml).toContain('overflow-y-auto overscroll-contain')
		expect(withMediaHtml).toContain('data-callout-edit-media=""')
		expect(withMediaHtml).toContain('size-12 shrink-0')
		expect(withMediaHtml).toContain('src="https://images.test/surveyor.jpg"')
		expect(withMediaHtml).toContain('aria-label="Remove media"')
	})
})
