import { RotateCcw } from 'lucide-react'
import { useId, useState } from 'react'
import type { EditorFeature } from '@/features/geo-editor/core'
import {
	DEFAULT_LINESTRING_STYLE,
	DEFAULT_POINT_STYLE,
	DEFAULT_POLYGON_STYLE,
	getGeometryCategory,
	type FillPattern,
	type GeometryCategory,
	type LabelPlacement,
	type LineSymbolSide,
	type LineSymbolStyle,
	type MarkerShape,
} from '@/features/geo-editor/types/styleProperties'
import { useEditorStore } from '@/features/geo-editor/store'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { DisplayIconPickerControl } from './DisplayIconPickerControl'

export interface StylePropertiesSectionProps {
	feature: EditorFeature
}

export type LineStampPresetId =
	| 'none'
	| 'cold-front'
	| 'warm-front'
	| 'occluded'
	| 'trench'
	| 'barbed'
	| 'chevron'

export const LINE_STAMP_PRESETS: ReadonlyArray<{
	id: LineStampPresetId
	label: string
	symbol?: LineSymbolStyle
}> = [
	{ id: 'none', label: 'None' },
	{
		id: 'cold-front',
		label: 'Cold front (triangle)',
		symbol: { icon: 'triangle', side: 'right', spacingPx: 28 },
	},
	{
		id: 'warm-front',
		label: 'Warm front (semicircle)',
		symbol: { icon: 'semicircle', side: 'right', spacingPx: 28 },
	},
	{
		id: 'occluded',
		label: 'Occluded',
		symbol: { icon: 'triangle', alternateIcon: 'semicircle', side: 'right', spacingPx: 28 },
	},
	{
		id: 'trench',
		label: 'Trench (tick)',
		symbol: { icon: 'tick', side: 'center', spacingPx: 18 },
	},
	{
		id: 'barbed',
		label: 'Barbed (cross)',
		symbol: { icon: 'cross', side: 'center', spacingPx: 22 },
	},
	{
		id: 'chevron',
		label: 'Chevron',
		symbol: { icon: 'chevron', side: 'center', spacingPx: 26 },
	},
]

export function resolveLineStampPreset(
	lineSymbol: LineSymbolStyle | undefined,
): LineStampPresetId | 'custom' {
	if (!lineSymbol || typeof lineSymbol.icon !== 'string' || !lineSymbol.icon) return 'none'
	const { icon, alternateIcon } = lineSymbol
	if (
		(icon === 'triangle' && alternateIcon === 'semicircle') ||
		(icon === 'semicircle' && alternateIcon === 'triangle')
	) {
		return 'occluded'
	}
	if (!alternateIcon) {
		if (icon === 'triangle') return 'cold-front'
		if (icon === 'semicircle') return 'warm-front'
		if (icon === 'tick') return 'trench'
		if (icon === 'cross') return 'barbed'
		if (icon === 'chevron') return 'chevron'
	}
	return 'custom'
}

export function buildLineSymbolForPreset(presetId: LineStampPresetId): LineSymbolStyle | undefined {
	const preset = LINE_STAMP_PRESETS.find((item) => item.id === presetId)
	return preset?.symbol ? { ...preset.symbol } : undefined
}

const FILL_PATTERN_OPTIONS: ReadonlyArray<{ value: FillPattern; label: string }> = [
	{ value: 'solid', label: 'Solid' },
	{ value: 'hatch', label: 'Hatch' },
	{ value: 'crosshatch', label: 'Crosshatch' },
	{ value: 'dots', label: 'Dots' },
]

const LINE_SYMBOL_SIDE_OPTIONS: ReadonlyArray<{ value: LineSymbolSide; label: string }> = [
	{ value: 'center', label: 'Center' },
	{ value: 'left', label: 'Left' },
	{ value: 'right', label: 'Right' },
]

export const MARKER_SHAPE_OPTIONS: ReadonlyArray<{ value: MarkerShape; label: string }> = [
	{ value: 'circle', label: 'Circle' },
	{ value: 'square', label: 'Square' },
	{ value: 'rect', label: 'Rect' },
	{ value: 'none', label: 'Bare' },
]

export const ICON_ROTATION_MIN = -180
export const ICON_ROTATION_MAX = 180

export function resolveMarkerShape(value: unknown): MarkerShape {
	if (value === 'square' || value === 'rect' || value === 'none') return value
	return 'circle'
}

export function resolveIconRotation(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return 0
	return Math.round(value)
}

export function clampIconRotation(value: number): number {
	if (!Number.isFinite(value)) return 0
	return Math.max(ICON_ROTATION_MIN, Math.min(ICON_ROTATION_MAX, Math.round(value)))
}

export function buildResetStyleProperties(
	properties: EditorFeature['properties'],
	category: GeometryCategory,
): Record<string, unknown> {
	const defaults =
		category === 'Point'
			? DEFAULT_POINT_STYLE
			: category === 'LineString'
				? DEFAULT_LINESTRING_STYLE
				: DEFAULT_POLYGON_STYLE

	const nextProperties: Record<string, unknown> = {
		...properties,
		...defaults,
		label: undefined,
	}
	delete nextProperties.displayIcon
	delete nextProperties.fillPattern
	delete nextProperties.labelPlacement
	delete nextProperties.labelSpacingPx
	delete nextProperties.lineSymbol
	delete nextProperties.markerShape
	delete nextProperties.iconRotation
	return nextProperties
}

/**
 * Geometry-aware style properties section.
 * Shows only relevant style controls based on geometry type.
 */
export function StylePropertiesSection({ feature }: StylePropertiesSectionProps) {
	const editor = useEditorStore((state) => state.editor)

	const geometryType = feature.geometry?.type ?? 'Polygon'
	const category = getGeometryCategory(geometryType)

	const onStyleChange = (key: string, value: string | number) => {
		if (!editor) return
		editor.updateFeature(feature.id, {
			...feature,
			properties: { ...feature.properties, [key]: value },
		})
	}

	// Set or CLEAR the displayIcon. Clearing must delete the key (not set
	// undefined) so the map layers' `['has', 'displayIcon']` filters flip back
	// to the plain-circle rendering.
	const onDisplayIconChange = (value: string | undefined) => {
		if (!editor) return
		const nextProperties = { ...feature.properties }
		if (value === undefined) {
			delete nextProperties.displayIcon
		} else {
			nextProperties.displayIcon = value
		}
		editor.updateFeature(feature.id, { ...feature, properties: nextProperties })
	}

	const onArrowheadsChange = (value: 'none' | 'start' | 'end' | 'both') => {
		if (!editor) return
		const nextProperties = { ...feature.properties }
		if (value === 'start' || value === 'both') nextProperties.arrowStart = true
		else delete nextProperties.arrowStart
		if (value === 'end' || value === 'both') nextProperties.arrowEnd = true
		else delete nextProperties.arrowEnd
		editor.updateFeature(feature.id, { ...feature, properties: nextProperties })
	}

	const onLineSymbolChange = (value: LineSymbolStyle | undefined) => {
		if (!editor) return
		const nextProperties = { ...feature.properties }
		if (value === undefined) {
			delete nextProperties.lineSymbol
		} else {
			nextProperties.lineSymbol = value
		}
		editor.updateFeature(feature.id, { ...feature, properties: nextProperties })
	}

	const onIconRotationChange = (value: number | undefined) => {
		if (!editor) return
		const nextProperties = { ...feature.properties }
		if (value === undefined) {
			delete nextProperties.iconRotation
		} else {
			nextProperties.iconRotation = clampIconRotation(value)
		}
		editor.updateFeature(feature.id, { ...feature, properties: nextProperties })
	}

	const resetToDefaults = () => {
		if (!editor) return
		const nextProperties = buildResetStyleProperties(feature.properties, category)

		editor.updateFeature(feature.id, {
			...feature,
			properties: nextProperties,
		})
	}

	return (
		<div className="space-y-2 p-2 bg-info/15 rounded-md border border-info/40">
			<div className="flex items-center justify-between">
				<span className="text-[10px] text-info uppercase tracking-wide font-medium">Style</span>
				<Button
					type="button"
					size="icon-xs"
					variant="ghost"
					className="h-5 w-5 text-info hover:text-info"
					onClick={resetToDefaults}
					title="Reset to defaults"
					aria-label="Reset style to defaults"
				>
					<RotateCcw className="h-3 w-3" />
				</Button>
			</div>

			{category === 'Point' && (
				<PointStyleControls
					feature={feature}
					onStyleChange={onStyleChange}
					onDisplayIconChange={onDisplayIconChange}
					onIconRotationChange={onIconRotationChange}
				/>
			)}

			{category === 'LineString' && (
				<LineStringStyleControls
					feature={feature}
					onStyleChange={onStyleChange}
					onArrowheadsChange={onArrowheadsChange}
					onLineSymbolChange={onLineSymbolChange}
				/>
			)}

			{category === 'Polygon' && (
				<PolygonStyleControls feature={feature} onStyleChange={onStyleChange} />
			)}

			{/* Label - available for all geometry types */}
			<LabelControl feature={feature} onStyleChange={onStyleChange} />
		</div>
	)
}

// ============================================================================
// Point Style Controls
// ============================================================================

function PointStyleControls({
	feature,
	onStyleChange,
	onDisplayIconChange,
	onIconRotationChange,
}: {
	feature: EditorFeature
	onStyleChange: (key: string, value: string | number) => void
	onDisplayIconChange: (value: string | undefined) => void
	onIconRotationChange: (value: number | undefined) => void
}) {
	const baseId = useId()
	const markerShapeHeadingId = `${baseId}-marker-shape`
	const rotationInputId = `${baseId}-icon-rotation`
	const [rotationDraft, setRotationDraft] = useState<string | null>(null)

	const markerShape = resolveMarkerShape(feature.properties?.markerShape)
	const iconRotation = resolveIconRotation(feature.properties?.iconRotation)
	const hasExplicitRotation =
		typeof feature.properties?.iconRotation === 'number' &&
		Number.isFinite(feature.properties.iconRotation) &&
		feature.properties.iconRotation !== 0

	const commitRotationDraft = (raw: string) => {
		const trimmed = raw.trim()
		if (trimmed === '' || trimmed === '-') {
			onIconRotationChange(undefined)
			return
		}
		const parsed = Number(trimmed)
		if (Number.isFinite(parsed)) {
			onIconRotationChange(clampIconRotation(parsed))
		}
	}

	return (
		<div className="space-y-1.5">
			{/* Color Row */}
			<div className="flex items-center gap-2">
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-8">Fill</span>
					<Input
						type="color"
						className="h-6 w-10 p-0.5 rounded border border-border"
						value={feature.properties?.color ?? DEFAULT_POINT_STYLE.color}
						onChange={(e) => onStyleChange('color', e.target.value)}
					/>
				</div>
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-8">Stroke</span>
					<Input
						type="color"
						className="h-6 w-10 p-0.5 rounded border border-border"
						value={feature.properties?.strokeColor ?? DEFAULT_POINT_STYLE.strokeColor}
						onChange={(e) => onStyleChange('strokeColor', e.target.value)}
					/>
				</div>
			</div>

			{/* Size Row */}
			<div className="flex items-center gap-2">
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-8">Size</span>
					<Input
						type="number"
						className="h-6 text-xs flex-1"
						min={2}
						max={32}
						value={feature.properties?.radius ?? DEFAULT_POINT_STYLE.radius}
						onChange={(e) => onStyleChange('radius', Number(e.target.value))}
					/>
				</div>
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-8">Width</span>
					<Input
						type="number"
						className="h-6 text-xs flex-1"
						min={0}
						max={10}
						value={feature.properties?.strokeWidth ?? DEFAULT_POINT_STYLE.strokeWidth}
						onChange={(e) => onStyleChange('strokeWidth', Number(e.target.value))}
					/>
				</div>
			</div>

			{/* Marker Shape Row */}
			<div className="space-y-1">
				<span id={markerShapeHeadingId} className="block text-[10px] text-muted-foreground">
					Marker shape
				</span>
				<fieldset
					aria-labelledby={markerShapeHeadingId}
					className="m-0 grid w-full grid-cols-4 rounded border border-border bg-card p-0.5"
				>
					<legend className="sr-only">Marker shape</legend>
					{MARKER_SHAPE_OPTIONS.map((option) => {
						const active = markerShape === option.value
						return (
							<button
								key={option.value}
								type="button"
								aria-pressed={active}
								onClick={() => onStyleChange('markerShape', option.value)}
								className={cn(
									'h-5 rounded-sm px-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
									active
										? 'bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground',
								)}
							>
								{option.label}
							</button>
						)
					})}
				</fieldset>
			</div>

			{/* Icon Row — renders the point as a bundled Lucide or custom NIP-30/Blossom icon */}
			<DisplayIconPickerControl
				value={feature.properties?.displayIcon as string | undefined}
				onChange={onDisplayIconChange}
			/>

			{/* Rotation Row */}
			<div className="flex items-center gap-1.5">
				<label
					htmlFor={rotationInputId}
					className="w-12 shrink-0 text-[10px] text-muted-foreground"
				>
					Rotation
				</label>
				<input
					type="range"
					aria-label="Rotation angle"
					className="h-5 min-w-0 flex-1 accent-primary"
					min={ICON_ROTATION_MIN}
					max={ICON_ROTATION_MAX}
					step={5}
					value={clampIconRotation(iconRotation)}
					onChange={(e) => {
						setRotationDraft(null)
						onIconRotationChange(clampIconRotation(Number(e.target.value)))
					}}
				/>
				<div className="flex shrink-0 items-center gap-0.5">
					<Input
						id={rotationInputId}
						type="number"
						className="h-6 w-14 px-1.5 text-right text-xs tabular-nums"
						min={ICON_ROTATION_MIN}
						max={ICON_ROTATION_MAX}
						step={1}
						value={rotationDraft ?? String(iconRotation)}
						onChange={(e) => {
							const next = e.target.value
							setRotationDraft(next)
							if (next !== '' && next !== '-') {
								const parsed = Number(next)
								if (Number.isFinite(parsed)) {
									onIconRotationChange(clampIconRotation(parsed))
								}
							}
						}}
						onBlur={() => {
							if (rotationDraft !== null) {
								commitRotationDraft(rotationDraft)
								setRotationDraft(null)
							}
						}}
						onKeyDown={(e) => {
							if (e.key === 'Enter' && rotationDraft !== null) {
								commitRotationDraft(rotationDraft)
								setRotationDraft(null)
							}
						}}
					/>
					<span className="text-[10px] text-muted-foreground" aria-hidden="true">
						°
					</span>
					<Button
						type="button"
						size="icon-xs"
						variant="ghost"
						className="h-6 w-6 shrink-0"
						onClick={() => {
							setRotationDraft(null)
							onIconRotationChange(undefined)
						}}
						disabled={!hasExplicitRotation}
						title="Reset rotation to 0°"
						aria-label="Reset rotation"
					>
						<RotateCcw className="h-3 w-3" />
					</Button>
				</div>
			</div>
		</div>
	)
}

// ============================================================================
// LineString Style Controls
// ============================================================================

function LineStringStyleControls({
	feature,
	onStyleChange,
	onArrowheadsChange,
	onLineSymbolChange,
}: {
	feature: EditorFeature
	onStyleChange: (key: string, value: string | number) => void
	onArrowheadsChange: (value: 'none' | 'start' | 'end' | 'both') => void
	onLineSymbolChange: (value: LineSymbolStyle | undefined) => void
}) {
	const baseId = useId()
	const labelPlacementHeadingId = `${baseId}-label-placement`
	const lineStampId = `${baseId}-line-stamp`
	const stampSideHeadingId = `${baseId}-stamp-side`

	const arrowheads =
		feature.properties?.arrowStart && feature.properties?.arrowEnd
			? 'both'
			: feature.properties?.arrowStart
				? 'start'
				: feature.properties?.arrowEnd
					? 'end'
					: 'none'
	const labelPlacement: LabelPlacement =
		feature.properties?.labelPlacement === 'line' ? 'line' : 'centroid'
	const lineSymbol = feature.properties?.lineSymbol as LineSymbolStyle | undefined
	const lineStampPreset = resolveLineStampPreset(lineSymbol)
	const lineStampSide: LineSymbolSide =
		lineSymbol?.side === 'left' || lineSymbol?.side === 'right' ? lineSymbol.side : 'center'

	const handlePresetChange = (value: string) => {
		if (value === 'custom') return
		onLineSymbolChange(buildLineSymbolForPreset(value as LineStampPresetId))
	}

	const handleSideChange = (side: LineSymbolSide) => {
		if (!lineSymbol) return
		onLineSymbolChange({ ...lineSymbol, side })
	}

	return (
		<div className="space-y-1.5">
			{/* Color & Pattern Row */}
			<div className="flex items-center gap-2">
				<div className="flex items-center gap-1">
					<span className="text-[10px] text-muted-foreground w-8">Color</span>
					<Input
						type="color"
						className="h-6 w-10 p-0.5 rounded border border-border"
						value={feature.properties?.strokeColor ?? DEFAULT_LINESTRING_STYLE.strokeColor}
						onChange={(e) => onStyleChange('strokeColor', e.target.value)}
					/>
				</div>
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-10">Pattern</span>
					<select
						className="h-6 text-xs flex-1 rounded border border-border bg-card px-1"
						value={feature.properties?.lineDash ?? DEFAULT_LINESTRING_STYLE.lineDash}
						onChange={(e) => onStyleChange('lineDash', e.target.value)}
					>
						<option value="solid">Solid</option>
						<option value="dashed">Dashed</option>
						<option value="dotted">Dotted</option>
					</select>
				</div>
			</div>

			{/* Width & Opacity Row */}
			<div className="flex items-center gap-2">
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-8">Width</span>
					<Input
						type="number"
						className="h-6 text-xs flex-1"
						min={1}
						max={20}
						value={feature.properties?.strokeWidth ?? DEFAULT_LINESTRING_STYLE.strokeWidth}
						onChange={(e) => onStyleChange('strokeWidth', Number(e.target.value))}
					/>
				</div>
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-10">Opacity</span>
					<Input
						type="range"
						className="h-6 flex-1"
						min={0}
						max={1}
						step={0.1}
						value={feature.properties?.strokeOpacity ?? DEFAULT_LINESTRING_STYLE.strokeOpacity}
						onChange={(e) => onStyleChange('strokeOpacity', Number(e.target.value))}
					/>
				</div>
			</div>
			<div className="flex items-center gap-1">
				<span className="w-14 shrink-0 text-[10px] text-muted-foreground">Arrows</span>
				<select
					className="h-6 flex-1 rounded border border-border bg-card px-1 text-xs"
					value={arrowheads}
					onChange={(event) =>
						onArrowheadsChange(event.target.value as 'none' | 'start' | 'end' | 'both')
					}
				>
					<option value="none">None</option>
					<option value="end">End</option>
					<option value="start">Start</option>
					<option value="both">Both ends</option>
				</select>
			</div>

			{/* Line label placement toggle (Centroid · Along line) */}
			<div className="flex items-center gap-1">
				<span
					id={labelPlacementHeadingId}
					className="w-14 shrink-0 text-[10px] text-muted-foreground"
				>
					Line label
				</span>
				<fieldset
					aria-labelledby={labelPlacementHeadingId}
					className="m-0 grid flex-1 grid-cols-2 rounded border border-border bg-card p-0.5"
				>
					<legend className="sr-only">Line label</legend>
					{(
						[
							{ value: 'centroid', label: 'Centroid' },
							{ value: 'line', label: 'Along line' },
						] as const
					).map((option) => {
						const active = labelPlacement === option.value
						return (
							<button
								key={option.value}
								type="button"
								aria-pressed={active}
								onClick={() => onStyleChange('labelPlacement', option.value)}
								className={cn(
									'h-5 rounded-sm px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
									active
										? 'bg-primary text-primary-foreground'
										: 'text-muted-foreground hover:text-foreground',
								)}
							>
								{option.label}
							</button>
						)
					})}
				</fieldset>
			</div>

			{/* Line stamp selector + optional side toggle */}
			<div className="flex items-center gap-1">
				<label htmlFor={lineStampId} className="w-14 shrink-0 text-[10px] text-muted-foreground">
					Line stamp
				</label>
				<select
					id={lineStampId}
					className="h-6 flex-1 rounded border border-border bg-card px-1 text-xs"
					value={lineStampPreset}
					onChange={(event) => handlePresetChange(event.target.value)}
				>
					{LINE_STAMP_PRESETS.map((preset) => (
						<option key={preset.id} value={preset.id}>
							{preset.label}
						</option>
					))}
					{lineStampPreset === 'custom' && lineSymbol ? (
						<option value="custom">Custom ({lineSymbol.icon})</option>
					) : null}
				</select>
			</div>

			{lineStampPreset !== 'none' && lineSymbol ? (
				<div className="flex items-center gap-1">
					<span id={stampSideHeadingId} className="w-14 shrink-0 text-[10px] text-muted-foreground">
						Side
					</span>
					<fieldset
						aria-labelledby={stampSideHeadingId}
						className="m-0 grid flex-1 grid-cols-3 rounded border border-border bg-card p-0.5"
					>
						<legend className="sr-only">Stamp side</legend>
						{LINE_SYMBOL_SIDE_OPTIONS.map((option) => {
							const active = lineStampSide === option.value
							return (
								<button
									key={option.value}
									type="button"
									aria-pressed={active}
									onClick={() => handleSideChange(option.value)}
									className={cn(
										'h-5 rounded-sm px-1 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring',
										active
											? 'bg-primary text-primary-foreground'
											: 'text-muted-foreground hover:text-foreground',
									)}
								>
									{option.label}
								</button>
							)
						})}
					</fieldset>
				</div>
			) : null}
		</div>
	)
}

// ============================================================================
// Polygon Style Controls
// ============================================================================

function PolygonStyleControls({
	feature,
	onStyleChange,
}: {
	feature: EditorFeature
	onStyleChange: (key: string, value: string | number) => void
}) {
	const fillPatternId = useId()
	const currentFillPattern: FillPattern =
		feature.properties?.fillPattern === 'hatch' ||
		feature.properties?.fillPattern === 'crosshatch' ||
		feature.properties?.fillPattern === 'dots'
			? feature.properties.fillPattern
			: 'solid'

	return (
		<div className="space-y-1.5">
			{/* Fill Row */}
			<div className="flex items-center gap-2">
				<div className="flex items-center gap-1">
					<span className="text-[10px] text-muted-foreground w-8">Fill</span>
					<Input
						type="color"
						className="h-6 w-10 p-0.5 rounded border border-border"
						value={feature.properties?.fillColor ?? DEFAULT_POLYGON_STYLE.fillColor}
						onChange={(e) => onStyleChange('fillColor', e.target.value)}
					/>
				</div>
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-10">Opacity</span>
					<Input
						type="range"
						className="h-6 flex-1"
						min={0}
						max={1}
						step={0.05}
						value={feature.properties?.fillOpacity ?? DEFAULT_POLYGON_STYLE.fillOpacity}
						onChange={(e) => onStyleChange('fillOpacity', Number(e.target.value))}
					/>
				</div>
			</div>

			{/* Fill Pattern Row */}
			<div className="flex items-center gap-1">
				<label htmlFor={fillPatternId} className="w-14 shrink-0 text-[10px] text-muted-foreground">
					Fill pattern
				</label>
				<select
					id={fillPatternId}
					className="h-6 flex-1 rounded border border-border bg-card px-1 text-xs"
					value={currentFillPattern}
					onChange={(event) => onStyleChange('fillPattern', event.target.value as FillPattern)}
				>
					{FILL_PATTERN_OPTIONS.map((option) => (
						<option key={option.value} value={option.value}>
							{option.label}
						</option>
					))}
				</select>
			</div>

			{/* Stroke Row */}
			<div className="flex items-center gap-2">
				<div className="flex items-center gap-1">
					<span className="text-[10px] text-muted-foreground w-8">Stroke</span>
					<Input
						type="color"
						className="h-6 w-10 p-0.5 rounded border border-border"
						value={feature.properties?.strokeColor ?? DEFAULT_POLYGON_STYLE.strokeColor}
						onChange={(e) => onStyleChange('strokeColor', e.target.value)}
					/>
				</div>
				<div className="flex items-center gap-1 flex-1">
					<span className="text-[10px] text-muted-foreground w-10">Width</span>
					<Input
						type="number"
						className="h-6 text-xs flex-1"
						min={0}
						max={10}
						value={feature.properties?.strokeWidth ?? DEFAULT_POLYGON_STYLE.strokeWidth}
						onChange={(e) => onStyleChange('strokeWidth', Number(e.target.value))}
					/>
				</div>
			</div>
		</div>
	)
}

// ============================================================================
// Label Control (available for all geometry types)
// ============================================================================

function LabelControl({
	feature,
	onStyleChange,
}: {
	feature: EditorFeature
	onStyleChange: (key: string, value: string | number) => void
}) {
	return (
		<div className="flex items-center gap-1 pt-1 border-t border-info/40">
			<span className="text-[10px] text-muted-foreground w-8">Label</span>
			<Input
				type="text"
				className="h-6 text-xs flex-1"
				placeholder="Optional label..."
				value={(feature.properties?.label as string) ?? ''}
				onChange={(e) => onStyleChange('label', e.target.value)}
			/>
		</div>
	)
}
