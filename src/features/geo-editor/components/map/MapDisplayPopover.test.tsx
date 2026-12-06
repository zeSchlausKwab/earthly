import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { MapDisplayPopover } from './MapDisplayPopover'

describe('MapDisplayPopover (pure map-editor component)', () => {
	test('uses native Popover API without menu ARIA semantics and reflects toggle states', () => {
		const markup = renderToStaticMarkup(
			<MapDisplayPopover
				backgroundMode="satellite"
				onBackgroundModeChange={() => {}}
				calloutsEnabled={true}
				calloutDisplayMode="compact"
				onToggleCallouts={() => {}}
				onCalloutDisplayModeChange={() => {}}
				popupsEnabled={true}
				popupPlacement="dock"
				onTogglePopups={() => {}}
				onPopupPlacementChange={() => {}}
				theme="dark"
				onThemeChange={() => {}}
				onOpenMapSettings={() => {}}
			/>,
		)

		expect(markup).toContain('popover="auto"')
		expect(markup).toMatch(/popovertarget=/i)
		expect(markup).toContain('aria-label="Map display and tools"')
		expect(markup).toContain('aria-expanded="false"')
		expect(markup).not.toContain('role="menu"')
		expect(markup).not.toContain('role="menuitem"')
		expect(markup).not.toContain('aria-haspopup')
		expect(markup).toContain('Satellite')
		expect(markup).toContain('Compact')
		expect(markup).toContain('Corner')
		expect(markup).toContain('All map settings')
	})

	test('marks dependent callout and hover placement buttons aria-disabled when toggled off', () => {
		const markup = renderToStaticMarkup(
			<MapDisplayPopover
				calloutsEnabled={false}
				calloutDisplayMode="full"
				onToggleCallouts={() => {}}
				onCalloutDisplayModeChange={() => {}}
				popupsEnabled={false}
				popupPlacement="geometry"
				onTogglePopups={() => {}}
				onPopupPlacementChange={() => {}}
			/>,
		)

		expect(markup).toContain('aria-disabled="true"')
		expect(markup).not.toContain('Background')
	})

	test('respects the pure map-editor library seam with zero Nostr or router imports', async () => {
		const source = await Bun.file(new URL('./MapDisplayPopover.tsx', import.meta.url)).text()
		expect(source).not.toContain('nostr')
		expect(source).not.toContain('applesauce')
		expect(source).not.toContain('@tanstack/react-router')
		expect(source).not.toContain('useEditorStore')
	})
})
