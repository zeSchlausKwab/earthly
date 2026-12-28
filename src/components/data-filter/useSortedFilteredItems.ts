import { useMemo } from 'react'
import { matchesTaxonomyFilter } from '@/components/taxonomy/taxonomyState'
import type { FilterConfig, FilterState, FilterableItem, FilteredResult } from './types'

export function useSortedFilteredItems<T extends FilterableItem>(
	items: T[],
	config: FilterConfig<T>,
	state: FilterState,
): FilteredResult<T> {
	return useMemo(() => {
		const normalizedQuery = state.searchQuery.trim().toLowerCase()
		const strippedHashQuery = normalizedQuery.startsWith('#')
			? normalizedQuery.slice(1)
			: normalizedQuery

		let hiddenSnapshotCount = 0
		const visibleBase: T[] = []
		for (const item of items) {
			const snapshot = Boolean(config.isSnapshot?.(item))
			if (snapshot && !state.includeSnapshots) {
				hiddenSnapshotCount += 1
				continue
			}
			visibleBase.push(item)
		}

		const totalCount = visibleBase.length
		const taxonomyFilter = {
			topics: state.topics ?? [],
			regions: state.regions ?? [],
			hashtags: state.hashtags ?? [],
			includeSnapshots: Boolean(state.includeSnapshots),
		}
		const hasTaxonomyConstraints =
			taxonomyFilter.topics.length > 0 ||
			taxonomyFilter.regions.length > 0 ||
			taxonomyFilter.hashtags.length > 0

		// Step 1: Filter by search query + structured taxonomy facets
		let filtered = visibleBase.filter((item) => {
			if (hasTaxonomyConstraints) {
				const taxonomy = config.getTaxonomy?.(item)
				if (
					!matchesTaxonomyFilter(taxonomy, taxonomyFilter, {
						isSnapshot: Boolean(config.isSnapshot?.(item)),
					})
				) {
					return false
				}
			}

			if (normalizedQuery) {
				const searchables = config.getSearchableText(item)
				return searchables.some((text) => {
					if (typeof text !== 'string') return false
					const lower = text.toLowerCase()
					return (
						lower.includes(normalizedQuery) ||
						(strippedHashQuery.length > 0 && lower.includes(strippedHashQuery))
					)
				})
			}
			return true
		})

		const filteredCount = filtered.length

		// Step 2: Sort
		filtered = [...filtered].sort((a, b) => {
			if (state.sortConfig.field === 'recency') {
				const diff = (b.created_at ?? 0) - (a.created_at ?? 0)
				return state.sortConfig.direction === 'desc' ? diff : -diff
			}
			// Sort by name
			const nameA = config.getName(a).toLowerCase()
			const nameB = config.getName(b).toLowerCase()
			const diff = nameA.localeCompare(nameB)
			return state.sortConfig.direction === 'asc' ? diff : -diff
		})

		// Step 3: Limit
		const limited = filtered.slice(0, state.displayLimit)
		const hasMore = filtered.length > state.displayLimit

		return {
			items: limited,
			filteredItems: filtered,
			totalCount,
			filteredCount,
			displayedCount: limited.length,
			hiddenSnapshotCount,
			hasMore,
		}
	}, [items, config, state])
}
