//! `rdm_v4_strings`: strings in format v4, always one YAML double quoted line: quotes,
//! backslashes, newlines, tabs, carriage returns, NUL, other controls, DEL, U+0085, U+2028,
//! U+2029, UTF-8 text, the empty string, text that looks like YAML or like a record start, and
//! strings inside a string array (escaped like strings).

use crate::entries::{Clock, EntryPlan, Rnd, build_entry, msg, session_zero, text};
use crate::expected::{Case, Session};
use crate::names::NameStyle;
use crate::val::{FormatVersion, Val};

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("rdm_v4_strings");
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
        |name: &str, full_type: &str| EntryPlan::new(name, FormatVersion::V4, full_type, start);
    let mut session = Session::dir(&session_zero(style));
    let mut add = |name: &str, plan: EntryPlan| session.add_entry(name, build_entry(&plan));

    // the characters with an escape of their own
    let escapes = |a: &str, b: &str| {
        msg([
            ("quotes", text(a)),
            ("backslash", text("C:\\path\\x")),
            ("literal_n", text("not a newline: \\n")),
            ("newline", text(b)),
            ("trailing_newline", text("end\n")),
            ("tab_and_return", text("a\tb\r\nc")),
            ("nul", text("a\0b")),
            ("controls", text("\u{1}\u{1f}\u{7f}")),
            ("next_line", text("a\u{85}b")),
            ("line_separator", text("a\u{2028}b")),
            ("paragraph_separator", text("a\u{2029}b")),
            (
                "utf8",
                text("za\u{17c}\u{f3}\u{142}\u{107} g\u{119}\u{15b}l\u{105} \u{1f600}"),
            ),
            ("empty", text("")),
            ("only_a_quote", text("\"")),
            ("only_a_backslash", text("\\")),
        ])
    };
    let records = at(vec![
        escapes("say \"hi\" now", "a\nb"),
        escapes("he said \"no\" and \"yes\"", "x\n\ny"),
        escapes("say \"hi\" now", "a\nb"),
    ]);
    add(
        "escapes",
        plan("escapes", "rde_test_msgs/Escapes").shuffled_records(&mut rnd, records),
    );

    // text that is YAML syntax or a record start stays inside its one line
    let lookalikes = |a: &str| {
        msg([
            ("hash_and_colon", text("a: b # c")),
            ("flow_list", text(a)),
            ("fake_record", text("x\n  - timestamp: 1\n    message:\ny")),
            ("fake_key", text("key: [1, 2]")),
            ("pipe", text("|")),
            ("nested", msg([("text", text(a)), ("count", Val::UInt(1))])),
        ])
    };
    let records = at(vec![
        lookalikes("[1, 2, 3]"),
        lookalikes("- item"),
        lookalikes("[1, 2, 3]"),
    ]);
    add(
        "lookalikes",
        plan("lookalikes", "rde_test_msgs/Lookalikes").shuffled_records(&mut rnd, records),
    );

    // arrays of strings: block lists whose items are escaped like strings
    let arrays = |items: &[&str]| {
        msg([
            ("lines", Val::Array(items.iter().map(|s| text(s)).collect())),
            ("plain", Val::Array(vec![text("x"), text("y")])),
            ("empty_list", Val::Array(Vec::new())),
        ])
    };
    let records = at(vec![
        arrays(&["say \"hi\"", "a\nb", "\"", "", "end\n", "back\\slash"]),
        arrays(&["one", "two\n\nthree"]),
        arrays(&["say \"hi\"", "a\nb", "\"", "", "end\n", "back\\slash"]),
    ]);
    add(
        "string_arrays",
        plan("string_arrays", "rde_test_msgs/StringArrays").shuffled_records(&mut rnd, records),
    );

    let mut out = Case::new("rdm_v4_strings");
    out.sessions.push(session);
    out
}
