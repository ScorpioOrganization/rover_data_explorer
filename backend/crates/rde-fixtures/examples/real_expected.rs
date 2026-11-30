//! Writes `local-v1.expected.json` to stdout:
//! `cargo run -q --example real_expected -p rde-fixtures -- <data dir> <case name>`.

use std::path::PathBuf;

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let (Some(root), Some(case)) = (args.next(), args.next()) else {
        anyhow::bail!("usage: real_expected <data dir> <case name>");
    };
    let value = rde_fixtures::trim::real_expected(&PathBuf::from(root), &case)?;
    println!("{}", serde_json::to_string_pretty(&value)?);
    Ok(())
}
