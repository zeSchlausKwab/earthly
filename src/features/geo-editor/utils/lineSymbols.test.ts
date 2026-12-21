import { describe, expect, test } from 'bun:test'
import {
	type StylePropertySpecification,
	expression,
	featureFilter,
	latest,
	validateStyleMin,
} from '@maplibre/maplibre-gl-style-spec'
import type { Feature, LineString, MultiLineString } from 'geojson'
import { PRESENTATION_PROPERTY_KEYS } from '../map-presentation/ids'
import type { LineSymbolStyle } from '../types/styleProperties'
import {
	INLINE_LINE_LABEL_TIERS,
	LINE_SYMBOL_TIERS,
	type LineSymbolTierId,
	collectLineSymbolFeatures,
	collectRequiredLineSymbolImageIds,
	inlineLineLabelTierFilter,
	lineCenterLabelFilter,
	lineSymbolColorExpression,
	lineSymbolHaloColorExpression,
	lineSymbolImageExpression,
	lineSymbolOffsetExpression,
	lineSymbolSizeExpression,
	lineSymbolTierFilter,
	normalizeLineSymbolStyle,
	projectLineSymbolFeatures,
	resolveInlineLineLabelTier,
	resolveLineSymbolImageId,
	resolveLineSymbolTier,
} from './lineSymbols'

describe('lineSymbol normalization and image resolution', () => {
	test('normalizes valid styles and rejects malformed inputs', () => {
		expect(normalizeLineSymbolStyle(null)).toBeNull()
		expect(normalizeLineSymbolStyle('triangle')).toBeNull()
		expect(normalizeLineSymbolStyle({})).toBeNull()
		expect(normalizeLineSymbolStyle({ icon: '  ' })).toBeNull()
		expect(
			normalizeLineSymbolStyle({
				icon: 'triangle',
				side: 'right',
				spacingPx: 28,
				alternateIcon: 'semicircle',
				size: 1.2,
			}),
		).toEqual({
			icon: 'triangle',
			spacingPx: 28,
			side: 'right',
			alternateIcon: 'semicircle',
			size: 1.2,
		})
	})

	test('resolves single, sided, alternating pair, and Lucide image IDs identically to MapLibre expression', () => {
		const cases = [
			{ icon: 'triangle', side: 'right' as const },
			{ icon: 'semicircle', side: 'left' as const },
			{ icon: 'triangle', alternateIcon: 'semicircle', side: 'right' as const },
			{ icon: 'earthly:stamp:chevron', side: 'center' as const },
			{ icon: 'tick', side: 'center' as const },
			{ icon: 'cross', side: 'center' as const },
			{ icon: 'lucide:anchor', side: 'right' as const },
		]

		const compiled = expression.createExpression(
			lineSymbolImageExpression(),
			'layers[0].layout.icon-image',
			latest.layout_symbol['icon-image'] as unknown as StylePropertySpecification,
		)
		expect(compiled.result).toBe('success')

		for (const style of cases) {
			const expected = resolveLineSymbolImageId(style)
			if (compiled.result === 'success') {
				const evaluated = compiled.value.evaluate(
					{ zoom: 10 },
					{ type: 2, properties: { lineSymbol: style } },
					{},
					undefined,
					[],
				) as { name?: string }
				expect(evaluated?.name).toBe(expected)
			}
		}

		expect(resolveLineSymbolImageId({ icon: 'triangle', side: 'right' })).toBe(
			'earthly:stamp:triangle:right',
		)
		expect(
			resolveLineSymbolImageId({ icon: 'triangle', alternateIcon: 'semicircle', side: 'right' }),
		).toBe('earthly:stamp-pair:triangle:semicircle:right')
		expect(resolveLineSymbolImageId({ icon: 'lucide:anchor', side: 'right' })).toBe('lucide:anchor')
	})

	test('collectRequiredLineSymbolImageIds extracts deduplicated stamp IDs from features', () => {
		const features: Feature[] = [
			{
				type: 'Feature',
				geometry: {
					type: 'LineString',
					coordinates: [
						[0, 0],
						[1, 0],
					],
				},
				properties: { lineSymbol: { icon: 'triangle', side: 'right' } },
			},
			{
				type: 'Feature',
				geometry: {
					type: 'LineString',
					coordinates: [
						[0, 1],
						[1, 1],
					],
				},
				properties: {
					lineSymbol: { icon: 'triangle', alternateIcon: 'semicircle', side: 'right' },
				},
			},
		]
		expect(collectRequiredLineSymbolImageIds(features)).toEqual([
			'earthly:stamp:triangle:right',
			'earthly:stamp-pair:triangle:semicircle:right',
		])
	})
})

describe('MapLibre filter partitions and expressions', () => {
	test('lineSymbolTierFilter partitions every valid lineSymbol into exactly one tier', () => {
		const compiledTiers = LINE_SYMBOL_TIERS.map((tier) => ({
			id: tier.id,
			fn: featureFilter(lineSymbolTierFilter(tier.id), `layers[${tier.id}].filter`),
		}))

		const samples: Array<{
			label: string
			props: { lineSymbol: LineSymbolStyle }
			expected: LineSymbolTierId
		}> = [
			{
				label: 'dense trench',
				props: { lineSymbol: { icon: 'tick', spacingPx: 16 } },
				expected: 'dense',
			},
			{
				label: 'default cold front',
				props: { lineSymbol: { icon: 'triangle', side: 'right' } },
				expected: 'normal',
			},
			{
				label: 'wide chevron corridor',
				props: { lineSymbol: { icon: 'chevron', spacingPx: 64 } },
				expected: 'wide',
			},
			{
				label: 'occluded weather front pair',
				props: {
					lineSymbol: {
						icon: 'triangle',
						alternateIcon: 'semicircle',
						side: 'right',
						spacingPx: 28,
					},
				},
				expected: 'pair',
			},
		]

		for (const sample of samples) {
			const matched = compiledTiers
				.filter((tier) => tier.fn.filter({ zoom: 10 }, { type: 2, properties: sample.props }))
				.map((tier) => tier.id)
			expect(matched).toEqual([sample.expected])
			expect(resolveLineSymbolTier(sample.props.lineSymbol)).toBe(sample.expected)
		}

		// Plain lines and non-line geometries match zero tiers.
		for (const tier of compiledTiers) {
			expect(tier.fn.filter({ zoom: 10 }, { type: 2, properties: {} })).toBe(false)
			expect(
				tier.fn.filter({ zoom: 10 }, { type: 3, properties: { lineSymbol: { icon: 'triangle' } } }),
			).toBe(false)
		}
	})

	test('lineSymbolHaloColorExpression adapts contrast to stroke luminance with MapLibre-safe variable names', () => {
		const expr = lineSymbolHaloColorExpression({ defaultColor: '#1d4ed8' })
		const variableNames: string[] = []
		const visit = (value: unknown): void => {
			if (!Array.isArray(value)) return
			if ((value[0] === 'let' || value[0] === 'var') && typeof value[1] === 'string') {
				variableNames.push(value[1])
			}
			for (const child of value) visit(child)
		}
		visit(expr)
		expect(variableNames.length).toBeGreaterThan(0)
		expect(variableNames.every((name) => /^[A-Za-z0-9_]+$/u.test(name))).toBe(true)

		const compiled = expression.createExpression(
			expr,
			'layers[0].paint.icon-halo-color',
			latest.paint_symbol['icon-halo-color'] as unknown as StylePropertySpecification,
		)
		expect(compiled.result).toBe('success')
		if (compiled.result === 'success') {
			// Dark/saturated cold-front blue gets crisp white halo.
			const blueHalo = compiled.value.evaluate(
				{ zoom: 10 },
				{ type: 2, properties: { strokeColor: '#2563eb' } },
				{},
				undefined,
				[],
			) as { r: number; g: number; b: number; a: number }
			expect(blueHalo.r).toBeCloseTo(0.92, 2)
			expect(blueHalo.a).toBeCloseTo(0.92, 2)
			// Bright yellow tactical line gets dark slate halo.
			const yellowHalo = compiled.value.evaluate(
				{ zoom: 10 },
				{ type: 2, properties: { strokeColor: '#fde047' } },
				{},
				undefined,
				[],
			) as { r: number; g: number; b: number; a: number }
			expect(yellowHalo.r).toBeLessThan(0.15)
			expect(yellowHalo.a).toBeCloseTo(0.88, 2)
		}
	})

	test('inlineLineLabelTierFilter and lineCenterLabelFilter cleanly partition line labels', () => {
		const centerFn = featureFilter(lineCenterLabelFilter(), 'layers[center].filter')
		const inlineFns = INLINE_LINE_LABEL_TIERS.map((tier) => ({
			id: tier.id,
			fn: featureFilter(inlineLineLabelTierFilter(tier.id), `layers[inline-${tier.id}].filter`),
		}))

		// Default / centroid line label matches ONLY line-center.
		expect(centerFn.filter({ zoom: 10 }, { type: 2, properties: { label: '145 m' } })).toBe(true)
		expect(
			inlineFns.some((tier) =>
				tier.fn.filter({ zoom: 10 }, { type: 2, properties: { label: '145 m' } }),
			),
		).toBe(false)

		// Inline isobar labels match ONLY their spacing tier, never line-center.
		for (const [spacingPx, expected] of [
			[120, 'dense'],
			[undefined, 'normal'],
			[220, 'normal'],
			[380, 'wide'],
		] as const) {
			const props =
				spacingPx === undefined
					? { label: '1012 hPa', labelPlacement: 'line' }
					: { label: '1012 hPa', labelPlacement: 'line', labelSpacingPx: spacingPx }
			expect(centerFn.filter({ zoom: 10 }, { type: 2, properties: props })).toBe(false)
			const matched = inlineFns
				.filter((tier) => tier.fn.filter({ zoom: 10 }, { type: 2, properties: props }))
				.map((tier) => tier.id)
			expect(matched).toEqual([expected])
			expect(resolveInlineLineLabelTier(spacingPx)).toBe(expected)
		}
	})

	test('full lineSymbol layer bundle validates with zero MapLibre style-spec errors', () => {
		const errors = validateStyleMin({
			version: 8,
			sources: {
				s: { type: 'geojson', data: { type: 'FeatureCollection', features: [] } },
			},
			layers: LINE_SYMBOL_TIERS.map((tier) => ({
				id: `line-symbol-${tier.id}`,
				type: 'symbol',
				source: 's',
				filter: lineSymbolTierFilter(tier.id),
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
					'icon-color': lineSymbolColorExpression({ activeColor: '#1d4ed8' }),
					'icon-halo-color': lineSymbolHaloColorExpression({ activeColor: '#1d4ed8' }),
					'icon-halo-width': 1.2,
				},
			})),
		})
		expect(errors).toEqual([])
	})
})

describe('projectLineSymbolFeatures geodesic point sampler', () => {
	test('projects alternating weather-front symbols with accurate bearing and side offset', () => {
		const occludedFront: Feature<LineString> = {
			type: 'Feature',
			id: 'front-1',
			geometry: {
				type: 'LineString',
				coordinates: [
					[0, 0],
					[0.05, 0],
				],
			},
			properties: {
				strokeColor: '#7c3aed',
				lineSymbol: {
					icon: 'triangle',
					alternateIcon: 'semicircle',
					side: 'right',
					size: 1.1,
				},
				[PRESENTATION_PROPERTY_KEYS.renderId]: 'pres:front-1',
				[PRESENTATION_PROPERTY_KEYS.carrierId]: 'story',
				[PRESENTATION_PROPERTY_KEYS.layerId]: 'fronts',
				[PRESENTATION_PROPERTY_KEYS.source]: '37515:a:b',
				[PRESENTATION_PROPERTY_KEYS.sourceFeatureId]: 'front-1',
				[PRESENTATION_PROPERTY_KEYS.occurrence]: 0,
			},
		}

		const points = projectLineSymbolFeatures(occludedFront, {
			spacingMeters: 1000,
			sideOffsetMeters: 50,
		})
		expect(points.length).toBeGreaterThanOrEqual(4)
		expect(points[0]?.properties.symbolImageId).toBe('earthly:stamp:triangle:right')
		expect(points[1]?.properties.symbolImageId).toBe('earthly:stamp:semicircle:right')
		expect(points[2]?.properties.symbolImageId).toBe('earthly:stamp:triangle:right')
		// Eastward line has bearing ≈ 90° and right side shifts slightly south (lat < 0).
		expect(points[0]?.properties.symbolBearing).toBeCloseTo(90, 0)
		expect(points[0]?.geometry.coordinates[1]).toBeLessThan(0)
		expect(points[0]?.properties[PRESENTATION_PROPERTY_KEYS.renderId]).toBe(
			'pres:front-1:line-symbol:0:0',
		)
	})

	test('handles MultiLineString and skips features without lineSymbol', () => {
		const multi: Feature<MultiLineString> = {
			type: 'Feature',
			id: 'trenches',
			geometry: {
				type: 'MultiLineString',
				coordinates: [
					[
						[0, 0],
						[0, 0.02],
					],
					[
						[0.01, 0],
						[0.01, 0.02],
					],
				],
			},
			properties: { lineSymbol: { icon: 'tick' } },
		}
		const plain: Feature<LineString> = {
			type: 'Feature',
			id: 'plain',
			geometry: {
				type: 'LineString',
				coordinates: [
					[0, 0],
					[0, 0.02],
				],
			},
			properties: {},
		}
		const collected = collectLineSymbolFeatures([multi, plain], { spacingMeters: 1000 })
		expect(collected.length).toBeGreaterThanOrEqual(4)
		expect(collected.every((f) => f.properties.symbolImageId === 'earthly:stamp:tick')).toBe(true)
	})
})
