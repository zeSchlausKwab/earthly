import { transferFromResult } from '@/components/entity-list/entityTransfer'
import { storyToSearchResult } from '@/components/entity-search/types'
import type { ColumnDef } from '@tanstack/react-table'
import { BookOpen } from 'lucide-react'
import {
	InspectActionIcon,
	LoadEditorActionIcon,
	ZoomActionIcon,
} from '@/components/entity-action-icons'
import { CoverThumb, ListRow, RowActionButton, RowBadge } from '@/components/entity-list'
import { EntityTaxonomyChips } from '@/components/taxonomy'
import { ConfirmDeleteAction } from '@/components/info-panel/ConfirmDeleteAction'
import { GeoSocialActions } from '@/features/social/comments/GeoSocialActions'
import { UserProfile } from '@/components/user-profile'
import type { Article } from '@/lib/nostr/article'
import { formatRelativeDate } from '@/lib/nostr/temporal-sighting'
import { getStoryReaderPath } from '@/lib/nostr/story/routes'
import { navigateEarthly } from '@/router/navigation'

export interface StoryRowData {
	story: Article
	hasLocalDraft: boolean
	/** True when the signed-in user authored this Story — gates Edit/Delete. */
	isOwner: boolean
	isDeleting: boolean
}

export interface StoryColumnsContext {
	onOpen: (story: Article) => void
	onShowOnMap?: (story: Article) => void
	onEdit: (story: Article) => void
	onDelete: (story: Article) => void
	onSelectTopic?: (topic: string) => void
	onSelectRegion?: (region: string) => void
	onSelectTag?: (tag: string) => void
	activeTopics?: readonly string[]
	activeRegions?: readonly string[]
	activeTags?: readonly string[]
}

export const createStoryColumns = (context: StoryColumnsContext): ColumnDef<StoryRowData>[] => [
	{
		accessorKey: 'story',
		cell: ({ row }) => {
			const { story, hasLocalDraft, isOwner, isDeleting } = row.original
			const content = story.article
			const title = content.title?.trim() || 'Untitled'
			const image = content.image?.trim()
			const readerPath = getStoryReaderPath(story)

			return (
				<ListRow dragItem={transferFromResult(storyToSearchResult(story))}
					leading={
						<CoverThumb
							src={image}
							alt=""
							fallbackIcon={BookOpen}
							fallbackClassName="bg-info/15 text-info"
						/>
					}
					title={title}
					onTitleClick={() => context.onOpen(story)}
					titleAriaLabel={`Open story ${title}`}
					titleTitle="Open story"
					primaryAction={
						context.onShowOnMap ? (
							<RowActionButton
								icon={ZoomActionIcon}
								label="Show story maps"
								onClick={() => context.onShowOnMap?.(story)}
							/>
						) : undefined
					}
					badges={
						<>
							{hasLocalDraft ? (
								<RowBadge label="Draft" className="border border-border text-muted-foreground" />
							) : null}
							{(story.topics?.length ?? 0) > 0 ||
							(story.regions?.length ?? 0) > 0 ||
							(story.hashtags?.length ?? 0) > 0 ? (
								<EntityTaxonomyChips
									topics={story.topics}
									regions={story.regions}
									hashtags={story.hashtags}
									compact
									maxItems={4}
									onSelectTopic={context.onSelectTopic}
									onSelectRegion={context.onSelectRegion}
									onSelectTag={context.onSelectTag}
									activeTopics={context.activeTopics}
									activeRegions={context.activeRegions}
									activeTags={context.activeTags}
								/>
							) : !hasLocalDraft ? (
								<RowBadge label="Published" className="bg-muted text-muted-foreground" />
							) : null}
						</>
					}
					meta={
						<>
							<UserProfile
								pubkey={story.pubkey}
								mode="name-only"
								size="sm"
								showNip05Badge={false}
							/>
							<span>·</span>
							<span>{formatRelativeDate(content.publishedAt ?? story.created_at)}</span>
						</>
					}
					engage={
						<GeoSocialActions
							target={story}
							onReplyClick={() => context.onOpen(story)}
							showCommentButton
							showAnnotateButton={false}
							loadCounts={false}
							compact
							className="-ml-2 shrink-0 gap-0"
						/>
					}
					actions={
						<>
							{readerPath ? (
								<RowActionButton
									icon={BookOpen}
									label="Read story"
									hover="hover:text-ok"
									onClick={() => navigateEarthly(readerPath)}
								/>
							) : null}
							<RowActionButton
								icon={InspectActionIcon}
								label="Open story"
								hover="hover:text-ok"
								onClick={() => context.onOpen(story)}
							/>
							{isOwner ? (
								<>
									<RowActionButton
										icon={LoadEditorActionIcon}
										label="Edit story"
										disabled={isDeleting}
										onClick={() => context.onEdit(story)}
									/>
									<ConfirmDeleteAction
										label="Story"
										isDeleting={isDeleting}
										onConfirm={() => context.onDelete(story)}
									/>
								</>
							) : null}
						</>
					}
				/>
			)
		},
	},
]
