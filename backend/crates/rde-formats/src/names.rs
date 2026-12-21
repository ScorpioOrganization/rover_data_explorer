//! Session names and file names of the recorder.

use chrono::{NaiveDate, NaiveDateTime, NaiveTime};

use crate::types::EntryRole;

/// Splits a session name into its index and start time.
///
/// A session name starts with digits and `_`. The rest is read as `YYYY-MM-DD_HH<s>MM<s>SS`, where
/// `<s>` is `:`, `_`, `-`, `%3A`, `%3a` or U+F03A (what copying through Windows made of `:`).
/// A name with an index but another rest has no start time. `None`: not a session name.
pub fn parse_session_name(name: &str) -> Option<(u64, Option<NaiveDateTime>)> {
    let (digits, rest) = name.split_once('_')?;
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let index: u64 = digits.parse().ok()?;
    Some((index, parse_start(rest)))
}

fn parse_start(rest: &str) -> Option<NaiveDateTime> {
    let normalized = rest
        .replace("%3A", ":")
        .replace("%3a", ":")
        .replace('\u{F03A}', ":");
    let chars: Vec<char> = normalized.chars().collect();
    if chars.len() != 19 {
        return None;
    }
    let digit = |i: usize| chars[i].to_digit(10);
    let number = |mut range: std::ops::Range<usize>| -> Option<u32> {
        range.try_fold(0u32, |acc, i| Some(acc * 10 + digit(i)?))
    };
    let fixed = [(4, '-'), (7, '-'), (10, '_')];
    if fixed.iter().any(|&(i, c)| chars[i] != c) {
        return None;
    }
    if [13, 16]
        .iter()
        .any(|&i| !matches!(chars[i], ':' | '_' | '-'))
    {
        return None;
    }
    let date = NaiveDate::from_ymd_opt(number(0..4)? as i32, number(5..7)?, number(8..10)?)?;
    let time = NaiveTime::from_hms_opt(number(11..13)?, number(14..16)?, number(17..19)?)?;
    Some(date.and_time(time))
}

/// Classifies a file name of a session: `(entry_name, role, is_zst)`.
///
/// `<name>.yaml` and `<name>.yaml.zst` are `Main`, `<name>.backup.yaml` and
/// `<name>.backup.yaml.zst` are `Backup`. `None` is every other file (role `Other`), and every
/// file of the reserved name `manifest` (`manifest.yaml` is the session manifest of format v4).
pub fn classify_file(path: &str) -> Option<(String, EntryRole, bool)> {
    if path.contains('/') {
        return None;
    }
    let (stem, zst) = match path.strip_suffix(".yaml.zst") {
        Some(stem) => (stem, true),
        None => (path.strip_suffix(".yaml")?, false),
    };
    let (entry, role) = match stem.strip_suffix(".backup") {
        Some(entry) => (entry, EntryRole::Backup),
        None => (stem, EntryRole::Main),
    };
    if entry.is_empty() || entry == "manifest" {
        return None;
    }
    Some((entry.to_string(), role, zst))
}
