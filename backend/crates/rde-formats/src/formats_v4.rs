//! Record format v4 of rdm-yaml (docs/data-formats.md, "Format v4"): the grammar of v3 with the
//! header line `  format_version: 4`, shortest round trip floats, `.nan`, `.inf`, `-.inf` and
//! escaped one line strings. It reads with the parser core of `crate::yaml` in the `V4` dialect,
//! so lines, indentation, lists and the cut tail rule are the ones of v1 to v3.

use std::io::BufRead;

use crate::error::FormatError;
use crate::formats::has_v4_marker;
use crate::types::{Detection, FormatId, ReadReport, RecordFormat, RecordSink};
use crate::yaml::{Dialect, TypeLine, read_rdm_yaml};

/// rdm-yaml with `  format_version: 4` between the `type:` and `messages:` lines.
#[derive(Debug, Clone, Copy, Default)]
pub struct RdmYamlV4;

impl RecordFormat for RdmYamlV4 {
    fn id(&self) -> FormatId {
        FormatId("rdm-yaml-v4")
    }

    /// `Yes` when the head holds the line `  format_version: 4` after the `type:` line, else `No`
    /// (a v3 file never has it, a v4 file always does).
    fn detect(&self, head: &[u8]) -> Detection {
        if has_v4_marker(head) {
            Detection::Yes
        } else {
            Detection::No
        }
    }

    fn read(
        &self,
        input: &mut dyn BufRead,
        sink: &mut dyn RecordSink,
    ) -> Result<ReadReport, FormatError> {
        read_rdm_yaml(input, sink, self.id(), TypeLine::Present, Dialect::V4)
    }
}
