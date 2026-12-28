import { useCallback, useState } from 'react'
import {
	DEFAULT_TAXONOMY_FILTER,
	normalizeTaxonomySelection,
	resetSharedTaxonomyFilter,
	setSharedTaxonomyFilter,
	useSharedTaxonomyFilter,
	type TaxonomyFilterValue,
} from '@/components/taxonomy/taxonomyState'
import {
	DEFAULT_FILTER_STATE,
	type FilterActions,
	type FilterState,
	type SortConfig,
} from './types'

export interface UseFilterStateOptions {
	/**
	 * Sync topics, regions, hashtags, and snapshot visibility with URL query params
	 * (`?topic=...&region=...&tag=...`) and clickable taxonomy chips.
	 */
	syncUrl?: boolean
}

export function useFilterState(options: UseFilterStateOptions = {}): FilterState & FilterActions {
	const syncUrl = options.syncUrl === true
	const [baseState, setBaseState] = useState({
		searchQuery: DEFAULT_FILTER_STATE.searchQuery,
		sortConfig: DEFAULT_FILTER_STATE.sortConfig,
		displayLimit: DEFAULT_FILTER_STATE.displayLimit,
	})
	const [localTaxonomy, setLocalTaxonomy] = useState<TaxonomyFilterValue>(DEFAULT_TAXONOMY_FILTER)
	const sharedTaxonomy = useSharedTaxonomyFilter()
	const taxonomy = syncUrl ? sharedTaxonomy : localTaxonomy

	const setSearchQuery = useCallback((query: string) => {
		setBaseState((prev) => ({ ...prev, searchQuery: query }))
	}, [])

	const setSortConfig = useCallback((sortConfig: SortConfig) => {
		setBaseState((prev) => ({ ...prev, sortConfig }))
	}, [])

	const setDisplayLimit = useCallback((limit: number) => {
		setBaseState((prev) => ({ ...prev, displayLimit: limit }))
	}, [])

	const setTopics = useCallback(
		(topics: string[]) => {
			if (syncUrl) {
				setSharedTaxonomyFilter((prev) => ({ ...prev, topics }))
			} else {
				setLocalTaxonomy((prev) => ({
					...normalizeTaxonomySelection({ ...prev, topics }),
					includeSnapshots: prev.includeSnapshots,
				}))
			}
		},
		[syncUrl],
	)

	const setRegions = useCallback(
		(regions: string[]) => {
			if (syncUrl) {
				setSharedTaxonomyFilter((prev) => ({ ...prev, regions }))
			} else {
				setLocalTaxonomy((prev) => ({
					...normalizeTaxonomySelection({ ...prev, regions }),
					includeSnapshots: prev.includeSnapshots,
				}))
			}
		},
		[syncUrl],
	)

	const setHashtags = useCallback(
		(hashtags: string[]) => {
			if (syncUrl) {
				setSharedTaxonomyFilter((prev) => ({ ...prev, hashtags }))
			} else {
				setLocalTaxonomy((prev) => ({
					...normalizeTaxonomySelection({ ...prev, hashtags }),
					includeSnapshots: prev.includeSnapshots,
				}))
			}
		},
		[syncUrl],
	)

	const setIncludeSnapshots = useCallback(
		(includeSnapshots: boolean) => {
			if (syncUrl) {
				setSharedTaxonomyFilter((prev) => ({ ...prev, includeSnapshots }))
			} else {
				setLocalTaxonomy((prev) => ({ ...prev, includeSnapshots }))
			}
		},
		[syncUrl],
	)

	const resetFilters = useCallback(() => {
		setBaseState({
			searchQuery: DEFAULT_FILTER_STATE.searchQuery,
			sortConfig: DEFAULT_FILTER_STATE.sortConfig,
			displayLimit: DEFAULT_FILTER_STATE.displayLimit,
		})
		if (syncUrl) {
			resetSharedTaxonomyFilter()
		} else {
			setLocalTaxonomy(DEFAULT_TAXONOMY_FILTER)
		}
	}, [syncUrl])

	return {
		...baseState,
		...taxonomy,
		setSearchQuery,
		setSortConfig,
		setDisplayLimit,
		setTopics,
		setRegions,
		setHashtags,
		setIncludeSnapshots,
		resetFilters,
	}
}
