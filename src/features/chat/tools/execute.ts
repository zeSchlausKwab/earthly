/**
 * Tool call executor — the single thin dispatch controller (D-01).
 *
 * The former 24-case `switch` and the `editor_*` fallthrough are gone: every
 * tool now resolves through the unified typed registry (`registry.dispatch`).
 * An unknown tool name or a handler failure comes back as a structured
 * `ToolError` (INFRA-01 / D-16), which is serialized into the existing
 * `role:'tool'` content envelope so the model loop (store.ts) still receives
 * it for self-correction AND the chat UI can render it distinctly.
 */

import type { ToolCall, ToolExecutionContext, ToolResult } from './types'
import { READ_ONLY_TOOLS, mapWorkTarget, resolveRunWorkTarget } from '../workingSet'
import { reportAiOutputChange } from '../outputAttention'
import { accounts } from '@/lib/nostr'
import { revealFirstAiMapGeometry } from '@/features/geo-editor/aiMapPreview'
import { setPendingDiffRunContext } from '../safeEditing/pendingDiffStore'
import { TO_EDITOR_COMPATIBLE_TOOLS } from './types'
import {
	attachPendingDiffCommit,
	markToolDiffsNotApplied,
} from '@/features/chat/safeEditing/pendingDiffStore'
import type { PendingDiffExecutionScope } from '@/features/chat/safeEditing/pendingDiffCommit'
import {
	serializeToolResult,
	parseToolCallArguments,
	toEditorFromToolResultValue,
	compactToolResultAfterBake,
	extractGeoJsonFeaturesFromUnknown,
	prepareMapToolFeaturesForEditor,
} from './helpers'
import { dispatch, registry } from './registry'
import { isToolError, type ToolError } from './errors'
import { isToolRedirect } from './source-routing'
import {
	createExecutionAuthoring,
	ensureExecutionTargetForMutation,
	getExecutionEditor,
	hasPreparedDatasetExecutionTarget,
	isToolExecutionTargetRendered,
	isToolExecutionTargetVisible,
	persistToolExecutionRun,
	prepareToolExecutionRun,
	rollbackToolExecutionRun,
	ToolExecutionTargetPersistenceError,
} from './executionTarget'
import { getEditorDatasetMetadata } from './editorDatasetMetadata'
import { gateEditorImport } from '../safeEditing/gateEditorImport'
import { getMapContextSnapshotForTarget, getCompactMapContextForTool } from './context'

function requiresDatasetTarget(toolName: string, args: Record<string, unknown>): boolean {
	if (args.toEditor === true && TO_EDITOR_COMPATIBLE_TOOLS.has(toolName)) return true
	if (
		toolName === 'set_dataset_metadata' ||
		toolName === 'set_map_view' ||
		toolName === 'fit_map_view' ||
		toolName === 'set_basemap_style' ||
		toolName === 'select_features' ||
		toolName === 'place_dataset_features' ||
		toolName === 'batch_geocode' ||
		toolName === 'import_osm_to_editor'
	) {
		return true
	}
	const kind = registry.get(toolName)?.kind
	return kind === 'editor' || kind === 'authoring-primitive' || kind === 'code-interpreter'
}

function isDeferredGeoCatalogImport(toolName: string, result: unknown): boolean {
	if (toolName !== 'query_geography' || !result || typeof result !== 'object') return false
	const editorImport = (result as Record<string, unknown>).editorImport
	if (!editorImport || typeof editorImport !== 'object' || Array.isArray(editorImport)) return false
	const state = editorImport as Record<string, unknown>
	return state.selectionRequired === true || state.available === false
}

function getStructuredToolError(result: ToolResult): ToolError | null {
	try {
		const parsed = JSON.parse(result.content) as unknown
		return isToolError(parsed) ? parsed : null
	} catch {
		return null
	}
}

function mapSnapshotPermissionError(
	toolName: string,
	toolCallId: string,
	context: ToolExecutionContext | undefined,
	argumentsPreview: string,
): ToolResult | null {
	if (toolName !== 'capture_map_snapshot' || context?.allowMapSnapshotCapture !== false) {
		return null
	}
	const toolError: ToolError = {
		ok: false,
		kind: 'handler_error',
		toolName,
		message:
			'Autonomous map screenshots are disabled for this Thread. Continue without visual capture.',
		code: 'map_snapshot_capture_disabled',
		retryable: false,
		sideEffectsApplied: false,
		argumentsPreview,
	}
	return {
		tool_call_id: toolCallId,
		role: 'tool',
		content: JSON.stringify(toolError),
	}
}

function getPendingDiffScope(
	toolCall: ToolCall,
	context: ToolExecutionContext | undefined,
): PendingDiffExecutionScope | null {
	const run = context?.run
	if (!run) return null
	return {
		runId: run.runId,
		chatId: run.chatId,
		toolCallId: toolCall.id,
		target: run.target,
	}
}

function markToolCallDiffsNotApplied(
	toolCall: ToolCall,
	context: ToolExecutionContext | undefined,
): void {
	const scope = getPendingDiffScope(toolCall, context)
	if (scope) markToolDiffsNotApplied(scope)
}

async function executeToolCallBound(
	toolCall: ToolCall,
	context?: ToolExecutionContext,
): Promise<ToolResult> {
	const rawArguments =
		typeof toolCall.function.arguments === 'string' ? toolCall.function.arguments : ''
	const argumentsPreview =
		rawArguments.length > 240 ? `${rawArguments.slice(0, 240)}...` : rawArguments

	try {
		const args = parseToolCallArguments(toolCall.function.arguments)
		const needsDataset = requiresDatasetTarget(toolCall.function.name, args)
		if (needsDataset && context?.run && context.run.target.entityType !== 'dataset') {
			const toolError: ToolError = {
				ok: false,
				kind: 'handler_error',
				toolName: toolCall.function.name,
				message:
					'No map is selected for AI editing. Open a map and choose Edit this map with AI, then try again.',
				code: 'dataset_target_required',
				retryable: true,
				sideEffectsApplied: false,
				argumentsPreview,
			}
			return {
				tool_call_id: toolCall.id,
				role: 'tool',
				content: JSON.stringify(toolError),
			}
		}
		if (
			needsDataset &&
			context?.run?.target.entityType === 'dataset' &&
			!hasPreparedDatasetExecutionTarget(context.run)
		) {
			const toolError: ToolError = {
				ok: false,
				kind: 'handler_error',
				toolName: toolCall.function.name,
				message: 'The Dataset draft captured when this request started is no longer available.',
				code: 'dataset_target_unavailable',
				retryable: true,
				sideEffectsApplied: false,
				argumentsPreview,
			}
			return {
				tool_call_id: toolCall.id,
				role: 'tool',
				content: JSON.stringify(toolError),
			}
		}
		if (toolCall.function.name.startsWith('editor_') && context?.run) {
			const toolError: ToolError = {
				ok: false,
				kind: 'handler_error',
				toolName: toolCall.function.name,
				message:
					'Interactive editor commands cannot run in the background. Use a geometry or authoring tool that writes to the bound Dataset draft.',
				code: 'background_editor_command_unsupported',
				retryable: false,
				sideEffectsApplied: false,
				argumentsPreview,
			}
			return {
				tool_call_id: toolCall.id,
				role: 'tool',
				content: JSON.stringify(toolError),
			}
		}
		const snapshotPermissionError = mapSnapshotPermissionError(
			toolCall.function.name,
			toolCall.id,
			context,
			argumentsPreview,
		)
		if (snapshotPermissionError) return snapshotPermissionError
		if (toolCall.function.name === 'capture_map_snapshot' && context?.run) {
			const hasDatasetTarget = context.run.target.entityType === 'dataset'
			const targetVisible = hasDatasetTarget && isToolExecutionTargetRendered(context.run)
			if (targetVisible) {
				// The host capture below is now proven to be the exact send-bound surface.
			} else {
				const toolError: ToolError = {
					ok: false,
					kind: 'handler_error',
					toolName: toolCall.function.name,
					message: hasDatasetTarget
						? 'The Dataset bound to this run is no longer the visible map. Open that exact Dataset before requesting a visual snapshot.'
						: 'This run has no immutable visual target. Bind a Dataset before requesting a map snapshot.',
					code: hasDatasetTarget ? 'capture_target_not_visible' : 'capture_target_required',
					retryable: true,
					sideEffectsApplied: false,
					argumentsPreview,
				}
				return {
					tool_call_id: toolCall.id,
					role: 'tool',
					content: JSON.stringify(toolError),
				}
			}
		}
		if (toolCall.function.name === 'get_editor_state' && context?.run) {
			if (context.run.workingSet) {
				const snapshot = getMapContextSnapshotForTarget(context.run.target)
				return {
					role: 'tool',
					tool_call_id: toolCall.id,
					content: JSON.stringify(
						args.detail === 'full' ? snapshot : getCompactMapContextForTool(snapshot),
					),
				}
			}
			const hasDatasetTarget = context.run.target.entityType === 'dataset'
			const targetVisible = hasDatasetTarget && isToolExecutionTargetVisible(context.run)
			if (!targetVisible) {
				const toolError: ToolError = {
					ok: false,
					kind: 'handler_error',
					toolName: toolCall.function.name,
					message: hasDatasetTarget
						? 'The Dataset bound to this run is no longer the visible editor. Open that exact Dataset before requesting live editor state.'
						: 'This run has no immutable editor target. Bind a Dataset before requesting live editor state.',
					code: hasDatasetTarget
						? 'editor_state_target_not_visible'
						: 'editor_state_target_required',
					retryable: true,
					sideEffectsApplied: false,
					argumentsPreview,
				}
				return {
					tool_call_id: toolCall.id,
					role: 'tool',
					content: JSON.stringify(toolError),
				}
			}
		}

		context?.signal?.throwIfAborted()
		context?.assertToolAllowed?.(toolCall.function.name, args)
		let dispatched = await dispatch(toolCall.function.name, args, context)
		// Structured redirects are host-side routing decisions, not failures the
		// model should spend another round interpreting. Follow exactly once; a
		// second redirect is returned as data to avoid redirect cycles.
		if (isToolRedirect(dispatched)) {
			const redirectPermissionError = mapSnapshotPermissionError(
				dispatched.redirectTool,
				toolCall.id,
				context,
				argumentsPreview,
			)
			if (redirectPermissionError) return redirectPermissionError
			context?.signal?.throwIfAborted()
			context?.assertToolAllowed?.(dispatched.redirectTool, dispatched.redirectArguments)
			dispatched = await dispatch(dispatched.redirectTool, dispatched.redirectArguments, context)
		}

		// Structured tool failure (unknown tool or handler error). Preserve the
		// role:'tool' envelope (tool_call_id + content) so the model loop keeps
		// self-correcting; enrich with an arguments preview for the UI/model.
		if (isToolError(dispatched)) {
			const toolError: ToolError = {
				...dispatched,
				argumentsPreview: dispatched.argumentsPreview ?? argumentsPreview,
			}
			return {
				tool_call_id: toolCall.id,
				role: 'tool',
				content: JSON.stringify(toolError),
			}
		}

		let result: unknown = dispatched

		if (args.toEditor && TO_EDITOR_COMPATIBLE_TOOLS.has(toolCall.function.name)) {
			if (isDeferredGeoCatalogImport(toolCall.function.name, result)) {
				result = {
					...(result as Record<string, unknown>),
					toEditor: true,
				}
			} else {
				// `toEditor` is an authoring operation even though the originating tool is
				// read-only MCP. Establish the local draft before baking its result so the
				// geometry appears in Saved work, the Shelf, and the editor list.
				await ensureExecutionTargetForMutation(context?.run)
				const editorMetadata = getEditorDatasetMetadata(result)
				const features = prepareMapToolFeaturesForEditor(
					toolCall.function.name,
					extractGeoJsonFeaturesFromUnknown(result),
				)
				const bakeResult = await gateEditorImport(
					features,
					Boolean(args.replaceExisting),
					(normalized) => {
						if (editorMetadata) {
							const editor = getExecutionEditor()
							if (!editor) {
								throw new Error('Map editor is not ready to preserve imported dataset metadata.')
							}
							createExecutionAuthoring(editor).setDatasetMetadata(editorMetadata)
						}
						return toEditorFromToolResultValue(
							{ features: normalized },
							Boolean(args.replaceExisting),
							toolCall.function.name,
						)
					},
				)
				result = {
					...compactToolResultAfterBake(result),
					editorImport: bakeResult,
					cancelled: bakeResult.status === 'cancelled',
					toEditor: true,
				}
			}
		}

		console.log('tool result', result)

		return {
			tool_call_id: toolCall.id,
			role: 'tool',
			content: serializeToolResult(result),
		}
	} catch (error) {
		// Last-resort guard: arg-parse failure or post-dispatch baking error.
		// Surfaced in the same typed shape so the UI/model treat it uniformly.
		const targetError = error instanceof ToolExecutionTargetPersistenceError ? error : null
		const structuredError = error as { code?: unknown; retryable?: unknown }
		const toolError: ToolError = {
			ok: false,
			kind: 'handler_error',
			toolName: toolCall.function.name,
			message: error instanceof Error ? error.message : 'Tool execution failed',
			argumentsPreview,
			code:
				targetError?.code ??
				(typeof structuredError.code === 'string' ? structuredError.code : 'tool_execution_error'),
			retryable: Boolean(targetError) || structuredError.retryable === true,
			sideEffectsApplied: false,
		}
		return {
			tool_call_id: toolCall.id,
			role: 'tool',
			content: JSON.stringify(toolError),
		}
	}
}

export async function executeToolCall(
	toolCall: ToolCall,
	context?: ToolExecutionContext,
): Promise<ToolResult> {
	const ownerPubkey = accounts.active?.pubkey ?? null
	const boundContext: ToolExecutionContext = { ...context, toolCallId: toolCall.id }
	if (context?.run?.workingSet) {
		try {
			const args = parseToolCallArguments(toolCall.function.arguments)
			const name = toolCall.function.name
			if (!boundContext.documentAuthoring &&
				['read_story_draft', 'write_story_draft', 'read_atlas_draft', 'write_atlas_draft'].includes(name)) {
				const { createChatDocumentAuthoringContext } = await import('./chatDocumentAuthoring')
				boundContext.documentAuthoring = createChatDocumentAuthoringContext(boundContext, name, args)
			}
			const hasWrites = context.run.workingSet.length > 0 || context.run.allowCreate
			if (
				!hasWrites &&
				((!READ_ONLY_TOOLS.has(name) && name !== 'read_time_map') || args.toEditor === true)
			)
				throw new Error(
					'This Thread can read references, but has no permission to change or create drafts.',
				)
			if (
				requiresDatasetTarget(name, args) ||
				[
					'get_editor_state',
					'capture_map_snapshot',
					'find_features',
					'measure',
					'validate_geometry',
				].includes(name)
			) {
				const item = resolveRunWorkTarget(context.run, args.workingTarget, 'dataset')
				boundContext.run = { ...context.run, target: item.target }
			}
		} catch (error) {
			return {
				role: 'tool',
				tool_call_id: toolCall.id,
				content: JSON.stringify({
					ok: false,
					kind: 'handler_error',
					toolName: toolCall.function.name,
					code: 'working_target_required',
					message: error instanceof Error ? error.message : 'Working target unavailable',
					sideEffectsApplied: false,
				}),
			}
		}
	}
	if (boundContext.run) prepareToolExecutionRun(boundContext.run)
	if (boundContext.run) setPendingDiffRunContext(boundContext.run)
	const result = await executeToolCallBound(toolCall, boundContext)
	if (getStructuredToolError(result)) {
		rollbackToolExecutionRun(boundContext.run)
		markToolCallDiffsNotApplied(toolCall, boundContext)
		return result
	}
	try {
		boundContext.signal?.throwIfAborted()
		boundContext.assertBeforeCommit?.()
		const commit = persistToolExecutionRun(boundContext.run)
		const run = boundContext.run
		if (
			commit &&
			run &&
			(accounts.active?.pubkey ?? null) === ownerPubkey &&
			(commit.fields.features || commit.fields.collectionMeta)
		) {
			// Attention and map preview are observers of a durable write. They must
			// never turn an applied edit into a failed tool result or retry.
			try {
				const workspaceId = commit.target.workspaceId
				const target = workspaceId ? mapWorkTarget(workspaceId) : null
				if (target?.kind === 'dataset') {
					reportAiOutputChange(
						run.chatId,
						{
							kind: 'dataset',
							workspaceId: target.workspaceId,
							title: target.title,
							draftId: commit.target.draftId ?? undefined,
						},
						ownerPubkey,
					)
					if (
						commit.fields.features &&
						run.workingSet &&
						commit.target.draftId &&
						!run.workingSet.some(
							(item) => item.kind === 'dataset' && item.workspaceId === target.workspaceId,
						)
					) {
						revealFirstAiMapGeometry(
							String(run.runId),
							run.chatId,
							target.workspaceId,
							commit.target.draftId,
						)
					}
				}
			} catch (error) {
				console.error('[Chat] Could not show the committed AI Map update', error)
			}
		}
		const scope = getPendingDiffScope(toolCall, boundContext)
		if (commit && scope) {
			try {
				attachPendingDiffCommit(scope, commit)
			} catch (error) {
				// Undo metadata is best-effort. The draft is already durably committed,
				// so a disclosure bookkeeping failure must not ask the model to retry.
				console.error('[Chat] Failed to attach target-bound Undo metadata', error)
			}
		}
		return result
	} catch (error) {
		rollbackToolExecutionRun(boundContext.run)
		markToolCallDiffsNotApplied(toolCall, boundContext)
		const policyError = error as { code?: unknown; retryable?: unknown }
		const toolError: ToolError = {
			ok: false,
			kind: 'handler_error',
			toolName: toolCall.function.name,
			message: error instanceof Error ? error.message : 'The bound Dataset could not be saved.',
			code:
				error instanceof ToolExecutionTargetPersistenceError
					? error.code
					: typeof policyError.code === 'string'
						? policyError.code
						: 'dataset_target_conflict',
			retryable:
				error instanceof ToolExecutionTargetPersistenceError || policyError.retryable === true,
			sideEffectsApplied: false,
		}
		return {
			tool_call_id: toolCall.id,
			role: 'tool',
			content: JSON.stringify(toolError),
		}
	}
}
