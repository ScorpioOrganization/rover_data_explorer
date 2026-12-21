//! `rdm_v4_manifest_corrupt`: the directory session of `rdm_v4_manifest` whose `manifest.yaml` is
//! cut inside the quoted `topic:` value of its first entry (an unterminated quote).

use super::rdm_v4_manifest::{add_entries, manifest};
use crate::entries::local_start;
use crate::expected::{Case, Session};
use crate::names::{NameStyle, session_name};
use crate::session::manifest_text;

pub fn build(style: NameStyle) -> Case {
    let mut session = Session::dir(&session_name(1, local_start(), style));
    add_entries(&mut session);
    let text = manifest_text(&manifest());
    let cut = text.find("topic: \"").expect("an entry with a topic") + "topic: \"/jo".len();
    session.add_file("manifest.yaml", text.as_bytes()[..cut].to_vec());
    let mut out = Case::new("rdm_v4_manifest_corrupt");
    out.sessions.push(session);
    out
}
