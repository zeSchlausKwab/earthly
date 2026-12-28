import { Check, ChevronDown, Filter, Globe2, Hash, Plus, X } from 'lucide-react'
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from 'react'
import { EARTHLY_TOPIC_VOCAB, normalizeHashtag } from '@/lib/nostr/tags'
import { cn } from '@/lib/utils'
import {
	COMMON_ISO_COUNTRIES,
	countActiveTaxonomyFacets,
	formatTopicLabel,
	getCountryName,
	type TaxonomyFilterValue,
	validateRegionCandidate,
} from './taxonomyState'

export interface TaxonomyFilterBarProps {
	value: TaxonomyFilterValue
	onTopicsChange: (topics: string[]) => void
	onRegionsChange: (regions: string[]) => void
	onHashtagsChange: (hashtags: string[]) => void
	onIncludeSnapshotsChange?: (includeSnapshots: boolean) => void
	onClearAll?: () => void
	/** Catalog hashtags for `<datalist>` autocomplete. */
	suggestedHashtags?: readonly string[]
	/** Show the "Include snapshots" toggle (Maps Browse / Search). */
	showSnapshotToggle?: boolean
	/** Number of snapshot Maps currently collapsed out of view. */
	hiddenSnapshotCount?: number
	/** Optional controls placed inline before the Topics & tags button on the first row. */
	leadingSlot?: ReactNode
	/** Optional ID prefix for deterministic testing. */
	idPrefix?: string
	className?: string
}

function isImeComposingEnter(event: KeyboardEvent<HTMLInputElement>): boolean {
	return event.nativeEvent.isComposing || event.keyCode === 229
}

export function TaxonomyFilterBar({
	value,
	onTopicsChange,
	onRegionsChange,
	onHashtagsChange,
	onIncludeSnapshotsChange,
	onClearAll,
	suggestedHashtags = [],
	showSnapshotToggle = false,
	hiddenSnapshotCount = 0,
	leadingSlot,
	idPrefix,
	className,
}: TaxonomyFilterBarProps) {
	const reactId = useId()
	const baseId = idPrefix ?? `taxonomy-filter-${reactId.replace(/:/g, '')}`
	const panelId = `${baseId}-panel`
	const snapshotsId = `${baseId}-include-snapshots`
	const regionInputId = `${baseId}-region-input`
	const regionListId = `${baseId}-region-list`
	const regionErrorId = `${baseId}-region-error`
	const hashtagInputId = `${baseId}-tag-input`
	const hashtagListId = `${baseId}-tag-list`
	const hashtagErrorId = `${baseId}-tag-error`

	const [expanded, setExpanded] = useState(false)
	const [regionInput, setRegionInput] = useState('')
	const [regionError, setRegionError] = useState<string | null>(null)
	const [hashtagInput, setHashtagInput] = useState('')
	const [hashtagError, setHashtagError] = useState<string | null>(null)

	const facetCount = countActiveTaxonomyFacets(value)
	const hasAnyFilter = facetCount > 0 || (showSnapshotToggle && value.includeSnapshots)

	const availableHashtagSuggestions = useMemo(
		() => suggestedHashtags.filter((tag) => !value.hashtags.includes(tag)),
		[suggestedHashtags, value.hashtags],
	)

	const toggleTopic = (topic: string) => {
		const selected = value.topics.includes(topic)
		onTopicsChange(
			selected ? value.topics.filter((entry) => entry !== topic) : [...value.topics, topic],
		)
	}

	const addRegion = (raw: string) => {
		const check = validateRegionCandidate(raw, value.regions)
		if (!check.ok) {
			setRegionError(check.error)
			return
		}
		onRegionsChange([...value.regions, check.value])
		setRegionInput('')
		setRegionError(null)
	}

	const addHashtag = (raw: string) => {
		const normalized = normalizeHashtag(raw)
		if (!normalized) {
			setHashtagError('Enter a hashtag to filter by.')
			return
		}
		if (value.hashtags.includes(normalized)) {
			setHashtagError(`Already filtering by #${normalized}.`)
			return
		}
		onHashtagsChange([...value.hashtags, normalized])
		setHashtagInput('')
		setHashtagError(null)
	}

	const handleClear = () => {
		if (onClearAll) {
			onClearAll()
		} else {
			onTopicsChange([])
			onRegionsChange([])
			onHashtagsChange([])
			onIncludeSnapshotsChange?.(false)
		}
		setRegionError(null)
		setHashtagError(null)
	}

	return (
		<search aria-label="Filter by topic, region, or tag" className={cn('space-y-1.5', className)}>
			<div className="flex flex-wrap items-center justify-between gap-1.5">
				<div className="flex flex-wrap items-center gap-1.5">
					{leadingSlot}
					<button
						type="button"
						aria-expanded={expanded}
						aria-controls={panelId}
						onClick={() => setExpanded((prev) => !prev)}
						className={cn(
							'inline-flex min-h-7 items-center gap-1.5 rounded-sm border px-2 py-1 text-[11px] font-medium transition-colors',
							'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
							'[@media(pointer:coarse)]:min-h-10',
							facetCount > 0
								? 'border-primary/50 bg-primary/10 text-foreground'
								: 'border-border bg-background text-muted-foreground hover:text-foreground',
						)}
					>
						<Filter className="h-3 w-3 shrink-0" aria-hidden="true" />
						<span>Topics &amp; tags</span>
						{facetCount > 0 ? (
							<span className="rounded-sm bg-primary/20 px-1 font-mono text-[10px] text-foreground">
								{facetCount}
							</span>
						) : null}
						<ChevronDown
							className={cn('h-3 w-3 shrink-0 transition-transform', expanded && 'rotate-180')}
							aria-hidden="true"
						/>
					</button>

					{hasAnyFilter ? (
						<button
							type="button"
							onClick={handleClear}
							className="inline-flex min-h-7 items-center gap-1 rounded-sm px-1.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
						>
							<X className="h-3 w-3" aria-hidden="true" />
							<span>Clear</span>
						</button>
					) : null}
				</div>

				{showSnapshotToggle && onIncludeSnapshotsChange ? (
					<div className="flex min-h-7 items-center gap-1.5">
						<input
							id={snapshotsId}
							name={`${baseId}-snapshots`}
							type="checkbox"
							checked={value.includeSnapshots}
							onChange={(event) => onIncludeSnapshotsChange(event.target.checked)}
							className="h-4 w-4 cursor-pointer accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
						/>
						<label
							htmlFor={snapshotsId}
							className="cursor-pointer select-none py-1 text-[11px] text-muted-foreground hover:text-foreground"
						>
							Include snapshots
							{hiddenSnapshotCount > 0 && !value.includeSnapshots
								? ` (${hiddenSnapshotCount})`
								: ''}
						</label>
					</div>
				) : null}
			</div>

			{/* Active filter pills stay visible even when the picker drawer is collapsed */}
			{facetCount > 0 ? (
				<div className="flex flex-wrap items-center gap-1" aria-label="Active taxonomy filters">
					{value.topics.map((topic) => {
						const label = formatTopicLabel(topic)
						return (
							<span
								key={`active-topic:${topic}`}
								className="inline-flex min-h-6 items-center gap-1 rounded-sm border border-primary/40 bg-primary/15 pl-1.5 pr-0.5 text-[11px] text-foreground"
							>
								<span>{label}</span>
								<button
									type="button"
									aria-label={`Remove topic ${label}`}
									onClick={() => onTopicsChange(value.topics.filter((entry) => entry !== topic))}
									className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
								>
									<X className="h-3 w-3" aria-hidden="true" />
								</button>
							</span>
						)
					})}
					{value.regions.map((code) => {
						const country = getCountryName(code)
						return (
							<span
								key={`active-region:${code}`}
								title={country ? `${code} — ${country}` : code}
								className="inline-flex min-h-6 items-center gap-1 rounded-sm border border-border bg-muted/60 pl-1.5 pr-0.5 font-mono text-[11px] text-foreground"
							>
								<Globe2 className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
								<span>{code}</span>
								<button
									type="button"
									aria-label={`Remove region ${code}`}
									onClick={() => onRegionsChange(value.regions.filter((entry) => entry !== code))}
									className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
								>
									<X className="h-3 w-3" aria-hidden="true" />
								</button>
							</span>
						)
					})}
					{value.hashtags.map((tag) => (
						<span
							key={`active-tag:${tag}`}
							className="inline-flex min-h-6 items-center gap-1 rounded-sm border border-info/35 bg-info/15 pl-1.5 pr-0.5 text-[11px] text-info"
						>
							<Hash className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
							<span>{tag}</span>
							<button
								type="button"
								aria-label={`Remove tag #${tag}`}
								onClick={() => onHashtagsChange(value.hashtags.filter((entry) => entry !== tag))}
								className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm text-info/80 hover:bg-info/20 hover:text-info focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
							>
								<X className="h-3 w-3" aria-hidden="true" />
							</button>
						</span>
					))}
				</div>
			) : null}

			{expanded ? (
				<div
					id={panelId}
					className="space-y-3 rounded-sm border border-border bg-card/80 p-2.5"
				>
					<fieldset className="min-w-0 space-y-1.5 border-0 p-0">
						<legend className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
							Topics
						</legend>
						<div className="flex flex-wrap gap-1">
							{EARTHLY_TOPIC_VOCAB.map((topic) => {
								const selected = value.topics.includes(topic)
								return (
									<button
										key={topic}
										type="button"
										aria-pressed={selected}
										onClick={() => toggleTopic(topic)}
										className={cn(
											'inline-flex min-h-7 items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px] font-medium transition-colors',
											'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
											'[@media(pointer:coarse)]:min-h-10',
											selected
												? 'border-primary bg-primary/15 text-foreground'
												: 'border-border bg-background text-muted-foreground hover:border-foreground/40 hover:text-foreground',
										)}
									>
										{selected ? (
											<Check className="h-3 w-3 shrink-0 text-primary" aria-hidden="true" />
										) : null}
										<span>{formatTopicLabel(topic)}</span>
									</button>
								)
							})}
						</div>
					</fieldset>

					<fieldset className="grid min-w-0 grid-cols-1 gap-2.5 border-0 p-0 sm:grid-cols-2">
						<legend className="sr-only">Region and hashtag filters</legend>

						<div className="min-w-0 space-y-1">
							<label
								htmlFor={regionInputId}
								className="block text-[11px] font-medium text-foreground"
							>
								Region (ISO-3166-1)
							</label>
							<div className="flex items-center gap-1">
								<input
									id={regionInputId}
									name={`${baseId}-region`}
									type="text"
									list={regionListId}
									value={regionInput}
									autoCorrect="off"
									autoCapitalize="none"
									spellCheck={false}
									enterKeyHint="done"
									placeholder="CU, US…"
									aria-invalid={regionError ? 'true' : undefined}
									aria-describedby={regionError ? regionErrorId : undefined}
									onChange={(event) => {
										setRegionInput(event.target.value)
										if (regionError) setRegionError(null)
									}}
									onKeyDown={(event) => {
										if (event.key !== 'Enter') return
										event.preventDefault()
										if (isImeComposingEnter(event)) return
										if (regionInput.trim()) addRegion(regionInput)
									}}
									className={cn(
										'min-h-7 min-w-0 flex-1 rounded-sm border bg-background px-2 py-0.5 text-xs text-foreground placeholder:text-muted-foreground',
										'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
										regionError ? 'border-destructive' : 'border-input',
									)}
								/>
								<datalist id={regionListId}>
									{COMMON_ISO_COUNTRIES.filter((item) => !value.regions.includes(item.code)).map(
										(item) => (
											<option
												key={item.code}
												value={item.code}
												label={`${item.code} — ${item.name}`}
											/>
										),
									)}
								</datalist>
								<button
									type="button"
									disabled={!regionInput.trim()}
									aria-label="Add region filter"
									onClick={() => addRegion(regionInput)}
									className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded-sm border border-border bg-background px-1.5 text-xs text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
								>
									<Plus className="h-3.5 w-3.5" aria-hidden="true" />
								</button>
							</div>
							{regionError ? (
								<p id={regionErrorId} role="alert" className="text-[11px] text-destructive">
									{regionError}
								</p>
							) : null}
						</div>

						<div className="min-w-0 space-y-1">
							<label
								htmlFor={hashtagInputId}
								className="block text-[11px] font-medium text-foreground"
							>
								Hashtag (#t)
							</label>
							<div className="flex items-center gap-1">
								<input
									id={hashtagInputId}
									name={`${baseId}-tag`}
									type="text"
									list={hashtagListId}
									value={hashtagInput}
									autoCorrect="off"
									autoCapitalize="none"
									spellCheck={false}
									enterKeyHint="done"
									placeholder="cuba…"
									aria-invalid={hashtagError ? 'true' : undefined}
									aria-describedby={hashtagError ? hashtagErrorId : undefined}
									onChange={(event) => {
										setHashtagInput(event.target.value)
										if (hashtagError) setHashtagError(null)
									}}
									onKeyDown={(event) => {
										if (event.key !== 'Enter') return
										event.preventDefault()
										if (isImeComposingEnter(event)) return
										if (hashtagInput.trim()) addHashtag(hashtagInput)
									}}
									className={cn(
										'min-h-7 min-w-0 flex-1 rounded-sm border bg-background px-2 py-0.5 text-xs text-foreground placeholder:text-muted-foreground',
										'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
										hashtagError ? 'border-destructive' : 'border-input',
									)}
								/>
								<datalist id={hashtagListId}>
									{availableHashtagSuggestions.map((tag) => (
										<option key={tag} value={tag} label={`#${tag}`} />
									))}
								</datalist>
								<button
									type="button"
									disabled={!hashtagInput.trim()}
									aria-label="Add hashtag filter"
									onClick={() => addHashtag(hashtagInput)}
									className="inline-flex min-h-7 min-w-7 shrink-0 items-center justify-center rounded-sm border border-border bg-background px-1.5 text-xs text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
								>
									<Plus className="h-3.5 w-3.5" aria-hidden="true" />
								</button>
							</div>
							{hashtagError ? (
								<p id={hashtagErrorId} role="alert" className="text-[11px] text-destructive">
									{hashtagError}
								</p>
							) : null}
						</div>
					</fieldset>
				</div>
			) : null}
		</search>
	)
}
