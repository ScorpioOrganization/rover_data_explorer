//! Build script of the crates whose tests need files that are not in the repository. It sets
//! `cfg(has_scorpio)` and `cfg(has_real_data)`; without them those tests report as ignored.

use std::path::Path;

fn main() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    println!("cargo::rustc-check-cfg=cfg(has_scorpio)");
    println!("cargo::rustc-check-cfg=cfg(has_real_data)");
    // Copied in by tools/sync_schemas.sh, with the semantics rules that belong to the types.
    let msgs = root.join("schemas/msgs/scorpio_interfaces/msg");
    let rules = root.join("schemas/semantics/scorpio_interfaces.yaml");
    for path in [&msgs, &rules] {
        println!("cargo::rerun-if-changed={}", path.display());
    }
    if msgs.is_dir() && rules.is_file() {
        println!("cargo::rustc-cfg=has_scorpio");
    }
    // Your own recordings, see docs/fixtures.md "Real data".
    println!("cargo::rerun-if-env-changed=RDE_REAL_DATA");
    let real = std::env::var("RDE_REAL_DATA").unwrap_or_else(|_| "/data".to_string());
    let expected = Path::new(&real).join("local-v1.expected.json");
    println!("cargo::rerun-if-changed={}", expected.display());
    println!("cargo::rustc-env=RDE_REAL_DATA={real}");
    if expected.is_file() {
        println!("cargo::rustc-cfg=has_real_data");
    }
}
