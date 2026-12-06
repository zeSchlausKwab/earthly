import { Crosshair, Scissors, X } from 'lucide-react'
import type { MapAuthoringIntent } from '@/components/info-panel/mapProposalPresentation'
import { Button } from '@/components/ui/button'
import { executeEditorCommand } from '../commands'
import type { ResolvedAuthoringDestination } from '../components/authoringDestination'
import { PublishDropdown, type PublishAudienceOption } from '../components/toolbar/PublishDropdown'
import { cancelCoordinateReferencePick } from '../coordinateReferencePickerBridge'
import type { EditorState, PublishChannel, Stance } from '../store'

export interface GeoEditorCanvasOverlaysProps {
	coordinatePickRequestId: number | null
	mapLoaded: boolean
	geometryOperation: EditorState['geometryOperation']
	isMobile: boolean
	stance: Stance
	activeDraftPublishChannel: PublishChannel | null
	mobileMapEditing: boolean
	mapAuthoringIntent: MapAuthoringIntent | undefined
	currentDestination: ResolvedAuthoringDestination
	publishAudienceOptions: PublishAudienceOption[]
	selectedAudienceId: string | undefined
	onAudienceChange: (publishChannel: PublishChannel) => void
	onOpenPublishingScope: () => void
	onLeavePublishingScope: () => void
	mapError: string | null
	sightingPlacementArmed: boolean
	mobileSearchOpen: boolean
	onCancelSightingPlacement: () => void
	multiSelectModifierLabel: string
	selectionCount: number
}

export function GeoEditorCanvasOverlays({
	coordinatePickRequestId,
	mapLoaded,
	geometryOperation,
	isMobile,
	stance,
	activeDraftPublishChannel,
	mobileMapEditing,
	mapAuthoringIntent,
	currentDestination,
	publishAudienceOptions,
	selectedAudienceId,
	onAudienceChange,
	onOpenPublishingScope,
	onLeavePublishingScope,
	mapError,
	sightingPlacementArmed,
	mobileSearchOpen,
	onCancelSightingPlacement,
	multiSelectModifierLabel,
	selectionCount,
}: GeoEditorCanvasOverlaysProps) {
	return (
		<>
			{coordinatePickRequestId !== null && (
				<div
					role="status"
					aria-live="polite"
					className="pointer-events-auto absolute left-1/2 top-[calc(var(--shell-toolbar-h)+0.75rem)] z-40 flex -translate-x-1/2 items-center gap-2 border border-primary/40 bg-card px-3 py-2 text-xs shadow-lg"
				>
					<span className="flex h-7 w-7 flex-shrink-0 items-center justify-center border border-primary/30 bg-primary/10">
						<Crosshair className="h-4 w-4 text-primary" />
					</span>
					<span className="flex min-w-0 flex-col">
						<span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-primary">
							Coordinate reference
						</span>
						<span>
							{mapLoaded
								? 'Click the map to insert this coordinate into the article.'
								: 'Preparing the map for coordinate selection…'}
						</span>
					</span>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						onClick={cancelCoordinateReferencePick}
						aria-label="Cancel coordinate reference"
						title="Cancel (Esc)"
					>
						<X className="h-3.5 w-3.5" />
					</Button>
				</div>
			)}
			{geometryOperation !== null && coordinatePickRequestId === null && (
				<div
					role="status"
					aria-live="polite"
					className="pointer-events-auto absolute left-1/2 top-[calc(var(--shell-toolbar-h)+0.75rem)] z-40 flex w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 items-center gap-2 border border-primary/40 bg-card px-3 py-2 text-xs shadow-lg"
				>
					<span className="flex h-7 w-7 flex-shrink-0 items-center justify-center border border-primary/30 bg-primary/10">
						<Scissors className="h-4 w-4 text-primary" />
					</span>
					<span className="flex min-w-0 flex-1 flex-col">
						<span className="text-[9px] font-semibold uppercase tracking-[0.14em] text-primary">
							Geometry operation · {geometryOperation.inputMode === 'drag' ? 'Drag' : 'Draw'}
						</span>
						<span>{geometryOperation.error ?? geometryOperation.instruction}</span>
						{geometryOperation.distanceMeters !== undefined ? (
							<span className="font-mono text-[10px] text-muted-foreground">
								{geometryOperation.kind === 'corridor-drag'
									? `Width ${(geometryOperation.distanceMeters * 2).toFixed(1)} m`
									: `${geometryOperation.distanceMeters.toFixed(1)} m`}
								{geometryOperation.direction ? ` · ${geometryOperation.direction}` : ''}
							</span>
						) : null}
					</span>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						onClick={() => executeEditorCommand('cancel_geometry_operation')}
						aria-label="Cancel geometry operation"
						title="Cancel (Esc)"
					>
						<X className="h-3.5 w-3.5" />
					</Button>
				</div>
			)}
			{isMobile &&
			activeDraftPublishChannel &&
			!mobileMapEditing &&
			mapAuthoringIntent !== 'propose' ? (
				<div className="pointer-events-auto absolute left-1/2 top-[max(0.5rem,env(safe-area-inset-top))] z-30 -translate-x-1/2 md:hidden">
					<PublishDropdown
						authoringIntent={mapAuthoringIntent}
						publishingScope={currentDestination}
						audienceOptions={publishAudienceOptions}
						selectedAudienceId={selectedAudienceId}
						onAudienceChange={onAudienceChange}
						onOpenPublishingScope={onOpenPublishingScope}
						onLeavePublishingScope={onLeavePublishingScope}
						small
					/>
				</div>
			) : null}
			{mapError && (
				<div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 bg-destructive/10 border border-destructive/40 text-destructive px-4 py-3 rounded z-50">
					<p className="font-bold">Map Error</p>
					<p>{mapError}</p>
				</div>
			)}
			{sightingPlacementArmed && !mobileSearchOpen && (
				<div
					data-testid="sighting-placement-prompt"
					className="pointer-events-none absolute left-1/2 top-[calc(max(0.5rem,env(safe-area-inset-top))+2.5rem)] z-30 w-[calc(100%-5rem)] max-w-sm -translate-x-1/2"
				>
					<div className="pointer-events-auto flex items-center justify-between gap-2 rounded-full border border-border bg-background/95 py-1.5 pl-3 pr-1.5 text-xs shadow-lg backdrop-blur">
						<span className="text-foreground">Click the map to drop your sighting</span>
						<button
							type="button"
							onClick={onCancelSightingPlacement}
							className="shrink-0 rounded-full border border-border px-2 py-1 text-[11px] text-muted-foreground hover:text-foreground"
						>
							Cancel placement
						</button>
					</div>
				</div>
			)}
			{!isMobile && stance === 'author' && (
				<div className="absolute bottom-0 left-0 right-0 z-10 pointer-events-none">
					<div className="mx-auto w-full max-w-6xl px-6 pb-2 text-xs text-muted-foreground text-center pointer-events-auto">
						Hold <strong>{multiSelectModifierLabel}</strong> to multi-select
						{selectionCount > 0 ? ` • ${selectionCount} selected` : ''}
					</div>
				</div>
			)}
		</>
	)
}
