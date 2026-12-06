import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { TooltipProvider } from '@/components/ui/tooltip'
import { resolveBasemapStyles } from '@/lib/basemap'
import { GeoEditorMap, PureGeoMap, useEarthlyMapStyle } from './GeoEditorMap'
import { resolveEarthlyMapStyles } from './useEarthlyMapStyle'

describe('GeoEditorMap pure/host seam', () => {
	test('exports PureGeoMap and useEarthlyMapStyle alongside GeoEditorMap', () => {
		expect(typeof GeoEditorMap).toBe('function')
		expect(typeof PureGeoMap).toBe('function')
		expect(typeof useEarthlyMapStyle).toBe('function')
	})

	test('PureGeoMap renders standalone with zero Nostr, Accounts, or Router providers', () => {
		const html = renderToStaticMarkup(
			<TooltipProvider>
				<PureGeoMap
					style="https://tiles.openfreemap.org/styles/liberty"
					showFullscreen={false}
					controlsChildren={
						<button type="button" data-testid="pure-custom-control">
							Display
						</button>
					}
				/>
			</TooltipProvider>,
		)

		expect(html).toContain('Loading basemap')
		expect(html).not.toContain('Map background:')
	})

	test('PureGeoMap.tsx has zero Nostr, Blossom, PMTiles, or editor-store imports', async () => {
		const source = await Bun.file(new URL('./PureGeoMap.tsx', import.meta.url)).text()
		expect(source).not.toContain('nostr')
		expect(source).not.toContain('applesauce')
		expect(source).not.toContain('blossom')
		expect(source).not.toContain('pmtiles')
		expect(source).not.toContain('useEditorStore')
		expect(source).not.toContain('useNostrMapLayerAnnouncements')
		expect(source).not.toContain('useMapLayerStateSync')
		expect(source).not.toContain('MapBackgroundControl')
	})

	test('GeoEditorMap.tsx delegates style resolution to useEarthlyMapStyle and renders PureGeoMap', async () => {
		const source = await Bun.file(new URL('./GeoEditorMap.tsx', import.meta.url)).text()
		expect(source).toContain('useEarthlyMapStyle')
		expect(source).toContain('<PureGeoMap')
		expect(source).not.toContain('useNostrMapLayerAnnouncements')
		expect(source).not.toContain('useBlossomOverlays')
		expect(source).not.toContain('useMapSourceStyle')
		expect(source).not.toContain('useBasemapStyle')
	})

	test('resolveEarthlyMapStyles maps default, blossom/pmtiles, and pending states cleanly', () => {
		expect(resolveEarthlyMapStyles('blossom', null, 'auto')).toBeUndefined()

		expect(
			resolveEarthlyMapStyles(
				'default',
				{ key: 'default', style: 'https://tiles.openfreemap.org/styles/liberty' },
				'auto',
			),
		).toEqual(resolveBasemapStyles('auto'))

		expect(
			resolveEarthlyMapStyles(
				'default',
				{ key: 'default', style: 'https://tiles.openfreemap.org/styles/liberty' },
				'fiord',
			),
		).toEqual(resolveBasemapStyles('fiord'))

		const inlineStyle = { version: 8 as const, sources: {}, layers: [] }
		expect(
			resolveEarthlyMapStyles('blossom', { key: 'pmworld:12', style: inlineStyle }, 'dark'),
		).toEqual({
			light: inlineStyle,
			dark: inlineStyle,
		})
	})
})
