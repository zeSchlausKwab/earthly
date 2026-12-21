import { afterEach, describe, expect, test } from 'bun:test'
import { EarthlyGeoServerClient } from '@/ctxcn/EarthlyGeoServerClient'
import { primeWorldLayerForTest, resetWorldDataForTest } from '@/lib/geo/worldData'
import { getEditorDatasetMetadata } from './editorDatasetMetadata'
import { isToolError } from './errors'
import { normalizeReferenceBoundaryNames } from './reference-boundary-tools'
import { dispatch, registry } from './registry'

describe('source-selecting reference boundaries', () => {
	afterEach(() => resetWorldDataForTest())

	test('serves nation-state boundaries from bundled Natural Earth in one batch', async () => {
		primeWorldLayerForTest('countries_110m', {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					properties: { name: 'Germany', iso_a2: 'DE' },
					geometry: {
						type: 'Polygon',
						coordinates: [
							[
								[5, 47],
								[15, 47],
								[15, 55],
								[5, 47],
							],
						],
					},
				},
			],
		})

		const result = (await dispatch('get_reference_boundaries', {
			level: 'country',
			names: ['Germany'],
		})) as Record<string, unknown>

		expect(result.source).toBe('natural_earth_countries_110m')
		expect(result.count).toBe(1)
		expect((result.features as GeoJSON.Feature[])[0]?.properties?.sourceDataset).toContain(
			'Natural Earth',
		)
	})

	test('keeps the legacy country-boundary tool on Natural Earth too', async () => {
		primeWorldLayerForTest('countries_110m', {
			type: 'FeatureCollection',
			features: [
				{
					type: 'Feature',
					properties: { name: 'Poland', iso_a2: 'PL' },
					geometry: {
						type: 'Polygon',
						coordinates: [
							[
								[14, 49],
								[24, 49],
								[24, 55],
								[14, 49],
							],
						],
					},
				},
			],
		})

		const result = (await dispatch('get_country_boundary', { countryCode: 'PL' })) as Record<
			string,
			unknown
		>

		expect(result.source).toBe('natural_earth_countries_110m')
		expect((result.feature as GeoJSON.Feature).properties?.geometryPrecision).toBe('generalized')
	})

	test('does not cap admin1 boundary batches', () => {
		const names = Array.from({ length: 25 }, (_, index) => `Region ${index + 1}`)

		expect(normalizeReferenceBoundaryNames(names, 'admin1')).toEqual(names)
	})

	test('advertises GeoCatalog-first admin1 resolution with OSM fallback', () => {
		const entry = registry.get('get_reference_boundaries')
		expect(entry).toBeDefined()
		const description = entry?.schema.function.description.toLowerCase() ?? ''
		expect(description).toContain('overture geocatalog first')
		expect(description).toContain('fall back to osm')
		expect(entry?.schema.function.parameters.properties).toHaveProperty('maxPointsPerRing')
		expect(entry?.schema.function.parameters.properties).toHaveProperty('coordinatePrecision')
	})

	test('queries GeoCatalog admin1 first, prefers land boundaries, forwards maxPointsPerRing, and skips OSM', async () => {
		const originalCall = EarthlyGeoServerClient.prototype.callRemoteTool
		const originalResolve = EarthlyGeoServerClient.prototype.ResolveOsmEntity
		const originalRelation = EarthlyGeoServerClient.prototype.GetOsmRelationGeometry
		const remoteCalls: Array<{ name: string; args: Record<string, unknown> }> = []
		let osmCalls = 0

		const balochistanPolygon: GeoJSON.Polygon = {
			type: 'Polygon',
			coordinates: [
				[
					[61.0, 25.0],
					[70.0, 25.0],
					[70.0, 32.0],
					[61.0, 32.0],
					[61.0, 25.0],
				],
			],
		}
		const snapshotMeta = {
			id: 'overture-2026-08',
			createdAt: '2026-08-28T00:00:00Z',
			schemaVersion: 1,
			sources: [
				{
					name: 'Overture Maps',
					release: '2026-08-19.0',
					attribution: 'Overture Maps Foundation',
					license: 'CDLA-Permissive-2.0',
				},
			],
		}

		EarthlyGeoServerClient.prototype.callRemoteTool = async <T = unknown>(
			name: string,
			args: Record<string, unknown>,
		) => {
			remoteCalls.push({ name, args })
			if (args.includeGeometry === false) {
				return {
					result: {
						items: [
							{
								id: 'overture:divisions:division:balochistan-label',
								kind: 'admin',
								name: 'Balochistan',
								aliases: [],
								categories: ['administrative-label', 'region'],
								countryCode: 'PK',
								adminLevel: 1,
								importance: 95,
								source: { name: 'Overture Maps', release: '2026-08-19.0' },
								properties: { overtureType: 'division' },
							},
							{
								id: 'overture:divisions:division_area:balochistan-maritime',
								kind: 'admin',
								name: 'Balochistan',
								aliases: [],
								categories: ['administrative-boundary', 'region'],
								countryCode: 'PK',
								adminLevel: 1,
								importance: 85,
								source: { name: 'Overture Maps', release: '2026-08-19.0' },
								properties: { overtureType: 'division_area', isLand: false, class: 'maritime' },
							},
							{
								id: 'overture:divisions:division_area:balochistan-land',
								kind: 'admin',
								name: 'Balochistan',
								aliases: ['Balochistan Province'],
								categories: ['administrative-boundary', 'region'],
								countryCode: 'PK',
								adminLevel: 1,
								importance: 85,
								source: { name: 'Overture Maps', release: '2026-08-19.0' },
								properties: { overtureType: 'division_area', isLand: true, class: 'land' },
							},
						],
						metadata: { snapshot: snapshotMeta, query: { returned: 3, limit: 10, hasMore: false } },
					},
				} as T
			}
			return {
				result: {
					items: [
						{
							id: 'overture:divisions:division_area:balochistan-land',
							kind: 'admin',
							name: 'Balochistan',
							aliases: ['Balochistan Province'],
							categories: ['administrative-boundary', 'region'],
							countryCode: 'PK',
							adminLevel: 1,
							importance: 85,
							source: { name: 'Overture Maps', release: '2026-08-19.0', recordId: 'gers-baloch' },
							properties: { subtype: 'region', isLand: true },
							geometry: balochistanPolygon,
						},
					],
					metadata: { snapshot: snapshotMeta, query: { returned: 1, limit: 1, hasMore: false } },
				},
			} as T
		}
		EarthlyGeoServerClient.prototype.ResolveOsmEntity = async () => {
			osmCalls += 1
			throw new Error('OSM should not be called when GeoCatalog resolves admin1')
		}
		EarthlyGeoServerClient.prototype.GetOsmRelationGeometry = async () => {
			osmCalls += 1
			throw new Error('OSM should not be called when GeoCatalog resolves admin1')
		}

		try {
			const result = (await dispatch('get_reference_boundaries', {
				level: 'admin1',
				names: ['Balochistan Province'],
				countryCode: 'pk',
				maxPointsPerRing: 1200,
				coordinatePrecision: 4,
			})) as {
				source: string
				count: number
				features: GeoJSON.Feature[]
				missing: string[]
			}

			expect(osmCalls).toBe(0)
			expect(remoteCalls).toHaveLength(2)
			expect(remoteCalls[0]).toEqual({
				name: 'query_geography',
				args: {
					text: 'Balochistan Province',
					kinds: ['admin'],
					adminLevels: [1],
					countryCode: 'PK',
					limit: 10,
					includeGeometry: false,
				},
			})
			expect(remoteCalls[1]).toEqual({
				name: 'query_geography',
				args: {
					ids: ['overture:divisions:division_area:balochistan-land'],
					limit: 1,
					includeGeometry: true,
					maxPointsPerRing: 1200,
					coordinatePrecision: 4,
				},
			})
			expect(result.source).toBe('earthly_geocatalog_admin1')
			expect(result.count).toBe(1)
			expect(result.missing).toEqual([])
			expect(result.features[0]?.id).toBe('overture:divisions:division_area:balochistan-land')
			expect(result.features[0]?.properties).toMatchObject({
				catalogId: 'overture:divisions:division_area:balochistan-land',
				name: 'Balochistan',
				sourceKind: 'geocatalog_admin1',
				adminLevel: 1,
				countryCode: 'PK',
			})
			const datasetMeta = getEditorDatasetMetadata(result)
			expect(
				datasetMeta?.properties['earthly:geoCatalogSourceManifest:overture-2026-08'],
			).toContain('Overture Maps')
		} finally {
			EarthlyGeoServerClient.prototype.callRemoteTool = originalCall
			EarthlyGeoServerClient.prototype.ResolveOsmEntity = originalResolve
			EarthlyGeoServerClient.prototype.GetOsmRelationGeometry = originalRelation
		}
	})

	test('falls back to OSM when GeoCatalog has no exact match or is unavailable', async () => {
		const originalCall = EarthlyGeoServerClient.prototype.callRemoteTool
		const originalResolve = EarthlyGeoServerClient.prototype.ResolveOsmEntity
		const originalRelation = EarthlyGeoServerClient.prototype.GetOsmRelationGeometry

		const osmCalls: Array<{ name: string; maxPoints?: number; precision?: number }> = []
		const fallbackFeature: GeoJSON.Feature = {
			type: 'Feature',
			id: 'relation/165475',
			properties: { name: 'California' },
			geometry: {
				type: 'Polygon',
				coordinates: [
					[
						[-124, 32],
						[-114, 32],
						[-114, 42],
						[-124, 42],
						[-124, 32],
					],
				],
			},
		}

		// Case 1: GeoCatalog returns only an unrelated prefix hit ("Baja California") for "California".
		EarthlyGeoServerClient.prototype.callRemoteTool = async <T = unknown>() =>
			({
				result: {
					items: [
						{
							id: 'overture:divisions:division_area:baja-california',
							kind: 'admin',
							name: 'Baja California',
							aliases: [],
							categories: ['administrative-boundary', 'region'],
							countryCode: 'MX',
							adminLevel: 1,
							importance: 85,
							source: { name: 'Overture Maps', release: '2026-08-19.0' },
							properties: { isLand: true },
						},
					],
					metadata: {
						snapshot: { id: 'mx', createdAt: '2026-08-28T00:00:00Z', schemaVersion: 1, sources: [] },
						query: { returned: 1, limit: 10, hasMore: false },
					},
				},
			}) as T
		EarthlyGeoServerClient.prototype.ResolveOsmEntity = async (query) => {
			osmCalls.push({ name: query })
			return {
				result: {
					query,
					count: 1,
					candidates: [
						{
							placeId: 1,
							displayName: `${query}, US`,
							osmType: 'relation',
							osmId: 165475,
							class: 'boundary',
							type: 'administrative',
							coordinates: { lat: 37, lon: -119 },
							boundingbox: [-124, 32, -114, 42],
						},
					],
				},
			}
		}
		EarthlyGeoServerClient.prototype.GetOsmRelationGeometry = async (
			relationId,
			precision,
			maxPoints,
		) => {
			osmCalls.push({ name: `rel:${relationId}`, precision, maxPoints })
			return {
				result: {
					relationId,
					feature: fallbackFeature,
				},
			}
		}

		try {
			const noMatchFallback = (await dispatch('get_reference_boundaries', {
				level: 'admin1',
				names: ['California'],
				countryCode: 'US',
				maxPointsPerRing: 900,
				coordinatePrecision: 4,
			})) as { source: string; count: number; features: GeoJSON.Feature[]; missing: string[] }

			expect(noMatchFallback.source).toBe('openstreetmap_admin_relations')
			expect(noMatchFallback.count).toBe(1)
			expect(noMatchFallback.features[0]?.properties?.sourceKind).toBe('osm_admin_relation')
			expect(osmCalls).toEqual([
				{ name: 'California' },
				{ name: 'rel:165475', precision: 4, maxPoints: 900 },
			])

			// Case 2: GeoCatalog throws snapshot_unavailable -> skips remaining GeoCatalog calls and falls back to OSM.
			osmCalls.length = 0
			let geoCatalogAttempts = 0
			EarthlyGeoServerClient.prototype.callRemoteTool = async () => {
				geoCatalogAttempts += 1
				throw new Error('snapshot_unavailable: GeoCatalog snapshot is unavailable')
			}

			const unavailableFallback = (await dispatch('get_reference_boundaries', {
				level: 'admin1',
				names: ['California', 'Nevada'],
				countryCode: 'US',
			})) as { source: string; count: number; features: GeoJSON.Feature[] }

			expect(geoCatalogAttempts).toBe(1)
			expect(unavailableFallback.source).toBe('openstreetmap_admin_relations')
			expect(unavailableFallback.count).toBe(1) // deduped by same mocked relationId
		} finally {
			EarthlyGeoServerClient.prototype.callRemoteTool = originalCall
			EarthlyGeoServerClient.prototype.ResolveOsmEntity = originalResolve
			EarthlyGeoServerClient.prototype.GetOsmRelationGeometry = originalRelation
		}
	})

	test('combines GeoCatalog hits with OSM fallback for missing regions in the same admin1 batch', async () => {
		const originalCall = EarthlyGeoServerClient.prototype.callRemoteTool
		const originalResolve = EarthlyGeoServerClient.prototype.ResolveOsmEntity
		const originalRelation = EarthlyGeoServerClient.prototype.GetOsmRelationGeometry

		const snapshotMeta = {
			id: 'overture-2026-08',
			createdAt: '2026-08-28T00:00:00Z',
			schemaVersion: 1,
			sources: [{ name: 'Overture Maps', release: '2026-08-19.0' }],
		}

		EarthlyGeoServerClient.prototype.callRemoteTool = async <T = unknown>(
			_name: string,
			args: Record<string, unknown>,
		) => {
			if (args.includeGeometry === false && args.text === 'Erbil') {
				return {
					result: {
						items: [
							{
								id: 'overture:divisions:division_area:erbil',
								kind: 'admin',
								name: 'Erbil Governorate',
								aliases: [],
								categories: ['administrative-boundary', 'region'],
								countryCode: 'IQ',
								adminLevel: 1,
								importance: 85,
								source: { name: 'Overture Maps', release: '2026-08-19.0' },
								properties: { isLand: true },
							},
						],
						metadata: { snapshot: snapshotMeta, query: { returned: 1, limit: 10, hasMore: false } },
					},
				} as T
			}
			if (args.includeGeometry === false) {
				return {
					result: {
						items: [],
						metadata: { snapshot: snapshotMeta, query: { returned: 0, limit: 10, hasMore: false } },
					},
				} as T
			}
			return {
				result: {
					items: [
						{
							id: 'overture:divisions:division_area:erbil',
							kind: 'admin',
							name: 'Erbil Governorate',
							aliases: [],
							categories: ['administrative-boundary', 'region'],
							countryCode: 'IQ',
							adminLevel: 1,
							importance: 85,
							source: { name: 'Overture Maps', release: '2026-08-19.0' },
							properties: { isLand: true },
							geometry: {
								type: 'Polygon',
								coordinates: [
									[
										[43.5, 35.5],
										[45.0, 35.5],
										[45.0, 37.0],
										[43.5, 35.5],
									],
								],
							},
						},
					],
					metadata: { snapshot: snapshotMeta, query: { returned: 1, limit: 1, hasMore: false } },
				},
			} as T
		}
		EarthlyGeoServerClient.prototype.ResolveOsmEntity = async (query) => ({
			result: {
				query,
				count: 1,
				candidates: [
					{
						placeId: 2,
						displayName: `${query}, IQ`,
						osmType: 'relation',
						osmId: 3244382,
						class: 'boundary',
						type: 'administrative',
						coordinates: { lat: 36.8, lon: 43.0 },
						boundingbox: [42.5, 36.5, 43.5, 37.3],
					},
				],
			},
		})
		EarthlyGeoServerClient.prototype.GetOsmRelationGeometry = async (relationId) => ({
			result: {
				relationId,
				feature: {
					type: 'Feature',
					id: `relation/${relationId}`,
					properties: { name: 'Dohuk' },
					geometry: {
						type: 'Polygon',
						coordinates: [
							[
								[42.5, 36.5],
								[43.5, 36.5],
								[43.5, 37.3],
								[42.5, 36.5],
							],
						],
					},
				},
			},
		})

		try {
			const result = (await dispatch('get_reference_boundaries', {
				level: 'admin1',
				names: ['Erbil', 'Dohuk'],
				countryCode: 'IQ',
			})) as { source: string; count: number; features: GeoJSON.Feature[]; missing: string[] }

			expect(result.source).toBe('earthly_geocatalog_admin1+openstreetmap_admin_relations')
			expect(result.count).toBe(2)
			expect(result.missing).toEqual([])
			expect(result.features.map((feature) => feature.properties?.sourceKind)).toEqual([
				'geocatalog_admin1',
				'osm_admin_relation',
			])
		} finally {
			EarthlyGeoServerClient.prototype.callRemoteTool = originalCall
			EarthlyGeoServerClient.prototype.ResolveOsmEntity = originalResolve
			EarthlyGeoServerClient.prototype.GetOsmRelationGeometry = originalRelation
		}
	})
})

describe('query_geography simplification parameter forwarding', () => {
	test('forwards maxPointsPerRing and coordinatePrecision on direct id and auto-selected imports and validates bounds', async () => {
		const originalCall = EarthlyGeoServerClient.prototype.callRemoteTool
		const calls: Array<Record<string, unknown>> = []
		EarthlyGeoServerClient.prototype.callRemoteTool = async <T = unknown>(
			_name: string,
			args: Record<string, unknown>,
		) => {
			calls.push(args)
			return {
				result: {
					items: [
						{
							id: 'overture:divisions:division_area:balochistan',
							kind: 'admin',
							name: 'Balochistan',
							aliases: [],
							categories: ['administrative-boundary', 'region'],
							countryCode: 'PK',
							adminLevel: 1,
							bbox: [61, 25, 70, 32],
							center: { longitude: 66.5, latitude: 28.5 },
							importance: 85,
							source: { name: 'Overture Maps', release: '2026-08-19.0' },
							properties: { subtype: 'region' },
							...(args.includeGeometry === true
								? {
										geometry: {
											type: 'Polygon',
											coordinates: [
												[
													[61, 25],
													[70, 25],
													[70, 32],
													[61, 25],
												],
											],
										},
									}
								: {}),
						},
					],
					metadata: {
						snapshot: {
							id: 'fixture',
							createdAt: '2026-08-28T00:00:00Z',
							schemaVersion: 1,
							sources: [{ name: 'Overture Maps', release: '2026-08-19.0' }],
						},
						query: { returned: 1, limit: 20, hasMore: false },
					},
				},
			} as T
		}

		try {
			// Direct stable-id import forwards both simplification options.
			await dispatch('query_geography', {
				ids: ['overture:divisions:division_area:balochistan'],
				maxPointsPerRing: 800,
				coordinatePrecision: 4,
				toEditor: true,
			})
			expect(calls[0]).toEqual({
				ids: ['overture:divisions:division_area:balochistan'],
				maxPointsPerRing: 800,
				coordinatePrecision: 4,
				includeGeometry: true,
			})

			// Discovery -> unique exact auto-selected stable-id import forwards options on both calls.
			calls.length = 0
			await dispatch('query_geography', {
				text: 'Balochistan',
				kinds: ['admin'],
				adminLevels: [1],
				maxPointsPerRing: 500,
				coordinatePrecision: 5,
				toEditor: true,
			})
			expect(calls).toHaveLength(2)
			expect(calls[0]).toMatchObject({
				text: 'Balochistan',
				maxPointsPerRing: 500,
				coordinatePrecision: 5,
				includeGeometry: false,
			})
			expect(calls[1]).toEqual({
				ids: ['overture:divisions:division_area:balochistan'],
				includeGeometry: true,
				maxPointsPerRing: 500,
				coordinatePrecision: 5,
			})

			// Out-of-range or non-integer values are rejected before hitting the remote tool.
			calls.length = 0
			for (const badArgs of [
				{ ids: ['overture:divisions:division_area:balochistan'], maxPointsPerRing: 49 },
				{ ids: ['overture:divisions:division_area:balochistan'], maxPointsPerRing: 20_001 },
				{ ids: ['overture:divisions:division_area:balochistan'], maxPointsPerRing: 120.5 },
				{ ids: ['overture:divisions:division_area:balochistan'], coordinatePrecision: 2 },
				{ ids: ['overture:divisions:division_area:balochistan'], coordinatePrecision: 8 },
				{ ids: ['overture:divisions:division_area:balochistan'], coordinatePrecision: 4.2 },
			]) {
				const result = await dispatch('query_geography', badArgs)
				expect(isToolError(result)).toBe(true)
			}
			expect(calls).toHaveLength(0)
		} finally {
			EarthlyGeoServerClient.prototype.callRemoteTool = originalCall
		}
	})
})

describe('GeoJSON network routing', () => {
	test('returns a multi-vertex path that follows the supplied line network', async () => {
		const result = (await dispatch('route_over_network', {
			network: 'provided_geojson',
			from: [0, 0],
			to: [2, 1],
			networkGeojson: {
				type: 'FeatureCollection',
				features: [
					{
						type: 'Feature',
						properties: {},
						geometry: {
							type: 'LineString',
							coordinates: [
								[0, 0],
								[1, 1],
								[2, 1],
							],
						},
					},
				],
			},
		})) as { feature: GeoJSON.Feature<GeoJSON.LineString>; summary: { vertexCount: number } }

		expect(result.feature.geometry.coordinates).toEqual([
			[0, 0],
			[1, 1],
			[2, 1],
		])
		expect(result.summary.vertexCount).toBe(3)
		expect(result.feature.properties?.geometryPrecision).toBe('network-derived')
	})

	test('advertises Valhalla as network-following rather than schematic drawing', () => {
		const production = registry.get('valhalla_route')
		expect(production).toBeDefined()
		expect(production?.schema.function.description).toMatch(/network-following/i)
		expect(production?.schema.function.description).toMatch(/2 to 100 coordinate waypoints/i)
		expect(production?.schema.function.description).toMatch(/not a road-name search/i)
		expect(production?.schema.function.description).toMatch(/does not route rail/i)
		expect(production?.schema.function.description).toMatch(/route_over_network/i)
	})
})
