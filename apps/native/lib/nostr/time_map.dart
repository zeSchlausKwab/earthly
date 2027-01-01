import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';

import '../runtime/rust_bridge.dart';
import '../src/rust/api/nostr_client.dart';
import 'story_presentation.dart';
import 'taxonomy.dart';

/// Time Map (`kind 37528`) domain models, EDTF / extended ISO-8601 temporal
/// parser/comparator/formatter/resolver, step layer composition, companion video
/// extraction, step-anchored `37517` comments, and lightweight relay loaders.
///
/// Built for exact behavioral parity with `src/lib/nostr/time-map/`,
/// `src/lib/map-presentation/timeMap.ts`, and `src/lib/markdown/videoEmbeds.ts`.

const int timeMapKind = 37528;
const String timeMapModelVersion = 'earthly/2';
const int timeMapContentVersion = 1;

// ============================================================================
// EDTF / Extended ISO-8601 Temporal Engine (`temporal.ts` parity)
// ============================================================================

enum TemporalPrecision { year, month, day, minute, second }

@immutable
class ParsedTemporalKey {
  const ParsedTemporalKey({
    required this.raw,
    required this.precision,
    required this.year,
    required this.sortTuple,
    this.month,
    this.day,
    this.hour,
    this.minute,
    this.second,
    this.secondsOfDay,
  });

  final String raw;
  final TemporalPrecision precision;
  final int year;
  final int? month;
  final int? day;
  final int? hour;
  final int? minute;
  final int? second;

  /// Seconds since midnight UTC when time is present (`0..86399`); null otherwise.
  final int? secondsOfDay;

  /// Deterministic numeric sort tuple: `(year, month ?? 0, day ?? 0, secondsOfDay ?? -1)`.
  final (int, int, int, int) sortTuple;

  @override
  bool operator ==(Object other) =>
      identical(this, other) ||
      other is ParsedTemporalKey &&
          raw == other.raw &&
          precision == other.precision &&
          year == other.year &&
          month == other.month &&
          day == other.day &&
          hour == other.hour &&
          minute == other.minute &&
          second == other.second &&
          secondsOfDay == other.secondsOfDay &&
          sortTuple == other.sortTuple;

  @override
  int get hashCode => Object.hash(
        raw,
        precision,
        year,
        month,
        day,
        hour,
        minute,
        second,
        secondsOfDay,
        sortTuple,
      );
}

final RegExp _temporalKeyPattern = RegExp(
  r'^(-?\d{4,6})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?Z)?)?)?$',
);

const List<String> _shortMonths = <String>[
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

/// Proleptic Gregorian leap-year check (handles negative BCE years identically to TS).
bool isLeapYear(int year) =>
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0;

int _daysInMonth(int year, int month) => switch (month) {
      2 => isLeapYear(year) ? 29 : 28,
      4 || 6 || 9 || 11 => 30,
      _ => 31,
    };

/// Parse and validate an ISO-8601 extended / EDTF-subset temporal string.
/// Returns `null` on invalid grammar, negative zero (`-0000`), or impossible
/// calendar dates (such as `2026-02-30` or `2026-04-31`). Never throws.
ParsedTemporalKey? parseTemporalKey(String? value) {
  if (value == null) return null;
  final match = _temporalKeyPattern.firstMatch(value);
  if (match == null) return null;

  final yearStr = match.group(1);
  final monthStr = match.group(2);
  final dayStr = match.group(3);
  final hourStr = match.group(4);
  final minuteStr = match.group(5);
  final secondStr = match.group(6);

  if (yearStr == null) return null;
  final year = int.tryParse(yearStr);
  if (year == null) return null;
  // Reject signed negative zero (-0000 / -00000 / -000000).
  if (yearStr.startsWith('-') && year == 0) return null;

  if (monthStr == null) {
    return ParsedTemporalKey(
      raw: value,
      precision: TemporalPrecision.year,
      year: year,
      sortTuple: (year, 0, 0, -1),
    );
  }

  final month = int.tryParse(monthStr);
  if (month == null) return null;
  if (dayStr == null) {
    return ParsedTemporalKey(
      raw: value,
      precision: TemporalPrecision.month,
      year: year,
      month: month,
      sortTuple: (year, month, 0, -1),
    );
  }

  final day = int.tryParse(dayStr);
  if (day == null || day < 1 || day > _daysInMonth(year, month)) return null;

  if (hourStr == null || minuteStr == null) {
    return ParsedTemporalKey(
      raw: value,
      precision: TemporalPrecision.day,
      year: year,
      month: month,
      day: day,
      sortTuple: (year, month, day, -1),
    );
  }

  final hour = int.tryParse(hourStr);
  final minute = int.tryParse(minuteStr);
  if (hour == null || minute == null) return null;
  final hasSeconds = secondStr != null;
  final second = hasSeconds ? int.tryParse(secondStr) : null;
  if (hasSeconds && second == null) return null;
  final secondsOfDay = hour * 3600 + minute * 60 + (second ?? 0);

  return ParsedTemporalKey(
    raw: value,
    precision: hasSeconds ? TemporalPrecision.second : TemporalPrecision.minute,
    year: year,
    month: month,
    day: day,
    hour: hour,
    minute: minute,
    second: second,
    secondsOfDay: secondsOfDay,
    sortTuple: (year, month, day, secondsOfDay),
  );
}

/// True iff [value] is a valid ISO-8601 extended / EDTF-subset temporal key.
bool isValidTemporalKey(Object? value) =>
    value is String && parseTemporalKey(value) != null;

/// Deterministic numeric tuple comparison: `(year, month ?? 0, day ?? 0, secondsOfDay ?? -1)`.
/// Valid keys always sort before invalid strings.
int compareTemporalKeys(String a, String b) {
  final parsedA = parseTemporalKey(a);
  final parsedB = parseTemporalKey(b);
  if (parsedA != null && parsedB != null) {
    final (yA, mA, dA, sA) = parsedA.sortTuple;
    final (yB, mB, dB, sB) = parsedB.sortTuple;
    if (yA != yB) return yA < yB ? -1 : 1;
    if (mA != mB) return mA < mB ? -1 : 1;
    if (dA != dB) return dA < dB ? -1 : 1;
    if (sA != sB) return sA < sB ? -1 : 1;
    return 0;
  }
  if (parsedA != null && parsedB == null) return -1;
  if (parsedA == null && parsedB != null) return 1;
  return a.compareTo(b);
}

String _formatYear(int year) => year < 0 ? '${year.abs()} BCE' : '$year';

String _pad2(int n) => n.toString().padLeft(2, '0');

/// Precision-preserving human formatting matching TS `formatTemporalKey`.
String formatTemporalKey(String value) {
  final parsed = parseTemporalKey(value);
  if (parsed == null) return value;

  final yearLabel = _formatYear(parsed.year);
  if (parsed.precision == TemporalPrecision.year) {
    return yearLabel;
  }

  final monthLabel = _shortMonths[(parsed.month ?? 1) - 1];
  if (parsed.precision == TemporalPrecision.month) {
    return '$monthLabel $yearLabel';
  }

  final dateLabel = '$monthLabel ${parsed.day}, $yearLabel';
  if (parsed.precision == TemporalPrecision.day) {
    return dateLabel;
  }

  final hhmm = '${_pad2(parsed.hour ?? 0)}:${_pad2(parsed.minute ?? 0)}';
  if (parsed.precision == TemporalPrecision.minute) {
    return '$dateLabel, $hhmm UTC';
  }

  return '$dateLabel, $hhmm:${_pad2(parsed.second ?? 0)} UTC';
}

/// Format a temporal point or range (`at` .. optional `end`), preserving precision.
String formatTemporalRange(String at, [String? end]) {
  final startFormatted = formatTemporalKey(at);
  if (end == null || end.isEmpty || end == at) return startFormatted;
  final endFormatted = formatTemporalKey(end);
  if (endFormatted.isEmpty || endFormatted == startFormatted) {
    return startFormatted;
  }
  return '$startFormatted – $endFormatted';
}

/// Deterministically sort items chronologically by temporal key, tie-breaking
/// by original index. Does not mutate [items].
List<T> sortByTemporalKey<T>(
  Iterable<T> items,
  String Function(T item) getAt,
) {
  final indexed = items.toList().asMap().entries.toList();
  indexed.sort((left, right) {
    final cmp = compareTemporalKeys(getAt(left.value), getAt(right.value));
    return cmp != 0 ? cmp : left.key.compareTo(right.key);
  });
  return indexed.map((e) => e.value).toList(growable: false);
}

bool _isTemporalBoundaryPrefix(String prefix, String full) {
  if (full == prefix) return true;
  if (!full.startsWith(prefix)) return false;
  final boundary = full[prefix.length];
  return boundary == '-' || boundary == 'T' || boundary == ':';
}

enum TimeMapLanding { latest, first }

/// Resolve the active step from [steps] and an optional `{at, step}` query,
/// matching TS `resolveTimeMapStep` / `resolveStepFromQuery` 1-for-1.
TimeMapStep? resolveTimeMapStep(
  List<TimeMapStep> steps, {
  String? at,
  String? step,
  TimeMapLanding defaultLanding = TimeMapLanding.latest,
}) {
  if (steps.isEmpty) return null;
  final ordered = sortByTemporalKey(steps, (s) => s.at);

  final requestedStep = step?.trim();
  if (requestedStep != null && requestedStep.isNotEmpty) {
    for (final candidate in ordered) {
      if (candidate.id == requestedStep) return candidate;
    }
  }

  final requestedAt = at?.trim();
  if (requestedAt != null && requestedAt.isNotEmpty) {
    if (requestedAt == 'latest') return ordered.last;
    if (requestedAt == 'first') return ordered.first;

    for (final candidate in ordered) {
      if (candidate.at == requestedAt) return candidate;
    }

    if (isValidTemporalKey(requestedAt)) {
      for (final candidate in ordered) {
        if (isValidTemporalKey(candidate.at) &&
            compareTemporalKeys(candidate.at, requestedAt) == 0) {
          return candidate;
        }
      }

      // Forward prefix: query is coarser than step.at (e.g. "2026-12" -> "2026-12-01").
      for (final candidate in ordered) {
        if (_isTemporalBoundaryPrefix(requestedAt, candidate.at)) {
          return candidate;
        }
      }

      // Reverse prefix: query is finer than step.at (e.g. "2026-12-27T14:00Z" -> "2026-12-27").
      TimeMapStep? bestReverse;
      for (final candidate in ordered) {
        if (!_isTemporalBoundaryPrefix(candidate.at, requestedAt)) continue;
        if (bestReverse == null ||
            candidate.at.length > bestReverse.at.length) {
          bestReverse = candidate;
        }
      }
      if (bestReverse != null) return bestReverse;
    }
  }

  return defaultLanding == TimeMapLanding.first ? ordered.first : ordered.last;
}

// ============================================================================
// Time Map Content & Event Models (`kind 37528`)
// ============================================================================

final RegExp _stablePresentationIdRe = RegExp(r'^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$');

bool _isStablePresentationId(Object? value) =>
    value is String && _stablePresentationIdRe.hasMatch(value);

bool _isKind37515Address(Object? value) {
  if (value is! String) return false;
  final parts = value.split(':');
  return parts.length >= 3 &&
      parts[0] == '37515' &&
      parts[1].isNotEmpty &&
      parts.sublist(2).join(':').isNotEmpty;
}

@immutable
class TimeMapStep {
  const TimeMapStep({
    required this.id,
    required this.at,
    required this.layers,
    required this.content,
    this.end,
    this.label,
    this.baseLayerOverrides = const <String, StoryLayerPatch>{},
    this.camera,
  });

  final String id;
  final String at;
  final String? end;
  final String? label;
  final List<StoryPresentationLayer> layers;
  final Map<String, StoryLayerPatch> baseLayerOverrides;
  final StoryCameraTarget? camera;
  final String content;

  String get formattedDateRange => formatTemporalRange(at, end);

  String get displayLabel {
    final trimmed = label?.trim();
    if (trimmed != null && trimmed.isNotEmpty) {
      return '$formattedDateRange · $trimmed';
    }
    return formattedDateRange;
  }
}

@immutable
class TimeMapContent {
  const TimeMapContent({
    this.modelVersion = timeMapModelVersion,
    this.version = timeMapContentVersion,
    required this.title,
    this.summary,
    this.image,
    this.defaultLanding = TimeMapLanding.latest,
    this.initialView,
    this.baseLayers = const <StoryPresentationLayer>[],
    this.steps = const <TimeMapStep>[],
  });

  final String modelVersion;
  final int version;
  final String title;
  final String? summary;
  final String? image;
  final TimeMapLanding defaultLanding;
  final StoryCameraTarget? initialView;
  final List<StoryPresentationLayer> baseLayers;
  final List<TimeMapStep> steps;

  /// Chronologically sorted steps (by `at`, tie-breaking by original index).
  List<TimeMapStep> get orderedSteps => sortByTemporalKey(steps, (s) => s.at);

  /// All unique kind-37515 map addresses referenced by `baseLayers` and steps.
  Set<String> get referencedMapAddresses => <String>{
        for (final layer in baseLayers) layer.sourceAddress,
        for (final step in steps)
          for (final layer in step.layers) layer.sourceAddress,
      };
}

@immutable
class TimeMapSummary {
  const TimeMapSummary({
    required this.address,
    required this.eventId,
    required this.pubkey,
    required this.dTag,
    required this.content,
    required this.taxonomy,
    required this.createdAt,
    this.slug,
    this.rawTags = const <List<String>>[],
    this.rawContent = '',
    this.referencedAddresses = const <String>[],
    this.contextRefs = const <String>[],
    this.primaryImageUrl,
    this.west,
    this.south,
    this.east,
    this.north,
  });

  final String address;
  final String eventId;
  final String pubkey;
  final String dTag;
  final String? slug;
  final TimeMapContent content;
  final EntityTaxonomy taxonomy;
  final List<List<String>> rawTags;
  final String rawContent;
  final List<String> referencedAddresses;
  final List<String> contextRefs;
  final String? primaryImageUrl;
  final double? west;
  final double? south;
  final double? east;
  final double? north;
  final BigInt createdAt;

  String get title =>
      content.title.trim().isNotEmpty ? content.title.trim() : dTag;
  String? get summary => content.summary;
  String? get image => primaryImageUrl ?? content.image;
  List<TimeMapStep> get steps => content.orderedSteps;
  TimeMapLanding get defaultLanding => content.defaultLanding;

  String? get seriesSpan {
    final ordered = steps;
    if (ordered.isEmpty) return null;
    final first = ordered.first;
    final last = ordered.last;
    return formatTemporalRange(first.at, last.end ?? last.at);
  }

  /// Hydrates a validated [TimeMapSummary] directly from a Rust FFI
  /// [TimeMapSummaryDto] (cached in `NostrLMDB` or streamed live).
  static TimeMapSummary? fromDto(TimeMapSummaryDto dto) {
    final parsedContent = parseTimeMapContent(dto.contentJson);
    if (parsedContent == null) return null;
    List<List<String>> parsedTags = const <List<String>>[];
    try {
      parsedTags = parseRawNostrTags(jsonDecode(dto.tagsJson));
    } catch (_) {}
    final dtoTax = taxonomyFromDtoFields(
      labels: dto.labels,
      hashtags: dto.hashtags,
      explicitTopics: dto.topics,
      explicitRegions: dto.regions,
      explicitRoles: dto.roles,
      wireTaxonomy: parsedTags.isNotEmpty ? extractTaxonomy(parsedTags) : null,
    );
    return TimeMapSummary(
      address: dto.address,
      eventId: dto.eventId,
      pubkey: dto.pubkey,
      dTag: dto.dTag,
      slug: dto.slug,
      content: parsedContent,
      taxonomy: dtoTax,
      rawTags: parsedTags,
      rawContent: dto.contentJson,
      referencedAddresses: List<String>.unmodifiable(dto.referencedAddresses),
      contextRefs: List<String>.unmodifiable(dto.contextRefs),
      primaryImageUrl: dto.image ?? parsedContent.image,
      west: dto.west,
      south: dto.south,
      east: dto.east,
      north: dto.north,
      createdAt: dto.createdAt,
    );
  }
}

List<StoryPresentationLayer>? _parseTimeMapLayersArray(Object? rawLayers) {
  if (rawLayers is! List) return null;
  final layers = <StoryPresentationLayer>[];
  final seenIds = <String>{};
  for (final item in rawLayers) {
    if (item is! Map) return null;
    final id = item['id'];
    final source = item['source'];
    if (!_isStablePresentationId(id)) return null;
    if (!_isKind37515Address(source)) return null;
    if (!seenIds.add(id as String)) return null;

    final rawVisible = item['visible'];
    if (rawVisible != null && rawVisible is! bool) return null;
    final visible = (rawVisible as bool?) ?? true;

    final rawOpacity = item['opacityMultiplier'];
    double opacity = 1.0;
    if (rawOpacity != null) {
      if (rawOpacity is! num || !rawOpacity.isFinite) return null;
      if (rawOpacity < 0 || rawOpacity > 1) return null;
      opacity = rawOpacity.toDouble();
    }

    Set<String>? featureIds;
    if (item['featureIds'] != null) {
      if (item['featureIds'] is! List) return null;
      final list = item['featureIds'] as List;
      final ids = <String>{};
      for (final f in list) {
        if (f is! String || f.trim().isEmpty) return null;
        ids.add(f);
      }
      featureIds = ids;
    }

    StoryLayerStyleOverride? style;
    if (item['style'] != null) {
      if (item['style'] is! Map) return null;
      style = StoryLayerStyleOverride.tryParse(item['style']);
    }

    layers.add(
      StoryPresentationLayer(
        id: id,
        sourceAddress: source as String,
        visible: visible,
        featureIds: featureIds,
        opacityMultiplier: opacity,
        style: style,
      ),
    );
  }
  return List<StoryPresentationLayer>.unmodifiable(layers);
}

Map<String, StoryLayerPatch>? _parseBaseLayerOverrides(Object? raw) {
  if (raw == null) return const <String, StoryLayerPatch>{};
  if (raw is! Map) return null;
  final patches = <String, StoryLayerPatch>{};
  for (final entry in raw.entries) {
    final key = entry.key;
    final val = entry.value;
    if (!_isStablePresentationId(key) || val is! Map) return null;
    final rawVisible = val['visible'];
    if (rawVisible != null && rawVisible is! bool) return null;
    final rawOpacity = val['opacityMultiplier'];
    double? opacity;
    if (rawOpacity != null) {
      if (rawOpacity is! num || !rawOpacity.isFinite) return null;
      if (rawOpacity < 0 || rawOpacity > 1) return null;
      opacity = rawOpacity.toDouble();
    }
    StoryLayerStyleOverride? style;
    if (val['style'] != null) {
      if (val['style'] is! Map) return null;
      style = StoryLayerStyleOverride.tryParse(val['style']);
    }
    patches[key as String] = StoryLayerPatch(
      visible: rawVisible as bool?,
      opacityMultiplier: opacity,
      style: style,
    );
  }
  return Map<String, StoryLayerPatch>.unmodifiable(patches);
}

TimeMapStep? _parseTimeMapStep(Object? raw) {
  if (raw is! Map) return null;
  final id = raw['id'];
  final at = raw['at'];
  if (!_isStablePresentationId(id)) return null;
  if (!isValidTemporalKey(at)) return null;

  final rawEnd = raw['end'];
  String? end;
  if (rawEnd != null) {
    if (!isValidTemporalKey(rawEnd)) return null;
    end = rawEnd as String;
    if (compareTemporalKeys(at as String, end) > 0) return null;
  }

  final rawLabel = raw['label'];
  if (rawLabel != null && rawLabel is! String) return null;

  final layers = _parseTimeMapLayersArray(raw['layers']);
  if (layers == null) return null;

  final overrides = _parseBaseLayerOverrides(raw['baseLayerOverrides']);
  if (overrides == null) return null;

  StoryCameraTarget? camera;
  if (raw['camera'] != null) {
    camera = StoryCameraTarget.tryParse(raw['camera']);
    if (camera == null) return null;
  }

  final content = raw['content'];
  if (content is! String) return null;

  return TimeMapStep(
    id: id as String,
    at: at as String,
    end: end,
    label: rawLabel as String?,
    layers: layers,
    baseLayerOverrides: overrides,
    camera: camera,
    content: content,
  );
}

/// Strictly parses and validates a `TimeMapContentV1` JSON payload, enforcing
/// the `modelVersion == 'earthly/2'` and `version == 1` gates. Never throws.
TimeMapContent? parseTimeMapContent(Object? raw) {
  try {
    final decoded = raw is String ? jsonDecode(raw) : raw;
    if (decoded is! Map) return null;
    if (decoded['modelVersion'] != timeMapModelVersion) return null;
    if (decoded['version'] != timeMapContentVersion) return null;

    final title = decoded['title'];
    if (title is! String) return null;

    final summary = decoded['summary'];
    if (summary != null && summary is! String) return null;

    final image = decoded['image'];
    if (image != null && image is! String) return null;

    final rawLanding = decoded['defaultLanding'];
    TimeMapLanding landing = TimeMapLanding.latest;
    if (rawLanding != null) {
      if (rawLanding == 'latest') {
        landing = TimeMapLanding.latest;
      } else if (rawLanding == 'first') {
        landing = TimeMapLanding.first;
      } else {
        return null;
      }
    }

    StoryCameraTarget? initialView;
    if (decoded['initialView'] != null) {
      initialView = StoryCameraTarget.tryParse(decoded['initialView']);
      if (initialView == null) return null;
    }

    List<StoryPresentationLayer> baseLayers = const <StoryPresentationLayer>[];
    if (decoded['baseLayers'] != null) {
      final parsedBase = _parseTimeMapLayersArray(decoded['baseLayers']);
      if (parsedBase == null) return null;
      baseLayers = parsedBase;
    }

    final rawSteps = decoded['steps'];
    if (rawSteps is! List) return null;
    final steps = <TimeMapStep>[];
    final seenStepIds = <String>{};
    for (final item in rawSteps) {
      final step = _parseTimeMapStep(item);
      if (step == null) return null;
      if (!seenStepIds.add(step.id)) return null;
      steps.add(step);
    }

    return TimeMapContent(
      title: title,
      summary: summary as String?,
      image: image as String?,
      defaultLanding: landing,
      initialView: initialView,
      baseLayers: baseLayers,
      steps: List<TimeMapStep>.unmodifiable(steps),
    );
  } catch (_) {
    return null;
  }
}

String? _firstTagValue(List<List<String>> tags, String name) {
  for (final tag in tags) {
    if (tag.length >= 2 && tag[0] == name && tag[1].isNotEmpty) {
      return tag[1];
    }
  }
  return null;
}

String? _extractImetaUrl(List<List<String>> tags) {
  for (final tag in tags) {
    if (tag.length < 2 || tag[0] != 'imeta') continue;
    for (final part in tag.skip(1)) {
      final trimmed = part.trim();
      if (trimmed.startsWith('url ')) {
        final url = trimmed.substring(4).trim();
        if (url.startsWith('http://') || url.startsWith('https://')) {
          return url;
        }
      }
    }
  }
  return null;
}

/// Validates and parses a raw Nostr event JSON map into a [TimeMapSummary].
/// Enforces `kind == 37528`, non-empty `d` tag, and `modelVersion == 'earthly/2'`.
TimeMapSummary? parseTimeMapEvent(Map<String, dynamic> eventJson) {
  try {
    final kind = eventJson['kind'];
    if (kind != timeMapKind) return null;
    final id = eventJson['id'] as String? ?? '';
    final pubkey = eventJson['pubkey'] as String? ?? '';
    final rawContent = eventJson['content'] as String? ?? '';
    final createdAtNum = eventJson['created_at'];
    if (pubkey.isEmpty) return null;

    final tags = parseRawNostrTags(eventJson['tags']);
    final dTag = _firstTagValue(tags, 'd');
    if (dTag == null || dTag.isEmpty) return null;

    final content = parseTimeMapContent(rawContent);
    if (content == null) return null;

    double? west;
    double? south;
    double? east;
    double? north;
    final bboxRaw = _firstTagValue(tags, 'bbox');
    if (bboxRaw != null) {
      final parts = bboxRaw.split(',').map((p) => double.tryParse(p.trim())).toList();
      if (parts.length == 4 && parts.every((v) => v != null && v.isFinite)) {
        west = parts[0];
        south = parts[1];
        east = parts[2];
        north = parts[3];
      }
    }

    final aRefs = <String>[];
    final cRefs = <String>[];
    for (final tag in tags) {
      if (tag.length >= 2 && tag[0] == 'a' && tag[1].isNotEmpty) {
        if (!aRefs.contains(tag[1])) aRefs.add(tag[1]);
      } else if (tag.length >= 2 && tag[0] == 'c' && tag[1].isNotEmpty) {
        if (!cRefs.contains(tag[1])) cRefs.add(tag[1]);
      }
    }

    final createdAt = createdAtNum is int
        ? BigInt.from(createdAtNum)
        : (createdAtNum is num ? BigInt.from(createdAtNum.toInt()) : BigInt.zero);

    return TimeMapSummary(
      address: '$timeMapKind:$pubkey:$dTag',
      eventId: id,
      pubkey: pubkey,
      dTag: dTag,
      slug: _firstTagValue(tags, 'slug')?.trim(),
      content: content,
      taxonomy: extractTaxonomy(tags),
      rawTags: tags,
      rawContent: rawContent,
      referencedAddresses: List<String>.unmodifiable(aRefs),
      contextRefs: List<String>.unmodifiable(cRefs),
      primaryImageUrl: _extractImetaUrl(tags) ?? content.image,
      west: west,
      south: south,
      east: east,
      north: north,
      createdAt: createdAt,
    );
  } catch (_) {
    return null;
  }
}

// ============================================================================
// Step Layer Composition (`src/lib/map-presentation/timeMap.ts` parity)
// ============================================================================

@immutable
class ComposedTimeMapStep {
  const ComposedTimeMapStep({
    required this.layers,
    this.step,
    this.camera,
  });

  final TimeMapStep? step;
  final StoryCameraTarget? camera;
  final List<StoryPresentationLayer> layers;
}

StoryPresentationLayer _applyLayerOverride(
  StoryPresentationLayer layer,
  StoryLayerPatch? override, {
  String? idOverride,
}) {
  final mergedStyle = override?.style != null
      ? (layer.style != null ? layer.style!.merge(override!.style) : override!.style)
      : layer.style;
  return StoryPresentationLayer(
    id: idOverride ?? layer.id,
    sourceAddress: layer.sourceAddress,
    visible: override?.visible ?? layer.visible,
    featureIds: layer.featureIds,
    opacityMultiplier: override?.opacityMultiplier ?? layer.opacityMultiplier,
    style: mergedStyle,
  );
}

String _uniqueComposedLayerId(
  String preferredId,
  String? stepId,
  Set<String> usedIds,
) {
  if (usedIds.add(preferredId)) return preferredId;
  if (stepId != null && stepId.isNotEmpty) {
    final scoped = '$stepId:$preferredId';
    if (usedIds.add(scoped)) return scoped;
  }
  var suffix = 2;
  var candidate = '$preferredId-$suffix';
  while (!usedIds.add(candidate)) {
    suffix += 1;
    candidate = '$preferredId-$suffix';
  }
  return candidate;
}

/// Purely compose the bottom-to-top layer stack for a Time Map step:
/// `baseLayers` (with `step.baseLayerOverrides` applied) + `step.layers`.
List<StoryPresentationLayer> resolveTimeMapStepLayers(
  TimeMapContent content, {
  TimeMapStep? step,
  String? at,
  String? stepId,
}) {
  final activeStep = step ??
      resolveTimeMapStep(
        content.steps,
        at: at,
        step: stepId,
        defaultLanding: content.defaultLanding,
      );
  final usedIds = <String>{};
  final composed = <StoryPresentationLayer>[];

  for (final baseLayer in content.baseLayers) {
    final override = activeStep?.baseLayerOverrides[baseLayer.id];
    final id = _uniqueComposedLayerId(baseLayer.id, null, usedIds);
    composed.add(_applyLayerOverride(baseLayer, override, idOverride: id));
  }

  if (activeStep != null) {
    for (final stepLayer in activeStep.layers) {
      final id = _uniqueComposedLayerId(stepLayer.id, activeStep.id, usedIds);
      composed.add(_applyLayerOverride(stepLayer, null, idOverride: id));
    }
  }

  return List<StoryPresentationLayer>.unmodifiable(composed);
}

/// Purely compose a step presentation (`layers` + effective `camera`).
ComposedTimeMapStep composeTimeMapStepPresentation(
  TimeMapContent content, {
  TimeMapStep? step,
  String? at,
  String? stepId,
}) {
  final activeStep = step ??
      resolveTimeMapStep(
        content.steps,
        at: at,
        step: stepId,
        defaultLanding: content.defaultLanding,
      );
  return ComposedTimeMapStep(
    step: activeStep,
    camera: activeStep?.camera ?? content.initialView,
    layers: resolveTimeMapStepLayers(content, step: activeStep),
  );
}

// ============================================================================
// Step-Anchored `37517` Comment Helpers
// ============================================================================

/// Extract optional `["step", "<step-id>"]` anchor tag from a `37517` comment.
String? extractCommentStepId(List<List<String>> tags) {
  final raw = _firstTagValue(tags, 'step')?.trim();
  return (raw != null && raw.isNotEmpty) ? raw : null;
}

/// Injects or replaces `["step", "<step-id>"]` on an unsigned `kind 37517` event
/// JSON before signing so local nsec, NIP-46 Bunker, and NIP-55 signers all
/// sign the step anchor cleanly.
String attachStepAnchorToUnsignedCommentJson(
  String unsignedEventJson,
  String? stepId,
) {
  final decoded = jsonDecode(unsignedEventJson);
  if (decoded is! Map<String, dynamic>) return unsignedEventJson;
  final rawTags = parseRawNostrTags(decoded['tags']);
  final filtered = rawTags
      .where((t) => t.isEmpty || t[0] != 'step')
      .toList(growable: true);
  final trimmed = stepId?.trim();
  if (trimmed != null && trimmed.isNotEmpty) {
    filtered.add(<String>['step', trimmed]);
  }
  return jsonEncode(<String, dynamic>{
    ...decoded,
    'tags': filtered,
  });
}

/// Kind-37517 comment with optional Time Map `step` anchor tag.
@immutable
class TimeMapComment {
  const TimeMapComment({
    required this.comment,
    this.stepId,
  });

  final GeoCommentDto comment;
  final String? stepId;

  String get eventId => comment.eventId;
  String get pubkey => comment.pubkey;
  String get text => comment.text;
  String? get geojson => comment.geojson;
  BigInt get createdAt => comment.createdAt;

  /// Wraps a Rust FFI [GeoCommentDto] (`NostrLMDB`-cached) with its optional `stepId`.
  factory TimeMapComment.fromDto(GeoCommentDto dto) => TimeMapComment(
        comment: dto,
        stepId: (dto.stepId != null && dto.stepId!.trim().isNotEmpty)
            ? dto.stepId!.trim()
            : null,
      );

  /// Parses a raw kind-37517 Nostr event JSON map into a [TimeMapComment].
  static TimeMapComment? fromWireEvent(Map<String, dynamic> eventJson) {
    try {
      if (eventJson['kind'] != 37517) return null;
      final id = eventJson['id'] as String? ?? '';
      final pubkey = eventJson['pubkey'] as String? ?? '';
      final rawContent = eventJson['content'] as String? ?? '';
      if (id.isEmpty || pubkey.isEmpty) return null;

      final tags = parseRawNostrTags(eventJson['tags']);
      final dTag = _firstTagValue(tags, 'd') ?? id;
      final rootAddress = _firstTagValue(tags, 'A') ?? _firstTagValue(tags, 'a');
      final parentAddress = _firstTagValue(tags, 'a');
      final parentEventId = _firstTagValue(tags, 'e');
      final stepId = extractCommentStepId(tags);

      String text = rawContent;
      String? geojson;
      try {
        final parsed = jsonDecode(rawContent);
        if (parsed is Map) {
          if (parsed['text'] is String) {
            text = parsed['text'] as String;
          }
          final rawGeo = parsed['geojson'];
          if (rawGeo is Map) {
            geojson = jsonEncode(rawGeo);
          } else if (rawGeo is String && rawGeo.trim().isNotEmpty) {
            geojson = rawGeo;
          }
        }
      } catch (_) {}

      final createdAtNum = eventJson['created_at'];
      final createdAt = createdAtNum is int
          ? BigInt.from(createdAtNum)
          : (createdAtNum is num
              ? BigInt.from(createdAtNum.toInt())
              : BigInt.zero);

      return TimeMapComment(
        comment: GeoCommentDto(
          address: '37517:$pubkey:$dTag',
          eventId: id,
          pubkey: pubkey,
          dTag: dTag,
          text: text,
          geojson: geojson,
          rootAddress: rootAddress,
          parentAddress: parentAddress,
          parentEventId: parentEventId,
          createdAt: createdAt,
        ),
        stepId: stepId,
      );
    } catch (_) {
      return null;
    }
  }
}

/// True when a comment belongs to [activeStepId] OR is an unanchored
/// series-level comment (matching Web `commentMatchesTimeMapStep`).
bool commentMatchesTimeMapStep(String? commentStepId, String? activeStepId) {
  if (activeStepId == null || activeStepId.isEmpty) return true;
  if (commentStepId == null || commentStepId.isEmpty) return true;
  return commentStepId == activeStepId;
}

/// Filter Time Map comments for `This step` vs `All` view.
List<TimeMapComment> filterCommentsForStep(
  List<TimeMapComment> comments, {
  required String? activeStepId,
  required bool onlyActiveStep,
}) {
  if (!onlyActiveStep || activeStepId == null || activeStepId.isEmpty) {
    return List<TimeMapComment>.unmodifiable(comments);
  }
  return comments
      .where((c) => commentMatchesTimeMapStep(c.stepId, activeStepId))
      .toList(growable: false);
}

// ============================================================================
// Companion Video Extraction (`src/lib/markdown/videoEmbeds.ts` parity)
// ============================================================================

enum CompanionVideoKind { youtube, directVideo, videoCard }

@immutable
class CompanionVideoLink {
  const CompanionVideoLink({
    required this.kind,
    required this.providerLabel,
    required this.url,
    this.title,
    this.thumbnailUrl,
    this.isPortrait = false,
  });

  final CompanionVideoKind kind;
  final String providerLabel;
  final String url;
  final String? title;
  final String? thumbnailUrl;
  final bool isPortrait;
}

final RegExp _youtubeIdRe = RegExp(r'^[a-zA-Z0-9_-]{11}$');
final RegExp _sha256HexRe = RegExp(r'^[0-9a-f]{64}$', caseSensitive: false);
final RegExp _directVideoExtRe =
    RegExp(r'\.(mp4|webm|mov|m4v)$', caseSensitive: false);

const Set<String> _youtubeMainHosts = <String>{
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
};
const Set<String> _youtubeShortHosts = <String>{'youtu.be', 'www.youtu.be'};
const Set<String> _nostrVideoHosts = <String>{
  'video.nostr.build',
  'v.nostr.build',
};
const Set<String> _xHosts = <String>{
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'mobile.twitter.com',
};
const Set<String> _tiktokMainHosts = <String>{
  'tiktok.com',
  'www.tiktok.com',
  'm.tiktok.com',
};
const Set<String> _tiktokShortHosts = <String>{
  'vm.tiktok.com',
  'vt.tiktok.com',
};

bool _isBlossomVideoHost(Uri uri) {
  final host = uri.host.toLowerCase();
  if (host == 'blossom' ||
      host.startsWith('blossom.') ||
      host.contains('.blossom.')) {
    return true;
  }
  if (uri.pathSegments.isEmpty) return false;
  final last = uri.pathSegments.last;
  final stem = last.contains('.') ? last.substring(0, last.lastIndexOf('.')) : last;
  return _sha256HexRe.hasMatch(stem);
}

/// Classifies a safe `http(s)` companion video URL (YouTube / Shorts, direct
/// `.mp4`/`.webm`/Blossom video, Nostr video hosts, X, TikTok). Rejects unsafe
/// schemes (`javascript:`, `data:`, `file:`, etc.).
CompanionVideoLink? parseCompanionVideoUrl(
  String rawUrl, {
  String? title,
  bool assumeBlossomVideo = false,
}) {
  final trimmed = rawUrl.trim();
  if (trimmed.isEmpty || RegExp(r'[\s\x00-\x20\x7f]').hasMatch(trimmed)) {
    return null;
  }
  final uri = Uri.tryParse(trimmed);
  if (uri == null) return null;
  if (uri.scheme != 'http' && uri.scheme != 'https') return null;
  if (uri.host.isEmpty || uri.userInfo.isNotEmpty) return null;

  final host = uri.host.toLowerCase();
  final segments = uri.pathSegments.where((s) => s.isNotEmpty).toList();
  final cleanTitle = title?.trim().isNotEmpty == true ? title!.trim() : null;

  // 1. YouTube / Shorts
  String? ytId;
  var isShorts = false;
  if (_youtubeShortHosts.contains(host)) {
    if (segments.length == 1 && _youtubeIdRe.hasMatch(segments.first)) {
      ytId = segments.first;
    }
  } else if (_youtubeMainHosts.contains(host)) {
    if (segments.length == 1 && segments.first == 'watch') {
      final v = uri.queryParameters['v'];
      if (v != null && _youtubeIdRe.hasMatch(v)) ytId = v;
    } else if (segments.length >= 2 && _youtubeIdRe.hasMatch(segments[1])) {
      final route = segments[0].toLowerCase();
      if (route == 'shorts') {
        ytId = segments[1];
        isShorts = true;
      } else if (route == 'embed' || route == 'live') {
        ytId = segments[1];
      }
    }
  }
  if (ytId != null) {
    return CompanionVideoLink(
      kind: CompanionVideoKind.youtube,
      providerLabel: isShorts ? 'YouTube Shorts' : 'YouTube',
      url: uri.toString(),
      title: cleanTitle,
      thumbnailUrl: 'https://i.ytimg.com/vi/$ytId/hqdefault.jpg',
      isPortrait: isShorts,
    );
  }

  // 2. Direct video files / Blossom / Nostr video hosts
  final lowerPath = uri.path.toLowerCase();
  final isBlossom = _isBlossomVideoHost(uri);
  final isPortrait = lowerPath.contains('/shorts/') ||
      uri.queryParameters['aspect']?.toLowerCase() == 'portrait' ||
      uri.fragment.toLowerCase().contains('portrait');

  if (_directVideoExtRe.hasMatch(lowerPath)) {
    return CompanionVideoLink(
      kind: CompanionVideoKind.directVideo,
      providerLabel: isBlossom
          ? 'Blossom Video'
          : (_nostrVideoHosts.contains(host) ? 'Nostr Video' : 'Video'),
      url: uri.toString(),
      title: cleanTitle,
      isPortrait: isPortrait,
    );
  }

  if (_nostrVideoHosts.contains(host) && segments.isNotEmpty) {
    return CompanionVideoLink(
      kind: CompanionVideoKind.directVideo,
      providerLabel: 'Nostr Video',
      url: uri.toString(),
      title: cleanTitle,
      isPortrait: isPortrait,
    );
  }

  if (isBlossom && segments.isNotEmpty) {
    final mimeParam = (uri.queryParameters['mime'] ??
            uri.queryParameters['type'] ??
            uri.queryParameters['m'] ??
            '')
        .toLowerCase();
    final hasVideoHint = mimeParam.startsWith('video/') ||
        uri.fragment.toLowerCase().contains('video') ||
        (segments.length >= 2 &&
            (segments.first.toLowerCase() == 'video' ||
                segments.first.toLowerCase() == 'videos')) ||
        assumeBlossomVideo;
    if (hasVideoHint) {
      return CompanionVideoLink(
        kind: CompanionVideoKind.directVideo,
        providerLabel: 'Blossom Video',
        url: uri.toString(),
        title: cleanTitle,
        isPortrait: isPortrait,
      );
    }
  }

  // 3. Flare / Nostr video pages
  if ((host == 'flare.pub' || host == 'www.flare.pub') &&
      segments.length >= 2 &&
      (segments.first == 'v' || segments.first == 'video')) {
    return CompanionVideoLink(
      kind: CompanionVideoKind.videoCard,
      providerLabel: 'Nostr Video · Flare',
      url: uri.toString(),
      title: cleanTitle,
    );
  }

  // 4. X / Twitter status video links
  if (_xHosts.contains(host) &&
      segments.length >= 3 &&
      segments[1].toLowerCase() == 'status' &&
      RegExp(r'^\d+$').hasMatch(segments[2])) {
    return CompanionVideoLink(
      kind: CompanionVideoKind.videoCard,
      providerLabel: 'X',
      url: uri.toString(),
      title: cleanTitle ?? '@${segments[0]}',
    );
  }

  // 5. TikTok
  if (_tiktokShortHosts.contains(host) && segments.length == 1) {
    return CompanionVideoLink(
      kind: CompanionVideoKind.videoCard,
      providerLabel: 'TikTok',
      url: uri.toString(),
      title: cleanTitle,
      isPortrait: true,
    );
  }
  if (_tiktokMainHosts.contains(host) &&
      segments.length >= 3 &&
      segments[0].startsWith('@') &&
      segments[1].toLowerCase() == 'video') {
    return CompanionVideoLink(
      kind: CompanionVideoKind.videoCard,
      providerLabel: 'TikTok',
      url: uri.toString(),
      title: cleanTitle ?? segments[0],
      isPortrait: true,
    );
  }

  return null;
}

final RegExp _labeledVideoLineRe = RegExp(
  r'^(?:video|media)\s*:\s*(https?://[^\s<>"{}|\\^`\[\]]+)\s*$',
  caseSensitive: false,
);
final RegExp _markdownLinkRe = RegExp(
  r'\[([^\]]+)\]\((https?://[^\s)]+)\)',
  caseSensitive: false,
);
final RegExp _bareHttpUrlRe = RegExp(
  r'https?://[^\s<>"{}|\\^`\[\])]+',
  caseSensitive: false,
);

/// Extracts deduplicated companion video link cards from a step's Markdown body.
List<CompanionVideoLink> extractCompanionVideosFromMarkdown(String markdown) {
  final out = <CompanionVideoLink>[];
  final seenUrls = <String>{};

  void tryAdd(String rawUrl, {String? title, bool assumeBlossom = false}) {
    final cleanUrl = rawUrl.replaceFirst(RegExp(r'[.,;:!?)]+$'), '');
    final parsed = parseCompanionVideoUrl(
      cleanUrl,
      title: title,
      assumeBlossomVideo: assumeBlossom,
    );
    if (parsed != null && seenUrls.add(parsed.url)) {
      out.add(parsed);
    }
  }

  for (final rawLine in markdown.replaceAll('\r\n', '\n').split('\n')) {
    final line = rawLine.trim();
    if (line.isEmpty) continue;

    final labeled = _labeledVideoLineRe.firstMatch(line);
    if (labeled != null) {
      tryAdd(labeled.group(1)!, assumeBlossom: true);
      continue;
    }

    for (final m in _markdownLinkRe.allMatches(line)) {
      final label = m.group(1);
      final url = m.group(2)!;
      final hintVideo =
          label != null && label.toLowerCase().contains('video');
      tryAdd(url, title: label, assumeBlossom: hintVideo);
    }

    for (final m in _bareHttpUrlRe.allMatches(line)) {
      tryAdd(m.group(0)!);
    }
  }

  return List<CompanionVideoLink>.unmodifiable(out);
}

// ============================================================================
// Lightweight Pure-Dart Relay Queries (Kind 37528, Taxonomy Tags, Step Comments)
// ============================================================================

/// Fetches raw Nostr events matching [filters] across [relayUrls] via WebSocket
/// until `EOSE` or [timeout]. Deduplicates by event `id` and never throws.
Future<List<Map<String, dynamic>>> queryRelaysRawEvents({
  required List<String> relayUrls,
  required List<Map<String, dynamic>> filters,
  Duration timeout = const Duration(seconds: 4),
}) async {
  final urls = relayUrls
      .map((u) => u.trim())
      .where((u) => u.startsWith('wss://') || u.startsWith('ws://'))
      .toSet()
      .toList(growable: false);
  if (urls.isEmpty || filters.isEmpty) return const <Map<String, dynamic>>[];

  final byId = <String, Map<String, dynamic>>{};

  Future<void> queryOne(String url) async {
    WebSocket? ws;
    try {
      ws = await WebSocket.connect(url).timeout(timeout);
      final subId = 'earthly-${DateTime.now().microsecondsSinceEpoch}';
      ws.add(jsonEncode(<Object>['REQ', subId, ...filters]));

      final completer = Completer<void>();
      late final StreamSubscription<dynamic> sub;
      final timer = Timer(timeout, () {
        if (!completer.isCompleted) completer.complete();
      });

      sub = ws.listen(
        (dynamic message) {
          if (message is! String) return;
          try {
            final decoded = jsonDecode(message);
            if (decoded is! List || decoded.isEmpty) return;
            final frameType = decoded[0];
            if (frameType == 'EVENT' &&
                decoded.length >= 3 &&
                decoded[2] is Map<String, dynamic>) {
              final ev = decoded[2] as Map<String, dynamic>;
              final id = ev['id'] as String?;
              if (id != null && id.isNotEmpty) {
                byId[id] = ev;
              }
            } else if (frameType == 'EOSE' || frameType == 'CLOSED') {
              if (!completer.isCompleted) completer.complete();
            }
          } catch (_) {}
        },
        onError: (_) {
          if (!completer.isCompleted) completer.complete();
        },
        onDone: () {
          if (!completer.isCompleted) completer.complete();
        },
      );

      await completer.future;
      timer.cancel();
      await sub.cancel();
      try {
        ws.add(jsonEncode(<Object>['CLOSE', subId]));
      } catch (_) {}
    } catch (_) {
      // Offline / unreachable relay fails silently.
    } finally {
      try {
        await ws?.close();
      } catch (_) {}
    }
  }

  await Future.wait(urls.map(queryOne));
  return byId.values.toList(growable: false);
}

/// Fetches latest deduplicated `kind 37528` Time Maps via the `NostrLMDB`-backed
/// Rust catalog (falling back to lightweight WebSocket query only in standalone tests).
Future<List<TimeMapSummary>> fetchTimeMapsFromRelays({
  required List<String> relayUrls,
  int limit = 100,
}) async {
  try {
    await RustBridge.ensureInitialized();
    final snap = await fetchEarthlyCatalog(
      relayUrls: relayUrls,
      limitPerKind: limit,
    );
    return (snap.timeMaps ?? const <TimeMapSummaryDto>[])
        .map(TimeMapSummary.fromDto)
        .whereType<TimeMapSummary>()
        .toList(growable: false);
  } catch (_) {
    final rawEvents = await queryRelaysRawEvents(
      relayUrls: relayUrls,
      filters: <Map<String, dynamic>>[
        <String, dynamic>{
          'kinds': <int>[timeMapKind],
          'limit': limit,
        },
      ],
    );
    final latestByAddress = <String, TimeMapSummary>{};
    for (final ev in rawEvents) {
      final parsed = parseTimeMapEvent(ev);
      if (parsed == null) continue;
      final prev = latestByAddress[parsed.address];
      if (prev == null ||
          parsed.createdAt > prev.createdAt ||
          (parsed.createdAt == prev.createdAt &&
              parsed.eventId.compareTo(prev.eventId) > 0)) {
        latestByAddress[parsed.address] = parsed;
      }
    }
    final out = latestByAddress.values.toList()
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    return out;
  }
}

/// Fetches a single `kind 37528` Time Map by its canonical `37528:<pk>:<d>`
/// address via `NostrLMDB` cache-first + author outbox Rust FFI.
Future<TimeMapSummary?> fetchTimeMapByAddressFromRelays({
  required List<String> relayUrls,
  required String address,
}) async {
  final parts = address.split(':');
  if (parts.length < 3 || parts[0] != '$timeMapKind') return null;
  try {
    await RustBridge.ensureInitialized();
    final fetched = await fetchEntityByAddress(
      relayUrls: relayUrls,
      address: address,
    );
    if (fetched?.timeMap != null) {
      return TimeMapSummary.fromDto(fetched!.timeMap!);
    }
    return null;
  } catch (_) {
    final pubkey = parts[1];
    final dTag = parts.sublist(2).join(':');
    final rawEvents = await queryRelaysRawEvents(
      relayUrls: relayUrls,
      filters: <Map<String, dynamic>>[
        <String, dynamic>{
          'kinds': <int>[timeMapKind],
          'authors': <String>[pubkey],
          '#d': <String>[dTag],
          'limit': 5,
        },
      ],
    );
    TimeMapSummary? latest;
    for (final ev in rawEvents) {
      final parsed = parseTimeMapEvent(ev);
      if (parsed == null || parsed.address != address) continue;
      if (latest == null ||
          parsed.createdAt > latest.createdAt ||
          (parsed.createdAt == latest.createdAt &&
              parsed.eventId.compareTo(latest.eventId) > 0)) {
        latest = parsed;
      }
    }
    return latest;
  }
}

/// Extracts NIP-32 `L`/`l` + `#t` taxonomy metadata directly from `NostrLMDB`
/// without opening duplicate raw Dart WebSockets.
Future<Map<String, EntityTaxonomy>> fetchCatalogTaxonomiesFromRelays({
  required List<String> relayUrls,
  int limitPerKind = 250,
}) async {
  try {
    await RustBridge.ensureInitialized();
    final snap = await loadCachedEarthlyCatalog(limitPerKind: limitPerKind);
    final byAddress = <String, EntityTaxonomy>{};
    for (final m in snap.maps) {
      final tax = taxonomyForMapDto(m);
      if (!tax.isEmpty) byAddress[m.address] = tax;
    }
    for (final s in snap.stories) {
      final tax = taxonomyForStoryDto(s);
      if (!tax.isEmpty) byAddress[s.address] = tax;
    }
    for (final a in snap.atlases) {
      final tax = taxonomyForAtlasDto(a);
      if (!tax.isEmpty) byAddress[a.address] = tax;
    }
    for (final sg in snap.sightings) {
      final tax = taxonomyForSightingDto(sg);
      if (!tax.isEmpty) byAddress[sg.address] = tax;
    }
    for (final tmDto in snap.timeMaps ?? const <TimeMapSummaryDto>[]) {
      final tm = TimeMapSummary.fromDto(tmDto);
      if (tm != null && !tm.taxonomy.isEmpty) {
        byAddress[tm.address] = tm.taxonomy;
      }
    }
    return byAddress;
  } catch (_) {
    return const <String, EntityTaxonomy>{};
  }
}

/// Fetches `kind 37517` comments anchored to a Time Map (`37528:<pk>:<d>`) via
/// `NostrLMDB` + quorum Rust FFI, preserving each comment's optional `stepId`.
Future<List<TimeMapComment>> fetchTimeMapCommentsFromRelays({
  required List<String> relayUrls,
  required String timeMapAddress,
  int limit = 200,
}) async {
  try {
    await RustBridge.ensureInitialized();
    final discussion = await fetchEntityDiscussion(
      relayUrls: relayUrls,
      rootAddress: timeMapAddress,
    );
    final out = discussion.comments
        .map(TimeMapComment.fromDto)
        .toList(growable: true)
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    if (out.length > limit) {
      out.removeRange(limit, out.length);
    }
    return out;
  } catch (_) {
    final rawEvents = await queryRelaysRawEvents(
      relayUrls: relayUrls,
      filters: <Map<String, dynamic>>[
        <String, dynamic>{
          'kinds': <int>[37517],
          '#A': <String>[timeMapAddress],
          'limit': limit,
        },
        <String, dynamic>{
          'kinds': <int>[37517],
          '#a': <String>[timeMapAddress],
          'limit': limit,
        },
      ],
    );
    final out = <TimeMapComment>[];
    final seen = <String>{};
    for (final ev in rawEvents) {
      final parsed = TimeMapComment.fromWireEvent(ev);
      if (parsed == null) continue;
      if (!seen.add(parsed.eventId)) continue;
      out.add(parsed);
    }
    out.sort((a, b) => b.createdAt.compareTo(a.createdAt));
    return out;
  }
}
