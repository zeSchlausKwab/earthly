import { useActiveAccount } from 'applesauce-react/hooks'
import {
	Calendar,
	Check,
	Clock,
	GitPullRequest,
	Globe2,
	Hash,
	Link2,
	ListOrdered,
	MessageCircle,
	PanelLeftClose,
	Pencil,
	Share2,
	Tag,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import squareLogoRose from '@/assets/square_logo_rose.svg'
import { RichContentRenderer, type GeoFeatureItem } from '@/components/editor'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { UserProfile } from '@/components/user-profile'
import { CommentsPanel, GeoSocialActions } from '@/features/social/comments'
import { ProposalsPanel } from '@/features/social/proposals'
import type { GeoComment } from '@/lib/nostr/geo-comment'
import { formatRelativeDate } from '@/lib/nostr/temporal-sighting'
import { formatTemporalRange, type TimeMap, type TimeMapStepV1 } from '@/lib/nostr/time-map'
import { cn } from '@/lib/utils'
import { earthlyPublicUrl } from '@/platform/publicUrl'
import { buildTimeMapSharePaths } from './useTimeMapData'

export type TimeMapMarginTab = 'briefing' | 'steps' | 'comments' | 'proposals'

export interface TimeMapMarginPanelProps {
	readonly timeMap: TimeMap
	readonly steps: readonly TimeMapStepV1[]
	readonly activeStep: TimeMapStepV1 | undefined
	readonly activeIndex: number
	readonly onSelectStepIndex: (index: number) => void
	readonly onEditOrPropose: () => void
	readonly onCollapseMargin?: () => void
	readonly onProposalAccepted?: (updated: TimeMap) => void
	readonly availableFeatures?: GeoFeatureItem[]
	readonly onMentionVisibilityToggle?: (
		address: string,
		featureId: string | undefined,
		visible: boolean,
	) => void
	readonly onMentionZoomTo?: (address: string, featureId: string | undefined) => void
	readonly isMentionVisible?: (address: string, featureId: string | undefined) => boolean
	readonly onCommentGeojsonVisibilityChange?: (comment: GeoComment, visible: boolean) => void
	readonly onZoomToCommentGeojson?: (comment: GeoComment) => void
	readonly visibleGeojsonCommentIds?: Set<string>
	readonly focusCommentId?: string
	readonly initialTab?: TimeMapMarginTab
	readonly className?: string
}

/**
 * Margin drawer (`<aside>`) for a Time Map (`kind 37528`):
 * - Title, summary, author, taxonomy chips (`topics`, `regions`, `#hashtags`)
 * - Social bar with Reactions, Zap, and Share menu ("Copy link (latest)" + "Copy link (this date)")
 * - Edit / Propose Changes action
 * - Tabs: Active Step Markdown Briefing (`RichContentRenderer` with companion videos),
 *   Step Jump List (`aria-current="step"`), Step-Anchored Comments (`This step` vs `All`),
 *   and `37519` Edit Proposals.
 */
export function TimeMapMarginPanel({
	timeMap,
	steps,
	activeStep,
	activeIndex,
	onSelectStepIndex,
	onEditOrPropose,
	onCollapseMargin,
	onProposalAccepted,
	availableFeatures = [],
	onMentionVisibilityToggle,
	onMentionZoomTo,
	isMentionVisible,
	onCommentGeojsonVisibilityChange,
	onZoomToCommentGeojson,
	visibleGeojsonCommentIds,
	focusCommentId,
	initialTab = 'briefing',
	className,
}: TimeMapMarginPanelProps) {
	const currentUser = useActiveAccount()
	const [activeTab, setActiveTab] = useState<TimeMapMarginTab>(
		focusCommentId ? 'comments' : initialTab,
	)
	const [copiedKind, setCopiedKind] = useState<'latest' | 'step' | null>(null)

	const isOwner = Boolean(currentUser?.pubkey && currentUser.pubkey === timeMap.pubkey)
	const taxonomy = timeMap.taxonomy
	const sharePaths = useMemo(
		() => buildTimeMapSharePaths(timeMap, activeStep),
		[activeStep, timeMap],
	)

	const stepLabelsById = useMemo(() => {
		const map: Record<string, string> = {}
		for (const step of steps) {
			const dateStr = formatTemporalRange(step.at, step.end)
			map[step.id] = step.label?.trim() ? `${dateStr} · ${step.label.trim()}` : dateStr
		}
		return map
	}, [steps])

	const activeDateLabel = activeStep ? formatTemporalRange(activeStep.at, activeStep.end) : ''
	const activeStepSummaryLabel = activeStep
		? activeStep.label?.trim()
			? `${activeDateLabel} · ${activeStep.label.trim()}`
			: activeDateLabel
		: undefined

	const seriesSpan = useMemo(() => {
		if (steps.length === 0) return null
		const first = steps[0]!
		const last = steps[steps.length - 1]!
		return formatTemporalRange(first.at, last.end ?? last.at)
	}, [steps])

	const copyShareLink = async (kind: 'latest' | 'step') => {
		if (!sharePaths) {
			toast.error('Unable to build share link for this Time Map')
			return
		}
		const relativePath = kind === 'latest' ? sharePaths.latestPath : sharePaths.stepPath
		try {
			await navigator.clipboard.writeText(earthlyPublicUrl(relativePath))
			setCopiedKind(kind)
			toast.success(kind === 'latest' ? 'Copied latest link' : 'Copied link for this date')
			window.setTimeout(() => setCopiedKind((prev) => (prev === kind ? null : prev)), 2000)
		} catch (error) {
			console.error('Failed to copy Time Map share link:', error)
			toast.error('Failed to copy link')
		}
	}

	const shareDropdown = sharePaths ? (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					aria-label="Share Time Map"
					className="min-h-8 gap-1 rounded-none px-2 text-xs text-muted-foreground hover:text-info"
				>
					{copiedKind ? (
						<Check className="h-3.5 w-3.5 text-ok" aria-hidden="true" />
					) : (
						<Share2 className="h-3.5 w-3.5" aria-hidden="true" />
					)}
					<span>Share</span>
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="min-w-52">
				<DropdownMenuItem onSelect={() => void copyShareLink('latest')}>
					<Link2 className="h-3.5 w-3.5" aria-hidden="true" />
					<span>Copy link (latest)</span>
				</DropdownMenuItem>
				<DropdownMenuItem
					disabled={!activeStep}
					onSelect={() => void copyShareLink('step')}
				>
					<Calendar className="h-3.5 w-3.5" aria-hidden="true" />
					<span>Copy link (this date)</span>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	) : null

	const hasTaxonomy =
		taxonomy.topics.length > 0 || taxonomy.regions.length > 0 || taxonomy.hashtags.length > 0

	return (
		<aside aria-label="Time map details" className={cn('tm-margin', className)}>
			{/* Top bar */}
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
				<a
					href="/"
					className="inline-flex min-h-7 items-center gap-2 text-xs font-semibold tracking-tight text-foreground hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
					aria-label="Open Earthly home"
				>
					<img src={squareLogoRose} alt="" className="h-5 w-5" />
					<span>Earthly</span>
				</a>

				<div className="flex items-center gap-1">
					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={onEditOrPropose}
						className="min-h-8 gap-1.5 rounded-none px-2.5 text-xs"
					>
						<Pencil className="h-3.5 w-3.5" aria-hidden="true" />
						<span>{isOwner ? 'Edit' : 'Propose changes'}</span>
					</Button>
					{onCollapseMargin ? (
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							onClick={onCollapseMargin}
							aria-label="Hide details panel"
							className="min-h-8 min-w-8 rounded-none"
						>
							<PanelLeftClose className="h-4 w-4" aria-hidden="true" />
						</Button>
					) : null}
				</div>
			</div>

			{/* Header: title, temporal span, summary, author, taxonomy chips, social actions */}
			<header className="shrink-0 space-y-2.5 border-b border-border px-4 py-3">
				<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
					<span className="inline-flex items-center gap-1 text-primary">
						<Clock className="h-3 w-3" aria-hidden="true" />
						Time Map
					</span>
					{seriesSpan ? (
						<>
							<span aria-hidden="true">·</span>
							<span>{seriesSpan}</span>
						</>
					) : null}
					<span aria-hidden="true">·</span>
					<span>
						{steps.length} step{steps.length === 1 ? '' : 's'}
					</span>
				</div>

				<h1 className="text-lg font-semibold leading-snug text-foreground">
					{timeMap.title.trim() || timeMap.dTag || 'Untitled Time Map'}
				</h1>

				{timeMap.summary?.trim() ? (
					<p className="text-xs leading-relaxed text-muted-foreground">{timeMap.summary.trim()}</p>
				) : null}

				<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
					<UserProfile pubkey={timeMap.pubkey} mode="avatar-name" size="sm" />
					<span>Updated {formatRelativeDate(timeMap.created_at)}</span>
				</div>

				{/* Taxonomy chips (backed by src/lib/nostr/tags.ts; Wave 2 integrator swaps in EntityTaxonomyChips) */}
				{hasTaxonomy ? (
					<ul className="flex flex-wrap items-center gap-1.5" aria-label="Time map tags">
						{taxonomy.topics.map((topic) => (
							<li
								key={`topic:${topic}`}
								className="inline-flex items-center gap-1 border border-primary/35 bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary"
							>
								<Tag className="h-2.5 w-2.5" aria-hidden="true" />
								<span>{topic}</span>
							</li>
						))}
						{taxonomy.regions.map((region) => (
							<li
								key={`region:${region}`}
								className="inline-flex items-center gap-1 border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-[11px] text-info"
							>
								<Globe2 className="h-2.5 w-2.5" aria-hidden="true" />
								<span>{region}</span>
							</li>
						))}
						{taxonomy.hashtags.map((tag) => (
							<li
								key={`tag:${tag}`}
								className="inline-flex items-center gap-0.5 border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground"
							>
								<Hash className="h-2.5 w-2.5" aria-hidden="true" />
								<span>{tag}</span>
							</li>
						))}
					</ul>
				) : null}

				{/* Reactions, Zap, Share (latest + this date), Comment jump */}
				<div className="pt-0.5">
					<GeoSocialActions
						target={timeMap}
						shareAction={shareDropdown}
						onReplyClick={() => setActiveTab('comments')}
						showZapButton
						showShareButton
						showCommentButton
						compact
					/>
				</div>
			</header>

			{/* Section tabs */}
			<div
				className="grid shrink-0 grid-cols-4 border-b border-border bg-muted/20 text-xs"
				role="tablist"
				aria-label="Time map sections"
			>
				{(
					[
						{ id: 'briefing', label: 'Briefing', icon: Clock },
						{ id: 'steps', label: `Steps (${steps.length})`, icon: ListOrdered },
						{ id: 'comments', label: 'Comments', icon: MessageCircle },
						{ id: 'proposals', label: 'Proposals', icon: GitPullRequest },
					] as const
				).map(({ id, label, icon: Icon }) => {
					const selected = activeTab === id
					return (
						<button
							key={id}
							type="button"
							role="tab"
							aria-selected={selected}
							onClick={() => setActiveTab(id)}
							className={cn(
								'inline-flex min-h-9 items-center justify-center gap-1 border-b-2 px-1.5 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-primary',
								selected
									? 'border-primary bg-card text-foreground'
									: 'border-transparent text-muted-foreground hover:text-foreground',
							)}
						>
							<Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
							<span className="truncate">{label}</span>
						</button>
					)
				})}
			</div>

			{/* Active tab body */}
			<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
				{activeTab === 'briefing' ? (
					<div className="space-y-3 p-4">
						{activeStep ? (
							<>
								<div className="border-b border-border pb-2">
									<div className="font-mono text-xs font-semibold text-primary">
										{activeDateLabel}
									</div>
									{activeStep.label?.trim() ? (
										<h2 className="mt-0.5 text-base font-semibold text-foreground">
											{activeStep.label.trim()}
										</h2>
									) : null}
								</div>
								<RichContentRenderer
									content={activeStep.content}
									availableFeatures={availableFeatures}
									onMentionVisibilityToggle={onMentionVisibilityToggle}
									onMentionZoomTo={onMentionZoomTo}
									isMentionVisible={isMentionVisible}
									emptyState="No briefing notes for this step."
									className="space-y-3 text-sm leading-relaxed text-foreground"
								/>
							</>
						) : (
							<p className="text-xs text-muted-foreground">
								This Time Map does not have any chronological steps yet.
							</p>
						)}
					</div>
				) : null}

				{activeTab === 'steps' ? (
					<nav aria-label="Time map step list" className="p-3">
						{steps.length === 0 ? (
							<p className="p-2 text-xs text-muted-foreground">No steps defined yet.</p>
						) : (
							<ol className="space-y-1.5">
								{steps.map((step, index) => {
									const isCurrent = index === activeIndex
									const dateStr = formatTemporalRange(step.at, step.end)
									return (
										<li key={step.id}>
											<button
												type="button"
												onClick={() => {
													onSelectStepIndex(index)
													setActiveTab('briefing')
												}}
												aria-current={isCurrent ? 'step' : undefined}
												className={cn(
													'flex min-h-10 w-full flex-col gap-0.5 border px-3 py-2 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
													isCurrent
														? 'border-primary bg-primary/10 text-foreground'
														: 'border-border bg-card text-foreground hover:border-primary/40 hover:bg-muted/30',
												)}
											>
												<div className="flex items-center justify-between gap-2">
													<span className="font-mono text-xs font-semibold text-primary">
														{dateStr}
													</span>
													<span className="font-mono text-[10px] text-muted-foreground">
														#{index + 1} · {step.layers.length} layer
														{step.layers.length === 1 ? '' : 's'}
													</span>
												</div>
												{step.label?.trim() ? (
													<span className="text-xs font-medium text-foreground">
														{step.label.trim()}
													</span>
												) : null}
											</button>
										</li>
									)
								})}
							</ol>
						)}
					</nav>
				) : null}

				{activeTab === 'comments' ? (
					<div className="h-full px-3">
						<CommentsPanel
							target={timeMap}
							activeStepId={activeStep?.id}
							activeStepLabel={activeStepSummaryLabel}
							defaultStepScope="step"
							stepLabelsById={stepLabelsById}
							onSelectStep={(stepId) => {
								const index = steps.findIndex((candidate) => candidate.id === stepId)
								if (index >= 0) onSelectStepIndex(index)
							}}
							onCommentGeojsonVisibilityChange={onCommentGeojsonVisibilityChange}
							onZoomToCommentGeojson={onZoomToCommentGeojson}
							onMentionVisibilityToggle={onMentionVisibilityToggle}
							onMentionZoomTo={onMentionZoomTo}
							visibleGeojsonCommentIds={visibleGeojsonCommentIds}
							availableFeatures={availableFeatures}
							focusCommentId={focusCommentId}
							embedded
							layout="docked"
						/>
					</div>
				) : null}

				{activeTab === 'proposals' ? (
					<div className="p-3">
						<ProposalsPanel
							target={timeMap}
							currentUserPubkey={currentUser?.pubkey}
							onProposalAccepted={(updated) => {
								if ('steps' in updated) {
									onProposalAccepted?.(updated as TimeMap)
								}
							}}
						/>
					</div>
				) : null}
			</div>
		</aside>
	)
}
