import { Palette } from 'lucide-react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { executeEditorCommand } from '@/features/geo-editor/commands'
import {
	ToolPopoverAnchor,
	useToolPopoverControl,
	useToolPopoverFocusProps,
	type ToolPopoverControl,
} from '@/features/geo-editor/components/toolbar/toolPopoverControl'
import type { EditorFeature, EditorMode, GeoEditor } from '@/features/geo-editor/core'
import { getDisplayIconSvg, isBundledDisplayIcon } from '@/features/geo-editor/icons/displayIcon'
import { useEditorStore } from '@/features/geo-editor/store'
import {
	getGeometryCategory,
	type LineSymbolStyle,
} from '@/features/geo-editor/types/styleProperties'
import { BUILTIN_SYMBOL_PACKS, type SymbolPack, type SymbolPackPreset } from '@/lib/geo/symbolPacks'
import { cn } from '@/lib/utils'

export type ApplySymbologyPresetResult =
	| {
			action: 'applied'
			preset: SymbolPackPreset
			updatedCount: number
			skippedCount: number
	  }
	| {
			action: 'draw_mode'
			preset: SymbolPackPreset
			mode: EditorMode
			hadMismatchedSelection: boolean
	  }

export interface SymbologyPresetsPopoverProps {
	control?: ToolPopoverControl
	packs?: readonly SymbolPack[]
	onPresetAction?: (result: ApplySymbologyPresetResult) => void
}

export function drawModeForGeometryType(
	geometryType: SymbolPackPreset['geometryType'],
): 'draw_point' | 'draw_linestring' | 'draw_polygon' {
	if (geometryType === 'Point') return 'draw_point'
	if (geometryType === 'LineString') return 'draw_linestring'
	return 'draw_polygon'
}

function geometryLabel(geometryType: SymbolPackPreset['geometryType'], count = 1): string {
	if (geometryType === 'Point') return count === 1 ? 'point' : 'points'
	if (geometryType === 'LineString') return count === 1 ? 'line' : 'lines'
	return count === 1 ? 'polygon' : 'polygons'
}

function cloneStyleBag(style: Record<string, unknown>): Record<string, unknown> {
	return JSON.parse(JSON.stringify(style)) as Record<string, unknown>
}

/**
 * Apply a symbology preset to matching selected features, OR switch to the
 * matching draw mode when no selected features match the preset's geometry type.
 */
export function applySymbologyPreset(
	preset: SymbolPackPreset,
	editor: Pick<GeoEditor, 'getSelectedFeatures' | 'updateFeature' | 'setMode'> | null,
	setMode?: (mode: EditorMode) => void,
): ApplySymbologyPresetResult {
	const selected: EditorFeature[] = editor?.getSelectedFeatures() ?? []
	const matching = selected.filter(
		(feature) => getGeometryCategory(feature.geometry.type) === preset.geometryType,
	)

	if (editor && matching.length > 0) {
		for (const feature of matching) {
			editor.updateFeature(feature.id, {
				...feature,
				properties: {
					...feature.properties,
					...cloneStyleBag(preset.style),
				},
			})
		}
		return {
			action: 'applied',
			preset,
			updatedCount: matching.length,
			skippedCount: selected.length - matching.length,
		}
	}

	const mode = drawModeForGeometryType(preset.geometryType)
	if (setMode) {
		setMode(mode)
	} else if (editor) {
		editor.setMode(mode)
	}

	return {
		action: 'draw_mode',
		preset,
		mode,
		hadMismatchedSelection: selected.length > 0,
	}
}

function PresetSwatch({ preset }: { preset: SymbolPackPreset }) {
	const style = preset.style

	if (preset.geometryType === 'Point') {
		const color = typeof style.color === 'string' ? style.color : '#1d4ed8'
		const shape = style.markerShape
		const iconId = typeof style.displayIcon === 'string' ? style.displayIcon : undefined
		const svg = iconId && isBundledDisplayIcon(iconId) ? getDisplayIconSvg(iconId) : null

		if (shape === 'none') {
			return (
				<span
					aria-hidden="true"
					className="flex h-6 w-7 shrink-0 items-center justify-center rounded border border-border/60 bg-muted/40"
					style={{ color }}
				>
					{svg ? (
						<span
							className="[&_svg]:h-4 [&_svg]:w-4"
							// Trusted content: static bundled Lucide SVG strings only.
							// biome-ignore lint/security/noDangerouslySetInnerHtml: static bundled SVGs
							dangerouslySetInnerHTML={{ __html: svg }}
						/>
					) : (
						<span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
					)}
				</span>
			)
		}

		return (
			<span aria-hidden="true" className="flex h-6 w-7 shrink-0 items-center justify-center">
				<span
					className={cn(
						'flex items-center justify-center border border-white/90 text-white shadow-xs',
						shape === 'rect'
							? 'h-4 w-6 rounded-[2px]'
							: shape === 'square'
								? 'h-5 w-5 rounded-[2px]'
								: 'h-5 w-5 rounded-full',
					)}
					style={{ backgroundColor: color }}
				>
					{svg ? (
						<span
							className="[&_svg]:h-3 [&_svg]:w-3"
							// Trusted content: static bundled Lucide SVG strings only.
							// biome-ignore lint/security/noDangerouslySetInnerHtml: static bundled SVGs
							dangerouslySetInnerHTML={{ __html: svg }}
						/>
					) : null}
				</span>
			</span>
		)
	}

	if (preset.geometryType === 'LineString') {
		const strokeColor = typeof style.strokeColor === 'string' ? style.strokeColor : '#334155'
		const isDashed = style.lineDash === 'dashed' || style.lineDash === 'dotted'
		const lineSymbol = style.lineSymbol as LineSymbolStyle | undefined
		const icon = lineSymbol?.icon
		const alternateIcon = lineSymbol?.alternateIcon

		return (
			<span
				aria-hidden="true"
				className="flex h-6 w-7 shrink-0 items-center justify-center rounded border border-border/60 bg-muted/30"
			>
				<svg viewBox="0 0 28 16" className="h-4 w-7" aria-hidden="true">
					<line
						x1="2"
						y1="10"
						x2="26"
						y2="10"
						stroke={strokeColor}
						strokeWidth="2"
						strokeDasharray={isDashed ? '4 2' : undefined}
					/>
					{icon === 'triangle' && alternateIcon === 'semicircle' ? (
						<>
							<polygon points="7,10 10,4 13,10" fill={strokeColor} />
							<path d="M 16 10 A 3 3 0 0 1 22 10 Z" fill={strokeColor} />
						</>
					) : icon === 'triangle' ? (
						<>
							<polygon points="6,10 9,4 12,10" fill={strokeColor} />
							<polygon points="16,10 19,4 22,10" fill={strokeColor} />
						</>
					) : icon === 'semicircle' ? (
						<>
							<path d="M 6 10 A 3 3 0 0 1 12 10 Z" fill={strokeColor} />
							<path d="M 16 10 A 3 3 0 0 1 22 10 Z" fill={strokeColor} />
						</>
					) : icon === 'tick' ? (
						<>
							<line x1="9" y1="6" x2="9" y2="14" stroke={strokeColor} strokeWidth="1.8" />
							<line x1="15" y1="6" x2="15" y2="14" stroke={strokeColor} strokeWidth="1.8" />
							<line x1="21" y1="6" x2="21" y2="14" stroke={strokeColor} strokeWidth="1.8" />
						</>
					) : icon === 'cross' ? (
						<>
							<path d="M7,7 L11,13 M11,7 L7,13" stroke={strokeColor} strokeWidth="1.5" />
							<path d="M17,7 L21,13 M21,7 L17,13" stroke={strokeColor} strokeWidth="1.5" />
						</>
					) : icon === 'chevron' ? (
						<>
							<polyline
								points="9,6 13,10 9,14"
								fill="none"
								stroke={strokeColor}
								strokeWidth="1.8"
							/>
							<polyline
								points="16,6 20,10 16,14"
								fill="none"
								stroke={strokeColor}
								strokeWidth="1.8"
							/>
						</>
					) : style.labelPlacement === 'line' ? (
						<text x="14" y="7" textAnchor="middle" fontSize="6" fontWeight="600" fill={strokeColor}>
							Aa
						</text>
					) : null}
				</svg>
			</span>
		)
	}

	// Polygon preset swatch
	const fillColor = typeof style.fillColor === 'string' ? style.fillColor : '#1d4ed8'
	const fillPattern = style.fillPattern
	return (
		<span
			aria-hidden="true"
			className="flex h-6 w-7 shrink-0 items-center justify-center rounded border border-border/60 bg-muted/30"
		>
			<svg viewBox="0 0 24 16" className="h-4 w-6" aria-hidden="true">
				<rect
					x="2"
					y="2"
					width="20"
					height="12"
					rx="1.5"
					fill={fillColor}
					fillOpacity="0.22"
					stroke={fillColor}
					strokeWidth="1.5"
				/>
				{(fillPattern === 'hatch' || fillPattern === 'crosshatch') && (
					<>
						<line x1="4" y1="14" x2="12" y2="2" stroke={fillColor} strokeWidth="1" />
						<line x1="10" y1="14" x2="18" y2="2" stroke={fillColor} strokeWidth="1" />
						<line x1="16" y1="14" x2="22" y2="5" stroke={fillColor} strokeWidth="1" />
					</>
				)}
				{fillPattern === 'crosshatch' && (
					<>
						<line x1="4" y1="2" x2="12" y2="14" stroke={fillColor} strokeWidth="1" />
						<line x1="10" y1="2" x2="18" y2="14" stroke={fillColor} strokeWidth="1" />
					</>
				)}
				{fillPattern === 'dots' && (
					<>
						<circle cx="7" cy="6" r="1.2" fill={fillColor} />
						<circle cx="12" cy="6" r="1.2" fill={fillColor} />
						<circle cx="17" cy="6" r="1.2" fill={fillColor} />
						<circle cx="9.5" cy="10" r="1.2" fill={fillColor} />
						<circle cx="14.5" cy="10" r="1.2" fill={fillColor} />
					</>
				)}
			</svg>
		</span>
	)
}

export interface SymbologyPresetsContentProps {
	packs?: readonly SymbolPack[]
	selectedCount: number
	onSelectPreset: (preset: SymbolPackPreset) => void
}

/**
 * Inner body of the Symbol Packs popover, listing built-in starter packs and
 * one-click symbology presets. Exported for direct static/unit test rendering.
 */
export function SymbologyPresetsContent({
	packs = BUILTIN_SYMBOL_PACKS,
	selectedCount,
	onSelectPreset,
}: SymbologyPresetsContentProps) {
	return (
		<div className="space-y-3">
			<div className="space-y-0.5">
				<h2 className="text-sm font-medium">Symbol packs</h2>
				<p className="text-[11px] text-muted-foreground">
					{selectedCount > 0
						? `${selectedCount} selected — click a matching preset to apply, or another to draw.`
						: 'Select a feature to restyle it, or click any preset to start drawing.'}
				</p>
			</div>

			<div className="space-y-3">
				{packs.map((pack) => (
					<div key={pack.id} className="space-y-1.5">
						<div className="flex items-baseline justify-between gap-2 border-b border-border/70 pb-1">
							<h3 className="text-xs font-semibold text-foreground">{pack.name}</h3>
							<span className="text-[10px] text-muted-foreground">
								{pack.presets.length} presets
							</span>
						</div>
						<div className="grid grid-cols-1 gap-1">
							{pack.presets.map((preset) => {
								const badge =
									preset.geometryType === 'Point'
										? 'Point'
										: preset.geometryType === 'LineString'
											? 'Line'
											: 'Area'
								return (
									<button
										key={preset.id}
										type="button"
										onClick={() => onSelectPreset(preset)}
										className="flex w-full items-center gap-2 rounded-md border border-transparent px-1.5 py-1 text-left transition-colors hover:border-border hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
									>
										<PresetSwatch preset={preset} />
										<span className="min-w-0 flex-1">
											<span className="block truncate text-xs font-medium text-foreground">
												{preset.name}
											</span>
											{preset.description && (
												<span className="block truncate text-[10px] text-muted-foreground">
													{preset.description}
												</span>
											)}
										</span>
										<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
											{badge}
										</span>
									</button>
								)
							})}
						</div>
					</div>
				))}
			</div>
		</div>
	)
}

/**
 * Compact toolbar popover exposing the 3 built-in domain symbology starter packs
 * (Meteorology, Military History, Editorial Story) with one-click preset buttons.
 */
export function SymbologyPresetsPopover({
	control,
	packs = BUILTIN_SYMBOL_PACKS,
	onPresetAction,
}: SymbologyPresetsPopoverProps) {
	const [open, setOpen] = useToolPopoverControl(control)
	const focusProps = useToolPopoverFocusProps(control)
	const editor = useEditorStore((state) => state.editor)
	const selectedFeatureIds = useEditorStore((state) => state.selectedFeatureIds)

	const selectedCount = useMemo(() => selectedFeatureIds.length, [selectedFeatureIds])

	const handleSelectPreset = (preset: SymbolPackPreset) => {
		const result = applySymbologyPreset(preset, editor, (mode) => {
			executeEditorCommand('set_mode', { mode })
		})

		if (result.action === 'applied') {
			const targetNoun = geometryLabel(preset.geometryType, result.updatedCount)
			const skippedSuffix = result.skippedCount > 0 ? ` (skipped ${result.skippedCount} other)` : ''
			toast.success(
				`Applied ${preset.name} to ${result.updatedCount} ${targetNoun}${skippedSuffix}`,
			)
		} else {
			const drawNoun = geometryLabel(preset.geometryType, 1)
			const message = result.hadMismatchedSelection
				? `${preset.name} styles ${geometryLabel(preset.geometryType, 2)} — switched to draw ${drawNoun} mode.`
				: `Switched to draw ${drawNoun} mode for ${preset.name} — draw a ${drawNoun}, then click the preset to style it.`
			toast.info(message)
		}

		onPresetAction?.(result)
		setOpen(false)
	}

	return (
		<Popover open={open} onOpenChange={setOpen}>
			{control ? (
				<ToolPopoverAnchor anchorRef={control.anchorRef} />
			) : (
				<PopoverTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						aria-label="Symbol packs"
						title="Symbol packs"
						className={cn(
							'h-8 shrink-0 gap-1.5 px-2 text-xs',
							open &&
								'bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground',
						)}
					>
						<Palette className="h-3.5 w-3.5" />
						<span>Symbol packs</span>
					</Button>
				</PopoverTrigger>
			)}
			<PopoverContent
				aria-label="Symbol packs"
				className="max-h-[min(28rem,var(--radix-popover-content-available-height))] w-80 overflow-y-auto p-3"
				side="bottom"
				align="end"
				{...focusProps}
			>
				<SymbologyPresetsContent
					packs={packs}
					selectedCount={selectedCount}
					onSelectPreset={handleSelectPreset}
				/>
			</PopoverContent>
		</Popover>
	)
}
