//! Session names (`DataManager::create_directory` of
//! the recorder sources, the reference recorder) and the random
//! source of the generated cases.

use chrono::NaiveDateTime;
use rand_chacha::ChaCha8Rng;
use rand_chacha::rand_core::SeedableRng;

/// How the time of day is written in a session name.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum NameStyle {
    /// `12:58:01`, as the recorder writes it.
    Colon,
    /// `12_58_01`, for committed fixtures (`:` cannot be checked out on Windows).
    Underscore,
}

/// `<index, 20 digits>_<local start time>`: `00000000000000000003_2026-08-08_12:58:01` with
/// [`NameStyle::Colon`], `00000000000000000003_2026-08-08_12_58_01` with
/// [`NameStyle::Underscore`].
pub fn session_name(index: u64, start_local: NaiveDateTime, style: NameStyle) -> String {
    let pattern = match style {
        NameStyle::Colon => "%Y-%m-%d_%H:%M:%S",
        NameStyle::Underscore => "%Y-%m-%d_%H_%M_%S",
    };
    format!("{index:020}_{}", start_local.format(pattern))
}

/// The random source of one generated case: ChaCha8 seeded with the 64 bit FNV-1a hash of the
/// case name, so a case is the same on every run and platform and cases differ from each other.
pub fn case_rng(case: &str) -> ChaCha8Rng {
    ChaCha8Rng::seed_from_u64(fnv1a_64(case.as_bytes()))
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    const OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
    const PRIME: u64 = 0x0000_0100_0000_01b3;
    bytes.iter().fold(OFFSET_BASIS, |hash, &b| {
        (hash ^ u64::from(b)).wrapping_mul(PRIME)
    })
}
