import { booleanPointInPolygon, point, pointOnFeature } from '@turf/turf'
import type { Feature, FeatureCollection, Geometry, Position } from 'geojson'
import {
	ChevronDown,
	ExternalLink,
	GripHorizontal,
	MapPin,
	MessageSquarePlus,
	Minimize2,
	Trash2,
	X,
} from 'lucide-react'
import type * as maplibregl from 'maplibre-gl'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { BlossomUploaderButton } from '@/components/blossom/BlossomUploaderButton'
import type { GeoFeatureItem } from '@/components/editor/GeoRichTextEditor'
import { GeoRichTextEditor } from '@/components/editor/DeferredGeoRichTextEditor'
import { RichContentRenderer } from '@/components/editor/RichContentRenderer'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import {
	createMapCallout,
	getFeatureCallouts,
	type MapCallout,
	type MapCalloutSide,
} from '@/lib/geo/callouts'
import type { EditorFeature } from '../core/types'
import {
	calloutPresentation,
	defaultCalloutDisplayMode,
	resolveCalloutLayout,
	type CalloutDisplayMode,
	type ScreenPoint,
} from './layout'
import { CalloutImageUrlInput, CalloutMediaPreview } from './CalloutMediaPreview'

export interface VisibleCalloutDataset {
	key: string
	collection: FeatureCollection
}

interface MapCalloutsProps {
	mapRef: RefObject<maplibregl.Map | null>
	mounted: boolean
	enabled: boolean
	displayMode: CalloutDisplayMode
	draftFeatures: EditorFeature[]
	draftVisible: boolean
	selectedFeatureIds: string[]
	authoringFeatureId: string | null
	canAuthor: boolean
	visibleDatasets: VisibleCalloutDataset[]
	availableFeatures?: GeoFeatureItem[]
	onCalloutsChange: (featureId: string, callouts: MapCallout[]) => void
	onComposerComplete?: () => void
	onMentionVisibilityToggle?: (
		address: string,
		featureId: string | undefined,
		visible: boolean,
	) => void
	onMentionZoomTo?: (address: string, featureId: string | undefined) => void
}

interface CalloutEntry {
	key: string
	featureId: string
	feature: Feature
	callout: MapCallout | null
	editable: boolean
	selected: boolean
}

function positionsInGeometry(geometry: Geometry): Position[] {
	if (geometry.type === 'GeometryCollection') {
		return geometry.geometries.flatMap(positionsInGeometry)
	}
	const out: Position[] = []
	const visit = (value: unknown): void => {
		if (!Array.isArray(value)) return
		if (value.length >= 2 && typeof value[0] === 'number' && typeof value[1] === 'number') {
			out.push(value as Position)
			return
		}
		value.forEach(visit)
	}
	visit(geometry.coordinates)
	return out
}

function isInside(pointValue: ScreenPoint, width: number, height: number, margin = 10): boolean {
	return (
		pointValue.x >= -margin &&
		pointValue.y >= -margin &&
		pointValue.x <= width + margin &&
		pointValue.y <= height + margin
	)
}

/** Pick a stable visible portion of the geometry; an offscreen feature stays hidden. */
function screenAnchorForFeature(
	feature: Feature,
	map: maplibregl.Map,
	visibleHeight?: number,
): ScreenPoint | null {
	if (!feature.geometry) return null
	const container = map.getContainer()
	const width = container.clientWidth
	const height = visibleHeight ?? container.clientHeight
	const center = { x: width / 2, y: height / 2 }
	const project = (position: Position): ScreenPoint => {
		const projected = map.project([position[0] ?? 0, position[1] ?? 0])
		return { x: projected.x, y: projected.y }
	}

	const visibleVertices = positionsInGeometry(feature.geometry)
		.map(project)
		.filter((candidate) => isInside(candidate, width, height))
		.sort(
			(a, b) =>
				Math.hypot(a.x - center.x, a.y - center.y) - Math.hypot(b.x - center.x, b.y - center.y),
		)
	if (visibleVertices[0]) return visibleVertices[0]

	try {
		const representative = pointOnFeature(feature)
		const anchor = project(representative.geometry.coordinates)
		if (isInside(anchor, width, height)) return anchor
	} catch {
		// Invalid geometry is ignored by the overlay; the map layer owns validation.
	}

	if (feature.geometry.type === 'Polygon' || feature.geometry.type === 'MultiPolygon') {
		try {
			const geographicCenter = map.unproject([center.x, center.y])
			if (
				booleanPointInPolygon(point([geographicCenter.lng, geographicCenter.lat]), feature.geometry)
			) {
				return center
			}
		} catch {
			return null
		}
	}

	return null
}

export function estimatedFullHeight(
	callout: MapCallout | null,
	editing: boolean,
	expanded: boolean,
): number {
	if (editing) return callout ? 296 : 196
	if (!expanded) return callout?.media?.length ? 104 : 94
	const text = callout?.text ?? ''
	const lines = Math.min(16, Math.max(1, text.split('\n').length + Math.ceil(text.length / 44)))
	return Math.min(340, 44 + lines * 15 + (callout?.media?.length ? 112 : 0))
}

function calloutNeedsExpansion(callout: MapCallout | null): boolean {
	if (!callout) return false
	return (
		Boolean(callout.media?.length) ||
		callout.text.length > 116 ||
		callout.text.split('\n').length > 3
	)
}

function QuickAddCallout({
	onAdd,
	availableFeatures,
}: {
	onAdd: (text: string) => void
	availableFeatures?: GeoFeatureItem[]
}) {
	const [text, setText] = useState('')
	return (
		<div className="flex h-full flex-col p-3" data-testid="map-callout-composer">
			<div className="mb-2 flex items-center gap-2 text-xs font-semibold">
				<MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
				Add map callout
			</div>
			<GeoRichTextEditor
				initialValue={text}
				placeholder="Put a note directly on the map… Type $ to reference geometry."
				availableFeatures={availableFeatures}
				onChange={setText}
				rows={3}
				showToolbar={false}
				searchRelayMentions={false}
				className="min-h-0 flex-1 text-xs"
			/>
			<div className="mt-2 flex justify-end">
				<Button size="sm" className="h-7" disabled={!text.trim()} onClick={() => onAdd(text)}>
					Add to map
				</Button>
			</div>
		</div>
	)
}

export function MapCallouts({
	mapRef,
	mounted,
	enabled,
	displayMode,
	draftFeatures,
	draftVisible,
	selectedFeatureIds,
	authoringFeatureId,
	canAuthor,
	visibleDatasets,
	availableFeatures,
	onCalloutsChange,
	onComposerComplete,
	onMentionVisibilityToggle,
	onMentionZoomTo,
}: MapCalloutsProps) {
	const [revision, setRevision] = useState(0)
	const [expandedKey, setExpandedKey] = useState<string | null>(null)
	const [collapsedKeys, setCollapsedKeys] = useState<Set<string>>(() => new Set())
	const [dragOffsets, setDragOffsets] = useState<Record<string, [number, number]>>({})
	const frameRef = useRef<number | null>(null)
	const dragCleanupRef = useRef<(() => void) | null>(null)
	const draftFeaturesRef = useRef(draftFeatures)
	draftFeaturesRef.current = draftFeatures

	useEffect(() => {
		const map = mapRef.current
		if (!mounted || !map) return
		const update = () => {
			if (frameRef.current !== null) return
			frameRef.current = requestAnimationFrame(() => {
				frameRef.current = null
				setRevision((value) => value + 1)
			})
		}
		map.on('move', update)
		map.on('resize', update)
		return () => {
			map.off('move', update)
			map.off('resize', update)
			if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
		}
	}, [mapRef, mounted])

	useEffect(() => () => dragCleanupRef.current?.(), [])
	useEffect(() => {
		if (displayMode !== 'full') setExpandedKey(null)
	}, [displayMode])

	const entries = useMemo(() => {
		const result: CalloutEntry[] = []
		const selected = new Set(selectedFeatureIds)
		if (draftVisible) {
			for (const feature of draftFeatures) {
				const featureSelected = selected.has(feature.id)
				const featureComposing = canAuthor && featureSelected && authoringFeatureId === feature.id
				const callouts = getFeatureCallouts(feature)
				for (const callout of callouts) {
					result.push({
						key: `draft:${feature.id}:${callout.id}`,
						featureId: feature.id,
						feature,
						callout,
						// Existing callouts are part of the draft editing surface. Their text,
						// placement, media, and removal controls stay directly available without
						// selecting the anchor or opening a second editor mode.
						editable: canAuthor,
						selected: featureSelected,
					})
				}
				if (featureComposing) {
					result.push({
						key: `draft:${feature.id}:new`,
						featureId: feature.id,
						feature,
						callout: null,
						editable: true,
						selected: true,
					})
				}
			}
		}
		for (const dataset of visibleDatasets) {
			dataset.collection.features.forEach((feature, featureIndex) => {
				const featureId = String(feature.id ?? feature.properties?.featureId ?? featureIndex)
				getFeatureCallouts(feature).forEach((callout) => {
					result.push({
						key: `${dataset.key}:${featureId}:${callout.id}`,
						featureId,
						feature,
						callout,
						editable: false,
						selected: false,
					})
				})
			})
		}
		return result
	}, [
		authoringFeatureId,
		canAuthor,
		draftFeatures,
		draftVisible,
		selectedFeatureIds,
		visibleDatasets,
	])

	const updateCallout = useCallback(
		(entry: CalloutEntry, update: (callout: MapCallout) => MapCallout) => {
			if (!entry.callout) return
			const currentFeature =
				draftFeaturesRef.current.find((feature) => feature.id === entry.featureId) ?? entry.feature
			const callouts = getFeatureCallouts(currentFeature).map((callout) =>
				callout.id === entry.callout?.id ? update(callout) : callout,
			)
			onCalloutsChange(entry.featureId, callouts)
		},
		[onCalloutsChange],
	)
	const currentCalloutsFor = useCallback(
		(entry: CalloutEntry) =>
			getFeatureCallouts(
				draftFeaturesRef.current.find((feature) => feature.id === entry.featureId) ?? entry.feature,
			),
		[],
	)

	const beginDrag = useCallback(
		(event: React.PointerEvent, entry: CalloutEntry) => {
			if (!entry.callout) return
			const target = event.target as HTMLElement
			if (target.closest('button, input, select, textarea, a')) return
			event.preventDefault()
			event.stopPropagation()
			dragCleanupRef.current?.()
			const start = { x: event.clientX, y: event.clientY }
			const initial = entry.callout.placement?.offset ?? [0, 0]
			let nextOffset: [number, number] = initial
			const onMove = (moveEvent: PointerEvent) => {
				nextOffset = [
					Math.round(initial[0] + moveEvent.clientX - start.x),
					Math.round(initial[1] + moveEvent.clientY - start.y),
				]
				setDragOffsets((current) => ({ ...current, [entry.key]: nextOffset }))
			}
			const cleanup = () => {
				window.removeEventListener('pointermove', onMove)
				window.removeEventListener('pointerup', onUp)
				window.removeEventListener('pointercancel', onUp)
				dragCleanupRef.current = null
			}
			const onUp = () => {
				cleanup()
				setDragOffsets((current) => {
					const next = { ...current }
					delete next[entry.key]
					return next
				})
				if (nextOffset[0] !== initial[0] || nextOffset[1] !== initial[1]) {
					updateCallout(entry, (callout) => ({
						...callout,
						placement: { ...callout.placement, offset: nextOffset },
					}))
				}
			}
			window.addEventListener('pointermove', onMove)
			window.addEventListener('pointerup', onUp)
			window.addEventListener('pointercancel', onUp)
			dragCleanupRef.current = cleanup
		},
		[updateCallout],
	)

	const map = mapRef.current
	if (!enabled || !mounted || !map) return null
	void revision
	const container = map.getContainer()
	const bottomInset =
		typeof getComputedStyle === 'function'
			? Number.parseFloat(getComputedStyle(container).getPropertyValue('--mobile-sheet-height'))
			: Number.NaN
	const viewport = {
		width: container.clientWidth,
		height: Math.max(80, container.clientHeight - (Number.isFinite(bottomInset) ? bottomInset : 0)),
	}
	const visibleEntries = entries
		.map((entry) => ({
			entry,
			anchor: screenAnchorForFeature(entry.feature, map, viewport.height),
		}))
		.filter((item): item is { entry: CalloutEntry; anchor: ScreenPoint } => item.anchor !== null)
	const entryByKey = new Map(visibleEntries.map(({ entry }) => [entry.key, entry]))
	const automaticPriorityKey = expandedKey
		? null
		: (visibleEntries.find(({ entry }) => entry.callout === null)?.entry.key ??
			visibleEntries.find(
				({ entry }) => entry.editable && entry.selected && !collapsedKeys.has(entry.key),
			)?.entry.key ??
			visibleEntries.find(({ entry }) => entry.editable && !collapsedKeys.has(entry.key))?.entry
				.key ??
			null)
	const automaticDisplayMode = defaultCalloutDisplayMode({
		zoom: map.getZoom(),
		viewport,
		calloutCount: visibleEntries.length,
	})
	const layouts = resolveCalloutLayout(
		visibleEntries.map(({ entry, anchor }) => {
			const explicitlyExpanded = expandedKey === entry.key
			const explicitlyCollapsed = collapsedKeys.has(entry.key)
			const presentation = calloutPresentation({
				displayMode,
				automaticDisplayMode,
				automaticPriority: automaticPriorityKey === entry.key,
				explicitlyExpanded,
				explicitlyCollapsed,
				isComposer: entry.callout === null,
			})
			return {
				key: entry.key,
				anchor,
				preferredSide: entry.callout?.placement?.side ?? 'auto',
				offset: dragOffsets[entry.key] ?? entry.callout?.placement?.offset ?? [0, 0],
				fullSize: {
					width: Math.min(
						entry.editable || explicitlyExpanded ? 286 : 252,
						Math.max(196, viewport.width - 24),
					),
					height: estimatedFullHeight(entry.callout, entry.editable, explicitlyExpanded),
				},
				...presentation,
			}
		}),
		viewport,
	)

	return (
		<div className="pointer-events-none absolute inset-0 z-[19] overflow-hidden">
			<svg className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
				{layouts.map((layout) => {
					const entry = entryByKey.get(layout.key)
					if (!entry || entry.callout?.placement?.leader === 'none') return null
					return (
						<line
							key={layout.key}
							x1={layout.anchor.x}
							y1={layout.anchor.y}
							x2={layout.connector.x}
							y2={layout.connector.y}
							className="stroke-foreground/55"
							strokeWidth="1.5"
							vectorEffect="non-scaling-stroke"
						/>
					)
				})}
			</svg>

			{layouts.map((layout) => {
				const entry = entryByKey.get(layout.key)
				if (!entry) return null
				const callout = entry.callout
				const explicitlyExpanded = expandedKey === layout.key
				const cardStyle = {
					left: layout.card.x,
					top: layout.card.y,
					width: layout.card.width,
					height: layout.card.height,
				}

				if (layout.mode === 'collapsed') {
					return (
						<div
							key={layout.key}
							style={cardStyle}
							data-callout-state="collapsed"
							className="pointer-events-none absolute flex items-center justify-center"
						>
							<button
								type="button"
								onClick={() => {
									setCollapsedKeys((current) => {
										if (!current.has(layout.key)) return current
										const next = new Set(current)
										next.delete(layout.key)
										return next
									})
									setExpandedKey(layout.key)
								}}
								className="pointer-events-auto flex size-[30px] items-center justify-center rounded-full border border-foreground/20 bg-background/95 text-foreground shadow-md backdrop-blur transition-transform hover:scale-105"
								aria-label={`Expand callout${callout?.title ? `: ${callout.title}` : ''}`}
							>
								<MapPin className="h-3.5 w-3.5" />
							</button>
						</div>
					)
				}

				if (layout.mode === 'compact') {
					return (
						<div
							key={layout.key}
							style={cardStyle}
							data-callout-state="compact"
							className="pointer-events-none absolute flex items-center gap-1.5 overflow-hidden rounded-[4px] border border-foreground/15 bg-background/95 px-2 text-left shadow-md backdrop-blur"
						>
							{callout?.media?.length ? (
								<CalloutMediaPreview media={callout.media} thumbnail className="size-8" />
							) : (
								<MapPin className="h-3.5 w-3.5 shrink-0 text-primary" />
							)}
							<span className="min-w-0 flex-1">
								{callout?.title ? (
									<span className="block truncate text-[11px] font-semibold">{callout.title}</span>
								) : null}
								<span className="block truncate text-[11px] text-muted-foreground">
									{callout?.text || 'Map callout'}
								</span>
							</span>
							<button
								type="button"
								onClick={() => setExpandedKey(layout.key)}
								className="pointer-events-auto -mr-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
								aria-label={`Expand callout${callout?.title ? `: ${callout.title}` : ''}`}
							>
								<ChevronDown className="h-3.5 w-3.5 -rotate-90" />
							</button>
						</div>
					)
				}

				return (
					<article
						key={layout.key}
						aria-label={`Map callout${callout?.title ? `: ${callout.title}` : ''}`}
						style={cardStyle}
						data-callout-state="full"
						data-callout-expanded={explicitlyExpanded ? 'true' : 'false'}
						className={cn(
							'absolute overflow-hidden rounded-[5px] border border-foreground/15 bg-background/95 text-foreground shadow-[0_8px_22px_rgba(0,0,0,0.16)] backdrop-blur-md',
							entry.editable || explicitlyExpanded ? 'pointer-events-auto' : 'pointer-events-none',
							entry.selected && 'border-primary/55 ring-1 ring-primary/20',
						)}
					>
						{entry.editable ? (
							callout ? (
								<div className="flex h-full flex-col">
									<div
										className="flex h-8 shrink-0 cursor-grab touch-none items-center gap-1.5 border-b border-border/70 bg-muted/50 px-2 active:cursor-grabbing"
										onPointerDown={(event) => beginDrag(event, entry)}
										title="Drag to position this callout"
									>
										<GripHorizontal className="h-3.5 w-3.5 text-muted-foreground" />
										<span className="text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
											Map callout
										</span>
										<div className="flex-1" />
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											className="h-6 w-6"
											onClick={() => {
												setExpandedKey((current) => (current === entry.key ? null : current))
												setCollapsedKeys((current) => new Set(current).add(entry.key))
											}}
											aria-label={`Collapse callout${callout.title ? `: ${callout.title}` : ''}`}
											title="Collapse callout to a map pin"
										>
											<Minimize2 className="h-3.5 w-3.5" />
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											className="h-6 w-6 text-destructive"
											onClick={() =>
												onCalloutsChange(
													entry.featureId,
													currentCalloutsFor(entry).filter((item) => item.id !== callout.id),
												)
											}
											aria-label="Delete callout"
										>
											<Trash2 className="h-3.5 w-3.5" />
										</Button>
									</div>
									<div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto overscroll-contain p-2">
										<Input
											value={callout.title ?? ''}
											placeholder="Optional title"
											onChange={(event) =>
												updateCallout(entry, (item) => ({
													...item,
													title: event.target.value || undefined,
												}))
											}
											className="h-7 font-medium"
										/>
										<GeoRichTextEditor
											initialValue={callout.text}
											placeholder="Callout text… Type $ to reference geometry."
											availableFeatures={availableFeatures}
											searchRelayMentions={false}
											onChange={(text) => updateCallout(entry, (item) => ({ ...item, text }))}
											rows={2}
											showToolbar={false}
											className="min-h-[64px] [&_.ProseMirror]:!min-h-[62px] [&_.ProseMirror]:!px-2.5 [&_.ProseMirror]:!py-1.5"
										/>
										<div className="flex items-center gap-1.5">
											<select
												value={callout.placement?.side ?? 'auto'}
												onChange={(event) =>
													updateCallout(entry, (item) => ({
														...item,
														placement: {
															...item.placement,
															side: event.target.value as MapCalloutSide,
														},
													}))
												}
												className="h-7 rounded-[3px] border border-input bg-background px-2 text-[11px]"
												aria-label="Callout placement"
											>
												<option value="auto">Auto place</option>
												<option value="top">Above</option>
												<option value="right">Right</option>
												<option value="bottom">Below</option>
												<option value="left">Left</option>
											</select>
											<Button
												type="button"
												variant="outline"
												size="sm"
												className="h-7 px-2 text-[11px]"
												onClick={() =>
													updateCallout(entry, (item) => ({
														...item,
														placement: {
															...item.placement,
															leader: item.placement?.leader === 'none' ? 'line' : 'none',
														},
													}))
												}
											>
												{callout.placement?.leader === 'none' ? 'Add leader' : 'No leader'}
											</Button>
											<BlossomUploaderButton
												onUploaded={(upload) =>
													updateCallout(entry, (item) => ({
														...item,
														media: [
															...(item.media ?? []),
															{
																url: upload.url,
																mimeType: upload.mimeType,
																sha256: upload.sha256,
																size: upload.size,
																alt: upload.fileName,
															},
														],
													}))
												}
												accept="image/*,video/*"
												multiple
												buttonLabel="Add media"
												buttonVariant="outline"
												buttonSize="sm"
												className="h-7"
												iconOnly
											/>
										</div>
										<CalloutImageUrlInput
											onAdd={(media) =>
												updateCallout(entry, (item) => ({
													...item,
													media: item.media?.some((attachment) => attachment.url === media.url)
														? item.media
														: [...(item.media ?? []), media],
												}))
											}
										/>
										{callout.media?.length ? (
											<div
												data-callout-edit-media=""
												className="flex items-start gap-2 rounded-[4px] border border-border/70 bg-muted/30 p-1.5"
											>
												<CalloutMediaPreview
													media={callout.media}
													thumbnail
													className="size-12 shrink-0"
												/>
												<div className="flex min-w-0 flex-1 flex-wrap gap-1">
													{callout.media.map((media, mediaIndex) => (
														<span
															key={media.sha256 ?? media.url}
															className="flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-1 text-[10px]"
														>
															<span className="max-w-[140px] truncate">
																{media.alt || media.url}
															</span>
															<button
																type="button"
																onClick={() =>
																	updateCallout(entry, (item) => ({
																		...item,
																		media: item.media?.filter((_, index) => index !== mediaIndex),
																	}))
																}
																aria-label="Remove media"
															>
																<X className="h-3 w-3" />
															</button>
														</span>
													))}
												</div>
											</div>
										) : null}
									</div>
								</div>
							) : (
								<QuickAddCallout
									onAdd={(text) => {
										onCalloutsChange(entry.featureId, [
											...currentCalloutsFor(entry),
											createMapCallout(text),
										])
										onComposerComplete?.()
									}}
									availableFeatures={availableFeatures}
								/>
							)
						) : (
							<div className="flex h-full flex-col p-2">
								<div className="mb-0.5 flex shrink-0 items-start gap-1.5">
									<MapPin className="mt-px h-3 w-3 shrink-0 text-primary" />
									<div className="min-w-0 flex-1">
										{callout?.title ? (
											<h3 className="truncate text-[11px] font-semibold leading-tight">
												{callout.title}
											</h3>
										) : null}
									</div>
									{explicitlyExpanded || calloutNeedsExpansion(callout) ? (
										<button
											type="button"
											onClick={() => setExpandedKey(explicitlyExpanded ? null : layout.key)}
											className="pointer-events-auto -mr-1 -mt-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
											aria-label={`${explicitlyExpanded ? 'Collapse' : 'Expand'} callout${callout?.title ? `: ${callout.title}` : ''}`}
										>
											<ChevronDown
												className={cn(
													'h-3.5 w-3.5 transition-transform',
													explicitlyExpanded && 'rotate-180',
												)}
											/>
										</button>
									) : null}
								</div>
								<div
									className={cn(
										'min-h-0 flex-1 text-[11px] leading-[1.35]',
										explicitlyExpanded
											? 'overflow-y-auto overscroll-contain'
											: 'flex items-start gap-2 overflow-clip',
									)}
								>
									{!explicitlyExpanded && callout?.media?.length ? (
										<CalloutMediaPreview
											media={callout.media}
											thumbnail
											className="size-11 shrink-0"
										/>
									) : null}
									<RichContentRenderer
										content={callout?.text ?? ''}
										availableFeatures={availableFeatures}
										onMentionVisibilityToggle={onMentionVisibilityToggle}
										onMentionZoomTo={onMentionZoomTo}
										className={cn(
											'min-w-0 flex-1 pointer-events-none !space-y-1 !text-[11px] !leading-[1.35] [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_h1]:!text-xs [&_h2]:!text-xs [&_h3]:!text-xs [&_h4]:!text-xs [&_hr]:!my-1 [&_img]:max-h-24 [&_img]:object-contain',
											!explicitlyExpanded &&
												(callout?.media?.length ? 'line-clamp-2' : 'line-clamp-3'),
										)}
									/>
									{explicitlyExpanded && callout?.media?.length ? (
										<CalloutMediaPreview media={callout.media} className="mt-1.5" />
									) : null}
								</div>
								{callout?.media?.[0] ? (
									<a
										href={callout.media[0].url}
										target="_blank"
										rel="noreferrer"
										className="pointer-events-auto mt-1 inline-flex shrink-0 items-center gap-1 self-end text-[10px] leading-tight text-muted-foreground hover:text-foreground"
									>
										Open media <ExternalLink className="h-3 w-3" />
									</a>
								) : null}
							</div>
						)}
					</article>
				)
			})}
		</div>
	)
}
