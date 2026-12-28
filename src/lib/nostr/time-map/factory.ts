/**
 * Factory + delete helper for kind 37528 (Time Map Event).
 *
 * `create()` injects `modelVersion: 'earthly/2'` and `version: 1`, generates a
 * `d` tag if absent, and automatically mirrors all `baseLayers`, `step.layers`,
 * and inline `nostr:naddr` mentions in step Markdown into `a` tags.
 * `modify()` reuses `toEventTemplate(event)` and never regenerates `d` (preserving
 * lineage across updates) while bumping `created_at` so rapid edits replace cleanly.
 *
 * All tag writes delegate to the shared `tags.ts` transformers (SPEC-02).
 */

import type { MediaAttachment } from 'applesauce-common/helpers/file-metadata'
import { blankEventTemplate, DeleteFactory, toEventTemplate } from 'applesauce-core/factories'
import type { EventSigner } from 'applesauce-core/factories/types'
import type { KnownEvent, NostrEvent } from 'applesauce-core/helpers/event'
import { assertPublishedMapPresentationSources } from '@/lib/map-presentation/codec'
import { generateShortDTag } from '@/lib/nostr/dTag'
import { EntityFactory, type SignerLike } from '@/lib/nostr/entityFactory'
import type { GeoBoundingBox } from '@/lib/nostr/geo-event'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import { assertPublishedStoryReferences } from '@/lib/nostr/story/localReferences'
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
import { slugifyShortlinkTitle } from '@/lib/shortlinks'
import { publish } from '..'
import {
	collectTimeMapReferencedAddresses,
	DEFAULT_TIME_MAP_CONTENT,
	getTimeMapId,
	isTimeMap,
} from './helpers'
import { sortTimeMapSteps } from './temporal'
import {
	TIME_MAP_CONTENT_VERSION,
	type TimeMapContentInput,
	type TimeMapContentV1,
	type TimeMapEvent,
} from './types'

function buildTimeMapContent(base: TimeMapContentV1, patch: TimeMapContentInput): TimeMapContentV1 {
	const merged: TimeMapContentV1 = {
		...base,
		...patch,
		modelVersion: MODEL_VERSION,
		version: TIME_MAP_CONTENT_VERSION,
		title: patch.title ?? base.title ?? '',
		steps: sortTimeMapSteps(patch.steps ?? base.steps ?? []),
	}
	return merged
}

function assertPublishedTimeMapContent(contentRaw: string, tags: readonly string[][]): void {
	let parsed: Record<string, unknown> | null = null
	try {
		const raw = JSON.parse(contentRaw)
		if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
			parsed = raw as Record<string, unknown>
		}
	} catch {
		return
	}
	if (parsed) {
		if (Array.isArray(parsed.baseLayers)) {
			assertPublishedMapPresentationSources({ layers: parsed.baseLayers })
		}
		if (Array.isArray(parsed.steps)) {
			for (const step of parsed.steps) {
				if (!step || typeof step !== 'object' || Array.isArray(step)) continue
				const record = step as Record<string, unknown>
				if (Array.isArray(record.layers)) {
					assertPublishedMapPresentationSources({ layers: record.layers })
				}
				if (typeof record.content === 'string') {
					assertPublishedStoryReferences(record.content)
				}
			}
		}
	}
	if (
		tags.some(
			(tag) =>
				(tag[0] === 'a' || tag[0] === 'c') && /^earthly-(?:draft|story-draft):/u.test(tag[1] ?? ''),
		)
	) {
		throw new Error(
			'This Time Map still references local drafts. Publish and resolve those references explicitly before publishing.',
		)
	}
}

export class TimeMapFactory extends EntityFactory<typeof TIME_MAP_KIND> {
	/** Start a new Time Map from a content payload. */
	static create(content: TimeMapContentInput = {}): TimeMapFactory {
		return new TimeMapFactory((resolve) => {
			const tpl = blankEventTemplate(TIME_MAP_KIND)
			const nextContent = buildTimeMapContent(DEFAULT_TIME_MAP_CONTENT, content)
			tpl.content = JSON.stringify(nextContent)
			if (!tpl.tags.some((t) => t[0] === 'd')) {
				tpl.tags = [...tpl.tags, ['d', generateShortDTag()]]
			}
			tpl.tags = setReferencedAddresses(tpl.tags, collectTimeMapReferencedAddresses(nextContent))
			resolve(tpl)
		})
	}

	/** Continue editing an existing Time Map (preserves its `d` tag lineage). */
	static modify(event: TimeMapEvent): TimeMapFactory {
		if (!isTimeMap(event)) {
			throw new Error('TimeMapFactory.modify: event is not a kind 37528 Time Map')
		}
		return new TimeMapFactory((resolve) => {
			const tpl = toEventTemplate(event)
			// Rapid edits must be strictly newer so relays replace immediately.
			tpl.created_at = Math.max(tpl.created_at, event.created_at + 1)
			resolve(tpl)
		})
	}

	/**
	 * Merge changes into the Time Map content payload, re-asserting `modelVersion`
	 * and `version`, sorting steps chronologically, and re-mirroring all `a` tags
	 * from `baseLayers`, `step.layers`, and inline step Markdown `nostr:naddr` mentions.
	 */
	timeMap(content: TimeMapContentInput): this {
		return this.chain((tpl) => {
			let current: TimeMapContentV1
			try {
				const parsed = JSON.parse(tpl.content) as Partial<TimeMapContentV1>
				current = {
					...DEFAULT_TIME_MAP_CONTENT,
					...parsed,
					modelVersion: MODEL_VERSION,
					version: TIME_MAP_CONTENT_VERSION,
					title: parsed.title ?? '',
					steps: Array.isArray(parsed.steps) ? parsed.steps : [],
				}
			} catch {
				current = { ...DEFAULT_TIME_MAP_CONTENT, steps: [] }
			}
			const nextContent = buildTimeMapContent(current, content)
			return {
				...tpl,
				content: JSON.stringify(nextContent),
				tags: setReferencedAddresses(tpl.tags, collectTimeMapReferencedAddresses(nextContent)),
			}
		})
	}

	/** Explicitly set the `d` tag identifier (for deterministic lineage slugs on `create()`). */
	dTag(value: string): this {
		const trimmed = value.trim()
		if (!trimmed) throw new Error('TimeMapFactory.dTag: identifier must be non-empty')
		return this.modifyPublicTags((tags: string[][]) => [
			...tags.filter((t) => t[0] !== 'd'),
			['d', trimmed],
		])
	}

	/** Set or clear the optional pretty shortlink `slug` tag. */
	slug(value: string | undefined): this {
		return this.modifyPublicTags((tags: string[][]) => {
			const filtered = tags.filter((t) => t[0] !== 'slug')
			if (!value) return filtered
			const normalized = slugifyShortlinkTitle(value, 64)
			return normalized ? [...filtered, ['slug', normalized]] : filtered
		})
	}

	bbox(box: GeoBoundingBox | undefined): this {
		return this.modifyPublicTags((tags: string[][]) => setBbox(tags, box))
	}

	geohash(centroid: [number, number] | undefined, precision?: number): this {
		return this.modifyPublicTags((tags: string[][]) => setGeohash(tags, centroid, precision))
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

	/** Attach to one or more Atlases (`c` tags). */
	contextRefs(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setContextRefs(tags, values))
	}

	/** Alias for `contextRefs`, mirroring `ArticleFactory` / `GroupFactory`. */
	contextReferences(values: string[]): this {
		return this.contextRefs(values)
	}

	referencedAddresses(values: string[]): this {
		return this.modifyPublicTags((tags: string[][]) => setReferencedAddresses(tags, values))
	}

	/** Replace NIP-92 `imeta` cover image attachments (first = primary). */
	images(attachments: MediaAttachment[]): this {
		return this.modifyPublicTags((tags: string[][]) => setImages(tags, attachments))
	}

	override sign(signer?: SignerLike): Promise<KnownEvent<typeof TIME_MAP_KIND>> {
		const guarded = this.chain((template) => {
			assertPublishedTimeMapContent(template.content, template.tags)
			return template
		})
		return super.sign.call(guarded, signer)
	}
}

/** Publish a NIP-09 deletion event for a Time Map the active account owns. */
export async function deleteTimeMap(
	timeMap: TimeMapEvent,
	signer: EventSigner,
	reason?: string,
): Promise<void> {
	if (!getTimeMapId(timeMap)) {
		throw new Error('Time Map is missing a d tag and cannot be deleted.')
	}
	const event = await DeleteFactory.fromEvents([timeMap], reason).sign(signer)
	await publish(event as NostrEvent, { routing: 'outbox' })
}
