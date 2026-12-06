import type { RouteState } from '../hooks/useRouting'
import type { MobileEntitySurface, Stance } from '../store'

export const DESKTOP_MARGIN_COLLAPSED_STORAGE_KEY = 'earthly-desktop-margin-collapsed'

export interface StorageLike {
	getItem: (key: string) => string | null
	setItem: (key: string, value: string) => void
}

export function readDesktopMarginCollapsed(storage?: StorageLike | null): boolean {
	try {
		const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
		return target?.getItem(DESKTOP_MARGIN_COLLAPSED_STORAGE_KEY) === '1'
	} catch {
		return false
	}
}

export function writeDesktopMarginCollapsed(
	collapsed: boolean,
	storage?: StorageLike | null,
): void {
	try {
		const target = storage ?? (typeof window !== 'undefined' ? window.localStorage : null)
		target?.setItem(DESKTOP_MARGIN_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0')
	} catch {
		// Storage may be unavailable in restricted contexts.
	}
}

export interface RouteThreadDescriptor {
	routedAskOpen: boolean
	routedObjectThreadOpen: boolean
	routedDraftThreadOpen: boolean
	routedThreadOpen: boolean
	routeThreadKey: string | undefined
	routeThreadTitle: string
	readOnly: boolean
	canEnsureAuthoringTarget: boolean
	authoringActionLabel: 'Send' | 'Edit & send' | 'Propose & send'
}

export function resolveRouteThreadDescriptor(input: {
	route: Pick<RouteState, 'sidebarView' | 'tab' | 'focusType' | 'naddr'>
	draftThreadWorkspaceId: string | null
	retainedStoryDraftKey: string | null
	collectionMetaName?: string
	viewingDatasetTitle?: string
	viewingDatasetPubkey?: string
	currentUserPubkey: string | null
	viewStoryTitle?: string
	viewContextName?: string
	viewSightingTitle?: string
	viewBeaconLabel?: string
}): RouteThreadDescriptor {
	const {
		route,
		draftThreadWorkspaceId,
		retainedStoryDraftKey,
		collectionMetaName,
		viewingDatasetTitle,
		viewingDatasetPubkey,
		currentUserPubkey,
		viewStoryTitle,
		viewContextName,
		viewSightingTitle,
		viewBeaconLabel,
	} = input
	const routedAskOpen = route.sidebarView === 'chat'
	const routedObjectThreadOpen = route.tab === 'thread' && route.focusType !== 'none'
	const routedDraftThreadOpen =
		route.tab === 'thread' &&
		route.focusType === 'none' &&
		route.sidebarView === 'edit' &&
		draftThreadWorkspaceId !== null
	const routedThreadOpen = route.tab === 'thread'

	const objectThreadKind =
		route.focusType === 'geoevent'
			? 'map'
			: route.focusType === 'mapcontext'
				? 'atlas'
				: route.focusType === 'beacon'
					? 'live'
					: route.focusType

	const routeThreadKey = routedAskOpen
		? 'ask'
		: routedDraftThreadOpen && draftThreadWorkspaceId
			? `map-draft:${draftThreadWorkspaceId}`
			: routedThreadOpen && route.naddr
				? `${objectThreadKind}:${route.naddr}`
				: routedThreadOpen
					? retainedStoryDraftKey
						? `story-draft:${retainedStoryDraftKey}`
						: 'ask'
					: undefined

	const routeThreadTitle = routedAskOpen
		? 'Ask Earthly'
		: routedDraftThreadOpen
			? collectionMetaName?.trim() || 'Untitled Map'
			: route.focusType === 'geoevent'
				? viewingDatasetTitle || 'Map'
				: route.focusType === 'story'
					? viewStoryTitle || 'Story'
					: route.focusType === 'mapcontext'
						? viewContextName || 'Atlas'
						: route.focusType === 'sighting'
							? viewSightingTitle || 'Sighting'
							: route.focusType === 'beacon'
								? viewBeaconLabel || 'Live location'
								: 'Thread'

	const readOnly = routedAskOpen || (routedObjectThreadOpen && route.focusType !== 'geoevent')
	const canEnsureAuthoringTarget =
		routedDraftThreadOpen || (routedObjectThreadOpen && route.focusType === 'geoevent')
	const authoringActionLabel = routedDraftThreadOpen
		? 'Send'
		: currentUserPubkey && viewingDatasetPubkey === currentUserPubkey
			? 'Edit & send'
			: 'Propose & send'

	return {
		routedAskOpen,
		routedObjectThreadOpen,
		routedDraftThreadOpen,
		routedThreadOpen,
		routeThreadKey,
		routeThreadTitle,
		readOnly,
		canEnsureAuthoringTarget,
		authoringActionLabel,
	}
}

export function computeMobileMapEditing(input: {
	isMobile: boolean
	route: Pick<RouteState, 'sidebarView' | 'focusType' | 'edit'>
	stance: Stance
	routedThreadOpen: boolean
	mobileEntitySurface: MobileEntitySurface | null
	draftThreadWorkspaceId: string | null
}): boolean {
	const { isMobile, route, stance, routedThreadOpen, mobileEntitySurface, draftThreadWorkspaceId } =
		input
	return (
		isMobile &&
		route.sidebarView === 'edit' &&
		(route.focusType === 'none' || (route.focusType === 'geoevent' && route.edit === true)) &&
		stance === 'author' &&
		!routedThreadOpen &&
		mobileEntitySurface === 'dataset' &&
		draftThreadWorkspaceId !== null
	)
}

export function resolveAtlasPolicyLabel(governance?: string): string {
	if (governance === 'closed') return 'Only the author adds maps'
	if (governance === 'schema') return 'Maps must fit the schema'
	return 'Anyone can add maps'
}
