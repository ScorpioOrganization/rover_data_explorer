//! `strings`: strings the recorder writes without escaping (docs/data-formats.md, quirk 2), in
//! format v3: inner quotes, an empty string, block strings and strings inside a string array.

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, msg, session_zero, text};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("strings");
    let clock = Clock::random(&mut rnd);
    let start = clock.start_ns;
    let at = |values: Vec<Val>| -> Vec<(i64, Val)> {
        values
            .into_iter()
            .enumerate()
            .map(|(k, v)| (clock.at_s(1.0 + k as f64), v))
            .collect()
    };
    let plan =
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V3, full_type, start);
    let mut session = Session::dir(&session_zero(style));
    let mut add = |name: &str, plan: EntryPlan| session.add_entry(name, build_entry(&plan));

    // quotes inside a string: the value runs to the last `"` of the line
    let quotes = |a: &str, b: &str, c: &str, d: &str| {
        msg([
            ("inner", text(a)),
            ("trailing", text(b)),
            ("lone", text(c)),
            ("empty", text(d)),
            ("nested", msg([("text", text(a)), ("count", Val::UInt(1))])),
        ])
    };
    let records = at(vec![
        quotes("say \"hi\" now", "abc\"", "\"", ""),
        quotes("he said \"no\" and \"yes\"", "x\"y\"", "\"\"", ""),
        quotes("say \"hi\" now", "abc\"", "\"", ""),
    ]);
    add(
        "quotes",
        plan("quotes", "rde_test_msgs/Quotes").shuffled_records(&mut rnd, records),
    );

    // block strings: lines at indent + 2, a trailing newline is lost, an empty line is only
    // spaces, and a line that looks like a record start stays inside the block
    let blocks = |a: &str, b: &str, c: &str, d: &str| {
        msg([
            ("two_lines", text(a)),
            ("blank_between", text(b)),
            ("trailing_newline", text(c)),
            ("fake_record", text(d)),
        ])
    };
    let records = at(vec![
        blocks("a\nb", "a\n\nb", "end\n", "x\n  - timestamp: 1\ny"),
        blocks(
            "c\nd\ne",
            "1\n\n\n2",
            "last line\n",
            "  - timestamp: 2\n    message:\nz",
        ),
        blocks("a\nb", "a\n\nb", "end\n", "x\n  - timestamp: 1\ny"),
    ]);
    add(
        "blocks",
        plan("blocks", "rde_test_msgs/Blocks").shuffled_records(&mut rnd, records),
    );

    // strings with quotes and newlines inside an array of strings
    let arrays = |items: &[&str]| {
        msg([
            ("lines", Val::Array(items.iter().map(|s| text(s)).collect())),
            ("plain", Val::Array(vec![text("x"), text("y")])),
        ])
    };
    let records = at(vec![
        arrays(&["say \"hi\"", "a\nb", "\"", "", "end\n"]),
        arrays(&["one", "two\n\nthree"]),
        arrays(&["say \"hi\"", "a\nb", "\"", "", "end\n"]),
    ]);
    add(
        "string_arrays",
        plan("string_arrays", "rde_test_msgs/StringArrays").shuffled_records(&mut rnd, records),
    );

    let mut out = Case::new("strings");
    out.sessions.push(session);
    out
}
