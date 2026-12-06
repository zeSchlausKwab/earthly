import { describe, expect, test } from 'bun:test'
import type { FeatureCollection } from 'geojson'
import {
	detectImportFormat,
	exportCsv,
	exportGeoJson,
	exportShapefile,
	featuresToFeatureCollection,
	getGeoJsonPasteCandidate,
	importCsv,
	importGeoFile,
	importGeoJsonFile,
	importShapefile,
	parseGeoJson,
	serializeGeoJson,
} from './io'

const SAMPLE_COLLECTION: FeatureCollection = {
	type: 'FeatureCollection',
	features: [
		{
			type: 'Feature',
			id: 'pt-1',
			geometry: { type: 'Point', coordinates: [13.405, 52.52] },
			properties: { name: 'Berlin', note: 'Capital, Germany' },
		},
		{
			type: 'Feature',
			id: 'ln-1',
			geometry: {
				type: 'LineString',
				coordinates: [
					[13.4, 52.5],
					[13.5, 52.6],
				],
			},
			properties: { name: 'Spree segment' },
		},
	],
}

describe('map-editor pure IO helpers', () => {
	test('parses FeatureCollection, Feature, raw Geometry, and JSON string inputs', () => {
		const fromString = parseGeoJson(JSON.stringify(SAMPLE_COLLECTION))
		expect(fromString.type).toBe('FeatureCollection')
		expect(fromString.features).toHaveLength(2)

		const fromGeometry = parseGeoJson({ type: 'Point', coordinates: [10, 20] })
		expect(fromGeometry.features).toHaveLength(1)
		expect(fromGeometry.features[0]?.geometry).toEqual({ type: 'Point', coordinates: [10, 20] })

		expect(() => parseGeoJson('')).toThrow('empty')
		expect(() => parseGeoJson({ hello: 'world' })).toThrow('not a GeoJSON')
	})

	test('exports and re-imports GeoJSON files cleanly', async () => {
		const built = featuresToFeatureCollection(SAMPLE_COLLECTION.features, {
			name: 'Demo dataset',
			type: 'ignored',
		})
		expect((built as unknown as Record<string, unknown>).name).toBe('Demo dataset')
		expect(built.type).toBe('FeatureCollection')

		const exported = exportGeoJson(built, 'My Route!.geojson')
		expect(exported.downloadName).toBe('My-Route.geojson')
		expect(exported.json).toBe(serializeGeoJson(built))

		const file = new File([exported.json], exported.downloadName, { type: 'application/geo+json' })
		const imported = await importGeoJsonFile(file)
		expect(imported.features).toHaveLength(2)

		const viaUnified = await importGeoFile(file)
		expect(viaUnified.format).toBe('geojson')
		expect(viaUnified.collection.features).toHaveLength(2)
	})

	test('detects supported formats and rejects unsupported extensions', async () => {
		expect(detectImportFormat('sites.geojson')).toBe('geojson')
		expect(detectImportFormat('sites.JSON')).toBe('geojson')
		expect(detectImportFormat('archive.zip')).toBe('shapefile')
		expect(detectImportFormat('roads.shp')).toBe('shapefile')
		expect(detectImportFormat('points.csv')).toBe('csv')
		expect(detectImportFormat('points.tsv')).toBe('csv')
		expect(detectImportFormat('notes.txt')).toBeNull()

		const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' })
		await expect(importGeoFile(badFile)).rejects.toThrow('Unsupported import format')
		expect(getGeoJsonPasteCandidate('  {"type":"Point","coordinates":[0,0]} ')).toBe(
			'{"type":"Point","coordinates":[0,0]}',
		)
		expect(getGeoJsonPasteCandidate('plain text')).toBeNull()
	})

	test('exports points to CSV and lazily imports CSV back into a FeatureCollection', async () => {
		const exported = exportCsv(SAMPLE_COLLECTION, 'Berlin Points')
		expect(exported.downloadName).toBe('Berlin-Points.csv')
		expect(exported.exportedCount).toBe(1)
		expect(exported.skippedCount).toBe(1)
		expect(exported.csv).toContain('lat,lon,name,note')
		expect(exported.csv).toContain('"Capital, Germany"')

		const csvFile = new File([exported.csv], exported.downloadName, { type: 'text/csv' })
		const imported = await importCsv(csvFile)
		expect(imported.type).toBe('FeatureCollection')
		expect(imported.features).toHaveLength(1)
		expect(imported.features[0]?.geometry).toEqual({
			type: 'Point',
			coordinates: [13.405, 52.52],
		})
		expect(imported.features[0]?.properties?.name).toBe('Berlin')
		expect(imported.features[0]?.properties?.note).toBe('Capital, Germany')

		const viaUnified = await importGeoFile(csvFile)
		expect(viaUnified.format).toBe('csv')
		expect(viaUnified.collection.features).toHaveLength(1)
	})

	test('lazily exports and re-imports Shapefile archives', async () => {
		const exported = await exportShapefile(SAMPLE_COLLECTION, 'demo-layer')
		expect(exported.downloadName).toBe('demo-layer.zip')
		expect(exported.skippedCount).toBe(0)
		expect(exported.blob.size).toBeGreaterThan(0)

		const zipFile = new File([await exported.blob.arrayBuffer()], exported.downloadName, {
			type: 'application/zip',
		})
		const imported = await importShapefile(zipFile)
		expect(imported.type).toBe('FeatureCollection')
		expect(imported.features).toHaveLength(2)
	})
})
