/**
 * Pure, lazy geographic IO helpers for GeoJSON, Shapefile, and CSV/TSV.
 *
 * Heavy shapefile (`shpjs`, `@mapbox/shp-write`, `jszip`) and CSV (`papaparse`)
 * modules are loaded strictly via dynamic `import()` on demand so consumers
 * that only need GeoJSON or the canvas never pay their bundle cost eagerly.
 */

import type { Feature, FeatureCollection, Geometry } from 'geojson'
import { getGeoJsonPasteCandidate } from '@/features/geo-editor/geoJsonPaste'
import {
	isGeoJsonFeature,
	isGeoJsonFeatureCollection,
	isGeoJsonGeometry,
	normalizeRenderableFeatureCollection,
} from '@/lib/geo/normalizeGeoJSON'

export type MapEditorImportFormat = 'geojson' | 'shapefile' | 'csv'

export interface GeoJsonExportResult {
	blob: Blob
	downloadName: string
	json: string
}

export interface ShapefileExportResult {
	blob: Blob
	skippedCount: number
	downloadName: string
}

export interface CsvExportResult {
	blob: Blob
	csv: string
	exportedCount: number
	skippedCount: number
	downloadName: string
}

export interface ImportedGeoFileResult {
	collection: FeatureCollection
	format: MapEditorImportFormat
}

export { getGeoJsonPasteCandidate }

function sanitizeDownloadStem(filename: string, fallback = 'features'): string {
	const stem = filename
		.trim()
		.replace(/\.[^.]+$/, '')
		.replace(/[^a-z0-9-_]+/gi, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '')
	return stem || fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Parse and normalize a GeoJSON string or object (`FeatureCollection`,
 * `Feature`, `Geometry`, or feature-like object) into a renderable
 * `FeatureCollection`.
 */
export function parseGeoJson(input: string | unknown): FeatureCollection {
	let payload: unknown = input
	if (typeof input === 'string') {
		const trimmed = input.replace(/^\uFEFF/, '').trim()
		if (!trimmed) {
			throw new Error('GeoJSON input is empty.')
		}
		payload = JSON.parse(trimmed)
	}

	if (
		isGeoJsonFeatureCollection(payload) ||
		isGeoJsonFeature(payload) ||
		isGeoJsonGeometry(payload) ||
		(isRecord(payload) && 'geometry' in payload)
	) {
		return normalizeRenderableFeatureCollection(payload)
	}

	throw new Error(
		'Payload is not a GeoJSON Feature, FeatureCollection, Geometry, or Feature-like object.',
	)
}

/** Read and parse a GeoJSON/JSON file into a normalized `FeatureCollection`. */
export async function importGeoJsonFile(file: Pick<File, 'text'>): Promise<FeatureCollection> {
	return parseGeoJson(await file.text())
}

/** Build a clean GeoJSON `FeatureCollection` from an array of features. */
export function featuresToFeatureCollection(
	features: readonly Feature<Geometry>[],
	metadata?: Record<string, unknown>,
): FeatureCollection {
	const extra: Record<string, unknown> = {}
	if (metadata) {
		for (const [key, value] of Object.entries(metadata)) {
			if (key === 'type' || key === 'features') continue
			extra[key] = value
		}
	}
	return {
		...extra,
		type: 'FeatureCollection',
		features: features.map((feature) => ({ ...feature })),
	} as FeatureCollection
}

/** Serialize a GeoJSON `FeatureCollection` to a JSON string. */
export function serializeGeoJson(
	collection: FeatureCollection,
	options?: { pretty?: boolean },
): string {
	return JSON.stringify(collection, null, options?.pretty === false ? undefined : 2)
}

/** Build a downloadable GeoJSON `Blob` and normalized filename. */
export function exportGeoJson(
	collection: FeatureCollection,
	filename = 'features',
	options?: { pretty?: boolean },
): GeoJsonExportResult {
	const json = serializeGeoJson(collection, options)
	const blob = new Blob([json], { type: 'application/geo+json;charset=utf-8' })
	return {
		blob,
		downloadName: `${sanitizeDownloadStem(filename)}.geojson`,
		json,
	}
}

/** Lazily load Earthly's pure shapefile module and import a `.zip` or `.shp` file. */
export async function importShapefile(file: File): Promise<FeatureCollection> {
	const { importShapefile: runImport } = await import('@/features/geo-editor/shapefile')
	return runImport(file)
}

/** Lazily load Earthly's pure shapefile module and export a zipped Shapefile archive. */
export async function exportShapefile(
	collection: FeatureCollection,
	filename = 'features',
): Promise<ShapefileExportResult> {
	const { exportShapefile: runExport } = await import('@/features/geo-editor/shapefile')
	return runExport(collection, filename)
}

/** Lazily load Earthly's pure CSV importer and parse a `.csv` or `.tsv` file with WGS-84 coordinates. */
export async function importCsvAsFeatureCollection(file: File): Promise<FeatureCollection> {
	const { importCsvAsFeatureCollection: runImport } = await import(
		'@/features/geo-editor/csvImport'
	)
	return runImport(file)
}

/** Alias for {@link importCsvAsFeatureCollection}. */
export const importCsv = importCsvAsFeatureCollection

function escapeCsvCell(value: unknown): string {
	if (value === null || value === undefined) return ''
	const raw =
		typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
			? String(value)
			: JSON.stringify(value)
	if (/[",\r\n]/.test(raw)) {
		return `"${raw.replace(/"/g, '""')}"`
	}
	return raw
}

/**
 * Export Point features from a `FeatureCollection` to RFC 4180 CSV with
 * `lat`, `lon`, and flat feature property columns. Non-Point features are
 * skipped and counted in `skippedCount`.
 */
export function exportCsv(collection: FeatureCollection, filename = 'features'): CsvExportResult {
	const rows: Array<{ lat: number; lon: number; properties: Record<string, unknown> }> = []
	const propertyKeys: string[] = []
	const seenKeys = new Set<string>(['lat', 'lon'])
	let skippedCount = 0

	for (const feature of collection.features) {
		if (feature.geometry?.type !== 'Point') {
			skippedCount += 1
			continue
		}
		const [lon, lat] = feature.geometry.coordinates
		if (
			typeof lon !== 'number' ||
			typeof lat !== 'number' ||
			!Number.isFinite(lon) ||
			!Number.isFinite(lat)
		) {
			skippedCount += 1
			continue
		}
		const properties = isRecord(feature.properties) ? feature.properties : {}
		for (const key of Object.keys(properties)) {
			if (!seenKeys.has(key)) {
				seenKeys.add(key)
				propertyKeys.push(key)
			}
		}
		rows.push({ lat, lon, properties })
	}

	if (rows.length === 0) {
		throw new Error('No Point features available for CSV export.')
	}

	const header = ['lat', 'lon', ...propertyKeys]
	const lines = [
		header.map(escapeCsvCell).join(','),
		...rows.map((row) =>
			[row.lat, row.lon, ...propertyKeys.map((key) => row.properties[key])]
				.map(escapeCsvCell)
				.join(','),
		),
	]
	const csv = `${lines.join('\n')}\n`
	const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })

	return {
		blob,
		csv,
		exportedCount: rows.length,
		skippedCount,
		downloadName: `${sanitizeDownloadStem(filename)}.csv`,
	}
}

/** Detect the supported geographic import format from a filename. */
export function detectImportFormat(filename: string): MapEditorImportFormat | null {
	const extension = filename.split('.').pop()?.toLowerCase()
	if (extension === 'geojson' || extension === 'json') return 'geojson'
	if (extension === 'zip' || extension === 'shp') return 'shapefile'
	if (extension === 'csv' || extension === 'tsv') return 'csv'
	return null
}

/**
 * Import a GeoJSON, Shapefile (`.zip` / `.shp`), or CSV/TSV file into a
 * normalized `FeatureCollection`, lazily loading heavy parsers only when needed.
 */
export async function importGeoFile(file: File): Promise<ImportedGeoFileResult> {
	const format = detectImportFormat(file.name)
	if (format === 'geojson') {
		return { format, collection: await importGeoJsonFile(file) }
	}
	if (format === 'shapefile') {
		return { format, collection: await importShapefile(file) }
	}
	if (format === 'csv') {
		return { format, collection: await importCsvAsFeatureCollection(file) }
	}
	throw new Error('Unsupported import format. Use GeoJSON, CSV/TSV, zipped SHP, or .shp.')
}

/** Trigger a browser file download for an exported `Blob`. */
export function triggerBlobDownload(blob: Blob, downloadName: string): void {
	if (typeof document === 'undefined' || typeof URL === 'undefined') return
	const url = URL.createObjectURL(blob)
	try {
		const anchor = document.createElement('a')
		anchor.href = url
		anchor.download = downloadName
		anchor.click()
	} finally {
		URL.revokeObjectURL(url)
	}
}
