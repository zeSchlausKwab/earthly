import type { Editor } from '@tiptap/core'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { NodeSelection, type Transaction } from '@tiptap/pm/state'
import {
	isTimeMapPresentationSource,
	parseMapPresentation,
	parseStoryViewBlock,
	stringifyStoryViewBlock,
	type MapPresentationStyleOverrideV1,
	type MapPresentationV1,
	type StoryViewBlockV1,
	type StoryViewLayerPatchV1,
} from '@/lib/map-presentation'
import { formatTemporalRange } from '@/lib/nostr/time-map/temporal'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map/types'

export type TimeMapLayerTargetPatch =
	| { readonly mode: 'inherit' }
	| { readonly mode: 'at'; readonly at: string }
	| { readonly mode: 'step'; readonly step: string }

export const TIME_MAP_SELECT_INHERIT = '' as const
export const TIME_MAP_SELECT_LATEST = 'at:latest' as const
export const TIME_MAP_SELECT_FIRST = 'at:first' as const

/** Reader recovery must never silently discard values during a manual edit. */
export function acceptStoryViewEdit(candidate: StoryViewBlockV1): StoryViewBlockV1 | null {
	const parsed = parseStoryViewBlock(candidate)
	return parsed.status === 'valid' && parsed.issues.length === 0 ? parsed.value : null
}

/** Strict validation boundary for manual Story opening presentation edits. */
export function acceptPresentationEdit(candidate: MapPresentationV1): MapPresentationV1 | null {
	const parsed = parseMapPresentation(candidate)
	return parsed.status === 'valid' && parsed.issues.length === 0 ? parsed.value : null
}

/** Encode a Time Map layer target (`at` / `step`) into a deterministic `<select>` value. */
export function encodeTimeMapTargetOption(
	target: { readonly at?: string; readonly step?: string } | undefined,
): string {
	if (target?.step !== undefined) return `step:${target.step}`
	if (target?.at !== undefined) return `at:${target.at}`
	return TIME_MAP_SELECT_INHERIT
}

/** Decode a `<select>` option value back into a typed `TimeMapLayerTargetPatch`. */
export function decodeTimeMapTargetOption(value: string): TimeMapLayerTargetPatch {
	if (value.startsWith('at:') && value.length > 3) {
		return { mode: 'at', at: value.slice(3) }
	}
	if (value.startsWith('step:') && value.length > 5) {
		return { mode: 'step', step: value.slice(5) }
	}
	return { mode: 'inherit' }
}

/** Human-readable summary for a Time Map layer's `at` / `step` target. */
export function formatTimeMapTargetLabel(
	target: { readonly at?: string; readonly step?: string } | undefined,
	timeMap?: Pick<TimeMapContentV1, 'steps' | 'defaultLanding'>,
): string {
	if (target?.step !== undefined) {
		const matched = timeMap?.steps.find((step) => step.id === target.step)
		if (matched) {
			const date = formatTemporalRange(matched.at, matched.end)
			return matched.label?.trim() ? `${matched.label.trim()} (${date})` : `${matched.id} (${date})`
		}
		return `step:${target.step}`
	}
	if (target?.at !== undefined) {
		if (target.at === 'latest') return 'Latest'
		if (target.at === 'first') return 'First'
		const matched = timeMap?.steps.find((step) => step.at === target.at)
		const date = formatTemporalRange(target.at, matched?.end)
		return matched?.label?.trim() ? `${date} · ${matched.label.trim()}` : date
	}
	const landing = timeMap?.defaultLanding === 'first' ? 'First' : 'Latest'
	return `Default (${landing})`
}

/** Insert at the end of the current selection without replacing selected prose. */
export function insertStoryViewAtSelection(editor: Editor, view: StoryViewBlockV1): boolean {
	const parsed = parseStoryViewBlock(view)
	if (parsed.status !== 'valid') return false
	return editor
		.chain()
		.setTextSelection(editor.state.selection.to)
		.insertContent([
			{ type: 'storyView', attrs: { value: stringifyStoryViewBlock(parsed.value) } },
			{ type: 'paragraph' },
		])
		.run()
}

/**
 * Clearing a control removes its delta; it never writes the opening value.
 * Setting `at` clears a conflicting `step` patch and vice versa so a stale
 * `step` cannot shadow a newer `at` selection in `resolveTimeMapStep`.
 */
export function updateStoryViewLayerPatch<K extends keyof StoryViewLayerPatchV1>(
	view: StoryViewBlockV1,
	layerId: string,
	key: K,
	value: StoryViewLayerPatchV1[K] | undefined,
): StoryViewBlockV1 {
	const patch = { ...view.layers?.[layerId] }
	if (value === undefined) {
		delete patch[key]
	} else {
		patch[key] = value
		if (key === 'at') delete patch.step
		else if (key === 'step') delete patch.at
	}
	const layers = { ...view.layers }
	if (Object.keys(patch).length) layers[layerId] = patch
	else delete layers[layerId]
	const { layers: _layers, ...rest } = view
	return Object.keys(layers).length ? { ...rest, layers } : rest
}

/** Patch a kind-37528 Time Map layer's `at` or `step` selector on a Story view block. */
export function updateStoryViewTimeMapTarget(
	view: StoryViewBlockV1,
	layerId: string,
	target: TimeMapLayerTargetPatch,
): StoryViewBlockV1 {
	if (target.mode === 'at') {
		return updateStoryViewLayerPatch(view, layerId, 'at', target.at)
	}
	if (target.mode === 'step') {
		return updateStoryViewLayerPatch(view, layerId, 'step', target.step)
	}
	const withoutAt = updateStoryViewLayerPatch(view, layerId, 'at', undefined)
	return updateStoryViewLayerPatch(withoutAt, layerId, 'step', undefined)
}

/**
 * Update a kind-37528 Time Map layer's opening `at` or `step` target inside a
 * Story `MapPresentationV1`. Non-37528 layers are never modified.
 */
export function updatePresentationTimeMapLayerTarget(
	presentation: MapPresentationV1,
	layerId: string,
	target: TimeMapLayerTargetPatch,
): MapPresentationV1 {
	let changed = false
	const layers = presentation.layers.map((layer) => {
		if (layer.id !== layerId || !isTimeMapPresentationSource(layer.source)) return layer
		changed = true
		const { at: _at, step: _step, ...rest } = layer
		if (target.mode === 'at') return Object.freeze({ ...rest, at: target.at })
		if (target.mode === 'step') return Object.freeze({ ...rest, step: target.step })
		return Object.freeze(rest)
	})
	if (!changed) return presentation
	return Object.freeze({
		...presentation,
		layers: Object.freeze(layers),
	})
}

export function updateStoryViewStyle<K extends keyof MapPresentationStyleOverrideV1>(
	view: StoryViewBlockV1,
	layerId: string,
	key: K,
	value: MapPresentationStyleOverrideV1[K] | undefined,
): StoryViewBlockV1 {
	const style = { ...view.layers?.[layerId]?.style }
	if (value === undefined) delete style[key]
	else style[key] = value
	return updateStoryViewLayerPatch(
		view,
		layerId,
		'style',
		Object.keys(style).length ? style : undefined,
	)
}

export function removeStoryViewLayerPatch(
	view: StoryViewBlockV1,
	layerId: string,
): StoryViewBlockV1 {
	const { [layerId]: _patch, ...layers } = view.layers ?? {}
	const { layers: _layers, ...rest } = view
	return Object.keys(layers).length ? { ...rest, layers } : rest
}

export function getStoryViewMoveTarget(
	doc: ProseMirrorNode,
	position: number,
	direction: -1 | 1,
): number | null {
	if (position < 0 || position >= doc.content.size) return null
	const node = doc.nodeAt(position)
	if (node?.type.name !== 'storyView') return null
	const resolved = doc.resolve(position)
	const index = resolved.index()
	let distance = 0
	for (
		let siblingIndex = index + direction;
		siblingIndex >= 0 && siblingIndex < resolved.parent.childCount;
		siblingIndex += direction
	) {
		const sibling = resolved.parent.child(siblingIndex)
		distance += sibling.nodeSize
		// The Markdown adapter retains blank lines as empty paragraphs. Cross them
		// with their neighboring prose block, rather than making an invisible move.
		if (sibling.type.name === 'paragraph' && sibling.childCount === 0) continue
		return position + direction * distance
	}
	return null
}

/** Swap with one adjacent block using a single undoable document transaction. */
export function moveStoryView(
	transaction: Transaction,
	position: number,
	direction: -1 | 1,
): Transaction | null {
	const target = getStoryViewMoveTarget(transaction.doc, position, direction)
	if (target === null) return null
	const node = transaction.doc.nodeAt(position)
	if (!node) return null
	const from = Math.min(position, target)
	const to = Math.max(position, target) + node.nodeSize
	const siblings: ProseMirrorNode[] = []
	transaction.doc.slice(from, to).content.forEach((sibling) => {
		siblings.push(sibling)
	})
	const first = siblings[0]
	const last = siblings[siblings.length - 1]
	if (!first || !last) return null
	siblings[0] = last
	siblings[siblings.length - 1] = first
	transaction.replaceWith(from, to, Fragment.fromArray(siblings))
	return transaction.setSelection(NodeSelection.create(transaction.doc, target)).scrollIntoView()
}
