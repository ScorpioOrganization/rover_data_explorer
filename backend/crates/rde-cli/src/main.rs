//! `rde` command line entry point; subcommands arrive with the ingest milestone.

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("rde {}", env!("CARGO_PKG_VERSION"));
    }
}
