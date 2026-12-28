import { ChevronLeft, ChevronRight, FastForward, Pause, Play } from 'lucide-react'
import { useEffect, useId, useMemo, useRef, type CSSProperties } from 'react'
import { formatTemporalRange, type TimeMapStepV1 } from '@/lib/nostr/time-map'
import { cn } from '@/lib/utils'

export interface TimeMapScrubberDockProps {
	readonly steps: readonly TimeMapStepV1[]
	readonly activeIndex: number
	readonly onSelectIndex: (index: number) => void
	readonly isPlaying: boolean
	readonly onTogglePlay: () => void
	readonly cadenceMs: number
	readonly onCadenceChange?: (ms: number) => void
	readonly prefersReducedMotion?: boolean
	readonly className?: string
}

const CADENCE_OPTIONS = [
	{ label: '1.5s', ms: 1500 },
	{ label: '3s', ms: 3000 },
	{ label: '5s', ms: 5000 },
] as const

/**
 * Floating bottom chronological scrubber dock for Time Maps (kind 37528).
 *
 * Uses a native `<input type="range">` with `aria-valuetext` and synced CSS
 * progress custom properties, `<nav aria-label="Time map timeline">` landmark,
 * native `<button type="button">` controls, and `aria-current="step"` tick dots.
 */
export function TimeMapScrubberDock({
	steps,
	activeIndex,
	onSelectIndex,
	isPlaying,
	onTogglePlay,
	cadenceMs,
	onCadenceChange,
	prefersReducedMotion = false,
	className,
}: TimeMapScrubberDockProps) {
	const sliderId = useId()
	const sliderRef = useRef<HTMLInputElement>(null)
	const stepCount = steps.length
	const clampedIndex = stepCount > 0 ? Math.min(Math.max(0, activeIndex), stepCount - 1) : 0
	const activeStep = steps[clampedIndex]
	const isFirst = clampedIndex <= 0
	const isLatest = stepCount === 0 || clampedIndex >= stepCount - 1
	const maxIndex = Math.max(0, stepCount - 1)

	const activeDateText = useMemo(
		() => (activeStep ? formatTemporalRange(activeStep.at, activeStep.end) : ''),
		[activeStep],
	)

	const valueText = activeStep
		? `${activeDateText}${activeStep.label ? ` — ${activeStep.label}` : ''} (step ${clampedIndex + 1} of ${stepCount})`
		: 'No steps'

	// Keep CSS custom properties synced for browsers without typed CSS attr().
	useEffect(() => {
		const el = sliderRef.current
		if (!el) return
		el.style.setProperty('--attr-min', '0')
		el.style.setProperty('--attr-max', String(maxIndex))
		el.style.setProperty('--control-value', String(clampedIndex))
	}, [clampedIndex, maxIndex])

	if (stepCount === 0) return null

	const sliderStyle = {
		'--attr-min': 0,
		'--attr-max': maxIndex,
		'--control-value': clampedIndex,
	} as CSSProperties

	// Cap visible direct tick buttons when a series has many steps so the dock stays clean.
	const showDirectTicks = stepCount > 1 && stepCount <= 24

	return (
		<div className={cn('tm-scrubber-dock', className)}>
			<nav aria-label="Time map timeline" className="tm-scrubber-dock__panel">
				{/* Active date, label badge, step position, and Jump to Latest */}
				<div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
					<span
						className="inline-flex items-center border border-primary/40 bg-primary/10 px-2 py-0.5 font-mono text-xs font-semibold text-foreground"
						data-testid="timemap-active-date"
					>
						{activeDateText}
					</span>
					{activeStep?.label?.trim() ? (
						<span
							className="truncate text-xs font-medium text-foreground"
							data-testid="timemap-active-label"
						>
							{activeStep.label.trim()}
						</span>
					) : null}
					<span className="ml-auto font-mono text-[11px] text-muted-foreground">
						{clampedIndex + 1} / {stepCount}
					</span>
					{!isLatest ? (
						<button
							type="button"
							onClick={() => onSelectIndex(stepCount - 1)}
							className="tm-scrubber-btn inline-flex min-h-7 items-center gap-1 border border-border bg-background/80 px-2 text-[11px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						>
							<FastForward className="h-3 w-3" aria-hidden="true" />
							Latest
						</button>
					) : null}
				</div>

				{/* Transport controls + native range scrubber */}
				<div className="flex items-center gap-2">
					<div className="flex shrink-0 items-center gap-1">
						<button
							type="button"
							onClick={() => onSelectIndex(Math.max(0, clampedIndex - 1))}
							disabled={isFirst}
							aria-label="Previous step"
							className="tm-scrubber-btn inline-flex min-h-8 min-w-8 items-center justify-center border border-border bg-background/80 text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						>
							<ChevronLeft className="h-4 w-4" aria-hidden="true" />
						</button>

						<button
							type="button"
							onClick={onTogglePlay}
							disabled={stepCount < 2}
							aria-label={isPlaying ? 'Pause timeline playback' : 'Play timeline playback'}
							title={
								prefersReducedMotion && !isPlaying
									? 'Reduced motion is enabled — click Play to step automatically'
									: undefined
							}
							className="tm-scrubber-btn inline-flex min-h-8 items-center justify-center gap-1 border border-border bg-background/80 px-2.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						>
							{isPlaying ? (
								<>
									<Pause className="h-3.5 w-3.5" aria-hidden="true" />
									<span>Pause</span>
								</>
							) : (
								<>
									<Play className="h-3.5 w-3.5" aria-hidden="true" />
									<span>Play</span>
								</>
							)}
						</button>

						<button
							type="button"
							onClick={() => onSelectIndex(Math.min(stepCount - 1, clampedIndex + 1))}
							disabled={isLatest}
							aria-label="Next step"
							className="tm-scrubber-btn inline-flex min-h-8 min-w-8 items-center justify-center border border-border bg-background/80 text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
						>
							<ChevronRight className="h-4 w-4" aria-hidden="true" />
						</button>
					</div>

					{/* Native range slider */}
					<div className="min-w-0 flex-1">
						<label htmlFor={sliderId} className="tm-visually-hidden">
							Chronological step
						</label>
						<input
							ref={sliderRef}
							id={sliderId}
							type="range"
							min={0}
							max={maxIndex}
							step={1}
							value={clampedIndex}
							disabled={stepCount < 2}
							aria-valuetext={valueText}
							style={sliderStyle}
							onChange={(event) => {
								const next = Number.parseInt(event.currentTarget.value, 10)
								if (Number.isFinite(next)) onSelectIndex(next)
							}}
							className="tm-slider"
						/>
					</div>

					{onCadenceChange && stepCount > 1 ? (
						<div className="hidden shrink-0 items-center sm:flex">
							<label htmlFor={`${sliderId}-cadence`} className="tm-visually-hidden">
								Playback speed
							</label>
							<select
								id={`${sliderId}-cadence`}
								value={cadenceMs}
								onChange={(event) => onCadenceChange(Number(event.target.value))}
								className="min-h-8 border border-border bg-background/80 px-1.5 font-mono text-[11px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
							>
								{CADENCE_OPTIONS.map((opt) => (
									<option key={opt.ms} value={opt.ms}>
										{opt.label}
									</option>
								))}
							</select>
						</div>
					) : null}
				</div>

				{/* Interactive step ticks */}
				{showDirectTicks ? (
					<ol
						className="mt-1 flex items-center justify-between gap-1 overflow-x-auto"
						aria-label="Timeline steps"
					>
						{steps.map((step, index) => {
							const isCurrent = index === clampedIndex
							const stepDate = formatTemporalRange(step.at, step.end)
							return (
								<li key={step.id} className="shrink-0">
									<button
										type="button"
										onClick={() => onSelectIndex(index)}
										aria-current={isCurrent ? 'step' : undefined}
										aria-label={`${stepDate}${step.label ? ` — ${step.label}` : ''}`}
										className={cn(
											'inline-flex min-h-6 min-w-6 items-center justify-center px-1 font-mono text-[10px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
											isCurrent
												? 'bg-primary font-semibold text-primary-foreground'
												: 'text-muted-foreground hover:bg-muted hover:text-foreground',
										)}
									>
										<span
											className={cn(
												'h-1.5 w-1.5 rounded-full',
												isCurrent ? 'bg-primary-foreground' : 'bg-current opacity-60',
											)}
											aria-hidden="true"
										/>
									</button>
								</li>
							)
						})}
					</ol>
				) : null}
			</nav>
		</div>
	)
}
