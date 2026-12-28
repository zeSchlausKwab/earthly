//! Shared Nostr tag read/write seam (`SPEC.md` §7, §10 & `src/lib/nostr/tags.ts`).
//!
//! Enforces the three-way `L`/`l` · `t` · `c` disjointness rule, multi-precision
//! `g` geohashes, NIP-92 `imeta` attachment order, `blob` tag parsing, and
//! deterministic NIP-40 expiration filtering.

use std::collections::BTreeSet;

use earthly_spatial::Bounds;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

use crate::entities::{BlobReference, BlobScope, RawNostrEvent};

/// Maximum character length of a normalized freeform `#t` hashtag (SPEC §7.2).
pub const MAX_HASHTAG_LENGTH: usize = 48;

/// Flat Earthly feature-category label namespace (SPEC §7.1).
pub const EARTHLY_LABEL_NAMESPACE: &str = "earthly";

/// Starter controlled vocabulary for feature categories (SPEC §7.1).
pub const FEATURE_CATEGORY_VOCAB: &[&str] =
    &["natural", "infrastructure", "amenity", "route", "boundary"];

/// Primary domain/topic facet namespace across Maps, Stories, Atlases, Sightings, Time Maps.
pub const EARTHLY_TOPIC_NAMESPACE: &str = "earthly:topic";

/// Controlled vocabulary for `earthly:topic` domain facets (SPEC §7.1).
pub const EARTHLY_TOPIC_VOCAB: &[&str] = &[
    "geopolitics",
    "conflict",
    "history",
    "osint",
    "energy",
    "maritime",
    "infrastructure",
    "transit",
    "urban",
    "nature",
    "environment",
    "economy",
    "climate",
    "culture",
];

/// Standardized ISO-3166-1 alpha-2 country/region facet namespace (NIP-32).
pub const ISO_COUNTRY_NAMESPACE: &str = "ISO-3166-1";

/// Catalog organization role namespace (e.g. Time Map child `37515` snapshots).
pub const EARTHLY_ROLE_NAMESPACE: &str = "earthly:role";

/// Controlled vocabulary for `earthly:role` catalog roles.
pub const EARTHLY_ROLE_VOCAB: &[&str] = &["snapshot"];

/// All Earthly-governed NIP-32 label namespaces enforced for TAX-01 disjointness.
pub const CONTROLLED_LABEL_NAMESPACES: &[&str] = &[
    EARTHLY_LABEL_NAMESPACE,
    EARTHLY_TOPIC_NAMESPACE,
    ISO_COUNTRY_NAMESPACE,
    EARTHLY_ROLE_NAMESPACE,
];

/// Maximum permitted external GeoJSON blob size (50 MiB, SPEC §1.5.1).
pub const MAX_EXTERNAL_BLOB_BYTES: u64 = 50 * 1024 * 1024;

const BASE32_GEOHASH: &[u8; 32] = b"0123456789bcdefghjkmnpqrstuvwxyz";

#[derive(Clone, Debug, Eq, PartialEq, Error)]
pub enum TagError {
    #[error("label \"{0}\" is already a freeform t hashtag — t/l disjointness violated (TAX-01)")]
    LabelHashtagConflict(String),
    #[error("set_scoped_labels: namespace must be non-empty")]
    EmptyNamespace,
    #[error("every imeta media attachment requires a non-empty url")]
    MissingMediaUrl,
}

/// Unified taxonomy projection across all controlled NIP-32 axes + freeform `#t`.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityTaxonomy {
    pub categories: Vec<String>,
    pub topics: Vec<String>,
    pub regions: Vec<String>,
    pub roles: Vec<String>,
    pub hashtags: Vec<String>,
}

/// Normalize a freeform `#t` hashtag into canonical lowercase kebab-case (SPEC §7.2):
/// NFC normalize -> trim -> strip leading `#`/whitespace -> lowercase -> collapse
/// non-letter/mark/number runs to `-` -> strip leading/trailing `-` -> cap at
/// `MAX_HASHTAG_LENGTH` (48) Unicode scalar values -> strip trailing `-` -> `None` if empty.
pub fn normalize_hashtag(raw: &str) -> Option<String> {
    let nfc: String = raw.nfc().collect();
    let stripped = nfc
        .trim()
        .trim_start_matches(|c: char| c.is_whitespace() || c == '#')
        .to_lowercase();

    let mut collapsed = String::with_capacity(stripped.len());
    let mut prev_hyphen = false;
    for ch in stripped.chars() {
        if ch.is_alphanumeric() || is_combining_mark(ch) {
            collapsed.push(ch);
            prev_hyphen = false;
        } else if !prev_hyphen {
            collapsed.push('-');
            prev_hyphen = true;
        }
    }
    let trimmed = collapsed.trim_matches('-');
    if trimmed.is_empty() {
        return None;
    }
    let capped: String = trimmed.chars().take(MAX_HASHTAG_LENGTH).collect();
    let final_tag = capped.trim_end_matches('-');
    if final_tag.is_empty() {
        None
    } else {
        Some(final_tag.to_owned())
    }
}

/// Normalize an ISO-3166-1 alpha-2 country/region code to uppercase 2-letter form.
pub fn normalize_iso_country_code(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() == 2 && trimmed.bytes().all(|b| b.is_ascii_alphabetic()) {
        Some(trimmed.to_ascii_uppercase())
    } else {
        None
    }
}

fn is_controlled_namespace(namespace: &str) -> bool {
    CONTROLLED_LABEL_NAMESPACES.contains(&namespace)
}

fn is_lowercase_controlled_namespace(namespace: &str) -> bool {
    matches!(
        namespace,
        EARTHLY_LABEL_NAMESPACE | EARTHLY_TOPIC_NAMESPACE | EARTHLY_ROLE_NAMESPACE
    )
}

fn normalize_scoped_label_value(namespace: &str, raw: &str) -> Option<String> {
    if namespace == ISO_COUNTRY_NAMESPACE {
        return normalize_iso_country_code(raw);
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if is_lowercase_controlled_namespace(namespace) {
        Some(trimmed.to_lowercase())
    } else {
        Some(trimmed.to_owned())
    }
}

fn controlled_label_values_in(tags: &[Vec<String>]) -> BTreeSet<String> {
    let mut values = BTreeSet::new();
    for tag in tags {
        if tag.first().map(String::as_str) != Some("l") {
            continue;
        }
        let Some(raw_val) = tag.get(1).filter(|v| !v.is_empty()) else {
            continue;
        };
        let Some(ns) = tag.get(2).map(String::as_str) else {
            continue;
        };
        if !is_controlled_namespace(ns) {
            continue;
        }
        values.insert(raw_val.trim().to_lowercase());
        if let Some(normalized) = normalize_hashtag(raw_val) {
            values.insert(normalized);
        }
    }
    values
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImetaAttachment {
    pub url: String,
    pub mime_type: Option<String>,
    pub sha256: Option<String>,
    pub dimensions: Option<String>,
    pub blurhash: Option<String>,
    pub alt: Option<String>,
}

pub fn get_tag_value<'a>(tags: &'a [Vec<String>], name: &str) -> Option<&'a str> {
    tags.iter()
        .find(|tag| tag.first().map(String::as_str) == Some(name))
        .and_then(|tag| tag.get(1))
        .map(String::as_str)
        .filter(|value| !value.is_empty())
}

/// Read the `bbox` tag as validated WGS84 `[west, south, east, north]`.
pub fn get_bbox(tags: &[Vec<String>]) -> Option<Bounds> {
    let raw = get_tag_value(tags, "bbox")?;
    let parts: Vec<f64> = raw
        .split(',')
        .map(|part| part.trim().parse::<f64>())
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    if parts.len() != 4 {
        return None;
    }
    Bounds::new(parts[0], parts[1], parts[2], parts[3]).ok()
}

/// Return the most precise `g` geohash tag.
pub fn get_geohash(tags: &[Vec<String>]) -> Option<&str> {
    tags.iter()
        .filter(|tag| tag.first().map(String::as_str) == Some("g"))
        .filter_map(|tag| tag.get(1).map(String::as_str))
        .filter(|value| !value.is_empty())
        .max_by_key(|value| value.len())
}

pub fn get_hashtags(tags: &[Vec<String>]) -> Vec<String> {
    tags.iter()
        .filter(|tag| tag.first().map(String::as_str) == Some("t"))
        .filter_map(|tag| tag.get(1).cloned())
        .collect()
}

pub fn get_context_refs(tags: &[Vec<String>]) -> Vec<String> {
    let mut out = Vec::new();
    for tag in tags {
        let key = tag.first().map(String::as_str);
        let Some(val) = tag.get(1).filter(|v| !v.is_empty()) else {
            continue;
        };
        if (key == Some("c") || (key == Some("a") && val.starts_with("37518:")))
            && !out.contains(val)
        {
            out.push(val.clone());
        }
    }
    out
}

pub fn get_referenced_addresses(tags: &[Vec<String>]) -> Vec<String> {
    tags.iter()
        .filter(|tag| tag.first().map(String::as_str) == Some("a"))
        .filter_map(|tag| tag.get(1).filter(|v| !v.is_empty()).cloned())
        .collect()
}

/// Read back `l` label values scoped to a single NIP-32 namespace without mixing
/// values from other namespaces.
pub fn get_scoped_labels(tags: &[Vec<String>], namespace: &str) -> Vec<String> {
    let mut out = Vec::new();
    for tag in tags {
        if tag.first().map(String::as_str) != Some("l") {
            continue;
        }
        let Some(raw_val) = tag.get(1) else {
            continue;
        };
        let Some(ns) = tag.get(2).map(String::as_str) else {
            continue;
        };
        if ns.is_empty() || ns != namespace {
            continue;
        }
        if let Some(normalized) = normalize_scoped_label_value(ns, raw_val) {
            if !out.contains(&normalized) {
                out.push(normalized);
            }
        }
    }
    out
}

/// Read back only `earthly`-namespaced `l` label values.
pub fn get_labels(tags: &[Vec<String>]) -> Vec<String> {
    get_scoped_labels(tags, EARTHLY_LABEL_NAMESPACE)
}

/// Read back `earthly:topic` NIP-32 domain/topic facet labels.
pub fn get_topics(tags: &[Vec<String>]) -> Vec<String> {
    get_scoped_labels(tags, EARTHLY_TOPIC_NAMESPACE)
}

/// Read back `ISO-3166-1` NIP-32 country/region facet labels (uppercase 2-letter codes).
pub fn get_regions(tags: &[Vec<String>]) -> Vec<String> {
    get_scoped_labels(tags, ISO_COUNTRY_NAMESPACE)
}

/// Read back `earthly:role` NIP-32 catalog role labels (e.g. `"snapshot"`).
pub fn get_roles(tags: &[Vec<String>]) -> Vec<String> {
    get_scoped_labels(tags, EARTHLY_ROLE_NAMESPACE)
}

/// Extract the complete hybrid taxonomy across all controlled NIP-32 axes + freeform `#t`.
pub fn extract_taxonomy(tags: &[Vec<String>]) -> EntityTaxonomy {
    EntityTaxonomy {
        categories: get_labels(tags),
        topics: get_topics(tags),
        regions: get_regions(tags),
        roles: get_roles(tags),
        hashtags: get_hashtags(tags),
    }
}

/// True when the event carries `earthly:role` = `"snapshot"` (Time Map child snapshot).
pub fn is_snapshot_dataset(tags: &[Vec<String>]) -> bool {
    get_roles(tags).iter().any(|role| role == "snapshot")
}

/// Optional Time Map step anchor (`["step", "<step-id>"]`) on kind-37517 Geo Comments
/// & Geo Annotations targeting a kind-37528 Time Map.
pub fn get_comment_step_id(tags: &[Vec<String>]) -> Option<String> {
    get_tag_value(tags, "step")
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// Replace or clear the optional Time Map step anchor (`["step", "<step-id>"]`).
pub fn set_comment_step_id(tags: &[Vec<String>], step_id: Option<&str>) -> Vec<Vec<String>> {
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("step"))
        .cloned()
        .collect();
    if let Some(trimmed) = step_id.map(str::trim).filter(|value| !value.is_empty()) {
        next.push(vec!["step".to_owned(), trimmed.to_owned()]);
    }
    next
}

/// Parse NIP-92 `imeta` tags in order (first attachment is primary, SPEC §7.3).
pub fn get_images(tags: &[Vec<String>]) -> Vec<ImetaAttachment> {
    tags.iter()
        .filter(|tag| tag.first().map(String::as_str) == Some("imeta"))
        .filter_map(|tag| {
            let mut url = None;
            let mut mime_type = None;
            let mut sha256 = None;
            let mut dimensions = None;
            let mut blurhash = None;
            let mut alt = None;
            for entry in tag.iter().skip(1) {
                let Some((key, value)) = entry.split_once(' ') else {
                    continue;
                };
                let value = value.trim();
                if value.is_empty() {
                    continue;
                }
                match key {
                    "url" => url = Some(value.to_owned()),
                    "m" => mime_type = Some(value.to_owned()),
                    "x" => sha256 = Some(value.to_owned()),
                    "dim" => dimensions = Some(value.to_owned()),
                    "blurhash" => blurhash = Some(value.to_owned()),
                    "alt" => alt = Some(value.to_owned()),
                    _ => {}
                }
            }
            Some(ImetaAttachment {
                url: url?,
                mime_type,
                sha256,
                dimensions,
                blurhash,
                alt,
            })
        })
        .collect()
}

/// Parse external `blob` geometry tags following SPEC §1.5 rules.
pub fn parse_blob_references(tags: &[Vec<String>]) -> Vec<BlobReference> {
    tags.iter()
        .filter(|tag| tag.first().map(String::as_str) == Some("blob"))
        .filter_map(|tag| {
            let scope_raw = tag.get(1)?.as_str();
            let url = tag.get(2)?.trim();
            if url.is_empty() {
                return None;
            }
            let scope = if scope_raw == "collection" {
                BlobScope::Collection
            } else {
                let feature_id = scope_raw.strip_prefix("feature:")?;
                if !is_valid_blob_feature_id(feature_id) {
                    return None;
                }
                BlobScope::Feature(feature_id.to_owned())
            };

            let mut sha256 = None;
            let mut size = None;
            let mut mime = None;
            for param in tag.iter().skip(3) {
                let Some((key, value)) = param.split_once('=') else {
                    continue;
                };
                match key {
                    "sha256" if !value.is_empty() => sha256 = Some(value.to_owned()),
                    "size" => {
                        if let Ok(parsed) = value.parse::<u64>() {
                            if parsed <= MAX_EXTERNAL_BLOB_BYTES {
                                size = Some(parsed);
                            } else {
                                return None;
                            }
                        }
                    }
                    "mime" if !value.is_empty() => mime = Some(value.to_owned()),
                    _ => {}
                }
            }

            Some(BlobReference {
                scope,
                url: url.to_owned(),
                sha256,
                size,
                mime,
            })
        })
        .collect()
}

fn is_valid_blob_feature_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'.' | b'-'))
}

/// Read NIP-40 `expiration` timestamp (epoch seconds, UTC).
pub fn get_expiration(tags: &[Vec<String>]) -> Option<u64> {
    get_tag_value(tags, "expiration")?.parse::<u64>().ok()
}

/// Returns `true` when the event has a NIP-40 `expiration` strictly in the past
/// relative to `now_epoch_seconds` (SPEC §10).
pub fn is_expired(tags: &[Vec<String>], now_epoch_seconds: u64) -> bool {
    get_expiration(tags).is_some_and(|exp| exp < now_epoch_seconds)
}

/// Filter out expired events deterministically against an injected clock.
pub fn drop_expired(events: Vec<RawNostrEvent>, now_epoch_seconds: u64) -> Vec<RawNostrEvent> {
    events
        .into_iter()
        .filter(|event| !is_expired(&event.tags, now_epoch_seconds))
        .collect()
}

// =====================================================================
// Pure tag write transformers (`Vec<Vec<String>> -> Vec<Vec<String>>`)
// =====================================================================

pub fn set_bbox(tags: &[Vec<String>], bounds: Option<Bounds>) -> Vec<Vec<String>> {
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("bbox"))
        .cloned()
        .collect();
    if let Some(bounds) = bounds {
        next.push(vec![
            "bbox".to_owned(),
            format!(
                "{},{},{},{}",
                bounds.west, bounds.south, bounds.east, bounds.north
            ),
        ]);
    }
    next
}

/// Encode WGS84 `(lon, lat)` into a standard base32 geohash string.
pub fn encode_geohash(lon: f64, lat: f64, precision: usize) -> Option<String> {
    if !lon.is_finite()
        || !lat.is_finite()
        || !(-180.0..=180.0).contains(&lon)
        || !(-90.0..=90.0).contains(&lat)
        || precision == 0
    {
        return None;
    }
    let mut lon_range = (-180.0_f64, 180.0_f64);
    let mut lat_range = (-90.0_f64, 90.0_f64);
    let mut is_lon = true;
    let mut bit = 0u8;
    let mut ch = 0usize;
    let mut out = String::with_capacity(precision);

    while out.len() < precision {
        if is_lon {
            let mid = (lon_range.0 + lon_range.1) / 2.0;
            if lon >= mid {
                ch = (ch << 1) | 1;
                lon_range.0 = mid;
            } else {
                ch <<= 1;
                lon_range.1 = mid;
            }
        } else {
            let mid = (lat_range.0 + lat_range.1) / 2.0;
            if lat >= mid {
                ch = (ch << 1) | 1;
                lat_range.0 = mid;
            } else {
                ch <<= 1;
                lat_range.1 = mid;
            }
        }
        is_lon = !is_lon;
        bit += 1;
        if bit == 5 {
            out.push(BASE32_GEOHASH[ch] as char);
            bit = 0;
            ch = 0;
        }
    }
    Some(out)
}

/// Return all prefixes of a geohash, most precise first (SPEC §1.2).
pub fn geohash_prefixes(hash: &str) -> Vec<String> {
    (1..=hash.len())
        .rev()
        .map(|len| hash[..len].to_owned())
        .collect()
}

/// Replace multi-precision `g` geohash tags derived from `[lon, lat]` centroid.
pub fn set_geohash(
    tags: &[Vec<String>],
    centroid: Option<(f64, f64)>,
    precision: usize,
) -> Vec<Vec<String>> {
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("g"))
        .cloned()
        .collect();
    if let Some((lon, lat)) = centroid {
        let clamped = precision.clamp(5, 7);
        if let Some(full) = encode_geohash(lon, lat, clamped) {
            for prefix in geohash_prefixes(&full) {
                next.push(vec!["g".to_owned(), prefix]);
            }
        }
    }
    next
}

/// Replace freeform `t` hashtags.
///
/// Normalizes via `normalize_hashtag`, deduplicates (preserving first-seen order),
/// drops `None`/empty values, and enforces TAX-01 disjointness against ALL
/// controlled `l` label values across Earthly's controlled NIP-32 namespaces
/// (`earthly`, `earthly:topic`, `ISO-3166-1`, `earthly:role`).
pub fn set_hashtags(tags: &[Vec<String>], values: &[String]) -> Vec<Vec<String>> {
    let governed = controlled_label_values_in(tags);
    let mut seen = BTreeSet::new();
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("t"))
        .cloned()
        .collect();
    for raw in values {
        let Some(normalized) = normalize_hashtag(raw) else {
            continue;
        };
        if governed.contains(&normalized) {
            continue;
        }
        if !seen.insert(normalized.clone()) {
            continue;
        }
        next.push(vec!["t".to_owned(), normalized]);
    }
    next
}

/// Replace a single NIP-32 `L`/`l` namespace slice without clobbering OTHER
/// namespaces (TAX-01 / SPEC §7.1).
///
/// Emits exactly one `["L", namespace]` marker plus one `["l", value, namespace]`
/// per normalized unique value (preserving order). An empty normalized set strips
/// ONLY that namespace's `L`/`l` tags. Normalizes `ISO-3166-1` values to uppercase
/// 2-letter codes and Earthly-controlled namespaces to lowercase. Enforces `t`/`l`
/// disjointness against existing freeform `t` tags (returns `Err` on overlap).
pub fn set_scoped_labels(
    tags: &[Vec<String>],
    namespace: &str,
    values: &[String],
) -> Result<Vec<Vec<String>>, TagError> {
    let trimmed_ns = namespace.trim();
    if trimmed_ns.is_empty() {
        return Err(TagError::EmptyNamespace);
    }

    let mut normalized_values = Vec::new();
    let mut seen = BTreeSet::new();
    for raw in values {
        if let Some(normalized) = normalize_scoped_label_value(trimmed_ns, raw) {
            if seen.insert(normalized.clone()) {
                normalized_values.push(normalized);
            }
        }
    }

    let mut existing_hashtags = BTreeSet::new();
    for tag in tags {
        if tag.first().map(String::as_str) != Some("t") {
            continue;
        }
        if let Some(val) = tag.get(1) {
            existing_hashtags.insert(val.trim().to_lowercase());
            if let Some(normalized_tag) = normalize_hashtag(val) {
                existing_hashtags.insert(normalized_tag);
            }
        }
    }

    for value in &normalized_values {
        let lower = value.to_lowercase();
        let normalized_as_tag = normalize_hashtag(value);
        if existing_hashtags.contains(&lower)
            || normalized_as_tag
                .as_ref()
                .is_some_and(|n| existing_hashtags.contains(n))
        {
            return Err(TagError::LabelHashtagConflict(value.clone()));
        }
    }

    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| {
            !(tag.first().map(String::as_str) == Some("L")
                && tag.get(1).map(String::as_str) == Some(trimmed_ns))
                && !(tag.first().map(String::as_str) == Some("l")
                    && tag.get(2).map(String::as_str) == Some(trimmed_ns))
        })
        .cloned()
        .collect();

    if !normalized_values.is_empty() {
        next.push(vec!["L".to_owned(), trimmed_ns.to_owned()]);
        for value in normalized_values {
            next.push(vec!["l".to_owned(), value, trimmed_ns.to_owned()]);
        }
    }
    Ok(next)
}

/// Replace the `earthly` feature-category NIP-32 `L`/`l` label pair (TAX-01),
/// without clobbering other NIP-32 namespaces.
pub fn set_labels(tags: &[Vec<String>], values: &[String]) -> Result<Vec<Vec<String>>, TagError> {
    set_scoped_labels(tags, EARTHLY_LABEL_NAMESPACE, values)
}

/// Replace `earthly:topic` NIP-32 domain/topic facet labels.
pub fn set_topics(tags: &[Vec<String>], values: &[String]) -> Result<Vec<Vec<String>>, TagError> {
    set_scoped_labels(tags, EARTHLY_TOPIC_NAMESPACE, values)
}

/// Replace `ISO-3166-1` NIP-32 country/region facet labels (uppercase 2-letter codes).
pub fn set_regions(tags: &[Vec<String>], values: &[String]) -> Result<Vec<Vec<String>>, TagError> {
    set_scoped_labels(tags, ISO_COUNTRY_NAMESPACE, values)
}

/// Replace `earthly:role` NIP-32 catalog role labels (e.g. `"snapshot"`).
pub fn set_roles(tags: &[Vec<String>], values: &[String]) -> Result<Vec<Vec<String>>, TagError> {
    set_scoped_labels(tags, EARTHLY_ROLE_NAMESPACE, values)
}

pub fn set_context_refs(tags: &[Vec<String>], values: &[String]) -> Vec<Vec<String>> {
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("c"))
        .cloned()
        .collect();
    for value in values.iter().filter(|v| !v.is_empty()) {
        next.push(vec!["c".to_owned(), value.clone()]);
    }
    next
}

pub fn set_referenced_addresses(tags: &[Vec<String>], values: &[String]) -> Vec<Vec<String>> {
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("a"))
        .cloned()
        .collect();
    for value in values.iter().filter(|v| !v.is_empty()) {
        next.push(vec!["a".to_owned(), value.clone()]);
    }
    next
}

pub fn set_schema_hash(tags: &[Vec<String>], value: Option<&str>) -> Vec<Vec<String>> {
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("schema-hash"))
        .cloned()
        .collect();
    if let Some(hash) = value.filter(|v| !v.is_empty()) {
        next.push(vec!["schema-hash".to_owned(), hash.to_owned()]);
    }
    next
}

pub fn set_images(
    tags: &[Vec<String>],
    attachments: &[ImetaAttachment],
) -> Result<Vec<Vec<String>>, TagError> {
    for attachment in attachments {
        if attachment.url.trim().is_empty() {
            return Err(TagError::MissingMediaUrl);
        }
    }
    let mut next: Vec<Vec<String>> = tags
        .iter()
        .filter(|tag| tag.first().map(String::as_str) != Some("imeta"))
        .cloned()
        .collect();
    for attachment in attachments {
        let mut tag = vec!["imeta".to_owned(), format!("url {}", attachment.url.trim())];
        if let Some(mime) = &attachment.mime_type {
            tag.push(format!("m {mime}"));
        }
        if let Some(sha) = &attachment.sha256 {
            tag.push(format!("x {sha}"));
        }
        if let Some(dim) = &attachment.dimensions {
            tag.push(format!("dim {dim}"));
        }
        if let Some(blurhash) = &attachment.blurhash {
            tag.push(format!("blurhash {blurhash}"));
        }
        if let Some(alt) = &attachment.alt {
            tag.push(format!("alt {alt}"));
        }
        next.push(tag);
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_label_and_hashtag_disjointness() {
        let tags = set_labels(&[], &["natural".to_owned(), "route".to_owned()]).unwrap();
        assert_eq!(get_labels(&tags), vec!["natural", "route"]);

        // set_hashtags strips values governed by `l`.
        let tags = set_hashtags(&tags, &["natural".to_owned(), "alps".to_owned()]);
        assert_eq!(get_hashtags(&tags), vec!["alps"]);

        // set_labels rejects promoting a value already present in `t`.
        let conflict = set_labels(&tags, &["alps".to_owned()]).unwrap_err();
        assert_eq!(conflict, TagError::LabelHashtagConflict("alps".to_owned()));
    }

    #[test]
    fn encodes_vienna_geohash_and_multi_precision_tags() {
        // Stephansdom, Vienna (16.3738, 48.2082) -> "u2edk..."
        let hash = encode_geohash(16.3738, 48.2082, 6).unwrap();
        assert!(hash.starts_with("u2ed"), "unexpected Vienna geohash: {hash}");
        let tags = set_geohash(&[], Some((16.3738, 48.2082)), 6);
        assert_eq!(tags.len(), 6);
        assert_eq!(get_geohash(&tags), Some(hash.as_str()));
    }

    #[test]
    fn parses_blob_tags_and_rejects_colon_feature_ids() {
        let tags = vec![
            vec![
                "blob".to_owned(),
                "collection".to_owned(),
                "https://blossom.example/all.geojson".to_owned(),
                "sha256=abcd".to_owned(),
                "size=1024".to_owned(),
                "mime=application/geo+json".to_owned(),
            ],
            vec![
                "blob".to_owned(),
                "feature:bad:id".to_owned(),
                "https://blossom.example/bad.geojson".to_owned(),
            ],
            vec![
                "blob".to_owned(),
                "feature:good_id-1.2".to_owned(),
                "https://blossom.example/good.geojson".to_owned(),
            ],
        ];
        let blobs = parse_blob_references(&tags);
        assert_eq!(blobs.len(), 2);
        assert_eq!(blobs[0].scope, BlobScope::Collection);
        assert_eq!(blobs[0].size, Some(1024));
        assert_eq!(blobs[1].scope, BlobScope::Feature("good_id-1.2".to_owned()));
    }

    #[test]
    fn filters_nip40_expired_events_deterministically() {
        let expired = RawNostrEvent {
            id: "1".to_owned(),
            pubkey: "a".repeat(64),
            created_at: 100,
            kind: 37_521,
            tags: vec![vec!["expiration".to_owned(), "200".to_owned()]],
            content: "{}".to_owned(),
        };
        let active = RawNostrEvent {
            id: "2".to_owned(),
            pubkey: "a".repeat(64),
            created_at: 100,
            kind: 37_521,
            tags: vec![vec!["expiration".to_owned(), "300".to_owned()]],
            content: "{}".to_owned(),
        };
        let kept = drop_expired(vec![expired, active], 250);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].id, "2");
    }

    #[test]
    fn normalizes_hashtags_with_kebab_case_unicode_and_48_char_cap() {
        assert_eq!(
            normalize_hashtag("  #Energy Grid  ").as_deref(),
            Some("energy-grid")
        );
        assert_eq!(
            normalize_hashtag("###Cuba_2026!!").as_deref(),
            Some("cuba-2026")
        );
        assert_eq!(
            normalize_hashtag("OSINT / SIGINT & Imagery").as_deref(),
            Some("osint-sigint-imagery")
        );
        assert_eq!(
            normalize_hashtag("---leading---and---trailing---").as_deref(),
            Some("leading-and-trailing")
        );
        assert_eq!(
            normalize_hashtag("  #  Guantánamo Bay  ").as_deref(),
            Some("guantánamo-bay")
        );
        // NFD decomposed acute accent composes cleanly under NFC.
        assert_eq!(
            normalize_hashtag("Guanta\u{0301}namo Bay").as_deref(),
            Some("guantánamo-bay")
        );
        assert_eq!(normalize_hashtag("node.js").as_deref(), Some("node-js"));

        let long_word = "a".repeat(60);
        assert_eq!(
            normalize_hashtag(&long_word).as_deref(),
            Some("a".repeat(MAX_HASHTAG_LENGTH).as_str())
        );

        let hyphen_at_boundary = format!("{}-bbbb", "a".repeat(47));
        assert_eq!(
            normalize_hashtag(&hyphen_at_boundary).as_deref(),
            Some("a".repeat(47).as_str())
        );

        assert_eq!(normalize_hashtag(""), None);
        assert_eq!(normalize_hashtag("   "), None);
        assert_eq!(normalize_hashtag("#"), None);
        assert_eq!(normalize_hashtag("###   --- ___ !!!"), None);
    }

    #[test]
    fn set_hashtags_normalizes_dedups_and_enforces_multi_namespace_tax01() {
        let deduped = set_hashtags(
            &[],
            &[
                "#Cuba".to_owned(),
                "   ".to_owned(),
                "Energy Grid".to_owned(),
                "cuba".to_owned(),
                "energy_grid".to_owned(),
                "###".to_owned(),
                "Caribbean!".to_owned(),
            ],
        );
        assert_eq!(get_hashtags(&deduped), vec!["cuba", "energy-grid", "caribbean"]);

        let mut tags: Vec<Vec<String>> = Vec::new();
        tags = set_labels(&tags, &["natural".to_owned()]).unwrap();
        tags = set_topics(&tags, &["geopolitics".to_owned(), "energy".to_owned()]).unwrap();
        tags = set_regions(&tags, &["CU".to_owned(), "US".to_owned()]).unwrap();
        tags = set_roles(&tags, &["snapshot".to_owned()]).unwrap();
        // Foreign non-controlled namespace must NOT block freeform hashtags.
        tags.push(vec!["L".to_owned(), "some.foreign.namespace".to_owned()]);
        tags.push(vec![
            "l".to_owned(),
            "foreign-tag".to_owned(),
            "some.foreign.namespace".to_owned(),
        ]);

        let next = set_hashtags(
            &tags,
            &[
                "#Natural".to_owned(),
                "Geopolitics".to_owned(),
                "energy".to_owned(),
                "cu".to_owned(),
                "US".to_owned(),
                "snapshot".to_owned(),
                "cuba".to_owned(),
                "foreign-tag".to_owned(),
            ],
        );
        assert_eq!(get_hashtags(&next), vec!["cuba", "foreign-tag"]);
    }

    #[test]
    fn multi_axis_scoped_labels_coexist_without_clobbering_and_extract_taxonomy() {
        assert_eq!(EARTHLY_TOPIC_VOCAB.len(), 14);
        assert_eq!(
            EARTHLY_TOPIC_VOCAB,
            &[
                "geopolitics",
                "conflict",
                "history",
                "osint",
                "energy",
                "maritime",
                "infrastructure",
                "transit",
                "urban",
                "nature",
                "environment",
                "economy",
                "climate",
                "culture",
            ]
        );
        assert_eq!(EARTHLY_ROLE_VOCAB, &["snapshot"]);

        let mut tags = vec![
            vec!["L".to_owned(), "custom.ns".to_owned()],
            vec!["l".to_owned(), "keep-me".to_owned(), "custom.ns".to_owned()],
        ];
        tags = set_labels(&tags, &["natural".to_owned(), "infrastructure".to_owned()]).unwrap();
        tags = set_topics(
            &tags,
            &[
                "Geopolitics".to_owned(),
                "infrastructure".to_owned(),
                "geopolitics".to_owned(),
            ],
        )
        .unwrap();
        tags = set_regions(
            &tags,
            &[
                "cu".to_owned(),
                " us ".to_owned(),
                "invalid".to_owned(),
                "123".to_owned(),
                "CU".to_owned(),
            ],
        )
        .unwrap();
        tags = set_roles(&tags, &["snapshot".to_owned()]).unwrap();
        tags = set_hashtags(
            &tags,
            &[
                "Cuba".to_owned(),
                "Caribbean".to_owned(),
                "geopolitics".to_owned(),
            ],
        );

        // Updating one namespace preserves all others.
        tags = set_labels(&tags, &["boundary".to_owned()]).unwrap();

        assert_eq!(get_labels(&tags), vec!["boundary"]);
        assert_eq!(get_topics(&tags), vec!["geopolitics", "infrastructure"]);
        assert_eq!(get_regions(&tags), vec!["CU", "US"]);
        assert_eq!(get_roles(&tags), vec!["snapshot"]);
        assert_eq!(get_scoped_labels(&tags, "custom.ns"), vec!["keep-me"]);
        assert_eq!(get_hashtags(&tags), vec!["cuba", "caribbean"]);

        // Exactly one L marker per active namespace.
        for ns in [
            EARTHLY_LABEL_NAMESPACE,
            EARTHLY_TOPIC_NAMESPACE,
            ISO_COUNTRY_NAMESPACE,
            EARTHLY_ROLE_NAMESPACE,
            "custom.ns",
        ] {
            let count = tags
                .iter()
                .filter(|t| {
                    t.first().map(String::as_str) == Some("L")
                        && t.get(1).map(String::as_str) == Some(ns)
                })
                .count();
            assert_eq!(count, 1, "expected 1 L marker for {ns}");
        }

        // Clearing one namespace removes ONLY its L and l tags.
        let cleared = set_labels(&tags, &[]).unwrap();
        assert!(get_labels(&cleared).is_empty());
        assert_eq!(get_topics(&cleared), vec!["geopolitics", "infrastructure"]);
        assert_eq!(get_regions(&cleared), vec!["CU", "US"]);
        assert_eq!(get_roles(&cleared), vec!["snapshot"]);
        assert_eq!(get_scoped_labels(&cleared, "custom.ns"), vec!["keep-me"]);

        // Empty namespace rejected.
        assert_eq!(
            set_scoped_labels(&tags, "   ", &["x".to_owned()]),
            Err(TagError::EmptyNamespace)
        );

        // Case-insensitive TAX-01 enforcement for topics, regions, roles.
        let with_topic_tag = set_hashtags(&[], &["geopolitics".to_owned()]);
        assert_eq!(
            set_topics(&with_topic_tag, &["Geopolitics".to_owned()]),
            Err(TagError::LabelHashtagConflict("geopolitics".to_owned()))
        );
        let with_country_tag = set_hashtags(&[], &["cu".to_owned()]);
        assert_eq!(
            set_regions(&with_country_tag, &["CU".to_owned()]),
            Err(TagError::LabelHashtagConflict("CU".to_owned()))
        );
        let with_role_tag = set_hashtags(&[], &["snapshot".to_owned()]);
        assert_eq!(
            set_roles(&with_role_tag, &["snapshot".to_owned()]),
            Err(TagError::LabelHashtagConflict("snapshot".to_owned()))
        );

        // extract_taxonomy projection
        assert_eq!(
            extract_taxonomy(&tags),
            EntityTaxonomy {
                categories: vec!["boundary".to_owned()],
                topics: vec!["geopolitics".to_owned(), "infrastructure".to_owned()],
                regions: vec!["CU".to_owned(), "US".to_owned()],
                roles: vec!["snapshot".to_owned()],
                hashtags: vec!["cuba".to_owned(), "caribbean".to_owned()],
            }
        );
    }

    #[test]
    fn detects_snapshot_datasets_only_via_earthly_role_namespace() {
        let snap_tags = set_roles(&[], &["snapshot".to_owned()]).unwrap();
        let regular_tags = set_topics(&[], &["geopolitics".to_owned()]).unwrap();
        let hashtag_only_tags = set_hashtags(&[], &["snapshot".to_owned()]);

        assert!(is_snapshot_dataset(&snap_tags));
        assert!(!is_snapshot_dataset(&regular_tags));
        assert!(!is_snapshot_dataset(&hashtag_only_tags));
    }

    #[test]
    fn reads_replaces_and_clears_comment_step_anchor_tag() {
        let tags = set_comment_step_id(&[], Some(" day-14 "));
        assert_eq!(tags, vec![vec!["step".to_owned(), "day-14".to_owned()]]);
        assert_eq!(get_comment_step_id(&tags).as_deref(), Some("day-14"));

        let replaced = set_comment_step_id(&tags, Some("day-15"));
        assert_eq!(replaced, vec![vec!["step".to_owned(), "day-15".to_owned()]]);
        assert_eq!(get_comment_step_id(&replaced).as_deref(), Some("day-15"));

        let cleared = set_comment_step_id(&replaced, None);
        assert!(cleared.is_empty());
        assert_eq!(get_comment_step_id(&cleared), None);
    }
}
