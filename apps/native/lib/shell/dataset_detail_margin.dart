import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../nostr/earthly_share.dart';
import '../nostr/shelf_renderer.dart';
import '../nostr/taxonomy.dart';
import '../runtime/rust_bridge.dart';
import '../src/rust/api/nostr_client.dart';
import '../src/rust/api/publish.dart';
import '../theme/earthly_theme.dart';
import 'earthly_rich_text.dart';
import 'earthly_toast.dart';
import 'entity_list_row.dart';
import 'map_drawer.dart';
import 'raw_event_inspector_dialog.dart';
import 'social_actions_bar.dart';

enum _FeatureKindFilter { all, point, line, polygon }

/// Web-parity Dataset Detail Margin replicating `DatasetMetadataSection` +
/// `DatasetFeaturesList`: inspect metadata, browse/filter/jump to every
/// feature inside a published Map (`kind 37515`), edit owned Maps in-place
/// (preserving `d` tag), fork others, open discussion, or delete via NIP-09 (`kind 5`).
class DatasetDetailMargin extends StatefulWidget {
  const DatasetDetailMargin({
    required this.map,
    required this.relayUrls,
    required this.onShelf,
    required this.isOwned,
    required this.authorProfile,
    required this.onToggleOnShelf,
    required this.onZoomToMap,
    required this.onJumpToFeature,
    required this.onEditOrForkMap,
    this.onProposeEdit,
    required this.onOpenDiscussion,
    required this.onDeleteMap,
    required this.onClose,
    this.onBack,
    this.onOpenPerson,
    this.currentUserPubkey,
    this.initialSocialCounts,
    this.onToggleReaction,
    this.onZap,
    this.resolvingBlobs = false,
    this.taxonomy,
    super.key,
  });

  final MapSummaryDto map;
  final List<String> relayUrls;
  final bool onShelf;
  final bool isOwned;
  final ProfileMetadataDto? authorProfile;
  final VoidCallback onToggleOnShelf;
  final VoidCallback onZoomToMap;
  final void Function(ShelfShape shape) onJumpToFeature;
  final VoidCallback onEditOrForkMap;
  final VoidCallback? onProposeEdit;
  final VoidCallback onOpenDiscussion;
  final Future<PublishOutcomeDto> Function(MapSummaryDto map) onDeleteMap;
  final ValueChanged<String>? onOpenPerson;
  final String? currentUserPubkey;
  final EntitySocialCountsDto? initialSocialCounts;
  final Future<EntitySocialCountsDto?> Function(EntitySocialCountsDto? current)?
      onToggleReaction;
  final VoidCallback? onZap;
  final bool resolvingBlobs;
  final EntityTaxonomy? taxonomy;
  final VoidCallback? onBack;
  final VoidCallback onClose;

  @override
  State<DatasetDetailMargin> createState() => _DatasetDetailMarginState();
}

class _DatasetDetailMarginState extends State<DatasetDetailMargin> {
  final _searchController = TextEditingController();
  late List<ShelfShape> _shapes;
  _FeatureKindFilter _filter = _FeatureKindFilter.all;
  String _query = '';
  bool _deleting = false;

  @override
  void initState() {
    super.initState();
    _shapes = parseGeoJsonShapes(
      widget.map.geojson,
      datasetTitle: widget.map.title,
      datasetAddress: widget.map.address,
    );
  }

  @override
  void didUpdateWidget(covariant DatasetDetailMargin oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.map.eventId != widget.map.eventId ||
        oldWidget.map.address != widget.map.address ||
        oldWidget.map.geojson != widget.map.geojson) {
      _shapes = parseGeoJsonShapes(
        widget.map.geojson,
        datasetTitle: widget.map.title,
        datasetAddress: widget.map.address,
      );
    }
  }

  @override
  void dispose() {
    _searchController.dispose();
    super.dispose();
  }

  String get _authorLabel {
    final name = widget.authorProfile?.displayName ?? widget.authorProfile?.name;
    if (name != null && name.isNotEmpty) return name;
    final pk = widget.map.pubkey;
    return pk.length > 10 ? '${pk.substring(0, 8)}…' : pk;
  }

  Future<void> _copyLink() async {
    try {
      await RustBridge.ensureInitialized();
      final uri = await encodeNaddrCoordinate(
        kind: 37515,
        pubkeyHex: widget.map.pubkey,
        dTag: widget.map.dTag,
        relays: widget.relayUrls,
      );
      await Clipboard.setData(ClipboardData(text: uri));
      if (!mounted) return;
      EarthlyToast.success(context, 'Copied nostr:naddr1… link');
    } catch (_) {}
  }

  Future<void> _confirmAndDelete() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Delete Map?'),
        content: Text(
          'Publish a NIP-09 deletion request (kind 5) for "${widget.map.title}"?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: FilledButton.styleFrom(
              backgroundColor: EarthlyColors.destructive,
              foregroundColor: Colors.white,
            ),
            onPressed: () => Navigator.of(ctx).pop(true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    setState(() => _deleting = true);
    try {
      await widget.onDeleteMap(widget.map);
      if (mounted) widget.onClose();
    } catch (err) {
      if (!mounted) return;
      EarthlyToast.error(context, 'Delete failed: $err');
    } finally {
      if (mounted) setState(() => _deleting = false);
    }
  }

  Color _parseColor(String? hex, Color fallback) {
    if (hex == null || !hex.startsWith('#') || hex.length != 7) return fallback;
    final v = int.tryParse(hex.substring(1), radix: 16);
    return v != null ? Color(0xFF000000 | v) : fallback;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDesktop = MediaQuery.sizeOf(context).width >= 880;
    final map = widget.map;

    final pointCount =
        _shapes.where((s) => s.kind == ShelfShapeKind.point).length;
    final lineCount =
        _shapes.where((s) => s.kind == ShelfShapeKind.line).length;
    final polyCount =
        _shapes.where((s) => s.kind == ShelfShapeKind.polygon).length;

    final q = _query.trim().toLowerCase();
    final filtered = _shapes.where((s) {
      if (_filter == _FeatureKindFilter.point &&
          s.kind != ShelfShapeKind.point) {
        return false;
      }
      if (_filter == _FeatureKindFilter.line && s.kind != ShelfShapeKind.line) {
        return false;
      }
      if (_filter == _FeatureKindFilter.polygon &&
          s.kind != ShelfShapeKind.polygon) {
        return false;
      }
      if (q.isEmpty) return true;
      return (s.label?.toLowerCase().contains(q) ?? false) ||
          (s.featureId?.toLowerCase().contains(q) ?? false) ||
          s.properties.values.any(
            (v) => v != null && v.toString().toLowerCase().contains(q),
          );
    }).toList(growable: false);

    return EarthlyMapDrawer(
      initialFraction: 0.56,
      accentTopBorder: true,
      onClose: widget.onClose,
      header: Padding(
        padding: EdgeInsets.fromLTRB(widget.onBack != null ? 6 : 14, 0, 6, 6),
        child: Row(
          children: [
            if (widget.onBack != null) ...[
              EarthlyDrawerBackButton(onBack: widget.onBack!),
              const SizedBox(width: 2),
            ],
            const EarthlyBadge(label: 'MAP', color: EarthlyColors.infoCyan),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                map.title,
                maxLines: 1,
                softWrap: false,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.titleSmall?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
            ),
            IconButton(
              tooltip: 'Comments & Proposals',
              visualDensity: VisualDensity.compact,
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
              onPressed: widget.onOpenDiscussion,
              icon: const Icon(Icons.forum_outlined, size: 18),
            ),
            PopupMenuButton<String>(
              key: const Key('dataset-header-more-btn'),
              tooltip: 'More map actions',
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
              icon: const Icon(Icons.more_horiz, size: 18),
              onSelected: (action) {
                switch (action) {
                  case 'copy':
                    unawaited(_copyLink());
                  case 'share':
                    unawaited(
                      shareEarthlyEntity(
                        context: context,
                        kind: 37515,
                        pubkeyHex: map.pubkey,
                        dTag: map.dTag,
                        relayUrls: widget.relayUrls,
                        title: map.title,
                      ),
                    );
                  case 'raw':
                    unawaited(
                      showRawEventInspectorDialog(
                        context,
                        kind: 37515,
                        title: map.title,
                        eventId: map.eventId,
                        pubkey: map.pubkey,
                        address: map.address,
                        dTag: map.dTag,
                        payloadLabel: 'GeoJSON Content',
                        payloadContent: map.geojson,
                        extraFields: {
                          'featureCount': '${map.featureCount}',
                          'sizeBytes': '${map.sizeBytes}',
                        },
                      ),
                    );
                }
              },
              itemBuilder: (_) => const [
                PopupMenuItem(
                  value: 'copy',
                  child: Row(
                    children: [
                      Icon(Icons.link, size: 17),
                      SizedBox(width: 10),
                      Text('Copy nostr:naddr1… link'),
                    ],
                  ),
                ),
                PopupMenuItem(
                  value: 'share',
                  child: Row(
                    children: [
                      Icon(Icons.ios_share, size: 17),
                      SizedBox(width: 10),
                      Text('Share earthly.city URL'),
                    ],
                  ),
                ),
                PopupMenuItem(
                  key: Key('dataset-raw-inspect-btn'),
                  value: 'raw',
                  child: Row(
                    children: [
                      Icon(Icons.data_object, size: 17),
                      SizedBox(width: 10),
                      Text('Inspect raw JSON (37515)'),
                    ],
                  ),
                ),
              ],
            ),
            if (isDesktop)
              IconButton(
                visualDensity: VisualDensity.compact,
                padding: EdgeInsets.zero,
                constraints: const BoxConstraints(minWidth: 32, minHeight: 32),
                onPressed: widget.onClose,
                icon: const Icon(Icons.close, size: 18),
              ),
          ],
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 28),
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              EarthlyGeometryThumb(
                cacheKey: map.eventId,
                geojson: map.geojson,
                width: 82,
                height: 64,
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      map.title,
                      style: theme.textTheme.titleMedium,
                    ),
                    const SizedBox(height: 3),
                    Row(
                      children: [
                        InkWell(
                          onTap: widget.onOpenPerson == null
                              ? null
                              : () => widget.onOpenPerson!(map.pubkey),
                          child: Text(
                            _authorLabel,
                            maxLines: 1,
                            softWrap: false,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 10.5,
                              fontWeight: FontWeight.w700,
                              color: widget.onOpenPerson != null
                                  ? EarthlyColors.infoCyan
                                  : theme.colorScheme.onSurfaceVariant,
                              decoration: widget.onOpenPerson != null
                                  ? TextDecoration.underline
                                  : null,
                            ),
                          ),
                        ),
                        const SizedBox(width: 4),
                        Expanded(
                          child: Text(
                            '· ${formatRelativeUnixDate(map.createdAt.toInt())} · ${map.featureCount} features${map.sizeBytes > 0 ? ' · ${formatByteSize(map.sizeBytes)}' : ''}',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 10.5,
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ),
                      ],
                    ),
                    () {
                      final resolvedTax = taxonomyFromDtoFields(
                        labels: map.labels,
                        hashtags: map.hashtags,
                        wireTaxonomy: widget.taxonomy,
                      );
                      if (!resolvedTax.hasDisplayFacets &&
                          map.blobRefs.isEmpty) {
                        return const SizedBox.shrink();
                      }
                      return Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            if (map.blobRefs.isNotEmpty) ...[
                              EarthlyBadge(
                                label: map.blobRefs.length == 1
                                    ? 'BLOSSOM BLOB'
                                    : 'BLOSSOM (${map.blobRefs.length})',
                                color: EarthlyColors.commentGreen,
                              ),
                              if (resolvedTax.hasDisplayFacets)
                                const SizedBox(height: 5),
                            ],
                            if (resolvedTax.hasDisplayFacets)
                              EarthlyTaxonomyChips(
                                taxonomy: resolvedTax,
                                showSnapshotBadge: true,
                                compact: true,
                                maxItems: 10,
                              ),
                          ],
                        ),
                      );
                    }(),
                  ],
                ),
              ),
            ],
          ),
          if (widget.resolvingBlobs) ...[
            const SizedBox(height: 8),
            const Row(
              children: [
                SizedBox(
                  width: 13,
                  height: 13,
                  child: CircularProgressIndicator(strokeWidth: 1.8),
                ),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Resolving external Blossom GeoJSON…',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontFamily: 'monospace', fontSize: 11),
                  ),
                ),
              ],
            ),
          ],
          if (widget.onToggleReaction != null ||
              widget.onZap != null ||
              widget.initialSocialCounts != null) ...[
            const SizedBox(height: 10),
            Align(
              alignment: Alignment.centerLeft,
              child: EntityReactionBar(
                targetAddress: map.address,
                targetEventId: map.eventId,
                targetPubkey: map.pubkey,
                targetKind: 37515,
                relayUrls: widget.relayUrls,
                currentUserPubkey: widget.currentUserPubkey,
                initialCounts: widget.initialSocialCounts,
                onToggleReaction: widget.onToggleReaction,
                onZap: widget.onZap,
              ),
            ),
          ],
          if (map.description != null && map.description!.trim().isNotEmpty) ...[
            const SizedBox(height: 10),
            EarthlyRichText(text: map.description!.trim()),
          ],
          const SizedBox(height: 12),
          EarthlyActionBar(
            key: const Key('dataset-detail-action-bar'),
            items: [
              EarthlyActionBarItem(
                key: const Key('dataset-detail-shelf-btn'),
                icon:
                    widget.onShelf ? Icons.layers_clear_outlined : Icons.layers,
                label: widget.onShelf ? 'Remove' : 'Show on Map',
                emphasized: !widget.onShelf,
                active: widget.onShelf,
                onTap: widget.onToggleOnShelf,
              ),
              EarthlyActionBarItem(
                key: const Key('dataset-detail-zoom-btn'),
                icon: Icons.center_focus_strong,
                label: 'Zoom',
                onTap: widget.onZoomToMap,
              ),
              EarthlyActionBarItem(
                key: const Key('dataset-detail-edit-btn'),
                icon: widget.isOwned
                    ? Icons.edit_outlined
                    : Icons.copy_all_outlined,
                label: widget.isOwned ? 'Edit in Desk' : 'Create Copy',
                onTap: widget.onEditOrForkMap,
              ),
              if (!widget.isOwned && widget.onProposeEdit != null)
                EarthlyActionBarItem(
                  key: const Key('dataset-detail-propose-edit-btn'),
                  icon: Icons.compare_arrows,
                  label: 'Propose Edit',
                  onTap: widget.onProposeEdit,
                ),
              if (widget.isOwned)
                EarthlyActionBarItem(
                  key: const Key('dataset-detail-delete-btn'),
                  icon: Icons.delete_outline,
                  label: _deleting ? 'Deleting…' : 'Delete',
                  destructive: true,
                  loading: _deleting,
                  onTap: _deleting ? null : _confirmAndDelete,
                ),
            ],
          ),
          const Divider(height: 22),
          Text(
            'FEATURES (${filtered.length} / ${_shapes.length})',
            style: theme.textTheme.labelSmall?.copyWith(
              fontFamily: 'monospace',
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 8),
          TextField(
            controller: _searchController,
            onChanged: (v) => setState(() => _query = v),
            decoration: InputDecoration(
              prefixIcon: const Icon(Icons.search, size: 16),
              hintText: 'Filter features by name or property…',
              suffixIcon: _query.isNotEmpty
                  ? IconButton(
                      visualDensity: VisualDensity.compact,
                      onPressed: () {
                        _searchController.clear();
                        setState(() => _query = '');
                      },
                      icon: const Icon(Icons.clear, size: 15),
                    )
                  : null,
            ),
          ),
          if ((pointCount > 0 ? 1 : 0) +
                  (lineCount > 0 ? 1 : 0) +
                  (polyCount > 0 ? 1 : 0) >
              1) ...[
            const SizedBox(height: 8),
            EarthlySegmentBar<_FeatureKindFilter>.single(
              compact: true,
              value: _filter,
              options: [
                EarthlySegmentOption(
                  value: _FeatureKindFilter.all,
                  label: 'All (${_shapes.length})',
                ),
                if (pointCount > 0)
                  EarthlySegmentOption(
                    value: _FeatureKindFilter.point,
                    label: 'Points ($pointCount)',
                  ),
                if (lineCount > 0)
                  EarthlySegmentOption(
                    value: _FeatureKindFilter.line,
                    label: 'Lines ($lineCount)',
                  ),
                if (polyCount > 0)
                  EarthlySegmentOption(
                    value: _FeatureKindFilter.polygon,
                    label: 'Areas ($polyCount)',
                  ),
              ],
              onChanged: (next) => setState(() => _filter = next),
            ),
          ],
          const SizedBox(height: 8),
          if (filtered.isEmpty)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 16),
              child: Center(
                child: Text(
                  'No matching features.',
                  style: theme.textTheme.bodySmall,
                ),
              ),
            )
          else
            for (var i = 0; i < filtered.length; i++)
              _buildFeatureRow(context, filtered[i], i),
        ],
      ),
    );
  }

  Widget _buildFeatureRow(BuildContext context, ShelfShape shape, int index) {
    final theme = Theme.of(context);
    final kindIcon = switch (shape.kind) {
      ShelfShapeKind.point => Icons.place_outlined,
      ShelfShapeKind.line => Icons.timeline,
      ShelfShapeKind.polygon => Icons.pentagon_outlined,
    };
    final swatch = _parseColor(
      shape.fillColorHex ?? shape.colorHex,
      theme.colorScheme.primary,
    );
    final title = shape.label?.trim().isNotEmpty == true
        ? shape.label!.trim()
        : (shape.featureId ?? 'Feature #${index + 1}');

    return Material(
      color: Colors.transparent,
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: () => widget.onJumpToFeature(shape),
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
          decoration: BoxDecoration(
            border: Border(bottom: BorderSide(color: theme.dividerColor)),
          ),
          child: Row(
            children: [
              Container(
                width: 28,
                height: 28,
                decoration: BoxDecoration(
                  color: swatch.withValues(alpha: 0.16),
                  borderRadius: BorderRadius.circular(8),
                  border: Border.all(color: swatch.withValues(alpha: 0.5)),
                ),
                child: Icon(kindIcon, size: 15, color: swatch),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodyMedium?.copyWith(
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                    if (shape.callouts.isNotEmpty)
                      Text(
                        '${shape.callouts.length} callout${shape.callouts.length == 1 ? '' : 's'}',
                        style: const TextStyle(
                          fontFamily: 'monospace',
                          fontSize: 10,
                          color: EarthlyColors.commentGreen,
                        ),
                      ),
                  ],
                ),
              ),
              Icon(
                Icons.my_location,
                size: 16,
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
