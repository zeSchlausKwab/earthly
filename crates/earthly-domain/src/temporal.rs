//! Extended ISO-8601 / EDTF-subset temporal key parser, deterministic comparator,
//! precision-preserving formatter, and step query resolver for Time Maps (`kind 37528`).
//!
//! Supported grammar:
//!   `[-]YYYY[YY][-MM[-DD[THH:MM[:SS]Z]]]`
//!
//! Examples:
//!   - `-0490` (year precision, BCE)
//!   - `-0044-03-15` (day precision, BCE)
//!   - `1618` (year precision)
//!   - `1618-05` (month precision)
//!   - `2026-12-27` (day precision)
//!   - `2026-12-27T14:00Z` (minute precision, UTC)
//!   - `2026-12-27T14:05:30Z` (second precision, UTC)
//!
//! Deliberately avoids platform date APIs so historical and BCE years compare
//! identically across TypeScript, Go, Dart, and Rust.

use std::cmp::Ordering;

use serde::{Deserialize, Serialize};

/// Granularity of a parsed EDTF / extended ISO-8601 temporal key.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TemporalPrecision {
    Year,
    Month,
    Day,
    Minute,
    Second,
}

/// Deterministic numeric sort tuple: `(year, month ?? 0, day ?? 0, seconds_of_day ?? -1)`.
pub type TemporalSortTuple = (i32, u8, u8, i32);

/// Parsed and calendar-validated EDTF / extended ISO-8601 temporal key.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedTemporalKey {
    pub raw: String,
    pub precision: TemporalPrecision,
    pub year: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub month: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub day: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hour: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub minute: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub second: Option<u8>,
    /// Seconds since midnight UTC when time is present (`0..=86399`); `None` otherwise.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seconds_of_day: Option<i32>,
    /// Deterministic numeric sort tuple: `(year, month ?? 0, day ?? 0, seconds_of_day ?? -1)`.
    pub sort_tuple: TemporalSortTuple,
}

/// Default landing step behavior when no `?at` or `?step` query is supplied.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TimeMapLanding {
    #[default]
    Latest,
    First,
}

/// Optional URL/deep-link query targeting a specific Time Map step.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimeMapStepQuery {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<String>,
}

/// Minimal step interface needed by `sort_time_map_steps` and `resolve_time_map_step`.
pub trait TemporalStep {
    fn step_id(&self) -> &str;
    fn step_at(&self) -> &str;
}

const SHORT_MONTHS: [&str; 12] = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/// Proleptic Gregorian leap-year check (handles negative BCE years cleanly).
pub const fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || year % 400 == 0
}

const fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

fn parse_two_digits(bytes: &[u8]) -> Option<u8> {
    if bytes.len() != 2 || !bytes[0].is_ascii_digit() || !bytes[1].is_ascii_digit() {
        return None;
    }
    Some((bytes[0] - b'0') * 10 + (bytes[1] - b'0'))
}

/// Parse and validate an ISO-8601 extended / EDTF-subset temporal string.
///
/// Returns `None` on invalid grammar, negative zero (`-0000`), or impossible
/// calendar dates (such as `2026-02-30` or `2026-04-31`). Never panics.
pub fn parse_temporal_key(value: &str) -> Option<ParsedTemporalKey> {
    if !value.is_ascii() || value.is_empty() {
        return None;
    }
    let bytes = value.as_bytes();
    let is_negative = bytes[0] == b'-';
    let digit_start = usize::from(is_negative);
    let mut digit_end = digit_start;
    while digit_end < bytes.len() && bytes[digit_end].is_ascii_digit() {
        digit_end += 1;
    }
    let year_digits = digit_end - digit_start;
    if !(4..=6).contains(&year_digits) {
        return None;
    }
    let year: i32 = value[..digit_end].parse().ok()?;
    // Reject signed negative zero (-0000 / -00000 / -000000).
    if is_negative && year == 0 {
        return None;
    }

    let rest = &bytes[digit_end..];
    if rest.is_empty() {
        return Some(ParsedTemporalKey {
            raw: value.to_owned(),
            precision: TemporalPrecision::Year,
            year,
            month: None,
            day: None,
            hour: None,
            minute: None,
            second: None,
            seconds_of_day: None,
            sort_tuple: (year, 0, 0, -1),
        });
    }

    if rest.len() < 3 || rest[0] != b'-' {
        return None;
    }
    let month = parse_two_digits(&rest[1..3])?;
    if !(1..=12).contains(&month) {
        return None;
    }
    let rest = &rest[3..];
    if rest.is_empty() {
        return Some(ParsedTemporalKey {
            raw: value.to_owned(),
            precision: TemporalPrecision::Month,
            year,
            month: Some(month),
            day: None,
            hour: None,
            minute: None,
            second: None,
            seconds_of_day: None,
            sort_tuple: (year, month, 0, -1),
        });
    }

    if rest.len() < 3 || rest[0] != b'-' {
        return None;
    }
    let day = parse_two_digits(&rest[1..3])?;
    if day < 1 || day > days_in_month(year, month) {
        return None;
    }
    let rest = &rest[3..];
    if rest.is_empty() {
        return Some(ParsedTemporalKey {
            raw: value.to_owned(),
            precision: TemporalPrecision::Day,
            year,
            month: Some(month),
            day: Some(day),
            hour: None,
            minute: None,
            second: None,
            seconds_of_day: None,
            sort_tuple: (year, month, day, -1),
        });
    }

    if rest[0] != b'T' {
        return None;
    }
    // Either `THH:MMZ` (len 7) or `THH:MM:SSZ` (len 10).
    let (hour, minute, second, precision) = match rest.len() {
        7 if rest[3] == b':' && rest[6] == b'Z' => {
            let hour = parse_two_digits(&rest[1..3])?;
            let minute = parse_two_digits(&rest[4..6])?;
            (hour, minute, None, TemporalPrecision::Minute)
        }
        10 if rest[3] == b':' && rest[6] == b':' && rest[9] == b'Z' => {
            let hour = parse_two_digits(&rest[1..3])?;
            let minute = parse_two_digits(&rest[4..6])?;
            let second = parse_two_digits(&rest[7..9])?;
            if second > 59 {
                return None;
            }
            (hour, minute, Some(second), TemporalPrecision::Second)
        }
        _ => return None,
    };

    if hour > 23 || minute > 59 {
        return None;
    }

    let seconds_of_day =
        i32::from(hour) * 3600 + i32::from(minute) * 60 + i32::from(second.unwrap_or(0));

    Some(ParsedTemporalKey {
        raw: value.to_owned(),
        precision,
        year,
        month: Some(month),
        day: Some(day),
        hour: Some(hour),
        minute: Some(minute),
        second,
        seconds_of_day: Some(seconds_of_day),
        sort_tuple: (year, month, day, seconds_of_day),
    })
}

/// True iff `value` is a valid ISO-8601 extended / EDTF-subset temporal key.
pub fn is_valid_temporal_key(value: &str) -> bool {
    parse_temporal_key(value).is_some()
}

/// Deterministic numeric 4-tuple comparison: `(year, month ?? 0, day ?? 0, seconds_of_day ?? -1)`.
///
/// Handles BCE negative years (`-0490` < `-0044` < `1618` < `1618-05` < `2026-12-27` <
/// `2026-12-27T14:00Z`) identically across languages. Valid keys always sort before
/// invalid strings.
pub fn compare_temporal_keys(a: &str, b: &str) -> Ordering {
    match (parse_temporal_key(a), parse_temporal_key(b)) {
        (Some(pa), Some(pb)) => pa.sort_tuple.cmp(&pb.sort_tuple),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => a.cmp(b),
    }
}

fn format_year(year: i32) -> String {
    if year < 0 {
        format!("{} BCE", year.unsigned_abs())
    } else {
        year.to_string()
    }
}

/// Precision-preserving human formatting:
/// - `"1618"` -> `"1618"`
/// - `"-0490"` -> `"490 BCE"`
/// - `"1618-05"` -> `"May 1618"`
/// - `"-0044-03-15"` -> `"Mar 15, 44 BCE"`
/// - `"2026-12-27"` -> `"Dec 27, 2026"`
/// - `"2026-12-27T14:00Z"` -> `"Dec 27, 2026, 14:00 UTC"`
/// - `"2026-12-27T14:05:30Z"` -> `"Dec 27, 2026, 14:05:30 UTC"`
///
/// Returns `value` unchanged if it is not a valid temporal key (never panics).
pub fn format_temporal_key(value: &str) -> String {
    let Some(parsed) = parse_temporal_key(value) else {
        return value.to_owned();
    };

    let year_label = format_year(parsed.year);
    if parsed.precision == TemporalPrecision::Year {
        return year_label;
    }

    let month_idx = usize::from(parsed.month.unwrap_or(1).saturating_sub(1));
    let month_label = SHORT_MONTHS.get(month_idx).copied().unwrap_or_default();
    if parsed.precision == TemporalPrecision::Month {
        return format!("{month_label} {year_label}");
    }

    let date_label = format!("{month_label} {}, {year_label}", parsed.day.unwrap_or(1));
    if parsed.precision == TemporalPrecision::Day {
        return date_label;
    }

    let hour = parsed.hour.unwrap_or(0);
    let minute = parsed.minute.unwrap_or(0);
    if parsed.precision == TemporalPrecision::Minute {
        return format!("{date_label}, {hour:02}:{minute:02} UTC");
    }

    let second = parsed.second.unwrap_or(0);
    format!("{date_label}, {hour:02}:{minute:02}:{second:02} UTC")
}

/// Format a temporal point or range (`at` .. optional `end`), preserving precision.
/// When `end` is absent, empty, or formats identically to `at`, formats only `at`.
pub fn format_temporal_range(at: &str, end: Option<&str>) -> String {
    let start_formatted = format_temporal_key(at);
    let Some(end_raw) = end else {
        return start_formatted;
    };
    if end_raw.is_empty() || end_raw == at {
        return start_formatted;
    }
    let end_formatted = format_temporal_key(end_raw);
    if end_formatted.is_empty() || end_formatted == start_formatted {
        return start_formatted;
    }
    format!("{start_formatted} \u{2013} {end_formatted}")
}

/// Deterministically sort Time Map steps chronologically by `at`, tie-breaking
/// by original slice index. Does not mutate the input slice.
pub fn sort_time_map_steps<T: TemporalStep + Clone>(steps: &[T]) -> Vec<T> {
    let mut out = steps.to_vec();
    out.sort_by(|left, right| compare_temporal_keys(left.step_at(), right.step_at()));
    out
}

fn is_temporal_boundary_prefix(prefix: &str, full: &str) -> bool {
    if full == prefix {
        return true;
    }
    let Some(rest) = full.strip_prefix(prefix) else {
        return false;
    };
    matches!(rest.as_bytes().first(), Some(b'-' | b'T' | b':'))
}

/// Resolve the active step from a list of steps and an optional query `{ at?, step? }`:
///   1. Exact `step.id` match (when `query.step` is provided)
///   2. Special `query.at` keywords `"latest"` (last chronological) or `"first"` (first chronological)
///   3. Exact `step.at` match (string equality first, then identical temporal sort tuple)
///   4. Closest boundary-aligned prefix match on `at`:
///      - Forward prefix (`query.at` is a prefix of `step.at`, e.g. `2026-12` -> earliest step in Dec 2026)
///      - Reverse prefix (`step.at` is a prefix of `query.at`, e.g. `2026-12-27T14:00Z` -> longest matching `step.at` like `2026-12-27`)
///   5. `default_landing` (`Latest` = last chronological step, `First` = first chronological step)
pub fn resolve_time_map_step<'a, T: TemporalStep>(
    steps: &'a [T],
    query: &TimeMapStepQuery,
    default_landing: TimeMapLanding,
) -> Option<&'a T> {
    if steps.is_empty() {
        return None;
    }
    let mut ordered: Vec<&'a T> = steps.iter().collect();
    ordered.sort_by(|left, right| compare_temporal_keys(left.step_at(), right.step_at()));

    if let Some(requested_step) = query
        .step
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(exact_by_id) = ordered
            .iter()
            .copied()
            .find(|candidate| candidate.step_id() == requested_step)
        {
            return Some(exact_by_id);
        }
    }

    if let Some(requested_at) = query.at.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if requested_at == "latest" {
            return ordered.last().copied();
        }
        if requested_at == "first" {
            return ordered.first().copied();
        }

        if let Some(exact_by_at) = ordered
            .iter()
            .copied()
            .find(|candidate| candidate.step_at() == requested_at)
        {
            return Some(exact_by_at);
        }

        if is_valid_temporal_key(requested_at) {
            if let Some(tuple_exact) = ordered.iter().copied().find(|candidate| {
                is_valid_temporal_key(candidate.step_at())
                    && compare_temporal_keys(candidate.step_at(), requested_at) == Ordering::Equal
            }) {
                return Some(tuple_exact);
            }

            // Forward prefix: query is coarser than step.at (e.g. "2026-12" -> "2026-12-01").
            if let Some(forward_match) = ordered
                .iter()
                .copied()
                .find(|candidate| is_temporal_boundary_prefix(requested_at, candidate.step_at()))
            {
                return Some(forward_match);
            }

            // Reverse prefix: query is finer than step.at (e.g. "2026-12-27T14:00Z" -> "2026-12-27").
            // Pick the most specific (longest) matching step.at.
            let mut best_reverse: Option<&'a T> = None;
            for candidate in &ordered {
                if !is_temporal_boundary_prefix(candidate.step_at(), requested_at) {
                    continue;
                }
                if best_reverse
                    .map_or(true, |best| candidate.step_at().len() > best.step_at().len())
                {
                    best_reverse = Some(*candidate);
                }
            }
            if best_reverse.is_some() {
                return best_reverse;
            }
        }
    }

    match default_landing {
        TimeMapLanding::First => ordered.first().copied(),
        TimeMapLanding::Latest => ordered.last().copied(),
    }
}

/// Spec alias for `resolve_time_map_step`.
pub fn resolve_step_from_query<'a, T: TemporalStep>(
    steps: &'a [T],
    query: &TimeMapStepQuery,
    default_landing: TimeMapLanding,
) -> Option<&'a T> {
    resolve_time_map_step(steps, query, default_landing)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Debug, Eq, PartialEq)]
    struct StubStep {
        id: &'static str,
        at: &'static str,
    }

    impl TemporalStep for StubStep {
        fn step_id(&self) -> &str {
            self.id
        }

        fn step_at(&self) -> &str {
            self.at
        }
    }

    #[test]
    fn parses_all_five_precisions_including_bce_and_extended_years() {
        assert_eq!(
            parse_temporal_key("-0490"),
            Some(ParsedTemporalKey {
                raw: "-0490".to_owned(),
                precision: TemporalPrecision::Year,
                year: -490,
                month: None,
                day: None,
                hour: None,
                minute: None,
                second: None,
                seconds_of_day: None,
                sort_tuple: (-490, 0, 0, -1),
            })
        );
        assert_eq!(
            parse_temporal_key("1618"),
            Some(ParsedTemporalKey {
                raw: "1618".to_owned(),
                precision: TemporalPrecision::Year,
                year: 1618,
                month: None,
                day: None,
                hour: None,
                minute: None,
                second: None,
                seconds_of_day: None,
                sort_tuple: (1618, 0, 0, -1),
            })
        );
        assert_eq!(
            parse_temporal_key("1618-05"),
            Some(ParsedTemporalKey {
                raw: "1618-05".to_owned(),
                precision: TemporalPrecision::Month,
                year: 1618,
                month: Some(5),
                day: None,
                hour: None,
                minute: None,
                second: None,
                seconds_of_day: None,
                sort_tuple: (1618, 5, 0, -1),
            })
        );
        assert_eq!(
            parse_temporal_key("-0044-03-15"),
            Some(ParsedTemporalKey {
                raw: "-0044-03-15".to_owned(),
                precision: TemporalPrecision::Day,
                year: -44,
                month: Some(3),
                day: Some(15),
                hour: None,
                minute: None,
                second: None,
                seconds_of_day: None,
                sort_tuple: (-44, 3, 15, -1),
            })
        );
        assert_eq!(
            parse_temporal_key("2026-12-27T14:00Z"),
            Some(ParsedTemporalKey {
                raw: "2026-12-27T14:00Z".to_owned(),
                precision: TemporalPrecision::Minute,
                year: 2026,
                month: Some(12),
                day: Some(27),
                hour: Some(14),
                minute: Some(0),
                second: None,
                seconds_of_day: Some(14 * 3600),
                sort_tuple: (2026, 12, 27, 14 * 3600),
            })
        );
        assert_eq!(
            parse_temporal_key("2026-12-27T14:05:30Z"),
            Some(ParsedTemporalKey {
                raw: "2026-12-27T14:05:30Z".to_owned(),
                precision: TemporalPrecision::Second,
                year: 2026,
                month: Some(12),
                day: Some(27),
                hour: Some(14),
                minute: Some(5),
                second: Some(30),
                seconds_of_day: Some(14 * 3600 + 5 * 60 + 30),
                sort_tuple: (2026, 12, 27, 14 * 3600 + 5 * 60 + 30),
            })
        );
        assert_eq!(parse_temporal_key("-10000").unwrap().year, -10_000);
        assert_eq!(parse_temporal_key("120000").unwrap().year, 120_000);
        assert_eq!(parse_temporal_key("0000").unwrap().year, 0);
    }

    #[test]
    fn validates_calendar_days_and_proleptic_gregorian_leap_years() {
        assert!(is_leap_year(2024));
        assert!(is_leap_year(2000));
        assert!(!is_leap_year(1900));
        assert!(!is_leap_year(2026));
        assert!(is_leap_year(-44));
        assert!(!is_leap_year(-45));

        assert!(is_valid_temporal_key("2024-02-29"));
        assert!(is_valid_temporal_key("2000-02-29"));
        assert!(is_valid_temporal_key("-0044-02-29"));
        assert!(is_valid_temporal_key("2026-02-28"));
        assert!(is_valid_temporal_key("2026-04-30"));

        assert!(!is_valid_temporal_key("2026-02-29"));
        assert!(!is_valid_temporal_key("1900-02-29"));
        assert!(!is_valid_temporal_key("-0045-02-29"));
        assert!(!is_valid_temporal_key("2026-02-30"));
        assert!(!is_valid_temporal_key("2026-04-31"));
        assert!(!is_valid_temporal_key("2026-06-31"));
        assert!(!is_valid_temporal_key("2026-09-31"));
        assert!(!is_valid_temporal_key("2026-11-31"));
    }

    #[test]
    fn rejects_invalid_grammar_negative_zero_and_non_utc_offsets() {
        let invalid = [
            "",
            "44",
            "161",
            "-0000",
            "-00000",
            "-000000",
            "-0000-01-01",
            "2026-00-01",
            "2026-13-01",
            "2026-01-00",
            "2026-01-32",
            "2026-12-27T24:00Z",
            "2026-12-27T14:60Z",
            "2026-12-27T14:00:60Z",
            "2026-12-27T14:00",
            "2026-12-27T14:00+02:00",
            "2026-12-27 14:00Z",
            " 2026-12-27",
            "2026-12-27 ",
            "not-a-date",
            "latest",
            "2026-12-27T14:00:00ZZ",
            "1234567",
        ];
        for candidate in invalid {
            assert!(
                !is_valid_temporal_key(candidate),
                "expected invalid temporal key: {candidate:?}"
            );
            assert!(parse_temporal_key(candidate).is_none());
        }
    }

    #[test]
    fn sorts_bce_historical_and_utc_datetimes_deterministically() {
        let ordered = [
            "-10000",
            "-0490",
            "-0044",
            "-0044-03",
            "-0044-03-15",
            "0476",
            "1618",
            "1618-05",
            "1618-05-23",
            "2026-12-27",
            "2026-12-27T00:00Z",
            "2026-12-27T14:00Z",
            "2026-12-27T14:00:01Z",
            "2026-12-28",
        ];
        let mut shuffled: Vec<&str> = ordered.iter().copied().rev().collect();
        shuffled.sort_by(|a, b| compare_temporal_keys(a, b));
        assert_eq!(shuffled, ordered);

        for idx in 0..(ordered.len() - 1) {
            assert_eq!(
                compare_temporal_keys(ordered[idx], ordered[idx + 1]),
                Ordering::Less
            );
            assert_eq!(
                compare_temporal_keys(ordered[idx + 1], ordered[idx]),
                Ordering::Greater
            );
            assert_eq!(
                compare_temporal_keys(ordered[idx], ordered[idx]),
                Ordering::Equal
            );
        }

        assert_eq!(
            compare_temporal_keys("2026-12-27T14:00Z", "2026-12-27T14:00:00Z"),
            Ordering::Equal
        );
        assert_eq!(
            compare_temporal_keys("2026-12-27", "not-a-date"),
            Ordering::Less
        );
        assert_eq!(
            compare_temporal_keys("not-a-date", "2026-12-27"),
            Ordering::Greater
        );
    }

    #[test]
    fn formats_temporal_keys_and_ranges_preserving_precision() {
        assert_eq!(format_temporal_key("1618"), "1618");
        assert_eq!(format_temporal_key("-0490"), "490 BCE");
        assert_eq!(format_temporal_key("1618-05"), "May 1618");
        assert_eq!(format_temporal_key("-0044-03"), "Mar 44 BCE");
        assert_eq!(format_temporal_key("-0044-03-15"), "Mar 15, 44 BCE");
        assert_eq!(format_temporal_key("2026-12-27"), "Dec 27, 2026");
        assert_eq!(format_temporal_key("2026-01-05"), "Jan 5, 2026");
        assert_eq!(
            format_temporal_key("2026-12-27T14:00Z"),
            "Dec 27, 2026, 14:00 UTC"
        );
        assert_eq!(
            format_temporal_key("2026-12-27T14:05:30Z"),
            "Dec 27, 2026, 14:05:30 UTC"
        );
        assert_eq!(format_temporal_key("invalid-key"), "invalid-key");

        assert_eq!(format_temporal_range("1618", None), "1618");
        assert_eq!(format_temporal_range("1618", Some("1618")), "1618");
        assert_eq!(
            format_temporal_range("1618", Some("1648")),
            "1618 \u{2013} 1648"
        );
        assert_eq!(
            format_temporal_range("-0044-03-15", Some("0014-08-19")),
            "Mar 15, 44 BCE \u{2013} Aug 19, 14"
        );
        assert_eq!(
            format_temporal_range("2026-12-27", Some("2026-12-31")),
            "Dec 27, 2026 \u{2013} Dec 31, 2026"
        );
    }

    #[test]
    fn sorts_and_resolves_time_map_steps_with_tie_break_prefix_and_landing() {
        let steps = [
            StubStep {
                id: "dec-27-pm",
                at: "2026-12-27T18:00Z",
            },
            StubStep {
                id: "julius",
                at: "-0044-03-15",
            },
            StubStep {
                id: "dec-27-am",
                at: "2026-12-27T08:00Z",
            },
            StubStep {
                id: "bohemian",
                at: "1618-05",
            },
            StubStep {
                id: "thirty-years",
                at: "1618",
            },
            StubStep {
                id: "tie-a",
                at: "2026-12-27",
            },
            StubStep {
                id: "tie-b",
                at: "2026-12-27",
            },
        ];

        let sorted_ids: Vec<&str> = sort_time_map_steps(&steps).iter().map(|s| s.id).collect();
        assert_eq!(
            sorted_ids,
            vec![
                "julius",
                "thirty-years",
                "bohemian",
                "tie-a",
                "tie-b",
                "dec-27-am",
                "dec-27-pm",
            ]
        );

        let empty: [StubStep; 0] = [];
        assert_eq!(
            resolve_time_map_step(
                &empty,
                &TimeMapStepQuery {
                    at: Some("2026".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            ),
            None
        );

        // 1. Exact step.id takes priority over at
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    step: Some("bohemian".to_owned()),
                    at: Some("2026-12-27".to_owned()),
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("bohemian")
        );

        // 2. Special keywords
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("latest".to_owned()),
                    step: None,
                },
                TimeMapLanding::First,
            )
            .map(|s| s.id),
            Some("dec-27-pm")
        );
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("first".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("julius")
        );

        // 3. Exact at match + tuple equivalence
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("-0044-03-15".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("julius")
        );
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("2026-12-27T08:00:00Z".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("dec-27-am")
        );

        // 4. Closest prefix match (forward & reverse)
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("2026-12".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("tie-a")
        );
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("1618-05-23".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("bohemian")
        );
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("1618-11-01".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("thirty-years")
        );
        // Invalid partial-digit prefix falls back to defaultLanding
        assert_eq!(
            resolve_time_map_step(
                &steps,
                &TimeMapStepQuery {
                    at: Some("202".to_owned()),
                    step: None,
                },
                TimeMapLanding::First,
            )
            .map(|s| s.id),
            Some("julius")
        );

        // 5. Fallback to defaultLanding via spec alias
        assert_eq!(
            resolve_step_from_query(&steps, &TimeMapStepQuery::default(), TimeMapLanding::Latest)
                .map(|s| s.id),
            Some("dec-27-pm")
        );
        assert_eq!(
            resolve_step_from_query(&steps, &TimeMapStepQuery::default(), TimeMapLanding::First)
                .map(|s| s.id),
            Some("julius")
        );
        assert_eq!(
            resolve_step_from_query(
                &steps,
                &TimeMapStepQuery {
                    at: Some("1999-01-01".to_owned()),
                    step: None,
                },
                TimeMapLanding::Latest,
            )
            .map(|s| s.id),
            Some("dec-27-pm")
        );
        assert_eq!(
            resolve_step_from_query(
                &steps,
                &TimeMapStepQuery {
                    at: None,
                    step: Some("missing-id".to_owned()),
                },
                TimeMapLanding::First,
            )
            .map(|s| s.id),
            Some("julius")
        );
    }
}
