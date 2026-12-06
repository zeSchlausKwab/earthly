import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import {
	formatPublicMapCalloutContent,
	PublicMapDisplayControls,
	publicMapBasemapStyleUrl,
} from './displayControls'

describe('PublicMapDisplayControls', () => {
	test('renders shared MapDisplayPopover with Theme and Callouts while omitting CSP-blocked satellite background', () => {
		const html = renderToStaticMarkup(
			<PublicMapDisplayControls
				theme="dark"
				onThemeChange={() => {}}
				calloutsEnabled={true}
				calloutDisplayMode="full"
				onToggleCallouts={() => {}}
				onCalloutDisplayModeChange={() => {}}
			/>,
		)

		expect(html).toContain('data-testid="map-display-trigger"')
		expect(html).toContain('data-testid="map-display-popover"')
		expect(html).toContain('popover="auto"')
		expect(html).toContain('Callouts')
		expect(html).toContain('Theme')
		expect(html).toContain('Dark')
		expect(html).not.toContain('Background')
		expect(html).not.toContain('Satellite')
	})

	test('resolves OpenFreeMap styles within public-map CSP', () => {
		expect(publicMapBasemapStyleUrl('light')).toBe('https://tiles.openfreemap.org/styles/liberty')
		expect(publicMapBasemapStyleUrl('dark')).toBe('https://tiles.openfreemap.org/styles/dark')
	})

	test('formats callouts for full, compact, and collapsed display modes', () => {
		const longText = 'A'.repeat(100)
		expect(formatPublicMapCalloutContent({ title: 'Vienna', text: longText }, 'full')).toEqual({
			title: 'Vienna',
			text: longText,
		})
		const compact = formatPublicMapCalloutContent({ title: 'Vienna', text: longText }, 'compact')
		expect(compact.title).toBe('Vienna')
		expect(compact.text?.endsWith('…')).toBe(true)
		expect((compact.text?.length ?? 0) <= 72).toBe(true)
		expect(formatPublicMapCalloutContent({ title: 'Vienna', text: longText }, 'collapsed')).toEqual(
			{
				title: 'Vienna',
			},
		)
	})
})
