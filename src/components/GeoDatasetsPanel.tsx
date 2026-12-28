import { Eye, EyeOff, Globe } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import type { MapContext } from '@/lib/nostr/map-context'
import {
	getContextCoordinate,
	getEffectiveContextUse,
	getEffectiveContextValidationMode,
} from '@/lib/context/validation'
import { orderContextsForDisplay } from '@/lib/context/displayOrdering'
import { cn } from '@/lib/utils'
import { useEditorStore } from '@/features/geo-editor/store'
import { DatasetGlyphIcon } from './entity-action-icons'
import { BulkMapStackButton, EntityListTable, ListPanel } from './entity-list'
import { CatalogPagination, useCatalogFilterReach } from './entity-list/CatalogPagination'
import { GEO_EVENT_KIND, MAP_CONTEXT_KIND } from '@/lib/nostr/kinds'
import { isSnapshotDataset } from '@/lib/nostr/tags'
import {
	collectCatalogHashtags,
	countActiveTaxonomyFacets,
	toggleSharedTaxonomyHashtag,
	toggleSharedTaxonomyRegion,
	toggleSharedTaxonomyTopic,
} from './taxonomy'
import { useFilterState, useSortedFilteredItems, type FilterConfig } from './data-filter'
import {
	createContextColumns,
	type ContextColumnsContext,
	type ContextRowData,
} from '../features/contexts/contexts-columns'
import { EntitySearchToolbar } from './entity-search'
import {
	createDatasetColumns,
	type DatasetColumnsContext,
	type DatasetRowData,
} from './datasets-columns'
import { getMapEditPresentation } from './info-panel/mapProposalPresentation'
import { Button } from './ui/button'

export interface GeoDatasetsPanelProps {
	mode: 'datasets' | 'contexts'
	geoEvents: GeoDataset[]
	mapContextEvents: MapContext[]
	activeDataset: GeoDataset | null
	currentUserPubkey?: string
	datasetVisibility: Record<string, boolean>
	isPublishing: boolean
	deletingKey: string | null
	onLoadDataset: (event: GeoDataset, options?: DatasetEditOptions) => void
	onToggleVisibility: (event: GeoDataset) => void
	onToggleAllVisibility: (visible: boolean) => void
	onZoomToDataset: (event: GeoDataset) => void
	onDeleteDataset: (event: GeoDataset) => void
	onDeleteContext?: (context: MapContext) => void
	getDatasetKey: (event: GeoDataset) => string
	getDatasetName: (event: GeoDataset) => string
	onInspectDataset?: (event: GeoDataset) => void
	onAddDatasetToMap?: (event: GeoDataset, source?: 'manual' | 'route' | 'browse-default') => void
	onRemoveDatasetFromMap?: (event: GeoDataset) => void
	onInspectContext?: (context: MapContext) => void
	onOpenDebug?: (event: GeoDataset | MapContext) => void
	/** Start a fresh Map draft (the Maps Browse tab "+ new"). */
	onStartNewDataset?: () => void
	onCreateContext?: () => void
	/** Browse owns the single tab-level create action in the Margin shell. */
	showCreateAction?: boolean
	onEditContext?: (context: MapContext) => void
	isFocused?: boolean
	onExitFocus?: () => void
	onFilteredDatasetKeysChange?: (keys: Set<string> | null) => void
}

const getDatasetDescriptionText = (event: GeoDataset): string | undefined => {
	const featureCollection = event.featureCollection as unknown as Record<string, unknown>
	if (!featureCollection) return undefined
	const candidates = [
		featureCollection.description,
		featureCollection.summary,
		(featureCollection.properties as Record<string, unknown> | undefined)?.description,
		(featureCollection.properties as Record<string, unknown> | undefined)?.summary,
	]
	for (const value of candidates) {
		if (typeof value === 'string' && value.trim().length > 0) {
			return value
		}
	}
	return undefined
}

const createDatasetFilterConfig = (
	getDatasetName: (event: GeoDataset) => string,
): FilterConfig<GeoDataset> => ({
	getSearchableText: (event) => [
		getDatasetName(event),
		getDatasetDescriptionText(event),
		...(event.topics ?? []),
		...(event.regions ?? []),
		...(event.hashtags ?? []),
	],
	getName: (event) => getDatasetName(event),
	getTaxonomy: (event) => event.taxonomy,
	isSnapshot: (event) => Boolean(event.event && isSnapshotDataset(event.event)),
})

const getContextDisplayName = (context: MapContext): string =>
	context.context.name || context.contextId || context.id || 'Untitled'

const contextFilterConfig: FilterConfig<MapContext> = {
	getSearchableText: (context) => {
		const content = context.context
		return [
			content.name,
			content.description,
			content.contextUse,
			content.validationMode,
			context.contextId,
			context.id,
			...(context.topics ?? []),
			...(context.regions ?? []),
			...(context.hashtags ?? []),
		]
	},
	getName: (context) => getContextDisplayName(context),
	getTaxonomy: (context) => context.taxonomy,
}

export function GeoDatasetsPanelContent({
	mode,
	geoEvents,
	mapContextEvents,
	activeDataset,
	currentUserPubkey,
	datasetVisibility,
	isPublishing,
	deletingKey,
	onLoadDataset,
	onToggleVisibility,
	onToggleAllVisibility,
	onZoomToDataset,
	onDeleteDataset,
	onDeleteContext,
	getDatasetKey,
	getDatasetName,
	onInspectDataset,
	onAddDatasetToMap,
	onRemoveDatasetFromMap,
	onInspectContext,
	onOpenDebug,
	onStartNewDataset,
	onCreateContext,
	showCreateAction = true,
	onEditContext,
	isFocused = false,
	onExitFocus,
	onFilteredDatasetKeysChange,
}: GeoDatasetsPanelProps) {
	const filterState = useFilterState({ syncUrl: true })
	const prevFilteredKeysRef = useRef<Set<string> | null>(null)
	const viewContext = useEditorStore((state) => state.viewContext)
	const activeContextScopeCoordinate = useEditorStore((state) => state.activeContextScopeCoordinate)
	const mapStackEntries = useEditorStore((state) => state.mapStackEntries)
	const effectiveContextCoordinate = viewContext?.contextCoordinate ?? activeContextScopeCoordinate
	// Round G.2: catalog favorites + recents (scoped localStorage via the
	// catalog slice). The tab strip below narrows the table to either set.
	const pinnedEntityIds = useEditorStore((state) => state.pinnedEntityIds)
	const recentEntities = useEditorStore((state) => state.recentEntities)
	const togglePinnedEntity = useEditorStore((state) => state.togglePinnedEntity)
	const [catalogTab, setCatalogTab] = useState<'all' | 'favorites' | 'recent'>('all')
	const catalogKind = mode === 'datasets' ? GEO_EVENT_KIND : MAP_CONTEXT_KIND
	useCatalogFilterReach(catalogKind, filterState, catalogTab)
	const pinnedEntitySet = useMemo(() => new Set(pinnedEntityIds), [pinnedEntityIds])
	const recentRankById = useMemo(
		() => new Map(recentEntities.map((entry, index) => [entry.id, index])),
		[recentEntities],
	)

	const datasetFilterConfig = useMemo(
		() => createDatasetFilterConfig(getDatasetName),
		[getDatasetName],
	)

	const datasetResult = useSortedFilteredItems(geoEvents, datasetFilterConfig, filterState)
	const contextResult = useSortedFilteredItems(mapContextEvents, contextFilterConfig, filterState)

	const filteredGeoEvents = datasetResult.items
	const filteredContexts = contextResult.items
	const toDatasetRow = useCallback(
		(event: GeoDataset): DatasetRowData => {
			const datasetKey = getDatasetKey(event)
			const isActive = activeDataset ? getDatasetKey(activeDataset) === datasetKey : false
			const isOwned = currentUserPubkey === event.pubkey
			return {
				event,
				datasetKey,
				datasetName: getDatasetName(event),
				isActive,
				isOwned,
				isVisible: datasetVisibility[datasetKey] !== false,
				isInMapStack: Boolean(mapStackEntries[`dataset:${datasetKey}`]),
				isCatalogPinned: pinnedEntitySet.has(`dataset:${datasetKey}`),
				primaryLabel: isActive ? 'Open in editor' : getMapEditPresentation(isOwned).actionLabel,
			}
		},
		[
			activeDataset,
			currentUserPubkey,
			datasetVisibility,
			getDatasetKey,
			getDatasetName,
			mapStackEntries,
			pinnedEntitySet,
		],
	)

	useEffect(() => {
		if (!onFilteredDatasetKeysChange) return
		return () => {
			prevFilteredKeysRef.current = null
			onFilteredDatasetKeysChange(null)
		}
	}, [onFilteredDatasetKeysChange])

	useEffect(() => {
		if (!onFilteredDatasetKeysChange) return
		if (mode !== 'datasets') {
			prevFilteredKeysRef.current = null
			onFilteredDatasetKeysChange(null)
			return
		}

		const keys = new Set(datasetResult.filteredItems.map((event) => getDatasetKey(event)))
		const previous = prevFilteredKeysRef.current
		if (previous && previous.size === keys.size) {
			let same = true
			for (const key of keys) {
				if (!previous.has(key)) {
					same = false
					break
				}
			}
			if (same) return
		}
		prevFilteredKeysRef.current = keys
		onFilteredDatasetKeysChange(keys)
	}, [datasetResult.filteredItems, getDatasetKey, mode, onFilteredDatasetKeysChange])

	const datasetTableData: DatasetRowData[] = useMemo(
		() => filteredGeoEvents.map(toDatasetRow),
		[filteredGeoEvents, toDatasetRow],
	)
	const bulkDatasetTableData: DatasetRowData[] = useMemo(
		() => datasetResult.filteredItems.map(toDatasetRow),
		[datasetResult.filteredItems, toDatasetRow],
	)

	// Round G.2: tab-narrowed views. Favorites filters to starred entities;
	// Recent filters to the interaction ring buffer, most recent first.
	const selectDatasetRowsForCatalog = useCallback(
		(rows: DatasetRowData[]) => {
			if (catalogTab === 'favorites') {
				return rows.filter((row) => row.isCatalogPinned)
			}
			if (catalogTab === 'recent') {
				return rows
					.filter((row) => recentRankById.has(`dataset:${row.datasetKey}`))
					.sort(
						(a, b) =>
							(recentRankById.get(`dataset:${a.datasetKey}`) ?? 0) -
							(recentRankById.get(`dataset:${b.datasetKey}`) ?? 0),
					)
			}
			return rows
		},
		[catalogTab, recentRankById],
	)
	const displayedDatasetRows = useMemo(
		() => selectDatasetRowsForCatalog(datasetTableData),
		[datasetTableData, selectDatasetRowsForCatalog],
	)
	const bulkDatasetRows = useMemo(
		() => selectDatasetRowsForCatalog(bulkDatasetTableData),
		[bulkDatasetTableData, selectDatasetRowsForCatalog],
	)

	const allVisibleState = useMemo((): 'all' | 'none' | 'some' => {
		if (datasetTableData.length === 0) return 'none'
		const visibleCount = datasetTableData.filter((row) => row.isVisible).length
		if (visibleCount === 0) return 'none'
		if (visibleCount === datasetTableData.length) return 'all'
		return 'some'
	}, [datasetTableData])

	const buildContextRows = useCallback(
		(contexts: MapContext[]): ContextRowData[] => {
			const nameByCoordinate = new Map<string, string>()
			contexts.forEach((context) => {
				const coordinate = context.contextCoordinate
				if (coordinate) {
					nameByCoordinate.set(coordinate, getContextDisplayName(context))
				}
			})
			return orderContextsForDisplay(contexts).map(
				({ context, depth, displayParentCoordinate }) => {
					const coordinate = getContextCoordinate(context)
					return {
						context,
						contextName: getContextDisplayName(context),
						contextUse: getEffectiveContextUse(context),
						validationMode: context.context.allowForeignAttachments
							? getEffectiveContextValidationMode(context)
							: null,
						attachmentPolicy: context.context.allowForeignAttachments ? 'open' : 'closed',
						displayDepth: depth,
						displayParentName: displayParentCoordinate
							? (nameByCoordinate.get(displayParentCoordinate) ?? null)
							: null,
						isCuratedChild:
							depth > 0 &&
							!context.context.allowForeignAttachments &&
							context.contextReferences.length > 0,
						attachmentCount: context.contextReferences.length,
						isMapActive: coordinate === effectiveContextCoordinate,
						isInMapStack: Boolean(coordinate && mapStackEntries[`context:${coordinate}`]),
						isCatalogPinned: Boolean(coordinate && pinnedEntitySet.has(`context:${coordinate}`)),
					}
				},
			)
		},
		[effectiveContextCoordinate, mapStackEntries, pinnedEntitySet],
	)

	const contextTableData: ContextRowData[] = useMemo(
		() => buildContextRows(filteredContexts),
		[buildContextRows, filteredContexts],
	)
	const bulkContextTableData: ContextRowData[] = useMemo(
		() => buildContextRows(contextResult.filteredItems),
		[buildContextRows, contextResult.filteredItems],
	)

	const selectContextRowsForCatalog = useCallback(
		(rows: ContextRowData[]) => {
			const coordOf = (row: ContextRowData) => getContextCoordinate(row.context)
			if (catalogTab === 'favorites') {
				return rows.filter((row) => row.isCatalogPinned)
			}
			if (catalogTab === 'recent') {
				return rows
					.filter((row) => recentRankById.has(`context:${coordOf(row)}`))
					.sort(
						(a, b) =>
							(recentRankById.get(`context:${coordOf(a)}`) ?? 0) -
							(recentRankById.get(`context:${coordOf(b)}`) ?? 0),
					)
			}
			return rows
		},
		[catalogTab, recentRankById],
	)
	const displayedContextRows = useMemo(
		() => selectContextRowsForCatalog(contextTableData),
		[contextTableData, selectContextRowsForCatalog],
	)
	const bulkContextRows = useMemo(
		() => selectContextRowsForCatalog(bulkContextTableData),
		[bulkContextTableData, selectContextRowsForCatalog],
	)

	const toggleDatasetFavorite = useCallback(
		(event: GeoDataset) => {
			togglePinnedEntity(`dataset:${getDatasetKey(event)}`)
		},
		[togglePinnedEntity, getDatasetKey],
	)

	const toggleContextFavorite = useCallback(
		(context: MapContext) => {
			const coordinate = getContextCoordinate(context)
			if (coordinate) togglePinnedEntity(`context:${coordinate}`)
		},
		[togglePinnedEntity],
	)

	const addFilteredDatasetsToMapStack = useCallback(() => {
		if (!onAddDatasetToMap) return
		for (const row of bulkDatasetRows.filter((item) => !item.isInMapStack)) {
			onAddDatasetToMap(row.event, 'browse-default')
		}
	}, [bulkDatasetRows, onAddDatasetToMap])

	const datasetColumnsContext: DatasetColumnsContext = useMemo(
		() => ({
			currentUserPubkey,
			onLoadDataset,
			onDeleteDataset,
			onToggleVisibility,
			onToggleAllVisibility,
			onZoomToDataset,
			onInspectDataset,
			onAddDatasetToMap,
			onRemoveDatasetFromMap,
			onToggleCatalogPin: toggleDatasetFavorite,
			canFavorite: Boolean(currentUserPubkey),
			onOpenDebug,
			isPublishing,
			deletingKey,
			allVisibleState,
			onSelectTopic: toggleSharedTaxonomyTopic,
			onSelectRegion: toggleSharedTaxonomyRegion,
			onSelectTag: toggleSharedTaxonomyHashtag,
			activeTopics: filterState.topics,
			activeRegions: filterState.regions,
			activeTags: filterState.hashtags,
		}),
		[
			onLoadDataset,
			onDeleteDataset,
			onToggleVisibility,
			onToggleAllVisibility,
			onZoomToDataset,
			onInspectDataset,
			onAddDatasetToMap,
			onRemoveDatasetFromMap,
			toggleDatasetFavorite,
			currentUserPubkey,
			onOpenDebug,
			isPublishing,
			deletingKey,
			allVisibleState,
			filterState.topics,
			filterState.regions,
			filterState.hashtags,
		],
	)

	// Round F.3: context rows get the same stack-toggle primary verb as dataset
	// rows. Reads/writes the store directly (like MapStackPanel does) so the
	// verb works in every surface that renders this panel without prop drift.
	const addContextToMapStack = useCallback(
		(context: MapContext, source: 'manual' | 'browse-default') => {
			const coordinate = getContextCoordinate(context)
			if (!coordinate) return
			const store = useEditorStore.getState()
			const entryId = `context:${coordinate}`
			if (store.mapStackEntries[entryId]) {
				store.setMapStackEntryVisible(entryId, true)
				return
			}
			store.addMapStackEntry({
				entityType: 'context',
				entityKey: coordinate,
				title: getContextDisplayName(context),
				source,
				visible: true,
				pinned: false,
			})
		},
		[],
	)

	const toggleContextOnMap = useCallback(
		(context: MapContext) => {
			const coordinate = getContextCoordinate(context)
			if (!coordinate) return
			const store = useEditorStore.getState()
			const entryId = `context:${coordinate}`
			if (store.mapStackEntries[entryId]) {
				store.removeMapStackEntry(entryId)
				return
			}
			addContextToMapStack(context, 'manual')
		},
		[addContextToMapStack],
	)

	const addFilteredContextsToMapStack = useCallback(() => {
		for (const row of bulkContextRows.filter((item) => !item.isInMapStack)) {
			addContextToMapStack(row.context, 'browse-default')
		}
	}, [bulkContextRows, addContextToMapStack])

	const stackableBulkDatasetCount = bulkDatasetRows.filter((row) => !row.isInMapStack).length
	const stackableBulkContextCount = bulkContextRows.filter((row) => !row.isInMapStack).length

	const contextColumnsContext: ContextColumnsContext = useMemo(
		() => ({
			currentUserPubkey,
			onInspectContext,
			onEditContext,
			onDeleteContext,
			deletingKey,
			onToggleContextOnMap: toggleContextOnMap,
			onShowContextOnMap: (context) => addContextToMapStack(context, 'manual'),
			onToggleCatalogPin: toggleContextFavorite,
			onOpenDebug: onOpenDebug
				? (event) => {
						onOpenDebug(event)
					}
				: undefined,
			onSelectTopic: toggleSharedTaxonomyTopic,
			onSelectRegion: toggleSharedTaxonomyRegion,
			onSelectTag: toggleSharedTaxonomyHashtag,
			activeTopics: filterState.topics,
			activeRegions: filterState.regions,
			activeTags: filterState.hashtags,
		}),
		[
			currentUserPubkey,
			onInspectContext,
			onEditContext,
			onDeleteContext,
			deletingKey,
			onOpenDebug,
			toggleContextOnMap,
			addContextToMapStack,
			toggleContextFavorite,
			filterState.topics,
			filterState.regions,
			filterState.hashtags,
		],
	)

	const datasetColumns = useMemo(
		() => createDatasetColumns(datasetColumnsContext),
		[datasetColumnsContext],
	)
	const contextColumns = useMemo(
		() => createContextColumns(contextColumnsContext),
		[contextColumnsContext],
	)

	const isDatasets = mode === 'datasets'
	const activeResult = isDatasets ? datasetResult : contextResult
	const shownCount = isDatasets ? displayedDatasetRows.length : displayedContextRows.length
	const suggestedHashtags = useMemo(
		() =>
			collectCatalogHashtags(
				isDatasets
					? geoEvents.map((event) => event.hashtags)
					: mapContextEvents.map((context) => context.hashtags),
			),
		[isDatasets, geoEvents, mapContextEvents],
	)

	// The All | Favorites | Recent strip shares the title line; the datasets-only
	// show/hide-all eye sits beside it. Both are per-user and apply on top of the
	// search toolbar below.
	const titleAccessory = (
		<>
			<BulkMapStackButton
				count={isDatasets ? stackableBulkDatasetCount : stackableBulkContextCount}
				onClick={
					isDatasets
						? onAddDatasetToMap
							? addFilteredDatasetsToMapStack
							: undefined
						: addFilteredContextsToMapStack
				}
				label={isDatasets ? 'Show filtered Maps on the map' : 'Show filtered Atlases on the map'}
			/>
			<div className="inline-flex items-center gap-0.5 rounded-[3px] border border-border bg-muted p-0.5">
				{(
					[
						{ key: 'all', label: 'All' },
						{ key: 'favorites', label: 'Favorites' },
						{ key: 'recent', label: 'Recent' },
					] as const
				).map((tab) => (
					<button
						key={tab.key}
						type="button"
						onClick={() => setCatalogTab(tab.key)}
						className={cn(
							'rounded-[2px] px-1.5 py-0.5 text-[11px] font-medium transition-colors',
							catalogTab === tab.key
								? 'bg-background text-foreground shadow-sm'
								: 'text-muted-foreground hover:text-foreground',
						)}
					>
						{tab.label}
					</button>
				))}
			</div>
			{isDatasets ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className={cn(
						'h-6 w-6 rounded-[2px]',
						allVisibleState !== 'none' ? 'text-info hover:text-info' : 'text-muted-foreground',
					)}
					onClick={() => onToggleAllVisibility(allVisibleState !== 'all')}
					aria-label={allVisibleState === 'all' ? 'Hide all maps' : 'Show all maps'}
					title={allVisibleState === 'all' ? 'Hide all maps' : 'Show all maps'}
				>
					{allVisibleState !== 'none' ? (
						<Eye className="h-4 w-4" />
					) : (
						<EyeOff className="h-4 w-4" />
					)}
				</Button>
			) : null}
		</>
	)

	// The focus "Show all" restore control keeps its own row (Maps, focused only).
	const headerExtra =
		isFocused && onExitFocus ? (
			<Button
				size="sm"
				variant="outline"
				onClick={onExitFocus}
				className="h-6 w-fit text-[11px]"
				title="Restore normal visibility for all maps"
			>
				<Eye className="mr-1 h-3.5 w-3.5" />
				Show all
			</Button>
		) : undefined

	return (
		<ListPanel
			icon={isDatasets ? DatasetGlyphIcon : Globe}
			title={isDatasets ? 'Maps' : 'Atlases'}
			count={activeResult.totalCount}
			onNew={showCreateAction ? (isDatasets ? onStartNewDataset : onCreateContext) : undefined}
			newLabel={isDatasets ? 'New map' : 'New atlas'}
			titleAccessory={titleAccessory}
			optionsActiveCount={
				Number(catalogTab !== 'all') + Number(isFocused) + countActiveTaxonomyFacets(filterState)
			}
			headerExtra={headerExtra}
			toolbar={
				<EntitySearchToolbar
					{...filterState}
					placeholder={isDatasets ? 'Filter maps…' : 'Filter atlases…'}
					totalCount={activeResult.totalCount}
					filteredCount={activeResult.filteredCount}
					displayedCount={activeResult.displayedCount}
					hasMore={activeResult.hasMore}
					showSnapshotToggle={isDatasets}
					hiddenSnapshotCount={isDatasets ? datasetResult.hiddenSnapshotCount : 0}
					suggestedHashtags={suggestedHashtags}
				/>
			}
			footerLeft={`${shownCount} shown · ${activeResult.totalCount} loaded${isFocused ? ' · focused' : ''}`}
			footerRight={<CatalogPagination kind={catalogKind} label={isDatasets ? 'maps' : 'atlases'} onMore={() => filterState.setDisplayLimit(filterState.displayLimit + 100)} />}
		>
			{isDatasets ? (
				geoEvents.length === 0 ? (
					<p className="px-1 text-xs text-muted-foreground">Listening for maps…</p>
				) : displayedDatasetRows.length === 0 ? (
					<p className="px-1 text-xs text-muted-foreground">
						{catalogTab === 'favorites'
							? 'No favorite maps yet — tap the star on a row.'
							: catalogTab === 'recent'
								? 'No recently viewed maps yet.'
								: 'No maps match your filters.'}
					</p>
				) : (
					<EntityListTable
						columns={datasetColumns}
						data={displayedDatasetRows}
						getRowId={(row) => row.datasetKey}
					/>
				)
			) : mapContextEvents.length === 0 ? (
				<p className="px-1 text-xs text-muted-foreground">Listening for atlases…</p>
			) : displayedContextRows.length === 0 ? (
				<p className="px-1 text-xs text-muted-foreground">
					{catalogTab === 'favorites'
						? 'No favorite atlases yet — star one on a row.'
						: catalogTab === 'recent'
							? 'No recently viewed atlases yet.'
							: 'No atlases match your filters.'}
				</p>
			) : (
				<EntityListTable
					columns={contextColumns}
					data={displayedContextRows}
					getRowId={(row) => row.context.contextId ?? row.context.dTag ?? row.context.id}
				/>
			)}
		</ListPanel>
	)
}

export function GeoDatasetsSidebar({
	className,
	...props
}: GeoDatasetsPanelProps & { className?: string }) {
	return (
		<div className={cn('glass-panel w-80 rounded-lg p-3', className)}>
			<GeoDatasetsPanelContent {...props} />
		</div>
	)
}
import type { DatasetEditOptions } from './info-panel/mapProposalPresentation'
