import 'dart:convert';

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
}
