import { castEvent } from 'applesauce-core/casts'
import { useActiveAccount } from 'applesauce-react/hooks'
import {
	ArrowDown,
	ArrowUp,
	Camera,
	Check,
	GitPullRequest,
	Layers3,
	Loader2,
	MapPinPlus,
	Plus,
	Save,
	Trash2,
	Video,
	X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useGeoDatasets } from '@/lib/hooks/useGeoDatasets'
import {
	MAP_PRESENTATION_VERSION,
	type MapPresentationCameraV1,
	type MapPresentationLayerV1,
	type MapPresentationSource,
} from '@/lib/map-presentation'
import { accounts, eventStore, publish } from '@/lib/nostr'
import { generateShortDTag } from '@/lib/nostr/dTag'
import { GeoDataset, GeoDatasetFactory, type GeoBoundingBox } from '@/lib/nostr/geo-event'
import { GeoProposalFactory } from '@/lib/nostr/geo-proposal'
import { GEO_EVENT_KIND, TIME_MAP_KIND } from '@/lib/nostr/kinds'
import { MODEL_VERSION } from '@/lib/nostr/modelVersion'
import {
	EARTHLY_TOPIC_VOCAB,
	normalizeHashtag,
	normalizeIsoCountryCode,
} from '@/lib/nostr/tags'
import {
	compareTemporalKeys,
	formatTemporalRange,
	isValidTemporalKey,
	sortTimeMapSteps,
	TIME_MAP_CONTENT_VERSION,
	TimeMap,
	TimeMapFactory,
	type TimeMapContentV1,
	type TimeMapLanding,
	type TimeMapStepV1,
} from '@/lib/nostr/time-map'
import { cn } from '@/lib/utils'

export interface EditableTimeMapStep {
	readonly key: string
	id: string
	at: string
	end: string
	label: string
	layerSources: string[]
	camera?: MapPresentationCameraV1
	content: string
}

export interface StepValidationErrors {
	id?: string
	at?: string
	end?: string
}

export interface TimeMapEditorValidationResult {
	readonly titleError?: string
	readonly proposalDescriptionError?: string
	readonly stepErrors: Readonly<Record<string, StepValidationErrors>>
	readonly firstErrorElementId?: string
	readonly valid: boolean
}

const STEP_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u

function makeStepKey(): string {
	return `step-row-${Math.random().toString(36).slice(2, 10)}`
}

function slugifyStepId(raw: string, fallbackIndex: number): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/gu, '-')
		.replace(/^-+|-+$/gu, '')
		.slice(0, 64)
	if (cleaned && STEP_ID_PATTERN.test(cleaned)) return cleaned
	return `step-${fallbackIndex + 1}`
}

function toLayerSource(dataset: GeoDataset): MapPresentationSource | null {
	if (!dataset.pubkey || !dataset.dTag) return null
	return `${GEO_EVENT_KIND}:${dataset.pubkey}:${dataset.dTag}`
}

function datasetDisplayTitle(dataset: GeoDataset): string {
	const collection = dataset.featureCollection as { name?: string; properties?: { name?: string } }
	return (
		collection?.name?.trim() ||
		collection?.properties?.name?.trim() ||
		dataset.dTag ||
		dataset.id.slice(0, 12)
	)
}

function mergeBboxes(boxes: readonly (GeoBoundingBox | undefined)[]): GeoBoundingBox | undefined {
	const defined = boxes.filter((box): box is GeoBoundingBox => Boolean(box))
	if (defined.length === 0) return undefined
	return [
		Math.min(...defined.map((b) => b[0])),
		Math.min(...defined.map((b) => b[1])),
		Math.max(...defined.map((b) => b[2])),
		Math.max(...defined.map((b) => b[3])),
	]
}

/**
 * Pure validator for Time Map editor fields (Title, EDTF `at`, optional `end >= at`,
 * unique stable step IDs, and proposal summary when proposing changes).
 */
export function validateTimeMapEditorDraft(params: {
	readonly title: string
	readonly steps: readonly EditableTimeMapStep[]
	readonly isProposalMode?: boolean
	readonly proposalDescription?: string
	readonly idPrefix?: string
}): TimeMapEditorValidationResult {
	const prefix = params.idPrefix ?? 'tm-editor'
	const titleError = params.title.trim().length === 0 ? 'Error: Enter a Time Map title.' : undefined
	const proposalDescriptionError =
		params.isProposalMode && !(params.proposalDescription ?? '').trim()
			? 'Error: Describe the proposed changes.'
			: undefined

	const stepErrors: Record<string, StepValidationErrors> = {}
	const seenIds = new Set<string>()
	let firstErrorElementId: string | undefined = titleError
		? `${prefix}-title`
		: proposalDescriptionError
			? `${prefix}-proposal-desc`
			: undefined

	for (const step of params.steps) {
		const errs: StepValidationErrors = {}
		const trimmedId = step.id.trim()
		if (!trimmedId || !STEP_ID_PATTERN.test(trimmedId)) {
			errs.id = 'Error: Step ID must start with a letter or digit and use only letters, digits, ., _, or -.'
			firstErrorElementId ??= `${prefix}-step-${step.key}-id`
		} else if (seenIds.has(trimmedId)) {
			errs.id = `Error: Duplicate step ID "${trimmedId}". Each step needs a unique ID.`
			firstErrorElementId ??= `${prefix}-step-${step.key}-id`
		} else {
			seenIds.add(trimmedId)
		}

		const trimmedAt = step.at.trim()
		if (!trimmedAt) {
			errs.at =
				'Error: Enter a start timestamp (YYYY, YYYY-MM, YYYY-MM-DD, or YYYY-MM-DDTHH:MMZ; e.g. 2026-12-27 or -0044-03-15).'
			firstErrorElementId ??= `${prefix}-step-${step.key}-at`
		} else if (!isValidTemporalKey(trimmedAt)) {
			errs.at =
				'Error: Invalid EDTF timestamp. Use YYYY, YYYY-MM, YYYY-MM-DD, or YYYY-MM-DDTHH:MMZ (e.g. 2026-12-27 or -0044-03-15).'
			firstErrorElementId ??= `${prefix}-step-${step.key}-at`
		}

		const trimmedEnd = step.end.trim()
		if (trimmedEnd) {
			if (!isValidTemporalKey(trimmedEnd)) {
				errs.end =
					'Error: Invalid end timestamp. Use YYYY, YYYY-MM, YYYY-MM-DD, or YYYY-MM-DDTHH:MMZ.'
				firstErrorElementId ??= `${prefix}-step-${step.key}-end`
			} else if (isValidTemporalKey(trimmedAt) && compareTemporalKeys(trimmedAt, trimmedEnd) > 0) {
				errs.end = 'Error: End timestamp must be on or after the start timestamp.'
				firstErrorElementId ??= `${prefix}-step-${step.key}-end`
			}
		}

		if (errs.id || errs.at || errs.end) {
			stepErrors[step.key] = errs
		}
	}

	return {
		...(titleError ? { titleError } : {}),
		...(proposalDescriptionError ? { proposalDescriptionError } : {}),
		stepErrors,
		...(firstErrorElementId ? { firstErrorElementId } : {}),
		valid: !titleError && !proposalDescriptionError && Object.keys(stepErrors).length === 0,
	}
}

export interface TimeMapEditorPanelProps {
	/** Existing Time Map when editing or proposing changes; `null` when creating a new Time Map. */
	readonly timeMap: TimeMap | null
	/** Optional live camera reader so authors can capture the current map view into a step. */
	readonly onCaptureCamera?: () => MapPresentationCameraV1 | null
	readonly onCancel: () => void
	readonly onPublished: (timeMap: TimeMap) => void
	readonly onProposalSubmitted?: () => void
	readonly className?: string
}

/**
 * Authoring panel for creating/editing kind-37528 Time Maps and submitting
 * kind-37519 Edit Proposals when editing someone else's Time Map.
 *
 * Follows modern form accessibility: explicit `<label htmlFor>`, post-interaction
 * (`blur`/submit) validation with immediate clear on `input`, `aria-invalid`,
 * dynamic `aria-describedby` error linking, and a single polite live announcer.
 */
export function TimeMapEditorPanel({
	timeMap,
	onCaptureCamera,
	onCancel,
	onPublished,
	onProposalSubmitted,
	className,
}: TimeMapEditorPanelProps) {
	const currentUser = useActiveAccount()
	const formId = useId().replace(/:/gu, '')
	const { events: availableDatasets } = useGeoDatasets([{}])

	const isEditingExisting = Boolean(timeMap)
	const isOwner = Boolean(!timeMap || (currentUser?.pubkey && currentUser.pubkey === timeMap.pubkey))
	const isProposalMode = Boolean(timeMap && !isOwner)

	const [title, setTitle] = useState(() => timeMap?.title ?? '')
	const [summary, setSummary] = useState(() => timeMap?.summary ?? '')
	const [image, setImage] = useState(() => timeMap?.image ?? '')
	const [slug, setSlug] = useState(() => timeMap?.slug ?? '')
	const [defaultLanding, setDefaultLanding] = useState<TimeMapLanding>(
		() => timeMap?.defaultLanding ?? 'latest',
	)
	const [topics, setTopics] = useState<string[]>(() => timeMap?.topics ?? [])
	const [regions, setRegions] = useState<string[]>(() => timeMap?.regions ?? [])
	const [regionInput, setRegionInput] = useState('')
	const [hashtags, setHashtags] = useState<string[]>(() => timeMap?.hashtags ?? [])
	const [hashtagInput, setHashtagInput] = useState('')
	const [baseLayerSources, setBaseLayerSources] = useState<string[]>(() =>
		(timeMap?.baseLayers ?? [])
			.map((layer) => (typeof layer.source === 'string' ? layer.source : ''))
			.filter(Boolean),
	)
	const [autoTagSnapshots, setAutoTagSnapshots] = useState(true)
	const [proposalDescription, setProposalDescription] = useState('')
	const [steps, setSteps] = useState<EditableTimeMapStep[]>(() => {
		if (timeMap && timeMap.steps.length > 0) {
			return timeMap.steps.map((step) => ({
				key: makeStepKey(),
				id: step.id,
				at: step.at,
				end: step.end ?? '',
				label: step.label ?? '',
				layerSources: step.layers
					.map((layer) => (typeof layer.source === 'string' ? layer.source : ''))
					.filter(Boolean),
				camera: step.camera,
				content: step.content,
			}))
		}
		return [
			{
				key: makeStepKey(),
				id: 'step-1',
				at: new Date().toISOString().slice(0, 10),
				end: '',
				label: '',
				layerSources: [],
				content: '',
			},
		]
	})

	// Track which fields have been blurred or submitted (validate on blur/submit, clear on input).
	const [touchedFields, setTouchedFields] = useState<ReadonlySet<string>>(() => new Set())
	const [hasSubmitted, setHasSubmitted] = useState(false)
	const [liveErrorAnnouncement, setLiveErrorAnnouncement] = useState('')
	const [isSaving, setIsSaving] = useState(false)
	const [creatingSnapshotForKey, setCreatingSnapshotForKey] = useState<string | null>(null)
	const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	useEffect(
		() => () => {
			if (announceTimerRef.current) clearTimeout(announceTimerRef.current)
		},
		[],
	)

	const validation = useMemo(
		() =>
			validateTimeMapEditorDraft({
				title,
				steps,
				isProposalMode,
				proposalDescription,
				idPrefix: formId,
			}),
		[formId, isProposalMode, proposalDescription, steps, title],
	)

	const announceFieldError = useCallback((label: string, message: string | undefined) => {
		if (announceTimerRef.current) clearTimeout(announceTimerRef.current)
		if (!message) {
			setLiveErrorAnnouncement('')
			return
		}
		setLiveErrorAnnouncement('')
		announceTimerRef.current = setTimeout(() => {
			setLiveErrorAnnouncement(`${label}: ${message}`)
		}, 500)
	}, [])

	const markTouched = useCallback(
		(fieldKey: string, label: string, currentError?: string) => {
			setTouchedFields((prev) => {
				if (prev.has(fieldKey)) return prev
				const next = new Set(prev)
				next.add(fieldKey)
				return next
			})
			announceFieldError(label, currentError)
		},
		[announceFieldError],
	)

	const showFieldError = useCallback(
		(fieldKey: string) => hasSubmitted || touchedFields.has(fieldKey),
		[hasSubmitted, touchedFields],
	)

	const datasetsByCoordinate = useMemo(() => {
		const map = new Map<string, GeoDataset>()
		for (const dataset of availableDatasets) {
			const source = toLayerSource(dataset)
			if (source) map.set(source, dataset)
		}
		return map
	}, [availableDatasets])

	const toggleTopic = (topic: string) => {
		setTopics((prev) =>
			prev.includes(topic) ? prev.filter((item) => item !== topic) : [...prev, topic],
		)
	}

	const addRegion = () => {
		const normalized = normalizeIsoCountryCode(regionInput)
		if (!normalized) {
			toast.error('Enter a 2-letter ISO-3166-1 country code (e.g. CU, US, DE).')
			return
		}
		setRegions((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]))
		setRegionInput('')
	}

	const addHashtag = () => {
		const normalized = normalizeHashtag(hashtagInput)
		if (!normalized) return
		const controlledOverlap =
			topics.includes(normalized) ||
			regions.some((r) => r.toLowerCase() === normalized) ||
			normalized === 'snapshot'
		if (controlledOverlap) {
			toast.info(`"${normalized}" is already covered by a structured topic/region facet.`)
			setHashtagInput('')
			return
		}
		setHashtags((prev) => (prev.includes(normalized) ? prev : [...prev, normalized]))
		setHashtagInput('')
	}

	const updateStep = (key: string, patch: Partial<EditableTimeMapStep>) => {
		setSteps((prev) => prev.map((step) => (step.key === key ? { ...step, ...patch } : step)))
	}

	const addStep = () => {
		setSteps((prev) => {
			const nextIdx = prev.length + 1
			const lastAt = prev[prev.length - 1]?.at
			return [
				...prev,
				{
					key: makeStepKey(),
					id: `step-${nextIdx}`,
					at: lastAt && isValidTemporalKey(lastAt) ? lastAt : new Date().toISOString().slice(0, 10),
					end: '',
					label: '',
					layerSources: [],
					content: '',
				},
			]
		})
	}

	const removeStep = (key: string) => {
		setSteps((prev) => prev.filter((step) => step.key !== key))
	}

	const moveStep = (index: number, direction: -1 | 1) => {
		const targetIndex = index + direction
		setSteps((prev) => {
			if (targetIndex < 0 || targetIndex >= prev.length) return prev
			const next = [...prev]
			const [moved] = next.splice(index, 1)
			if (!moved) return prev
			next.splice(targetIndex, 0, moved)
			return next
		})
	}

	const handleCreateEmptySnapshot = async (step: EditableTimeMapStep) => {
		const signer = accounts.signer
		if (!signer || !currentUser?.pubkey) {
			toast.error('Log in to create a snapshot Map.')
			return
		}
		setCreatingSnapshotForKey(step.key)
		try {
			const stepDate = formatTemporalRange(step.at, step.end)
			const snapshotName = `${title.trim() || 'Time Map'} — ${step.label.trim() || stepDate || step.id}`
			const parentDTag = timeMap?.dTag ?? (slug.trim() || undefined)
			const parentAddress =
				parentDTag && currentUser.pubkey
					? `${TIME_MAP_KIND}:${currentUser.pubkey}:${parentDTag}`
					: undefined

			const fc = {
				type: 'FeatureCollection' as const,
				name: snapshotName,
				properties: { name: snapshotName },
				features: [],
			}
			let factory = GeoDatasetFactory.create(fc)
				.topics(topics)
				.regions(regions)
				.roles(['snapshot'])
				.hashtags(hashtags)
				.withDerivedMetadata()

			if (parentAddress) {
				factory = factory.modifyPublicTags((tags: string[][]) => [
					...tags.filter((t) => !(t[0] === 'a' && t[1] === parentAddress)),
					['a', parentAddress],
				])
			}

			const signed = await factory.sign(signer)
			await publish(signed, { routing: 'outbox' })
			const created = castEvent(signed, GeoDataset, eventStore)
			const source = toLayerSource(created)
			if (source) {
				updateStep(step.key, {
					layerSources: step.layerSources.includes(source)
						? step.layerSources
						: [...step.layerSources, source],
				})
				toast.success(`Created snapshot Map "${snapshotName}"`)
			}
		} catch (error) {
			console.error('Failed to create snapshot Map:', error)
			toast.error(error instanceof Error ? error.message : 'Failed to create snapshot Map')
		} finally {
			setCreatingSnapshotForKey(null)
		}
	}

	const buildContentPayload = (): TimeMapContentV1 => {
		const baseLayers: MapPresentationLayerV1[] = baseLayerSources.map((source, index) => ({
			id: `base-${index + 1}`,
			source: source as MapPresentationSource,
			visible: true,
			opacityMultiplier: 1,
		}))

		const normalizedSteps: TimeMapStepV1[] = sortTimeMapSteps(
			steps.map((step, index) => ({
				id: step.id.trim() || slugifyStepId(step.label || step.at, index),
				at: step.at.trim(),
				...(step.end.trim() ? { end: step.end.trim() } : {}),
				...(step.label.trim() ? { label: step.label.trim() } : {}),
				layers: step.layerSources.map((source, layerIdx) => ({
					id: `layer-${layerIdx + 1}`,
					source: source as MapPresentationSource,
					visible: true,
					opacityMultiplier: 1,
				})),
				...(step.camera ? { camera: step.camera } : {}),
				content: step.content,
			})),
		)

		return {
			modelVersion: MODEL_VERSION,
			version: TIME_MAP_CONTENT_VERSION,
			title: title.trim(),
			...(summary.trim() ? { summary: summary.trim() } : {}),
			...(image.trim() ? { image: image.trim() } : {}),
			defaultLanding,
			...(baseLayers.length > 0 ? { baseLayers } : {}),
			steps: normalizedSteps,
		}
	}

	const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
		event.preventDefault()
		setHasSubmitted(true)

		if (!validation.valid) {
			if (validation.firstErrorElementId) {
				const el = document.getElementById(validation.firstErrorElementId)
				el?.focus()
			}
			return
		}

		const signer = accounts.signer
		if (!signer || !currentUser?.pubkey) {
			toast.error('Log in to publish a Time Map.')
			return
		}

		setIsSaving(true)
		try {
			const payload = buildContentPayload()

			if (isProposalMode && timeMap) {
				const address = timeMap.timeMapCoordinate
				if (!address) throw new Error('Time Map coordinate is missing.')
				const signedProposal = await GeoProposalFactory.createForTimeMap(
					{
						address,
						ownerPubkey: timeMap.pubkey,
						baseVersion: timeMap.id,
					},
					payload,
				)
					.description(proposalDescription.trim())
					.sign(signer)
				await publish(signedProposal, { routing: 'reply', target: timeMap.pubkey })
				toast.success('Edit proposal submitted!')
				onProposalSubmitted?.()
				return
			}

			// Compute merged spatial bbox across referenced 37515 Maps when available.
			const allSources = new Set<string>([
				...baseLayerSources,
				...steps.flatMap((s) => s.layerSources),
			])
			const unionBbox = mergeBboxes(
				Array.from(allSources).map((source) => datasetsByCoordinate.get(source)?.boundingBox),
			)

			const dTagValue = timeMap?.dTag ?? (slug.trim() || generateShortDTag())
			let factory = timeMap
				? TimeMapFactory.modify(timeMap.event).timeMap(payload)
				: TimeMapFactory.create(payload).dTag(dTagValue)

			factory = factory
				.slug(slug.trim() || undefined)
				.bbox(unionBbox)
				.topics(topics)
				.regions(regions)
				.hashtags(hashtags)

			if (unionBbox) {
				factory = factory.geohash([
					(unionBbox[0] + unionBbox[2]) / 2,
					(unionBbox[1] + unionBbox[3]) / 2,
				])
			}

			const signed = await factory.sign(signer)
			await publish(signed, { routing: 'outbox' })
			const publishedTimeMap = castEvent(signed, TimeMap, eventStore)

			// Auto-tag owned child 37515 snapshot Maps with inherited taxonomy + earthly:role/snapshot + parent a tag.
			if (autoTagSnapshots && publishedTimeMap.timeMapCoordinate) {
				const parentCoordinate = publishedTimeMap.timeMapCoordinate
				const snapshotSources = new Set(steps.flatMap((step) => step.layerSources))
				let taggedCount = 0
				for (const source of snapshotSources) {
					const dataset = datasetsByCoordinate.get(source)
					if (!dataset || dataset.pubkey !== currentUser.pubkey) continue
					const mergedTopics = Array.from(new Set([...dataset.topics, ...topics]))
					const mergedRegions = Array.from(new Set([...dataset.regions, ...regions]))
					const mergedRoles = Array.from(new Set([...dataset.roles, 'snapshot']))
					const mergedHashtags = Array.from(new Set([...dataset.hashtags, ...hashtags]))

					const updatedSnapshot = await GeoDatasetFactory.modify(dataset.event)
						.topics(mergedTopics)
						.regions(mergedRegions)
						.roles(mergedRoles)
						.hashtags(mergedHashtags)
						.modifyPublicTags((tags: string[][]) => [
							...tags.filter((t) => !(t[0] === 'a' && t[1] === parentCoordinate)),
							['a', parentCoordinate],
						])
						.created(Math.max(Math.floor(Date.now() / 1000), dataset.event.created_at + 1))
						.sign(signer)
					await publish(updatedSnapshot, { routing: 'outbox' })
					taggedCount += 1
				}
				if (taggedCount > 0) {
					toast.info(
						`Inherited tags & snapshot role on ${taggedCount} child Map${taggedCount === 1 ? '' : 's'}`,
					)
				}
			}

			toast.success(isEditingExisting ? 'Time Map updated!' : 'Time Map published!')
			onPublished(publishedTimeMap)
		} catch (error) {
			console.error('Failed to save Time Map:', error)
			toast.error(error instanceof Error ? error.message : 'Failed to save Time Map')
		} finally {
			setIsSaving(false)
		}
	}

	const titleErrorVisible = showFieldError('title') && Boolean(validation.titleError)
	const proposalErrorVisible =
		showFieldError('proposalDescription') && Boolean(validation.proposalDescriptionError)

	return (
		<aside
			aria-label={isProposalMode ? 'Propose Time Map changes' : 'Time Map editor'}
			className={cn('tm-margin', className)}
		>
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-2.5">
				<h1 className="text-sm font-semibold text-foreground">
					{isProposalMode
						? 'Propose Time Map Changes'
						: isEditingExisting
							? 'Edit Time Map'
							: 'New Time Map'}
				</h1>
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					onClick={onCancel}
					aria-label="Close editor"
					className="min-h-8 min-w-8 rounded-none"
				>
					<X className="h-4 w-4" aria-hidden="true" />
				</Button>
			</div>

			{/* Single polite live region for post-blur field error announcements */}
			<div aria-live="polite" className="tm-visually-hidden">
				{liveErrorAnnouncement}
			</div>

			<form
				onSubmit={handleSubmit}
				noValidate
				aria-label={isProposalMode ? 'Propose Time Map edit' : 'Time Map editor form'}
				className="flex min-h-0 flex-1 flex-col"
			>
				<div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-4 py-4">
					{isProposalMode ? (
						<div className="space-y-1.5 border border-primary/40 bg-primary/5 p-3">
							<label
								htmlFor={`${formId}-proposal-desc`}
								className="block text-xs font-semibold text-foreground"
							>
								Proposal summary <span aria-hidden="true">*</span>
							</label>
							<p id={`${formId}-proposal-desc-hint`} className="text-[11px] text-muted-foreground">
								Explain what you changed so the Time Map author can review your proposal.
							</p>
							<textarea
								id={`${formId}-proposal-desc`}
								name="proposalDescription"
								required
								rows={2}
								value={proposalDescription}
								onChange={(e) => setProposalDescription(e.target.value)}
								onBlur={() =>
									markTouched(
										'proposalDescription',
										'Proposal summary',
										validation.proposalDescriptionError,
									)
								}
								aria-invalid={proposalErrorVisible ? 'true' : 'false'}
								aria-describedby={
									proposalErrorVisible
										? `${formId}-proposal-desc-hint ${formId}-proposal-desc-error`
										: `${formId}-proposal-desc-hint`
								}
								className="tm-field-input w-full border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
							/>
							{proposalErrorVisible ? (
								<p id={`${formId}-proposal-desc-error`} className="text-xs text-destructive">
									{validation.proposalDescriptionError}
								</p>
							) : null}
						</div>
					) : null}

					{/* Title */}
					<div className="space-y-1">
						<label htmlFor={`${formId}-title`} className="block text-xs font-semibold text-foreground">
							Title <span aria-hidden="true">*</span>
						</label>
						<input
							id={`${formId}-title`}
							name="title"
							type="text"
							required
							value={title}
							onChange={(e) => setTitle(e.target.value)}
							onBlur={() => markTouched('title', 'Title', validation.titleError)}
							aria-invalid={titleErrorVisible ? 'true' : 'false'}
							aria-describedby={titleErrorVisible ? `${formId}-title-error` : undefined}
							placeholder="e.g. Cuba Crisis 2026"
							className="tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
						/>
						{titleErrorVisible ? (
							<p id={`${formId}-title-error`} className="text-xs text-destructive">
								{validation.titleError}
							</p>
						) : null}
					</div>

					{/* Summary */}
					<div className="space-y-1">
						<label htmlFor={`${formId}-summary`} className="block text-xs font-semibold text-foreground">
							Summary
						</label>
						<textarea
							id={`${formId}-summary`}
							name="summary"
							rows={2}
							value={summary}
							onChange={(e) => setSummary(e.target.value)}
							placeholder="Short overview shown in Browse, OG previews, and the drawer header."
							className="tm-field-input w-full border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
						/>
					</div>

					{/* Cover Image & Pretty Slug */}
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div className="space-y-1">
							<label htmlFor={`${formId}-image`} className="block text-xs font-semibold text-foreground">
								Cover image URL
							</label>
							<input
								id={`${formId}-image`}
								name="image"
								type="url"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={image}
								onChange={(e) => setImage(e.target.value)}
								placeholder="https://..."
								className="tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
							/>
						</div>
						<div className="space-y-1">
							<label htmlFor={`${formId}-slug`} className="block text-xs font-semibold text-foreground">
								Shortlink slug
							</label>
							<input
								id={`${formId}-slug`}
								name="slug"
								type="text"
								autoCorrect="off"
								autoCapitalize="none"
								spellCheck={false}
								value={slug}
								onChange={(e) => setSlug(e.target.value)}
								placeholder="cuba-crisis-2026"
								className="tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 font-mono text-sm text-foreground"
							/>
						</div>
					</div>

					{/* Default Landing */}
					<fieldset className="space-y-1.5 border border-border p-3">
						<legend className="px-1 text-xs font-semibold text-foreground">
							Default landing step
						</legend>
						<div className="flex flex-wrap gap-4 text-xs">
							<div className="inline-flex items-center gap-2">
								<input
									id={`${formId}-landing-latest`}
									type="radio"
									name="defaultLanding"
									value="latest"
									checked={defaultLanding === 'latest'}
									onChange={() => setDefaultLanding('latest')}
								/>
								<label htmlFor={`${formId}-landing-latest`}>Latest step (live tracker)</label>
							</div>
							<div className="inline-flex items-center gap-2">
								<input
									id={`${formId}-landing-first`}
									type="radio"
									name="defaultLanding"
									value="first"
									checked={defaultLanding === 'first'}
									onChange={() => setDefaultLanding('first')}
								/>
								<label htmlFor={`${formId}-landing-first`}>First step (historical timeline)</label>
							</div>
						</div>
					</fieldset>

					{/* Taxonomy (local chips/inputs backed by src/lib/nostr/tags.ts) */}
					<fieldset className="space-y-3 border border-border p-3">
						<legend className="px-1 text-xs font-semibold text-foreground">
							Topics, regions &amp; hashtags
						</legend>

						{/* Topics */}
						<div className="space-y-1.5">
							<span className="block text-[11px] font-medium text-muted-foreground">
								Topics (`earthly:topic`)
							</span>
							<div className="flex flex-wrap gap-1.5">
								{EARTHLY_TOPIC_VOCAB.map((topic) => {
									const active = topics.includes(topic)
									return (
										<button
											key={topic}
											type="button"
											aria-pressed={active}
											onClick={() => toggleTopic(topic)}
											className={cn(
												'inline-flex min-h-7 items-center gap-1 border px-2 py-0.5 text-[11px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
												active
													? 'border-primary bg-primary/15 font-medium text-primary'
													: 'border-border bg-background text-muted-foreground hover:text-foreground',
											)}
										>
											{active ? <Check className="h-3 w-3" aria-hidden="true" /> : null}
											<span>{topic}</span>
										</button>
									)
								})}
							</div>
						</div>

						{/* Regions (ISO-3166-1) */}
						<div className="space-y-1">
							<label htmlFor={`${formId}-region`} className="block text-[11px] font-medium text-muted-foreground">
								Country/region codes (`ISO-3166-1`, e.g. CU, US, VE)
							</label>
							<div className="flex gap-1.5">
								<input
									id={`${formId}-region`}
									type="text"
									maxLength={2}
									autoCorrect="off"
									autoCapitalize="characters"
									spellCheck={false}
									value={regionInput}
									onChange={(e) => setRegionInput(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
											e.preventDefault()
											addRegion()
										}
									}}
									placeholder="CU"
									className="tm-field-input min-h-8 w-24 border border-border bg-background px-2 font-mono text-xs uppercase text-foreground"
								/>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={addRegion}
									className="min-h-8 rounded-none px-2.5 text-xs"
								>
									Add region
								</Button>
							</div>
							{regions.length > 0 ? (
								<div className="flex flex-wrap gap-1 pt-1">
									{regions.map((code) => (
										<span
											key={code}
											className="inline-flex items-center gap-1 border border-info/40 bg-info/10 px-1.5 py-0.5 font-mono text-[11px] text-info"
										>
											{code}
											<button
												type="button"
												onClick={() => setRegions((prev) => prev.filter((item) => item !== code))}
												aria-label={`Remove region ${code}`}
												className="inline-flex min-h-5 min-w-5 items-center justify-center hover:text-foreground"
											>
												<X className="h-3 w-3" aria-hidden="true" />
											</button>
										</span>
									))}
								</div>
							) : null}
						</div>

						{/* Freeform #t Hashtags */}
						<div className="space-y-1">
							<label htmlFor={`${formId}-hashtag`} className="block text-[11px] font-medium text-muted-foreground">
								Freeform hashtags (`#t`, normalized kebab-case)
							</label>
							<div className="flex gap-1.5">
								<input
									id={`${formId}-hashtag`}
									type="text"
									autoCorrect="off"
									autoCapitalize="none"
									spellCheck={false}
									value={hashtagInput}
									onChange={(e) => setHashtagInput(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
											e.preventDefault()
											addHashtag()
										}
									}}
									placeholder="energy-grid"
									className="tm-field-input min-h-8 flex-1 border border-border bg-background px-2 font-mono text-xs text-foreground"
								/>
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={addHashtag}
									className="min-h-8 rounded-none px-2.5 text-xs"
								>
									Add tag
								</Button>
							</div>
							{hashtags.length > 0 ? (
								<div className="flex flex-wrap gap-1 pt-1">
									{hashtags.map((tag) => (
										<span
											key={tag}
											className="inline-flex items-center gap-1 border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-foreground"
										>
											#{tag}
											<button
												type="button"
												onClick={() => setHashtags((prev) => prev.filter((item) => item !== tag))}
												aria-label={`Remove hashtag ${tag}`}
												className="inline-flex min-h-5 min-w-5 items-center justify-center hover:text-destructive"
											>
												<X className="h-3 w-3" aria-hidden="true" />
											</button>
										</span>
									))}
								</div>
							) : null}
						</div>
					</fieldset>

					{/* Persistent Base Layers */}
					<fieldset className="space-y-2 border border-border p-3">
						<legend className="inline-flex items-center gap-1 px-1 text-xs font-semibold text-foreground">
							<Layers3 className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
							Shared base layers (37515)
						</legend>
						<label htmlFor={`${formId}-base-picker`} className="block text-[11px] text-muted-foreground">
							Persistent Maps drawn beneath every chronological step
						</label>
						<select
							id={`${formId}-base-picker`}
							value=""
							onChange={(e) => {
								const next = e.target.value
								if (next && !baseLayerSources.includes(next)) {
									setBaseLayerSources((prev) => [...prev, next])
								}
							}}
							className="min-h-9 w-full border border-border bg-background px-2 text-xs text-foreground"
						>
							<option value="">Add a published Map (kind 37515)…</option>
							{availableDatasets.map((dataset) => {
								const source = toLayerSource(dataset)
								if (!source) return null
								return (
									<option key={source} value={source}>
										{datasetDisplayTitle(dataset)}
									</option>
								)
							})}
						</select>
						{baseLayerSources.length > 0 ? (
							<ul className="space-y-1">
								{baseLayerSources.map((source) => {
									const ds = datasetsByCoordinate.get(source)
									return (
										<li
											key={source}
											className="flex items-center justify-between gap-2 border border-border bg-muted/30 px-2 py-1 text-xs"
										>
											<span className="truncate">{ds ? datasetDisplayTitle(ds) : source}</span>
											<button
												type="button"
												onClick={() =>
													setBaseLayerSources((prev) => prev.filter((item) => item !== source))
												}
												aria-label={`Remove base layer ${ds ? datasetDisplayTitle(ds) : source}`}
												className="inline-flex min-h-6 min-w-6 items-center justify-center text-muted-foreground hover:text-destructive"
											>
												<X className="h-3.5 w-3.5" aria-hidden="true" />
											</button>
										</li>
									)
								})}
							</ul>
						) : null}
					</fieldset>

					{/* Chronological Steps */}
					<section className="space-y-3" aria-labelledby={`${formId}-steps-heading`}>
						<div className="flex items-center justify-between gap-2">
							<h2 id={`${formId}-steps-heading`} className="text-xs font-semibold text-foreground">
								Chronological steps ({steps.length})
							</h2>
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={addStep}
								className="min-h-8 gap-1 rounded-none px-2.5 text-xs"
							>
								<Plus className="h-3.5 w-3.5" aria-hidden="true" />
								Add step
							</Button>
						</div>

						{!isProposalMode ? (
							<div className="flex items-start gap-2 border border-border bg-muted/20 p-2.5 text-xs">
								<input
									id={`${formId}-auto-tag-snapshots`}
									type="checkbox"
									checked={autoTagSnapshots}
									onChange={(e) => setAutoTagSnapshots(e.target.checked)}
									className="mt-0.5"
								/>
								<label htmlFor={`${formId}-auto-tag-snapshots`} className="leading-snug text-foreground">
									Auto-tag my attached snapshot Maps with inherited topics, regions, #tags,{' '}
									<code className="font-mono text-[11px]">earthly:role/snapshot</code>, and parent
									Time Map link
								</label>
							</div>
						) : null}

						<div className="space-y-3">
							{steps.map((step, index) => {
								const errs = validation.stepErrors[step.key] ?? {}
								const idErrorVisible = showFieldError(`${step.key}:id`) && Boolean(errs.id)
								const atErrorVisible = showFieldError(`${step.key}:at`) && Boolean(errs.at)
								const endErrorVisible = showFieldError(`${step.key}:end`) && Boolean(errs.end)

								const atInputId = `${formId}-step-${step.key}-at`
								const atHintId = `${atInputId}-hint`
								const atErrId = `${atInputId}-error`

								const endInputId = `${formId}-step-${step.key}-end`
								const endErrId = `${endInputId}-error`

								const idInputId = `${formId}-step-${step.key}-id`
								const idErrId = `${idInputId}-error`

								return (
									<div
										key={step.key}
										className="space-y-2.5 border border-border bg-card p-3"
										data-testid={`timemap-editor-step-${index}`}
									>
										<div className="flex items-center justify-between gap-2 border-b border-border pb-2">
											<span className="font-mono text-xs font-semibold text-primary">
												Step {index + 1}
												{isValidTemporalKey(step.at)
													? ` · ${formatTemporalRange(step.at, isValidTemporalKey(step.end) ? step.end : undefined)}`
													: ''}
											</span>
											<div className="flex items-center gap-1">
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													disabled={index === 0}
													onClick={() => moveStep(index, -1)}
													aria-label={`Move step ${index + 1} up`}
													className="min-h-7 min-w-7 rounded-none"
												>
													<ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
												</Button>
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													disabled={index === steps.length - 1}
													onClick={() => moveStep(index, 1)}
													aria-label={`Move step ${index + 1} down`}
													className="min-h-7 min-w-7 rounded-none"
												>
													<ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
												</Button>
												<Button
													type="button"
													variant="ghost"
													size="icon-sm"
													onClick={() => removeStep(step.key)}
													aria-label={`Remove step ${index + 1}`}
													className="min-h-7 min-w-7 rounded-none text-destructive hover:text-destructive"
												>
													<Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
												</Button>
											</div>
										</div>

										{/* Start timestamp `at` (EDTF validated) */}
										<div className="space-y-1">
											<label htmlFor={atInputId} className="block text-xs font-medium text-foreground">
												Start timestamp (`at`) <span aria-hidden="true">*</span>
											</label>
											<p id={atHintId} className="text-[11px] text-muted-foreground">
												EDTF / ISO-8601: <code>-0044-03-15</code>, <code>1618</code>,{' '}
												<code>2026-12-27</code>, or <code>2026-12-27T14:00Z</code>
											</p>
											<input
												id={atInputId}
												name={`step-${index}-at`}
												type="text"
												required
												autoCorrect="off"
												autoCapitalize="none"
												spellCheck={false}
												value={step.at}
												onChange={(e) => updateStep(step.key, { at: e.target.value })}
												onBlur={() =>
													markTouched(`${step.key}:at`, `Step ${index + 1} start timestamp`, errs.at)
												}
												aria-invalid={atErrorVisible ? 'true' : 'false'}
												aria-describedby={atErrorVisible ? `${atHintId} ${atErrId}` : atHintId}
												placeholder="2026-12-27"
												className={cn(
													'tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 font-mono text-sm text-foreground',
													atErrorVisible && 'tm-user-invalid',
												)}
											/>
											{atErrorVisible ? (
												<p id={atErrId} className="text-xs text-destructive">
													{errs.at}
												</p>
											) : null}
										</div>

										{/* Optional end timestamp + Step ID */}
										<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
											<div className="space-y-1">
												<label htmlFor={endInputId} className="block text-xs font-medium text-foreground">
													End timestamp (optional)
												</label>
												<input
													id={endInputId}
													name={`step-${index}-end`}
													type="text"
													autoCorrect="off"
													autoCapitalize="none"
													spellCheck={false}
													value={step.end}
													onChange={(e) => updateStep(step.key, { end: e.target.value })}
													onBlur={() =>
														markTouched(
															`${step.key}:end`,
															`Step ${index + 1} end timestamp`,
															errs.end,
														)
													}
													aria-invalid={endErrorVisible ? 'true' : 'false'}
													aria-describedby={endErrorVisible ? endErrId : undefined}
													placeholder="2026-12-31"
													className={cn(
														'tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 font-mono text-sm text-foreground',
														endErrorVisible && 'tm-user-invalid',
													)}
												/>
												{endErrorVisible ? (
													<p id={endErrId} className="text-xs text-destructive">
														{errs.end}
													</p>
												) : null}
											</div>

											<div className="space-y-1">
												<label htmlFor={idInputId} className="block text-xs font-medium text-foreground">
													Step ID <span aria-hidden="true">*</span>
												</label>
												<input
													id={idInputId}
													name={`step-${index}-id`}
													type="text"
													required
													autoCorrect="off"
													autoCapitalize="none"
													spellCheck={false}
													value={step.id}
													onChange={(e) => updateStep(step.key, { id: e.target.value })}
													onBlur={() =>
														markTouched(`${step.key}:id`, `Step ${index + 1} ID`, errs.id)
													}
													aria-invalid={idErrorVisible ? 'true' : 'false'}
													aria-describedby={idErrorVisible ? idErrId : undefined}
													placeholder={`step-${index + 1}`}
													className={cn(
														'tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 font-mono text-sm text-foreground',
														idErrorVisible && 'tm-user-invalid',
													)}
												/>
												{idErrorVisible ? (
													<p id={idErrId} className="text-xs text-destructive">
														{errs.id}
													</p>
												) : null}
											</div>
										</div>

										{/* Editorial Label */}
										<div className="space-y-1">
											<label
												htmlFor={`${formId}-step-${step.key}-label`}
												className="block text-xs font-medium text-foreground"
											>
												Step label
											</label>
											<input
												id={`${formId}-step-${step.key}-label`}
												name={`step-${index}-label`}
												type="text"
												value={step.label}
												onChange={(e) => updateStep(step.key, { label: e.target.value })}
												placeholder="e.g. Day 14 · Guantánamo Standoff"
												className="tm-field-input min-h-9 w-full border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
											/>
										</div>

										{/* Step Snapshot Layers (37515 picker + quick create snapshot) */}
										<div className="space-y-1.5">
											<div className="flex items-center justify-between gap-2">
												<label
													htmlFor={`${formId}-step-${step.key}-layer`}
													className="block text-xs font-medium text-foreground"
												>
													Snapshot Maps (`37515`)
												</label>
												{!isProposalMode && currentUser ? (
													<Button
														type="button"
														variant="outline"
														size="sm"
														disabled={creatingSnapshotForKey === step.key}
														onClick={() => void handleCreateEmptySnapshot(step)}
														className="min-h-7 gap-1 rounded-none px-2 text-[11px]"
													>
														{creatingSnapshotForKey === step.key ? (
															<Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
														) : (
															<MapPinPlus className="h-3 w-3" aria-hidden="true" />
														)}
														<span>New snapshot</span>
													</Button>
												) : null}
											</div>
											<select
												id={`${formId}-step-${step.key}-layer`}
												value=""
												onChange={(e) => {
													const next = e.target.value
													if (next && !step.layerSources.includes(next)) {
														updateStep(step.key, {
															layerSources: [...step.layerSources, next],
														})
													}
												}}
												className="min-h-9 w-full border border-border bg-background px-2 text-xs text-foreground"
											>
												<option value="">Attach a published Map (kind 37515)…</option>
												{availableDatasets.map((dataset) => {
													const source = toLayerSource(dataset)
													if (!source) return null
													return (
														<option key={source} value={source}>
															{datasetDisplayTitle(dataset)}
														</option>
													)
												})}
											</select>
											{step.layerSources.length > 0 ? (
												<ul className="space-y-1">
													{step.layerSources.map((source) => {
														const ds = datasetsByCoordinate.get(source)
														return (
															<li
																key={source}
																className="flex items-center justify-between gap-2 border border-border bg-muted/30 px-2 py-1 text-xs"
															>
																<span className="truncate">
																	{ds ? datasetDisplayTitle(ds) : source}
																</span>
																<button
																	type="button"
																	onClick={() =>
																		updateStep(step.key, {
																			layerSources: step.layerSources.filter(
																				(item) => item !== source,
																			),
																		})
																	}
																	aria-label={`Remove snapshot ${ds ? datasetDisplayTitle(ds) : source}`}
																	className="inline-flex min-h-6 min-w-6 items-center justify-center text-muted-foreground hover:text-destructive"
																>
																	<X className="h-3.5 w-3.5" aria-hidden="true" />
																</button>
															</li>
														)
													})}
												</ul>
											) : null}
										</div>

										{/* Optional step camera capture */}
										<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-xs">
											<span className="font-mono text-[11px] text-muted-foreground">
												{step.camera
													? `Camera: ${step.camera.center[1].toFixed(3)}, ${step.camera.center[0].toFixed(3)} · z${step.camera.zoom.toFixed(1)}`
													: 'Camera: auto-fit step layers'}
											</span>
											<div className="flex items-center gap-1">
												{onCaptureCamera ? (
													<Button
														type="button"
														variant="outline"
														size="sm"
														onClick={() => {
															const captured = onCaptureCamera()
															if (!captured) {
																toast.info('Move the map first to capture a camera view.')
																return
															}
															updateStep(step.key, { camera: captured })
															toast.success('Captured current map camera')
														}}
														className="min-h-7 gap-1 rounded-none px-2 text-[11px]"
													>
														<Camera className="h-3 w-3" aria-hidden="true" />
														Capture view
													</Button>
												) : null}
												{step.camera ? (
													<Button
														type="button"
														variant="ghost"
														size="sm"
														onClick={() => updateStep(step.key, { camera: undefined })}
														className="min-h-7 rounded-none px-2 text-[11px] text-muted-foreground"
													>
														Clear
													</Button>
												) : null}
											</div>
										</div>

										{/* Step Markdown Briefing */}
										<div className="space-y-1">
											<label
												htmlFor={`${formId}-step-${step.key}-content`}
												className="block text-xs font-medium text-foreground"
											>
												Step briefing (Markdown)
											</label>
											<p
												id={`${formId}-step-${step.key}-content-hint`}
												className="flex items-center gap-1 text-[11px] text-muted-foreground"
											>
												<Video className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
												<span>
													Paste a YouTube/Shorts, .mp4/.webm, or Blossom URL on its own line for a
													companion video embed.
												</span>
											</p>
											<textarea
												id={`${formId}-step-${step.key}-content`}
												name={`step-${index}-content`}
												rows={4}
												value={step.content}
												onChange={(e) => updateStep(step.key, { content: e.target.value })}
												aria-describedby={`${formId}-step-${step.key}-content-hint`}
												placeholder="Write what changed on this date. Supports Markdown, nostr:naddr references, images, and video links."
												className="tm-field-input w-full border border-border bg-background px-2.5 py-1.5 text-sm text-foreground"
											/>
										</div>
									</div>
								)
							})}
						</div>
					</section>
				</div>

				{/* Sticky Footer */}
				<div className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-card px-4 py-3">
					<Button
						type="button"
						variant="ghost"
						size="sm"
						onClick={onCancel}
						disabled={isSaving}
						className="min-h-9 rounded-none px-3 text-xs"
					>
						Cancel
					</Button>
					<Button
						type="submit"
						size="sm"
						disabled={isSaving}
						className="min-h-9 gap-1.5 rounded-none px-4 text-xs"
					>
						{isSaving ? (
							<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
						) : isProposalMode ? (
							<GitPullRequest className="h-3.5 w-3.5" aria-hidden="true" />
						) : (
							<Save className="h-3.5 w-3.5" aria-hidden="true" />
						)}
						<span>
							{isSaving
								? 'Saving…'
								: isProposalMode
									? 'Submit proposal'
									: isEditingExisting
										? 'Save Time Map'
										: 'Publish Time Map'}
						</span>
					</Button>
				</div>
			</form>
		</aside>
	)
}
