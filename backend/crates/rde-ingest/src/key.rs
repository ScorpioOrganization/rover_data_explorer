//! Session keys and the other ingest types of rde-model that this crate re-exports.

pub use rde_model::{EntryReport, IngestEvent, IngestReport, SessionKey};

/// Length of the suffix a key adds to the sanitized session name: `-` and 12 hex digits.
const SUFFIX_LEN: usize = 13;

/// The sanitized session name of `key`: the key without its last 13 characters (`-` and the 12
/// fingerprint digits). It is read from the key, the sanitize rule of `SessionKey::new` is not
/// repeated here. `None` for a key that does not end in `-` and 12 hex digits.
pub(crate) fn sanitized_name(key: &SessionKey) -> Option<&str> {
    let split = key.0.len().checked_sub(SUFFIX_LEN)?;
    let (name, suffix) = key.0.split_at_checked(split)?;
    let digits = suffix.strip_prefix('-')?;
    digits
        .chars()
        .all(|c| c.is_ascii_hexdigit())
        .then_some(name)
}

/// Whether `candidate` is a key name `<sanitized>-<12 hex>` with exactly this name part.
pub(crate) fn has_name(candidate: &str, sanitized: &str) -> bool {
    candidate
        .strip_prefix(sanitized)
        .and_then(|rest| rest.strip_prefix('-'))
        .is_some_and(|digits| digits.len() == 12 && digits.chars().all(|c| c.is_ascii_hexdigit()))
}
