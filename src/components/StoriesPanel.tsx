/**
 * StoriesPanelContent — the Stories browse rail (Phase 10, D-01/D-02), rebuilt on
 * the shared entity-list grammar (redesign §11a "Four panels, one row grammar").
 *
 * It subscribes to kind-37520 Stories via `useStories()` (which `isArticle`-filters
 * BEFORE cast, so a malformed/legacy/forged 37520 never reaches a row — T-10-06),
 * feeds the casts through the shared `useFilterState` + `useSortedFilteredItems`
 * browse hooks, and renders them through the common `ListPanel` shell (header ·
 * search · body · footer) + `EntityListTable` + `createStoryColumns` `ListRow`s —
 * the same substrate as Datasets/Contexts/Sightings/Beacons.
 *
 * SECURITY (T-10-05): title is an auto-escaped React text node; the cover renders
 * as a plain `<img src>` — no HTML injection sink.
 */

import { useCallback, useMemo } from 'react'
import { BookOpen } from 'lucide-react'
import { useEditorStore } from '@/features/geo-editor/store'
import { parseStoryRefs } from '@/features/geo-editor/hooks/useStoryMapRefs'
import { useStories } from '@/lib/hooks/useStories'
import type { Article } from '@/lib/nostr/article'
import { readStoryDraft } from '@/lib/nostr/story'
import { BulkMapStackButton, EntityListTable, ListPanel } from '@/components/entity-list'
import { CatalogPagination, useCatalogFilterReach } from '@/components/entity-list/CatalogPagination'
import { ARTICLE_KIND } from '@/lib/nostr/kinds'
import { createStoryColumns, type StoryColumnsContext, type StoryRowData } from './stories-columns'
import {
	collectCatalogHashtags,
	countActiveTaxonomyFacets,
	toggleSharedTaxonomyHashtag,
	toggleSharedTaxonomyRegion,
	toggleSharedTaxonomyTopic,
} from './taxonomy'
import { useFilterState, useSortedFilteredItems, type FilterConfig } from './data-filter'
import { EntitySearchToolbar } from './entity-search'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from './ui/empty'
import { Skeleton } from './ui/skeleton'

export interface StoriesPanelProps {
	currentUserPubkey?: string
	onOpenStory: (story: Article) => void
	onCreateStory: () => void
	/** Browse owns the single tab-level create action in the Margin shell. */
	showCreateAction?: boolean
	onEditStory: (story: Article) => void
	onDeleteStory: (story: Article) => void
	/** `story:<d-tag>` for the Story whose delete is in flight. */
	deletingKey?: string | null
}

const storyFilterConfig: FilterConfig<Article> = {
	getSearchableText: (story) => {
		const content = story.article
		return [
			content.title,
			content.summary,
			story.dTag,
			...(story.topics ?? []),
			...(story.regions ?? []),
			...(story.hashtags ?? []),
		]
	},
	getName: (story) => story.article.title ?? story.dTag ?? 'Untitled',
	getTaxonomy: (story) => story.taxonomy,
}

export function StoriesPanelContent({
	currentUserPubkey,
	onOpenStory,
	onCreateStory,
	showCreateAction = true,
	onEditStory,
	onDeleteStory,
	deletingKey,
}: StoriesPanelProps) {
	const filterState = useFilterState({ syncUrl: true })
	useCatalogFilterReach(ARTICLE_KIND, filterState)
	const addMapStackEntry = useEditorStore((state) => state.addMapStackEntry)
	const mapStackEntries = useEditorStore((state) => state.mapStackEntries)
	const { events: stories, eose } = useStories()

	const result = useSortedFilteredItems(stories, storyFilterConfig, filterState)
	const displayed = result.items

	// Detect a local (unpublished) draft per Story so the row shows a Draft chip.
	const draftKeys = useMemo(() => {
		const keys = new Set<string>()
		for (const story of displayed) {
			const dTag = story.dTag
			if (dTag && readStoryDraft(dTag, currentUserPubkey)) keys.add(dTag)
		}
		return keys
	}, [displayed, currentUserPubkey])

	const columnsContext: StoryColumnsContext = useMemo(
		() => ({
			onOpen: onOpenStory,
			onShowOnMap: (story) => {
				const store = useEditorStore.getState()
				for (const ref of parseStoryRefs(story)) {
					if (store.mapStackEntries[ref.entryId]) store.setMapStackEntryVisible(ref.entryId, true)
					else
						addMapStackEntry({
							entityType: 'dataset',
							entityKey: ref.datasetKey,
							title: ref.identifier,
							source: 'story',
							visible: true,
							pinned: false,
						})
				}
			},
			onEdit: onEditStory,
			onDelete: onDeleteStory,
			onSelectTopic: toggleSharedTaxonomyTopic,
			onSelectRegion: toggleSharedTaxonomyRegion,
			onSelectTag: toggleSharedTaxonomyHashtag,
			activeTopics: filterState.topics,
			activeRegions: filterState.regions,
			activeTags: filterState.hashtags,
		}),
		[
			onOpenStory,
			onEditStory,
			onDeleteStory,
			addMapStackEntry,
			filterState.topics,
			filterState.regions,
			filterState.hashtags,
		],
	)
	const columns = useMemo(() => createStoryColumns(columnsContext), [columnsContext])

	const rows: StoryRowData[] = useMemo(
		() =>
			displayed.map((story) => {
				const dTag = story.dTag ?? story.id
				return {
					story,
					hasLocalDraft: Boolean(story.dTag && draftKeys.has(story.dTag)),
					isOwner: Boolean(currentUserPubkey) && story.pubkey === currentUserPubkey,
					isDeleting: deletingKey === `story:${dTag}`,
				}
			}),
		[displayed, draftKeys, currentUserPubkey, deletingKey],
	)

	const suggestedHashtags = useMemo(
		() => collectCatalogHashtags(stories.map((story) => story.hashtags)),
		[stories],
	)
	const hasSearch =
		filterState.searchQuery.trim().length > 0 || countActiveTaxonomyFacets(filterState) > 0
	const storyRefsToStack = useMemo(() => {
		const refs = new Map<string, ReturnType<typeof parseStoryRefs>[number]>()
		for (const story of result.filteredItems) {
			for (const ref of parseStoryRefs(story)) {
				if (!mapStackEntries[ref.entryId]) refs.set(ref.entryId, ref)
			}
		}
		return [...refs.values()]
	}, [result.filteredItems, mapStackEntries])
	const addFilteredStoryRefsToMapStack = useCallback(() => {
		for (const ref of storyRefsToStack) {
			addMapStackEntry({
				entityType: 'dataset',
				entityKey: ref.datasetKey,
				title: ref.identifier,
				source: 'story',
				visible: true,
				pinned: false,
			})
		}
	}, [storyRefsToStack, addMapStackEntry])

	return (
		<ListPanel
			icon={BookOpen}
			title="Stories"
			count={result.totalCount}
			onNew={showCreateAction ? onCreateStory : undefined}
			newLabel="New Story"
			titleAccessory={
				<BulkMapStackButton
					count={storyRefsToStack.length}
					onClick={addFilteredStoryRefsToMapStack}
					label="Show filtered Story Maps on the map"
					emptyLabel="No referenced Maps in filtered Stories"
				/>
			}
			toolbar={
				<EntitySearchToolbar
					{...filterState}
					totalCount={result.totalCount}
					filteredCount={result.filteredCount}
					displayedCount={result.displayedCount}
					hasMore={result.hasMore}
					placeholder="Search stories…"
					suggestedHashtags={suggestedHashtags}
				/>
			}
			footerLeft={`${rows.length} shown · ${stories.length} loaded`}
			footerRight={<><span>{draftKeys.size > 0 ? `${draftKeys.size} draft · ` : ''}</span><CatalogPagination kind={ARTICLE_KIND} label="stories" onMore={() => filterState.setDisplayLimit(filterState.displayLimit + 100)} /></>}
		>
			{!eose && stories.length === 0 ? (
				<div className="space-y-2">
					{[0, 1, 2].map((key) => (
						<Skeleton key={key} className="h-16 w-full rounded-[3px]" />
					))}
				</div>
			) : rows.length === 0 ? (
				<Empty className="rounded-[3px]">
					<EmptyHeader>
						<EmptyTitle>{hasSearch ? 'No stories match' : 'No stories yet'}</EmptyTitle>
						<EmptyDescription>
							{hasSearch
								? 'Try a different search, or clear the filter.'
								: 'Start a Story — write a narrative and weave in your Maps, places, and media.'}
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			) : (
				<EntityListTable
					columns={columns}
					data={rows}
					getRowId={(row) => row.story.dTag ?? row.story.id}
				/>
			)}
		</ListPanel>
	)
}
