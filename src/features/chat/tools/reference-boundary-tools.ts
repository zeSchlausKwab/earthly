import { loadWorldLayer } from '@/lib/geo/worldData'
import { attachEditorDatasetMetadata, type EditorDatasetMetadata } from './editorDatasetMetadata'
import type { ToolEntry } from './registry'
import {
	asFeatureObject,
	asGeometryObject,
	extractMcpToolResult,
	getGeoClient,
	toFiniteNumber,
} from './helpers'

const GEO_CATALOG_SOURCE_MANIFEST_PREFIX = 'earthly:geoCatalogSourceManifest:'

const COUNTRY_ALIASES: Record<string, string> = {
	'czech republic': 'czechia',
	'ivory coast': 'cote d ivoire',
	'russian federation': 'russia',
	'republic of korea': 'south korea',
	'democratic peoples republic of korea': 'north korea',
	usa: 'united states of america',
	us: 'united states of america',
	'united states': 'united states of america',
	uk: 'united kingdom',
}

const ADMIN1_SUFFIX_PATTERNS = [
	/\s+special administrative region$/u,
	/\s+autonomous region$/u,
	/\s+autonomous republic$/u,
	/\s+autonomous province$/u,
	/\s+autonomous community$/u,
	/\s+federal territory$/u,
	/\s+(province|state|region|governorate|prefecture|oblast|krai|republic|territory|department|canton|voivodeship|pradesh|district|county|municipality|land|emirate|parish|division)$/u,
] as const

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalNonEmptyText(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function normalizeCountryKey(value: unknown): string {
	if (typeof value !== 'string') return ''
	const normalized = value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, ' ')
		.trim()
	return COUNTRY_ALIASES[normalized] ?? normalized
}

function normalizeBoundarySearchText(value: unknown): string {
	if (typeof value !== 'string') return ''
	return value
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '')
		.toLocaleLowerCase('en-US')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.replace(/\s+/gu, ' ')
}

function stripAdmin1Suffix(normalized: string): string {
	let current = normalized
	for (const pattern of ADMIN1_SUFFIX_PATTERNS) {
		const stripped = current.replace(pattern, '').trim()
		if (stripped.length > 0) {
			current = stripped
		}
	}
	return current
}

function stringList(value: unknown, max?: number): string[] {
	if (!Array.isArray(value)) return []
	const values = [
		...new Set(
			value
				.filter((item): item is string => typeof item === 'string')
				.map((item) => item.trim())
				.filter(Boolean),
		),
	]
	return max === undefined ? values : values.slice(0, max)
}

export function normalizeReferenceBoundaryNames(
	value: unknown,
	level: 'country' | 'admin1',
): string[] {
	return stringList(value, level === 'country' ? 20 : undefined)
}

export function selectNaturalEarthCountries(
	world: GeoJSON.FeatureCollection,
	names: readonly string[],
	isoA2Codes: readonly string[],
): { features: GeoJSON.Feature[]; missing: string[] } {
	const byName = new Map<string, GeoJSON.Feature>()
	const byCode = new Map<string, GeoJSON.Feature>()
	for (const feature of world.features) {
		const name = normalizeCountryKey(feature.properties?.name)
		const code = String(feature.properties?.iso_a2 ?? '')
			.trim()
			.toUpperCase()
		if (name) byName.set(name, feature)
		if (code) byCode.set(code, feature)
	}

	const selected: GeoJSON.Feature[] = []
	const missing: string[] = []
	const seen = new Set<GeoJSON.Feature>()
	for (const request of names) {
		const match = byName.get(normalizeCountryKey(request))
		if (!match) missing.push(request)
		else if (!seen.has(match)) {
			seen.add(match)
			selected.push(match)
		}
	}
	for (const request of isoA2Codes) {
		const code = request.trim().toUpperCase()
		const match = byCode.get(code)
		if (!match) missing.push(code)
		else if (!seen.has(match)) {
			seen.add(match)
			selected.push(match)
		}
	}

	return {
		features: selected.map((feature) => ({
			...feature,
			properties: {
				...(feature.properties ?? {}),
				sourceDataset: 'Natural Earth countries_110m',
				sourceKind: 'bundled_world_layer',
				geometryPrecision: 'generalized',
				mappingBasis: 'Natural Earth 1:110m present-day country boundary',
			},
		})),
		missing,
	}
}

function effectiveQueryTexts(requestedName: string, metadata: Record<string, unknown> | null): Set<string> {
	const texts = new Set<string>()
	const add = (value: unknown) => {
		const normalized = normalizeBoundarySearchText(value)
		if (normalized) texts.add(normalized)
	}
	add(requestedName)
	const query = metadata && isRecord(metadata.query) ? metadata.query : null
	const diagnostics = query && isRecord(query.diagnostics) ? query.diagnostics : null
	for (const key of ['textRelaxation', 'textRecovery'] as const) {
		const recovery = diagnostics && isRecord(diagnostics[key]) ? diagnostics[key] : null
		add(recovery?.effectiveText)
	}
	return texts
}

function pickBestGeoCatalogAdmin1Candidate(
	rawItems: unknown[],
	requestedName: string,
	metadata: Record<string, unknown> | null,
): Record<string, unknown> | null {
	const exactTexts = effectiveQueryTexts(requestedName, metadata)
	const strippedTexts = new Set<string>()
	for (const text of exactTexts) {
		const stripped = stripAdmin1Suffix(text)
		if (stripped) strippedTexts.add(stripped)
	}

	let best: { item: Record<string, unknown>; score: number; index: number } | null = null

	for (let index = 0; index < rawItems.length; index += 1) {
		const candidate = rawItems[index]
		if (!isRecord(candidate) || typeof candidate.id !== 'string' || !candidate.id.trim()) {
			continue
		}
		if (candidate.kind !== undefined && candidate.kind !== 'admin') continue
		if (typeof candidate.adminLevel === 'number' && candidate.adminLevel !== 1) continue
		const categories = Array.isArray(candidate.categories)
			? candidate.categories.filter((value): value is string => typeof value === 'string')
			: []
		if (categories.includes('administrative-label')) continue

		const normalizedName = normalizeBoundarySearchText(candidate.name)
		const strippedName = stripAdmin1Suffix(normalizedName)
		const aliases = Array.isArray(candidate.aliases)
			? candidate.aliases
					.filter((value): value is string => typeof value === 'string')
					.map((value) => normalizeBoundarySearchText(value))
					.filter(Boolean)
			: []

		let matchScore = 0
		if (normalizedName && exactTexts.has(normalizedName)) {
			matchScore = 200
		} else if (aliases.some((alias) => exactTexts.has(alias))) {
			matchScore = 180
		} else if (strippedName && (strippedTexts.has(strippedName) || exactTexts.has(strippedName))) {
			matchScore = 120
		} else if (
			aliases.some((alias) => {
				const strippedAlias = stripAdmin1Suffix(alias)
				return Boolean(strippedAlias) && (strippedTexts.has(strippedAlias) || exactTexts.has(strippedAlias))
			})
		) {
			matchScore = 100
		}

		// Require a direct name/alias or admin-suffix-equivalent match so unrelated
		// prefix hits (e.g. "Baja California" for "California") cleanly fall back.
		if (matchScore === 0) continue

		const properties = isRecord(candidate.properties) ? candidate.properties : {}
		let score = matchScore
		if (properties.isLand === true || properties.class === 'land') score += 30
		if (properties.isLand === false || properties.class === 'maritime') score -= 30
		if (categories.includes('administrative-boundary')) score += 15
		if (typeof candidate.importance === 'number' && Number.isFinite(candidate.importance)) {
			score += Math.min(10, Math.max(0, candidate.importance / 20))
		}

		if (!best || score > best.score) {
			best = { item: candidate, score, index }
		}
	}

	return best?.item ?? null
}

function extractOptionalCatalogManifest(metadata: Record<string, unknown> | null): {
	propertyName: string
	manifestJson: string
	snapshotId: string
	sources: Array<Record<string, unknown>>
} | null {
	if (!metadata || !isRecord(metadata.snapshot)) return null
	const snapshot = metadata.snapshot
	const snapshotId = optionalNonEmptyText(snapshot.id)
	const createdAt = optionalNonEmptyText(snapshot.createdAt)
	if (!snapshotId || !createdAt || !Number.isFinite(Date.parse(createdAt))) return null
	if (snapshot.schemaVersion !== 1) return null
	if (!Array.isArray(snapshot.sources) || snapshot.sources.length === 0) return null

	const sources = snapshot.sources.filter(
		(source): source is Record<string, unknown> =>
			isRecord(source) &&
			Boolean(optionalNonEmptyText(source.name)) &&
			Boolean(optionalNonEmptyText(source.release)),
	)
	if (sources.length === 0) return null

	return {
		propertyName: `${GEO_CATALOG_SOURCE_MANIFEST_PREFIX}${snapshotId}`,
		manifestJson: JSON.stringify({
			schemaVersion: 1,
			snapshotId,
			createdAt,
			sources,
		}),
		snapshotId,
		sources,
	}
}

function buildGeoCatalogAdminFeature(
	item: Record<string, unknown>,
	requestedName: string,
	geometry: GeoJSON.Polygon | GeoJSON.MultiPolygon,
	manifestInfo: ReturnType<typeof extractOptionalCatalogManifest>,
): GeoJSON.Feature {
	const itemProperties = isRecord(item.properties) ? item.properties : {}
	const itemSource = isRecord(item.source) ? item.source : null
	const sourceName = optionalNonEmptyText(itemSource?.name)
	const sourceRelease = optionalNonEmptyText(itemSource?.release)
	const sourceRecordId = optionalNonEmptyText(itemSource?.recordId)
	const declaredSource =
		manifestInfo && sourceName && sourceRelease
			? manifestInfo.sources.find(
					(candidate) => candidate.name === sourceName && candidate.release === sourceRelease,
				)
			: undefined
	const attribution = optionalNonEmptyText(declaredSource?.attribution)
	const license = optionalNonEmptyText(declaredSource?.license)

	const properties: GeoJSON.GeoJsonProperties = {
		catalogId: item.id,
		name: optionalNonEmptyText(item.name) ?? requestedName,
		kind: 'admin',
		adminLevel: typeof item.adminLevel === 'number' && Number.isFinite(item.adminLevel) ? item.adminLevel : 1,
		...(optionalNonEmptyText(item.countryCode) ? { countryCode: optionalNonEmptyText(item.countryCode) } : {}),
		...(typeof itemProperties.subtype === 'string' ? { subtype: itemProperties.subtype } : {}),
		...(typeof itemProperties.wikidata === 'string' ? { wikidata: itemProperties.wikidata } : {}),
		sourceDataset: 'Earthly GeoCatalog (Overture Maps)',
		sourceKind: 'geocatalog_admin1',
		mappingBasis: 'Earthly GeoCatalog admin-1 administrative boundary (Overture Maps)',
		...(manifestInfo && sourceName && sourceRelease
			? {
					source: {
						name: sourceName,
						release: sourceRelease,
						...(sourceRecordId ? { recordId: sourceRecordId } : {}),
						snapshotId: manifestInfo.snapshotId,
						manifestProperty: manifestInfo.propertyName,
						...(attribution ? { attribution } : {}),
						...(license ? { license } : {}),
					},
				}
			: {}),
	}

	return {
		type: 'Feature',
		id: typeof item.id === 'string' ? item.id : undefined,
		geometry,
		properties,
	}
}

async function getAdminBoundariesFromOsm(
	client: ReturnType<typeof getGeoClient>,
	names: readonly string[],
	countryCode: string | undefined,
	adminLevel: number,
	maxPointsPerRing: number | undefined,
	coordinatePrecision: number | undefined,
	tolerateErrors: boolean,
): Promise<{ featuresByName: Map<string, GeoJSON.Feature>; missing: string[] }> {
	const featuresByName = new Map<string, GeoJSON.Feature>()
	const missing: string[] = []
	for (const name of names) {
		try {
			const resolved = extractMcpToolResult(
				'resolve_osm_entity',
				await client.ResolveOsmEntity(name, 3, 'relation', adminLevel, countryCode),
			)
			const candidates = Array.isArray(resolved.candidates) ? resolved.candidates : []
			const candidate = candidates.find((value) => {
				if (!value || typeof value !== 'object') return false
				const record = value as Record<string, unknown>
				return record.osmType === 'relation' && typeof record.osmId === 'number'
			}) as Record<string, unknown> | undefined
			if (!candidate || typeof candidate.osmId !== 'number') {
				missing.push(name)
				continue
			}
			const relationId = Math.floor(candidate.osmId)
			const relation = extractMcpToolResult(
				'get_osm_relation_geometry',
				await client.GetOsmRelationGeometry(
					relationId,
					coordinatePrecision ?? 5,
					maxPointsPerRing ?? 5_000,
				),
			)
			const feature = asFeatureObject(relation.feature)
			if (!feature) {
				missing.push(name)
				continue
			}
			featuresByName.set(name, {
				...feature,
				properties: {
					...(feature.properties ?? {}),
					name: typeof feature.properties?.name === 'string' ? feature.properties.name : name,
					sourceDataset: 'OpenStreetMap administrative relation',
					sourceKind: 'osm_admin_relation',
					sourceRelationId: relationId,
					mappingBasis: `Present-day OSM administrative boundary (admin_level=${adminLevel})`,
				},
			})
		} catch (error) {
			if (tolerateErrors || featuresByName.size > 0) {
				missing.push(name)
				continue
			}
			throw error
		}
	}
	return { featuresByName, missing }
}

async function getAdminBoundaries(
	names: readonly string[],
	countryCode: string | undefined,
	adminLevel: number,
	maxPointsPerRing: number | undefined,
	coordinatePrecision: number | undefined,
): Promise<{
	features: GeoJSON.Feature[]
	missing: string[]
	source: string
	editorDatasetMetadata?: EditorDatasetMetadata
}> {
	const client = getGeoClient()
	const isoCountryCode =
		countryCode && /^[A-Z]{2}$/u.test(countryCode) ? countryCode : undefined
	const geoCatalogMatches = new Map<string, string>()
	const unresolvedForOsm: string[] = []
	let geoCatalogUnavailable = false

	// 1. Try Earthly's fast self-hosted Overture GeoCatalog first (kinds=['admin'], adminLevels=[1]).
	for (const name of names) {
		if (geoCatalogUnavailable) {
			unresolvedForOsm.push(name)
			continue
		}
		try {
			const response = await client.callRemoteTool<Record<string, unknown>>('query_geography', {
				text: name,
				kinds: ['admin'],
				adminLevels: [1],
				...(isoCountryCode ? { countryCode: isoCountryCode } : {}),
				limit: 10,
				includeGeometry: false,
			})
			const result = extractMcpToolResult('query_geography', response)
			const items = Array.isArray(result.items) ? result.items : []
			const metadata = isRecord(result.metadata) ? result.metadata : null
			const candidate = pickBestGeoCatalogAdmin1Candidate(items, name, metadata)
			if (candidate && typeof candidate.id === 'string') {
				geoCatalogMatches.set(name, candidate.id)
			} else {
				unresolvedForOsm.push(name)
			}
		} catch {
			geoCatalogUnavailable = true
			unresolvedForOsm.push(name)
		}
	}

	// 2. Batch-fetch matched GeoCatalog geometries by stable id (with optional simplification caps).
	const geoCatalogFeaturesByName = new Map<string, GeoJSON.Feature>()
	let editorDatasetMetadata: EditorDatasetMetadata | undefined
	if (geoCatalogMatches.size > 0) {
		const uniqueIds = Array.from(new Set(geoCatalogMatches.values()))
		try {
			const geometryResponse = await client.callRemoteTool<Record<string, unknown>>(
				'query_geography',
				{
					ids: uniqueIds,
					limit: uniqueIds.length,
					includeGeometry: true,
					...(maxPointsPerRing !== undefined ? { maxPointsPerRing } : {}),
					...(coordinatePrecision !== undefined ? { coordinatePrecision } : {}),
				},
			)
			const geometryResult = extractMcpToolResult('query_geography', geometryResponse)
			const items = Array.isArray(geometryResult.items) ? geometryResult.items : []
			const metadata = isRecord(geometryResult.metadata) ? geometryResult.metadata : null
			const manifestInfo = extractOptionalCatalogManifest(metadata)

			const itemsById = new Map<string, Record<string, unknown>>()
			for (const item of items) {
				if (isRecord(item) && typeof item.id === 'string') {
					itemsById.set(item.id, item)
				}
			}

			for (const [requestedName, catalogId] of geoCatalogMatches.entries()) {
				const item = itemsById.get(catalogId)
				const geometry = item ? asGeometryObject(item.geometry) : null
				if (
					item &&
					geometry &&
					(geometry.type === 'Polygon' || geometry.type === 'MultiPolygon')
				) {
					geoCatalogFeaturesByName.set(
						requestedName,
						buildGeoCatalogAdminFeature(item, requestedName, geometry, manifestInfo),
					)
				} else {
					unresolvedForOsm.push(requestedName)
				}
			}

			if (geoCatalogFeaturesByName.size > 0 && manifestInfo) {
				editorDatasetMetadata = {
					properties: {
						[manifestInfo.propertyName]: manifestInfo.manifestJson,
					},
				}
			}
		} catch {
			for (const requestedName of geoCatalogMatches.keys()) {
				unresolvedForOsm.push(requestedName)
			}
		}
	}

	// 3. Fall back to OSM/Overpass ONLY for names missing from GeoCatalog or when GeoCatalog is unavailable.
	const osmFallback =
		unresolvedForOsm.length > 0
			? await getAdminBoundariesFromOsm(
					client,
					unresolvedForOsm,
					countryCode,
					adminLevel,
					maxPointsPerRing,
					coordinatePrecision,
					geoCatalogFeaturesByName.size > 0,
				)
			: { featuresByName: new Map<string, GeoJSON.Feature>(), missing: [] }

	const features: GeoJSON.Feature[] = []
	const seenIds = new Set<string>()
	let geoCatalogCount = 0
	let osmCount = 0
	for (const name of names) {
		const geoFeature = geoCatalogFeaturesByName.get(name)
		if (geoFeature) {
			const dedupeKey = typeof geoFeature.id === 'string' ? `gc:${geoFeature.id}` : `gc-name:${name}`
			if (!seenIds.has(dedupeKey)) {
				seenIds.add(dedupeKey)
				features.push(geoFeature)
				geoCatalogCount += 1
			}
			continue
		}
		const osmFeature = osmFallback.featuresByName.get(name)
		if (osmFeature) {
			const dedupeKey =
				typeof osmFeature.properties?.sourceRelationId === 'number'
					? `osm:${osmFeature.properties.sourceRelationId}`
					: `osm-name:${name}`
			if (!seenIds.has(dedupeKey)) {
				seenIds.add(dedupeKey)
				features.push(osmFeature)
				osmCount += 1
			}
		}
	}

	const source =
		geoCatalogCount > 0 && osmCount > 0
			? 'earthly_geocatalog_admin1+openstreetmap_admin_relations'
			: geoCatalogCount > 0
				? 'earthly_geocatalog_admin1'
				: 'openstreetmap_admin_relations'

	return {
		features,
		missing: osmFallback.missing,
		source,
		...(editorDatasetMetadata ? { editorDatasetMetadata } : {}),
	}
}

/** Register the source-selecting facade used instead of exposing boundary plumbing. */
export function registerReferenceBoundaryTools(register: (entry: ToolEntry) => void): void {
	register({
		name: 'get_reference_boundaries',
		kind: 'host-builtin',
		schema: {
			type: 'function',
			function: {
				name: 'get_reference_boundaries',
				description:
					"Get reference boundaries with the host choosing the appropriate source. Country/nation-state boundaries always come from the fast bundled Natural Earth layer. States, provinces, and other admin-1 regions query Earthly's fast self-hosted Overture GeoCatalog first (kinds=['admin'], adminLevels=[1]) and fall back to OSM relations only if GeoCatalog returns no match or is unavailable. Request only boundaries that are thematic content; the basemap already supplies surrounding geographic context.",
				parameters: {
					type: 'object',
					properties: {
						level: {
							type: 'string',
							description:
								'Boundary kind. Use country for sovereign states and admin1 for states/provinces/regions.',
							enum: ['country', 'admin1'],
						},
						names: {
							type: 'array',
							description:
								'Boundary names. Country requests may batch up to 20; admin1 requests may include all requested regions in one call.',
						},
						isoA2Codes: {
							type: 'array',
							description: 'Optional ISO alpha-2 codes for country boundaries.',
						},
						countryCode: {
							type: 'string',
							description: 'Optional ISO alpha-2 constraint for admin1 name resolution.',
						},
						adminLevel: {
							type: 'number',
							description:
								'OSM admin_level used only when falling back to OpenStreetMap relations for admin1 boundaries. Defaults to 4.',
						},
						maxPointsPerRing: {
							type: 'number',
							description:
								'Optional maximum vertices per ring/path (50-20000) for admin1 boundary geometry.',
						},
						coordinatePrecision: {
							type: 'number',
							description:
								'Optional coordinate decimal precision (3-7) for admin1 boundary geometry.',
						},
						toEditor: {
							type: 'boolean',
							description: 'Import the returned boundaries into the editor.',
						},
						replaceExisting: {
							type: 'boolean',
							description: 'When toEditor=true, replace existing features instead of appending.',
						},
					},
					required: ['level'],
				},
			},
		},
		handler: async (args) => {
			const level = args.level === 'admin1' ? 'admin1' : args.level === 'country' ? 'country' : null
			if (!level) throw new Error('level must be country or admin1')
			const names = normalizeReferenceBoundaryNames(args.names, level)
			const isoA2Codes = stringList(args.isoA2Codes, 20)
			if (names.length === 0 && (level !== 'country' || isoA2Codes.length === 0)) {
				throw new Error('names must contain at least one boundary name')
			}

			if (level === 'country') {
				const result = selectNaturalEarthCountries(
					await loadWorldLayer('countries_110m'),
					names,
					isoA2Codes,
				)
				return {
					level,
					source: 'natural_earth_countries_110m',
					count: result.features.length,
					...result,
				}
			}

			const countryCode =
				typeof args.countryCode === 'string' && args.countryCode.trim().length > 0
					? args.countryCode.trim().toUpperCase()
					: undefined
			const adminLevel =
				typeof args.adminLevel === 'number' && Number.isFinite(args.adminLevel)
					? Math.max(3, Math.min(10, Math.floor(args.adminLevel)))
					: 4
			const rawMaxPoints = toFiniteNumber(args.maxPointsPerRing)
			const maxPointsPerRing =
				rawMaxPoints !== undefined
					? Math.max(50, Math.min(20_000, Math.floor(rawMaxPoints)))
					: undefined
			const rawPrecision = toFiniteNumber(args.coordinatePrecision)
			const coordinatePrecision =
				rawPrecision !== undefined
					? Math.max(3, Math.min(7, Math.floor(rawPrecision)))
					: undefined
			const result = await getAdminBoundaries(
				names,
				countryCode,
				adminLevel,
				maxPointsPerRing,
				coordinatePrecision,
			)
			const output = {
				level,
				source: result.source,
				adminLevel,
				count: result.features.length,
				features: result.features,
				missing: result.missing,
			}
			return result.editorDatasetMetadata
				? attachEditorDatasetMetadata(output, result.editorDatasetMetadata)
				: output
		},
	})
}
