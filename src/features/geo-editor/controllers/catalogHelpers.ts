import type { FeatureCollection } from 'geojson'
import { nip19, type NostrEvent } from 'nostr-tools'
import type { LocalDraftDestinationOption } from '@/components/WorkspaceDraftNavigator'
import type { DiscoveryItem } from '@/features/discovery/DiscoverDialog'
import { normalizeDiscoveryText } from '@/features/discovery/landingModel'
import {
	isDatasetAllowedByContextFilter,
	type ContextValidationResult,
} from '@/lib/context/validation'
import type { Article } from '@/lib/nostr/article'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { ARTICLE_KIND } from '@/lib/nostr/kinds'
import type { MapContext } from '@/lib/nostr/map-context'
import {
	resolveAuthoringDestination,
	resolveAuthoringPublishChannel,
	type ResolvedAuthoringDestination,
} from '../components/authoringDestination'
import type { EditorState, PublishChannel, Stance } from '../store'

export const NO_SAVED_REGION_EVENTS: readonly NostrEvent[] = []

export function publishChannelOptionId(channel: PublishChannel): string | undefined {
	if (channel.kind === 'public') return 'public'
	if (channel.kind === 'private-group') return `private-group:${channel.id}`
	if (channel.kind === 'field-session') return `field-session:${channel.id}`
	return undefined
}

export function discoverySummary(...candidates: unknown[]): string | undefined {
	for (const candidate of candidates) {
		const summary = normalizeDiscoveryText(candidate, 280)
		if (summary) return summary
	}
	return undefined
}

export function discoveryDate(createdAt: number): string | undefined {
	if (!Number.isFinite(createdAt)) return undefined
	try {
		return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(createdAt * 1000)
	} catch {
		return undefined
	}
}

export function buildDiscoveryDatasets(
	datasets: readonly GeoDataset[],
	getDatasetName: (event: GeoDataset) => string,
): DiscoveryItem[] {
	return datasets.map((event) => {
		const collection = event.featureCollection as FeatureCollection & {
			description?: unknown
			summary?: unknown
			properties?: Record<string, unknown>
		}
		const date = discoveryDate(event.created_at)
		return {
			id: event.id,
			title: getDatasetName(event),
			summary: discoverySummary(
				collection.description,
				collection.summary,
				collection.properties?.description,
				collection.properties?.summary,
			),
			meta: [
				`${collection.features.length} feature${collection.features.length === 1 ? '' : 's'}`,
				date,
			]
				.filter(Boolean)
				.join(' · '),
		}
	})
}

export function buildDiscoveryStories(stories: readonly Article[]): DiscoveryItem[] {
	return stories.map((story) => ({
		id: story.id,
		title:
			normalizeDiscoveryText(story.article.title, 120) ??
			normalizeDiscoveryText(story.dTag, 120) ??
			'Untitled story',
		summary: discoverySummary(story.article.summary, story.article.content),
		meta: discoveryDate(story.created_at),
	}))
}

export function buildDiscoveryContexts(contexts: readonly MapContext[]): DiscoveryItem[] {
	return contexts.map((context) => ({
		id: context.id,
		title:
			normalizeDiscoveryText(context.context.name, 120) ??
			normalizeDiscoveryText(context.contextId, 120) ??
			'Untitled Atlas',
		summary: discoverySummary(context.context.description),
		meta: discoveryDate(context.created_at),
	}))
}

export function naddrTargetsSameEntity(left: string, right: string): boolean {
	if (left === right) return true
	try {
		const decodedLeft = nip19.decode(left)
		const decodedRight = nip19.decode(right)
		if (decodedLeft.type !== 'naddr' || decodedRight.type !== 'naddr') return false
		return (
			decodedLeft.data.kind === decodedRight.data.kind &&
			decodedLeft.data.pubkey === decodedRight.data.pubkey &&
			decodedLeft.data.identifier === decodedRight.data.identifier
		)
	} catch {
		return false
	}
}

export interface RouteAddressPointer {
	kind: number
	pubkey: string
	identifier: string
}

export function decodeRouteNaddrPointer(naddr: string): RouteAddressPointer | null {
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type === 'naddr') return decoded.data
		return null
	} catch {
		return null
	}
}

export function matchesRoutePointer(
	routePointer: RouteAddressPointer | null,
	fields: {
		kind?: number
		pubkey?: string
		identifier?: string | null
	},
): boolean {
	return (
		routePointer !== null &&
		fields.kind === routePointer.kind &&
		fields.pubkey === routePointer.pubkey &&
		(fields.identifier ?? '') === routePointer.identifier
	)
}

export function encodeStoryNaddrPure(story: Article): string | null {
	const identifier = story.dTag
	if (!identifier || !story.pubkey) return null
	try {
		return nip19.naddrEncode({
			kind: ARTICLE_KIND,
			pubkey: story.pubkey,
			identifier,
		})
	} catch {
		return null
	}
}

export function getContextKeyPure(context: MapContext): string {
	return context.contextId ?? context.dTag ?? context.id ?? ''
}

export interface EffectiveMapScopes {
	routePublishChannel: PublishChannel
	authoringPublishChannel: PublishChannel
	authoringPrivateGroupId: string | undefined
	authoringFieldSessionId: string | undefined
	draftChannelOwnsMapScope: boolean
	privateWorkspaceScopeId: string | undefined
	fieldSessionScopeId: string | undefined
	datasetPublishMode: 'public' | 'private' | 'field'
}

export function resolveEffectiveMapScopes(input: {
	privateGroupId?: string
	fieldSessionId?: string
	activeDraftPublishChannel: PublishChannel | null
	stance: Stance
}): EffectiveMapScopes {
	const routePublishChannel: PublishChannel = input.privateGroupId
		? { kind: 'private-group', id: input.privateGroupId }
		: input.fieldSessionId
			? { kind: 'field-session', id: input.fieldSessionId }
			: { kind: 'public' }
	const authoringPublishChannel = resolveAuthoringPublishChannel(
		input.activeDraftPublishChannel,
		routePublishChannel,
	)
	const authoringPrivateGroupId =
		authoringPublishChannel.kind === 'private-group' ? authoringPublishChannel.id : undefined
	const authoringFieldSessionId =
		authoringPublishChannel.kind === 'field-session' ? authoringPublishChannel.id : undefined
	const draftChannelOwnsMapScope =
		input.stance === 'author' && Boolean(input.activeDraftPublishChannel)
	const privateWorkspaceScopeId = draftChannelOwnsMapScope
		? authoringPrivateGroupId
		: input.privateGroupId
	const fieldSessionScopeId = draftChannelOwnsMapScope
		? authoringFieldSessionId
		: input.fieldSessionId
	const datasetPublishMode: 'public' | 'private' | 'field' =
		authoringPublishChannel.kind === 'private-group'
			? 'private'
			: authoringPublishChannel.kind === 'field-session'
				? 'field'
				: authoringPublishChannel.kind === 'unresolved'
					? 'private'
					: 'public'
	return {
		routePublishChannel,
		authoringPublishChannel,
		authoringPrivateGroupId,
		authoringFieldSessionId,
		draftChannelOwnsMapScope,
		privateWorkspaceScopeId,
		fieldSessionScopeId,
		datasetPublishMode,
	}
}

export function buildLocalDraftDestinationOptions(
	workspaces: ReadonlyArray<{
		workspaceId: string
		status: string
		metadata?: { name?: string | null } | null
	}>,
	fieldSessions: ReadonlyArray<{
		id: string
		name: string
		state: string
	}>,
): LocalDraftDestinationOption[] {
	return [
		{
			id: 'public',
			label: 'Everyone',
			publishChannel: { kind: 'public' },
		},
		...workspaces
			.filter((workspace) => workspace.status === 'active')
			.map((workspace) => ({
				id: `private-group:${workspace.workspaceId}`,
				label: `Circle: ${workspace.metadata?.name || workspace.workspaceId.slice(0, 8)}`,
				publishChannel: {
					kind: 'private-group' as const,
					id: workspace.workspaceId,
				},
			})),
		...fieldSessions
			.filter((session) => session.state === 'active')
			.map((session) => ({
				id: `field-session:${session.id}`,
				label: `Nearby: ${session.name}`,
				publishChannel: { kind: 'field-session' as const, id: session.id },
			})),
	]
}

export function resolveContextNaddrFromCoordinate(
	destinationContext: MapContext | null,
	destinationContextCoordinate: string | null,
	encodeContextNaddr: (context: MapContext) => string | null,
): string | null {
	if (destinationContext) return encodeContextNaddr(destinationContext)
	if (!destinationContextCoordinate) return null
	const [kindValue, pubkey, ...identifierParts] = destinationContextCoordinate.split(':')
	const identifier = identifierParts.join(':')
	const kind = Number.parseInt(kindValue ?? '', 10)
	if (!Number.isFinite(kind) || !pubkey || !identifier) return null
	try {
		return nip19.naddrEncode({ kind, pubkey, identifier })
	} catch {
		return null
	}
}

export function buildCurrentAuthoringDestination(input: {
	authoringPublishChannel: PublishChannel
	authoringPrivateWorkspace?: { metadata?: { name?: string | null } | null }
	authoringFieldSession?: { name?: string | null }
	authoringFieldSessionWritable: boolean
	destinationContextCoordinate: string | null
	destinationContext: MapContext | null
	activeDatasetContextRefCount: number
}): ResolvedAuthoringDestination {
	const {
		authoringPublishChannel,
		authoringPrivateWorkspace,
		authoringFieldSession,
		authoringFieldSessionWritable,
		destinationContextCoordinate,
		destinationContext,
		activeDatasetContextRefCount,
	} = input
	if (authoringPublishChannel.kind === 'unresolved') {
		return resolveAuthoringDestination({
			publishChannel: 'unresolved',
			reason: authoringPublishChannel.reason,
			canLeave: true,
		})
	}
	if (authoringPublishChannel.kind === 'private-group') {
		return resolveAuthoringDestination({
			publishChannel: 'private-group',
			group: {
				id: authoringPublishChannel.id,
				label: authoringPrivateWorkspace?.metadata?.name ?? undefined,
				availability: authoringPrivateWorkspace ? 'available' : 'unavailable',
			},
			canLeave: true,
		})
	}
	if (authoringPublishChannel.kind === 'field-session') {
		return resolveAuthoringDestination({
			publishChannel: 'field-session',
			session: {
				id: authoringPublishChannel.id,
				label: authoringFieldSession?.name ?? undefined,
				availability: authoringFieldSessionWritable ? 'available' : 'unavailable',
			},
			canLeave: true,
		})
	}
	return resolveAuthoringDestination({
		publishChannel: 'public',
		context: destinationContextCoordinate
			? {
					id: destinationContextCoordinate,
					label: `${
						destinationContext?.context.name ||
						destinationContext?.contextId ||
						destinationContext?.dTag ||
						'Unnamed Atlas'
					}${activeDatasetContextRefCount > 1 ? ` +${activeDatasetContextRefCount - 1}` : ''}`,
					availability: destinationContext ? 'available' : 'unavailable',
				}
			: null,
		canLeave: Boolean(destinationContextCoordinate),
	})
}

export function deriveScopedGeoEvents(input: {
	mapFilterContext: MapContext | null
	mapFilterContextCoordinate: string | null
	mapGeoEvents: GeoDataset[]
	activeContextDatasets: GeoDataset[]
	activeContextValidationByDatasetKey: ReadonlyMap<string, ContextValidationResult>
	contextFilterMode: EditorState['contextFilterMode']
	getDatasetKey: (event: GeoDataset) => string
}): GeoDataset[] {
	const {
		mapFilterContext,
		mapFilterContextCoordinate,
		mapGeoEvents,
		activeContextDatasets,
		activeContextValidationByDatasetKey,
		contextFilterMode,
		getDatasetKey,
	} = input
	if (!mapFilterContext || !mapFilterContextCoordinate) return mapGeoEvents
	if (mapFilterContext.context.contextUse === 'taxonomy') {
		return activeContextDatasets
	}
	return activeContextDatasets.filter((event) => {
		const key = getDatasetKey(event)
		const validation = activeContextValidationByDatasetKey.get(key)
		if (!validation) {
			return contextFilterMode !== 'strict'
		}
		return isDatasetAllowedByContextFilter(validation, contextFilterMode)
	})
}
