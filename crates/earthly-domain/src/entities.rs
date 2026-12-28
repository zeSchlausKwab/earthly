//! Strongly typed Earthly Nostr v2 entity parsers and models (`SPEC.md`).

use earthly_spatial::Bounds;
use serde::{Deserialize, Serialize};
use thiserror::Error;

use crate::kinds::*;
use crate::tags::{
    EntityTaxonomy, ImetaAttachment, extract_taxonomy, get_bbox, get_comment_step_id,
    get_context_refs, get_expiration, get_geohash, get_hashtags, get_images, get_labels,
    get_referenced_addresses, get_regions, get_roles, get_tag_value, get_topics,
    is_snapshot_dataset, parse_blob_references,
};

/// Transport-neutral Nostr event representation (usable on native & WASM without
/// tying `earthly-domain` to any specific relay or signer crate).
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub struct RawNostrEvent {
    pub id: String,
    pub pubkey: String,
    pub created_at: u64,
    pub kind: u16,
    pub tags: Vec<Vec<String>>,
    pub content: String,
}

impl RawNostrEvent {
    pub fn d_tag(&self) -> Option<&str> {
        get_tag_value(&self.tags, "d")
    }

    pub fn address_coordinate(&self) -> Option<String> {
        let d = self.d_tag()?;
        Some(format!("{}:{}:{d}", self.kind, self.pubkey))
    }

    /// Clean-break v2 discriminator check (SPEC §8). Never panics; returns false
    /// on invalid JSON or mismatched/absent `modelVersion`.
    pub fn has_current_model_version(&self) -> bool {
        let Ok(value) = serde_json::from_str::<serde_json::Value>(&self.content) else {
            return false;
        };
        value.get("modelVersion").and_then(|v| v.as_str()) == Some(MODEL_VERSION)
    }

    /// Extract the complete hybrid NIP-32 + `#t` taxonomy for this event.
    pub fn taxonomy(&self) -> EntityTaxonomy {
        extract_taxonomy(&self.tags)
    }

    /// True when this event carries `earthly:role` = `"snapshot"`.
    pub fn is_snapshot_dataset(&self) -> bool {
        is_snapshot_dataset(&self.tags)
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Error)]
pub enum DomainError {
    #[error("unexpected event kind {actual}, expected {expected}")]
    UnexpectedKind { expected: u16, actual: u16 },
    #[error("event is missing mandatory d tag")]
    MissingDTag,
    #[error("event failed earthly/2 modelVersion gate (legacy or malformed)")]
    UnsupportedModelVersion,
    #[error("invalid JSON content: {0}")]
    InvalidContent(String),
    #[error("missing required field: {0}")]
    MissingField(&'static str),
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BlobScope {
    Collection,
    Feature(String),
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BlobReference {
    pub scope: BlobScope,
    pub url: String,
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub mime: Option<String>,
}

/// Authored contextual card attached to a Feature (`Feature.properties["earthly:callouts"]`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapCallout {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    pub text: String,
    #[serde(default)]
    pub placement: Option<serde_json::Value>,
    #[serde(default)]
    pub media: Vec<serde_json::Value>,
}

/// Kind 37515 — GeoJSON Dataset (Map).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapDataset {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub name: Option<String>,
    pub description: Option<String>,
    pub feature_collection: serde_json::Value,
    pub bbox: Option<Bounds>,
    pub geohash: Option<String>,
    pub hashtags: Vec<String>,
    pub labels: Vec<String>,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub regions: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
    pub context_refs: Vec<String>,
    pub blobs: Vec<BlobReference>,
    pub checksum: Option<String>,
    pub version: Option<String>,
}

impl MapDataset {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != GEO_EVENT_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: GEO_EVENT_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        let raw_json: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        let fc = match raw_json.get("type").and_then(|v| v.as_str()) {
            Some("FeatureCollection") => raw_json,
            Some("Feature") => {
                let feat_name = raw_json
                    .get("properties")
                    .and_then(|p| p.get("name"))
                    .and_then(|v| v.as_str())
                    .map(str::to_owned);
                let mut wrapped = serde_json::json!({
                    "type": "FeatureCollection",
                    "features": [raw_json],
                });
                if let Some(n) = feat_name {
                    wrapped["name"] = serde_json::Value::String(n);
                }
                wrapped
            }
            _ => {
                return Err(DomainError::InvalidContent(
                    "content must be a GeoJSON FeatureCollection".to_owned(),
                ));
            }
        };
        let name = fc
            .get("name")
            .and_then(|v| v.as_str())
            .or_else(|| {
                fc.get("properties")
                    .and_then(|p| p.get("name"))
                    .and_then(|v| v.as_str())
            })
            .or_else(|| get_tag_value(&event.tags, "title"))
            .or_else(|| get_tag_value(&event.tags, "name"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let description = fc
            .get("description")
            .and_then(|v| v.as_str())
            .or_else(|| {
                fc.get("properties")
                    .and_then(|p| p.get("description"))
                    .and_then(|v| v.as_str())
            })
            .or_else(|| get_tag_value(&event.tags, "description"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            name,
            description,
            feature_collection: fc,
            bbox: get_bbox(&event.tags),
            geohash: get_geohash(&event.tags).map(str::to_owned),
            hashtags: get_hashtags(&event.tags),
            labels: get_labels(&event.tags),
            topics: get_topics(&event.tags),
            regions: get_regions(&event.tags),
            roles: get_roles(&event.tags),
            context_refs: get_context_refs(&event.tags),
            blobs: parse_blob_references(&event.tags),
            checksum: get_tag_value(&event.tags, "checksum").map(str::to_owned),
            version: get_tag_value(&event.tags, "v").map(str::to_owned),
        })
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

    /// True when this Map carries `earthly:role` = `"snapshot"` (Time Map child snapshot).
    pub fn is_snapshot(&self) -> bool {
        self.roles.iter().any(|role| role == "snapshot")
    }
}

/// Kind 37517 — NIP-22 threaded Geo Comment.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeoComment {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub text: String,
    pub geojson: Option<serde_json::Value>,
    pub root_address: Option<String>,
    pub root_kind: Option<u16>,
    pub parent_address: Option<String>,
    pub parent_kind: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step_id: Option<String>,
    pub bbox: Option<Bounds>,
}

impl GeoComment {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != GEO_COMMENT_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: GEO_COMMENT_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        let body: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        let text = body
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(DomainError::MissingField("text"))?
            .to_owned();

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            text,
            geojson: body.get("geojson").cloned(),
            root_address: get_tag_value(&event.tags, "A").map(str::to_owned),
            root_kind: get_tag_value(&event.tags, "K").and_then(|v| v.parse().ok()),
            parent_address: get_tag_value(&event.tags, "a").map(str::to_owned),
            parent_kind: get_tag_value(&event.tags, "k").and_then(|v| v.parse().ok()),
            step_id: get_comment_step_id(&event.tags),
            bbox: get_bbox(&event.tags),
        })
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GovernanceMode {
    #[default]
    Open,
    Schema,
    Closed,
}

/// Kind 37518 — Atlas / Group (v2 slimmed, `modelVersion = "earthly/2"`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AtlasGroup {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub name: String,
    pub description: Option<String>,
    pub image: Option<String>,
    pub governance: GovernanceMode,
    pub pinned_addresses: Vec<String>,
    pub context_refs: Vec<String>,
    pub hashtags: Vec<String>,
    pub labels: Vec<String>,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub regions: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
    pub schema_hash: Option<String>,
    pub schema_json: Option<String>,
    pub bbox: Option<Bounds>,
}

impl AtlasGroup {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != MAP_CONTEXT_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: MAP_CONTEXT_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        if !event.has_current_model_version() {
            return Err(DomainError::UnsupportedModelVersion);
        }
        let body: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        let name = body
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or(DomainError::MissingField("name"))?
            .to_owned();
        let governance = match body.get("governance").and_then(|v| v.as_str()) {
            Some("schema") => GovernanceMode::Schema,
            Some("closed") => GovernanceMode::Closed,
            _ => GovernanceMode::Open,
        };

        let image = body
            .get("image")
            .and_then(|v| v.as_str())
            .or_else(|| get_tag_value(&event.tags, "image"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| get_images(&event.tags).into_iter().next().map(|i| i.url));

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            name,
            description: body
                .get("description")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            image,
            governance,
            pinned_addresses: get_referenced_addresses(&event.tags),
            context_refs: get_context_refs(&event.tags),
            hashtags: get_hashtags(&event.tags),
            labels: get_labels(&event.tags),
            topics: get_topics(&event.tags),
            regions: get_regions(&event.tags),
            roles: get_roles(&event.tags),
            schema_hash: get_tag_value(&event.tags, "schema-hash").map(str::to_owned),
            schema_json: body
                .get("schema")
                .filter(|v| v.is_object())
                .and_then(|v| serde_json::to_string(v).ok()),
            bbox: get_bbox(&event.tags),
        })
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

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProposalStatus {
    #[default]
    Open,
    Applied,
    Closed,
    Draft,
}

impl ProposalStatus {
    pub fn from_status_kind(kind: u16) -> Option<Self> {
        match kind {
            PROPOSAL_STATUS_OPEN_KIND => Some(Self::Open),
            PROPOSAL_STATUS_APPLIED_KIND => Some(Self::Applied),
            PROPOSAL_STATUS_CLOSED_KIND => Some(Self::Closed),
            PROPOSAL_STATUS_DRAFT_KIND => Some(Self::Draft),
            _ => None,
        }
    }
}

/// Kind 37519 — Geo Edit Proposal (full replacement FeatureCollection).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeoEditProposal {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub target_address: String,
    pub target_owner: Option<String>,
    pub base_version: Option<String>,
    pub description: Option<String>,
    pub feature_collection: serde_json::Value,
    pub bbox: Option<Bounds>,
}

impl GeoEditProposal {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != GEO_EDIT_PROPOSAL_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: GEO_EDIT_PROPOSAL_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        let target_address = get_tag_value(&event.tags, "a")
            .ok_or(DomainError::MissingField("a"))?
            .to_owned();
        let fc: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        if fc.get("type").and_then(|v| v.as_str()) != Some("FeatureCollection") {
            return Err(DomainError::InvalidContent(
                "proposal content must be a GeoJSON FeatureCollection".to_owned(),
            ));
        }

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            target_address,
            target_owner: get_tag_value(&event.tags, "p").map(str::to_owned),
            base_version: get_tag_value(&event.tags, "base-version").map(str::to_owned),
            description: get_tag_value(&event.tags, "description").map(str::to_owned),
            feature_collection: fc,
            bbox: get_bbox(&event.tags),
        })
    }
}

/// Kind 37520 — Story / Article (`earthly/2`).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoryArticle {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub title: String,
    pub summary: Option<String>,
    pub image: Option<String>,
    pub published_at: u64,
    pub content: String,
    pub presentation: Option<serde_json::Value>,
    pub referenced_addresses: Vec<String>,
    pub hashtags: Vec<String>,
    pub labels: Vec<String>,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub regions: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
    pub bbox: Option<Bounds>,
}

impl StoryArticle {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != ARTICLE_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: ARTICLE_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        if !event.has_current_model_version() {
            return Err(DomainError::UnsupportedModelVersion);
        }
        let body: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        let title = body
            .get("title")
            .and_then(|v| v.as_str())
            .ok_or(DomainError::MissingField("title"))?
            .to_owned();
        let content = body
            .get("content")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_owned();
        let published_at = body
            .get("publishedAt")
            .and_then(|v| v.as_u64())
            .unwrap_or(event.created_at);

        let image = body
            .get("image")
            .and_then(|v| v.as_str())
            .or_else(|| get_tag_value(&event.tags, "image"))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .or_else(|| get_images(&event.tags).into_iter().next().map(|i| i.url));

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            title,
            summary: body
                .get("summary")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            image,
            published_at,
            content,
            presentation: body.get("presentation").cloned(),
            referenced_addresses: get_referenced_addresses(&event.tags),
            hashtags: get_hashtags(&event.tags),
            labels: get_labels(&event.tags),
            topics: get_topics(&event.tags),
            regions: get_regions(&event.tags),
            roles: get_roles(&event.tags),
            bbox: get_bbox(&event.tags),
        })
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

/// Kind 37521 — Live Beacon (`earthly/2` + NIP-40 expiration).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveBeacon {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub lon: f64,
    pub lat: f64,
    pub status: Option<String>,
    pub expires_at: Option<u64>,
    pub images: Vec<ImetaAttachment>,
    #[serde(default)]
    pub hashtags: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub regions: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
}

impl LiveBeacon {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != LIVE_BEACON_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: LIVE_BEACON_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        if !event.has_current_model_version() {
            return Err(DomainError::UnsupportedModelVersion);
        }
        let body: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        let (lon, lat) = extract_point_lon_lat(&body)?;

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            lon,
            lat,
            status: body
                .get("label")
                .or_else(|| body.get("status"))
                .or_else(|| body.get("note"))
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            expires_at: get_expiration(&event.tags),
            images: get_images(&event.tags),
            hashtags: get_hashtags(&event.tags),
            labels: get_labels(&event.tags),
            topics: get_topics(&event.tags),
            regions: get_regions(&event.tags),
            roles: get_roles(&event.tags),
        })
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

/// Kind 37522 — Temporal Sighting (`earthly/2` + NIP-52 start/end + NIP-40 expiry).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TemporalSighting {
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub created_at: u64,
    pub title: Option<String>,
    pub note: String,
    pub lon: f64,
    pub lat: f64,
    pub start: u64,
    pub end: Option<u64>,
    pub expires_at: Option<u64>,
    pub images: Vec<ImetaAttachment>,
    #[serde(default)]
    pub hashtags: Vec<String>,
    #[serde(default)]
    pub labels: Vec<String>,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default)]
    pub regions: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
}

impl TemporalSighting {
    pub fn parse(event: &RawNostrEvent) -> Result<Self, DomainError> {
        if event.kind != TEMPORAL_SIGHTING_KIND {
            return Err(DomainError::UnexpectedKind {
                expected: TEMPORAL_SIGHTING_KIND,
                actual: event.kind,
            });
        }
        let d_tag = event.d_tag().ok_or(DomainError::MissingDTag)?.to_owned();
        if !event.has_current_model_version() {
            return Err(DomainError::UnsupportedModelVersion);
        }
        let body: serde_json::Value = serde_json::from_str(&event.content)
            .map_err(|err| DomainError::InvalidContent(err.to_string()))?;
        let (lon, lat) = extract_point_lon_lat(&body)?;
        let start = body
            .get("start")
            .and_then(|v| v.as_u64())
            .unwrap_or(event.created_at);

        Ok(Self {
            event_id: event.id.clone(),
            pubkey: event.pubkey.clone(),
            d_tag,
            created_at: event.created_at,
            title: body
                .get("title")
                .and_then(|v| v.as_str())
                .map(str::to_owned),
            note: body
                .get("note")
                .or_else(|| body.get("description"))
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_owned(),
            lon,
            lat,
            start,
            end: body.get("end").and_then(|v| v.as_u64()),
            expires_at: get_expiration(&event.tags),
            images: get_images(&event.tags),
            hashtags: get_hashtags(&event.tags),
            labels: get_labels(&event.tags),
            topics: get_topics(&event.tags),
            regions: get_regions(&event.tags),
            roles: get_roles(&event.tags),
        })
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

/// Extracts `(lon, lat)` from either Earthly Web v2's GeoJSON Point payload
/// (`geometry: { type: "Point", coordinates: [lon, lat] }`) or flat `lon`/`lat`.
fn extract_point_lon_lat(body: &serde_json::Value) -> Result<(f64, f64), DomainError> {
    if let Some(coords) = body
        .get("geometry")
        .and_then(|g| g.get("coordinates"))
        .and_then(|c| c.as_array())
    {
        if coords.len() >= 2 {
            if let (Some(lon), Some(lat)) = (coords[0].as_f64(), coords[1].as_f64()) {
                return Ok((lon, lat));
            }
        }
    }
    let lon = body
        .get("lon")
        .or_else(|| body.get("longitude"))
        .and_then(|v| v.as_f64())
        .ok_or(DomainError::MissingField("lon"))?;
    let lat = body
        .get("lat")
        .or_else(|| body.get("latitude"))
        .and_then(|v| v.as_f64())
        .ok_or(DomainError::MissingField("lat"))?;
    Ok((lon, lat))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_break_drops_legacy_37518_without_model_version() {
        let legacy = RawNostrEvent {
            id: "legacy".to_owned(),
            pubkey: "a".repeat(64),
            created_at: 1000,
            kind: MAP_CONTEXT_KIND,
            tags: vec![vec!["d".to_owned(), "old-context".to_owned()]],
            content: r#"{"name":"Old Context","allowForeignAttachments":true}"#.to_owned(),
        };
        assert_eq!(
            AtlasGroup::parse(&legacy),
            Err(DomainError::UnsupportedModelVersion)
        );

        let v2 = RawNostrEvent {
            content: r#"{"modelVersion":"earthly/2","name":"Alpine Huts","governance":"schema"}"#
                .to_owned(),
            ..legacy
        };
        let group = AtlasGroup::parse(&v2).unwrap();
        assert_eq!(group.name, "Alpine Huts");
        assert_eq!(group.governance, GovernanceMode::Schema);
    }

    #[test]
    fn parses_story_and_falls_back_published_at_to_created_at() {
        let event = RawNostrEvent {
            id: "story1".to_owned(),
            pubkey: "b".repeat(64),
            created_at: 1_700_000_000,
            kind: ARTICLE_KIND,
            tags: vec![
                vec!["d".to_owned(), "danube-walk".to_owned()],
                vec!["a".to_owned(), format!("37515:{}:trail", "b".repeat(64))],
            ],
            content: r#"{"modelVersion":"earthly/2","title":"Danube Walk","content":"Hello"}"#
                .to_owned(),
        };
        let story = StoryArticle::parse(&event).unwrap();
        assert_eq!(story.published_at, 1_700_000_000);
        assert_eq!(story.referenced_addresses.len(), 1);
    }

    #[test]
    fn parses_web_geojson_sighting_beacon_and_title_tag_map() {
        let sighting_ev = RawNostrEvent {
            id: "sig1".to_owned(),
            pubkey: "c".repeat(64),
            created_at: 1_788_080_221,
            kind: TEMPORAL_SIGHTING_KIND,
            tags: vec![vec!["d".to_owned(), "concert".to_owned()]],
            content: r#"{"title":"Amanda Palmer concert","geometry":{"type":"Point","coordinates":[16.3713,48.1993]},"modelVersion":"earthly/2"}"#.to_owned(),
        };
        let sig = TemporalSighting::parse(&sighting_ev).unwrap();
        assert_eq!(sig.title.as_deref(), Some("Amanda Palmer concert"));
        assert!((sig.lon - 16.3713).abs() < 1e-6);

        let beacon_ev = RawNostrEvent {
            id: "bcn1".to_owned(),
            pubkey: "c".repeat(64),
            created_at: 1_790_848_738,
            kind: LIVE_BEACON_KIND,
            tags: vec![vec!["d".to_owned(), "live-1".to_owned()]],
            content: r#"{"status":"live","geometry":{"type":"Point","coordinates":[98.299,8.396]},"modelVersion":"earthly/2"}"#.to_owned(),
        };
        let bcn = LiveBeacon::parse(&beacon_ev).unwrap();
        assert!((bcn.lat - 8.396).abs() < 1e-6);

        let map_ev = RawNostrEvent {
            id: "map1".to_owned(),
            pubkey: "c".repeat(64),
            created_at: 1_791_720_218,
            kind: GEO_EVENT_KIND,
            tags: vec![
                vec!["d".to_owned(), "demo".to_owned()],
                vec!["title".to_owned(), "Earthly integration demo".to_owned()],
            ],
            content: r#"{"type":"FeatureCollection","features":[]}"#.to_owned(),
        };
        let ds = MapDataset::parse(&map_ev).unwrap();
        assert_eq!(ds.name.as_deref(), Some("Earthly integration demo"));
    }

    #[test]
    fn parses_step_anchored_time_map_comment_and_snapshot_dataset() {
        let author = "a".repeat(64);
        let tm_addr = format!("{TIME_MAP_KIND}:{author}:cuba-crisis-2026");
        let comment_ev = RawNostrEvent {
            id: "c1".to_owned(),
            pubkey: "e".repeat(64),
            created_at: 1_798_329_700,
            kind: GEO_COMMENT_KIND,
            tags: vec![
                vec!["d".to_owned(), "comment-1".to_owned()],
                vec!["K".to_owned(), TIME_MAP_KIND.to_string()],
                vec!["k".to_owned(), TIME_MAP_KIND.to_string()],
                vec!["A".to_owned(), tm_addr.clone()],
                vec!["a".to_owned(), tm_addr.clone()],
                vec!["step".to_owned(), "day-14".to_owned()],
            ],
            content: r#"{"text":"Ship positions updated at Guantanamo."}"#.to_owned(),
        };
        let comment = GeoComment::parse(&comment_ev).unwrap();
        assert_eq!(comment.root_kind, Some(TIME_MAP_KIND));
        assert!(is_allowed_comment_root_kind(comment.root_kind.unwrap()));
        assert_eq!(comment.root_address.as_deref(), Some(tm_addr.as_str()));
        assert_eq!(comment.step_id.as_deref(), Some("day-14"));

        let snap_map = RawNostrEvent {
            id: "m-snap".to_owned(),
            pubkey: author.clone(),
            created_at: 1_798_329_600,
            kind: GEO_EVENT_KIND,
            tags: vec![
                vec!["d".to_owned(), "cuba-2026-12-27".to_owned()],
                vec!["L".to_owned(), "earthly:role".to_owned()],
                vec!["l".to_owned(), "snapshot".to_owned(), "earthly:role".to_owned()],
                vec!["L".to_owned(), "earthly:topic".to_owned()],
                vec!["l".to_owned(), "geopolitics".to_owned(), "earthly:topic".to_owned()],
                vec!["L".to_owned(), "ISO-3166-1".to_owned()],
                vec!["l".to_owned(), "CU".to_owned(), "ISO-3166-1".to_owned()],
                vec!["t".to_owned(), "cuba".to_owned()],
                vec!["a".to_owned(), tm_addr],
            ],
            content: r#"{"type":"FeatureCollection","name":"Cuba Dec 27","features":[]}"#.to_owned(),
        };
        assert!(snap_map.is_snapshot_dataset());
        let ds = MapDataset::parse(&snap_map).unwrap();
        assert!(ds.is_snapshot());
        assert_eq!(ds.topics, vec!["geopolitics"]);
        assert_eq!(ds.regions, vec!["CU"]);
        assert_eq!(ds.roles, vec!["snapshot"]);
        assert_eq!(ds.hashtags, vec!["cuba"]);
        assert_eq!(ds.taxonomy(), snap_map.taxonomy());
    }
}
