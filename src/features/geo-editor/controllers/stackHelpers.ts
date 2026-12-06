import { getContextCoordinate } from '@/lib/context/validation'
import { getDefaultContextMapScopeMode, resolveContextMapScope } from '@/lib/context/scope'
import {
	getPresentationDatasetSource,
	mapPresentationSourceKey,
	type MapPresentationLayerV1,
} from '@/lib/map-presentation'
import type { GeoDataset } from '@/lib/nostr/geo-event'
import { GEO_EVENT_KIND } from '@/lib/nostr/kinds'
import type { MapContext } from '@/lib/nostr/map-context'
import { aiMapPreviewTitle } from '../aiMapPreview'
import type { ShelfReorderPlacement, ShelfStripItem } from '../components/margin-shell'
import type { GeoCollectionEditDraft, MapStackEntry, MapStackEntryType } from '../store'

/**
 * Phase 13 (SPEC §3.2): derive the stack-gated render set for an ephemeral entity
 * kind (sighting/beacon) from Map Stack membership, mirroring `visibleGeoEvents`.
 * Extracted to module scope as a PURE function so the aggregate/individual/
 * isolation/empty behaviors are unit-testable without a live React tree or hooks.
 *
 * Precedence (SPEC §3.2):
 *   1. ISOLATION — if ANY entry is isolated, only that entry renders. If it is this
 *      selector's individual type, return the single matching entity; if it is any
 *      OTHER isolated type (dataset/context/the other kind), return [] (aggregate
 *      layers + this kind are suppressed under isolation).
 *   2. AGGREGATE — a visible `<kind>-layer` entry seeds the result with the full
 *      subscription set (today's always-on behavior, now gated).
 *   3. INDIVIDUAL UNION — union in each visible individual `<kind>` entry resolved
 *      from the subscription by key, de-duped by key (D-04: the buildSource
 *      freshest-per-{pubkey,d} de-dup collapses any residual overlap).
 *
 * `resolveKey(entity)` maps an entity to the stack `entityKey` it is pinned under
 * (naddr or dTag fallback). Expiry is NOT applied here — `buildSightingSource`/
 * `buildBeaconSource` keep their internal `dropExpired`, so this only chooses WHICH
 * entities are candidates (T-13-03-DROPEXPIRED).
 *
 * `individualLookupSet` (optional) is the set used to resolve individual/isolated
 * entries. It defaults to `subscriptionSet`. Beacons pass a SUPERSET here (discovery
 * ∪ routed/viewed/own) so a link-only or deep-linked beacon — which is absent from
 * the `#t:['live']` discovery `subscriptionSet` — still resolves when pinned/isolated
 * on the stack, WITHOUT leaking into the aggregate layer (T-13-03-GPSREGRESS: the
 * aggregate branch only ever seeds from `subscriptionSet`, i.e. discovery).
 */
export function deriveVisibleEntitiesFromStack<T>(
	subscriptionSet: T[],
	entries: Record<string, MapStackEntry>,
	order: string[],
	individualType: MapStackEntryType,
	layerType: MapStackEntryType,
	resolveKey: (entity: T) => string | undefined,
	individualLookupSet: T[] = subscriptionSet,
): T[] {
	const indByKey = new Map<string, T>()
	for (const entity of individualLookupSet) {
		const key = resolveKey(entity)
		if (key !== undefined && !indByKey.has(key)) indByKey.set(key, entity)
	}

	for (const entryId of order) {
		const entry = entries[entryId]
		if (!entry?.isolated) continue
		if (entry.entityType === individualType) {
			const match = indByKey.get(entry.entityKey)
			return match ? [match] : []
		}
		return []
	}

	const byKey = new Map<string, T>()
	for (const entryId of order) {
		const entry = entries[entryId]
		if (!entry || entry.visible === false) continue
		if (entry.entityType === layerType) {
			for (const entity of subscriptionSet) {
				const key = resolveKey(entity)
				if (key !== undefined && !byKey.has(key)) byKey.set(key, entity)
			}
		} else if (entry.entityType === individualType) {
			const match = indByKey.get(entry.entityKey)
			if (match && !byKey.has(entry.entityKey)) byKey.set(entry.entityKey, match)
		}
	}
	return Array.from(byKey.values())
}

/**
 * Plan 13-06 (UAT test 5b): pure sweep decision for an individual sighting/beacon
 * stack entry, extracted from the expiry-sweep effect so it is unit-testable.
 */
export function shouldSweepStackEntry(status: { resolved: boolean; expired: boolean }): boolean {
	return !status.resolved || status.expired
}

export interface DeriveVisibleGeoEventsInput {
	mapGeoEvents: GeoDataset[]
	geoEvents: GeoDataset[]
	mapContextEvents: MapContext[]
	mapStackEntries: Record<string, MapStackEntry>
	mapStackOrder: readonly string[]
	draftGeometryVisible: boolean
	activeDatasetKey: string | null
	getDatasetKey: (event: GeoDataset) => string
}

/**
 * Derive visible GeoDatasets strictly from Map Stack membership and order.
 * Supports stack isolation, Atlas context expansion with per-entry exclusions,
 * and replacement of the active draft's published source when draft geometry is visible.
 */
export function deriveVisibleGeoEvents({
	mapGeoEvents,
	geoEvents,
	mapContextEvents,
	mapStackEntries,
	mapStackOrder,
	draftGeometryVisible,
	activeDatasetKey,
	getDatasetKey,
}: DeriveVisibleGeoEventsInput): GeoDataset[] {
	const sourceIsReplacedByDraft = (event: GeoDataset) =>
		draftGeometryVisible && activeDatasetKey !== null && getDatasetKey(event) === activeDatasetKey
	const contextByKey = new Map<string, MapContext>()
	for (const ctx of mapContextEvents) {
		const key = ctx.contextCoordinate ?? ctx.id ?? ctx.contextId ?? ctx.dTag
		if (key) contextByKey.set(key, ctx)
	}

	const curatedKeysFor = (entry: MapStackEntry): Set<string> => {
		const out = new Set<string>()
		const ctx = contextByKey.get(entry.entityKey)
		if (!ctx) return out
		const scope = resolveContextMapScope(
			ctx,
			geoEvents,
			mapContextEvents,
			getDefaultContextMapScopeMode(ctx),
		)
		const exclusionSet = new Set(entry.exclusions ?? [])
		for (const { dataset } of scope.datasets) {
			const key = getDatasetKey(dataset)
			if (!exclusionSet.has(key)) out.add(key)
		}
		return out
	}

	const isolatedEntry = (() => {
		for (const entryId of mapStackOrder) {
			const entry = mapStackEntries[entryId]
			if (entry?.isolated) return entry
		}
		return null
	})()
	if (isolatedEntry) {
		const isolatedKeys =
			isolatedEntry.entityType === 'dataset'
				? new Set([isolatedEntry.entityKey])
				: curatedKeysFor(isolatedEntry)
		if (isolatedKeys.size === 0) return []
		return mapGeoEvents.filter(
			(event) => isolatedKeys.has(getDatasetKey(event)) && !sourceIsReplacedByDraft(event),
		)
	}

	const rankByKey = new Map<string, number>()
	let nextRank = 0
	for (const entryId of mapStackOrder) {
		const entry = mapStackEntries[entryId]
		if (!entry || entry.visible === false) continue
		if (entry.entityType === 'dataset') {
			if (!rankByKey.has(entry.entityKey)) rankByKey.set(entry.entityKey, nextRank++)
		} else if (entry.entityType === 'context') {
			for (const key of curatedKeysFor(entry)) {
				if (!rankByKey.has(key)) rankByKey.set(key, nextRank++)
			}
		}
	}
	if (rankByKey.size === 0) return []
	return mapGeoEvents
		.filter((event) => rankByKey.has(getDatasetKey(event)) && !sourceIsReplacedByDraft(event))
		.sort((a, b) => (rankByKey.get(getDatasetKey(a)) ?? 0) - (rankByKey.get(getDatasetKey(b)) ?? 0))
}

export function computeMapStackStats(
	mapStackEntries: Record<string, MapStackEntry>,
	mapStackOrder: readonly string[],
): { total: number; visible: number } {
	const entries = mapStackOrder
		.map((entryId) => mapStackEntries[entryId])
		.filter((entry): entry is MapStackEntry => Boolean(entry))
	return {
		total: entries.length,
		visible: entries.filter((entry) => entry.visible).length,
	}
}

export function deriveShelfReorder(
	mapStackOrder: readonly string[],
	validEntryIds: { has: (id: string) => boolean },
	draggedId: string,
	targetId: string,
	placement: ShelfReorderPlacement,
): string[] | null {
	if (!validEntryIds.has(draggedId) || !validEntryIds.has(targetId)) return null
	const nextOrder = mapStackOrder.filter((id) => id !== draggedId)
	const targetIndex = nextOrder.indexOf(targetId)
	if (targetIndex < 0) return null
	nextOrder.splice(targetIndex + (placement === 'after' ? 1 : 0), 0, draggedId)
	return nextOrder
}

export interface BuildStackShelfItemsInput {
	orderedShelfEntries: readonly MapStackEntry[]
	isolatedShelfEntry: MapStackEntry | null
	mapGeoEvents: readonly GeoDataset[]
	mapContextEvents: readonly MapContext[]
	collectionMetaName?: string
	geoEditDrafts: Record<string, GeoCollectionEditDraft>
	activeWorkspaceId: string | null
	getDatasetKey: (event: GeoDataset) => string
	getDatasetName: (event: GeoDataset) => string
}

export function buildStackShelfItems({
	orderedShelfEntries,
	isolatedShelfEntry,
	mapGeoEvents,
	mapContextEvents,
	collectionMetaName,
	geoEditDrafts,
	activeWorkspaceId,
	getDatasetKey,
	getDatasetName,
}: BuildStackShelfItemsInput): readonly ShelfStripItem[] {
	const resolveTitle = (entry: MapStackEntry): string => {
		if (entry.entityType === 'dataset') {
			const dataset = mapGeoEvents.find((event) => getDatasetKey(event) === entry.entityKey)
			if (dataset) {
				const datasetName = getDatasetName(dataset)
				return entry.featureIds?.length
					? `${entry.title || `${entry.featureIds.length} selected features`} · ${datasetName}`
					: datasetName
			}
		}
		if (entry.entityType === 'context') {
			const context = mapContextEvents.find(
				(candidate) =>
					getContextCoordinate(candidate) === entry.entityKey ||
					candidate.id === entry.entityKey ||
					candidate.contextId === entry.entityKey ||
					candidate.dTag === entry.entityKey,
			)
			if (context) {
				return context.context.name || context.contextId || context.dTag || entry.title
			}
		}
		if (entry.entityType === 'draft') {
			return collectionMetaName?.trim() || entry.title || 'Working map'
		}
		if (entry.entityType === 'ai-result' && entry.draftId) {
			const draft = geoEditDrafts[entry.draftId]
			return draft ? aiMapPreviewTitle(draft) : entry.title
		}
		return entry.title?.trim() || entry.entityKey
	}

	return Object.freeze(
		orderedShelfEntries
			.filter(
				(entry) => entry.entityType !== 'sighting-layer' && entry.entityType !== 'beacon-layer',
			)
			.map((entry) => {
				const isDraft = entry.entityType === 'draft' || entry.entityType === 'ai-result'
				const previewChannel =
					entry.entityType === 'ai-result' && entry.draftId
						? geoEditDrafts[entry.draftId]?.publishChannel.kind
						: null
				const isPrivate =
					entry.source === 'private-group' ||
					entry.source === 'field-session' ||
					previewChannel === 'private-group' ||
					previewChannel === 'field-session'
				return Object.freeze({
					id: entry.id,
					mapSourceId:
						entry.entityType === 'dataset'
							? `${GEO_EVENT_KIND}:${entry.entityKey}`
							: entry.entityType === 'draft' && activeWorkspaceId
								? mapPresentationSourceKey({ kind: 'local-map', workspaceId: activeWorkspaceId })
								: entry.entityType === 'ai-result'
									? mapPresentationSourceKey({ kind: 'local-map', workspaceId: entry.entityKey })
									: undefined,
					title: resolveTitle(entry),
					visible: isolatedShelfEntry ? isolatedShelfEntry.id === entry.id : entry.visible,
					active: entry.isolated,
					editing: isDraft,
					locked: isPrivate,
					...(isPrivate
						? {
								lockLabel:
									entry.source === 'private-group' || previewChannel === 'private-group'
										? 'Private Circle map'
										: 'Nearby session map',
							}
						: {}),
				}) satisfies ShelfStripItem
			}),
	)
}

export interface BuildPresentationShelfItemsInput {
	kind: 'story' | 'atlas'
	carrierId: string | null
	layers: readonly MapPresentationLayerV1[]
	authorizedLayerIds: ReadonlySet<string>
	sourceEvents: readonly GeoDataset[]
	getDatasetName: (event: GeoDataset) => string
	resolveLocalLabel: (workspaceId: string) => string
	visibilityOverrides?: Readonly<Record<string, boolean>>
	activeLayerIds?: ReadonlySet<string>
}

export function buildPresentationShelfItems({
	kind,
	carrierId,
	layers,
	authorizedLayerIds,
	sourceEvents,
	getDatasetName,
	resolveLocalLabel,
	visibilityOverrides,
	activeLayerIds,
}: BuildPresentationShelfItemsInput): readonly ShelfStripItem[] {
	if (!carrierId) return Object.freeze([])
	const eventBySource = new Map(
		sourceEvents.flatMap((event) => {
			const source = getPresentationDatasetSource(event)
			return source ? [[source, event] as const] : []
		}),
	)
	return Object.freeze(
		layers
			.filter((layer) => authorizedLayerIds.has(layer.id))
			.map((layer) => {
				const sourceEvent =
					typeof layer.source === 'string' ? eventBySource.get(layer.source) : undefined
				const sourceName = sourceEvent
					? getDatasetName(sourceEvent)
					: typeof layer.source === 'string'
						? (layer.source.split(':').at(-1) ?? 'Referenced map')
						: resolveLocalLabel(layer.source.workspaceId)
				const title = layer.featureIds?.length
					? `${sourceName} · ${layer.featureIds.length} selected`
					: sourceName
				return Object.freeze({
					id: `presentation:${kind}:${carrierId}:${layer.id}`,
					mapSourceId: mapPresentationSourceKey(layer.source),
					title,
					visible: visibilityOverrides?.[layer.id] ?? layer.visible,
					...(activeLayerIds ? { active: activeLayerIds.has(layer.id) } : {}),
					reorderable: false,
				}) satisfies ShelfStripItem
			}),
	)
}

export function mergeShelfItems(
	presentationShelfItems: readonly ShelfStripItem[],
	stackShelfItems: readonly ShelfStripItem[],
	shelfEntryById: ReadonlyMap<string, MapStackEntry>,
	activeWorkspaceId: string | null,
	presentationClaimedLocalWorkspaces: ReadonlySet<string>,
): readonly ShelfStripItem[] {
	return Object.freeze([
		...presentationShelfItems,
		...stackShelfItems.filter((item) => {
			const entry = shelfEntryById.get(item.id)
			const workspaceId =
				entry?.entityType === 'draft'
					? activeWorkspaceId
					: entry?.entityType === 'ai-result'
						? entry.entityKey
						: null
			return workspaceId === null || !presentationClaimedLocalWorkspaces.has(workspaceId)
		}),
	])
}
