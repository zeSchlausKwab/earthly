/**
 * Cast for kind 37528 (Time Map Event) — read-only view.
 *
 * Follows the official applesauce casting contract (`EventCast` + `castEvent`),
 * mirroring `article/cast.ts` and `group/cast.ts`. Tag reads delegate to the
 * shared `tags.ts` seam via `helpers.ts` (SPEC-02).
 */

import { EventCast, type CastRefEventStore } from 'applesauce-core/casts'
import type { NostrEvent } from 'applesauce-core/helpers'
import {
	getTimeMapBoundingBox,
	getTimeMapContent,
	getTimeMapContextReferences,
	getTimeMapCoordinate,
	getTimeMapDefaultLanding,
	getTimeMapGeohash,
	getTimeMapHashtags,
	getTimeMapId,
	getTimeMapImages,
	getTimeMapLabels,
	getTimeMapPrimaryImage,
	getTimeMapReferencedAddresses,
	getTimeMapRegions,
	getTimeMapRoles,
	getTimeMapSlug,
	getTimeMapSteps,
	getTimeMapTaxonomy,
	getTimeMapTopics,
	isTimeMap,
} from './helpers'
import { resolveTimeMapStep, type TimeMapStepQuery } from './temporal'
import type { TimeMapContentV1, TimeMapEvent, TimeMapLanding, TimeMapStepV1 } from './types'

export class TimeMapCast extends EventCast<TimeMapEvent> {
	constructor(event: NostrEvent, store: CastRefEventStore) {
		if (!isTimeMap(event)) throw new Error('Event is not a TimeMap (kind 37528)')
		super(event, store)
	}

	override get kind() {
		return this.event.kind
	}
	get pubkey() {
		return this.event.pubkey
	}
	get tags() {
		return this.event.tags
	}
	get content() {
		return this.event.content
	}
	get created_at() {
		return this.event.created_at
	}
	override get id() {
		return this.event.id
	}

	/** The addressable `d`-tag value. */
	get timeMapId(): string {
		// biome-ignore lint/style/noNonNullAssertion: isTimeMap validates the required d tag in the constructor.
		return getTimeMapId(this.event)!
	}

	/** Alias for `timeMapId` — the addressable d-tag value. */
	get dTag(): string | undefined {
		return getTimeMapId(this.event)
	}

	override get coordinate(): string | null {
		return getTimeMapCoordinate(this.event) ?? null
	}

	get timeMapCoordinate(): string | undefined {
		return getTimeMapCoordinate(this.event)
	}

	get slug(): string | undefined {
		return getTimeMapSlug(this.event)
	}

	get timeMap(): TimeMapContentV1 {
		return getTimeMapContent(this.event)
	}

	get title(): string {
		return this.timeMap.title
	}

	get summary(): string | undefined {
		return this.timeMap.summary
	}

	get image(): string | undefined {
		return this.timeMap.image
	}

	get defaultLanding(): TimeMapLanding {
		return getTimeMapDefaultLanding(this.event)
	}

	get initialView() {
		return this.timeMap.initialView
	}

	get baseLayers() {
		return this.timeMap.baseLayers ?? []
	}

	/** Chronologically sorted steps (by `at`, tie-breaking by original index). */
	get steps(): readonly TimeMapStepV1[] {
		return getTimeMapSteps(this.event)
	}

	resolveStep(query: TimeMapStepQuery = {}): TimeMapStepV1 | undefined {
		return resolveTimeMapStep(this.steps, query, this.defaultLanding)
	}

	get boundingBox() {
		return getTimeMapBoundingBox(this.event)
	}

	get geohash() {
		return getTimeMapGeohash(this.event)
	}

	get hashtags() {
		return getTimeMapHashtags(this.event)
	}

	get labels() {
		return getTimeMapLabels(this.event)
	}

	get topics() {
		return getTimeMapTopics(this.event)
	}

	get regions() {
		return getTimeMapRegions(this.event)
	}

	get roles() {
		return getTimeMapRoles(this.event)
	}

	get taxonomy() {
		return getTimeMapTaxonomy(this.event)
	}

	get contextReferences() {
		return getTimeMapContextReferences(this.event)
	}

	get referencedAddresses() {
		return getTimeMapReferencedAddresses(this.event)
	}

	get images() {
		return getTimeMapImages(this.event)
	}

	get primaryImage() {
		return getTimeMapPrimaryImage(this.event)
	}

	rawEvent() {
		return this.event
	}
}

/** Alias for `TimeMapCast`, mirroring `Article` and `Group`. */
export { TimeMapCast as TimeMap }
