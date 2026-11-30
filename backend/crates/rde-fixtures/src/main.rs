//! `rde-fixtures` command line entry point; the generator arrives with the fixtures task.

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("rde-fixtures {}", env!("CARGO_PKG_VERSION"));
    }
}
