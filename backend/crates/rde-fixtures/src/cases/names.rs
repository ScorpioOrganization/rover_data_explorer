//! `names`: session names whose time of day has no `:` (copied through Windows or a shell), and
//! names in the data dir that are not sessions. The names do not depend on the name style.

use crate::entries::{Clock, Rnd, standard_entry};
use crate::expected::{Case, Kind, Session};
use crate::names::NameStyle;
use crate::val::FormatVersion;

pub fn build(_style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("names");
    let mut case = Case::new("names");
    // The separator that replaced `:` in the time of day: `_`, `-`, `%3A` (a URL escape) and
    // U+F03A (what Windows tools map `:` to).
    for (index, separator) in ["_", "-", "%3A", "\u{f03a}"].into_iter().enumerate() {
        let name = format!("{index:020}_2026-11-29_10{separator}00{separator}00");
        let clock = Clock::random(&mut rnd);
        let mut session = Session::dir(&name);
        session.add_entry(
            "robot_pose",
            standard_entry("robot_pose", FormatVersion::V3, &mut rnd, &clock, 5.0),
        );
        case.sessions.push(session);
    }
    // not sessions: a directory (kept in git by a file) and a plain file
    let mut notes = Session::dir("notes").unlisted();
    notes.add_file("todo.txt", b"check the radio\n".to_vec());
    case.sessions.push(notes);
    case.sessions.push(Session::raw_file(
        "readme.txt",
        None::<Kind>,
        b"This directory is a data dir of the fixture case names.\n".to_vec(),
    ));
    case
}
