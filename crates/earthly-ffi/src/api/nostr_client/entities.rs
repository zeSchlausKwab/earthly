//! Entity DTOs, naddr coordinate codecs, single/batch entity fetches,
//! discussions/proposals, social counts, author portfolios, and Inbox derivation.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use earthly_domain::{
    ARTICLE_KIND, AtlasGroup, BlobScope, GEO_COMMENT_KIND, GEO_EDIT_PROPOSAL_KIND, GEO_EVENT_KIND,
    GeoComment, GeoEditProposal, LIVE_BEACON_KIND, LiveBeacon, MAP_CONTEXT_KIND, MapDataset,
    PROPOSAL_STATUS_APPLIED_KIND, PROPOSAL_STATUS_CLOSED_KIND, PROPOSAL_STATUS_DRAFT_KIND,
    PROPOSAL_STATUS_OPEN_KIND, ProposalStatus, RawNostrEvent, StoryArticle, TEMPORAL_SIGHTING_KIND,
    TIME_MAP_KIND, TemporalSighting, TimeMap, diff_feature_collections, is_expired,
};
use nostr::nips::nip01::Coordinate;
use nostr::nips::nip19::{FromBech32, Nip19Coordinate, ToBech32};
use nostr::{Alphabet, Event, Filter, Kind, PublicKey, RelayUrl, SingleLetterTag};

use crate::api::relay_pool::{QuorumFetchOpts, fetch_events_quorum, shared_client_db_only};

#[cfg(test)]
use super::DEFAULT_EARTHLY_RELAY;
use super::blob_media::BlobRefDto;
use super::catalog::LiveRelayEventDto;
use super::profiles_relays::{ProfileMetadataDto, resolve_authors_outbox_write_relays};

#[derive(Clone, Debug)]
pub struct MapSummaryDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub title: String,
    pub description: Option<String>,
    pub feature_count: u32,
    pub size_bytes: u32,
    pub geojson: String,
    pub blob_refs: Vec<BlobRefDto>,
    pub west: Option<f64>,
    pub south: Option<f64>,
    pub east: Option<f64>,
    pub north: Option<f64>,
    pub hashtags: Vec<String>,
    pub labels: Vec<String>,
    pub context_refs: Vec<String>,
    pub created_at: u64,
    pub topics: Option<Vec<String>>,
    pub regions: Option<Vec<String>>,
    pub roles: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
pub struct StorySummaryDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub title: String,
    pub summary: Option<String>,
    pub image: Option<String>,
    pub content: String,
    pub presentation_json: Option<String>,
    pub referenced_addresses: Vec<String>,
    pub published_at: u64,
    pub hashtags: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub topics: Option<Vec<String>>,
    pub regions: Option<Vec<String>>,
    pub roles: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
pub struct TimeMapSummaryDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub slug: Option<String>,
    pub title: String,
    pub summary: Option<String>,
    pub image: Option<String>,
    pub content_json: String,
    pub tags_json: String,
    pub referenced_addresses: Vec<String>,
    pub context_refs: Vec<String>,
    pub hashtags: Vec<String>,
    pub labels: Vec<String>,
    pub topics: Vec<String>,
    pub regions: Vec<String>,
    pub roles: Vec<String>,
    pub west: Option<f64>,
    pub south: Option<f64>,
    pub east: Option<f64>,
    pub north: Option<f64>,
    pub created_at: u64,
}

#[derive(Clone, Debug)]
pub struct DecodedNaddrDto {
    pub kind: u16,
    pub pubkey: String,
    pub d_tag: String,
    pub address: String,
    pub feature_id: Option<String>,
    pub relays: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct GeoCommentDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub text: String,
    pub geojson: Option<String>,
    pub root_address: Option<String>,
    pub parent_address: Option<String>,
    pub parent_event_id: Option<String>,
    pub created_at: u64,
    pub step_id: Option<String>,
}

#[derive(Clone, Debug)]
pub struct GeoProposalDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub target_address: String,
    pub description: Option<String>,
    pub status: String,
    pub geojson: String,
    pub is_story_proposal: bool,
    pub proposed_markdown: Option<String>,
    pub added_count: u32,
    pub modified_count: u32,
    pub removed_count: u32,
    pub created_at: u64,
}

#[derive(Clone, Debug)]
pub struct EntitySocialCountsDto {
    pub address: String,
    pub reaction_count: u32,
    pub user_has_reacted: bool,
    pub user_reaction_event_id: Option<String>,
    pub zap_count: u32,
    pub zap_sats: u64,
}

#[derive(Clone, Debug)]
pub struct EntityDiscussionSnapshot {
    pub root_address: String,
    pub comments: Vec<GeoCommentDto>,
    pub proposals: Vec<GeoProposalDto>,
}

#[derive(Clone, Debug)]
pub struct AtlasSummaryDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub name: String,
    pub description: Option<String>,
    pub image: Option<String>,
    pub governance: String,
    pub pinned_addresses: Vec<String>,
    pub hashtags: Vec<String>,
    pub schema_hash: Option<String>,
    pub schema_json: Option<String>,
    pub created_at: u64,
    pub labels: Option<Vec<String>>,
    pub topics: Option<Vec<String>>,
    pub regions: Option<Vec<String>>,
    pub roles: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
pub struct SightingSummaryDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub title: Option<String>,
    pub note: String,
    pub lon: f64,
    pub lat: f64,
    pub image_url: Option<String>,
    pub start: u64,
    pub expires_at: Option<u64>,
    pub hashtags: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub topics: Option<Vec<String>>,
    pub regions: Option<Vec<String>>,
    pub roles: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
pub struct LiveBeaconDto {
    pub address: String,
    pub event_id: String,
    pub pubkey: String,
    pub d_tag: String,
    pub lon: f64,
    pub lat: f64,
    pub status: Option<String>,
    pub image_url: Option<String>,
    pub expires_at: Option<u64>,
    pub created_at: u64,
    pub hashtags: Option<Vec<String>>,
    pub labels: Option<Vec<String>>,
    pub topics: Option<Vec<String>>,
    pub regions: Option<Vec<String>>,
    pub roles: Option<Vec<String>>,
}

#[derive(Clone, Debug)]
pub struct AuthorPortfolioDto {
    pub pubkey: String,
    pub npub: String,
    pub profile: Option<ProfileMetadataDto>,
    pub maps: Vec<MapSummaryDto>,
    pub stories: Vec<StorySummaryDto>,
    pub atlases: Vec<AtlasSummaryDto>,
}

/// Event-derived Inbox notification matching Earthly Web's `src/features/inbox/deriveInbox.ts`.
#[derive(Clone, Debug)]
pub struct InboxItemDto {
    pub id: String,
    pub event_id: String,
    /// `proposal` | `accepted` | `declined` | `reply` | `mention` | `atlas_arrival` | `follow` | `reaction` | `zap`
    pub kind: String,
    /// `proposals` | `replies` | `activity`
    pub category: String,
    pub actor_pubkey: String,
    pub created_at: u64,
    pub action: String,
    pub thing_label: String,
    pub preview: Option<String>,
    pub target_address: Option<String>,
    pub target_kind: Option<u16>,
    /// `details` | `comments` | `person`
    pub target_tab: Option<String>,
}

/// Decodes a `nostr:naddr1...` (with optional `#featureId` fragment) or bare
/// `naddr1...` into its canonical `<kind>:<pubkey>:<d>` coordinate and optional
/// percent-decoded feature id (`SPEC.md` §2.4).
pub fn decode_naddr_coordinate(naddr_uri: String) -> Option<DecodedNaddrDto> {
    let trimmed = naddr_uri.trim();
    let without_scheme = trimmed
        .strip_prefix("nostr:")
        .or_else(|| trimmed.strip_prefix("NOSTR:"))
        .unwrap_or(trimmed);
    let (bech32_part, raw_fragment) = match without_scheme.split_once('#') {
        Some((b, f)) => (b, Some(f)),
        None => (without_scheme, None),
    };
    let clean_bech32 = bech32_part.trim_end_matches(|c: char| {
        matches!(c, '.' | ',' | ';' | ')' | ']' | '!' | '?' | '"' | '\'')
    });
    let coord = Nip19Coordinate::from_bech32(clean_bech32).ok()?;
    let kind = coord.coordinate.kind.as_u16();
    let pubkey = coord.coordinate.public_key.to_hex();
    let d_tag = coord.coordinate.identifier;
    let address = format!("{kind}:{pubkey}:{d_tag}");
    let feature_id = raw_fragment
        .map(|frag| {
            let trimmed_frag = frag.trim_end_matches(|c: char| {
                matches!(c, '.' | ',' | ';' | ')' | ']' | '!' | '?' | '"' | '\'')
            });
            percent_decode_fragment(trimmed_frag)
        })
        .filter(|f| !f.is_empty());
    let relays = coord.relays.into_iter().map(|r| r.to_string()).collect();

    Some(DecodedNaddrDto {
        kind,
        pubkey,
        d_tag,
        address,
        feature_id,
        relays,
    })
}

/// Encodes an Earthly entity coordinate (`kind`, `pubkey_hex`, `d_tag`, relay
/// hints, and optional `#feature_id`) into a canonical shareable `nostr:naddr1...`
/// URI (`SPEC.md` §2.4).
pub fn encode_naddr_coordinate(
    kind: u16,
    pubkey_hex: String,
    d_tag: String,
    relays: Vec<String>,
    feature_id: Option<String>,
) -> Result<String, String> {
    let pk = PublicKey::parse(pubkey_hex.trim())
        .map_err(|err| format!("invalid Nostr public key: {err}"))?;
    let coordinate = Coordinate::new(Kind::Custom(kind), pk).identifier(d_tag);
    let parsed_relays: Vec<RelayUrl> = relays
        .into_iter()
        .filter_map(|r| RelayUrl::parse(r.trim()).ok())
        .take(3)
        .collect();
    let nip19 = Nip19Coordinate::new(coordinate, parsed_relays);
    let bech32 = nip19
        .to_bech32()
        .map_err(|err| format!("failed to encode naddr: {err}"))?;
    let mut uri = format!("nostr:{bech32}");
    if let Some(frag) = feature_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        uri.push('#');
        uri.push_str(frag);
    }
    Ok(uri)
}

/// Fetches a single addressable Earthly entity (Map `37515`, Story `37520`,
/// Time Map `37528`, Atlas `37518`, or Sighting `37522`) by its canonical
/// `<kind>:<pubkey>:<d>` coordinate — returning instantly from `NostrLMDB`
/// when cached, or racing configured + author NIP-65 outbox relays otherwise.
pub async fn fetch_entity_by_address(
    relay_urls: Vec<String>,
    address: String,
) -> Result<Option<LiveRelayEventDto>, String> {
    let mut parts = address.splitn(3, ':');
    let kind_num = parts
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| "invalid address kind".to_owned())?;
    let pk_hex = parts.next().ok_or_else(|| "missing address pubkey".to_owned())?;
    let d_tag = parts.next().ok_or_else(|| "missing address d-tag".to_owned())?;
    if d_tag.is_empty() {
        return Err("empty address d-tag".to_owned());
    }
    let pk = PublicKey::from_hex(pk_hex)
        .map_err(|err| format!("invalid address pubkey: {err}"))?;
    let canonical = format!("{kind_num}:{}:{d_tag}", pk.to_hex());

    let filter = Filter::new()
        .kind(Kind::Custom(kind_num))
        .author(pk)
        .identifier(d_tag)
        .limit(5);

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // 1. Fast cache-first lookup in local NostrLMDB (~1–2 ms).
    let (db_client, _) = shared_client_db_only().await;
    let mut events: Vec<Event> = Vec::new();
    if let Ok(cached) = db_client.database().query(filter.clone()).await {
        events.extend(cached.into_iter());
    }

    let pick_newest = |evs: &[Event]| -> Option<RawNostrEvent> {
        let mut newest: Option<RawNostrEvent> = None;
        for ev in evs {
            let raw = event_to_raw(ev);
            if raw.address_coordinate().as_deref() != Some(canonical.as_str()) {
                continue;
            }
            let replace = newest
                .as_ref()
                .map(|cur| {
                    raw.created_at > cur.created_at
                        || (raw.created_at == cur.created_at && raw.id < cur.id)
                })
                .unwrap_or(true);
            if replace {
                newest = Some(raw);
            }
        }
        newest
    };

    if let Some(cached_raw) = pick_newest(&events) {
        if let Some(dto) = parse_live_relay_event("cache://lmdb".to_owned(), &cached_raw, now) {
            return Ok(Some(dto));
        }
    }

    // 2. Network fetch across read relays + author's NIP-65 outbox write relays,
    // returning immediately (~180 ms grace) once the coordinate arrives.
    let mut urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);
    for outbox_url in resolve_authors_outbox_write_relays(&[pk], &relay_urls).await {
        if !urls.contains(&outbox_url) {
            urls.push(outbox_url);
        }
    }
    let client = crate::api::relay_pool::shared_client(&urls).await?;
    let mut wanted = HashSet::new();
    wanted.insert(canonical.clone());
    let fetched = fetch_events_quorum(
        &client,
        &urls,
        filter.clone(),
        QuorumFetchOpts {
            connect_timeout: Duration::from_millis(4_500),
            per_relay_timeout: Duration::from_secs(12),
            quorum_grace: Duration::from_millis(2_200),
            min_quorum_relays: 2,
            expected_coordinates: Some(wanted.clone()),
            expected_authors_kind0: None,
        },
    )
    .await;
    events.extend(fetched);
    if pick_newest(&events).is_none() && !crate::api::relay_pool::is_all_local_relays(&urls) {
        let mut fallback_urls = vec![
            earthly_storage::settings::PRIMARY_EARTHLY_RELAY.to_owned(),
            "wss://relay.primal.net".to_owned(),
        ];
        for u in &urls {
            if !fallback_urls.contains(u) && fallback_urls.len() < 5 {
                fallback_urls.push(u.clone());
            }
        }
        let recovered = crate::api::relay_pool::direct_fresh_fetch_and_cache(
            &client,
            &fallback_urls,
            filter.clone(),
            &wanted,
        )
        .await;
        events.extend(recovered);
    }
    if events.is_empty() {
        if let Ok(cached) = client.database().query(filter).await {
            events.extend(cached.into_iter());
        }
    }

    let primary_url = urls
        .first()
        .cloned()
        .unwrap_or_else(|| "wss://relay.earthly.city".to_owned());
    Ok(pick_newest(&events).and_then(|raw| parse_live_relay_event(primary_url, &raw, now)))
}

/// Fetches specific kind-37515 Map Datasets by their canonical
/// `37515:<pubkey>:<d-tag>` coordinates — serving cached datasets from
/// `NostrLMDB` in ~2 ms and racing configured + author NIP-65 outbox relays
/// only for missing datasets (exiting immediately once satisfied instead of
/// stalling on dead relays).
pub async fn fetch_maps_by_addresses(
    relay_urls: Vec<String>,
    addresses: Vec<String>,
) -> Result<Vec<MapSummaryDto>, String> {
    let mut parsed_targets: Vec<(PublicKey, String, String)> = Vec::new();
    let mut wanted_set: std::collections::BTreeSet<String> = std::collections::BTreeSet::new();

    for addr in addresses {
        let mut parts = addr.splitn(3, ':');
        let Some(kind_str) = parts.next() else {
            continue;
        };
        let Some(pubkey_str) = parts.next() else {
            continue;
        };
        let Some(d_tag) = parts.next() else {
            continue;
        };
        if kind_str.parse::<u16>().ok() != Some(GEO_EVENT_KIND) || d_tag.is_empty() {
            continue;
        }
        let Ok(pk) = PublicKey::from_hex(pubkey_str) else {
            continue;
        };
        let canonical = format!("{GEO_EVENT_KIND}:{}:{d_tag}", pk.to_hex());
        if wanted_set.insert(canonical.clone()) {
            parsed_targets.push((pk, d_tag.to_owned(), canonical));
        }
    }

    if parsed_targets.is_empty() {
        return Ok(Vec::new());
    }

    let all_authors: Vec<PublicKey> = parsed_targets.iter().map(|(pk, _, _)| *pk).collect();
    let all_identifiers: Vec<String> = parsed_targets.iter().map(|(_, d, _)| d.clone()).collect();
    let full_filter = Filter::new()
        .kind(Kind::Custom(GEO_EVENT_KIND))
        .authors(all_authors)
        .identifiers(all_identifiers)
        .limit(parsed_targets.len().max(1) * 3);

    let mut latest_by_addr: BTreeMap<String, RawNostrEvent> = BTreeMap::new();
    fn merge_events(
        latest: &mut BTreeMap<String, RawNostrEvent>,
        wanted: &std::collections::BTreeSet<String>,
        evs: Vec<Event>,
    ) {
        for event in evs {
            let raw = event_to_raw(&event);
            let Some(addr) = raw.address_coordinate() else {
                continue;
            };
            if !wanted.contains(&addr) {
                continue;
            }
            let replace = match latest.get(&addr) {
                None => true,
                Some(existing) => {
                    raw.created_at > existing.created_at
                        || (raw.created_at == existing.created_at && raw.id < existing.id)
                }
            };
            if replace {
                latest.insert(addr, raw);
            }
        }
    }

    // 1. Check local NostrLMDB first (~2 ms).
    let (db_client, _) = shared_client_db_only().await;
    if let Ok(cached) = db_client.database().query(full_filter.clone()).await {
        merge_events(&mut latest_by_addr, &wanted_set, cached.into_iter().collect());
    }

    // 2. Only fetch missing coordinates over the network, racing configured +
    // author NIP-65 outbox relays and exiting ~180 ms after all missing maps arrive!
    let missing_targets: Vec<&(PublicKey, String, String)> = parsed_targets
        .iter()
        .filter(|(_, _, coord)| !latest_by_addr.contains_key(coord))
        .collect();

    if !missing_targets.is_empty() {
        let mut missing_authors = Vec::new();
        let mut missing_idents = Vec::new();
        let mut missing_coords = HashSet::new();
        for (pk, d, coord) in &missing_targets {
            if !missing_authors.contains(pk) {
                missing_authors.push(*pk);
            }
            missing_idents.push(d.clone());
            missing_coords.insert(coord.clone());
        }

        let mut urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);
        for outbox_url in
            resolve_authors_outbox_write_relays(&missing_authors, &relay_urls).await
        {
            if !urls.contains(&outbox_url) {
                urls.push(outbox_url);
            }
        }

        if let Ok(client) = crate::api::relay_pool::shared_client(&urls).await {
            let missing_filter = Filter::new()
                .kind(Kind::Custom(GEO_EVENT_KIND))
                .authors(missing_authors)
                .identifiers(missing_idents)
                .limit(missing_targets.len().max(1) * 3);

            let fetched = fetch_events_quorum(
                &client,
                &urls,
                missing_filter.clone(),
                QuorumFetchOpts {
                    connect_timeout: Duration::from_millis(4_500),
                    per_relay_timeout: Duration::from_secs(14),
                    quorum_grace: Duration::from_millis(2_200),
                    min_quorum_relays: 2,
                    expected_coordinates: Some(missing_coords.clone()),
                    expected_authors_kind0: None,
                },
            )
            .await;
            merge_events(&mut latest_by_addr, &wanted_set, fetched);

            // Direct fresh-socket fallback if ANY requested map is still missing
            // (recovers from half-open VPN sockets or temporary pool hiccups and
            // persists every recovered map directly into NostrLMDB).
            if latest_by_addr.len() < parsed_targets.len()
                && !crate::api::relay_pool::is_all_local_relays(&urls)
            {
                let still_missing: Vec<&(PublicKey, String, String)> = parsed_targets
                    .iter()
                    .filter(|(_, _, coord)| !latest_by_addr.contains_key(coord))
                    .collect();
                let mut sm_authors = Vec::new();
                let mut sm_idents = Vec::new();
                let mut sm_coords = HashSet::new();
                for (pk, d, coord) in &still_missing {
                    if !sm_authors.contains(pk) {
                        sm_authors.push(*pk);
                    }
                    sm_idents.push(d.clone());
                    sm_coords.insert(coord.clone());
                }
                let sm_filter = Filter::new()
                    .kind(Kind::Custom(GEO_EVENT_KIND))
                    .authors(sm_authors)
                    .identifiers(sm_idents)
                    .limit(still_missing.len().max(1) * 3);
                let mut fallback_urls = vec![
                    earthly_storage::settings::PRIMARY_EARTHLY_RELAY.to_owned(),
                    "wss://relay.primal.net".to_owned(),
                ];
                for u in &urls {
                    if !fallback_urls.contains(u) && fallback_urls.len() < 5 {
                        fallback_urls.push(u.clone());
                    }
                }
                let recovered = crate::api::relay_pool::direct_fresh_fetch_and_cache(
                    &client,
                    &fallback_urls,
                    sm_filter,
                    &sm_coords,
                )
                .await;
                merge_events(&mut latest_by_addr, &wanted_set, recovered);
            }

            if latest_by_addr.len() < parsed_targets.len() {
                if let Ok(cached_after) = client.database().query(full_filter).await {
                    merge_events(
                        &mut latest_by_addr,
                        &wanted_set,
                        cached_after.into_iter().collect(),
                    );
                }
            }
        }
    }

    let mut out = Vec::new();
    for (address, raw) in latest_by_addr {
        if let Ok(dataset) = MapDataset::parse(&raw) {
            out.push(map_to_dto(address, dataset));
        }
    }
    Ok(out)
}

/// Fetches NIP-22 Geo Comments (`kind 37517`), Map/Story Edit Proposals (`kind 37519`),
/// and NIP-34 proposal status events (`1630`–`1633`) attached to a target Earthly
/// entity address (e.g. `37515:<pubkey>:<d>` or `37520:<pubkey>:<d>`).
///
/// When `base_geojson` (or `base_markdown` for Stories) is provided, computes
/// deterministic `+added / ~modified / -removed` diff counts.
pub async fn fetch_entity_discussion(
    relay_urls: Vec<String>,
    root_address: String,
    base_geojson: Option<String>,
    base_markdown: Option<String>,
) -> Result<EntityDiscussionSnapshot, String> {
    let urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);
    let client = crate::api::relay_pool::shared_client(&urls).await?;

    let comments_filter_upper = Filter::new()
        .kind(Kind::Custom(GEO_COMMENT_KIND))
        .custom_tag(SingleLetterTag::uppercase(Alphabet::A), root_address.clone())
        .limit(80);
    let comments_filter_lower = Filter::new()
        .kind(Kind::Custom(GEO_COMMENT_KIND))
        .custom_tag(SingleLetterTag::lowercase(Alphabet::A), root_address.clone())
        .limit(80);
    let proposals_filter = Filter::new()
        .kind(Kind::Custom(GEO_EDIT_PROPOSAL_KIND))
        .custom_tag(SingleLetterTag::lowercase(Alphabet::A), root_address.clone())
        .limit(40);

    let q_opts = QuorumFetchOpts {
        connect_timeout: Duration::from_millis(2_000),
        per_relay_timeout: Duration::from_secs(5),
        quorum_grace: Duration::from_millis(750),
        min_quorum_relays: 2,
        expected_coordinates: None,
        expected_authors_kind0: None,
    };

    let (upper_ev, lower_ev, prop_ev, c_upper, c_lower, c_prop) = tokio::join!(
        fetch_events_quorum(&client, &urls, comments_filter_upper.clone(), q_opts.clone()),
        fetch_events_quorum(&client, &urls, comments_filter_lower.clone(), q_opts.clone()),
        fetch_events_quorum(&client, &urls, proposals_filter.clone(), q_opts.clone()),
        client.database().query(comments_filter_upper),
        client.database().query(comments_filter_lower),
        client.database().query(proposals_filter),
    );

    let mut latest_comments: BTreeMap<String, RawNostrEvent> = BTreeMap::new();
    for ev in upper_ev
        .into_iter()
        .chain(lower_ev)
        .chain(c_upper.into_iter().flatten())
        .chain(c_lower.into_iter().flatten())
    {
        let raw = event_to_raw(&ev);
        let key = raw.address_coordinate().unwrap_or_else(|| raw.id.clone());
        let replace = latest_comments
            .get(&key)
            .map(|cur| raw.created_at > cur.created_at)
            .unwrap_or(true);
        if replace {
            latest_comments.insert(key, raw);
        }
    }

    let mut latest_proposals: BTreeMap<String, RawNostrEvent> = BTreeMap::new();
    for ev in prop_ev.into_iter().chain(c_prop.into_iter().flatten()) {
        let raw = event_to_raw(&ev);
        let Some(addr) = raw.address_coordinate() else {
            continue;
        };
        let replace = latest_proposals
            .get(&addr)
            .map(|cur| raw.created_at > cur.created_at)
            .unwrap_or(true);
        if replace {
            latest_proposals.insert(addr, raw);
        }
    }

    // Fetch NIP-34 status events (1630..=1633) for discovered proposals.
    let mut status_by_proposal: BTreeMap<String, (u64, ProposalStatus)> = BTreeMap::new();
    if !latest_proposals.is_empty() {
        let prop_addrs: Vec<String> = latest_proposals.keys().cloned().collect();
        let status_filter = Filter::new()
            .kinds([
                Kind::Custom(PROPOSAL_STATUS_OPEN_KIND),
                Kind::Custom(PROPOSAL_STATUS_APPLIED_KIND),
                Kind::Custom(PROPOSAL_STATUS_CLOSED_KIND),
                Kind::Custom(PROPOSAL_STATUS_DRAFT_KIND),
            ])
            .custom_tags(SingleLetterTag::lowercase(Alphabet::A), prop_addrs)
            .limit(80);
        let mut status_events =
            fetch_events_quorum(&client, &urls, status_filter.clone(), q_opts).await;
        if let Ok(cached_status) = client.database().query(status_filter).await {
            status_events.extend(cached_status.into_iter());
        }
        for ev in status_events {
            let raw = event_to_raw(&ev);
            let Some(status) = ProposalStatus::from_status_kind(raw.kind) else {
                continue;
            };
            if let Some(prop_addr) = earthly_domain::get_tag_value(&raw.tags, "a") {
                let replace = status_by_proposal
                    .get(prop_addr)
                    .map(|(ts, _)| raw.created_at >= *ts)
                    .unwrap_or(true);
                if replace {
                    status_by_proposal.insert(prop_addr.to_owned(), (raw.created_at, status));
                }
            }
        }
    }

    let mut comments = Vec::new();
    for (address, raw) in latest_comments {
        if let Ok(c) = GeoComment::parse(&raw) {
            let geojson = c
                .geojson
                .as_ref()
                .and_then(|v| serde_json::to_string(v).ok());
            let parent_event_id = earthly_domain::get_tag_value(&raw.tags, "e").map(str::to_owned);
            comments.push(GeoCommentDto {
                address,
                event_id: c.event_id,
                pubkey: c.pubkey,
                d_tag: c.d_tag,
                text: c.text,
                geojson,
                root_address: c.root_address,
                parent_address: c.parent_address,
                parent_event_id,
                created_at: c.created_at,
                step_id: c.step_id,
            });
        }
    }
    comments.sort_by(|a, b| a.created_at.cmp(&b.created_at));

    let base_fc: Option<serde_json::Value> = base_geojson
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok());
    let is_story_target = root_address.starts_with("37520:");

    let mut proposals = Vec::new();
    for (address, raw) in latest_proposals {
        let status_enum = status_by_proposal
            .get(&address)
            .map(|(_, s)| *s)
            .unwrap_or(ProposalStatus::Open);
        let status = match status_enum {
            ProposalStatus::Open => "open",
            ProposalStatus::Applied => "applied",
            ProposalStatus::Closed => "closed",
            ProposalStatus::Draft => "draft",
        };
        if let Ok(p) = GeoEditProposal::parse(&raw) {
            let diff = base_fc
                .as_ref()
                .map(|base| diff_feature_collections(base, &p.feature_collection))
                .unwrap_or_default();
            let geojson = serde_json::to_string(&p.feature_collection).unwrap_or_default();
            proposals.push(GeoProposalDto {
                address,
                event_id: p.event_id,
                pubkey: p.pubkey,
                d_tag: p.d_tag,
                target_address: p.target_address,
                description: p.description,
                status: status.to_owned(),
                geojson,
                is_story_proposal: false,
                proposed_markdown: None,
                added_count: diff.added.len() as u32,
                modified_count: diff.modified.len() as u32,
                removed_count: diff.removed.len() as u32,
                created_at: p.created_at,
            });
        } else if is_story_target && !raw.content.trim().is_empty() {
            let d_tag = raw.d_tag().unwrap_or("story-pr").to_owned();
            let target_addr = earthly_domain::get_tag_value(&raw.tags, "a")
                .unwrap_or(&root_address)
                .to_owned();
            let description =
                earthly_domain::get_tag_value(&raw.tags, "description").map(str::to_owned);
            let (added, removed) = compute_markdown_line_diff_counts(
                base_markdown.as_deref().unwrap_or(""),
                &raw.content,
            );
            proposals.push(GeoProposalDto {
                address,
                event_id: raw.id.clone(),
                pubkey: raw.pubkey.clone(),
                d_tag,
                target_address: target_addr,
                description,
                status: status.to_owned(),
                geojson: String::new(),
                is_story_proposal: true,
                proposed_markdown: Some(raw.content.clone()),
                added_count: added,
                modified_count: 0,
                removed_count: removed,
                created_at: raw.created_at,
            });
        }
    }
    proposals.sort_by(|a, b| b.created_at.cmp(&a.created_at));

    Ok(EntityDiscussionSnapshot {
        root_address,
        comments,
        proposals,
    })
}

fn compute_markdown_line_diff_counts(base: &str, proposed: &str) -> (u32, u32) {
    let base_lines: HashSet<&str> = base.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let prop_lines: HashSet<&str> = proposed
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    let added = prop_lines.difference(&base_lines).count() as u32;
    let removed = base_lines.difference(&prop_lines).count() as u32;
    (added, removed)
}

/// Fetches NIP-25 reaction (`kind 7`) counts, whether `current_user_pubkey` has
/// reacted, and NIP-57 zap (`kind 9735`) count & satoshi total for an Earthly entity,
/// fanning out across Earthly relay, public relays, and user NIP-65 read relays.
pub async fn fetch_entity_social_counts(
    relay_urls: Vec<String>,
    target_address: String,
    target_event_id: Option<String>,
    current_user_pubkey: Option<String>,
) -> Result<EntitySocialCountsDto, String> {
    // Cap reaction/zap count fanout to the top 8 healthiest relays so opening a
    // Story never floods 24 relays with 96 simultaneous REQs while maps load.
    let mut urls = crate::api::relay_pool::resolve_zap_read_relays(&relay_urls);
    urls.truncate(8);
    let client = crate::api::relay_pool::shared_client(&urls).await?;

    let reactions_filter = Filter::new()
        .kind(Kind::Reaction)
        .custom_tag(SingleLetterTag::lowercase(Alphabet::A), target_address.clone())
        .limit(200);
    let zaps_filter = Filter::new()
        .kind(Kind::Custom(9735))
        .custom_tag(SingleLetterTag::lowercase(Alphabet::A), target_address.clone())
        .limit(100);
    let parsed_eid = target_event_id
        .as_deref()
        .and_then(|id| nostr::EventId::from_hex(id).ok());
    let reactions_e_filter =
        parsed_eid.map(|eid| Filter::new().kind(Kind::Reaction).event(eid).limit(200));
    let zaps_e_filter =
        parsed_eid.map(|eid| Filter::new().kind(Kind::Custom(9735)).event(eid).limit(100));

    let q_opts = QuorumFetchOpts {
        connect_timeout: Duration::from_millis(1_800),
        per_relay_timeout: Duration::from_secs(4),
        quorum_grace: Duration::from_millis(650),
        min_quorum_relays: 2,
        expected_coordinates: None,
        expected_authors_kind0: None,
    };

    let (r_a, z_a, r_e, z_e, c_ra, c_za) = tokio::join!(
        fetch_events_quorum(&client, &urls, reactions_filter.clone(), q_opts.clone()),
        fetch_events_quorum(&client, &urls, zaps_filter.clone(), q_opts.clone()),
        async {
            if let Some(f) = reactions_e_filter {
                Some(fetch_events_quorum(&client, &urls, f, q_opts.clone()).await)
            } else {
                None
            }
        },
        async {
            if let Some(f) = zaps_e_filter {
                Some(fetch_events_quorum(&client, &urls, f, q_opts.clone()).await)
            } else {
                None
            }
        },
        client.database().query(reactions_filter),
        client.database().query(zaps_filter),
    );

    let me = current_user_pubkey
        .as_deref()
        .map(|s| s.trim().to_lowercase());
    let mut reactors: HashMap<String, String> = HashMap::new();
    for ev in r_a
        .into_iter()
        .chain(r_e.into_iter().flatten())
        .chain(c_ra.into_iter().flatten())
    {
        if ev.content.trim() == "-" {
            continue;
        }
        let pk = ev.pubkey.to_hex();
        reactors.entry(pk).or_insert_with(|| ev.id.to_hex());
    }
    let user_reaction_event_id = me.as_deref().and_then(|pk| reactors.get(pk).cloned());
    let user_has_reacted = user_reaction_event_id.is_some();

    let mut zap_count = 0u32;
    let mut zap_sats = 0u64;
    let mut seen_zaps = HashSet::new();
    for ev in z_a
        .into_iter()
        .chain(z_e.into_iter().flatten())
        .chain(c_za.into_iter().flatten())
    {
        if !seen_zaps.insert(ev.id.to_hex()) {
            continue;
        }
        zap_count += 1;
        let raw = event_to_raw(&ev);
        if let Some(desc_json) = earthly_domain::get_tag_value(&raw.tags, "description") {
            if let Ok(req) = serde_json::from_str::<serde_json::Value>(desc_json) {
                if let Some(tags) = req.get("tags").and_then(|v| v.as_array()) {
                    for t in tags {
                        if t.get(0).and_then(|v| v.as_str()) == Some("amount") {
                            if let Some(msats) =
                                t.get(1).and_then(|v| v.as_str()).and_then(|s| s.parse::<u64>().ok())
                            {
                                zap_sats = zap_sats.saturating_add(msats / 1000);
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(EntitySocialCountsDto {
        address: target_address,
        reaction_count: reactors.len() as u32,
        user_has_reacted,
        user_reaction_event_id,
        zap_count,
        zap_sats,
    })
}

fn percent_decode_fragment(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_owned())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub(super) fn event_to_raw(event: &Event) -> RawNostrEvent {
    RawNostrEvent {
        id: event.id.to_hex(),
        pubkey: event.pubkey.to_hex(),
        created_at: event.created_at.as_secs(),
        kind: event.kind.as_u16(),
        tags: event
            .tags
            .iter()
            .map(|tag| tag.as_slice().to_vec())
            .collect(),
        content: event.content.clone(),
    }
}

pub(super) fn map_to_dto(address: String, dataset: MapDataset) -> MapSummaryDto {
    let feature_count = dataset
        .feature_collection
        .get("features")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len() as u32)
        .unwrap_or(0);
    let title = dataset
        .name
        .unwrap_or_else(|| format!("Map {}", &dataset.d_tag));
    let geojson = serde_json::to_string(&dataset.feature_collection).unwrap_or_default();
    let blob_refs: Vec<BlobRefDto> = dataset
        .blobs
        .into_iter()
        .map(|b| BlobRefDto {
            scope: match b.scope {
                BlobScope::Collection => "collection".to_owned(),
                BlobScope::Feature(fid) => format!("feature:{fid}"),
            },
            url: b.url,
            sha256: b.sha256,
            size: b.size,
            mime: b.mime,
        })
        .collect();
    let blob_size: u32 = blob_refs
        .iter()
        .filter_map(|b| b.size)
        .sum::<u64>()
        .min(u32::MAX as u64) as u32;
    let size_bytes = (geojson.len() as u32).max(blob_size);

    MapSummaryDto {
        address,
        event_id: dataset.event_id,
        pubkey: dataset.pubkey,
        d_tag: dataset.d_tag,
        title,
        description: dataset.description,
        feature_count,
        size_bytes,
        geojson,
        blob_refs,
        west: dataset.bbox.map(|b| b.west),
        south: dataset.bbox.map(|b| b.south),
        east: dataset.bbox.map(|b| b.east),
        north: dataset.bbox.map(|b| b.north),
        hashtags: dataset.hashtags,
        labels: dataset.labels,
        context_refs: dataset.context_refs,
        created_at: dataset.created_at,
        topics: Some(dataset.topics),
        regions: Some(dataset.regions),
        roles: Some(dataset.roles),
    }
}

pub(super) fn story_to_dto(address: String, story: StoryArticle) -> StorySummaryDto {
    let presentation_json = story
        .presentation
        .as_ref()
        .and_then(|v| serde_json::to_string(v).ok());
    StorySummaryDto {
        address,
        event_id: story.event_id,
        pubkey: story.pubkey,
        d_tag: story.d_tag,
        title: story.title,
        summary: story.summary,
        image: story.image,
        content: story.content,
        presentation_json,
        referenced_addresses: story.referenced_addresses,
        published_at: story.published_at,
        hashtags: Some(story.hashtags),
        labels: Some(story.labels),
        topics: Some(story.topics),
        regions: Some(story.regions),
        roles: Some(story.roles),
    }
}

pub(super) fn time_map_to_dto(
    address: String,
    tm: TimeMap,
    raw: &RawNostrEvent,
) -> TimeMapSummaryDto {
    let title = if tm.content.title.trim().is_empty() {
        tm.d_tag.clone()
    } else {
        tm.content.title.trim().to_owned()
    };
    let image = tm
        .images
        .first()
        .map(|i| i.url.clone())
        .or_else(|| tm.content.image.clone())
        .or_else(|| earthly_domain::get_tag_value(&raw.tags, "image").map(str::to_owned));
    let tags_json = serde_json::to_string(&raw.tags).unwrap_or_else(|_| "[]".to_owned());
    TimeMapSummaryDto {
        address,
        event_id: tm.event_id,
        pubkey: tm.pubkey,
        d_tag: tm.d_tag,
        slug: tm.slug,
        title,
        summary: tm.content.summary.clone(),
        image,
        content_json: raw.content.clone(),
        tags_json,
        referenced_addresses: tm.referenced_addresses,
        context_refs: tm.context_refs,
        hashtags: tm.hashtags,
        labels: tm.labels,
        topics: tm.topics,
        regions: tm.regions,
        roles: tm.roles,
        west: tm.bbox.map(|b| b.west),
        south: tm.bbox.map(|b| b.south),
        east: tm.bbox.map(|b| b.east),
        north: tm.bbox.map(|b| b.north),
        created_at: tm.created_at,
    }
}

pub(super) fn atlas_to_dto(address: String, group: AtlasGroup) -> AtlasSummaryDto {
    let governance = match group.governance {
        earthly_domain::GovernanceMode::Open => "open",
        earthly_domain::GovernanceMode::Schema => "schema",
        earthly_domain::GovernanceMode::Closed => "closed",
    };
    AtlasSummaryDto {
        address,
        event_id: group.event_id,
        pubkey: group.pubkey,
        d_tag: group.d_tag,
        name: group.name,
        description: group.description,
        image: group.image,
        governance: governance.to_owned(),
        pinned_addresses: group.pinned_addresses,
        hashtags: group.hashtags,
        schema_hash: group.schema_hash,
        schema_json: group.schema_json,
        created_at: group.created_at,
        labels: Some(group.labels),
        topics: Some(group.topics),
        regions: Some(group.regions),
        roles: Some(group.roles),
    }
}

pub(super) fn sighting_to_dto(address: String, sighting: TemporalSighting) -> SightingSummaryDto {
    SightingSummaryDto {
        address,
        event_id: sighting.event_id,
        pubkey: sighting.pubkey,
        d_tag: sighting.d_tag,
        title: sighting.title,
        note: sighting.note,
        lon: sighting.lon,
        lat: sighting.lat,
        image_url: sighting.images.first().map(|img| img.url.clone()),
        start: sighting.start,
        expires_at: sighting.expires_at,
        hashtags: Some(sighting.hashtags),
        labels: Some(sighting.labels),
        topics: Some(sighting.topics),
        regions: Some(sighting.regions),
        roles: Some(sighting.roles),
    }
}

pub(super) fn beacon_to_dto(address: String, beacon: LiveBeacon) -> LiveBeaconDto {
    LiveBeaconDto {
        address,
        event_id: beacon.event_id,
        pubkey: beacon.pubkey,
        d_tag: beacon.d_tag,
        lon: beacon.lon,
        lat: beacon.lat,
        status: beacon.status,
        image_url: beacon.images.first().map(|img| img.url.clone()),
        expires_at: beacon.expires_at,
        created_at: beacon.created_at,
        hashtags: Some(beacon.hashtags),
        labels: Some(beacon.labels),
        topics: Some(beacon.topics),
        regions: Some(beacon.regions),
        roles: Some(beacon.roles),
    }
}

pub(super) fn parse_live_relay_event(
    relay_url: String,
    raw: &RawNostrEvent,
    now: u64,
) -> Option<LiveRelayEventDto> {
    let address = raw.address_coordinate()?;
    match raw.kind {
        GEO_EVENT_KIND => MapDataset::parse(raw).ok().map(|d| LiveRelayEventDto {
            relay_url,
            kind: raw.kind,
            map: Some(map_to_dto(address, d)),
            story: None,
            atlas: None,
            sighting: None,
            beacon: None,
            time_map: None,
        }),
        ARTICLE_KIND => StoryArticle::parse(raw).ok().map(|s| LiveRelayEventDto {
            relay_url,
            kind: raw.kind,
            map: None,
            story: Some(story_to_dto(address, s)),
            atlas: None,
            sighting: None,
            beacon: None,
            time_map: None,
        }),
        TIME_MAP_KIND => TimeMap::parse(raw).ok().map(|tm| LiveRelayEventDto {
            relay_url,
            kind: raw.kind,
            map: None,
            story: None,
            atlas: None,
            sighting: None,
            beacon: None,
            time_map: Some(time_map_to_dto(address, tm, raw)),
        }),
        MAP_CONTEXT_KIND => AtlasGroup::parse(raw).ok().map(|g| LiveRelayEventDto {
            relay_url,
            kind: raw.kind,
            map: None,
            story: None,
            atlas: Some(atlas_to_dto(address, g)),
            sighting: None,
            beacon: None,
            time_map: None,
        }),
        LIVE_BEACON_KIND => {
            if is_expired(&raw.tags, now) {
                return None;
            }
            LiveBeacon::parse(raw).ok().map(|b| LiveRelayEventDto {
                relay_url,
                kind: raw.kind,
                map: None,
                story: None,
                atlas: None,
                sighting: None,
                beacon: Some(beacon_to_dto(address, b)),
                time_map: None,
            })
        }
        TEMPORAL_SIGHTING_KIND => {
            if is_expired(&raw.tags, now) {
                return None;
            }
            TemporalSighting::parse(raw).ok().map(|s| LiveRelayEventDto {
                relay_url,
                kind: raw.kind,
                map: None,
                story: None,
                atlas: None,
                sighting: Some(sighting_to_dto(address, s)),
                beacon: None,
                time_map: None,
            })
        }
        _ => None,
    }
}

/// Fetches a single author's `kind 0` profile (across profile discovery + public
/// relays) and all published Earthly Maps (`37515`), Stories (`37520`), and Atlases
/// (`37518`) across Earthly + public/read relays.
pub async fn fetch_author_portfolio(
    relay_urls: Vec<String>,
    pubkey_or_npub: String,
) -> Result<AuthorPortfolioDto, String> {
    let pk = PublicKey::parse(pubkey_or_npub.trim())
        .map_err(|err| format!("invalid author public key: {err}"))?;
    let pubkey_hex = pk.to_hex();
    let npub = pk
        .to_bech32()
        .map_err(|err| format!("failed to encode npub: {err}"))?;

    let mut entity_urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);
    for outbox_url in resolve_authors_outbox_write_relays(&[pk], &relay_urls).await {
        if !entity_urls.contains(&outbox_url) {
            entity_urls.push(outbox_url);
        }
    }
    let profile_urls = crate::api::relay_pool::resolve_profile_discovery_relays(&relay_urls);
    let mut union_urls = entity_urls.clone();
    for u in &profile_urls {
        if !union_urls.contains(u) {
            union_urls.push(u.clone());
        }
    }

    let client = crate::api::relay_pool::shared_client(&union_urls).await?;

    let filter_profile = Filter::new().author(pk).kind(Kind::Metadata).limit(5);
    let filter_entities = Filter::new()
        .author(pk)
        .kinds([
            Kind::Custom(GEO_EVENT_KIND),
            Kind::Custom(ARTICLE_KIND),
            Kind::Custom(MAP_CONTEXT_KIND),
        ])
        .limit(120);

    let q_opts = QuorumFetchOpts {
        connect_timeout: Duration::from_millis(2_000),
        per_relay_timeout: Duration::from_secs(6),
        quorum_grace: Duration::from_millis(800),
        min_quorum_relays: 2,
        expected_coordinates: None,
        expected_authors_kind0: None,
    };

    let (profile_ev, entities_ev, cached_p, cached_e) = tokio::join!(
        fetch_events_quorum(&client, &profile_urls, filter_profile.clone(), q_opts.clone()),
        fetch_events_quorum(&client, &entity_urls, filter_entities.clone(), q_opts),
        client.database().query(filter_profile),
        client.database().query(filter_entities),
    );

    let mut events: Vec<Event> = Vec::new();
    events.extend(profile_ev);
    events.extend(entities_ev);
    if let Ok(cp) = cached_p {
        events.extend(cp.into_iter());
    }
    if let Ok(ce) = cached_e {
        events.extend(ce.into_iter());
    }

    let mut latest_profile: Option<(u64, ProfileMetadataDto)> = None;
    let mut latest_by_addr: BTreeMap<String, RawNostrEvent> = BTreeMap::new();

    for event in events {
        if event.kind == Kind::Metadata {
            let created_at = event.created_at.as_secs();
            let should_replace = latest_profile
                .as_ref()
                .map(|(ts, _)| created_at >= *ts)
                .unwrap_or(true);
            if should_replace {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&event.content) {
                    let opt = |k: &str| {
                        parsed
                            .get(k)
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned)
                    };
                    latest_profile = Some((
                        created_at,
                        ProfileMetadataDto {
                            pubkey: pubkey_hex.clone(),
                            name: opt("name"),
                            display_name: opt("display_name").or_else(|| opt("displayName")),
                            about: opt("about"),
                            picture: opt("picture"),
                            nip05: opt("nip05"),
                            website: opt("website"),
                            banner: opt("banner"),
                            lud16: opt("lud16"),
                        },
                    ));
                }
            }
            continue;
        }
        let raw = event_to_raw(&event);
        let Some(addr) = raw.address_coordinate() else {
            continue;
        };
        let replace = match latest_by_addr.get(&addr) {
            None => true,
            Some(existing) => {
                raw.created_at > existing.created_at
                    || (raw.created_at == existing.created_at && raw.id < existing.id)
            }
        };
        if replace {
            latest_by_addr.insert(addr, raw);
        }
    }

    let mut maps = Vec::new();
    let mut stories = Vec::new();
    let mut atlases = Vec::new();
    for (address, raw) in latest_by_addr {
        match raw.kind {
            GEO_EVENT_KIND => {
                if let Ok(dataset) = MapDataset::parse(&raw) {
                    maps.push(map_to_dto(address, dataset));
                }
            }
            ARTICLE_KIND => {
                if let Ok(story) = StoryArticle::parse(&raw) {
                    stories.push(story_to_dto(address, story));
                }
            }
            MAP_CONTEXT_KIND => {
                if let Ok(group) = AtlasGroup::parse(&raw) {
                    atlases.push(atlas_to_dto(address, group));
                }
            }
            _ => {}
        }
    }

    maps.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    stories.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    atlases.sort_by(|a, b| b.created_at.cmp(&a.created_at));

    Ok(AuthorPortfolioDto {
        pubkey: pubkey_hex,
        npub,
        profile: latest_profile.map(|(_, p)| p),
        maps,
        stories,
        atlases,
    })
}

/// Fetches account-directed Earthly Inbox events (Edit Proposals `37519`,
/// Proposal Decisions `1631`/`1632`, Comments/Replies/Mentions `37517`,
/// Atlas Arrivals `37515` with `#c`, Follows `3`, Reactions `7`, Zaps `9735`)
/// matching Earthly Web's `src/features/inbox/deriveInbox.ts`.
pub async fn fetch_inbox_items(
    relay_urls: Vec<String>,
    current_user_pubkey: String,
    owned_atlas_addresses: Vec<String>,
    known_titles_json: Option<String>,
) -> Result<Vec<InboxItemDto>, String> {
    let pk = PublicKey::parse(current_user_pubkey.trim())
        .map_err(|err| format!("invalid user public key: {err}"))?;
    let user_hex = pk.to_hex();

    let urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);
    let client = crate::api::relay_pool::shared_client(&urls).await?;

    let mut all_raw: BTreeMap<String, RawNostrEvent> = BTreeMap::new();

    let q_opts = QuorumFetchOpts {
        connect_timeout: Duration::from_millis(2_000),
        per_relay_timeout: Duration::from_secs(5),
        quorum_grace: Duration::from_millis(750),
        min_quorum_relays: 2,
        expected_coordinates: None,
        expected_authors_kind0: None,
    };

    // 1. Events directed to the user via `#p` (comments, proposals, follows, reactions, zaps)
    let directed_filter = Filter::new()
        .pubkey(pk)
        .kinds([
            Kind::Custom(GEO_COMMENT_KIND),
            Kind::Custom(GEO_EDIT_PROPOSAL_KIND),
            Kind::ContactList,
            Kind::Reaction,
            Kind::ZapReceipt,
        ])
        .limit(120);
    // 2. Comments addressing root via uppercase `#P`
    let upper_p_filter = Filter::new()
        .custom_tag(SingleLetterTag::uppercase(Alphabet::P), user_hex.clone())
        .kind(Kind::Custom(GEO_COMMENT_KIND))
        .limit(80);
    // 3. User's own authored proposals + proposal status updates (1631/1632)
    let own_proposals_filter = Filter::new()
        .author(pk)
        .kind(Kind::Custom(GEO_EDIT_PROPOSAL_KIND))
        .limit(50);

    let (dir_ev, up_ev, own_ev, c_dir, c_up, c_own) = tokio::join!(
        fetch_events_quorum(&client, &urls, directed_filter.clone(), q_opts.clone()),
        fetch_events_quorum(&client, &urls, upper_p_filter.clone(), q_opts.clone()),
        fetch_events_quorum(&client, &urls, own_proposals_filter.clone(), q_opts.clone()),
        client.database().query(directed_filter),
        client.database().query(upper_p_filter),
        client.database().query(own_proposals_filter),
    );

    for ev in dir_ev
        .into_iter()
        .chain(up_ev)
        .chain(c_dir.into_iter().flatten())
        .chain(c_up.into_iter().flatten())
    {
        let raw = event_to_raw(&ev);
        all_raw.insert(raw.id.clone(), raw);
    }

    let mut own_proposal_addrs: Vec<String> = Vec::new();
    for ev in own_ev.into_iter().chain(c_own.into_iter().flatten()) {
        let raw = event_to_raw(&ev);
        if let Some(addr) = raw.address_coordinate() {
            if !own_proposal_addrs.contains(&addr) {
                own_proposal_addrs.push(addr);
            }
        }
        all_raw.insert(raw.id.clone(), raw);
    }

    if !own_proposal_addrs.is_empty() {
        let status_filter = Filter::new()
            .custom_tags(SingleLetterTag::lowercase(Alphabet::A), own_proposal_addrs)
            .kinds([
                Kind::Custom(PROPOSAL_STATUS_APPLIED_KIND),
                Kind::Custom(PROPOSAL_STATUS_CLOSED_KIND),
            ])
            .limit(80);
        let (st_ev, c_st) = tokio::join!(
            fetch_events_quorum(&client, &urls, status_filter.clone(), q_opts.clone()),
            client.database().query(status_filter),
        );
        for ev in st_ev.into_iter().chain(c_st.into_iter().flatten()) {
            let raw = event_to_raw(&ev);
            all_raw.insert(raw.id.clone(), raw);
        }
    }

    // 4. Maps arriving into the user's owned Atlases via `#c`
    let clean_atlases: Vec<String> = owned_atlas_addresses
        .into_iter()
        .map(|s| s.trim().to_owned())
        .filter(|s| s.starts_with("37518:"))
        .collect();
    if !clean_atlases.is_empty() {
        let arrivals_filter = Filter::new()
            .custom_tags(
                SingleLetterTag::lowercase(Alphabet::C),
                clean_atlases.clone(),
            )
            .kind(Kind::Custom(GEO_EVENT_KIND))
            .limit(80);
        let (arr_ev, c_arr) = tokio::join!(
            fetch_events_quorum(&client, &urls, arrivals_filter.clone(), q_opts),
            client.database().query(arrivals_filter),
        );
        for ev in arr_ev.into_iter().chain(c_arr.into_iter().flatten()) {
            let raw = event_to_raw(&ev);
            all_raw.insert(raw.id.clone(), raw);
        }
    }

    let known_titles: BTreeMap<String, String> = known_titles_json
        .as_deref()
        .and_then(|raw| serde_json::from_str::<BTreeMap<String, String>>(raw).ok())
        .unwrap_or_default();

    let events_vec: Vec<RawNostrEvent> = all_raw.into_values().collect();
    Ok(derive_inbox_items_from_events(
        &user_hex,
        &events_vec,
        &clean_atlases,
        &known_titles,
    ))
}

fn first_tag<'a>(raw: &'a RawNostrEvent, name: &str) -> Option<&'a str> {
    raw.tags
        .iter()
        .find(|t| t.first().map(String::as_str) == Some(name))
        .and_then(|t| t.get(1))
        .map(String::as_str)
}

fn parse_coord(coord: &str) -> Option<(u16, &str, &str)> {
    let mut parts = coord.splitn(3, ':');
    let kind = parts.next()?.parse::<u16>().ok()?;
    let pubkey = parts.next()?;
    let ident = parts.next()?;
    if pubkey.is_empty() || ident.is_empty() {
        return None;
    }
    Some((kind, pubkey, ident))
}

fn humanize_ident(ident: &str) -> String {
    let spaced = ident.replace(['-', '_'], " ");
    let trimmed = spaced.trim();
    if trimmed.is_empty() {
        "Untitled".to_owned()
    } else {
        trimmed.to_owned()
    }
}

fn inbox_entity_label(coord: Option<&str>, labels: &BTreeMap<String, String>) -> String {
    let Some(c) = coord else {
        return "your work".to_owned();
    };
    if let Some(known) = labels.get(c) {
        if !known.trim().is_empty() {
            return known.clone();
        }
    }
    let Some((kind, _, ident)) = parse_coord(c) else {
        return "your work".to_owned();
    };
    let prefix = match kind {
        MAP_CONTEXT_KIND => "Atlas",
        ARTICLE_KIND => "Story",
        TEMPORAL_SIGHTING_KIND => "Sighting",
        LIVE_BEACON_KIND => "Live map",
        _ => "Map",
    };
    format!("{prefix} “{}”", humanize_ident(ident))
}

fn compact_preview(text: Option<&str>) -> Option<String> {
    let raw = text?;
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.is_empty() {
        return None;
    }
    if collapsed.chars().count() <= 120 {
        Some(collapsed)
    } else {
        let mut s: String = collapsed.chars().take(119).collect();
        s.push('…');
        Some(s)
    }
}

fn derive_inbox_items_from_events(
    current_user_pubkey: &str,
    events: &[RawNostrEvent],
    owned_atlas_addresses: &[String],
    known_titles: &BTreeMap<String, String>,
) -> Vec<InboxItemDto> {
    let owned_atlases: HashSet<&str> = owned_atlas_addresses.iter().map(String::as_str).collect();
    let mut proposals_by_coord: BTreeMap<String, &RawNostrEvent> = BTreeMap::new();
    for ev in events {
        if ev.kind == GEO_EDIT_PROPOSAL_KIND {
            if let Some(addr) = ev.address_coordinate() {
                proposals_by_coord.insert(addr, ev);
            }
        }
    }

    let mut items: Vec<InboxItemDto> = Vec::new();
    let mut seen_ids: HashSet<String> = HashSet::new();

    for ev in events {
        if ev.pubkey == current_user_pubkey {
            continue;
        }

        match ev.kind {
            GEO_EDIT_PROPOSAL_KIND => {
                let target_addr = first_tag(ev, "a");
                let Some((t_kind, t_pk, _)) = target_addr.and_then(parse_coord) else {
                    continue;
                };
                if t_pk != current_user_pubkey {
                    continue;
                }
                let id = format!("proposal:{}", ev.id);
                if !seen_ids.insert(id.clone()) {
                    continue;
                }
                items.push(InboxItemDto {
                    id,
                    event_id: ev.id.clone(),
                    kind: "proposal".to_owned(),
                    category: "proposals".to_owned(),
                    actor_pubkey: ev.pubkey.clone(),
                    created_at: ev.created_at,
                    action: "proposed changes to".to_owned(),
                    thing_label: inbox_entity_label(target_addr, known_titles),
                    preview: compact_preview(first_tag(ev, "description")),
                    target_address: target_addr.map(str::to_owned),
                    target_kind: Some(t_kind),
                    target_tab: Some("comments".to_owned()),
                });
            }
            PROPOSAL_STATUS_APPLIED_KIND | PROPOSAL_STATUS_CLOSED_KIND => {
                let Some(prop_addr) = first_tag(ev, "a") else {
                    continue;
                };
                let Some(ref_prop) = proposals_by_coord.get(prop_addr) else {
                    continue;
                };
                if ref_prop.pubkey != current_user_pubkey {
                    continue;
                }
                let target_addr = first_tag(ref_prop, "a");
                let Some((t_kind, t_pk, _)) = target_addr.and_then(parse_coord) else {
                    continue;
                };
                if t_pk != ev.pubkey {
                    continue;
                }
                let accepted = ev.kind == PROPOSAL_STATUS_APPLIED_KIND;
                let kind_str = if accepted { "accepted" } else { "declined" };
                let id = format!("{kind_str}:{}", ev.id);
                if !seen_ids.insert(id.clone()) {
                    continue;
                }
                items.push(InboxItemDto {
                    id,
                    event_id: ev.id.clone(),
                    kind: kind_str.to_owned(),
                    category: "proposals".to_owned(),
                    actor_pubkey: ev.pubkey.clone(),
                    created_at: ev.created_at,
                    action: if accepted {
                        "accepted your proposal for".to_owned()
                    } else {
                        "closed your proposal for".to_owned()
                    },
                    thing_label: inbox_entity_label(target_addr, known_titles),
                    preview: compact_preview(Some(&ev.content)),
                    target_address: target_addr.map(str::to_owned),
                    target_kind: Some(t_kind),
                    target_tab: Some("comments".to_owned()),
                });
            }
            GEO_COMMENT_KIND => {
                let addresses_user = ev.tags.iter().any(|t| {
                    matches!(t.first().map(String::as_str), Some("p" | "P"))
                        && t.get(1).map(String::as_str) == Some(current_user_pubkey)
                });
                if !addresses_user {
                    continue;
                }
                let root_addr = first_tag(ev, "A").or_else(|| first_tag(ev, "a"));
                let root_pk = first_tag(ev, "P")
                    .or_else(|| root_addr.and_then(parse_coord).map(|(_, pk, _)| pk));
                let parent_kind = first_tag(ev, "k");
                let parent_pk = first_tag(ev, "p");
                let is_direct_reply =
                    parent_kind == Some("37517") && parent_pk == Some(current_user_pubkey);
                let is_on_owned = root_pk == Some(current_user_pubkey);
                let kind_str = if is_direct_reply || is_on_owned {
                    "reply"
                } else {
                    "mention"
                };
                let id = format!("{kind_str}:{}", ev.id);
                if !seen_ids.insert(id.clone()) {
                    continue;
                }
                let parsed_text = serde_json::from_str::<serde_json::Value>(&ev.content)
                    .ok()
                    .and_then(|v| v.get("text").and_then(|t| t.as_str()).map(str::to_owned))
                    .unwrap_or_else(|| ev.content.clone());
                let t_kind = root_addr.and_then(parse_coord).map(|(k, _, _)| k);
                items.push(InboxItemDto {
                    id,
                    event_id: ev.id.clone(),
                    kind: kind_str.to_owned(),
                    category: "replies".to_owned(),
                    actor_pubkey: ev.pubkey.clone(),
                    created_at: ev.created_at,
                    action: if is_direct_reply {
                        "replied on".to_owned()
                    } else if is_on_owned {
                        "commented on".to_owned()
                    } else {
                        "mentioned you in".to_owned()
                    },
                    thing_label: inbox_entity_label(root_addr, known_titles),
                    preview: compact_preview(Some(&parsed_text)),
                    target_address: root_addr.map(str::to_owned),
                    target_kind: t_kind,
                    target_tab: Some("comments".to_owned()),
                });
            }
            GEO_EVENT_KIND => {
                let Some(map_coord) = ev.address_coordinate() else {
                    continue;
                };
                let map_label = MapDataset::parse(ev)
                    .ok()
                    .and_then(|d| d.name)
                    .unwrap_or_else(|| inbox_entity_label(Some(&map_coord), known_titles));
                for tag in &ev.tags {
                    if tag.first().map(String::as_str) != Some("c") {
                        continue;
                    }
                    let Some(atlas_coord) = tag.get(1).map(String::as_str) else {
                        continue;
                    };
                    if !owned_atlases.contains(atlas_coord) {
                        continue;
                    }
                    let id = format!("atlas_arrival:{}:{atlas_coord}", ev.id);
                    if !seen_ids.insert(id.clone()) {
                        continue;
                    }
                    items.push(InboxItemDto {
                        id,
                        event_id: ev.id.clone(),
                        kind: "atlas_arrival".to_owned(),
                        category: "activity".to_owned(),
                        actor_pubkey: ev.pubkey.clone(),
                        created_at: ev.created_at,
                        action: "added a map to".to_owned(),
                        thing_label: inbox_entity_label(Some(atlas_coord), known_titles),
                        preview: compact_preview(Some(&map_label)),
                        target_address: Some(map_coord.clone()),
                        target_kind: Some(GEO_EVENT_KIND),
                        target_tab: Some("details".to_owned()),
                    });
                }
            }
            3 => {
                let follows_me = ev.tags.iter().any(|t| {
                    t.first().map(String::as_str) == Some("p")
                        && t.get(1).map(String::as_str) == Some(current_user_pubkey)
                });
                if !follows_me {
                    continue;
                }
                let id = format!("follow:{}", ev.id);
                if !seen_ids.insert(id.clone()) {
                    continue;
                }
                items.push(InboxItemDto {
                    id,
                    event_id: ev.id.clone(),
                    kind: "follow".to_owned(),
                    category: "activity".to_owned(),
                    actor_pubkey: ev.pubkey.clone(),
                    created_at: ev.created_at,
                    action: "followed".to_owned(),
                    thing_label: "you".to_owned(),
                    preview: None,
                    target_address: None,
                    target_kind: None,
                    target_tab: Some("person".to_owned()),
                });
            }
            7 | 9735 => {
                let tags_me = ev.tags.iter().any(|t| {
                    t.first().map(String::as_str) == Some("p")
                        && t.get(1).map(String::as_str) == Some(current_user_pubkey)
                });
                if !tags_me {
                    continue;
                }
                let is_zap = ev.kind == 9735;
                let actor = if is_zap {
                    first_tag(ev, "description")
                        .and_then(|d| serde_json::from_str::<serde_json::Value>(d).ok())
                        .and_then(|v| v.get("pubkey").and_then(|p| p.as_str()).map(str::to_owned))
                        .unwrap_or_else(|| ev.pubkey.clone())
                } else {
                    ev.pubkey.clone()
                };
                if actor == current_user_pubkey {
                    continue;
                }
                let target_addr = first_tag(ev, "a");
                let kind_str = if is_zap { "zap" } else { "reaction" };
                let id = format!("{kind_str}:{}", ev.id);
                if !seen_ids.insert(id.clone()) {
                    continue;
                }
                items.push(InboxItemDto {
                    id,
                    event_id: ev.id.clone(),
                    kind: kind_str.to_owned(),
                    category: "activity".to_owned(),
                    actor_pubkey: actor,
                    created_at: ev.created_at,
                    action: if is_zap {
                        "zapped".to_owned()
                    } else {
                        "reacted to".to_owned()
                    },
                    thing_label: inbox_entity_label(target_addr, known_titles),
                    preview: if !is_zap {
                        compact_preview(Some(&ev.content))
                    } else {
                        None
                    },
                    target_address: target_addr.map(str::to_owned),
                    target_kind: target_addr.and_then(parse_coord).map(|(k, _, _)| k),
                    target_tab: Some("details".to_owned()),
                });
            }
            _ => {}
        }
    }

    items.sort_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
    items
}

#[cfg(test)]
mod tests {
    use super::*;
    use nostr::Keys;

    #[test]
    fn encodes_and_decodes_naddr_coordinate_round_trip() {
        let keys = Keys::generate();
        let pk = keys.public_key().to_hex();
        let encoded = encode_naddr_coordinate(
            GEO_EVENT_KIND,
            pk.clone(),
            "vienna-parks".to_owned(),
            vec![DEFAULT_EARTHLY_RELAY.to_owned()],
            Some("gate-north".to_owned()),
        )
        .unwrap();
        assert!(encoded.starts_with("nostr:naddr1"));
        assert!(encoded.ends_with("#gate-north"));

        let decoded = decode_naddr_coordinate(encoded).unwrap();
        assert_eq!(decoded.kind, GEO_EVENT_KIND);
        assert_eq!(decoded.pubkey, pk);
        assert_eq!(decoded.d_tag, "vienna-parks");
        assert_eq!(decoded.feature_id.as_deref(), Some("gate-north"));
        assert_eq!(decoded.relays, vec![DEFAULT_EARTHLY_RELAY.to_owned()]);
    }

    #[test]
    fn derives_inbox_proposals_replies_and_atlas_arrivals() {
        let me = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let bob = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        let my_map = format!("37515:{me}:danube-route");
        let my_atlas = format!("37518:{me}:vienna-atlas");

        let mut titles = BTreeMap::new();
        titles.insert(my_map.clone(), "Danube Route".to_owned());
        titles.insert(my_atlas.clone(), "Vienna Atlas".to_owned());

        let events = vec![
            RawNostrEvent {
                id: "ev-prop-1".to_owned(),
                pubkey: bob.to_owned(),
                created_at: 200,
                kind: GEO_EDIT_PROPOSAL_KIND,
                tags: vec![
                    vec!["d".to_owned(), "pr-1".to_owned()],
                    vec!["a".to_owned(), my_map.clone()],
                    vec!["p".to_owned(), me.to_owned()],
                    vec!["description".to_owned(), "Fix northern bridge bend".to_owned()],
                ],
                content: "{}".to_owned(),
            },
            RawNostrEvent {
                id: "ev-comment-1".to_owned(),
                pubkey: bob.to_owned(),
                created_at: 300,
                kind: GEO_COMMENT_KIND,
                tags: vec![
                    vec!["d".to_owned(), "c-1".to_owned()],
                    vec!["A".to_owned(), my_map.clone()],
                    vec!["P".to_owned(), me.to_owned()],
                    vec!["p".to_owned(), me.to_owned()],
                ],
                content: r#"{"text":"Great river path!"}"#.to_owned(),
            },
            RawNostrEvent {
                id: "ev-arrival-1".to_owned(),
                pubkey: bob.to_owned(),
                created_at: 100,
                kind: GEO_EVENT_KIND,
                tags: vec![
                    vec!["d".to_owned(), "bob-map".to_owned()],
                    vec!["c".to_owned(), my_atlas.clone()],
                ],
                content: r#"{"type":"FeatureCollection","name":"Prater Paths","features":[]}"#
                    .to_owned(),
            },
        ];

        let items = derive_inbox_items_from_events(me, &events, &[my_atlas], &titles);
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].kind, "reply");
        assert_eq!(items[0].thing_label, "Danube Route");
        assert_eq!(items[0].preview.as_deref(), Some("Great river path!"));
        assert_eq!(items[1].kind, "proposal");
        assert_eq!(items[1].category, "proposals");
        assert_eq!(items[2].kind, "atlas_arrival");
        assert_eq!(items[2].thing_label, "Vienna Atlas");
    }

    #[test]
    fn computes_markdown_line_diff_counts() {
        let (added, removed) = compute_markdown_line_diff_counts(
            "# Title\nOld line\nShared line",
            "# Title\nNew line A\nNew line B\nShared line",
        );
        assert_eq!(added, 2);
        assert_eq!(removed, 1);
    }
}
