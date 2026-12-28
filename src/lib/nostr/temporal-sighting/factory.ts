/**
 * Factory for kind 37522 (Temporal Sighting Event).
 *
 * `create()` injects the SPEC-03 `modelVersion` into content and generates a `d`
 * only if absent; `modify()` preserves `d` (no lineage fork, T-08-LINEAGE). Tag
 * setters delegate to the shared `tags.ts` transformers (SPEC-02). A NIP-40
 * `expiration` setter is provided since sightings are expiry-bearing.
 */

import type { MediaAttachment } from 'applesauce-common/helpers/file-metadata'
import { blankEventTemplate, toEventTemplate } from 'applesauce-core/factories'
import { generateShortDTag } from '@/lib/nostr/dTag'
import { EntityFactory } from '@/lib/nostr/entityFactory'
import type { GeoBoundingBox } from '@/lib/nostr/geo-event'
import { TEMPORAL_SIGHTING_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	setBbox,
	setContextRefs,
	setGeohash,
	setHashtags,
	setImages,
	setLabels,
	setReferencedAddresses,
	setRegions,
	setRoles,
	setTopics,
} from '@/lib/nostr/tags'
import {
	DEFAULT_TEMPORAL_SIGHTING_CONTENT,
	isTemporalSighting,
	type TemporalSightingContent,
	type TemporalSightingEvent,
} from './helpers'

export class TemporalSightingFactory extends EntityFactory<typeof TEMPORAL_SIGHTING_KIND> {
	/** Start a new TemporalSighting from a content object. */
	static create(content: Partial<TemporalSightingContent> = {}): TemporalSightingFactory {
		return new TemporalSightingFactory((resolve) => {
			const tpl = blankEventTemplate(TEMPORAL_SIGHTING_KIND)
			const { modelVersion: _ignored, ...rest } = content
			tpl.content = JSON.stringify({
				...DEFAULT_TEMPORAL_SIGHTING_CONTENT,
				...rest,
				modelVersion: MODEL_VERSION,
			})
			if (!tpl.tags.some((t) => t[0] === 'd')) {
				tpl.tags = [...tpl.tags, ['d', generateShortDTag()]]
			}
			resolve(tpl)
		})
	}

	/** Continue editing an existing sighting (preserves d-tag). */
	static modify(event: TemporalSightingEvent): TemporalSightingFactory {
		if (!isTemporalSighting(event)) {
			throw new Error('TemporalSightingFactory.modify: event is not a kind 37522 sighting')
		}
		return new TemporalSightingFactory((resolve) => resolve(toEventTemplate(event)))
	}

	/** Replace the content payload (re-asserts modelVersion). */
	sighting(content: Partial<TemporalSightingContent>): this {
		return this.chain((tpl) => {
			let parsed: Partial<TemporalSightingContent>
			try {
				parsed = JSON.parse(tpl.content) as Partial<TemporalSightingContent>
			} catch {
				parsed = {}
			}
			return {
				...tpl,
				content: JSON.stringify({
					...DEFAULT_TEMPORAL_SIGHTING_CONTENT,
					...parsed,
					...content,
					modelVersion: MODEL_VERSION,
				}),
			}
		})
	}

	/** Set the NIP-40 `expiration` timestamp (epoch seconds). Undefined removes it. */
	override expiration(timestamp: number | undefined): this {
		return this.modifyPublicTags((tags: string[][]) => {
			const filtered = tags.filter((t) => t[0] !== 'expiration')
			return timestamp !== undefined ? [...filtered, ['expiration', String(timestamp)]] : filtered
		})
	}

	bbox(box: GeoBoundingBox | undefined): this {
		return this.modifyPublicTags((tags: string[][]) => setBbox(tags, box))
	}

	geohash(centroid: [number, number] | undefined): this {
		return this.modifyPublicTags((tags: string[][]) => setGeohash(tags, centroid))
	}

	hashtags(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setHashtags(tags, values))
	}

	labels(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setLabels(tags, values))
	}

	topics(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setTopics(tags, values))
	}

	regions(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setRegions(tags, values))
	}

	roles(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setRoles(tags, values))
	}

	contextReferences(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setContextRefs(tags, values))
	}

	referencedAddresses(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setReferencedAddresses(tags, values))
	}

	/**
	 * Replace the NIP-92 imeta attachments (SPEC §6.1). Order is meaningful:
	 * the first attachment is the primary image shown in the map pin bubble.
	 */
	images(attachments: MediaAttachment[]): this {
		return this.modifyPublicTags((tags: string[][]) => setImages(tags, attachments))
	}
}
