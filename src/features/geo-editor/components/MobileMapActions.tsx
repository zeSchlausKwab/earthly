/**
 * MobileMapActions — browse-mode map actions for the mobile shell, restoring
 * desktop-toolbar parity for the controls that never made it into the mobile
 * redesign: place search, share/export, theme toggle, and location lookup.
 *
 * Rendered inside the map's control stack (`controlsChildren`, top-right on
 * mobile) as a ControlGroup so it visually matches the zoom/locate built-ins.
 * Most actions are store/hook-driven; map-visual toggles are passed down from
 * GeoEditorView so desktop and mobile share the same local presentation state.
 *
 * Deliberately NOT rendered in edit mode: the edit tool strip + MobileToolMenu
 * own that surface, and the map controls column stays short for drawing.
 */

import { Search } from 'lucide-react'
import { ControlButton, ControlGroup } from '@/components/ui/map'
import { getMapBackground, setMapBackground, useSatelliteSettings } from '@/lib/satellite'
import { useTheme } from '@/lib/theme'
import type { CalloutDisplayMode } from '../callouts/layout'
import { MapDisplayPopover } from './map/MapDisplayPopover'
import { ShareExportPopover } from './share/ShareExportPopover'
import { MobileSearch } from './MobileSearch'
import type { GeoSearchResult } from '../types'
import { executeEditorCommand } from '../commands'
import { useEditorStore } from '../store'

interface MobileMapActionsProps {
	onSearchResultSelect: (result: GeoSearchResult) => void
	showBackgroundControl?: boolean
	calloutsEnabled: boolean
	calloutDisplayMode: CalloutDisplayMode
	onToggleCallouts: () => void
	onCalloutDisplayModeChange: (mode: CalloutDisplayMode) => void
}

export function MobileMapActions({
	onSearchResultSelect,
	showBackgroundControl = true,
	calloutsEnabled,
	calloutDisplayMode,
	onToggleCallouts,
	onCalloutDisplayModeChange,
}: MobileMapActionsProps) {
	const [theme, setTheme] = useTheme()
	const [satelliteSettings] = useSatelliteSettings()
	const backgroundMode = getMapBackground(satelliteSettings)

	const searchOpen = useEditorStore((state) => state.mobileSearchOpen)
	const setSearchOpen = useEditorStore((state) => state.setMobileSearchOpen)
	const searchQuery = useEditorStore((state) => state.searchQuery)
	const searchResults = useEditorStore((state) => state.searchResults)
	const searchLoading = useEditorStore((state) => state.searchLoading)
	const searchError = useEditorStore((state) => state.searchError)
	const setSearchQuery = useEditorStore((state) => state.setSearchQuery)
	const performSearch = useEditorStore((state) => state.performSearch)
	const clearSearch = useEditorStore((state) => state.clearSearch)

	// Location lookup — same toggle semantics as the desktop Toolbar and the
	// edit-mode MobileToolMenu: activating it also drops into select mode.
	const mode = useEditorStore((state) => state.mode)
	const inspectorActive = useEditorStore((state) => state.inspectorActive)
	const setInspectorActive = useEditorStore((state) => state.setInspectorActive)
	const toggleInspector = () => {
		if (inspectorActive) {
			setInspectorActive(false)
			return
		}
		setInspectorActive(true)
		if (mode !== 'select') executeEditorCommand('set_mode', { mode: 'select' })
	}

	return (
		<>
			<ControlGroup>
				<ControlButton label="Search places" onClick={() => setSearchOpen(true)}>
					<Search className="h-4 w-4" />
				</ControlButton>
				<MapDisplayPopover
					backgroundMode={showBackgroundControl ? backgroundMode : undefined}
					onBackgroundModeChange={showBackgroundControl ? setMapBackground : undefined}
					calloutsEnabled={calloutsEnabled}
					calloutDisplayMode={calloutDisplayMode}
					onToggleCallouts={onToggleCallouts}
					onCalloutDisplayModeChange={onCalloutDisplayModeChange}
					theme={theme}
					onThemeChange={setTheme}
					inspectorActive={inspectorActive}
					onToggleInspector={toggleInspector}
				/>
			</ControlGroup>
			{/* Share/export brings its own popover trigger, wrapped in a ControlGroup to match. */}
			<ControlGroup>
				<ShareExportPopover small />
			</ControlGroup>
			{searchOpen ? (
				<MobileSearch
					searchQuery={searchQuery}
					searchResults={searchResults}
					searchLoading={searchLoading}
					searchError={searchError}
					onSearchQueryChange={setSearchQuery}
					onSearchSubmit={() => performSearch()}
					onSearchResultSelect={(result) => {
						onSearchResultSelect(result)
						setSearchOpen(false)
					}}
					onClearSearchResults={clearSearch}
					onSearchClear={clearSearch}
					onClose={() => setSearchOpen(false)}
				/>
			) : null}
		</>
	)
}
