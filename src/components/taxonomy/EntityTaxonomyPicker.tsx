import { Check, Globe2, Hash, Plus, X } from 'lucide-react'
import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import { EARTHLY_TOPIC_VOCAB } from '@/lib/nostr/tags'
import { cn } from '@/lib/utils'
import {
	COMMON_ISO_COUNTRIES,
	formatTopicLabel,
	getCountryName,
	normalizeTaxonomySelection,
	type TaxonomySelection,
	validateHashtagCandidate,
	validateRegionCandidate,
} from './taxonomyState'

export interface EntityTaxonomyPickerProps {
	value: TaxonomySelection
	onChange: (next: TaxonomySelection) => void
	/** Existing catalog hashtags offered via `<datalist>` autocomplete. */
	suggestedHashtags?: readonly string[]
	/** Existing `earthly` feature-category labels for TAX-01 collision checks. */
	existingCategories?: readonly string[]
	/** Disable all inputs and buttons (e.g. while publishing or read-only proposal). */
	disabled?: boolean
	/** Tighter spacing for compact panels like DatasetMetadataSection. */
	compact?: boolean
	/** Optional ID prefix for deterministic DOM testing. */
	idPrefix?: string
	className?: string
}

function isImeComposingEnter(event: KeyboardEvent<HTMLInputElement>): boolean {
	return event.nativeEvent.isComposing || event.keyCode === 229
}

export function EntityTaxonomyPicker({
	value,
	onChange,
	suggestedHashtags = [],
	existingCategories = [],
	disabled = false,
	compact = false,
	idPrefix,
	className,
}: EntityTaxonomyPickerProps) {
	const reactId = useId()
	const baseId = idPrefix ?? `taxonomy-${reactId.replace(/:/g, '')}`
	const regionInputId = `${baseId}-region-input`
	const regionHintId = `${baseId}-region-hint`
	const regionErrorId = `${baseId}-region-error`
	const regionListId = `${baseId}-region-list`
	const hashtagInputId = `${baseId}-hashtag-input`
	const hashtagHintId = `${baseId}-hashtag-hint`
	const hashtagErrorId = `${baseId}-hashtag-error`
	const hashtagListId = `${baseId}-hashtag-list`

	const [regionInput, setRegionInput] = useState('')
	const [regionError, setRegionError] = useState<string | null>(null)
	const [hashtagInput, setHashtagInput] = useState('')
	const [hashtagError, setHashtagError] = useState<string | null>(null)
	const [statusNote, setStatusNote] = useState<string | null>(null)

	const normalized = useMemo(() => normalizeTaxonomySelection(value), [value])

	const availableHashtagSuggestions = useMemo(() => {
		const blocked = new Set<string>([
			...normalized.hashtags,
			...normalized.topics,
			...normalized.regions.map((code) => code.toLowerCase()),
			...existingCategories.map((category) => category.toLowerCase()),
			...EARTHLY_TOPIC_VOCAB,
		])
		return suggestedHashtags.filter((tag) => !blocked.has(tag))
	}, [existingCategories, normalized.hashtags, normalized.regions, normalized.topics, suggestedHashtags])

	const toggleTopic = (topic: string) => {
		if (disabled) return
		setStatusNote(null)
		const selected = normalized.topics.includes(topic)
		if (selected) {
			onChange({
				...normalized,
				topics: normalized.topics.filter((entry) => entry !== topic),
			})
			return
		}
		const hadHashtag = normalized.hashtags.includes(topic)
		const nextHashtags = hadHashtag
			? normalized.hashtags.filter((entry) => entry !== topic)
			: normalized.hashtags
		onChange({
			...normalized,
			topics: [...normalized.topics, topic],
			hashtags: nextHashtags,
		})
		if (hadHashtag) {
			setStatusNote(`Promoted #${topic} to the structured ${formatTopicLabel(topic)} topic.`)
		}
	}

	const commitRegion = (raw: string) => {
		if (disabled) return
		setStatusNote(null)
		const result = validateRegionCandidate(raw, normalized.regions, normalized.hashtags)
		if (!result.ok) {
			setRegionError(result.error)
			return
		}
		const nextHashtags = result.removedHashtag
			? normalized.hashtags.filter((entry) => entry !== result.removedHashtag)
			: normalized.hashtags
		onChange({
			...normalized,
			regions: [...normalized.regions, result.value],
			hashtags: nextHashtags,
		})
		setRegionInput('')
		setRegionError(null)
		if (result.removedHashtag) {
			setStatusNote(`Promoted #${result.removedHashtag} to region ${result.value}.`)
		}
	}

	const removeRegion = (code: string) => {
		if (disabled) return
		setStatusNote(null)
		onChange({
			...normalized,
			regions: normalized.regions.filter((entry) => entry !== code),
		})
	}

	const commitHashtag = (raw: string) => {
		if (disabled) return
		setStatusNote(null)
		const result = validateHashtagCandidate(raw, {
			hashtags: normalized.hashtags,
			topics: normalized.topics,
			regions: normalized.regions,
			categories: existingCategories,
		})
		if (!result.ok) {
			setHashtagError(result.error)
			return
		}
		onChange({
			...normalized,
			hashtags: [...normalized.hashtags, result.value],
		})
		setHashtagInput('')
		setHashtagError(null)
	}

	const removeHashtag = (tag: string) => {
		if (disabled) return
		setStatusNote(null)
		onChange({
			...normalized,
			hashtags: normalized.hashtags.filter((entry) => entry !== tag),
		})
	}

	const handleRegionKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== 'Enter') return
		event.preventDefault()
		if (isImeComposingEnter(event)) return
		if (regionInput.trim()) commitRegion(regionInput)
	}

	const handleHashtagKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key !== 'Enter') return
		event.preventDefault()
		if (isImeComposingEnter(event)) return
		if (hashtagInput.trim()) commitHashtag(hashtagInput)
	}

	const regionDescribedBy = regionError ? `${regionHintId} ${regionErrorId}` : regionHintId
	const hashtagDescribedBy = hashtagError ? `${hashtagHintId} ${hashtagErrorId}` : hashtagHintId

	return (
		<div className={cn(compact ? 'space-y-3' : 'space-y-4', className)}>
			{/* ── Structured topics (`earthly:topic`) ── */}
			<fieldset disabled={disabled} className="min-w-0 space-y-1.5 border-0 p-0">
				<legend className="text-xs font-medium text-foreground">Topics</legend>
				<div className="flex flex-wrap gap-1.5">
					{EARTHLY_TOPIC_VOCAB.map((topic) => {
						const selected = normalized.topics.includes(topic)
						return (
							<button
								key={topic}
								type="button"
								aria-pressed={selected}
								disabled={disabled}
								onClick={() => toggleTopic(topic)}
								className={cn(
									'inline-flex min-h-7 items-center gap-1 rounded-sm border px-2 py-1 text-xs font-medium transition-colors',
									'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
									'[@media(pointer:coarse)]:min-h-10',
									'disabled:cursor-not-allowed disabled:opacity-50',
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

			{/* ── ISO-3166-1 regions ── */}
			<fieldset disabled={disabled} className="min-w-0 space-y-1.5 border-0 p-0">
				<legend className="sr-only">Regions</legend>
				<div className="space-y-1">
					<label
						htmlFor={regionInputId}
						className="block text-xs font-medium text-foreground"
					>
						Regions (ISO-3166-1)
					</label>
					<p id={regionHintId} className="text-[11px] text-muted-foreground">
						Optional 2-letter country code (e.g. CU, US, DE).
					</p>
					<div className="flex items-center gap-1.5">
						<input
							id={regionInputId}
							name={`${baseId}-region`}
							type="text"
							list={regionListId}
							value={regionInput}
							disabled={disabled}
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							enterKeyHint="done"
							placeholder="CU, US, DE…"
							aria-invalid={regionError ? 'true' : undefined}
							aria-describedby={regionDescribedBy}
							onChange={(event) => {
								setRegionInput(event.target.value)
								if (regionError) setRegionError(null)
							}}
							onBlur={() => {
								if (!regionInput.trim()) return
								const check = validateRegionCandidate(
									regionInput,
									normalized.regions,
									normalized.hashtags,
								)
								if (!check.ok) setRegionError(check.error)
							}}
							onKeyDown={handleRegionKeyDown}
							className={cn(
								'min-h-8 min-w-0 flex-1 rounded-sm border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground',
								'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
								'[@media(pointer:coarse)]:min-h-11',
								regionError ? 'border-destructive' : 'border-input',
							)}
						/>
						<datalist id={regionListId}>
							{COMMON_ISO_COUNTRIES.filter((item) => !normalized.regions.includes(item.code)).map(
								(item) => (
									<option key={item.code} value={item.code} label={`${item.code} — ${item.name}`} />
								),
							)}
						</datalist>
						<button
							type="button"
							disabled={disabled || !regionInput.trim()}
							onClick={() => commitRegion(regionInput)}
							className={cn(
								'inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted',
								'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
								'[@media(pointer:coarse)]:min-h-11',
								'disabled:cursor-not-allowed disabled:opacity-50',
							)}
						>
							<Plus className="h-3.5 w-3.5" aria-hidden="true" />
							<span>Add</span>
						</button>
					</div>
					{regionError ? (
						<p id={regionErrorId} role="alert" className="text-[11px] text-destructive">
							{regionError}
						</p>
					) : null}
				</div>
				{normalized.regions.length > 0 ? (
					<div className="flex flex-wrap gap-1.5 pt-0.5">
						{normalized.regions.map((code) => {
							const countryName = getCountryName(code)
							return (
								<span
									key={code}
									className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-border bg-muted/50 pl-2 pr-0.5 font-mono text-xs text-foreground"
									title={countryName ? `${code} — ${countryName}` : code}
								>
									<Globe2 className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden="true" />
									<span>{code}</span>
									<button
										type="button"
										disabled={disabled}
										aria-label={`Remove region ${code}`}
										onClick={() => removeRegion(code)}
										className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
									>
										<X className="h-3 w-3" aria-hidden="true" />
									</button>
								</span>
							)
						})}
					</div>
				) : null}
			</fieldset>

			{/* ── Freeform `#t` hashtags ── */}
			<fieldset disabled={disabled} className="min-w-0 space-y-1.5 border-0 p-0">
				<legend className="sr-only">Hashtags</legend>
				<div className="space-y-1">
					<label
						htmlFor={hashtagInputId}
						className="block text-xs font-medium text-foreground"
					>
						Hashtags
					</label>
					<p id={hashtagHintId} className="text-[11px] text-muted-foreground">
						Freeform discovery tags (lowercase kebab-case, e.g. #cuba, #energy-grid).
					</p>
					<div className="flex items-center gap-1.5">
						<input
							id={hashtagInputId}
							name={`${baseId}-hashtag`}
							type="text"
							list={hashtagListId}
							value={hashtagInput}
							disabled={disabled}
							autoCorrect="off"
							autoCapitalize="none"
							spellCheck={false}
							enterKeyHint="done"
							placeholder="cuba, energy-grid…"
							aria-invalid={hashtagError ? 'true' : undefined}
							aria-describedby={hashtagDescribedBy}
							onChange={(event) => {
								setHashtagInput(event.target.value)
								if (hashtagError) setHashtagError(null)
							}}
							onBlur={() => {
								if (!hashtagInput.trim()) return
								const check = validateHashtagCandidate(hashtagInput, {
									hashtags: normalized.hashtags,
									topics: normalized.topics,
									regions: normalized.regions,
									categories: existingCategories,
								})
								if (!check.ok) setHashtagError(check.error)
							}}
							onKeyDown={handleHashtagKeyDown}
							className={cn(
								'min-h-8 min-w-0 flex-1 rounded-sm border bg-background px-2.5 py-1 text-xs text-foreground placeholder:text-muted-foreground',
								'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
								'[@media(pointer:coarse)]:min-h-11',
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
							disabled={disabled || !hashtagInput.trim()}
							onClick={() => commitHashtag(hashtagInput)}
							className={cn(
								'inline-flex min-h-8 shrink-0 items-center gap-1 rounded-sm border border-border bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted',
								'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
								'[@media(pointer:coarse)]:min-h-11',
								'disabled:cursor-not-allowed disabled:opacity-50',
							)}
						>
							<Plus className="h-3.5 w-3.5" aria-hidden="true" />
							<span>Add</span>
						</button>
					</div>
					{hashtagError ? (
						<p id={hashtagErrorId} role="alert" className="text-[11px] text-destructive">
							{hashtagError}
						</p>
					) : null}
				</div>
				{normalized.hashtags.length > 0 ? (
					<div className="flex flex-wrap gap-1.5 pt-0.5">
						{normalized.hashtags.map((tag) => (
							<span
								key={tag}
								className="inline-flex min-h-7 items-center gap-1 rounded-sm border border-info/30 bg-info/10 pl-2 pr-0.5 text-xs text-info"
							>
								<Hash className="h-3 w-3 shrink-0 opacity-80" aria-hidden="true" />
								<span>{tag}</span>
								<button
									type="button"
									disabled={disabled}
									aria-label={`Remove tag #${tag}`}
									onClick={() => removeHashtag(tag)}
									className="inline-flex min-h-6 min-w-6 items-center justify-center rounded-sm text-info/80 hover:bg-info/15 hover:text-info focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
								>
									<X className="h-3 w-3" aria-hidden="true" />
								</button>
							</span>
						))}
					</div>
				) : null}
			</fieldset>

			{statusNote ? (
				<p role="status" aria-live="polite" className="text-[11px] text-muted-foreground">
					{statusNote}
				</p>
			) : null}
		</div>
	)
}
