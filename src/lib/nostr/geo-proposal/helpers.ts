/**
 * Pure helpers for kind 37519 (Geo Edit Proposal Event).
 *
 * A proposal stores a full replacement FeatureCollection that some user
 * suggests applying to another user's dataset. The dataset owner can then
 * accept (publish a new dataset version) or close the proposal.
 */

import { getOrComputeCachedValue } from 'applesauce-core/helpers/cache'
import { getTagValue, type KnownEvent, type NostrEvent } from 'applesauce-core/helpers/event'
import type { FeatureCollection } from 'geojson'
import {
	ARTICLE_KIND,
	GEO_EDIT_PROPOSAL_KIND,
	GEO_EVENT_KIND,
	TIME_MAP_KIND,
} from '@/lib/nostr/kinds'
import { computeBboxFor, computeGeohashFor, type GeoBoundingBox } from '@/lib/nostr/geo-event'
import { parseTimeMapContent } from '@/lib/nostr/time-map/helpers'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map/types'
import { normalizeRenderableFeatureCollection } from '@/lib/geo/normalizeGeoJSON'

export type GeoProposalEvent = KnownEvent<typeof GEO_EDIT_PROPOSAL_KIND>

/** Earthly target kinds supported by kind-37519 Edit Proposals. */
export const ALLOWED_PROPOSAL_TARGET_KINDS = Object.freeze([
	GEO_EVENT_KIND,
	ARTICLE_KIND,
	TIME_MAP_KIND,
] as const)

const ALLOWED_PROPOSAL_TARGET_KIND_SET = new Set<number>(ALLOWED_PROPOSAL_TARGET_KINDS)

export function isAllowedProposalTargetKind(kind: number | undefined): boolean {
	return typeof kind === 'number' && ALLOWED_PROPOSAL_TARGET_KIND_SET.has(kind)
}

const DEFAULT_COLLECTION: FeatureCollection = {
	type: 'FeatureCollection',
	features: [],
}

const FeatureCollectionSymbol = Symbol.for('geo-proposal-feature-collection')
const TimeMapContentSymbol = Symbol.for('geo-proposal-time-map-content')
const BoundingBoxSymbol = Symbol.for('geo-proposal-bbox')
const HashtagsSymbol = Symbol.for('geo-proposal-hashtags')

export function isGeoProposal(event: NostrEvent): event is GeoProposalEvent {
	return event.kind === GEO_EDIT_PROPOSAL_KIND && getProposalId(event) !== undefined
}

export function getProposalId(event: NostrEvent): string | undefined {
	return getTagValue(event, 'd')
}

export function getProposalFeatureCollection(event: NostrEvent): FeatureCollection {
	return getOrComputeCachedValue(event, FeatureCollectionSymbol, () => {
		if (!event.content) return DEFAULT_COLLECTION
		try {
			return normalizeRenderableFeatureCollection(JSON.parse(event.content))
		} catch {
			return DEFAULT_COLLECTION
		}
	})
}

/** Address of the target dataset: `37515:<owner-pubkey>:<dataset-d-tag>` */
export function getProposalTargetAddress(event: NostrEvent): string | undefined {
	return getTagValue(event, 'a')
}

/**
 * The raw proposal `content` string, returned unchanged (STORY-06). For a Story
 * proposal this is the proposed Markdown body; for a dataset proposal it is the
 * JSON-stringified FeatureCollection. Reads defensively — never throws — so a
 * malformed proposal renders inertly (T-10-14); absent content yields `''`.
 */
export function getProposalMarkdownContent(event: NostrEvent): string {
	return event.content ?? ''
}

/**
 * Parse a kind-37528 Time Map proposal's JSON `TimeMapContentV1` payload.
 * Returns `undefined` when the content is missing, malformed, or not a valid
 * `TimeMapContentV1` (never throws).
 */
export function getProposalTimeMapContent(event: NostrEvent): TimeMapContentV1 | undefined {
	return getOrComputeCachedValue(event, TimeMapContentSymbol, () => {
		if (!event.content) return undefined
		return parseTimeMapContent(event.content) ?? undefined
	})
}

/**
 * The target KIND parsed from the proposal's `a` coordinate
 * (`<kind>:<pubkey>:<d>`). This is the single disambiguator for a content-type:
 * `37528` ⇒ `TimeMapContentV1` JSON envelope (a Time Map), `37520` ⇒ Markdown
 * (a Story), `37515` ⇒ FeatureCollection (a dataset) — SPEC.md §17. No on-event
 * discriminator tag is needed (STORY-06). Returns `undefined` for a missing or
 * malformed coordinate, so a forged `a` yields no actionable target (T-10-13).
 */
export function getProposalTargetKind(event: NostrEvent): number | undefined {
	const address = getProposalTargetAddress(event)
	if (!address) return undefined
	const parts = address.split(':')
	if (parts.length < 3 || !parts[0]) return undefined
	const kind = Number.parseInt(parts[0], 10)
	return Number.isInteger(kind) ? kind : undefined
}

export function getProposalTargetPubkey(event: NostrEvent): string | undefined {
	const address = getProposalTargetAddress(event)
	return address ? address.split(':')[1] : undefined
}

export function getProposalTargetDatasetId(event: NostrEvent): string | undefined {
	const address = getProposalTargetAddress(event)
	return address ? address.split(':')[2] : undefined
}

/** The dataset owner's pubkey (`p` tag) — used for outbox/inbox routing. */
export function getProposalOwnerPubkey(event: NostrEvent): string | undefined {
	return getTagValue(event, 'p')
}

/** Event ID of the dataset version this proposal is based on. */
export function getProposalBaseVersion(event: NostrEvent): string | undefined {
	return getTagValue(event, 'base-version')
}

export function getProposalDescription(event: NostrEvent): string | undefined {
	return getTagValue(event, 'description')
}

export function getProposalBoundingBox(event: NostrEvent): GeoBoundingBox | undefined {
	return getOrComputeCachedValue(event, BoundingBoxSymbol, () => {
		const raw = getTagValue(event, 'bbox')
		if (!raw) return undefined
		const parts = raw.split(',').map((part) => Number.parseFloat(part.trim()))
		if (parts.length !== 4 || parts.some((value) => Number.isNaN(value))) return undefined
		return parts as GeoBoundingBox
	})
}

export function getProposalGeohash(event: NostrEvent): string | undefined {
	return getTagValue(event, 'g')
}

export function getProposalHashtags(event: NostrEvent): string[] {
	return getOrComputeCachedValue(event, HashtagsSymbol, () =>
		event.tags
			.filter((tag) => tag[0] === 't' && typeof tag[1] === 'string')
			.map((tag) => tag[1] as string),
	)
}

export function getProposalCoordinate(event: NostrEvent): string | undefined {
	const id = getProposalId(event)
	if (!id || !event.pubkey) return undefined
	return `${GEO_EDIT_PROPOSAL_KIND}:${event.pubkey}:${id}`
}

// Re-export shared computations so the factory only needs one import.
export { computeBboxFor, computeGeohashFor }
