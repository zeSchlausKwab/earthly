#!/usr/bin/env bun
/**
 * Publish NIP-89 Application Handler events (kind 31990) for Earthly.
 *
 * Publishes one kind:31990 handler per distinct Earthly route prefix so NIP-89
 * clients unambiguously resolve each addressable kind (37515, 37518, 37520,
 * 37521, 37522) to its canonical URL template.
 *
 * Defaults to --dry-run (prints signed events without broadcasting).
 * Pass --publish to broadcast to public Nostr relays and wss://relay.earthly.city.
 *
 * Usage:
 *   bun scripts/publish-nip89.ts                 # dry-run
 *   bun scripts/publish-nip89.ts --publish       # broadcast to default relays
 *   bun scripts/publish-nip89.ts --publish --relays=wss://relay.earthly.city,wss://relay.primal.net
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { hexToBytes } from "@noble/hashes/utils.js";
import { decode, naddrEncode, npubEncode } from "nostr-tools/nip19";
import { finalizeEvent, getPublicKey, verifyEvent, type EventTemplate, type NostrEvent } from "nostr-tools/pure";
import {
  ARTICLE_KIND,
  GEO_EVENT_KIND,
  LIVE_BEACON_KIND,
  MAP_CONTEXT_KIND,
  TEMPORAL_SIGHTING_KIND,
} from "../src/lib/nostr/kinds";

const DEFAULT_RELAYS = [
  "wss://relay.earthly.city",
  "wss://relay.primal.net",
  "wss://relay.snort.social",
  "wss://relay.nos.social",
  "wss://relay.ditto.pub",
  "wss://offchain.pub",
  "wss://nostr.bitcoiner.social",
  "wss://relay.nostr.wirednet.jp",
  "wss://relay.damus.io",
  "wss://nos.lol",
];

const APP_METADATA = {
  name: "Earthly",
  display_name: "Earthly",
  about:
    "Collaborative GeoJSON mapping, geographic stories, atlases, and field sightings over Nostr.",
  picture:
    "https://npub1dmmh0futyszl4445mv4xrygkgsgj8vpu79yx3qyy9qxmz4pemtzqlqmc87.blossom.band/c5843af5175f0976b625605ee9a0476d61acc873140ee64df0af2b8103f6437f.jpg",
  banner: "https://earthly.city/static/og-default.png",
  website: "https://earthly.city",
  nip05: "_@earthly.city",
  lud16: "schlauskwab@minibits.cash",
};

interface HandlerSpec {
  d: string;
  kind: number;
  routePrefix: string;
  label: string;
  description: string;
}

const EARTHLY_HANDLERS: readonly HandlerSpec[] = [
  {
    d: "earthly-map",
    kind: GEO_EVENT_KIND,
    routePrefix: "https://earthly.city/map/<bech32>",
    label: "Earthly Maps",
    description: "View and collaborate on GeoJSON map datasets (kind 37515) on Earthly.",
  },
  {
    d: "earthly-atlas",
    kind: MAP_CONTEXT_KIND,
    routePrefix: "https://earthly.city/atlas/<bech32>",
    label: "Earthly Atlases",
    description: "Explore curated geographic atlases and map contexts (kind 37518) on Earthly.",
  },
  {
    d: "earthly-story",
    kind: ARTICLE_KIND,
    routePrefix: "https://earthly.city/read/<bech32>",
    label: "Earthly Stories",
    description: "Read map-linked geographic stories and field notes (kind 37520) on Earthly.",
  },
  {
    d: "earthly-live",
    kind: LIVE_BEACON_KIND,
    routePrefix: "https://earthly.city/live/<bech32>",
    label: "Earthly Live Beacons",
    description: "Follow live geographic beacons (kind 37521) on Earthly.",
  },
  {
    d: "earthly-sighting",
    kind: TEMPORAL_SIGHTING_KIND,
    routePrefix: "https://earthly.city/sighting/<bech32>",
    label: "Earthly Sightings",
    description: "View time-bounded geographic field sightings (kind 37522) on Earthly.",
  },
];

function readKeyFromEnvFile(filePath: string): string | undefined {
  if (!existsSync(filePath)) return undefined;
  const text = readFileSync(filePath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const match = /^APP_PRIVATE_KEY=(.+)$/.exec(line.trim());
    if (match?.[1]) {
      return match[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  return undefined;
}

function loadSecretKey(): Uint8Array {
  const raw =
    process.env.APP_PRIVATE_KEY?.trim() ||
    readKeyFromEnvFile(join(process.cwd(), ".env.production")) ||
    readKeyFromEnvFile(join(process.cwd(), ".env"));
  if (!raw) {
    throw new Error("APP_PRIVATE_KEY not found in environment, .env.production, or .env");
  }
  if (raw.startsWith("nsec1")) {
    const decoded = decode(raw);
    if (decoded.type !== "nsec") throw new Error("Invalid nsec in APP_PRIVATE_KEY");
    return decoded.data;
  }
  if (!/^[0-9a-f]{64}$/i.test(raw)) {
    throw new Error("APP_PRIVATE_KEY must be a 64-char hex key or nsec1...");
  }
  return hexToBytes(raw);
}

export function buildEarthlyHandlerTemplates(createdAt = Math.floor(Date.now() / 1000)): EventTemplate[] {
  return EARTHLY_HANDLERS.map((spec) => ({
    kind: 31990,
    created_at: createdAt,
    tags: [
      ["d", spec.d],
      ["k", String(spec.kind)],
      ["web", spec.routePrefix, "naddr"],
      ["web", spec.routePrefix],
      ["r", "https://earthly.city"],
      ["alt", `${spec.label} — NIP-89 application handler for kind ${spec.kind}`],
    ],
    content: JSON.stringify({
      ...APP_METADATA,
      name: spec.label,
      display_name: spec.label,
      about: spec.description,
    }),
  }));
}

interface PublishOutcome {
  relay: string;
  ok: boolean;
  message: string;
}

function publishToRelay(relay: string, event: NostrEvent, timeoutMs = 7000): Promise<PublishOutcome> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean, message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve({ relay, ok, message });
    };
    const ws = new WebSocket(relay);
    const timer = setTimeout(() => finish(false, "timeout"), timeoutMs);
    ws.onopen = () => {
      ws.send(JSON.stringify(["EVENT", event]));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as unknown[];
        if (msg[0] === "OK" && msg[1] === event.id) {
          finish(Boolean(msg[2]), String(msg[3] ?? ""));
        }
      } catch {
        // Ignore malformed frames
      }
    };
    ws.onerror = (err) => {
      finish(false, err instanceof Error ? err.message : "connection error");
    };
  });
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const shouldPublish = args.includes("--publish");
  const relaysArg = args.find((a) => a.startsWith("--relays="))?.slice("--relays=".length);
  const relays = relaysArg
    ? relaysArg.split(",").map((r) => r.trim()).filter(Boolean)
    : DEFAULT_RELAYS;

  const secretKey = loadSecretKey();
  const pubkey = getPublicKey(secretKey);
  const events = buildEarthlyHandlerTemplates().map((tpl) => {
    const signed = finalizeEvent(tpl, secretKey);
    if (!verifyEvent(signed)) throw new Error("Signature verification failed");
    return signed;
  });

  console.log(`Publisher pubkey: ${pubkey} (${npubEncode(pubkey)})`);
  console.log(`Mode: ${shouldPublish ? "PUBLISH" : "DRY-RUN (pass --publish to broadcast)"}`);
  console.log(`Events: ${events.length}`);

  for (const event of events) {
    const dTag = event.tags.find((t) => t[0] === "d")?.[1] ?? "";
    const naddr = naddrEncode({ kind: event.kind, pubkey: event.pubkey, identifier: dTag });
    console.log(`\n--- Handler d=${dTag} (${naddr}) ---`);
    console.log(JSON.stringify(event, null, 2));

    if (shouldPublish) {
      const results = await Promise.all(relays.map((relay) => publishToRelay(relay, event)));
      const accepted = results.filter((r) => r.ok);
      for (const r of results) {
        console.log(`  [${r.ok ? "OK" : "FAIL"}] ${r.relay}${r.message ? ` — ${r.message}` : ""}`);
      }
      console.log(`Accepted by ${accepted.length}/${results.length} relays.`);
      if (accepted.length === 0) process.exitCode = 1;
    }
  }
}
