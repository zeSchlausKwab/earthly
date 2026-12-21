import { AccountManager } from 'applesauce-accounts'
import { AccountsProvider } from 'applesauce-react/providers'
import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { EarthlyRouteState } from '@/router/routeContract'
import { EarthlyRouteStateProvider } from '@/router/routeState'
import { Toolbar, type ToolbarProps } from '../Toolbar'
import { DrawButtonGroup } from './DrawButtonGroup'

const TEST_ROUTE_STATE: EarthlyRouteState = {
	kind: 'browse',
	edit: true,
	tab: 'details',
	on: [],
	live: false,
}

function renderToolbar(props: ToolbarProps) {
	return renderToStaticMarkup(
		<EarthlyRouteStateProvider state={TEST_ROUTE_STATE}>
			<AccountsProvider manager={new AccountManager()}>
				<Toolbar {...props} />
			</AccountsProvider>
		</EarthlyRouteStateProvider>,
	)
}

describe('Toolbar host slot and default search behavior', () => {
	test('renders custom trailingSlot in place of default PublishDropdown and Thread toggle', () => {
		const html = renderToolbar({
			showSidebarTrigger: false,
			datasetActions: { canPublishNew: true, onPublishNew: () => {} },
			trailingSlot: (
				<button type="button" data-testid="custom-host-action">
					Save to Host
				</button>
			),
		})

		expect(html).toContain('data-testid="custom-host-action"')
		expect(html).toContain('Save to Host')
		expect(html).not.toContain('data-tour="sidebar-chat"')
		expect(html).not.toContain('Publish new Map')
		expect(html).not.toContain('aria-label="Search location"')
	})

	test('suppresses default trailing cluster when trailingSlot is explicitly null', () => {
		const html = renderToolbar({
			showSidebarTrigger: false,
			datasetActions: { canPublishNew: true, onPublishNew: () => {} },
			trailingSlot: null,
		})

		expect(html).not.toContain('data-tour="sidebar-chat"')
		expect(html).not.toContain('aria-label="Search location"')
	})

	test('keeps default PublishDropdown + Thread cluster intact and omits duplicate location search by default', () => {
		const html = renderToolbar({
			showSidebarTrigger: false,
			datasetActions: { canPublishUpdate: true, canPublishCopy: true },
		})

		expect(html).toContain('data-tour="sidebar-chat"')
		expect(html).toContain('Update')
		expect(html).not.toContain('aria-label="Search location"')
	})

	test('renders location search only when explicitly opted in via showLocationSearch', () => {
		const html = renderToolbar({
			showSidebarTrigger: false,
			showLocationSearch: true,
		})

		expect(html).toContain('aria-label="Search location"')
	})

	test('DrawButtonGroup supports optional markup modes with aria-pressed state', () => {
		const html = renderToStaticMarkup(
			<DrawButtonGroup mode="draw_curved_arrow" onModeChange={() => {}} showMarkupModes />,
		)

		expect(html).toContain('aria-label="Draw point"')
		expect(html).toContain('aria-label="Draw line"')
		expect(html).toContain('aria-label="Draw polygon"')
		expect(html).toContain('aria-label="Draw label"')
		expect(html).toContain('aria-label="Draw curved arrow"')
		expect(html).toContain('aria-label="Draw dimension"')
		expect(html).toContain('aria-pressed="true"')
	})
})
