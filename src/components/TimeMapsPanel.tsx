import type { ColumnDef } from '@tanstack/react-table'
import { Clock } from 'lucide-react'
import { useMemo } from 'react'
import {
	InspectActionIcon,
	LoadEditorActionIcon,
} from '@/components/entity-action-icons'
import {
	CoverThumb,
	EntityListTable,
	ListPanel,
	ListRow,
	RowActionButton,
	RowBadge,
} from '@/components/entity-list'
import { CatalogPagination, useCatalogFilterReach } from '@/components/entity-list/CatalogPagination'
import { transferFromResult } from '@/components/entity-list/entityTransfer'
import { timeMapToSearchResult } from '@/components/entity-search/types'
import { ConfirmDeleteAction } from '@/components/info-panel/ConfirmDeleteAction'
import {
	EntityTaxonomyChips,
	collectCatalogHashtags,
	countActiveTaxonomyFacets,
	toggleSharedTaxonomyHashtag,
	toggleSharedTaxonomyRegion,
	toggleSharedTaxonomyTopic,
} from '@/components/taxonomy'
import { UserProfile } from '@/components/user-profile'
import { GeoSocialActions } from '@/features/social/comments/GeoSocialActions'
import { encodeTimeMapNaddr, useTimeMaps } from '@/features/time-map/useTimeMapData'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { formatRelativeDate } from '@/lib/nostr/temporal-sighting'
import { formatTemporalRange, type TimeMap } from '@/lib/nostr/time-map'
import { navigateEarthly } from '@/router/navigation'
import { useFilterState, useSortedFilteredItems, type FilterConfig } from './data-filter'
import { EntitySearchToolbar } from './entity-search'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty'
import { Skeleton } from './ui/skeleton'

export interface TimeMapsPanelProps {
	currentUserPubkey?: string
	onOpenTimeMap?: (timeMap: TimeMap) => void
	onCreateTimeMap?: () => void
	/** Browse owns the single tab-level create action in the Margin shell. */
	showCreateAction?: boolean
	onEditTimeMap?: (timeMap: TimeMap) => void
	onDeleteTimeMap?: (timeMap: TimeMap) => void
	/** `timemap:<d-tag>` for the Time Map whose delete is in flight. */
	deletingKey?: string | null
}

interface TimeMapRowData {
	readonly timeMap: TimeMap
	readonly isOwner: boolean
	readonly isDeleting: boolean
}

const timeMapFilterConfig: FilterConfig<TimeMap> = {
	getSearchableText: (timeMap) => [
		timeMap.title,
		timeMap.summary,
		timeMap.dTag,
		...timeMap.topics,
		...timeMap.regions,
		...timeMap.hashtags,
		...timeMap.steps.map((step) => step.label),
	],
	getName: (timeMap) => timeMap.title?.trim() || timeMap.dTag || 'Untitled Time Map',
	getTaxonomy: (timeMap) => timeMap.taxonomy,
}

function getTimeMapPath(timeMap: TimeMap): string | null {
	const dTag = timeMap.dTag
	if (!dTag || !timeMap.pubkey) return null
	return `/timemap/${encodeTimeMapNaddr(timeMap.pubkey, dTag)}`
}

function formatSeriesSpan(timeMap: TimeMap): string | null {
	const steps = timeMap.steps
	if (steps.length === 0) return null
	const first = steps[0]!
	const last = steps[steps.length - 1]!
	return formatTemporalRange(first.at, last.end ?? last.at)
}

/**
 * Browse list panel for Time Maps (`kind 37528`), matching the shared Earthly
 * `ListPanel` + `EntityListTable` + `ListRow` browse grammar.
 */
export function TimeMapsPanel({
	currentUserPubkey,
	onOpenTimeMap,
	onCreateTimeMap,
	showCreateAction = true,
	onEditTimeMap,
	onDeleteTimeMap,
	deletingKey,
}: TimeMapsPanelProps) {
	const filterState = useFilterState({ syncUrl: true })
	useCatalogFilterReach(TIME_MAP_KIND, filterState)
	const { events: timeMaps, eose } = useTimeMaps()

	const result = useSortedFilteredItems(timeMaps, timeMapFilterConfig, filterState)
	const displayed = result.items
	const suggestedHashtags = useMemo(
		() => collectCatalogHashtags(timeMaps.map((timeMap) => timeMap.hashtags)),
		[timeMaps],
	)

	const openTimeMap = (timeMap: TimeMap) => {
		if (onOpenTimeMap) {
			onOpenTimeMap(timeMap)
			return
		}
		const path = getTimeMapPath(timeMap)
		if (path) navigateEarthly(path)
	}

	const editTimeMap = (timeMap: TimeMap) => {
		if (onEditTimeMap) {
			onEditTimeMap(timeMap)
			return
		}
		const path = getTimeMapPath(timeMap)
		if (path) navigateEarthly(`${path}/edit`)
	}

	const createTimeMap = () => {
		if (onCreateTimeMap) {
			onCreateTimeMap()
			return
		}
		navigateEarthly('/timemap/new/edit')
	}

	const columns = useMemo<ColumnDef<TimeMapRowData>[]>(
		() => [
			{
				accessorKey: 'timeMap',
				cell: ({ row }) => {
					const { timeMap, isOwner, isDeleting } = row.original
					const title = timeMap.title.trim() || timeMap.dTag || 'Untitled Time Map'
					const image = timeMap.image?.trim()
					const span = formatSeriesSpan(timeMap)
					const stepCount = timeMap.steps.length

					return (
						<ListRow
							dragItem={transferFromResult(timeMapToSearchResult(timeMap))}
							leading={
								<CoverThumb
									src={image}
									alt=""
									fallbackIcon={Clock}
									fallbackClassName="bg-primary/15 text-primary"
								/>
							}
							title={title}
							onTitleClick={() => openTimeMap(timeMap)}
							titleAriaLabel={`Open Time Map ${title}`}
							titleTitle="Open Time Map"
							badges={
								<>
									<RowBadge
										label={`${stepCount} step${stepCount === 1 ? '' : 's'}`}
										className="bg-primary/15 text-primary"
									/>
									{span ? (
										<RowBadge
											label={span}
											className="border border-border bg-transparent font-mono text-muted-foreground"
										/>
									) : null}
									<EntityTaxonomyChips
										topics={timeMap.topics}
										regions={timeMap.regions}
										hashtags={timeMap.hashtags}
										compact
										maxItems={4}
										onSelectTopic={toggleSharedTaxonomyTopic}
										onSelectRegion={toggleSharedTaxonomyRegion}
										onSelectTag={toggleSharedTaxonomyHashtag}
										activeTopics={filterState.topics}
										activeRegions={filterState.regions}
										activeTags={filterState.hashtags}
									/>
								</>
							}
							meta={
								<>
									<UserProfile
										pubkey={timeMap.pubkey}
										mode="name-only"
										size="sm"
										showNip05Badge={false}
									/>
									<span>·</span>
									<span>{formatRelativeDate(timeMap.created_at)}</span>
								</>
							}
							engage={
								<GeoSocialActions
									target={timeMap}
									onReplyClick={() => openTimeMap(timeMap)}
									showCommentButton
									showAnnotateButton={false}
									loadCounts={false}
									compact
									className="-ml-2 shrink-0 gap-0"
								/>
							}
							actions={
								<>
									<RowActionButton
										icon={InspectActionIcon}
										label="Open Time Map"
										hover="hover:text-ok"
										onClick={() => openTimeMap(timeMap)}
									/>
									{isOwner ? (
										<>
											<RowActionButton
												icon={LoadEditorActionIcon}
												label="Edit Time Map"
												disabled={isDeleting}
												onClick={() => editTimeMap(timeMap)}
											/>
											{onDeleteTimeMap ? (
												<ConfirmDeleteAction
													label="Time Map"
													isDeleting={isDeleting}
													onConfirm={() => onDeleteTimeMap(timeMap)}
												/>
											) : null}
										</>
									) : null}
								</>
							}
						/>
					)
				},
			},
		],
		[
			filterState.hashtags,
			filterState.regions,
			filterState.topics,
			onDeleteTimeMap,
			onEditTimeMap,
			onOpenTimeMap,
		],
	)

	const rows: TimeMapRowData[] = useMemo(
		() =>
			displayed.map((timeMap) => {
				const dTag = timeMap.dTag ?? timeMap.id
				return {
					timeMap,
					isOwner: Boolean(currentUserPubkey) && timeMap.pubkey === currentUserPubkey,
					isDeleting: deletingKey === `timemap:${dTag}`,
				}
			}),
		[currentUserPubkey, deletingKey, displayed],
	)

	const hasSearch =
		filterState.searchQuery.trim().length > 0 || countActiveTaxonomyFacets(filterState) > 0

	return (
		<ListPanel
			icon={Clock}
			title="Time Maps"
			count={result.totalCount}
			onNew={showCreateAction ? createTimeMap : undefined}
			newLabel="New Time Map"
			toolbar={
				<EntitySearchToolbar
					{...filterState}
					totalCount={result.totalCount}
					filteredCount={result.filteredCount}
					displayedCount={result.displayedCount}
					hasMore={result.hasMore}
					placeholder="Search time maps…"
					suggestedHashtags={suggestedHashtags}
				/>
			}
			footerLeft={`${rows.length} shown · ${timeMaps.length} loaded`}
			footerRight={
				<CatalogPagination
					kind={TIME_MAP_KIND}
					label="time maps"
					onMore={() => filterState.setDisplayLimit(filterState.displayLimit + 100)}
				/>
			}
		>
			{!eose && timeMaps.length === 0 ? (
				<div className="space-y-2">
					{[0, 1, 2].map((key) => (
						<Skeleton key={key} className="h-16 w-full rounded-[3px]" />
					))}
				</div>
			) : rows.length === 0 ? (
				<Empty className="rounded-[3px]">
					<EmptyHeader>
						<EmptyTitle>{hasSearch ? 'No time maps match' : 'No time maps yet'}</EmptyTitle>
						<EmptyDescription>
							{hasSearch
								? 'Try a different keyword, topic, or region code.'
								: 'Create a chronological Time Map series to track how a place changes over time.'}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<EntityListTable
					columns={columns}
					data={rows}
					getRowId={(row) => row.timeMap.id ?? row.timeMap.dTag ?? ''}
				/>
			)}
		</ListPanel>
	)
}
