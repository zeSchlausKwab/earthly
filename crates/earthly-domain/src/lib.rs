//! Canonical Earthly Nostr v2 domain models, tag seams, drafts, and presentation types.
//!
//! Compiles to both native targets and `wasm32-unknown-unknown` so Flutter,
//! desktop, CLIs, and the Web app share one authoritative specification
//! (`SPEC.md` + `docs/MAP-WITH-A-MARGIN-SPEC.md`).

pub mod draft;
pub mod entities;
pub mod kinds;
pub mod presentation;
pub mod tags;
pub mod temporal;
pub mod time_map;

pub use draft::{
    AuthoringIntent, LocalDraftRecord, ProposalDiffSummary, PublishAudience,
    diff_feature_collections,
};
pub use entities::{
    AtlasGroup, BlobReference, BlobScope, DomainError, GeoComment, GeoEditProposal,
    GovernanceMode, LiveBeacon, MapCallout, MapDataset, ProposalStatus, RawNostrEvent,
    StoryArticle, TemporalSighting,
};
pub use kinds::*;
pub use presentation::{FeatureStyleProperties, MapPresentationV1};
pub use tags::{
    CONTROLLED_LABEL_NAMESPACES, EARTHLY_LABEL_NAMESPACE, EARTHLY_ROLE_NAMESPACE,
    EARTHLY_ROLE_VOCAB, EARTHLY_TOPIC_NAMESPACE, EARTHLY_TOPIC_VOCAB, EntityTaxonomy,
    FEATURE_CATEGORY_VOCAB, ISO_COUNTRY_NAMESPACE, ImetaAttachment, MAX_HASHTAG_LENGTH, TagError,
    drop_expired, encode_geohash, extract_taxonomy, geohash_prefixes, get_bbox,
    get_comment_step_id, get_context_refs, get_expiration, get_geohash, get_hashtags, get_images,
    get_labels, get_referenced_addresses, get_regions, get_roles, get_scoped_labels, get_tag_value,
    get_topics, is_expired, is_snapshot_dataset, normalize_hashtag, normalize_iso_country_code,
    parse_blob_references, set_bbox, set_comment_step_id, set_context_refs, set_geohash,
    set_hashtags, set_images, set_labels, set_referenced_addresses, set_regions, set_roles,
    set_schema_hash, set_scoped_labels, set_topics,
};
pub use temporal::{
    ParsedTemporalKey, TemporalPrecision, TemporalSortTuple, TemporalStep, TimeMapLanding,
    TimeMapStepQuery, compare_temporal_keys, format_temporal_key, format_temporal_range,
    is_leap_year, is_valid_temporal_key, parse_temporal_key, resolve_step_from_query,
    resolve_time_map_step, sort_time_map_steps,
};
pub use time_map::{
    MapPresentationCameraV1, MapPresentationLayerV1, ParsedPresentationSource,
    StoryViewLayerPatchV1, TIME_MAP_CONTENT_VERSION, TimeMap, TimeMapContentV1, TimeMapStepV1,
    collect_time_map_layer_addresses, compose_step_layers, is_stable_presentation_id, is_time_map,
    is_valid_time_map_at_target, is_valid_time_map_content, parse_map_presentation_source,
    parse_time_map_content,
};
