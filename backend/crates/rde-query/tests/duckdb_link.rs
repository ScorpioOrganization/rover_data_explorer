//! Proves that the `duckdb` crate links against the prebuilt libduckdb of the dev image.

#[test]
fn duckdb_links_and_runs() {
    let conn = duckdb::Connection::open_in_memory().unwrap();
    let answer: i32 = conn.query_row("SELECT 42", [], |row| row.get(0)).unwrap();
    assert_eq!(answer, 42);
}
