//! Warnings of an entry for the ingest report: the mapping of format and pick results to
//! `SessionWarning` codes (M1.8), shared by the pipeline, `rde inspect` and the sessions API
//!.

use rde_formats::{DecodeWarning, FormatError, FormatWarning, PickNote, ReadReport};
use rde_model::SessionWarning;

/// Adds `count` occurrences of `(code, detail)` to `warnings`: a warning with the same code and
/// detail grows, else a new one is appended (first occurrence order).
pub(crate) fn add_warning(
    warnings: &mut Vec<SessionWarning>,
    code: &str,
    detail: &str,
    count: u32,
) {
    if count == 0 {
        return;
    }
    match warnings
        .iter_mut()
        .find(|w| w.code == code && w.detail == detail)
    {
        Some(w) => w.count = w.count.saturating_add(count),
        None => warnings.push(SessionWarning {
            code: code.to_string(),
            count,
            detail: detail.to_string(),
        }),
    }
}

/// The reason text of an entry that cannot be read (`detail` of `unreadable_entry`).
fn unreadable_reason(error: &FormatError) -> String {
    match error {
        FormatError::Corrupt { reason, .. } => reason.clone(),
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
}
