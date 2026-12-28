import type { GeoComment } from '@/lib/nostr/geo-comment'
import type { CommentNode } from '../hooks/useGeoComments'

export type CommentSort = 'newest' | 'most-liked'

/** Scope filter for Time Map (kind 37528) step-anchored comments. */
export type CommentStepScope = 'step' | 'all'

/**
 * True when a comment belongs to the currently viewed Time Map step or is an
 * unanchored series-level comment (no `["step", ...]` tag).
 */
export function commentMatchesTimeMapStep(
	comment: Pick<GeoComment, 'stepId'>,
	activeStepId: string | undefined,
): boolean {
	if (!activeStepId) return true
	return !comment.stepId || comment.stepId === activeStepId
}

/**
 * Filter a threaded comment forest for a Time Map step scope.
 * - `'all'` or no `activeStepId`: returns the original threads unchanged.
 * - `'step'`: keeps root threads anchored to `activeStepId` or unanchored
 *   series-level threads (and prunes child branches explicitly anchored to a
 *   different step).
 */
export function filterCommentThreadsByStep(
	threads: readonly CommentNode[],
	activeStepId: string | undefined,
	scope: CommentStepScope = 'all',
): CommentNode[] {
	if (!activeStepId || scope === 'all') return [...threads]

	const filterNodes = (nodes: readonly CommentNode[]): CommentNode[] => {
		const kept: CommentNode[] = []
		for (const node of nodes) {
			const children = filterNodes(node.children)
			if (commentMatchesTimeMapStep(node.event, activeStepId)) {
				kept.push({ ...node, children })
			} else if (children.length > 0) {
				// Preserve step-matching replies even if a parent was anchored elsewhere.
				kept.push(...children)
			}
		}
		return kept
	}

	return filterNodes(threads)
}

/** Reorder root conversations without changing reply order or the underlying tree. */
export function sortCommentThreads(
	comments: CommentNode[],
	sort: CommentSort,
	reactionCounts: Readonly<Record<string, number>>,
): CommentNode[] {
	return [...comments].sort((left, right) => {
		if (sort === 'most-liked') {
			const leftId = left.event.id ?? left.event.commentId ?? ''
			const rightId = right.event.id ?? right.event.commentId ?? ''
			const difference = (reactionCounts[rightId] ?? 0) - (reactionCounts[leftId] ?? 0)
			if (difference !== 0) return difference
		}
		return (right.event.created_at ?? 0) - (left.event.created_at ?? 0)
	})
}
