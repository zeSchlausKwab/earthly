import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { EditorFeature } from '@/features/geo-editor/core'
import {
	buildLineSymbolForPreset,
	buildResetStyleProperties,
	clampIconRotation,
	LINE_STAMP_PRESETS,
	MARKER_SHAPE_OPTIONS,
	resolveIconRotation,
	resolveLineStampPreset,
	resolveMarkerShape,
	StylePropertiesSection,
} from './StylePropertiesSection'

function makePoint(properties: EditorFeature['properties'] = {}): EditorFeature {
	return {
		type: 'Feature',
		id: 'point-1',
		geometry: {
			type: 'Point',
			coordinates: [13.4, 52.5],
		},
		properties,
	}
}

function makePolygon(properties: EditorFeature['properties'] = {}): EditorFeature {
	return {
		type: 'Feature',
		id: 'poly-1',
		geometry: {
			type: 'Polygon',
			coordinates: [
				[
					[13.4, 52.5],
					[13.5, 52.5],
					[13.5, 52.6],
					[13.4, 52.6],
					[13.4, 52.5],
				],
			],
		},
		properties,
	}
}

function makeLine(properties: EditorFeature['properties'] = {}): EditorFeature {
	return {
		type: 'Feature',
		id: 'line-1',
		geometry: {
			type: 'LineString',
			coordinates: [
				[13.4, 52.5],
				[13.5, 52.5],
			],
		},
		properties,
	}
}

describe('StylePropertiesSection cartographic markup controls', () => {
	test('renders Fill pattern selector with Solid, Hatch, Crosshatch, and Dots for polygons', () => {
		const html = renderToStaticMarkup(
			<StylePropertiesSection feature={makePolygon({ fillPattern: 'hatch' })} />,
		)

		expect(html).toContain('Fill pattern')
		expect(html).toContain('Solid')
		expect(html).toContain('Hatch')
		expect(html).toContain('Crosshatch')
		expect(html).toContain('Dots')
		expect(html).toContain('<option value="hatch" selected=""')
	})

	test('renders Line label toggle and Line stamp presets for lines', () => {
		const html = renderToStaticMarkup(
			<StylePropertiesSection
				feature={makeLine({
					labelPlacement: 'line',
					lineSymbol: { icon: 'triangle', side: 'right', spacingPx: 28 },
				})}
			/>,
		)

		expect(html).toContain('Line label')
		expect(html).toContain('Centroid')
		expect(html).toContain('Along line')
		expect(html).toMatch(/aria-pressed="true"[^>]*>Along line<\/button>/)
		expect(html).toContain('Line stamp')
		expect(html).toContain('Cold front (triangle)')
		expect(html).toContain('Warm front (semicircle)')
		expect(html).toContain('Occluded')
		expect(html).toContain('Trench (tick)')
		expect(html).toContain('Barbed (cross)')
		expect(html).toContain('Chevron')
		expect(html).toContain('Side')
		expect(html).toContain('Center')
		expect(html).toContain('Left')
		expect(html).toContain('Right')
		expect(html).toMatch(/aria-pressed="true"[^>]*>Right<\/button>/)
	})

	test('hides Side toggle when no Line stamp is active', () => {
		const html = renderToStaticMarkup(<StylePropertiesSection feature={makeLine()} />)

		expect(html).toContain('Line stamp')
		expect(html).not.toContain('>Side<')
	})

	test('round-trips every built-in Line stamp preset and preserves custom icons', () => {
		for (const preset of LINE_STAMP_PRESETS) {
			const built = buildLineSymbolForPreset(preset.id)
			expect(resolveLineStampPreset(built)).toBe(preset.id)
		}

		expect(resolveLineStampPreset({ icon: 'lucide:anchor', side: 'center' })).toBe('custom')
		expect(
			resolveLineStampPreset({ icon: 'semicircle', alternateIcon: 'triangle', side: 'left' }),
		).toBe('occluded')
	})

	test('renders Marker shape (Circle, Square, Rect, Bare) and Rotation controls for points', () => {
		const html = renderToStaticMarkup(
			<StylePropertiesSection
				feature={makePoint({
					markerShape: 'rect',
					iconRotation: 45,
					displayIcon: 'lucide:shield',
				})}
			/>,
		)

		expect(html).toContain('Marker shape')
		expect(html).toContain('Circle')
		expect(html).toContain('Square')
		expect(html).toContain('Rect')
		expect(html).toContain('Bare')
		expect(html).toMatch(/aria-pressed="true"[^>]*>Rect<\/button>/)
		expect(html).toContain('Rotation')
		expect(html).toContain('value="45"')
		expect(html).toContain('aria-label="Reset rotation"')
	})

	test('defaults Point Marker shape to Circle and disables rotation reset when unset', () => {
		const html = renderToStaticMarkup(<StylePropertiesSection feature={makePoint()} />)

		expect(html).toMatch(/aria-pressed="true"[^>]*>Circle<\/button>/)
		expect(html).toContain('value="0"')
		expect(html).toMatch(/disabled=""[^>]*aria-label="Reset rotation"/)
	})

	test('normalizes marker shapes, clamps icon rotation, and clears both on reset', () => {
		expect(MARKER_SHAPE_OPTIONS.map((o) => o.value)).toEqual(['circle', 'square', 'rect', 'none'])
		expect(resolveMarkerShape('rect')).toBe('rect')
		expect(resolveMarkerShape('none')).toBe('none')
		expect(resolveMarkerShape('hexagon')).toBe('circle')
		expect(resolveMarkerShape(undefined)).toBe('circle')

		expect(resolveIconRotation(undefined)).toBe(0)
		expect(resolveIconRotation(Number.NaN)).toBe(0)
		expect(resolveIconRotation(-45.4)).toBe(-45)
		expect(clampIconRotation(250)).toBe(180)
		expect(clampIconRotation(-250)).toBe(-180)
		expect(clampIconRotation(90.2)).toBe(90)

		const reset = buildResetStyleProperties(
			{
				color: '#ff0000',
				markerShape: 'rect',
				iconRotation: 90,
				displayIcon: 'lucide:plane',
				name: 'Keep name',
			},
			'Point',
		)
		expect(reset).not.toHaveProperty('markerShape')
		expect(reset).not.toHaveProperty('iconRotation')
		expect(reset).not.toHaveProperty('displayIcon')
		expect(reset.name).toBe('Keep name')
	})
})
