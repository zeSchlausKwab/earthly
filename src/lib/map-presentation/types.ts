/** Embedded presentation schema for Story and Atlas content. */

import type {
	BuiltinLineStampId,
	FillPattern,
	LabelPlacement,
	LineSymbolSide,
	MarkerShape,
} from '@/features/geo-editor/types/styleProperties'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'

export const MAP_PRESENTATION_VERSION = 1 as const
export const MAP_PRESENTATION_SOURCE_KIND = GEO_EVENT_KIND
export const MAP_PRESENTATION_TIME_MAP_SOURCE_KIND = TIME_MAP_KIND
export const MAP_PRESENTATION_SOURCE_KINDS = Object.freeze([GEO_EVENT_KIND, TIME_MAP_KIND] as const)

export type MapPresentationSourceKind = (typeof MAP_PRESENTATION_SOURCE_KINDS)[number]

/** A validated parameterized-replaceable Map (kind 37515) address. */
export type MapPresentationMapSource = `37515:${string}:${string}`

/** A validated parameterized-replaceable Time Map (kind 37528) address. */
export type MapPresentationTimeMapSource = `37528:${string}:${string}`

/** A validated parameterized-replaceable Map (37515) or Time Map (37528) address. */
export type MapPresentationSource = MapPresentationMapSource | MapPresentationTimeMapSource

/** Local authoring only; never serialized into a signed Story or Atlas. */
export interface LocalMapPresentationSource {
	readonly kind: 'local-map'
	/** Stable workspace identity, resolved against the active account's draft store. */
	readonly workspaceId: string
}

export type MapPresentationLayerSource = MapPresentationSource | LocalMapPresentationSource

export interface MapPresentationCameraV1 {
	readonly center: readonly [longitude: number, latitude: number]
	readonly zoom: number
	readonly bearing?: number
	readonly pitch?: number
}

/** Short public name used by the serialized schema documentation. */
export type MapCameraV1 = MapPresentationCameraV1

export type MapPresentationLineDashV1 = 'solid' | 'dashed' | 'dotted'
export type MapPresentationFillPatternV1 = FillPattern
export type MapPresentationLabelPlacementV1 = LabelPlacement
export type MapPresentationMarkerShapeV1 = MarkerShape

export interface MapPresentationLineSymbolV1 {
	readonly icon: BuiltinLineStampId | string
	readonly spacingPx?: number
	readonly side?: LineSymbolSide
	readonly alternateIcon?: BuiltinLineStampId | string
	readonly size?: number
}

/**
 * Presentation-only properties. Content fields such as name, description, and
 * label deliberately do not belong here: applying a presentation must never
 * rewrite a referenced feature.
 */
export interface MapPresentationStyleOverrideV1 {
	readonly color?: string
	readonly fillColor?: string
	readonly strokeColor?: string
	readonly fillOpacity?: number
	readonly strokeOpacity?: number
	readonly strokeWidth?: number
	readonly radius?: number
	readonly lineDash?: MapPresentationLineDashV1
	readonly arrowStart?: boolean
	readonly arrowEnd?: boolean
	readonly displayIcon?: string
	readonly fillPattern?: MapPresentationFillPatternV1
	readonly labelPlacement?: MapPresentationLabelPlacementV1
	readonly labelSpacingPx?: number
	readonly lineSymbol?: MapPresentationLineSymbolV1
	readonly markerShape?: MapPresentationMarkerShapeV1
	readonly iconRotation?: number
}

export type PresentationStyleOverrideV1 = MapPresentationStyleOverrideV1

/** One render instance. Layers are ordered bottom-to-top by their array order. */
export interface MapPresentationLayerV1 {
	readonly id: string
	readonly source: MapPresentationLayerSource
	/** Absent means the complete source Map; an empty array means no features. */
	readonly featureIds?: readonly string[]
	/** Optional Time Map temporal target (`at` key, `'latest'`, or `'first'`) for kind-37528 sources. */
	readonly at?: string
	/** Optional Time Map step id target for kind-37528 sources. */
	readonly step?: string
	readonly visible: boolean
	readonly opacityMultiplier: number
	readonly style?: MapPresentationStyleOverrideV1
}

export type PresentationLayerId = string
export type PresentationLayerV1 = MapPresentationLayerV1

export interface MapPresentationV1 {
	readonly version: typeof MAP_PRESENTATION_VERSION
	readonly initialView?: MapPresentationCameraV1
	readonly layers: readonly MapPresentationLayerV1[]
}

export type StoryViewDisplayV1 = 'cue' | 'figure' | 'both'

export interface StoryViewLayerPatchV1 {
	readonly visible?: boolean
	readonly opacityMultiplier?: number
	readonly style?: MapPresentationStyleOverrideV1
	/** Optional Time Map temporal target (`at` key, `'latest'`, or `'first'`) patch. */
	readonly at?: string
	/** Optional Time Map step id patch. */
	readonly step?: string
}

/**
 * A parsed inline Story view block. Layer patches can only address the stable
 * local layer ids from the containing Story presentation.
 */
export interface StoryViewBlockV1 {
	readonly version: typeof MAP_PRESENTATION_VERSION
	readonly type: 'view'
	readonly id: string
	readonly title: string
	readonly caption?: string
	readonly display: StoryViewDisplayV1
	readonly camera?: MapPresentationCameraV1
	readonly layers?: Readonly<Record<string, StoryViewLayerPatchV1>>
}

export type MapPresentationIssueCode =
	| 'invalid-type'
	| 'missing-version'
	| 'unsupported-version'
	| 'invalid-camera'
	| 'invalid-layers'
	| 'layer-limit'
	| 'invalid-layer-id'
	| 'duplicate-layer-id'
	| 'invalid-source'
	| 'invalid-feature-selector'
	| 'duplicate-feature-id'
	| 'invalid-visible'
	| 'invalid-opacity'
	| 'invalid-style'
	| 'unknown-style-key'
	| 'invalid-temporal-target'
	| 'invalid-step-id'
	| 'invalid-view'
	| 'unknown-layer-id'

export interface MapPresentationIssue {
	readonly code: MapPresentationIssueCode
	/** JSONPath-like location in the untrusted value. */
	readonly path: string
	readonly message: string
}

export type MapPresentationParseResult =
	| {
			readonly status: 'valid'
			readonly value: MapPresentationV1
			readonly issues: readonly MapPresentationIssue[]
	  }
	| {
			readonly status: 'absent'
			readonly issues: readonly []
	  }
	| {
			readonly status: 'unsupported'
			readonly version: unknown
			/** Kept verbatim so unrelated edits can round-trip future schemas. */
			readonly raw: unknown
			readonly issues: readonly MapPresentationIssue[]
	  }
	| {
			readonly status: 'invalid'
			readonly raw: unknown
			readonly issues: readonly MapPresentationIssue[]
	  }

export type StoryViewBlockParseResult =
	| {
			readonly status: 'valid'
			readonly value: StoryViewBlockV1
			readonly issues: readonly MapPresentationIssue[]
	  }
	| {
			readonly status: 'unsupported'
			readonly version: unknown
			readonly raw: unknown
			readonly issues: readonly MapPresentationIssue[]
	  }
	| {
			readonly status: 'invalid'
			readonly raw: unknown
			readonly issues: readonly MapPresentationIssue[]
	  }

export interface EffectiveStoryViewStateV1 {
	readonly camera?: MapPresentationCameraV1
	readonly layers: readonly MapPresentationLayerV1[]
}

export interface StoryViewSnapshotV1 {
	readonly view: StoryViewBlockV1
	readonly state: EffectiveStoryViewStateV1
}

export interface StoryViewReductionResultV1 {
	readonly initialState: EffectiveStoryViewStateV1
	readonly snapshots: readonly StoryViewSnapshotV1[]
	readonly issues: readonly MapPresentationIssue[]
}
