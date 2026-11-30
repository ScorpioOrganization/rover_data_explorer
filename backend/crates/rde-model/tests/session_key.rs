use rde_model::SessionKey;

#[test]
fn session_key_sanitized() {
    let key = SessionKey::new(
        "00000000000000000003_2026-08-08_12:58:01",
        "ab12cd34ef56ffff",
    );
    assert_eq!(
        key.0,
        "00000000000000000003_2026-08-08_12_58_01-ab12cd34ef56"
    );
}

#[test]
fn short_fingerprint_is_kept_whole() {
    assert_eq!(SessionKey::new("a b", "abc").0, "a_b-abc");
}
