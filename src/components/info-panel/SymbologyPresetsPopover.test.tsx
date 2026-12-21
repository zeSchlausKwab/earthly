import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { EditorFeature, EditorMode } from '@/features/geo-editor/core'
import { BUILTIN_SYMBOL_PACKS } from '@/lib/geo/symbolPacks'
import {
	applySymbologyPreset,
	drawModeForGeometryType,
	SymbologyPresetsContent,
	SymbologyPresetsPopover,
} from './SymbologyPresetsPopover'

function makeLine(id: string, properties: EditorFeature['properties'] = {}): EditorFeature {
	return {
		type: 'Feature',
		id,
		geometry: {
			type: 'LineString',
			coordinates: [
				[13.4, 52.5],
				[13.6, 52.6],
			],
		},
		properties,
	}
}

function makePoint(id: string, properties: EditorFeature['properties'] = {}): EditorFeature {
	return {
		type: 'Feature',
		id,
		geometry: {
			type: 'Point',
			coordinates: [13.4, 52.5],
		},
		properties,
	}
}

describe('SymbologyPresetsPopover', () => {
	test('renders all 3 built-in starter packs and key cartographic presets', () => {
		const html = renderToStaticMarkup(
			<SymbologyPresetsContent selectedCount={0} onSelectPreset={() => {}} />,
		)

		expect(html).toContain('Symbol packs')
		expect(html).toContain('Meteorology')
		expect(html).toContain('Military History')
		expect(html).toContain('Editorial Story')
		expect(html).toContain('Cold Front')
		expect(html).toContain('Warm Front')
		expect(html).toContain('Occluded Front')
		expect(html).toContain('Isobar')
		expect(html).toContain('Storm Cell')
		expect(html).toContain('Infantry Unit')
		expect(html).toContain('Recon/Air Unit')
		expect(html).toContain('Trench/Frontline')
		expect(html).toContain('Barbed Wire')
		expect(html).toContain('Contested Zone')
		expect(html).toContain('Highlight Zone')
		expect(html).toContain('Movement Corridor')
		expect(html).toContain('Route Label')
	})

	test('renders standalone trigger button cleanly during SSR', () => {
		const html = renderToStaticMarkup(<SymbologyPresetsPopover />)
		expect(html).toContain('aria-label="Symbol packs"')
		expect(html).toContain('Symbol packs')
	})

	test('maps preset geometry types to matching editor draw modes', () => {
		expect(drawModeForGeometryType('Point')).toBe('draw_point')
		expect(drawModeForGeometryType('LineString')).toBe('draw_linestring')
		expect(drawModeForGeometryType('Polygon')).toBe('draw_polygon')
	})

	test('applies preset style bag to selected matching features without mutating pack constants', () => {
		const coldFront = BUILTIN_SYMBOL_PACKS[0]?.presets.find((p) => p.id === 'cold-front')
		expect(coldFront).toBeDefined()
		if (!coldFront) return

		const updated: Array<{ id: string; feature: EditorFeature }> = []
		const lineFeature = makeLine('line-1', { name: 'Front A' })
		const pointFeature = makePoint('pt-1', { name: 'Station' })

		const result = applySymbologyPreset(coldFront, {
			getSelectedFeatures: () => [lineFeature, pointFeature],
			updateFeature: (id, feature) => {
				updated.push({ id, feature })
			},
			setMode: () => {
				throw new Error('should not switch draw mode when matching features are selected')
			},
		})

		expect(result).toEqual({
			action: 'applied',
			preset: coldFront,
			updatedCount: 1,
			skippedCount: 1,
		})
		expect(updated).toHaveLength(1)
		expect(updated[0]?.id).toBe('line-1')
		expect(updated[0]?.feature.properties).toMatchObject({
			name: 'Front A',
			strokeColor: '#2563eb',
			lineSymbol: { icon: 'triangle', side: 'right', spacingPx: 28 },
		})
		// Ensure the cloned style object is not the same reference as the frozen pack style.
		expect(updated[0]?.feature.properties.lineSymbol).not.toBe(coldFront.style.lineSymbol)
	})

	test('switches to matching draw mode when no selected feature matches the preset geometry type', () => {
		const infantry = BUILTIN_SYMBOL_PACKS[1]?.presets.find((p) => p.id === 'infantry-unit')
		const stormCell = BUILTIN_SYMBOL_PACKS[0]?.presets.find((p) => p.id === 'storm-cell')
		expect(infantry).toBeDefined()
		expect(stormCell).toBeDefined()
		if (!infantry || !stormCell) return

		const modes: EditorMode[] = []
		const emptyResult = applySymbologyPreset(
			infantry,
			{
				getSelectedFeatures: () => [],
				updateFeature: () => {
					throw new Error('should not update features')
				},
				setMode: (mode) => modes.push(mode),
			},
			(mode) => modes.push(mode),
		)
		expect(emptyResult).toEqual({
			action: 'draw_mode',
			preset: infantry,
			mode: 'draw_point',
			hadMismatchedSelection: false,
		})

		const mismatchResult = applySymbologyPreset(
			stormCell,
			{
				getSelectedFeatures: () => [makePoint('pt-1')],
				updateFeature: () => {
					throw new Error('should not update non-polygon feature')
				},
				setMode: (mode) => modes.push(mode),
			},
			(mode) => modes.push(mode),
		)
		expect(mismatchResult).toEqual({
			action: 'draw_mode',
			preset: stormCell,
			mode: 'draw_polygon',
			hadMismatchedSelection: true,
		})
		expect(modes).toEqual(['draw_point', 'draw_polygon'])
	})
})
