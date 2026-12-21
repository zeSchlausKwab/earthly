import { describe, expect, it } from 'bun:test'
import {
	type StylePropertySpecification,
	expression,
	latest,
} from '@maplibre/maplibre-gl-style-spec'
import {
	BLOSSOM_NAMESPACE,
	BUNDLED_DISPLAY_ICON_IDS,
	CUSTOM_COLOR_ICON_IMAGE_PREFIX,
	DISPLAY_ICON_PROPERTY,
	EMOJI_NAMESPACE,
	FALLBACK_ICON_IMAGE_ID,
	customColorIconImageExpression,
	displayIconColorExpression,
	displayIconDiscRadiusExpression,
	displayIconImageExpression,
	displayIconSizeExpression,
	contrastingDisplayIconColor,
	getDisplayIconSvg,
	hasCustomDisplayIconFilter,
	hasDisplayIconFilter,
	hasNonCircleMarkerShapeFilter,
	hasShapedMarkerBackingFilter,
	isBlossomDisplayIcon,
	isBundledDisplayIcon,
	isCustomDisplayIcon,
	isEmojiDisplayIcon,
	isValidDisplayIcon,
	lucideIconId,
	markerShapeImageExpression,
	markerShapeSizeExpression,
	parseDisplayIcon,
	pointIconColorExpression,
	pointIconHaloColorExpression,
	pointIconHaloWidthExpression,
	pointIconRotationExpression,
	pointLabelAnchorExpression,
	pointLabelRadialOffsetExpression,
	validateDisplayIconValue,
} from './displayIcon'
import { LUCIDE_ICON_NAMES } from './lucideIcons'

describe('displayIcon ids and parsing', () => {
	it('exposes every bundled icon as a lucide:<name> id', () => {
		expect(BUNDLED_DISPLAY_ICON_IDS.length).toBe(LUCIDE_ICON_NAMES.length)
		for (const id of BUNDLED_DISPLAY_ICON_IDS) {
			expect(id).toMatch(/^lucide:[a-z0-9-]+$/)
		}
		expect(BUNDLED_DISPLAY_ICON_IDS).toContain('lucide:anchor')
	})

	it('parseDisplayIcon splits namespace and name on the first colon', () => {
		expect(parseDisplayIcon('lucide:anchor')).toEqual({ namespace: 'lucide', name: 'anchor' })
		expect(parseDisplayIcon('https://example.org/icon.svg')).toEqual({
			namespace: 'https',
			name: '//example.org/icon.svg',
		})
	})

	it('parseDisplayIcon rejects non-strings and malformed ids', () => {
		expect(parseDisplayIcon(undefined)).toBeNull()
		expect(parseDisplayIcon(7)).toBeNull()
		expect(parseDisplayIcon('anchor')).toBeNull()
		expect(parseDisplayIcon(':anchor')).toBeNull()
		expect(parseDisplayIcon('lucide:')).toBeNull()
	})

	it('isBundledDisplayIcon accepts only the bundled set', () => {
		expect(isBundledDisplayIcon('lucide:anchor')).toBe(true)
		expect(isBundledDisplayIcon('lucide:not-a-real-icon')).toBe(false)
		expect(isBundledDisplayIcon('other:anchor')).toBe(false)
		expect(isBundledDisplayIcon(42)).toBe(false)
	})

	it('getDisplayIconSvg returns SVG markup for bundled ids only', () => {
		expect(getDisplayIconSvg(lucideIconId('anchor'))?.startsWith('<svg')).toBe(true)
		expect(getDisplayIconSvg('lucide:not-a-real-icon')).toBeNull()
		expect(getDisplayIconSvg('other:anchor')).toBeNull()
	})

	it('recognizes Phase 2 emoji:<shortcode> and blossom:<64-hex-sha256> custom icon ids', () => {
		const validHash = '0123456789abcdef'.repeat(4)
		expect(EMOJI_NAMESPACE).toBe('emoji')
		expect(BLOSSOM_NAMESPACE).toBe('blossom')

		expect(isEmojiDisplayIcon('emoji:cold_front')).toBe(true)
		expect(isEmojiDisplayIcon('emoji:unit-1')).toBe(true)
		expect(isEmojiDisplayIcon('emoji:UPPER')).toBe(false)
		expect(isEmojiDisplayIcon('emoji:-bad')).toBe(false)
		expect(isEmojiDisplayIcon('emoji:foo:bar')).toBe(false)
		expect(isEmojiDisplayIcon('lucide:anchor')).toBe(false)

		expect(isBlossomDisplayIcon(`blossom:${validHash}`)).toBe(true)
		expect(isBlossomDisplayIcon(`blossom:${validHash.toUpperCase()}`)).toBe(false)
		expect(isBlossomDisplayIcon('blossom:deadbeef')).toBe(false)
		expect(isBlossomDisplayIcon('emoji:cold_front')).toBe(false)

		expect(isCustomDisplayIcon('emoji:cold_front')).toBe(true)
		expect(isCustomDisplayIcon(`blossom:${validHash}`)).toBe(true)
		expect(isCustomDisplayIcon('lucide:anchor')).toBe(false)

		expect(isValidDisplayIcon('lucide:anchor')).toBe(true)
		expect(isValidDisplayIcon('emoji:cold_front')).toBe(true)
		expect(isValidDisplayIcon(`blossom:${validHash}`)).toBe(true)
		expect(isValidDisplayIcon('https://example.org/icon.svg')).toBe(false)
		expect(isValidDisplayIcon('lucide:not-real')).toBe(false)
	})
})

describe('validateDisplayIconValue', () => {
	const validHash = 'a1b2c3d4'.repeat(8)

	it('returns valid bundled, emoji, and blossom ids unchanged', () => {
		expect(validateDisplayIconValue('lucide:anchor')).toBe('lucide:anchor')
		for (const id of BUNDLED_DISPLAY_ICON_IDS) {
			expect(validateDisplayIconValue(id)).toBe(id)
		}
		expect(validateDisplayIconValue('emoji:trench_bunker')).toBe('emoji:trench_bunker')
		expect(validateDisplayIconValue(`blossom:${validHash}`)).toBe(`blossom:${validHash}`)
	})

	it('rejects non-string values with the expected format hint', () => {
		expect(() => validateDisplayIconValue(7)).toThrow(/lucide:anchor/)
		expect(() => validateDisplayIconValue('')).toThrow(/non-empty string/)
	})

	it('rejects foreign namespaces, raw URLs, bad shortcodes, and invalid hashes', () => {
		expect(() => validateDisplayIconValue('https://example.org/icon.svg')).toThrow(
			/Raw icon URLs are not allowed/,
		)
		expect(() => validateDisplayIconValue('data:image/svg+xml,<svg/>')).toThrow(
			/Raw icon URLs are not allowed/,
		)
		expect(() => validateDisplayIconValue('anchor')).toThrow(/lucide:<name>/)
		expect(() => validateDisplayIconValue('emoji:Invalid_Upper')).toThrow(
			/Invalid custom symbol shortcode/,
		)
		expect(() => validateDisplayIconValue('emoji:https://evil.example/a.svg')).toThrow(
			/Invalid custom symbol shortcode/,
		)
		expect(() => validateDisplayIconValue('blossom:not-a-sha256')).toThrow(
			/Invalid Blossom icon hash/,
		)
		expect(() => validateDisplayIconValue(`blossom:${validHash.toUpperCase()}`)).toThrow(
			/Invalid Blossom icon hash/,
		)
	})

	it('rejects unknown lucide names and lists the accepted set', () => {
		expect(() => validateDisplayIconValue('lucide:not-a-real-icon')).toThrow(/Accepted icons:/)
		expect(() => validateDisplayIconValue('lucide:not-a-real-icon')).toThrow(/lucide:anchor/)
	})
})

describe('MapLibre expression builders', () => {
	it('hasDisplayIconFilter tests the canonical property', () => {
		expect(hasDisplayIconFilter()).toEqual(['has', DISPLAY_ICON_PROPERTY])
	})

	it('icon-image bypasses coalesce for custom icons so MapLibre fires styleimagemissing while keeping fallback for bundled/unknown ids', () => {
		expect(CUSTOM_COLOR_ICON_IMAGE_PREFIX).toBe('earthly:rgba:')
		expect(displayIconImageExpression()).toEqual([
			'case',
			hasCustomDisplayIconFilter(),
			['image', ['get', DISPLAY_ICON_PROPERTY]],
			['coalesce', ['image', ['get', DISPLAY_ICON_PROPERTY]], ['image', FALLBACK_ICON_IMAGE_ID]],
		] as unknown as ReturnType<typeof displayIconImageExpression>)
		expect(customColorIconImageExpression()).toEqual([
			'concat',
			CUSTOM_COLOR_ICON_IMAGE_PREFIX,
			['get', DISPLAY_ICON_PROPERTY],
		] as unknown as ReturnType<typeof customColorIconImageExpression>)

		// Compile and evaluate with MapLibre style-spec to prove runtime behavior:
		const filterCompiled = expression.createExpression(
			hasCustomDisplayIconFilter(),
			'layers[0].filter',
			{ type: 'boolean' } as unknown as StylePropertySpecification,
		)
		expect(filterCompiled.result).toBe('success')
		if (filterCompiled.result === 'success') {
			const evalFilter = (properties: Record<string, unknown>) =>
				filterCompiled.value.evaluate({ zoom: 10 }, { type: 1, properties }, {}, undefined, [])
			expect(evalFilter({ displayIcon: 'emoji:radar_station' })).toBe(true)
			expect(evalFilter({ displayIcon: `blossom:${'a'.repeat(64)}` })).toBe(true)
			expect(evalFilter({ displayIcon: 'lucide:anchor' })).toBe(false)
			expect(evalFilter({ displayIcon: 'other:emoji:radar' })).toBe(false)
			expect(evalFilter({})).toBe(false)
			expect(evalFilter({ displayIcon: 123 })).toBe(false)
		}

		const iconImageCompiled = expression.createExpression(
			displayIconImageExpression(),
			'layers[0].layout.icon-image',
			latest.layout_symbol['icon-image'] as unknown as StylePropertySpecification,
		)
		expect(iconImageCompiled.result).toBe('success')
		if (iconImageCompiled.result === 'success') {
			const available = [FALLBACK_ICON_IMAGE_ID, 'lucide:anchor']
			const customEval = iconImageCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { displayIcon: 'emoji:radar_station' } },
				{},
				undefined,
				available,
			) as { name: string; available: boolean }
			expect(customEval.name).toBe('emoji:radar_station')
			expect(customEval.available).toBe(false)

			const blossomEval = iconImageCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { displayIcon: `blossom:${'a'.repeat(64)}` } },
				{},
				undefined,
				available,
			) as { name: string; available: boolean }
			expect(blossomEval.name).toBe(`blossom:${'a'.repeat(64)}`)
			expect(blossomEval.available).toBe(false)

			const bundledEval = iconImageCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { displayIcon: 'lucide:anchor' } },
				{},
				undefined,
				available,
			) as { name: string; available: boolean }
			expect(bundledEval.name).toBe('lucide:anchor')
			expect(bundledEval.available).toBe(true)

			const unknownEval = iconImageCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { displayIcon: 'lucide:not-registered' } },
				{},
				undefined,
				available,
			) as { name: string; available: boolean }
			expect(unknownEval.name).toBe(FALLBACK_ICON_IMAGE_ID)
			expect(unknownEval.available).toBe(true)
		}

		const colorImageCompiled = expression.createExpression(
			customColorIconImageExpression(),
			'layers[1].layout.icon-image',
			latest.layout_symbol['icon-image'] as unknown as StylePropertySpecification,
		)
		expect(colorImageCompiled.result).toBe('success')
		if (colorImageCompiled.result === 'success') {
			const rgbaEval = colorImageCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { displayIcon: 'emoji:storm_badge' } },
				{},
				undefined,
				[FALLBACK_ICON_IMAGE_ID],
			) as { name: string; available: boolean }
			expect(rgbaEval.name).toBe('earthly:rgba:emoji:storm_badge')
			expect(rgbaEval.available).toBe(false)
		}
	})

	// 2.4 px-per-radius-unit ÷ 48 logical glyph px ≈ 0.05.
	const ICON_SIZE_FACTOR = 2.4 / 48

	it('icon-size scales off the radius style property (glyph ≈ 2.4 × radius px)', () => {
		expect(displayIconSizeExpression()).toEqual([
			'*',
			['coalesce', ['get', 'radius'], 6],
			ICON_SIZE_FACTOR,
		])
	})

	it('icon-size active boost wraps the base expression in an active case', () => {
		const base = ['*', ['coalesce', ['get', 'radius'], 6], ICON_SIZE_FACTOR]
		expect(displayIconSizeExpression({ activeBoost: true })).toEqual([
			'case',
			['==', ['get', 'active'], true],
			['*', base, 1.25],
			base,
		])
	})

	it('icon-color derives high contrast from the backing-disc color, independent of its ring', () => {
		const expression = displayIconColorExpression()
		expect(JSON.stringify(expression)).toContain('to-rgba')
		expect(JSON.stringify(expression)).toContain('color')
		expect(JSON.stringify(expression)).not.toContain('strokeColor')
		expect(contrastingDisplayIconColor('#dbeafe')).toBe('#111827')
		expect(contrastingDisplayIconColor('#1e40af')).toBe('#ffffff')
	})

	it('uses MapLibre-safe let/var names in the icon-color expression', () => {
		const variableNames: string[] = []
		const visit = (value: unknown): void => {
			if (!Array.isArray(value)) return
			if ((value[0] === 'let' || value[0] === 'var') && typeof value[1] === 'string') {
				variableNames.push(value[1])
			}
			for (const child of value) visit(child)
		}

		visit(displayIconColorExpression())
		expect(variableNames).not.toHaveLength(0)
		expect(variableNames.every((name) => /^[A-Za-z0-9_]+$/u.test(name))).toBe(true)
	})

	it('icon-color activeColor overrides the tint while the feature is active', () => {
		expect(displayIconColorExpression({ activeColor: '#ffffff' })).toEqual([
			'case',
			['==', ['get', 'active'], true],
			'#ffffff',
			displayIconColorExpression(),
		])
	})

	it('disc radius scales the point radius up so the glyph + ring fit', () => {
		expect(displayIconDiscRadiusExpression()).toEqual([
			'*',
			['coalesce', ['get', 'radius'], 6],
			1.75,
		])
	})

	it('disc radius active boost matches the icon-size active boost', () => {
		const base = ['*', ['coalesce', ['get', 'radius'], 6], 1.75]
		expect(displayIconDiscRadiusExpression({ activeBoost: true })).toEqual([
			'case',
			['==', ['get', 'active'], true],
			['*', base, 1.25],
			base,
		])
	})

	it('point labels anchor below the marker, non-points stay centered', () => {
		const isPoint = [
			'any',
			['==', ['geometry-type'], 'Point'],
			['==', ['geometry-type'], 'MultiPoint'],
		]
		expect(pointLabelAnchorExpression()).toEqual(['case', isPoint, 'top', 'center'])
	})

	it('label radial offset clears the icon disc for iconed points and the circle for plain ones', () => {
		const isPoint = [
			'any',
			['==', ['geometry-type'], 'Point'],
			['==', ['geometry-type'], 'MultiPoint'],
		]
		const radius = ['coalesce', ['get', 'radius'], 6]
		expect(pointLabelRadialOffsetExpression(12)).toEqual([
			'case',
			['all', isPoint, ['has', DISPLAY_ICON_PROPERTY]],
			['/', ['+', ['*', radius, 1.75], 4], 12],
			isPoint,
			['/', ['+', radius, 4], 12],
			0,
		])
	})

	it('supports markerShape and iconRotation expressions without breaking default circle points', () => {
		expect(hasNonCircleMarkerShapeFilter()).toEqual([
			'in',
			['get', 'markerShape'],
			['literal', ['square', 'rect', 'none']],
		])
		expect(hasShapedMarkerBackingFilter()).toEqual([
			'in',
			['get', 'markerShape'],
			['literal', ['square', 'rect']],
		])
		expect(markerShapeImageExpression()).toEqual([
			'match',
			['get', 'markerShape'],
			'rect',
			'earthly:marker:rect',
			'earthly:marker:square',
		])
		expect(pointIconRotationExpression()).toEqual([
			'to-number',
			['coalesce', ['get', 'iconRotation'], 0],
			0,
		])
		expect(pointIconHaloWidthExpression()).toEqual([
			'case',
			['==', ['get', 'markerShape'], 'none'],
			1.5,
			0,
		])
		expect(JSON.stringify(markerShapeSizeExpression({ activeBoost: true }))).toContain('12')
		expect(JSON.stringify(pointIconColorExpression({ activeColor: '#ffffff' }))).toContain('none')

		// Ensure MapLibre-safe let/var names in pointIconHaloColorExpression.
		const variableNames: string[] = []
		const visit = (value: unknown): void => {
			if (!Array.isArray(value)) return
			if ((value[0] === 'let' || value[0] === 'var') && typeof value[1] === 'string') {
				variableNames.push(value[1])
			}
			for (const child of value) visit(child)
		}
		visit(pointIconHaloColorExpression())
		expect(variableNames).toEqual(['icon_halo_bg', 'icon_halo_bg', 'icon_halo_bg', 'icon_halo_bg'])

		// Evaluate unbacked vs backed point icon tint & rotation via MapLibre style-spec.
		const colorCompiled = expression.createExpression(
			pointIconColorExpression({ defaultColor: '#1d4ed8' }),
			'layers[0].paint.icon-color',
			latest.paint_symbol['icon-color'] as unknown as StylePropertySpecification,
		)
		expect(colorCompiled.result).toBe('success')
		if (colorCompiled.result === 'success') {
			const unbacked = colorCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { color: '#dc2626', markerShape: 'none' } },
				{},
				undefined,
				[],
			) as { r: number; g: number; b: number; a: number }
			expect(unbacked.r).toBeCloseTo(220 / 255, 2)
			expect(unbacked.g).toBeCloseTo(38 / 255, 2)
			expect(unbacked.b).toBeCloseTo(38 / 255, 2)

			const backed = colorCompiled.value.evaluate(
				{ zoom: 10 },
				{ type: 1, properties: { color: '#dc2626', markerShape: 'circle' } },
				{},
				undefined,
				[],
			) as { r: number; g: number; b: number; a: number }
			expect(backed.r).toBeCloseTo(1, 2)
			expect(backed.g).toBeCloseTo(1, 2)
			expect(backed.b).toBeCloseTo(1, 2)
		}

		const rotateCompiled = expression.createExpression(
			pointIconRotationExpression(),
			'layers[0].layout.icon-rotate',
			latest.layout_symbol['icon-rotate'] as unknown as StylePropertySpecification,
		)
		expect(rotateCompiled.result).toBe('success')
		if (rotateCompiled.result === 'success') {
			expect(
				rotateCompiled.value.evaluate(
					{ zoom: 10 },
					{ type: 1, properties: { iconRotation: 135 } },
					{},
					undefined,
					[],
				),
			).toBe(135)
			expect(
				rotateCompiled.value.evaluate({ zoom: 10 }, { type: 1, properties: {} }, {}, undefined, []),
			).toBe(0)
		}
	})
})
