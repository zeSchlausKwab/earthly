//! Wire & domain models and validators for kind 37528 (Time Map Event).
//!
//! A Time Map (`TIME_MAP_KIND = 37528`) is a parameterized replaceable event
//! carrying `modelVersion: "earthly/2"` and `version: 1` that embeds
//! chronological step metadata, EDTF/ISO-8601 timestamps, optional persistent
//! `baseLayers`, and Story-compatible Markdown briefings while heavy GeoJSON
//! lives in referenced kind-37515 Map snapshots.

use std::cmp::Ordering;
use std::collections::{BTreeMap, BTreeSet};

use earthly_spatial::Bounds;
use serde::{Deserialize, Serialize};

use crate::entities::{DomainError, RawNostrEvent};
use crate::kinds::{GEO_EVENT_KIND, MODEL_VERSION, TIME_MAP_KIND};
use crate::tags::{
    EntityTaxonomy, ImetaAttachment, get_bbox, get_context_refs, get_geohash, get_hashtags,
    get_images, get_labels, get_referenced_addresses, get_regions, get_roles, get_tag_value,
    get_topics,
};
use crate::temporal::{
    TemporalStep, TimeMapLanding, TimeMapStepQuery, compare_temporal_keys, is_valid_temporal_key,
    resolve_time_map_step, sort_time_map_steps,
};

/// Current `TimeMapContentV1.version` discriminator.
pub const TIME_MAP_CONTENT_VERSION: u8 = 1;

const MAX_LAYERS: usize = 256;
const MAX_LAYER_ID_LEN: usize = 128;
const MAX_FEATURE_IDS_PER_LAYER: usize = 10_000;
const MAX_FEATURE_ID_LEN: usize = 512;
const MAX_D_TAG_LEN: usize = 512;
const MAX_COLOR_LEN: usize = 64;

const STYLE_KEYS: &[&str] = &[
    "color",
    "fillColor",
    "strokeColor",
    "fillOpacity",
    "strokeOpacity",
    "strokeWidth",
    "radius",
    "lineDash",
    "arrowStart",
    "arrowEnd",
    "displayIcon",
    "fillPattern",
    "labelPlacement",
    "labelSpacingPx",
    "lineSymbol",
    "markerShape",
    "iconRotation",
];

const LINE_SYMBOL_KEYS: &[&str] = &["icon", "spacingPx", "side", "alternateIcon", "size"];

const fn default_true() -> bool {
    true
}

const fn default_opacity_multiplier() -> f64 {
    1.0
}

/// Camera pose used by `TimeMapContentV1.initialView` and `TimeMapStepV1.camera`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapPresentationCameraV1 {
    pub center: [f64; 2],
    pub zoom: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bearing: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pitch: Option<f64>,
}

/// Render layer entry referenced by `TimeMapContentV1.baseLayers` or `TimeMapStepV1.layers`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapPresentationLayerV1 {
    pub id: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub feature_ids: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default = "default_opacity_multiplier")]
    pub opacity_multiplier: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<serde_json::Value>,
}

/// Sparse layer override patch shared by Story views and Time Map `baseLayerOverrides`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryViewLayerPatchV1 {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opacity_multiplier: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
}

/// A single chronological step inside a Time Map (`kind 37528`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeMapStepV1 {
    /// Stable local identifier (URL-safe slug/id) used by `?step=<id>` and `37517` `["step", id]`.
    pub id: String,
    /// ISO-8601 extended / EDTF-subset start timestamp: `[-]YYYY[-MM[-DD[THH:MM[:SS]Z]]]`.
    pub at: String,
    /// Optional end timestamp in the same grammar for multi-day/multi-year phases.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    /// Optional editorial label (e.g. `"Day 14 · Guantánamo Standoff"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    /// Step-specific kind-37515 snapshot layer(s), rendered above `baseLayers`.
    pub layers: Vec<MapPresentationLayerV1>,
    /// Optional sparse overrides for `baseLayers` ids on this step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_layer_overrides: Option<BTreeMap<String, StoryViewLayerPatchV1>>,
    /// Optional camera override for this step.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub camera: Option<MapPresentationCameraV1>,
    /// Story-compatible Markdown briefing for this step.
    pub content: String,
}

impl TemporalStep for TimeMapStepV1 {
    fn step_id(&self) -> &str {
        &self.id
    }

    fn step_at(&self) -> &str {
        &self.at
    }
}

/// Wire JSON `content` payload for kind-37528 Time Map events (`TimeMapContentV1`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeMapContentV1 {
    pub model_version: String,
    pub version: u8,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub image: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_landing: Option<TimeMapLanding>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_view: Option<MapPresentationCameraV1>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_layers: Option<Vec<MapPresentationLayerV1>>,
    pub steps: Vec<TimeMapStepV1>,
}

/// Parsed canonical coordinate for a presentation layer source (`37515` or `37528`).
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ParsedPresentationSource {
    pub kind: u16,
    pub pubkey: String,
    pub identifier: String,
    pub coordinate: String,
}

/// Kind 37528 — Time Map entity parsed from a `RawNostrEvent`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeMap {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub slug: Option<String>,
    pub created_at: u64,
    pub content: TimeMapContentV1,
    pub bbox: Option<Bounds>,
    pub geohash: Option<String>,
    pub referenced_addresses: Vec<String>,
    pub context_refs: Vec<String>,
    pub hashtags: Vec<String>,
    pub labels: Vec<String>,
    pub topics: Vec<String>,
    pub regions: Vec<String>,
    pub roles: Vec<String>,
    pub images: Vec<ImetaAttachment>,
}

impl TimeMap {
    /// Parse a kind-37528 Time Map event, enforcing `d` tag, `modelVersion: "earthly/2"`,
    /// `version: 1`, and full `TimeMapContentV1` structural + EDTF calendar validation.
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != TIME_MAP_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: TIME_MAP_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        if !event.has_current_model_version() {
            return Err(DomainError::UnsupportedModelVersion);
        }
        let content = parse_time_map_content(&event.content).ok_or_else(|| {
            DomainError::InvalidContent("content must be a valid TimeMapContentV1".to_owned())
        })?;
        let slug = get_tag_value(&event.tags, "slug")
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            slug,
            created_at: event.created_at,
            content,
            bbox: get_bbox(&event.tags),
            geohash: get_geohash(&event.tags).map(str::to_owned),
            referenced_addresses: get_referenced_addresses(&event.tags),
            context_refs: get_context_refs(&event.tags),
            hashtags: get_hashtags(&event.tags),
            labels: get_labels(&event.tags),
            topics: get_topics(&event.tags),
            regions: get_regions(&event.tags),
            roles: get_roles(&event.tags),
            images: get_images(&event.tags),
        })
    }

    pub fn coordinate(&self) -> String {
        format!("{TIME_MAP_KIND}:{}:{}", self.pubkey, self.d_tag)
    }

    pub fn default_landing(&self) -> TimeMapLanding {
        self.content.default_landing.unwrap_or_default()
    }

    pub fn sorted_steps(&self) -> Vec<TimeMapStepV1> {
        sort_time_map_steps(&self.content.steps)
    }

    pub fn resolve_step(&self, query: &TimeMapStepQuery) -> Option<&TimeMapStepV1> {
        resolve_time_map_step(&self.content.steps, query, self.default_landing())
    }

    pub fn taxonomy(&self) -> EntityTaxonomy {
        EntityTaxonomy {
            categories: self.labels.clone(),
            topics: self.topics.clone(),
            regions: self.regions.clone(),
            roles: self.roles.clone(),
            hashtags: self.hashtags.clone(),
        }
    }
}

/// Validates a bounded stable ASCII presentation identifier (`^[A-Za-z0-9][A-Za-z0-9._:-]*$`).
pub fn is_stable_presentation_id(value: &str) -> bool {
    let bytes = value.as_bytes();
    if bytes.is_empty() || bytes.len() > MAX_LAYER_ID_LEN {
        return false;
    }
    if !bytes[0].is_ascii_alphanumeric() {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

/// True for `"latest"`, `"first"`, or a valid ISO-8601/EDTF temporal key.
pub fn is_valid_time_map_at_target(value: &str) -> bool {
    value == "latest" || value == "first" || is_valid_temporal_key(value)
}

fn has_control_character(value: &str) -> bool {
    value.chars().any(|c| {
        let code = c as u32;
        code <= 31 || code == 127
    })
}

/// Parse and canonicalize an exact kind-37515 Map or kind-37528 Time Map
/// `kind:pubkey:d` coordinate.
pub fn parse_map_presentation_source(value: &str) -> Option<ParsedPresentationSource> {
    let (raw_kind, rest) = value.split_once(':')?;
    let kind = match raw_kind {
        "37515" => GEO_EVENT_KIND,
        "37528" => TIME_MAP_KIND,
        _ => return None,
    };
    let (pubkey, identifier) = rest.split_once(':')?;
    if pubkey.len() != 64 || !pubkey.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let id_chars = identifier.chars().count();
    if id_chars == 0 || id_chars > MAX_D_TAG_LEN || has_control_character(identifier) {
        return None;
    }
    let normalized_pubkey = pubkey.to_ascii_lowercase();
    let coordinate = format!("{kind}:{normalized_pubkey}:{identifier}");
    Some(ParsedPresentationSource {
        kind,
        pubkey: normalized_pubkey,
        identifier: identifier.to_owned(),
        coordinate,
    })
}

fn is_finite_in_range(value: &serde_json::Value, min: f64, max: f64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n >= min && n <= max)
}

fn is_finite_gt_zero_up_to(value: &serde_json::Value, max: f64) -> bool {
    value
        .as_f64()
        .is_some_and(|n| n.is_finite() && n > 0.0 && n <= max)
}

fn is_safe_color(value: &serde_json::Value) -> bool {
    let Some(s) = value.as_str() else {
        return false;
    };
    if s.is_empty() || s.len() > MAX_COLOR_LEN || s.trim() != s {
        return false;
    }
    if let Some(hex) = s.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    if s.len() <= 32 && s.bytes().all(|b| b.is_ascii_alphabetic()) {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    for prefix in ["rgb(", "rgba(", "hsl(", "hsla("] {
        if let Some(inner) = lower.strip_prefix(prefix).and_then(|v| v.strip_suffix(')')) {
            return !inner.is_empty()
                && inner.bytes().all(|b| {
                    b.is_ascii_digit()
                        || matches!(b, b'.' | b',' | b'%' | b'+' | b'-' | b' ' | b'\t')
                });
        }
    }
    false
}

fn is_safe_display_icon(s: &str) -> bool {
    if let Some(name) = s.strip_prefix("lucide:") {
        return !name.is_empty()
            && name.len() <= 64
            && name
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    }
    if let Some(shortcode) = s.strip_prefix("emoji:") {
        return !shortcode.is_empty()
            && shortcode.len() <= 64
            && shortcode
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'));
    }
    if let Some(sha) = s.strip_prefix("blossom:") {
        return sha.len() == 64
            && sha
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    }
    false
}

fn is_safe_line_symbol_icon(s: &str) -> bool {
    if is_safe_display_icon(s) {
        return true;
    }
    // Built-in line stamps are lowercase hyphenated slugs (e.g. "chevron", "tick", "barbed-wire").
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_valid_line_symbol(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj
        .keys()
        .any(|key| !LINE_SYMBOL_KEYS.contains(&key.as_str()))
    {
        return false;
    }
    let Some(icon) = obj.get("icon").and_then(|v| v.as_str()) else {
        return false;
    };
    if !is_safe_line_symbol_icon(icon) {
        return false;
    }
    if let Some(v) = obj.get("spacingPx") {
        if !is_finite_gt_zero_up_to(v, 2_048.0) {
            return false;
        }
    }
    if let Some(v) = obj.get("side") {
        if !matches!(v.as_str(), Some("center" | "left" | "right")) {
            return false;
        }
    }
    if let Some(v) = obj.get("alternateIcon") {
        if !v.as_str().is_some_and(is_safe_line_symbol_icon) {
            return false;
        }
    }
    if let Some(v) = obj.get("size") {
        if !is_finite_gt_zero_up_to(v, 128.0) {
            return false;
        }
    }
    true
}

fn is_valid_style_value(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.keys().any(|key| !STYLE_KEYS.contains(&key.as_str())) {
        return false;
    }
    for color_key in ["color", "fillColor", "strokeColor"] {
        if let Some(v) = obj.get(color_key) {
            if !is_safe_color(v) {
                return false;
            }
        }
    }
    for opacity_key in ["fillOpacity", "strokeOpacity"] {
        if let Some(v) = obj.get(opacity_key) {
            if !is_finite_in_range(v, 0.0, 1.0) {
                return false;
            }
        }
    }
    if let Some(v) = obj.get("strokeWidth") {
        if !is_finite_gt_zero_up_to(v, 64.0) {
            return false;
        }
    }
    if let Some(v) = obj.get("radius") {
        if !is_finite_gt_zero_up_to(v, 128.0) {
            return false;
        }
    }
    if let Some(v) = obj.get("lineDash") {
        if !matches!(v.as_str(), Some("solid" | "dashed" | "dotted")) {
            return false;
        }
    }
    for arrow_key in ["arrowStart", "arrowEnd"] {
        if let Some(v) = obj.get(arrow_key) {
            if !v.is_boolean() {
                return false;
            }
        }
    }
    if let Some(v) = obj.get("displayIcon") {
        if !v.as_str().is_some_and(is_safe_display_icon) {
            return false;
        }
    }
    if let Some(v) = obj.get("fillPattern") {
        if !matches!(v.as_str(), Some("solid" | "hatch" | "crosshatch" | "dots")) {
            return false;
        }
    }
    if let Some(v) = obj.get("labelPlacement") {
        if !matches!(v.as_str(), Some("centroid" | "line")) {
            return false;
        }
    }
    if let Some(v) = obj.get("labelSpacingPx") {
        if !is_finite_gt_zero_up_to(v, 4_096.0) {
            return false;
        }
    }
    if let Some(v) = obj.get("lineSymbol") {
        if !is_valid_line_symbol(v) {
            return false;
        }
    }
    if let Some(v) = obj.get("markerShape") {
        if !matches!(v.as_str(), Some("circle" | "square" | "rect" | "none")) {
            return false;
        }
    }
    if let Some(v) = obj.get("iconRotation") {
        if !is_finite_in_range(v, -360.0, 360.0) {
            return false;
        }
    }
    true
}

fn is_valid_camera_value(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    let Some(center) = obj.get("center").and_then(|v| v.as_array()) else {
        return false;
    };
    if center.len() != 2
        || !is_finite_in_range(&center[0], -180.0, 180.0)
        || !is_finite_in_range(&center[1], -90.0, 90.0)
    {
        return false;
    }
    let Some(zoom) = obj.get("zoom") else {
        return false;
    };
    if !is_finite_in_range(zoom, 0.0, 24.0) {
        return false;
    }
    if let Some(bearing) = obj.get("bearing") {
        if !is_finite_in_range(bearing, -180.0, 180.0) {
            return false;
        }
    }
    if let Some(pitch) = obj.get("pitch") {
        if !is_finite_in_range(pitch, 0.0, 85.0) {
            return false;
        }
    }
    true
}

fn is_valid_feature_ids_value(value: &serde_json::Value) -> bool {
    let Some(arr) = value.as_array() else {
        return false;
    };
    if arr.len() > MAX_FEATURE_IDS_PER_LAYER {
        return false;
    }
    let mut seen = BTreeSet::new();
    for item in arr {
        let Some(fid) = item.as_str() else {
            return false;
        };
        let char_count = fid.chars().count();
        if char_count == 0 || char_count > MAX_FEATURE_ID_LEN || has_control_character(fid) {
            return false;
        }
        if !seen.insert(fid) {
            return false;
        }
    }
    true
}

fn is_valid_time_map_layer_value(value: &serde_json::Value) -> Option<&str> {
    let obj = value.as_object()?;
    let id = obj.get("id")?.as_str()?;
    if !is_stable_presentation_id(id) {
        return None;
    }
    // Time Map own base/step layers must reference published kind-37515 Maps.
    let source = obj.get("source")?.as_str()?;
    let parsed_source = parse_map_presentation_source(source)?;
    if parsed_source.kind != GEO_EVENT_KIND {
        return None;
    }
    if let Some(feature_ids) = obj.get("featureIds") {
        if !is_valid_feature_ids_value(feature_ids) {
            return None;
        }
    }
    // `at` and `step` are only permitted on kind-37528 layers inside Stories, not on 37515 layers.
    if obj.contains_key("at") || obj.contains_key("step") {
        return None;
    }
    if let Some(visible) = obj.get("visible") {
        if !visible.is_boolean() {
            return None;
        }
    }
    if let Some(opacity) = obj.get("opacityMultiplier") {
        if !is_finite_in_range(opacity, 0.0, 1.0) {
            return None;
        }
    }
    if let Some(style) = obj.get("style") {
        if !is_valid_style_value(style) {
            return None;
        }
    }
    Some(id)
}

fn is_valid_time_map_layers_array(value: &serde_json::Value) -> bool {
    let Some(arr) = value.as_array() else {
        return false;
    };
    if arr.len() > MAX_LAYERS {
        return false;
    }
    let mut seen_ids = BTreeSet::new();
    for layer in arr {
        let Some(id) = is_valid_time_map_layer_value(layer) else {
            return false;
        };
        if !seen_ids.insert(id) {
            return false;
        }
    }
    true
}

fn is_valid_layer_patch_value(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if let Some(visible) = obj.get("visible") {
        if !visible.is_boolean() {
            return false;
        }
    }
    if let Some(opacity) = obj.get("opacityMultiplier") {
        if !is_finite_in_range(opacity, 0.0, 1.0) {
            return false;
        }
    }
    if let Some(style) = obj.get("style") {
        if !is_valid_style_value(style) {
            return false;
        }
    }
    if let Some(at) = obj.get("at") {
        if !at.as_str().is_some_and(is_valid_time_map_at_target) {
            return false;
        }
    }
    if let Some(step) = obj.get("step") {
        if !step.as_str().is_some_and(is_stable_presentation_id) {
            return false;
        }
    }
    true
}

fn is_valid_base_layer_overrides_value(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    for (layer_id, raw_patch) in obj {
        if !is_stable_presentation_id(layer_id) || !is_valid_layer_patch_value(raw_patch) {
            return false;
        }
    }
    true
}

fn is_valid_time_map_step_value(value: &serde_json::Value) -> Option<&str> {
    let obj = value.as_object()?;
    let id = obj.get("id")?.as_str()?;
    if !is_stable_presentation_id(id) {
        return None;
    }
    let at = obj.get("at")?.as_str()?;
    if !is_valid_temporal_key(at) {
        return None;
    }
    if let Some(end_val) = obj.get("end") {
        let end = end_val.as_str()?;
        if !is_valid_temporal_key(end) || compare_temporal_keys(at, end) == Ordering::Greater {
            return None;
        }
    }
    if let Some(label) = obj.get("label") {
        if !label.is_string() {
            return None;
        }
    }
    let layers = obj.get("layers")?;
    if !is_valid_time_map_layers_array(layers) {
        return None;
    }
    if let Some(overrides) = obj.get("baseLayerOverrides") {
        if !is_valid_base_layer_overrides_value(overrides) {
            return None;
        }
    }
    if let Some(camera) = obj.get("camera") {
        if !is_valid_camera_value(camera) {
            return None;
        }
    }
    if !obj.get("content").is_some_and(serde_json::Value::is_string) {
        return None;
    }
    Some(id)
}

/// Pure structural validator for `TimeMapContentV1`. Never panics.
pub fn is_valid_time_map_content(value: &serde_json::Value) -> bool {
    let Some(obj) = value.as_object() else {
        return false;
    };
    if obj.get("modelVersion").and_then(|v| v.as_str()) != Some(MODEL_VERSION) {
        return false;
    }
    if obj.get("version").and_then(|v| v.as_u64()) != Some(u64::from(TIME_MAP_CONTENT_VERSION)) {
        return false;
    }
    if !obj.get("title").is_some_and(serde_json::Value::is_string) {
        return false;
    }
    if let Some(summary) = obj.get("summary") {
        if !summary.is_string() {
            return false;
        }
    }
    if let Some(image) = obj.get("image") {
        if !image.is_string() {
            return false;
        }
    }
    if let Some(landing) = obj.get("defaultLanding") {
        if !matches!(landing.as_str(), Some("latest" | "first")) {
            return false;
        }
    }
    if let Some(initial_view) = obj.get("initialView") {
        if !is_valid_camera_value(initial_view) {
            return false;
        }
    }
    if let Some(base_layers) = obj.get("baseLayers") {
        if !is_valid_time_map_layers_array(base_layers) {
            return false;
        }
    }
    let Some(steps) = obj.get("steps").and_then(|v| v.as_array()) else {
        return false;
    };
    let mut seen_step_ids = BTreeSet::new();
    for step in steps {
        let Some(step_id) = is_valid_time_map_step_value(step) else {
            return false;
        };
        if !seen_step_ids.insert(step_id) {
            return false;
        }
    }
    true
}

/// Parse a raw JSON string into a validated `TimeMapContentV1`, or `None`. Never panics.
pub fn parse_time_map_content(raw: &str) -> Option<TimeMapContentV1> {
    let value: serde_json::Value = serde_json::from_str(raw).ok()?;
    if !is_valid_time_map_content(&value) {
        return None;
    }
    serde_json::from_value(value).ok()
}

/// Non-throwing Time Map event guard (`SPEC-03`).
///
/// True only for a well-formed kind-37528 event that carries a non-empty `d` tag,
/// declares `modelVersion: "earthly/2"`, AND parses to a valid `TimeMapContentV1`.
pub fn is_time_map(event: &RawNostrEvent) -> bool {
    if event.kind != TIME_MAP_KIND {
        return false;
    }
    if event.d_tag().is_none() {
        return false;
    }
    if !event.has_current_model_version() {
        return false;
    }
    parse_time_map_content(&event.content).is_some()
}

/// Collect canonical deduplicated kind-37515 layer coordinates referenced by
/// `baseLayers` and all `steps[].layers` in deterministic first-seen order.
pub fn collect_time_map_layer_addresses(content: &TimeMapContentV1) -> Vec<String> {
    let mut seen = BTreeSet::new();
    let mut coords = Vec::new();

    let mut push = |source: &str| {
        if let Some(parsed) = parse_map_presentation_source(source) {
            if seen.insert(parsed.coordinate.clone()) {
                coords.push(parsed.coordinate);
            }
        }
    };

    if let Some(base_layers) = &content.base_layers {
        for layer in base_layers {
            push(&layer.source);
        }
    }
    for step in &content.steps {
        for layer in &step.layers {
            push(&layer.source);
        }
    }
    coords
}

fn merge_style_override(
    base: Option<&serde_json::Value>,
    patch: Option<&serde_json::Value>,
) -> Option<serde_json::Value> {
    match (base, patch) {
        (Some(serde_json::Value::Object(base_map)), Some(serde_json::Value::Object(patch_map))) => {
            let mut merged = base_map.clone();
            for (k, v) in patch_map {
                merged.insert(k.clone(), v.clone());
            }
            Some(serde_json::Value::Object(merged))
        }
        (_, Some(override_val)) => Some(override_val.clone()),
        (Some(base_val), None) => Some(base_val.clone()),
        (None, None) => None,
    }
}

fn unique_composed_layer_id(
    preferred_id: &str,
    step_id: Option<&str>,
    used_ids: &mut BTreeSet<String>,
) -> String {
    if used_ids.insert(preferred_id.to_owned()) {
        return preferred_id.to_owned();
    }
    if let Some(sid) = step_id {
        let scoped = format!("{sid}:{preferred_id}");
        if used_ids.insert(scoped.clone()) {
            return scoped;
        }
    }
    let mut suffix = 2usize;
    loop {
        let candidate = format!("{preferred_id}-{suffix}");
        if used_ids.insert(candidate.clone()) {
            return candidate;
        }
        suffix += 1;
    }
}

/// Compile the effective layer stack for a single Time Map step: persistent
/// `baseLayers` with `step.base_layer_overrides` applied (shallow-merging style
/// keys), followed by `step.layers` with deterministic layer-id disambiguation.
pub fn compose_step_layers(
    content: &TimeMapContentV1,
    step: &TimeMapStepV1,
) -> Vec<MapPresentationLayerV1> {
    let mut used_ids = BTreeSet::new();
    let mut effective = Vec::new();
    if let Some(base_layers) = &content.base_layers {
        for layer in base_layers {
            let mut next = layer.clone();
            next.id = unique_composed_layer_id(&layer.id, None, &mut used_ids);
            if let Some(patch) = step
                .base_layer_overrides
                .as_ref()
                .and_then(|overrides| overrides.get(&layer.id))
            {
                if let Some(visible) = patch.visible {
                    next.visible = visible;
                }
                if let Some(opacity) = patch.opacity_multiplier {
                    next.opacity_multiplier = opacity;
                }
                next.style = merge_style_override(layer.style.as_ref(), patch.style.as_ref());
            }
            effective.push(next);
        }
    }
    for layer in &step.layers {
        let mut next = layer.clone();
        next.id = unique_composed_layer_id(&layer.id, Some(&step.id), &mut used_ids);
        effective.push(next);
    }
    effective
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tags::{set_hashtags, set_labels, set_regions, set_roles, set_topics};

    fn author() -> String {
        "a".repeat(64)
    }

    fn base_map_coord() -> String {
        format!("{GEO_EVENT_KIND}:{}:cuba-base", author())
    }

    fn snap_jan_coord() -> String {
        format!("{GEO_EVENT_KIND}:{}:cuba-2026-01-03", author())
    }

    fn snap_dec_coord() -> String {
        format!("{GEO_EVENT_KIND}:{}:cuba-2026-12-27", author())
    }

    fn sample_content() -> TimeMapContentV1 {
        TimeMapContentV1 {
            model_version: MODEL_VERSION.to_owned(),
            version: TIME_MAP_CONTENT_VERSION,
            title: "Cuba Crisis 2026".to_owned(),
            summary: Some("Daily situational timeline across the Caribbean.".to_owned()),
            image: Some("https://cdn.example/cuba-cover.jpg".to_owned()),
            default_landing: Some(TimeMapLanding::Latest),
            initial_view: Some(MapPresentationCameraV1 {
                center: [-79.5, 21.5],
                zoom: 5.5,
                bearing: None,
                pitch: None,
            }),
            base_layers: Some(vec![MapPresentationLayerV1 {
                id: "base-grid".to_owned(),
                source: base_map_coord(),
                feature_ids: None,
                at: None,
                step: None,
                visible: true,
                opacity_multiplier: 0.85,
                style: None,
            }]),
            steps: vec![
                TimeMapStepV1 {
                    id: "day-14".to_owned(),
                    at: "2026-12-27".to_owned(),
                    end: None,
                    label: Some("Day 14 · Guantánamo Standoff".to_owned()),
                    layers: vec![MapPresentationLayerV1 {
                        id: "snap-dec".to_owned(),
                        source: snap_dec_coord(),
                        feature_ids: None,
                        at: None,
                        step: None,
                        visible: true,
                        opacity_multiplier: 1.0,
                        style: None,
                    }],
                    base_layer_overrides: Some(BTreeMap::from([(
                        "base-grid".to_owned(),
                        StoryViewLayerPatchV1 {
                            opacity_multiplier: Some(0.4),
                            ..Default::default()
                        },
                    )])),
                    camera: Some(MapPresentationCameraV1 {
                        center: [-75.1, 19.9],
                        zoom: 8.0,
                        bearing: None,
                        pitch: None,
                    }),
                    content: "Briefing update for Day 14.".to_owned(),
                },
                TimeMapStepV1 {
                    id: "caracas-raid".to_owned(),
                    at: "2026-01-03".to_owned(),
                    end: Some("2026-01-05".to_owned()),
                    label: Some("Caracas Opening Phase".to_owned()),
                    layers: vec![MapPresentationLayerV1 {
                        id: "snap-jan".to_owned(),
                        source: snap_jan_coord(),
                        feature_ids: None,
                        at: None,
                        step: None,
                        visible: true,
                        opacity_multiplier: 1.0,
                        style: None,
                    }],
                    base_layer_overrides: None,
                    camera: None,
                    content: "Initial buildup.".to_owned(),
                },
            ],
        }
    }

    fn make_time_map_event(content: &serde_json::Value) -> RawNostrEvent {
        let mut tags = vec![
            vec!["d".to_owned(), "cuba-crisis-2026".to_owned()],
            vec!["slug".to_owned(), "cuba-crisis-2026".to_owned()],
            vec!["bbox".to_owned(), "-85,19,-74,24".to_owned()],
            vec!["a".to_owned(), base_map_coord()],
            vec!["a".to_owned(), snap_jan_coord()],
            vec!["a".to_owned(), snap_dec_coord()],
        ];
        tags = set_labels(&tags, &["boundary".to_owned()]).unwrap();
        tags = set_topics(
            &tags,
            &[
                "geopolitics".to_owned(),
                "osint".to_owned(),
                "energy".to_owned(),
            ],
        )
        .unwrap();
        tags = set_regions(&tags, &["cu".to_owned(), "us".to_owned(), "ve".to_owned()]).unwrap();
        tags = set_roles(&tags, &[]).unwrap();
        tags = set_hashtags(
            &tags,
            &[
                "#Cuba".to_owned(),
                "Caribbean Sea".to_owned(),
                "osint".to_owned(),
            ],
        );

        RawNostrEvent {
            id: "1".repeat(64),
            pubkey: author(),
            created_at: 1_798_329_600,
            kind: TIME_MAP_KIND,
            tags,
            content: content.to_string(),
        }
    }

    #[test]
    fn validates_and_parses_time_map_content_and_event() {
        let content_val = serde_json::to_value(sample_content()).unwrap();
        let event = make_time_map_event(&content_val);

        assert!(is_time_map(&event));
        let parsed = TimeMap::parse(&event).unwrap();
        assert_eq!(parsed.d_tag, "cuba-crisis-2026");
        assert_eq!(parsed.slug.as_deref(), Some("cuba-crisis-2026"));
        assert_eq!(
            parsed.coordinate(),
            format!("37528:{}:cuba-crisis-2026", author())
        );
        assert_eq!(parsed.default_landing(), TimeMapLanding::Latest);
        assert_eq!(
            parsed
                .sorted_steps()
                .iter()
                .map(|s| s.id.as_str())
                .collect::<Vec<_>>(),
            vec!["caracas-raid", "day-14"]
        );
        assert_eq!(
            parsed
                .resolve_step(&TimeMapStepQuery::default())
                .map(|s| s.id.as_str()),
            Some("day-14")
        );
        assert_eq!(
            parsed
                .resolve_step(&TimeMapStepQuery {
                    at: Some("2026-01".to_owned()),
                    step: None,
                })
                .map(|s| s.id.as_str()),
            Some("caracas-raid")
        );
        assert_eq!(parsed.topics, vec!["geopolitics", "osint", "energy"]);
        assert_eq!(parsed.regions, vec!["CU", "US", "VE"]);
        assert_eq!(parsed.hashtags, vec!["cuba", "caribbean-sea"]);
        assert_eq!(
            collect_time_map_layer_addresses(&parsed.content),
            vec![base_map_coord(), snap_dec_coord(), snap_jan_coord()]
        );

        // Verify baseLayerOverrides style shallow-merge and colliding layer id disambiguation
        let mut content_with_style = parsed.content.clone();
        content_with_style.base_layers.as_mut().unwrap()[0].style =
            Some(serde_json::json!({ "strokeColor": "#224466" }));
        let mut day14 = content_with_style.steps[0].clone();
        day14
            .base_layer_overrides
            .as_mut()
            .unwrap()
            .get_mut("base-grid")
            .unwrap()
            .style = Some(serde_json::json!({ "strokeWidth": 4 }));
        day14.layers.push(MapPresentationLayerV1 {
            id: "base-grid".to_owned(),
            source: snap_jan_coord(),
            feature_ids: None,
            at: None,
            step: None,
            visible: true,
            opacity_multiplier: 0.5,
            style: None,
        });

        let composed = compose_step_layers(&content_with_style, &day14);
        assert_eq!(composed.len(), 3);
        assert_eq!(composed[0].id, "base-grid");
        assert!((composed[0].opacity_multiplier - 0.4).abs() < 1e-9);
        assert_eq!(
            composed[0].style,
            Some(serde_json::json!({ "strokeColor": "#224466", "strokeWidth": 4 }))
        );
        assert_eq!(composed[1].id, "snap-dec");
        assert_eq!(composed[2].id, "day-14:base-grid");
    }

    #[test]
    fn rejects_malformed_stale_invalid_date_and_nested_time_maps_without_panicking() {
        let valid_val = serde_json::to_value(sample_content()).unwrap();
        let valid = make_time_map_event(&valid_val);

        // Wrong kind
        let mut wrong_kind = valid.clone();
        wrong_kind.kind = crate::kinds::ARTICLE_KIND;
        assert!(!is_time_map(&wrong_kind));
        assert!(matches!(
            TimeMap::parse(&wrong_kind),
            Err(DomainError::UnexpectedKind { .. })
        ));

        // Missing or empty d tag
        let mut no_d = valid.clone();
        no_d.tags.retain(|t| t.first().map(String::as_str) != Some("d"));
        assert!(!is_time_map(&no_d));

        let mut empty_d = valid.clone();
        empty_d.tags = vec![vec!["d".to_owned(), String::new()]];
        assert!(!is_time_map(&empty_d));

        // Malformed JSON
        let mut bad_json = valid.clone();
        bad_json.content = "{not-json".to_owned();
        assert!(!is_time_map(&bad_json));

        // Stale modelVersion
        let mut stale_mv = valid_val.clone();
        stale_mv["modelVersion"] = serde_json::json!("earthly/1");
        assert!(!is_valid_time_map_content(&stale_mv));
        assert!(!is_time_map(&make_time_map_event(&stale_mv)));

        // Unsupported version
        let mut bad_ver = valid_val.clone();
        bad_ver["version"] = serde_json::json!(2);
        assert!(!is_valid_time_map_content(&bad_ver));

        // Invalid calendar date (Feb 30)
        let mut feb30 = valid_val.clone();
        feb30["steps"][0]["at"] = serde_json::json!("2026-02-30");
        assert!(!is_valid_time_map_content(&feb30));

        // end earlier than at
        let mut bad_range = valid_val.clone();
        bad_range["steps"][0]["at"] = serde_json::json!("2026-12-27");
        bad_range["steps"][0]["end"] = serde_json::json!("2026-12-20");
        assert!(!is_valid_time_map_content(&bad_range));

        // Duplicate step ids
        let mut dup_step = valid_val.clone();
        dup_step["steps"][1]["id"] = dup_step["steps"][0]["id"].clone();
        assert!(!is_valid_time_map_content(&dup_step));

        // Nested kind-37528 inside Time Map baseLayers is rejected
        let mut nested_tm = valid_val.clone();
        nested_tm["baseLayers"][0]["source"] =
            serde_json::json!(format!("{TIME_MAP_KIND}:{}:nested", author()));
        assert!(!is_valid_time_map_content(&nested_tm));

        // Invalid defaultLanding
        let mut bad_landing = valid_val.clone();
        bad_landing["defaultLanding"] = serde_json::json!("newest");
        assert!(!is_valid_time_map_content(&bad_landing));

        // Invalid camera zoom
        let mut bad_cam = valid_val;
        bad_cam["initialView"]["zoom"] = serde_json::json!(30);
        assert!(!is_valid_time_map_content(&bad_cam));
    }
}
