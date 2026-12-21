//! Warnings of an entry for the ingest report: the mapping of format and pick results to
//! `SessionWarning` codes (M1.8), shared by the pipeline, `rde inspect` and the sessions API
//!.

use rde_formats::{DecodeWarning, FormatError, FormatWarning, PickNote, ReadReport};
use rde_model::SessionWarning;

/// Most warnings with distinct details per code in one entry's list; the rest are counted in one
/// more warning of the code with the detail `"<N> more"` (report.json, `GET /sessions` and the
/// events socket carry at most 21 per code and entry).
pub const MAX_WARNING_DETAILS: usize = 20;

/// Adds `count` occurrences of `(code, detail)` to `warnings`: a warning with the same code and
/// detail grows, else a new one is appended (first occurrence order). Past
/// `MAX_WARNING_DETAILS` details of the code, the occurrences go to the `"<N> more"` warning.
pub(crate) fn add_warning(
    warnings: &mut Vec<SessionWarning>,
    code: &str,
    detail: &str,
    count: u32,
) {
    if count == 0 {
        return;
    }
    // the "<N> more" warning of the code, when there is one, is the last of the code
    let more_at = warnings.iter().rposition(|w| w.code == code && is_more(w));
    if let Some(w) = warnings
        .iter_mut()
        .find(|w| w.code == code && w.detail == detail && !is_more(w))
    {
        w.count = w.count.saturating_add(count);
        return;
    }
    let listed = warnings.iter().filter(|w| w.code == code).count();
    if more_at.is_none() && listed < MAX_WARNING_DETAILS {
        warnings.push(SessionWarning {
            code: code.to_string(),
            count,
            detail: detail.to_string(),
        });
        return;
    }
    let at = match more_at {
        Some(at) => at,
        None => {
            warnings.push(SessionWarning {
                code: code.to_string(),
                count: 0,
                detail: String::new(),
            });
            warnings.len() - 1
        }
    };
    let more = &mut warnings[at];
    more.count = more.count.saturating_add(count);
    more.detail = format!("{} more", more.count);
}

/// True for the `"<N> more"` warning add_warning keeps past the detail cap.
fn is_more(w: &SessionWarning) -> bool {
    w.detail
        .strip_suffix(" more")
        .is_some_and(|n| n.parse::<u32>().is_ok_and(|n| n == w.count))
}

/// The reason text of an entry that cannot be read (`detail` of `unreadable_entry`).
pub(crate) fn unreadable_reason(error: &FormatError) -> String {
    match error {
        FormatError::Corrupt { reason, .. } | FormatError::Damaged { reason, .. } => reason.clone(),
        FormatError::UnknownFormat { .. } => "unknown format".to_string(),
        other => other.to_string(),
    }
}

/// Warnings of one entry from its read result and the pick notes of its session, one per code
/// and detail with `count` = occurrences: pick notes first (`used_backup` with `main_missing` or
/// `main_shorter`, `plain_and_zst`), then the read result in its order (`cut_tail`,
/// `truncated_stream` with the decoded bytes, `bad_record` with `<index>:<line>:<reason>`), or
/// `unreadable_entry` with the reason when the entry could not be read. Notes of other entries
/// are ignored.
pub fn entry_warnings(
    read: &Result<ReadReport, FormatError>,
    notes: &[PickNote],
    entry: &str,
) -> Vec<SessionWarning> {
    let mut warnings = Vec::new();
    for note in notes {
        match note {
            PickNote::UsedBackup {
                entry_name,
                main_missing,
            } if entry_name == entry => {
                let detail = if *main_missing {
                    "main_missing"
                } else {
                    "main_shorter"
                };
                add_warning(&mut warnings, "used_backup", detail, 1);
            }
            PickNote::PlainAndZst { entry_name } if entry_name == entry => {
                add_warning(&mut warnings, "plain_and_zst", "", 1);
            }
            _ => {}
        }
    }
    match read {
        Ok(report) => {
            for warning in &report.warnings {
                match warning {
                    FormatWarning::CutTail { .. } => {
                        add_warning(&mut warnings, "cut_tail", "", 1);
                    }
                    FormatWarning::BadRecord {
                        index,
                        line,
                        reason,
                    } => add_warning(
                        &mut warnings,
                        "bad_record",
                        &format!("{index}:{line}:{reason}"),
                        1,
                    ),
                    FormatWarning::Stream(DecodeWarning::TruncatedStream { decoded_bytes }) => {
                        add_warning(
                            &mut warnings,
                            "truncated_stream",
                            &decoded_bytes.to_string(),
                            1,
                        );
                    }
                }
            }
        }
        Err(error) => add_warning(
            &mut warnings,
            "unreadable_entry",
            &unreadable_reason(error),
            1,
        ),
    }
    warnings
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(code: &str, detail: &str, count: u32) -> SessionWarning {
        SessionWarning {
            code: code.to_string(),
            count,
            detail: detail.to_string(),
        }
    }

    #[test]
    fn maps_every_kind_and_merges_by_code_and_detail() {
        let read = Ok(ReadReport {
            records: 3,
            warnings: vec![
                FormatWarning::BadRecord {
                    index: 1,
                    line: 7,
                    reason: "bad".into(),
                },
                FormatWarning::CutTail { records_kept: 3 },
                FormatWarning::Stream(DecodeWarning::TruncatedStream { decoded_bytes: 42 }),
                FormatWarning::CutTail { records_kept: 3 },
            ],
        });
        let notes = vec![
            PickNote::UsedBackup {
                entry_name: "x".into(),
                main_missing: false,
            },
            PickNote::PlainAndZst {
                entry_name: "x".into(),
            },
            PickNote::UsedBackup {
                entry_name: "other".into(),
                main_missing: true,
            },
        ];
        assert_eq!(
            entry_warnings(&read, &notes, "x"),
            vec![
                w("used_backup", "main_shorter", 1),
                w("plain_and_zst", "", 1),
                w("bad_record", "1:7:bad", 1),
                w("cut_tail", "", 2),
                w("truncated_stream", "42", 1),
            ]
        );
        let clean = Ok(ReadReport {
            records: 0,
            warnings: vec![],
        });
        assert_eq!(
            entry_warnings(&clean, &notes, "other"),
            vec![w("used_backup", "main_missing", 1)]
        );
    }

    #[test]
    fn unreadable_entry_carries_the_reason() {
        let read = Err(FormatError::Corrupt {
            entry: "x.yaml".into(),
            reason: "empty file".into(),
        });
        assert_eq!(
            entry_warnings(&read, &[], "x"),
            vec![w("unreadable_entry", "empty file", 1)]
        );
        let unknown = Err(FormatError::UnknownFormat {
            entry: "x.yaml".into(),
        });
        assert_eq!(
            entry_warnings(&unknown, &[], "x"),
            vec![w("unreadable_entry", "unknown format", 1)]
        );
    }

    #[test]
    fn bad_record_warnings_are_capped_per_entry() {
        let read = Ok(ReadReport {
            records: 50,
            warnings: (0..50)
                .map(|i| FormatWarning::BadRecord {
                    index: i,
                    line: i + 1,
                    reason: "bad".into(),
                })
                .collect(),
        });
        let warnings = entry_warnings(&read, &[], "x");
        assert_eq!(warnings.len(), 21);
        assert_eq!(warnings[19], w("bad_record", "19:20:bad", 1));
        assert_eq!(warnings[20], w("bad_record", "30 more", 30));
        // a detail already listed still counts on its own line
        let mut again = warnings.clone();
        add_warning(&mut again, "bad_record", "0:1:bad", 2);
        assert_eq!(again[0], w("bad_record", "0:1:bad", 3));
        // other codes have their own 20
        add_warning(&mut again, "cut_tail", "", 1);
        assert_eq!(again.len(), 22);
    }
}
