import { useRef, useState, type ReactNode } from 'react'
import {
	ArrowLeftRight,
	ArrowUpRight,
	BetweenHorizontalStart,
	Circle,
	CircleDot,
	Combine,
	Copy,
	CopyPlus,
	CornerUpRight,
	Crosshair,
	Download,
	Edit3,
	EyeOff,
	Focus,
	GitPullRequest,
	GitFork,
	Link2,
	Lock,
	LockOpen,
	Magnet,
	MapPin,
	Maximize2,
	Merge,
	Minus,
	Minimize2,
	MousePointer2,
	MoveHorizontal,
	MoreHorizontal,
	RefreshCw,
	Route,
	Shapes,
	Search,
	Scissors,
	Split as SplitIcon,
	SquareDashedMousePointer,
	Square,
	Target,
	Triangle,
	Diamond,
	Trash2,
	Type,
	Upload,
	XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { canExecuteEditorCommand, executeEditorCommand } from '../commands'
import {
	canUseGeometryOperationTarget,
	derivedGeometryOperationChoices,
	splitGeometryOperationChoices,
	type GeometryOperationIcon,
} from '../geometryOperationCatalog'
import { ProposalDialog } from './toolbar/ProposalDialog'
import {
	GeometryOperationDialog,
	type NumericGeometryOperation,
} from './toolbar/GeometryOperationDialog'
import type { EditorMode } from '../core'
import { useEditorStore } from '../store'
import { calloutDisplayModeActionLabel, type CalloutDisplayMode } from '../callouts/layout'

const geometryOperationIcons: Record<GeometryOperationIcon, typeof Scissors> = {
	split: Scissors,
	branch: GitFork,
	'polygon-offset': BetweenHorizontalStart,
	parallel: MoveHorizontal,
	corridor: Route,
	arrow: ArrowUpRight,
}

/**
 * MobileToolMenu — the mobile tool strip's ••• overflow. It mirrors the full
 * desktop authoring toolbar (Draw / Edit / Geometry ops / File / Publish) in a
 * single scrolling dropdown so nothing the desktop offers while editing is
 * unreachable on a phone. Command-based actions run through the shared
 * `executeEditorCommand`/`canExecuteEditorCommand` (no prop threading); the
 * data/publish verbs come in as callbacks from GeoEditorView.
 */
export interface MobileToolMenuProps {
	/** Use the labelled, thumb-sized trigger in the map-first drawing dock. */
	dock?: boolean
	additionalActions?: ReactNode
	panLocked: boolean
	panLockAttention?: boolean
	panLockTriggerAttention?: boolean
	onTogglePanLock: () => void
	magnifierEnabled: boolean
	onToggleMagnifier: () => void
	onExportGeoJSON: () => void
	onExportSHP?: () => void
	onImport?: (file: File) => void
	onClear: () => void
	/** Leave the dataset editor while keeping its persisted workspace draft. */
	onCancelEditing?: () => void
	canExport: boolean
	canClear: boolean
	onPublishUpdate?: () => void
	canPublishUpdate?: boolean
	onPublishCopy?: () => void
	canPublishCopy?: boolean
	/** Propose an edit to a foreign dataset (opens the description dialog). */
	onProposeEdit?: (description: string) => void
	canProposeEdit?: boolean
	isPublishing?: boolean
	publishMode?: 'public' | 'private' | 'field'
	onOsmClick?: () => void
	onOsmView?: () => void
	onOsmAdvanced?: () => void
	calloutsEnabled: boolean
	calloutDisplayMode: CalloutDisplayMode
	onToggleCallouts: () => void
	onCycleCalloutDisplayMode: () => void
}

export function MobileToolMenu({
	dock = false,
	additionalActions,
	panLocked,
	panLockAttention = false,
	panLockTriggerAttention = false,
	onTogglePanLock,
	magnifierEnabled,
	onToggleMagnifier,
	onExportGeoJSON,
	onExportSHP,
	onImport,
	onClear,
	onCancelEditing,
	canExport,
	canClear,
	onPublishUpdate,
	canPublishUpdate,
	onPublishCopy,
	canPublishCopy,
	onProposeEdit,
	canProposeEdit,
	isPublishing,
	publishMode = 'public',
	onOsmClick,
	onOsmView,
	onOsmAdvanced,
	calloutsEnabled,
	calloutDisplayMode,
	onToggleCallouts,
	onCycleCalloutDisplayMode,
}: MobileToolMenuProps) {
	const [proposalDialogOpen, setProposalDialogOpen] = useState(false)
	const [numericGeometryOperation, setNumericGeometryOperation] =
		useState<NumericGeometryOperation | null>(null)
	const mode = useEditorStore((state) => state.mode)
	const snappingEnabled = useEditorStore((state) => state.snappingEnabled)
	const inspectorActive = useEditorStore((state) => state.inspectorActive)
	const setInspectorActive = useEditorStore((state) => state.setInspectorActive)
	const editIsolationEnabled = useEditorStore(
		(state) => state.mapStackEntries['draft:active']?.isolated === true,
	)
	const setMapStackEntryIsolated = useEditorStore((state) => state.setMapStackEntryIsolated)
	const fileInputRef = useRef<HTMLInputElement>(null)
	const features = useEditorStore((state) => state.features)
	const selectedFeatureIds = useEditorStore((state) => state.selectedFeatureIds)
	const selectedFeature =
		selectedFeatureIds.length === 1
			? features.find((feature) => feature.id === selectedFeatureIds[0])
			: undefined
	const canOperateOnLine =
		selectedFeature?.geometry.type === 'LineString' ||
		selectedFeature?.geometry.type === 'MultiLineString'
	const canOperateOnPolygon =
		selectedFeature?.geometry.type === 'Polygon' ||
		selectedFeature?.geometry.type === 'MultiPolygon'
	const startGeometryOperation = (kind: import('../core/types').GeometryInteractionKind) =>
		executeEditorCommand('start_geometry_operation', { kind })

	const setMode = (next: EditorMode) => executeEditorCommand('set_mode', { mode: next })
	const toggleInspector = () => {
		if (inspectorActive) {
			setInspectorActive(false)
		} else {
			setInspectorActive(true)
			if (mode !== 'select') executeEditorCommand('set_mode', { mode: 'select' })
		}
	}

	const canUndo = canExecuteEditorCommand('undo')
	const canRedo = canExecuteEditorCommand('redo')
	const canDelete = canExecuteEditorCommand('delete_selected_features')
	const canDuplicate = canExecuteEditorCommand('duplicate_selected_features')
	const canMerge = canExecuteEditorCommand('merge_selected_features')
	const canSplit = canExecuteEditorCommand('split_selected_features')
	const canConnect = canExecuteEditorCommand('connect_selected_lines')
	const canDissolve = canExecuteEditorCommand('dissolve_selected_lines')
	const canSimplify = canExecuteEditorCommand('simplify_selected_features')
	const canBoolean = canExecuteEditorCommand('start_boolean_union')
	const isDrawing = mode.startsWith('draw_')

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					className={cn(
						dock
							? 'mobile-drawing-tool h-auto w-auto rounded-none px-0'
							: 'h-9 w-9 shrink-0 rounded-[2px]',
						panLockTriggerAttention && 'mobile-pan-lock-attention',
					)}
					aria-label={panLockTriggerAttention ? 'More tools — lock panning to draw' : 'More tools'}
					title="More tools"
				>
					<MoreHorizontal className="h-4 w-4" />
					{dock ? <span>More</span> : null}
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent side="top" align="end" className="max-h-[70vh] w-60 overflow-y-auto">
				{additionalActions}
				{mode !== 'select' ? (
					<>
						<DropdownMenuLabel>Active mode</DropdownMenuLabel>
						<DropdownMenuItem onSelect={() => setMode('select')}>
							<XCircle className="h-4 w-4" />
							{isDrawing ? 'Cancel drawing' : 'Return to select'}
						</DropdownMenuItem>
						<DropdownMenuSeparator />
					</>
				) : null}
				<DropdownMenuLabel>Map display</DropdownMenuLabel>
				<DropdownMenuGroup>
					<DropdownMenuCheckboxItem checked={calloutsEnabled} onSelect={onToggleCallouts}>
						<MapPin className="h-4 w-4" />
						Map callouts
					</DropdownMenuCheckboxItem>
					<DropdownMenuItem
						disabled={!calloutsEnabled}
						onSelect={onCycleCalloutDisplayMode}
						aria-label={calloutDisplayModeActionLabel(calloutDisplayMode)}
					>
						{calloutDisplayMode === 'full' ? (
							<Maximize2 className="h-4 w-4" />
						) : calloutDisplayMode === 'compact' ? (
							<Minimize2 className="h-4 w-4" />
						) : (
							<CircleDot className="h-4 w-4" />
						)}
						Cycle callout size ({calloutDisplayMode})
					</DropdownMenuItem>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>History</DropdownMenuLabel>
				<DropdownMenuGroup>
					<DropdownMenuItem disabled={!canUndo} onSelect={() => executeEditorCommand('undo')}>
						<RefreshCw className="h-4 w-4 -scale-x-100" />
						Undo
					</DropdownMenuItem>
					<DropdownMenuItem disabled={!canRedo} onSelect={() => executeEditorCommand('redo')}>
						<RefreshCw className="h-4 w-4" />
						Redo
					</DropdownMenuItem>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>Tools</DropdownMenuLabel>
				<DropdownMenuGroup>
					<DropdownMenuItem onSelect={() => setMode('box_select')}>
						<SquareDashedMousePointer className="h-4 w-4" />
						Box select
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setMode('edit')}>
						<Edit3 className="h-4 w-4" />
						Edit vertices
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setMode('draw_annotation')}>
						<Type className="h-4 w-4" />
						Label
					</DropdownMenuItem>
					<DropdownMenuItem
						onSelect={() => executeEditorCommand('start_arrow_drawing', { placement: 'end' })}
					>
						<ArrowUpRight className="h-4 w-4" />
						Draw arrow
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setMode('draw_curved_arrow')}>
						<CornerUpRight className="h-4 w-4" />
						Curved arrow
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => setMode('draw_dimension')}>
						<ArrowLeftRight className="h-4 w-4" />
						Dimension
					</DropdownMenuItem>
					<DropdownMenuSub>
						<DropdownMenuSubTrigger>
							<Shapes className="h-4 w-4" />
							Shapes
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent className="w-48">
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'rectangle' })
								}
							>
								<Square className="h-4 w-4" /> Rectangle
							</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'square' })
								}
							>
								<Square className="h-4 w-4" /> Square
							</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'circle' })
								}
							>
								<Circle className="h-4 w-4" /> Circle (geodesic)
							</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'triangle' })
								}
							>
								<Triangle className="h-4 w-4" /> Triangle
							</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'diamond' })
								}
							>
								<Diamond className="h-4 w-4" /> Diamond
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'range-rings' })
								}
							>
								<Target className="h-4 w-4" /> Range rings
							</DropdownMenuItem>
							<DropdownMenuItem
								onSelect={() =>
									executeEditorCommand('start_primitive_drawing', { shape: 'spotlight' })
								}
							>
								<Focus className="h-4 w-4" /> Spotlight
							</DropdownMenuItem>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
					<DropdownMenuCheckboxItem
						checked={snappingEnabled}
						onCheckedChange={() => executeEditorCommand('toggle_snapping')}
					>
						<Magnet className="h-4 w-4" />
						Snapping
					</DropdownMenuCheckboxItem>
					<DropdownMenuCheckboxItem checked={panLocked} onCheckedChange={onTogglePanLock}>
						{panLocked ? (
							<Lock className="h-4 w-4" />
						) : (
							<LockOpen
								className={cn('h-4 w-4', panLockAttention && 'mobile-pan-lock-attention')}
							/>
						)}
						Lock pan while drawing
					</DropdownMenuCheckboxItem>
					<DropdownMenuCheckboxItem checked={magnifierEnabled} onCheckedChange={onToggleMagnifier}>
						<Search className="h-4 w-4" />
						Magnifier
					</DropdownMenuCheckboxItem>
					<DropdownMenuCheckboxItem
						checked={editIsolationEnabled}
						onCheckedChange={() => setMapStackEntryIsolated('draft:active', !editIsolationEnabled)}
					>
						<EyeOff className="h-4 w-4" />
						Edit isolation
					</DropdownMenuCheckboxItem>
					<DropdownMenuCheckboxItem checked={inspectorActive} onCheckedChange={toggleInspector}>
						<Crosshair className="h-4 w-4" />
						Location lookup
					</DropdownMenuCheckboxItem>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuLabel>Selection</DropdownMenuLabel>
				<DropdownMenuGroup>
					<DropdownMenuItem
						disabled={!canDelete}
						variant="destructive"
						onSelect={() => executeEditorCommand('delete_selected_features')}
					>
						<Trash2 className="h-4 w-4" />
						Delete selected
					</DropdownMenuItem>
					<DropdownMenuItem
						disabled={!canDuplicate}
						onSelect={() => executeEditorCommand('duplicate_selected_features')}
					>
						<Copy className="h-4 w-4" />
						Duplicate selected
					</DropdownMenuItem>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>
						<Combine className="h-4 w-4" />
						Geometry operations
					</DropdownMenuSubTrigger>
					<DropdownMenuSubContent className="max-h-[60vh] w-56 overflow-y-auto">
						<DropdownMenuItem
							disabled={!canMerge}
							onSelect={() => executeEditorCommand('merge_selected_features')}
						>
							<Merge className="h-4 w-4" />
							Merge to Multi
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={!canSplit}
							onSelect={() => executeEditorCommand('split_selected_features')}
						>
							<SplitIcon className="h-4 w-4" />
							Explode Multipart
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={!canSimplify}
							onSelect={() => executeEditorCommand('simplify_selected_features')}
						>
							<Route className="h-4 w-4" />
							Simplify selection
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							disabled={!canConnect}
							onSelect={() => executeEditorCommand('connect_selected_lines')}
						>
							<Link2 className="h-4 w-4" />
							Connect lines
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={!canDissolve}
							onSelect={() => executeEditorCommand('dissolve_selected_lines')}
						>
							<Combine className="h-4 w-4" />
							Dissolve lines
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								<Scissors className="h-4 w-4" />
								Cut / Split
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent className="w-64">
								{splitGeometryOperationChoices.map((choice) => {
									const OperationIcon = geometryOperationIcons[choice.icon]
									return (
										<DropdownMenuItem
											key={choice.kind}
											disabled={
												!canUseGeometryOperationTarget(
													choice.target,
													canOperateOnLine,
													canOperateOnPolygon,
												)
											}
											onSelect={() => startGeometryOperation(choice.kind)}
										>
											<OperationIcon className="h-4 w-4" />
											<span className="flex flex-col">
												<span>{choice.label}</span>
												<span className="text-[10px] text-muted-foreground">{choice.typeFlow}</span>
											</span>
										</DropdownMenuItem>
									)
								})}
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						{derivedGeometryOperationChoices
							.filter((choice) => !choice.dragKind)
							.map((choice) => {
								const OperationIcon = geometryOperationIcons[choice.icon]
								return (
									<DropdownMenuItem
										key={choice.numericKind}
										disabled={
											!canUseGeometryOperationTarget(
												choice.target,
												canOperateOnLine,
												canOperateOnPolygon,
											)
										}
										onSelect={() => setNumericGeometryOperation(choice.numericKind)}
									>
										<OperationIcon className="h-4 w-4" /> {choice.typeFlow}
									</DropdownMenuItem>
								)
							})}
						<DropdownMenuSub>
							<DropdownMenuSubTrigger>
								<MoveHorizontal className="h-4 w-4" />
								Offset / Corridor
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent className="w-64">
								{derivedGeometryOperationChoices
									.filter((choice) => choice.dragKind)
									.map((choice) => {
										const OperationIcon = geometryOperationIcons[choice.icon]
										return (
											<DropdownMenuSub key={choice.numericKind}>
												<DropdownMenuSubTrigger
													disabled={
														!canUseGeometryOperationTarget(
															choice.target,
															canOperateOnLine,
															canOperateOnPolygon,
														)
													}
												>
													<OperationIcon className="h-4 w-4" /> {choice.typeFlow}
												</DropdownMenuSubTrigger>
												<DropdownMenuSubContent>
													<DropdownMenuItem
														onSelect={() => setNumericGeometryOperation(choice.numericKind)}
													>
														{choice.numericMenuLabel}
													</DropdownMenuItem>
													{choice.dragKind ? (
														<DropdownMenuItem
															onSelect={() =>
																choice.dragKind && startGeometryOperation(choice.dragKind)
															}
														>
															Drag on map
														</DropdownMenuItem>
													) : null}
												</DropdownMenuSubContent>
											</DropdownMenuSub>
										)
									})}
							</DropdownMenuSubContent>
						</DropdownMenuSub>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							disabled={!canBoolean}
							onSelect={() => executeEditorCommand('start_boolean_union')}
						>
							<Combine className="h-4 w-4" />
							Boolean union
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={!canBoolean}
							onSelect={() => executeEditorCommand('start_boolean_difference')}
						>
							<Minus className="h-4 w-4" />
							Boolean difference
						</DropdownMenuItem>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
				{onOsmClick || onOsmView || onOsmAdvanced ? (
					<DropdownMenuSub>
						<DropdownMenuSubTrigger>
							<MousePointer2 className="h-4 w-4" />
							OpenStreetMap
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent className="w-56">
							{onOsmClick ? (
								<DropdownMenuItem onSelect={onOsmClick}>Click on map</DropdownMenuItem>
							) : null}
							{onOsmView ? (
								<DropdownMenuItem onSelect={onOsmView}>Query current view</DropdownMenuItem>
							) : null}
							{onOsmAdvanced ? (
								<DropdownMenuItem onSelect={onOsmAdvanced}>Advanced…</DropdownMenuItem>
							) : null}
						</DropdownMenuSubContent>
					</DropdownMenuSub>
				) : null}
				<DropdownMenuSeparator />
				<DropdownMenuLabel>Data</DropdownMenuLabel>
				<DropdownMenuGroup>
					{onImport ? (
						<DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
							<Upload className="h-4 w-4" />
							Import GeoJSON / SHP
						</DropdownMenuItem>
					) : null}
					<DropdownMenuItem disabled={!canExport} onSelect={onExportGeoJSON}>
						<Download className="h-4 w-4" />
						Export GeoJSON
					</DropdownMenuItem>
					{onExportSHP ? (
						<DropdownMenuItem disabled={!canExport} onSelect={onExportSHP}>
							<Download className="h-4 w-4" />
							Export SHP
						</DropdownMenuItem>
					) : null}
				</DropdownMenuGroup>
				{canPublishUpdate || canPublishCopy || canProposeEdit ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuLabel>
							{publishMode === 'private'
								? 'Private save'
								: publishMode === 'field'
									? 'Nearby save'
									: 'Publish'}
						</DropdownMenuLabel>
						<DropdownMenuGroup>
							{onPublishUpdate ? (
								<DropdownMenuItem disabled={!canPublishUpdate} onSelect={onPublishUpdate}>
									<RefreshCw className="h-4 w-4" />
									{publishMode === 'private'
										? 'Update Circle Map'
										: publishMode === 'field'
											? 'Update Nearby Map'
											: 'Update existing'}
								</DropdownMenuItem>
							) : null}
							{onPublishCopy ? (
								<DropdownMenuItem disabled={!canPublishCopy} onSelect={onPublishCopy}>
									<CopyPlus className="h-4 w-4" />
									{publishMode === 'private'
										? 'Save as new Circle Map'
										: publishMode === 'field'
											? 'Save as new Nearby Map'
											: 'Fork as new Map'}
								</DropdownMenuItem>
							) : null}
							{onProposeEdit && canProposeEdit ? (
								<DropdownMenuItem onSelect={() => setProposalDialogOpen(true)}>
									<GitPullRequest className="h-4 w-4" />
									Propose edit to owner…
								</DropdownMenuItem>
							) : null}
						</DropdownMenuGroup>
					</>
				) : null}
				<DropdownMenuSeparator />
				<DropdownMenuItem
					disabled={!canClear}
					variant="destructive"
					onSelect={onClear}
					className={cn(!canClear && 'opacity-50')}
				>
					<Trash2 className="h-4 w-4" />
					Clear draft
				</DropdownMenuItem>
				{onCancelEditing ? (
					<DropdownMenuItem variant="destructive" onSelect={onCancelEditing}>
						<XCircle className="h-4 w-4" />
						Exit editing
					</DropdownMenuItem>
				) : null}
			</DropdownMenuContent>
			{onImport ? (
				<Input
					type="file"
					ref={fileInputRef}
					className="hidden"
					accept=".geojson,.json,.zip,.shp,.csv,.tsv"
					onChange={(event) => {
						const file = event.target.files?.[0]
						if (file) onImport(file)
						if (fileInputRef.current) fileInputRef.current.value = ''
					}}
				/>
			) : null}
			{onProposeEdit ? (
				<ProposalDialog
					open={proposalDialogOpen}
					onOpenChange={setProposalDialogOpen}
					isPublishing={isPublishing}
					onSubmit={(description) => onProposeEdit(description)}
				/>
			) : null}
			<GeometryOperationDialog
				operation={numericGeometryOperation}
				open={numericGeometryOperation !== null}
				onOpenChange={(open) => {
					if (!open) setNumericGeometryOperation(null)
				}}
			/>
		</DropdownMenu>
	)
}
