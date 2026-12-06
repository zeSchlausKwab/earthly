import {
	MapDisplayPopover,
	type MapDisplayCalloutMode,
	type MapDisplayTheme,
} from '@/features/geo-editor/components/map/MapDisplayPopover'

export function publicMapBasemapStyleUrl(theme: MapDisplayTheme): string {
	return `https://tiles.openfreemap.org/styles/${theme === 'dark' ? 'dark' : 'liberty'}`
}

export function formatPublicMapCalloutContent(
	callout: { readonly title?: string; readonly text: string },
	mode: MapDisplayCalloutMode,
): { readonly title?: string; readonly text?: string } {
	if (mode === 'collapsed') {
		const summary = callout.title?.trim() || callout.text.trim().slice(0, 32)
		return { title: summary || 'Note' }
	}
	if (mode === 'compact') {
		const trimmed = callout.text.trim()
		const text = trimmed.length > 72 ? `${trimmed.slice(0, 71).trimEnd()}…` : trimmed
		return {
			...(callout.title ? { title: callout.title } : {}),
			text,
		}
	}
	return {
		...(callout.title ? { title: callout.title } : {}),
		text: callout.text,
	}
}

export interface PublicMapDisplayControlsProps {
	readonly theme: MapDisplayTheme
	readonly onThemeChange: (theme: MapDisplayTheme) => void
	readonly calloutsEnabled: boolean
	readonly calloutDisplayMode: MapDisplayCalloutMode
	readonly onToggleCallouts: () => void
	readonly onCalloutDisplayModeChange: (mode: MapDisplayCalloutMode) => void
}

/**
 * Shared `MapDisplayPopover` adapter for standalone public maps and MCP widgets.
 *
 * Exposes Theme (OpenFreeMap light/dark, within the widget CSP) and Callouts
 * visibility/density controls while intentionally omitting satellite tiles that
 * live outside the public-map CSP allowlist.
 */
export function PublicMapDisplayControls({
	theme,
	onThemeChange,
	calloutsEnabled,
	calloutDisplayMode,
	onToggleCallouts,
	onCalloutDisplayModeChange,
}: PublicMapDisplayControlsProps) {
	return (
		<div className="public-map-display-control">
			<MapDisplayPopover
				calloutsEnabled={calloutsEnabled}
				calloutDisplayMode={calloutDisplayMode}
				onToggleCallouts={onToggleCallouts}
				onCalloutDisplayModeChange={onCalloutDisplayModeChange}
				theme={theme}
				onThemeChange={onThemeChange}
			/>
		</div>
	)
}
