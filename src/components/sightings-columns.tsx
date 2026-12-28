import { transferFromResult } from '@/components/entity-list/entityTransfer'
import { sightingToSearchResult } from '@/components/entity-search/types'
import type { ColumnDef } from '@tanstack/react-table'
import { Eye, MapPlus } from 'lucide-react'
import { useEffect, useRef } from 'react'
import {
	DeleteActionIcon,
	InspectActionIcon,
	LoadEditorActionIcon,
	ZoomActionIcon,
} from '@/components/entity-action-icons'
import { CoverThumb, GlyphTile, ListRow, RowActionButton, RowBadge } from '@/components/entity-list'
import { EntityTaxonomyChips } from '@/components/taxonomy'
import { ImageGalleryDialog } from '@/components/media/ImageGalleryDialog'
import { GeoSocialActions } from '@/features/social/comments/GeoSocialActions'
import { UserProfile } from '@/components/user-profile'
import {
	type TemporalSighting,
	classifyObservationState,
	formatExpiryCountdown,
	formatRelativeDate,
} from '@/lib/nostr/temporal-sighting'

export interface SightingRowData {
	sighting: TemporalSighting
	hasLocalDraft: boolean
	/** True when the signed-in user authored this Sighting — gates Edit/Delete. */
	isOwner: boolean
	/** True when this Sighting is the active map/detail selection — highlights + scrolls. */
	isSelected: boolean
	isDeleting: boolean
	now: number
}

export interface SightingColumnsContext {
	onOpen: (sighting: TemporalSighting) => void
	onZoomTo?: (sighting: TemporalSighting) => void
	onAddToMapStack?: (sighting: TemporalSighting) => void
	onEdit: (sighting: TemporalSighting) => void
	onDelete: (sighting: TemporalSighting) => void
	onSelectTopic?: (topic: string) => void
	onSelectRegion?: (region: string) => void
	onSelectTag?: (tag: string) => void
	activeTopics?: readonly string[]
	activeRegions?: readonly string[]
	activeTags?: readonly string[]
}

/** The observation-state cue chip (LIVE / Upcoming / relative date). */
function sightingCue(sighting: TemporalSighting, now: number) {
	const content = sighting.sighting
	const state = classifyObservationState(content.start, content.end, now)
	if (state === 'live') return { label: 'LIVE', className: 'bg-primary text-primary-foreground' }
	if (state === 'upcoming')
		return { label: 'Upcoming', className: 'bg-secondary text-secondary-foreground' }
	return {
		label: formatRelativeDate(content.end ?? content.start),
		className: 'bg-muted text-muted-foreground',
	}
}

function SightingListRow({
	row,
	context,
}: {
	row: SightingRowData
	context: SightingColumnsContext
}) {
	const { sighting, hasLocalDraft, isOwner, isSelected, isDeleting, now } = row
	const content = sighting.sighting
	const title = content.title?.trim() || 'Untitled'
	const cue = sightingCue(sighting, now)
	const expiryCountdown = formatExpiryCountdown(sighting.expiresAt, now)
	const images = sighting.images
	const primaryImage = sighting.primaryImage
	const rowRef = useRef<HTMLDivElement | null>(null)

	// When a map-marker click selects this Sighting, bring its row into view.
	useEffect(() => {
		if (isSelected) rowRef.current?.scrollIntoView({ block: 'nearest' })
	}, [isSelected])

	return (
		<ListRow dragItem={transferFromResult(sightingToSearchResult(sighting))}
			rowRef={rowRef}
			leading={
				primaryImage?.url ? (
					<ImageGalleryDialog
						images={images}
						title={title}
						trigger={
							<button
								type="button"
								aria-label={`View photos for ${title}`}
								className="block rounded-[2px] outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								<CoverThumb
									src={primaryImage.url}
									alt={primaryImage.alt ?? `${title} primary photo`}
									fallbackIcon={Eye}
									fallbackClassName="bg-primary/15 text-primary"
								/>
							</button>
						}
					/>
				) : (
					<GlyphTile icon={Eye} className="bg-primary/15 text-primary" />
				)
			}
			title={title}
			selected={isSelected}
			onTitleClick={() => {
				context.onAddToMapStack?.(sighting)
				context.onOpen(sighting)
			}}
			titleAriaLabel={`Open sighting ${title}`}
			titleTitle="Open sighting"
			primaryAction={
				context.onAddToMapStack ? (
					<RowActionButton
						icon={MapPlus}
						label="Show on map"
						onClick={() => context.onAddToMapStack?.(sighting)}
					/>
				) : undefined
			}
			badges={
				<>
					<RowBadge label={cue.label} className={cue.className} />
					{images.length > 1 ? (
						<RowBadge
							label={`${images.length} photos`}
							className="border border-border text-muted-foreground"
						/>
					) : null}
					{hasLocalDraft ? (
						<RowBadge label="Draft" className="border border-border text-muted-foreground" />
					) : null}
					{(sighting.topics?.length ?? 0) > 0 ||
					(sighting.regions?.length ?? 0) > 0 ||
					(sighting.hashtags?.length ?? 0) > 0 ? (
						<EntityTaxonomyChips
							topics={sighting.topics}
							regions={sighting.regions}
							hashtags={sighting.hashtags}
							compact
							maxItems={4}
							onSelectTopic={context.onSelectTopic}
							onSelectRegion={context.onSelectRegion}
							onSelectTag={context.onSelectTag}
							activeTopics={context.activeTopics}
							activeRegions={context.activeRegions}
							activeTags={context.activeTags}
						/>
					) : null}
				</>
			}
			meta={
				<>
					<UserProfile pubkey={sighting.pubkey} mode="name-only" size="sm" showNip05Badge={false} />
					<span>·</span>
					<span>{formatRelativeDate(sighting.created_at)}</span>
					{expiryCountdown ? (
						<>
							<span>·</span>
							<span>{expiryCountdown}</span>
						</>
					) : null}
				</>
			}
			engage={
				<GeoSocialActions
					target={sighting}
					onReplyClick={() => context.onOpen(sighting)}
					showCommentButton
					showAnnotateButton={false}
					loadCounts={false}
					compact
					className="-ml-2 shrink-0 gap-0"
				/>
			}
			actions={
				<>
					{context.onZoomTo ? (
						<RowActionButton
							icon={ZoomActionIcon}
							label="Zoom to on map"
							onClick={() => context.onZoomTo?.(sighting)}
						/>
					) : null}
					{context.onAddToMapStack ? (
						<RowActionButton
							icon={MapPlus}
							label="Show on map"
							hover="hover:text-ok"
							onClick={() => context.onAddToMapStack?.(sighting)}
						/>
					) : null}
					<RowActionButton
						icon={InspectActionIcon}
						label="Open sighting"
						hover="hover:text-ok"
						onClick={() => context.onOpen(sighting)}
					/>
					{isOwner ? (
						<>
							<RowActionButton
								icon={LoadEditorActionIcon}
								label="Edit sighting"
								disabled={isDeleting}
								onClick={() => context.onEdit(sighting)}
							/>
							<RowActionButton
								icon={DeleteActionIcon}
								label="Delete sighting"
								hover="hover:text-destructive"
								disabled={isDeleting}
								onClick={() => context.onDelete(sighting)}
							/>
						</>
					) : null}
				</>
			}
		/>
	)
}

export const createSightingColumns = (
	context: SightingColumnsContext,
): ColumnDef<SightingRowData>[] => [
	{
		accessorKey: 'sighting',
		cell: ({ row }) => <SightingListRow row={row.original} context={context} />,
	},
]
