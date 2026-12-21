import type * as maplibregl from 'maplibre-gl'
import { useMap } from '@/components/ui/map'
import { MapBackgroundControl } from './MapBackgroundControl'
import {
	PureGeoMap,
	type GeoEditorLocate,
	type PureGeoMapProps,
	type PureGeoMapStyle,
	type PureGeoMapStyles,
} from './PureGeoMap'
import type { MapSource } from './types'
import { useEarthlyMapStyle } from './useEarthlyMapStyle'
import { useMapLayerStateSync } from './useMapLayerStateSync'
import { usePmtilesBoundsLock } from './usePmtilesBoundsLock'
import { useSatelliteLayer } from './useSatelliteLayer'

export {
	PureGeoMap,
	type PureGeoMapProps,
	type PureGeoMapStyle,
	type PureGeoMapStyles,
	type GeoEditorLocate,
}
export { useEarthlyMapStyle }

const DEFAULT_MAP_SOURCE: MapSource = { type: 'default', location: 'remote' }

export interface GeoEditorMapProps extends Omit<PureGeoMapProps, 'styles'> {
	/** Initial style for the `default` map source. Ignored for pmtiles/blossom. */
	style?: string | maplibregl.StyleSpecification
	mapSource?: MapSource
	/** Render the standalone top-left MapBackgroundControl. Default: true. */
	showBackgroundControl?: boolean
	/** Persist and restore viewport via localStorage. Default: true for the main editor map. */
	persistViewport?: boolean
}

/**
 * Earthly host adapter around `PureGeoMap`.
 *
 * Wires Earthly-specific style and map-source integrations:
 *   - Nostr kind 34444 layer-set discovery + Blossom / PMTiles / OpenFreeMap styles (`useEarthlyMapStyle`)
 *   - Editor store layer-state UI sync (`useMapLayerStateSync`)
 *   - PMTiles bounds locking (`usePmtilesBoundsLock`)
 *   - EOX satellite imagery composition (`useSatelliteLayer`)
 *   - Optional legacy standalone `MapBackgroundControl`
 *
 * Public surface and consumer contract are identical to the pre-seam
 * implementation: same prop names, same `useMap()` hook shape.
 */
export function GeoEditorMap({
	style: initialStyle,
	mapSource = DEFAULT_MAP_SOURCE,
	showControls = true,
	showBackgroundControl = true,
	persistViewport = true,
	children,
	...pureProps
}: GeoEditorMapProps) {
	const styles = useEarthlyMapStyle(mapSource, initialStyle)

	return (
		<PureGeoMap
			{...pureProps}
			styles={styles}
			showControls={showControls}
			persistViewport={persistViewport}
		>
			<EarthlyMapInternals mapSource={mapSource} />
			{showControls && showBackgroundControl && mapSource.type === 'default' && (
				<MapBackgroundControl />
			)}
			{children}
		</PureGeoMap>
	)
}

/**
 * Host-specific map sentinel for effects that depend on Nostr/PMTiles/satellite
 * integrations and the live MapLibre instance.
 */
function EarthlyMapInternals({ mapSource }: { mapSource: MapSource }) {
	const { map, isLoaded } = useMap()

	useMapLayerStateSync(map, isLoaded)
	usePmtilesBoundsLock(map, isLoaded, mapSource)
	useSatelliteLayer(map, isLoaded, mapSource.type === 'default')

	return null
}
