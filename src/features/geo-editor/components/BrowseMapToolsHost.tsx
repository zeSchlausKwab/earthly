/**
 * BrowseMapToolsHost — lazy-loaded host for secondary map tool popovers
 * (Measure, Create map excerpt, Share & export, Map settings) when the full
 * authoring Toolbar is hidden in Browse mode.
 *
 * Mounted only while one of these tools is open so Browse mode keeps zero
 * toolbar chrome and zero eager tool bundle overhead.
 */

import { useRef } from 'react'
import { MapSettingsPanel } from '@/components/optionalSurfaces'
import { Popover, PopoverContent } from '@/components/ui/popover'
import { CreateMapPopover } from './CreateMapPopover'
import { MeasurePopover } from './MeasurePopover'
import { ShareExportPopover } from './share/ShareExportPopover'
import {
	ToolPopoverAnchor,
	useToolPopoverFocusProps,
	type ToolPopoverControl,
} from './toolbar/toolPopoverControl'

export type BrowseMapToolId = 'measure' | 'excerpt' | 'share' | null

export interface BrowseMapToolsHostProps {
	activeTool: BrowseMapToolId
	onActiveToolChange: (tool: BrowseMapToolId) => void
	showMapSettings: boolean
	onShowMapSettingsChange: (open: boolean) => void
}

export function BrowseMapToolsHost({
	activeTool,
	onActiveToolChange,
	showMapSettings,
	onShowMapSettingsChange,
}: BrowseMapToolsHostProps) {
	const anchorRef = useRef<HTMLButtonElement>(null)

	const makeControl = (tool: NonNullable<BrowseMapToolId>): ToolPopoverControl => ({
		anchorRef,
		open: activeTool === tool,
		onOpenChange: (open) => onActiveToolChange(open ? tool : activeTool === tool ? null : activeTool),
	})
	const settingsControl: ToolPopoverControl = {
		anchorRef,
		open: showMapSettings,
		onOpenChange: onShowMapSettingsChange,
	}
	const settingsFocusProps = useToolPopoverFocusProps(settingsControl)

	return (
		<>
			{/* Invisible anchor pinned top-right of the map canvas so Browse tool
			    popovers open cleanly away from the left margin and bottom status bar. */}
			<button
				ref={anchorRef}
				type="button"
				tabIndex={-1}
				aria-hidden="true"
				className="pointer-events-none invisible absolute right-3 top-3 size-0"
			/>
			{activeTool === 'excerpt' ? <CreateMapPopover control={makeControl('excerpt')} small /> : null}
			{activeTool === 'measure' ? <MeasurePopover control={makeControl('measure')} /> : null}
			{activeTool === 'share' ? <ShareExportPopover control={makeControl('share')} small /> : null}
			{showMapSettings ? (
				<Popover open={showMapSettings} onOpenChange={onShowMapSettingsChange}>
					<ToolPopoverAnchor anchorRef={anchorRef} />
					<PopoverContent
						aria-label="Map settings"
						className="max-h-[var(--radix-popover-content-available-height)] w-[28rem] max-w-[calc(100vw-2rem)] overflow-y-auto"
						side="bottom"
						align="end"
						{...settingsFocusProps}
					>
						<MapSettingsPanel mode="map-only" />
					</PopoverContent>
				</Popover>
			) : null}
		</>
	)
}
