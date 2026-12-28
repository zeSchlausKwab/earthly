/**
 * Pure Time Map (`kind 37528`) presentation composition & Story expansion helpers.
 *
 * Keeps Time Map step composition 100% pure, frozen, and deterministic:
 *   - `resolveTimeMapStepLayers(timeMap, step)` merges `baseLayers` +
 *     `step.baseLayerOverrides` + `step.layers` (bottom-to-top).
 *   - `composeTimeMapStepPresentation(content, stepIdOrAt)` produces a complete
 *     `MapPresentationV1` with effective camera (`step.camera ?? content.initialView`),
 *     resolved step metadata, and composed layers.
 *   - `expandTimeMapLayer(parentLayer, timeMap)` expands a Story's kind-37528
 *     layer into concrete kind-37515 render layers inheriting parent visibility,
 *     opacity multiplier, and style overrides.
 *   - `buildTimeMapChildSourceRequests(result, authorization, timeMaps)` plans
 *     exact kind-37515 relay filters for all active Time Map steps referenced by
 *     an authorized presentation.
 */

import {
	authorizePresentationLayer,
	getUsableMapPresentation,
	type MapPresentationAuthorization,
	type PresentationSourceRequest,
} from './authorization'
import { isTimeMapPresentationSource, parseMapPresentationSource } from './codec'
import {
	MAP_PRESENTATION_VERSION,
	type MapPresentationCameraV1,
	type MapPresentationLayerV1,
	type MapPresentationParseResult,
	type MapPresentationSource,
	type MapPresentationStyleOverrideV1,
	type MapPresentationV1,
	type StoryViewLayerPatchV1,
} from './types'
import { resolveTimeMapStep, type TimeMapStepQuery } from '@/lib/nostr/time-map/temporal'
import type { TimeMapContentV1, TimeMapStepV1 } from '@/lib/nostr/time-map/types'

export type TimeMapStepSelector = TimeMapStepV1 | TimeMapStepQuery | string | undefined

export interface ComposedTimeMapStepPresentation extends MapPresentationV1 {
	readonly version: typeof MAP_PRESENTATION_VERSION
	readonly initialView?: MapPresentationCameraV1
	/** Effective camera (`step?.camera ?? content.initialView`). Mirrors `initialView`. */
	readonly camera?: MapPresentationCameraV1
	readonly layers: readonly MapPresentationLayerV1[]
	/** Resolved step, or `undefined` when the Time Map has no steps. */
	readonly step: TimeMapStepV1 | undefined
}

function isTimeMapStepObject(value: unknown): value is TimeMapStepV1 {
	return (
		typeof value === 'object' &&
		value !== null &&
		'id' in value &&
		typeof (value as { id?: unknown }).id === 'string' &&
		'at' in value &&
		typeof (value as { at?: unknown }).at === 'string' &&
		'layers' in value &&
		Array.isArray((value as { layers?: unknown }).layers)
	)
}

function resolveSelectorToStep(
	timeMap: Pick<TimeMapContentV1, 'steps' | 'defaultLanding'>,
	selector: TimeMapStepSelector,
): TimeMapStepV1 | undefined {
	if (isTimeMapStepObject(selector)) return selector
	const defaultLanding = timeMap.defaultLanding ?? 'latest'
	if (selector === undefined) {
		return resolveTimeMapStep(timeMap.steps, {}, defaultLanding)
	}
	if (typeof selector === 'string') {
		return resolveTimeMapStep(timeMap.steps, { step: selector, at: selector }, defaultLanding)
	}
	return resolveTimeMapStep(timeMap.steps, selector, defaultLanding)
}

function applyLayerOverride(
	layer: MapPresentationLayerV1,
	override: StoryViewLayerPatchV1 | undefined,
): MapPresentationLayerV1 {
	const style: MapPresentationStyleOverrideV1 | undefined = override?.style
		? Object.freeze({ ...layer.style, ...override.style })
		: layer.style
			? Object.freeze({ ...layer.style })
			: undefined
	return Object.freeze({
		id: layer.id,
		source: layer.source,
		...(layer.featureIds !== undefined ? { featureIds: Object.freeze([...layer.featureIds]) } : {}),
		...(layer.at !== undefined ? { at: layer.at } : {}),
		...(layer.step !== undefined ? { step: layer.step } : {}),
		visible: override?.visible ?? layer.visible,
		opacityMultiplier: override?.opacityMultiplier ?? layer.opacityMultiplier,
		...(style ? { style } : {}),
	})
}

function uniqueComposedLayerId(
	preferredId: string,
	stepId: string | undefined,
	usedIds: Set<string>,
): string {
	if (!usedIds.has(preferredId)) {
		usedIds.add(preferredId)
		return preferredId
	}
	if (stepId) {
		const scoped = `${stepId}:${preferredId}`
		if (!usedIds.has(scoped)) {
			usedIds.add(scoped)
			return scoped
		}
	}
	let suffix = 2
	let candidate = `${preferredId}-${suffix}`
	while (usedIds.has(candidate)) {
		suffix += 1
		candidate = `${preferredId}-${suffix}`
	}
	usedIds.add(candidate)
	return candidate
}

/**
 * Purely resolve the ordered (bottom-to-top) layer stack for a Time Map step:
 *   `baseLayers` (with `step.baseLayerOverrides` applied) + `step.layers`.
 *
 * Accepts a resolved `TimeMapStepV1`, a `{ at?, step? }` query, a `stepIdOrAt`
 * string, or `undefined` (falling back to `timeMap.defaultLanding ?? 'latest'`).
 */
export function resolveTimeMapStepLayers(
	timeMap: Pick<TimeMapContentV1, 'baseLayers' | 'steps' | 'defaultLanding'>,
	step?: TimeMapStepSelector,
): readonly MapPresentationLayerV1[] {
	const activeStep = resolveSelectorToStep(timeMap, step)
	const usedIds = new Set<string>()
	const composed: MapPresentationLayerV1[] = []

	for (const baseLayer of timeMap.baseLayers ?? []) {
		const override = activeStep?.baseLayerOverrides?.[baseLayer.id]
		const id = uniqueComposedLayerId(baseLayer.id, undefined, usedIds)
		const applied = applyLayerOverride(baseLayer, override)
		composed.push(id === applied.id ? applied : Object.freeze({ ...applied, id }))
	}

	if (activeStep) {
		for (const stepLayer of activeStep.layers) {
			const id = uniqueComposedLayerId(stepLayer.id, activeStep.id, usedIds)
			const cloned = applyLayerOverride(stepLayer, undefined)
			composed.push(id === cloned.id ? cloned : Object.freeze({ ...cloned, id }))
		}
	}

	return Object.freeze(composed)
}

/**
 * Purely compose a `MapPresentationV1` for a specific step of a Time Map,
 * combining `baseLayers` + `baseLayerOverrides` + `step.layers` + effective
 * camera (`step.camera ?? content.initialView`).
 */
export function composeTimeMapStepPresentation(
	content: TimeMapContentV1,
	stepIdOrAt?: TimeMapStepSelector,
): ComposedTimeMapStepPresentation {
	const step = resolveSelectorToStep(content, stepIdOrAt)
	const camera = step?.camera ?? content.initialView
	const layers = resolveTimeMapStepLayers(content, step)
	return Object.freeze({
		version: MAP_PRESENTATION_VERSION,
		...(camera ? { initialView: camera, camera } : {}),
		layers,
		step,
	})
}

/**
 * Expand a single Story/Atlas `MapPresentationLayerV1` targeting a `37528`
 * Time Map into its concrete `37515` step layers, inheriting the parent
 * layer's `visible`, `opacityMultiplier`, and `style` overrides.
 */
export function expandTimeMapLayer(
	parentLayer: MapPresentationLayerV1,
	timeMap: Pick<TimeMapContentV1, 'baseLayers' | 'steps' | 'defaultLanding'>,
): readonly MapPresentationLayerV1[] {
	const query: TimeMapStepQuery = {
		...(parentLayer.at !== undefined ? { at: parentLayer.at } : {}),
		...(parentLayer.step !== undefined ? { step: parentLayer.step } : {}),
	}
	const stepLayers = resolveTimeMapStepLayers(timeMap, query)
	return Object.freeze(
		stepLayers.map((childLayer) => {
			const mergedStyle: MapPresentationStyleOverrideV1 | undefined =
				childLayer.style || parentLayer.style
					? Object.freeze({ ...childLayer.style, ...parentLayer.style })
					: undefined
			const opacityMultiplier = Math.max(
				0,
				Math.min(1, parentLayer.opacityMultiplier * childLayer.opacityMultiplier),
			)
			return Object.freeze({
				id: `${parentLayer.id}:${childLayer.id}`,
				source: childLayer.source,
				...(childLayer.featureIds !== undefined
					? { featureIds: Object.freeze([...childLayer.featureIds]) }
					: {}),
				visible: parentLayer.visible && childLayer.visible,
				opacityMultiplier,
				...(mergedStyle ? { style: mergedStyle } : {}),
			})
		}),
	)
}

/**
 * Plan exact, deduplicated kind-37515 child source fetch requests for all
 * authorized kind-37528 Time Map layers whose `TimeMapContentV1` is loaded.
 */
export function buildTimeMapChildSourceRequests(
	result: MapPresentationParseResult,
	authorization: MapPresentationAuthorization,
	timeMaps: ReadonlyMap<string, Pick<TimeMapContentV1, 'baseLayers' | 'steps' | 'defaultLanding'>>,
): readonly PresentationSourceRequest[] {
	const presentation = getUsableMapPresentation(result)
	if (!presentation) return Object.freeze([])

	const seen = new Set<MapPresentationSource>()
	const requests: PresentationSourceRequest[] = []

	for (const layer of presentation.layers) {
		if (!isTimeMapPresentationSource(layer.source)) continue
		if (authorizePresentationLayer(layer, authorization).status !== 'authorized') continue
		const timeMap = timeMaps.get(layer.source)
		if (!timeMap) continue
		for (const child of expandTimeMapLayer(layer, timeMap)) {
			const parsed = parseMapPresentationSource(child.source)
			if (parsed?.kind !== 37515 || seen.has(parsed.coordinate)) continue
			seen.add(parsed.coordinate)
			requests.push(
				Object.freeze({
					source: parsed.coordinate,
					filter: Object.freeze({
						kinds: [parsed.kind],
						authors: [parsed.pubkey],
						'#d': [parsed.identifier],
					}),
				}),
			)
		}
	}

	return Object.freeze(requests)
}
