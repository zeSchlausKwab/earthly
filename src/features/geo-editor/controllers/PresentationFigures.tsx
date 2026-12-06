import type * as maplibregl from 'maplibre-gl'
import { useEffect, useMemo, useRef } from 'react'
import { toast } from 'sonner'
import type { StoryViewDraftContext } from '@/components/editor/StoryViewDraftContext'
import { useSavedRegionDeletionSync } from '@/features/offline/saved-regions/useSavedRegionDeletionSync'
import {
	deriveStoryPresentationAuthorization,
	type MapPresentationParseResult,
	type PresentationLayerResolution,
	type StoryViewSnapshotV1,
} from '@/lib/map-presentation'
import type { DeletionTarget } from '@/lib/nostr/deletionCache'
import { DeferredMapFigure } from '@/pages/read/DeferredMapFigure'
import { PresentationCanvas } from '@/pages/read/PresentationCanvas'
import { usePresentationSources } from '../hooks'
import { NO_SAVED_REGION_EVENTS } from './catalogHelpers'
import { presentationInputsForStorySnapshot } from './presentationHelpers'

export function StoryPresentationFigure({
	carrierId,
	presentationAuthor,
	snapshot,
	resolved,
}: {
	carrierId: string
	presentationAuthor?: string
	snapshot: StoryViewSnapshotV1
	resolved: readonly PresentationLayerResolution[]
}) {
	const figureMapRef = useRef<maplibregl.Map | null>(null)
	const layers = useMemo(
		() =>
			presentationInputsForStorySnapshot(
				`${carrierId}:figure:${snapshot.view.id}`,
				presentationAuthor,
				snapshot.state,
				resolved,
			),
		[carrierId, resolved, snapshot.state, snapshot.view.id, presentationAuthor],
	)
	return (
		<DeferredMapFigure className="h-64 min-h-64 w-full">
			<PresentationCanvas
				carrierId={`${carrierId}:figure:${snapshot.view.id}`}
				mapRef={figureMapRef}
				layers={layers}
				camera={snapshot.state.camera}
				cameraIntentId={`figure:${JSON.stringify(snapshot.state)}`}
				compact
				interactive={false}
				className="h-full w-full border border-border"
			/>
		</DeferredMapFigure>
	)
}

/** An unsaved Story has a local draft identity, not a fabricated signed Article. */
export function DraftStoryPresentationFigure({
	carrierId,
	presentationAuthor,
	snapshot,
	context,
}: {
	carrierId: string
	presentationAuthor?: string
	snapshot: StoryViewSnapshotV1
	context: StoryViewDraftContext
}) {
	const authorization = useMemo(
		() => deriveStoryPresentationAuthorization(context.body, { allowLocalDraftReferences: true }),
		[context.body],
	)
	const presentation = useMemo<MapPresentationParseResult>(
		() => ({
			status: 'valid',
			value: {
				version: 1,
				layers: snapshot.state.layers,
				...(snapshot.state.camera ? { initialView: snapshot.state.camera } : {}),
			},
			issues: [],
		}),
		[snapshot.state],
	)
	const runtime = usePresentationSources({ presentation, authorization })
	return (
		<StoryPresentationFigure
			carrierId={carrierId}
			presentationAuthor={presentationAuthor}
			snapshot={snapshot}
			resolved={runtime.layers}
		/>
	)
}

export function SavedRegionDeletionMonitor({
	regionId,
	targets,
}: {
	regionId: string
	targets: readonly DeletionTarget[]
}) {
	const sync = useSavedRegionDeletionSync(NO_SAVED_REGION_EVENTS, targets.length > 0, targets)
	useEffect(() => {
		if (!sync.error) return
		toast.warning('Saved-area deletion monitoring is paused', {
			id: `saved-region-deletion-sync-${regionId}`,
			description: sync.error,
		})
	}, [regionId, sync.error])
	return null
}
