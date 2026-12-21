/**
 * Authoring API — public surface (INFRA-02 / D-10).
 *
 * The single, pure, AI-agnostic, framework-agnostic geometry-mutation seam.
 * Phases 3–7 route every editor geometry write through this barrel.
 *
 * Boundary (D-07): nothing under `api/` imports from chat, the tool registry,
 * or Nostr — `boundary.test.ts` enforces it so the facade stays shippable as a
 * standalone editor library and confinable as the Phase 4 sandbox boundary.
 */

export type { MutationIntent, MutationResult, MutationCounts } from './results'
export type { Interceptor, InterceptorContext } from './interceptor'
export { runInterceptors } from './interceptor'
export type {
	Authoring,
	AuthoringMetadataAccess,
	CommitDatasetInput,
	CommitDatasetResult,
	DatasetMetadataInput,
	DatasetMetadataResult,
} from './authoring'
export { createAuthoring } from './authoring'
export type {
	CoordinatePrecision,
	DatasetValidationOptions,
	DatasetValidationSummary,
} from './datasetValidation'
export {
	COORDINATE_PRECISION_VALUES,
	DatasetValidationError,
	validateDataset,
} from './datasetValidation'
export type {
	MakeBufferOptions,
	MakeCircleOptions,
	MakeCurvedArrowOptions,
	MakeDimensionOptions,
	MakeRangeRingsOptions,
	MakeSpotlightCircleOptions,
	MakeSpotlightHoleOptions,
	MakeSpotlightOptions,
	MarkupDistanceUnit,
	PrimitiveUnits,
} from './primitives'
export {
	DEFAULT_UNITS,
	InvalidPrimitiveArgError,
	MAX_DISTANCE_METERS,
	MAX_RANGE_RINGS,
	extractSpotlightHoleRing,
	makeBuffer,
	makeCircle,
	makeCurvedArrow,
	makeDimension,
	makeRangeRings,
	makeSpotlight,
} from './primitives'
export type {
	GeometryOperationKind,
	GeometryOperationRequest,
	GeometryOperationResult,
} from './geometryOperations'
export type { LineBandOptions } from './lineBand'
export {
	GeometryOperationError,
	performGeometryOperation,
} from './geometryOperations'
export type {
	PolygonBooleanOperation,
	PolygonBooleanResult,
	PolygonGeometry,
} from './polygonBoolean'
export {
	performPolygonBoolean,
	PolygonBooleanError,
	POLYGON_BOOLEAN_MAX_BYTES,
	POLYGON_BOOLEAN_MAX_MASKS,
	POLYGON_BOOLEAN_MAX_VERTICES,
} from './polygonBoolean'
export type {
	BuiltinLineStampId,
	FeatureStyleOptions,
	FillPattern,
	LabelPlacement,
	LineSymbolSide,
	LineSymbolStyle,
	MarkerShape,
	NormalizedStyleValue,
} from './styleOptions'
export {
	CANONICAL_STYLE_KEYS,
	InvalidStyleOptionError,
	isStyleOptionKey,
	isValidDisplayIcon,
	isValidLineSymbolIcon,
	normalizeStyleOptions,
} from './styleOptions'
