import 'dart:convert';

import 'package:earthly_native/drawing/drawing_model.dart';
import 'package:earthly_native/nostr/shelf_renderer.dart';
import 'package:earthly_native/nostr/story_presentation.dart';
import 'package:earthly_native/src/rust/api/nostr_client.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:maplibre/maplibre.dart';

ShelfMapEntry _makeEntry({
  required String dTag,
  required String title,
  required List<Map<String, Object?>> features,
}) {
  final address = '37515:${'a' * 64}:$dTag';
  final geojson = jsonEncode({
    'type': 'FeatureCollection',
    'name': title,
    'features': features,
  });
  return ShelfMapEntry(
    summary: MapSummaryDto(
      address: address,
      eventId: 'ev-$dTag',
      pubkey: 'a' * 64,
      dTag: dTag,
      title: title,
      featureCount: features.length,
      sizeBytes: geojson.length,
      geojson: geojson,
      blobRefs: const [],
      hashtags: const [],
      labels: const [],
      contextRefs: const [],
      createdAt: BigInt.from(1798450000),
    ),
    visible: true,
    shapes: parseGeoJsonShapes(
      geojson,
      datasetTitle: title,
      datasetAddress: address,
    ),
  );
}

void main() {
  group('Responsive Story & Time Map camera framing', () {
    test('pads bottom by live mobile drawer height instead of hardcoding 320dp', () {
      const phone = Size(411, 914);
      const safe = EdgeInsets.only(top: 32, bottom: 24);

      final halfSheetPad = computeEarthlyCameraPadding(
        viewportSize: phone,
        safePadding: safe,
        hasMobileDrawer: true,
        mobileDrawerFraction: 0.50,
      );
      expect(halfSheetPad.top, closeTo(100, 0.1));
      expect(halfSheetPad.bottom, closeTo(467, 0.5));
      expect(halfSheetPad.left, 20);
      expect(halfSheetPad.right, 20);

      // Clamps safely even when drawer is expanded to 88% so MapLibre always has >=120dp height.
      final fullSheetPad = computeEarthlyCameraPadding(
        viewportSize: phone,
        safePadding: safe,
        hasMobileDrawer: true,
        mobileDrawerFraction: 0.88,
      );
      expect(phone.height - fullSheetPad.top - fullSheetPad.bottom, greaterThanOrEqualTo(120));

      // Floating Time Map scrubber leaves far more map visible than the 52% sheet.
      final scrubberPad = computeEarthlyCameraPadding(
        viewportSize: phone,
        safePadding: safe,
        hasMobileDrawer: false,
        floatingTimeMapScrubberVisible: true,
      );
      expect(scrubberPad.bottom, closeTo(236, 0.5));
      expect(scrubberPad.bottom, lessThan(halfSheetPad.bottom));
    });

    test('preserves desktop zoom while scaling desktop-authored views for portrait mobile', () {
      const desktop = Size(1440, 900);
      final desktopPad = computeEarthlyCameraPadding(
        viewportSize: desktop,
        hasLeftDesktopDrawer: true,
      );
      expect(
        resolveResponsiveStoryZoom(
          authoredZoom: 5.2,
          viewportSize: desktop,
          padding: desktopPad,
        ),
        closeTo(5.2, 0.001),
      );

      const phone = Size(411, 914);
      final phonePad = computeEarthlyCameraPadding(
        viewportSize: phone,
        safePadding: const EdgeInsets.only(top: 32, bottom: 24),
        hasMobileDrawer: true,
        mobileDrawerFraction: 0.50,
      );
      final adjustedFlashpoint = resolveResponsiveStoryZoom(
        authoredZoom: 5.2,
        viewportSize: phone,
        padding: phonePad,
      );
      // Should zoom out by ~1.25 levels so Cuba + Florida fit cleanly above the 50% drawer.
      expect(adjustedFlashpoint, lessThan(4.3));
      expect(adjustedFlashpoint, greaterThan(3.5));

      // Never drops below MapLibre min zoom 0.5 even on global z1.7 views.
      final adjustedGlobal = resolveResponsiveStoryZoom(
        authoredZoom: 1.7,
        viewportSize: phone,
        padding: phonePad,
      );
      expect(adjustedGlobal, greaterThanOrEqualTo(0.5));
    });
  });

  group('Strict Time Map & Story presentation layer isolation', () {
    test('sibling Time Map step snapshots never leak onto earlier steps', () {
      final baseEntry = _makeEntry(
        dTag: 'cuba-base',
        title: 'Cuba Base Atlas',
        features: [
          {
            'type': 'Feature',
            'id': 'pt-caracas',
            'geometry': {
              'type': 'Point',
              'coordinates': [-66.9, 10.5],
            },
            'properties': {'name': 'Caracas', 'color': '#f59e0b'},
          },
          {
            'type': 'Feature',
            'id': 'route-oil',
            'geometry': {
              'type': 'LineString',
              'coordinates': [
                [-66.9, 10.5],
                [-82.36, 23.13],
              ],
            },
            'properties': {'name': 'Oil Lifeline', 'color': '#f59e0b'},
          },
        ],
      );
      final dec28Entry = _makeEntry(
        dTag: 'dec28-havana-strike',
        title: 'Dec 28 Strike Snapshot',
        features: [
          {
            'type': 'Feature',
            'id': 'pt-havana-strike',
            'geometry': {
              'type': 'Point',
              'coordinates': [-82.34, 23.145],
            },
            'properties': {
              'name': 'Havana Shipyard Strike',
              'color': '#dc2626',
              'displayIcon': 'lucide:flame',
            },
          },
          {
            'type': 'Feature',
            'id': 'route-f35-corridor',
            'geometry': {
              'type': 'LineString',
              'coordinates': [
                [-82.4, 23.5],
                [-82.34, 23.145],
              ],
            },
            'properties': {
              'name': 'U.S. F-35 Approach Corridor',
              'strokeColor': '#ef4444',
            },
          },
        ],
      );

      final datasetsByAddress = {
        baseEntry.summary.address: baseEntry,
        dec28Entry.summary.address: dec28Entry,
      };
      final storyStub = StorySummaryDto(
        address: '37528:${'a' * 64}:cuba-crisis-2026',
        eventId: 'tm-1',
        pubkey: 'a' * 64,
        dTag: 'cuba-crisis-2026',
        title: 'Cuba Crisis 2026',
        content: '',
        referencedAddresses: datasetsByAddress.keys.toList(),
        publishedAt: BigInt.from(1798450000),
      );

      // Step 1 only references cuba-base, NOT dec28-havana-strike.
      final step1Context = ActiveStoryRenderContext(
        story: storyStub,
        datasetsByAddress: datasetsByAddress,
        presentationLayers: [
          StoryPresentationLayer(
            id: 'step-caracas',
            sourceAddress: baseEntry.summary.address,
            visible: true,
          ),
        ],
        strictPresentationLayers: true,
      );

      final step1Gpu = buildEarthlyGpuLayers(
        shelfMaps: const [],
        sightings: const [],
        draftFeatures: const [],
        accentColor: Colors.blue,
        isDarkMap: false,
        showLabels: true,
        onInspectFeature: (_) {},
        clusterShelfPoints: true,
        activeStory: step1Context,
      );
      final step1Clustered = collectClusterableShelfPoints(
        shelfMaps: const [],
        activeStory: step1Context,
      );
      final step1Lines = step1Gpu
          .whereType<PolylineLayer>()
          .expand((l) => l.list)
          .map((f) => f.properties['title'])
          .toList();
      final step1Labels = step1Gpu
          .whereType<MarkerLayer>()
          .expand((l) => l.list)
          .map((f) => f.properties['label'])
          .toList();

      expect(step1Lines, ['Oil Lifeline']);
      expect(step1Lines, isNot(contains('U.S. F-35 Approach Corridor')));
      expect(step1Labels, isNot(contains('Havana Shipyard Strike')));
      expect(step1Clustered.meta.map((m) => m.featureId), ['pt-caracas']);

      // Step 4 explicitly includes dec28-havana-strike -> renders cleanly!
      final step4Context = ActiveStoryRenderContext(
        story: storyStub,
        datasetsByAddress: datasetsByAddress,
        presentationLayers: [
          StoryPresentationLayer(
            id: 'snap-dec28',
            sourceAddress: dec28Entry.summary.address,
            visible: true,
          ),
        ],
        strictPresentationLayers: true,
      );
      final step4Gpu = buildEarthlyGpuLayers(
        shelfMaps: const [],
        sightings: const [],
        draftFeatures: const [],
        accentColor: Colors.blue,
        isDarkMap: false,
        showLabels: true,
        onInspectFeature: (_) {},
        clusterShelfPoints: true,
        activeStory: step4Context,
      );
      final step4Clustered = collectClusterableShelfPoints(
        shelfMaps: const [],
        activeStory: step4Context,
      );
      final step4Lines = step4Gpu
          .whereType<PolylineLayer>()
          .expand((l) => l.list)
          .map((f) => f.properties['title'])
          .toList();
      expect(step4Lines, ['U.S. F-35 Approach Corridor']);
      expect(step4Clustered.meta.map((m) => m.featureId), ['pt-havana-strike']);
    });
  });

  group('MapLibre GeoJsonData escaping (geobase 1.5.0 safety)', () {
    test('double quotes, backslashes, and newlines serialize into valid GeoJSON and decode verbatim', () {
      const londonLabel = 'London (UK): "Can\'t Support" Strike';
      const falklandsLabel = 'San Carlos Water Beachhead ("Bomb Alley")';
      const sharkLabel = 'MEDITERRANEAN\nAND ADRIATIC\nSEA';
      const backslashLabel = r'Route C:\north\corridor	"alpha"';

      final quotedDataset = _makeEntry(
        dTag: 'dec29-unsc-showdown',
        title: 'Cuba Crisis — Dec 29 UNSC Showdown',
        features: [
          {
            'type': 'Feature',
            'id': 'pt-london-uk-split',
            'geometry': {
              'type': 'Point',
              'coordinates': [-0.1276, 51.5072],
            },
            'properties': {
              'name': londonLabel,
              'color': '#3b82f6',
              'displayIcon': 'lucide:flag',
            },
          },
          {
            'type': 'Feature',
            'id': 'zone-san-carlos',
            'geometry': {
              'type': 'Polygon',
              'coordinates': [
                [
                  [-59.05, -51.55],
                  [-58.95, -51.55],
                  [-58.95, -51.45],
                  [-59.05, -51.45],
                  [-59.05, -51.55],
                ],
              ],
            },
            'properties': {
              'name': falklandsLabel,
              'fillColor': '#ef4444',
              'strokeColor': '#b91c1c',
            },
          },
          {
            'type': 'Feature',
            'id': 'route-escaped',
            'geometry': {
              'type': 'LineString',
              'coordinates': [
                [-82.36, 23.13],
                [-0.1276, 51.5072],
              ],
            },
            'properties': {
              'label': backslashLabel,
              'strokeColor': '#f59e0b',
              'lineDash': 'dashed',
            },
          },
          {
            'type': 'Feature',
            'id': 'label-mediterranean',
            'geometry': {
              'type': 'Point',
              'coordinates': [15.0, 38.0],
            },
            'properties': {
              'label': sharkLabel,
              'color': '#0ea5e9',
            },
          },
        ],
      );

      final draftWithQuotes = DrawnFeature(
        id: 'draft-"quoted"-id',
        kind: DrawToolMode.point,
        vertices: const [Geographic(lon: -82.35, lat: 23.14)],
        name: 'Draft "Quoted"\nLabel',
      );
      final sightingWithQuotes = SightingSummaryDto(
        address: '37522:${'b' * 64}:s1',
        eventId: 's-ev-1',
        pubkey: 'b' * 64,
        dTag: 's1',
        title: 'Sighting "Alpha"\nReport',
        note: 'Observed',
        lon: -82.3,
        lat: 23.1,
        start: BigInt.from(1798500000),
      );
      final beaconWithQuotes = LiveBeaconDto(
        address: '37521:${'b' * 64}:b1',
        eventId: 'b-ev-1',
        pubkey: 'b' * 64,
        dTag: 'b1',
        lon: -82.2,
        lat: 23.15,
        status: 'Status "Live"\nTracking',
        createdAt: BigInt.from(1798500000),
      );

      final storyStub = StorySummaryDto(
        address: '37520:${'a' * 64}:cuba',
        eventId: 'st-1',
        pubkey: 'a' * 64,
        dTag: 'cuba',
        title: 'Cuba Story',
        content: '',
        referencedAddresses: [quotedDataset.summary.address],
        publishedAt: BigInt.from(1798500000),
      );
      final activeStory = ActiveStoryRenderContext(
        story: storyStub,
        datasetsByAddress: {quotedDataset.summary.address: quotedDataset},
        presentationLayers: [
          StoryPresentationLayer(
            id: 'unsc',
            sourceAddress: quotedDataset.summary.address,
            visible: true,
          ),
        ],
        strictPresentationLayers: true,
        geoPins: const [
          GeoPinOverlayItem(
            id: 'geo-"pin"',
            position: Geographic(lon: -82.4, lat: 23.2),
            label: 'Pin "Havana"\nPoint',
          ),
        ],
      );

      final gpuLayers = buildEarthlyGpuLayers(
        shelfMaps: const [],
        sightings: [sightingWithQuotes],
        beacons: [beaconWithQuotes],
        draftFeatures: [draftWithQuotes],
        accentColor: Colors.blue,
        isDarkMap: false,
        showLabels: true,
        onInspectFeature: (_) {},
        clusterShelfPoints: false,
        activeStory: activeStory,
      );

      // Every single GPU layer must round-trip cleanly through MapLibre's GeoJsonData.toJson()!
      final decodedLabels = <String>[];
      for (final layer in gpuLayers) {
        final json = GeoJsonData.featureCollection(
          FeatureCollection(layer.list),
        ).toJson();
        expect(json['type'], 'FeatureCollection');
        if (layer.id == 'earthly-feature-labels') {
          for (final feat in (json['features'] as List<dynamic>)) {
            final props =
                (feat as Map<String, dynamic>)['properties'] as Map<String, dynamic>;
            decodedLabels.add(props['label'] as String);
          }
        }
      }

      // Verify exact original display text is preserved verbatim after JSON decode!
      expect(
        decodedLabels,
        containsAll(<String>[
          londonLabel,
          falklandsLabel,
          sharkLabel,
          backslashLabel,
          'Draft "Quoted"\nLabel',
          'Sighting "Alpha"\nReport',
          'Status "Live"\nTracking',
          'Pin "Havana"\nPoint',
        ]),
      );

      // Clustered points source must also serialize cleanly through GeoJsonData.toJson()!
      final clustered = collectClusterableShelfPoints(
        shelfMaps: const [],
        activeStory: activeStory,
      );
      final clusteredJson = GeoJsonData.featureCollection(
        FeatureCollection(clustered.points),
      ).toJson();
      final titles = (clusteredJson['features'] as List<dynamic>)
          .map(
            (f) => ((f as Map<String, dynamic>)['properties']
                as Map<String, dynamic>)['title'],
          )
          .toList();
      expect(titles, containsAll(<String>[londonLabel, sharkLabel]));
    });
  });
}
