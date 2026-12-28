/**
 * Extended ISO-8601 / EDTF-subset temporal key parser, deterministic comparator,
 * precision-preserving formatter, and step query resolver for Time Maps (kind 37528).
 *
 * Supported grammar:
 *   `[-]YYYY[YY][-MM[-DD[THH:MM[:SS]Z]]]`
 *
 * Examples:
 *   - `-0490` (year precision, BCE)
 *   - `-0044-03-15` (day precision, BCE)
 *   - `1618` (year precision)
 *   - `1618-05` (month precision)
 *   - `2026-12-27` (day precision)
 *   - `2026-12-27T14:00Z` (minute precision, UTC)
 *   - `2026-12-27T14:05:30Z` (second precision, UTC)
 *
 * Deliberately avoids JS `Date` for parsing and sorting so historical and BCE
 * years compare deterministically across TypeScript, Go, and Dart/Rust.
 */

export type TemporalPrecision = 'year' | 'month' | 'day' | 'minute' | 'second'

export type TemporalSortTuple = readonly [
	year: number,
	month: number,
	day: number,
	secondsOfDay: number,
]

export interface ParsedTemporalKey {
	readonly raw: string
	readonly precision: TemporalPrecision
	readonly year: number
	readonly month?: number
	readonly day?: number
	readonly hour?: number
	readonly minute?: number
	readonly second?: number
	/** Seconds since midnight UTC when time is present (`0..86399`); undefined otherwise. */
	readonly secondsOfDay?: number
	/** Deterministic numeric sort tuple: `[year, month ?? 0, day ?? 0, secondsOfDay ?? -1]`. */
	readonly sortTuple: TemporalSortTuple
}

export interface TimeMapStepQuery {
	readonly at?: string
	readonly step?: string
}

const TEMPORAL_KEY_PATTERN =
	/^(-?\d{4,6})(?:-(0[1-9]|1[0-2])(?:-(0[1-9]|[12]\d|3[01])(?:T([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?Z)?)?)?$/u

const SHORT_MONTHS = Object.freeze([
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
] as const)

/** Proleptic Gregorian leap-year check (handles negative years cleanly). */
export function isLeapYear(year: number): boolean {
	return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

function daysInMonth(year: number, month: number): number {
	switch (month) {
		case 2:
			return isLeapYear(year) ? 29 : 28
		case 4:
		case 6:
		case 9:
		case 11:
			return 30
		default:
			return 31
	}
}

/**
 * Parse and validate an ISO-8601 extended / EDTF-subset temporal string.
 * Returns `null` on invalid grammar, negative zero (`-0000`), or impossible
 * calendar dates (such as `2026-02-30` or `2026-04-31`). Never throws.
 */
export function parseTemporalKey(value: string): ParsedTemporalKey | null {
	if (typeof value !== 'string') return null
	const match = TEMPORAL_KEY_PATTERN.exec(value)
	if (!match) return null

	const yearStr = match[1]
	const monthStr = match[2]
	const dayStr = match[3]
	const hourStr = match[4]
	const minuteStr = match[5]
	const secondStr = match[6]

	if (!yearStr) return null
	const year = Number.parseInt(yearStr, 10)
	if (!Number.isSafeInteger(year)) return null
	// Reject signed negative zero (-0000 / -00000 / -000000).
	if (yearStr.startsWith('-') && year === 0) return null

	if (monthStr === undefined) {
		return Object.freeze({
			raw: value,
			precision: 'year' as const,
			year,
			sortTuple: Object.freeze([year, 0, 0, -1] as const),
		})
	}

	const month = Number.parseInt(monthStr, 10)
	if (dayStr === undefined) {
		return Object.freeze({
			raw: value,
			precision: 'month' as const,
			year,
			month,
			sortTuple: Object.freeze([year, month, 0, -1] as const),
		})
	}

	const day = Number.parseInt(dayStr, 10)
	if (day < 1 || day > daysInMonth(year, month)) return null

	if (hourStr === undefined || minuteStr === undefined) {
		return Object.freeze({
			raw: value,
			precision: 'day' as const,
			year,
			month,
			day,
			sortTuple: Object.freeze([year, month, day, -1] as const),
		})
	}

	const hour = Number.parseInt(hourStr, 10)
	const minute = Number.parseInt(minuteStr, 10)
	const hasSeconds = secondStr !== undefined
	const second = hasSeconds ? Number.parseInt(secondStr, 10) : undefined
	const secondsOfDay = hour * 3600 + minute * 60 + (second ?? 0)

	return Object.freeze({
		raw: value,
		precision: hasSeconds ? ('second' as const) : ('minute' as const),
		year,
		month,
		day,
		hour,
		minute,
		...(second !== undefined ? { second } : {}),
		secondsOfDay,
		sortTuple: Object.freeze([year, month, day, secondsOfDay] as const),
	})
}

/** True iff `value` is a valid ISO-8601 extended / EDTF-subset temporal key. */
export function isValidTemporalKey(value: unknown): value is string {
	return typeof value === 'string' && parseTemporalKey(value) !== null
}

/**
 * Deterministic numeric tuple comparison: `(year, month ?? 0, day ?? 0, secondsOfDay ?? -1)`.
 * Handles BCE negative years (`-0490` < `-0044` < `1618` < `1618-05` < `2026-12-27` < `2026-12-27T14:00Z`)
 * without JS `Date` quirks. Valid keys always sort before invalid strings.
 */
export function compareTemporalKeys(a: string, b: string): number {
	const parsedA = parseTemporalKey(a)
	const parsedB = parseTemporalKey(b)
	if (parsedA && parsedB) {
		const [yearA, monthA, dayA, secA] = parsedA.sortTuple
		const [yearB, monthB, dayB, secB] = parsedB.sortTuple
		if (yearA !== yearB) return yearA < yearB ? -1 : 1
		if (monthA !== monthB) return monthA < monthB ? -1 : 1
		if (dayA !== dayB) return dayA < dayB ? -1 : 1
		if (secA !== secB) return secA < secB ? -1 : 1
		return 0
	}
	if (parsedA && !parsedB) return -1
	if (!parsedA && parsedB) return 1
	return a < b ? -1 : a > b ? 1 : 0
}

function formatYear(year: number): string {
	return year < 0 ? `${Math.abs(year)} BCE` : String(year)
}

function pad2(n: number): string {
	return String(n).padStart(2, '0')
}

/**
 * Precision-preserving human formatting:
 * - `"1618"` -> `"1618"`
 * - `"-0490"` -> `"490 BCE"`
 * - `"1618-05"` -> `"May 1618"`
 * - `"-0044-03-15"` -> `"Mar 15, 44 BCE"`
 * - `"2026-12-27"` -> `"Dec 27, 2026"`
 * - `"2026-12-27T14:00Z"` -> `"Dec 27, 2026, 14:00 UTC"`
 * - `"2026-12-27T14:05:30Z"` -> `"Dec 27, 2026, 14:05:30 UTC"`
 *
 * Returns `value` unchanged if it is not a valid temporal key (never throws).
 */
export function formatTemporalKey(value: string): string {
	const parsed = parseTemporalKey(value)
	if (!parsed) return value

	const yearLabel = formatYear(parsed.year)
	if (parsed.precision === 'year') {
		return yearLabel
	}

	const monthLabel = SHORT_MONTHS[(parsed.month ?? 1) - 1] ?? ''
	if (parsed.precision === 'month') {
		return `${monthLabel} ${yearLabel}`
	}

	const dateLabel = `${monthLabel} ${parsed.day}, ${yearLabel}`
	if (parsed.precision === 'day') {
		return dateLabel
	}

	const hhmm = `${pad2(parsed.hour ?? 0)}:${pad2(parsed.minute ?? 0)}`
	if (parsed.precision === 'minute') {
		return `${dateLabel}, ${hhmm} UTC`
	}

	return `${dateLabel}, ${hhmm}:${pad2(parsed.second ?? 0)} UTC`
}

/**
 * Format a temporal point or range (`at` .. optional `end`), preserving precision.
 * When `end` is absent or identical to `at`, formats only `at`.
 */
export function formatTemporalRange(at: string, end?: string): string {
	const startFormatted = formatTemporalKey(at)
	if (!end || end === at) return startFormatted
	const endFormatted = formatTemporalKey(end)
	if (!endFormatted || endFormatted === startFormatted) return startFormatted
	return `${startFormatted} – ${endFormatted}`
}

/**
 * Deterministically sort Time Map steps chronologically by `at`, tie-breaking
 * by original array index. Does not mutate the input array.
 */
export function sortTimeMapSteps<T extends { readonly at: string }>(steps: readonly T[]): T[] {
	return steps
		.map((step, index) => ({ step, index }))
		.sort((left, right) => {
			const cmp = compareTemporalKeys(left.step.at, right.step.at)
			return cmp !== 0 ? cmp : left.index - right.index
		})
		.map((entry) => entry.step)
}

function isTemporalBoundaryPrefix(prefix: string, full: string): boolean {
	if (full === prefix) return true
	if (!full.startsWith(prefix)) return false
	const boundary = full[prefix.length]
	return boundary === '-' || boundary === 'T' || boundary === ':'
}

/**
 * Resolve the active step from a list of steps and an optional query `{ at?, step? }`:
 *   1. Exact `step.id` match (when `query.step` is provided)
 *   2. Special `query.at` keywords `'latest'` (last chronological) or `'first'` (first chronological)
 *   3. Exact `step.at` match (string equality first, then identical temporal sort tuple)
 *   4. Closest boundary-aligned prefix match on `at`:
 *      - Forward prefix (`query.at` is a prefix of `step.at`, e.g. `2026-12` -> earliest step in Dec 2026)
 *      - Reverse prefix (`step.at` is a prefix of `query.at`, e.g. `2026-12-27T14:00Z` -> longest matching `step.at` like `2026-12-27`)
 *   5. `defaultLanding` (`'latest'` = last chronological step, `'first'` = first chronological step)
 */
export function resolveTimeMapStep<T extends { readonly id: string; readonly at: string }>(
	steps: readonly T[],
	query: TimeMapStepQuery = {},
	defaultLanding: 'latest' | 'first' = 'latest',
): T | undefined {
	if (steps.length === 0) return undefined
	const ordered = sortTimeMapSteps(steps)

	const requestedStep = query.step?.trim()
	if (requestedStep) {
		const exactById = ordered.find((candidate) => candidate.id === requestedStep)
		if (exactById) return exactById
	}

	const requestedAt = query.at?.trim()
	if (requestedAt) {
		if (requestedAt === 'latest') return ordered[ordered.length - 1]
		if (requestedAt === 'first') return ordered[0]

		const exactByAt = ordered.find((candidate) => candidate.at === requestedAt)
		if (exactByAt) return exactByAt

		if (isValidTemporalKey(requestedAt)) {
			const tupleExact = ordered.find(
				(candidate) =>
					isValidTemporalKey(candidate.at) && compareTemporalKeys(candidate.at, requestedAt) === 0,
			)
			if (tupleExact) return tupleExact

			// Forward prefix: query is coarser than step.at (e.g. "2026-12" -> "2026-12-01").
			const forwardMatch = ordered.find((candidate) =>
				isTemporalBoundaryPrefix(requestedAt, candidate.at),
			)
			if (forwardMatch) return forwardMatch

			// Reverse prefix: query is finer than step.at (e.g. "2026-12-27T14:00Z" -> "2026-12-27").
			// Pick the most specific (longest) matching step.at.
			let bestReverse: T | undefined
			for (const candidate of ordered) {
				if (!isTemporalBoundaryPrefix(candidate.at, requestedAt)) continue
				if (!bestReverse || candidate.at.length > bestReverse.at.length) {
					bestReverse = candidate
				}
			}
			if (bestReverse) return bestReverse
		}
	}

	return defaultLanding === 'first' ? ordered[0] : ordered[ordered.length - 1]
}

/** Spec alias for `resolveTimeMapStep`. */
export const resolveStepFromQuery = resolveTimeMapStep
