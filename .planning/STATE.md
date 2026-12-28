---
gsd_state_version: 1.0
milestone: v1.3
milestone_name: Web Publishing, WebMCP, Stage Mode & Markup Symbology
status: Post-v1.3 active — preparing deployment & Phase 3 Heatmaps
last_updated: "2026-12-28T04:48:00Z"
last_activity: 2026-12-28 — Roadmap & Markup Spec updated with Phase 3 Heatmaps; Stage Mode v2 + /s/cuba live
---

# Project State

## Project Reference

- Roadmap: [`.planning/ROADMAP.md`](ROADMAP.md)
- Product Context: [`.planning/PROJECT.md`](PROJECT.md)
- Protocol Spec: [`SPEC.md`](../SPEC.md)
- Cartographic Markup & Symbology Spec (incl. Phase 3 Heatmaps): [`docs/MARKUP-AND-SYMBOLOGY-SPEC.md`](../docs/MARKUP-AND-SYMBOLOGY-SPEC.md)

**Core value:** The maintainer (and any user) can open the app for fun, not duty — classical map utility first, decentralized Nostr plumbing underneath, and AI/Stage authoring seamlessly layered on top.

## Current Position (2026-12-28)

- **Shipped since v1.2 (2026-07-03):**
  - Native Flutter + Rust FFI `v0.2.0` / `v0.2.1` release with Cordn v0.5 MLS encrypted circles, Amber NIP-55, opt-in NIP-60 Cashu wallet, GPU clustering, and NIP-66/NIP-11 relay manager (legacy Tauri app removed).
  - Web SEO/SSR + NIP-89 publisher + standalone pure map-editor library seam + Browse/Author declutter.
  - Reader **Stage Mode** (flat + globe, safe-frame camera padding, neon `feature-glow`, pulsing geo icons, 0px-anchored stage pins), Nostr-native `/s/<slug>` shortlink registry (`kind 37527`, 34 live slugs incl. `/s/falklands`, `/s/futures`, `/s/cuba`), **WebMCP** live authoring, `NostrConnectSigner` session restore, **Cartographic Markup & Symbology Phases 1 & 2**, and first-party GoatCounter analytics proxy.
- **Uncommitted local changes on `master` (ready to review, commit & deploy):**
  - Stage Mode v2 (`src/pages/read/stageDirector.ts`, `stageMarkupIcons.ts`, `ReadRoute.tsx`, `reader.css`, `stageDirector.test.ts` — 24/24 tests green, `dist/` built)
  - `config/shortlinks.json` (`/s/falklands`, `/s/malvinas`, `/s/futures`, `/s/unbuilt`, `/s/cuba`, `/s/cuba-2026` — already published live to `wss://relay.earthly.city`)

## Next Planned Work

1. **Commit & deploy Stage Mode v2** + tidy untracked scratch JSON/PNG files in repo root.
2. **Phase 3 Visualization — Quantitative Heatmaps (`MapPresentationV1` `heatmap` mode):**
   - Raw numeric `Point` datasets in `kind 37515` + allowlisted `heatmap` presentation overrides (`weightProperty`, `domain`, `palette`, `interpolation`, `radiusPx`/`radiusMeters`, `detailZoom`) in `MapPresentationV1` (`kind 37520` / `kind 37518`).
   - Native MapLibre GL GPU `heatmap` layer + auto-generated legend + WebMCP & Stage Mode support.
   - Reference showcase: **Global Air Quality (PM2.5)** single dataset flipping live between `aqi-india` (CPCB) and `aqi-us` (US EPA) scales + *"10 Places With the Worst Air Quality in the World"* Story & Short.
3. **Atlas-pinned Symbol Packs (`kind 30030` on `kind 37518`)**, **Geo-aware Search Rewrite** (replace Bluge), and remaining v1.0 UX `stance` cleanup.

## Key Recent Decisions (2026-10 – 2026-12)

- **Zero new Nostr kinds for cartographic markup, symbology & heatmaps:** Everything persists in standard `kind 37515` GeoJSON features + `MapPresentationV1` overrides (`kind 37518` / `kind 37520`) + standard NIP-30 `emoji` tags & `kind 30030` packs + `kind 37527` shortlink registry.
- **Data vs. Presentation split for Heatmaps:** Never bake color scales or interpolated raster grids into `kind 37515`. Store raw numeric station measurements (`pm25`, `temp_c`, `value`) in `37515` and let `MapPresentationV1` choose the color ramp, domain, and continuous vs. stepped bands — enabling instant live scale comparison (e.g. `aqi-india` vs `aqi-us`) over one verifiable dataset.
- **0px-anchored Stage Pins (`computeStagePinLayout`):** `.earthly-stage-pin` anchors at `0×0` on exact `(x, y)` coordinates with directional placement (`auto`/`top`/`bottom`/`left`/`right`) and viewport clamping, eliminating dot drift across portrait & landscape renders.
- **Production capture hygiene:** Never run `bun run dev` when capturing Stage Mode (wipes local relay); run `NODE_ENV=production PORT=3000 RELAY_URL=wss://relay.earthly.city bun src/index.ts` temporarily and stop immediately after capture.

## Deferred Backlog

| Category | Item | Notes |
| --- | --- | --- |
| Visualization | Atlas-pinned `kind 30030` Symbol Packs | `MARKUP-AND-SYMBOLOGY-SPEC.md` §4.3 |
| Story UX | Scroll-linked Story camera (`STORY-07`) | Scrollytelling camera sync |
| Search / Infra | Geo-aware relay search rewrite | Replace Bluge (`docs/GEO_SEARCH_REWRITE.md`) |
| UX Debt | Finish legacy `viewMode` → `stance` collapse | Carried from v1.0 (`PROJECT.md`) |
| Governance | NIP-72 moderation + WoT mute lists (`MOD-01`, `MOD-02`) | Public Atlas spam resilience |
| Entities v2 | `BEACON-05/06/07`, `SIGHT-05/06`, `NIP-5C` Nostr-scrolls | Deferred from v1.1 / v1.2 audits |
