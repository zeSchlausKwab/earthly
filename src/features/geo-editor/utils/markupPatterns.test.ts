import { describe, expect, test } from 'bun:test'
import {
	type StylePropertySpecification,
	expression,
	latest,
	validateStyleMin,
} from '@maplibre/maplibre-gl-style-spec'
import type { Feature } from 'geojson'
import type { Map as MapLibreMap } from 'maplibre-gl'
import { BUILTIN_LINE_STAMP_IDS, LINE_SYMBOL_SIDES } from '../types/styleProperties'
import {
	MARKER_RECT_IMAGE_ID,
	MARKER_RECT_RASTER_HEIGHT_PX,
	MARKER_RECT_RASTER_WIDTH_PX,
	MARKER_SQUARE_IMAGE_ID,
	MARKER_SQUARE_RASTER_PX,
	MARKUP_PIXEL_RATIO,
	PATTERN_TILE_RASTER_PX,
	PROCEDURAL_FILL_PATTERNS,
	STAMP_PAIR_HALF_OFFSET_RASTER_PX,
	STAMP_PAIR_RASTER_HEIGHT_PX,
	STAMP_PAIR_RASTER_WIDTH_PX,
	STAMP_SINGLE_RASTER_PX,
	fillPatternImageExpression,
	formatBuiltinStampImageId,
	formatMarkupPatternImageId,
	formatStampPairImageId,
	generateFillPatternImage,
	generateLineStampPairSdfImage,
	generateLineStampSdfImage,
	generateMarkerShapeSdfImage,
	handleMissingMarkupImage,
	hasProceduralFillPatternFilter,
	parseColorToRgb,
	parseMarkupPatternImageId,
	parseMarkupStampImageId,
	patternAwareBaseFillOpacityExpression,
	quantizePatternAlphaBucket,
	registerFeatureFillPatterns,
	registerMarkupImages,
	type MarkupRasterImage,
} from './markupPatterns'

function pixelAlpha(image: MarkupRasterImage, x: number, y: number): number {
	return image.data[(y * image.width + x) * 4 + 3] ?? 0
}

function pixelRgba(
	image: MarkupRasterImage,
	x: number,
	y: number,
): [number, number, number, number] {
	const offset = (y * image.width + x) * 4
	return [
		image.data[offset] ?? 0,
		image.data[offset + 1] ?? 0,
		image.data[offset + 2] ?? 0,
		image.data[offset + 3] ?? 0,
	]
}

function createFakeMap() {
	const images = new Map<
		string,
		{ data: MarkupRasterImage; options?: { pixelRatio?: number; sdf?: boolean } }
	>()
	const map = {
		hasImage: (id: string) => images.has(id),
		addImage: (
			id: string,
			data: MarkupRasterImage,
			options?: { pixelRatio?: number; sdf?: boolean },
		) => {
			if (images.has(id)) throw new Error(`Duplicate image ${id}`)
			images.set(id, { data, options })
		},
	} as unknown as MapLibreMap
	return { map, images }
}

describe('markup pattern IDs and color parsing', () => {
	test('formats and round-trips dynamic fill pattern IDs', () => {
		const id = formatMarkupPatternImageId('hatch', '#DC2626', 0.35)
		expect(id).toBe('earthly:pattern:hatch:#dc2626:35')
		expect(parseMarkupPatternImageId(id)).toEqual({
			kind: 'hatch',
			color: '#dc2626',
			alphaBucket: 35,
		})
		expect(parseMarkupPatternImageId('earthly:pattern:dots:rgb(10, 20, 30):50')).toEqual({
			kind: 'dots',
			color: 'rgb(10, 20, 30)',
			alphaBucket: 50,
		})
		expect(parseMarkupPatternImageId('earthly:pattern:crosshatch:#0f172a')).toEqual({
			kind: 'crosshatch',
			color: '#0f172a',
			alphaBucket: 30,
		})
		expect(parseMarkupPatternImageId('earthly:pattern:solid:#1d4ed8:30')).toBeNull()
		expect(parseMarkupPatternImageId('lucide:anchor')).toBeNull()
	})

	test('quantizes opacity into 5-point buckets cleanly', () => {
		expect(quantizePatternAlphaBucket(0)).toBe(0)
		expect(quantizePatternAlphaBucket(0.15)).toBe(15)
		expect(quantizePatternAlphaBucket(0.32)).toBe(30)
		expect(quantizePatternAlphaBucket(0.33)).toBe(35)
		expect(quantizePatternAlphaBucket(1)).toBe(100)
		expect(quantizePatternAlphaBucket(2.5)).toBe(100)
		expect(quantizePatternAlphaBucket(-0.5)).toBe(0)
		expect(quantizePatternAlphaBucket(undefined, 0.15)).toBe(15)
	})

	test('parses hex, rgb, named, and fallback colors', () => {
		expect(parseColorToRgb('#dc2626')).toEqual([220, 38, 38])
		expect(parseColorToRgb('#f0a')).toEqual([255, 0, 170])
		expect(parseColorToRgb('16a34a')).toEqual([22, 163, 74])
		expect(parseColorToRgb('rgb(12, 34, 56)')).toEqual([12, 34, 56])
		expect(parseColorToRgb('rgba(12, 34, 56, 0.5)')).toEqual([12, 34, 56])
		expect(parseColorToRgb('red')).toEqual([220, 38, 38])
		expect(parseColorToRgb('not-a-color')).toEqual([29, 78, 216])
	})

	test('formats and parses single and paired stamp IDs', () => {
		expect(formatBuiltinStampImageId('triangle')).toBe('earthly:stamp:triangle')
		expect(formatBuiltinStampImageId('triangle', 'right')).toBe('earthly:stamp:triangle:right')
		expect(formatStampPairImageId('triangle', 'semicircle', 'right')).toBe(
			'earthly:stamp-pair:triangle:semicircle:right',
		)
		expect(parseMarkupStampImageId('earthly:stamp:semicircle:left')).toEqual({
			kind: 'single',
			stamp: 'semicircle',
			side: 'left',
		})
		expect(parseMarkupStampImageId('earthly:stamp-pair:triangle:semicircle:right')).toEqual({
			kind: 'pair',
			primary: 'triangle',
			alternate: 'semicircle',
			side: 'right',
		})
		expect(parseMarkupStampImageId('earthly:stamp:unknown')).toBeNull()
	})
})

describe('procedural tileable polygon fill patterns', () => {
	test('generates crisp, tinted, seamlessly periodic tiles for hatch, crosshatch, and dots', () => {
		for (const kind of PROCEDURAL_FILL_PATTERNS) {
			const image = generateFillPatternImage(kind, '#dc2626', 30)
			expect(image.width).toBe(PATTERN_TILE_RASTER_PX)
			expect(image.height).toBe(PATTERN_TILE_RASTER_PX)
			expect(image.data.length).toBe(PATTERN_TILE_RASTER_PX * PATTERN_TILE_RASTER_PX * 4)

			let inkedPixels = 0
			let transparentPixels = 0
			for (let i = 0; i < image.data.length; i += 4) {
				const a = image.data[i + 3] ?? 0
				if (a > 100) {
					inkedPixels += 1
					expect(image.data[i]).toBe(220)
					expect(image.data[i + 1]).toBe(38)
					expect(image.data[i + 2]).toBe(38)
				} else if (a === 0) {
					transparentPixels += 1
				}
			}
			// Every pattern must show both crisp colored ink and clear open space.
			expect(inkedPixels).toBeGreaterThan(60)
			expect(transparentPixels).toBeGreaterThan(200)
		}

		// Dots tile must be strictly symmetric around the two quincunx dot centers (8, 8) and (24, 24).
		const dots = generateFillPatternImage('dots', '#2563eb', 50)
		expect(pixelRgba(dots, 8, 8)[3]).toBeGreaterThan(150)
		expect(pixelRgba(dots, 24, 24)[3]).toBeGreaterThan(150)
		expect(pixelRgba(dots, 8, 24)[3]).toBe(0)

		// Zero alpha bucket renders completely transparent.
		const zero = generateFillPatternImage('hatch', '#dc2626', 0)
		expect(zero.data.every((value) => value === 0)).toBe(true)

		// Default 15% polygon fillOpacity still yields crisp visible hatching.
		const subtle = generateFillPatternImage('hatch', '#1d4ed8', 15)
		const maxAlpha = subtle.data.reduce(
			(max, val, idx) => (idx % 4 === 3 && val > max ? val : max),
			0,
		)
		expect(maxAlpha).toBeGreaterThan(120)
	})

	test('crosshatch has higher coverage than single hatch while staying airy', () => {
		const hatch = generateFillPatternImage('hatch', '#1d4ed8', 40)
		const crosshatch = generateFillPatternImage('crosshatch', '#1d4ed8', 40)
		const countInked = (img: MarkupRasterImage) => {
			let count = 0
			for (let i = 3; i < img.data.length; i += 4) if ((img.data[i] ?? 0) > 64) count += 1
			return count
		}
		expect(countInked(crosshatch)).toBeGreaterThan(countInked(hatch))
		expect(countInked(crosshatch)).toBeLessThan(
			PATTERN_TILE_RASTER_PX * PATTERN_TILE_RASTER_PX * 0.6,
		)
	})
})

describe('analytical SDF geometric stamps and marker shapes', () => {
	test('cold-front triangle and warm-front semicircle sit cleanly on the requested side', () => {
		const center = STAMP_SINGLE_RASTER_PX / 2
		const triRight = generateLineStampSdfImage('triangle', 'right')
		const triLeft = generateLineStampSdfImage('triangle', 'left')
		expect(triRight.width).toBe(STAMP_SINGLE_RASTER_PX)
		expect(triRight.height).toBe(STAMP_SINGLE_RASTER_PX)
		// MapLibre SDF threshold is alpha ≈ 191 (0.75 * 255).
		expect(pixelAlpha(triRight, center, center + 6)).toBeGreaterThan(191)
		expect(pixelAlpha(triRight, center, center - 8)).toBeLessThan(191)
		expect(pixelAlpha(triLeft, center, center - 6)).toBeGreaterThan(191)
		expect(pixelAlpha(triLeft, center, center + 8)).toBeLessThan(191)

		const semiRight = generateLineStampSdfImage('semicircle', 'right')
		const semiLeft = generateLineStampSdfImage('semicircle', 'left')
		expect(pixelAlpha(semiRight, center, center + 5)).toBeGreaterThan(191)
		expect(pixelAlpha(semiRight, center, center - 8)).toBeLessThan(191)
		expect(pixelAlpha(semiLeft, center, center - 5)).toBeGreaterThan(191)
		expect(pixelAlpha(semiLeft, center, center + 8)).toBeLessThan(191)
	})

	test('chevron points forward (+x) on all sides without clipping canvas edges', () => {
		const center = STAMP_SINGLE_RASTER_PX / 2
		for (const side of LINE_SYMBOL_SIDES) {
			const chevron = generateLineStampSdfImage('chevron', side)
			const yShift = side === 'right' ? 10 : side === 'left' ? -10 : 0
			// Tip at (center + 7, center + yShift) must be inside the SDF.
			expect(pixelAlpha(chevron, center + 6, center + yShift)).toBeGreaterThan(191)
			// Canvas border must remain outside the shape so SDF halos never clip.
			expect(pixelAlpha(chevron, 0, 0)).toBe(0)
			expect(pixelAlpha(chevron, chevron.width - 1, chevron.height - 1)).toBe(0)
		}
	})

	test('tick and cross generate crisp symmetric SDFs', () => {
		const center = STAMP_SINGLE_RASTER_PX / 2
		const tickCenter = generateLineStampSdfImage('tick', 'center')
		expect(pixelAlpha(tickCenter, center, center - 8)).toBeGreaterThan(191)
		expect(pixelAlpha(tickCenter, center, center + 8)).toBeGreaterThan(191)
		expect(pixelAlpha(tickCenter, center + 8, center)).toBeLessThan(191)

		const cross = generateLineStampSdfImage('cross', 'center')
		expect(pixelAlpha(cross, center, center)).toBeGreaterThan(191)
		expect(pixelAlpha(cross, center + 6, center + 6)).toBeGreaterThan(191)
		expect(pixelAlpha(cross, center - 6, center + 6)).toBeGreaterThan(191)
	})

	test('paired occluded-front stamp combines triangle and semicircle with clean separation', () => {
		const pair = generateLineStampPairSdfImage('triangle', 'semicircle', 'right')
		expect(pair.width).toBe(STAMP_PAIR_RASTER_WIDTH_PX)
		expect(pair.height).toBe(STAMP_PAIR_RASTER_HEIGHT_PX)
		const cx = pair.width / 2
		const cy = pair.height / 2
		// Primary triangle lobe on left, alternate semicircle lobe on right, clear gap in middle.
		expect(pixelAlpha(pair, cx - STAMP_PAIR_HALF_OFFSET_RASTER_PX, cy + 6)).toBeGreaterThan(191)
		expect(pixelAlpha(pair, cx + STAMP_PAIR_HALF_OFFSET_RASTER_PX, cy + 6)).toBeGreaterThan(191)
		expect(pixelAlpha(pair, cx, cy + 6)).toBeLessThan(191)
	})

	test('square and rect marker shapes have exact aspect ratios and clean SDF margins', () => {
		const square = generateMarkerShapeSdfImage('square')
		expect(square.width).toBe(MARKER_SQUARE_RASTER_PX)
		expect(square.height).toBe(MARKER_SQUARE_RASTER_PX)
		expect(pixelAlpha(square, 48, 48)).toBeGreaterThan(191)
		expect(pixelAlpha(square, 48 + 20, 48)).toBeGreaterThan(191)
		expect(pixelAlpha(square, 48 + 28, 48)).toBeLessThan(191)
		expect(pixelAlpha(square, 0, 0)).toBe(0)

		const rect = generateMarkerShapeSdfImage('rect')
		expect(rect.width).toBe(MARKER_RECT_RASTER_WIDTH_PX)
		expect(rect.height).toBe(MARKER_RECT_RASTER_HEIGHT_PX)
		expect(pixelAlpha(rect, 64 + 32, 48)).toBeGreaterThan(191)
		expect(pixelAlpha(rect, 64, 48 + 32)).toBeLessThan(191)
		expect(pixelAlpha(rect, 0, 0)).toBe(0)
	})
})

describe('MapLibre markup image registration and style expressions', () => {
	test('registerMarkupImages registers stamps, pairs, markers, and default patterns idempotently', () => {
		const { map, images } = createFakeMap()
		registerMarkupImages(map)
		const initialCount = images.size
		expect(initialCount).toBeGreaterThan(50)

		for (const stamp of BUILTIN_LINE_STAMP_IDS) {
			for (const side of LINE_SYMBOL_SIDES) {
				const id = formatBuiltinStampImageId(stamp, side)
				expect(images.get(id)?.options).toEqual({ pixelRatio: MARKUP_PIXEL_RATIO, sdf: true })
			}
		}
		expect(images.get(MARKER_SQUARE_IMAGE_ID)?.options).toEqual({
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf: true,
		})
		expect(images.get(MARKER_RECT_IMAGE_ID)?.options).toEqual({
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf: true,
		})
		expect(images.get('earthly:pattern:hatch:#1d4ed8:30')?.options).toEqual({
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf: false,
		})

		// Second call must be idempotent (no duplicate addImage errors).
		registerMarkupImages(map)
		expect(images.size).toBe(initialCount)
	})

	test('registerFeatureFillPatterns pre-registers custom dataset colors and stamp pairs', () => {
		const { map, images } = createFakeMap()
		const features: Feature[] = [
			{
				type: 'Feature',
				geometry: {
					type: 'Polygon',
					coordinates: [
						[
							[0, 0],
							[1, 0],
							[1, 1],
							[0, 0],
						],
					],
				},
				properties: { fillPattern: 'crosshatch', fillColor: '#0d9488', fillOpacity: 0.4 },
			},
			{
				type: 'Feature',
				geometry: {
					type: 'LineString',
					coordinates: [
						[0, 0],
						[1, 1],
					],
				},
				properties: {
					lineSymbol: { icon: 'chevron', alternateIcon: 'cross', side: 'left' },
				},
			},
		]

		const registered = registerFeatureFillPatterns(map, features, { includeActiveHighlight: true })
		expect(registered).toContain('earthly:pattern:crosshatch:#0d9488:40')
		expect(registered).toContain('earthly:pattern:crosshatch:#fbb03b:40')
		expect(registered).toContain('earthly:stamp-pair:chevron:cross:left')
		expect(images.has('earthly:pattern:crosshatch:#0d9488:40')).toBe(true)
		expect(images.has('earthly:stamp-pair:chevron:cross:left')).toBe(true)
	})

	test('handleMissingMarkupImage resolves dynamic patterns, stamps, pairs, and markers on demand', () => {
		const { map, images } = createFakeMap()
		expect(handleMissingMarkupImage(map, 'earthly:pattern:dots:#14b8a6:45')).toBe(true)
		expect(images.get('earthly:pattern:dots:#14b8a6:45')?.options).toEqual({
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf: false,
		})

		expect(handleMissingMarkupImage(map, 'earthly:stamp-pair:tick:cross:right')).toBe(true)
		expect(images.get('earthly:stamp-pair:tick:cross:right')?.options).toEqual({
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf: true,
		})

		expect(handleMissingMarkupImage(map, MARKER_RECT_IMAGE_ID)).toBe(true)
		expect(images.get(MARKER_RECT_IMAGE_ID)?.options).toEqual({
			pixelRatio: MARKUP_PIXEL_RATIO,
			sdf: true,
		})

		// Unrecognized basemap sprite ids return false so generic handler can run.
		expect(handleMissingMarkupImage(map, 'basemap-shield-11')).toBe(false)
		expect(images.has('basemap-shield-11')).toBe(false)
	})

	test('fillPatternImageExpression matches formatMarkupPatternImageId and passes MapLibre style-spec validation', () => {
		const expr = fillPatternImageExpression({
			defaultColor: '#1d4ed8',
			defaultOpacity: 0.15,
			activeColor: '#fbb03b',
		})
		const compiled = expression.createExpression(
			expr,
			'layers[0].paint.fill-pattern',
			latest.paint_fill['fill-pattern'] as unknown as StylePropertySpecification,
		)
		expect(compiled.result).toBe('success')
		if (compiled.result === 'success') {
			const evaluatedName = (props: Record<string, unknown>) => {
				const result = compiled.value.evaluate(
					{ zoom: 10 },
					{ type: 3, properties: props },
					{},
					undefined,
					[],
				)
				return (result as { name?: string })?.name
			}
			expect(evaluatedName({ fillPattern: 'hatch', fillColor: '#DC2626', fillOpacity: 0.35 })).toBe(
				formatMarkupPatternImageId('hatch', '#DC2626', 0.35, 0.15),
			)
			expect(evaluatedName({ fillPattern: 'dots' })).toBe(
				formatMarkupPatternImageId('dots', '#1d4ed8', undefined, 0.15),
			)
			expect(evaluatedName({ fillPattern: 'crosshatch', fillColor: '#2563eb', active: true })).toBe(
				formatMarkupPatternImageId('crosshatch', '#fbb03b', undefined, 0.15),
			)
		}

		const styleErrors = validateStyleMin({
			version: 8,
			sources: {
				s: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
			},
			layers: [
				{
					id: 'solid',
					type: 'fill',
					source: 's',
					paint: {
						'fill-color': '#1d4ed8',
						'fill-opacity': patternAwareBaseFillOpacityExpression({
							defaultOpacity: 0.15,
							tempOpacity: 0.2,
						}),
					},
				},
				{
					id: 'pattern',
					type: 'fill',
					source: 's',
					filter: ['all', ['==', ['geometry-type'], 'Polygon'], hasProceduralFillPatternFilter()],
					paint: {
						'fill-pattern': expr,
						'fill-opacity': 1,
					},
				},
			],
		})
		expect(styleErrors).toEqual([])
	})
})
