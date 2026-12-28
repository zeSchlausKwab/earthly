import { useParams, useRouterState } from '@tanstack/react-router'
import { AlertTriangle, Loader2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import squareLogoRose from '@/assets/square_logo_rose.svg'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'
import { GeoEditorMap } from '@/features/geo-editor/components/map'
import { ZapDialogHost } from '@/features/social/comments/GeoSocialActions'
import { CurrentUserReactionSync } from '@/features/social/reactions/CurrentUserReactionSync'
import {
	formatTemporalRange,
	type TimeMap,
	type TimeMapStepQuery,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import { navigateEarthly } from '@/router/navigation'
import { TimeMapEditorPanel } from './TimeMapEditorPanel'
import type { TimeMapMarginTab } from './TimeMapMarginPanel'
import { TimeMapViewer } from './TimeMapViewer'
import {
	buildTimeMapStepUrl,
	encodeTimeMapNaddr,
	useTimeMapReader,
} from './useTimeMapData'
import './timeMap.css'

function TimeMapRouteStateCard({
	icon,
	title,
	detail,
}: {
	readonly icon: 'loading' | 'warning'
	readonly title: string
	readonly detail: string
}) {
	return (
		<main className="flex min-h-dvh flex-col items-center justify-center gap-6 bg-background p-6 text-foreground">
			<a
				href="/"
				className="inline-flex items-center gap-2 text-sm font-semibold text-foreground hover:text-primary"
				aria-label="Open Earthly"
			>
				<img src={squareLogoRose} alt="" className="h-7 w-7" />
				<span>Earthly</span>
			</a>
			<div
				className="flex max-w-md items-start gap-3 border border-border bg-card p-5 shadow-sm"
				role={icon === 'warning' ? 'alert' : 'status'}
			>
				{icon === 'loading' ? (
					<Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-primary" aria-hidden="true" />
				) : (
					<AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
				)}
				<div className="space-y-1">
					<h1 className="text-base font-semibold">{title}</h1>
					<p className="text-xs leading-relaxed text-muted-foreground">{detail}</p>
				</div>
			</div>
		</main>
	)
}

function readQueryStringParam(
	searchRecord: Record<string, unknown>,
	searchStr: string,
	key: string,
): string | undefined {
	const direct = searchRecord[key]
	if (typeof direct === 'string' && direct.trim()) return direct.trim()
	if (typeof direct === 'number' || typeof direct === 'boolean') return String(direct)
	if (searchStr) {
		const params = new URLSearchParams(searchStr.startsWith('?') ? searchStr.slice(1) : searchStr)
		const value = params.get(key)
		if (value?.trim()) return value.trim()
	}
	return undefined
}

function isTruthyFlag(value: string | undefined): boolean {
	return value === '1' || value === 'true'
}

function isFalsyFlag(value: string | undefined): boolean {
	return value === '0' || value === 'false'
}

/**
 * Canonical route boundary for:
 *   - `/timemap/$id`
 *   - `/timemap/$id/edit` (also `/timemap/new` & `/timemap/new/edit` to create a new Time Map)
 *   - `/timemap/$id/comment/$commentId`
 *
 * Parses `?at=<ts>`, `?step=<id>`, `?stage=1&chrome=0`, and syncs browser URL cleanly
 * via `history.replaceState` when scrubbing so sharing or reloading preserves the viewed date.
 */
export function TimeMapRoute() {
	const params = useParams({ strict: false }) as { id?: string; commentId?: string }
	const location = useRouterState({ select: (state) => state.location })
	const mapRef = useRef<import('maplibre-gl').Map | null>(null)

	const id = params.id
	const commentId = params.commentId
	const isCreateNew = id === 'new'
	const isEditPath = location.pathname.endsWith('/edit') || isCreateNew

	const searchRecord = (location.search ?? {}) as Record<string, unknown>
	const searchStr = location.searchStr ?? (typeof window !== 'undefined' ? window.location.search : '')

	const atParam = readQueryStringParam(searchRecord, searchStr, 'at')
	const stepParam = readQueryStringParam(searchRecord, searchStr, 'step')
	const stageParam = readQueryStringParam(searchRecord, searchStr, 'stage')
	const chromeParam = readQueryStringParam(searchRecord, searchStr, 'chrome')
	const tabParam = readQueryStringParam(searchRecord, searchStr, 'tab')

	const stageMode = isTruthyFlag(stageParam)
	const chromeless = isFalsyFlag(chromeParam)

	const initialTab: TimeMapMarginTab =
		commentId || tabParam === 'comments'
			? 'comments'
			: tabParam === 'steps'
				? 'steps'
				: tabParam === 'proposals'
					? 'proposals'
					: 'briefing'

	const initialQuery = useMemo<TimeMapStepQuery>(
		() => ({
			...(atParam ? { at: atParam } : {}),
			...(stepParam ? { step: stepParam } : {}),
		}),
		[atParam, stepParam],
	)

	const { timeMap, loading, notFound, invalidAddress } = useTimeMapReader(
		isCreateNew ? undefined : id,
	)

	const handleActiveStepChange = useCallback(
		(step: TimeMapStepV1) => {
			if (typeof window === 'undefined' || !timeMap) return
			const nextUrl = buildTimeMapStepUrl(
				window.location.pathname,
				window.location.search,
				step,
				timeMap.steps,
			)
			const currentUrl = `${window.location.pathname}${window.location.search}`
			if (nextUrl !== currentUrl) {
				window.history.replaceState(window.history.state, '', nextUrl)
			}
			const dateLabel = formatTemporalRange(step.at, step.end)
			document.title = `${timeMap.title.trim() || 'Time Map'} · ${dateLabel} | Earthly`
		},
		[timeMap],
	)

	useEffect(() => {
		if (!timeMap || typeof document === 'undefined') return
		const title = timeMap.title.trim() || timeMap.dTag || 'Time Map'
		document.title = isEditPath ? `Edit ${title} | Earthly` : `${title} | Earthly`
	}, [isEditPath, timeMap])

	const handlePublished = useCallback((published: TimeMap) => {
		const dTag = published.dTag
		if (!dTag) return
		const nextNaddr = encodeTimeMapNaddr(published.pubkey, dTag)
		navigateEarthly(`/timemap/${nextNaddr}`)
	}, [])

	// Create-new mode (`/timemap/new` or `/timemap/new/edit`)
	if (isCreateNew) {
		return (
			<TooltipProvider>
				<main className="tm-viewer" data-earthly-route-surface="timemap-create">
					<TimeMapEditorPanel
						timeMap={null}
						onCaptureCamera={() => {
							const map = mapRef.current
							if (!map) return null
							const center = map.getCenter()
							return {
								center: [center.lng, center.lat],
								zoom: map.getZoom(),
								bearing: map.getBearing(),
								pitch: map.getPitch(),
							}
						}}
						onCancel={() => navigateEarthly('/')}
						onPublished={handlePublished}
					/>
					<section className="tm-stage" aria-label="Time map preview canvas">
						<GeoEditorMap
							className="h-full w-full"
							showControls
							onLoad={(map) => {
								mapRef.current = map
							}}
						/>
					</section>
				</main>
				<Toaster />
				<ZapDialogHost />
				<CurrentUserReactionSync />
			</TooltipProvider>
		)
	}

	if (invalidAddress) {
		return (
			<TimeMapRouteStateCard
				icon="warning"
				title="This Time Map address is not valid"
				detail="The Time Map route needs a kind-37528 naddr. Check the copied link and try again."
			/>
		)
	}

	if (loading) {
		return (
			<TimeMapRouteStateCard
				icon="loading"
				title="Opening Time Map"
				detail="Resolving the Time Map timeline and its referenced snapshot Maps…"
			/>
		)
	}

	if (notFound || !timeMap) {
		return (
			<TimeMapRouteStateCard
				icon="warning"
				title="Time Map not found"
				detail="No current Time Map was available for this address. It may have been removed or its relay may be offline."
			/>
		)
	}

	return (
		<TooltipProvider>
			<TimeMapViewer
				timeMap={timeMap}
				initialQuery={initialQuery}
				stageMode={stageMode}
				chromeless={chromeless}
				editMode={isEditPath}
				focusCommentId={commentId}
				initialTab={initialTab}
				onActiveStepChange={handleActiveStepChange}
				onEditOrPropose={() => {
					if (id) navigateEarthly(`/timemap/${id}/edit`)
				}}
				onExitEdit={() => {
					if (id) navigateEarthly(`/timemap/${id}`)
				}}
				onPublished={handlePublished}
			/>
			{!chromeless ? <Toaster /> : null}
			<ZapDialogHost />
			<CurrentUserReactionSync />
		</TooltipProvider>
	)
}
