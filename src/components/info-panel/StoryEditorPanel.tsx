/**
 * StoryEditorPanel — the author-facing create/edit surface for a kind-37520 Story
 * (NIP-23 long-form geo narrative; Phase 10, STORY-01/02/03/04). The structural
 * twin of `GroupEditorPanel`, copied wholesale with Article substituted for Group.
 *
 * Metadata block (Title `Input`, Summary `Textarea`, Cover image
 * `BlossomUploaderButton` + 16:9 preview) feeds NIP-23 `title`/`summary`/`image`.
 * The Markdown body is authored in the shared TipTap `GeoRichTextEditor` (its
 * built-in `@`-mention picker / `GeoMentionExtension` / `MediaExtensions` cover the
 * STORY-02 insert half — inline `nostr:naddr…` geo-refs and image/video embeds),
 * wrapped in a Write/Preview `Tabs` pair where Preview renders ONLY through the
 * sanitized `RichContentRenderer` exactly as readers see it (T-10-04: no raw HTML,
 * no inner-HTML injection sink).
 *
 * Publish/edit goes through the Plan-01 `publishStory`/`editStory` service — NOT a
 * re-inlined ArticleFactory — which destructively re-derives the queryable `a` tags
 * from the body's inline refs on every publish (STORY-03) and preserves the `d`-tag
 * lineage on edit (STORY-04). A local-first draft (`writeStoryDraft`/`readStoryDraft`/
 * `clearStoryDraft`) is saved before publish and cleared on publish.
 *
 * Accent (`--primary`) is reserved per the UI-SPEC for the submit button only
 * (Publish Story / Save changes).
 */

import { use$, useActiveAccount } from 'applesauce-react/hooks'
import { useEditorStore } from '@/features/geo-editor/store'
import { localMapPresentationLabel } from '@/features/geo-editor/map-presentation/localSources'
import {
	buildStoryTimeMapRequests,
	indexStoryTimeMaps,
} from '@/features/geo-editor/map-presentation/storySource'
import { Camera, Clock, Layers3, MessageSquare, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import { publishFailureMessage } from '@/features/geo-editor/hooks/publishFailure'
import { BlossomUploaderButton } from '@/components/blossom/BlossomUploaderButton'
import {
	GeoRichTextEditor,
	type GeoFeatureItem,
	type GeoRichTextEditorRef,
	RichContentRenderer,
	type StoryViewCapture,
} from '@/components/editor'
import { TimeMapStepSelector } from '@/components/editor/StoryViewBlockEditor'
import {
	acceptPresentationEdit,
	updatePresentationTimeMapLayerTarget,
} from '@/components/editor/storyViewEditing'
import {
	EntityPanelSectionHeader,
	EntityPanelShell,
	EntityPanelSurface,
} from '@/components/info-panel/EntityPanelShell'
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
	MapPresentationCameraControl,
	MapPresentationFormatNotice,
	useMapPresentationEditor,
} from '@/components/map-presentation/MapPresentationControls'
import { MapPresentationLayersEditor } from '@/components/map-presentation/MapPresentationLayersEditor'
import { emptyPresentation, type PresentationSourceOption } from '@/lib/map-presentation/authoring'
import { AspectRatio } from '@/components/ui/aspect-ratio'
import { Button } from '@/components/ui/button'
import {
	MobilePanelHeaderActions,
	useMobilePanelHeaderActionTarget,
} from '@/features/geo-editor/components/MobilePanelHeaderAction'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import {
	getStoryEditorOpenRequest,
	getStoryEditorTarget,
	subscribeStoryEditorOpenRequests,
} from '@/features/geo-editor/storyEditorBridge'
import { addTargetToActiveThread } from '@/features/chat/store'
import { navigateToRoute } from '@/features/geo-editor/hooks/useRouting'
import { useDraftPublishReview } from '@/features/geo-editor/hooks/useDraftPublishReview'
import {
	clearDraftReview,
	getDraftReviewRequest,
	subscribeDraftReview,
	registerStoryDraftDiscard,
	removeDraftEditingAccess,
	type StoryPreviewScrollTarget,
} from '@/features/geo-editor/draftActions'
import { resolveLocalStoryDependencies } from '@/features/chat/referencePublishing/localStoryDependencies'
import { flushSync } from 'react-dom'
import {
	publishSavedStory,
	registerStoryPublicationEditor,
} from '@/features/geo-editor/storyPublication'
import { useRetainedEditorDraft } from '@/hooks/useRetainedEditorDraft'
import { registerDocumentDraftForm } from '@/features/chat/tools/documentDraftForms'
import { localMapReference, localStoryReferences } from '@/lib/nostr/story/localReferences'
import { getCurrentPubkey } from '@/lib/wallet/currentUser'
import type { StoryViewDraftContext } from '@/components/editor/StoryViewDraftContext'
import { accounts, eventStore } from '@/lib/nostr'
import { useTimelineWithEose } from '@/lib/nostr/hooks'
import { TIME_MAP_KIND } from '@/lib/nostr/kinds'
import type { TimeMapContentV1 } from '@/lib/nostr/time-map'
import {
	EMPTY_TAXONOMY_SELECTION,
	EntityTaxonomyPicker,
	clearStoryTaxonomyDraft,
	collectStoreCatalogHashtags,
	normalizeTaxonomySelection,
	readStoryTaxonomyDraft,
	writeStoryTaxonomyDraft,
	type TaxonomySelection,
} from '@/components/taxonomy'
import {
	type Article,
	type ArticleContent,
	getArticleContent,
	isArticle,
} from '@/lib/nostr/article'
import {
	deriveStoryPresentationAuthorization,
	isTimeMapPresentationSource,
	mapPresentationSourceKey,
	resolveLocalMapPresentationSource,
	getUsableMapPresentation,
	parseMapPresentation,
	parseMapPresentationSource,
	type MapPresentationAuthorization,
	type MapPresentationV1,
	type StoryViewBlockV1,
	type StoryViewSnapshotV1,
	reduceStoryMarkdownViews,
} from '@/lib/map-presentation'
import { naddrToCoordinate, coordinateToNaddrReference } from '@/lib/nostr/references'
import {
	NEW_STORY_DRAFT_KEY,
	clearStoryDraft,
	getStoryProposalUnsupportedFields,
	proposeStoryEdit,
	readStoryDraft,
	storyContentFingerprint,
	writeStoryDraft,
} from '@/lib/nostr/story'

export interface StoryEditorPanelProps {
	/** The Story being edited (published Article cast). Absent ⇒ create mode. */
	initialStory?: Article | null
	onClose: () => void
	/** Returns the saved Story as an Article cast. */
	onSave: (story: Article) => void
	availableFeatures?: GeoFeatureItem[]
	/** Explicitly capture the shared canvas; never called from pan/zoom effects. */
	captureMapPresentation?: (
		authorization: MapPresentationAuthorization,
	) => MapPresentationV1 | null | undefined
	/** Explicit view-delta capture used by the editor's physical view block. */
	captureStoryView?: () => StoryViewCapture | null | undefined
	/** Clear an applied draft snapshot after discard or replacement of its content. */
	onStoryViewPreviewReset?: (draftKey: string) => void
	/** The actual mounted authoring surface, not merely a retained editor target. */
	onStoryEditorActiveChange?: (draftKey: string, active: boolean) => void
	onStoryViewActivate?: (
		snapshot: StoryViewSnapshotV1,
		index: number,
		draft?: StoryViewDraftContext,
	) => void
	renderStoryViewFigure?: (
		snapshot: StoryViewSnapshotV1,
		index: number,
		draft?: StoryViewDraftContext,
	) => ReactNode
}

/**
 * Pre-fill source for the editor fields. When editing a published Story, read the
 * NIP-23 content out of the raw event; otherwise fall back to the local draft (keyed
 * by the Story's `d`-tag, or the `new-story` sentinel for an unsaved create).
 */
function readInitialContent(initialStory?: Article | null): {
	title: string
	summary: string
	image: string
	body: string
	bodyTab: 'write' | 'preview'
	draftKey: string
	presentation?: unknown
	taxonomy: TaxonomySelection
} {
	const draftKey = initialStory?.dTag ?? getStoryEditorTarget()?.draftKey ?? NEW_STORY_DRAFT_KEY
	const draft = readStoryDraft(draftKey)
	const savedTaxonomy = readStoryTaxonomyDraft(draftKey)
	const publishedTaxonomy = initialStory
		? normalizeTaxonomySelection({
				topics: initialStory.topics,
				regions: initialStory.regions,
				hashtags: initialStory.hashtags,
			})
		: EMPTY_TAXONOMY_SELECTION
	if (draft) {
		return {
			title: draft.title ?? '',
			summary: draft.summary ?? '',
			image: draft.image ?? '',
			body: draft.content ?? '',
			bodyTab: draft.bodyTab ?? 'write',
			presentation: draft.presentation,
			taxonomy: savedTaxonomy ?? publishedTaxonomy,
			draftKey,
		}
	}
	const editedEvent = initialStory?.rawEvent()
	if (editedEvent && isArticle(editedEvent)) {
		const content = getArticleContent(editedEvent)
		return {
			title: content.title ?? '',
			summary: content.summary ?? '',
			image: content.image ?? '',
			body: content.content ?? '',
			bodyTab: 'write',
			presentation: content.presentation,
			taxonomy: savedTaxonomy ?? publishedTaxonomy,
			draftKey,
		}
	}
	return {
		title: '',
		summary: '',
		image: '',
		body: '',
		bodyTab: 'write',
		presentation: undefined,
		taxonomy: savedTaxonomy ?? EMPTY_TAXONOMY_SELECTION,
		draftKey,
	}
}

interface StoryEditorDraftSnapshot {
	title: string
	summary: string
	image: string
	content: string
	bodyTab: 'write' | 'preview'
	presentation?: unknown
}

function storyDraftSnapshot(values: {
	title: string
	summary: string
	image: string
	body: string
	bodyTab: 'write' | 'preview'
	presentation?: unknown
}): StoryEditorDraftSnapshot {
	return {
		title: values.title,
		summary: values.summary,
		image: values.image,
		content: values.body,
		bodyTab: values.bodyTab,
		presentation: values.presentation,
	}
}

/**
 * Editable content signature for dirty detection and form-flush gating.
 * Excludes `bodyTab` so switching Write/Preview (including programmatic
 * `earthly_preview_story_draft`) never mutates storage or invalidates draft tokens.
 */
export function storyContentSignature(values: {
	title: string
	summary: string
	image: string
	body: string
	presentation?: unknown
	taxonomy?: TaxonomySelection
}): string {
	const normalizedTaxonomy = normalizeTaxonomySelection(values.taxonomy)
	const hasTaxonomy =
		normalizedTaxonomy.topics.length > 0 ||
		normalizedTaxonomy.regions.length > 0 ||
		normalizedTaxonomy.hashtags.length > 0
	return JSON.stringify({
		title: values.title,
		summary: values.summary,
		image: values.image,
		content: values.body,
		presentation: values.presentation,
		...(hasTaxonomy ? { taxonomy: normalizedTaxonomy } : {}),
	})
}

function findVerticalScrollContainer(element: HTMLElement): HTMLElement | null {
	let fallback: HTMLElement | null = null
	let current = element.parentElement
	while (current) {
		const style =
			typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
				? window.getComputedStyle(current)
				: null
		const overflowY = style?.overflowY || current.style?.overflowY || ''
		const hasOverflowClass =
			typeof current.className === 'string' &&
			/\boverflow-y-(?:auto|scroll)\b/.test(current.className)
		const scrollableStyle =
			overflowY === 'auto' ||
			overflowY === 'scroll' ||
			overflowY === 'overlay' ||
			(!overflowY && hasOverflowClass)
		if (scrollableStyle) {
			if (current.scrollHeight > current.clientHeight) return current
			fallback ??= current
		}
		current = current.parentElement
	}
	return fallback
}

/**
 * Scroll the Story sidebar container past Cover details directly to the rendered
 * Preview content (or back to the top when `scrollTo === 'top'`).
 */
export function scrollStoryPreviewContainer(
	targetElement: HTMLElement,
	scrollTo: StoryPreviewScrollTarget = 'preview',
): boolean {
	const container = findVerticalScrollContainer(targetElement)
	if (container) {
		const nextTop =
			scrollTo === 'top'
				? 0
				: Math.max(
						0,
						container.scrollTop +
							(targetElement.getBoundingClientRect().top - container.getBoundingClientRect().top),
					)
		if (typeof container.scrollTo === 'function') {
			container.scrollTo({ top: nextTop, behavior: 'instant' })
		}
		container.scrollTop = nextTop
		return true
	}
	if (scrollTo === 'preview' && typeof targetElement.scrollIntoView === 'function') {
		targetElement.scrollIntoView({ behavior: 'instant', block: 'start' })
		return true
	}
	return false
}

function persistStoryEditorDraft(identity: string, snapshot: StoryEditorDraftSnapshot): void {
	writeStoryDraft(identity, snapshot)
}

function storySourceOptions(
	body: string,
	availableFeatures: GeoFeatureItem[],
	localLabels: ReadonlyMap<string, string>,
	storyTimeMaps: ReadonlyMap<string, TimeMapContentV1>,
): PresentationSourceOption[] {
	const authorization = deriveStoryPresentationAuthorization(body, {
		allowLocalDraftReferences: true,
	})
	const labels = new Map<string, string>()
	for (const item of availableFeatures) {
		if (!item.address.startsWith('naddr1')) continue
		const source = parseMapPresentationSource(naddrToCoordinate(item.address))?.coordinate
		if (!source || labels.has(source)) continue
		labels.set(source, item.datasetName || item.name)
	}
	return [...authorization.values()].map((grant) => {
		const parsed = parseMapPresentationSource(grant.source)
		const key = mapPresentationSourceKey(grant.source)
		const timeMap = isTimeMapPresentationSource(grant.source)
			? storyTimeMaps.get(grant.source)
			: undefined
		return {
			source: grant.source,
			label:
				(timeMap?.title?.trim() ? `Time Map · ${timeMap.title.trim()}` : undefined) ??
				labels.get(key) ??
				parsed?.identifier ??
				(typeof grant.source === 'string'
					? grant.source
					: (localLabels.get(grant.source.workspaceId) ?? 'Local Map')),
		}
	})
}

function StoryPresentationEditor({
	value,
	body,
	availableFeatures,
	storyTimeMaps,
	onChange,
	captureMapPresentation,
}: {
	value: unknown
	body: string
	availableFeatures: GeoFeatureItem[]
	storyTimeMaps: ReadonlyMap<string, TimeMapContentV1>
	onChange: (value: unknown) => void
	captureMapPresentation?: StoryEditorPanelProps['captureMapPresentation']
}) {
	const workspaces = useEditorStore((state) => state.workspaces)
	const drafts = useEditorStore((state) => state.geoEditDrafts)
	const localLabels = useMemo(
		() =>
			new Map(
				Object.keys(workspaces).map((workspaceId) => [
					workspaceId,
					localMapPresentationLabel({ workspaces, geoEditDrafts: drafts }, workspaceId),
				]),
			),
		[workspaces, drafts],
	)
	const authorization = useMemo(
		() => deriveStoryPresentationAuthorization(body, { allowLocalDraftReferences: true }),
		[body],
	)
	const options = useMemo(
		() => storySourceOptions(body, availableFeatures, localLabels, storyTimeMaps),
		[body, availableFeatures, localLabels, storyTimeMaps],
	)
	const { parsed, presentation, future, invalid, captureError, capturePresentation } =
		useMapPresentationEditor({
			value,
			onChange,
			capture: captureMapPresentation ? () => captureMapPresentation(authorization) : undefined,
			invalidCaptureMessage: 'The current map could not be captured as a valid opening view.',
		})

	if (!presentation) {
		return (
			<div className="space-y-3">
				<MapPresentationFormatNotice
					future={future}
					invalid={invalid}
					futureMessage="This Story uses a newer opening-view format. It will be preserved unchanged unless you replace or remove it here."
					invalidMessage="The stored opening view is malformed. Readers will use normal map framing until it is replaced."
				/>
				{!future && !invalid && (
					<p className="text-xs text-muted-foreground">
						No authored opening view. Readers start with the referenced Maps framed normally.
					</p>
				)}
				<div className="flex flex-wrap gap-2">
					<Button
						type="button"
						variant="outline"
						className="gap-1 rounded-none"
						onClick={() => onChange(emptyPresentation())}
					>
						<Layers3 className="h-3.5 w-3.5" />
						Start empty
					</Button>
					<Button
						type="button"
						variant="outline"
						className="gap-1 rounded-none"
						onClick={() => capturePresentation('all')}
						disabled={!captureMapPresentation}
					>
						<Camera className="h-3.5 w-3.5" />
						Use current map
					</Button>
					{(future || invalid) && (
						<Button
							type="button"
							variant="ghost"
							className="gap-1 rounded-none text-destructive"
							onClick={() => onChange(undefined)}
						>
							<Trash2 className="h-3.5 w-3.5" />
							Remove opening view
						</Button>
					)}
				</div>
				{captureError && <p className="text-xs text-destructive">{captureError}</p>}
			</div>
		)
	}

	return (
		<div className="space-y-4">
			<MapPresentationCameraControl
				presentation={presentation}
				onChange={onChange}
				onCapture={captureMapPresentation ? () => capturePresentation('camera') : undefined}
				emptyLabel="Opening camera not set"
				clearLabel="Clear"
			/>
			<MapPresentationLayersEditor
				presentation={presentation}
				authorization={authorization}
				options={options}
				onChange={onChange}
				idPrefix="story-presentation"
				renderLayerExtra={(layer) => {
					if (!isTimeMapPresentationSource(layer.source)) return null
					const timeMap = storyTimeMaps.get(layer.source)
					return (
						<div className="space-y-2 border border-primary/25 bg-primary/5 p-2">
							<div className="flex items-center gap-1.5 text-[10px] font-medium text-muted-foreground">
								<Clock className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
								<span className="truncate">
									{timeMap?.title?.trim() ? `Time Map · ${timeMap.title.trim()}` : 'Time Map layer'}
								</span>
							</div>
							<TimeMapStepSelector
								mode="presentation-layer"
								value={layer}
								timeMap={timeMap}
								onChange={(target) => {
									const next = acceptPresentationEdit(
										updatePresentationTimeMapLayerTarget(presentation, layer.id, target),
									)
									if (!next) return false
									onChange(next)
									return true
								}}
							/>
						</div>
					)
				}}
				labels={{
					sourcePlaceholder: 'Add a Map referenced in the body…',
					sourceSelect: 'Map referenced in the Story body',
					help: 'The same Map may be added more than once with different features and styling.',
					empty: 'No opening layers yet. Add one after referencing its Map in the narrative.',
					unauthorized:
						"This layer is outside the Story body's current reference scope and cannot be published.",
					hide: 'Hide layer at open',
					show: 'Show layer at open',
					moveDown: 'Move layer down',
					moveUp: 'Move layer up',
					featureIds: 'Feature ids, separated by commas or new lines',
				}}
			/>

			{parsed.status === 'valid' && parsed.issues.length > 0 && (
				<div className="border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[10px] text-foreground">
					{parsed.issues.map((issue) => `${issue.path}: ${issue.message}`).join(' ')}
				</div>
			)}
			{captureError && <p className="text-xs text-destructive">{captureError}</p>}
			<div className="flex flex-wrap justify-between gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					className="gap-1 rounded-none"
					onClick={() => capturePresentation('all')}
					disabled={!captureMapPresentation}
				>
					<Camera className="h-3.5 w-3.5" /> Replace from current map
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="gap-1 rounded-none text-destructive"
					onClick={() => onChange(undefined)}
				>
					<Trash2 className="h-3.5 w-3.5" /> Remove opening view
				</Button>
			</div>
		</div>
	)
}

export function StoryEditorPanel({
	initialStory,
	onClose,
	onSave,
	availableFeatures = [],
	captureMapPresentation,
	captureStoryView,
	onStoryViewPreviewReset,
	onStoryEditorActiveChange,
	onStoryViewActivate,
	renderStoryViewFigure,
}: StoryEditorPanelProps) {
	const currentUser = useActiveAccount()
	const mobileHeaderActionTarget = useMobilePanelHeaderActionTarget()
	const bodyEditorRef = useRef<GeoRichTextEditorRef>(null)

	const selectedDraftKey = useSyncExternalStore(
		subscribeStoryEditorOpenRequests,
		() => getStoryEditorTarget()?.draftKey ?? null,
		() => null,
	)
	const initial = useMemo(() => readInitialContent(initialStory), [initialStory, selectedDraftKey])
	// Editing a *published* Article switches the submit to "Save changes" and the
	// edit code path; a draft-backed create stays in publish mode.
	const isEditing = useMemo(() => {
		const event = initialStory?.rawEvent()
		return Boolean(event && isArticle(event))
	}, [initialStory])
	const isProposal = isEditing && currentUser?.pubkey !== initialStory?.pubkey
	const publishedContent = useMemo(() => {
		const event = initialStory?.rawEvent()
		return event && isArticle(event) ? getArticleContent(event) : undefined
	}, [initialStory])

	const [title, setTitle] = useState(initial.title)
	const [summary, setSummary] = useState(initial.summary)
	const [image, setImage] = useState(initial.image)
	const [body, setBody] = useState(initial.body)
	const [bodyTab, setBodyTab] = useState<'write' | 'preview'>(() => {
		const pending = getDraftReviewRequest()
		if (
			pending?.key === `story:${initial.draftKey}` &&
			pending.action === 'preview' &&
			pending.owner === accounts.active?.pubkey
		)
			return 'preview'
		return initial.bodyTab
	})
	const [presentation, setPresentation] = useState<unknown>(initial.presentation)
	const [taxonomy, setTaxonomy] = useState<TaxonomySelection>(initial.taxonomy)
	const suggestedHashtags = useMemo(() => collectStoreCatalogHashtags(eventStore), [])
	const previewContentRef = useRef<HTMLDivElement>(null)
	const [pendingPreviewScroll, setPendingPreviewScroll] = useState<{
		scrollTo: StoryPreviewScrollTarget
		nonce: number
	} | null>(null)
	const previewScrollNonceRef = useRef(0)
	const lastScrolledNonceRef = useRef(0)
	const localWorkspaces = useEditorStore((state) => state.workspaces)
	const localDrafts = useEditorStore((state) => state.geoEditDrafts)
	const previewFeatures = useMemo(() => {
		if ((currentUser?.pubkey ?? null) !== getCurrentPubkey()) return availableFeatures
		const mentions: GeoFeatureItem[] = []
		const seen = new Set<string>()
		for (const reference of localStoryReferences(body)) {
			const workspace = localWorkspaces[reference.workspaceId]
			const draft = localDrafts[workspace?.activeDraftId ?? '']
			if (!workspace || !draft || draft.sourceId !== workspace.sourceId) continue
			const address = localMapReference(reference.workspaceId)
			const id = `${address}${reference.featureId ? `#${reference.featureId}` : ''}`
			if (seen.has(id)) continue
			seen.add(id)
			const label = localMapPresentationLabel(
				{ workspaces: localWorkspaces, geoEditDrafts: localDrafts },
				reference.workspaceId,
			)
			const feature = reference.featureId
				? draft.features.find((item) => String(item.id) === reference.featureId)
				: undefined
			if (reference.featureId && !feature) continue
			mentions.push({
				id,
				address,
				name: feature ? String(feature.properties?.name ?? reference.featureId) : label,
				entityType: feature ? 'feature' : 'dataset',
				datasetName: label,
				...(reference.featureId ? { featureId: reference.featureId } : {}),
				...(feature?.geometry ? { geometryType: feature.geometry.type } : {}),
			})
		}
		return [...availableFeatures, ...mentions]
	}, [availableFeatures, body, currentUser?.pubkey, localDrafts, localWorkspaces])
	const [isSaving, setIsSaving] = useState(false)
	const [saveError, setSaveError] = useState<string | null>(null)
	// Controlled inputs represent absent optional strings as ''. Map unchanged
	// values back to their exact source representation; proposals do not trim or
	// otherwise normalize metadata that the body-only protocol cannot carry.
	const proposalContent: ArticleContent = {
		title: title === (publishedContent?.title ?? '') ? publishedContent?.title : title,
		summary: summary === (publishedContent?.summary ?? '') ? publishedContent?.summary : summary,
		image: image === (publishedContent?.image ?? '') ? publishedContent?.image : image,
		presentation,
		content: body,
	}
	const proposalMetadataChanged =
		isProposal &&
		getStoryProposalUnsupportedFields(publishedContent ?? {}, proposalContent).length > 0
	const submitLabel = isSaving
		? isProposal
			? 'Sending…'
			: 'Publishing…'
		: isProposal
			? 'Send proposal'
			: isEditing
				? 'Save changes'
				: 'Publish Story'
	const openingPresentation = useMemo(
		() => getUsableMapPresentation(parseMapPresentation(presentation)),
		[presentation],
	)
	const storyAuthorization = useMemo(
		() => deriveStoryPresentationAuthorization(body, { allowLocalDraftReferences: true }),
		[body],
	)
	const timeMapFilters = useMemo(
		() =>
			buildStoryTimeMapRequests(body, openingPresentation ?? undefined, storyAuthorization).map(
				(request) => request.filter,
			),
		[body, openingPresentation, storyAuthorization],
	)
	const { events: fetchedTimeMapEvents } = useTimelineWithEose(
		timeMapFilters.length > 0 ? timeMapFilters : null,
	)
	const storeTimeMapEvents = use$(() => eventStore.timeline({ kinds: [TIME_MAP_KIND] }), []) ?? []
	const storyTimeMaps = useMemo<ReadonlyMap<string, TimeMapContentV1>>(
		() => indexStoryTimeMaps([...storeTimeMapEvents, ...fetchedTimeMapEvents]).contentBySource,
		[fetchedTimeMapEvents, storeTimeMapEvents],
	)
	const viewReduction = useMemo(() => {
		const base = openingPresentation ?? { version: 1 as const, layers: [] }
		return reduceStoryMarkdownViews(base, body)
	}, [body, openingPresentation])
	const activateStoryView = (view: StoryViewBlockV1, index?: number) => {
		if (view.display === 'figure') {
			setBodyTab('preview')
			return
		}
		const snapshot =
			index === undefined
				? viewReduction.snapshots.find((entry) => entry.view.id === view.id)
				: viewReduction.snapshots[index]
		if (!snapshot) return
		const resolvedIndex = index ?? viewReduction.snapshots.indexOf(snapshot)
		onStoryViewActivate?.(snapshot, resolvedIndex, { body, draftKey: initial.draftKey })
	}
	const draftKey = initial.draftKey
	const loadedStoryRef = useRef({
		draftKey,
		eventId: initialStory?.rawEvent().id ?? null,
	})
	useEffect(() => {
		onStoryEditorActiveChange?.(draftKey, true)
		return () => onStoryEditorActiveChange?.(draftKey, false)
	}, [draftKey, onStoryEditorActiveChange])
	const draftSnapshot = useMemo(
		() => storyDraftSnapshot({ title, summary, image, body, bodyTab, presentation }),
		[title, summary, image, body, bodyTab, presentation],
	)
	const draftContentSignature = useMemo(
		() => storyContentSignature({ title, summary, image, body, presentation, taxonomy }),
		[title, summary, image, body, presentation, taxonomy],
	)
	const cleanDraftSignatureRef = useRef(storyContentSignature(initial))
	const {
		setDirty,
		persistNow,
		clearRetainedDraft,
		flushRetainedDraft,
		suppressRetainedDraftSave,
	} = useRetainedEditorDraft({
		identity: draftKey,
		snapshot: draftSnapshot,
		persist: (identity, snapshot) => {
			const retained = readStoryDraft(identity)
			const event = initialStory?.rawEvent()
			const reference = event && coordinateToNaddrReference(`${event.kind}:${event.pubkey}:${initialStory?.dTag}`)
			if (!retained && event && isArticle(event) && reference)
				writeStoryDraft(identity, { ...snapshot, publication: { reference, eventId: event.id, fingerprint: storyContentFingerprint(getArticleContent(event)) } })
			else persistStoryEditorDraft(identity, snapshot)
			writeStoryTaxonomyDraft(identity, taxonomy)
		},
		clear: (identity) => {
			clearStoryDraft(identity)
			clearStoryTaxonomyDraft(identity)
		},
	})
	const storedFormSignature = () => {
		const stored = readStoryDraft(draftKey, currentUser?.pubkey ?? null)
		const storedTaxonomy = readStoryTaxonomyDraft(draftKey, currentUser?.pubkey ?? null)
		return (
			stored &&
			storyContentSignature({
				title: stored.title ?? '',
				summary: stored.summary ?? '',
				image: stored.image ?? '',
				body: stored.content ?? '',
				presentation: stored.presentation,
				taxonomy: storedTaxonomy ?? undefined,
			})
		)
	}
	const flushPendingForm = () => {
		if (draftContentSignature === cleanDraftSignatureRef.current) return
		if (storedFormSignature() === draftContentSignature) {
			cleanDraftSignatureRef.current = draftContentSignature
			setDirty(false)
			return
		}
		setDirty(true)
		flushRetainedDraft()
		if (storedFormSignature() !== draftContentSignature) {
			setDirty(true)
			throw new Error('Pending Story input could not be saved. The AI edit was cancelled.')
		}
		cleanDraftSignatureRef.current = draftContentSignature
	}
	useEffect(
		() =>
			registerDocumentDraftForm({
				kind: 'story',
				draftKey,
				ownerPubkey: currentUser?.pubkey ?? null,
				flush: flushPendingForm,
				suppress: () => {
					suppressRetainedDraftSave()
					if (!readStoryDraft(draftKey, currentUser?.pubkey ?? null)) onClose()
				},
			}),
		[draftKey, currentUser?.pubkey, flushPendingForm, suppressRetainedDraftSave],
	)

	// Reset only for a genuinely replaced Story/revision, not a recreated Article
	// wrapper or an unrelated parent render. The mounted create slot starts from state.
	useEffect(() => {
		const previous = loadedStoryRef.current
		const eventId = initialStory?.rawEvent().id ?? null
		if (previous.draftKey === draftKey && previous.eventId === eventId) return
		loadedStoryRef.current = { draftKey, eventId }
		onStoryViewPreviewReset?.(previous.draftKey)
		const next = readInitialContent(initialStory)
		cleanDraftSignatureRef.current = storyContentSignature(next)
		setTitle(next.title)
		setSummary(next.summary)
		setImage(next.image)
		setBody(next.body)
		bodyEditorRef.current?.setContent(next.body)
		const pending = getDraftReviewRequest()
		setBodyTab(
			pending?.key === `story:${next.draftKey}` &&
				pending.action === 'preview' &&
				pending.owner === accounts.active?.pubkey
				? 'preview'
				: next.bodyTab,
		)
		setPresentation(next.presentation)
		setTaxonomy(next.taxonomy)
		setSaveError(null)
	}, [draftKey, initialStory, onStoryViewPreviewReset])

	// Chat seam (storyEditorBridge): re-run pre-fill when AI writes either the
	// new-story slot or the d-tag slot of the published Story already being edited.
	useEffect(() => {
		return subscribeStoryEditorOpenRequests(() => {
			const request = getStoryEditorOpenRequest()
			if (initialStory) {
				if (
					request?.mode !== 'edit' ||
					request.story?.dTag !== initialStory.dTag ||
					request.story?.pubkey !== initialStory.pubkey
				) {
					return
				}
			} else if (request?.mode !== 'create') {
				return
			}
			const next = readInitialContent(initialStory)
			const sameDraft = loadedStoryRef.current.draftKey === next.draftKey
			onStoryViewPreviewReset?.(next.draftKey)
			cleanDraftSignatureRef.current = storyContentSignature(next)
			setTitle(next.title)
			setSummary(next.summary)
			setImage(next.image)
			setBody(next.body)
			bodyEditorRef.current?.setContent(next.body)
			if (!sameDraft || readStoryDraft(next.draftKey)?.bodyTab) setBodyTab(next.bodyTab)
			setPresentation(next.presentation)
			setTaxonomy(next.taxonomy)
			setSaveError(null)
		})
	}, [initialStory, onStoryViewPreviewReset])

	useEffect(() => {
		setDirty(draftContentSignature !== cleanDraftSignatureRef.current)
	}, [draftContentSignature, setDirty])
	useEffect(() => {
		if (draftContentSignature === cleanDraftSignatureRef.current) return
		// Keep the chat's publication status in sync while this form is mounted.
		const timer = setTimeout(() => {
			try {
				flushPendingForm()
			} catch {
				setSaveError("Couldn't save your draft locally. Your text is still here.")
			}
		}, 250)
		return () => clearTimeout(timer)
	}, [draftKey, draftContentSignature, flushPendingForm])

	const handleSaveDraft = () => {
		setSaveError(null)
		try {
			persistNow()
			cleanDraftSignatureRef.current = draftContentSignature
		} catch {
			setSaveError("Couldn't save your draft locally. Your text is still here — try again.")
		}
	}

	const handleDiscardDraft = () => {
		const discardedTaxonomy =
			isProposal && initialStory
				? normalizeTaxonomySelection({
						topics: initialStory.topics,
						regions: initialStory.regions,
						hashtags: initialStory.hashtags,
					})
				: EMPTY_TAXONOMY_SELECTION
		const discarded = storyDraftSnapshot({
			title: isProposal ? (publishedContent?.title ?? '') : '',
			summary: isProposal ? (publishedContent?.summary ?? '') : '',
			image: isProposal ? (publishedContent?.image ?? '') : '',
			body: '',
			bodyTab: 'write',
			presentation: isProposal ? publishedContent?.presentation : undefined,
		})
		cleanDraftSignatureRef.current = storyContentSignature({
			title: discarded.title,
			summary: discarded.summary,
			image: discarded.image,
			body: discarded.content,
			presentation: discarded.presentation,
			taxonomy: discardedTaxonomy,
		})
		clearRetainedDraft()
		onStoryViewPreviewReset?.(draftKey)
		void removeDraftEditingAccess({ kind: 'story', draftKey, title }, accounts.active?.pubkey)
		setTitle(discarded.title)
		setSummary(discarded.summary)
		setImage(discarded.image)
		setBody('')
		bodyEditorRef.current?.setContent('')
		setBodyTab('write')
		setPresentation(discarded.presentation)
		setTaxonomy(discardedTaxonomy)
	}
	useEffect(
		() =>
			registerStoryDraftDiscard(draftKey, () => {
				handleDiscardDraft()
				onClose()
			}),
		[draftKey, handleDiscardDraft, onClose],
	)
	const publishRef = useDraftPublishReview(`story:${draftKey}`)
	useEffect(
		() =>
			registerStoryPublicationEditor(draftKey, {
				flush: flushPendingForm,
				published: clearRetainedDraft,
				resolvedBody: (resolved, resolvedPresentation) => {
					// The publisher validates again before signing. Commit the resolved
					// body now so its flush callback cannot overwrite it with stale state.
					flushSync(() => {
						setBody(resolved)
						setPresentation(resolvedPresentation)
					})
					bodyEditorRef.current?.setContent(resolved)
				},
			}),
		[draftKey, flushPendingForm, clearRetainedDraft],
	)
	useEffect(() => {
		const preview = () => {
			const request = getDraftReviewRequest()
			if (
				request?.key !== `story:${draftKey}` ||
				request.action !== 'preview' ||
				request.owner !== accounts.active?.pubkey
			)
				return
			clearDraftReview(request)
			setBodyTab('preview')
			previewScrollNonceRef.current += 1
			setPendingPreviewScroll({
				scrollTo: request.scrollTo ?? 'preview',
				nonce: previewScrollNonceRef.current,
			})
		}
		preview()
		return subscribeDraftReview(preview)
	}, [draftKey])
	useEffect(() => {
		if (!pendingPreviewScroll || bodyTab !== 'preview') return
		if (lastScrolledNonceRef.current === pendingPreviewScroll.nonce) return
		const target = previewContentRef.current
		if (!target) return
		lastScrolledNonceRef.current = pendingPreviewScroll.nonce
		const { scrollTo } = pendingPreviewScroll
		scrollStoryPreviewContainer(target, scrollTo)
		let rafId: number | null = null
		if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
			rafId = window.requestAnimationFrame(() => {
				rafId = null
				if (previewContentRef.current)
					scrollStoryPreviewContainer(previewContentRef.current, scrollTo)
			})
		}
		return () => {
			if (rafId !== null && typeof window !== 'undefined') window.cancelAnimationFrame(rafId)
		}
	}, [bodyTab, pendingPreviewScroll])
	const restoreProposalMetadata = () => {
		setTitle(publishedContent?.title ?? '')
		setSummary(publishedContent?.summary ?? '')
		setImage(publishedContent?.image ?? '')
		setPresentation(publishedContent?.presentation)
		setTaxonomy(
			initialStory
				? normalizeTaxonomySelection({
						topics: initialStory.topics,
						regions: initialStory.regions,
						hashtags: initialStory.hashtags,
					})
				: EMPTY_TAXONOMY_SELECTION,
		)
		setSaveError(null)
		onStoryViewPreviewReset?.(draftKey)
	}

	const handleSave = async () => {
		if (!currentUser) return
		setSaveError(null)
		toast.dismiss('story-publish-error')

		if (!isProposal && !title.trim()) {
			setSaveError('A title is required to publish.')
			return
		}
		if (!body.trim()) {
			setSaveError(
				isProposal
					? 'Add some narrative before proposing your edit.'
					: 'Add some narrative before publishing.',
			)
			return
		}
		if (proposalMetadataChanged) {
			setSaveError(
				'This saved draft changes cover details or the opening view, which proposals cannot carry. Restore the original cover and opening view to send your narrative changes.',
			)
			return
		}

		setIsSaving(true)
		try {
			if (!isProposal) {
				const storyReference = initialStory?.dTag
					? (coordinateToNaddrReference(
							`${initialStory.kind}:${initialStory.pubkey}:${initialStory.dTag}`,
						) ?? undefined)
					: undefined
				await publishSavedStory(
					{ kind: 'story', draftKey, title, storyReference },
					{ taxonomy: normalizeTaxonomySelection(taxonomy) },
				)
				toast.success('Story published. Further edits stay in your draft.')
				return
			}
			const signer = accounts.signer
			if (!signer) throw new Error('No active account')
			const ownerPubkey = currentUser.pubkey
			persistNow()
			let expectedDraft = JSON.stringify(readStoryDraft(draftKey, ownerPubkey))

			const content: ArticleContent = { ...proposalContent }

			// Only explicit LOCAL dependencies need publishing. An ordinary public
			// reference never publishes the visible editor's unrelated changes.
			content.content = await resolveLocalStoryDependencies(content.content ?? '', {
				storyDraftKey: draftKey,
				storyTitle: title,
				onProgress: (resolvedBody, _completed, _total, resolved) => {
					if (resolved)
						content.presentation = resolveLocalMapPresentationSource(
							content.presentation,
							resolved.workspaceId,
							resolved.published.datasetCoordinate,
						)
					if (JSON.stringify(readStoryDraft(draftKey, ownerPubkey)) !== expectedDraft)
						throw new Error(
							'This Story draft changed while publishing its Maps. The published Maps remain available; review your draft before retrying.',
						)
					writeStoryDraft(
						draftKey,
						{ ...draftSnapshot, content: resolvedBody, presentation: content.presentation },
						ownerPubkey,
					)
					expectedDraft = JSON.stringify(readStoryDraft(draftKey, ownerPubkey))
					setPresentation(content.presentation)
					setBody(resolvedBody)
					bodyEditorRef.current?.setContent(resolvedBody)
				},
			})
			if (
				accounts.active?.pubkey !== ownerPubkey ||
				JSON.stringify(readStoryDraft(draftKey, ownerPubkey)) !== expectedDraft
			)
				throw new Error(
					'The account or Story draft changed. Nothing further was published; review and retry.',
				)

			const editedEvent = initialStory?.rawEvent()
			if (isProposal && initialStory && editedEvent && isArticle(editedEvent)) {
				// Existing Story proposals carry only Markdown. Both the UI guard and
				// service reject unsupported metadata changes instead of dropping them.
				await proposeStoryEdit(editedEvent, content, signer)
				clearRetainedDraft()
				onStoryViewPreviewReset?.(draftKey)
				toast.success('Edit proposed — the author will see it for review.')
				onSave(initialStory)
				return
			}
			throw new Error('The original Story is unavailable. Reopen it before proposing changes.')
		} catch (error) {
			const message = publishFailureMessage(
				isProposal ? 'send this Story proposal' : 'publish this Story',
				error,
				submitLabel,
			)
			setSaveError(message)
			toast.error(message, { id: 'story-publish-error', duration: 10_000 })
		} finally {
			setIsSaving(false)
		}
	}

	const coverDetails = (
		<EntityPanelSurface tone="context" className="space-y-3">
			<EntityPanelSectionHeader
				eyebrow="Story"
				title="Cover details"
				description="Title and summary appear on the story card and social previews."
			/>
			<div className="space-y-2">
				<Label htmlFor="story-title">Title</Label>
				<Input
					id="story-title"
					value={title}
					readOnly={isProposal}
					onChange={(event) => setTitle(event.target.value)}
					placeholder="Roman ruins in Carinthia"
					className="rounded-none"
				/>
			</div>
			<div className="space-y-2">
				<Label htmlFor="story-summary">Summary</Label>
				<Textarea
					id="story-summary"
					value={summary}
					readOnly={isProposal}
					onChange={(event) => setSummary(event.target.value)}
					placeholder="A one-line summary readers see on the story card."
					rows={2}
					className="rounded-none"
				/>
			</div>
			<div className="space-y-2">
				<Label>Cover image</Label>
				<p className="text-[11px] text-muted-foreground">
					Optional — shown on the story card and social previews.
				</p>
				{image.trim() ? (
					<AspectRatio ratio={16 / 9} className="overflow-hidden border border-border bg-muted">
						<img
							src={image}
							alt="Story cover"
							className="h-full w-full object-cover"
							onError={(event) => {
								event.currentTarget.style.display = 'none'
							}}
						/>
					</AspectRatio>
				) : null}
				<div className="flex items-center gap-2">
					<Input
						value={image}
						aria-label="Cover image URL"
						readOnly={isProposal}
						onChange={(event) => setImage(event.target.value)}
						placeholder="https://..."
						className="rounded-none"
					/>
					<BlossomUploaderButton
						currentUrl={image}
						disabled={isProposal}
						onUploaded={({ url }) => setImage(url)}
						buttonLabel="Blossom"
						className="rounded-none"
					/>
				</div>
			</div>
			<div className="border-t border-border pt-3">
				<EntityTaxonomyPicker
					value={taxonomy}
					onChange={setTaxonomy}
					suggestedHashtags={suggestedHashtags}
					existingCategories={initialStory?.labels}
					disabled={isSaving || isProposal}
					idPrefix="story-taxonomy"
				/>
			</div>
		</EntityPanelSurface>
	)
	const openingView = (
		<EntityPanelSurface tone="neutral" className="space-y-3">
			<EntityPanelSectionHeader
				eyebrow="Map presentation"
				title="Opening view"
				description="Choose ordered Map instances, feature subsets, styling, and the camera readers see first. View blocks in the narrative change this state later."
			/>
			{isProposal && (
				<p className="text-xs text-muted-foreground">
					Opening view is read-only in proposals. You can change its existing layers and camera
					within the narrative's inline views.
				</p>
			)}
			<fieldset disabled={isProposal} className="min-w-0">
				<legend className="sr-only">Opening view settings</legend>
				<StoryPresentationEditor
					value={presentation}
					body={body}
					availableFeatures={availableFeatures}
					storyTimeMaps={storyTimeMaps}
					onChange={setPresentation}
					captureMapPresentation={captureMapPresentation}
				/>
			</fieldset>
		</EntityPanelSurface>
	)

	return (
		<EntityPanelShell
			title={isProposal ? 'Propose a Story edit' : isEditing ? 'Edit Story' : 'New Story'}
		>
			<MobilePanelHeaderActions>
				<div className="flex items-center gap-1">
					<Button type="button" variant="ghost" size="sm" onClick={onClose}>
						Cancel
					</Button>
					<Button
						ref={mobileHeaderActionTarget ? publishRef : undefined}
						type="button"
						size="sm"
						onClick={handleSave}
						disabled={isSaving || !currentUser}
					>
						{submitLabel}
					</Button>
				</div>
			</MobilePanelHeaderActions>
			<fieldset disabled={isSaving} className="min-w-0 space-y-3">
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={() => {
						persistNow()
						const storyReference = initialStory?.dTag
							? (coordinateToNaddrReference(
									`${initialStory.kind}:${initialStory.pubkey}:${initialStory.dTag}`,
								) ?? undefined)
							: undefined
						addTargetToActiveThread({
							id: `story:${draftKey}`,
							kind: 'story',
							draftKey,
							title: title.trim() || 'Untitled Story',
							intent: isProposal ? 'propose' : isEditing ? 'edit' : 'create',
							storyReference,
						})
						navigateToRoute('/ask')
					}}
				>
					<MessageSquare className="size-3.5" /> Edit this Story with AI
				</Button>
				{isProposal ? (
					<div className="space-y-2 border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
						<p>
							Suggest changes to the narrative and inline map views. The author can accept or
							decline your proposal. Cover details and the opening view are read-only because
							proposals carry only the narrative.
						</p>
						{!currentUser ? (
							<p>Sign in to send a proposal. You can still save a local draft.</p>
						) : null}
						{proposalMetadataChanged ? (
							<div className="space-y-2 text-destructive">
								<p>
									This saved draft contains cover or opening-view changes that cannot be proposed.
									They are preserved here until you explicitly restore the original; your narrative
									will stay.
								</p>
								<Button
									type="button"
									variant="outline"
									size="sm"
									className="h-auto whitespace-normal rounded-none text-left"
									onClick={restoreProposalMetadata}
								>
									Restore original cover and opening view
								</Button>
							</div>
						) : null}
					</div>
				) : null}
				{!isProposal && coverDetails}

				<EntityPanelSurface tone="neutral" className="space-y-3">
					<EntityPanelSectionHeader
						eyebrow="Narrative"
						title="Write your story"
						description="Type $ to reference a Map or feature. Place the cursor in your prose, then use View in the toolbar to insert a map cue or figure."
					/>
					{body.includes('earthly-draft:') && (
						<p className="text-xs text-muted-foreground">
							This story includes local Map references. When you publish, you’ll be asked to publish
							each required Map and replace its draft reference with a public link. Cancelling keeps
							your Story draft and any completed links. Local Maps can also appear in opening views
							and inline map figures while you author the Story.
						</p>
					)}
					<Tabs
						value={bodyTab}
						onValueChange={(value) => setBodyTab(value as 'write' | 'preview')}
						className="space-y-3"
					>
						<TabsList className="h-8 w-full justify-start rounded-none border-b border-border bg-transparent p-0">
							<TabsTrigger
								value="write"
								className="h-8 rounded-none border-b-2 border-transparent px-2 text-xs data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
							>
								Write
							</TabsTrigger>
							<TabsTrigger
								value="preview"
								className="h-8 rounded-none border-b-2 border-transparent px-2 text-xs data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:shadow-none"
							>
								Preview
							</TabsTrigger>
						</TabsList>

						<TabsContent value="write" className="mt-0">
							<GeoRichTextEditor
								ref={bodyEditorRef}
								autoFocus={isProposal}
								initialValue={body}
								disabled={isSaving}
								onChange={setBody}
								availableFeatures={availableFeatures}
								placeholder={`Start writing…
Type $ to reference a Map, Time Map, feature, OSM element, or coordinate.`}
								rows={12}
								className="min-h-[320px] w-full"
								enableStoryViews
								storyViewLayers={openingPresentation?.layers}
								storyViewTimeMaps={storyTimeMaps}
								captureStoryView={captureStoryView}
								onStoryViewActivate={(view) => activateStoryView(view)}
							/>
						</TabsContent>

						<TabsContent value="preview" className="mt-0">
							{/* Preview renders ONLY through the sanitized RichContentRenderer,
						    exactly as readers see it — never raw HTML (T-10-04). */}
							<div ref={previewContentRef} data-story-preview-content="true">
								<RichContentRenderer
									content={body}
									availableFeatures={previewFeatures}
									emptyState="Nothing to preview yet — switch to Write and add some narrative."
									className="min-h-[160px]"
									onStoryViewActivate={(view, index) => activateStoryView(view, index)}
									renderStoryViewFigure={
										renderStoryViewFigure
											? (_view, index) => {
													const snapshot = viewReduction.snapshots[index]
													return snapshot
														? renderStoryViewFigure(snapshot, index, { body, draftKey })
														: null
												}
											: undefined
									}
								/>
							</div>
						</TabsContent>
					</Tabs>
				</EntityPanelSurface>

				{isProposal ? (
					<details className="border border-border p-3 text-xs text-muted-foreground">
						<summary className="cursor-pointer font-medium">
							Cover and opening view · read-only
						</summary>
						<div className="mt-3 space-y-3">
							{coverDetails}
							{openingView}
						</div>
					</details>
				) : (
					openingView
				)}

				<EntityPanelSurface tone="neutral" className="space-y-2">
					{saveError && <p className="text-xs text-destructive">{saveError}</p>}
					<div className="flex flex-wrap items-center justify-end gap-2">
						<AlertDialog>
							<AlertDialogTrigger asChild>
								<Button variant="ghost" className="rounded-none text-destructive">
									Discard draft
								</Button>
							</AlertDialogTrigger>
							<AlertDialogContent>
								<AlertDialogHeader>
									<AlertDialogTitle>Discard this draft?</AlertDialogTitle>
									<AlertDialogDescription>
										Your unpublished changes will be lost. This can't be undone.
									</AlertDialogDescription>
								</AlertDialogHeader>
								<AlertDialogFooter>
									<AlertDialogCancel>Keep editing</AlertDialogCancel>
									<AlertDialogAction
										onClick={handleDiscardDraft}
										className="bg-destructive text-destructive-foreground"
									>
										Discard
									</AlertDialogAction>
								</AlertDialogFooter>
							</AlertDialogContent>
						</AlertDialog>
						<Button variant="outline" onClick={handleSaveDraft} className="rounded-none">
							Save draft
						</Button>
						{!mobileHeaderActionTarget ? (
							<>
								<Button variant="outline" onClick={onClose} className="rounded-none">
									Cancel
								</Button>
								<Button
									onClick={handleSave}
									ref={publishRef}
									disabled={isSaving || !currentUser}
									className="rounded-none bg-primary text-primary-foreground"
								>
									{submitLabel}
								</Button>
							</>
						) : null}
					</div>
				</EntityPanelSurface>
			</fieldset>
		</EntityPanelShell>
	)
}
