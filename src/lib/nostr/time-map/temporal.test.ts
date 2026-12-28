import { describe, expect, test } from 'bun:test'
import {
	compareTemporalKeys,
	formatTemporalKey,
	formatTemporalRange,
	isLeapYear,
	isValidTemporalKey,
	parseTemporalKey,
	resolveStepFromQuery,
	resolveTimeMapStep,
	sortTimeMapSteps,
} from './temporal'

describe('temporal EDTF / ISO-8601 parser & validator', () => {
	test('parses all five supported precisions including BCE negative years', () => {
		expect(parseTemporalKey('-0490')).toEqual({
			raw: '-0490',
			precision: 'year',
			year: -490,
			sortTuple: [-490, 0, 0, -1],
		})
		expect(parseTemporalKey('1618')).toEqual({
			raw: '1618',
			precision: 'year',
			year: 1618,
			sortTuple: [1618, 0, 0, -1],
		})
		expect(parseTemporalKey('1618-05')).toEqual({
			raw: '1618-05',
			precision: 'month',
			year: 1618,
			month: 5,
			sortTuple: [1618, 5, 0, -1],
		})
		expect(parseTemporalKey('-0044-03-15')).toEqual({
			raw: '-0044-03-15',
			precision: 'day',
			year: -44,
			month: 3,
			day: 15,
			sortTuple: [-44, 3, 15, -1],
		})
		expect(parseTemporalKey('2026-12-27T14:00Z')).toEqual({
			raw: '2026-12-27T14:00Z',
			precision: 'minute',
			year: 2026,
			month: 12,
			day: 27,
			hour: 14,
			minute: 0,
			secondsOfDay: 14 * 3600,
			sortTuple: [2026, 12, 27, 14 * 3600],
		})
		expect(parseTemporalKey('2026-12-27T14:05:30Z')).toEqual({
			raw: '2026-12-27T14:05:30Z',
			precision: 'second',
			year: 2026,
			month: 12,
			day: 27,
			hour: 14,
			minute: 5,
			second: 30,
			secondsOfDay: 14 * 3600 + 5 * 60 + 30,
			sortTuple: [2026, 12, 27, 14 * 3600 + 5 * 60 + 30],
		})
		expect(parseTemporalKey('-10000')?.year).toBe(-10000)
		expect(parseTemporalKey('120000')?.year).toBe(120000)
	})

	test('validates calendar days and proleptic Gregorian leap years', () => {
		expect(isLeapYear(2024)).toBe(true)
		expect(isLeapYear(2000)).toBe(true)
		expect(isLeapYear(1900)).toBe(false)
		expect(isLeapYear(2026)).toBe(false)
		expect(isLeapYear(-44)).toBe(true)
		expect(isLeapYear(-45)).toBe(false)

		expect(isValidTemporalKey('2024-02-29')).toBe(true)
		expect(isValidTemporalKey('2000-02-29')).toBe(true)
		expect(isValidTemporalKey('-0044-02-29')).toBe(true)
		expect(isValidTemporalKey('2026-02-28')).toBe(true)
		expect(isValidTemporalKey('2026-04-30')).toBe(true)

		expect(isValidTemporalKey('2026-02-29')).toBe(false)
		expect(isValidTemporalKey('1900-02-29')).toBe(false)
		expect(isValidTemporalKey('-0045-02-29')).toBe(false)
		expect(isValidTemporalKey('2026-02-30')).toBe(false)
		expect(isValidTemporalKey('2026-04-31')).toBe(false)
		expect(isValidTemporalKey('2026-06-31')).toBe(false)
		expect(isValidTemporalKey('2026-09-31')).toBe(false)
		expect(isValidTemporalKey('2026-11-31')).toBe(false)
	})

	test('rejects invalid grammar, negative zero, non-UTC offsets, and non-strings', () => {
		const invalid = [
			'',
			'44',
			'161',
			'-0000',
			'-0000-01-01',
			'2026-00-01',
			'2026-13-01',
			'2026-01-00',
			'2026-01-32',
			'2026-12-27T24:00Z',
			'2026-12-27T14:60Z',
			'2026-12-27T14:00:60Z',
			'2026-12-27T14:00',
			'2026-12-27T14:00+02:00',
			'2026-12-27 14:00Z',
			' 2026-12-27',
			'2026-12-27 ',
			'not-a-date',
			'latest',
		]
		for (const candidate of invalid) {
			expect(isValidTemporalKey(candidate)).toBe(false)
			expect(parseTemporalKey(candidate)).toBeNull()
		}
		expect(isValidTemporalKey(null)).toBe(false)
		expect(isValidTemporalKey(2026)).toBe(false)
	})
})

describe('deterministic compareTemporalKeys', () => {
	test('sorts BCE, ancient, early modern, and UTC datetimes without JS Date quirks', () => {
		const ordered = [
			'-10000',
			'-0490',
			'-0044',
			'-0044-03',
			'-0044-03-15',
			'0476',
			'1618',
			'1618-05',
			'1618-05-23',
			'2026-12-27',
			'2026-12-27T00:00Z',
			'2026-12-27T14:00Z',
			'2026-12-27T14:00:01Z',
			'2026-12-28',
		]
		const shuffled = [...ordered].reverse()
		expect(shuffled.sort(compareTemporalKeys)).toEqual(ordered)

		for (let i = 0; i < ordered.length - 1; i += 1) {
			expect(compareTemporalKeys(ordered[i]!, ordered[i + 1]!)).toBeLessThan(0)
			expect(compareTemporalKeys(ordered[i + 1]!, ordered[i]!)).toBeGreaterThan(0)
			expect(compareTemporalKeys(ordered[i]!, ordered[i]!)).toBe(0)
		}
	})

	test('treats T14:00Z and T14:00:00Z as equal and sorts valid keys before invalid strings', () => {
		expect(compareTemporalKeys('2026-12-27T14:00Z', '2026-12-27T14:00:00Z')).toBe(0)
		expect(compareTemporalKeys('2026-12-27', 'not-a-date')).toBeLessThan(0)
		expect(compareTemporalKeys('not-a-date', '2026-12-27')).toBeGreaterThan(0)
	})
})

describe('precision-preserving formatTemporalKey & formatTemporalRange', () => {
	test('formats every precision accurately without adding artificial precision', () => {
		expect(formatTemporalKey('1618')).toBe('1618')
		expect(formatTemporalKey('-0490')).toBe('490 BCE')
		expect(formatTemporalKey('1618-05')).toBe('May 1618')
		expect(formatTemporalKey('-0044-03')).toBe('Mar 44 BCE')
		expect(formatTemporalKey('-0044-03-15')).toBe('Mar 15, 44 BCE')
		expect(formatTemporalKey('2026-12-27')).toBe('Dec 27, 2026')
		expect(formatTemporalKey('2026-01-05')).toBe('Jan 5, 2026')
		expect(formatTemporalKey('2026-12-27T14:00Z')).toBe('Dec 27, 2026, 14:00 UTC')
		expect(formatTemporalKey('2026-12-27T14:05:30Z')).toBe('Dec 27, 2026, 14:05:30 UTC')
		expect(formatTemporalKey('invalid-key')).toBe('invalid-key')
	})

	test('formats single-point and multi-point ranges cleanly', () => {
		expect(formatTemporalRange('1618')).toBe('1618')
		expect(formatTemporalRange('1618', '1618')).toBe('1618')
		expect(formatTemporalRange('1618', '1648')).toBe('1618 – 1648')
		expect(formatTemporalRange('-0044-03-15', '0014-08-19')).toBe('Mar 15, 44 BCE – Aug 19, 14')
		expect(formatTemporalRange('2026-12-27', '2026-12-31')).toBe('Dec 27, 2026 – Dec 31, 2026')
	})
})

describe('sortTimeMapSteps & resolveTimeMapStep', () => {
	const steps = [
		{ id: 'dec-27-pm', at: '2026-12-27T18:00Z' },
		{ id: 'julius', at: '-0044-03-15' },
		{ id: 'dec-27-am', at: '2026-12-27T08:00Z' },
		{ id: 'bohemian', at: '1618-05' },
		{ id: 'thirty-years', at: '1618' },
		{ id: 'tie-a', at: '2026-12-27' },
		{ id: 'tie-b', at: '2026-12-27' },
	]

	test('sorts chronologically by at and breaks ties by original index', () => {
		expect(sortTimeMapSteps(steps).map((s) => s.id)).toEqual([
			'julius',
			'thirty-years',
			'bohemian',
			'tie-a',
			'tie-b',
			'dec-27-am',
			'dec-27-pm',
		])
	})

	test('resolves exact step.id, exact step.at, keywords, closest prefix, and defaultLanding', () => {
		expect(resolveStepFromQuery).toBe(resolveTimeMapStep)
		expect(resolveTimeMapStep([], { at: '2026' })).toBeUndefined()

		// 1. Exact step.id takes priority over at
		expect(resolveTimeMapStep(steps, { step: 'bohemian', at: '2026-12-27' })?.id).toBe('bohemian')

		// 2. Special keywords
		expect(resolveTimeMapStep(steps, { at: 'latest' }, 'first')?.id).toBe('dec-27-pm')
		expect(resolveTimeMapStep(steps, { at: 'first' }, 'latest')?.id).toBe('julius')

		// 3. Exact at match (including minute/second tuple equivalence)
		expect(resolveTimeMapStep(steps, { at: '-0044-03-15' })?.id).toBe('julius')
		expect(resolveTimeMapStep(steps, { at: '2026-12-27T08:00:00Z' })?.id).toBe('dec-27-am')

		// 4. Closest prefix match (forward & reverse) without false partial-digit matches
		expect(resolveTimeMapStep(steps, { at: '2026-12' })?.id).toBe('tie-a')
		expect(resolveTimeMapStep(steps, { at: '1618-05-23' })?.id).toBe('bohemian')
		expect(resolveTimeMapStep(steps, { at: '1618-11-01' })?.id).toBe('thirty-years')
		// Partial-digit non-boundary prefix "202" is invalid and falls back to defaultLanding
		expect(resolveTimeMapStep(steps, { at: '202' }, 'first')?.id).toBe('julius')

		// 5. Fallback to defaultLanding
		expect(resolveTimeMapStep(steps, {}, 'latest')?.id).toBe('dec-27-pm')
		expect(resolveTimeMapStep(steps, {}, 'first')?.id).toBe('julius')
		expect(resolveTimeMapStep(steps, { at: '1999-01-01' }, 'latest')?.id).toBe('dec-27-pm')
		expect(resolveTimeMapStep(steps, { step: 'missing-id' }, 'first')?.id).toBe('julius')
	})
})
