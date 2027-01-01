//! Catalog fetching with instant NostrLMDB cache-first hydration, incremental
//! `since` delta sync, non-blocking relay quorum queries, local node merge,
//! and live WebSocket streaming across Maps (`37515`), Atlases (`37518`),
//! Stories (`37520`), Live Beacons (`37521`), Sightings (`37522`), and
//! Time Maps (`37528`).

use std::collections::{BTreeMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use earthly_domain::{
    ARTICLE_KIND, AtlasGroup, GEO_EVENT_KIND, LIVE_BEACON_KIND, LiveBeacon, MAP_CONTEXT_KIND,
    MapDataset, RawNostrEvent, StoryArticle, TEMPORAL_SIGHTING_KIND, TIME_MAP_KIND,
    TemporalSighting, TimeMap, is_expired,
};
use nostr::{Event, Filter, Kind, Timestamp};
use nostr_sdk::RelayPoolNotification;

use crate::api::relay_pool::{
    QuorumFetchOpts, fetch_events_quorum, is_all_local_relays, read_catalog_sync_watermark,
    shared_client_db_only, write_catalog_sync_watermark,
};

use super::entities::{
    AtlasSummaryDto, LiveBeaconDto, MapSummaryDto, SightingSummaryDto, StorySummaryDto,
    TimeMapSummaryDto, atlas_to_dto, beacon_to_dto, event_to_raw, map_to_dto,
    parse_live_relay_event, sighting_to_dto, story_to_dto, time_map_to_dto,
};

#[derive(Clone, Debug)]
pub struct EarthlyCatalogSnapshot {
    pub relay_urls: Vec<String>,
    pub maps: Vec<MapSummaryDto>,
    pub stories: Vec<StorySummaryDto>,
    pub atlases: Vec<AtlasSummaryDto>,
    pub sightings: Vec<SightingSummaryDto>,
    pub beacons: Vec<LiveBeaconDto>,
    pub time_maps: Option<Vec<TimeMapSummaryDto>>,
}

/// Real-time parsed Earthly event pushed over a persistent relay WebSocket
/// subscription (`StreamSink<LiveRelayEventDto>`).
#[derive(Clone, Debug)]
pub struct LiveRelayEventDto {
    pub relay_url: String,
    pub kind: u16,
    pub map: Option<MapSummaryDto>,
    pub story: Option<StorySummaryDto>,
    pub atlas: Option<AtlasSummaryDto>,
    pub sighting: Option<SightingSummaryDto>,
    pub beacon: Option<LiveBeaconDto>,
    pub time_map: Option<TimeMapSummaryDto>,
}

async fn assemble_catalog_snapshot(
    urls: Vec<String>,
    all_events: Vec<Event>,
) -> EarthlyCatalogSnapshot {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // Deduplicate parameterized-replaceable events by (kind, pubkey, d), keeping newest.
    let mut latest_by_addr: BTreeMap<String, RawNostrEvent> = BTreeMap::new();
    for event in all_events {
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

    // Merge in any locally ingested / Nearby Field Session synced events
    // from the running embedded LocalNode.
    if let Some(node) = crate::api::spike::current_node() {
        if let Ok(local_events) = node.query_earthly_events(160).await {
            for event in local_events {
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
        }
    }

    let mut maps = Vec::new();
    let mut stories = Vec::new();
    let mut atlases = Vec::new();
    let mut sightings = Vec::new();
    let mut beacons = Vec::new();
    let mut time_maps = Vec::new();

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
            TIME_MAP_KIND => {
                if let Ok(tm) = TimeMap::parse(&raw) {
                    time_maps.push(time_map_to_dto(address, tm, &raw));
                }
            }
            MAP_CONTEXT_KIND => {
                if let Ok(group) = AtlasGroup::parse(&raw) {
                    atlases.push(atlas_to_dto(address, group));
                }
            }
            LIVE_BEACON_KIND => {
                if is_expired(&raw.tags, now) {
                    continue;
                }
                if let Ok(beacon) = LiveBeacon::parse(&raw) {
                    beacons.push(beacon_to_dto(address, beacon));
                }
            }
            TEMPORAL_SIGHTING_KIND => {
                if is_expired(&raw.tags, now) {
                    continue;
                }
                if let Ok(sighting) = TemporalSighting::parse(&raw) {
                    sightings.push(sighting_to_dto(address, sighting));
                }
            }
            _ => {}
        }
    }

    maps.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    stories.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    time_maps.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    atlases.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    sightings.sort_by(|a, b| b.start.cmp(&a.start));
    beacons.sort_by(|a, b| b.created_at.cmp(&a.created_at));

    EarthlyCatalogSnapshot {
        relay_urls: urls,
        maps,
        stories,
        atlases,
        sightings,
        beacons,
        time_maps: Some(time_maps),
    }
}

/// Instant (~3 ms) disk-cache-only catalog read from `NostrLMDB` (+ embedded
/// `LocalNode` if running) with zero WebSocket traffic — hydrates Maps, Stories,
/// Time Maps, Atlases, Sightings, Beacons, and NIP-32 taxonomies immediately on
/// app launch while background incremental relay sync runs.
pub async fn load_cached_earthly_catalog(
    limit_per_kind: u32,
) -> Result<EarthlyCatalogSnapshot, String> {
    let limit = (limit_per_kind as usize).clamp(1, 350);
    let (client, _) = shared_client_db_only().await;
    let db = client.database();

    let (c_maps, c_atlases, c_stories, c_time_maps, c_beacons, c_sightings) = tokio::join!(
        db.query(Filter::new().kind(Kind::Custom(GEO_EVENT_KIND)).limit(limit)),
        db.query(
            Filter::new()
                .kind(Kind::Custom(MAP_CONTEXT_KIND))
                .limit(limit.min(150))
        ),
        db.query(
            Filter::new()
                .kind(Kind::Custom(ARTICLE_KIND))
                .limit(limit.min(200))
        ),
        db.query(
            Filter::new()
                .kind(Kind::Custom(TIME_MAP_KIND))
                .limit(limit.min(120))
        ),
        db.query(
            Filter::new()
                .kind(Kind::Custom(LIVE_BEACON_KIND))
                .limit(limit.min(100))
        ),
        db.query(
            Filter::new()
                .kind(Kind::Custom(TEMPORAL_SIGHTING_KIND))
                .limit(limit.min(150))
        ),
    );

    let mut cached_events = Vec::new();
    for res in [
        c_maps,
        c_atlases,
        c_stories,
        c_time_maps,
        c_beacons,
        c_sightings,
    ] {
        if let Ok(set) = res {
            cached_events.extend(set.into_iter());
        }
    }

    Ok(assemble_catalog_snapshot(vec!["cache://lmdb".to_owned()], cached_events).await)
}

/// Fetches the latest Earthly Maps, Stories, Time Maps, Atlases, Beacons, and
/// non-expired Sightings across the Earthly primary relay AND active global/NIP-65
/// read relays — using incremental `since` delta filters when `NostrLMDB` is
/// warm on disk so subsequent startups transfer kilobytes instead of 25+ MB,
/// non-blocking relay quorum queries so dead relays never stall, and ALWAYS
/// merging relay results with `NostrLMDB`.
pub async fn fetch_earthly_catalog(
    relay_urls: Vec<String>,
    limit_per_kind: u32,
) -> Result<EarthlyCatalogSnapshot, String> {
    let urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);
    let limit = (limit_per_kind as usize).clamp(1, 300);

    let (_, pool_data_dir) = shared_client_db_only().await;
    let client = crate::api::relay_pool::shared_client(&urls).await?;
    let db = client.database();

    // Load everything currently in NostrLMDB first so cached entities are ALWAYS
    // preserved even during delta syncs or partial relay timeouts!
    let full_maps = Filter::new().kind(Kind::Custom(GEO_EVENT_KIND)).limit(limit);
    let full_atlases = Filter::new()
        .kind(Kind::Custom(MAP_CONTEXT_KIND))
        .limit(limit.min(150));
    let full_stories = Filter::new()
        .kind(Kind::Custom(ARTICLE_KIND))
        .limit(limit.min(200));
    let full_time_maps = Filter::new()
        .kind(Kind::Custom(TIME_MAP_KIND))
        .limit(limit.min(120));
    let full_beacons = Filter::new()
        .kind(Kind::Custom(LIVE_BEACON_KIND))
        .limit(limit.min(100));
    let full_sightings = Filter::new()
        .kind(Kind::Custom(TEMPORAL_SIGHTING_KIND))
        .limit(limit.min(150));

    let (c_maps, c_atlases, c_stories, c_time_maps, c_beacons, c_sightings) = tokio::join!(
        db.query(full_maps.clone()),
        db.query(full_atlases.clone()),
        db.query(full_stories.clone()),
        db.query(full_time_maps.clone()),
        db.query(full_beacons.clone()),
        db.query(full_sightings.clone()),
    );

    let cached_map_count = c_maps.as_ref().map(|s| s.len()).unwrap_or(0);
    let cached_story_count = c_stories.as_ref().map(|s| s.len()).unwrap_or(0);

    let mut all_events = Vec::new();
    for res in [
        c_maps,
        c_atlases,
        c_stories,
        c_time_maps,
        c_beacons,
        c_sightings,
    ] {
        if let Ok(set) = res {
            all_events.extend(set.into_iter());
        }
    }

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    // Use incremental `since` delta query when disk-backed NostrLMDB already holds
    // a warm catalog from a recent full sync (within 24h, with 5-min clock-skew overlap).
    let delta_since: Option<Timestamp> = if !is_all_local_relays(&urls)
        && cached_map_count >= 10
        && cached_story_count >= 3
    {
        pool_data_dir
            .as_deref()
            .and_then(read_catalog_sync_watermark)
            .filter(|last_ts| now.saturating_sub(*last_ts) <= 86_400)
            .map(|last_ts| Timestamp::from(last_ts.saturating_sub(300)))
    } else {
        None
    };

    let apply_since = |f: Filter| match delta_since {
        Some(ts) => f.since(ts),
        None => f,
    };

    let maps_opts = QuorumFetchOpts {
        connect_timeout: Duration::from_millis(2_500),
        per_relay_timeout: Duration::from_secs(if delta_since.is_some() { 7 } else { 15 }),
        quorum_grace: Duration::from_millis(if delta_since.is_some() { 800 } else { 1_400 }),
        min_quorum_relays: 2,
        expected_coordinates: None,
        expected_authors_kind0: None,
    };
    let fast_opts = QuorumFetchOpts {
        connect_timeout: Duration::from_millis(2_400),
        per_relay_timeout: Duration::from_secs(if delta_since.is_some() { 6 } else { 9 }),
        quorum_grace: Duration::from_millis(if delta_since.is_some() { 700 } else { 1_100 }),
        min_quorum_relays: 2,
        expected_coordinates: None,
        expected_authors_kind0: None,
    };

    let (n_maps, n_atlases, n_stories, n_time_maps, n_beacons, n_sightings) = tokio::join!(
        fetch_events_quorum(&client, &urls, apply_since(full_maps), maps_opts),
        fetch_events_quorum(&client, &urls, apply_since(full_atlases), fast_opts.clone()),
        fetch_events_quorum(&client, &urls, apply_since(full_stories), fast_opts.clone()),
        fetch_events_quorum(
            &client,
            &urls,
            apply_since(full_time_maps),
            fast_opts.clone()
        ),
        fetch_events_quorum(&client, &urls, apply_since(full_beacons), fast_opts.clone()),
        fetch_events_quorum(&client, &urls, apply_since(full_sightings), fast_opts),
    );

    let net_maps_got = n_maps.len();
    let net_total_got = n_maps.len()
        + n_atlases.len()
        + n_stories.len()
        + n_time_maps.len()
        + n_beacons.len()
        + n_sightings.len();

    all_events.extend(n_maps);
    all_events.extend(n_atlases);
    all_events.extend(n_stories);
    all_events.extend(n_time_maps);
    all_events.extend(n_beacons);
    all_events.extend(n_sightings);

    // Advance sync watermark once we either completed a delta check on a warm cache
    // or completed a successful initial full map+story sync.
    if let Some(ref dir) = pool_data_dir {
        if !is_all_local_relays(&urls)
            && (delta_since.is_some() || (net_maps_got > 0 && net_total_got >= 5))
        {
            write_catalog_sync_watermark(dir, now);
        }
    }

    Ok(assemble_catalog_snapshot(urls, all_events).await)
}

/// Fast (~1 ms) local-only catalog read from the running embedded `LocalNode`
/// LMDB database — powers real-time live listening for incoming Nearby Field
/// Session Maps, Stories, Atlases, Sightings, and Live Beacons without hitting
/// public relays.
pub async fn fetch_local_node_catalog() -> Result<EarthlyCatalogSnapshot, String> {
    let Some(node) = crate::api::spike::current_node() else {
        return Ok(EarthlyCatalogSnapshot {
            relay_urls: Vec::new(),
            maps: Vec::new(),
            stories: Vec::new(),
            atlases: Vec::new(),
            sightings: Vec::new(),
            beacons: Vec::new(),
            time_maps: Some(Vec::new()),
        });
    };
    let local_events = node
        .query_earthly_events(160)
        .await
        .map_err(|err| format!("failed to read local node events: {err}"))?;

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    let mut latest_by_addr: BTreeMap<String, RawNostrEvent> = BTreeMap::new();
    for event in local_events {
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
    let mut sightings = Vec::new();
    let mut beacons = Vec::new();
    let mut time_maps = Vec::new();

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
            TIME_MAP_KIND => {
                if let Ok(tm) = TimeMap::parse(&raw) {
                    time_maps.push(time_map_to_dto(address, tm, &raw));
                }
            }
            MAP_CONTEXT_KIND => {
                if let Ok(group) = AtlasGroup::parse(&raw) {
                    atlases.push(atlas_to_dto(address, group));
                }
            }
            LIVE_BEACON_KIND => {
                if is_expired(&raw.tags, now) {
                    continue;
                }
                if let Ok(beacon) = LiveBeacon::parse(&raw) {
                    beacons.push(beacon_to_dto(address, beacon));
                }
            }
            TEMPORAL_SIGHTING_KIND => {
                if is_expired(&raw.tags, now) {
                    continue;
                }
                if let Ok(sighting) = TemporalSighting::parse(&raw) {
                    sightings.push(sighting_to_dto(address, sighting));
                }
            }
            _ => {}
        }
    }

    maps.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    stories.sort_by(|a, b| b.published_at.cmp(&a.published_at));
    time_maps.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    atlases.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    sightings.sort_by(|a, b| b.start.cmp(&a.start));
    beacons.sort_by(|a, b| b.created_at.cmp(&a.created_at));

    Ok(EarthlyCatalogSnapshot {
        relay_urls: vec![node.descriptor().relay_url.to_string()],
        maps,
        stories,
        atlases,
        sightings,
        beacons,
        time_maps: Some(time_maps),
    })
}

/// Opens a persistent Nostr WebSocket subscription to the configured relays for
/// live Earthly v2 entities (`37515`, `37518`, `37520`, `37521`, `37522`, `37528`)
/// arriving after connect, pushing parsed events directly into Flutter via `StreamSink`.
pub async fn subscribe_earthly_relay_stream(
    relay_urls: Vec<String>,
    sink: crate::frb_generated::StreamSink<LiveRelayEventDto>,
) -> Result<(), String> {
    let urls = crate::api::relay_pool::resolve_read_relays(&relay_urls);

    let client = crate::api::relay_pool::shared_client(&urls).await?;

    let filter = Filter::new()
        .kinds([
            Kind::Custom(GEO_EVENT_KIND),
            Kind::Custom(MAP_CONTEXT_KIND),
            Kind::Custom(ARTICLE_KIND),
            Kind::Custom(TIME_MAP_KIND),
            Kind::Custom(LIVE_BEACON_KIND),
            Kind::Custom(TEMPORAL_SIGHTING_KIND),
        ])
        .since(Timestamp::now());

    let sub_output = client
        .subscribe_to(&urls, filter, None)
        .await
        .map_err(|err| format!("failed to subscribe to Earthly relays: {err}"))?;

    let mut notifications = client.notifications();
    let mut seen_ids: HashSet<String> = HashSet::new();

    loop {
        match notifications.recv().await {
            Ok(RelayPoolNotification::Event {
                relay_url, event, ..
            }) => {
                let raw = event_to_raw(&event);
                if !seen_ids.insert(raw.id.clone()) {
                    continue;
                }
                if seen_ids.len() > 2048 {
                    seen_ids.clear();
                }
                let now = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_secs();
                if let Some(dto) = parse_live_relay_event(relay_url.to_string(), &raw, now) {
                    if sink.add(dto).is_err() {
                        break;
                    }
                }
            }
            Ok(RelayPoolNotification::Shutdown) => break,
            Ok(_) => {}
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        }
    }

    client.unsubscribe(&sub_output.val).await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use nostr::Keys;

    #[tokio::test]
    async fn catalog_and_profiles_fall_back_to_local_pool_database_when_relay_offline() {
        let unreachable = vec!["ws://127.0.0.1:9".to_owned()];
        let client = crate::api::relay_pool::shared_client(&unreachable)
            .await
            .unwrap();

        let keys = Keys::generate();
        let pk_hex = keys.public_key().to_hex();

        let profile_ev = nostr::EventBuilder::new(
            Kind::Metadata,
            r#"{"name":"offline-mapper","display_name":"Offline Mapper"}"#,
        )
        .sign_with_keys(&keys)
        .unwrap();
        let map_ev = nostr::EventBuilder::new(
            Kind::Custom(GEO_EVENT_KIND),
            r#"{"type":"FeatureCollection","name":"Cached Trail","features":[{"type":"Feature","id":"p1","geometry":{"type":"Point","coordinates":[16.37,48.21]},"properties":{}}]}"#,
        )
        .tag(nostr::Tag::identifier("cached-trail"))
        .sign_with_keys(&keys)
        .unwrap();

        client.database().save_event(&profile_ev).await.unwrap();
        client.database().save_event(&map_ev).await.unwrap();

        let profiles = super::super::fetch_profiles(unreachable.clone(), vec![pk_hex.clone()])
            .await
            .unwrap();
        assert_eq!(profiles.len(), 1);
        assert_eq!(profiles[0].pubkey, pk_hex);
        assert_eq!(profiles[0].name.as_deref(), Some("offline-mapper"));

        let catalog = fetch_earthly_catalog(unreachable, 20).await.unwrap();
        assert!(catalog
            .maps
            .iter()
            .any(|m| m.d_tag == "cached-trail" && m.pubkey == pk_hex));
    }

    #[tokio::test]
    async fn load_cached_catalog_and_entity_fetchers_return_instantly_from_lmdb_with_time_maps_and_taxonomy(
    ) {
        let unreachable = vec!["ws://127.0.0.1:9".to_owned()];
        let client = crate::api::relay_pool::shared_client(&unreachable)
            .await
            .unwrap();

        let keys = Keys::generate();
        let pk_hex = keys.public_key().to_hex();
        let map_addr = format!("37515:{pk_hex}:cuba-flashpoint");
        let story_addr = format!("37520:{pk_hex}:cuba-crisis-story");
        let tm_addr = format!("37528:{pk_hex}:cuba-crisis-timemap");

        let map_ev = nostr::EventBuilder::new(
            Kind::Custom(GEO_EVENT_KIND),
            r#"{"type":"FeatureCollection","name":"Cuba Flashpoint","features":[{"type":"Feature","id":"havana","geometry":{"type":"Point","coordinates":[-82.36,23.13]},"properties":{"name":"Havana"}}]}"#,
        )
        .tag(nostr::Tag::identifier("cuba-flashpoint"))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("L".into()),
            ["earthly:topic"],
        ))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("l".into()),
            ["conflict", "earthly:topic"],
        ))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("L".into()),
            ["ISO-3166-1"],
        ))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("l".into()),
            ["CU", "ISO-3166-1"],
        ))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("L".into()),
            ["earthly:role"],
        ))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("l".into()),
            ["snapshot", "earthly:role"],
        ))
        .tag(nostr::Tag::hashtag("cuba"))
        .sign_with_keys(&keys)
        .unwrap();

        let story_ev = nostr::EventBuilder::new(
            Kind::Custom(ARTICLE_KIND),
            r#"{"modelVersion":"earthly/2","title":"Cuba Crisis 2026","content":"Escalation overview."}"#,
        )
        .tag(nostr::Tag::identifier("cuba-crisis-story"))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("title".into()),
            ["Cuba Crisis 2026"],
        ))
        .tag(nostr::Tag::custom(
            nostr::TagKind::Custom("a".into()),
            [map_addr.as_str()],
        ))
        .sign_with_keys(&keys)
        .unwrap();

        let tm_content = serde_json::json!({
            "modelVersion": "earthly/2",
            "version": 1,
            "title": "Cuba Time Map",
            "defaultLanding": "latest",
            "baseLayers": [],
            "steps": [
                {
                    "id": "step-1",
                    "at": "2026-12-28",
                    "label": "Day 1",
                    "layers": [
                        { "id": "l1", "source": map_addr }
                    ],
                    "content": "Initial blockade step."
                }
            ]
        })
        .to_string();
        let tm_ev = nostr::EventBuilder::new(Kind::Custom(TIME_MAP_KIND), tm_content)
            .tag(nostr::Tag::identifier("cuba-crisis-timemap"))
            .tag(nostr::Tag::custom(
                nostr::TagKind::Custom("a".into()),
                [map_addr.as_str()],
            ))
            .tag(nostr::Tag::custom(
                nostr::TagKind::Custom("L".into()),
                ["earthly:topic"],
            ))
            .tag(nostr::Tag::custom(
                nostr::TagKind::Custom("l".into()),
                ["conflict", "earthly:topic"],
            ))
            .sign_with_keys(&keys)
            .unwrap();

        client.database().save_event(&map_ev).await.unwrap();
        client.database().save_event(&story_ev).await.unwrap();
        client.database().save_event(&tm_ev).await.unwrap();

        // 1. Zero-network `load_cached_earthly_catalog` returns Maps, Stories, Time Maps, and NIP-32 taxonomy immediately.
        let cached = load_cached_earthly_catalog(100).await.unwrap();
        let got_map = cached
            .maps
            .iter()
            .find(|m| m.address == map_addr)
            .expect("cached map present");
        assert_eq!(
            got_map.topics.as_deref(),
            Some(&["conflict".to_owned()][..])
        );
        assert_eq!(got_map.regions.as_deref(), Some(&["CU".to_owned()][..]));
        assert_eq!(
            got_map.roles.as_deref(),
            Some(&["snapshot".to_owned()][..])
        );
        assert!(cached.stories.iter().any(|s| s.address == story_addr));
        let got_tms = cached.time_maps.expect("time_maps populated");
        let got_tm = got_tms
            .iter()
            .find(|t| t.address == tm_addr)
            .expect("cached time map present");
        assert_eq!(got_tm.topics, vec!["conflict".to_owned()]);

        // 2. `fetch_maps_by_addresses` & `fetch_entity_by_address` hit LMDB cache immediately without network stalls.
        let maps = super::super::fetch_maps_by_addresses(
            unreachable.clone(),
            vec![map_addr.clone()],
        )
        .await
        .unwrap();
        assert_eq!(maps.len(), 1);
        assert_eq!(maps[0].address, map_addr);

        let entity_story =
            super::super::fetch_entity_by_address(unreachable.clone(), story_addr.clone())
                .await
                .unwrap()
                .expect("story option");
        assert_eq!(
            entity_story.story.expect("story hit").address,
            story_addr
        );

        let entity_tm = super::super::fetch_entity_by_address(unreachable, tm_addr.clone())
            .await
            .unwrap()
            .expect("time_map option");
        assert_eq!(
            entity_tm.time_map.expect("time_map hit").address,
            tm_addr
        );
    }
}
