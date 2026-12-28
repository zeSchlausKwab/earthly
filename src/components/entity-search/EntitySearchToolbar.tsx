import {
	ArrowDownAZ,
	ArrowUpZA,
	BookOpen,
	Clock,
	Database,
	Eye,
	Globe,
	MapPin,
	RadioTower,
	UserRound,
	X,
	SlidersHorizontal,
	Link2,
} from 'lucide-react'
import { useContext, useState } from 'react'
import { EntityResultItem } from './EntityResultItem'
import { useIsMobile } from '@/lib/hooks/useIsMobile'
import { ListOptionsContext } from '@/components/entity-list/ListOptionsContext.ts'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
	LIMIT_OPTIONS,
	type FilterActions,
	type FilterState,
	type SortDirection,
	type SortField,
} from '@/components/data-filter/types'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { Button } from '@/components/ui/button'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { TaxonomyFilterBar } from '@/components/taxonomy/TaxonomyFilterBar'
import { countActiveTaxonomyFacets } from '@/components/taxonomy/taxonomyState'
import { EntitySearchPopover, type SearchMode } from './EntitySearchPopover'
import { EntitySearchInput } from './EntitySearchInput'
import type { EntitySearchResult, EntitySearchSources, EntityType } from './types'

interface EntitySearchToolbarProps extends FilterState, FilterActions {
	totalCount: number
	filteredCount: number
	displayedCount: number
	hasMore: boolean
	placeholder?: string
	/** Show the taxonomy (topic / region / hashtag) filter bar below search. Defaults to true. */
	showTaxonomyFilter?: boolean
	/** Show the "Include snapshots" toggle inside the taxonomy bar (Maps / Search). */
	showSnapshotToggle?: boolean
	/** Count of snapshot Maps collapsed out of view by default. */
	hiddenSnapshotCount?: number
	/** Catalog hashtags for `<datalist>` autocomplete in the hashtag filter. */
	suggestedHashtags?: readonly string[]
}

const SORT_OPTIONS: {
	value: `${SortField}-${SortDirection}`
	label: string
	icon: typeof Clock
}[] = [
	{ value: 'recency-desc', label: 'Newest', icon: Clock },
	{ value: 'recency-asc', label: 'Oldest', icon: Clock },
	{ value: 'name-asc', label: 'A-Z', icon: ArrowDownAZ },
	{ value: 'name-desc', label: 'Z-A', icon: ArrowUpZA },
]

export function EntitySearchToolbar({
	searchQuery,
	sortConfig,
	displayLimit,
	topics,
	regions,
	hashtags,
	includeSnapshots,
	setSearchQuery,
	setSortConfig,
	setDisplayLimit,
	setTopics,
	setRegions,
	setHashtags,
	setIncludeSnapshots,
	totalCount,
	filteredCount,
	displayedCount,
	placeholder,
	showTaxonomyFilter = true,
	showSnapshotToggle = false,
	hiddenSnapshotCount = 0,
	suggestedHashtags,
}: EntitySearchToolbarProps) {
	const sortValue = `${sortConfig.field}-${sortConfig.direction}` as const
	const limitOptions = [...new Set([...LIMIT_OPTIONS, displayLimit])].sort((a, b) => a - b)
	const mobile = useIsMobile()
	const options = useContext(ListOptionsContext)
	const taxonomyCount = countActiveTaxonomyFacets({ topics, regions, hashtags })
	const activeCount =
		options.activeCount +
		Number(sortValue !== 'recency-desc') +
		Number(Boolean(searchQuery)) +
		taxonomyCount +
		Number(showSnapshotToggle && includeSnapshots)

	const handleSortChange = (value: string) => {
		const [field, direction] = value.split('-') as [SortField, SortDirection]
		setSortConfig({ field, direction })
	}

	return (
		<div className="space-y-1.5">
			{!mobile && showTaxonomyFilter ? (
				<TaxonomyFilterBar
					value={{ topics, regions, hashtags, includeSnapshots }}
					onTopicsChange={setTopics}
					onRegionsChange={setRegions}
					onHashtagsChange={setHashtags}
					onIncludeSnapshotsChange={showSnapshotToggle ? setIncludeSnapshots : undefined}
					showSnapshotToggle={showSnapshotToggle}
					hiddenSnapshotCount={hiddenSnapshotCount}
					suggestedHashtags={suggestedHashtags}
					leadingSlot={options.leadingRow}
				/>
			) : !mobile && options.leadingRow ? (
				<div className="flex min-w-0 flex-wrap items-center gap-1.5">{options.leadingRow}</div>
			) : null}
			<div className="flex items-center gap-1.5">
				<EntitySearchInput
					value={searchQuery}
					onChange={setSearchQuery}
					placeholder={placeholder}
					compact
					className="flex-1 min-w-0"
					inputClassName="min-h-11 md:min-h-0"
				/>
				{mobile ? (
					<Popover>
						<PopoverTrigger asChild>
							<Button
								type="button"
								variant="outline"
								className="h-11 shrink-0 px-3"
								aria-label={`Filters${activeCount ? ` (${activeCount} active)` : ''}`}
							>
								<SlidersHorizontal className="size-4" />
								Filters{activeCount ? ` · ${activeCount}` : ''}
							</Button>
						</PopoverTrigger>
						<PopoverContent
							align="end"
							className="z-[80] w-[min(340px,calc(100vw-24px))] space-y-3"
						>
							<div className="flex flex-wrap items-center gap-2 [&_button]:min-h-11 [&_button]:min-w-11">
								{options.controls}
							</div>
							<label className="flex items-center justify-between gap-3 text-sm">
								Sort
								<select
									aria-label="Sort results"
									value={sortValue}
									onChange={(e) => handleSortChange(e.target.value)}
									className="h-11 min-w-36 border border-border bg-background px-2"
								>
									{SORT_OPTIONS.map((o) => (
										<option key={o.value} value={o.value}>
											{o.label}
										</option>
									))}
								</select>
							</label>
							<label className="flex items-center justify-between gap-3 text-sm">
								Results
								<select
									aria-label="Number of results"
									value={displayLimit}
									onChange={(e) => setDisplayLimit(Number(e.target.value))}
									className="h-11 min-w-36 border border-border bg-background px-2"
								>
									{limitOptions.map((limit) => (
										<option key={limit} value={limit}>
											Show {limit}
										</option>
									))}
								</select>
							</label>
							<p className="text-xs text-muted-foreground">
								{displayedCount} of {filteredCount} matching results
							</p>
						</PopoverContent>
					</Popover>
				) : (
					<>
						<Select value={sortValue} onValueChange={handleSortChange}>
							<SelectTrigger size="sm" aria-label="Sort results" className="w-[110px] h-7 text-xs">
								<SelectValue placeholder="Sort" />
							</SelectTrigger>
							<SelectContent>
								{SORT_OPTIONS.map((opt) => (
									<SelectItem key={opt.value} value={opt.value}>
										<span className="flex items-center gap-1.5">
											<opt.icon className="h-3 w-3" />
											{opt.label}
										</span>
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select value={String(displayLimit)} onValueChange={(v) => setDisplayLimit(Number(v))}>
							<SelectTrigger size="sm" className="w-[70px] h-7 text-xs">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{limitOptions.map((limit) => (
									<SelectItem key={limit} value={String(limit)}>
										Show {limit}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<span className="text-[11px] text-muted-foreground whitespace-nowrap">
							{displayedCount}/{filteredCount}
							{filteredCount !== totalCount && ` (${totalCount})`}
						</span>
					</>
				)}
			</div>
			{mobile && showTaxonomyFilter ? (
				<TaxonomyFilterBar
					value={{ topics, regions, hashtags, includeSnapshots }}
					onTopicsChange={setTopics}
					onRegionsChange={setRegions}
					onHashtagsChange={setHashtags}
					onIncludeSnapshotsChange={showSnapshotToggle ? setIncludeSnapshots : undefined}
					showSnapshotToggle={showSnapshotToggle}
					hiddenSnapshotCount={hiddenSnapshotCount}
					suggestedHashtags={suggestedHashtags}
				/>
			) : null}
		</div>
	)
}

interface EntityReferenceToolbarProps {
	sources: EntitySearchSources
	references: EntitySearchResult[]
	onAddReference: (result: EntitySearchResult) => void
	onRemoveReference: (referenceKey: string) => void
	onClearReferences?: () => void
	entityTypes?: EntityType[]
	placeholder?: string
	searchMode?: SearchMode
	getDatasetName?: (event: GeoDataset) => string
	className?: string
	/** Compact attachment picker; other consumers retain the inline search field. */
	pickerLabel?: string
	suggestions?: EntitySearchResult[]
	getReferenceKey?: (reference: EntitySearchResult) => string
}

const ENTITY_TYPE_ICONS: Record<EntityType, typeof Database> = {
	dataset: Database,
	timemap: Clock,
	context: Globe,
	feature: MapPin,
	story: BookOpen,
	beacon: RadioTower,
	sighting: Eye,
	person: UserRound,
	place: MapPin,
}

export function getEntityReferenceKey(result: EntitySearchResult): string {
	const stableId = result.id || result.name || 'unknown'
	return `${result.type}:${stableId}:${result.pubkey ?? ''}`
}

export function EntityReferenceToolbar({
	sources,
	references,
	onAddReference,
	onRemoveReference,
	onClearReferences,
	entityTypes,
	placeholder = 'Add Map, Atlas, or collection references…',
	searchMode = 'both',
	getDatasetName,
	className,
	pickerLabel,
	suggestions = [],
	getReferenceKey = getEntityReferenceKey,
}: EntityReferenceToolbarProps) {
	const [pickerOpen, setPickerOpen] = useState(false)
	const selectReference = (result: EntitySearchResult) => {
		onAddReference(result)
		setPickerOpen(false)
	}
	const search = (
		<EntitySearchPopover
			sources={sources}
			entityTypes={entityTypes}
			onSelect={selectReference}
			placeholder={placeholder}
			searchMode={searchMode}
			compact
			getDatasetName={getDatasetName}
		/>
	)
	return (
		<div className={className}>
			{pickerLabel ? (
				<Popover open={pickerOpen} onOpenChange={setPickerOpen}>
					<PopoverTrigger asChild>
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="h-11 gap-1.5 text-xs md:h-9"
							aria-label={pickerLabel}
						>
							<Link2 className="size-3.5" />
							{pickerLabel}
						</Button>
					</PopoverTrigger>
					<PopoverContent
						align="start"
						side="top"
						aria-label="Add references"
						className="w-[min(360px,calc(100vw-24px))] gap-2 rounded-none p-3"
					>
						<p className="font-semibold">Add references</p>
						<p className="text-xs text-muted-foreground">
							Read-only sources shared with your AI provider. Adding a reference does not let AI
							edit it.
						</p>
						{search}
						{suggestions.map((result) => (
							<EntityResultItem
								key={getReferenceKey(result)}
								result={result}
								onSelect={selectReference}
							/>
						))}
					</PopoverContent>
				</Popover>
			) : (
				search
			)}

			{references.length > 0 && (
				<div className="mt-1.5 flex flex-wrap items-center gap-1">
					{references.map((reference) => {
						// Fallback keeps an unknown/future entity type from rendering an
						// undefined component (a hard React crash) — worst case is a pin.
						const Icon = ENTITY_TYPE_ICONS[reference.type] ?? MapPin
						const referenceKey = getReferenceKey(reference)
						return (
							<div
								key={referenceKey}
								className="inline-flex items-center gap-1 rounded-md border bg-muted/30 px-1.5 py-0.5 text-[11px]"
							>
								<Icon className="h-3 w-3 text-muted-foreground" />
								<span className="max-w-[180px] truncate" title={reference.name}>
									{reference.name}
									{reference.featureId ? ' · feature' : ''}
								</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									className="rounded-sm"
									onClick={() => onRemoveReference(referenceKey)}
									title={`Remove ${reference.name}`}
									aria-label={`Remove ${reference.name}`}
								>
									<X className="h-3 w-3" />
								</Button>
							</div>
						)
					})}
					{onClearReferences && references.length > 1 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							className="h-6 px-1.5 text-[11px]"
							onClick={onClearReferences}
						>
							Clear all
						</Button>
					)}
				</div>
			)}
		</div>
	)
}
