# Cartographic Markup & Symbology Specification

**Status:** Phase 1 + Phase 2 implemented.
**Scope:** GeoJSON Map features (`kind 37515`), `MapPresentationV1` layer overrides (`kind 37518` / `kind 37520`), interactive Editor & WebMCP authoring, and ephemeral Stage/Video markup animations.

---

## 1. Design Invariants & Nostr Compatibility

1. **Zero new Nostr event kinds.** All persisted cartographic markups live inside existing `kind 37515` Map events (`SPEC.md` §1) as pure RFC 7946 GeoJSON features.
2. **Baked geometry is authoritative.** Every parametric markup (curved arrow, geodesic circle, range rings, dimension bracket, spotlight cutout) serializes its full rendered RFC 7946 geometry (`LineString`, `MultiLineString`, or `Polygon` with valid ring winding) plus flat MapLibre-compatible style keys. Any third-party GeoJSON or Nostr client that ignores Earthly extensions still renders the map cleanly.
3. **Optional parametric recipe (`properties['earthly:markup']`).** Earthly attaches a compact, namespaced JSON object under `properties['earthly:markup']` so the Earthly editor can offer high-level parametric handle editing (e.g. dragging the single Bézier bend handle of a curved arrow instead of 36 sampled vertices) and Story/Video tooling can animate or re-project the intent without reverse-engineering vertices.
4. **Safe presentation styling.** `MapPresentationV1` (`src/lib/map-presentation/`) permits bounded, allowlisted symbology overrides (`fillPattern`, `labelPlacement`, `labelSpacingPx`, `lineSymbol`, `markerShape`, `iconRotation`) and namespaced icon ids (`lucide:<name>`, `emoji:<shortcode>`, `blossom:<64-hex-sha256>`). Untrusted CSS `url(...)`, remote `http(s)://` / `data:` / `javascript:` icon references, malformed shortcodes/hashes, and unbounded numeric inputs are strictly rejected by `codec.ts`.

---

## 2. Phase 1 Style Properties (`styleProperties.ts` & `MapPresentationV1`)

All Phase 1 properties are optional and 100% backward compatible with existing features and `DEFAULT_*_STYLE` presets.

### 2.1 Polygon Fill Patterns (`fillPattern`)

| Key | Type | Default | Semantics |
| --- | --- | --- | --- |
| `fillPattern` | `'solid' \| 'hatch' \| 'crosshatch' \| 'dots'` | `'solid'` | Procedural tileable MapLibre fill pattern tinted to the feature's `fillColor` & `fillOpacity`: `hatch` (45° diagonal lines), `crosshatch` (45° + 135° grid), `dots` (polka stipple). |

Dynamic MapLibre image IDs follow `earthly:pattern:<kind>:<hexColor>:<alphaBucket>`, generated on demand via `styleimagemissing` with zero external asset requests.

### 2.2 Along-Line Repeated Symbols (`lineSymbol`)

Enables meteorological fronts (cold, warm, occluded), rail/trench ticks, barbed-wire barriers, and directional chevrons along any `LineString` or `MultiLineString`.

```ts
export type BuiltinLineStampId = 'triangle' | 'semicircle' | 'chevron' | 'tick' | 'cross'

export interface LineSymbolStyle {
	/** Built-in geometric SDF stamp or bundled `lucide:<name>` icon id. */
	icon: BuiltinLineStampId | string
	/** Repeat spacing along the line in CSS pixels. */
	spacingPx?: number
	/** Placement relative to line travel direction. */
	side?: 'center' | 'left' | 'right'
	/** Optional alternating second stamp (e.g. occluded front: triangle + semicircle). */
	alternateIcon?: BuiltinLineStampId | string
	/** Relative symbol size/scale factor. */
	size?: number
}
```

**Built-in SDF Stamps:**
- `triangle` (`earthly:stamp:triangle`) — cold front teeth / directional spikes
- `semicircle` (`earthly:stamp:semicircle`) — warm front bumps
- `chevron` (`earthly:stamp:chevron`) — flow / corridor / movement chevrons
- `tick` (`earthly:stamp:tick`) — railroad / trench / retaining-wall ties
- `cross` (`earthly:stamp:cross`) — barbed wire / barrier / fence lines

**Common Cartographic Presets:**
- **Cold front:** `{ strokeColor: '#2563eb', lineSymbol: { icon: 'triangle', side: 'right', spacingPx: 28 } }`
- **Warm front:** `{ strokeColor: '#dc2626', lineSymbol: { icon: 'semicircle', side: 'right', spacingPx: 28 } }`
- **Occluded front:** `{ strokeColor: '#7c3aed', lineSymbol: { icon: 'triangle', alternateIcon: 'semicircle', side: 'right', spacingPx: 28 } }`
- **Trench / rail:** `{ strokeColor: '#334155', lineSymbol: { icon: 'tick', side: 'center', spacingPx: 18 } }`

### 2.3 Curved Along-Line Labels (`labelPlacement`, `labelSpacingPx`)

| Key | Type | Default | Semantics |
| --- | --- | --- | --- |
| `labelPlacement` | `'centroid' \| 'line'` | `'centroid'` | `'line'` renders `label` along the `LineString` with MapLibre `symbol-placement: 'line'` and `text-keep-upright: true` (ideal for isobars like `1012 hPa`, contours, and rivers). |
| `labelSpacingPx` | `number` (`> 0`, `≤ 4096`) | `220` | Repeat spacing in pixels between inline labels when `labelPlacement === 'line'`. |

### 2.4 Point Marker Shapes & Icon Rotation (`markerShape`, `iconRotation`)

| Key | Type | Default | Semantics |
| --- | --- | --- | --- |
| `markerShape` | `'circle' \| 'square' \| 'rect' \| 'none'` | `'circle'` | Controls the backing geometry behind a point or `displayIcon`. `'none'` hides the backing disc so a bare glyph/emblem floats directly over the map; `'square'` / `'rect'` render shaped SDF backings (useful for NATO/tactical unit frames and badges). |
| `iconRotation` | `number` (`[-360, 360]`) | `0` | Clockwise rotation in degrees applied to `displayIcon` / shaped markers (e.g. aircraft heading, wind barbs, vessel course). |

---

## 3. Phase 1 Parametric Markup Recipes (`properties['earthly:markup']`)

All builders live in `src/features/geo-editor/utils/markupGeometry.ts` (pure TypeScript + `@turf/turf`, zero DOM/MapLibre dependencies) and are shared identically by interactive Editor draw/edit modes, AI WebMCP tools, and Stage/Video animation.

### 3.1 `curved-arrow` (`Feature<LineString>`)

```json
{
  "type": "Feature",
  "id": "thrust-1",
  "geometry": { "type": "LineString", "coordinates": [[16.37, 48.21], "...37 points...", [16.41, 48.22]] },
  "properties": {
    "strokeColor": "#dc2626",
    "strokeWidth": 3,
    "strokeOpacity": 1,
    "lineDash": "solid",
    "arrowStart": false,
    "arrowEnd": true,
    "earthly:markup": {
      "kind": "curved-arrow",
      "start": [16.37, 48.21],
      "end": [16.41, 48.22],
      "control": [16.387, 48.222]
    }
  }
}
```

- Sampled as a quadratic Bézier curve (default `36` segments / 37 vertices; antimeridian-safe with optional spherical `geodesic: true` mode).
- Default control point is placed perpendicular to the geodesic midpoint at `bendRatio = 0.22` of the chord length.
- In `EditMode`, Earthly exposes `start`, `end`, and the single `control` bend handle instead of 37 raw polyline vertices.

### 3.2 `geodesic-circle` (`Feature<Polygon>`)

```json
{
  "type": "Feature",
  "geometry": { "type": "Polygon", "coordinates": [[[...65 CCW coords...]]] },
  "properties": {
    "radiusMeters": 1000,
    "earthly:markup": {
      "kind": "geodesic-circle",
      "center": [10.7522, 59.9139],
      "radiusMeters": 1000
    }
  }
}
```

- Built via true geodesic `@turf/turf` `circle` (default `64` steps) with an enforced RFC 7946 counter-clockwise exterior ring.
- Accurate at all latitudes (no Mercator vertical distortion at high latitudes).
- `label` is auto-populated only when explicitly requested (`autoLabel: true`).

### 3.3 `range-rings` (`Feature<MultiLineString>`)

```json
{
  "type": "Feature",
  "geometry": { "type": "MultiLineString", "coordinates": [[...], [...], [...]] },
  "properties": {
    "strokeColor": "#0284c7",
    "strokeWidth": 2,
    "strokeOpacity": 0.9,
    "lineDash": "dashed",
    "earthly:markup": {
      "kind": "range-rings",
      "center": [16.3738, 48.2082],
      "radiiMeters": [500, 1000, 2000],
      "unit": "auto"
    }
  }
}
```

- Concentric geodesic rings sorted ascending and deduplicated.
- Companion helper `buildRangeRingLabels(opts)` generates optional ring-edge `Feature<Point>` annotations (default compass bearing `0°` / due North), and `formatRangeRingsSummary` formats compact summaries (`500 m · 1 km · 2 km`).

### 3.4 `dimension` (`Feature<LineString>`)

```json
{
  "type": "Feature",
  "geometry": { "type": "LineString", "coordinates": [[16.37, 48.2], [16.372, 48.2]] },
  "properties": {
    "strokeColor": "#1d4ed8",
    "strokeWidth": 2,
    "arrowStart": true,
    "arrowEnd": true,
    "distanceMeters": 148.3,
    "label": "148 m",
    "earthly:markup": {
      "kind": "dimension",
      "start": [16.37, 48.2],
      "end": [16.372, 48.2],
      "offsetMeters": 0
    }
  }
}
```

- When `offsetMeters === 0`, emits `[start, end]` with outward arrows at both ends.
- When `offsetMeters !== 0`, shifts the dimension bar perpendicularly by `offsetMeters` and emits a 4-vertex bracket `[start, offsetStart, offsetEnd, end]` with crisp witness ticks anchored directly to the measured endpoints.

### 3.5 `spotlight` (`Feature<Polygon>`)

```json
{
  "type": "Feature",
  "geometry": {
    "type": "Polygon",
    "coordinates": [
      [[-179.9, -85], [179.9, -85], [179.9, 85], [-179.9, 85], [-179.9, -85]],
      [[...clockwise cutout hole...]]
    ]
  },
  "properties": {
    "fillColor": "#0f172a",
    "fillOpacity": 0.42,
    "strokeColor": "#f59e0b",
    "strokeWidth": 2,
    "earthly:markup": {
      "kind": "spotlight",
      "center": [2.2945, 48.8584],
      "radiusMeters": 300,
      "dimOpacity": 0.42
    }
  }
}
```

- Uses a valid RFC 7946 counter-clockwise world outer ring (`[-179.9, -85]` .. `[179.9, 85]`) paired with an enforced clockwise interior cutout hole (either a geodesic circle or an arbitrary polygon `holeRing`).

---

## 4. Phase 2 Custom Symbols & Nostr Style Packs

Phase 1 relies exclusively on bundled Lucide icons (`lucide:<name>`) and procedurally generated geometric stamps/patterns so maps work 100% offline with zero external network fetches. Phase 2 extends the same namespaced identifiers onto standard, decentralized Nostr primitives with **zero new Nostr event kinds** and full backward compatibility with Phase 1 clients:

### 4.1 NIP-30 Custom Emoji Tags for Map-Local Symbols (`kind 37515`)
- A `kind 37515` Map event carries standard NIP-30 `["emoji", "<shortcode>", "<https-url>"]` tags (`src/lib/geo/symbolPacks.ts`).
- Dataset-level metadata mirrors custom symbol entries (including optional Blossom `sha256`, `sdf`, `alt`, and `source`) under `FeatureCollection.properties['earthly:symbols']` (`EARTHLY_SYMBOLS_PROPERTY`).
- `GeoDatasetFactory.create` / `GeoDatasetFactory.update` automatically extract `parseDatasetCustomSymbols(geojson.properties)` (merged with optional explicit `customSymbols`) and emit deduplicated NIP-30 `["emoji", shortcode, url]` tags; `getDatasetEmojiSymbols(event)` in `src/lib/nostr/geo-event/helpers.ts` reads them back cleanly.
- Features reference these symbols using `emoji:<shortcode>` (validated by `/^[a-z0-9][a-z0-9_-]{0,47}$/`) in `displayIcon`, `lineSymbol.icon`, or `lineSymbol.alternateIcon` (e.g. `displayIcon: "emoji:trench_bunker"`).
- Clients resolve `emoji:<shortcode>` strictly against the signed event's `emoji` tags and registered map metadata (never raw `http(s)://` URLs inside feature style properties). Unknown or unreachable symbols gracefully fall back to `earthly:icon-fallback`.

### 4.2 Blossom Content-Addressed Icons & NIP-30 Emoji Set Packs (`kind 30030`)
- Content-addressed custom icons hosted on Blossom (`BUD-01` / `BUD-02`) can be referenced directly via `blossom:<64-hex-sha256>` (validated by `/^[0-9a-f]{64}$/`) or uploaded and registered as map-local `emoji:<shortcode>` entries.
- Reusable shareable symbol packs use standard NIP-30 `kind 30030` Emoji Set events (`["d", "<id>"]`, `["title", "<name>"]`, `["emoji", "<shortcode>", "<https-url>"]`), parsed into `SymbolPack` objects by `parseNip30EmojiSetEvent`.
- Earthly also ships three offline-safe built-in domain packs in `BUILTIN_SYMBOL_PACKS` (`meteorology`, `military-history`, `editorial-story`) providing one-click cartographic style presets for fronts, isobars, storm cells, unit frames, trenches, barriers, and narrative corridors.
- Strict sanitization rules apply before rasterizing any remote or user-uploaded SVG into MapLibre `ImageData` (`sanitizeSvgForRasterization`): enforce a 64 KB (`65536` byte) cap and `<svg>` root, strip `<script>`, `<foreignObject>`, `<iframe>`, `<object>`, `<embed>`, `<image>`, unsafe `<style>` (`@import`/`url(`), all `on*` event handlers, `javascript:` / external `http(s)://` in `href`/`xlink:href`/`src`, and CSS `url(...)` inside attributes.

### 4.3 Future Extension: Atlas-Pinned Style & Symbol Packs (`kind 37518`)
- An **Atlas** (`kind 37518`) already curates a community's maps and defines an emblem, accent color, and schema (`SPEC.md` §3).
- Building on Phase 2's NIP-30 `kind 30030` packs and `MapPresentationV1`, an Atlas can pin `kind 30030` Emoji Set addresses so any Map opened inside that Atlas lens (`/in/:atlas`) automatically inherits the community's curated custom symbols and presets.
