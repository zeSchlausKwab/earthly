import { Eye, EyeOff, Maximize2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import {
	EntityTaxonomyChips,
	toggleSharedTaxonomyHashtag,
	toggleSharedTaxonomyRegion,
	toggleSharedTaxonomyTopic,
} from '../taxonomy'
import { Button } from '../ui/button'
import { UserProfile } from '../user-profile'
import type { DatasetEditOptions } from './mapProposalPresentation'
import { MapEditActions } from './MapEditActions'

export interface DatasetActionCardProps {
	event: GeoDataset
	datasetKey: string
	datasetName: string
	isVisible: boolean
	isOwned: boolean
	isPublishing?: boolean
	deletingKey: string | null
	onLoadDataset: (event: GeoDataset, options?: DatasetEditOptions) => void
	onToggleVisibility: (event: GeoDataset) => void
	onZoomToDataset: (event: GeoDataset) => void
	onDeleteDataset: (event: GeoDataset) => void
}

/**
 * A card component for displaying dataset actions (load, delete, toggle visibility, zoom).
 * Used in both View Mode and Edit Mode panels.
 */
export function DatasetActionCard({
	event,
	datasetKey,
	datasetName,
	isVisible,
	isOwned,
	isPublishing = false,
	deletingKey,
	onLoadDataset,
	onToggleVisibility,
	onZoomToDataset,
	onDeleteDataset,
}: DatasetActionCardProps) {
	const [confirmingDelete, setConfirmingDelete] = useState(false)
	const isDeleting = deletingKey === datasetKey

	useEffect(() => {
		if (!isDeleting) {
			setConfirmingDelete(false)
		}
	}, [isDeleting])

	return (
		<div
			className={cn(
				'rounded-lg border border-border bg-card p-3 text-sm space-y-2',
				!isVisible && 'opacity-60',
			)}
		>
			<div className="font-semibold text-foreground truncate">{datasetName}</div>
			<div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
				<span className="shrink-0">Owner:</span>
				<UserProfile
					pubkey={event.pubkey}
					mode="avatar-name"
					size="xs"
					showNip05Badge={false}
					interactive={false}
				/>
			</div>
			<EntityTaxonomyChips
				topics={event.topics}
				regions={event.regions}
				hashtags={event.hashtags}
				roles={event.roles}
				showRoles
				compact
				maxItems={5}
				onSelectTopic={toggleSharedTaxonomyTopic}
				onSelectRegion={toggleSharedTaxonomyRegion}
				onSelectTag={toggleSharedTaxonomyHashtag}
			/>
			<div className="flex flex-col gap-2">
				<MapEditActions
					dataset={event}
					isOwner={isOwned}
					onBegin={onLoadDataset}
					disabled={isPublishing}
				/>
				{isOwned &&
					(confirmingDelete || isDeleting ? (
						<div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
							<p className="text-[11px] font-medium text-destructive">
								Delete this map from Nostr?
							</p>
							<div className="mt-2 flex items-center justify-end gap-2">
								<Button
									size="sm"
									variant="ghost"
									className="h-7 px-2 text-[11px]"
									onClick={() => setConfirmingDelete(false)}
									disabled={isDeleting}
								>
									Keep
								</Button>
								<Button
									size="sm"
									variant="destructive"
									className="h-7 px-2 text-[11px]"
									onClick={() => onDeleteDataset(event)}
									disabled={isDeleting}
								>
									{isDeleting ? 'Deleting…' : 'Delete'}
								</Button>
							</div>
						</div>
					) : (
						<Button
							size="sm"
							variant="destructive"
							className="w-full"
							onClick={() => setConfirmingDelete(true)}
						>
							Delete
						</Button>
					))}
				<div className="flex items-center justify-between gap-2 text-[11px]">
					<Button
						size="sm"
						variant="outline"
						className="flex-1"
						onClick={() => onToggleVisibility(event)}
					>
						{isVisible ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
						{isVisible ? 'Hide' : 'Show'}
					</Button>
					<Button
						size="sm"
						variant="outline"
						className="flex-1"
						onClick={() => onZoomToDataset(event)}
					>
						<Maximize2 className="h-3 w-3" />
						Zoom
					</Button>
				</div>
			</div>
		</div>
	)
}
