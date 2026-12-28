/**
 * Static OpenAI function-call schemas for the built-in geo/editor/remote-mcp
 * tools. These are the hand-authored schemas the registry co-locates with each
 * handler (`registry.ts` looks them up by name). Editor `editor_*` command
 * schemas are NOT here — those are derived from `getEditorAiToolDefinitions()`
 * at registration time. Keeping these in a dependency-free module avoids a
 * circular import between `registry.ts` and `definitions.ts`.
 */

import { BUNDLED_DISPLAY_ICON_IDS } from '@/features/geo-editor/icons/displayIcon'
import { EARTHLY_TOPIC_VOCAB_TEXT, TAXONOMY_AUTHORING_SCHEMA_PROPERTIES } from './taxonomy'
import type { Tool, ToolJsonSchema } from './types'

const PREDICATE_FIELD_DESCRIPTION =
	'The feature property key to test (read directly from properties; no nesting), or a host field: "$id" for the GeoJSON feature id, "$geometryType" for the geometry type, and "$selected" for current map-selection membership.'

const CALLOUT_MEDIA_SCHEMA: ToolJsonSchema = {
	type: 'array',
	description:
		'Optional image/video attachments in authored order. Images render within the existing callout size. Use media for image URLs, including URLs without a file extension; provide alt text when available.',
	items: {
		type: 'object',
		properties: {
			url: { type: 'string' },
			mimeType: { type: 'string' },
			sha256: { type: 'string' },
			size: { type: 'number' },
			dimensions: { type: 'string' },
			alt: { type: 'string' },
			thumbnailUrl: { type: 'string' },
		},
		required: ['url'],
	},
}

const STYLE_BAG_PROPERTIES: Record<string, ToolJsonSchema> = {
	color: {
		type: 'string',
		description:
			'Hex/CSS color. On Points, sets the backing-disc fill color; on lines/polygons, default color.',
	},
	fillColor: {
		type: 'string',
		description: 'Polygon fill color (also accepted on Points as an alias for backing-disc color).',
	},
	strokeColor: {
		type: 'string',
		description: 'Line/polygon stroke color or Point outer ring color.',
	},
	fillOpacity: {
		type: 'number',
		minimum: 0,
		maximum: 1,
		description: 'Polygon fill opacity (0 to 1).',
	},
	strokeOpacity: {
		type: 'number',
		minimum: 0,
		maximum: 1,
		description: 'Line stroke opacity (0 to 1).',
	},
	strokeWidth: {
		type: 'number',
		exclusiveMinimum: 0,
		description: 'Line or Point ring stroke width (> 0).',
	},
	lineDash: {
		type: 'string',
		enum: ['solid', 'dashed', 'dotted'],
		description: 'Line pattern (`solid`, `dashed`, or `dotted` only).',
	},
	arrowStart: {
		type: 'boolean',
		description: 'Render an outward-facing arrowhead at the start of a LineString.',
	},
	arrowEnd: {
		type: 'boolean',
		description: 'Render an arrowhead at the end of a LineString.',
	},
	radius: {
		type: 'number',
		exclusiveMinimum: 0,
		description: 'Point radius in pixels (> 0).',
	},
	label: {
		type: 'string',
		description:
			'Literal display text only — never pass `{name}` or another template; omit on dense bulk results.',
	},
	displayIcon: {
		type: 'string',
		enum: [...BUNDLED_DISPLAY_ICON_IDS],
		description:
			'Bundled Lucide Point icon id (`lucide:<name>`, never a URL). Choose strictly from this enum.',
	},
}

/**
 * Look up a hand-authored OpenAI function schema by tool name. Shared by the
 * registry bootstrap and the injected tool modules (e.g. ingest-tools) so every
 * registered tool resolves its schema from this single dependency-free module.
 */
export function schemaFor(name: string): Tool {
	const schema = geoStaticToolSchemas.find((tool) => tool.function.name === name)
	if (!schema) {
		throw new Error(`Missing schema for registered tool '${name}'`)
	}
	return schema
}

export const geoStaticToolSchemas: Tool[] = [
	{
		type: 'function',
		function: {
			name: 'get_editor_state',
			description:
				"Get current map editor context (center, zoom, viewport bbox, feature count, bounded summaries of existing map callouts, current serialized dataset size, mode). Returns compact output by default; use detail='full' only when needed.",
			parameters: {
				type: 'object',
				properties: {
					detail: {
						type: 'string',
						description:
							"Response detail level. 'compact' (default) omits large arrays like visible dataset ids. 'full' returns the full snapshot.",
						enum: ['compact', 'full'],
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'simplify_features',
			description:
				'Simplify every line or polygon matching a host-resolved predicate without reading or changing the visible editor selection. Preserves feature ids and properties, applies one undoable edit, and returns authoritative before/after vertex and serialized-byte counts. Use this for targeted simplification (for example only roads); use optimize_geometry only for whole-dataset publish-budget optimization.',
			parameters: {
				type: 'object',
				properties: {
					predicate: {
						type: 'object',
						description:
							'Flat AND-list resolved against the full dataset, e.g. {all:[{field:"kind",op:"eq",value:"road"}]}. Supports $id and $geometryType; it is deliberately independent of UI selection.',
						properties: {
							all: {
								type: 'array',
								items: {
									type: 'object',
									properties: {
										field: { type: 'string' },
										op: {
											type: 'string',
											enum: [
												'eq',
												'neq',
												'exists',
												'missing',
												'contains',
												'icontains',
												'in',
												'lt',
												'lte',
												'gt',
												'gte',
											],
										},
										value: {},
									},
									required: ['field', 'op'],
								},
							},
						},
						required: ['all'],
					},
					tolerance: {
						type: 'number',
						description:
							'Simplification tolerance in lon/lat degrees. Smaller preserves more detail. Default 0.0001.',
					},
				},
				required: ['predicate'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'capture_map_snapshot',
			description:
				"Capture the visible MapLibre canvas as a PNG/JPEG snapshot, temporarily fitting the bound Dataset's authored geometry by default and restoring the user's camera afterward. Dataset/selection scope controls framing only: every currently visible map layer remains in the image. Use this only when visual review materially helps, especially when comparing against a reference image; prefer dataset scope. Normally capture once after the complete render and once after a consolidated correction, not after every edit. Returns a snapshotId that can be forwarded to vision-capable models. Chat, panels, controls, DOM callouts, and other HTML overlays are excluded.",
			parameters: {
				type: 'object',
				properties: {
					scope: {
						type: 'string',
						description:
							"Framing scope. 'dataset' (default) fits all authored geometry in the exact bound Dataset; 'selection' fits its selected authored geometry; 'viewport' preserves the current camera. All visible map layers remain in the image.",
						enum: ['dataset', 'selection', 'viewport'],
					},
					mimeType: {
						type: 'string',
						description: 'Output image type',
						enum: ['image/png', 'image/jpeg'],
					},
					quality: {
						type: 'number',
						description: 'JPEG quality from 0 to 1 (ignored for PNG, default 0.9).',
					},
					maxWidth: {
						type: 'number',
						description: 'Optional max output width in pixels (default 1024).',
					},
					maxHeight: {
						type: 'number',
						description: 'Optional max output height in pixels (default 768).',
					},
					fitPadding: {
						type: 'number',
						description:
							"Uniform canvas-edge padding in pixels for dataset/selection fitting (default 48, clamped to 0-256 and reduced when needed to fit a small canvas; ignored for 'viewport').",
					},
					fitMaxZoom: {
						type: 'number',
						description:
							"Maximum zoom for dataset/selection fitting (default 15, clamped to 0-20; ignored for 'viewport').",
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'set_dataset_metadata',
			description:
				'Set DATASET-level metadata for the current dataset: its name, description, hybrid taxonomy (topics, regions, hashtags), and arbitrary collection-level properties. ' +
				'Use this to NAME and TAG a dataset — do NOT stamp dataset_name/dataset_description onto every feature. ' +
				`Canonical earthly:topic vocabulary: ${EARTHLY_TOPIC_VOCAB_TEXT}. ` +
				'Only provided fields are changed; properties are MERGED into the existing collection properties. Read current values via get_editor_state.',
			parameters: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description: 'Dataset name (the collection title shown in the dataset info panel).',
					},
					description: {
						type: 'string',
						description: 'Dataset description.',
					},
					...TAXONOMY_AUTHORING_SCHEMA_PROPERTIES,
					properties: {
						type: 'object',
						description:
							'Arbitrary FeatureCollection-level properties (string/number/boolean values). Merged into existing properties; provide only the keys you want to set.',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'write_geojson_to_editor',
			description:
				'Create features in the editor from GeoJSON. Accepts FeatureCollection, Feature, or Geometry. Use this for custom shapes and direct map edits. Prefer geojson object arguments; avoid large escaped JSON strings in geojsonText.',
			parameters: {
				type: 'object',
				properties: {
					geojson: {
						type: 'object',
						description:
							'GeoJSON payload. Can be a FeatureCollection, Feature, or Geometry object.',
					},
					geojsonText: {
						type: 'string',
						description:
							'GeoJSON payload as a JSON string. Use as fallback if object arguments are hard to produce.',
					},
					replaceExisting: {
						type: 'boolean',
						description:
							'If true, replace all current editor features with the provided GeoJSON. Default false (append).',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'add_feature_to_editor',
			description:
				'Add one generated GeoJSON feature to the editor. Preferred for direct LLM-authored geometry edits. Keep arguments compact and strictly valid JSON.',
			parameters: {
				type: 'object',
				properties: {
					feature: {
						type: 'object',
						description:
							'Optional full GeoJSON Feature object. If provided, geometry/properties/id fields are ignored.',
					},
					geometry: {
						type: 'object',
						description:
							'GeoJSON Geometry object (Point, LineString, Polygon, etc). Use this when passing a feature piecemeal.',
					},
					properties: {
						type: 'object',
						description: 'Optional GeoJSON feature properties object.',
					},
					id: {
						type: 'string',
						description: 'Optional feature id (string/number accepted; converted to string).',
					},
					replaceExisting: {
						type: 'boolean',
						description:
							'If true, replace existing editor features before adding this feature. Default false (append).',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'query_geography',
			description:
				"Query Earthly's fast, self-hosted geography catalog. The baseline snapshot covers administrative areas, localities, places, waterways, and infrastructure; road and rail are optional coverage packs. An unavailable road or rail kind is an intentional capability boundary, not a remote OSM fallback signal. This is the primary source for reusable real-world geometry and place discovery in the baseline kinds; use remote OSM tools only when it reports a genuine baseline coverage gap. Filter groups combine with AND semantics; values within a list use OR semantics. Text authoring is always discovered first: the host imports only one unique exact, complete match and otherwise returns a no-match or selectionRequired result without changing the Dataset. Stable ids resolve and import exactly without remote re-search.",
			parameters: {
				type: 'object',
				properties: {
					text: {
						type: 'string',
						description: 'Name or free-text geography search.',
					},
					ids: {
						type: 'array',
						description: 'Stable catalog ids to resolve exactly.',
						items: { type: 'string' },
					},
					kinds: {
						type: 'array',
						description:
							'Normalized geography kinds to include. Road and rail may be unavailable unless an optional transport coverage pack is installed.',
						items: {
							type: 'string',
							enum: ['admin', 'locality', 'place', 'road', 'rail', 'waterway', 'infrastructure'],
						},
					},
					categories: {
						type: 'array',
						description:
							'Exact semantic classifications, such as hospital, museum, village, river, motorway, bridge, or corridor.',
						items: { type: 'string' },
					},
					adminLevels: {
						type: 'array',
						description:
							'Administrative hierarchy levels: 0 is a country, 1 is its first subdivision, and so on.',
						items: { type: 'number' },
					},
					countryCode: {
						type: 'string',
						description: 'Optional ISO alpha-2 country code, such as NP or CN.',
					},
					bbox: {
						type: 'object',
						description: 'Optional WGS84 bounding box.',
						properties: {
							west: { type: 'number' },
							south: { type: 'number' },
							east: { type: 'number' },
							north: { type: 'number' },
						},
						required: ['west', 'south', 'east', 'north'],
					},
					near: {
						type: 'object',
						description: 'Optional proximity point with longitude and latitude.',
						properties: {
							longitude: { type: 'number' },
							latitude: { type: 'number' },
						},
						required: ['longitude', 'latitude'],
					},
					radiusMeters: {
						type: 'number',
						description: 'Optional radius around near, in meters.',
					},
					limit: {
						type: 'number',
						description: 'Maximum results to return.',
					},
					coordinatePrecision: {
						type: 'integer',
						minimum: 3,
						maximum: 7,
						description:
							'Optional coordinate decimal precision (3-7) for returned or imported geometry.',
					},
					maxPointsPerRing: {
						type: 'integer',
						minimum: 50,
						maximum: 20000,
						description:
							'Optional maximum vertices per polygon ring or line path (50-20000) to simplify large geometries.',
					},
					toEditor: {
						type: 'boolean',
						description:
							'Import into the bound Dataset. Stable ids import exactly. Text first runs read-only discovery and imports only one unique exact non-truncated match; ambiguity or no match leaves the Dataset unchanged.',
					},
					replaceExisting: {
						type: 'boolean',
						description: 'Used with toEditor=true. Replace current editor features when true.',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'search_location',
			description:
				'Last-resort remote OpenStreetMap place-name search. Use only after query_geography returned no matches or insufficient detail for a baseline catalog kind; this is not an initial discovery tool. The intentional absence of optional road or rail packs is not a fallback signal. Returns coordinates, bounding boxes, and addresses.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'The location query (e.g., "New York City", "Eiffel Tower")',
					},
					limit: {
						type: 'number',
						description: 'Maximum number of results (default: 5, max: 50)',
					},
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'reverse_lookup',
			description:
				'Get address information for coordinates. Useful for identifying what is at a specific location.',
			parameters: {
				type: 'object',
				properties: {
					lat: {
						type: 'number',
						description: 'Latitude coordinate in WGS84',
					},
					lon: {
						type: 'number',
						description: 'Longitude coordinate in WGS84',
					},
					zoom: {
						type: 'number',
						description: 'Level of detail (0-18, default 18). Lower = less detail.',
					},
				},
				required: ['lat', 'lon'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'query_osm_by_id',
			description:
				'Fetch one exact OpenStreetMap element by type and ID. Use directly when the user supplied that OSM id; otherwise prefer query_geography and use this only for a genuine baseline coverage gap. The intentional absence of optional road or rail packs is not such a gap.',
			parameters: {
				type: 'object',
				properties: {
					osmType: {
						type: 'string',
						description: 'OSM element type',
						enum: ['node', 'way', 'relation'],
					},
					osmId: {
						type: 'number',
						description: 'OSM element numeric ID',
					},
					toEditor: {
						type: 'boolean',
						description:
							'If true, import returned geometry directly into editor and return a compact import summary.',
					},
					replaceExisting: {
						type: 'boolean',
						description: 'Used when toEditor=true. If true, replaces current editor features.',
					},
				},
				required: ['osmType', 'osmId'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'query_osm_nearby',
			description:
				'Last-resort, read-only OpenStreetMap discovery near a point. Use only when query_geography reports a genuine local-detail gap in a baseline catalog kind. The intentional absence of optional road or rail packs is not a fallback signal; use Valhalla for supported journeys. Filter by tags such as amenity=cafe or shop=supermarket; include relations only when the missing baseline detail requires one. This tool never edits the Dataset; explicitly select an exact result or use import_osm_to_editor after discovery.',
			parameters: {
				type: 'object',
				properties: {
					lat: {
						type: 'number',
						description: 'Latitude coordinate',
					},
					lon: {
						type: 'number',
						description: 'Longitude coordinate',
					},
					radius: {
						type: 'number',
						description: 'Search radius in meters (1-5000, default 500)',
					},
					concept: {
						type: 'string',
						description:
							'Optional semantic concept to expand into common OSM tag families before querying, e.g. "military installation", "river", or "bench".',
					},
					filters: {
						type: 'object',
						description:
							'OSM tag filters like {"amenity":"cafe"} or {"military":["base","air_base"]}. Array values mean OR.',
					},
					filterSets: {
						type: 'array',
						description:
							'Optional OR-style filter groups. Pass an array of filter objects when one exact tag pattern is not enough.',
					},
					limit: {
						type: 'number',
						description: 'Maximum results to return (default 10, max 100)',
					},
					includeRelations: {
						type: 'boolean',
						description:
							'If true, include OSM relations in results (heavier but required for many boundaries).',
					},
				},
				required: ['lat', 'lon'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'query_osm_bbox',
			description:
				'Last-resort, read-only OpenStreetMap discovery within a bounding box. Prefer query_geography and use this only for a confirmed baseline catalog coverage gap. The intentional absence of optional road or rail packs is not a fallback signal; use Valhalla for supported journeys. Narrow the request with tags; include relations only when the missing baseline detail requires an administrative boundary. This tool never edits the Dataset; explicitly select an exact result or use import_osm_to_editor after discovery.',
			parameters: {
				type: 'object',
				properties: {
					west: {
						type: 'number',
						description: 'Western longitude of bounding box',
					},
					south: {
						type: 'number',
						description: 'Southern latitude of bounding box',
					},
					east: {
						type: 'number',
						description: 'Eastern longitude of bounding box',
					},
					north: {
						type: 'number',
						description: 'Northern latitude of bounding box',
					},
					concept: {
						type: 'string',
						description:
							'Optional semantic concept to expand into common OSM tag families before querying, e.g. "military installation", "river", or "bench".',
					},
					filters: {
						type: 'object',
						description:
							'OSM tag filters like {"amenity":"restaurant"} or {"natural":["water","wetland"]}. Array values mean OR.',
					},
					filterSets: {
						type: 'array',
						description:
							'Optional OR-style filter groups. Use this when OSM uses multiple tagging patterns for the same thing.',
					},
					limit: {
						type: 'number',
						description: 'Maximum results to return (default 10, max 100)',
					},
					includeRelations: {
						type: 'boolean',
						description:
							'If true, include OSM relations (recommended for administrative boundaries).',
					},
				},
				required: ['west', 'south', 'east', 'north'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'query_osm_area',
			description:
				'Last-resort, slow, read-only OpenStreetMap discovery constrained to a polygon area. Use only after query_geography reports a genuine coverage gap in a baseline catalog kind, and only for local detail such as POIs, buildings, or small waterways; use bundled world layers for generalized country-scale coastlines and major rivers. The intentional absence of optional road or rail packs is not a fallback signal; use Valhalla for supported journeys. The area may come from selected polygons, explicit or chat-attached geometry, a country boundary, or an exact user-supplied OSM relation. It can clip matching lines or return representative points. Always provide filters, filterSets, or a semantic concept; never run an unfiltered area scan. This tool never edits the Dataset; use import_osm_to_editor for a deliberate import.',
			parameters: {
				type: 'object',
				properties: {
					selectedOnly: {
						type: 'boolean',
						description:
							'Use the currently selected polygon or multipolygon editor features as the query area.',
					},
					areaGeojson: {
						type: 'object',
						description:
							'Polygon or MultiPolygon GeoJSON area payload (Feature, FeatureCollection, or Geometry).',
					},
					countryCode: {
						type: 'string',
						description:
							'ISO alpha-2 country code for an administrative boundary area, e.g. "DE" or "SA".',
					},
					countryName: {
						type: 'string',
						description: 'Fallback country name when countryCode is not available.',
					},
					relationId: {
						type: 'number',
						description: 'Optional OSM relation id to use as the area geometry.',
					},
					concept: {
						type: 'string',
						description:
							'Optional semantic concept to expand into common OSM tag families before querying, e.g. "military installation", "river", or "bench".',
					},
					filters: {
						type: 'object',
						description:
							'OSM tag filters like {"amenity":"bench"} or {"military":["base","air_base"]}. Array values mean OR.',
					},
					filterSets: {
						type: 'array',
						description:
							'Optional OR-style filter groups. Use this when multiple OSM tagging patterns are likely.',
					},
					name: {
						type: 'string',
						description:
							'Optional feature name to match after the area query. Matching normalizes common whitespace, hyphenation, and alias variants.',
					},
					limit: {
						type: 'number',
						description:
							'Maximum raw OSM features to fetch before area filtering (default 100, max 100).',
					},
					includeRelations: {
						type: 'boolean',
						description:
							'If true, include OSM relations in the raw query results (heavier but useful for routes/boundaries).',
					},
					spatialFilter: {
						type: 'string',
						description:
							'"intersects" keeps features touching the area. "point_within" keeps only features whose representative point lies inside the area.',
						enum: ['intersects', 'point_within'],
					},
					outputGeometry: {
						type: 'string',
						description:
							'"native" preserves geometry, "point_on_feature" converts each result to an interior representative point, "centroid" converts to centroid points.',
						enum: ['native', 'point_on_feature', 'centroid'],
					},
					clipLines: {
						type: 'boolean',
						description:
							'When outputGeometry="native", clip matching LineString/MultiLineString features to the polygon area. Default true.',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'resolve_osm_entity',
			description:
				'Last-resort remote lookup that resolves a name/place to concrete OSM IDs. Use only after query_geography returned no matches or insufficient detail for a baseline catalog kind. The intentional absence of optional road or rail packs is not a fallback signal. If the user explicitly supplied an OSM id, use the corresponding exact-id OSM tool instead of resolving the name.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: "Entity name, e.g. 'Vienna', 'Germany', 'Rhine'.",
					},
					limit: {
						type: 'number',
						description: 'Maximum candidates (default 5, max 10).',
					},
					preferredOsmType: {
						type: 'string',
						description: 'Prefer this OSM type.',
						enum: ['node', 'way', 'relation'],
					},
					adminLevel: {
						type: 'number',
						description: 'Optional admin level filter (2 country, 4 region/state, etc).',
					},
					countryCode: {
						type: 'string',
						description: "Optional ISO-2 country code to constrain matches, e.g. 'AT'.",
					},
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'get_osm_relation_geometry',
			description:
				'Last-resort remote fetch that assembles one OSM relation geometry. Use only after query_geography returned no matches or insufficient detail in a baseline catalog kind, unless the user explicitly supplied an OSM relation id. The intentional absence of optional road or rail packs is not a fallback signal. After a confirmed baseline gap, resolve_osm_entity can identify the relation id.',
			parameters: {
				type: 'object',
				properties: {
					relationId: {
						type: 'number',
						description: 'OSM relation id.',
					},
					coordinatePrecision: {
						type: 'number',
						description: 'Optional coordinate decimal precision (3-7).',
					},
					maxPointsPerRing: {
						type: 'number',
						description: 'Optional max vertices per ring/path (50-20000).',
					},
					toEditor: {
						type: 'boolean',
						description:
							'If true, import the relation geometry directly into editor and return a compact import summary.',
					},
					replaceExisting: {
						type: 'boolean',
						description: 'Used when toEditor=true. If true, replaces current editor features.',
					},
				},
				required: ['relationId'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'get_country_boundary',
			description:
				'Get a generalized nation-state boundary from the fast bundled Natural Earth countries layer. This tool never queries OSM.',
			parameters: {
				type: 'object',
				properties: {
					countryCode: {
						type: 'string',
						description: "ISO alpha-2 code, e.g. 'AT'.",
					},
					name: {
						type: 'string',
						description: "Fallback country name when countryCode isn't provided.",
					},
					adminLevel: {
						type: 'number',
						description: 'Boundary admin level (default 2).',
					},
					coordinatePrecision: {
						type: 'number',
						description: 'Optional coordinate precision (3-7).',
					},
					maxPointsPerRing: {
						type: 'number',
						description: 'Optional max vertices per ring/path.',
					},
					toEditor: {
						type: 'boolean',
						description:
							'If true, import the boundary geometry directly into editor and return a compact import summary.',
					},
					replaceExisting: {
						type: 'boolean',
						description: 'Used when toEditor=true. If true, replaces current editor features.',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'valhalla_route',
			description:
				'Compute a network-following road, bus, bicycle, pedestrian, or truck journey through 2 to 100 coordinate waypoints in ordered batches using Valhalla. Prefer this over drawing coarse or straight transport lines. Valhalla is not a road-name search or full-relation retrieval tool and does not route rail. Rail routing requires an actual supplied or editor LineString network with route_over_network; otherwise report it as unsupported. The backend normally accepts 10 waypoints per batch; adjacent batches share one waypoint, with at most 16 batches and a 25-second total budget. A complete continuous route returns one network-derived feature. Partial or failed routing returns batch diagnostics and no importable feature; never present partial geometry as a complete journey.',
			parameters: {
				type: 'object',
				properties: {
					locations: {
						type: 'array',
						minItems: 2,
						maxItems: 100,
						description:
							'Route points as [{lat, lon}, ...] with 2 to 100 coordinates in traversal order; every waypoint is retained.',
					},
					profile: {
						type: 'string',
						description: 'Travel profile/costing.',
						enum: ['auto', 'bicycle', 'pedestrian', 'bus', 'truck'],
					},
					units: {
						type: 'string',
						description: 'Distance units.',
						enum: ['kilometers', 'miles'],
					},
					baseUrl: {
						type: 'string',
						description: 'Optional Valhalla base URL override.',
					},
					toEditor: {
						type: 'boolean',
						description:
							'If true, import only a complete, continuous route through normal edit permissions. Partial routes never modify the editor.',
					},
					replaceExisting: {
						type: 'boolean',
						description: 'Used when toEditor=true. If true, replaces current editor features.',
					},
				},
				required: ['locations'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'valhalla_isochrone',
			description:
				'Compute travel-time contours around a location using Valhalla. Returns GeoJSON contour features. When imported into the editor, isochrones receive a quiet cool-blue default style (10% fill opacity) so they remain a background overlay rather than obscuring POIs or streets.',
			parameters: {
				type: 'object',
				properties: {
					location: {
						type: 'object',
						description: 'Center location as {lat, lon}.',
					},
					contoursMinutes: {
						type: 'array',
						description: 'Minute contours, e.g. [10,20,30].',
					},
					profile: {
						type: 'string',
						description: 'Travel profile/costing.',
						enum: ['auto', 'bicycle', 'pedestrian'],
					},
					polygons: {
						type: 'boolean',
						description: 'Return polygons if true (default true).',
					},
					baseUrl: {
						type: 'string',
						description: 'Optional Valhalla base URL override.',
					},
					toEditor: {
						type: 'boolean',
						description:
							'If true, import isochrone geometries directly into editor and return a compact import summary.',
					},
					replaceExisting: {
						type: 'boolean',
						description: 'Used when toEditor=true. If true, replaces current editor features.',
					},
				},
				required: ['location'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'import_osm_to_editor',
			description:
				'Last-resort remote OpenStreetMap import. Use only after query_geography returned no geometry or insufficient detail for a baseline catalog kind, unless the user explicitly supplied an OSM relation id. The intentional absence of optional road or rail packs is not a fallback signal; use Valhalla for supported journeys. After a confirmed baseline gap, import with an explicit relation id or narrowed bbox/point and filters; do not use this as the initial discovery or import path.',
			parameters: {
				type: 'object',
				properties: {
					name: {
						type: 'string',
						description:
							'Optional target feature name to match (example: "Rhine"). Omit to import all matched features.',
					},
					concept: {
						type: 'string',
						description:
							'Optional semantic concept to expand into common OSM tag families before querying, e.g. "military installation", "river", or "bench".',
					},
					relationId: {
						type: 'number',
						description:
							'Optional direct OSM relation id. Use when the user supplied it, or after resolve_osm_entity identified it following a confirmed catalog gap.',
					},
					west: {
						type: 'number',
						description: 'Optional bbox west longitude.',
					},
					south: {
						type: 'number',
						description: 'Optional bbox south latitude.',
					},
					east: {
						type: 'number',
						description: 'Optional bbox east longitude.',
					},
					north: {
						type: 'number',
						description: 'Optional bbox north latitude.',
					},
					lat: {
						type: 'number',
						description: 'Optional point latitude (uses nearby query when paired with lon).',
					},
					lon: {
						type: 'number',
						description: 'Optional point longitude (uses nearby query when paired with lat).',
					},
					radius: {
						type: 'number',
						description: 'Nearby query radius in meters (default 500).',
					},
					filters: {
						type: 'object',
						description:
							'Optional OSM tag filters (example: {"waterway":"river"} or {"military":["base","air_base"]}).',
					},
					filterSets: {
						type: 'array',
						description:
							'Optional OR-style filter groups for broader recall across multiple OSM tagging variants.',
					},
					limit: {
						type: 'number',
						description:
							'Max OSM features to fetch before filtering by name (default 100, max 100).',
					},
					includeRelations: {
						type: 'boolean',
						description:
							'If true, include relation results when the confirmed catalog gap requires boundaries or administrative areas.',
					},
					replaceExisting: {
						type: 'boolean',
						description:
							'If true, replace all editor features with imported set. Default false (append).',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'web_search',
			description:
				'Search the web, Wikipedia, and Wikidata in parallel. Returns titles, URLs, snippets, and provider coverage. Useful for current information and background research; partial results remain usable when one source is unavailable.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Search query string',
					},
					limit: {
						type: 'number',
						description: 'Maximum results (default 5, max 20)',
					},
					categories: {
						type: 'string',
						description: 'Search categories: "general", "science", "it", etc. (default: "general")',
					},
					language: {
						type: 'string',
						description: 'Language code (default: "en")',
					},
				},
				required: ['query'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'fetch_url',
			description:
				'Fetch a non-Wikipedia URL and extract its readable text content. Useful for reading articles, documentation, reports, or other web pages after web_search. Wikipedia URLs redirect to bounded wikipedia_extract article/section prose; do not try raw or API variants.',
			parameters: {
				type: 'object',
				properties: {
					url: {
						type: 'string',
						description: 'The URL to fetch',
					},
					maxLength: {
						type: 'number',
						description: 'Max characters of text to return (default 10000, max 50000)',
					},
				},
				required: ['url'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'wikipedia_lookup',
			description:
				'Search Wikipedia full text, look up an exact title, or find nearby articles by coordinates. For research use query; for geo-mapping context use lat/lon. Returns article summaries.',
			parameters: {
				type: 'object',
				properties: {
					query: {
						type: 'string',
						description: 'Full-text search query (e.g., "Roman ruins Carinthia")',
					},
					title: {
						type: 'string',
						description: 'Article title (e.g., "Mount Everest")',
					},
					lat: {
						type: 'number',
						description: 'Latitude for geographic search',
					},
					lon: {
						type: 'number',
						description: 'Longitude for geographic search',
					},
					radius: {
						type: 'number',
						description: 'Search radius in meters for geo lookup (default 1000)',
					},
					limit: {
						type: 'number',
						description: 'Max articles for geo search (default 5, max 10)',
					},
					language: {
						type: 'string',
						description: 'Wikipedia language code (default: "en")',
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'wikipedia_extract',
			description:
				'Read bounded prose or structured tables from one Wikipedia article without trying alternate raw/API URLs. Use article mode for prose, section mode with sectionIndex or sectionTitle for focused prose, outline mode to discover sections/tables, and table mode for rows. For prose, only textPagination.status=complete contains all requested text; status=more requires textPagination.nextOffset and its revisionId to keep offsets stable. For tables, only pagination.status=complete contains the full table; status=more requires pagination.nextOffset and final_page still omits earlier rows. Prefer this over fetch_url for every Wikipedia page.',
			parameters: {
				type: 'object',
				properties: {
					url: { type: 'string', description: 'Wikipedia article URL' },
					title: { type: 'string', description: 'Exact article title when URL is unavailable' },
					language: { type: 'string', description: 'Wikipedia language code (default: en)' },
					mode: {
						type: 'string',
						enum: ['outline', 'article', 'section', 'table'],
						description:
							'article reads bounded prose; section reads one section; outline discovers sections/tables; table returns bounded rows',
					},
					revisionId: {
						type: 'number',
						description:
							'Revision returned by the preceding prose page; pass it on every continuation',
					},
					sectionIndex: {
						type: 'string',
						description: 'Stable section index returned by outline mode',
					},
					sectionTitle: {
						type: 'string',
						description: 'Exact section title when sectionIndex is unavailable',
					},
					textOffset: {
						type: 'number',
						description: 'Zero-based prose character offset (default 0)',
					},
					textLimit: {
						type: 'number',
						description: 'Prose characters to return (default 12000, max 30000)',
					},
					tableIndex: { type: 'number', description: 'Zero-based table index for table mode' },
					rowOffset: { type: 'number', description: 'Zero-based data row offset' },
					rowLimit: { type: 'number', description: 'Rows to return (default 50, max 200)' },
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'place_dataset_features',
			description:
				'Place ALL rows of an ingested dataset (referenced by its handle) onto the map as features, using a column-mapping rule. The host applies the mapping to every parsed row (not just the sampled rows you saw) and writes through the editor. Provide exactly one geometry source per row: lat+lon, a wkt column, or a geometry (GeoJSON) column. Rows whose coordinates are missing can be geocoded from a placeNameColumn. Coordinates are range-validated (lat -90..90, lon -180..180); out-of-range rows are skipped. Returns counts only.',
			parameters: {
				type: 'object',
				properties: {
					handleId: {
						type: 'string',
						description: 'The ingest handle id of the dataset to place (from the file summary).',
					},
					mapping: {
						type: 'object',
						description:
							'Which columns supply geometry and properties. Pick ONE geometry source: (lat AND lon) | wkt | geometry. name/description map to feature properties. placeNameColumn enables geocoding for rows lacking coordinates.',
						properties: {
							lat: { type: 'string', description: 'Column holding the latitude value.' },
							lon: { type: 'string', description: 'Column holding the longitude value.' },
							wkt: { type: 'string', description: 'Column holding a WKT geometry string.' },
							geometry: {
								type: 'string',
								description: 'Column holding a GeoJSON geometry (object or JSON string).',
							},
							name: { type: 'string', description: 'Column to map to the feature name property.' },
							description: {
								type: 'string',
								description: 'Column to map to the feature description property.',
							},
							placeNameColumn: {
								type: 'string',
								description:
									'Column with a place name to geocode when a row has no coordinates (single-row fallback uses search_location; for many rows prefer batch_geocode).',
							},
						},
					},
				},
				required: ['handleId', 'mapping'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'batch_geocode',
			description:
				'Geocode a place-name column of an ingested dataset in bulk, then place the located rows on the map. Bounded (max 50 rows per call), throttled to ~1 request/second to respect the geocoder usage policy, and de-duped (identical names are looked up once). Uses skip-and-report: rows that cannot be geocoded are reported, not placed. For a single pasted location, use search_location instead.',
			parameters: {
				type: 'object',
				properties: {
					handleId: {
						type: 'string',
						description: 'The ingest handle id of the dataset to geocode + place.',
					},
					placeNameColumn: {
						type: 'string',
						description: 'Column holding the place name to geocode for each row.',
					},
					mapping: {
						type: 'object',
						description: 'Optional name/description column mapping for the placed features.',
						properties: {
							name: { type: 'string', description: 'Column to map to the feature name property.' },
							description: {
								type: 'string',
								description: 'Column to map to the feature description property.',
							},
						},
					},
				},
				required: ['handleId', 'placeNameColumn'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'find_features',
			description:
				'READ-ONLY predicate preview. Returns which features in the entire bound dataset match — count, ids, and a small label sample — without changing map selection or geometry. Use it to inspect a rule before a batch edit, style, or dedup.',
			parameters: {
				type: 'object',
				properties: {
					predicate: {
						type: 'object',
						description:
							'A flat AND-list of clauses evaluated over each feature’s properties. Empty/omitted matches every feature. The special field "$selected" scopes to the user’s CURRENT map selection: { field: "$selected", op: "eq", value: true } targets exactly the selected features (value: false targets the unselected rest).',
						properties: {
							all: {
								type: 'array',
								description:
									'Every clause must match (logical AND). Omit or use [] to match all features.',
								items: {
									type: 'object',
									properties: {
										field: {
											type: 'string',
											description: PREDICATE_FIELD_DESCRIPTION,
										},
										op: {
											type: 'string',
											description:
												'Comparison operator. exists/missing take no value; in takes an array value; lt/lte/gt/gte take a number.',
											enum: [
												'eq',
												'neq',
												'exists',
												'missing',
												'contains',
												'icontains',
												'in',
												'lt',
												'lte',
												'gt',
												'gte',
											],
										},
										value: {
											description:
												'The value to compare against (omit for exists/missing; array for in; number for lt/lte/gt/gte).',
										},
									},
									required: ['field', 'op'],
								},
							},
						},
						required: ['all'],
					},
				},
				required: ['predicate'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'select_features',
			description:
				'Select every feature in the entire bound dataset that matches a host-evaluated predicate. This replaces the current visible map selection so subsequent $selected operations act on exactly these features. It never edits or deletes geometry.',
			parameters: {
				type: 'object',
				properties: {
					predicate: {
						type: 'object',
						description:
							'A flat AND-list of clauses. Empty all:[] selects every feature. Use find_features first if the predicate needs a read-only preview.',
						properties: {
							all: {
								type: 'array',
								items: {
									type: 'object',
									properties: {
										field: { type: 'string', description: PREDICATE_FIELD_DESCRIPTION },
										op: {
											type: 'string',
											enum: [
												'eq',
												'neq',
												'exists',
												'missing',
												'contains',
												'icontains',
												'in',
												'lt',
												'lte',
												'gt',
												'gte',
											],
										},
										value: {},
									},
									required: ['field', 'op'],
								},
							},
						},
						required: ['all'],
					},
				},
				required: ['predicate'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'validate_geometry',
			description:
				'READ-ONLY geometry validator (TOOLS-04). Scans the ENTIRE bound dataset (or an optional predicate-scoped subset) and reports topology problems: self-intersections, near-zero-area slivers, and invalid rings. Returns a report only — it does NOT fix or change anything on the map.',
			parameters: {
				type: 'object',
				properties: {
					predicate: {
						type: 'object',
						description:
							'Optional flat AND-list to limit the check to a subset. Omit to validate the whole dataset.',
						properties: {
							all: {
								type: 'array',
								description: 'Every clause must match (logical AND).',
								items: {
									type: 'object',
									properties: {
										field: {
											type: 'string',
											description: PREDICATE_FIELD_DESCRIPTION,
										},
										op: {
											type: 'string',
											description: 'Comparison operator.',
											enum: [
												'eq',
												'neq',
												'exists',
												'missing',
												'contains',
												'icontains',
												'in',
												'lt',
												'lte',
												'gt',
												'gte',
											],
										},
										value: { description: 'The value to compare against (operator-dependent).' },
									},
									required: ['field', 'op'],
								},
							},
						},
						required: ['all'],
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'batch_edit_features',
			description:
				'Edit feature properties in BULK across the bound dataset (TOOLS-02). TWO modes. ' +
				'DECLARATIVE mode (mode:"declarative") is the default and is UNBOUNDED — you supply ONLY a ' +
				'predicate + a list of ops and the HOST applies them to EVERY matching feature in the full ' +
				'dataset (including features you never saw); you NEVER pass a feature/id list. Use this for ' +
				'rule-shaped edits ("set reviewed=true on all ports", "fill missing labels"). ' +
				'INTELLIGENCE mode (mode:"intelligence") is for per-feature values only YOU can compute ' +
				'(e.g. translating names or tagging multiple fields per feature): supply EITHER single-field ' +
				'`field` + `valuesById` ({ featureId: value }) OR multi-field `propertiesById` ' +
				'({ featureId: { name, category, description, ... } }) to merge multiple properties per feature in ONE call. ' +
				'It is CAPPED at 100 features per call — extra ids are reported and you rerun with the rest; ' +
				'unknown ids are skipped and counted. Every edit passes through the diff/preview safety gate.',
			parameters: {
				type: 'object',
				properties: {
					mode: {
						type: 'string',
						enum: ['declarative', 'intelligence'],
						description:
							'declarative = predicate + ops over ALL matching features (unbounded); intelligence = explicit per-feature map via { field, valuesById } or multi-field { propertiesById } (capped at 100 features).',
					},
					predicate: {
						type: 'object',
						description:
							'DECLARATIVE only. Flat AND-list selecting which features to edit. Empty/omitted matches every feature.',
						properties: {
							all: {
								type: 'array',
								description: 'Every clause must match (logical AND).',
								items: {
									type: 'object',
									properties: {
										field: { type: 'string', description: PREDICATE_FIELD_DESCRIPTION },
										op: {
											type: 'string',
											description: 'Comparison operator.',
											enum: [
												'eq',
												'neq',
												'exists',
												'missing',
												'contains',
												'icontains',
												'in',
												'lt',
												'lte',
												'gt',
												'gte',
											],
										},
										value: { description: 'The value to compare against (operator-dependent).' },
									},
									required: ['field', 'op'],
								},
							},
						},
						required: ['all'],
					},
					ops: {
						type: 'array',
						description:
							'DECLARATIVE only. The edit operations applied to every matching feature, in order.',
						items: {
							type: 'object',
							properties: {
								kind: {
									type: 'string',
									enum: ['set', 'copy', 'template', 'fillIfMissing'],
									description:
										'set: write `value` to `field`. copy: copy property `source` into `field`. template: write `template` with {propKey} interpolated from properties (missing key → empty). fillIfMissing: write `value` to `field` only when the existing value is absent/null/blank.',
								},
								field: { type: 'string', description: 'The target property key to write.' },
								value: { description: 'For set / fillIfMissing: the value to write.' },
								source: { type: 'string', description: 'For copy: the property key to read from.' },
								template: {
									type: 'string',
									description: 'For template: a string with {propKey} placeholders.',
								},
							},
							required: ['kind', 'field'],
						},
					},
					field: {
						type: 'string',
						description:
							'INTELLIGENCE only (single-field). The single property key each value in `valuesById` is written to. Omit when using `propertiesById`.',
					},
					valuesById: {
						type: 'object',
						description:
							'INTELLIGENCE only (single-field). A map of { featureId: value } paired with `field`. Capped at 100 features per call; unknown ids are skipped and counted; the remainder is reported so you can rerun.',
						additionalProperties: true,
					},
					propertiesById: {
						type: 'object',
						description:
							'INTELLIGENCE only (multi-field). A map of { featureId: { propertyKey: value, ... } } merging multiple properties (e.g. name, category, description) per feature in one call. Alternative to `field` + `valuesById`; capped at 100 features per call; unknown ids are skipped and counted; the remainder is reported so you can rerun.',
						additionalProperties: {
							type: 'object',
							additionalProperties: true,
						},
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'dedup_features',
			description:
				'Delete duplicate features, keeping the FIRST of each duplicate group (TOOLS-03 dedup). ' +
				'Compare by `geometry` (default), by an attribute tuple (`attributes` + `keys`), or `both`. ' +
				'An optional predicate pre-scopes which features are considered. Deletions go through the ' +
				'diff/preview safety gate as a delete intent (you will be asked to confirm at the destructive level).',
			parameters: {
				type: 'object',
				properties: {
					by: {
						type: 'string',
						enum: ['geometry', 'attributes', 'both'],
						description:
							'How two features count as duplicates. Default geometry (identical shape). attributes/both require `keys`.',
					},
					keys: {
						type: 'array',
						items: { type: 'string' },
						description:
							'For by=attributes/both: the property keys whose tuple must match for two features to be duplicates.',
					},
					predicate: {
						type: 'object',
						description:
							'Optional flat AND-list to pre-scope dedup to a subset. Omit to consider the whole dataset.',
						properties: {
							all: {
								type: 'array',
								description: 'Every clause must match (logical AND).',
								items: {
									type: 'object',
									properties: {
										field: { type: 'string', description: PREDICATE_FIELD_DESCRIPTION },
										op: {
											type: 'string',
											description: 'Comparison operator.',
											enum: [
												'eq',
												'neq',
												'exists',
												'missing',
												'contains',
												'icontains',
												'in',
												'lt',
												'lte',
												'gt',
												'gte',
											],
										},
										value: { description: 'The value to compare against (operator-dependent).' },
									},
									required: ['field', 'op'],
								},
							},
						},
						required: ['all'],
					},
				},
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'style_by_attribute',
			description:
				'Apply data-driven styling to the bound dataset in ONE call (STYLE-01/STYLE-02). You supply ' +
				'`buckets`: each is a predicate + a style bag, and the HOST applies the matching style to ' +
				'every matching feature across the full dataset — this is ONE rule pass, NOT a per-feature ' +
				'recolor loop. Features matching no bucket are LEFT UNTOUCHED unless you supply a `fallback`. ' +
				'Style keys MUST be canonical: color, fillColor, strokeColor, fillOpacity, strokeOpacity, ' +
				'strokeWidth, lineDash (`solid`, `dashed`, or `dotted` only), radius, label, displayIcon. `label` is literal display text only: never pass ' +
				'`{name}` or another template, and omit labels on dense bulk results. For Point icons, displayIcon must be a bundled ' +
				`Lucide id such as \`lucide:tree-pine\` or \`lucide:anchor\` (never a URL). Allowed bundled displayIcon ids: ${BUNDLED_DISPLAY_ICON_IDS.join(', ')}. ` +
				'On Points, `color` is the backing-disc fill (`fillColor` is accepted as an alias), `strokeColor` is the outer ring, and the glyph color is chosen automatically for contrast. ' +
				'For semantic POI maps, use displayIcon on every Point category rather than leaving plain dots. ' +
				'Aliases fill/stroke/width/opacity are accepted. An unknown key ' +
				'is rejected so you can correct it. Styles persist as plain properties and survive save/reload. ' +
				'Changes pass through the diff/preview safety gate.',
			parameters: {
				type: 'object',
				properties: {
					buckets: {
						type: 'array',
						description: 'Each bucket styles every feature its predicate matches.',
						items: {
							type: 'object',
							properties: {
								predicate: {
									type: 'object',
									description: 'Flat AND-list selecting this bucket’s features.',
									properties: {
										all: {
											type: 'array',
											items: {
												type: 'object',
												properties: {
													field: {
														type: 'string',
														description: PREDICATE_FIELD_DESCRIPTION,
													},
													op: {
														type: 'string',
														description: 'Comparison operator.',
														enum: [
															'eq',
															'neq',
															'exists',
															'missing',
															'contains',
															'icontains',
															'in',
															'lt',
															'lte',
															'gt',
															'gte',
														],
													},
													value: { description: 'The value to compare against.' },
												},
												required: ['field', 'op'],
											},
										},
									},
									required: ['all'],
								},
								style: {
									type: 'object',
									description:
										'Canonical style keys: color, fillColor, strokeColor, fillOpacity, strokeOpacity, strokeWidth, lineDash (`solid`, `dashed`, or `dotted` only), arrowStart, arrowEnd, radius, label, displayIcon (`lucide:<name>` from the enumerated allowlist for Point features). For Points, color is the backing-disc fill and fillColor is accepted as its alias; glyph contrast is automatic. `label` is literal text, not a `{name}` template; omit it for dense results.',
									properties: STYLE_BAG_PROPERTIES,
									additionalProperties: true,
								},
							},
							required: ['predicate', 'style'],
						},
					},
					fallback: {
						type: 'object',
						description:
							'OPTIONAL. Applied ONLY to features no bucket matched. Omit to leave unmatched features untouched.',
						properties: {
							style: {
								type: 'object',
								description:
									'Canonical style keys (same set as a bucket style, including lineDash as `solid`, `dashed`, or `dotted`, and displayIcon as a bundled `lucide:<name>` id). Labels are literal text only and should be omitted for dense results.',
								properties: STYLE_BAG_PROPERTIES,
								additionalProperties: true,
							},
						},
						required: ['style'],
					},
				},
				required: ['buckets'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'optimize_geometry',
			description:
				'Shrink the ENTIRE bound dataset toward a serialized byte budget so it can be published. Runs off-thread: stitches near-touching line endpoints, losslessly merges identical-property features, then simplifies geometry just enough to fit the budget WITHOUT introducing new topology problems. Reports before/after bytes, vertices, feature counts, microgap joins, and whether the budget was reached. The host reads the full dataset itself — you supply NO features or ids, ONLY an optional target byte budget. Does NOT publish: the user reviews the before/after diff and publishes via the normal flow.',
			parameters: {
				type: 'object',
				properties: {
					targetBytes: {
						type: 'number',
						description:
							'OPTIONAL target serialized byte budget. Defaults to the 1MB publish limit when omitted. Non-finite, negative, zero, or absurdly large values are ignored and default to the publish limit.',
					},
				},
				required: [],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'measure',
			description:
				'READ-ONLY measurement primitive. One operation per call: length (km, lines), area (km², polygons), perimeter (km, polygons), distance (km between two points or two feature centroids), bearing (degrees), centroid, bbox, nearest_point (nearest vertex among targets from a reference point). Targets: raw geometry > featureIds > selected:true > every editor feature. Prefer this over computing measurements yourself or spinning up run_code for a single number.',
			parameters: {
				type: 'object',
				properties: {
					operation: {
						type: 'string',
						description: 'Which measurement to compute.',
						enum: [
							'length',
							'area',
							'perimeter',
							'distance',
							'bearing',
							'centroid',
							'bbox',
							'nearest_point',
						],
					},
					featureIds: {
						type: 'array',
						description: 'Target specific editor features by id.',
						items: { type: 'string' },
					},
					selected: {
						type: 'boolean',
						description: 'Target the user’s CURRENT map selection.',
					},
					geometry: {
						type: 'object',
						description:
							'Raw GeoJSON to measure instead of editor features (Feature, FeatureCollection, or Geometry). Works without the editor.',
					},
					from: {
						type: 'array',
						description:
							'[lon, lat] reference point. Required for nearest_point; with `to`, gives distance/bearing between two points with no features needed.',
						items: { type: 'number' },
					},
					to: {
						type: 'array',
						description: '[lon, lat] second point for distance/bearing.',
						items: { type: 'number' },
					},
				},
				required: ['operation'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'describe_location',
			description:
				'READ-ONLY textual grounding from bundled Natural Earth reference data. For a point: on-land/on-water, containing country, nearest city (distance + direction), distance and direction to the nearest coast. For a bbox: the countries in view plus a description of its center. Use it to anchor coordinates in NAMES before or after drawing — especially to sanity-check where something actually landed.',
			parameters: {
				type: 'object',
				properties: {
					point: {
						type: 'array',
						description: '[lon, lat] position to describe.',
						items: { type: 'number' },
					},
					bbox: {
						type: 'array',
						description: '[west, south, east, north] viewport to describe instead of a point.',
						items: { type: 'number' },
					},
				},
				required: [],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'add_feature_callout',
			description:
				'Attach an always-visible contextual map callout to one existing feature. A map callout belongs to its geometry and is not a Point feature, label, icon, popup, or feature with type="callout". Repeating identical authored content for the same feature is a safe no-op reported as alreadyPresent. Plain text may include nostr:naddr geo references; media uses structured NIP-92-compatible fields. Prefer add_feature_callouts when adding several.',
			parameters: {
				type: 'object',
				properties: {
					featureId: { type: 'string', description: 'Existing editor feature id.' },
					text: { type: 'string', description: 'Plain callout text.' },
					title: { type: 'string', description: 'Optional short title.' },
					media: CALLOUT_MEDIA_SCHEMA,
					placementSide: {
						type: 'string',
						enum: ['auto', 'top', 'right', 'bottom', 'left'],
					},
					offset: {
						type: 'array',
						description: 'Optional authored [x,y] offset in CSS pixels.',
						items: { type: 'number' },
						minItems: 2,
						maxItems: 2,
					},
					leader: { type: 'string', enum: ['line', 'none'] },
				},
				required: ['featureId', 'text'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'add_feature_callouts',
			description:
				'Atomically attach several always-visible map callouts to their existing owning geometries. Each callout is authored content stored on its feature; this does not create Point features. Identical content already on the same feature is skipped and reported as alreadyPresent, making retries safe. Use one batch instead of many add_feature_callout calls.',
			parameters: {
				type: 'object',
				properties: {
					callouts: {
						type: 'array',
						description: 'Callouts to append in authored order.',
						items: {
							type: 'object',
							properties: {
								featureId: { type: 'string', description: 'Existing owning feature id.' },
								text: { type: 'string', description: 'Plain callout text.' },
								title: { type: 'string', description: 'Optional short title.' },
								media: CALLOUT_MEDIA_SCHEMA,
								placementSide: {
									type: 'string',
									enum: ['auto', 'top', 'right', 'bottom', 'left'],
								},
								offset: {
									type: 'array',
									items: { type: 'number' },
									minItems: 2,
									maxItems: 2,
								},
								leader: { type: 'string', enum: ['line', 'none'] },
							},
							required: ['featureId', 'text'],
						},
					},
				},
				required: ['callouts'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'update_feature_callout',
			description:
				'Update one existing map callout by feature id and callout id. Only supplied fields change.',
			parameters: {
				type: 'object',
				properties: {
					featureId: { type: 'string' },
					calloutId: { type: 'string' },
					text: { type: 'string' },
					title: { type: 'string', description: 'Use an empty string to remove the title.' },
					media: {
						...CALLOUT_MEDIA_SCHEMA,
						description:
							'Replacement image/video attachments rendered within the existing callout size; an empty array removes all media.',
					},
					placementSide: {
						type: 'string',
						enum: ['auto', 'top', 'right', 'bottom', 'left'],
					},
					offset: {
						type: 'array',
						items: { type: 'number' },
						minItems: 2,
						maxItems: 2,
					},
					leader: { type: 'string', enum: ['line', 'none'] },
				},
				required: ['featureId', 'calloutId'],
			},
		},
	},
	{
		type: 'function',
		function: {
			name: 'remove_feature_callout',
			description: 'Remove one authored map callout without deleting its geometry.',
			parameters: {
				type: 'object',
				properties: {
					featureId: { type: 'string' },
					calloutId: { type: 'string' },
				},
				required: ['featureId', 'calloutId'],
			},
		},
	},
]
