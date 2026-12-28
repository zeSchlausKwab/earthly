import 'dart:convert';

import 'package:earthly_native/controllers/catalog_shelf_controller.dart';
import 'package:earthly_native/nostr/earthly_share.dart';
import 'package:earthly_native/nostr/story_presentation.dart';
import 'package:earthly_native/nostr/taxonomy.dart';
import 'package:earthly_native/nostr/time_map.dart';
import 'package:earthly_native/shell/entity_list_row.dart';
import 'package:earthly_native/shell/explore_sheet.dart';
import 'package:earthly_native/shell/time_map_viewer_sheet.dart';
import 'package:earthly_native/src/rust/api/nostr_client.dart';
import 'package:earthly_native/theme/earthly_theme.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';

import 'test_helpers.dart';

void _expectNoChipSoup() {
  expect(find.byType(ActionChip), findsNothing);
  expect(find.byType(FilterChip), findsNothing);
  expect(find.byType(ChoiceChip), findsNothing);
  expect(find.byType(InputChip), findsNothing);
}

TimeMapSummary _makeSampleTimeMap({
  TimeMapLanding defaultLanding = TimeMapLanding.latest,
}) {
  const pubkey =
      'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  final contentJson = jsonEncode(<String, Object?>{
    'modelVersion': 'earthly/2',
    'version': 1,
    'title': 'Cuba Crisis 2026',
    'summary': 'Daily maritime & energy grid tracking across Cuba.',
    'defaultLanding': defaultLanding == TimeMapLanding.first ? 'first' : 'latest',
    'initialView': <String, Object?>{
      'center': <double>[-79.5, 21.5],
      'zoom': 6.0,
    },
    'baseLayers': <Map<String, Object?>>[
      <String, Object?>{
        'id': 'grid-base',
        'source': '37515:$pubkey:cuba-grid-base',
        'visible': true,
        'opacityMultiplier': 0.9,
      },
    ],
    'steps': <Map<String, Object?>>[
      <String, Object?>{
        'id': 'day-01',
        'at': '2026-01-03',
        'label': 'Caracas Raid & Supply Shock',
        'layers': <Map<String, Object?>>[
          <String, Object?>{
            'id': 'snap-jan03',
            'source': '37515:$pubkey:cuba-snap-jan03',
            'visible': true,
          },
        ],
        'content':
            'Initial tanker diversions tracked off Havana.\n\nVideo: https://www.youtube.com/shorts/dQw4w9WgXcQ',
      },
      <String, Object?>{
        'id': 'day-14',
        'at': '2026-12-27',
        'end': '2026-12-28',
        'label': 'Guantanamo Standoff',
        'camera': <String, Object?>{
          'center': <double>[-75.15, 19.95],
          'zoom': 9.5,
        },
        'baseLayerOverrides': <String, Object?>{
          'grid-base': <String, Object?>{
            'opacityMultiplier': 0.45,
          },
        },
        'layers': <Map<String, Object?>>[
          <String, Object?>{
            'id': 'snap-dec27',
            'source': '37515:$pubkey:cuba-snap-dec27',
            'visible': true,
          },
        ],
        'content':
            '## Day 14 Briefing\n\nNaval cordon tightened near Guantanamo.\n\n[Watch Daily Brief](https://youtu.be/abcDEF12345)\n\nhttps://blossom.earthly.city/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.mp4',
      },
    ],
  });

  final parsed = parseTimeMapEvent(<String, dynamic>{
    'id': 'tm-ev-1',
    'pubkey': pubkey,
    'created_at': 1798400000,
    'kind': timeMapKind,
    'tags': <List<String>>[
      <String>['d', 'cuba-crisis-2026'],
      <String>['slug', 'cuba-crisis-2026'],
      <String>['bbox', '-85,19,-74,24'],
      <String>['L', earthlyTopicNamespace],
      <String>['l', 'geopolitics', earthlyTopicNamespace],
      <String>['l', 'energy', earthlyTopicNamespace],
      <String>['L', isoCountryNamespace],
      <String>['l', 'CU', isoCountryNamespace],
      <String>['l', 'US', isoCountryNamespace],
      <String>['t', 'cuba'],
      <String>['t', 'caribbean'],
      <String>['a', '37515:$pubkey:cuba-grid-base'],
      <String>['a', '37515:$pubkey:cuba-snap-jan03'],
      <String>['a', '37515:$pubkey:cuba-snap-dec27'],
    ],
    'content': contentJson,
  });
  return parsed!;
}

void main() {
  group('Hybrid Taxonomy (taxonomy.dart)', () {
    test('exposes exact 14 earthlyTopicVocab entries and controlled namespaces',
        () {
      expect(earthlyTopicNamespace, 'earthly:topic');
      expect(isoCountryNamespace, 'ISO-3166-1');
      expect(earthlyRoleNamespace, 'earthly:role');
      expect(earthlyTopicVocab, const <String>[
        'geopolitics',
        'conflict',
        'history',
        'osint',
        'energy',
        'maritime',
        'infrastructure',
        'transit',
        'urban',
        'nature',
        'environment',
        'economy',
        'climate',
        'culture',
      ]);
      expect(earthlyTopicVocab.length, 14);
      expect(formatTopicLabel('osint'), 'OSINT');
      expect(formatTopicLabel('geopolitics'), 'Geopolitics');
    });

    test('normalizeHashtag matches TS kebab-case normalization & 48-char cap',
        () {
      expect(normalizeHashtag('  ###Energy_Grid!!  '), 'energy-grid');
      expect(normalizeHashtag('Cuba 2026 / Crisis'), 'cuba-2026-crisis');
      expect(normalizeHashtag('---'), isNull);
      expect(normalizeHashtag('   '), isNull);
      expect(normalizeHashtag(null), isNull);
      expect(normalizeHashtag('München_Süd'), 'münchen-süd');

      final longTag = 'a' * 60;
      expect(normalizeHashtag(longTag)!.length, 48);
      final trailingHyphenAtBoundary = '${'a' * 47}-bbbb';
      expect(normalizeHashtag(trailingHyphenAtBoundary), 'a' * 47);
    });

    test(
        'extractTaxonomy, isSnapshotDataset, setScopedLabels, and TAX-01 disjointness',
        () {
      final tags = <List<String>>[
        <String>['d', 'cuba-snap-dec27'],
        <String>['L', earthlyLabelNamespace],
        <String>['l', 'infrastructure', earthlyLabelNamespace],
        <String>['L', earthlyTopicNamespace],
        <String>['l', 'geopolitics', earthlyTopicNamespace],
        <String>['l', 'OSINT', earthlyTopicNamespace],
        <String>['L', isoCountryNamespace],
        <String>['l', 'cu', isoCountryNamespace],
        <String>['l', 'INVALID', isoCountryNamespace],
        <String>['L', earthlyRoleNamespace],
        <String>['l', 'snapshot', earthlyRoleNamespace],
        <String>['t', 'cuba'],
        <String>['t', 'guantanamo'],
      ];

      final tax = extractTaxonomy(tags);
      expect(tax.categories, const <String>['infrastructure']);
      expect(tax.topics, const <String>['geopolitics', 'osint']);
      expect(tax.regions, const <String>['CU']);
      expect(tax.roles, const <String>['snapshot']);
      expect(tax.hashtags, const <String>['cuba', 'guantanamo']);
      expect(isSnapshotDataset(tags), isTrue);

      // setHashtags strips controlled label collisions (TAX-01) and deduplicates.
      final updated = setHashtags(tags, const <String>[
        '#Geopolitics',
        'CU',
        'Snapshot',
        '  #Energy Grid ',
        'energy-grid',
        'caribbean',
      ]);
      expect(getHashtags(updated), const <String>['energy-grid', 'caribbean']);

      // setScopedLabels replaces one namespace without clobbering others.
      final updatedRegions = setScopedLabels(
        updated,
        isoCountryNamespace,
        const <String>['ve', 'US'],
      );
      expect(getRegions(updatedRegions), const <String>['VE', 'US']);
      expect(getTopics(updatedRegions), const <String>['geopolitics', 'osint']);
      expect(isSnapshotDataset(updatedRegions), isTrue);

      // setScopedLabels throws if label collides with an existing #t hashtag.
      expect(
        () => setScopedLabels(
          updatedRegions,
          earthlyTopicNamespace,
          const <String>['caribbean'],
        ),
        throwsStateError,
      );
    });

    test('matchesTaxonomyFilter enforces AND facets and default snapshot hiding',
        () {
      const normalTax = EntityTaxonomy(
        topics: <String>['geopolitics', 'energy'],
        regions: <String>['CU', 'US'],
        hashtags: <String>['cuba', 'caribbean'],
      );
      const snapshotTax = EntityTaxonomy(
        topics: <String>['geopolitics'],
        regions: <String>['CU'],
        roles: <String>['snapshot'],
        hashtags: <String>['cuba'],
      );

      // Default filter hides snapshots and keeps normal entities.
      expect(matchesTaxonomyFilter(normalTax, TaxonomyFilter.empty), isTrue);
      expect(matchesTaxonomyFilter(snapshotTax, TaxonomyFilter.empty), isFalse);
      expect(
        matchesTaxonomyFilter(
          snapshotTax,
          const TaxonomyFilter(includeSnapshots: true),
        ),
        isTrue,
      );

      // AND semantics across topics, regions, hashtags.
      const multiFilter = TaxonomyFilter(
        topics: <String>['geopolitics', 'energy'],
        regions: <String>['CU'],
        hashtags: <String>['#Cuba'],
      );
      expect(matchesTaxonomyFilter(normalTax, multiFilter), isTrue);
      expect(
        matchesTaxonomyFilter(
          normalTax,
          multiFilter.toggleTopic('maritime'),
        ),
        isFalse,
      );
      expect(
        matchesTaxonomyFilter(
          normalTax,
          multiFilter.toggleRegion('DE'),
        ),
        isFalse,
      );
    });
  });

  group('Time Map EDTF Temporal & Parser (time_map.dart)', () {
    test('parses all five precisions including BCE negative years & leap years',
        () {
      expect(parseTemporalKey('-0490')?.sortTuple, (-490, 0, 0, -1));
      expect(parseTemporalKey('1618')?.precision, TemporalPrecision.year);
      expect(parseTemporalKey('1618-05')?.sortTuple, (1618, 5, 0, -1));
      expect(parseTemporalKey('-0044-03-15')?.sortTuple, (-44, 3, 15, -1));
      expect(
        parseTemporalKey('2026-12-27T14:00Z')?.sortTuple,
        (2026, 12, 27, 14 * 3600),
      );
      expect(
        parseTemporalKey('2026-12-27T14:05:30Z')?.sortTuple,
        (2026, 12, 27, 14 * 3600 + 5 * 60 + 30),
      );
      expect(parseTemporalKey('-10000')?.year, -10000);
      expect(parseTemporalKey('120000')?.year, 120000);

      // Leap years & calendar day bounds
      expect(isLeapYear(2024), isTrue);
      expect(isLeapYear(2000), isTrue);
      expect(isLeapYear(1900), isFalse);
      expect(isLeapYear(-44), isTrue);
      expect(isLeapYear(-45), isFalse);

      expect(isValidTemporalKey('2024-02-29'), isTrue);
      expect(isValidTemporalKey('2000-02-29'), isTrue);
      expect(isValidTemporalKey('-0044-02-29'), isTrue);
      expect(isValidTemporalKey('2026-02-29'), isFalse);
      expect(isValidTemporalKey('1900-02-29'), isFalse);
      expect(isValidTemporalKey('-0045-02-29'), isFalse);
      expect(isValidTemporalKey('2026-02-30'), isFalse);
      expect(isValidTemporalKey('2026-04-31'), isFalse);

      for (final bad in const <String>[
        '',
        '44',
        '-0000',
        '-0000-01-01',
        '2026-13-01',
        '2026-12-27T24:00Z',
        '2026-12-27T14:00+02:00',
        'not-a-date',
        'latest',
      ]) {
        expect(isValidTemporalKey(bad), isFalse, reason: 'should reject $bad');
      }
    });

    test('compareTemporalKeys & formatTemporalRange match TS reference exactly',
        () {
      const ordered = <String>[
        '-10000',
        '-0490',
        '-0044',
        '-0044-03',
        '-0044-03-15',
        '0476',
        '1618',
        '1618-05',
        '1618-05-23',
        '2026-12-27',
        '2026-12-27T00:00Z',
        '2026-12-27T14:00Z',
        '2026-12-27T14:00:01Z',
        '2026-12-28',
      ];
      final shuffled = ordered.reversed.toList()..sort(compareTemporalKeys);
      expect(shuffled, ordered);
      expect(
        compareTemporalKeys('2026-12-27T14:00Z', '2026-12-27T14:00:00Z'),
        0,
      );
      expect(compareTemporalKeys('2026-12-27', 'invalid'), lessThan(0));

      expect(formatTemporalKey('1618'), '1618');
      expect(formatTemporalKey('-0490'), '490 BCE');
      expect(formatTemporalKey('1618-05'), 'May 1618');
      expect(formatTemporalKey('-0044-03-15'), 'Mar 15, 44 BCE');
      expect(formatTemporalKey('2026-12-27'), 'Dec 27, 2026');
      expect(
        formatTemporalKey('2026-12-27T14:00Z'),
        'Dec 27, 2026, 14:00 UTC',
      );
      expect(
        formatTemporalKey('2026-12-27T14:05:30Z'),
        'Dec 27, 2026, 14:05:30 UTC',
      );
      expect(formatTemporalRange('1618', '1648'), '1618 – 1648');
      expect(formatTemporalRange('1618', '1618'), '1618');
      expect(
        formatTemporalRange('-0044-03-15', '0014-08-19'),
        'Mar 15, 44 BCE – Aug 19, 14',
      );
    });

    test('resolveTimeMapStep resolves step id, keywords, exact at, prefix, and landing',
        () {
      const steps = <TimeMapStep>[
        TimeMapStep(id: 'dec-27-pm', at: '2026-12-27T18:00Z', layers: [], content: ''),
        TimeMapStep(id: 'julius', at: '-0044-03-15', layers: [], content: ''),
        TimeMapStep(id: 'dec-27-am', at: '2026-12-27T08:00Z', layers: [], content: ''),
        TimeMapStep(id: 'bohemian', at: '1618-05', layers: [], content: ''),
        TimeMapStep(id: 'thirty-years', at: '1618', layers: [], content: ''),
        TimeMapStep(id: 'tie-a', at: '2026-12-27', layers: [], content: ''),
        TimeMapStep(id: 'tie-b', at: '2026-12-27', layers: [], content: ''),
      ];

      expect(
        resolveTimeMapStep(steps, step: 'bohemian', at: '2026-12-27')?.id,
        'bohemian',
      );
      expect(
        resolveTimeMapStep(
          steps,
          at: 'latest',
          defaultLanding: TimeMapLanding.first,
        )?.id,
        'dec-27-pm',
      );
      expect(
        resolveTimeMapStep(
          steps,
          at: 'first',
          defaultLanding: TimeMapLanding.latest,
        )?.id,
        'julius',
      );
      expect(
        resolveTimeMapStep(steps, at: '2026-12-27T08:00:00Z')?.id,
        'dec-27-am',
      );
      expect(resolveTimeMapStep(steps, at: '2026-12')?.id, 'tie-a');
      expect(resolveTimeMapStep(steps, at: '1618-05-23')?.id, 'bohemian');
      expect(resolveTimeMapStep(steps, at: '1618-11-01')?.id, 'thirty-years');
      expect(
        resolveTimeMapStep(
          steps,
          at: '202',
          defaultLanding: TimeMapLanding.first,
        )?.id,
        'julius',
      );
      expect(
        resolveTimeMapStep(steps, defaultLanding: TimeMapLanding.latest)?.id,
        'dec-27-pm',
      );
    });

    test(
        'parseTimeMapContent enforces earthly/2 gate & composes step layers + overrides',
        () {
      // Missing modelVersion fails closed
      expect(
        parseTimeMapContent(<String, Object?>{
          'version': 1,
          'title': 'Bad',
          'steps': <Object>[],
        }),
        isNull,
      );
      // Wrong modelVersion fails closed
      expect(
        parseTimeMapContent(<String, Object?>{
          'modelVersion': 'earthly/1',
          'version': 1,
          'title': 'Bad',
          'steps': <Object>[],
        }),
        isNull,
      );

      final tm = _makeSampleTimeMap();
      expect(tm.title, 'Cuba Crisis 2026');
      expect(tm.taxonomy.topics, const <String>['geopolitics', 'energy']);
      expect(tm.taxonomy.regions, const <String>['CU', 'US']);
      expect(tm.taxonomy.hashtags, const <String>['cuba', 'caribbean']);
      expect(tm.steps.length, 2);

      // Step 2 composes baseLayers (with 0.45 override) + step.layers & camera override
      final composedLatest = composeTimeMapStepPresentation(tm.content);
      expect(composedLatest.step?.id, 'day-14');
      expect(composedLatest.camera?.zoom, 9.5);
      expect(composedLatest.layers.length, 2);
      expect(composedLatest.layers[0].id, 'grid-base');
      expect(composedLatest.layers[0].opacityMultiplier, closeTo(0.45, 0.001));
      expect(composedLatest.layers[1].id, 'snap-dec27');

      // Step 1 falls back to content.initialView
      final composedFirst =
          composeTimeMapStepPresentation(tm.content, stepId: 'day-01');
      expect(composedFirst.camera?.zoom, 6.0);
      expect(composedFirst.layers[0].opacityMultiplier, closeTo(0.9, 0.001));
      expect(composedFirst.layers[1].id, 'snap-jan03');

      // Web share URL maps kind 37528 -> /timemap/<naddr>?at=...
      expect(
        buildEarthlyWebShareUrl(
          kind: timeMapKind,
          naddrUri: 'nostr:naddr1sample',
          queryParameters: const <String, String>{'at': '2026-12-27'},
        ),
        'https://earthly.city/timemap/naddr1sample?at=2026-12-27',
      );
    });

    test('step-anchored 37517 comment helpers & companion video extraction', () {
      const unsigned =
          '{"kind":37517,"pubkey":"aaa","created_at":100,"tags":[["d","c1"],["A","37528:aaa:cuba"]],"content":"{\\"text\\":\\"Watch port\\"}"}';
      final anchored = attachStepAnchorToUnsignedCommentJson(unsigned, 'day-14');
      final decoded = jsonDecode(anchored) as Map<String, dynamic>;
      final tags = parseRawNostrTags(decoded['tags']);
      expect(extractCommentStepId(tags), 'day-14');

      // Replace and clear
      final replaced = attachStepAnchorToUnsignedCommentJson(anchored, 'day-15');
      expect(
        extractCommentStepId(
          parseRawNostrTags((jsonDecode(replaced) as Map)['tags']),
        ),
        'day-15',
      );
      final cleared = attachStepAnchorToUnsignedCommentJson(replaced, null);
      expect(
        extractCommentStepId(
          parseRawNostrTags((jsonDecode(cleared) as Map)['tags']),
        ),
        isNull,
      );

      // Companion video extraction
      final videos = extractCompanionVideosFromMarkdown(
        '''
Video: https://www.youtube.com/shorts/dQw4w9WgXcQ
[Full analysis](https://youtu.be/abcDEF12345)
https://blossom.earthly.city/0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.mp4
javascript:alert(1)
''',
      );
      expect(videos.length, 3);
      expect(videos[0].providerLabel, 'YouTube Shorts');
      expect(videos[0].isPortrait, isTrue);
      expect(videos[0].thumbnailUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
      expect(videos[1].providerLabel, 'YouTube');
      expect(videos[1].title, 'Full analysis');
      expect(videos[2].providerLabel, 'Blossom Video');
      expect(parseCompanionVideoUrl('javascript:alert(1)'), isNull);
    });
  });

  group('CatalogShelfController Time Map playback', () {
    test('openTimeMap composes active step layers onto activeStoryContext and scrubs steps',
        () async {
      final tm = _makeSampleTimeMap();
      const pubkey =
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      final baseMap = makeTestMap(
        address: '37515:$pubkey:cuba-grid-base',
        title: 'Cuba Power Grid',
      );
      final snap1 = makeTestMap(
        address: '37515:$pubkey:cuba-snap-jan03',
        title: 'Jan 3 Snapshot',
      );
      final snap2 = makeTestMap(
        address: '37515:$pubkey:cuba-snap-dec27',
        title: 'Dec 27 Snapshot',
      );

      final controller = CatalogShelfController(
        fetchMapsByAddressesOverride: (_, addrs) async =>
            <MapSummaryDto>[baseMap, snap1, snap2]
                .where((m) => addrs.contains(m.address))
                .toList(),
        fetchTimeMapCommentsOverride: (_, _) async => const <TimeMapComment>[],
      );

      final cameras = <StoryCameraTarget>[];
      await controller.openTimeMap(
        tm,
        onPrepareDrawer: () {},
        onFlyToCamera: cameras.add,
        onFlyToBounds: (_) {},
      );

      expect(controller.activeTimeMap?.address, tm.address);
      expect(controller.activeTimeMapStepIndex, 1); // defaultLanding: latest
      expect(controller.activeStoryContext?.presentationLayers.length, 2);
      expect(
        controller.activeStoryContext?.presentationLayers[1].sourceAddress,
        '37515:$pubkey:cuba-snap-dec27',
      );
      expect(cameras.last.zoom, 9.5);

      final revBefore = controller.storyRevision;
      controller.selectTimeMapStep(
        0,
        onFlyToCamera: cameras.add,
        onFlyToBounds: (_) {},
      );
      expect(controller.storyRevision, greaterThan(revBefore));
      expect(
        controller.activeStoryContext?.presentationLayers[1].sourceAddress,
        '37515:$pubkey:cuba-snap-jan03',
      );
      expect(cameras.last.zoom, 6.0);

      final pinned = controller.pinActiveTimeMapStepToShelf();
      expect(pinned, 2);
      expect(controller.shelfMaps.length, 2);
      controller.dispose();
    });
  });

  group('ExploreSheet taxonomy filter, snapshot hiding & Time Maps tab', () {
    testWidgets(
        'hides earthly:role/snapshot Maps by default, toggles snapshots & topic/#t filters, and opens Time Map',
        (WidgetTester tester) async {
      setTestViewport(tester, const Size(384, 854));
      final normalMap = makeTestMap(
        address: '37515:aaa:cuba-grid',
        eventId: 'ev-grid',
        dTag: 'cuba-grid',
        title: 'Cuba Power Grid Base',
        hashtags: const <String>['cuba', 'grid'],
      );
      final snapshotMap = makeTestMap(
        address: '37515:aaa:cuba-snap-1',
        eventId: 'ev-snap',
        dTag: 'cuba-snap-1',
        title: 'Cuba Daily Snapshot Dec 27',
        labels: const <String>['earthly:role/snapshot'],
        hashtags: const <String>['cuba'],
      );
      final otherMap = makeTestMap(
        address: '37515:bbb:alps',
        eventId: 'ev-alps',
        pubkey: 'bbb',
        dTag: 'alps',
        title: 'Alps Trail Network',
        hashtags: const <String>['hiking'],
      );
      final tm = _makeSampleTimeMap();

      final taxonomyByAddress = <String, EntityTaxonomy>{
        normalMap.address: const EntityTaxonomy(
          topics: <String>['energy', 'geopolitics'],
          regions: <String>['CU'],
          hashtags: <String>['cuba', 'grid'],
        ),
        snapshotMap.address: const EntityTaxonomy(
          topics: <String>['geopolitics'],
          regions: <String>['CU'],
          roles: <String>['snapshot'],
          hashtags: <String>['cuba'],
        ),
        otherMap.address: const EntityTaxonomy(
          topics: <String>['nature'],
          regions: <String>['AT'],
          hashtags: <String>['hiking'],
        ),
      };

      TimeMapSummary? openedTimeMap;
      await tester.pumpWidget(
        MaterialApp(
          theme: buildEarthlyTheme(Brightness.dark),
          home: Scaffold(
            body: Stack(
              children: [
                ExploreSheet(
                  initialCatalog: EarthlyCatalogSnapshot(
                    relayUrls: const <String>['wss://relay.earthly.city'],
                    maps: <MapSummaryDto>[normalMap, snapshotMap, otherMap],
                    stories: const <StorySummaryDto>[],
                    atlases: const <AtlasSummaryDto>[],
                    sightings: const <SightingSummaryDto>[],
                    beacons: const <LiveBeaconDto>[],
                  ),
                  catalogLoading: false,
                  relayUrls: const <String>['wss://relay.earthly.city'],
                  shelfAddresses: const <String>{},
                  profilesByPubkey: const <String, ProfileMetadataDto>{},
                  pinnedEntityIds: const <String>{},
                  recentEntityIds: const <String>[],
                  activeAtlasLens: null,
                  timeMaps: <TimeMapSummary>[tm],
                  taxonomyByAddress: taxonomyByAddress,
                  onOpenTimeMap: (selected) => openedTimeMap = selected,
                  onCatalogLoaded: (_) {},
                  onToggleFavorite: (_) {},
                  onToggleMapOnShelf: (_) {},
                  onAddMapsBulk: (_) {},
                  onInspectMap: (_) {},
                  onFocusMap: (_) {},
                  onCloneMapToDraft: (_) {},
                  onOpenMapDiscussion: (_) {},
                  onOpenStory: (_) {},
                  onOpenStoryDiscussion: (_) {},
                  onInspectAtlas: (_) {},
                  onOpenAtlas: (_) {},
                  onEnterAtlasLens: (_) {},
                  onLeaveAtlasLens: () {},
                  onFocusSighting: (_) {},
                  onFocusBeacon: (_) {},
                  onCreateSighting: () {},
                  onComposeStory: () {},
                  onCreateAtlas: () {},
                  onOpenBeaconBroadcaster: () {},
                  onClose: () {},
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      _expectNoChipSoup();

      // Snapshot map is hidden by default!
      expect(find.text('Cuba Power Grid Base'), findsOneWidget);
      expect(find.text('Alps Trail Network'), findsOneWidget);
      expect(find.text('Cuba Daily Snapshot Dec 27'), findsNothing);
      expect(find.text('Include snapshots (1)'), findsOneWidget);

      // Toggle "Include snapshots" -> snapshot appears with Snapshot badge!
      await tester.tap(find.byKey(const Key('explore-snapshots-toggle')));
      await tester.pumpAndSettle();
      expect(find.text('Cuba Daily Snapshot Dec 27'), findsOneWidget);
      expect(find.byKey(const Key('taxonomy-badge-snapshot')), findsOneWidget);

      // Tap Geopolitics topic pill (scroll horizontal filter strip first on 384dp phone)
      final stripScrollable = find
          .descendant(
            of: find.byKey(const Key('explore-taxonomy-strip')),
            matching: find.byType(Scrollable),
          )
          .first;
      await tester.scrollUntilVisible(
        find.byKey(const Key('explore-topic-pill-geopolitics')),
        120,
        scrollable: stripScrollable,
      );
      await tester.ensureVisible(
        find.byKey(const Key('explore-topic-pill-geopolitics')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('explore-topic-pill-geopolitics')));
      await tester.pumpAndSettle();
      expect(find.text('Cuba Power Grid Base'), findsOneWidget);
      expect(find.text('Alps Trail Network'), findsNothing);

      // Scroll back left to Clear & #t / ISO filter buttons at the start of the strip
      await tester.scrollUntilVisible(
        find.byKey(const Key('explore-taxonomy-clear')),
        -180,
        scrollable: stripScrollable,
      );
      await tester.ensureVisible(find.byKey(const Key('explore-taxonomy-clear')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('explore-taxonomy-clear')));
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(
        find.byKey(const Key('explore-taxonomy-expand-btn')),
        -180,
        scrollable: stripScrollable,
      );
      await tester.ensureVisible(
        find.byKey(const Key('explore-taxonomy-expand-btn')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('explore-taxonomy-expand-btn')));
      await tester.pumpAndSettle();
      await tester.enterText(
        find.byKey(const Key('explore-hashtag-filter-input')),
        '  #HIKING! ',
      );
      await tester.tap(find.byKey(const Key('explore-hashtag-add-btn')));
      await tester.pumpAndSettle();
      expect(find.text('Alps Trail Network'), findsOneWidget);
      expect(find.text('Cuba Power Grid Base'), findsNothing);

      // Clear tag filter and open Time Maps tab
      await tester.scrollUntilVisible(
        find.byKey(const Key('explore-active-tag-hiking')),
        120,
        scrollable: stripScrollable,
      );
      await tester.ensureVisible(find.byKey(const Key('explore-active-tag-hiking')));
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('explore-active-tag-hiking')));
      await tester.pumpAndSettle();

      await tester.ensureVisible(
        find.byKey(const Key('explore-tab-timemaps')),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('explore-tab-timemaps')));
      await tester.pumpAndSettle();
      expect(find.text('Cuba Crisis 2026'), findsOneWidget);
      await tester.tap(find.text('Cuba Crisis 2026'));
      await tester.pumpAndSettle();
      expect(openedTimeMap?.address, tm.address);
    });

    testWidgets(
        'EarthlyEntityListRow renders compact taxonomy chips without overflow on 384dp phone',
        (WidgetTester tester) async {
      setTestViewport(tester, const Size(384, 854));
      String? tappedTopic;
      String? tappedRegion;
      String? tappedTag;

      await tester.pumpWidget(
        MaterialApp(
          theme: buildEarthlyTheme(Brightness.dark),
          home: Scaffold(
            body: EarthlyEntityListRow(
              leading: const EarthlyGlyphTile(icon: Icons.map_outlined),
              title: 'Caribbean Grid Snapshot',
              meta: 'analyst · 2h ago · 14 feat',
              taxonomy: const EntityTaxonomy(
                topics: <String>['geopolitics', 'energy'],
                regions: <String>['CU'],
                roles: <String>['snapshot'],
                hashtags: <String>['cuba', 'power-grid'],
              ),
              showSnapshotBadge: true,
              maxTaxonomyChips: 5,
              onTapTopic: (t) => tappedTopic = t,
              onTapRegion: (r) => tappedRegion = r,
              onTapHashtag: (h) => tappedTag = h,
              onTap: () {},
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      _expectNoChipSoup();
      expect(find.byKey(const Key('taxonomy-badge-snapshot')), findsOneWidget);
      expect(find.text('Geopolitics'), findsOneWidget);
      expect(find.text('CU'), findsOneWidget);
      expect(find.text('#cuba'), findsOneWidget);

      await tester.tap(find.byKey(const Key('taxonomy-topic-geopolitics')));
      await tester.tap(find.byKey(const Key('taxonomy-region-CU')));
      await tester.tap(find.byKey(const Key('taxonomy-tag-cuba')));
      await tester.pump();
      expect(tappedTopic, 'geopolitics');
      expect(tappedRegion, 'CU');
      expect(tappedTag, 'cuba');
    });
  });

  group('Mobile TimeMapViewerSheet & TimeMapScrubberBar', () {
    testWidgets(
        'scrubs steps, opens companion video externally, filters This step vs All comments, and triggers Zap',
        (WidgetTester tester) async {
      setTestViewport(tester, const Size(384, 854));
      final tm = _makeSampleTimeMap();
      var activeIndex = 1; // Dec 27-28, 2026 (latest)
      String? openedVideoUrl;
      var zapped = false;
      String? postedCommentText;
      String? postedStepId;

      final comments = <TimeMapComment>[
        TimeMapComment(
          comment: GeoCommentDto(
            address: '37517:bob:c1',
            eventId: 'ev-c1',
            pubkey: 'bbbbbbbbbbbbbbbb',
            dTag: 'c1',
            text: 'Guantanamo naval activity confirmed',
            createdAt: BigInt.from(1798400100),
          ),
          stepId: 'day-14',
        ),
        TimeMapComment(
          comment: GeoCommentDto(
            address: '37517:carol:c2',
            eventId: 'ev-c2',
            pubkey: 'cccccccccccccccc',
            dTag: 'c2',
            text: 'Caracas raid initial report',
            createdAt: BigInt.from(1798300100),
          ),
          stepId: 'day-01',
        ),
        TimeMapComment(
          comment: GeoCommentDto(
            address: '37517:dave:c3',
            eventId: 'ev-c3',
            pubkey: 'dddddddddddddddd',
            dTag: 'c3',
            text: 'Series-wide methodology note',
            createdAt: BigInt.from(1798200100),
          ),
          stepId: null,
        ),
      ];

      await tester.pumpWidget(
        StatefulBuilder(
          builder: (context, setState) => MaterialApp(
            theme: buildEarthlyTheme(Brightness.dark),
            home: Scaffold(
              body: Stack(
                children: [
                  TimeMapViewerSheet(
                    timeMap: tm,
                    activeStepIndex: activeIndex,
                    relayUrls: const <String>['wss://relay.earthly.city'],
                    datasetsByAddress: const {},
                    loadingLayers: false,
                    comments: comments,
                    loadingComments: false,
                    profilesByPubkey: const {},
                    onSelectStepIndex: (idx) =>
                        setState(() => activeIndex = idx),
                    onFitStepGeometry: () {},
                    onPinStepLayersToShelf: () {},
                    onOpenExternalUrl: (url) => openedVideoUrl = url,
                    onZap: () => zapped = true,
                    onPostStepComment: (text, _, stepId) async {
                      postedCommentText = text;
                      postedStepId = stepId;
                      return testPublishOutcome('ev-posted-1');
                    },
                    onClose: () {},
                  ),
                ],
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      _expectNoChipSoup();

      // Active date pill & step label render on scrubber bar
      expect(find.byKey(const Key('timemap-scrubber-date')), findsOneWidget);
      expect(find.text('Dec 27, 2026 – Dec 28, 2026'), findsWidgets);
      expect(find.text('Guantanamo Standoff'), findsWidgets);

      // Companion video link card auto-detected and opens externally
      final videoFinder = find.byKey(const Key('timemap-companion-video-0'));
      await tester.scrollUntilVisible(
        videoFinder,
        140,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(videoFinder);
      await tester.pump();
      expect(openedVideoUrl, 'https://youtu.be/abcDEF12345');

      // Zap button wired
      await tester.scrollUntilVisible(
        find.byKey(const Key('entity-zap-badge')),
        -140,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.tap(find.byKey(const Key('entity-zap-badge')));
      await tester.pump();
      expect(zapped, isTrue);

      // Scrub to previous step via Prev button -> Latest button appears!
      await tester.tap(find.byKey(const Key('timemap-scrubber-prev')));
      await tester.pumpAndSettle();
      expect(activeIndex, 0);
      expect(find.text('Jan 3, 2026'), findsWidgets);
      expect(find.byKey(const Key('timemap-scrubber-latest')), findsOneWidget);

      // Jump back to Latest
      await tester.tap(find.byKey(const Key('timemap-scrubber-latest')));
      await tester.pumpAndSettle();
      expect(activeIndex, 1);

      // Comments tab: defaults to "This step" (shows day-14 + series-wide, hides day-01)
      await tester.tap(find.byKey(const Key('timemap-tab-comments')));
      await tester.pumpAndSettle();
      expect(find.text('Guantanamo naval activity confirmed'), findsOneWidget);
      expect(find.text('Series-wide methodology note'), findsOneWidget);
      expect(find.text('Caracas raid initial report'), findsNothing);

      // Switch to "All" -> reveals day-01 comment too
      await tester.tap(find.byKey(const Key('timemap-comments-scope-all')));
      await tester.pumpAndSettle();
      expect(find.text('Caracas raid initial report'), findsOneWidget);

      // Post step-anchored comment
      await tester.enterText(
        find.byKey(const Key('timemap-comment-input')),
        'Port radar update',
      );
      await tester.tap(find.byKey(const Key('timemap-comment-submit')));
      await tester.pumpAndSettle();
      expect(postedCommentText, 'Port radar update');
      expect(postedStepId, 'day-14');
    });

    testWidgets(
        'floating TimeMapScrubberBar renders cleanly over map with Brief expand & Close',
        (WidgetTester tester) async {
      setTestViewport(tester, const Size(384, 854));
      final tm = _makeSampleTimeMap();
      var idx = 0;
      var expanded = false;
      var closed = false;

      await tester.pumpWidget(
        MaterialApp(
          theme: buildEarthlyTheme(Brightness.dark),
          home: Scaffold(
            body: Stack(
              children: [
                Positioned(
                  left: 12,
                  right: 12,
                  bottom: 18,
                  child: TimeMapScrubberBar(
                    floating: true,
                    title: tm.title,
                    steps: tm.steps,
                    activeIndex: idx,
                    isPlaying: false,
                    onSelectIndex: (next) => idx = next,
                    onTogglePlay: () {},
                    onExpandBriefing: () => expanded = true,
                    onClose: () => closed = true,
                  ),
                ),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      expect(tester.takeException(), isNull);
      expect(find.byKey(const Key('timemap-floating-scrubber')), findsOneWidget);
      await tester.tap(find.byKey(const Key('timemap-scrubber-next')));
      await tester.pump();
      expect(idx, 1);

      await tester.tap(find.byKey(const Key('timemap-scrubber-open-sheet')));
      await tester.pump();
      expect(expanded, isTrue);

      await tester.tap(find.byKey(const Key('timemap-scrubber-close')));
      await tester.pump();
      expect(closed, isTrue);
    });
  });
}
