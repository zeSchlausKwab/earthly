package earthlysearch

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"fiatjaf.com/nostr"
	"fiatjaf.com/nostr/eventstore/slicestore"
)

var testSecretKey = nostr.Generate()

func makeEvent(t *testing.T, kind nostr.Kind, content string, tags nostr.Tags) nostr.Event {
	t.Helper()
	evt := nostr.Event{
		Kind:      kind,
		CreatedAt: nostr.Now(),
		Content:   content,
		Tags:      tags,
		PubKey:    testSecretKey.Public(),
	}
	evt.SetID()
	return evt
}

func newTestBackend(t *testing.T) (*Backend, *slicestore.SliceStore) {
	t.Helper()
	raw := &slicestore.SliceStore{}
	if err := raw.Init(); err != nil {
		t.Fatal(err)
	}
	b := &Backend{Path: t.TempDir() + "/index", Raw: raw}
	if err := b.Init(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(b.Close)
	return b, raw
}

func saveBoth(t *testing.T, b *Backend, raw *slicestore.SliceStore, evt nostr.Event) {
	t.Helper()
	if err := raw.SaveEvent(evt); err != nil {
		t.Fatal(err)
	}
	if err := b.SaveEvent(evt); err != nil {
		t.Fatal(err)
	}
}

func collect(seq func(func(nostr.Event) bool)) []nostr.Event {
	var out []nostr.Event
	seq(func(evt nostr.Event) bool {
		out = append(out, evt)
		return true
	})
	return out
}

// viennaDataset is a 37515 with a polygon around Vienna's first district and
// a named point feature.
func viennaDataset(t *testing.T) nostr.Event {
	content := `{
		"type": "FeatureCollection",
		"name": "Vienna Districts",
		"features": [
			{
				"type": "Feature",
				"id": "district-1",
				"properties": {"name": "Innere Stadt"},
				"geometry": {"type": "Polygon", "coordinates": [[[16.35,48.2],[16.39,48.2],[16.39,48.22],[16.35,48.22],[16.35,48.2]]]}
			},
			{
				"type": "Feature",
				"id": "stephansdom",
				"properties": {"name": "Stephansdom"},
				"geometry": {"type": "Point", "coordinates": [16.3725, 48.2085]}
			}
		]
	}`
	return makeEvent(t, KindGeoDataset, content, nostr.Tags{
		{"d", "vienna1"},
		{"bbox", "16.35,48.2,16.39,48.22"},
		{"t", "districts"},
	})
}

func TestSearchByFeatureName(t *testing.T) {
	b, raw := newTestBackend(t)
	saveBoth(t, b, raw, viennaDataset(t))

	results := collect(b.QueryEvents(nostr.Filter{Search: "stephansdom"}, 10))
	if len(results) != 1 {
		t.Fatalf("feature-name search returned %d results, want 1", len(results))
	}
}

func TestSearchBboxIntersects(t *testing.T) {
	b, raw := newTestBackend(t)
	saveBoth(t, b, raw, viennaDataset(t))

	// Viewport over central Vienna.
	hits := collect(b.QueryEvents(nostr.Filter{Search: "bbox:16.3,48.15,16.45,48.25"}, 10))
	if len(hits) != 1 {
		t.Fatalf("bbox intersects returned %d, want 1", len(hits))
	}

	// Viewport over Linz — no hits.
	misses := collect(b.QueryEvents(nostr.Filter{Search: "bbox:14.2,48.25,14.35,48.35"}, 10))
	if len(misses) != 0 {
		t.Fatalf("far-away bbox returned %d, want 0", len(misses))
	}
}

func TestSearchPointContains(t *testing.T) {
	b, raw := newTestBackend(t)
	saveBoth(t, b, raw, viennaDataset(t))

	// A point inside the district polygon: the dataset's geometry contains it.
	hits := collect(b.QueryEvents(nostr.Filter{Search: "point:16.37,48.21 rel:contains"}, 10))
	if len(hits) != 1 {
		t.Fatalf("point-contains returned %d, want 1", len(hits))
	}

	// A point in the Atlantic: nothing contains it.
	misses := collect(b.QueryEvents(nostr.Filter{Search: "point:-30.0,48.21 rel:contains"}, 10))
	if len(misses) != 0 {
		t.Fatalf("atlantic point-contains returned %d, want 0", len(misses))
	}
}

func TestGeohashViewportQuery(t *testing.T) {
	b, raw := newTestBackend(t)
	saveBoth(t, b, raw, viennaDataset(t))

	// Vienna centroid is in u2ed at precision 4; a client covering the
	// viewport at zoom sends the cell as a plain #g filter.
	hits := collect(b.QueryGeohash(nostr.Filter{
		Kinds: []nostr.Kind{KindGeoDataset},
		Tags:  nostr.TagMap{"g": []string{"u2ed"}},
	}, 10))
	if len(hits) != 1 {
		t.Fatalf("#g viewport query returned %d, want 1", len(hits))
	}

	// Coarser zoom, precision 2.
	hits = collect(b.QueryGeohash(nostr.Filter{
		Tags: nostr.TagMap{"g": []string{"u2"}},
	}, 10))
	if len(hits) != 1 {
		t.Fatalf("precision-2 #g query returned %d, want 1", len(hits))
	}

	// Wrong cell.
	hits = collect(b.QueryGeohash(nostr.Filter{
		Tags: nostr.TagMap{"g": []string{"u2fq"}},
	}, 10))
	if len(hits) != 0 {
		t.Fatalf("wrong-cell #g query returned %d, want 0", len(hits))
	}
}

func TestModelVersionGate(t *testing.T) {
	b, raw := newTestBackend(t)

	legacy := makeEvent(t, KindGroup,
		`{"name":"Legacy Context","description":"pre-split 37518"}`,
		nostr.Tags{{"d", "legacy1"}, {"bbox", "16.35,48.2,16.39,48.22"}})
	saveBoth(t, b, raw, legacy)

	current := makeEvent(t, KindGroup,
		`{"modelVersion":"earthly/2","name":"Hiking Trails","description":"curated trails"}`,
		nostr.Tags{{"d", "trails1"}, {"bbox", "16.35,48.2,16.39,48.22"}})
	saveBoth(t, b, raw, current)

	hits := collect(b.QueryEvents(nostr.Filter{Search: "hiking"}, 10))
	if len(hits) != 1 {
		t.Fatalf("want only the new-model group, got %d hits", len(hits))
	}
	legacyHits := collect(b.QueryEvents(nostr.Filter{Search: "legacy context"}, 10))
	if len(legacyHits) != 0 {
		t.Fatalf("legacy group leaked into the index: %d hits", len(legacyHits))
	}
}

func TestExpiredEventsExcluded(t *testing.T) {
	b, raw := newTestBackend(t)

	expired := makeEvent(t, KindTemporalSight,
		`{"modelVersion":"earthly/2","title":"Heron sighting","start":1750000000}`,
		nostr.Tags{
			{"d", "s1"},
			{"bbox", "16.37,48.21,16.37,48.21"},
			{"expiration", fmt.Sprintf("%d", time.Now().Add(-time.Hour).Unix())},
		})
	saveBoth(t, b, raw, expired)

	live := makeEvent(t, KindTemporalSight,
		`{"modelVersion":"earthly/2","title":"Heron sighting fresh","start":1750000000}`,
		nostr.Tags{
			{"d", "s2"},
			{"bbox", "16.37,48.21,16.37,48.21"},
			{"expiration", fmt.Sprintf("%d", time.Now().Add(time.Hour).Unix())},
		})
	saveBoth(t, b, raw, live)

	hits := collect(b.QueryEvents(nostr.Filter{Search: "heron"}, 10))
	if len(hits) != 1 {
		t.Fatalf("want 1 live sighting, got %d", len(hits))
	}
	if hits[0].Tags.GetD() != "s2" {
		t.Errorf("expired sighting surfaced instead of the live one")
	}

	geoHits := collect(b.QueryGeohash(nostr.Filter{Tags: nostr.TagMap{"g": []string{"u2ed"}}}, 10))
	if len(geoHits) != 1 {
		t.Fatalf("#g route: want 1 live sighting, got %d", len(geoHits))
	}
}

func TestBeaconReplaceOverwritesDocument(t *testing.T) {
	b, raw := newTestBackend(t)

	heartbeat := func(label string) nostr.Event {
		return makeEvent(t, KindLiveBeacon,
			fmt.Sprintf(`{"modelVersion":"earthly/2","label":%q,"status":"live"}`, label),
			nostr.Tags{
				{"d", "beacon1"},
				{"bbox", "16.37,48.21,16.37,48.21"},
				{"expiration", fmt.Sprintf("%d", time.Now().Add(time.Hour).Unix())},
			})
	}

	first := heartbeat("walking in the park")
	if err := raw.SaveEvent(first); err != nil {
		t.Fatal(err)
	}
	if err := b.SaveEvent(first); err != nil {
		t.Fatal(err)
	}

	// 30s-heartbeat scenario: many replacements of the same d tag.
	for i := 0; i < 5; i++ {
		next := heartbeat(fmt.Sprintf("walking in the park %d", i))
		if _, err := raw.ReplaceEvent(next); err != nil {
			t.Fatal(err)
		}
		if err := b.SaveEvent(next); err != nil {
			t.Fatal(err)
		}
	}

	count, err := b.DocCount()
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("beacon heartbeats accumulated %d docs, want exactly 1 (the Bluge disease)", count)
	}
}

func TestTemporalRangeQuery(t *testing.T) {
	b, raw := newTestBackend(t)

	june := makeEvent(t, KindTemporalSight,
		`{"modelVersion":"earthly/2","title":"June market","start":1780358400}`,
		nostr.Tags{{"d", "june"}, {"bbox", "16.37,48.21,16.37,48.21"}})
	saveBoth(t, b, raw, june)

	may := makeEvent(t, KindTemporalSight,
		`{"modelVersion":"earthly/2","title":"May market","start":1777680000}`,
		nostr.Tags{{"d", "may"}, {"bbox", "16.37,48.21,16.37,48.21"}})
	saveBoth(t, b, raw, may)

	hits := collect(b.QueryEvents(nostr.Filter{
		Search: "bbox:16.3,48.15,16.45,48.25 start-after:2026-06-01",
	}, 10))
	if len(hits) != 1 {
		t.Fatalf("temporal range returned %d, want 1", len(hits))
	}
	if hits[0].Tags.GetD() != "june" {
		t.Errorf("wrong sighting matched the temporal range")
	}
}

func TestReindexRebuildsFromStore(t *testing.T) {
	b, raw := newTestBackend(t)
	saveBoth(t, b, raw, viennaDataset(t))

	// Simulate index loss: fresh backend over the same raw store.
	b2 := &Backend{Path: t.TempDir() + "/index2", Raw: raw}
	if err := b2.Init(); err != nil {
		t.Fatal(err)
	}
	defer b2.Close()

	indexed, _, err := b2.Reindex()
	if err != nil {
		t.Fatal(err)
	}
	if indexed != 1 {
		t.Fatalf("reindex indexed %d, want 1", indexed)
	}

	hits := collect(b2.QueryEvents(nostr.Filter{Search: "stephansdom"}, 10))
	if len(hits) != 1 {
		t.Fatalf("post-reindex search returned %d, want 1", len(hits))
	}
}

func TestDeleteEventRemovesCoordinateDoc(t *testing.T) {
	b, raw := newTestBackend(t)
	evt := viennaDataset(t)
	saveBoth(t, b, raw, evt)

	// Index deletion must resolve the coordinate doc ID while the event is
	// still in the raw store (main.go composes in this order).
	if err := b.DeleteEvent(evt.ID); err != nil {
		t.Fatal(err)
	}
	if err := raw.DeleteEvent(evt.ID); err != nil {
		t.Fatal(err)
	}

	hits := collect(b.QueryEvents(nostr.Filter{Search: "stephansdom"}, 10))
	if len(hits) != 0 {
		t.Fatalf("deleted event still searchable: %d hits", len(hits))
	}
}

func TestSearchAsYouTypePrefix(t *testing.T) {
	b, raw := newTestBackend(t)
	saveBoth(t, b, raw, viennaDataset(t))

	// Partial last token must prefix-match (typeahead semantics).
	for _, q := range []string{"steph", "stephansdom", "inne"} {
		hits := collect(b.QueryEvents(nostr.Filter{Search: q}, 10))
		if len(hits) != 1 {
			t.Errorf("prefix search %q returned %d, want 1", q, len(hits))
		}
	}

	// Multi-word: full words + partial last token.
	hits := collect(b.QueryEvents(nostr.Filter{Search: "vienna dist"}, 10))
	if len(hits) != 1 {
		t.Errorf("multi-word prefix search returned %d, want 1", len(hits))
	}

	// Nonsense prefix stays empty.
	if hits := collect(b.QueryEvents(nostr.Filter{Search: "xyzzy"}, 10)); len(hits) != 0 {
		t.Errorf("nonsense prefix matched %d docs", len(hits))
	}
}

func TestMultiAxisLabelsAndNormalizedHashtags(t *testing.T) {
	b, raw := newTestBackend(t)

	cubaStory := makeEvent(t, KindStory,
		`{"modelVersion":"earthly/2","title":"Cuba Grid Watch","summary":"Caribbean energy brief","content":"Monitoring substation activity across eastern provinces."}`,
		nostr.Tags{
			{"d", "cuba-grid-watch"},
			{"bbox", "-85,19,-74,24"},
			{"L", "earthly:topic"},
			{"l", "geopolitics", "earthly:topic"},
			{"l", "infrastructure", "earthly:topic"},
			{"L", "ISO-3166-1"},
			{"l", "CU", "ISO-3166-1"},
			{"L", "earthly:role"},
			{"l", "snapshot", "earthly:role"},
			{"L", "earthly"},
			{"l", "infrastructure", "earthly"},
			{"l", "legacy-bare"},
			{"t", " #Cuba "},
			{"t", "cuba"},
			{"t", "##Energy-Grid"},
			{"t", "   "},
			{"t", "###"},
		})

	// Check extracted document fields directly for deduplication + normalization.
	_, doc, ok := BuildDocument(cubaStory)
	if !ok {
		t.Fatal("BuildDocument rejected valid story")
	}
	wantLabels := []string{
		"geopolitics", "earthly:topic/geopolitics",
		"infrastructure", "earthly:topic/infrastructure",
		"CU", "ISO-3166-1/CU",
		"snapshot", "earthly:role/snapshot",
		"earthly/infrastructure",
		"legacy-bare",
	}
	if !reflect.DeepEqual(doc["l"], wantLabels) {
		t.Errorf("doc[l] = %#v, want %#v", doc["l"], wantLabels)
	}
	wantTags := []string{"cuba", "energy-grid"}
	if !reflect.DeepEqual(doc["t"], wantTags) {
		t.Errorf("doc[t] = %#v, want %#v", doc["t"], wantTags)
	}

	// Second event with only the feature-category `infrastructure` label (not topic)
	// verifies namespace disambiguation.
	bridgeDataset := makeEvent(t, KindGeoDataset,
		`{"type":"FeatureCollection","name":"Danube Bridges","features":[]}`,
		nostr.Tags{
			{"d", "danube-bridges"},
			{"bbox", "16.3,48.1,16.5,48.3"},
			{"L", "earthly"},
			{"l", "infrastructure", "earthly"},
			{"t", "bridges"},
		})

	saveBoth(t, b, raw, cubaStory)
	saveBoth(t, b, raw, bridgeDataset)

	// Namespaced + backward-compatible bare label queries.
	for _, q := range []string{
		"label:earthly:topic/geopolitics",
		"label:geopolitics",
		"label:ISO-3166-1/CU",
		"label:CU",
		"label:earthly:role/snapshot",
		"label:snapshot",
		"label:legacy-bare",
		"label:earthly:topic/infrastructure",
		"label:earthly:topic/geopolitics label:ISO-3166-1/CU tag:cuba tag:energy-grid",
		"tag:#Cuba",
		"tag:ENERGY-GRID",
	} {
		hits := collect(b.QueryEvents(nostr.Filter{Search: q}, 10))
		if len(hits) != 1 || hits[0].Tags.GetD() != "cuba-grid-watch" {
			t.Errorf("query %q returned %d hits (want 1: cuba-grid-watch)", q, len(hits))
		}
	}

	// Both events share `earthly/infrastructure` and bare `infrastructure`.
	for _, q := range []string{"label:infrastructure", "label:earthly/infrastructure"} {
		hits := collect(b.QueryEvents(nostr.Filter{Search: q}, 10))
		if len(hits) != 2 {
			t.Errorf("query %q returned %d hits, want 2", q, len(hits))
		}
	}

	// Wrong namespace, wrong case for ISO code, or absent value must not match.
	for _, q := range []string{
		"label:earthly:topic/CU",
		"label:ISO-3166-1/cu",
		"label:earthly:topic/conflict",
	} {
		hits := collect(b.QueryEvents(nostr.Filter{Search: q}, 10))
		if len(hits) != 0 {
			t.Errorf("query %q returned %d hits, want 0", q, len(hits))
		}
	}

	// #g viewport query combined with namespaced #l and unnormalized #t filter.
	geoHits := collect(b.QueryGeohash(nostr.Filter{
		Tags: nostr.TagMap{
			"g": []string{"d"},
			"l": []string{"earthly:topic/geopolitics"},
			"t": []string{"#Cuba"},
		},
	}, 10))
	if len(geoHits) != 1 || geoHits[0].Tags.GetD() != "cuba-grid-watch" {
		t.Errorf("#g + #l + #t viewport query returned %d hits, want 1", len(geoHits))
	}
}

func TestTimeMapIndexingAndSearch(t *testing.T) {
	b, raw := newTestBackend(t)

	snapshotCoord := fmt.Sprintf("37515:%s:cuba-snap-2026-12-27", testSecretKey.Public().Hex())
	atlasCoord := fmt.Sprintf("37518:%s:caribbean-atlas", testSecretKey.Public().Hex())

	content := `{
		"modelVersion": "earthly/2",
		"version": 1,
		"title": "Cuba Crisis 2026",
		"summary": "Chronological timeline of Caribbean maritime and grid developments",
		"defaultLanding": "latest",
		"steps": [
			{
				"id": "jan-caracas",
				"at": "2026-01-03",
				"label": "Caracas Escalation",
				"layers": [{"id": "snap-1", "source": "37515:abc:snap1"}],
				"content": "Initial maritime interdiction alerts near La Guaira."
			},
			{
				"id": "dec-standoff",
				"at": "2026-12-27",
				"end": "2026-12-29",
				"label": "Day 14 Guantanamo Standoff",
				"layers": [{"id": "snap-2", "source": "` + snapshotCoord + `"}],
				"content": "Rolling blackouts hit Santiago substations while tankers anchor offshore."
			}
		]
	}`

	tm := makeEvent(t, KindTimeMap, content, nostr.Tags{
		{"d", "cuba-crisis-2026"},
		{"bbox", "-85,19,-74,24"},
		{"L", "earthly:topic"},
		{"l", "geopolitics", "earthly:topic"},
		{"L", "ISO-3166-1"},
		{"l", "CU", "ISO-3166-1"},
		{"t", "#Cuba"},
		{"t", "Caribbean"},
		{"a", snapshotCoord},
		{"c", atlasCoord},
	})

	expectedDocID := fmt.Sprintf("37528:%s:cuba-crisis-2026", testSecretKey.Public().Hex())
	if got := DocID(tm); got != expectedDocID {
		t.Fatalf("DocID(timeMap) = %q, want %q", got, expectedDocID)
	}

	saveBoth(t, b, raw, tm)

	// Search by title, summary, step label, step markdown content, step at/end,
	// namespaced labels, hashtags, refs, and bbox.
	queries := []string{
		"Cuba Crisis",
		"maritime developments",
		"Guantanamo Standoff",
		"Caracas Escalation",
		"Santiago substations",
		"2026-12-27",
		"2026-12-29",
		"label:earthly:topic/geopolitics label:ISO-3166-1/CU tag:cuba",
		"ref:" + snapshotCoord,
		"ref:" + atlasCoord,
		"bbox:-86,18,-73,25",
	}
	for _, q := range queries {
		hits := collect(b.QueryEvents(nostr.Filter{
			Kinds:  []nostr.Kind{KindTimeMap},
			Search: q,
		}, 10))
		if len(hits) != 1 || hits[0].Tags.GetD() != "cuba-crisis-2026" {
			t.Errorf("TimeMap query %q returned %d hits, want 1", q, len(hits))
		}
	}

	// Replaceable update overwrites the single coordinate document in place.
	updatedContent := `{
		"modelVersion": "earthly/2",
		"version": 1,
		"title": "Cuba Crisis 2026 Revised",
		"summary": "Updated summary",
		"steps": [
			{
				"id": "dec-30",
				"at": "2026-12-30",
				"label": "Havana Grid Restoration",
				"layers": [],
				"content": "Backup generators online across Matanzas."
			}
		]
	}`
	updated := makeEvent(t, KindTimeMap, updatedContent, nostr.Tags{
		{"d", "cuba-crisis-2026"},
		{"bbox", "-85,19,-74,24"},
		{"l", "geopolitics", "earthly:topic"},
	})
	// Advance CreatedAt by 1s so NIP-01 addressable replacement deterministically
	// supersedes tm rather than colliding on same-second ID tie-breaking.
	updated.CreatedAt = tm.CreatedAt + 1
	updated.SetID()
	if deleted, err := raw.ReplaceEvent(updated); err != nil || len(deleted) != 1 {
		t.Fatalf("ReplaceEvent(updated): deleted=%d err=%v", len(deleted), err)
	}
	if err := b.SaveEvent(updated); err != nil {
		t.Fatal(err)
	}

	count, err := b.DocCount()
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("TimeMap replacement accumulated %d docs, want 1", count)
	}
	if hits := collect(b.QueryEvents(nostr.Filter{Search: "Matanzas"}, 10)); len(hits) != 1 {
		t.Fatalf("updated TimeMap step not searchable: got %d hits", len(hits))
	}
	if hits := collect(b.QueryEvents(nostr.Filter{Search: "Guantanamo"}, 10)); len(hits) != 0 {
		t.Fatalf("stale TimeMap step remained searchable: got %d hits", len(hits))
	}

	// Reindex rebuilds KindTimeMap from the raw event store.
	b2 := &Backend{Path: t.TempDir() + "/index-tm", Raw: raw}
	if err := b2.Init(); err != nil {
		t.Fatal(err)
	}
	defer b2.Close()
	indexed, _, err := b2.Reindex()
	if err != nil {
		t.Fatal(err)
	}
	if indexed != 1 {
		t.Fatalf("Reindex indexed %d TimeMaps, want 1", indexed)
	}
	if hits := collect(b2.QueryEvents(nostr.Filter{Search: "Havana Grid"}, 10)); len(hits) != 1 {
		t.Fatalf("reindexed TimeMap search returned %d hits, want 1", len(hits))
	}
}

func TestTimeMapModelVersionGate(t *testing.T) {
	b, raw := newTestBackend(t)

	missingVersion := makeEvent(t, KindTimeMap,
		`{"version":1,"title":"Legacy Chronology","steps":[{"id":"s1","at":"2026-01-01","content":"unversioned text"}]}`,
		nostr.Tags{{"d", "tm-legacy"}, {"bbox", "-85,19,-74,24"}})
	wrongVersion := makeEvent(t, KindTimeMap,
		`{"modelVersion":"earthly/1","version":1,"title":"Obsolete Series","steps":[{"id":"s1","at":"2026-01-01","content":"v1 obsolete"}]}`,
		nostr.Tags{{"d", "tm-v1"}, {"bbox", "-85,19,-74,24"}})
	valid := makeEvent(t, KindTimeMap,
		`{"modelVersion":"earthly/2","version":1,"title":"Current TimeMap","steps":[{"id":"s1","at":"2026-01-01","content":"v2 text"}]}`,
		nostr.Tags{{"d", "tm-v2"}, {"bbox", "-85,19,-74,24"}})

	if _, _, ok := BuildDocument(missingVersion); ok {
		t.Fatal("BuildDocument should drop KindTimeMap missing modelVersion")
	}
	if _, _, ok := BuildDocument(wrongVersion); ok {
		t.Fatal("BuildDocument should drop KindTimeMap with wrong modelVersion")
	}

	saveBoth(t, b, raw, missingVersion)
	saveBoth(t, b, raw, wrongVersion)
	saveBoth(t, b, raw, valid)

	count, err := b.DocCount()
	if err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("DocCount = %d, want 1 (legacy TimeMaps must be dropped)", count)
	}
	if hits := collect(b.QueryEvents(nostr.Filter{Search: "Legacy Chronology"}, 10)); len(hits) != 0 {
		t.Fatalf("TimeMap without modelVersion leaked into index: %d hits", len(hits))
	}
	if hits := collect(b.QueryEvents(nostr.Filter{Search: "Obsolete Series"}, 10)); len(hits) != 0 {
		t.Fatalf("TimeMap with earthly/1 leaked into index: %d hits", len(hits))
	}
	hits := collect(b.QueryEvents(nostr.Filter{Search: "Current TimeMap"}, 10))
	if len(hits) != 1 || hits[0].Tags.GetD() != "tm-v2" {
		t.Fatalf("valid earthly/2 TimeMap returned %d hits, want 1 (tm-v2)", len(hits))
	}
}

func TestTimeMapBodyCap(t *testing.T) {
	// Multi-byte UTF-8 chunk repeated well past maxTimeMapBodyBytes.
	bigChunk := strings.Repeat("Guantánamo 🗺️ briefing — ", 6000)
	var steps []string
	for i := 0; i < 4; i++ {
		steps = append(steps, fmt.Sprintf(`{"id":"s%d","at":"2026-01-0%d","label":"Step %d","content":%q}`, i, i+1, i, bigChunk))
	}
	content := `{"modelVersion":"earthly/2","version":1,"title":"Huge Series","steps":[` + strings.Join(steps, ",") + `]}`
	evt := makeEvent(t, KindTimeMap, content, nostr.Tags{{"d", "huge-tm"}})

	_, doc, ok := BuildDocument(evt)
	if !ok {
		t.Fatal("BuildDocument rejected large valid TimeMap")
	}
	body, _ := doc["body"].(string)
	if len(body) == 0 {
		t.Fatal("expected non-empty body")
	}
	if len(body) > maxTimeMapBodyBytes {
		t.Fatalf("TimeMap body len = %d, exceeds cap %d", len(body), maxTimeMapBodyBytes)
	}
	if !utf8.ValidString(body) {
		t.Fatal("truncated TimeMap body is not valid UTF-8")
	}
}
