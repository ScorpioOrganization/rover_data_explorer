//! `mixed_versions`: one session whose files have different formats (detection is per file).

use crate::entries::{Clock, Rnd, session_zero, standard_entry};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("mixed_versions");
    let clock = Clock::random(&mut rnd);
    let mut session = Session::dir(&session_zero(style));
    for (name, version) in [
        ("robot_pose", FormatVersion::V1),
        ("joint_states", FormatVersion::V2),
        ("machine_resources", FormatVersion::V3),
        ("errors_counter", FormatVersion::V3),
    ] {
        session.add_entry(name, standard_entry(name, version, &mut rnd, &clock, 60.0));
    }
    let mut case = Case::new("mixed_versions");
    case.sessions.push(session);
    case
}
