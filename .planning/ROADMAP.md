# Roadmap: Earthly

> **Last updated:** 2026-12-28

## Shipped Milestones

- ✅ **v1.1 AI Chat** — Phases 1–7 (shipped 2026-06-23) — see [`milestones/v1.1-ROADMAP.md`](milestones/v1.1-ROADMAP.md)
- ✅ **v1.2 Geo Entity Model Split** — Phases 8–13 (shipped 2026-07-03) — see [`milestones/v1.2-ROADMAP.md`](milestones/v1.2-ROADMAP.md)
- ✅ **v0.2.x Native Multi-Platform & Cordn v0.5 MLS** (shipped 2026-07 – 2026-10) — Flutter + Rust FFI app (legacy Tauri removed), Cordn v0.5 encrypted private maps/circles, Android Amber NIP-55 signer, opt-in NIP-60 Cashu wallet, GPU point clustering, Desk/Spaces drawers, NIP-66/NIP-11 relay manager, Zapstore release (`v0.2.0` / `v0.2.1`)
- ✅ **v1.3 Web Publishing, SEO, WebMCP & Stage Mode** (shipped 2026-10 – 2026-12) — SSR metadata/sitemaps/NIP-89, standalone pure map-editor library seam, Browse vs Author UI declutter, Reader **Stage Mode** (flat + globe, safe-frame padding, neon `feature-glow`, pulsing geo icons, 0px stage pins), Nostr-native `/s/<slug>` shortlink registry (`kind 37527`), **WebMCP** live authoring + GeoCatalog/Overpass integration, `NostrConnectSigner` session restore, **Cartographic Markup & Symbology Phases 1 & 2** (`docs/MARKUP-AND-SYMBOLOGY-SPEC.md`), and first-party GoatCounter analytics proxy

---

## Active & Planned Roadmap (2027 Q1)

### 1. Deployment & Hygiene (Immediate)
- [ ] **Commit & deploy Stage Mode v2 + shortlinks** — commit local `stageDirector.ts`, `stageMarkupIcons.ts`, `ReadRoute.tsx`, `reader.css` (neon glows, pulsing icons, 0px stage pins), and latest `config/shortlinks.json` (`/s/falklands`, `/s/futures`, `/s/cuba`) to production VPS and push to `origin/master`.
- [ ] **Repo hygiene cleanup** — remove untracked scratch artifacts in repo root (`all.json`, `houthis.json`, `lebanon.json`, `saudi-coalition.json`, `silkroad-dataset.json`, `southern-transitional.json`, loose PNG) or move to ignored scratch folder.

### 2. Cartographic Visualization — Phase 3: Quantitative Heatmaps (`MapPresentationV1`)
Full technical design documented in [`docs/MARKUP-AND-SYMBOLOGY-SPEC.md`](../docs/MARKUP-AND-SYMBOLOGY-SPEC.md#5-planned-phase-3-quantitative-heatmaps-mappresentationv1).

- [ ] **Zero new Nostr event kinds:** Keep raw quantitative `Point` measurements (`pm25`, `aqi`, `temp_c`, `density`, `value`, etc.) inside standard `kind 37515` Map events so datasets remain portable, reusable, and inspectable by any GeoJSON/Nostr client.
- [ ] **`MapPresentationV1` `heatmap` mode (`codec.ts` + `MapPresentationV1`):** Add an allowlisted, safe `heatmap` layer presentation block usable in `kind 37520` Story `earthly-view` blocks, `kind 37518` Atlases, and Reader/Editor display controls:
  - `weightProperty`: numeric property key on `Point` features (bounded, validated)
  - `domain`: `[min, max]` clamp & normalization range
  - `palette`: allowlisted color ramps (`thermal`, `viridis`, `magma`, `plasma`, `aqi-us`, `aqi-india`, `aqi-eu`, `diverging-rdylgn`) — no raw CSS/URL injection
  - `interpolation`: `'continuous'` (smooth gradient) or `'stepped'` (discrete regulatory bands)
  - `radiusPx` / `radiusMeters`, `intensity`, `opacity`, and `detailZoom` (auto-fading heatmap into exact clickable measurement stations as the user zooms in)
- [ ] **MapLibre GL native GPU `heatmap` renderer + auto-legend:** Render directly with MapLibre GL's built-in `heatmap` layer type (works across flat Mercator & 3D Globe with zero extra bundle dependencies) and auto-render a compact scale legend from `domain` + `palette`.
- [ ] **Editor, WebMCP & Stage Mode integration:** Expose heatmap preset controls in `MapDisplayPopover` / WebMCP presentation tools, and support animated palette/domain swaps inside Reader Stage Mode.
- [ ] **Flagship Launch Story & Video ("10 Places With the Worst Air Quality in the World" + Dual-Scale Demo):**
  - Curate a verified global PM2.5 dataset (OpenAQ / WAQI / IQAir) as one `kind 37515` Map.
  - Showcase two `earthly-view` presets over the **exact same raw PM2.5 dataset** flipping live between `palette: "aqi-india"` (CPCB) and `palette: "aqi-us"` (US EPA) to demonstrate visually how scale choice turns identical air readings from "moderate/green" to "unhealthy/purple".

### 3. Symbology & Atlas Polish
- [ ] **Atlas-pinned Symbol Packs (`kind 30030` on `kind 37518`)** — allow an Atlas (`/in/:atlas`) to pin NIP-30 Emoji Set packs so every Map opened in that Atlas automatically inherits domain icons and presets (`MARKUP-AND-SYMBOLOGY-SPEC.md` §4.3).
- [ ] **Scroll-linked Story camera (`STORY-07`)** — optional scrollytelling mode advancing `earthly-view` cameras smoothly as readers scroll Story prose.

### 4. Backend, Search & Governance Backlog
- [ ] **Geo-aware Search Rewrite** — replace Bluge full-text index on the Go relay (`docs/GEO_SEARCH_REWRITE.md`) to prevent VPS disk bloat and enable spatial+text discovery.
- [ ] **UX Orchestration State Collapse** — finish retiring legacy `viewMode` / `splitWithEditor` flags in favor of the unified `stance` model (`.planning/PROJECT.md`).
- [ ] **Community Moderation & WoT (`MOD-01` / `MOD-02`)** — NIP-72 approval/role lists and web-of-trust filtering for public Atlases.
- [ ] **Deferred v2 Entity Extensions** — external/sandbox-driven Beacons (`BEACON-05`), beacon trails (`BEACON-06`), encrypted beacons (`BEACON-07`), AI paste→Sighting ingest (`SIGHT-05`), geoprivacy obscuring (`SIGHT-06`), and NIP-5C Nostr-scrolls / WASM persistence.

---

## Historical Milestone Archive

<details>
<summary>✅ v1.1 AI Chat (Phases 1–7) — SHIPPED 2026-06-23</summary>

Data Ingest, Transform & Safe Authoring — turned the AI chat into a data-ingest-and-transformation workbench. Full details archived in [`milestones/v1.1-ROADMAP.md`](milestones/v1.1-ROADMAP.md).

- [x] Phase 1: Encrypted Settings Persistence (3/3 plans) — 2026-06-16
- [x] Phase 2: Tool Registry & Authoring API (6/6 plans) — 2026-06-16
- [x] Phase 3: File Ingest & Multimodal (6/6 plans) — 2026-06-17
- [x] Phase 4: Code Interpreter Sandbox (3/3 plans) — 2026-06-20
- [x] Phase 5: Dataset-Aware Safe Editing (5/5 plans) — 2026-06-21
- [x] Phase 6: AI Bulk Transform & Data-Driven Styling (5/5 plans) — 2026-06-22
- [x] Phase 7: Geometry Optimization (5/5 plans) — 2026-06-23

</details>

<details>
<summary>✅ v1.2 Geo Entity Model Split (Phases 8–13) — SHIPPED 2026-07-03</summary>

Split overloaded kind-37518 into Story (37520), slimmed Group/Atlas (37518), Live Beacon (37521), and Temporal Sighting (37522) over shared Phase-8 seams (`modelVersion='earthly/2'`, off-thread schema worker, NIP-40 expiry, NIP-32 `L`/`l`). Audit PASSED (30/30 reqs). Full details archived in [`milestones/v1.2-ROADMAP.md`](milestones/v1.2-ROADMAP.md) and [`milestones/v1.2-MILESTONE-AUDIT.md`](milestones/v1.2-MILESTONE-AUDIT.md).

- [x] Phase 8: Spec v2 + Foundation (5/5 plans) — 2026-06-25
- [x] Phase 9: Group / Topic — 37518 slimmed (6/6 plans) — 2026-06-26
- [x] Phase 10: Story / Article — 37520 (4/4 plans) — 2026-06-27
- [x] Phase 11: Temporal Sighting — 37522 (4/4 plans) — 2026-06-28
- [x] Phase 12: Live Beacon — 37521 (5/5 plans) — 2026-07-02
- [x] Phase 13: Cross-Cutting — comment/routing/Map Stack parity (7/7 plans) — 2026-07-03

</details>
