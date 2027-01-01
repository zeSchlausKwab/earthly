//! Process-wide persistent Nostr relay pool backed by `nostr-lmdb`, the
//! production Relay Manager (default public relays, NIP-65 read/write routing,
//! live quality cache), plus a disk-backed SHA-256 Blossom GeoJSON LRU cache.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock, RwLock as StdRwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use earthly_storage::settings::{
    DEFAULT_INDEXER_RELAYS, DEFAULT_MAX_RELAY_CONNECTIONS, DEFAULT_PUBLIC_RELAYS,
    MAX_MAX_RELAY_CONNECTIONS, MIN_MAX_RELAY_CONNECTIONS, PRIMARY_EARTHLY_RELAY,
    PROFILE_DISCOVERY_RELAY, default_production_relay_urls, normalize_relay_url,
};
use nostr::util::BoxedFuture;
use nostr::{Event, Filter, RelayUrl, SubscriptionId};
use nostr_lmdb::NostrLMDB;
use nostr_sdk::prelude::{
    AdmitPolicy, AdmitStatus, MemoryDatabase, MemoryDatabaseOptions, PolicyError, RelayStatus,
    ReqExitPolicy,
};
use nostr_sdk::{Client, Relay};
use sha2::{Digest, Sha256};
use tokio::sync::RwLock as AsyncRwLock;
use tokio::task::JoinSet;

use crate::api::nostr_client::{
    Nip66RelayCandidateDto, RelayListEntryDto, RelayQualityReportDto,
};

/// Maximum total size of cached Blossom GeoJSON payloads (64 MiB).
pub(crate) const BLOSSOM_CACHE_MAX_BYTES: usize = 64 * 1024 * 1024;
const LMDB_SUBDIR: &str = "nostr-cache.lmdb";
const BLOSSOM_SUBDIR: &str = "blossom_cache";
const LRU_INDEX_FILE: &str = ".lru_index.json";
const SYNC_WATERMARK_FILE: &str = "nostr-sync-state.json";
const LMDB_MAP_SIZE_BYTES: usize = 512 * 1024 * 1024;
const RELAY_QUARANTINE_SECS: u64 = 120;
const AUTHOR_OUTBOX_CACHE_TTL_SECS: u64 = 7_200;
pub(crate) const NIP66_DISCOVERY_CACHE_TTL_SECS: u64 = 86_400;

/// Verified active NIP-66 (`nostr.watch`) monitor relays publishing `kind 30166`
/// global relay discovery events (matching Amethyst `Nip66Discovery.MONITOR_RELAYS`).
pub(crate) const NIP66_MONITOR_RELAYS: &[&str] = &[
    "wss://relay.nostr.watch",
    "wss://relaypag.es",
    "wss://monitorlizard.nostr1.com",
];

#[flutter_rust_bridge::frb(ignore)]
#[derive(Clone, Debug)]
pub(crate) struct RelayRuntimeTelemetry {
    pub ewma_rtt_ms: Option<u32>,
    pub consecutive_failures: u32,
    pub quarantined_until_secs: u64,
    pub last_ok_secs: u64,
}

#[flutter_rust_bridge::frb(ignore)]
impl Default for RelayRuntimeTelemetry {
    fn default() -> Self {
        Self {
            ewma_rtt_ms: None,
            consecutive_failures: 0,
            quarantined_until_secs: 0,
            last_ok_secs: 0,
        }
    }
}

#[derive(Clone)]
pub(crate) struct SharedRelayPool {
    client: Client,
    data_dir: Option<PathBuf>,
}

#[flutter_rust_bridge::frb(ignore)]
#[derive(Clone, Debug)]
pub(crate) struct RelayManagerState {
    pub public_relays_enabled: bool,
    pub auto_discover_global_relays: bool,
    pub max_relay_connections: usize,
    pub configured_relays: Vec<String>,
    pub discovered_global_relays: Vec<String>,
    pub active_user_pubkey: Option<String>,
    pub nip65_entries: Vec<RelayListEntryDto>,
    pub author_outbox_cache: HashMap<String, (u64, Vec<RelayListEntryDto>)>,
    pub relay_sources: HashMap<String, String>,
    pub quality_cache: HashMap<String, RelayQualityReportDto>,
    pub telemetry: HashMap<String, RelayRuntimeTelemetry>,
    pub nip66_discovery_cache: Option<(u64, Vec<Nip66RelayCandidateDto>)>,
}

#[flutter_rust_bridge::frb(ignore)]
impl Default for RelayManagerState {
    fn default() -> Self {
        let mut relay_sources = HashMap::new();
        relay_sources.insert(PRIMARY_EARTHLY_RELAY.to_owned(), "earthly".to_owned());
        for url in DEFAULT_PUBLIC_RELAYS {
            relay_sources.insert((*url).to_owned(), "public_default".to_owned());
        }
        for url in DEFAULT_INDEXER_RELAYS {
            relay_sources.insert((*url).to_owned(), "profile_discovery".to_owned());
        }
        Self {
            public_relays_enabled: true,
            auto_discover_global_relays: true,
            max_relay_connections: DEFAULT_MAX_RELAY_CONNECTIONS as usize,
            configured_relays: default_production_relay_urls(),
            discovered_global_relays: Vec::new(),
            active_user_pubkey: None,
            nip65_entries: Vec::new(),
            author_outbox_cache: HashMap::new(),
            relay_sources,
            quality_cache: HashMap::new(),
            telemetry: HashMap::new(),
            nip66_discovery_cache: None,
        }
    }
}

static RELAY_POOL: OnceLock<AsyncRwLock<Option<SharedRelayPool>>> = OnceLock::new();
static RELAY_MANAGER: OnceLock<StdRwLock<RelayManagerState>> = OnceLock::new();
static BLOSSOM_CACHE: OnceLock<Mutex<BlossomBlobCache>> = OnceLock::new();
static BLOSSOM_DATA_DIR: OnceLock<StdRwLock<Option<PathBuf>>> = OnceLock::new();

fn relay_pool_lock() -> &'static AsyncRwLock<Option<SharedRelayPool>> {
    RELAY_POOL.get_or_init(|| AsyncRwLock::new(None))
}

pub(crate) fn relay_manager_lock() -> &'static StdRwLock<RelayManagerState> {
    RELAY_MANAGER.get_or_init(|| StdRwLock::new(RelayManagerState::default()))
}

/// Returns `true` when `raw_url` points to a loopback or private-LAN host
/// (`localhost`, `127.*`, `[::1]`, RFC-1918, `.local`).
pub(crate) fn is_local_or_private_relay_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    let without_scheme = trimmed
        .strip_prefix("wss://")
        .or_else(|| trimmed.strip_prefix("ws://"))
        .or_else(|| {
            trimmed
                .get(..6)
                .filter(|s| s.eq_ignore_ascii_case("wss://"))
                .map(|_| &trimmed[6..])
        })
        .or_else(|| {
            trimmed
                .get(..5)
                .filter(|s| s.eq_ignore_ascii_case("ws://"))
                .map(|_| &trimmed[5..])
        })
        .unwrap_or(trimmed);
    let authority = without_scheme.split('/').next().unwrap_or("");
    let host_part = authority.rsplit('@').next().unwrap_or(authority);
    let host = if let Some(bracketed) = host_part.strip_prefix('[') {
        bracketed.split(']').next().unwrap_or("").to_ascii_lowercase()
    } else {
        host_part
            .split(':')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase()
    };

    if host.is_empty() {
        return false;
    }
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host == "::1"
        || host == "0.0.0.0"
        || host.starts_with("127.")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("169.254.")
    {
        return true;
    }
    if let Some(rest) = host.strip_prefix("172.") {
        if let Some(octet_str) = rest.split('.').next() {
            if let Ok(second) = octet_str.parse::<u8>() {
                if (16..=31).contains(&second) {
                    return true;
                }
            }
        }
    }
    false
}

pub(crate) fn is_all_local_relays(urls: &[String]) -> bool {
    !urls.is_empty() && urls.iter().all(|u| is_local_or_private_relay_url(u))
}

/// Returns `true` for specialized profile/relay-list directory/indexer relays
/// (e.g. `purplepag.es`, `indexer.coracle.social`, `directory.yabu.me`, `profiles.nostr1.com`)
/// that serve kinds 0, 3, and 10002 and must not receive general Earthly/wallet writes.
pub(crate) fn is_profile_directory_relay(raw_url: &str) -> bool {
    normalize_relay_url(raw_url).is_some_and(|norm| {
        DEFAULT_INDEXER_RELAYS.contains(&norm.as_str())
            || norm == PROFILE_DISCOVERY_RELAY
            || norm.starts_with("wss://purplepag.es/")
    })
}

/// Returns `true` for private MLS / Cordn / NIP-59 gift-wrap event kinds that must
/// NEVER be automatically broadcast to public Nostr relays.
pub(crate) fn is_private_mls_event_kind(kind: u16) -> bool {
    matches!(kind, 444 | 445 | 1059 | 25_910)
}

fn push_unique_relay(target: &mut Vec<String>, raw: &str, max_len: usize) {
    if target.len() >= max_len {
        return;
    }
    if let Some(norm) = normalize_relay_url(raw) {
        if !target.contains(&norm) {
            target.push(norm);
        }
    }
}

/// Updates the process-wide `public_relays_enabled` policy in the Relay Manager.
pub(crate) fn set_relay_manager_public_enabled(enabled: bool) {
    if let Ok(mut guard) = relay_manager_lock().write() {
        guard.public_relays_enabled = enabled;
    }
}

/// Updates `auto_discover_global_relays` and `max_relay_connections` (`8..=48`) in the Relay Manager.
pub(crate) fn set_relay_manager_pool_preferences(auto_discover: bool, max_connections: u32) {
    let clamped =
        max_connections.clamp(MIN_MAX_RELAY_CONNECTIONS, MAX_MAX_RELAY_CONNECTIONS) as usize;
    if let Ok(mut guard) = relay_manager_lock().write() {
        guard.auto_discover_global_relays = auto_discover;
        guard.max_relay_connections = clamped;
    }
}

pub(crate) fn unix_now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Records a successful relay round-trip (`elapsed_ms`), clearing failure streaks & quarantine.
pub(crate) fn record_relay_query_ok(url: &str, elapsed_ms: u32) {
    let Some(norm) = normalize_relay_url(url) else {
        return;
    };
    let now = unix_now_secs();
    if let Ok(mut guard) = relay_manager_lock().write() {
        let entry = guard.telemetry.entry(norm).or_default();
        entry.consecutive_failures = 0;
        entry.quarantined_until_secs = 0;
        entry.last_ok_secs = now;
        entry.ewma_rtt_ms = Some(match entry.ewma_rtt_ms {
            Some(prev) => ((prev as u64 * 3 + elapsed_ms as u64) / 4) as u32,
            None => elapsed_ms,
        });
    }
}

/// Records a relay connection/query failure and temporarily quarantines repeatedly
/// failing non-primary public relays so they never stall subsequent requests.
pub(crate) fn record_relay_query_failure(url: &str) {
    let Some(norm) = normalize_relay_url(url) else {
        return;
    };
    if norm == PRIMARY_EARTHLY_RELAY || is_local_or_private_relay_url(&norm) {
        return;
    }
    let now = unix_now_secs();
    if let Ok(mut guard) = relay_manager_lock().write() {
        let entry = guard.telemetry.entry(norm).or_default();
        entry.consecutive_failures = entry.consecutive_failures.saturating_add(1);
        if entry.consecutive_failures >= 2 {
            entry.quarantined_until_secs = now.saturating_add(RELAY_QUARANTINE_SECS);
        }
    }
}

/// Merges live-verified NIP-66 global relays into the active Relay Manager pool.
pub(crate) fn merge_discovered_global_relays(urls: &[String]) -> Vec<String> {
    let mut newly_added = Vec::new();
    if let Ok(mut guard) = relay_manager_lock().write() {
        let max_cap = guard.max_relay_connections;
        for raw in urls {
            let Some(norm) = normalize_relay_url(raw) else {
                continue;
            };
            if is_local_or_private_relay_url(&norm) || is_profile_directory_relay(&norm) {
                continue;
            }
            guard
                .relay_sources
                .entry(norm.clone())
                .or_insert_with(|| "nip66".to_owned());
            let already_known = guard.configured_relays.contains(&norm)
                || guard.discovered_global_relays.contains(&norm);
            if !already_known
                && guard.configured_relays.len() + guard.discovered_global_relays.len() < max_cap
            {
                guard.discovered_global_relays.push(norm.clone());
                newly_added.push(norm);
            }
        }
    }
    newly_added
}

/// Caches NIP-66 global relay candidates for 24 hours (Amethyst `Nip66Discovery` pattern).
pub(crate) fn cache_nip66_candidates(candidates: Vec<Nip66RelayCandidateDto>) {
    let now = unix_now_secs();
    if let Ok(mut guard) = relay_manager_lock().write() {
        guard.nip66_discovery_cache = Some((now, candidates));
    }
}

/// Reads cached NIP-66 global relay candidates if newer than `max_age_secs`.
pub(crate) fn cached_nip66_candidates(max_age_secs: u64) -> Option<Vec<Nip66RelayCandidateDto>> {
    let now = unix_now_secs();
    let guard = relay_manager_lock().read().ok()?;
    let (ts, ref list) = *guard.nip66_discovery_cache.as_ref()?;
    if now.saturating_sub(ts) <= max_age_secs && !list.is_empty() {
        Some(list.clone())
    } else {
        None
    }
}

/// Caches an external author's NIP-65 (`kind 10002`) relay list for outbox routing.
pub(crate) fn cache_author_outbox_relays(pubkey_hex: &str, entries: Vec<RelayListEntryDto>) {
    let now = unix_now_secs();
    if let Ok(mut guard) = relay_manager_lock().write() {
        guard
            .author_outbox_cache
            .insert(pubkey_hex.to_ascii_lowercase(), (now, entries));
    }
}

/// Reads an author's cached NIP-65 write relays if within TTL.
pub(crate) fn cached_author_write_relays(pubkey_hex: &str) -> Option<Vec<String>> {
    let now = unix_now_secs();
    let guard = relay_manager_lock().read().ok()?;
    let (ts, entries) = guard
        .author_outbox_cache
        .get(&pubkey_hex.to_ascii_lowercase())?;
    if now.saturating_sub(*ts) > AUTHOR_OUTBOX_CACHE_TTL_SECS {
        return None;
    }
    Some(
        entries
            .iter()
            .filter(|e| {
                e.write
                    && !is_local_or_private_relay_url(&e.url)
                    && !is_profile_directory_relay(&e.url)
            })
            .map(|e| e.url.clone())
            .collect(),
    )
}

fn relay_sort_key(state: &RelayManagerState, url: &str, idx: usize, now: u64) -> (u8, u32, usize) {
    if url == PRIMARY_EARTHLY_RELAY {
        return (0, 0, 0);
    }
    let quarantined = state
        .telemetry
        .get(url)
        .is_some_and(|t| t.quarantined_until_secs > now);
    let probed_offline = state.quality_cache.get(url).is_some_and(|q| !q.reachable);
    if quarantined || probed_offline {
        return (3, 60_000, idx);
    }
    if let Some(rtt) = state
        .telemetry
        .get(url)
        .and_then(|t| t.ewma_rtt_ms)
        .or_else(|| {
            state
                .quality_cache
                .get(url)
                .filter(|q| q.reachable)
                .map(|q| q.rtt_ms)
        })
    {
        return (1, rtt, idx);
    }
    (2, 1_000, idx)
}

fn sort_relays_by_health(state: &RelayManagerState, urls: &mut [String]) {
    if urls.len() <= 2 {
        return;
    }
    let now = unix_now_secs();
    let indexed: HashMap<String, usize> = urls
        .iter()
        .enumerate()
        .map(|(i, u)| (u.clone(), i))
        .collect();
    urls.sort_by_key(|u| {
        let idx = indexed.get(u).copied().unwrap_or(usize::MAX);
        relay_sort_key(state, u, idx, now)
    });
}

/// Updates the configured relay list in the Relay Manager (ignoring loopback-only test URLs).
pub(crate) fn sync_configured_relays(relay_urls: &[String]) {
    let normalized: Vec<String> = relay_urls
        .iter()
        .filter_map(|u| normalize_relay_url(u))
        .collect();
    if normalized.is_empty() || is_all_local_relays(&normalized) {
        return;
    }
    if let Ok(mut guard) = relay_manager_lock().write() {
        let mut deduped = Vec::new();
        for url in normalized {
            if !deduped.contains(&url) {
                guard.relay_sources.entry(url.clone()).or_insert_with(|| {
                    if url == PRIMARY_EARTHLY_RELAY {
                        "earthly".to_owned()
                    } else if DEFAULT_PUBLIC_RELAYS.contains(&url.as_str()) {
                        "public_default".to_owned()
                    } else if is_profile_directory_relay(&url) {
                        "profile_discovery".to_owned()
                    } else {
                        "custom".to_owned()
                    }
                });
                deduped.push(url);
            }
        }
        guard.configured_relays = deduped;
    }
}

/// Records the active signed-in user's NIP-65 (`kind 10002`) relay list (respecting
/// read/write markers) into the Relay Manager.
pub(crate) fn merge_user_nip65_relays(pubkey_hex: String, entries: Vec<RelayListEntryDto>) {
    if let Ok(mut guard) = relay_manager_lock().write() {
        guard.active_user_pubkey = Some(pubkey_hex);
        let mut cleaned = Vec::new();
        for entry in entries {
            let Some(norm) = normalize_relay_url(&entry.url) else {
                continue;
            };
            if is_local_or_private_relay_url(&norm) {
                continue;
            }
            if !entry.read && !entry.write {
                continue;
            }
            guard.relay_sources.entry(norm.clone()).or_insert_with(|| {
                if norm == PRIMARY_EARTHLY_RELAY {
                    "earthly".to_owned()
                } else if DEFAULT_PUBLIC_RELAYS.contains(&norm.as_str()) {
                    "public_default".to_owned()
                } else {
                    "nip65".to_owned()
                }
            });
            if let Some(existing) = cleaned
                .iter_mut()
                .find(|e: &&mut RelayListEntryDto| e.url == norm)
            {
                existing.read |= entry.read;
                existing.write |= entry.write;
            } else {
                cleaned.push(RelayListEntryDto {
                    url: norm,
                    read: entry.read,
                    write: entry.write,
                });
            }
        }
        guard.nip65_entries = cleaned;
    }
}

/// Records a relay URL added from NIP-66 discovery so UI badges show its origin.
pub(crate) fn record_nip66_relay_source(url: &str) {
    if let Some(norm) = normalize_relay_url(url) {
        if let Ok(mut guard) = relay_manager_lock().write() {
            guard.relay_sources.insert(norm, "nip66".to_owned());
        }
    }
}

/// Caches live relay quality probe results in the Relay Manager.
pub(crate) fn record_relay_quality_reports(reports: &[RelayQualityReportDto]) {
    if let Ok(mut guard) = relay_manager_lock().write() {
        for report in reports {
            if let Some(norm) = normalize_relay_url(&report.url) {
                let mut cloned = report.clone();
                cloned.url = norm.clone();
                guard.quality_cache.insert(norm, cloned);
            }
        }
    }
}

/// Returns a snapshot of the current Relay Manager state.
pub(crate) fn snapshot_relay_manager_state() -> RelayManagerState {
    relay_manager_lock()
        .read()
        .map(|g| g.clone())
        .unwrap_or_default()
}

/// Resolves target read relays for Earthly entities (`37515`, `37517`, `37518`,
/// `37519`, `37520`, `37521`, `37522`, comments, proposals, inbox, shoutbox).
///
/// Loopback/private-LAN-only lists are preserved untouched for offline tests and LAN isolation.
pub(crate) fn resolve_read_relays(explicit: &[String]) -> Vec<String> {
    let norm_explicit: Vec<String> = explicit
        .iter()
        .filter_map(|u| normalize_relay_url(u))
        .collect();
    if is_all_local_relays(&norm_explicit) {
        return norm_explicit;
    }

    let state = snapshot_relay_manager_state();
    let max_read = state
        .max_relay_connections
        .clamp(MIN_MAX_RELAY_CONNECTIONS as usize, MAX_MAX_RELAY_CONNECTIONS as usize);
    let mut out = Vec::new();
    push_unique_relay(&mut out, PRIMARY_EARTHLY_RELAY, max_read);
    for url in &norm_explicit {
        if !is_profile_directory_relay(url) {
            push_unique_relay(&mut out, url, max_read);
        }
    }

    if state.public_relays_enabled {
        for url in &state.configured_relays {
            if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                push_unique_relay(&mut out, url, max_read);
            }
        }
        if out.len() <= 1 {
            for url in DEFAULT_PUBLIC_RELAYS {
                push_unique_relay(&mut out, url, max_read);
            }
        }
        if state.auto_discover_global_relays {
            for url in &state.discovered_global_relays {
                if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                    push_unique_relay(&mut out, url, max_read);
                }
            }
        }
    }

    for entry in &state.nip65_entries {
        if entry.read
            && !is_local_or_private_relay_url(&entry.url)
            && !is_profile_directory_relay(&entry.url)
        {
            push_unique_relay(&mut out, &entry.url, max_read);
        }
    }

    if out.is_empty() {
        out.push(PRIMARY_EARTHLY_RELAY.to_owned());
    }
    sort_relays_by_health(&state, &mut out);
    out
}

/// Resolves target write relays for publishing signed public Nostr events.
///
/// Strictly prevents leaking private MLS kinds (`444`, `445`, `1059`, `25910`)
/// or loopback/LAN-only publishes to public relays, and respects NIP-65 `write`
/// markers (never broadcasting writes to read-only NIP-65 relays).
pub(crate) fn resolve_write_relays(explicit: &[String], event_kind: Option<u16>) -> Vec<String> {
    let norm_explicit: Vec<String> = explicit
        .iter()
        .filter_map(|u| normalize_relay_url(u))
        .collect();
    if is_all_local_relays(&norm_explicit) {
        return norm_explicit;
    }
    if event_kind.is_some_and(is_private_mls_event_kind) {
        return if norm_explicit.is_empty() {
            vec![PRIMARY_EARTHLY_RELAY.to_owned()]
        } else {
            norm_explicit
        };
    }

    let is_profile_or_relay_list = matches!(event_kind, Some(0 | 3 | 10_002));
    let state = snapshot_relay_manager_state();
    let max_write = state.max_relay_connections.clamp(8, 36);
    let mut out = Vec::new();

    push_unique_relay(&mut out, PRIMARY_EARTHLY_RELAY, max_write);
    for url in &norm_explicit {
        if is_profile_or_relay_list || !is_profile_directory_relay(url) {
            push_unique_relay(&mut out, url, max_write);
        }
    }

    if state.public_relays_enabled {
        for url in &state.configured_relays {
            if !is_local_or_private_relay_url(url)
                && (is_profile_or_relay_list || !is_profile_directory_relay(url))
            {
                push_unique_relay(&mut out, url, max_write);
            }
        }
        if out.len() <= 1 {
            for url in DEFAULT_PUBLIC_RELAYS {
                push_unique_relay(&mut out, url, max_write);
            }
        }
        if state.auto_discover_global_relays {
            for url in &state.discovered_global_relays {
                if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                    push_unique_relay(&mut out, url, max_write);
                }
            }
        }
    }

    for entry in &state.nip65_entries {
        if entry.write
            && !is_local_or_private_relay_url(&entry.url)
            && (is_profile_or_relay_list || !is_profile_directory_relay(&entry.url))
        {
            push_unique_relay(&mut out, &entry.url, max_write);
        }
    }

    if is_profile_or_relay_list && state.public_relays_enabled {
        for indexer in DEFAULT_INDEXER_RELAYS {
            push_unique_relay(&mut out, indexer, max_write);
        }
    }

    if out.is_empty() {
        out.push(PRIMARY_EARTHLY_RELAY.to_owned());
    }
    sort_relays_by_health(&state, &mut out);
    out
}

/// Resolves profile & metadata discovery relays (`kind 0`, `kind 10002`, `kind 10019`):
/// fans out across dedicated Indexer Relays (`purplepag.es`, `coracle`, `yabu`, `nostr1`),
/// major public relays, user NIP-65 read relays, and `relay.earthly.city` while preserving
/// loopback-only isolation for offline tests.
pub(crate) fn resolve_profile_discovery_relays(explicit: &[String]) -> Vec<String> {
    let norm_explicit: Vec<String> = explicit
        .iter()
        .filter_map(|u| normalize_relay_url(u))
        .collect();
    if is_all_local_relays(&norm_explicit) {
        return norm_explicit;
    }

    let state = snapshot_relay_manager_state();
    let max_read = state
        .max_relay_connections
        .clamp(MIN_MAX_RELAY_CONNECTIONS as usize, MAX_MAX_RELAY_CONNECTIONS as usize);
    let mut out = Vec::new();
    push_unique_relay(&mut out, PRIMARY_EARTHLY_RELAY, max_read);
    for url in &norm_explicit {
        push_unique_relay(&mut out, url, max_read);
    }

    if state.public_relays_enabled {
        for indexer in DEFAULT_INDEXER_RELAYS {
            push_unique_relay(&mut out, indexer, max_read);
        }
        for url in DEFAULT_PUBLIC_RELAYS {
            push_unique_relay(&mut out, url, max_read);
        }
        for url in &state.configured_relays {
            if !is_local_or_private_relay_url(url) {
                push_unique_relay(&mut out, url, max_read);
            }
        }
        if state.auto_discover_global_relays {
            for url in &state.discovered_global_relays {
                if !is_local_or_private_relay_url(url) {
                    push_unique_relay(&mut out, url, max_read);
                }
            }
        }
    }

    for entry in &state.nip65_entries {
        if entry.read && !is_local_or_private_relay_url(&entry.url) {
            push_unique_relay(&mut out, &entry.url, max_read);
        }
    }
    sort_relays_by_health(&state, &mut out);
    out
}

/// Resolves relays for NIP-57 Zap receipts (`kind 9735`) and NIP-25 reactions (`kind 7`).
pub(crate) fn resolve_zap_read_relays(explicit: &[String]) -> Vec<String> {
    let norm_explicit: Vec<String> = explicit
        .iter()
        .filter_map(|u| normalize_relay_url(u))
        .collect();
    if is_all_local_relays(&norm_explicit) {
        return norm_explicit;
    }

    let state = snapshot_relay_manager_state();
    let max_read = state
        .max_relay_connections
        .clamp(MIN_MAX_RELAY_CONNECTIONS as usize, MAX_MAX_RELAY_CONNECTIONS as usize);
    let mut out = Vec::new();
    push_unique_relay(&mut out, PRIMARY_EARTHLY_RELAY, max_read);
    for url in &norm_explicit {
        if !is_profile_directory_relay(url) {
            push_unique_relay(&mut out, url, max_read);
        }
    }
    if state.public_relays_enabled {
        for url in DEFAULT_PUBLIC_RELAYS {
            push_unique_relay(&mut out, url, max_read);
        }
        for url in &state.configured_relays {
            if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                push_unique_relay(&mut out, url, max_read);
            }
        }
        if state.auto_discover_global_relays {
            for url in &state.discovered_global_relays {
                if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                    push_unique_relay(&mut out, url, max_read);
                }
            }
        }
    }
    for entry in &state.nip65_entries {
        if entry.read
            && !is_local_or_private_relay_url(&entry.url)
            && !is_profile_directory_relay(&entry.url)
        {
            push_unique_relay(&mut out, &entry.url, max_read);
        }
    }
    sort_relays_by_health(&state, &mut out);
    out
}

/// Resolves relays for NIP-60/61 Cashu Wallet sync (`17375`, `7375`, `7376`, `9321`, `10019`):
/// combines explicit relays, user NIP-65 read+write relays, major public relays, and Earthly relay.
pub(crate) fn resolve_wallet_relays(explicit: &[String]) -> Vec<String> {
    let norm_explicit: Vec<String> = explicit
        .iter()
        .filter_map(|u| normalize_relay_url(u))
        .collect();
    if is_all_local_relays(&norm_explicit) {
        return norm_explicit;
    }

    let state = snapshot_relay_manager_state();
    let max_read = state
        .max_relay_connections
        .clamp(MIN_MAX_RELAY_CONNECTIONS as usize, MAX_MAX_RELAY_CONNECTIONS as usize);
    let mut out = Vec::new();
    push_unique_relay(&mut out, PRIMARY_EARTHLY_RELAY, max_read);
    for url in &norm_explicit {
        if !is_profile_directory_relay(url) {
            push_unique_relay(&mut out, url, max_read);
        }
    }
    if state.public_relays_enabled {
        for url in DEFAULT_PUBLIC_RELAYS {
            push_unique_relay(&mut out, url, max_read);
        }
        for url in &state.configured_relays {
            if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                push_unique_relay(&mut out, url, max_read);
            }
        }
        if state.auto_discover_global_relays {
            for url in &state.discovered_global_relays {
                if !is_local_or_private_relay_url(url) && !is_profile_directory_relay(url) {
                    push_unique_relay(&mut out, url, max_read);
                }
            }
        }
    }
    for entry in &state.nip65_entries {
        if !is_local_or_private_relay_url(&entry.url) && !is_profile_directory_relay(&entry.url) {
            push_unique_relay(&mut out, &entry.url, max_read);
        }
    }
    sort_relays_by_health(&state, &mut out);
    out
}

/// Returns the set of currently connected relay URLs in the shared pool (if initialized).
pub(crate) async fn connected_relay_urls() -> HashMap<String, bool> {
    let client = {
        let guard = relay_pool_lock().read().await;
        guard.as_ref().map(|p| p.client.clone())
    };
    let mut map = HashMap::new();
    if let Some(client) = client {
        for (url, relay) in client.relays().await {
            if let Some(norm) = normalize_relay_url(&url.to_string()) {
                map.insert(norm, relay.is_connected());
            }
        }
    }
    map
}

fn blossom_data_dir_lock() -> &'static StdRwLock<Option<PathBuf>> {
    BLOSSOM_DATA_DIR.get_or_init(|| StdRwLock::new(None))
}

fn blossom_cache_lock() -> &'static Mutex<BlossomBlobCache> {
    BLOSSOM_CACHE.get_or_init(|| {
        let dir = blossom_data_dir_lock()
            .read()
            .ok()
            .and_then(|g| g.clone())
            .map(|p| p.join(BLOSSOM_SUBDIR));
        Mutex::new(BlossomBlobCache::new(dir, BLOSSOM_CACHE_MAX_BYTES))
    })
}

/// Rejects third-party non-GeoJSON `kind 37515` events (e.g. `treasures`
/// geocaching notes on public relays) before they ever enter `NostrLMDB`,
/// preventing non-Earthly events from crowding out cached maps on restart.
#[flutter_rust_bridge::frb(ignore)]
#[derive(Debug)]
struct EarthlyAdmitPolicy {}

#[flutter_rust_bridge::frb(ignore)]
impl AdmitPolicy for EarthlyAdmitPolicy {
    fn admit_event<'a>(
        &'a self,
        _relay_url: &'a RelayUrl,
        _subscription_id: &'a SubscriptionId,
        event: &'a Event,
    ) -> BoxedFuture<'a, Result<AdmitStatus, PolicyError>> {
        let reject = event.kind.as_u16() == 37_515 && !event.content.trim_start().starts_with('{');
        Box::pin(async move {
            if reject {
                Ok(AdmitStatus::rejected(
                    "non-GeoJSON kind 37515 event ignored by Earthly",
                ))
            } else {
                Ok(AdmitStatus::Success)
            }
        })
    }
}

/// Primary + large-event authoritative Earthly mirrors (`>64 KB` GeoJSON maps).
#[flutter_rust_bridge::frb(ignore)]
pub(crate) fn is_authoritative_earthly_relay(url: &str) -> bool {
    matches!(url, PRIMARY_EARTHLY_RELAY | "wss://relay.primal.net")
}

fn build_memory_client() -> Client {
    let db = MemoryDatabase::with_opts(MemoryDatabaseOptions {
        events: true,
        max_events: Some(35_000),
    });
    Client::builder()
        .database(db)
        .admit_policy(EarthlyAdmitPolicy {})
        .build()
}

fn build_lmdb_client(data_dir: &Path) -> Result<Client, String> {
    let lmdb_dir = data_dir.join(LMDB_SUBDIR);
    std::fs::create_dir_all(&lmdb_dir)
        .map_err(|err| format!("failed to create nostr-cache.lmdb directory: {err}"))?;
    let db = NostrLMDB::builder(&lmdb_dir)
        .map_size(LMDB_MAP_SIZE_BYTES)
        .max_readers(64)
        .build()
        .map_err(|err| format!("failed to open nostr-cache.lmdb: {err}"))?;
    Ok(Client::builder()
        .database(db)
        .admit_policy(EarthlyAdmitPolicy {})
        .build())
}

fn update_blossom_cache_dir(data_dir: Option<&Path>) {
    let cache_dir = data_dir.map(|d| d.join(BLOSSOM_SUBDIR));
    if let Ok(mut guard) = blossom_data_dir_lock().write() {
        *guard = data_dir.map(Path::to_path_buf);
    }
    if let Some(cache_mutex) = BLOSSOM_CACHE.get() {
        if let Ok(mut cache) = cache_mutex.lock() {
            cache.set_cache_dir(cache_dir);
        }
    }
}

async fn ensure_relays_connected(client: &Client, relay_urls: &[String]) -> Result<(), String> {
    let existing = client.relays().await;
    let mut needs_connect = false;
    let mut valid_count = 0usize;
    let mut last_err: Option<String> = None;

    for raw in relay_urls {
        let Some(clean) = normalize_relay_url(raw) else {
            if !raw.trim().is_empty() {
                last_err = Some(format!("invalid relay URL {}", raw.trim()));
            }
            continue;
        };
        let parsed = match RelayUrl::parse(&clean) {
            Ok(url) => url,
            Err(err) => {
                last_err = Some(format!("invalid relay URL {clean}: {err}"));
                continue;
            }
        };
        valid_count += 1;
        if let Some(relay) = existing.get(&parsed) {
            if !relay.is_connected() {
                needs_connect = true;
            }
        } else {
            if let Err(err) = client.add_relay(&parsed).await {
                last_err = Some(format!("failed to add relay {clean}: {err}"));
                continue;
            }
            needs_connect = true;
        }
    }

    if valid_count == 0 && !relay_urls.is_empty() {
        return Err(last_err.unwrap_or_else(|| "no valid relay URLs provided".to_owned()));
    }

    if needs_connect {
        client.connect().await;
    }
    Ok(())
}

/// Waits until `relay` reaches `RelayStatus::Connected`, returning `false`
/// immediately if its connection attempt already transitioned to `Disconnected`,
/// `Terminated`, or `Banned` (unlike `Relay::wait_for_connection`, which hangs
/// for the full timeout while `Disconnected` in auto-reconnect backoff).
#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn wait_until_connected_or_failed(relay: &Relay, timeout: Duration) -> bool {
    ensure_relay_connected_for_query(relay, timeout, false).await
}

/// Ensures `relay` is connected for a query; when `force_wake` is true and the
/// relay is sleeping inside `nostr-sdk`'s 10–60s `Disconnected` backoff loop
/// (common after mobile VPN toggles or Android background resume), terminates
/// the sleeping backoff task and immediately performs `try_connect(timeout)`.
#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn ensure_relay_connected_for_query(
    relay: &Relay,
    timeout: Duration,
    force_wake: bool,
) -> bool {
    if relay.is_connected() {
        return true;
    }
    let initial = relay.status();
    if matches!(initial, RelayStatus::Banned) {
        return false;
    }
    if matches!(
        initial,
        RelayStatus::Disconnected | RelayStatus::Terminated | RelayStatus::Sleeping
    ) {
        if !force_wake {
            return false;
        }
        relay.disconnect();
        tokio::time::sleep(Duration::from_millis(30)).await;
        return relay.try_connect(timeout).await.is_ok() || relay.is_connected();
    }

    let deadline = Instant::now() + timeout;
    loop {
        let status = relay.status();
        match status {
            RelayStatus::Connected => return true,
            RelayStatus::Banned => return false,
            RelayStatus::Disconnected | RelayStatus::Terminated | RelayStatus::Sleeping => {
                if force_wake {
                    let remaining = deadline.saturating_duration_since(Instant::now());
                    if remaining >= Duration::from_millis(600) {
                        relay.disconnect();
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        return relay.try_connect(remaining).await.is_ok() || relay.is_connected();
                    }
                }
                return false;
            }
            RelayStatus::Initialized | RelayStatus::Pending | RelayStatus::Connecting => {
                if Instant::now() >= deadline {
                    return relay.is_connected();
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        }
    }
}

#[flutter_rust_bridge::frb(ignore)]
#[derive(Clone, Debug)]
pub(crate) struct QuorumFetchOpts {
    pub connect_timeout: Duration,
    pub per_relay_timeout: Duration,
    pub quorum_grace: Duration,
    pub min_quorum_relays: usize,
    pub expected_coordinates: Option<HashSet<String>>,
    pub expected_authors_kind0: Option<HashSet<String>>,
}

#[flutter_rust_bridge::frb(ignore)]
impl Default for QuorumFetchOpts {
    fn default() -> Self {
        Self {
            connect_timeout: Duration::from_millis(4_500),
            per_relay_timeout: Duration::from_secs(12),
            quorum_grace: Duration::from_millis(1_400),
            min_quorum_relays: 2,
            expected_coordinates: None,
            expected_authors_kind0: None,
        }
    }
}

#[flutter_rust_bridge::frb(ignore)]
#[derive(Clone, Debug)]
pub(crate) struct QuorumFetchResult {
    pub events: Vec<Event>,
    pub primary_succeeded: bool,
}

/// Non-blocking multi-relay event fetcher that wakes sleeping priority relays,
/// skips quarantined dead relays, returns within ~150 ms as soon as requested
/// coordinates/profiles are all found, and NEVER prematurely aborts
/// authoritative relays (`relay.earthly.city`, `relay.primal.net`) while
/// requested coordinates are still missing.
#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn fetch_events_quorum_detailed(
    client: &Client,
    urls: &[String],
    filter: Filter,
    opts: QuorumFetchOpts,
) -> QuorumFetchResult {
    let mut deduped = Vec::new();
    for raw in urls {
        if let Some(norm) = normalize_relay_url(raw) {
            if !deduped.contains(&norm) {
                deduped.push(norm);
            }
        }
    }
    if deduped.is_empty() {
        return QuorumFetchResult {
            events: Vec::new(),
            primary_succeeded: false,
        };
    }

    let now = unix_now_secs();
    let state = snapshot_relay_manager_state();
    let non_quarantined_count = deduped
        .iter()
        .filter(|u| {
            *u == PRIMARY_EARTHLY_RELAY
                || !state
                    .telemetry
                    .get(*u)
                    .is_some_and(|t| t.quarantined_until_secs > now)
        })
        .count();

    let active_urls: Vec<String> = if non_quarantined_count >= 2 {
        deduped
            .into_iter()
            .filter(|u| {
                u == PRIMARY_EARTHLY_RELAY
                    || !state
                        .telemetry
                        .get(u)
                        .is_some_and(|t| t.quarantined_until_secs > now)
            })
            .collect()
    } else {
        deduped
    };

    let has_primary = active_urls.iter().any(|u| u == PRIMARY_EARTHLY_RELAY);
    let authoritative_total = active_urls
        .iter()
        .filter(|u| is_authoritative_earthly_relay(u))
        .count();
    let has_expected_coords = opts
        .expected_coordinates
        .as_ref()
        .is_some_and(|s| !s.is_empty());
    let active_len = active_urls.len();
    let mut join_set = JoinSet::new();

    for url in active_urls {
        let client_c = client.clone();
        let filter_c = filter.clone();
        let is_primary = url == PRIMARY_EARTHLY_RELAY;
        let is_auth = is_authoritative_earthly_relay(&url);
        let connect_to = if is_primary {
            opts.connect_timeout.max(Duration::from_millis(6_000))
        } else if is_auth {
            opts.connect_timeout.max(Duration::from_millis(4_500))
        } else {
            opts.connect_timeout
        };
        let force_wake = is_primary || is_auth || has_expected_coords;
        let req_to = opts.per_relay_timeout;
        join_set.spawn(async move {
            let t0 = Instant::now();
            let Ok(parsed) = RelayUrl::parse(&url) else {
                return (url, Err("invalid url".to_owned()), 0u32);
            };
            let Ok(relay) = client_c.relay(&parsed).await else {
                return (url, Err("relay not registered".to_owned()), 0u32);
            };
            if !ensure_relay_connected_for_query(&relay, connect_to, force_wake).await {
                return (
                    url,
                    Err("relay not connected".to_owned()),
                    t0.elapsed().as_millis() as u32,
                );
            }
            match relay
                .fetch_events(filter_c, req_to, ReqExitPolicy::ExitOnEOSE)
                .await
            {
                Ok(events) => {
                    let list: Vec<Event> = events.into_iter().collect();
                    (url, Ok(list), t0.elapsed().as_millis() as u32)
                }
                Err(err) => (url, Err(err.to_string()), t0.elapsed().as_millis() as u32),
            }
        });
    }

    let mut seen_ids = HashSet::new();
    let mut out = Vec::new();
    let mut found_coords = HashSet::new();
    let mut found_authors0 = HashSet::new();
    let mut ok_count = 0usize;
    let mut primary_finished = !has_primary;
    let mut primary_succeeded = !has_primary;
    let mut authoritative_finished = 0usize;
    let mut grace_deadline: Option<tokio::time::Instant> = None;
    let target_quorum = opts.min_quorum_relays.min(active_len).max(1);

    loop {
        let next_item = if let Some(deadline) = grace_deadline {
            match tokio::time::timeout_at(deadline, join_set.join_next()).await {
                Ok(res) => res,
                Err(_) => {
                    join_set.abort_all();
                    break;
                }
            }
        } else {
            join_set.join_next().await
        };

        let Some(joined) = next_item else {
            break;
        };
        let Ok((url, res, elapsed_ms)) = joined else {
            continue;
        };

        if url == PRIMARY_EARTHLY_RELAY {
            primary_finished = true;
            if res.is_ok() {
                primary_succeeded = true;
            }
        }
        if is_authoritative_earthly_relay(&url) {
            authoritative_finished = authoritative_finished.saturating_add(1);
        }

        match res {
            Ok(events) => {
                ok_count += 1;
                record_relay_query_ok(&url, elapsed_ms);
                for ev in events {
                    if ev.kind.as_u16() == 0 {
                        found_authors0.insert(ev.pubkey.to_hex());
                    }
                    if let Some(d) = ev.tags.identifier() {
                        found_coords.insert(format!(
                            "{}:{}:{d}",
                            ev.kind.as_u16(),
                            ev.pubkey.to_hex()
                        ));
                    }
                    if seen_ids.insert(ev.id) {
                        out.push(ev);
                    }
                }
            }
            Err(_) => {
                record_relay_query_failure(&url);
            }
        }

        if let Some(ref wanted) = opts.expected_coordinates {
            if !wanted.is_empty() && wanted.is_subset(&found_coords) {
                let fast = tokio::time::Instant::now() + Duration::from_millis(150);
                grace_deadline = Some(grace_deadline.map_or(fast, |cur| cur.min(fast)));
            }
        }
        if let Some(ref wanted_pks) = opts.expected_authors_kind0 {
            if !wanted_pks.is_empty() && wanted_pks.is_subset(&found_authors0) {
                let fast = tokio::time::Instant::now() + Duration::from_millis(150);
                grace_deadline = Some(grace_deadline.map_or(fast, |cur| cur.min(fast)));
            }
        }

        if grace_deadline.is_none() && ok_count >= target_quorum {
            if has_expected_coords {
                // While requested coordinates are STILL missing, never let fast
                // empty relays abort `relay.earthly.city` or `relay.primal.net`!
                if primary_finished && authoritative_finished >= authoritative_total {
                    let grace = opts.quorum_grace.max(Duration::from_millis(2_200));
                    grace_deadline = Some(tokio::time::Instant::now() + grace);
                }
            } else if primary_succeeded {
                grace_deadline = Some(tokio::time::Instant::now() + opts.quorum_grace);
            } else if primary_finished && authoritative_finished >= authoritative_total {
                // Primary failed/timed out, but wait for authoritative mirror (Primal)
                // plus a generous grace window before winding down.
                let grace = opts.quorum_grace.max(Duration::from_secs(3));
                grace_deadline = Some(tokio::time::Instant::now() + grace);
            }
        }
    }

    QuorumFetchResult {
        events: out,
        primary_succeeded,
    }
}

#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn fetch_events_quorum(
    client: &Client,
    urls: &[String],
    filter: Filter,
    opts: QuorumFetchOpts,
) -> Vec<Event> {
    fetch_events_quorum_detailed(client, urls, filter, opts)
        .await
        .events
}

/// Dedicated fresh-socket fallback for targeted coordinates (`fetch_maps_by_addresses`,
/// `fetch_entity_by_address`): bypasses any VPN-wedged/half-open pooled sockets by
/// opening a clean ephemeral connection directly to authoritative relays and
/// persisting every recovered event into `pool_client`'s `NostrLMDB` cache.
#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn direct_fresh_fetch_and_cache(
    pool_client: &Client,
    urls: &[String],
    filter: Filter,
    expected_coords: &HashSet<String>,
) -> Vec<Event> {
    let mut targets = Vec::new();
    for raw in urls {
        if let Some(norm) = normalize_relay_url(raw) {
            if !targets.contains(&norm) {
                targets.push(norm);
            }
        }
    }
    if targets.is_empty() {
        return Vec::new();
    }

    let ephemeral = Client::builder()
        .admit_policy(EarthlyAdmitPolicy {})
        .build();
    for url in &targets {
        let _ = ephemeral.add_relay(url).await;
    }

    let mut join_set = JoinSet::new();
    for url in targets {
        let client_c = ephemeral.clone();
        let filter_c = filter.clone();
        join_set.spawn(async move {
            let Ok(parsed) = RelayUrl::parse(&url) else {
                return Vec::new();
            };
            let Ok(relay) = client_c.relay(&parsed).await else {
                return Vec::new();
            };
            if relay.try_connect(Duration::from_secs(6)).await.is_err() {
                return Vec::new();
            }
            match relay
                .fetch_events(filter_c, Duration::from_secs(12), ReqExitPolicy::ExitOnEOSE)
                .await
            {
                Ok(events) => events.into_iter().collect::<Vec<Event>>(),
                Err(_) => Vec::new(),
            }
        });
    }

    let mut seen_ids = HashSet::new();
    let mut found_coords = HashSet::new();
    let mut out = Vec::new();
    let mut fast_deadline: Option<tokio::time::Instant> = None;

    loop {
        let next = if let Some(dl) = fast_deadline {
            match tokio::time::timeout_at(dl, join_set.join_next()).await {
                Ok(v) => v,
                Err(_) => {
                    join_set.abort_all();
                    break;
                }
            }
        } else {
            join_set.join_next().await
        };
        let Some(joined) = next else {
            break;
        };
        let Ok(events) = joined else {
            continue;
        };
        for ev in events {
            if let Some(d) = ev.tags.identifier() {
                found_coords.insert(format!("{}:{}:{d}", ev.kind.as_u16(), ev.pubkey.to_hex()));
            }
            if seen_ids.insert(ev.id) {
                let _ = pool_client.database().save_event(&ev).await;
                out.push(ev);
            }
        }
        if !expected_coords.is_empty() && expected_coords.is_subset(&found_coords) {
            let fast = tokio::time::Instant::now() + Duration::from_millis(150);
            fast_deadline = Some(fast_deadline.map_or(fast, |cur| cur.min(fast)));
        }
    }

    ephemeral.disconnect().await;
    out
}

/// Wakes any sleeping/disconnected relays in the shared pool and clears stale
/// failure quarantines — called on mobile foreground resume (e.g. after VPN
/// toggle or Android Doze) and manual Story/catalog Retry actions.
pub async fn reconnect_relay_pool() -> Result<u32, String> {
    if let Ok(mut guard) = relay_manager_lock().write() {
        for telemetry in guard.telemetry.values_mut() {
            telemetry.consecutive_failures = 0;
            telemetry.quarantined_until_secs = 0;
        }
    }
    let client = {
        let guard = relay_pool_lock().read().await;
        guard.as_ref().map(|p| p.client.clone())
    };
    let Some(client) = client else {
        return Ok(0);
    };
    let relays = client.relays().await;
    let mut woken = 0u32;
    for (_, relay) in relays {
        if !relay.is_connected() {
            relay.disconnect();
            woken = woken.saturating_add(1);
        }
    }
    if woken > 0 {
        tokio::time::sleep(Duration::from_millis(35)).await;
        client.connect().await;
    }
    Ok(woken)
}

/// Reads the persisted last-full-catalog-sync timestamp (`<data_dir>/nostr-sync-state.json`).
pub(crate) fn read_catalog_sync_watermark(data_dir: &Path) -> Option<u64> {
    let raw = std::fs::read_to_string(data_dir.join(SYNC_WATERMARK_FILE)).ok()?;
    let val: serde_json::Value = serde_json::from_str(&raw).ok()?;
    val.get("catalog_synced_at")
        .and_then(|v| v.as_u64())
        .filter(|ts| *ts > 0)
}

/// Persists the latest catalog sync timestamp (`<data_dir>/nostr-sync-state.json`).
pub(crate) fn write_catalog_sync_watermark(data_dir: &Path, synced_at_secs: u64) {
    let payload = serde_json::json!({
        "catalog_synced_at": synced_at_secs,
    });
    if let Ok(text) = serde_json::to_string(&payload) {
        let _ = std::fs::write(data_dir.join(SYNC_WATERMARK_FILE), text.as_bytes());
    }
}

/// Initializes the process-wide persistent Nostr relay pool backed by
/// `NostrLMDB` at `<data_dir>/nostr-cache.lmdb` and configures the disk-backed
/// Blossom cache at `<data_dir>/blossom_cache/`.
///
/// Reuses an existing pool if already initialized for the same `data_dir`.
pub async fn init_relay_pool(data_dir: String, relay_urls: Vec<String>) -> Result<(), String> {
    let trimmed_dir = data_dir.trim();
    let target_dir = if trimmed_dir.is_empty() {
        None
    } else {
        Some(PathBuf::from(trimmed_dir))
    };

    update_blossom_cache_dir(target_dir.as_deref());
    sync_configured_relays(&relay_urls);

    let effective_urls = if relay_urls.is_empty() {
        default_production_relay_urls()
    } else {
        resolve_read_relays(&relay_urls)
    };

    let client = {
        let mut guard = relay_pool_lock().write().await;
        match (&*guard, &target_dir) {
            (Some(existing), Some(wanted)) if existing.data_dir.as_ref() == Some(wanted) => {
                existing.client.clone()
            }
            (Some(existing), None) if existing.data_dir.is_none() => existing.client.clone(),
            (prev, Some(wanted)) => {
                if let Some(old) = prev {
                    old.client.disconnect().await;
                }
                let client = build_lmdb_client(wanted)?;
                *guard = Some(SharedRelayPool {
                    client: client.clone(),
                    data_dir: Some(wanted.clone()),
                });
                client
            }
            (prev, None) => {
                if let Some(old) = prev {
                    old.client.disconnect().await;
                }
                let client = build_memory_client();
                *guard = Some(SharedRelayPool {
                    client: client.clone(),
                    data_dir: None,
                });
                client
            }
        }
    };

    ensure_relays_connected(&client, &effective_urls).await
}

/// Returns the process-wide shared `nostr_sdk::Client` and optional `data_dir`
/// for instant local `NostrLMDB` queries without dialing any relays.
#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn shared_client_db_only() -> (Client, Option<PathBuf>) {
    let read_guard = relay_pool_lock().read().await;
    if let Some(pool) = &*read_guard {
        return (pool.client.clone(), pool.data_dir.clone());
    }
    drop(read_guard);
    let mut write_guard = relay_pool_lock().write().await;
    if let Some(pool) = &*write_guard {
        return (pool.client.clone(), pool.data_dir.clone());
    }
    let fallback = build_memory_client();
    *write_guard = Some(SharedRelayPool {
        client: fallback.clone(),
        data_dir: None,
    });
    (fallback, None)
}

/// Returns the process-wide shared `nostr_sdk::Client`, falling back to an
/// in-memory shared client if `init_relay_pool` has not been called yet, and
/// ensures all requested `relay_urls` are added and connected without tearing
/// down the pool between operations.
#[flutter_rust_bridge::frb(ignore)]
pub(crate) async fn shared_client(relay_urls: &[String]) -> Result<Client, String> {
    let client = {
        let read_guard = relay_pool_lock().read().await;
        if let Some(pool) = &*read_guard {
            pool.client.clone()
        } else {
            drop(read_guard);
            let mut write_guard = relay_pool_lock().write().await;
            if let Some(pool) = &*write_guard {
                pool.client.clone()
            } else {
                let fallback = build_memory_client();
                *write_guard = Some(SharedRelayPool {
                    client: fallback.clone(),
                    data_dir: None,
                });
                fallback
            }
        }
    };

    ensure_relays_connected(&client, relay_urls).await?;
    Ok(client)
}

/// Reads a cached Blossom GeoJSON payload by key (`sha256:<hex>` or URL),
/// refreshing its LRU position.
pub(crate) fn read_cached_blossom_blob(cache_key: &str) -> Option<String> {
    blossom_cache_lock().lock().ok()?.read(cache_key)
}

/// Writes a Blossom GeoJSON payload into the LRU cache (disk-backed when
/// `data_dir` was configured, in-memory fallback otherwise), evicting oldest
/// entries once total cached bytes exceed 64 MiB.
pub(crate) fn write_cached_blossom_blob(cache_key: &str, payload: &str) {
    if let Ok(mut guard) = blossom_cache_lock().lock() {
        guard.write(cache_key, payload);
    }
}

/// Bounded LRU blob cache supporting `<data_dir>/blossom_cache/` disk storage
/// with automatic fallback to in-memory LRU when no disk directory is set.
#[derive(Debug)]
pub(crate) struct BlossomBlobCache {
    cache_dir: Option<PathBuf>,
    max_bytes: usize,
    disk_order: VecDeque<(String, usize)>,
    disk_bytes: usize,
    disk_hydrated: bool,
    mem_entries: HashMap<String, String>,
    mem_order: VecDeque<(String, usize)>,
    mem_bytes: usize,
}

impl BlossomBlobCache {
    pub(crate) fn new(cache_dir: Option<PathBuf>, max_bytes: usize) -> Self {
        Self {
            cache_dir,
            max_bytes,
            disk_order: VecDeque::new(),
            disk_bytes: 0,
            disk_hydrated: false,
            mem_entries: HashMap::new(),
            mem_order: VecDeque::new(),
            mem_bytes: 0,
        }
    }

    pub(crate) fn set_cache_dir(&mut self, cache_dir: Option<PathBuf>) {
        if self.cache_dir != cache_dir {
            self.cache_dir = cache_dir;
            self.disk_order.clear();
            self.disk_bytes = 0;
            self.disk_hydrated = false;
        }
    }

    pub(crate) fn read(&mut self, cache_key: &str) -> Option<String> {
        if let Some(dir) = self.cache_dir.clone() {
            self.ensure_disk_hydrated(&dir);
            let file_name = cache_file_name(cache_key);
            let path = dir.join(&file_name);
            let content = match std::fs::read_to_string(&path) {
                Ok(text) => text,
                Err(_) => {
                    self.remove_disk_entry(&file_name);
                    return None;
                }
            };
            let size = content.len();
            self.touch_disk_entry(&file_name, size);
            self.persist_disk_index(&dir);
            Some(content)
        } else {
            let content = self.mem_entries.get(cache_key)?.clone();
            let size = content.len();
            self.touch_mem_entry(cache_key, size);
            Some(content)
        }
    }

    pub(crate) fn write(&mut self, cache_key: &str, payload: &str) {
        let size = payload.len();
        if size > self.max_bytes {
            return;
        }

        if let Some(dir) = self.cache_dir.clone() {
            if std::fs::create_dir_all(&dir).is_err() {
                return;
            }
            self.ensure_disk_hydrated(&dir);
            let file_name = cache_file_name(cache_key);
            let path = dir.join(&file_name);
            if std::fs::write(&path, payload.as_bytes()).is_err() {
                return;
            }
            self.touch_disk_entry(&file_name, size);
            while self.disk_bytes > self.max_bytes {
                let Some((evict_file, evict_size)) = self.disk_order.pop_front() else {
                    break;
                };
                self.disk_bytes = self.disk_bytes.saturating_sub(evict_size);
                let _ = std::fs::remove_file(dir.join(evict_file));
            }
            self.persist_disk_index(&dir);
        } else {
            self.mem_entries
                .insert(cache_key.to_owned(), payload.to_owned());
            self.touch_mem_entry(cache_key, size);
            while self.mem_bytes > self.max_bytes {
                let Some((evict_key, evict_size)) = self.mem_order.pop_front() else {
                    break;
                };
                self.mem_bytes = self.mem_bytes.saturating_sub(evict_size);
                self.mem_entries.remove(&evict_key);
            }
        }
    }

    fn ensure_disk_hydrated(&mut self, dir: &Path) {
        if self.disk_hydrated {
            return;
        }
        self.disk_hydrated = true;
        self.disk_order.clear();
        self.disk_bytes = 0;

        let index_path = dir.join(LRU_INDEX_FILE);
        if let Ok(raw) = std::fs::read_to_string(&index_path) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(entries) = parsed.get("entries").and_then(|v| v.as_array()) {
                    for entry in entries {
                        let Some(file_name) = entry.get("file_name").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let path = dir.join(file_name);
                        if let Ok(meta) = std::fs::metadata(&path) {
                            let actual_size = meta.len() as usize;
                            self.disk_bytes = self.disk_bytes.saturating_add(actual_size);
                            self.disk_order
                                .push_back((file_name.to_owned(), actual_size));
                        }
                    }
                }
            }
        }

        // Discover any unindexed `.geojson` files in `dir` (sorted by mtime).
        if let Ok(read_dir) = std::fs::read_dir(dir) {
            let mut extra = Vec::new();
            for entry in read_dir.flatten() {
                let path = entry.path();
                if path.extension().and_then(|e| e.to_str()) != Some("geojson") {
                    continue;
                }
                let Some(file_name) = path
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(str::to_owned)
                else {
                    continue;
                };
                if self.disk_order.iter().any(|(name, _)| name == &file_name) {
                    continue;
                }
                if let Ok(meta) = entry.metadata() {
                    let mtime = meta.modified().ok();
                    extra.push((mtime, file_name, meta.len() as usize));
                }
            }
            extra.sort_by_key(|(mtime, _, _)| *mtime);
            for (_, file_name, size) in extra {
                self.disk_bytes = self.disk_bytes.saturating_add(size);
                self.disk_order.push_back((file_name, size));
            }
        }
    }

    fn remove_disk_entry(&mut self, file_name: &str) {
        if let Some(pos) = self.disk_order.iter().position(|(name, _)| name == file_name) {
            if let Some((_, size)) = self.disk_order.remove(pos) {
                self.disk_bytes = self.disk_bytes.saturating_sub(size);
            }
        }
    }

    fn touch_disk_entry(&mut self, file_name: &str, size: usize) {
        self.remove_disk_entry(file_name);
        self.disk_bytes = self.disk_bytes.saturating_add(size);
        self.disk_order.push_back((file_name.to_owned(), size));
    }

    fn persist_disk_index(&self, dir: &Path) {
        let entries: Vec<serde_json::Value> = self
            .disk_order
            .iter()
            .map(|(file_name, size_bytes)| {
                serde_json::json!({
                    "file_name": file_name,
                    "size_bytes": size_bytes,
                })
            })
            .collect();
        let index = serde_json::json!({ "entries": entries });
        if let Ok(json) = serde_json::to_string(&index) {
            let _ = std::fs::write(dir.join(LRU_INDEX_FILE), json.as_bytes());
        }
    }

    fn touch_mem_entry(&mut self, key: &str, size: usize) {
        if let Some(pos) = self.mem_order.iter().position(|(k, _)| k == key) {
            if let Some((_, old_size)) = self.mem_order.remove(pos) {
                self.mem_bytes = self.mem_bytes.saturating_sub(old_size);
            }
        }
        self.mem_bytes = self.mem_bytes.saturating_add(size);
        self.mem_order.push_back((key.to_owned(), size));
    }
}

fn cache_file_name(cache_key: &str) -> String {
    let trimmed = cache_key.trim();
    let candidate = trimmed.strip_prefix("sha256:").unwrap_or(trimmed);
    if candidate.len() == 64 && candidate.bytes().all(|b| b.is_ascii_hexdigit()) {
        return format!("{}.geojson", candidate.to_ascii_lowercase());
    }
    let digest = format!("{:x}", Sha256::digest(trimmed.as_bytes()));
    format!("url-{digest}.geojson")
}

#[cfg(test)]
mod tests {
    use super::*;
    use nostr::{EventBuilder, Keys, Kind};
    use nostr_sdk::Filter;
    use tempfile::TempDir;

    #[test]
    fn disk_blossom_cache_evicts_least_recently_used_and_persists_across_reopen() {
        let dir = TempDir::new().unwrap();
        let cache_dir = dir.path().join(BLOSSOM_SUBDIR);

        let key_a = format!("sha256:{}", "a".repeat(64));
        let key_b = format!("sha256:{}", "b".repeat(64));
        let key_c = format!("sha256:{}", "c".repeat(64));

        let payload_a = "A".repeat(40);
        let payload_b = "B".repeat(40);
        let payload_c = "C".repeat(40);

        {
            let mut cache = BlossomBlobCache::new(Some(cache_dir.clone()), 100);
            cache.write(&key_a, &payload_a);
            cache.write(&key_b, &payload_b);
            // Reading A promotes it ahead of B in LRU order.
            assert_eq!(cache.read(&key_a).as_deref(), Some(payload_a.as_str()));
            // Writing C (total 120 > 100) must evict B, keeping A and C.
            cache.write(&key_c, &payload_c);

            assert_eq!(cache.read(&key_a).as_deref(), Some(payload_a.as_str()));
            assert!(cache.read(&key_b).is_none());
            assert_eq!(cache.read(&key_c).as_deref(), Some(payload_c.as_str()));
            assert!(!cache_dir.join(format!("{}.geojson", "b".repeat(64))).exists());
        }

        // Re-opening from disk preserves persisted index & entries.
        let mut reopened = BlossomBlobCache::new(Some(cache_dir), 100);
        assert_eq!(reopened.read(&key_a).as_deref(), Some(payload_a.as_str()));
        assert!(reopened.read(&key_b).is_none());
        assert_eq!(reopened.read(&key_c).as_deref(), Some(payload_c.as_str()));
    }

    #[test]
    fn memory_fallback_blossom_cache_evicts_lru_when_data_dir_unset() {
        let mut cache = BlossomBlobCache::new(None, 90);
        let payload_1 = "1".repeat(40);
        let payload_2 = "2".repeat(40);
        let payload_3 = "3".repeat(40);

        cache.write("https://blossom.example/1.geojson", &payload_1);
        cache.write("https://blossom.example/2.geojson", &payload_2);
        assert_eq!(
            cache.read("https://blossom.example/1.geojson").as_deref(),
            Some(payload_1.as_str())
        );

        cache.write("https://blossom.example/3.geojson", &payload_3);
        assert!(cache.read("https://blossom.example/1.geojson").is_some());
        assert!(cache.read("https://blossom.example/2.geojson").is_none());
        assert!(cache.read("https://blossom.example/3.geojson").is_some());
    }

    #[tokio::test]
    async fn lmdb_client_persists_events_for_offline_database_queries() {
        let dir = TempDir::new().unwrap();
        let client = build_lmdb_client(dir.path()).unwrap();

        let keys = Keys::generate();
        let event = EventBuilder::new(Kind::Custom(37_515), r#"{"type":"FeatureCollection","features":[]}"#)
            .tag(nostr::Tag::identifier("offline-lmdb-map"))
            .sign_with_keys(&keys)
            .unwrap();
        client.database().save_event(&event).await.unwrap();
        drop(client);

        // Re-open NostrLMDB at the same data_dir and verify offline query succeeds.
        let reopened = build_lmdb_client(dir.path()).unwrap();
        let found = reopened
            .database()
            .query(Filter::new().kind(Kind::Custom(37_515)).author(keys.public_key()))
            .await
            .unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found.first().unwrap().id, event.id);
    }

    #[tokio::test]
    async fn shared_client_reuses_pool_without_teardown() {
        let urls = vec!["wss://relay.earthly.city".to_owned()];
        let first = shared_client(&urls).await.unwrap();
        let second = shared_client(&urls).await.unwrap();
        let relays_first = first.relays().await;
        let relays_second = second.relays().await;
        assert!(relays_first.contains_key(&RelayUrl::parse("wss://relay.earthly.city").unwrap()));
        assert!(relays_second.contains_key(&RelayUrl::parse("wss://relay.earthly.city").unwrap()));
    }

    #[test]
    fn relay_manager_routing_respects_nip65_markers_mls_privacy_and_local_isolation() {
        // Guard against global state pollution across parallel unit tests.
        let prev = snapshot_relay_manager_state();
        set_relay_manager_public_enabled(true);
        sync_configured_relays(&default_production_relay_urls());
        merge_user_nip65_relays(
            "a".repeat(64),
            vec![
                RelayListEntryDto {
                    url: "wss://read-only.example/".to_owned(),
                    read: true,
                    write: false,
                },
                RelayListEntryDto {
                    url: "wss://write-only.example/".to_owned(),
                    read: false,
                    write: true,
                },
                RelayListEntryDto {
                    url: "wss://both.example".to_owned(),
                    read: true,
                    write: true,
                },
            ],
        );

        let seed = vec![PRIMARY_EARTHLY_RELAY.to_owned()];

        // 1. Entity reads include Earthly + public defaults + NIP-65 read relays (never write-only or purplepag.es).
        let reads = resolve_read_relays(&seed);
        assert!(reads.contains(&PRIMARY_EARTHLY_RELAY.to_owned()));
        assert!(reads.contains(&"wss://relay.damus.io".to_owned()));
        assert!(reads.contains(&"wss://nos.lol".to_owned()));
        assert!(reads.contains(&"wss://relay.primal.net".to_owned()));
        assert!(reads.contains(&"wss://read-only.example".to_owned()));
        assert!(reads.contains(&"wss://both.example".to_owned()));
        assert!(!reads.contains(&"wss://write-only.example".to_owned()));
        assert!(!reads.contains(&PROFILE_DISCOVERY_RELAY.to_owned()));

        // 2. Public geo, story, atlas, sighting, comment, reaction, and wallet writes include
        // Earthly + public defaults + NIP-65 write relays (never read-only or purplepag.es).
        for public_kind in [
            37_515u16, 37_517, 37_518, 37_520, 37_522, 37_528, 30_023, 7, 7_375, 7_376, 9_321,
            10_019, 17_375,
        ] {
            let writes = resolve_write_relays(&seed, Some(public_kind));
            assert!(writes.contains(&PRIMARY_EARTHLY_RELAY.to_owned()), "kind {public_kind}");
            assert!(writes.contains(&"wss://relay.damus.io".to_owned()), "kind {public_kind}");
            assert!(writes.contains(&"wss://nos.lol".to_owned()), "kind {public_kind}");
            assert!(writes.contains(&"wss://relay.primal.net".to_owned()), "kind {public_kind}");
            assert!(writes.contains(&"wss://write-only.example".to_owned()), "kind {public_kind}");
            assert!(writes.contains(&"wss://both.example".to_owned()), "kind {public_kind}");
            assert!(!writes.contains(&"wss://read-only.example".to_owned()), "kind {public_kind}");
            assert!(!writes.contains(&PROFILE_DISCOVERY_RELAY.to_owned()), "kind {public_kind}");
        }

        // 3. Profile (kind 0) and NIP-65 (kind 10002) writes include purplepag.es!
        let profile_writes = resolve_write_relays(&seed, Some(0));
        assert!(profile_writes.contains(&PROFILE_DISCOVERY_RELAY.to_owned()));
        let nip65_writes = resolve_write_relays(&seed, Some(10_002));
        assert!(nip65_writes.contains(&PROFILE_DISCOVERY_RELAY.to_owned()));

        // 4. Profile discovery reads include purplepag.es + public relays + NIP-65 read relays.
        let prof_reads = resolve_profile_discovery_relays(&seed);
        assert!(prof_reads.contains(&PROFILE_DISCOVERY_RELAY.to_owned()));
        assert!(prof_reads.contains(&"wss://relay.damus.io".to_owned()));
        assert!(prof_reads.contains(&"wss://read-only.example".to_owned()));

        // 5. NIP-60 wallet relays include Earthly + public relays + all NIP-65 relays (excluding purplepag.es).
        let wallet = resolve_wallet_relays(&seed);
        assert!(wallet.contains(&PRIMARY_EARTHLY_RELAY.to_owned()));
        assert!(wallet.contains(&"wss://relay.damus.io".to_owned()));
        assert!(wallet.contains(&"wss://read-only.example".to_owned()));
        assert!(wallet.contains(&"wss://write-only.example".to_owned()));
        assert!(!wallet.contains(&PROFILE_DISCOVERY_RELAY.to_owned()));

        // 6. Private MLS kinds MUST NEVER expand to public relays!
        for private_kind in [444u16, 445, 1059, 25_910] {
            let mls_targets = resolve_write_relays(&seed, Some(private_kind));
            assert_eq!(mls_targets, vec![PRIMARY_EARTHLY_RELAY.to_owned()]);
        }

        // 7. Loopback / LAN-only relay targets MUST NEVER fan out to public relays!
        let lan_only = vec!["ws://127.0.0.1:7777".to_owned(), "ws://192.168.1.42:8080".to_owned()];
        assert_eq!(resolve_read_relays(&lan_only), lan_only);
        assert_eq!(resolve_write_relays(&lan_only, Some(37_515)), lan_only);
        assert_eq!(resolve_profile_discovery_relays(&lan_only), lan_only);
        assert_eq!(resolve_wallet_relays(&lan_only), lan_only);
        assert_eq!(resolve_zap_read_relays(&lan_only), lan_only);

        // 8. Disabling public_relays_enabled MUST gate DEFAULT_PUBLIC_RELAYS across
        // ALL resolvers (including zap reads and Cashu wallet sync).
        set_relay_manager_public_enabled(false);
        sync_configured_relays(&[PRIMARY_EARTHLY_RELAY.to_owned()]);
        merge_user_nip65_relays("a".repeat(64), Vec::new());
        for list in [
            resolve_read_relays(&seed),
            resolve_write_relays(&seed, Some(37_515)),
            resolve_profile_discovery_relays(&seed),
            resolve_zap_read_relays(&seed),
            resolve_wallet_relays(&seed),
        ] {
            for default_pub in DEFAULT_PUBLIC_RELAYS {
                assert!(
                    !list.iter().any(|u| u == default_pub),
                    "expected {default_pub} to be excluded when public_relays_enabled=false; got {list:?}"
                );
            }
            assert!(list.contains(&PRIMARY_EARTHLY_RELAY.to_owned()));
        }

        // Restore previous state.
        if let Ok(mut guard) = relay_manager_lock().write() {
            *guard = prev;
        }
    }

    #[test]
    fn relay_manager_quarantines_dead_relays_ranks_by_rtt_and_scales_with_discovered_pool() {
        let prev = snapshot_relay_manager_state();
        set_relay_manager_public_enabled(true);
        set_relay_manager_pool_preferences(true, 16);
        sync_configured_relays(&[
            PRIMARY_EARTHLY_RELAY.to_owned(),
            "wss://relay.damus.io".to_owned(),
            "wss://relay.primal.net".to_owned(),
            "wss://nos.lol".to_owned(),
        ]);
        merge_discovered_global_relays(&[
            "wss://fast-global-1.example".to_owned(),
            "wss://fast-global-2.example".to_owned(),
        ]);

        // Record fast RTT on fast-global-1 & primal, slower on nos.lol, and 2 failures on damus.io.
        record_relay_query_ok("wss://fast-global-1.example", 45);
        record_relay_query_ok("wss://relay.primal.net", 65);
        record_relay_query_ok("wss://nos.lol", 340);
        record_relay_query_failure("wss://relay.damus.io");
        record_relay_query_failure("wss://relay.damus.io");
        // Even if primary Earthly relay fails transiently, it must NEVER be quarantined or demoted from slot 0.
        record_relay_query_failure(PRIMARY_EARTHLY_RELAY);
        record_relay_query_failure(PRIMARY_EARTHLY_RELAY);

        let seed = vec![PRIMARY_EARTHLY_RELAY.to_owned()];
        let reads = resolve_read_relays(&seed);
        assert_eq!(reads.first().map(String::as_str), Some(PRIMARY_EARTHLY_RELAY));
        assert!(reads.contains(&"wss://fast-global-1.example".to_owned()));
        assert!(reads.contains(&"wss://fast-global-2.example".to_owned()));
        assert!(reads.len() <= 16);

        let pos_fast = reads
            .iter()
            .position(|u| u == "wss://fast-global-1.example")
            .unwrap();
        let pos_primal = reads
            .iter()
            .position(|u| u == "wss://relay.primal.net")
            .unwrap();
        let pos_nos = reads.iter().position(|u| u == "wss://nos.lol").unwrap();
        let pos_damus = reads
            .iter()
            .position(|u| u == "wss://relay.damus.io")
            .unwrap();
        assert!(
            pos_fast < pos_nos && pos_primal < pos_nos,
            "lower-RTT healthy relays must rank ahead of slower relays: {reads:?}"
        );
        assert!(
            pos_nos < pos_damus,
            "quarantined dead relay must sort behind all healthy relays: {reads:?}"
        );

        // Disabling auto_discover_global_relays stops including NIP-66 discovered pool relays.
        set_relay_manager_pool_preferences(false, 12);
        let reads_no_auto = resolve_read_relays(&seed);
        assert!(!reads_no_auto.contains(&"wss://fast-global-1.example".to_owned()));
        assert!(reads_no_auto.len() <= 12);

        if let Ok(mut guard) = relay_manager_lock().write() {
            *guard = prev;
        }
    }

    #[test]
    fn catalog_sync_watermark_persists_and_reads_cleanly() {
        let dir = TempDir::new().unwrap();
        assert_eq!(read_catalog_sync_watermark(dir.path()), None);
        write_catalog_sync_watermark(dir.path(), 1_798_500_123);
        assert_eq!(
            read_catalog_sync_watermark(dir.path()),
            Some(1_798_500_123)
        );
    }

    #[tokio::test]
    async fn earthly_admit_policy_rejects_non_geojson_kind_37515_treasures_events() {
        let policy = EarthlyAdmitPolicy {};
        let relay = RelayUrl::parse("wss://relay.ditto.pub").unwrap();
        let sub_id = SubscriptionId::new("sub-1");
        let keys = Keys::generate();

        let treasures_ev = EventBuilder::new(Kind::Custom(37_515), "There is a unique little bush.")
            .tag(nostr::Tag::identifier("cache-1749541279384-r7x2rs"))
            .sign_with_keys(&keys)
            .unwrap();
        let geo_ev = EventBuilder::new(
            Kind::Custom(37_515),
            r#"{"type":"FeatureCollection","features":[]}"#,
        )
        .tag(nostr::Tag::identifier("cuba-map"))
        .sign_with_keys(&keys)
        .unwrap();
        let profile_ev = EventBuilder::new(Kind::Metadata, r#"{"name":"earthly"}"#)
            .sign_with_keys(&keys)
            .unwrap();

        assert!(matches!(
            policy.admit_event(&relay, &sub_id, &treasures_ev).await.unwrap(),
            AdmitStatus::Rejected { .. }
        ));
        assert!(matches!(
            policy.admit_event(&relay, &sub_id, &geo_ev).await.unwrap(),
            AdmitStatus::Success
        ));
        assert!(matches!(
            policy.admit_event(&relay, &sub_id, &profile_ev).await.unwrap(),
            AdmitStatus::Success
        ));
    }
}
