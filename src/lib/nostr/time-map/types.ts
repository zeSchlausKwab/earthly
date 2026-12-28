/**
 * Wire & domain types for kind 37528 (Time Map Event).
 */

import type { KnownEvent } from 'applesauce-core/helpers/event'
import type {
	MapPresentationCameraV1,
	MapPresentationLayerV1,
	StoryViewLayerPatchV1,
} from '@/lib/map-presentation/types'
import type { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import type { MODEL_VERSION } from '@/lib/nostr/modelVersion'

export const TIME_MAP_CONTENT_VERSION = 1 as const

export type TimeMapEvent = KnownEvent<typeof TIME_MAP_KIND>

export type TimeMapLanding = 'latest' | 'first'

export interface TimeMapStepV1 {
	/** Stable local identifier (URL-safe slug/id) used by `?step=<id>` and `37517` `["step", id]` anchors. */
	readonly id: string
	/** ISO-8601 extended / EDTF-subset start timestamp: `[-]YYYY[-MM[-DD[THH:MM[:SS]Z]]]` */
	readonly at: string
	/** Optional end timestamp in the same grammar for multi-day/multi-year phases. */
	readonly end?: string
	/** Optional editorial label (e.g. "Day 14 · Guantánamo Standoff" or "Bohemian Phase"). */
	readonly label?: string
	/** Step-specific 37515 snapshot layer(s), rendered above `baseLayers`. */
	readonly layers: readonly MapPresentationLayerV1[]
	/** Optional sparse overrides for `baseLayers` ids on this step (visibility/opacity/style). */
	readonly baseLayerOverrides?: Readonly<Record<string, StoryViewLayerPatchV1>>
	/** Optional camera override for this step. */
	readonly camera?: MapPresentationCameraV1
	/** Pure Story-compatible Markdown briefing (inline `nostr:`/`geo:`/OSM refs, images, auto-detected video embeds). */
	readonly content: string
}

export interface TimeMapContentV1 {
	readonly modelVersion: typeof MODEL_VERSION
	readonly version: typeof TIME_MAP_CONTENT_VERSION
	readonly title: string
	readonly summary?: string
	readonly image?: string
	/** Default landing step when no `?at` / `?step` query is given (default: `'latest'`). */
	readonly defaultLanding?: TimeMapLanding
	/** Optional opening camera fallback when a step omits its own camera. */
	readonly initialView?: MapPresentationCameraV1
	/** Optional persistent base 37515 layers shown across steps (bottom-to-top). */
	readonly baseLayers?: readonly MapPresentationLayerV1[]
	/** Chronologically ordered steps (clients sort deterministically by `at`, tie-breaking by index). */
	readonly steps: readonly TimeMapStepV1[]
}

/** Input shape accepted by `TimeMapFactory.create()` / `.timeMap()`. */
export type TimeMapContentInput = Partial<Omit<TimeMapContentV1, 'modelVersion' | 'version'>>
