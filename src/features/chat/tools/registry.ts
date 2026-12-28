import { executeValhallaRoute } from './valhalla-route'
/**
 * Unified typed tool registry (D-01/D-02/D-03/D-04/D-06).
 *
 * ONE registry dispatches every chat tool. Each entry co-locates its OpenAI
 * function schema, its handler, and a MANDATORY `kind` discriminator. The
 * advertised tool list is derived from live registry state (D-04 dynamic,
 * D-06 serialization decoupled from dispatch). Unknown names and handler
 * failures become a structured `ToolError` (INFRA-01 / D-16) — never a silent
 * no-op or a bare throw.
 *
 * Geometry-mutating tools dispatch INTO the Authoring API (via
 * importFeaturesToEditor, which Plan 03 rerouted through createAuthoring) — the
 * registry never touches `editor.*` directly.
 */

import { EarthlyGeoServerClient } from '@/ctxcn/EarthlyGeoServerClient'
import { loadWorldLayer } from '@/lib/geo/worldData'
import { executeEditorAiTool, getEditorAiToolDefinitions } from '@/features/geo-editor/commands'
import { useEditorStore } from '@/features/geo-editor/store'
import {
	getMapContextSnapshot,
	getCompactMapContextForTool,
	mapSnapshotCache,
	pruneSnapshotCache,
} from './context'
import { isToolError, type ToolError } from './errors'
import { registerSandboxTools } from '@/features/chat/sandbox/runCode'
import { buildPostWriteValidation } from '@/features/chat/safeEditing/autoValidate'
import { gateEditorImport } from '@/features/chat/safeEditing/gateEditorImport'
import { gateDatasetMetadata } from '@/features/chat/safeEditing/gateDatasetMetadata'
import { registerMapViewTools } from './map-view-tools'
import { registerBulkTools } from './bulk-tools'
import { registerEntityTools } from './entity-tools'
import { registerGeoAwarenessTools } from './geo-awareness-tools'
import { registerStoryTools } from './story-tools'
import { registerAtlasTools } from './atlas-tools'
import { registerTimeMapTools } from './time-map-tools'
import { registerWorkingSetTools } from './working-set-tools'
import {
	EARTHLY_TAXONOMY_PROPERTY,
	normalizeTaxonomyInput,
	readMapMetaTaxonomy,
	serializeMapMetaTaxonomy,
} from './taxonomy'
import { registerGeometryTools } from './geometry-tools'
import { registerCalloutTools } from './callout-tools'
import { registerIngestTools } from './ingest-tools'
import { registerPrimitiveTools } from './primitives-tools'
import { registerSearchTools } from './search-tools'
import {
	registerReferenceBoundaryTools,
	selectNaturalEarthCountries,
} from './reference-boundary-tools'
import { registerRoutingTools } from './routing-tools'
import { getWikipediaFetchRedirect } from './source-routing'
import { geoStaticToolSchemas } from './schemas'
import {
	asFeatureObject,
	asGeometryObject,
	clampLimit,
	clampPositiveInt,
	clampRadiusMeters,
	ensureBbox,
	expandOsmSemanticQuery,
	extractMcpToolResult,
	extractPolygonAreaFeatures,
	featureMatchesName,
	filterFeaturesToArea,
	getEditorViewportBbox,
	getFeatureCollectionBbox,
	getGeoClient,
	getSelectedAreaFeatures,
	hasExplicitBbox,
	hasExplicitPoint,
	importFeaturesToEditor,
	normalizeFilterSets,
	normalizeFilters,
	normalizeGeoJsonToFeatures,
	parseGeoJsonArg,
	parseSingleFeatureArg,
	prepareMapToolFeaturesForEditor,
	toFiniteNumber,
} from './helpers'
import {
	DEFAULT_IMPORT_LIMIT,
	DEFAULT_QUERY_LIMIT,
	DEFAULT_SNAPSHOT_MAX_HEIGHT,
	DEFAULT_SNAPSHOT_MAX_WIDTH,
	type Tool,
	type ToolExecutionContext,
} from './types'
import {
	ensureExecutionTargetForMutation,
	getExecutionCollectionMeta,
	getExecutionEditor,
	getExecutionFeatures,
	getExecutionSelectedFeatureIds,
	isToolExecutionTargetRendered,
} from './executionTarget'
import { attachEditorDatasetMetadata } from './editorDatasetMetadata'

const GEO_CATALOG_SOURCE_MANIFEST_PREFIX = 'earthly:geoCatalogSourceManifest:'

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function collectGeometryLongitudes(geometry: GeoJSON.Geometry, target: number[]): void {
	if (geometry.type === 'GeometryCollection') {
		for (const child of geometry.geometries) collectGeometryLongitudes(child, target)
		return
	}
	const visit = (value: unknown): void => {
		if (!Array.isArray(value)) return
		if (
			value.length >= 2 &&
			typeof value[0] === 'number' &&
			Number.isFinite(value[0]) &&
			typeof value[1] === 'number'
		) {
			target.push(((value[0] % 360) + 360) % 360)
			return
		}
		for (const child of value) visit(child)
	}
	visit(geometry.coordinates)
}

/** Return west > east when the shortest authored extent crosses the antimeridian. */
function getFittedFeatureCollectionBbox(
	features: GeoJSON.Feature[],
): [number, number, number, number] | null {
	const standard = getFeatureCollectionBbox(features)
	if (!standard || standard[2] - standard[0] <= 180) return standard

	const longitudes: number[] = []
	for (const feature of features) {
		if (feature.geometry) collectGeometryLongitudes(feature.geometry, longitudes)
	}
	if (longitudes.length < 2) return standard
	longitudes.sort((left, right) => left - right)

	let largestGap = -1
	let gapEndIndex = 0
	for (let index = 0; index < longitudes.length; index++) {
		const current = longitudes[index] ?? 0
		const next =
			index === longitudes.length - 1 ? (longitudes[0] ?? 0) + 360 : (longitudes[index + 1] ?? 0)
		const gap = next - current
		if (gap > largestGap) {
			largestGap = gap
			gapEndIndex = index
		}
	}
	const coveredSpan = 360 - largestGap
	if (coveredSpan > 180 || coveredSpan >= standard[2] - standard[0]) return standard

	const west360 = longitudes[(gapEndIndex + 1) % longitudes.length] ?? 0
	const east360 = longitudes[gapEndIndex] ?? west360
	const toSigned = (longitude: number) => (longitude > 180 ? longitude - 360 : longitude)
	return [toSigned(west360), standard[1], toSigned(east360), standard[3]]
}

function optionalNonEmptyText(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function isJsonValue(value: unknown): boolean {
	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'boolean' ||
		(typeof value === 'number' && Number.isFinite(value))
	) {
		return true
	}
	if (Array.isArray(value)) return value.every(isJsonValue)
	return isRecord(value) && Object.values(value).every(isJsonValue)
}

interface CatalogSourceManifest {
	schemaVersion: 1
	snapshotId: string
	createdAt: string
	sources: Array<Record<string, unknown>>
}

function catalogSourceManifest(metadata: Record<string, unknown>): {
	manifest: CatalogSourceManifest
	propertyName: string
} {
	const snapshot = isRecord(metadata.snapshot) ? metadata.snapshot : undefined
	const snapshotId = optionalNonEmptyText(snapshot?.id)
	const createdAt = optionalNonEmptyText(snapshot?.createdAt)
	if (!snapshotId || !createdAt || !Number.isFinite(Date.parse(createdAt))) {
		throw new Error('query_geography returned invalid snapshot identity metadata')
	}
	if (snapshot?.schemaVersion !== 1) {
		throw new Error('query_geography returned an unsupported snapshot schema version')
	}
	if (!Array.isArray(snapshot.sources) || snapshot.sources.length === 0) {
		throw new Error('query_geography returned no snapshot source metadata')
	}
	const sources = snapshot.sources.map((candidate, sourceIndex) => {
		if (!isRecord(candidate)) {
			throw new Error(`query_geography returned an invalid source at index ${sourceIndex}`)
		}
		const name = optionalNonEmptyText(candidate.name)
		const release = optionalNonEmptyText(candidate.release)
		if (!name || !release) {
			throw new Error(`query_geography returned incomplete source metadata at index ${sourceIndex}`)
		}
		const source: Record<string, unknown> = { name, release }
		for (const field of ['attribution', 'attributionUrl', 'license'] as const) {
			const text = optionalNonEmptyText(candidate[field])
			if (text) source[field] = text
		}
		if (candidate.documents !== undefined) {
			if (!Array.isArray(candidate.documents) || candidate.documents.length === 0) {
				throw new Error(`query_geography returned invalid source documents at index ${sourceIndex}`)
			}
			source.documents = candidate.documents.map((document, documentIndex) => {
				if (!isRecord(document)) {
					throw new Error(
						`query_geography returned an invalid source document at ${sourceIndex}:${documentIndex}`,
					)
				}
				const documentName = optionalNonEmptyText(document.name)
				const url = optionalNonEmptyText(document.url)
				if (!documentName || !url) {
					throw new Error(
						`query_geography returned an incomplete source document at ${sourceIndex}:${documentIndex}`,
					)
				}
				let parsedUrl: URL
				try {
					parsedUrl = new URL(url)
				} catch {
					throw new Error(
						`query_geography returned an invalid source document URL at ${sourceIndex}:${documentIndex}`,
					)
				}
				if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
					throw new Error(
						`query_geography returned a non-web source document URL at ${sourceIndex}:${documentIndex}`,
					)
				}
				const content = optionalNonEmptyText(document.content)
				return { name: documentName, url, ...(content ? { content } : {}) }
			})
		}
		return source
	})
	return {
		manifest: { schemaVersion: 1, snapshotId, createdAt, sources },
		propertyName: `${GEO_CATALOG_SOURCE_MANIFEST_PREFIX}${snapshotId}`,
	}
}

function compactCatalogMetadata(
	metadata: Record<string, unknown>,
	manifest: CatalogSourceManifest,
): Record<string, unknown> {
	const sourceSnapshot = isRecord(metadata.snapshot) ? metadata.snapshot : null
	const coverage =
		sourceSnapshot && isRecord(sourceSnapshot.coverage)
			? structuredClone(sourceSnapshot.coverage)
			: undefined
	return {
		...metadata,
		snapshot: {
			id: manifest.snapshotId,
			createdAt: manifest.createdAt,
			schemaVersion: 1,
			...(coverage ? { coverage } : {}),
			sources: manifest.sources.map((source) => ({
				...source,
				...(Array.isArray(source.documents)
					? {
							documents: source.documents.map((document) => {
								const { content: _content, ...summary } = document as Record<string, unknown>
								return summary
							}),
						}
					: {}),
			})),
		},
	}
}

function compactCatalogProperties(
	value: unknown,
): Record<string, string | number | boolean | null> {
	if (!isRecord(value)) return {}
	const properties: Record<string, string | number | boolean | null> = {}
	for (const [key, candidate] of Object.entries(value)) {
		if (
			candidate === null ||
			typeof candidate === 'string' ||
			typeof candidate === 'number' ||
			typeof candidate === 'boolean'
		) {
			properties[key] = candidate
		}
	}
	return properties
}

const CATALOG_EDITOR_PROPERTY_KEYS = [
	'overtureTheme',
	'overtureType',
	'subtype',
	'class',
	'basicCategory',
	'adminLevel',
	'wikidata',
	'isIntermittent',
	'isSalt',
	'corridorScope',
	'geometrySemantics',
	'memberCount',
	'membershipDigest',
] as const

function catalogEditorProperties(
	item: Record<string, unknown>,
	metadata: Record<string, unknown>,
	manifestProperty: string,
): GeoJSON.GeoJsonProperties {
	const itemProperties = isRecord(item.properties) ? item.properties : {}
	const properties: GeoJSON.GeoJsonProperties = {
		catalogId: item.id,
		name: item.name,
		kind: item.kind,
	}
	const countryCode = optionalNonEmptyText(item.countryCode)
	if (countryCode) properties.countryCode = countryCode
	if (Array.isArray(item.categories)) {
		const categories = item.categories.filter(
			(value): value is string => typeof value === 'string' && value.length > 0,
		)
		if (categories.length > 0) properties.categories = categories
	}
	if (typeof item.adminLevel === 'number' && Number.isFinite(item.adminLevel)) {
		properties.adminLevel = item.adminLevel
	}
	for (const key of CATALOG_EDITOR_PROPERTY_KEYS) {
		const value = itemProperties[key]
		if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
			properties[key] = value
		}
	}
	if (itemProperties.sources !== undefined) {
		if (
			!Array.isArray(itemProperties.sources) ||
			!itemProperties.sources.every((record) => isRecord(record) && isJsonValue(record))
		) {
			throw new Error('query_geography returned invalid native source records')
		}
		if (itemProperties.sources.length > 0) {
			properties.sourceRecords = structuredClone(itemProperties.sources)
		}
	}

	const source = isRecord(item.source) ? item.source : undefined
	const snapshot = metadata && isRecord(metadata.snapshot) ? metadata.snapshot : undefined
	const sourceName = optionalNonEmptyText(source?.name)
	const sourceRelease = optionalNonEmptyText(source?.release)
	const sourceRecordId = optionalNonEmptyText(source?.recordId)
	const snapshotId = optionalNonEmptyText(snapshot?.id)
	if (!sourceName || !sourceRelease || !snapshotId) {
		throw new Error('query_geography returned an item without snapshot provenance')
	}
	const declaredSource = Array.isArray(snapshot?.sources)
		? snapshot.sources.find(
				(candidate) =>
					isRecord(candidate) &&
					candidate.name === sourceName &&
					candidate.release === sourceRelease,
			)
		: undefined
	const sourceMetadata = isRecord(declaredSource) ? declaredSource : undefined
	if (!sourceMetadata) {
		throw new Error('query_geography returned an item with undeclared source provenance')
	}
	const attribution = optionalNonEmptyText(sourceMetadata?.attribution)
	const license = optionalNonEmptyText(sourceMetadata?.license)
	properties.source = {
		name: sourceName,
		release: sourceRelease,
		...(sourceRecordId ? { recordId: sourceRecordId } : {}),
		snapshotId,
		manifestProperty,
		...(attribution ? { attribution } : {}),
		...(license ? { license } : {}),
	}
	return properties
}

function normalizeCatalogSearchText(value: string): string {
	return value
		.normalize('NFKD')
		.replace(/\p{M}+/gu, '')
		.toLocaleLowerCase('en-US')
		.replace(/[^\p{L}\p{N}]+/gu, ' ')
		.trim()
		.replace(/\s+/gu, ' ')
}

function catalogImportCandidateIds(rawItems: unknown[]): string[] {
	return Array.from(
		new Set(
			rawItems.flatMap((item) => {
				if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) return []
				const categories = Array.isArray(item.categories) ? item.categories : []
				return categories.includes('administrative-label') ? [] : [item.id]
			}),
		),
	)
}

function catalogEffectiveDiscoveryTexts(
	text: string | undefined,
	metadata: Record<string, unknown>,
): Set<string> {
	const values = new Set<string>()
	const add = (value: unknown): void => {
		if (typeof value !== 'string') return
		const normalized = normalizeCatalogSearchText(value)
		if (normalized) values.add(normalized)
	}
	add(text)
	const query = isRecord(metadata.query) ? metadata.query : undefined
	const diagnostics = isRecord(query?.diagnostics) ? query.diagnostics : undefined
	for (const key of ['textRelaxation', 'textRecovery'] as const) {
		const recovery = isRecord(diagnostics?.[key]) ? diagnostics[key] : undefined
		add(recovery?.effectiveText)
	}
	return values
}

function catalogExactImportCandidateIds(
	rawItems: unknown[],
	text: string | undefined,
	metadata: Record<string, unknown>,
): string[] {
	const effectiveTexts = catalogEffectiveDiscoveryTexts(text, metadata)
	if (effectiveTexts.size === 0) return []
	const safeIds = new Set(catalogImportCandidateIds(rawItems))
	return Array.from(
		new Set(
			rawItems.flatMap((item) => {
				if (!isRecord(item) || typeof item.id !== 'string' || !safeIds.has(item.id)) return []
				const names = [item.name, ...(Array.isArray(item.aliases) ? item.aliases : [])]
				const exact = names.some(
					(value) =>
						typeof value === 'string' && effectiveTexts.has(normalizeCatalogSearchText(value)),
				)
				return exact ? [item.id] : []
			}),
		),
	)
}

/** The nature/origin of a tool — required on every entry (D-03, Pitfall 5). */
export type ToolKind =
	| 'editor'
	| 'host-builtin'
	| 'remote-mcp'
	| 'authoring-primitive'
	| 'nostr-scroll'
	| 'code-interpreter'

/** A tool handler. Receives parsed args + optional execution context. */
export type ToolHandler = (
	args: Record<string, unknown>,
	context?: ToolExecutionContext,
) => Promise<unknown> | unknown

/** A unified registry entry: schema + handler + mandatory kind (+ optional origin). */
export interface ToolEntry {
	name: string
	schema: Tool
	handler: ToolHandler
	/** REQUIRED — omitting it is a compile error (D-03 / T-02-13). */
	kind: ToolKind
	/** For remote-mcp entries: the originating server pubkey (failure attribution). */
	origin?: string
}

const REMOTE_MCP_ORIGIN = EarthlyGeoServerClient.SERVER_PUBKEY

/** The live registry. Module-level so self-registration (editor commands) works. */
export const registry = new Map<string, ToolEntry>()

/** Register (or replace) a tool entry by name. */
export function register(entry: ToolEntry): void {
	registry.set(entry.name, entry)
}

/** Remove a tool entry by name. Returns true if one was removed. */
export function unregister(name: string): boolean {
	return registry.delete(name)
}

/**
 * Dispatch a tool call through the single typed chokepoint.
 * - Unknown name → `ToolError(unknown_tool)` (INFRA-01, never a silent no-op).
 * - Handler throw → `ToolError(handler_error)` (D-16), with origin for remote-mcp.
 * - Success → the raw handler result.
 */
export async function dispatch(
	name: string,
	args: Record<string, unknown>,
	context?: ToolExecutionContext,
): Promise<unknown | ToolError> {
	const entry = registry.get(name)
	if (!entry) {
		return {
			ok: false,
			kind: 'unknown_tool',
			toolName: name,
			message: `Unknown tool: ${name}`,
		} satisfies ToolError
	}
	try {
		return await entry.handler(args, context)
	} catch (error) {
		return {
			ok: false,
			kind: 'handler_error',
			toolName: name,
			message: error instanceof Error ? error.message : 'Tool execution failed',
			code:
				error && typeof error === 'object' && 'code' in error
					? String((error as { code: unknown }).code)
					: 'tool_handler_error',
			retryable:
				error && typeof error === 'object' && 'retryable' in error
					? Boolean((error as { retryable: unknown }).retryable)
					: false,
			...(error && typeof error === 'object' && 'retryAfterMs' in error
				? { retryAfterMs: Number((error as { retryAfterMs: unknown }).retryAfterMs) }
				: {}),
			sideEffectsApplied: false,
			...(entry.origin ? { origin: entry.origin } : {}),
		} satisfies ToolError
	}
}

/**
 * Derive the advertised tool list from live registry state (D-04 / D-06).
 * Serialization is decoupled from dispatch — this never runs handlers.
 */
export function advertise(): Tool[] {
	return Array.from(registry.values()).map((entry) => entry.schema)
}

export { isToolError }

// ---------------------------------------------------------------------------
// OSM bbox query helpers (moved from execute.ts; used by several remote-mcp
// handlers). These are pure orchestration around the MCP client.
// ---------------------------------------------------------------------------

type OsmFilterObject = Record<string, string | string[]>

function shouldAvoidRelationQueriesForConcept(appliedConcept: string | null): boolean {
	return (
		appliedConcept === 'military_installation' ||
		appliedConcept === 'bench' ||
		appliedConcept === 'river'
	)
}

function getFeatureDedupeKey(feature: GeoJSON.Feature): string {
	if (feature.id != null) return String(feature.id)
	const osmId = feature.properties?.['@id']
	if (typeof osmId === 'string' && osmId) return osmId
	return JSON.stringify({
		type: feature.geometry?.type ?? 'Unknown',
		coordinates:
			feature.geometry && 'coordinates' in feature.geometry ? feature.geometry.coordinates : null,
	})
}

function dedupeGeoFeatures(features: GeoJSON.Feature[]): GeoJSON.Feature[] {
	const seen = new Set<string>()
	const deduped: GeoJSON.Feature[] = []
	for (const feature of features) {
		const key = getFeatureDedupeKey(feature)
		if (seen.has(key)) continue
		seen.add(key)
		deduped.push(feature)
	}
	return deduped
}

function splitBboxIntoTiles(
	bbox: [number, number, number, number],
	maxLonSpan = 6,
	maxLatSpan = 6,
): Array<[number, number, number, number]> {
	const [west, south, east, north] = bbox
	const lonSpan = Math.max(0, east - west)
	const latSpan = Math.max(0, north - south)
	const xTiles = Math.max(1, Math.ceil(lonSpan / maxLonSpan))
	const yTiles = Math.max(1, Math.ceil(latSpan / maxLatSpan))
	const lonStep = lonSpan / xTiles
	const latStep = latSpan / yTiles
	const tiles: Array<[number, number, number, number]> = []

	for (let y = 0; y < yTiles; y += 1) {
		for (let x = 0; x < xTiles; x += 1) {
			const tileWest = west + lonStep * x
			const tileEast = x === xTiles - 1 ? east : west + lonStep * (x + 1)
			const tileSouth = south + latStep * y
			const tileNorth = y === yTiles - 1 ? north : south + latStep * (y + 1)
			tiles.push([tileWest, tileSouth, tileEast, tileNorth])
		}
	}

	return tiles
}

async function queryOsmBboxWithFallback(
	client: ReturnType<typeof getGeoClient>,
	params: {
		bbox: [number, number, number, number]
		filters?: OsmFilterObject
		filterSets?: OsmFilterObject[]
		limit: number
		includeRelations: boolean
	},
): Promise<{
	features: GeoJSON.Feature[]
	usedTileCount: number
	usedTiledStrategy: boolean
	includeRelationsApplied: boolean
}> {
	const includeRelationsApplied = params.includeRelations
	const [west, south, east, north] = params.bbox
	const lonSpan = Math.abs(east - west)
	const latSpan = Math.abs(north - south)
	const shouldTile = lonSpan > 8 || latSpan > 8
	const tiles = shouldTile ? splitBboxIntoTiles(params.bbox) : [params.bbox]
	const collected: GeoJSON.Feature[] = []

	for (const tile of tiles) {
		const response = await client.QueryOsmBbox(
			tile[0],
			tile[1],
			tile[2],
			tile[3],
			params.filters,
			params.filterSets,
			params.limit,
			includeRelationsApplied,
		)
		const queryResult = extractMcpToolResult('query_osm_bbox', response)
		const validFeatures = Array.isArray(queryResult.features)
			? queryResult.features
					.map(asFeatureObject)
					.filter((feature): feature is GeoJSON.Feature => feature !== null)
			: []
		collected.push(...validFeatures)
	}

	return {
		features: dedupeGeoFeatures(collected),
		usedTileCount: tiles.length,
		usedTiledStrategy: shouldTile,
		includeRelationsApplied,
	}
}

// ---------------------------------------------------------------------------
// Schema lookup: reuse the hand-authored OpenAI function schemas from
// schemas.ts (a dependency-free module — avoids a circular import with
// definitions.ts, which now derives its advertised list from advertise()).
// ---------------------------------------------------------------------------

function schemaFor(name: string): Tool {
	const schema = geoStaticToolSchemas.find((tool) => tool.function.name === name)
	if (!schema) {
		throw new Error(`Missing schema for registered tool '${name}'`)
	}
	return schema
}

// ---------------------------------------------------------------------------
// Tool entry registration (the ~24 former execute.ts cases).
// kind map (Pitfall 5):
//   geometry writers / host snapshot+context / editor reads → host-builtin/editor
//   OSM / valhalla / web / wiki / fetch → remote-mcp (origin = SERVER_PUBKEY)
//   editor_* commands → editor (self-registered below)
// ---------------------------------------------------------------------------

function registerHostBuiltins(): void {
	register({
		name: 'get_editor_state',
		kind: 'host-builtin',
		schema: schemaFor('get_editor_state'),
		handler: (args) => {
			const detail = args.detail === 'full' ? 'full' : 'compact'
			const snapshot = getMapContextSnapshot()
			return detail === 'full' ? snapshot : { ...getCompactMapContextForTool(snapshot), detail }
		},
	})

	register({
		name: 'set_dataset_metadata',
		kind: 'host-builtin',
		schema: schemaFor('set_dataset_metadata'),
		handler: async (args, context) => {
			await ensureExecutionTargetForMutation(context?.run)
			const editor = getExecutionEditor()
			if (!editor) {
				throw new Error('Map editor is not ready. Open the map editor first, then try again.')
			}
			// Route through the Authoring facade's benign metadata op — the SAME
			// setCollectionMeta path the dataset-info panel + run_code use. This is
			// the discoverable, direct way to NAME a dataset (no run_code needed) and
			// avoids the model stamping dataset_name onto every feature.
			const meta: {
				name?: string
				description?: string
				properties?: Record<string, string | number | boolean>
			} = {}
			if (typeof args.name === 'string') meta.name = args.name
			if (typeof args.description === 'string') meta.description = args.description
			if (
				args.properties &&
				typeof args.properties === 'object' &&
				!Array.isArray(args.properties)
			) {
				const props: Record<string, string | number | boolean> = {}
				for (const [key, value] of Object.entries(args.properties as Record<string, unknown>)) {
					if (
						typeof value === 'string' ||
						typeof value === 'number' ||
						typeof value === 'boolean'
					) {
						props[key] = value
					}
				}
				meta.properties = props
			}
			const existingTaxonomy = readMapMetaTaxonomy(getExecutionCollectionMeta().customProperties)
			const taxonomyInput = normalizeTaxonomyInput(args, existingTaxonomy)
			if (taxonomyInput.provided) {
				meta.properties = {
					...(meta.properties ?? {}),
					[EARTHLY_TAXONOMY_PROPERTY]: serializeMapMetaTaxonomy(taxonomyInput.taxonomy),
				}
			}
			const result = await gateDatasetMetadata(meta)
			const currentTaxonomy = readMapMetaTaxonomy(getExecutionCollectionMeta().customProperties)
			return {
				ok: result.ok,
				name: result.name,
				description: result.description,
				customPropertyCount: result.customPropertyCount,
				taxonomy: currentTaxonomy,
				cancelled: result.cancelled,
			}
		},
	})

	register({
		name: 'capture_map_snapshot',
		kind: 'host-builtin',
		schema: schemaFor('capture_map_snapshot'),
		handler: async (args, context) => {
			const store = useEditorStore.getState()
			if (!store.editor) {
				throw new Error('Map editor is not ready. Open the map editor first, then try again.')
			}
			if (context?.run && !isToolExecutionTargetRendered(context.run, store.editor)) {
				const error = new Error(
					'The Dataset bound to this run is no longer the exact Dataset rendered on the map. Open it without concurrent geometry or selection changes, then capture again.',
				) as Error & { code: string; retryable: boolean }
				error.code = 'capture_target_not_rendered'
				error.retryable = true
				throw error
			}
			let targetInvalidated = false
			const unsubscribeTargetGuard = context?.run
				? useEditorStore.subscribe(() => {
						if (!isToolExecutionTargetRendered(context.run, store.editor)) targetInvalidated = true
					})
				: null
			const assertTargetStillRendered = (): void => {
				if (!context?.run) return
				if (!targetInvalidated && isToolExecutionTargetRendered(context.run, store.editor)) return
				const error = new Error(
					'The bound Dataset changed or left the visible map while its snapshot was rendering. The image was discarded; capture the current Dataset again.',
				) as Error & { code: string; retryable: boolean }
				error.code = 'capture_target_changed_during_render'
				error.retryable = true
				throw error
			}

			try {
				const mimeType: 'image/png' | 'image/jpeg' =
					args.mimeType === 'image/jpeg' ? 'image/jpeg' : 'image/png'
				const quality =
					typeof args.quality === 'number' ? Math.max(0, Math.min(1, args.quality)) : 0.9
				const maxWidth = clampPositiveInt(args.maxWidth, DEFAULT_SNAPSHOT_MAX_WIDTH, 4096)
				const maxHeight = clampPositiveInt(args.maxHeight, DEFAULT_SNAPSHOT_MAX_HEIGHT, 4096)
				const scope =
					args.scope === 'selection' || args.scope === 'viewport' ? args.scope : 'dataset'
				const fitPadding =
					typeof args.fitPadding === 'number' && Number.isFinite(args.fitPadding)
						? Math.max(0, Math.min(256, Math.round(args.fitPadding)))
						: 48
				const fitMaxZoom =
					typeof args.fitMaxZoom === 'number' && Number.isFinite(args.fitMaxZoom)
						? Math.max(0, Math.min(20, args.fitMaxZoom))
						: 15
				const snapshotOptions = { mimeType, quality, maxWidth, maxHeight }
				let capture: {
					dataUrl: string
					width: number
					height: number
					mapCenter: { lat: number; lon: number } | null
					mapZoom: number | null
					mapBbox: [number, number, number, number] | null
					mapContentReady: boolean | null
				}
				let fittedFeatureCount = 0
				let authoredBbox: [number, number, number, number] | null = null

				if (scope === 'viewport') {
					const image = await store.editor.captureMapSnapshotStable(snapshotOptions)
					const snapshot = getMapContextSnapshot()
					capture = {
						...image,
						mapCenter: snapshot.mapCenter,
						mapZoom: snapshot.mapZoom,
						mapBbox: snapshot.viewportBbox,
						mapContentReady: true,
					}
				} else {
					const executionFeatures = getExecutionFeatures()
					const scopedFeatures =
						scope === 'selection'
							? (() => {
									const selectedIds = new Set(getExecutionSelectedFeatureIds())
									return executionFeatures.filter((feature) => selectedIds.has(feature.id))
								})()
							: executionFeatures
					const geometricFeatures = scopedFeatures.filter((feature) => feature.geometry !== null)
					fittedFeatureCount = geometricFeatures.length
					authoredBbox = getFittedFeatureCollectionBbox(geometricFeatures)
					if (!authoredBbox) {
						const error = new Error(
							scope === 'selection'
								? "The bound Dataset has no selected authored geometry to fit. Select one or more features, use scope='dataset', or use scope='viewport'."
								: "The bound Dataset has no authored geometry to fit. Use scope='viewport' to capture the current map instead.",
						) as Error & { code: string; retryable: boolean }
						error.code = scope === 'selection' ? 'capture_selection_empty' : 'capture_dataset_empty'
						error.retryable = false
						throw error
					}
					capture = await store.editor.captureMapSnapshotForFittedBoundsStable(authoredBbox, {
						...snapshotOptions,
						paddingPx: fitPadding,
						maxZoom: fitMaxZoom,
					})
				}
				assertTargetStillRendered()

				const snapshotId = crypto.randomUUID()
				mapSnapshotCache.set(snapshotId, {
					snapshotId,
					dataUrl: capture.dataUrl,
					mimeType,
					width: capture.width,
					height: capture.height,
					createdAt: Date.now(),
					mapCenter: capture.mapCenter,
					mapZoom: capture.mapZoom,
					mapBbox: capture.mapBbox,
				})
				pruneSnapshotCache()
				return {
					snapshotId,
					mimeType,
					width: capture.width,
					height: capture.height,
					dataUrlLength: capture.dataUrl.length,
					scope,
					fittedFeatureCount,
					authoredBbox,
					cameraTemporarilyFitted: scope !== 'viewport',
					cameraRestored: true,
					mapContentReady: capture.mapContentReady,
					mapView: {
						center: capture.mapCenter,
						zoom: capture.mapZoom,
						bbox: capture.mapBbox,
					},
					captureSurface: 'map_canvas',
					includedInImage: ['all currently visible MapLibre map layers'],
					excludedFromImage: [
						'chat',
						'sidebars',
						'map controls',
						'DOM callouts',
						'other HTML overlays',
					],
				}
			} finally {
				unsubscribeTargetGuard?.()
			}
		},
	})
}

function registerEditorWriters(): void {
	register({
		name: 'write_geojson_to_editor',
		kind: 'editor',
		schema: schemaFor('write_geojson_to_editor'),
		handler: async (args) => {
			const payload = parseGeoJsonArg(args)
			const features = normalizeGeoJsonToFeatures(payload)
			const replaceExisting = Boolean(args.replaceExisting)
			// SAFE-03/04: route the AI write through the safe-editing gate (preview +
			// confirm per safety level) before the real interceptor-routed apply.
			const outcome = await gateEditorImport(features, replaceExisting, (normalized) =>
				importFeaturesToEditor(normalized, replaceExisting),
			)
			return {
				importedCount: outcome.importedCount,
				skippedDuplicates: outcome.skippedDuplicates,
				totalFeaturesInEditor: outcome.totalFeaturesInEditor,
				replaceExisting,
				cancelled: outcome.status === 'cancelled',
				// AI_GEO_AWARENESS §1: auto-append advisory topology + land/water
				// findings so the model can self-correct without being asked to check.
				...(outcome.status === 'applied'
					? { validation: await buildPostWriteValidation(features) }
					: {}),
			}
		},
	})

	register({
		name: 'add_feature_to_editor',
		kind: 'editor',
		schema: schemaFor('add_feature_to_editor'),
		handler: async (args) => {
			const feature = parseSingleFeatureArg(args)
			const replaceExisting = Boolean(args.replaceExisting)
			// SAFE-03/04: gate the single-feature AI write the same way.
			const outcome = await gateEditorImport([feature], replaceExisting, (normalized) =>
				importFeaturesToEditor(normalized, replaceExisting),
			)
			return {
				geometryType: feature.geometry.type,
				providedFeatureId:
					typeof feature.id === 'string' || typeof feature.id === 'number'
						? String(feature.id)
						: null,
				importedCount: outcome.importedCount,
				skippedDuplicates: outcome.skippedDuplicates,
				totalFeaturesInEditor: outcome.totalFeaturesInEditor,
				replaceExisting,
				cancelled: outcome.status === 'cancelled',
				...(outcome.status === 'applied'
					? { validation: await buildPostWriteValidation([feature]) }
					: {}),
			}
		},
	})
}

function registerRemoteMcpTools(): void {
	register({
		name: 'query_geography',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('query_geography'),
		handler: async (args) => {
			const client = getGeoClient()
			const has = (name: string) => Object.hasOwn(args, name)
			const optionalBoolean = (name: string): boolean | undefined => {
				if (!has(name)) return undefined
				if (typeof args[name] !== 'boolean') throw new Error(`${name} must be a boolean`)
				return args[name]
			}
			let text: string | undefined
			if (has('text')) {
				if (typeof args.text !== 'string' || args.text.trim().length === 0) {
					throw new Error('text must be a non-empty string')
				}
				text = args.text.trim()
			}
			let ids: string[] | undefined
			if (has('ids')) {
				if (
					!Array.isArray(args.ids) ||
					args.ids.length === 0 ||
					!args.ids.every(
						(value): value is string => typeof value === 'string' && value.trim().length > 0,
					)
				) {
					throw new Error('ids must be a non-empty array of non-empty strings')
				}
				ids = Array.from(new Set(args.ids.map((value) => value.trim())))
			}
			const allowedKinds = new Set([
				'admin',
				'locality',
				'place',
				'road',
				'rail',
				'waterway',
				'infrastructure',
			])
			let kinds: string[] | undefined
			if (has('kinds')) {
				if (
					!Array.isArray(args.kinds) ||
					args.kinds.length === 0 ||
					!args.kinds.every(
						(value): value is string => typeof value === 'string' && allowedKinds.has(value),
					)
				) {
					throw new Error('kinds must be a non-empty array of supported geography kinds')
				}
				kinds = Array.from(new Set(args.kinds))
			}
			let categories: string[] | undefined
			if (has('categories')) {
				if (
					!Array.isArray(args.categories) ||
					args.categories.length === 0 ||
					!args.categories.every(
						(value): value is string => typeof value === 'string' && value.trim().length > 0,
					)
				) {
					throw new Error('categories must be a non-empty array of non-empty strings')
				}
				categories = Array.from(new Set(args.categories.map((value) => value.trim())))
			}
			let adminLevels: number[] | undefined
			if (has('adminLevels')) {
				if (
					!Array.isArray(args.adminLevels) ||
					args.adminLevels.length === 0 ||
					!args.adminLevels.every(
						(value): value is number =>
							typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
					)
				) {
					throw new Error('adminLevels must be a non-empty array of nonnegative integers')
				}
				adminLevels = Array.from(new Set(args.adminLevels))
			}
			let countryCode: string | undefined
			if (has('countryCode')) {
				if (typeof args.countryCode !== 'string' || !/^[a-z]{2}$/iu.test(args.countryCode.trim())) {
					throw new Error('countryCode must be an ISO alpha-2 code')
				}
				countryCode = args.countryCode.trim().toUpperCase()
			}
			let bbox: { west: number; south: number; east: number; north: number } | undefined
			if (has('bbox')) {
				if (!args.bbox || typeof args.bbox !== 'object' || Array.isArray(args.bbox)) {
					throw new Error('bbox must contain west, south, east, and north numbers')
				}
				const raw = args.bbox as Record<string, unknown>
				const west = toFiniteNumber(raw.west)
				const south = toFiniteNumber(raw.south)
				const east = toFiniteNumber(raw.east)
				const north = toFiniteNumber(raw.north)
				if (
					west === undefined ||
					south === undefined ||
					east === undefined ||
					north === undefined ||
					west < -180 ||
					west > 180 ||
					east < -180 ||
					east > 180 ||
					south < -90 ||
					south > 90 ||
					north < -90 ||
					north > 90 ||
					south > north
				) {
					throw new Error('bbox contains invalid WGS84 coordinates')
				}
				bbox = { west, south, east, north }
			}
			let near: { longitude: number; latitude: number } | undefined
			if (has('near')) {
				if (!args.near || typeof args.near !== 'object' || Array.isArray(args.near)) {
					throw new Error('near must contain longitude and latitude numbers')
				}
				const raw = args.near as Record<string, unknown>
				const longitude = toFiniteNumber(raw.longitude)
				const latitude = toFiniteNumber(raw.latitude)
				if (
					longitude === undefined ||
					latitude === undefined ||
					longitude < -180 ||
					longitude > 180 ||
					latitude < -90 ||
					latitude > 90
				) {
					throw new Error('near contains invalid WGS84 coordinates')
				}
				near = { longitude, latitude }
			}
			let radiusMeters: number | undefined
			if (has('radiusMeters')) {
				radiusMeters = toFiniteNumber(args.radiusMeters)
				if (radiusMeters === undefined || radiusMeters <= 0) {
					throw new Error('radiusMeters must be a positive number')
				}
			}
			if ((near === undefined) !== (radiusMeters === undefined)) {
				throw new Error('near and radiusMeters must be supplied together')
			}
			let limit: number | undefined
			if (has('limit')) {
				limit = toFiniteNumber(args.limit)
				if (limit === undefined || !Number.isSafeInteger(limit) || limit <= 0) {
					throw new Error('limit must be a positive integer')
				}
			}
			let maxPointsPerRing: number | undefined
			if (has('maxPointsPerRing')) {
				maxPointsPerRing = toFiniteNumber(args.maxPointsPerRing)
				if (
					maxPointsPerRing === undefined ||
					!Number.isSafeInteger(maxPointsPerRing) ||
					maxPointsPerRing < 50 ||
					maxPointsPerRing > 20_000
				) {
					throw new Error('maxPointsPerRing must be an integer between 50 and 20000')
				}
			}
			let coordinatePrecision: number | undefined
			if (has('coordinatePrecision')) {
				coordinatePrecision = toFiniteNumber(args.coordinatePrecision)
				if (
					coordinatePrecision === undefined ||
					!Number.isSafeInteger(coordinatePrecision) ||
					coordinatePrecision < 3 ||
					coordinatePrecision > 7
				) {
					throw new Error('coordinatePrecision must be an integer between 3 and 7')
				}
			}
			const toEditor = optionalBoolean('toEditor') ?? false
			optionalBoolean('replaceExisting')
			if (has('includeGeometry')) {
				throw new Error(
					'includeGeometry is not an Earthly chat option; set toEditor=true to fetch and import catalog geometry with its source manifest',
				)
			}

			const geometryOptions: Record<string, unknown> = {
				...(maxPointsPerRing !== undefined ? { maxPointsPerRing } : {}),
				...(coordinatePrecision !== undefined ? { coordinatePrecision } : {}),
			}

			const transportArguments: Record<string, unknown> = {
				...(text ? { text } : {}),
				...(ids?.length ? { ids } : {}),
				...(kinds?.length ? { kinds } : {}),
				...(categories?.length ? { categories } : {}),
				...(adminLevels?.length ? { adminLevels } : {}),
				...(countryCode ? { countryCode } : {}),
				...(bbox
					? {
							bbox: {
								west: bbox.west as number,
								south: bbox.south as number,
								east: bbox.east as number,
								north: bbox.north as number,
							},
						}
					: {}),
				...(near
					? {
							near: {
								longitude: near.longitude as number,
								latitude: near.latitude as number,
							},
						}
					: {}),
				...(radiusMeters !== undefined ? { radiusMeters } : {}),
				...(limit !== undefined ? { limit } : {}),
				...geometryOptions,
			}
			const discoveryBeforeImport = toEditor && !ids?.length
			let response = await client.callRemoteTool<Record<string, unknown>>('query_geography', {
				...transportArguments,
				includeGeometry: toEditor && !discoveryBeforeImport,
			})
			let result = extractMcpToolResult('query_geography', response)
			if (!Array.isArray(result.items)) {
				throw new Error('query_geography returned an invalid items collection')
			}
			if (!isRecord(result.metadata) || !isRecord(result.metadata.snapshot)) {
				throw new Error('query_geography returned invalid snapshot metadata')
			}

			let deferredEditorImport: Record<string, unknown> | undefined
			let autoSelectedCatalogId: string | undefined
			if (discoveryBeforeImport) {
				const discoveryItems = result.items
				const discoveryMetadata = result.metadata
				const candidateIds = catalogImportCandidateIds(discoveryItems)
				const exactCandidateIds = catalogExactImportCandidateIds(
					discoveryItems,
					text,
					discoveryMetadata,
				)
				const discoveryQuery = isRecord(discoveryMetadata.query)
					? discoveryMetadata.query
					: undefined
				const discoveryDiagnostics = isRecord(discoveryQuery?.diagnostics)
					? discoveryQuery.diagnostics
					: undefined
				const usedCountrylessSpatialFallback = isRecord(
					discoveryDiagnostics?.countrylessSpatialFallback,
				)
				const discoveryIsTruncated = discoveryQuery?.hasMore === true

				if (
					exactCandidateIds.length === 1 &&
					!discoveryIsTruncated &&
					!usedCountrylessSpatialFallback
				) {
					autoSelectedCatalogId = exactCandidateIds[0]
					response = await client.callRemoteTool<Record<string, unknown>>('query_geography', {
						ids: [autoSelectedCatalogId],
						includeGeometry: true,
						...geometryOptions,
					})
					result = extractMcpToolResult('query_geography', response)
					if (!Array.isArray(result.items)) {
						throw new Error('query_geography returned an invalid stable-id items collection')
					}
					if (!isRecord(result.metadata) || !isRecord(result.metadata.snapshot)) {
						throw new Error('query_geography returned invalid stable-id snapshot metadata')
					}
					if (
						result.items.length !== 1 ||
						!isRecord(result.items[0]) ||
						result.items[0].id !== autoSelectedCatalogId
					) {
						throw new Error(
							'query_geography stable-id resolution did not return the one selected discovery candidate',
						)
					}
				} else if (candidateIds.length === 0) {
					deferredEditorImport = {
						available: false,
						selectionRequired: false,
						noMatch: discoveryItems.length === 0,
						reason:
							discoveryItems.length === 0
								? 'No catalog match was found; the Dataset was not changed.'
								: 'The matches are discovery-only and cannot be imported; the Dataset was not changed.',
					}
				} else {
					deferredEditorImport = {
						available: true,
						candidateIds: exactCandidateIds.length > 0 ? exactCandidateIds : candidateIds,
						selectionRequired: true,
						reason: usedCountrylessSpatialFallback
							? 'The match was recovered spatially because its source record has no country code; choose its stable catalog id before importing.'
							: discoveryIsTruncated
								? 'The discovery result is truncated; choose a stable catalog id before importing.'
								: exactCandidateIds.length > 1
									? 'More than one exact catalog match exists; choose a stable catalog id before importing.'
									: 'No unique exact catalog match exists; choose a stable catalog id before importing.',
					}
				}
			}

			const rawItems = result.items
			const metadata = result.metadata
			const { manifest, propertyName: manifestProperty } = catalogSourceManifest(metadata)
			const features: GeoJSON.Feature[] = []
			const items = rawItems.map((rawItem, index) => {
				if (!isRecord(rawItem)) {
					throw new Error(`query_geography returned an invalid item at index ${index}`)
				}
				const item = rawItem
				const { geometry, properties: rawProperties, ...summary } = item
				const parsedGeometry = asGeometryObject(geometry)
				if (parsedGeometry && typeof item.id === 'string') {
					features.push({
						type: 'Feature',
						id: item.id,
						geometry: parsedGeometry,
						properties: catalogEditorProperties(item, metadata, manifestProperty),
					})
				}
				return {
					...summary,
					properties: compactCatalogProperties(rawProperties),
				}
			})
			if (toEditor && !deferredEditorImport && features.length !== rawItems.length) {
				throw new Error(
					`query_geography returned ${rawItems.length} item(s), but only ${features.length} had valid geometry; no editor changes were applied`,
				)
			}

			const output = {
				...result,
				metadata: compactCatalogMetadata(metadata, manifest),
				items,
				...(features.length > 0 ? { features } : {}),
				...(autoSelectedCatalogId
					? {
							catalogResolution: {
								strategy: 'unique-exact-discovery-match',
								stableId: autoSelectedCatalogId,
							},
						}
					: {}),
				...(deferredEditorImport
					? { editorImport: deferredEditorImport }
					: !toEditor
						? (() => {
								const candidateIds = catalogImportCandidateIds(rawItems)
								if (candidateIds.length === 0) return {}
								const discoveryIsTruncated =
									isRecord(metadata.query) && metadata.query.hasMore === true
								if (candidateIds.length > 1 || discoveryIsTruncated) {
									return {
										editorImport: {
											available: true,
											candidateIds,
											selectionRequired: true,
										},
									}
								}
								return {
									editorImport: {
										available: true,
										candidateIds,
										nextCall: {
											name: 'query_geography',
											arguments: { ids: candidateIds, toEditor: true, ...geometryOptions },
										},
									},
								}
							})()
						: {}),
			}
			return toEditor && !deferredEditorImport && features.length > 0
				? attachEditorDatasetMetadata(output, {
						properties: { [manifestProperty]: JSON.stringify(manifest) },
					})
				: output
		},
	})

	register({
		name: 'search_location',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('search_location'),
		handler: async (args) => {
			const client = getGeoClient()
			const query = typeof args.query === 'string' ? args.query.trim() : ''
			if (!query) throw new Error('query must be a non-empty string')
			const response = await client.SearchLocation(query, clampLimit(args.limit, 5))
			return extractMcpToolResult('search_location', response)
		},
	})

	register({
		name: 'reverse_lookup',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('reverse_lookup'),
		handler: async (args) => {
			const client = getGeoClient()
			const lat = toFiniteNumber(args.lat)
			const lon = toFiniteNumber(args.lon)
			const zoom = toFiniteNumber(args.zoom)
			if (lat === undefined || lon === undefined) {
				throw new Error('lat and lon must be valid numbers')
			}
			const response = await client.ReverseLookup(lat, lon, zoom)
			return extractMcpToolResult('reverse_lookup', response)
		},
	})

	register({
		name: 'query_osm_by_id',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('query_osm_by_id'),
		handler: async (args) => {
			const client = getGeoClient()
			const osmId = toFiniteNumber(args.osmId)
			if (typeof args.osmType !== 'string' || !['node', 'way', 'relation'].includes(args.osmType)) {
				throw new Error('osmType must be one of: node, way, relation')
			}
			if (osmId === undefined) throw new Error('osmId must be a valid number')
			const response = await client.QueryOsmById(args.osmType, Math.floor(osmId))
			return extractMcpToolResult('query_osm_by_id', response)
		},
	})

	register({
		name: 'query_osm_nearby',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('query_osm_nearby'),
		handler: async (args) => {
			const client = getGeoClient()
			const lat = toFiniteNumber(args.lat)
			const lon = toFiniteNumber(args.lon)
			const radius = clampRadiusMeters(args.radius)
			const semanticQuery = expandOsmSemanticQuery({
				concept: typeof args.concept === 'string' ? args.concept : undefined,
				filters: normalizeFilters(args.filters),
				filterSets: normalizeFilterSets(args.filterSets),
			})
			if (lat === undefined || lon === undefined) {
				throw new Error('lat and lon must be valid numbers')
			}
			const response = await client.QueryOsmNearby(
				lat,
				lon,
				radius,
				semanticQuery.filters,
				semanticQuery.filterSets,
				clampLimit(args.limit, DEFAULT_QUERY_LIMIT),
				Boolean(args.includeRelations),
			)
			return {
				...extractMcpToolResult('query_osm_nearby', response),
				appliedConcept: semanticQuery.appliedConcept,
			}
		},
	})

	register({
		name: 'query_osm_bbox',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('query_osm_bbox'),
		handler: async (args) => {
			const client = getGeoClient()
			const semanticQuery = expandOsmSemanticQuery({
				concept: typeof args.concept === 'string' ? args.concept : undefined,
				filters: normalizeFilters(args.filters),
				filterSets: normalizeFilterSets(args.filterSets),
			})
			if (!hasExplicitBbox(args)) {
				throw new Error('west, south, east, and north are required and must be numbers')
			}
			const west = toFiniteNumber(args.west) as number
			const south = toFiniteNumber(args.south) as number
			const east = toFiniteNumber(args.east) as number
			const north = toFiniteNumber(args.north) as number
			const includeRelations =
				Boolean(args.includeRelations) &&
				!shouldAvoidRelationQueriesForConcept(semanticQuery.appliedConcept)
			const queryResult = await queryOsmBboxWithFallback(client, {
				bbox: [west, south, east, north],
				filters: semanticQuery.filters,
				filterSets: semanticQuery.filterSets,
				limit: clampLimit(args.limit, DEFAULT_QUERY_LIMIT),
				includeRelations,
			})
			return {
				features: queryResult.features.slice(0, clampLimit(args.limit, DEFAULT_QUERY_LIMIT)),
				count: Math.min(queryResult.features.length, clampLimit(args.limit, DEFAULT_QUERY_LIMIT)),
				appliedConcept: semanticQuery.appliedConcept,
				queryStrategy: queryResult.usedTiledStrategy ? 'tiled_bbox' : 'single_bbox',
				tileCount: queryResult.usedTileCount,
				includeRelationsApplied: includeRelations,
			}
		},
	})

	register({
		name: 'query_osm_area',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('query_osm_area'),
		handler: async (args, context) => {
			const client = getGeoClient()
			const name = typeof args.name === 'string' ? args.name.trim() : ''
			const semanticQuery = expandOsmSemanticQuery({
				concept: typeof args.concept === 'string' ? args.concept : undefined,
				name,
				filters: normalizeFilters(args.filters),
				filterSets: normalizeFilterSets(args.filterSets),
			})
			const relationId = toFiniteNumber(args.relationId)
			const countryCode =
				typeof args.countryCode === 'string' ? args.countryCode.trim().toUpperCase() : undefined
			const countryName = typeof args.countryName === 'string' ? args.countryName.trim() : undefined
			const spatialFilter = args.spatialFilter === 'point_within' ? 'point_within' : 'intersects'
			const outputGeometry =
				args.outputGeometry === 'centroid'
					? 'centroid'
					: args.outputGeometry === 'point_on_feature'
						? 'point_on_feature'
						: 'native'
			const clipLines = typeof args.clipLines === 'boolean' ? args.clipLines : true
			const includeRelations =
				(Boolean(args.includeRelations) || relationId !== undefined) &&
				!shouldAvoidRelationQueriesForConcept(semanticQuery.appliedConcept)

			let areaSource = 'selected'
			let areaFeatures: GeoJSON.Feature<GeoJSON.Polygon | GeoJSON.MultiPolygon>[] = []

			if (args.selectedOnly) {
				areaFeatures = getSelectedAreaFeatures()
				if (areaFeatures.length === 0 && context?.attachedGeometry) {
					areaSource = 'attached_geometry'
					areaFeatures = extractPolygonAreaFeatures(context.attachedGeometry)
				}
			} else if (args.areaGeojson && typeof args.areaGeojson === 'object') {
				areaSource = 'geojson'
				areaFeatures = extractPolygonAreaFeatures(args.areaGeojson)
			} else if (context?.attachedGeometry) {
				areaSource = 'attached_geometry'
				areaFeatures = extractPolygonAreaFeatures(context.attachedGeometry)
			} else if (relationId !== undefined) {
				areaSource = 'relation'
				const relationResponse = await client.GetOsmRelationGeometry(Math.floor(relationId))
				const relationResult = extractMcpToolResult('get_osm_relation_geometry', relationResponse)
				areaFeatures = extractPolygonAreaFeatures(relationResult.feature)
			} else if (countryCode || countryName) {
				areaSource = 'country_boundary'
				const boundaryResult = selectNaturalEarthCountries(
					await loadWorldLayer('countries_110m'),
					countryName ? [countryName] : [],
					countryCode ? [countryCode] : [],
				)
				areaFeatures = extractPolygonAreaFeatures({
					type: 'FeatureCollection',
					features: boundaryResult.features,
				})
			}

			if (areaFeatures.length === 0) {
				throw new Error(
					'query_osm_area requires polygon area input via selectedOnly, areaGeojson, relationId, countryCode, or countryName.',
				)
			}

			const areaBbox = getFeatureCollectionBbox(areaFeatures)
			if (!areaBbox) {
				throw new Error('Failed to compute a bounding box for the requested area.')
			}
			if (!semanticQuery.filters && !semanticQuery.filterSets?.length) {
				throw new Error(
					'query_osm_area requires filters, filterSets, or a semantic concept. Unfiltered area scans are too large for Overpass. Example: concept="military installation" or filters={"amenity":"bench"}.',
				)
			}

			const queryResult = await queryOsmBboxWithFallback(client, {
				bbox: areaBbox,
				filters: semanticQuery.filters,
				filterSets: semanticQuery.filterSets,
				limit: clampLimit(args.limit, DEFAULT_IMPORT_LIMIT),
				includeRelations,
			})
			const validFeatures = queryResult.features

			if (validFeatures.length === 0) {
				throw new Error('No OSM features matched the raw area query.')
			}

			const nameMatched = name
				? validFeatures.filter((feature) => featureMatchesName(feature, name))
				: validFeatures
			if (name && nameMatched.length === 0) {
				throw new Error(`No OSM features named "${name}" matched within the requested area.`)
			}

			const processedFeatures = filterFeaturesToArea(nameMatched, areaFeatures, {
				spatialFilter,
				outputGeometry,
				clipLines,
			})

			if (processedFeatures.length === 0) {
				throw new Error('No OSM features remained after polygon area filtering.')
			}

			return {
				areaSource,
				areaFeatureCount: areaFeatures.length,
				areaBbox,
				appliedConcept: semanticQuery.appliedConcept,
				name: name || null,
				filters: semanticQuery.filters ?? null,
				filterSets: semanticQuery.filterSets ?? null,
				rawQueryCount: validFeatures.length,
				nameMatchedCount: name ? nameMatched.length : null,
				returnedFeatureCount: processedFeatures.length,
				queryStrategy: queryResult.usedTiledStrategy ? 'tiled_bbox' : 'single_bbox',
				tileCount: queryResult.usedTileCount,
				includeRelationsApplied: includeRelations,
				spatialFilter,
				outputGeometry,
				clipLines,
				features: processedFeatures,
			}
		},
	})

	register({
		name: 'resolve_osm_entity',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('resolve_osm_entity'),
		handler: async (args) => {
			const client = getGeoClient()
			const query = typeof args.query === 'string' ? args.query.trim() : ''
			if (!query) throw new Error('query must be a non-empty string')
			const response = await client.ResolveOsmEntity(
				query,
				clampPositiveInt(args.limit, 5, 10),
				typeof args.preferredOsmType === 'string' ? args.preferredOsmType : undefined,
				toFiniteNumber(args.adminLevel),
				typeof args.countryCode === 'string' ? args.countryCode.trim().toUpperCase() : undefined,
			)
			return extractMcpToolResult('resolve_osm_entity', response)
		},
	})

	register({
		name: 'get_osm_relation_geometry',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('get_osm_relation_geometry'),
		handler: async (args) => {
			const client = getGeoClient()
			const relationId = toFiniteNumber(args.relationId)
			if (relationId === undefined) throw new Error('relationId must be a valid number')
			const precision =
				toFiniteNumber(args.coordinatePrecision) !== undefined
					? Math.max(3, Math.min(7, Math.floor(toFiniteNumber(args.coordinatePrecision) as number)))
					: undefined
			const maxPoints =
				toFiniteNumber(args.maxPointsPerRing) !== undefined
					? Math.max(
							50,
							Math.min(20000, Math.floor(toFiniteNumber(args.maxPointsPerRing) as number)),
						)
					: undefined
			const response = await client.GetOsmRelationGeometry(
				Math.floor(relationId),
				precision,
				maxPoints,
			)
			return extractMcpToolResult('get_osm_relation_geometry', response)
		},
	})

	register({
		name: 'get_country_boundary',
		kind: 'host-builtin',
		schema: schemaFor('get_country_boundary'),
		handler: async (args) => {
			const countryCode =
				typeof args.countryCode === 'string' ? args.countryCode.trim().toUpperCase() : undefined
			const name = typeof args.name === 'string' ? args.name.trim() : undefined
			if (!countryCode && !name) throw new Error('countryCode or name is required')
			const result = selectNaturalEarthCountries(
				await loadWorldLayer('countries_110m'),
				name ? [name] : [],
				countryCode ? [countryCode] : [],
			)
			const feature = result.features[0]
			if (!feature)
				throw new Error(`No bundled Natural Earth country matched ${name ?? countryCode}`)
			return {
				query: name ?? countryCode,
				source: 'natural_earth_countries_110m',
				feature,
			}
		},
	})

	register({
		name: 'valhalla_route',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('valhalla_route'),
		handler: async (args, context) => executeValhallaRoute(args, getGeoClient(), context?.signal),
	})

	register({
		name: 'valhalla_isochrone',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('valhalla_isochrone'),
		handler: async (args) => {
			const client = getGeoClient()
			const location = args.location
			if (!location || typeof location !== 'object') {
				throw new Error('location must be an object with lat and lon')
			}
			const lat = toFiniteNumber((location as Record<string, unknown>).lat)
			const lon = toFiniteNumber((location as Record<string, unknown>).lon)
			if (lat === undefined || lon === undefined) {
				throw new Error('location.lat and location.lon must be valid numbers')
			}
			const contours = Array.isArray(args.contoursMinutes)
				? args.contoursMinutes
						.map((value) => toFiniteNumber(value))
						.filter((value): value is number => value !== undefined)
				: undefined
			const response = await client.ValhallaIsochrone(
				{ lat, lon },
				contours,
				typeof args.profile === 'string' ? args.profile : undefined,
				typeof args.polygons === 'boolean' ? args.polygons : undefined,
				typeof args.baseUrl === 'string' ? args.baseUrl : undefined,
			)
			return extractMcpToolResult('valhalla_isochrone', response)
		},
	})

	register({
		name: 'import_osm_to_editor',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('import_osm_to_editor'),
		handler: async (args, context) => {
			const client = getGeoClient()
			const name = typeof args.name === 'string' ? args.name.trim() : ''
			const relationId = toFiniteNumber(args.relationId)
			const limit = clampLimit(args.limit, DEFAULT_IMPORT_LIMIT)
			const replaceExisting = Boolean(args.replaceExisting)
			const semanticQuery = expandOsmSemanticQuery({
				concept: typeof args.concept === 'string' ? args.concept : undefined,
				name,
				filters: normalizeFilters(args.filters),
				filterSets: normalizeFilterSets(args.filterSets),
			})
			const includeRelations =
				(Boolean(args.includeRelations) || relationId !== undefined) &&
				!shouldAvoidRelationQueriesForConcept(semanticQuery.appliedConcept)

			let source = 'viewport'
			let usedBbox: [number, number, number, number] | null = null
			let rawFeatures: unknown[] = []
			let usedSearchFallback = false

			const queryBbox = async (bbox: [number, number, number, number]) => {
				const queryResult = await queryOsmBboxWithFallback(client, {
					bbox,
					filters: semanticQuery.filters,
					filterSets: semanticQuery.filterSets,
					limit,
					includeRelations,
				})
				return queryResult.features
			}

			if (relationId !== undefined) {
				source = 'relation'
				const relationResponse = await client.GetOsmRelationGeometry(Math.floor(relationId))
				const relationResult = extractMcpToolResult('get_osm_relation_geometry', relationResponse)
				rawFeatures = relationResult.feature ? [relationResult.feature] : []
			} else if (hasExplicitPoint(args)) {
				source = 'nearby'
				const lat = toFiniteNumber(args.lat) as number
				const lon = toFiniteNumber(args.lon) as number
				const response = await client.QueryOsmNearby(
					lat,
					lon,
					clampRadiusMeters(args.radius),
					semanticQuery.filters,
					semanticQuery.filterSets,
					limit,
					includeRelations,
				)
				const nearbyResult = extractMcpToolResult('query_osm_nearby', response)
				rawFeatures = Array.isArray(nearbyResult.features)
					? (nearbyResult.features as unknown[])
					: []
			} else {
				if (hasExplicitBbox(args)) {
					source = 'bbox'
					usedBbox = [
						toFiniteNumber(args.west) as number,
						toFiniteNumber(args.south) as number,
						toFiniteNumber(args.east) as number,
						toFiniteNumber(args.north) as number,
					]
				} else {
					usedBbox = getEditorViewportBbox()
					if (!usedBbox) {
						if (!name) {
							throw new Error(
								'No viewport bbox available. Provide explicit bbox/point arguments or a name for search fallback.',
							)
						}
						source = 'search_location'
						const searchResponse = await client.SearchLocation(name, 1)
						const searchResult = extractMcpToolResult('search_location', searchResponse)
						const searchCandidates = Array.isArray(searchResult.results) ? searchResult.results : []
						const first = searchCandidates[0] as Record<string, unknown> | undefined
						usedBbox = ensureBbox(first?.boundingbox)
						if (!usedBbox) {
							throw new Error(
								'No map viewport available and location search did not return a bounding box.',
							)
						}
					}
				}
				rawFeatures = await queryBbox(usedBbox)
			}

			let validFeatures = rawFeatures
				.map(asFeatureObject)
				.filter((feature): feature is GeoJSON.Feature => feature !== null)
			if (
				name &&
				validFeatures.length === 0 &&
				relationId === undefined &&
				!hasExplicitPoint(args) &&
				!hasExplicitBbox(args)
			) {
				const searchResponse = await client.SearchLocation(name, 1)
				const searchResult = extractMcpToolResult('search_location', searchResponse)
				const candidates = Array.isArray(searchResult.results) ? searchResult.results : []
				const fallbackBbox = ensureBbox(
					(candidates[0] as Record<string, unknown> | undefined)?.boundingbox,
				)
				if (fallbackBbox) {
					source = 'search_location'
					usedSearchFallback = true
					usedBbox = fallbackBbox
					rawFeatures = await queryBbox(fallbackBbox)
					validFeatures = rawFeatures
						.map(asFeatureObject)
						.filter((feature): feature is GeoJSON.Feature => feature !== null)
				}
			}
			if (validFeatures.length === 0) {
				throw new Error(
					'No OSM features matched this import query. Run query_osm_bbox/query_osm_nearby first, refine filters, then import.',
				)
			}

			const matchedByName = name
				? validFeatures.filter((feature) => featureMatchesName(feature, name))
				: validFeatures
			if (name && matchedByName.length === 0) {
				throw new Error(
					`No OSM features named "${name}" matched among ${validFeatures.length} query results. Nothing was imported; refine the name or omit it intentionally to import all query results.`,
				)
			}
			const selected = prepareMapToolFeaturesForEditor('import_osm_to_editor', matchedByName)

			if (context?.run) await ensureExecutionTargetForMutation(context.run)
			const importResult = await gateEditorImport(selected, replaceExisting, (normalized) =>
				importFeaturesToEditor(normalized, replaceExisting),
			)

			return {
				source,
				appliedConcept: semanticQuery.appliedConcept,
				name: name || null,
				filters: semanticQuery.filters ?? null,
				filterSets: semanticQuery.filterSets ?? null,
				usedBbox,
				queryResultCount: validFeatures.length,
				nameMatchedCount: name ? matchedByName.length : null,
				importedCount: importResult.importedCount,
				skippedDuplicates: importResult.skippedDuplicates,
				totalFeaturesInEditor: importResult.totalFeaturesInEditor,
				replaceExisting,
				usedSearchFallback,
				cancelled: importResult.status === 'cancelled',
				includeRelations,
				warning: null,
			}
		},
	})

	register({
		name: 'web_search',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('web_search'),
		handler: async (args) => {
			const client = getGeoClient()
			const query = typeof args.query === 'string' ? args.query.trim() : ''
			if (!query) throw new Error('query must be a non-empty string')
			const response = await client.WebSearch(
				query,
				clampLimit(args.limit, 5),
				typeof args.categories === 'string' ? args.categories : undefined,
				typeof args.language === 'string' ? args.language : undefined,
			)
			return extractMcpToolResult('web_search', response)
		},
	})

	register({
		name: 'fetch_url',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('fetch_url'),
		handler: async (args) => {
			const url = typeof args.url === 'string' ? args.url.trim() : ''
			if (!url) throw new Error('url must be a non-empty string')
			const wikipediaRedirect = getWikipediaFetchRedirect(url)
			if (wikipediaRedirect) return wikipediaRedirect

			const client = getGeoClient()
			const maxLength = toFiniteNumber(args.maxLength)
			const response = await client.FetchUrl(url, maxLength)
			return extractMcpToolResult('fetch_url', response)
		},
	})

	register({
		name: 'wikipedia_lookup',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('wikipedia_lookup'),
		handler: async (args) => {
			const client = getGeoClient()
			const query =
				typeof args.query === 'string' && args.query.trim() ? args.query.trim() : undefined
			const title =
				typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined
			const lat = toFiniteNumber(args.lat)
			const lon = toFiniteNumber(args.lon)
			const radius = toFiniteNumber(args.radius)
			const limit = toFiniteNumber(args.limit)
			const language = typeof args.language === 'string' ? args.language : undefined
			if (!query && !title && (lat === undefined || lon === undefined)) {
				throw new Error("Either 'query', 'title', or both 'lat' and 'lon' are required")
			}
			const response = await client.WikipediaLookup(query, title, lat, lon, radius, limit, language)
			return extractMcpToolResult('wikipedia_lookup', response)
		},
	})

	register({
		name: 'wikipedia_extract',
		kind: 'remote-mcp',
		origin: REMOTE_MCP_ORIGIN,
		schema: schemaFor('wikipedia_extract'),
		handler: async (args) => {
			const client = getGeoClient()
			const url = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : undefined
			const title =
				typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined
			if (!url && !title) throw new Error("Either 'url' or 'title' is required")
			const language = typeof args.language === 'string' ? args.language : undefined
			const mode =
				args.mode === 'table' ||
				args.mode === 'outline' ||
				args.mode === 'article' ||
				args.mode === 'section'
					? args.mode
					: undefined
			const revisionId = toFiniteNumber(args.revisionId)
			const sectionIndex =
				typeof args.sectionIndex === 'string' && args.sectionIndex.trim()
					? args.sectionIndex.trim()
					: undefined
			const sectionTitle =
				typeof args.sectionTitle === 'string' && args.sectionTitle.trim()
					? args.sectionTitle.trim()
					: undefined
			const textOffset = toFiniteNumber(args.textOffset)
			const textLimit = toFiniteNumber(args.textLimit)
			const tableIndex = toFiniteNumber(args.tableIndex)
			const rowOffset = toFiniteNumber(args.rowOffset)
			const rowLimit = toFiniteNumber(args.rowLimit)
			if (mode === 'table' && tableIndex === undefined) {
				throw new Error('tableIndex is required in table mode')
			}
			if (mode === 'section' && !sectionIndex && !sectionTitle) {
				throw new Error('sectionIndex or sectionTitle is required in section mode')
			}
			const response = await client.WikipediaExtract(
				url,
				title,
				language,
				mode,
				revisionId,
				sectionIndex,
				sectionTitle,
				textOffset,
				textLimit,
				tableIndex,
				rowOffset,
				rowLimit,
			)
			return extractMcpToolResult('wikipedia_extract', response)
		},
	})
}

/** Editor `editor_*` commands self-register into the central registry (kind:'editor'). */
function registerEditorCommands(): void {
	for (const def of getEditorAiToolDefinitions()) {
		const toolName = def.name
		register({
			name: toolName,
			kind: 'editor',
			schema: {
				type: 'function',
				function: {
					name: def.name,
					description: def.description,
					parameters: def.parameters,
				},
			},
			handler: (args) => {
				const result = executeEditorAiTool(toolName, args)
				if (result === null) {
					// Should be unreachable — the command is registered by definition.
					throw new Error(`Editor command '${toolName}' is not available.`)
				}
				return result
			},
		})
	}
}

/** Populate the registry once, on module load. */
function bootstrapRegistry(): void {
	registerHostBuiltins()
	registerMapViewTools(register)
	registerEditorWriters()
	registerRemoteMcpTools()
	registerEditorCommands()
	// `register` is injected (not imported by primitives-tools) to keep the
	// registry ↔ primitives-tools edge one-way and avoid a dev-bundler circular
	// init crash (null `./registry` at bootstrap). See primitives-tools.ts.
	registerPrimitiveTools(register)
	// Same injected-`register` idiom: ingest-tools registers place_dataset_features
	// (host-builtin) + batch_geocode (remote-mcp) without importing `./registry`
	// back (one-way edge; avoids the dev-bundler circular-init crash).
	registerIngestTools(register)
	// Same injected-`register` idiom: sandbox/runCode registers run_code
	// (code-interpreter). Importing it here ALSO pulls the QuickJS sandbox
	// transport into the app graph so the `.wasm` becomes reachable in the build.
	registerSandboxTools(register)
	// Same injected-`register` idiom: bulk-tools registers the read-only bulk tools
	// (select_features + validate_geometry; Plan 06-05 extends with the destructive
	// ones). bulk-tools imports ONLY a type from `./registry` back, so this edge is
	// one-way and does not form the Phase-2 circular-init cycle (Pitfall 4).
	registerBulkTools(register)
	// Same injected-`register` idiom: geometry-tools registers the gated
	// optimize_geometry tool (Phase 7, GEO-01/02/03). It imports ONLY a type from
	// `./registry` back, so this edge is one-way and does not form the Phase-2
	// circular-init cycle (Pitfall 6).
	registerGeometryTools(register)
	// Source selection and line-network pathfinding are host-owned facades: the
	// model asks for the result instead of orchestrating low-level plumbing.
	registerReferenceBoundaryTools(register)
	registerRoutingTools(register)
	registerCalloutTools(register)
	// Same injected-`register` idiom: search-tools registers search_entities +
	// query_entities_in_area (host-builtin relay queries over the src/lib/search
	// facade). It imports ONLY a type from `./registry` back (one-way edge).
	registerSearchTools(register)
	// Same injected-`register` idiom: geo-awareness-tools registers the read-only
	// measure + describe_location primitives (AI_GEO_AWARENESS §2/§5).
	registerGeoAwarenessTools(register)
	// Same injected-`register` idiom: entity-tools registers read_entity (the
	// full-content follow-up to search_entities' compact summaries).
	registerEntityTools(register)
	// Same injected-`register` idiom: story-tools registers the local-draft
	// composition pair read_story_draft + write_story_draft. Publishing a story
	// remains a user action in the StoryEditorPanel — no publish tool exists.
	registerStoryTools(register)
	registerAtlasTools(register)
	registerTimeMapTools(register)
	registerWorkingSetTools(register)
}

bootstrapRegistry()
