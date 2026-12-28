import { Globe2, Layers } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatTopicLabel, getCountryName, normalizeTaxonomySelection } from './taxonomyState'

export interface EntityTaxonomyChipsProps {
	topics?: readonly string[]
	regions?: readonly string[]
	hashtags?: readonly string[]
	roles?: readonly string[]
	/** When provided, topic chips render as filter toggle buttons. */
	onSelectTopic?: (topic: string) => void
	/** When provided, region chips render as filter toggle buttons. */
	onSelectRegion?: (region: string) => void
	/** When provided, `#hashtag` chips render as filter toggle buttons. */
	onSelectTag?: (tag: string) => void
	activeTopics?: readonly string[]
	activeRegions?: readonly string[]
	activeTags?: readonly string[]
	/** Compact density for table rows and cards. */
	compact?: boolean
	/** Cap rendered chips and show a `+N` indicator for overflow. */
	maxItems?: number
	/** Show a subtle `Snapshot` badge when `earthly:role/snapshot` is present. */
	showRoles?: boolean
	className?: string
}

type ChipEntry =
	| { kind: 'role'; value: string; label: string }
	| { kind: 'topic'; value: string; label: string }
	| { kind: 'region'; value: string; label: string; title?: string }
	| { kind: 'tag'; value: string; label: string }

export function EntityTaxonomyChips({
	topics,
	regions,
	hashtags,
	roles,
	onSelectTopic,
	onSelectRegion,
	onSelectTag,
	activeTopics = [],
	activeRegions = [],
	activeTags = [],
	compact = false,
	maxItems,
	showRoles = false,
	className,
}: EntityTaxonomyChipsProps) {
	const normalized = normalizeTaxonomySelection({
		topics: topics ? [...topics] : [],
		regions: regions ? [...regions] : [],
		hashtags: hashtags ? [...hashtags] : [],
	})

	const items: ChipEntry[] = []
	if (showRoles && roles?.includes('snapshot')) {
		items.push({ kind: 'role', value: 'snapshot', label: 'Snapshot' })
	}
	for (const topic of normalized.topics) {
		items.push({ kind: 'topic', value: topic, label: formatTopicLabel(topic) })
	}
	for (const region of normalized.regions) {
		const name = getCountryName(region)
		items.push({
			kind: 'region',
			value: region,
			label: region,
			title: name ? `${region} — ${name}` : region,
		})
	}
	for (const tag of normalized.hashtags) {
		items.push({ kind: 'tag', value: tag, label: `#${tag}` })
	}

	if (items.length === 0) return null

	const limit = maxItems !== undefined && maxItems > 0 ? maxItems : items.length
	const visible = items.slice(0, limit)
	const overflowCount = items.length - visible.length

	const baseStaticClass = compact
		? 'inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] leading-tight font-medium'
		: 'inline-flex min-h-6 items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px] font-medium'
	const baseButtonClass = cn(
		compact
			? 'inline-flex min-h-6 items-center gap-1 rounded-sm border px-1.5 py-0.5 text-[10px] leading-tight font-medium transition-colors'
			: 'inline-flex min-h-7 items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px] font-medium transition-colors',
		'cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
	)

	return (
		<div className={cn('flex flex-wrap items-center gap-1', className)}>
			{visible.map((item) => {
				if (item.kind === 'role') {
					return (
						<span
							key="role:snapshot"
							className={cn(
								baseStaticClass,
								'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
							)}
						>
							<Layers className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
							<span>{item.label}</span>
						</span>
					)
				}

				if (item.kind === 'topic') {
					const active = activeTopics.includes(item.value)
					const styleClass = active
						? 'border-primary bg-primary/20 text-foreground'
						: 'border-primary/35 bg-primary/10 text-foreground hover:bg-primary/20'
					if (onSelectTopic) {
						return (
							<button
								key={`topic:${item.value}`}
								type="button"
								aria-pressed={active}
								aria-label={`Filter by topic ${item.label}`}
								onClick={(event) => {
									event.stopPropagation()
									onSelectTopic(item.value)
								}}
								className={cn(baseButtonClass, styleClass)}
							>
								<span>{item.label}</span>
							</button>
						)
					}
					return (
						<span
							key={`topic:${item.value}`}
							className={cn(baseStaticClass, 'border-primary/35 bg-primary/10 text-foreground')}
						>
							{item.label}
						</span>
					)
				}

				if (item.kind === 'region') {
					const active = activeRegions.includes(item.value)
					const styleClass = active
						? 'border-foreground bg-foreground/15 text-foreground'
						: 'border-border bg-muted/60 text-foreground hover:bg-muted'
					if (onSelectRegion) {
						return (
							<button
								key={`region:${item.value}`}
								type="button"
								aria-pressed={active}
								aria-label={`Filter by region ${item.title ?? item.label}`}
								title={item.title}
								onClick={(event) => {
									event.stopPropagation()
									onSelectRegion(item.value)
								}}
								className={cn(baseButtonClass, 'font-mono', styleClass)}
							>
								<Globe2 className="h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
								<span>{item.label}</span>
							</button>
						)
					}
					return (
						<span
							key={`region:${item.value}`}
							title={item.title}
							className={cn(
								baseStaticClass,
								'border-border bg-muted/60 font-mono text-foreground',
							)}
						>
							<Globe2 className="h-2.5 w-2.5 shrink-0 opacity-75" aria-hidden="true" />
							<span>{item.label}</span>
						</span>
					)
				}

				const active = activeTags.includes(item.value)
				const styleClass = active
					? 'border-info bg-info/25 text-info'
					: 'border-info/30 bg-info/10 text-info hover:bg-info/20'
				if (onSelectTag) {
					return (
						<button
							key={`tag:${item.value}`}
							type="button"
							aria-pressed={active}
							aria-label={`Filter by tag ${item.label}`}
							onClick={(event) => {
								event.stopPropagation()
								onSelectTag(item.value)
							}}
							className={cn(baseButtonClass, styleClass)}
						>
							<span>{item.label}</span>
						</button>
					)
				}
				return (
					<span
						key={`tag:${item.value}`}
						className={cn(baseStaticClass, 'border-info/30 bg-info/10 text-info')}
					>
						{item.label}
					</span>
				)
			})}
			{overflowCount > 0 ? (
				<span
					className={cn(
						baseStaticClass,
						'border-border bg-muted/40 text-muted-foreground',
					)}
				>
					+{overflowCount}
				</span>
			) : null}
		</div>
	)
}
