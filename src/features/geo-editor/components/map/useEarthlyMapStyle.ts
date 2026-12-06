import type * as maplibregl from 'maplibre-gl'
import { useMemo } from 'react'
import { config } from '@/config/env.client'
import { resolveBasemapStyles, useBasemapStyle, type BasemapStyleId } from '@/lib/basemap'
import { ensurePmtilesProtocolsRegistered } from './pmtilesProtocols'
import type { MapSource } from './types'
import {
	DEFAULT_STYLE_URL,
	useBlossomOverlays,
	useMapSourceStyle,
	type ResolvedStyle,
} from './useMapSourceStyle'
import { useNostrMapLayerAnnouncements } from './useNostrMapLayerAnnouncements'

// Register pmtiles + pmworld protocols once per module load. Both flags inside
// the module are idempotent against repeated calls; we run at import time so
// any code path that mounts an Earthly map gets working tile resolution.
ensurePmtilesProtocolsRegistered()

export type EarthlyMapStyleSpec = string | maplibregl.StyleSpecification

export interface EarthlyMapStyles {
	light?: EarthlyMapStyleSpec
	dark?: EarthlyMapStyleSpec
}

/**
 * Pure projection from a resolved `MapSource` style and basemap preference
 * into mapcn's `{ light, dark }` slot pair.
 *
 * For the `default` map source the basemap follows the theme (Liberty in light,
 * Dark in dark) or a pinned OpenFreeMap style — see `@/lib/basemap`. For
 * non-default sources (blossom/pmtiles) the built style is theme-agnostic, so
 * both slots receive the same resolved style.
 */
export function resolveEarthlyMapStyles(
	mapSourceType: MapSource['type'],
	resolvedStyle: ResolvedStyle | null,
	basemapStyle: BasemapStyleId,
): EarthlyMapStyles | undefined {
	if (!resolvedStyle) {
		return undefined
	}
	if (mapSourceType === 'default') {
		return resolveBasemapStyles(basemapStyle)
	}
	return { light: resolvedStyle.style, dark: resolvedStyle.style }
}

/**
 * Earthly host style hook: wires Nostr kind 34444 map-layer-set announcements,
 * Blossom PMTiles overlays, local/remote PMTiles styles, and OpenFreeMap
 * basemap preferences into the `{ light, dark }` pair consumed by `PureGeoMap`.
 */
export function useEarthlyMapStyle(
	mapSource: MapSource,
	initialStyle?: EarthlyMapStyleSpec,
): EarthlyMapStyles | undefined {
	const tileSourceMaxZoom = useNostrMapLayerAnnouncements(mapSource)
	const overlays = useBlossomOverlays(mapSource, config.blossomServer)
	const resolvedStyle = useMapSourceStyle({
		mapSource,
		tileSourceMaxZoom,
		overlays,
		defaultStyle: initialStyle ?? DEFAULT_STYLE_URL,
	})
	const [basemapStyle] = useBasemapStyle()

	return useMemo(
		() => resolveEarthlyMapStyles(mapSource.type, resolvedStyle, basemapStyle),
		[resolvedStyle, mapSource.type, basemapStyle],
	)
}
