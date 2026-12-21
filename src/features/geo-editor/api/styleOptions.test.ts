import { describe, expect, it } from 'bun:test'
import type { EditorFeature } from '../core/types'
import { classifyModifyKind } from './diff'
import {
	CANONICAL_STYLE_KEYS,
	InvalidStyleOptionError,
	isStyleOptionKey,
	isValidDisplayIcon,
	isValidLineSymbolIcon,
	normalizeStyleOptions,
} from './styleOptions'

describe('normalizeStyleOptions (UAT styling gap-closure)', () => {
	it('passes canonical color keys through unchanged', () => {
		expect(normalizeStyleOptions({ color: '#ff0000' })).toEqual({ color: '#ff0000' })
		expect(normalizeStyleOptions({ fillColor: '#00ff00' })).toEqual({ fillColor: '#00ff00' })
		expect(normalizeStyleOptions({ strokeColor: '#0000ff' })).toEqual({ strokeColor: '#0000ff' })
	})

	it('accepts line patterns and arrowhead properties', () => {
		expect(
			normalizeStyleOptions({
				lineDash: 'dashed',
				arrowStart: true,
				arrowEnd: false,
			}),
		).toEqual({
			lineDash: 'dashed',
			arrowStart: true,
			arrowEnd: false,
		})
		expect(() => normalizeStyleOptions({ lineDash: 'broken' })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ arrowEnd: 'yes' })).toThrow(InvalidStyleOptionError)
	})

	it('normalizes forgiving aliases to canonical renderer keys', () => {
		expect(normalizeStyleOptions({ fill: '#ff0000' })).toEqual({ fillColor: '#ff0000' })
		expect(normalizeStyleOptions({ stroke: '#0000ff' })).toEqual({ strokeColor: '#0000ff' })
		expect(normalizeStyleOptions({ width: 4 })).toEqual({ strokeWidth: 4 })
		expect(normalizeStyleOptions({ opacity: 0.5 })).toEqual({ fillOpacity: 0.5 })
	})

	it('accepts numeric/metadata keys and the full set together', () => {
		expect(
			normalizeStyleOptions({
				fillColor: '#abc',
				strokeColor: '#def',
				fillOpacity: 0.3,
				strokeOpacity: 0.9,
				strokeWidth: 2,
				radius: 8,
				label: 'A',
				name: 'B',
				description: 'C',
			}),
		).toEqual({
			fillColor: '#abc',
			strokeColor: '#def',
			fillOpacity: 0.3,
			strokeOpacity: 0.9,
			strokeWidth: 2,
			radius: 8,
			label: 'A',
			name: 'B',
			description: 'C',
		})
	})

	it('ignores reserved primitive keys (units/steps) and undefined values', () => {
		expect(normalizeStyleOptions({ units: 'meters', steps: 64, color: '#fff' })).toEqual({
			color: '#fff',
		})
		expect(normalizeStyleOptions({ color: undefined, fillColor: '#fff' })).toEqual({
			fillColor: '#fff',
		})
	})

	it('rejects an unknown option with a clear error listing accepted names', () => {
		let caught: unknown
		try {
			normalizeStyleOptions({ bogus: 'x' })
		} catch (err) {
			caught = err
		}
		expect(caught).toBeInstanceOf(InvalidStyleOptionError)
		expect((caught as Error).message).toContain("Unknown option 'bogus'")
		expect((caught as Error).message).toContain('fillColor')
		expect((caught as Error).message).toContain('strokeColor')
	})

	it('rejects bad values rather than injecting garbage', () => {
		expect(() => normalizeStyleOptions({ color: 123 as unknown as string })).toThrow(
			InvalidStyleOptionError,
		)
		expect(() => normalizeStyleOptions({ fillOpacity: 5 })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ fillOpacity: -1 })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ strokeWidth: 0 })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ strokeWidth: Number.NaN })).toThrow(
			InvalidStyleOptionError,
		)
		expect(() => normalizeStyleOptions({ label: '' })).toThrow(InvalidStyleOptionError)
	})

	it('returns an empty patch for no style options', () => {
		expect(normalizeStyleOptions({})).toEqual({})
		expect(normalizeStyleOptions({ units: 'kilometers' })).toEqual({})
	})

	it('accepts a bundled lucide displayIcon id (icons phase 1)', () => {
		expect(normalizeStyleOptions({ displayIcon: 'lucide:anchor' })).toEqual({
			displayIcon: 'lucide:anchor',
		})
		expect(normalizeStyleOptions({ displayIcon: 'lucide:tent', color: '#123456' })).toEqual({
			displayIcon: 'lucide:tent',
			color: '#123456',
		})
	})

	it('accepts Phase 2 NIP-30 emoji:<shortcode> and blossom:<sha256> displayIcon ids', () => {
		const validHash = 'a1b2c3d4'.repeat(8)
		expect(normalizeStyleOptions({ displayIcon: 'emoji:weather_radar' })).toEqual({
			displayIcon: 'emoji:weather_radar',
		})
		expect(normalizeStyleOptions({ displayIcon: 'emoji:unit-42', color: '#1d4ed8' })).toEqual({
			displayIcon: 'emoji:unit-42',
			color: '#1d4ed8',
		})
		expect(normalizeStyleOptions({ displayIcon: `blossom:${validHash}` })).toEqual({
			displayIcon: `blossom:${validHash}`,
		})
		expect(isValidDisplayIcon('lucide:anchor')).toBe(true)
		expect(isValidDisplayIcon('emoji:bunker_1')).toBe(true)
		expect(isValidDisplayIcon(`blossom:${validHash}`)).toBe(true)
		expect(isValidDisplayIcon('https://example.org/icon.svg')).toBe(false)
	})

	it('rejects raw URLs and invalid custom shortcodes/hashes in displayIcon with helpful errors', () => {
		let caught: unknown
		try {
			normalizeStyleOptions({ displayIcon: 'https://example.org/icon.svg' })
		} catch (err) {
			caught = err
		}
		expect(caught).toBeInstanceOf(InvalidStyleOptionError)
		expect((caught as Error).message).toContain('emoji:<shortcode>')
		expect((caught as Error).message).toContain('blossom:<64-hex-sha256>')
		expect((caught as Error).message).toContain('Raw icon URLs are not allowed')

		expect(() => normalizeStyleOptions({ displayIcon: 'http://example.org/a.png' })).toThrow(
			/Raw icon URLs are not allowed/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: 'data:image/svg+xml,<svg/>' })).toThrow(
			/Raw icon URLs are not allowed/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: 'javascript:alert(1)' })).toThrow(
			/Raw icon URLs are not allowed/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: 'emoji:Bad_Caps' })).toThrow(
			/Invalid custom symbol shortcode/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: 'emoji:-leading-dash' })).toThrow(
			/Invalid custom symbol shortcode/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: `emoji:${'a'.repeat(49)}` })).toThrow(
			/Invalid custom symbol shortcode/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: 'blossom:deadbeef' })).toThrow(
			/64-character lowercase hexadecimal SHA-256/,
		)
		expect(() => normalizeStyleOptions({ displayIcon: `blossom:${'A'.repeat(64)}` })).toThrow(
			/64-character lowercase hexadecimal SHA-256/,
		)
	})

	it('rejects unknown lucide icon names and non-string displayIcon values', () => {
		expect(() => normalizeStyleOptions({ displayIcon: 'lucide:not-a-real-icon' })).toThrow(
			InvalidStyleOptionError,
		)
		expect(() => normalizeStyleOptions({ displayIcon: 7 as unknown as string })).toThrow(
			InvalidStyleOptionError,
		)
		expect(() => normalizeStyleOptions({ displayIcon: '' })).toThrow(InvalidStyleOptionError)
	})

	it('accepts Phase 1 cartographic style properties', () => {
		expect(
			normalizeStyleOptions({
				fillPattern: 'crosshatch',
				labelPlacement: 'line',
				labelSpacingPx: 240,
				lineSymbol: {
					icon: 'triangle',
					spacingPx: 48,
					side: 'right',
					alternateIcon: 'semicircle',
					size: 1.25,
				},
				markerShape: 'square',
				iconRotation: -45,
			}),
		).toEqual({
			fillPattern: 'crosshatch',
			labelPlacement: 'line',
			labelSpacingPx: 240,
			lineSymbol: {
				icon: 'triangle',
				spacingPx: 48,
				side: 'right',
				alternateIcon: 'semicircle',
				size: 1.25,
			},
			markerShape: 'square',
			iconRotation: -45,
		})

		expect(
			normalizeStyleOptions({
				fillPattern: 'hatch',
				markerShape: 'none',
				iconRotation: 0,
				lineSymbol: { icon: 'lucide:anchor', side: 'center' },
			}),
		).toEqual({
			fillPattern: 'hatch',
			markerShape: 'none',
			iconRotation: 0,
			lineSymbol: { icon: 'lucide:anchor', side: 'center' },
		})

		for (const key of [
			'fillPattern',
			'labelPlacement',
			'labelSpacingPx',
			'lineSymbol',
			'markerShape',
			'iconRotation',
		] as const) {
			expect(CANONICAL_STYLE_KEYS).toContain(key)
			expect(isStyleOptionKey(key)).toBe(true)
		}
		expect(isStyleOptionKey('fill')).toBe(true)
		expect(isStyleOptionKey('notAStyle')).toBe(false)
	})

	it('rejects invalid Phase 1 style values with helpful self-correcting errors', () => {
		expect(() => normalizeStyleOptions({ fillPattern: 'stripes' })).toThrow(
			/'solid', 'hatch', 'crosshatch', 'dots'/,
		)
		expect(() => normalizeStyleOptions({ labelPlacement: 'curve' })).toThrow(/'centroid' or 'line'/)
		expect(() => normalizeStyleOptions({ labelSpacingPx: 0 })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ labelSpacingPx: -20 })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ labelSpacingPx: Number.NaN })).toThrow(
			InvalidStyleOptionError,
		)
		expect(() => normalizeStyleOptions({ markerShape: 'star' })).toThrow(
			/'circle', 'square', 'rect', 'none'/,
		)
		expect(() => normalizeStyleOptions({ iconRotation: Number.POSITIVE_INFINITY })).toThrow(
			InvalidStyleOptionError,
		)
		expect(() => normalizeStyleOptions({ iconRotation: '90' as unknown as number })).toThrow(
			InvalidStyleOptionError,
		)

		// lineSymbol validation
		expect(() => normalizeStyleOptions({ lineSymbol: 'triangle' })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ lineSymbol: null })).toThrow(InvalidStyleOptionError)
		expect(() => normalizeStyleOptions({ lineSymbol: {} })).toThrow(/lineSymbol\.icon/)
		expect(() =>
			normalizeStyleOptions({ lineSymbol: { icon: 'https://evil.example/a.svg' } }),
		).toThrow(/Raw icon URLs are not allowed/)
		expect(() =>
			normalizeStyleOptions({ lineSymbol: { icon: 'data:image/svg+xml,<svg/>' } }),
		).toThrow(/Raw icon URLs are not allowed/)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'lucide:not-real' } })).toThrow(
			/Accepted built-in stamps/,
		)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'emoji:Bad_Code!' } })).toThrow(
			/Invalid lineSymbol\.icon shortcode/,
		)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'emoji:' } })).toThrow(
			/Invalid lineSymbol\.icon shortcode/,
		)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'blossom:1234' } })).toThrow(
			/Invalid lineSymbol\.icon Blossom hash/,
		)
		expect(() =>
			normalizeStyleOptions({ lineSymbol: { icon: 'triangle', alternateIcon: 'invalid' } }),
		).toThrow(/lineSymbol\.alternateIcon/)
		expect(() =>
			normalizeStyleOptions({
				lineSymbol: { icon: 'triangle', alternateIcon: 'emoji:UPPER' },
			}),
		).toThrow(/Invalid lineSymbol\.alternateIcon shortcode/)
		expect(() =>
			normalizeStyleOptions({
				lineSymbol: { icon: 'triangle', alternateIcon: 'blossom:not-hex' },
			}),
		).toThrow(/Invalid lineSymbol\.alternateIcon Blossom hash/)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'triangle', side: 'top' } })).toThrow(
			/'center', 'left', or 'right'/,
		)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'triangle', spacingPx: 0 } })).toThrow(
			/spacingPx/,
		)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'triangle', size: -1 } })).toThrow(
			/size/,
		)
		expect(() => normalizeStyleOptions({ lineSymbol: { icon: 'triangle', bogus: true } })).toThrow(
			/Unknown lineSymbol option 'bogus'/,
		)
	})

	it('accepts Phase 2 emoji:<shortcode> and blossom:<sha256> icons in lineSymbol.icon and alternateIcon', () => {
		const sha = '0123456789abcdef'.repeat(4)
		expect(
			normalizeStyleOptions({
				lineSymbol: {
					icon: 'emoji:cold_tooth',
					alternateIcon: `blossom:${sha}`,
					side: 'right',
					spacingPx: 28,
				},
			}),
		).toEqual({
			lineSymbol: {
				icon: 'emoji:cold_tooth',
				alternateIcon: `blossom:${sha}`,
				side: 'right',
				spacingPx: 28,
			},
		})
		expect(isValidLineSymbolIcon('triangle')).toBe(true)
		expect(isValidLineSymbolIcon('lucide:shield')).toBe(true)
		expect(isValidLineSymbolIcon('emoji:bunker-1')).toBe(true)
		expect(isValidLineSymbolIcon(`blossom:${sha}`)).toBe(true)
		expect(isValidLineSymbolIcon('https://example.org/bad.svg')).toBe(false)
		expect(isValidLineSymbolIcon('emoji:BAD')).toBe(false)
	})

	it('classifies Phase 1 style-only edits as style modifies in diff classification', () => {
		const base: EditorFeature = {
			type: 'Feature',
			id: 'front-1',
			geometry: {
				type: 'LineString',
				coordinates: [
					[10, 40],
					[12, 41],
				],
			},
			properties: { strokeColor: '#2563eb' },
		}
		const restyled: EditorFeature = {
			...base,
			properties: {
				...base.properties,
				labelPlacement: 'line',
				labelSpacingPx: 200,
				lineSymbol: { icon: 'triangle', side: 'right', spacingPx: 40 },
			},
		}
		expect(classifyModifyKind(base, restyled)).toBe('style')
	})
})
