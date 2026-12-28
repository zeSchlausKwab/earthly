import { transferFromResult } from '@/components/entity-list/entityTransfer'
import { contextToSearchResult } from '@/components/entity-search/types'
import type { ColumnDef } from '@tanstack/react-table'
import { Globe, LogIn } from 'lucide-react'
import {
	DebugActionIcon,
	FavoriteActionIcon,
	InspectActionIcon,
	LoadEditorActionIcon,
	MapStackActionIcon,
} from '@/components/entity-action-icons'
import { CoverThumb, ListRow, RowActionButton, RowBadge } from '@/components/entity-list'
import { EntityTaxonomyChips } from '@/components/taxonomy'
import { ConfirmDeleteAction } from '@/components/info-panel/ConfirmDeleteAction'
import { UserProfile } from '@/components/user-profile'
import { cn } from '@/lib/utils'
import type { MapContext } from '@/lib/nostr/map-context'
import { getGroupContent } from '@/lib/nostr/group'
import { resolveEntityReference } from '@/lib/nostr/entityReference'
import { buildRoutePath, navigateToRoute } from '@/features/geo-editor/hooks/useRouting'
import { GeoSocialActions } from '../social/comments/GeoSocialActions'

export interface ContextRowData {
	context: MapContext
	contextName: string
	contextUse: string
	validationMode: string | null
	attachmentPolicy: string
	displayDepth: number
	displayParentName: string | null
	isCuratedChild: boolean
	attachmentCount: number
	isMapActive: boolean
	/** Round F.3: whether a `context:<coordinate>` entry is on the map stack. */
	isInMapStack: boolean
	/** Round G.2: starred in the catalog Favorites tab. Optional — profile view doesn't wire it. */
	isCatalogPinned?: boolean
}

export interface ContextColumnsContext {
	currentUserPubkey?: string
	onInspectContext?: (context: MapContext) => void
	onEditContext?: (context: MapContext) => void
	onDeleteContext?: (context: MapContext) => void
	deletingKey?: string | null
	/** Round F.3: add/remove the context's stack entry (the primary row verb). */
	onToggleContextOnMap?: (context: MapContext) => void
	/** Idempotent add/show when opening an Atlas, independent of the visibility toggle. */
	onShowContextOnMap?: (context: MapContext) => void
	/** Round G.2: toggle catalog favorite (Star). */
	onToggleCatalogPin?: (context: MapContext) => void
	onOpenDebug?: (event: MapContext) => void
	onSelectTopic?: (topic: string) => void
	onSelectRegion?: (region: string) => void
	onSelectTag?: (tag: string) => void
	activeTopics?: readonly string[]
	activeRegions?: readonly string[]
	activeTags?: readonly string[]
}

export const createContextColumns = (
	context: ContextColumnsContext,
): ColumnDef<ContextRowData>[] => [
	{
		accessorKey: 'contextName',
		cell: ({ row }) => {
			const {
				context: contextEvent,
				contextName,
				displayDepth,
				displayParentName,
				isCuratedChild,
				attachmentCount,
				isMapActive,
				isInMapStack,
				isCatalogPinned,
			} = row.original
			const image = contextEvent.context.image
			const governance = getGroupContent(contextEvent.rawEvent()).governance
			const contextKey = contextEvent.contextId ?? contextEvent.dTag ?? contextEvent.id ?? ''
			const atlasAddress = resolveEntityReference(contextEvent.contextCoordinate ?? '')?.naddr
			const isOwner =
				Boolean(context.currentUserPubkey) && contextEvent.pubkey === context.currentUserPubkey

			return (
				<ListRow dragItem={transferFromResult(contextToSearchResult(contextEvent))}
					leading={
						<CoverThumb
							src={image}
							alt={contextName}
							fallbackIcon={Globe}
							fallbackClassName="bg-info/15 text-info"
						/>
					}
					title={contextName}
					selected={isMapActive}
					indentRem={displayDepth > 0 ? displayDepth * 0.75 : undefined}
					onTitleClick={
						context.onInspectContext
							? () => {
									if (context.onShowContextOnMap) context.onShowContextOnMap(contextEvent)
									else if (!isInMapStack) context.onToggleContextOnMap?.(contextEvent)
									context.onInspectContext?.(contextEvent)
								}
							: undefined
					}
					titleAriaLabel={`Open Atlas ${contextName}`}
					titleTitle="Open Atlas"
					primaryAction={
						<>
							<RowActionButton
								icon={LogIn}
								label="Enter atlas"
								disabled={!atlasAddress}
								onClick={() => {
									if (atlasAddress) {
										navigateToRoute(
											buildRoutePath({ sidebarView: 'datasets', contextNaddr: atlasAddress }),
										)
									}
								}}
							/>
							{context.onToggleContextOnMap ? (
								<RowActionButton
									icon={MapStackActionIcon}
									label={isInMapStack ? 'Remove from map' : 'Show all on map'}
									active={isInMapStack}
									activeClassName="text-ok"
									onClick={() => context.onToggleContextOnMap?.(contextEvent)}
								/>
							) : null}
						</>
					}
					badges={
						<>
							<RowBadge
								label={
									governance === 'closed'
										? 'Author picks'
										: governance === 'schema'
											? 'Contributions with requirements'
											: 'Open to contributions'
								}
								className={cn(
									'normal-case tracking-normal',
									governance === 'open' ? 'bg-ok/15 text-ok' : 'bg-muted/50 text-foreground',
								)}
							/>
							{(contextEvent.topics?.length ?? 0) > 0 ||
							(contextEvent.regions?.length ?? 0) > 0 ||
							(contextEvent.hashtags?.length ?? 0) > 0 ? (
								<EntityTaxonomyChips
									topics={contextEvent.topics}
									regions={contextEvent.regions}
									hashtags={contextEvent.hashtags}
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
						<UserProfile
							pubkey={contextEvent.pubkey}
							mode="avatar-name"
							size="xs"
							showNip05Badge={false}
							interactive={false}
						/>
					}
					note={
						isCuratedChild
							? `Pinned${displayParentName ? ` in ${displayParentName}` : ''}${
									attachmentCount > 1 ? ` · ${attachmentCount} atlases` : ''
								}`
							: undefined
					}
					engage={
						<GeoSocialActions
							target={contextEvent}
							onReplyClick={() => context.onInspectContext?.(contextEvent)}
							showCommentButton={Boolean(context.onInspectContext)}
							showAnnotateButton={false}
							loadCounts={false}
							compact
							className="-ml-2 shrink-0 gap-0"
						/>
					}
					actions={
						<>
							{context.onToggleContextOnMap ? (
								<RowActionButton
									icon={MapStackActionIcon}
									label={isInMapStack ? 'Remove from map' : 'Show on map'}
									hover="hover:text-ok"
									active={isInMapStack}
									activeClassName="text-ok hover:text-ok"
									onClick={() => context.onToggleContextOnMap?.(contextEvent)}
								/>
							) : null}
							<RowActionButton
								icon={InspectActionIcon}
								label="Open Atlas"
								hover="hover:text-ok"
								onClick={() => context.onInspectContext?.(contextEvent)}
							/>
							{isOwner && context.onEditContext ? (
								<RowActionButton
									icon={LoadEditorActionIcon}
									label="Edit atlas"
									disabled={context.deletingKey === `context:${contextKey}`}
									onClick={() => context.onEditContext?.(contextEvent)}
								/>
							) : null}
							{context.onToggleCatalogPin ? (
								// P2.2: favorites persist per-pubkey — disable with a sign-in hint
								// rather than silently writing guest-scoped state.
								<RowActionButton
									icon={FavoriteActionIcon}
									label={
										!context.currentUserPubkey
											? 'Sign in to save favorites'
											: isCatalogPinned
												? 'Remove from favorites'
												: 'Add to favorites'
									}
									hover="hover:text-primary"
									active={Boolean(isCatalogPinned)}
									activeClassName="text-primary hover:text-primary"
									filled={Boolean(isCatalogPinned)}
									disabled={!context.currentUserPubkey}
									onClick={() => context.onToggleCatalogPin?.(contextEvent)}
								/>
							) : null}
							{context.onOpenDebug ? (
								<RowActionButton
									icon={DebugActionIcon}
									label="Open debug dialog"
									hover="hover:text-primary"
									onClick={() => context.onOpenDebug?.(contextEvent)}
								/>
							) : null}
							{isOwner && context.onDeleteContext ? (
								<ConfirmDeleteAction
									label="Atlas"
									isDeleting={context.deletingKey === `context:${contextKey}`}
									onConfirm={() => context.onDeleteContext?.(contextEvent)}
								/>
							) : null}
						</>
					}
				/>
			)
		},
	},
]
