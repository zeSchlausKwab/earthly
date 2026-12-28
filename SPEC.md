# Earthly Nostr Event Specification (v2)

**Status:** v2 (authoritative protocol & wire specification). This document is the single source of truth for Earthly's Nostr event kinds, tags, embedded presentation contracts, canonical web routes, and shortlinks. Legacy v1 kind-37518 "context" events are silently skipped (see §8).

**Goal** — Define a minimal, interoperable way to publish, catalogue and consume GeoJSON **Maps** over Nostr relays, together with the role-specific entities (**Atlas**, **Story**, **Live Beacon**, **Temporal Sighting**, **Maplet Source**, **Shortlink Registry**, **Time Map**) that curate, narrate, time-bound, serialize, and address them.

**Kind block (v2, canonical assignments):**

| Kind | Entity | Replaceable | Model / Notes |
|------|--------|-------------|---------------|
| 37515 | **Map** (GeoJSON Data Event) | parameterized | Pure RFC 7946 FeatureCollection (deliberately no `modelVersion` for universal Nostr GeoJSON interop) |
| 37516 | GeoJSON Collection | parameterized | removed from active model (see §1.6) |
| 37517 | **Geo Comment** | parameterized | NIP-22 threaded comments across 37515/37518/37520/37521/37522/37528 (+ optional `step` anchor for 37528) |
| 37518 | **Atlas** (formerly Group / Topic) | parameterized | `modelVersion: "earthly/2"`; curated `a` lane + governed `c` lane + optional `MapPresentationV1` |
| 37519 | **Edit Proposal** | parameterized | Multi-entity: Maps (37515), Stories (37520), and Time Maps (37528) |
| 37520 | **Story** (Article) | parameterized | `modelVersion: "earthly/2"`; Markdown + `MapPresentationV1` + ```` ```earthly-view ```` blocks |
| 37521 | **Live Beacon** | parameterized | `modelVersion: "earthly/2"`; replaceable presence + NIP-40 expiration |
| 37522 | **Temporal Sighting** | parameterized | `modelVersion: "earthly/2"`; NIP-52 `start`/`end` + NIP-40 expiry |
| 37523–37525 | Private / Field Session records | reserved | MLS Circles & Nearby sessions |
| 37526 | **Maplet Source Announcement** | parameterized | `version: 1`; experimental external geometry recommendations (§19) |
| 37527 | **Shortlink Registry** | parameterized | Operator-signed public vanity shortlinks (`/s/<slug>`, §20) |
| 37528 | **Time Map** | parameterized | `modelVersion: "earthly/2"`; chronological series of 37515 Map snapshots with EDTF/ISO-8601 timestamps & Markdown briefings (§22) |
| 34444 | **Map Layer Set Announcement** | parameterized | Server-signed PMTiles / Mapnolia configuration (§12) |

The core user entity block is **37515 Map · 37517 Comment · 37518 Atlas · 37519 Proposal · 37520 Story · 37521 Live Beacon · 37522 Temporal Sighting · 37528 Time Map** — and is the authoritative source for `src/lib/nostr/kinds.ts`.

Every split entity (`37518`, `37520`, `37521`, `37522`, `37528`) carries the in-content `modelVersion: "earthly/2"` discriminator and routes its tags through `src/lib/nostr/tags.ts`. `37515` Maps intentionally omit `modelVersion` so any standards-compliant GeoJSON FeatureCollection remains valid. §7–§10 document cross-cutting contracts (`L`/`l` · `t` · `c`, `modelVersion`, schema governance, NIP-40 expiry); §19–§22 document Maplets, Shortlinks, Embedded Map Presentations, and Time Maps.

---

## 1 GeoJSON Data Event (kind 37515)

Unchanged semantics from v1. The Dataset is the substrate every other entity references.

| Field | Purpose |
|-------|---------|
| kind | 37515 identifies the event as a GeoJSON dataset. |
| content | `JSON.stringify(...)` of a valid RFC 7946 FeatureCollection (may include extra fields). Stored verbatim — no base64. |
| tags | Metadata and discovery (see below). |

Kind constant: `src/lib/nostr/kinds.ts:9` (`GEO_EVENT_KIND = 37515`).

### 1.1 Mandatory Tags

| Tag | Example | Notes |
|-----|---------|-------|
| d | `["d", "87a12b72"]` | Compact random identifier (base32 lowercase, default length 8). Stable per lineage for updates. |
| bbox | `["bbox", "16.1,48.1,16.7,48.4"]` | West-South-East-North (WGS-84) comma-separated. Read/written via `src/lib/nostr/tags.ts:32` (`getBbox`) / `:80` (`setBbox`). |

### 1.2 Recommended Tags

| Tag | Example | Purpose |
|-----|---------|---------|
| g | `["g", "u2yh7"]` … `["g", "u"]` | Geohash of dataset centroid for fast proximity search. **Multi-precision:** one `g` tag per prefix from the full precision (5–7 chars) down to 1, most precise first, so relays answer viewport `#g` filters at any zoom with exact tag matches. `getGeohash` (returns the most precise) / `setGeohash` in `tags.ts`. |
| crs | `["crs", "EPSG:4326"]` | Coordinate reference system. Default EPSG:4326. |
| checksum | `["checksum", "9b06e56ee3…"]` | SHA-256 of content for integrity. |
| size | `["size", "142359"]` | Uncompressed byte length of content. |
| v | `["v", "2"]` | Semantic version or monotonically increasing integer for this dataset. |
| r | `["r", "wss://geo.relay.org"]` | Relay where future updates will be published. |
| t | `["t", "parks"]` | Freeform thematic hashtags (see §7 for the `t` vs `L`/`l` boundary). Multiple allowed. |
| collection | `["collection", "37516:npub1…:city_parks_2025"]` | (Optional) Back-link to a parent collection event (legacy; see §1.6). |
| c | `["c", "37518:npub1…:hiking_trails"]` | (Optional) Attach dataset to a Group (§3). Multiple allowed. `getContextRefs`/`setContextRefs` in `tags.ts:57`/`:117`. |

### 1.3 Optional Tags

Free-form tags permitted for domain-specific metadata, e.g. `srid`, `license`, `source`, `lang`, `map_style`, etc.

### 1.4 Example Data Event

```json
{
  "id": "…",
  "pubkey": "npub1pubkeyexample…",
  "kind": 37515,
  "content": "{\"type\":\"FeatureCollection\",\"name\":\"Vienna Trailheads 2025\",…}",
  "tags": [
    ["d","87a12b72"],
    ["bbox","16.1,48.1,16.7,48.4"],
    ["g","u2yh7"],
    ["crs","EPSG:4326"],
    ["checksum","9b06e56ee3…"],
    ["t","trails"],
    ["v","1"],
    ["r","wss://geo.relay.org"]
  ]
}
```

> Note: the Dataset is **not** a new-model entity in the §8 sense — it predates the `modelVersion` discriminator and carries no `modelVersion`. It is referenced by the new entities via `c`/`a` coordinates, not gated by the discriminator.

### 1.5 External Geometry Blobs

Large FeatureCollections can exceed typical relay payload limits (~4 MB). Publishers may host the heavy GeoJSON in object storage (HTTPS, IPFS, Arweave, etc.) and reference it from a lightweight stub event using `blob` tags:

Tag format: `["blob","<scope>","<url>","sha256=<hex>","size=<bytes>","mime=<type>"]`

- `scope = "collection"` — the entire FeatureCollection lives at the URL.
- `scope = "feature:<feature-id>"` — a single feature with the given id must be fetched remotely.
- `url` points to the JSON blob (MUST be HTTPS/IPFS/…).
- `sha256` / `size` / `mime` parameters are optional but recommended.

Clients SHOULD keep `bbox`/`g`/`t` metadata inside the stub event for discovery, then lazily fetch the blob when needed. When using feature-scoped blobs, include a placeholder feature in the stub event with the matching id so clients know how to substitute the fetched geometry.

Hybrid datasets are fully supported: keep lightweight inline features (points, centroids, simplified boundaries) inside the event content and attach `blob` tags for heavyweight members. Clients SHOULD merge the two sources — inline features stay as-is, downloaded features are appended. Placeholders meant to be replaced SHOULD set geometry to `null` or use extremely simplified geometry so visual artefacts are avoided until the blob finishes loading.

Scope behaviors:
- `collection` — the remote FeatureCollection represents additional members for this dataset. Inline features inside the stub MAY remain (e.g. previews), but clients typically prefer the fetched geometry for editing/rendering.
- `feature:<id>` — the referenced blob replaces one logical feature. The stub MUST include a placeholder feature whose `Feature.id` matches `<id>` (geometry may be `null`). Once fetched, clients remove the placeholder and insert every feature contained in the blob payload.

```json
{
  "type": "FeatureCollection",
  "name": "Canada provinces",
  "features": [
    { "type": "Feature", "id": "canada_provinces_blob", "geometry": null,
      "properties": { "name": "Full-resolution provinces", "externalPlaceholder": true } },
    { "type": "Feature", "id": "overview-centroid",
      "geometry": { "type": "Point", "coordinates": [-95.358, 60.108] },
      "properties": { "name": "Dataset centroid preview" } }
  ]
}
```

Tags for this event would include `["blob","feature:canada_provinces_blob","https://example.org/canada.geojson","size=2800000","mime=application/geo+json"]`.

#### 1.5.1 Blob tag parameter rules

Each entry in positions 3+ of a `blob` tag MUST be a `key=value` pair. Entries without an `=`
are silently ignored; unknown keys are silently ignored (forward compatibility). Keys are
case-sensitive. Defined keys:

- `sha256` — hex SHA-256 digest of the **uncompressed payload bytes** (the raw JSON string,
  UTF-8). Clients SHOULD verify the fetched payload against it and MUST discard the payload on
  mismatch (treat the URL as failed).
- `size` — the **uncompressed UTF-8 byte length** of the blob JSON, NOT the HTTP
  `Content-Length` (which may reflect transfer encoding). Used for progress reporting and
  pre-flight size checks.
- `mime` — MIME type, e.g. `application/geo+json`.

Clients SHOULD enforce a sane per-blob size ceiling (this implementation: 50 MB) and treat
oversized payloads as permanently failed.

#### 1.5.2 Feature id constraints

Feature ids used in `scope = "feature:<feature-id>"` MUST match `[A-Za-z0-9_.-]+`. A colon in a
feature id would make the scope grammar ambiguous; clients MUST reject blob references whose
feature id contains `:` or is empty (`"feature:"`).

### 1.6 GeoJSON Collection Event (kind 37516) — removed from the active model

Collections are superseded by Groups (§3), which carry Markdown narrative, pin fixed geo references, and gate foreign attachments. Clients in the current app model SHOULD NOT surface kind 37516 as a first-class entity. The `collection` back-link tag in §1.2 is retained only for legacy datasets.

### 1.7 Feature style properties (`Feature.properties.*`)

Individual features inside the FeatureCollection MAY carry canonical style properties that renderers honor (`color`, `fillColor`, `strokeColor`, `fillOpacity`, `strokeOpacity`, `strokeWidth`, `radius`, `lineDash`, `label` — see `src/features/geo-editor/types/styleProperties.ts`). Unknown properties are preserved as user data.

#### 1.7.1 `displayIcon` (recommended, Point features)

| Property | Example | Purpose |
|----------|---------|---------|
| displayIcon | `"lucide:anchor"` | Namespaced icon id. Points with a valid `displayIcon` render as an icon symbol INSTEAD of the plain circle. |

- Value format is `<namespace>:<name>`. **Phase 1 defines a single namespace, `lucide:`**, whose names are the client's bundled subset of the [Lucide icon set](https://lucide.dev) (ISC; see `src/features/geo-editor/icons/lucideIcons.ts` for the curated list, e.g. `lucide:anchor`, `lucide:hospital`, `lucide:tent`).
- The namespace prefix is forward-compatible: a later phase may add a remote-URL namespace (`https://…` icon sources). Clients MUST treat unrecognized namespaces/names as "no icon they can resolve" and MUST fall back to a **visible** default marker — a point with an unknown `displayIcon` must never disappear from the map.
- `displayIcon` composes with the other point style properties: `radius` scales the icon footprint, and `label` still renders. The reference renderer derives the glyph and the ring around the backing disc from `strokeColor` (white when unset) and fills the disc itself with `color`, so per-feature category colors stay visible on iconed points.

### 1.8 Map callouts (`Feature.properties["earthly:callouts"]`)

A Feature MAY own authored contextual cards that are presented on the map without hover or selection. A callout is content of its subject Feature: it is not a new Nostr kind, a synthetic GeoJSON Feature, or an annotation geometry. The canonical property is an array so one Feature can own any number of callouts:

```json
{
  "earthly:callouts": [
    {
      "id": "north-entrance",
      "title": "Access",
      "text": "Use the north entrance. See nostr:naddr1…#trailhead",
      "media": [
        {
          "url": "https://blossom.example/abc.jpg",
          "mimeType": "image/jpeg",
          "sha256": "abc…",
          "dimensions": "1600x900",
          "alt": "North entrance"
        }
      ],
      "placement": {
        "side": "right",
        "offset": [12, -8],
        "leader": "line"
      }
    }
  ]
}
```

#### 1.8.1 Content

- `id` and `text` are REQUIRED strings. `id` MUST be unique among callouts on the owning Feature and SHOULD remain stable across edits.
- `title` is an OPTIONAL short string. `text` is plain authored text; Markdown support is not required.
- `text` MAY contain the same NIP-21 dataset/feature references used by comments: `nostr:naddr1…` and `nostr:naddr1…#featureId`. Clients SHOULD render recognized references as interactive show/hide and zoom targets.
- `media` is an OPTIONAL ordered list. Each item MUST have `url`; `mimeType`, `sha256`, `size`, `dimensions`, `alt`, `blurhash`, and `thumbnailUrl` are optional. Images and videos are supported. Publishers SHOULD mirror unique callout media into the Dataset event's NIP-92 `imeta` tags (§7.3); the Feature property remains authoritative for which media belongs to which callout.
- Clients MUST preserve unknown callout fields for forward compatibility when editing is lossless at the containing GeoJSON level.

#### 1.8.2 Authored placement

- The owning geometry is the geographic anchor. A renderer SHOULD choose a representative visible portion of that geometry; it MUST NOT persist a second anchor coordinate merely to follow pan/zoom.
- `placement.side` is OPTIONAL and one of `auto`, `top`, `right`, `bottom`, or `left`. It is a preference, not an absolute layout guarantee.
- `placement.offset` is OPTIONAL `[x,y]` in CSS pixels relative to the preferred screen placement. It is intentionally screen-space so the card remains readable across zoom levels.
- `placement.leader` is OPTIONAL and one of `line` or `none`. A leader is derived presentation between geometry and card; it is not a persisted LineString. This is independent of line-feature arrowheads (`arrowStart`/`arrowEnd`).

#### 1.8.3 Responsive presentation

- Authored callout count is unlimited. Clients MUST NOT delete, truncate, or rewrite callout content because a map is dense.
- When the owning geometry has no visible representative point, its callout is hidden. When visible, a renderer MAY flip or clamp the card into the safe viewport and MAY transition it among `full`, `compact`, and `collapsed` display states when the full card would be unreadable or collide. These states are transient and MUST NOT modify the Feature property.
- Selected or explicitly expanded callouts SHOULD be brought forward and shown full when the viewport can contain them.
- Text uses readable screen-space sizing. It SHOULD remain fixed across normal zoom changes rather than continuously shrinking with geographic scale.
- A map-level callout visibility toggle affects local presentation only and MUST NOT change authored content.

---

## 2 Geo Comment (kind 37517)

Comments allow users to discuss Maps, Atlases, Stories, Live Beacons, Temporal Sightings, and Time Maps, optionally attaching GeoJSON annotations. Comments follow NIP-22 threading semantics for replies (`K`/`k` support `37515`, `37518`, `37520`, `37521`, `37522`, `37528`, and `37517` for replies).

Kind constant: `src/lib/nostr/kinds.ts:11` (`GEO_COMMENT_KIND = 37517`).

### 2.1 Event Structure

| Field | Purpose |
|-------|---------|
| kind | 37517 identifies a geo comment. |
| content | JSON `{ "text": "...", "geojson": {...} }`. The `geojson` field is optional. |
| tags | NIP-22 threading tags plus geo-specific tags. |

### 2.2 Threading Tags (NIP-22)

| Tag | Purpose |
|-----|---------|
| d | Unique identifier for addressability. |
| K | Root scope kind (e.g. "37515" for datasets). Widened to include `37518`/`37520`/`37521`/`37522`/`37528`. |
| k | Parent item kind (same as K for top-level comments, "37517" for replies). |
| A | Root scope address: `<kind>:<pubkey>:<d-tag>`. |
| a | Parent address (same as A for top-level, or the parent comment's address). |
| E | Root event ID (if referencing by ID instead of address). |
| e | Parent event ID. |
| P | Root event author pubkey. |
| p | Parent event author pubkey. |

### 2.3 Geo-specific & Step-Anchor Tags

| Tag | Example | Purpose |
|-----|---------|---------|
| bbox | `["bbox", "16.1,48.1,16.7,48.4"]` | Bounding box of attached GeoJSON (if present). |
| g | `["g", "u2yh7"]` | Geohash of comment's GeoJSON centroid. |
| step | `["step", "day-14"]` | Optional Time Map step anchor (`step.id`) when commenting on or dropping a geo-annotation while viewing a specific step of a kind-37528 Time Map (§22). Clients offer `All` vs `This step` filtering and scope map geo-annotation markers to the active step plus unanchored series-level annotations. |

### 2.4 Inline Geometry References

Comments, Stories, and Time Map step briefings may carry the following inline spatial and temporal references:

| Target | Canonical form | Example |
|--------|----------------|---------|
| Dataset | NIP-21 address URI | `nostr:naddr1...` |
| Feature inside a Dataset | NIP-21 address plus Earthly fragment selector | `nostr:naddr1...#relation%2F62504` |
| Time Map (series or pinned step/date) | NIP-21 address (`kind 37528`), optionally with `#at=<ts>` or `#step=<id>` fragment | `nostr:naddr1...#at=2026-12-27`, `nostr:naddr1...#step=day-14` |
| Coordinate | RFC 5870 geo URI (latitude, longitude order) | `geo:52.516275,13.377704` |
| OpenStreetMap element | Canonical element URL | `https://www.openstreetmap.org/relation/62504` |

The feature selector is an Earthly extension to the NIP-21 address. It is the Feature's stable `Feature.id`, percent-encoded as URI-fragment data; legacy unescaped identifiers containing only letters, digits, `_`, and `-` remain valid. GeoJSON uses longitude/latitude coordinate order internally, while the persisted `geo:` URI deliberately follows RFC 5870 latitude/longitude order.

References are **live pointers**. Resolving a Dataset or Feature always uses the newest replaceable Dataset event at that address. A client MUST show an unresolved state when the referenced Feature id no longer exists; it MUST NOT silently substitute another feature or a historical Dataset version. Authors who need a stable long-term snapshot SHOULD fork the Dataset and reference the fork.

Clients SHOULD render recognized references as interactive elements. Activating a Dataset renders the whole Dataset. Activating a Feature renders only that Feature, even though its parent Dataset is fetched as the resolution unit. Activating a coordinate renders one temporary map pin. OSM references link to the canonical OSM element; resolving their geometry is optional and MUST NOT block article rendering.

### 2.5 Example Reply

```json
{
  "kind": 37517,
  "content": "{\"text\":\"I agree, here's my suggested correction.\"}",
  "tags": [
    ["d", "comment-uuid-2"],
    ["A", "37515:npub1pubkey...:dataset-uuid"],
    ["K", "37515"],
    ["a", "37517:npub1commenter...:comment-uuid-1"],
    ["k", "37517"],
    ["e", "parent-comment-event-id", "wss://relay.example"],
    ["P", "npub1pubkey..."],
    ["p", "npub1commenter..."]
  ]
}
```

---

## 3 Atlas (formerly Group / Topic, kind 37518)

**Clean break from v1.** The v1 kind-37518 "Map Context" was an overloaded discriminated union — it carried taxonomy, schema validation, two reference directions, and a foreign-attachment policy in one shape. v2 re-scopes 37518 to an **Atlas**: a curated geographic collection/topic that pins Maps (`a` lane), optionally accepts foreign attachments (`c` lane) under a governance policy, and optionally declares a default `MapPresentationV1` (§21) restricted to its curated `a` lane. Atlases do not accept kind-37519 edit proposals; outsiders contribute via `c`-tag attachment (the Waiting lane).

Kind constant: `src/lib/nostr/kinds.ts` (`MAP_CONTEXT_KIND = 37518`).

| Field | Purpose |
|-------|---------|
| kind | 37518 identifies an Atlas. |
| content | JSON carrying `modelVersion: "earthly/2"` (§8), `name`, optional `description` (Markdown), `governance` (`open \| schema \| closed`), optional `schema`, and optional `presentation` (`MapPresentationV1`, §21). |
| tags | Addressing (`d`), optional human `slug` (§20), discovery (`bbox`/`g`/`t`/`L`/`l`), the curated pinned-`a` lane, and foreign `c`-attachments. |

### 3.1 modelVersion gate

A 37518 event is a **v2 Atlas** only when its content declares `modelVersion: "earthly/2"` (`src/lib/nostr/modelVersion.ts`). A 37518 event without the discriminator or with unparseable content is a legacy "context" and is silently dropped per §8.

### 3.2 Governance ladder

The Atlas `governance` field is one of `open | schema | closed`:

- `open` — any foreign `c`-attach is surfaced.
- `schema` — foreign attachments are validated off-thread against the Atlas schema (§9) before surfacing.
- `closed` — only the owner's curated pinned-`a` lane is surfaced; foreign `c`-attachments wait for owner pinning.

### 3.3 Two-lane references

| Lane | Tag | Meaning |
|------|-----|---------|
| Curated (pinned) | `a` | `["a", "37515:<pubkey>:<d>"]` — datasets/entities the Group author pins. Mirrored from inline `nostr:naddr…` mentions in the Markdown body. `getReferencedAddresses`/`setReferencedAddresses` in `tags.ts:66`/`:125`. |
| Foreign (attach) | `c` | `["c", "37518:<pubkey>:<d>"]` — datasets or child Groups that attach themselves to this Group. Surfaced only per the `governance` ladder. `getContextRefs`/`setContextRefs` in `tags.ts:57`/`:117`. |

The `a` lane is author-controlled; the `c` lane is publisher-controlled and gated by `governance`. This is the two-lane model that replaces the v1 `allowForeignAttachments` boolean.

---

## 4 Story (Article, kind 37520)

A long-form geo narrative — a NIP-23-style article bound to interactive Maps. The Story is the "illustrated map article" entity: Markdown body, metadata, optional `MapPresentationV1` + inline ```` ```earthly-view ```` blocks (§21), and inline references to the Maps/features it discusses.

Kind constant: `src/lib/nostr/kinds.ts` (`ARTICLE_KIND = 37520`). Scaffold: `src/lib/nostr/article/`.

| Field | Purpose |
|-------|---------|
| kind | 37520 identifies a Story. |
| content | JSON carrying `modelVersion: "earthly/2"` (§8), metadata (`title`, `summary`, `image`, `publishedAt`), optional `presentation` (`MapPresentationV1`, §21), and Markdown `content` (which may embed ```` ```earthly-view ```` blocks). |
| tags | `d` (immutable lineage), optional `slug` (§20), `bbox`/`g`/`t`/`L`/`l` (discovery), `c` (optional Atlas attachment, same semantics as Maps), and `a` (mirrored from inline `nostr:naddr…` references). |

### 4.1 Inline naddr → `a` mirror

Inline `nostr:naddr…` mentions in the Markdown body MUST be mirrored into queryable `a` tags (`<kind>:<pubkey>:<d>`), letting relays answer "which Stories reference this Map?" without parsing Markdown.

Feature and Time Map fragments do not change the mirrored coordinate: `nostr:naddr…`, `nostr:naddr…#featureId`, `nostr:naddr…#at=<ts>`, and `nostr:naddr…#step=<id>` each mirror the target's `<kind>:<pubkey>:<d>` once into `a` tags (`37515:…` or `37528:…`). The Markdown body remains authoritative for feature selectors, temporal/step fragments, and view-block order. `geo:` and OpenStreetMap URLs have no Nostr address coordinate and do not create `a` tags.

The Story editor's `$` reference menu offers loaded Maps and their Features, OSM identities discovered on those Features, and an explicit **Pick a coordinate on the map** action.

### 4.2 Guard

`isArticle(event)` returns `true` only for `kind === 37520` AND a `d` tag AND `hasCurrentModelVersion(event)`. A legacy or malformed event returns `false` without throwing.

### 4.3 Content schema

The JSON content object carries:

- `modelVersion` — string, `"earthly/2"` (§8; factory-asserted, never caller-controlled).
- `title` — string, article title.
- `summary` — optional string, short description for previews.
- `image` — optional string, cover-image URL.
- `publishedAt` — optional number, **first-publication timestamp in epoch seconds** (NIP-23 semantics). Stable across edits; readers fall back to `event.created_at` when absent.
- `presentation` — optional `MapPresentationV1` (§21) defining the opening camera and authorized base layer instances.
- `content` — string, long-form Markdown body (may contain fenced ```` ```earthly-view ```` `StoryViewBlockV1` blocks).

---

## 5 Live Beacon (kind 37521)

A replaceable presence/position marker that expires. The Beacon is the "I am here, for now" entity: a parameterized-replaceable event whose freshness is bounded by a NIP-40 `expiration` tag.

Kind constant: `src/lib/nostr/kinds.ts:27` (`LIVE_BEACON_KIND = 37521`). Scaffold: `src/lib/nostr/live-beacon/{helpers,cast,factory,index}.ts`.

| Field | Purpose |
|-------|---------|
| kind | 37521 identifies a Live Beacon. |
| content | JSON carrying `modelVersion` (§8) + position/status payload. |
| tags | `d` (lineage), `bbox`/`g` (position), and `expiration` (NIP-40, §10). |

Because 37521 is parameterized-replaceable, a publisher refreshes their Beacon by re-publishing with the same `d` — the relay keeps only the latest. The `expiration` tag bounds how long a Beacon stays "live" even if no replacement arrives; clients always filter expired Beacons on read (§10). Live Beacons remain on canonical `/live/<naddr>` links rather than `/s/` shortlinks because they are ephemeral and link-only by default.

### 5.1 Media attachments (images)

A Live Beacon MAY carry image attachments as NIP-92 `imeta` tags (§7.3). On the map, Beacons
render the **author's profile avatar** in the pin bubble (falling back to name initials, then
the first two characters of the pubkey) — `imeta` images on a Beacon are supplementary
evidence shown in the inspect view, not the pin. Image fetch failures MUST NOT gate Beacon
rendering.

---

## 6 Temporal Sighting (kind 37522)

A time-bounded observation — "X was seen here, between these times". The Sighting is the entity for ephemeral, time-stamped facts (an animal sighting, a road closure window, a market that runs Saturdays). It carries NIP-52 calendar-style `start`/`end` and a NIP-40 `expiration`.

Kind constant: `src/lib/nostr/kinds.ts` (`TEMPORAL_SIGHTING_KIND = 37522`).

| Field | Purpose |
|-------|---------|
| kind | 37522 identifies a Temporal Sighting. |
| content | JSON carrying `modelVersion: "earthly/2"` (§8) + the observation payload + NIP-52 `start` / optional `end`. |
| tags | `d` (lineage), optional `slug` (§20), `bbox`/`g` (location), and `expiration` (NIP-40, §10). |

### 6.1 Media attachments (images)

A Temporal Sighting MAY carry one or more image attachments as NIP-92 `imeta` tags (§7.3) —
photo evidence of the observation. The **first `imeta` tag is the primary image**; clients
rendering Sightings on the map SHOULD display the primary image as a thumbnail in the pin
bubble above the point. Additional images are shown in the inspect view (e.g. a carousel).
Image fetch failures MUST NOT gate Sighting rendering — fall back to the plain marker.

---

## 7 Tag Vocabulary — the three-way `L`/`l` · `t` · `c` split

v2 makes the discovery/attachment axes **disjoint** — each lane has one job and a value must not be double-encoded across lanes. All reads/writes route through the single shared seam `src/lib/nostr/tags.ts` so no kind drifts.

| Tag | Lane | Role | Disjointness |
|-----|------|------|--------------|
| `bbox` | spatial | Bounding box `[w,s,e,n]`. | — |
| `g` | spatial | Geohash of centroid, multi-precision (one tag per prefix 1–N, see §1.2). | — |
| `L` / `l` | **controlled vocabulary** | NIP-32 structured facets across explicit namespaces (`earthly`, `earthly:topic`, `ISO-3166-1`, `earthly:role`). | — |
| `t` | **freeform discovery** | Normalized lowercase kebab-case user hashtags. Open set, never enforced. | A value governed by a controlled `l` label MUST NOT also appear as a `t`. |
| `c` | **entity attach** | Coordinate (`<kind>:<pubkey>:<d>`) attaching one entity to a Group. | — |
| `a` | curated reference | Coordinate pin (author-controlled, mirrored from inline naddr). | — |

**The three-way split is the heart of v2's taxonomy.** `L`/`l` (controlled, enforceable) · `t` (freeform, discovery) · `c` (entity-backed attach) are **disjoint axes** — they never overlap. This replaces v1's `t`-tag carrying both freeform hashtags and pseudo-taxonomy.

### 7.1 NIP-32 `L`/`l` controlled labels (multi-axis hybrid facets)

Controlled labels are emitted as namespace-scoped paired sets — one `["L", <namespace>]` namespace marker plus one `["l", <value>, <namespace>]` per unique value (`setScopedLabels` / `getScopedLabels` in `src/lib/nostr/tags.ts`). Writing one namespace MUST NOT clobber `L`/`l` pairs belonging to other namespaces. An `l` is never published without its matching `L`.

| Namespace (`L` tag) | Mark on `l` tag | Constant & Controlled Values / Format | Role |
|---|---|---|---|
| `earthly` *(existing)* | `earthly` | `EARTHLY_LABEL_NAMESPACE` / `FEATURE_CATEGORY_VOCAB`: `natural`, `infrastructure`, `amenity`, `route`, `boundary` | Feature-category axis (unchanged, backward-compatible via `getLabels` / `setLabels`). |
| `earthly:topic` | `earthly:topic` | `EARTHLY_TOPIC_NAMESPACE` / `EARTHLY_TOPIC_VOCAB`: `geopolitics`, `conflict`, `history`, `osint`, `energy`, `maritime`, `infrastructure`, `transit`, `urban`, `nature`, `environment`, `economy`, `climate`, `culture` | Primary domain/topic facet across Maps, Stories, Atlases, Sightings, Time Maps (`getTopics` / `setTopics`). |
| `ISO-3166-1` *(optional)* | `ISO-3166-1` | `ISO_COUNTRY_NAMESPACE`: uppercase ISO-3166-1 alpha-2 country codes (e.g. `CU`, `US`, `VE`, `DE`) | Standardized country/region facet (direct NIP-32 precedent; `getRegions` / `setRegions`). |
| `earthly:role` *(optional)* | `earthly:role` | `EARTHLY_ROLE_NAMESPACE` / `EARTHLY_ROLE_VOCAB`: `snapshot` | Catalog organization — lets Browse/Explore collapse component `37515` Time Map snapshots under their parent Time Map by default (`getRoles` / `setRoles` / `isSnapshotDataset`). |

- **Flat `earthly` base namespace** (`EARTHLY_LABEL_NAMESPACE`, D-06): the feature-category axis retains the flat `earthly` namespace as a **deliberate tradeoff** over reverse-DNS (`org.earthly.category`) — simpler wire tags at lower cross-app collision-resistance — while additional Earthly-specific axes use colon-scoped sub-namespaces (`earthly:topic`, `earthly:role`) alongside standard NIP-32 namespaces (`ISO-3166-1`).
- **Starter feature-category vocabulary** (`FEATURE_CATEGORY_VOCAB`, D-07): `natural` · `infrastructure` · `amenity` · `route` · `boundary`. A schema-Group (§3.2 `governance: schema`) can enforce that attachments carry an allowed `l` value from this set.
- **Unified extraction:** `extractTaxonomy(event)` projects all four controlled axes plus freeform hashtags into `{ categories, topics, regions, roles, hashtags }`.

### 7.2 `#t` normalization & `t` / `l` disjointness enforcement

- **`#t` Freeform Normalization (`normalizeHashtag` in `src/lib/nostr/tags.ts`):** trim → strip leading `#` → lowercase → collapse whitespace, underscores, and repeated punctuation to a single `-` → strip leading/trailing `-` → cap at 48 characters (re-stripping any trailing `-`) → return `null` if empty.
- **TAX-01 write-time disjointness:** `setScopedLabels` (and `setLabels`, `setTopics`, `setRegions`, `setRoles`) **throws** if a requested label value already exists as a freeform `t` hashtag (case-insensitive), and `setHashtags` normalizes, deduplicates preserving first-seen order, drops empty values, and **strips** any value already governed by a controlled `l` label across all controlled namespaces (`earthly`, `earthly:topic`, `ISO-3166-1`, `earthly:role`). The two lanes can never overlap — `L`/`l` = controlled/enforceable; `t` = freeform discovery; `c` = entity-backed attach.

### 7.3 Media attachments (NIP-92 `imeta`)

Entities that support media attachments (Live Beacon §5.1, Temporal Sighting §6.1,
Dataset callouts §1.8, and optionally Story §4 for the cover image) use NIP-92 `imeta` tags — one tag per attachment, each a
list of space-delimited `key value` fields:

`["imeta", "url <https-url>", "m <mime>", "x <sha256-hex>", "dim <width>x<height>", "blurhash <hash>"]`

- `url` is mandatory; all other fields are optional but recommended (`dim` for layout,
  `x` for Blossom-verifiable integrity, `blurhash` for placeholders).
- **Order is meaningful: the first `imeta` tag is the primary attachment.** Re-ordering tags is how
  a publisher changes the primary.
- Media SHOULD be hosted on a Blossom server (default `blossom.earthly.city`, which caps
  uploads at ~1 MB after client-side downscaling); the `x` field then equals the Blossom blob
  hash, so any BUD-compatible server can serve the file.
- Clients MUST render entities normally when media fails to load.

---

## 8 modelVersion Discriminator + Clean Break

Every **new-model** event (Group 37518 slimmed, Story 37520, Live Beacon 37521, Temporal Sighting 37522, Time Map 37528) carries an in-content `modelVersion` string. It is the clean-break discriminator that lets the client recognize and silently skip legacy events without crashing.

- **The literal:** `modelVersion === "earthly/2"` (`MODEL_VERSION`, `src/lib/nostr/modelVersion.ts:19`). Every new-kind `create()` writes it into content and re-asserts it last, so a caller can never override the discriminator.

- **The gate (`hasCurrentModelVersion`, `modelVersion.ts:25`):** returns `true` only when `event.content` parses to JSON whose `modelVersion` equals the current `MODEL_VERSION`. **It never throws** — a parse failure, an absent `modelVersion`, or a mismatched value all return `false`. The defensive `JSON.parse` discipline guarantees one bad event never crashes a list `filter`/`map`.

- **Clean break (D-03 / D-04):** an event whose `modelVersion` is **absent or unrecognized** is classified **legacy / inert** and **never enters the render set** — no chip, no placeholder, no user-facing noise. Legacy kind-37518 "context" events (which predate the discriminator) therefore "just disappear" from the UX's point of view. This is a **clean break**: there is no migration and no back-compat rendering. The git history of this spec is the only archive of v1.

Each per-kind guard (`isArticle` / `isLiveBeacon` / `isTemporalSighting` / `isTimeMap`, and the Phase 9 `isGroup`) gates on `kind` + a `d` tag + `hasCurrentModelVersion` — so legacy, foreign, or malformed events fail the guard and are excluded from every render set.

---

## 9 Schema Governance Dialect

A Group's optional validation schema (§3.2 `governance: schema`) is **stranger-authored executable input** fetched from a relay — it is the one genuinely new trust boundary v2 introduces. It is validated off the main thread by a hardened worker (`src/lib/validation/schema.worker.ts`), never on the UI thread.

The governance dialect is deliberately restricted:

- **draft-2020-12 pinned.** One module-scope `Ajv2020` instance (`ajv/dist/2020`), configured `allErrors:true, strict:false, validateSchema:true` (`schema.worker.ts:67`).
- **No `$data`.** Ajv's `$data` mode is OFF (the default — never enabled). A `{ "$data": "…" }` keyword value is therefore an **invalid** schema that fails closed rather than silently enabling cross-field validation.
- **No external `$ref`.** Any `$ref` / `$dynamicRef` is **rejected before compile** (`schema.worker.ts:103`) — external resolution is never attempted.
- **Size / depth / keyword caps before compile** (`schema.worker.ts:39-43`): `MAX_SCHEMA_BYTES = 64 KB`, `MAX_DEPTH = 12`, `MAX_KEYWORDS = 4096`. An oversized or deeply-nested schema is rejected before `ajv.compile` ever runs (OOM cap).
- **Fail-closed.** Every throw (gate rejection, compile error, ReDoS overrun) is caught and turned into `{ ok: false }` — the engine never fails open. The off-thread hard timeout-kill is the host's job (the worker client's wall-clock watchdog terminates an overrunning worker).
- **Compile-once per `schema-hash`.** Validators are cached keyed by a stable content hash of the schema, so a repeated schema never recompiles.

A Group MAY carry a `schema-hash` tag (`["schema-hash", "sha256:…"]`) as an integrity hint. **The Group validate-on-fetch wiring that feeds real schemas through this worker is Phase 9**; Phase 8 ships the hardened worker + typed interface only.

---

## 10 Expiration (NIP-40)

NIP-40 `expiration` is **advisory, not enforced by relays.** A non-compliant relay can keep serving an expired Live Beacon (§5) or Temporal Sighting (§6) forever. Therefore **the client always filters expired events on read**, against its own clock, regardless of relay GC (SPEC-05).

- `isExpired(event, now)` (`src/lib/nostr/expiry.ts:22`) returns `true` when the event carries a NIP-40 `expiration` strictly in the past relative to `now` (epoch seconds, UTC). No `expiration` tag ⇒ never expires.
- `dropExpired(events, now)` (`src/lib/nostr/expiry.ts:28`) keeps only the non-expired events.
- The `now` argument is explicit (epoch seconds, UTC) so the predicate is deterministic against a fixed clock; read paths pass the current time. The NIP-40 timestamp is read via applesauce's `getExpirationTimestamp`, so the parsing stays aligned with upstream semantics while comparing against the injected clock.

Live Beacon (§5) and Temporal Sighting (§6) are the expiry-bearing kinds; both casts expose `expiresAt`. Every read path that surfaces them MUST filter through `dropExpired` so an expired event never reaches the map. Compare UTC epoch seconds only.

---

## 11 Edit Proposal Event (kind 37519)

Edit proposals allow collaborators to suggest changes to another user's public **Map (`37515`)**, **Story (`37520`)**, or **Time Map (`37528`)**. **Atlases (`37518`)** do not use kind-37519 proposals — contributors attach Maps via `c`-tags into the Atlas Waiting lane (§3.3).

Kind constant: `src/lib/nostr/kinds.ts` (`GEO_EDIT_PROPOSAL_KIND = 37519`).

### 11.1 Event Structure

| Field | Purpose |
|-------|---------|
| kind | 37519 identifies an edit proposal (parameterized replaceable). |
| content | For **Maps (`37515`)**: `JSON.stringify(...)` of the proposed RFC 7946 `FeatureCollection` (full replacement). For **Stories (`37520`)**: proposed Markdown body (`content` string — current wire format; additive JSON-envelope fields for `title`, `summary`, `image`, `presentation`, and `slug` are reserved for future extension). For **Time Maps (`37528`)**: `JSON.stringify(...)` of the proposed full `TimeMapContentV1` JSON envelope (§22.2), following the same review, accept, and `d`-tag lineage flow as Maps and Stories. |
| tags | Target coordinate (`a`), owner (`p`), `base-version`, `description`, and spatial/discovery tags. |

### 11.2 Tags

| Tag | Example | Purpose |
|-----|---------|---------|
| d | `["d", "pr8k2m1n"]` | Unique proposal identifier. |
| a | `["a", "37515:<owner-pubkey>:<dataset-d-tag>"]` | Address of the target entity (`37515`, `37520`, or `37528`). |
| p | `["p", "<owner-pubkey>"]` | Dataset owner's pubkey (relay filtering + notifications). |
| base-version | `["base-version", "<event-id>"]` | Event ID of the dataset version this proposal is based on. |
| description | `["description", "Refined eastern boundary"]` | Human-readable summary. |
| bbox | `["bbox", "16.1,48.1,16.7,48.4"]` | Bounding box of proposed content. |
| g | `["g", "u2yh7"]` | Geohash of proposed content centroid. |
| t | `["t", "parks"]` | Hashtags (typically carried from target). |

### 11.3 Status Tracking

Proposal lifecycle is tracked with NIP-34 status event kinds (regular events, not replaceable). Constants: `src/lib/nostr/kinds.ts:33-36`.

| Kind | Status | Meaning |
|------|--------|---------|
| 1630 | open | Open for review (implicit default — no status event needed). |
| 1631 | applied | Owner accepted and republished the dataset with proposed content. |
| 1632 | closed | Owner rejected the proposal. |
| 1633 | draft | Proposer marked as work-in-progress. |

Status events reference the proposal via `a` tag (`37519:<proposer-pubkey>:<proposal-d-tag>`) and optionally `e` (proposal event ID). The latest status event by `created_at` determines the current state; absent any status event, the proposal is implicitly "open".

### 11.4 Accept Flow

1. Owner reviews proposal content (shown as map overlay).
2. Owner clicks "Accept".
3. Client creates a new dataset event with the proposal's FeatureCollection.
4. Client calls `publishUpdate(originalDataset)` — preserves d-tag lineage, increments version.
5. Client carries forward the target's hashtags, Group references, and relay hints.
6. Client publishes a kind 1631 (applied) status event referencing the proposal.

---

## 12 Map Layer Set Announcement (kind 34444)

Server-signed map-layer configuration (parameterized replaceable). Published by the tile/chunk server (mapnolia) to announce available PMTiles layers and their regional chunking. Unchanged from v1. Kind constant: `src/lib/nostr/kinds.ts:21` (`MAP_LAYER_SET_KIND = 34444`).

---

## 13 Private Per-User App Data (NIP-78, kind 30078)

*(Retired v1 draft: "Encrypted / Extended GeoJSON" via kind 30078 is superseded by MLS private Circles / Cordn using kinds 37523–37525.)*

`kind 30078` is reserved **strictly for private, self-encrypted per-user application data** keyed by distinct `d`-tags — never for public operator announcements or shared entities:
- Chat settings (`src/features/chat/settingsRelay.ts`)
- Maplet user preferences (`src/features/maplets/myMapsPolicy.ts`)
- Cordn multi-device tip pointer (`d: "cordn-md-tip-v1"`, `src/lib/private-workspace/multi-device.ts`)

---

## 14 Auxiliary Events

| Kind | Purpose |
|------|---------|
| 10000 | Ban / mute list (e.g. malicious datasets). |
| 30000 | Role lists (admins, editors, viewers). |
| 10002 | Outbox relay list for the geo app. |

---

## 15 Updates & Lineage

1. Kinds 37515 / 37518 / 37519 / 37520 / 37521 / 37522 / 37528 are parameterized-replaceable in this app model and SHOULD reuse the same `d` tag for updates. Factory `create()` generates a `d` only when absent; `modify()` preserves the existing `d` (no lineage fork on edit).
2. Publish a new `d` only when intentionally creating a new lineage / breaking fork.
3. Reference predecessors via `["p", "<old-event-id>"]` if history is desirable.

---

## 16 Integrity & Validation Guidelines

1. Clients MUST verify the `checksum` tag matches SHA-256(content) where present.
2. Reject events whose content fails RFC 7946 validation (datasets).
3. Use geohash and bounding-box tags to pre-filter by location.
4. New-model entities (37518 slimmed / 37520 / 37521 / 37522 / 37528): apply the `modelVersion` gate (§8) — drop legacy/malformed events silently, never throw in a list map.
5. Group schema validation (§9) runs off-thread, fail-closed, draft-2020-12 only, no `$data`, no external `$ref`.
6. Expiry-bearing entities (37521 / 37522): always filter `isExpired` on read (§10).

---

## 17 Interoperability Notes

- Follows NIP-89 naming conventions where possible.
- Uses only standard Nostr tag primitives — easy to extend.
- Coordinates in the form `<kind>:<pubkey>:<d>` remain the canonical attachment/reference target across `a` (curated) and `c` (attach) lanes.
- NIP-23 (Story), NIP-32 (`L`/`l` labels), NIP-40 (expiry), NIP-52 (temporal start/end) are the protocol foundations the split entities build on.

---

## 18 Relay Search Extension (NIP-50 grammar)

The Earthly relay extends NIP-50 with a `key:value` token grammar inside the `search` filter
field: spatial constraints (`bbox:`, `point:`, `rel:intersects|contains|within`, `near:`,
`radius:`), facets (`label:`, `tag:`, `ref:`), NIP-52 temporal ranges (`start-after:`,
`start-before:`), and result ordering (`sort:`). Unknown tokens are ignored by other relays
(NIP-50 semantics); known keys with malformed values reject the subscription.

- **Normative definition:** the golden vectors in `spec/search-grammar-vectors.json` — the
  TypeScript serializer (`src/lib/search/`) and the Go parser (`relay/earthlysearch/`) are both
  tested against the same file.
- **Design + full token table:** `docs/GEO_SEARCH_REWRITE.md` §4.
- **Capability discovery:** `GET /earthly-search` on the relay host returns
  `{version, extensions[]}`; clients strip extension tokens for relays without it.
- **Hybrid NIP-32 `label:` facets (§7.1):** `label:` accepts both bare legacy values
  (`label:natural`) and namespaced `<namespace>/<value>` tokens
  (`label:earthly:topic/geopolitics`, `label:ISO-3166-1/CU`, `label:earthly:role/snapshot`).
  Relay indexing stores both the bare `tag[1]` and namespaced `<tag[2]>/<tag[1]>` forms when
  an `l` tag carries a namespace mark.
- **Time Map (`kind 37528`) indexing:** indexed under the `earthly/2` `modelVersion` gate;
  `title`, `summary`, and UTF-8-safe capped step timestamps (`at`/`end`), `label`, and Markdown
  `content` are extracted for full-text search alongside common `t`/`l`/`a`/`c`/`bbox`/`g` tags.
- **Viewport lane:** automated map queries use plain NIP-01 `#g` filters against the
  multi-precision `g` tags (§1.2), not the search grammar.

---

## 19 Experimental Maplet Source Announcement (kind 37526)

An addressable public recommendation of a third-party geometry source. It carries
the source URL and descriptive metadata, never the geometry or a viewer's private
layer choices. Each viewer fetches the current geometry from the upstream source.
This is an Earthly experimental kind, not an allocated NIP kind.

The first profile is `my-maps-viewer`: canonical Google My Maps KML URLs, with
`d=my-maps:<mid>`, `t=maplet-source`, a `maplet` profile tag, and an `r` source URL.
Content uses `version: 1`, `maplet`, `url`, `title`, `description`, `tags`, and
`deleted`. The newest signed version per `(kind, pubkey, d)` replaces the previous
recommendation; `deleted: true` removes it from discovery. Equal timestamps choose
the lexicographically lowest event ID. The event author is the recommending user,
not necessarily the upstream map author.

The complete profile, example event, capability limits, and separate encrypted
NIP-78 preference address are documented in [Earthly Maplets](docs/maplets.md).
Kinds 37523–37525 remain reserved for existing field-session/private-workspace
records; source announcements do not share those protocols.

---

## 20 Canonical Web Routes, Pretty Shortlinks (`/s/`), and Shortlink Registry (kind 37527)

### 20.1 Canonical Routes (Permanent, Relay-Portable)

Every public addressable entity has one canonical path owned by its `naddr`:

| Kind | Entity | Canonical Path | Notes |
|------|--------|----------------|-------|
| 37515 | Map | `/map/<naddr>` | Legacy `/geoevent/<naddr>` remains inbound-only |
| 37518 | Atlas | `/atlas/<naddr>` | Legacy `/context/<naddr>` remains inbound-only |
| 37520 | Story | `/read/<naddr>` | Editorial reader; supports `?stage=1` (fullscreen) and `?stage=1&chrome=0` (clean presentation capture). `/story/<naddr>` opens the Story inside the app Margin. |
| 37521 | Live Beacon | `/live/<naddr>` | Legacy `/beacon/<naddr>` remains inbound-only; never uses `/s/` |
| 37522 | Temporal Sighting | `/sighting/<naddr>` | |
| 37528 | **Time Map** | `/timemap/<naddr>` | Supports `?at=<ts>`, `?step=<id>`, and `?stage=1&chrome=0` capture mode; configurable `defaultLanding` (`"latest" \| "first"`, default `"latest"`). |

### 20.2 Open Pretty Shortlinks (`/s/<slug>-<id6>`)

Every public **Story (`37520`)**, **Map (`37515`)**, **Atlas (`37518`)**, **Temporal Sighting (`37522`)**, and **Time Map (`37528`)** automatically receives a collision-free pretty link with zero migration or manual registration:

- **`<id6>`**: deterministic 6-character lowercase base36 suffix derived from `sha256("<kind>:<pubkey>:<dTag>")` (first 48 bits `mod 36^6`, zero-padded to 6 chars). Identical on server and browser (`src/lib/shortlinks.ts`).
- **`<slug>`**: normalized value of the event's optional `["slug", "<value>"]` tag if present, otherwise `slugify(title)` capped at 48 characters on word boundaries. Authors NEVER mutate their `d`-tag to change a slug.
- **Resolution & edit safety**: `/s/<anything>-<id6>` resolves strictly by `<id6>` against the public catalog (with a debounced 5-second on-miss relay refresh so newly published entities resolve immediately) and returns HTTP `302` to the canonical route (preserving query parameters such as `?at=...`, `?step=...`, `?stage=1`, and `?stage=1&chrome=0`). Changing a title or `["slug"]` tag never breaks existing links or orphans comments/proposals.
- **Separator rule**: open deterministic links MUST carry the `-<id6>` hyphen separator so bare 6-letter vanity slugs (e.g. `/s/bushby`) never collide with hash IDs.

### 20.3 Operator-Signed Shortlink Registry (kind 37527)

Curated bare vanity shortlinks (`/s/bushby`, `/s/exclaves`, `/s/bri`, `/s/cuba-live`) are published on Nostr as a single public parameterized replaceable event (`SHORTLINK_REGISTRY_KIND = 37527`, `d = "earthly:shortlinks"`), signed by the Earthly operator key (`APP_PRIVATE_KEY` / trusted admin pubkeys) and decoupled from Discover/Featured so un-featuring never breaks printed or video/QR links:

```json
{
  "kind": 37527,
  "tags": [
    ["d", "earthly:shortlinks"],
    ["alt", "Earthly curated shortlink alias registry"],
    ["a", "37520:<pubkey>:Rxh75MBkWbfcxh7HJL2ug", "wss://relay.earthly.city", "bushby"],
    ["a", "37520:<pubkey>:NYfLggYfQmXDp9APwRFrU", "wss://relay.earthly.city", "exclaves"],
    ["a", "37520:<pubkey>:DN8FNjmBPdGE7FsBXN2In", "wss://relay.earthly.city", "bri"],
    ["a", "37528:<pubkey>:cuba-crisis-2026", "wss://relay.earthly.city", "cuba-live"]
  ],
  "content": "{\"modelVersion\":\"earthly/2\",\"description\":\"Earthly curated vanity shortlink aliases (/s/<slug>)\"}"
}
```

- Each `a` tag carries `["a", "<kind>:<pubkey>:<dTag>", "<relay>", "<slug>"]` and may target **any** author's public Story (`37520`), Map (`37515`), Atlas (`37518`), Sighting (`37522`), or Time Map (`37528`).
- Redirects for `37528` Time Maps preserve query parameters (e.g. `/s/cuba-live?at=2026-12-27` → `302 /timemap/<naddr>?at=2026-12-27`, including `?step=...` and `?stage=1&chrome=0`).
- Multiple `a` tags may target the same coordinate so legacy video/QR aliases remain permanent.
- Clients and servers verify the event signature and signer pubkey before honoring bare `/s/<slug>` redirects. Publishing helper: `scripts/publish-shortlinks.ts` (`config/shortlinks.json`).

---

## 21 Embedded Map Presentation (`MapPresentationV1`) & Story View Blocks

Stories (`37520`) and Atlases (`37518`) MAY carry an optional `presentation` object (`MapPresentationV1`, `version: 1`) inside their JSON `content` (`src/lib/map-presentation/`):

- `initialView`: optional `{ center: [lng, lat], zoom, bearing?, pitch? }` representing explicit opening camera intent.
- `layers`: ordered bottom-to-top array of `{ id, source: "37515:<pubkey>:<d>" | "37528:<pubkey>:<d>", at?, step?, featureIds?, visible?, opacityMultiplier?, style? }`.
  - When `source` targets a **Time Map (`37528:<pubkey>:<d>`)**, optional `at` (EDTF/ISO-8601 timestamp) or `step` (stable `step.id`) pins the resolved step; when both are omitted, resolution defaults to `"latest"` (or the Time Map's `defaultLanding` policy). At runtime, a `37528` layer expands to the resolved step's effective stack (`baseLayers` + `baseLayerOverrides` + `step.layers`).
- **Authorization boundary:** A Story layer's `source` (`37515:...` or `37528:...`) MUST be authorized by a reference in its Markdown body (including inline `nostr:naddr1...#at=<ts>` and `nostr:naddr1...#step=<id>` references for Time Maps, mirrored into `a` tags); an Atlas layer's `source` MUST appear in its owner's curated `a` lane. Presentation overrides never mutate the referenced Map or Time Map.
- **Story View Blocks (`StoryViewBlockV1`):** Stories MAY embed fenced ```` ```earthly-view ```` JSON blocks (`version: 1`, `type: "view"`, `id`, `title`, `caption?`, `display: "cue" | "figure" | "both"`, `camera?`, `layers?`) inline in Markdown. Driving views (`cue`, `both`) accumulate sparse camera and layer overrides in document order; `StoryViewLayerPatchV1` MAY patch `at` or `step` on a `37528` Time Map layer per view block so scrolling a Story smoothly advances a referenced Time Map across chapters (setting `at` clears a prior `step` override and vice versa). `figure` blocks render inline live maps without moving the main stage. Unknown future `version` values MUST be preserved losslessly on unrelated edits.

---

## 22 Time Map (kind 37528)

A **Time Map** is a single parameterized-replaceable event (`kind = 37528`, `modelVersion: "earthly/2"`) representing a chronological series of geographic map states. All step metadata, EDTF/ISO-8601 timestamps, optional shared base-layer bindings, and Story-compatible Markdown briefings live in the Time Map event, while heavy GeoJSON geometry lives in referenced **Maps (`kind 37515`)**.

Kind constant: `src/lib/nostr/kinds.ts` (`TIME_MAP_KIND = 37528`). Scaffold: `src/lib/nostr/time-map/`.

### 22.1 Event Tags

| Tag | Example | Purpose |
|-----|---------|---------|
| `d` | `["d", "cuba-crisis-2026"]` | Immutable lineage identifier. |
| `slug` | `["slug", "cuba-crisis-2026"]` | Optional pretty shortlink slug (`/s/<slug>-<id6>`, §20.2). |
| `bbox` / `g` | `["bbox", "-85,19,-74,24"]`, `["g", "dhw..."]` | Spatial union derived from referenced base/snapshot Maps (multi-precision `g` prefixes per §1.2). |
| `L` / `l` | `["L", "earthly:topic"]`, `["l", "geopolitics", "earthly:topic"]`, `["L", "ISO-3166-1"]`, `["l", "CU", "ISO-3166-1"]` | Structured NIP-32 facets (§7.1). |
| `t` | `["t", "cuba"]`, `["t", "caribbean"]`, `["t", "energy-grid"]` | Normalized freeform hashtags (§7.2). |
| `a` | `["a", "37515:<pk>:<d>"]`, `["a", "37520:<pk>:<d>"]` | Mirrored addresses of all `baseLayers`, step snapshot `37515` Maps, and semantic inline `nostr:naddr` references inside step Markdown. |
| `c` | `["c", "37518:<pk>:<d>"]` | Optional Atlas attachment (same semantics as Maps/Stories). |
| `imeta` | `["imeta", "url ...", ...]` | Optional NIP-92 cover image metadata (§7.3). |

### 22.2 JSON `content` Schema (`TimeMapContentV1`)

```ts
export interface TimeMapContentV1 {
  readonly modelVersion: 'earthly/2'
  readonly version: 1
  readonly title: string
  readonly summary?: string
  readonly image?: string
  readonly defaultLanding?: 'latest' | 'first' // default: 'latest'
  /** Optional opening camera fallback when a step omits its own camera. */
  readonly initialView?: MapPresentationCameraV1
  /** Optional persistent base 37515 layers shown across steps (bottom-to-top). */
  readonly baseLayers?: readonly MapPresentationLayerV1[]
  /** Chronologically ordered steps (clients sort deterministically by `at`, tie-breaking by index). */
  readonly steps: readonly TimeMapStepV1[]
}

export interface TimeMapStepV1 {
  /** Stable local identifier (URL-safe slug/id) used by `?step=<id>` and `37517` `["step", id]` anchors. */
  readonly id: string
  /** ISO-8601 extended / EDTF-subset start timestamp: `[-]YYYY[-MM[-DD[THH:MM[:SS]Z]]]` */
  readonly at: string
  /** Optional end timestamp in the same grammar for multi-day/multi-year phases. */
  readonly end?: string
  /** Optional editorial label (e.g. "Day 14 · Guantánamo Standoff" or "Bohemian Phase"). */
  readonly label?: string
  /** Step-specific 37515 snapshot layer(s), rendered above `baseLayers`. */
  readonly layers: readonly MapPresentationLayerV1[]
  /** Optional sparse overrides for `baseLayers` ids on this step (visibility/opacity/style). */
  readonly baseLayerOverrides?: Readonly<Record<string, StoryViewLayerPatchV1>>
  /** Optional camera override for this step. */
  readonly camera?: MapPresentationCameraV1
  /** Pure Story-compatible Markdown briefing (inline `nostr:`/`geo:`/OSM refs, images, auto-detected video embeds). */
  readonly content: string
}
```

- A Time Map's own `baseLayers` and `step.layers` MUST reference published kind-`37515` Maps (nested `37528` layers inside a Time Map are invalid).
- `step.id` values MUST be unique within `steps` and URL-safe stable identifiers.
- When `step.end` is present, `step.end` MUST be greater than or equal to `step.at` under the §22.3 temporal comparator.
- `TimeMapFactory.sign()` rejects unpublished local draft coordinates (`earthly-draft:` / `local-map`).

### 22.3 EDTF / Extended ISO-8601 Timestamp Grammar

Implemented in `src/lib/nostr/time-map/temporal.ts`:

- **Grammar:** `^-?\d{4,6}(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01])(?:T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?Z)?)?)?$` plus Gregorian calendar day validation (including leap years; invalid dates such as `2026-02-30` MUST be rejected).
- **Deterministic comparison:** parsed to the 4-tuple `(year, month ?? 0, day ?? 0, secondsOfDay ?? -1)` and compared numerically, so BCE negative years and mixed precisions order identically across TypeScript, Go, and Dart/Rust without JS `Date` epoch limitations (e.g. `-0490` < `-0044` < `1618` < `1618-05` < `2026-12-27` < `2026-12-27T14:00Z`).
- **Precision-preserving formatting:** `"1618"` → `"1618"`, `"-0044-03-15"` → `"Mar 15, 44 BCE"`, `"2026-12-27"` → `"Dec 27, 2026"`.
- **Step resolution order (`resolveStepFromQuery`):** exact `step.id` match (`?step=<id>`) → exact `step.at` match (`?at=<ts>`) → closest prefix match on `at` → `defaultLanding` (`"latest"` = last chronological step, `"first"` = first).

### 22.4 Snapshot Visibility & Inheritance

Child `37515` Map snapshots created for or attached to a Time Map SHOULD auto-inherit the Time Map's `#t` hashtags and `L`/`l` facets and carry `["L", "earthly:role"]`, `["l", "snapshot", "earthly:role"]`, and `["a", "37528:<pubkey>:<d>"]`. Default Browse/Explore catalog views collapse `earthly:role/snapshot` maps under their parent Time Map (with an explicit opt-in toggle; direct `/map/<naddr>` links remain unchanged).

### 22.5 Guard & Step Narrative

- **Guard (`isTimeMap`):** returns `true` only when `event.kind === 37528`, a non-empty `d` tag is present, `hasCurrentModelVersion(event)` holds (`modelVersion === "earthly/2"`), and `event.content` validates as `TimeMapContentV1`. Never throws on malformed or foreign events.
- **Step narrative:** `step.content` is pure Story-compatible Markdown supporting inline `nostr:`/`geo:`/OSM references, images, and auto-detected companion video embeds (YouTube / YouTube Shorts privacy click-to-load embeds, direct `.mp4`/`.webm`/Blossom `<video>`, and script-free NIP-71 video cards).

---

*Spec v2 — single authoritative protocol & wire specification for Earthly's split entity model (`37515–37528`, `34444`), embedded presentations, canonical routes, and Nostr-native shortlinks.*
