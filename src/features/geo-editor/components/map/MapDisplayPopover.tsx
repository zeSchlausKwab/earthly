/**
 * MapDisplayPopover — pure map-presentation control panel.
 *
 * Designed on the pure map-editor library seam: accepts only primitive display
 * state and callbacks (zero Nostr, router, store, or app-domain imports).
 *
 * Uses the native HTML Popover API (`popover="auto"`, `popoverTarget`) for
 * top-layer rendering (never clipped by map control scroll containers) and
 * native Escape/outside light-dismiss, paired with CSS Anchor Positioning
 * (`@supports (position-area: inline-start)`) plus a viewport-clamped fallback
 * for browsers without anchor positioning.
 */

import {
	CircleDot,
	Crosshair,
	Layers,
	Map as MapIcon,
	MapPin,
	MapPinned,
	Maximize2,
	MessageSquare,
	Minimize2,
	Moon,
	PanelTopOpen,
	Ruler,
	Satellite,
	Settings2,
	Share2,
	SlidersHorizontal,
	Sun,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { cn } from '@/lib/utils'

export type MapDisplayBackground = 'osm' | 'satellite' | 'combined'
export type MapDisplayCalloutMode = 'full' | 'compact' | 'collapsed'
export type MapDisplayPopupPlacement = 'geometry' | 'dock'
export type MapDisplayTheme = 'light' | 'dark'

export interface MapDisplayPopoverProps {
	/** Optional basemap background switcher (shown when both mode and callback are provided). */
	backgroundMode?: MapDisplayBackground
	onBackgroundModeChange?: (mode: MapDisplayBackground) => void

	/** Map callout visibility and density controls. */
	calloutsEnabled: boolean
	calloutDisplayMode: MapDisplayCalloutMode
	onToggleCallouts: () => void
	onCalloutDisplayModeChange: (mode: MapDisplayCalloutMode) => void

	/** Feature hover preview toggles (optional — omitted on touch-only mobile layouts when unset). */
	popupsEnabled?: boolean
	popupPlacement?: MapDisplayPopupPlacement
	onTogglePopups?: () => void
	onPopupPlacementChange?: (placement: MapDisplayPopupPlacement) => void

	/** Optional light/dark theme toggle. */
	theme?: MapDisplayTheme
	onThemeChange?: (theme: MapDisplayTheme) => void

	/** Optional map utility actions (kept compact for Browse mode when full authoring toolbar is hidden). */
	inspectorActive?: boolean
	onToggleInspector?: () => void
	onOpenMeasure?: () => void
	onOpenExcerpt?: () => void
	onOpenShare?: () => void
	onOpenMapSettings?: () => void

	/** Optional extra classes on the trigger button. */
	triggerClassName?: string
}

const BACKGROUND_OPTIONS: ReadonlyArray<{
	value: MapDisplayBackground
	label: string
	icon: typeof MapIcon
}> = [
	{ value: 'osm', label: 'Map', icon: MapIcon },
	{ value: 'satellite', label: 'Satellite', icon: Satellite },
	{ value: 'combined', label: 'Hybrid', icon: Layers },
]

const CALLOUT_MODE_OPTIONS: ReadonlyArray<{
	value: MapDisplayCalloutMode
	label: string
	icon: typeof Maximize2
}> = [
	{ value: 'full', label: 'Full', icon: Maximize2 },
	{ value: 'compact', label: 'Compact', icon: Minimize2 },
	{ value: 'collapsed', label: 'Pins', icon: CircleDot },
]

export function MapDisplayPopover({
	backgroundMode,
	onBackgroundModeChange,
	calloutsEnabled,
	calloutDisplayMode,
	onToggleCallouts,
	onCalloutDisplayModeChange,
	popupsEnabled,
	popupPlacement,
	onTogglePopups,
	onPopupPlacementChange,
	theme,
	onThemeChange,
	inspectorActive,
	onToggleInspector,
	onOpenMeasure,
	onOpenExcerpt,
	onOpenShare,
	onOpenMapSettings,
	triggerClassName,
}: MapDisplayPopoverProps) {
	const popoverId = useId()
	const triggerRef = useRef<HTMLButtonElement>(null)
	const popoverRef = useRef<HTMLDivElement>(null)
	const [open, setOpen] = useState(false)

	const closePopover = () => {
		const el = popoverRef.current
		if (!el) return
		try {
			if (typeof el.hidePopover === 'function') {
				el.hidePopover()
			}
		} catch {
			// Ignore if already closed or unsupported in test DOMs.
		}
	}

	// Sync `aria-expanded` from the native `toggle` event and position the
	// popover beside its trigger when CSS Anchor Positioning is unavailable.
	useEffect(() => {
		const popoverEl = popoverRef.current
		if (!popoverEl) return

		const handleToggle = (event: Event) => {
			const toggleEvent = event as ToggleEvent
			const isOpen = toggleEvent.newState === 'open'
			setOpen(isOpen)
			if (!isOpen) return

			const supportsAnchorArea =
				typeof CSS !== 'undefined' &&
				typeof CSS.supports === 'function' &&
				CSS.supports('position-area', 'inline-start')
			if (supportsAnchorArea) return

			const trigger = triggerRef.current
			if (!trigger) return
			const triggerRect = trigger.getBoundingClientRect()
			const panelRect = popoverEl.getBoundingClientRect()
			const margin = 8
			const leftPreferred = triggerRect.left - panelRect.width - margin
			const left =
				leftPreferred >= margin
					? leftPreferred
					: Math.min(
							Math.max(margin, triggerRect.right + margin),
							Math.max(margin, window.innerWidth - panelRect.width - margin),
						)
			const preferBelow = triggerRect.top < window.innerHeight / 2
			const rawTop = preferBelow ? triggerRect.top : triggerRect.bottom - panelRect.height
			const top = Math.max(margin, Math.min(rawTop, window.innerHeight - panelRect.height - margin))
			popoverEl.style.left = `${Math.round(left)}px`
			popoverEl.style.top = `${Math.round(top)}px`
		}

		popoverEl.addEventListener('toggle', handleToggle)
		return () => popoverEl.removeEventListener('toggle', handleToggle)
	}, [])

	const hasBackgroundSection =
		backgroundMode !== undefined && typeof onBackgroundModeChange === 'function'
	const hasPopupsSection = popupsEnabled !== undefined && typeof onTogglePopups === 'function'
	const hasThemeSection = theme !== undefined && typeof onThemeChange === 'function'
	const hasToolsSection = Boolean(
		onToggleInspector || onOpenMeasure || onOpenExcerpt || onOpenShare || onOpenMapSettings,
	)
	const hasCustomState =
		(backgroundMode !== undefined && backgroundMode !== 'osm') || Boolean(inspectorActive)

	const runAndClose = (fn?: () => void) => {
		closePopover()
		fn?.()
	}

	return (
		<>
			<button
				ref={triggerRef}
				type="button"
				popoverTarget={popoverId}
				aria-label="Map display and tools"
				aria-expanded={open}
				aria-controls={popoverId}
				title="Map display and tools"
				data-testid="map-display-trigger"
				className={cn(
					'earthly-display-trigger relative flex size-8 items-center justify-center transition-colors',
					'first:rounded-t-md last:rounded-b-md',
					'hover:bg-accent dark:hover:bg-accent/40',
					'focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring',
					open && 'bg-accent text-accent-foreground',
					triggerClassName,
				)}
			>
				<SlidersHorizontal className="size-4" aria-hidden="true" />
				{hasCustomState ? (
					<span
						aria-hidden="true"
						className="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full bg-primary"
					/>
				) : null}
			</button>

			<div
				ref={popoverRef}
				id={popoverId}
				popover="auto"
				aria-label="Map display options"
				data-testid="map-display-popover"
				className="earthly-display-popover"
			>
				<div className="earthly-display-popover__header">
					<span>Map display</span>
				</div>

				{hasBackgroundSection ? (
					<div className="earthly-display-popover__section" role="group" aria-label="Basemap background">
						<span className="earthly-display-popover__label">Background</span>
						<div className="earthly-display-popover__segmented">
							{BACKGROUND_OPTIONS.map(({ value, label, icon: Icon }) => (
								<button
									key={value}
									type="button"
									aria-pressed={backgroundMode === value}
									onClick={() => onBackgroundModeChange(value)}
									className="earthly-display-popover__seg-btn"
								>
									<Icon className="size-3.5" aria-hidden="true" />
									<span>{label}</span>
								</button>
							))}
						</div>
					</div>
				) : null}

				<div className="earthly-display-popover__section" role="group" aria-label="Map callouts">
					<div className="earthly-display-popover__row">
						<span className="earthly-display-popover__label">
							<MapPin className="size-3.5" aria-hidden="true" />
							Callouts
						</span>
						<button
							type="button"
							aria-pressed={calloutsEnabled}
							onClick={onToggleCallouts}
							className="earthly-display-popover__toggle"
						>
							{calloutsEnabled ? 'On' : 'Off'}
						</button>
					</div>
					<div className="earthly-display-popover__segmented">
						{CALLOUT_MODE_OPTIONS.map(({ value, label, icon: Icon }) => {
							const isDisabled = !calloutsEnabled
							return (
								<button
									key={value}
									type="button"
									aria-pressed={calloutsEnabled && calloutDisplayMode === value}
									aria-disabled={isDisabled || undefined}
									onClick={() => {
										if (!isDisabled) onCalloutDisplayModeChange(value)
									}}
									className="earthly-display-popover__seg-btn"
								>
									<Icon className="size-3" aria-hidden="true" />
									<span>{label}</span>
								</button>
							)
						})}
					</div>
				</div>

				{hasPopupsSection ? (
					<div className="earthly-display-popover__section" role="group" aria-label="Hover previews">
						<div className="earthly-display-popover__row">
							<span className="earthly-display-popover__label">
								<MessageSquare className="size-3.5" aria-hidden="true" />
								Hover previews
							</span>
							<button
								type="button"
								aria-pressed={popupsEnabled}
								onClick={onTogglePopups}
								className="earthly-display-popover__toggle"
							>
								{popupsEnabled ? 'On' : 'Off'}
							</button>
						</div>
						{popupPlacement !== undefined && onPopupPlacementChange ? (
							<div className="earthly-display-popover__segmented">
								<button
									type="button"
									aria-pressed={popupsEnabled && popupPlacement === 'geometry'}
									aria-disabled={!popupsEnabled || undefined}
									onClick={() => {
										if (popupsEnabled) onPopupPlacementChange('geometry')
									}}
									className="earthly-display-popover__seg-btn"
								>
									<MapPinned className="size-3" aria-hidden="true" />
									<span>At feature</span>
								</button>
								<button
									type="button"
									aria-pressed={popupsEnabled && popupPlacement === 'dock'}
									aria-disabled={!popupsEnabled || undefined}
									onClick={() => {
										if (popupsEnabled) onPopupPlacementChange('dock')
									}}
									className="earthly-display-popover__seg-btn"
								>
									<PanelTopOpen className="size-3" aria-hidden="true" />
									<span>Corner</span>
								</button>
							</div>
						) : null}
					</div>
				) : null}

				{hasThemeSection ? (
					<div className="earthly-display-popover__section" role="group" aria-label="Theme">
						<span className="earthly-display-popover__label">Theme</span>
						<div className="earthly-display-popover__segmented">
							<button
								type="button"
								aria-pressed={theme === 'light'}
								onClick={() => onThemeChange('light')}
								className="earthly-display-popover__seg-btn"
							>
								<Sun className="size-3.5" aria-hidden="true" />
								<span>Light</span>
							</button>
							<button
								type="button"
								aria-pressed={theme === 'dark'}
								onClick={() => onThemeChange('dark')}
								className="earthly-display-popover__seg-btn"
							>
								<Moon className="size-3.5" aria-hidden="true" />
								<span>Dark</span>
							</button>
						</div>
					</div>
				) : null}

				{hasToolsSection ? (
					<div className="earthly-display-popover__section" role="group" aria-label="Map tools">
						<span className="earthly-display-popover__label">Tools</span>
						<div className="earthly-display-popover__actions">
							{onToggleInspector ? (
								<button
									type="button"
									aria-pressed={Boolean(inspectorActive)}
									onClick={() => runAndClose(onToggleInspector)}
									className="earthly-display-popover__action"
								>
									<Crosshair className="size-3.5" aria-hidden="true" />
									<span>Location lookup</span>
								</button>
							) : null}
							{onOpenMeasure ? (
								<button
									type="button"
									onClick={() => runAndClose(onOpenMeasure)}
									className="earthly-display-popover__action"
								>
									<Ruler className="size-3.5" aria-hidden="true" />
									<span>Measure</span>
								</button>
							) : null}
							{onOpenExcerpt ? (
								<button
									type="button"
									onClick={() => runAndClose(onOpenExcerpt)}
									className="earthly-display-popover__action"
								>
									<MapIcon className="size-3.5" aria-hidden="true" />
									<span>Map excerpt</span>
								</button>
							) : null}
							{onOpenShare ? (
								<button
									type="button"
									onClick={() => runAndClose(onOpenShare)}
									className="earthly-display-popover__action"
								>
									<Share2 className="size-3.5" aria-hidden="true" />
									<span>Share &amp; export</span>
								</button>
							) : null}
							{onOpenMapSettings ? (
								<button
									type="button"
									onClick={() => runAndClose(onOpenMapSettings)}
									className="earthly-display-popover__action"
								>
									<Settings2 className="size-3.5" aria-hidden="true" />
									<span>All map settings…</span>
								</button>
							) : null}
						</div>
					</div>
				) : null}
			</div>
		</>
	)
}
