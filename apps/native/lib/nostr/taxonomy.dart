import 'package:flutter/foundation.dart';

import '../src/rust/api/nostr_client.dart';

/// Shared hybrid tag taxonomy (NIP-32 `L`/`l` structured facets + normalized
/// `#t` freeform hashtags) with exact parity to `src/lib/nostr/tags.ts` and
/// `src/components/taxonomy/taxonomyState.ts` (`SPEC.md` §7).

/// Maximum character (Unicode scalar) length of a normalized freeform `#t` hashtag.
const int maxHashtagLength = 48;

/// Flat Earthly feature-category label namespace (`L`/`l` pair).
const String earthlyLabelNamespace = 'earthly';

/// Controlled vocabulary for `earthly` feature categories.
const List<String> featureCategoryVocab = <String>[
  'natural',
  'infrastructure',
  'amenity',
  'route',
  'boundary',
];

/// Primary domain/topic facet namespace across Maps, Stories, Atlases,
/// Sightings, and Time Maps.
const String earthlyTopicNamespace = 'earthly:topic';

/// Controlled vocabulary for `earthly:topic` domain facets (exact 14 topics).
const List<String> earthlyTopicVocab = <String>[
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
];

/// Standardized ISO-3166-1 alpha-2 country/region facet namespace.
const String isoCountryNamespace = 'ISO-3166-1';

/// Catalog organization role namespace (e.g. Time Map child `37515` snapshots).
const String earthlyRoleNamespace = 'earthly:role';

/// Controlled vocabulary for `earthly:role` catalog roles.
const List<String> earthlyRoleVocab = <String>['snapshot'];

/// All Earthly-governed NIP-32 label namespaces enforced for TAX-01 disjointness.
const List<String> controlledLabelNamespaces = <String>[
  earthlyLabelNamespace,
  earthlyTopicNamespace,
  isoCountryNamespace,
  earthlyRoleNamespace,
];

final Set<String> _controlledNamespaceSet = controlledLabelNamespaces.toSet();
final Set<String> _lowercaseControlledNamespaces = <String>{
  earthlyLabelNamespace,
  earthlyTopicNamespace,
  earthlyRoleNamespace,
};
final Set<String> _topicVocabSet = earthlyTopicVocab.toSet();
final Set<String> _roleVocabSet = earthlyRoleVocab.toSet();

final RegExp _leadingHashWsRe = RegExp(r'^[\s#]+');
final RegExp _nonWordRunRe = RegExp(r'[^\p{L}\p{M}\p{N}]+', unicode: true);
final RegExp _edgeHyphensRe = RegExp(r'^-+|-+$');
final RegExp _trailingHyphensRe = RegExp(r'-+$');
final RegExp _isoCountryRe = RegExp(r'^[A-Z]{2}$');

/// Normalize a freeform `#t` hashtag into canonical lowercase kebab-case:
/// trim -> strip leading `#` -> lowercase -> collapse whitespace/underscores/
/// repeated punctuation to `-` -> strip leading/trailing `-` -> cap at 48 chars
/// -> null if empty.
String? normalizeHashtag(String? raw) {
  if (raw == null) return null;
  final collapsed = raw
      .trim()
      .replaceFirst(_leadingHashWsRe, '')
      .toLowerCase()
      .replaceAll(_nonWordRunRe, '-')
      .replaceAll(_edgeHyphensRe, '');
  if (collapsed.isEmpty) return null;
  final runes = collapsed.runes;
  final cappedStr = runes.length <= maxHashtagLength
      ? collapsed
      : String.fromCharCodes(runes.take(maxHashtagLength));
  final trimmed = cappedStr.replaceFirst(_trailingHyphensRe, '');
  return trimmed.isEmpty ? null : trimmed;
}

/// Normalize an ISO-3166-1 alpha-2 country/region code to uppercase 2-letter form.
String? normalizeIsoCountryCode(String? raw) {
  if (raw == null) return null;
  final code = raw.trim().toUpperCase();
  return _isoCountryRe.hasMatch(code) ? code : null;
}

/// Format an `earthly:topic` token for human-readable chips and filter buttons.
String formatTopicLabel(String topic) {
  final trimmed = topic.trim().toLowerCase();
  if (trimmed == 'osint') return 'OSINT';
  if (trimmed.isEmpty) return '';
  return trimmed[0].toUpperCase() + trimmed.substring(1);
}

String? _normalizeScopedLabelValue(String namespace, String raw) {
  if (namespace == isoCountryNamespace) {
    return normalizeIsoCountryCode(raw);
  }
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return null;
  if (_lowercaseControlledNamespaces.contains(namespace)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

/// Unified hybrid taxonomy projection across all controlled NIP-32 axes + `#t`.
@immutable
class EntityTaxonomy {
  const EntityTaxonomy({
    this.categories = const <String>[],
    this.topics = const <String>[],
    this.regions = const <String>[],
    this.roles = const <String>[],
    this.hashtags = const <String>[],
  });

  static const EntityTaxonomy empty = EntityTaxonomy();

  final List<String> categories;
  final List<String> topics;
  final List<String> regions;
  final List<String> roles;
  final List<String> hashtags;

  /// True when the entity carries `earthly:role` = `'snapshot'`.
  bool get isSnapshot => roles.contains('snapshot');

  bool get isEmpty =>
      categories.isEmpty &&
      topics.isEmpty &&
      regions.isEmpty &&
      roles.isEmpty &&
      hashtags.isEmpty;

  bool get hasDisplayFacets =>
      topics.isNotEmpty ||
      regions.isNotEmpty ||
      hashtags.isNotEmpty ||
      isSnapshot;

  EntityTaxonomy merge(EntityTaxonomy? other) {
    if (other == null || other.isEmpty) return this;
    if (isEmpty) return other;
    List<String> mergeUnique(List<String> a, List<String> b) {
      final out = <String>[];
      final seen = <String>{};
      for (final item in [...a, ...b]) {
        if (seen.add(item)) out.add(item);
      }
      return List<String>.unmodifiable(out);
    }

    return EntityTaxonomy(
      categories: mergeUnique(categories, other.categories),
      topics: mergeUnique(topics, other.topics),
      regions: mergeUnique(regions, other.regions),
      roles: mergeUnique(roles, other.roles),
      hashtags: mergeUnique(hashtags, other.hashtags),
    );
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is EntityTaxonomy &&
          listEquals(categories, other.categories) &&
          listEquals(topics, other.topics) &&
          listEquals(regions, other.regions) &&
          listEquals(roles, other.roles) &&
          listEquals(hashtags, other.hashtags);

  @override
  int get hashCode => Object.hash(
        Object.hashAll(categories),
        Object.hashAll(topics),
        Object.hashAll(regions),
        Object.hashAll(roles),
        Object.hashAll(hashtags),
      );
}

/// Read `l` label values scoped to a single NIP-32 [namespace].
List<String> getScopedLabels(List<List<String>> tags, String namespace) {
  final out = <String>[];
  final seen = <String>{};
  for (final tag in tags) {
    if (tag.length < 3 || tag[0] != 'l') continue;
    if (tag[2] != namespace) continue;
    final normalized = _normalizeScopedLabelValue(namespace, tag[1]);
    if (normalized == null || !seen.add(normalized)) continue;
    out.add(normalized);
  }
  return List<String>.unmodifiable(out);
}

/// Read `earthly` feature-category labels.
List<String> getLabels(List<List<String>> tags) =>
    getScopedLabels(tags, earthlyLabelNamespace);

/// Read `earthly:topic` domain/topic labels.
List<String> getTopics(List<List<String>> tags) =>
    getScopedLabels(tags, earthlyTopicNamespace);

/// Read `ISO-3166-1` country/region labels (uppercase 2-letter codes).
List<String> getRegions(List<List<String>> tags) =>
    getScopedLabels(tags, isoCountryNamespace);

/// Read `earthly:role` catalog role labels (e.g. `snapshot`).
List<String> getRoles(List<List<String>> tags) =>
    getScopedLabels(tags, earthlyRoleNamespace);

/// Read freeform `t` hashtags from raw Nostr tags.
List<String> getHashtags(List<List<String>> tags) {
  final out = <String>[];
  for (final tag in tags) {
    if (tag.length >= 2 && tag[0] == 't') {
      out.add(tag[1]);
    }
  }
  return List<String>.unmodifiable(out);
}

Set<String> _controlledLabelValuesIn(List<List<String>> tags) {
  final values = <String>{};
  for (final tag in tags) {
    if (tag.length < 3 || tag[0] != 'l') continue;
    if (tag[1].isEmpty || !_controlledNamespaceSet.contains(tag[2])) continue;
    values.add(tag[1].trim().toLowerCase());
    final norm = normalizeHashtag(tag[1]);
    if (norm != null) values.add(norm);
  }
  return values;
}

/// Replace a single NIP-32 `L`/`l` namespace slice without clobbering OTHER
/// namespaces, enforcing TAX-01 `t`/`l` disjointness.
List<List<String>> setScopedLabels(
  List<List<String>> tags,
  String namespace,
  List<String> values,
) {
  final trimmedNamespace = namespace.trim();
  if (trimmedNamespace.isEmpty) {
    throw ArgumentError('setScopedLabels: namespace must be non-empty');
  }

  final normalizedValues = <String>[];
  final seen = <String>{};
  for (final raw in values) {
    final normalized = _normalizeScopedLabelValue(trimmedNamespace, raw);
    if (normalized == null || !seen.add(normalized)) continue;
    normalizedValues.add(normalized);
  }

  final existingHashtags = <String>{};
  for (final tag in tags) {
    if (tag.length < 2 || tag[0] != 't') continue;
    existingHashtags.add(tag[1].trim().toLowerCase());
    final norm = normalizeHashtag(tag[1]);
    if (norm != null) existingHashtags.add(norm);
  }

  for (final value in normalizedValues) {
    final lower = value.toLowerCase();
    final normAsTag = normalizeHashtag(value);
    if (existingHashtags.contains(lower) ||
        (normAsTag != null && existingHashtags.contains(normAsTag))) {
      throw StateError(
        'Label "$value" is already a freeform t hashtag — t/l disjointness violated (TAX-01)',
      );
    }
  }

  final cleaned = tags
      .where(
        (t) =>
            !(t.length >= 2 && t[0] == 'L' && t[1] == trimmedNamespace) &&
            !(t.length >= 3 && t[0] == 'l' && t[2] == trimmedNamespace),
      )
      .toList();

  if (normalizedValues.isEmpty) return cleaned;
  return <List<String>>[
    ...cleaned,
    <String>['L', trimmedNamespace],
    for (final value in normalizedValues) <String>['l', value, trimmedNamespace],
  ];
}

/// Replace freeform `t` hashtags, normalizing via [normalizeHashtag],
/// deduplicating (preserving first-seen order), and enforcing TAX-01
/// disjointness against ALL controlled NIP-32 label values.
List<List<String>> setHashtags(List<List<String>> tags, List<String> values) {
  final governed = _controlledLabelValuesIn(tags);
  final seen = <String>{};
  final allowed = <String>[];
  for (final raw in values) {
    final normalized = normalizeHashtag(raw);
    if (normalized == null) continue;
    if (governed.contains(normalized)) continue;
    if (!seen.add(normalized)) continue;
    allowed.add(normalized);
  }
  return <List<String>>[
    ...tags.where((t) => t.isEmpty || t[0] != 't'),
    for (final value in allowed) <String>['t', value],
  ];
}

/// Extract the complete hybrid taxonomy across all controlled NIP-32 axes and `#t`.
EntityTaxonomy extractTaxonomy(List<List<String>> tags) {
  return EntityTaxonomy(
    categories: getLabels(tags),
    topics: getTopics(tags),
    regions: getRegions(tags),
    roles: getRoles(tags),
    hashtags: getHashtags(tags),
  );
}

/// True when the raw Nostr tag list carries `["l", "snapshot", "earthly:role"]`.
bool isSnapshotDataset(List<List<String>> tags) =>
    getRoles(tags).contains('snapshot');

/// Parse raw JSON event `tags` list defensively into `List<List<String>>`.
List<List<String>> parseRawNostrTags(Object? rawTags) {
  if (rawTags is! List) return const <List<String>>[];
  final out = <List<String>>[];
  for (final entry in rawTags) {
    if (entry is! List) continue;
    final row = <String>[];
    for (final cell in entry) {
      if (cell is String) {
        row.add(cell);
      } else if (cell != null) {
        row.add(cell.toString());
      }
    }
    if (row.isNotEmpty) out.add(row);
  }
  return out;
}

/// Builds an [EntityTaxonomy] from flat DTO fields (`labels` + `hashtags`)
/// optionally merged with wire-enriched [wireTaxonomy].
///
/// Supports both legacy bare `earthly` feature categories (`"natural"`) and
/// namespaced tokens (`"earthly:topic/geopolitics"`, `"ISO-3166-1/CU"`,
/// `"earthly:role/snapshot"`, `"earthly/natural"`).
EntityTaxonomy taxonomyFromDtoFields({
  List<String> labels = const <String>[],
  List<String> hashtags = const <String>[],
  List<String> explicitTopics = const <String>[],
  List<String> explicitRegions = const <String>[],
  List<String> explicitRoles = const <String>[],
  EntityTaxonomy? wireTaxonomy,
}) {
  final categories = <String>[];
  final topics = <String>[];
  final regions = <String>[];
  final roles = <String>[];
  final tags = <String>[];

  void addUnique(List<String> target, String value) {
    if (!target.contains(value)) target.add(value);
  }

  for (final raw in explicitTopics) {
    final norm = raw.trim().toLowerCase();
    if (norm.isNotEmpty) addUnique(topics, norm);
  }
  for (final raw in explicitRegions) {
    final code = normalizeIsoCountryCode(raw);
    if (code != null) addUnique(regions, code);
  }
  for (final raw in explicitRoles) {
    final norm = raw.trim().toLowerCase();
    if (norm.isNotEmpty) addUnique(roles, norm);
  }

  for (final raw in labels) {
    final trimmed = raw.trim();
    if (trimmed.isEmpty) continue;
    final slash = trimmed.indexOf('/');
    if (slash > 0 && slash < trimmed.length - 1) {
      final ns = trimmed.substring(0, slash).trim();
      final val = trimmed.substring(slash + 1).trim();
      if (ns == earthlyTopicNamespace) {
        final norm = val.toLowerCase();
        if (norm.isNotEmpty) addUnique(topics, norm);
      } else if (ns == isoCountryNamespace || ns.toUpperCase() == isoCountryNamespace) {
        final code = normalizeIsoCountryCode(val);
        if (code != null) addUnique(regions, code);
      } else if (ns == earthlyRoleNamespace) {
        final norm = val.toLowerCase();
        if (norm.isNotEmpty) addUnique(roles, norm);
      } else if (ns == earthlyLabelNamespace) {
        final norm = val.toLowerCase();
        if (norm.isNotEmpty) addUnique(categories, norm);
      }
      continue;
    }

    final lower = trimmed.toLowerCase();
    if (_roleVocabSet.contains(lower)) {
      addUnique(roles, lower);
    } else if (_topicVocabSet.contains(lower) &&
        !featureCategoryVocab.contains(lower)) {
      addUnique(topics, lower);
    } else {
      addUnique(categories, lower);
    }
  }

  for (final raw in hashtags) {
    final norm = normalizeHashtag(raw);
    if (norm != null) addUnique(tags, norm);
  }

  final dtoTax = EntityTaxonomy(
    categories: List<String>.unmodifiable(categories),
    topics: List<String>.unmodifiable(topics),
    regions: List<String>.unmodifiable(regions),
    roles: List<String>.unmodifiable(roles),
    hashtags: List<String>.unmodifiable(tags),
  );
  if (wireTaxonomy == null) return dtoTax;
  // Prefer wire taxonomy ordering first, then add any DTO-only items.
  return wireTaxonomy.merge(dtoTax);
}

/// Resolves hybrid taxonomy for a [MapSummaryDto], combining Rust FFI NIP-32
/// fields (`topics`, `regions`, `roles`, `labels`, `hashtags`) with optional
/// [taxonomyByAddress] overrides.
EntityTaxonomy taxonomyForMapDto(
  MapSummaryDto map, {
  Map<String, EntityTaxonomy>? taxonomyByAddress,
}) =>
    taxonomyFromDtoFields(
      labels: map.labels,
      hashtags: map.hashtags,
      explicitTopics: map.topics ?? const <String>[],
      explicitRegions: map.regions ?? const <String>[],
      explicitRoles: map.roles ?? const <String>[],
      wireTaxonomy: taxonomyByAddress?[map.address],
    );

/// Resolves hybrid taxonomy for a [StorySummaryDto].
EntityTaxonomy taxonomyForStoryDto(
  StorySummaryDto story, {
  Map<String, EntityTaxonomy>? taxonomyByAddress,
}) =>
    taxonomyFromDtoFields(
      labels: story.labels ?? const <String>[],
      hashtags: story.hashtags ?? const <String>[],
      explicitTopics: story.topics ?? const <String>[],
      explicitRegions: story.regions ?? const <String>[],
      explicitRoles: story.roles ?? const <String>[],
      wireTaxonomy: taxonomyByAddress?[story.address],
    );

/// Resolves hybrid taxonomy for an [AtlasSummaryDto].
EntityTaxonomy taxonomyForAtlasDto(
  AtlasSummaryDto atlas, {
  Map<String, EntityTaxonomy>? taxonomyByAddress,
}) =>
    taxonomyFromDtoFields(
      labels: atlas.labels ?? const <String>[],
      hashtags: atlas.hashtags,
      explicitTopics: atlas.topics ?? const <String>[],
      explicitRegions: atlas.regions ?? const <String>[],
      explicitRoles: atlas.roles ?? const <String>[],
      wireTaxonomy: taxonomyByAddress?[atlas.address],
    );

/// Resolves hybrid taxonomy for a [SightingSummaryDto].
EntityTaxonomy taxonomyForSightingDto(
  SightingSummaryDto sighting, {
  Map<String, EntityTaxonomy>? taxonomyByAddress,
}) =>
    taxonomyFromDtoFields(
      labels: sighting.labels ?? const <String>[],
      hashtags: sighting.hashtags ?? const <String>[],
      explicitTopics: sighting.topics ?? const <String>[],
      explicitRegions: sighting.regions ?? const <String>[],
      explicitRoles: sighting.roles ?? const <String>[],
      wireTaxonomy: taxonomyByAddress?[sighting.address],
    );

/// True when a [MapSummaryDto] is a Time Map child snapshot (`earthly:role/snapshot`).
bool isSnapshotMapDto(
  MapSummaryDto map, {
  Map<String, EntityTaxonomy>? taxonomyByAddress,
}) =>
    taxonomyForMapDto(map, taxonomyByAddress: taxonomyByAddress).isSnapshot;

/// Active Explore / Browse taxonomy filter state.
@immutable
class TaxonomyFilter {
  const TaxonomyFilter({
    this.topics = const <String>[],
    this.regions = const <String>[],
    this.hashtags = const <String>[],
    this.includeSnapshots = false,
  });

  static const TaxonomyFilter empty = TaxonomyFilter();

  final List<String> topics;
  final List<String> regions;
  final List<String> hashtags;
  final bool includeSnapshots;

  int get activeFacetCount => topics.length + regions.length + hashtags.length;

  bool get hasAnyFilter => activeFacetCount > 0 || includeSnapshots;

  TaxonomyFilter copyWith({
    List<String>? topics,
    List<String>? regions,
    List<String>? hashtags,
    bool? includeSnapshots,
  }) =>
      TaxonomyFilter(
        topics: topics ?? this.topics,
        regions: regions ?? this.regions,
        hashtags: hashtags ?? this.hashtags,
        includeSnapshots: includeSnapshots ?? this.includeSnapshots,
      );

  TaxonomyFilter toggleTopic(String topic) {
    final norm = topic.trim().toLowerCase();
    if (norm.isEmpty) return this;
    final next = topics.contains(norm)
        ? topics.where((t) => t != norm).toList(growable: false)
        : <String>[...topics, norm];
    return copyWith(topics: next);
  }

  TaxonomyFilter toggleRegion(String rawCode) {
    final code = normalizeIsoCountryCode(rawCode);
    if (code == null) return this;
    final next = regions.contains(code)
        ? regions.where((r) => r != code).toList(growable: false)
        : <String>[...regions, code];
    return copyWith(regions: next);
  }

  TaxonomyFilter toggleHashtag(String rawTag) {
    final norm = normalizeHashtag(rawTag);
    if (norm == null) return this;
    final next = hashtags.contains(norm)
        ? hashtags.where((t) => t != norm).toList(growable: false)
        : <String>[...hashtags, norm];
    return copyWith(hashtags: next);
  }

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is TaxonomyFilter &&
          listEquals(topics, other.topics) &&
          listEquals(regions, other.regions) &&
          listEquals(hashtags, other.hashtags) &&
          includeSnapshots == other.includeSnapshots;

  @override
  int get hashCode => Object.hash(
        Object.hashAll(topics),
        Object.hashAll(regions),
        Object.hashAll(hashtags),
        includeSnapshots,
      );
}

/// Evaluates whether an entity's [taxonomy] matches [filter] using AND semantics
/// across topics, regions, and hashtags, and hides `earthly:role/snapshot` Maps
/// by default unless `filter.includeSnapshots` is true.
bool matchesTaxonomyFilter(
  EntityTaxonomy taxonomy,
  TaxonomyFilter filter, {
  bool isSnapshotOverride = false,
}) {
  final snapshot = isSnapshotOverride || taxonomy.isSnapshot;
  if (snapshot && !filter.includeSnapshots) return false;

  if (filter.topics.isNotEmpty) {
    final entityTopics = taxonomy.topics.map((t) => t.toLowerCase()).toSet();
    for (final topic in filter.topics) {
      if (!entityTopics.contains(topic.toLowerCase())) return false;
    }
  }

  if (filter.regions.isNotEmpty) {
    final entityRegions = taxonomy.regions.map((r) => r.toUpperCase()).toSet();
    for (final region in filter.regions) {
      if (!entityRegions.contains(region.toUpperCase())) return false;
    }
  }

  if (filter.hashtags.isNotEmpty) {
    final entityTags = taxonomy.hashtags
        .map(normalizeHashtag)
        .whereType<String>()
        .toSet();
    for (final rawTag in filter.hashtags) {
      final norm = normalizeHashtag(rawTag);
      if (norm == null || !entityTags.contains(norm)) return false;
    }
  }

  return true;
}
