import 'dart:async';

import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../nostr/earthly_share.dart';
import '../nostr/shelf_renderer.dart';
import '../nostr/time_map.dart';
import '../runtime/device_bridge.dart';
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

enum _TimeMapTab { briefing, steps, comments }

enum _StepCommentScope { thisStep, all }

/// Compact mobile-friendly timeline scrubber bar for Time Maps (`kind 37528`):
/// - Formatted date pill + optional step label + `N / Total` counter + `Latest` jump
/// - Previous / Play-Pause / Next buttons + responsive `Slider`
/// - Can render either embedded inside [TimeMapViewerSheet] OR docked as a
///   frosted-glass floating bottom bar over the live map canvas!
class TimeMapScrubberBar extends StatelessWidget {
  const TimeMapScrubberBar({
    required this.steps,
    required this.activeIndex,
    required this.onSelectIndex,
    required this.isPlaying,
    required this.onTogglePlay,
    this.floating = false,
    this.title,
    this.onExpandBriefing,
    this.onClose,
    super.key,
  });

  final List<TimeMapStep> steps;
  final int activeIndex;
  final ValueChanged<int> onSelectIndex;
  final bool isPlaying;
  final VoidCallback onTogglePlay;
  final bool floating;
  final String? title;
  final VoidCallback? onExpandBriefing;
  final VoidCallback? onClose;

  @override
  Widget build(BuildContext context) {
    if (steps.isEmpty) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final clampedIndex = activeIndex.clamp(0, steps.length - 1);
    final activeStep = steps[clampedIndex];
    final isFirst = clampedIndex <= 0;
    final isLatest = clampedIndex >= steps.length - 1;
    final dateText = activeStep.formattedDateRange;
    final stepLabel = activeStep.label?.trim();

    final content = Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (floating && title != null && title!.trim().isNotEmpty) ...[
          Row(
            children: [
              const Icon(
                Icons.timeline,
                size: 14,
                color: EarthlyColors.amber,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  title!.trim(),
                  maxLines: 1,
                  softWrap: false,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.labelMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              if (onExpandBriefing != null)
                TextButton.icon(
                  key: const Key('timemap-scrubber-open-sheet'),
                  style: TextButton.styleFrom(
                    visualDensity: VisualDensity.compact,
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                    minimumSize: const Size(0, 26),
                  ),
                  onPressed: onExpandBriefing,
                  icon: const Icon(Icons.article_outlined, size: 14),
                  label: const Text(
                    'Briefing',
                    maxLines: 1,
                    softWrap: false,
                    style: TextStyle(fontSize: 11),
                  ),
                ),
              if (onClose != null)
                IconButton(
                  key: const Key('timemap-scrubber-close'),
                  tooltip: 'Close Time Map',
                  visualDensity: VisualDensity.compact,
                  padding: EdgeInsets.zero,
                  constraints:
                      const BoxConstraints(minWidth: 28, minHeight: 28),
                  onPressed: onClose,
                  icon: const Icon(Icons.close, size: 16),
                ),
            ],
          ),
          const SizedBox(height: 4),
        ],
        // Active date pill + step label + position + Latest jump
        Row(
          children: [
            Flexible(
              flex: 0,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 182),
                child: Container(
                  key: const Key('timemap-scrubber-date'),
                  padding:
                      const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                  decoration: BoxDecoration(
                    color: EarthlyColors.amber
                        .withValues(alpha: isDark ? 0.20 : 0.16),
                    borderRadius: BorderRadius.circular(8),
                    border: Border.all(
                      color: EarthlyColors.amber.withValues(alpha: 0.55),
                    ),
                  ),
                  child: Text(
                    dateText,
                    maxLines: 1,
                    softWrap: false,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      fontFamily: 'monospace',
                      fontSize: 10.5,
                      fontWeight: FontWeight.w800,
                      color: isDark
                          ? EarthlyColors.amber
                          : EarthlyColors.lightAccent,
                    ),
                  ),
                ),
              ),
            ),
            if (stepLabel != null && stepLabel.isNotEmpty) ...[
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  stepLabel,
                  key: const Key('timemap-scrubber-label'),
                  maxLines: 1,
                  softWrap: false,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.bodySmall?.copyWith(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                    color: theme.colorScheme.onSurface,
                  ),
                ),
              ),
            ] else
              const Spacer(),
            const SizedBox(width: 6),
            Text(
              '${clampedIndex + 1}/${steps.length}',
              key: const Key('timemap-scrubber-counter'),
              style: TextStyle(
                fontFamily: 'monospace',
                fontSize: 10,
                fontWeight: FontWeight.w700,
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            if (!isLatest) ...[
              const SizedBox(width: 5),
              Material(
                color: theme.colorScheme.surfaceContainerHighest,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8),
                  side: BorderSide(color: theme.dividerColor),
                ),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  key: const Key('timemap-scrubber-latest'),
                  onTap: () => onSelectIndex(steps.length - 1),
                  child: const Padding(
                    padding: EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                    child: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Icon(Icons.fast_forward, size: 12),
                        SizedBox(width: 3),
                        Text(
                          'Latest',
                          maxLines: 1,
                          softWrap: false,
                          style: TextStyle(
                            fontSize: 10.5,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ],
          ],
        ),
        const SizedBox(height: 2),
        // Transport controls + Slider
        Row(
          children: [
            IconButton(
              key: const Key('timemap-scrubber-prev'),
              tooltip: 'Previous step',
              style: IconButton.styleFrom(
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              visualDensity: VisualDensity.compact,
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 30, minHeight: 30),
              onPressed: isFirst ? null : () => onSelectIndex(clampedIndex - 1),
              icon: const Icon(Icons.chevron_left, size: 20),
            ),
            const SizedBox(width: 2),
            Material(
              color: isPlaying
                  ? EarthlyColors.amber
                  : theme.colorScheme.surfaceContainerHighest,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(9),
                side: BorderSide(
                  color: isPlaying ? EarthlyColors.amber : theme.dividerColor,
                ),
              ),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                key: const Key('timemap-scrubber-play'),
                onTap: steps.length < 2 ? null : onTogglePlay,
                child: Padding(
                  padding:
                      const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(
                        isPlaying ? Icons.pause : Icons.play_arrow,
                        size: 15,
                        color: isPlaying
                            ? EarthlyColors.amberInk
                            : theme.colorScheme.onSurface,
                      ),
                      const SizedBox(width: 3),
                      Text(
                        isPlaying ? 'Pause' : 'Play',
                        maxLines: 1,
                        softWrap: false,
                        style: TextStyle(
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                          color: isPlaying
                              ? EarthlyColors.amberInk
                              : theme.colorScheme.onSurface,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            const SizedBox(width: 2),
            IconButton(
              key: const Key('timemap-scrubber-next'),
              tooltip: 'Next step',
              style: IconButton.styleFrom(
                tapTargetSize: MaterialTapTargetSize.shrinkWrap,
              ),
              visualDensity: VisualDensity.compact,
              padding: EdgeInsets.zero,
              constraints: const BoxConstraints(minWidth: 30, minHeight: 30),
              onPressed:
                  isLatest ? null : () => onSelectIndex(clampedIndex + 1),
              icon: const Icon(Icons.chevron_right, size: 20),
            ),
            Expanded(
              child: SliderTheme(
                data: SliderTheme.of(context).copyWith(
                  trackHeight: 3.5,
                  activeTrackColor: EarthlyColors.amber,
                  inactiveTrackColor:
                      theme.colorScheme.onSurface.withValues(alpha: 0.16),
                  thumbColor: EarthlyColors.amber,
                  overlayColor: EarthlyColors.amber.withValues(alpha: 0.18),
                  thumbShape:
                      const RoundSliderThumbShape(enabledThumbRadius: 7),
                  overlayShape:
                      const RoundSliderOverlayShape(overlayRadius: 12),
                ),
                child: Slider(
                  key: const Key('timemap-scrubber-slider'),
                  padding: const EdgeInsets.symmetric(horizontal: 8),
                  min: 0,
                  max: steps.length > 1 ? (steps.length - 1).toDouble() : 1.0,
                  divisions: steps.length > 1 ? steps.length - 1 : null,
                  value: steps.length > 1 ? clampedIndex.toDouble() : 0.0,
                  onChanged: steps.length > 1
                      ? (v) {
                          final idx = v.round().clamp(0, steps.length - 1);
                          if (idx != clampedIndex) onSelectIndex(idx);
                        }
                      : null,
                ),
              ),
            ),
          ],
        ),
      ],
    );

    if (floating) {
      return EarthlyGlassSurface(
        key: const Key('timemap-floating-scrubber'),
        borderRadius: BorderRadius.circular(16),
        borderColor: EarthlyColors.amber.withValues(alpha: 0.65),
        borderWidth: 1.3,
        padding: const EdgeInsets.fromLTRB(12, 8, 10, 6),
        child: content,
      );
    }

    return Container(
      key: const Key('timemap-embedded-scrubber'),
      margin: const EdgeInsets.fromLTRB(12, 0, 12, 6),
      padding: const EdgeInsets.fromLTRB(10, 7, 8, 4),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.72),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: theme.dividerColor),
      ),
      child: content,
    );
  }
}

/// Companion video link card auto-detected from a Time Map step's Markdown
/// (YouTube / YouTube Shorts / Blossom `.mp4`/`.webm` / Nostr NIP-71 / X / TikTok),
/// opening cleanly in the device's external player or browser.
class CompanionVideoCard extends StatelessWidget {
  const CompanionVideoCard({
    required this.video,
    required this.onOpenVideo,
    super.key,
  });

  final CompanionVideoLink video;
  final ValueChanged<String> onOpenVideo;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final thumbUrl = video.thumbnailUrl;

    return Material(
      color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.85),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: theme.dividerColor),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => onOpenVideo(video.url),
        child: Padding(
          padding: const EdgeInsets.all(8),
          child: Row(
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(9),
                child: SizedBox(
                  width: 84,
                  height: 54,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      if (thumbUrl != null)
                        EarthlyNetworkImage(
                          url: thumbUrl,
                          fit: BoxFit.cover,
                          fallback: _videoFallbackBg(isDark),
                        )
                      else
                        _videoFallbackBg(isDark),
                      Center(
                        child: Container(
                          width: 28,
                          height: 28,
                          decoration: BoxDecoration(
                            color: Colors.black.withValues(alpha: 0.72),
                            shape: BoxShape.circle,
                            border: Border.all(
                              color: EarthlyColors.amber,
                              width: 1.4,
                            ),
                          ),
                          child: const Icon(
                            Icons.play_arrow_rounded,
                            size: 18,
                            color: Colors.white,
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        EarthlyBadge(
                          label: video.providerLabel.toUpperCase(),
                          color: video.kind == CompanionVideoKind.youtube
                              ? EarthlyColors.destructive
                              : EarthlyColors.amber,
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      video.title ?? 'Watch companion briefing video',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleSmall?.copyWith(
                        fontSize: 12.5,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 1),
                    Text(
                      video.url,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontFamily: 'monospace',
                        fontSize: 10,
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 6),
              Icon(
                Icons.open_in_new,
                size: 16,
                color: isDark ? EarthlyColors.amber : EarthlyColors.lightAccent,
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _videoFallbackBg(bool isDark) => Container(
        color: isDark ? EarthlyColors.darkGround : const Color(0xFF1F222A),
        child: const Center(
          child: Icon(
            Icons.ondemand_video_outlined,
            size: 22,
            color: Colors.white38,
          ),
        ),
      );
}

/// Mobile & Desktop Time Map (`kind 37528`) Viewer Sheet:
/// - Chronological timeline scrubber + auto-play transport
/// - Active step narrative Markdown briefing + auto-detected companion video link cards
/// - Step jump list
/// - Step-anchored `37517` Comments (`This step` vs `All`) + inline composer
/// - NIP-25 Reactions & NIP-57 Zap bar + latest/this-date share links
class TimeMapViewerSheet extends StatefulWidget {
  const TimeMapViewerSheet({
    required this.timeMap,
    required this.activeStepIndex,
    required this.relayUrls,
    required this.datasetsByAddress,
    required this.loadingLayers,
    required this.comments,
    required this.loadingComments,
    required this.profilesByPubkey,
    required this.onSelectStepIndex,
    required this.onFitStepGeometry,
    required this.onPinStepLayersToShelf,
    required this.onPostStepComment,
    required this.onClose,
    this.isPlaying = false,
    this.onTogglePlay,
    this.onMinimizeToScrubber,
    this.onOpenExternalUrl,
    this.onOpenPerson,
    this.onRefreshComments,
    this.onToggleCommentOverlay,
    this.activeCommentOverlayId,
    this.hasDraftGeometry = false,
    this.currentUserPubkey,
    this.initialSocialCounts,
    this.onToggleReaction,
    this.onZap,
    this.onBack,
    this.onHeightFractionChanged,
    this.showEmbeddedScrubber = true,
    super.key,
  });

  final TimeMapSummary timeMap;
  final int activeStepIndex;
  final List<String> relayUrls;
  final Map<String, ShelfMapEntry> datasetsByAddress;
  final bool loadingLayers;
  final List<TimeMapComment> comments;
  final bool loadingComments;
  final Map<String, ProfileMetadataDto> profilesByPubkey;
  final ValueChanged<int> onSelectStepIndex;
  final VoidCallback onFitStepGeometry;
  final VoidCallback onPinStepLayersToShelf;
  final Future<PublishOutcomeDto> Function(
    String text,
    bool attachDraftGeometry,
    String? stepId,
  ) onPostStepComment;
  final VoidCallback onClose;
  final bool isPlaying;
  final VoidCallback? onTogglePlay;
  final VoidCallback? onMinimizeToScrubber;
  final ValueChanged<String>? onOpenExternalUrl;
  final ValueChanged<String>? onOpenPerson;
  final Future<void> Function()? onRefreshComments;
  final ValueChanged<GeoCommentDto>? onToggleCommentOverlay;
  final String? activeCommentOverlayId;
  final bool hasDraftGeometry;
  final String? currentUserPubkey;
  final EntitySocialCountsDto? initialSocialCounts;
  final Future<EntitySocialCountsDto?> Function(EntitySocialCountsDto? current)?
      onToggleReaction;
  final VoidCallback? onZap;
  final VoidCallback? onBack;
  final ValueChanged<double>? onHeightFractionChanged;
  final bool showEmbeddedScrubber;

  @override
  State<TimeMapViewerSheet> createState() => _TimeMapViewerSheetState();
}

class _TimeMapViewerSheetState extends State<TimeMapViewerSheet> {
  _TimeMapTab _tab = _TimeMapTab.briefing;
  _StepCommentScope _commentScope = _StepCommentScope.thisStep;
  final _commentController = TextEditingController();
  bool _attachDraft = false;
  bool _submittingComment = false;
  String? _commentStatus;
  String? _commentError;

  // Internal playback timer when parent doesn't manage playback externally.
  Timer? _localPlayTimer;
  bool _localPlaying = false;

  bool get _effectivePlaying =>
      widget.onTogglePlay != null ? widget.isPlaying : _localPlaying;

  List<TimeMapStep> get _steps => widget.timeMap.steps;

  int get _clampedIndex =>
      _steps.isEmpty ? 0 : widget.activeStepIndex.clamp(0, _steps.length - 1);

  TimeMapStep? get _activeStep =>
      _steps.isEmpty ? null : _steps[_clampedIndex];

  @override
  void didUpdateWidget(covariant TimeMapViewerSheet oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.timeMap.address != widget.timeMap.address) {
      _stopLocalPlay();
    }
  }

  @override
  void dispose() {
    _stopLocalPlay();
    _commentController.dispose();
    super.dispose();
  }

  void _stopLocalPlay() {
    _localPlayTimer?.cancel();
    _localPlayTimer = null;
    if (_localPlaying) _localPlaying = false;
  }

  void _handleTogglePlay() {
    if (widget.onTogglePlay != null) {
      widget.onTogglePlay!();
      return;
    }
    if (_steps.length < 2) return;
    if (_localPlaying) {
      setState(_stopLocalPlay);
      return;
    }
    // If already at the last step, restart from step 0 cleanly.
    if (_clampedIndex >= _steps.length - 1) {
      widget.onSelectStepIndex(0);
    }
    setState(() => _localPlaying = true);
    _localPlayTimer = Timer.periodic(const Duration(milliseconds: 2500), (_) {
      if (!mounted) {
        _stopLocalPlay();
        return;
      }
      final next = _clampedIndex + 1;
      if (next >= _steps.length) {
        setState(_stopLocalPlay);
      } else {
        widget.onSelectStepIndex(next);
      }
    });
  }

  String _authorLabel(String pubkey) {
    final p = widget.profilesByPubkey[pubkey];
    final name = p?.displayName ?? p?.name;
    if (name != null && name.isNotEmpty) return name;
    return pubkey.length > 10 ? '${pubkey.substring(0, 8)}…' : pubkey;
  }

  Future<void> _openExternalVideo(String url) async {
    if (widget.onOpenExternalUrl != null) {
      widget.onOpenExternalUrl!(url);
      return;
    }
    final opened = await DeviceBridge.openExternalUri(url);
    if (!opened && mounted) {
      await Clipboard.setData(ClipboardData(text: url));
      if (mounted) {
        EarthlyToast.success(context, 'Copied video URL: $url');
      }
    }
  }

  Future<void> _copyShareLink({required bool includeActiveDate}) async {
    final tm = widget.timeMap;
    final step = _activeStep;
    try {
      await RustBridge.ensureInitialized();
      final naddrUri = await encodeNaddrCoordinate(
        kind: timeMapKind,
        pubkeyHex: tm.pubkey,
        dTag: tm.dTag,
        relays: widget.relayUrls,
      );
      Map<String, String>? qp;
      if (includeActiveDate && step != null) {
        final duplicateAt =
            _steps.where((candidate) => candidate.at == step.at).length > 1;
        qp = <String, String>{
          'at': step.at,
          if (duplicateAt) 'step': step.id,
        };
      }
      final webUrl = buildEarthlyWebShareUrl(
        kind: timeMapKind,
        naddrUri: naddrUri,
        queryParameters: qp,
      );
      await Clipboard.setData(ClipboardData(text: webUrl));
      if (mounted) {
        EarthlyToast.success(
          context,
          includeActiveDate
              ? 'Copied link for ${step?.formattedDateRange ?? 'this date'}'
              : 'Copied Time Map link (latest)',
        );
      }
    } catch (err) {
      if (mounted) {
        EarthlyToast.error(context, 'Could not copy link: $err');
      }
    }
  }

  Future<void> _submitComment() async {
    final text = _commentController.text.trim();
    if (text.isEmpty || _submittingComment) return;
    setState(() {
      _submittingComment = true;
      _commentError = null;
      _commentStatus = null;
    });
    try {
      final outcome = await widget.onPostStepComment(
        text,
        _attachDraft,
        _activeStep?.id,
      );
      if (!mounted) return;
      _commentController.clear();
      setState(() {
        _attachDraft = false;
        _commentStatus =
            'Posted (${outcome.outboxState})${_activeStep != null ? ' · anchored to ${_activeStep!.formattedDateRange}' : ''}';
      });
      await widget.onRefreshComments?.call();
    } catch (err) {
      if (!mounted) return;
      setState(() => _commentError = err.toString());
    } finally {
      if (mounted) setState(() => _submittingComment = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final tm = widget.timeMap;
    final steps = _steps;
    final activeStep = _activeStep;
    final composed = composeTimeMapStepPresentation(
      tm.content,
      step: activeStep,
    );
    final stepComments = filterCommentsForStep(
      widget.comments,
      activeStepId: activeStep?.id,
      onlyActiveStep: true,
    );
    final visibleComments = filterCommentsForStep(
      widget.comments,
      activeStepId: activeStep?.id,
      onlyActiveStep: _commentScope == _StepCommentScope.thisStep,
    );

    return EarthlyMapDrawer(
      initialFraction: 0.52,
      accentTopBorder: true,
      onHeightFractionChanged: widget.onHeightFractionChanged,
      onClose: widget.onClose,
      header: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: EdgeInsets.fromLTRB(
              widget.onBack != null ? 6 : 14,
              0,
              6,
              6,
            ),
            child: Row(
              children: [
                if (widget.onBack != null) ...[
                  EarthlyDrawerBackButton(onBack: widget.onBack!),
                  const SizedBox(width: 2),
                ],
                const EarthlyBadge(
                  label: 'TIME MAP',
                  color: EarthlyColors.amber,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    tm.title,
                    maxLines: 1,
                    softWrap: false,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                if (widget.onMinimizeToScrubber != null)
                  IconButton(
                    key: const Key('timemap-minimize-to-scrubber'),
                    tooltip: 'Scrub on full map',
                    visualDensity: VisualDensity.compact,
                    padding: EdgeInsets.zero,
                    constraints:
                        const BoxConstraints(minWidth: 32, minHeight: 32),
                    onPressed: widget.onMinimizeToScrubber,
                    icon: const Icon(Icons.map_outlined, size: 18),
                  ),
                PopupMenuButton<String>(
                  key: const Key('timemap-header-more-btn'),
                  tooltip: 'More Time Map actions',
                  padding: EdgeInsets.zero,
                  constraints:
                      const BoxConstraints(minWidth: 32, minHeight: 32),
                  icon: const Icon(Icons.more_horiz, size: 18),
                  onSelected: (action) {
                    switch (action) {
                      case 'fit':
                        widget.onFitStepGeometry();
                      case 'copy-latest':
                        unawaited(_copyShareLink(includeActiveDate: false));
                      case 'copy-step':
                        unawaited(_copyShareLink(includeActiveDate: true));
                      case 'share':
                        unawaited(
                          shareEarthlyEntity(
                            context: context,
                            kind: timeMapKind,
                            pubkeyHex: tm.pubkey,
                            dTag: tm.dTag,
                            relayUrls: widget.relayUrls,
                            title: tm.title,
                            queryParameters: activeStep != null
                                ? <String, String>{'at': activeStep.at}
                                : null,
                          ),
                        );
                      case 'raw':
                        unawaited(
                          showRawEventInspectorDialog(
                            context,
                            kind: timeMapKind,
                            title: tm.title,
                            eventId: tm.eventId,
                            pubkey: tm.pubkey,
                            address: tm.address,
                            dTag: tm.dTag,
                            payloadLabel: 'Time Map Content (earthly/2)',
                            payloadContent: tm.rawContent.isNotEmpty
                                ? tm.rawContent
                                : '{"modelVersion":"earthly/2","title":"${tm.title}"}',
                            extraFields: {
                              'steps': '${steps.length}',
                              'baseLayers': '${tm.content.baseLayers.length}',
                            },
                          ),
                        );
                    }
                  },
                  itemBuilder: (_) => [
                    const PopupMenuItem(
                      value: 'fit',
                      child: Row(
                        children: [
                          Icon(Icons.fit_screen, size: 17),
                          SizedBox(width: 10),
                          Text('Fit step geometry'),
                        ],
                      ),
                    ),
                    const PopupMenuItem(
                      value: 'copy-latest',
                      child: Row(
                        children: [
                          Icon(Icons.link, size: 17),
                          SizedBox(width: 10),
                          Text('Copy link (latest)'),
                        ],
                      ),
                    ),
                    if (activeStep != null)
                      const PopupMenuItem(
                        value: 'copy-step',
                        child: Row(
                          children: [
                            Icon(Icons.event, size: 17),
                            SizedBox(width: 10),
                            Text('Copy link (this date)'),
                          ],
                        ),
                      ),
                    const PopupMenuItem(
                      value: 'share',
                      child: Row(
                        children: [
                          Icon(Icons.ios_share, size: 17),
                          SizedBox(width: 10),
                          Text('Share earthly.city URL'),
                        ],
                      ),
                    ),
                    const PopupMenuItem(
                      key: Key('timemap-raw-inspect-btn'),
                      value: 'raw',
                      child: Row(
                        children: [
                          Icon(Icons.data_object, size: 17),
                          SizedBox(width: 10),
                          Text('Inspect raw JSON (37528)'),
                        ],
                      ),
                    ),
                  ],
                ),
                IconButton(
                  tooltip: 'Close Time Map',
                  visualDensity: VisualDensity.compact,
                  padding: EdgeInsets.zero,
                  constraints:
                      const BoxConstraints(minWidth: 32, minHeight: 32),
                  onPressed: widget.onClose,
                  icon: const Icon(Icons.close, size: 18),
                ),
              ],
            ),
          ),
          if (widget.showEmbeddedScrubber && steps.isNotEmpty)
            TimeMapScrubberBar(
              steps: steps,
              activeIndex: _clampedIndex,
              onSelectIndex: widget.onSelectStepIndex,
              isPlaying: _effectivePlaying,
              onTogglePlay: _handleTogglePlay,
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
            child: EarthlySegmentBar<_TimeMapTab>.single(
              compact: true,
              value: _tab,
              options: [
                const EarthlySegmentOption(
                  key: Key('timemap-tab-briefing'),
                  value: _TimeMapTab.briefing,
                  label: 'Briefing',
                ),
                EarthlySegmentOption(
                  key: const Key('timemap-tab-steps'),
                  value: _TimeMapTab.steps,
                  label: 'Steps (${steps.length})',
                ),
                EarthlySegmentOption(
                  key: const Key('timemap-tab-comments'),
                  value: _TimeMapTab.comments,
                  label: 'Comments (${widget.comments.length})',
                ),
              ],
              onChanged: (next) => setState(() => _tab = next),
            ),
          ),
        ],
      ),
      body: switch (_tab) {
        _TimeMapTab.briefing => _buildBriefingTab(
            context,
            tm: tm,
            activeStep: activeStep,
            composed: composed,
          ),
        _TimeMapTab.steps => _buildStepsTab(context, steps: steps),
        _TimeMapTab.comments => _buildCommentsTab(
            context,
            steps: steps,
            activeStep: activeStep,
            stepCommentCount: stepComments.length,
            visibleComments: visibleComments,
          ),
      },
    );
  }

  Widget _buildBriefingTab(
    BuildContext context, {
    required TimeMapSummary tm,
    required TimeMapStep? activeStep,
    required ComposedTimeMapStep composed,
  }) {
    final theme = Theme.of(context);
    final videos = activeStep != null
        ? extractCompanionVideosFromMarkdown(activeStep.content)
        : const <CompanionVideoLink>[];
    final span = tm.seriesSpan;

    return ListView(
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 28),
      children: [
        // Author & series metadata row
        Row(
          children: [
            InkWell(
              onTap: widget.onOpenPerson == null
                  ? null
                  : () => widget.onOpenPerson!(tm.pubkey),
              child: Text(
                _authorLabel(tm.pubkey),
                maxLines: 1,
                softWrap: false,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(
                  fontFamily: 'monospace',
                  fontSize: 11,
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
            const SizedBox(width: 6),
            Expanded(
              child: widget.loadingLayers
                  ? const Row(
                      children: [
                        SizedBox(
                          width: 11,
                          height: 11,
                          child: CircularProgressIndicator(strokeWidth: 1.8),
                        ),
                        SizedBox(width: 6),
                        Expanded(
                          child: Text(
                            'Loading step layers…',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontFamily: 'monospace',
                              fontSize: 10.5,
                            ),
                          ),
                        ),
                      ],
                    )
                  : Text(
                      [
                        ?span,
                        '${composed.layers.length} layer${composed.layers.length == 1 ? '' : 's'}',
                      ].join(' · '),
                      maxLines: 1,
                      softWrap: false,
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
        if (tm.summary != null && tm.summary!.trim().isNotEmpty) ...[
          const SizedBox(height: 6),
          Text(
            tm.summary!.trim(),
            style: theme.textTheme.bodySmall?.copyWith(height: 1.4),
          ),
        ],
        if (tm.taxonomy.hasDisplayFacets) ...[
          const SizedBox(height: 8),
          EarthlyTaxonomyChips(
            taxonomy: tm.taxonomy,
            compact: true,
            maxItems: 12,
          ),
        ],
        if (widget.onToggleReaction != null ||
            widget.onZap != null ||
            widget.initialSocialCounts != null) ...[
          const SizedBox(height: 10),
          Align(
            alignment: Alignment.centerLeft,
            child: EntityReactionBar(
              targetAddress: tm.address,
              targetEventId: tm.eventId,
              targetPubkey: tm.pubkey,
              targetKind: timeMapKind,
              relayUrls: widget.relayUrls,
              currentUserPubkey: widget.currentUserPubkey,
              initialCounts: widget.initialSocialCounts,
              onToggleReaction: widget.onToggleReaction,
              onZap: widget.onZap,
            ),
          ),
        ],
        const SizedBox(height: 10),
        EarthlyActionBar(
          key: const Key('timemap-action-bar'),
          items: [
            EarthlyActionBarItem(
              icon: Icons.fit_screen,
              label: 'Fit Map',
              emphasized: true,
              onTap: widget.onFitStepGeometry,
            ),
            EarthlyActionBarItem(
              icon: Icons.layers_outlined,
              label: 'Pin Step',
              onTap: widget.onPinStepLayersToShelf,
            ),
            EarthlyActionBarItem(
              icon: Icons.forum_outlined,
              label: 'Comments',
              onTap: () => setState(() => _tab = _TimeMapTab.comments),
            ),
            EarthlyActionBarItem(
              icon: Icons.share_outlined,
              label: 'Share Date',
              onTap: () => unawaited(_copyShareLink(includeActiveDate: true)),
            ),
          ],
        ),
        const Divider(height: 22),
        if (activeStep == null)
          Text(
            'This Time Map does not contain any chronological steps yet.',
            style: theme.textTheme.bodySmall,
          )
        else ...[
          Text(
            activeStep.formattedDateRange,
            style: const TextStyle(
              fontFamily: 'monospace',
              fontSize: 11.5,
              fontWeight: FontWeight.w800,
              color: EarthlyColors.amber,
            ),
          ),
          if (activeStep.label != null &&
              activeStep.label!.trim().isNotEmpty) ...[
            const SizedBox(height: 2),
            Text(
              activeStep.label!.trim(),
              style: theme.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
          ],
          if (videos.isNotEmpty) ...[
            const SizedBox(height: 10),
            for (var i = 0; i < videos.length; i++) ...[
              CompanionVideoCard(
                key: Key('timemap-companion-video-$i'),
                video: videos[i],
                onOpenVideo: (url) => unawaited(_openExternalVideo(url)),
              ),
              if (i < videos.length - 1) const SizedBox(height: 8),
            ],
          ],
          const SizedBox(height: 10),
          if (activeStep.content.trim().isEmpty)
            Text(
              'No briefing notes for this step.',
              style: theme.textTheme.bodySmall,
            )
          else
            EarthlyRichText(
              text: activeStep.content,
              onActivateUrl: (url) => unawaited(_openExternalVideo(url)),
              titleResolver: (decoded) =>
                  widget.datasetsByAddress[decoded.address]?.summary.title,
            ),
        ],
      ],
    );
  }

  Widget _buildStepsTab(
    BuildContext context, {
    required List<TimeMapStep> steps,
  }) {
    final theme = Theme.of(context);
    if (steps.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            'No chronological steps in this Time Map.',
            style: theme.textTheme.bodySmall,
          ),
        ),
      );
    }

    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(14, 10, 14, 28),
      itemCount: steps.length,
      separatorBuilder: (_, _) => const SizedBox(height: 6),
      itemBuilder: (context, index) {
        final step = steps[index];
        final isCurrent = index == _clampedIndex;
        return Material(
          key: Key('timemap-step-item-${step.id}'),
          color: isCurrent
              ? EarthlyColors.amber.withValues(alpha: 0.14)
              : theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.65),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(11),
            side: BorderSide(
              color: isCurrent ? EarthlyColors.amber : theme.dividerColor,
              width: isCurrent ? 1.5 : 1.0,
            ),
          ),
          clipBehavior: Clip.antiAlias,
          child: InkWell(
            onTap: () {
              widget.onSelectStepIndex(index);
              setState(() => _tab = _TimeMapTab.briefing);
            },
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
              child: Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                step.formattedDateRange,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontFamily: 'monospace',
                                  fontSize: 11,
                                  fontWeight: FontWeight.w800,
                                  color: EarthlyColors.amber,
                                ),
                              ),
                            ),
                            Text(
                              '#${index + 1} · ${step.layers.length} layer${step.layers.length == 1 ? '' : 's'}',
                              style: TextStyle(
                                fontFamily: 'monospace',
                                fontSize: 10,
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ),
                        if (step.label != null &&
                            step.label!.trim().isNotEmpty) ...[
                          const SizedBox(height: 3),
                          Text(
                            step.label!.trim(),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: theme.textTheme.bodyMedium?.copyWith(
                              fontWeight: FontWeight.w700,
                              fontSize: 12.5,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  if (isCurrent) ...[
                    const SizedBox(width: 8),
                    const Icon(
                      Icons.check_circle,
                      size: 16,
                      color: EarthlyColors.amber,
                    ),
                  ],
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _buildCommentsTab(
    BuildContext context, {
    required List<TimeMapStep> steps,
    required TimeMapStep? activeStep,
    required int stepCommentCount,
    required List<TimeMapComment> visibleComments,
  }) {
    final theme = Theme.of(context);
    final stepById = <String, TimeMapStep>{
      for (final s in steps) s.id: s,
    };

    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(14, 8, 14, 6),
          child: Row(
            children: [
              Expanded(
                child: EarthlySegmentBar<_StepCommentScope>.single(
                  compact: true,
                  value: _commentScope,
                  options: [
                    EarthlySegmentOption(
                      key: const Key('timemap-comments-scope-step'),
                      value: _StepCommentScope.thisStep,
                      label: 'This step ($stepCommentCount)',
                    ),
                    EarthlySegmentOption(
                      key: const Key('timemap-comments-scope-all'),
                      value: _StepCommentScope.all,
                      label: 'All (${widget.comments.length})',
                    ),
                  ],
                  onChanged: (next) => setState(() => _commentScope = next),
                ),
              ),
              if (widget.onRefreshComments != null) ...[
                const SizedBox(width: 6),
                IconButton(
                  tooltip: 'Refresh comments',
                  visualDensity: VisualDensity.compact,
                  padding: EdgeInsets.zero,
                  constraints:
                      const BoxConstraints(minWidth: 32, minHeight: 32),
                  onPressed: widget.loadingComments
                      ? null
                      : () => unawaited(widget.onRefreshComments!()),
                  icon: widget.loadingComments
                      ? const SizedBox(
                          width: 14,
                          height: 14,
                          child: CircularProgressIndicator(strokeWidth: 1.8),
                        )
                      : const Icon(Icons.refresh, size: 17),
                ),
              ],
            ],
          ),
        ),
        if (_commentError != null)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
            color: EarthlyColors.destructive.withValues(alpha: 0.12),
            child: Text(
              _commentError!,
              style: const TextStyle(
                fontFamily: 'monospace',
                fontSize: 10.5,
                color: EarthlyColors.destructive,
              ),
            ),
          ),
        if (_commentStatus != null)
          Container(
            width: double.infinity,
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
            color: EarthlyColors.commentGreen.withValues(alpha: 0.12),
            child: Text(
              _commentStatus!,
              style: const TextStyle(
                fontFamily: 'monospace',
                fontSize: 10.5,
                fontWeight: FontWeight.w700,
                color: EarthlyColors.commentGreen,
              ),
            ),
          ),
        Expanded(
          child: widget.loadingComments && widget.comments.isEmpty
              ? const Center(child: CircularProgressIndicator())
              : visibleComments.isEmpty
                  ? Center(
                      child: Padding(
                        padding: const EdgeInsets.all(24),
                        child: Text(
                          _commentScope == _StepCommentScope.thisStep &&
                                  activeStep != null
                              ? 'No comments on ${activeStep.formattedDateRange} yet.'
                              : 'No comments on this Time Map yet.',
                          textAlign: TextAlign.center,
                          style: theme.textTheme.bodySmall,
                        ),
                      ),
                    )
                  : ListView.separated(
                      padding: const EdgeInsets.fromLTRB(14, 6, 14, 16),
                      itemCount: visibleComments.length,
                      separatorBuilder: (_, _) => const SizedBox(height: 10),
                      itemBuilder: (context, idx) {
                        final item = visibleComments[idx];
                        final anchoredStep =
                            item.stepId != null ? stepById[item.stepId!] : null;
                        final hasGeo = item.geojson != null &&
                            item.geojson!.trim().isNotEmpty;
                        final geoActive =
                            widget.activeCommentOverlayId == item.eventId;

                        return Container(
                          key: Key('timemap-comment-${item.eventId}'),
                          padding: const EdgeInsets.all(10),
                          decoration: BoxDecoration(
                            color: theme.colorScheme.surfaceContainerHighest
                                .withValues(alpha: 0.65),
                            borderRadius: BorderRadius.circular(11),
                            border: Border.all(color: theme.dividerColor),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      '@${_authorLabel(item.pubkey)} · ${formatRelativeUnixDate(item.createdAt.toInt())}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontFamily: 'monospace',
                                        fontSize: 10.5,
                                        fontWeight: FontWeight.w700,
                                        color:
                                            theme.colorScheme.onSurfaceVariant,
                                      ),
                                    ),
                                  ),
                                  if (anchoredStep != null)
                                    GestureDetector(
                                      onTap: () {
                                        final targetIdx = steps.indexWhere(
                                          (s) => s.id == anchoredStep.id,
                                        );
                                        if (targetIdx >= 0) {
                                          widget.onSelectStepIndex(targetIdx);
                                        }
                                      },
                                      child: EarthlyBadge(
                                        label: anchoredStep.formattedDateRange,
                                        color: EarthlyColors.amber,
                                      ),
                                    ),
                                ],
                              ),
                              const SizedBox(height: 5),
                              EarthlyRichText(
                                text: item.text,
                                compact: true,
                              ),
                              if (hasGeo &&
                                  widget.onToggleCommentOverlay != null) ...[
                                const SizedBox(height: 6),
                                OutlinedButton.icon(
                                  style: OutlinedButton.styleFrom(
                                    visualDensity: VisualDensity.compact,
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 8,
                                      vertical: 4,
                                    ),
                                  ),
                                  onPressed: () =>
                                      widget.onToggleCommentOverlay!(
                                    item.comment,
                                  ),
                                  icon: Icon(
                                    geoActive
                                        ? Icons.layers_clear_outlined
                                        : Icons.pin_drop_outlined,
                                    size: 14,
                                    color: EarthlyColors.commentGreen,
                                  ),
                                  label: Text(
                                    geoActive
                                        ? 'Hide Geo Annotation'
                                        : 'Show Geo Annotation',
                                    style: const TextStyle(fontSize: 11),
                                  ),
                                ),
                              ],
                            ],
                          ),
                        );
                      },
                    ),
        ),
        // Step-anchored comment composer
        Container(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
          decoration: BoxDecoration(
            border: Border(top: BorderSide(color: theme.dividerColor)),
            color: theme.colorScheme.surface,
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            mainAxisSize: MainAxisSize.min,
            children: [
              if (activeStep != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 5),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.push_pin_outlined,
                        size: 12,
                        color: EarthlyColors.amber,
                      ),
                      const SizedBox(width: 4),
                      Expanded(
                        child: Text(
                          'Anchored to ${activeStep.displayLabel}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontFamily: 'monospace',
                            fontSize: 10,
                            fontWeight: FontWeight.w700,
                            color: EarthlyColors.amber,
                          ),
                        ),
                      ),
                      if (widget.hasDraftGeometry)
                        GestureDetector(
                          onTap: () =>
                              setState(() => _attachDraft = !_attachDraft),
                          child: EarthlyBadge(
                            label: _attachDraft ? 'GEO ATTACHED' : '+ ATTACH GEO',
                            color: EarthlyColors.commentGreen,
                            filled: _attachDraft,
                          ),
                        ),
                    ],
                  ),
                ),
              Row(
                children: [
                  Expanded(
                    child: TextField(
                      key: const Key('timemap-comment-input'),
                      controller: _commentController,
                      minLines: 1,
                      maxLines: 3,
                      decoration: InputDecoration(
                        hintText: activeStep != null
                            ? 'Comment on ${activeStep.formattedDateRange}…'
                            : 'Add a comment…',
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  FilledButton(
                    key: const Key('timemap-comment-submit'),
                    onPressed: _submittingComment ? null : _submitComment,
                    child: _submittingComment
                        ? const SizedBox(
                            width: 14,
                            height: 14,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Post'),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}
