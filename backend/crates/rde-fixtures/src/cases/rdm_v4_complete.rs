//! `rdm_v4_complete`: every value kind of the record grammar in format v4 (the entries of
//! `values_v3` with v4 floats and strings), plus three of the standard entries with many random
//! floats, so the shortest round trip text of real values is read too.

use super::values_v3::values_case;
use crate::entries::{Clock, Rnd, session_zero, standard_entry};
use crate::expected::Case;
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    let case = "rdm_v4_complete";
    let mut out = values_case(case, FormatVersion::V4, style);
    // Same source, same first draw: the clock of `values_case`.
    let mut rnd = Rnd::for_case(case);
    let clock = Clock::random(&mut rnd);
    let session = out
        .sessions
        .iter_mut()
        .find(|s| s.name == session_zero(style))
        .expect("values_case writes the session of index 0");
    for name in ["robot_pose", "joint_states", "machine_resources"] {
        session.add_entry(
            name,
            standard_entry(name, FormatVersion::V4, &mut rnd, &clock, 12.0),
        );
    }
    out
}
