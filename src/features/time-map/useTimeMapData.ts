import { castEvent } from 'applesauce-core/casts'
import { nip19, type Filter } from 'nostr-tools'
import { useEffect, useMemo, useState } from 'react'
import { useCatalogTimeline } from '@/lib/hooks/useCatalogTimeline'
import {
	parseMapPresentationSource,
	type MapPresentationAuthorization,
	type MapPresentationSource,
	type PresentationSourceAuthorization,
} from '@/lib/map-presentation'
import { eventStore } from '@/lib/nostr'
import { useTimelineWithEose } from '@/lib/nostr/hooks'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { isRelayAllowed, readRelaysFor } from '@/lib/nostr/relay-router'
import {
	isTimeMap,
	TimeMap,
	type TimeMapContentV1,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import {
	BOOTSTRAP_PRIMARY_SLUG_BY_ADDRESS,
	buildEntityShortlinkPath,
	readEventSlugTag,
} from '@/lib/shortlinks'

export interface TimeMapAddress {
	readonly naddr: string
	readonly pubkey: string
	readonly identifier: string
	readonly relays: readonly string[]
}

/** Decode only an exact kind-37528 Time Map address. Invalid and wrong-kind links fail closed. */
export function decodeTimeMapAddress(naddr: string | undefined): TimeMapAddress | null {
	if (!naddr) return null
	try {
		const decoded = nip19.decode(naddr)
		if (decoded.type !== 'naddr' || decoded.data.kind !== TIME_MAP_KIND) return null
		const relays = (decoded.data.relays ?? []).filter(
			(relay, index, values) =>
				(relay.startsWith('wss://') || relay.startsWith('ws://')) &&
				values.indexOf(relay) === index,
		)
		return Object.freeze({
			naddr,
			pubkey: decoded.data.pubkey,
			identifier: decoded.data.identifier,
			relays: Object.freeze(relays),
		})
	} catch {
		return null
	}
}

export function encodeTimeMapNaddr(pubkey: string, identifier: string): string {
	return nip19.naddrEncode({
		kind: TIME_MAP_KIND,
		pubkey,
		identifier,
	})
}

function latestTimeMap(events: readonly TimeMap[]): TimeMap | null {
	let latest: TimeMap | null = null
	for (const candidate of events) {
		if (
			!latest ||
			candidate.created_at > latest.created_at ||
			(candidate.created_at === latest.created_at && candidate.event.id > latest.event.id)
		) {
			latest = candidate
		}
	}
	return latest
}

export function resolveTimeMapReaderRelays(
	address: Pick<TimeMapAddress, 'relays'> | null,
	contentRelays: readonly string[],
	allowRelay: (relay: string) => boolean = () => true,
): string[] {
	const relays = [...(address?.relays ?? []), ...contentRelays].filter(allowRelay)
	return relays.filter((relay, index) => relays.indexOf(relay) === index)
}

/** Exact-address subscription for a kind-37528 Time Map. */
export function useTimeMapReader(naddr: string | undefined) {
	const address = useMemo(() => decodeTimeMapAddress(naddr), [naddr])
	const filter = useMemo<Filter | null>(
		() =>
			address
				? {
						kinds: [TIME_MAP_KIND],
						authors: [address.pubkey],
						'#d': [address.identifier],
					}
				: null,
		[address],
	)
	const relays = useMemo(
		() => resolveTimeMapReaderRelays(address, readRelaysFor('content'), isRelayAllowed),
		[address],
	)
	const { events, eose } = useTimelineWithEose(filter, relays)
	const timeMap = useMemo(
		() =>
			latestTimeMap(events.filter(isTimeMap).map((event) => castEvent(event, TimeMap, eventStore))),
		[events],
	)

	return Object.freeze({
		address,
		timeMap,
		loading: Boolean(address) && !eose && !timeMap,
		notFound: Boolean(address) && eose && !timeMap,
		invalidAddress: !address,
	})
}

/** Reactive catalog subscription to all Time Maps (`kind 37528`). */
export function useTimeMaps(additionalFilters: Omit<Filter, 'kinds'>[] | null = [{}]) {
	const { events, eose } = useCatalogTimeline(TIME_MAP_KIND, additionalFilters)

	const timeMaps = useMemo(
		() => events.filter(isTimeMap).map((event) => castEvent(event, TimeMap, eventStore)),
		[events],
	)

	return { events: timeMaps, eose }
}

/**
 * Authorize every kind-37515 layer referenced by a Time Map's `baseLayers`,
 * its step `layers`, and any optional extra sources (such as clicked inline
 * mentions or ambient overlays).
 */
export function deriveTimeMapPresentationAuthorization(
	content: Pick<TimeMapContentV1, 'baseLayers' | 'steps'> | null | undefined,
	extraSources: readonly MapPresentationSource[] = [],
): MapPresentationAuthorization {
	const grants = new Map<string, PresentationSourceAuthorization>()
	const grantSource = (rawSource: unknown) => {
		if (typeof rawSource !== 'string') return
		const parsed = parseMapPresentationSource(rawSource)
		if (!parsed) return
		grants.set(
			parsed.coordinate,
			Object.freeze({ source: parsed.coordinate, scope: 'whole' as const }),
		)
	}

	if (content) {
		for (const layer of content.baseLayers ?? []) {
			grantSource(layer.source)
		}
		for (const step of content.steps ?? []) {
			for (const layer of step.layers ?? []) {
				grantSource(layer.source)
			}
		}
	}

	for (const source of extraSources) {
		grantSource(source)
	}

	return grants
}

export interface TimeMapSharePaths {
	/** Public path pointing to the Time Map's default/latest landing view. */
	readonly latestPath: string
	/** Public path deep-linking a specific chronological step via `?at=` (or `?step=`). */
	readonly stepPath: string
}

/**
 * Build both "Copy link (latest)" and "Copy link (this date)" share paths for a
 * Time Map, preferring its `/s/` shortlink (vanity or deterministic `<slug>-<id6>`)
 * and appending `?at=<ts>` (or `?step=<id>` if multiple steps share the same `at`).
 */
export function buildTimeMapSharePaths(
	timeMap: Pick<TimeMap, 'pubkey' | 'dTag' | 'title' | 'tags' | 'steps'>,
	activeStep: Pick<TimeMapStepV1, 'id' | 'at'> | undefined,
	curatedSlugByAddress: Readonly<Record<string, string>> = BOOTSTRAP_PRIMARY_SLUG_BY_ADDRESS,
): TimeMapSharePaths | null {
	const dTag = timeMap.dTag?.trim()
	if (!dTag || !timeMap.pubkey) return null

	const slugTag = readEventSlugTag(timeMap.tags)
	const basePath =
		buildEntityShortlinkPath({
			kind: TIME_MAP_KIND,
			pubkey: timeMap.pubkey,
			dTag,
			title: timeMap.title,
			slugTag,
			curatedSlugByAddress,
		}) ?? `/timemap/${encodeTimeMapNaddr(timeMap.pubkey, dTag)}`

	if (!activeStep) {
		return Object.freeze({ latestPath: basePath, stepPath: basePath })
	}

	const duplicateAtCount = timeMap.steps.filter((step) => step.at === activeStep.at).length
	const params = new URLSearchParams()
	params.set('at', activeStep.at)
	if (duplicateAtCount > 1) {
		params.set('step', activeStep.id)
	}
	return Object.freeze({
		latestPath: basePath,
		stepPath: `${basePath}?${params.toString()}`,
	})
}

/**
 * Build the updated browser URL search string when scrubbing to `step`,
 * preserving unrelated params (`stage`, `chrome`, `tab`, `on`, `in`) cleanly.
 */
export function buildTimeMapStepUrl(
	pathname: string,
	currentSearch: string,
	step: Pick<TimeMapStepV1, 'id' | 'at'>,
	steps: readonly Pick<TimeMapStepV1, 'id' | 'at'>[],
): string {
	const params = new URLSearchParams(currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch)
	params.set('at', step.at)
	const duplicateAtCount = steps.filter((candidate) => candidate.at === step.at).length
	if (duplicateAtCount > 1) {
		params.set('step', step.id)
	} else {
		params.delete('step')
	}
	const qs = params.toString()
	return qs ? `${pathname}?${qs}` : pathname
}

/** SSR-safe hook tracking `(prefers-reduced-motion: reduce)`. */
export function usePrefersReducedMotion(): boolean {
	const [reduced, setReduced] = useState(() => {
		if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches
	})

	useEffect(() => {
		if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
		const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
		setReduced(mq.matches)
		const handleChange = (event: MediaQueryListEvent) => setReduced(event.matches)
		mq.addEventListener('change', handleChange)
		return () => mq.removeEventListener('change', handleChange)
	}, [])

	return reduced
}
