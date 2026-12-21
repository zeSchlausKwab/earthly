import type { FeatureCollection } from 'geojson'
import type {
	ExpressionSpecification,
	FilterSpecification,
	GeoJSONSource,
	LineLayerSpecification,
	Map as MapLibreMap,
} from 'maplibre-gl'
import { type CustomSymbolEntry, parseDatasetCustomSymbols } from '@/lib/geo/symbolPacks'
import { registerCustomSymbols } from '../../icons/customIconLoader'
import {
	customColorIconImageExpression,
	displayIconDiscRadiusExpression,
	displayIconImageExpression,
	displayIconSizeExpression,
	hasCustomDisplayIconFilter,
	hasDisplayIconFilter,
	hasNonCircleMarkerShapeFilter,
	hasShapedMarkerBackingFilter,
	markerShapeImageExpression,
	markerShapeSizeExpression,
	pointIconColorExpression,
	pointIconHaloColorExpression,
	pointIconHaloWidthExpression,
	pointIconRotationExpression,
	pointLabelAnchorExpression,
	pointLabelRadialOffsetExpression,
} from '../../icons/displayIcon'
import {
	GIZMO_MOVE_IMAGE_ID,
	GIZMO_ROTATE_IMAGE_ID,
	GIZMO_SCALE_IMAGE_ID,
	LINE_ARROW_IMAGE_ID,
} from '../../icons/registerDisplayIconImages'
import { SOLID_LINE_DASH_FILTER } from '../../utils/lineDashFilters'
import {
	INLINE_LINE_LABEL_TIERS,
	LINE_SYMBOL_TIERS,
	inlineLineLabelTierFilter,
	lineCenterLabelFilter,
	lineSymbolColorExpression,
	lineSymbolHaloColorExpression,
	lineSymbolImageExpression,
	lineSymbolOffsetExpression,
	lineSymbolSizeExpression,
	lineSymbolTierFilter,
} from '../../utils/lineSymbols'
import {
	fillPatternImageExpression,
	hasProceduralFillPatternFilter,
	patternAwareBaseFillOpacityExpression,
	registerFeatureFillPatterns,
	registerMarkupImages,
} from '../../utils/markupPatterns'

const FALLBACK_TEXT_FONT_STACK = ['Open Sans Regular', 'Arial Unicode MS Regular']

/**
 * LayerManager handles all MapLibre layer and source setup for the GeoEditor.
 * This includes creating sources, adding layers with appropriate styling,
 * and safely accessing GeoJSON sources.
 *
 * IMPORTANT: Layer order matters for z-index and event handling.
 * The order must match the original GeoEditor implementation exactly.
 */
export class LayerManager {
	private map!: MapLibreMap

	// Source IDs
	readonly SOURCE_ID = 'geo-editor'
	readonly SOURCE_VERTICES = 'geo-editor-vertices'
	readonly SOURCE_SELECTION = 'geo-editor-selection'
	readonly SOURCE_SELECTION_BOX = 'geo-editor-selection-box'
	readonly SOURCE_CURSOR = 'geo-editor-cursor'
	readonly SOURCE_GIZMO = 'geo-editor-gizmo'

	// Layer IDs
	readonly LAYER_LINE = 'geo-editor-line'
	readonly LAYER_LINE_DASHED = 'geo-editor-line-dashed'
	readonly LAYER_LINE_DOTTED = 'geo-editor-line-dotted'
	readonly LAYER_LINE_SYMBOL_DENSE = 'geo-editor-line-symbol-dense'
	readonly LAYER_LINE_SYMBOL = 'geo-editor-line-symbol'
	readonly LAYER_LINE_SYMBOL_WIDE = 'geo-editor-line-symbol-wide'
	readonly LAYER_LINE_SYMBOL_PAIR = 'geo-editor-line-symbol-pair'
	readonly LAYER_LINE_ARROW = 'geo-editor-line-arrow'
	readonly LAYER_FILL = 'geo-editor-fill'
	readonly LAYER_FILL_PATTERN = 'geo-editor-fill-pattern'
	readonly LAYER_POINT = 'geo-editor-point'
	readonly LAYER_POINT_MARKER = 'geo-editor-point-marker'
	readonly LAYER_POINT_ICON = 'geo-editor-point-icon'
	readonly LAYER_POINT_ICON_COLOR = 'geo-editor-point-icon-color'
	readonly LAYER_LABEL = 'geo-editor-label'
	readonly LAYER_LINE_LABEL = 'geo-editor-line-label'
	readonly LAYER_LINE_LABEL_INLINE_DENSE = 'geo-editor-line-label-inline-dense'
	readonly LAYER_LINE_LABEL_INLINE = 'geo-editor-line-label-inline'
	readonly LAYER_LINE_LABEL_INLINE_WIDE = 'geo-editor-line-label-inline-wide'
	readonly LAYER_ANNOTATION_ANCHOR = 'geo-editor-annotation-anchor'
	readonly LAYER_ANNOTATION = 'geo-editor-annotation'
	readonly LAYER_VERTEX = 'geo-editor-vertex'
	readonly LAYER_MIDPOINT = 'geo-editor-midpoint'
	readonly LAYER_SELECTION_FILL = 'geo-editor-selection-fill'
	readonly LAYER_SELECTION_LINE = 'geo-editor-selection-line'
	readonly LAYER_SELECTION_POINT = 'geo-editor-selection-point'
	readonly LAYER_SELECTION_BOX = 'geo-editor-selection-box'
	readonly LAYER_GIZMO_LINE = 'geo-editor-gizmo-line'
	readonly LAYER_GIZMO_CENTER = 'geo-editor-gizmo-center'
	readonly LAYER_GIZMO_ROTATE = 'geo-editor-gizmo-rotate'
	readonly LAYER_GIZMO_MOVE = 'geo-editor-gizmo-move'
	readonly LAYER_GIZMO_SCALE = 'geo-editor-gizmo-scale'
	readonly LAYER_GIZMO_ICONS = 'geo-editor-gizmo-icons'
	readonly LAYER_CURSOR = 'geo-editor-cursor'

	onAdd(map: MapLibreMap): void {
		this.map = map
	}

	onRemove(): void {
		// Cleanup handled by GeoEditor.destroy()
	}

	isStyleReady(): boolean {
		try {
			if (!this.map?.getStyle?.()) return false
			return true
		} catch {
			return false
		}
	}

	private getDefaultTextFontStack(): string[] {
		const isStringArray = (value: unknown): value is string[] =>
			Array.isArray(value) && value.every((v) => typeof v === 'string')

		const extract = (value: unknown): string[] | null => {
			if (typeof value === 'string') return [value]
			if (isStringArray(value)) return value
			if (!Array.isArray(value) || value.length === 0) return null

			const [op, ...rest] = value
			if (op === 'literal' && rest.length > 0 && isStringArray(rest[0])) return rest[0]
			if (op === 'case') {
				for (const part of rest) {
					const extracted = extract(part)
					if (extracted) return extracted
				}
			}
			return null
		}

		try {
			const style = this.map.getStyle?.()
			const layers = style?.layers ?? []
			for (const layer of layers) {
				const layout = (layer as unknown as { layout?: Record<string, unknown> }).layout
				const textFont = layout?.['text-font']
				const extracted = extract(textFont)
				if (extracted) return extracted
			}
		} catch {
			return FALLBACK_TEXT_FONT_STACK
		}

		return FALLBACK_TEXT_FONT_STACK
	}

	/**
	 * Get a GeoJSON source with full style readiness check.
	 * Use this for initial layer setup.
	 */
	safeGetGeoJSONSource(id: string): GeoJSONSource | undefined {
		if (!this.isStyleReady()) return undefined
		try {
			return this.map.getSource(id) as GeoJSONSource | undefined
		} catch {
			return undefined
		}
	}

	/**
	 * Get a GeoJSON source without the isStyleLoaded check.
	 * Use this for updates after layers are already set up, since
	 * isStyleLoaded() can return false during rapid interactions
	 * even when sources exist.
	 */
	getGeoJSONSource(id: string): GeoJSONSource | undefined {
		try {
			if (!this.map?.getStyle?.()) return undefined
			return this.map.getSource(id) as GeoJSONSource | undefined
		} catch {
			return undefined
		}
	}

	/**
	 * Register any dataset-level `'earthly:symbols'` definitions carried on a
	 * FeatureCollection (or properties bag) into the custom icon loader registry.
	 */
	registerDatasetSymbols(
		collectionOrProperties:
			| (FeatureCollection & { properties?: Record<string, unknown> })
			| Record<string, unknown>
			| null
			| undefined,
	): CustomSymbolEntry[] {
		if (!collectionOrProperties || typeof collectionOrProperties !== 'object') return []
		const symbols: CustomSymbolEntry[] = []
		if ('type' in collectionOrProperties && collectionOrProperties.type === 'FeatureCollection') {
			const fc = collectionOrProperties as FeatureCollection & {
				properties?: Record<string, unknown>
			}
			symbols.push(...parseDatasetCustomSymbols(fc.properties))
			for (const feature of fc.features ?? []) {
				symbols.push(
					...parseDatasetCustomSymbols(
						feature?.properties as Record<string, unknown> | null | undefined,
					),
				)
			}
		} else {
			symbols.push(...parseDatasetCustomSymbols(collectionOrProperties as Record<string, unknown>))
		}
		if (symbols.length === 0) return []
		return registerCustomSymbols(symbols)
	}

	/**
	 * Setup all sources and layers in the exact order from the original implementation.
	 * Order matters for z-index and event handling.
	 */
	setupLayers(getFeatureCollection: () => FeatureCollection): void {
		if (!this.isStyleReady()) return
		try {
			// Register built-in SDF stamps, marker shapes, and default fill patterns.
			registerMarkupImages(this.map)

			// === SOURCES ===
			// Add main feature source
			if (!this.safeGetGeoJSONSource(this.SOURCE_ID)) {
				const initialCollection = getFeatureCollection()
				this.registerDatasetSymbols(initialCollection)
				registerFeatureFillPatterns(this.map, initialCollection.features, {
					defaultColor: '#3bb2d0',
					defaultOpacity: 0.3,
					includeActiveHighlight: true,
				})
				this.map.addSource(this.SOURCE_ID, {
					type: 'geojson',
					data: initialCollection,
				})
			}

			// Add vertices source for edit mode
			if (!this.safeGetGeoJSONSource(this.SOURCE_VERTICES)) {
				this.map.addSource(this.SOURCE_VERTICES, {
					type: 'geojson',
					data: { type: 'FeatureCollection', features: [] },
				})
			}

			if (!this.safeGetGeoJSONSource(this.SOURCE_SELECTION)) {
				this.map.addSource(this.SOURCE_SELECTION, {
					type: 'geojson',
					data: { type: 'FeatureCollection', features: [] },
				})
			}

			if (!this.safeGetGeoJSONSource(this.SOURCE_SELECTION_BOX)) {
				this.map.addSource(this.SOURCE_SELECTION_BOX, {
					type: 'geojson',
					data: { type: 'FeatureCollection', features: [] },
				})
			}

			if (!this.safeGetGeoJSONSource(this.SOURCE_GIZMO)) {
				this.map.addSource(this.SOURCE_GIZMO, {
					type: 'geojson',
					data: { type: 'FeatureCollection', features: [] },
				})
			}

			if (!this.safeGetGeoJSONSource(this.SOURCE_CURSOR)) {
				this.map.addSource(this.SOURCE_CURSOR, {
					type: 'geojson',
					data: { type: 'FeatureCollection', features: [] },
				})
			}

			// === LAYERS (order is critical for z-index and events) ===

			// 1. Polygon fill layer
			if (!this.map.getLayer(this.LAYER_FILL)) {
				this.map.addLayer({
					id: this.LAYER_FILL,
					type: 'fill',
					source: this.SOURCE_ID,
					filter: [
						'all',
						[
							'any',
							['==', ['geometry-type'], 'Polygon'],
							['==', ['geometry-type'], 'MultiPolygon'],
						],
						['any', ['==', ['get', 'meta'], 'feature'], ['==', ['get', 'meta'], 'feature-temp']],
					],
					paint: {
						'fill-color': [
							'case',
							['==', ['get', 'active'], true],
							'#fbb03b',
							['coalesce', ['get', 'fillColor'], ['get', 'color'], '#3bb2d0'],
						],
						'fill-opacity': patternAwareBaseFillOpacityExpression({
							defaultOpacity: 0.3,
							tempOpacity: 0.2,
						}),
					},
				})
			}

			// 1a. Procedural polygon fill pattern layer (hatch / crosshatch / dots)
			if (!this.map.getLayer(this.LAYER_FILL_PATTERN)) {
				this.map.addLayer({
					id: this.LAYER_FILL_PATTERN,
					type: 'fill',
					source: this.SOURCE_ID,
					filter: [
						'all',
						[
							'any',
							['==', ['geometry-type'], 'Polygon'],
							['==', ['geometry-type'], 'MultiPolygon'],
						],
						['any', ['==', ['get', 'meta'], 'feature'], ['==', ['get', 'meta'], 'feature-temp']],
						hasProceduralFillPatternFilter(),
					],
					paint: {
						'fill-pattern': fillPatternImageExpression({
							defaultColor: '#3bb2d0',
							defaultOpacity: 0.3,
							activeColor: '#fbb03b',
						}),
						'fill-opacity': ['case', ['==', ['get', 'meta'], 'feature-temp'], 0.65, 1],
					},
				})
			}

			// 2. Selection fill layer
			if (!this.map.getLayer(this.LAYER_SELECTION_FILL)) {
				this.map.addLayer({
					id: this.LAYER_SELECTION_FILL,
					type: 'fill',
					source: this.SOURCE_SELECTION,
					filter: [
						'any',
						['==', ['geometry-type'], 'Polygon'],
						['==', ['geometry-type'], 'MultiPolygon'],
					],
					paint: {
						'fill-color': '#2563eb',
						'fill-opacity': 0.2,
					},
				})
			}

			// 3. Main line layer
			if (!this.map.getLayer(this.LAYER_LINE)) {
				this.map.addLayer({
					id: this.LAYER_LINE,
					type: 'line',
					source: this.SOURCE_ID,
					filter: [
						'all',
						[
							'any',
							['==', ['geometry-type'], 'LineString'],
							['==', ['geometry-type'], 'Polygon'],
							['==', ['geometry-type'], 'MultiLineString'],
							['==', ['geometry-type'], 'MultiPolygon'],
						],
						['any', ['==', ['get', 'meta'], 'feature'], ['==', ['get', 'meta'], 'feature-temp']],
						SOLID_LINE_DASH_FILTER,
					],
					paint: {
						'line-color': [
							'case',
							['==', ['get', 'active'], true],
							'#1d4ed8',
							['coalesce', ['get', 'strokeColor'], ['get', 'color'], '#3bb2d0'],
						],
						'line-width': [
							'case',
							['==', ['get', 'active'], true],
							4,
							['coalesce', ['get', 'strokeWidth'], 2],
						],
						'line-opacity': ['coalesce', ['get', 'strokeOpacity'], 1],
					},
				})
			}

			// Dash arrays cannot reliably be driven by a data expression in MapLibre,
			// so each pattern gets a layer with a fixed `line-dasharray`.
			const patternedLinePaint: NonNullable<LineLayerSpecification['paint']> = {
				'line-color': [
					'case',
					['==', ['get', 'active'], true],
					'#1d4ed8',
					['coalesce', ['get', 'strokeColor'], ['get', 'color'], '#3bb2d0'],
				],
				'line-width': [
					'case',
					['==', ['get', 'active'], true],
					4,
					['coalesce', ['get', 'strokeWidth'], 2],
				],
				'line-opacity': ['coalesce', ['get', 'strokeOpacity'], 1],
			}
			const patternedLineGeometryFilter: FilterSpecification = [
				'any',
				['==', ['geometry-type'], 'LineString'],
				['==', ['geometry-type'], 'Polygon'],
				['==', ['geometry-type'], 'MultiLineString'],
				['==', ['geometry-type'], 'MultiPolygon'],
			]
			const patternedLineMetaFilter: FilterSpecification = [
				'any',
				['==', ['get', 'meta'], 'feature'],
				['==', ['get', 'meta'], 'feature-temp'],
			]

			if (!this.map.getLayer(this.LAYER_LINE_DASHED)) {
				this.map.addLayer({
					id: this.LAYER_LINE_DASHED,
					type: 'line',
					source: this.SOURCE_ID,
					filter: [
						'all',
						patternedLineGeometryFilter,
						patternedLineMetaFilter,
						['==', ['get', 'lineDash'], 'dashed'],
					],
					paint: {
						...patternedLinePaint,
						'line-dasharray': [4, 2],
					},
				})
			}

			if (!this.map.getLayer(this.LAYER_LINE_DOTTED)) {
				this.map.addLayer({
					id: this.LAYER_LINE_DOTTED,
					type: 'line',
					source: this.SOURCE_ID,
					filter: [
						'all',
						patternedLineGeometryFilter,
						patternedLineMetaFilter,
						['==', ['get', 'lineDash'], 'dotted'],
					],
					paint: {
						...patternedLinePaint,
						'line-dasharray': [1, 2],
					},
				})
			}

			const lineSymbolLayerIds = {
				dense: this.LAYER_LINE_SYMBOL_DENSE,
				normal: this.LAYER_LINE_SYMBOL,
				wide: this.LAYER_LINE_SYMBOL_WIDE,
				pair: this.LAYER_LINE_SYMBOL_PAIR,
			} as const

			for (const tier of LINE_SYMBOL_TIERS) {
				const layerId = lineSymbolLayerIds[tier.id]
				if (!this.map.getLayer(layerId)) {
					this.map.addLayer({
						id: layerId,
						type: 'symbol',
						source: this.SOURCE_ID,
						filter: lineSymbolTierFilter(tier.id, [
							patternedLineMetaFilter as unknown as ExpressionSpecification,
						]),
						layout: {
							'symbol-placement': 'line',
							'symbol-spacing': tier.symbolSpacing,
							'icon-image': lineSymbolImageExpression(),
							'icon-size': lineSymbolSizeExpression({ activeBoost: true }),
							'icon-offset': lineSymbolOffsetExpression(),
							'icon-rotation-alignment': 'map',
							'icon-pitch-alignment': 'map',
							'icon-keep-upright': false,
							'icon-allow-overlap': true,
							'icon-ignore-placement': true,
						},
						paint: {
							'icon-color': lineSymbolColorExpression({
								defaultColor: '#3bb2d0',
								activeColor: '#1d4ed8',
							}),
							'icon-halo-color': lineSymbolHaloColorExpression({
								defaultColor: '#3bb2d0',
								activeColor: '#1d4ed8',
							}),
							'icon-halo-width': 1.2,
							'icon-halo-blur': 0.25,
							'icon-opacity': ['coalesce', ['get', 'strokeOpacity'], 1],
						},
					})
				}
			}

			if (!this.map.getLayer(this.LAYER_LINE_ARROW)) {
				this.map.addLayer({
					id: this.LAYER_LINE_ARROW,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: ['==', ['get', 'meta'], 'arrowhead'],
					layout: {
						'icon-image': LINE_ARROW_IMAGE_ID,
						'icon-size': [
							'interpolate',
							['linear'],
							['coalesce', ['get', 'strokeWidth'], 2],
							1,
							0.48,
							4,
							0.62,
							10,
							0.82,
						],
						'icon-rotate': ['get', 'arrowBearing'],
						'icon-rotation-alignment': 'map',
						'icon-pitch-alignment': 'map',
						'icon-allow-overlap': true,
						'icon-ignore-placement': true,
					},
					paint: {
						'icon-color': [
							'case',
							['==', ['get', 'active'], true],
							'#1d4ed8',
							['coalesce', ['get', 'strokeColor'], '#3bb2d0'],
						],
						'icon-opacity': ['coalesce', ['get', 'strokeOpacity'], 1],
					},
				})
			}

			// 4. Selection line layer
			if (!this.map.getLayer(this.LAYER_SELECTION_LINE)) {
				this.map.addLayer({
					id: this.LAYER_SELECTION_LINE,
					type: 'line',
					source: this.SOURCE_SELECTION,
					filter: [
						'any',
						['==', ['geometry-type'], 'LineString'],
						['==', ['geometry-type'], 'MultiLineString'],
						['==', ['geometry-type'], 'Polygon'],
						['==', ['geometry-type'], 'MultiPolygon'],
					],
					paint: {
						'line-color': '#2563eb',
						'line-width': 3,
						'line-dasharray': ['literal', [2, 2]],
					},
				})
			}

			// 5. Main point layer (excludes annotations)
			if (!this.map.getLayer(this.LAYER_POINT)) {
				this.map.addLayer({
					id: this.LAYER_POINT,
					type: 'circle',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['any', ['==', ['geometry-type'], 'Point'], ['==', ['geometry-type'], 'MultiPoint']],
						['==', ['get', 'meta'], 'feature'],
						['!=', ['get', 'featureType'], 'annotation'],
					],
					paint: {
						// Iconed points reuse this circle as the glyph's backing disc:
						// larger radius so the SDF glyph (LAYER_POINT_ICON above) sits
						// inside with the strokeColor ring visible around it.
						'circle-radius': [
							'case',
							hasDisplayIconFilter(),
							displayIconDiscRadiusExpression({ activeBoost: true }),
							[
								'case',
								['==', ['get', 'active'], true],
								['+', ['coalesce', ['get', 'radius'], 6], 2],
								['coalesce', ['get', 'radius'], 6],
							],
						],
						'circle-color': [
							'case',
							['==', ['get', 'active'], true],
							'#1d4ed8',
							['coalesce', ['get', 'color'], '#3bb2d0'],
						],
						'circle-stroke-width': [
							'case',
							['==', ['get', 'active'], true],
							3,
							['coalesce', ['get', 'strokeWidth'], 2],
						],
						'circle-stroke-color': [
							'case',
							['==', ['get', 'active'], true],
							'#93c5fd',
							['coalesce', ['get', 'strokeColor'], '#fff'],
						],
						'circle-opacity': ['case', hasNonCircleMarkerShapeFilter(), 0, 1],
						'circle-stroke-opacity': ['case', hasNonCircleMarkerShapeFilter(), 0, 1],
					},
				})
			}

			// 5a0. Shaped point marker backing layer (square / rect SDF shapes)
			if (!this.map.getLayer(this.LAYER_POINT_MARKER)) {
				this.map.addLayer({
					id: this.LAYER_POINT_MARKER,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['any', ['==', ['geometry-type'], 'Point'], ['==', ['geometry-type'], 'MultiPoint']],
						['==', ['get', 'meta'], 'feature'],
						['!=', ['get', 'featureType'], 'annotation'],
						hasShapedMarkerBackingFilter(),
					],
					layout: {
						'icon-image': markerShapeImageExpression(),
						'icon-size': markerShapeSizeExpression({ activeBoost: true }),
						'icon-rotate': pointIconRotationExpression(),
						'icon-rotation-alignment': 'map',
						'icon-allow-overlap': true,
						'icon-ignore-placement': true,
					},
					paint: {
						'icon-color': [
							'case',
							['==', ['get', 'active'], true],
							'#1d4ed8',
							['coalesce', ['get', 'color'], '#3bb2d0'],
						],
						'icon-halo-color': [
							'case',
							['==', ['get', 'active'], true],
							'#93c5fd',
							['coalesce', ['get', 'strokeColor'], '#fff'],
						],
						'icon-halo-width': [
							'case',
							['==', ['get', 'active'], true],
							3,
							['coalesce', ['get', 'strokeWidth'], 2],
						],
					},
				})
			}

			// 5a. Point icon layer — points whose `displayIcon` style property is
			// set render an SDF glyph automatically contrasted against `color`
			// on top of the circle layer's color-filled disc + strokeColor ring.
			// Unknown/unregistered icon ids resolve to the always-registered
			// fallback marker via the `coalesce`/`image` expression, so a point
			// can never silently vanish (see icons/registerDisplayIconImages.ts).
			if (!this.map.getLayer(this.LAYER_POINT_ICON)) {
				this.map.addLayer({
					id: this.LAYER_POINT_ICON,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['any', ['==', ['geometry-type'], 'Point'], ['==', ['geometry-type'], 'MultiPoint']],
						['==', ['get', 'meta'], 'feature'],
						['!=', ['get', 'featureType'], 'annotation'],
						hasDisplayIconFilter(),
					],
					layout: {
						'icon-image': displayIconImageExpression(),
						'icon-size': displayIconSizeExpression({ activeBoost: true }),
						'icon-rotate': pointIconRotationExpression(),
						'icon-rotation-alignment': 'map',
						'icon-allow-overlap': true,
						'icon-ignore-placement': true,
					},
					paint: {
						// Active glyphs go white on backed shapes; unbacked (`markerShape: 'none'`)
						// glyphs tint directly to `color` with an adaptive contrast halo.
						'icon-color': pointIconColorExpression({
							activeColor: '#ffffff',
							noBackdropActiveColor: '#1d4ed8',
							defaultColor: '#3bb2d0',
						}),
						'icon-halo-color': pointIconHaloColorExpression({
							defaultColor: '#3bb2d0',
							noBackdropActiveColor: '#1d4ed8',
						}),
						'icon-halo-width': pointIconHaloWidthExpression(),
					},
				})
			}

			// 5a2. Sibling non-SDF (full-color RGBA) custom icon layer for Phase 2
			// `emoji:<shortcode>` and `blossom:<sha256>` icons so full-color bitmaps
			// never share a MapLibre symbol buffer with SDF glyphs.
			if (!this.map.getLayer(this.LAYER_POINT_ICON_COLOR)) {
				this.map.addLayer({
					id: this.LAYER_POINT_ICON_COLOR,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['any', ['==', ['geometry-type'], 'Point'], ['==', ['geometry-type'], 'MultiPoint']],
						['==', ['get', 'meta'], 'feature'],
						['!=', ['get', 'featureType'], 'annotation'],
						hasCustomDisplayIconFilter(),
					],
					layout: {
						'icon-image': customColorIconImageExpression(),
						'icon-size': displayIconSizeExpression({ activeBoost: true }),
						'icon-rotate': pointIconRotationExpression(),
						'icon-rotation-alignment': 'map',
						'icon-allow-overlap': true,
						'icon-ignore-placement': true,
					},
				})
			}

			// 5b. Annotation anchor layer (small circle for click/drag interaction)
			if (!this.map.getLayer(this.LAYER_ANNOTATION_ANCHOR)) {
				this.map.addLayer({
					id: this.LAYER_ANNOTATION_ANCHOR,
					type: 'circle',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['==', ['geometry-type'], 'Point'],
						['==', ['get', 'meta'], 'feature'],
						['==', ['get', 'featureType'], 'annotation'],
					],
					paint: {
						'circle-radius': ['case', ['==', ['get', 'active'], true], 6, 4],
						'circle-color': [
							'case',
							['==', ['get', 'active'], true],
							'#1d4ed8',
							'#f59e0b', // Amber color for annotations
						],
						'circle-stroke-width': 2,
						'circle-stroke-color': '#fff',
					},
				})
			}

			// 5c. Annotation text layer (symbol layer for text annotations)
			const annotationTextFont = this.getDefaultTextFontStack()
			if (!this.map.getLayer(this.LAYER_ANNOTATION)) {
				this.map.addLayer({
					id: this.LAYER_ANNOTATION,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['==', ['geometry-type'], 'Point'],
						['==', ['get', 'meta'], 'feature'],
						['==', ['get', 'featureType'], 'annotation'],
					],
					layout: {
						'text-field': ['coalesce', ['get', 'text'], 'Annotation'],
						'text-font': annotationTextFont,
						'text-size': ['coalesce', ['get', 'textFontSize'], 14],
						'text-anchor': 'top',
						'text-offset': [0, 0.8],
						'text-allow-overlap': true,
						'text-ignore-placement': true,
					},
					paint: {
						'text-color': [
							'case',
							['==', ['get', 'active'], true],
							'#1d4ed8',
							['coalesce', ['get', 'textColor'], '#1f2937'],
						],
						'text-halo-color': [
							'case',
							['==', ['get', 'active'], true],
							'#93c5fd',
							['coalesce', ['get', 'textHaloColor'], '#ffffff'],
						],
						'text-halo-width': ['coalesce', ['get', 'textHaloWidth'], 1.5],
					},
				})
			}

			// 5d. Feature label layer (for non-annotation features with labels)
			if (!this.map.getLayer(this.LAYER_LABEL)) {
				this.map.addLayer({
					id: this.LAYER_LABEL,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: [
						'all',
						['==', ['get', 'meta'], 'feature'],
						['!=', ['get', 'featureType'], 'annotation'],
						['has', 'label'],
						['!=', ['geometry-type'], 'LineString'],
						['!=', ['geometry-type'], 'MultiLineString'],
					],
					layout: {
						'text-field': ['get', 'label'],
						'text-font': annotationTextFont,
						'text-size': 12,
						// Point labels hang below the marker (clearing the icon disc)
						// so the glyph stays readable; line/polygon labels stay centered.
						'text-anchor': pointLabelAnchorExpression(),
						'text-radial-offset': pointLabelRadialOffsetExpression(12),
						'text-allow-overlap': false,
						'text-ignore-placement': false,
					},
					paint: {
						'text-color': '#374151',
						'text-halo-color': '#ffffff',
						'text-halo-width': 1.5,
					},
				})
			}

			// Line labels need their own layer: point placement anchors text at the
			// first coordinate, while line-center follows and centers on the path.
			if (!this.map.getLayer(this.LAYER_LINE_LABEL)) {
				this.map.addLayer({
					id: this.LAYER_LINE_LABEL,
					type: 'symbol',
					source: this.SOURCE_ID,
					filter: lineCenterLabelFilter([['==', ['get', 'meta'], 'feature']]),
					layout: {
						'symbol-placement': 'line-center',
						'text-field': ['get', 'label'],
						'text-font': annotationTextFont,
						'text-size': 12,
						'text-rotation-alignment': 'map',
						'text-keep-upright': true,
						'text-allow-overlap': true,
						'text-ignore-placement': true,
					},
					paint: {
						'text-color': '#374151',
						'text-halo-color': '#ffffff',
						'text-halo-width': 1.5,
					},
				})
			}

			// Curved repeated inline line labels (`labelPlacement: 'line'` — isobars,
			// elevation contours, river/corridor names).
			const inlineLineLabelLayerIds = {
				dense: this.LAYER_LINE_LABEL_INLINE_DENSE,
				normal: this.LAYER_LINE_LABEL_INLINE,
				wide: this.LAYER_LINE_LABEL_INLINE_WIDE,
			} as const

			for (const tier of INLINE_LINE_LABEL_TIERS) {
				const layerId = inlineLineLabelLayerIds[tier.id]
				if (!this.map.getLayer(layerId)) {
					this.map.addLayer({
						id: layerId,
						type: 'symbol',
						source: this.SOURCE_ID,
						filter: inlineLineLabelTierFilter(tier.id, [['==', ['get', 'meta'], 'feature']]),
						layout: {
							'symbol-placement': 'line',
							'symbol-spacing': tier.symbolSpacing,
							'text-field': ['get', 'label'],
							'text-font': annotationTextFont,
							'text-size': 12,
							'text-rotation-alignment': 'map',
							'text-pitch-alignment': 'viewport',
							'text-keep-upright': true,
							'text-max-angle': 45,
							'text-padding': 4,
							'text-allow-overlap': false,
							'text-ignore-placement': false,
						},
						paint: {
							'text-color': ['coalesce', ['get', 'textColor'], '#1f2937'],
							'text-halo-color': ['coalesce', ['get', 'textHaloColor'], '#ffffff'],
							'text-halo-width': ['coalesce', ['get', 'textHaloWidth'], 2],
							'text-halo-blur': 0.5,
						},
					})
				}
			}

			// 6. Selection point layer
			if (!this.map.getLayer(this.LAYER_SELECTION_POINT)) {
				this.map.addLayer({
					id: this.LAYER_SELECTION_POINT,
					type: 'circle',
					source: this.SOURCE_SELECTION,
					filter: [
						'any',
						['==', ['geometry-type'], 'Point'],
						['==', ['geometry-type'], 'MultiPoint'],
					],
					paint: {
						'circle-radius': 8,
						'circle-color': '#2563eb',
						'circle-opacity': 0.15,
						'circle-stroke-width': 2,
						'circle-stroke-color': '#2563eb',
					},
				})
			}

			// 7. Gizmo line layer
			if (!this.map.getLayer(this.LAYER_GIZMO_LINE)) {
				this.map.addLayer({
					id: this.LAYER_GIZMO_LINE,
					type: 'line',
					source: this.SOURCE_GIZMO,
					filter: ['==', ['get', 'meta'], 'gizmo-line'],
					paint: {
						'line-color': '#1d4ed8',
						'line-width': 2,
						'line-dasharray': ['literal', [1, 1]],
					},
				})
			}

			// 8. Gizmo center layer
			if (!this.map.getLayer(this.LAYER_GIZMO_CENTER)) {
				this.map.addLayer({
					id: this.LAYER_GIZMO_CENTER,
					type: 'circle',
					source: this.SOURCE_GIZMO,
					filter: ['==', ['get', 'meta'], 'gizmo-center'],
					paint: {
						'circle-radius': 6,
						'circle-color': '#1d4ed8',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#93c5fd',
					},
				})
			}

			// 9. Gizmo rotate handle layer
			if (!this.map.getLayer(this.LAYER_GIZMO_ROTATE)) {
				this.map.addLayer({
					id: this.LAYER_GIZMO_ROTATE,
					type: 'circle',
					source: this.SOURCE_GIZMO,
					filter: ['==', ['get', 'meta'], 'gizmo-rotate'],
					paint: {
						'circle-radius': 11,
						'circle-color': '#f97316',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#1d4ed8',
					},
				})
			}

			// 10. Gizmo move handle layer
			if (!this.map.getLayer(this.LAYER_GIZMO_MOVE)) {
				this.map.addLayer({
					id: this.LAYER_GIZMO_MOVE,
					type: 'circle',
					source: this.SOURCE_GIZMO,
					filter: ['==', ['get', 'meta'], 'gizmo-move'],
					paint: {
						'circle-radius': 11,
						'circle-color': '#22c55e',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#166534',
					},
				})
			}

			// 10a. Gizmo scale handle layer
			if (!this.map.getLayer(this.LAYER_GIZMO_SCALE)) {
				this.map.addLayer({
					id: this.LAYER_GIZMO_SCALE,
					type: 'circle',
					source: this.SOURCE_GIZMO,
					filter: ['==', ['get', 'meta'], 'gizmo-scale'],
					paint: {
						'circle-radius': 11,
						'circle-color': '#a855f7',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#581c87',
					},
				})
			}

			if (!this.map.getLayer(this.LAYER_GIZMO_ICONS)) {
				this.map.addLayer({
					id: this.LAYER_GIZMO_ICONS,
					type: 'symbol',
					source: this.SOURCE_GIZMO,
					filter: [
						'any',
						['==', ['get', 'meta'], 'gizmo-rotate'],
						['==', ['get', 'meta'], 'gizmo-move'],
						['==', ['get', 'meta'], 'gizmo-scale'],
					],
					layout: {
						'icon-image': [
							'match',
							['get', 'meta'],
							'gizmo-rotate',
							GIZMO_ROTATE_IMAGE_ID,
							'gizmo-scale',
							GIZMO_SCALE_IMAGE_ID,
							GIZMO_MOVE_IMAGE_ID,
						],
						'icon-size': 0.5,
						'icon-allow-overlap': true,
						'icon-ignore-placement': true,
					},
					paint: {
						'icon-color': '#ffffff',
					},
				})
			}

			// 11. Cursor indicator layer
			if (!this.map.getLayer(this.LAYER_CURSOR)) {
				this.map.addLayer({
					id: this.LAYER_CURSOR,
					type: 'circle',
					source: this.SOURCE_CURSOR,
					paint: {
						'circle-radius': 6,
						'circle-color': '#3b82f6',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#fff',
					},
				})
			}

			// 12. Vertex layer (for edit mode)
			if (!this.map.getLayer(this.LAYER_VERTEX)) {
				this.map.addLayer({
					id: this.LAYER_VERTEX,
					type: 'circle',
					source: this.SOURCE_VERTICES,
					filter: ['==', ['get', 'meta'], 'vertex'],
					paint: {
						'circle-radius': ['case', ['==', ['get', 'selected'], true], 7, 5],
						'circle-color': [
							'case',
							['==', ['get', 'selected'], true],
							'#ef4444', // Red for selected
							'#fbb03b', // Orange for normal
						],
						'circle-stroke-width': ['case', ['==', ['get', 'selected'], true], 3, 2],
						'circle-stroke-color': '#fff',
					},
				})
			}

			// 13. Midpoint layer (for edit mode)
			if (!this.map.getLayer(this.LAYER_MIDPOINT)) {
				this.map.addLayer({
					id: this.LAYER_MIDPOINT,
					type: 'circle',
					source: this.SOURCE_VERTICES,
					filter: ['==', ['get', 'meta'], 'midpoint'],
					paint: {
						'circle-radius': 4,
						'circle-color': '#fff',
						'circle-stroke-width': 2,
						'circle-stroke-color': '#fbb03b',
					},
				})
			}

			// 14. Selection box layer (last so it renders on top during box selection)
			if (!this.map.getLayer(this.LAYER_SELECTION_BOX)) {
				this.map.addLayer({
					id: this.LAYER_SELECTION_BOX,
					type: 'fill',
					source: this.SOURCE_SELECTION_BOX,
					paint: {
						'fill-color': '#93c5fd',
						'fill-opacity': 0.15,
						'fill-outline-color': '#2563eb',
					},
				})
			}
		} catch (error) {
			console.warn('Failed to setup geo editor layers:', error)
		}
	}

	removeLayers(): void {
		try {
			// Remove layers in reverse order
			if (this.map.getLayer(this.LAYER_SELECTION_BOX))
				this.map.removeLayer(this.LAYER_SELECTION_BOX)
			if (this.map.getLayer(this.LAYER_MIDPOINT)) this.map.removeLayer(this.LAYER_MIDPOINT)
			if (this.map.getLayer(this.LAYER_VERTEX)) this.map.removeLayer(this.LAYER_VERTEX)
			if (this.map.getLayer(this.LAYER_CURSOR)) this.map.removeLayer(this.LAYER_CURSOR)
			if (this.map.getLayer(this.LAYER_GIZMO_ICONS)) this.map.removeLayer(this.LAYER_GIZMO_ICONS)
			if (this.map.getLayer(this.LAYER_GIZMO_SCALE)) this.map.removeLayer(this.LAYER_GIZMO_SCALE)
			if (this.map.getLayer(this.LAYER_GIZMO_MOVE)) this.map.removeLayer(this.LAYER_GIZMO_MOVE)
			if (this.map.getLayer(this.LAYER_GIZMO_ROTATE)) this.map.removeLayer(this.LAYER_GIZMO_ROTATE)
			if (this.map.getLayer(this.LAYER_GIZMO_CENTER)) this.map.removeLayer(this.LAYER_GIZMO_CENTER)
			if (this.map.getLayer(this.LAYER_GIZMO_LINE)) this.map.removeLayer(this.LAYER_GIZMO_LINE)
			if (this.map.getLayer(this.LAYER_SELECTION_POINT))
				this.map.removeLayer(this.LAYER_SELECTION_POINT)
			if (this.map.getLayer(this.LAYER_LINE_LABEL_INLINE_WIDE))
				this.map.removeLayer(this.LAYER_LINE_LABEL_INLINE_WIDE)
			if (this.map.getLayer(this.LAYER_LINE_LABEL_INLINE))
				this.map.removeLayer(this.LAYER_LINE_LABEL_INLINE)
			if (this.map.getLayer(this.LAYER_LINE_LABEL_INLINE_DENSE))
				this.map.removeLayer(this.LAYER_LINE_LABEL_INLINE_DENSE)
			if (this.map.getLayer(this.LAYER_LINE_LABEL)) this.map.removeLayer(this.LAYER_LINE_LABEL)
			if (this.map.getLayer(this.LAYER_LABEL)) this.map.removeLayer(this.LAYER_LABEL)
			if (this.map.getLayer(this.LAYER_ANNOTATION)) this.map.removeLayer(this.LAYER_ANNOTATION)
			if (this.map.getLayer(this.LAYER_ANNOTATION_ANCHOR))
				this.map.removeLayer(this.LAYER_ANNOTATION_ANCHOR)
			if (this.map.getLayer(this.LAYER_POINT_ICON_COLOR))
				this.map.removeLayer(this.LAYER_POINT_ICON_COLOR)
			if (this.map.getLayer(this.LAYER_POINT_ICON)) this.map.removeLayer(this.LAYER_POINT_ICON)
			if (this.map.getLayer(this.LAYER_POINT_MARKER)) this.map.removeLayer(this.LAYER_POINT_MARKER)
			if (this.map.getLayer(this.LAYER_POINT)) this.map.removeLayer(this.LAYER_POINT)
			if (this.map.getLayer(this.LAYER_SELECTION_LINE))
				this.map.removeLayer(this.LAYER_SELECTION_LINE)
			if (this.map.getLayer(this.LAYER_LINE_ARROW)) this.map.removeLayer(this.LAYER_LINE_ARROW)
			if (this.map.getLayer(this.LAYER_LINE_SYMBOL_PAIR))
				this.map.removeLayer(this.LAYER_LINE_SYMBOL_PAIR)
			if (this.map.getLayer(this.LAYER_LINE_SYMBOL_WIDE))
				this.map.removeLayer(this.LAYER_LINE_SYMBOL_WIDE)
			if (this.map.getLayer(this.LAYER_LINE_SYMBOL)) this.map.removeLayer(this.LAYER_LINE_SYMBOL)
			if (this.map.getLayer(this.LAYER_LINE_SYMBOL_DENSE))
				this.map.removeLayer(this.LAYER_LINE_SYMBOL_DENSE)
			if (this.map.getLayer(this.LAYER_LINE_DOTTED)) this.map.removeLayer(this.LAYER_LINE_DOTTED)
			if (this.map.getLayer(this.LAYER_LINE_DASHED)) this.map.removeLayer(this.LAYER_LINE_DASHED)
			if (this.map.getLayer(this.LAYER_LINE)) this.map.removeLayer(this.LAYER_LINE)
			if (this.map.getLayer(this.LAYER_SELECTION_FILL))
				this.map.removeLayer(this.LAYER_SELECTION_FILL)
			if (this.map.getLayer(this.LAYER_FILL_PATTERN)) this.map.removeLayer(this.LAYER_FILL_PATTERN)
			if (this.map.getLayer(this.LAYER_FILL)) this.map.removeLayer(this.LAYER_FILL)

			// Remove sources
			if (this.map.getSource(this.SOURCE_ID)) this.map.removeSource(this.SOURCE_ID)
			if (this.map.getSource(this.SOURCE_VERTICES)) this.map.removeSource(this.SOURCE_VERTICES)
			if (this.map.getSource(this.SOURCE_SELECTION)) this.map.removeSource(this.SOURCE_SELECTION)
			if (this.map.getSource(this.SOURCE_SELECTION_BOX))
				this.map.removeSource(this.SOURCE_SELECTION_BOX)
			if (this.map.getSource(this.SOURCE_CURSOR)) this.map.removeSource(this.SOURCE_CURSOR)
			if (this.map.getSource(this.SOURCE_GIZMO)) this.map.removeSource(this.SOURCE_GIZMO)
		} catch {
			// Map may have been removed during source switch
		}
	}
}
