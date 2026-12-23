use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rde_formats::{DirSource, EntryInfo, FormatError, Source, SourceInfo, SourceKind, open_source};
use rde_ingest::{
    CACHE_VERSION, CacheDir, CacheStatus, INGEST_VERSION, Meta, SessionKey, TimingConfig,
    fingerprint, source_path_text,
};

const SESSION: &str = "00000000000000000000_2026-11-29_10_00_00";

fn v1_session() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../fixtures/generated/v1_basic")
        .join(SESSION)
}

fn copy_dir(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for item in fs::read_dir(from).unwrap() {
        let item = item.unwrap();
        fs::copy(item.path(), to.join(item.file_name())).unwrap();
    }
}

fn fingerprint_of(dir: &Path) -> String {
    fingerprint(&DirSource::open(dir).unwrap()).unwrap()
}

fn meta(session_name: &str, ingest_version: u32) -> Meta {
    Meta {
        cache_version: CACHE_VERSION,
        ingest_version,
        session_name: session_name.to_string(),
        source_path: format!("/data/{session_name}"),
        source_kind: SourceKind::Dir,
        fingerprint: "ab".repeat(32),
        fingerprinted_at: "2026-11-30T11:00:00Z".to_string(),
        ingested_at: "2026-11-30T12:00:00Z".to_string(),
        start_ns: 1,
        end_ns: 2,
        timing: Some(TimingConfig::default()),
        voxels: None,
        recorder: None,
    }
}

/// Ingests nothing but writes `meta` through a staging dir, like the pipeline does.
fn commit_meta(cache: &CacheDir, key: &SessionKey, meta: &Meta) {
    let staging = cache.begin(key).unwrap();
    fs::write(staging.cache.meta_path(), serde_json::to_vec(meta).unwrap()).unwrap();
    staging.commit().unwrap();
}

#[test]
fn fingerprint_dir_changes_with_size_or_mtime() {
    let tmp = tempfile::tempdir().unwrap();
    let session = tmp.path().join(SESSION);
    copy_dir(&v1_session(), &session);

    let before = fingerprint_of(&session);
    assert_eq!(before.len(), 64);
    assert!(before.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(fingerprint_of(&session), before);

    let file = session.join("robot_pose.yaml");
    let mtime = fs::metadata(&file).unwrap().modified().unwrap();
    {
        use std::io::Write;
        let mut f = fs::OpenOptions::new().append(true).open(&file).unwrap();
        f.write_all(b"\n").unwrap();
        f.set_modified(mtime).unwrap();
    }
    let grown = fingerprint_of(&session);
    assert_ne!(grown, before, "size change");

    let f = fs::OpenOptions::new().write(true).open(&file).unwrap();
    f.set_modified(mtime + Duration::from_secs(5)).unwrap();
    drop(f);
    assert_ne!(fingerprint_of(&session), grown, "mtime change");
}

/// A `.tar.xz` source that must not be listed or read.
struct TarXzStub {
    info: SourceInfo,
}

impl Source for TarXzStub {
    fn info(&self) -> &SourceInfo {
        &self.info
    }
    fn entries(&self) -> Result<Vec<EntryInfo>, FormatError> {
        panic!("the fingerprint of an archive must not list it");
    }
    fn open(&self, _entry: &EntryInfo) -> Result<Box<dyn Read + Send>, FormatError> {
        panic!("the fingerprint of an archive must not read it");
    }
}

#[test]
fn fingerprint_tarxz_uses_info_only() {
    let info = |size_bytes, mtime_ns| SourceInfo {
        name: "00000000000000000001_2026-11-29_10_00_00".to_string(),
        kind: SourceKind::TarXz,
        size_bytes,
        index: Some(1),
        start_local: None,
        path: PathBuf::from("/data/x.tar.xz"),
        mtime_ns,
    };
    let a = fingerprint(&TarXzStub { info: info(100, 5) }).unwrap();
    assert_eq!(a.len(), 64);
    assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(fingerprint(&TarXzStub { info: info(100, 5) }).unwrap(), a);
    assert_ne!(fingerprint(&TarXzStub { info: info(101, 5) }).unwrap(), a);
    assert_ne!(fingerprint(&TarXzStub { info: info(100, 6) }).unwrap(), a);
}

#[test]
fn fingerprint_of_open_source_matches_dir_source() {
    let tmp = tempfile::tempdir().unwrap();
    let one = tmp.path().join("one").join(SESSION);
    copy_dir(&v1_session(), &one);
    let source = open_source(&one).unwrap();
    assert_eq!(source.info().kind, SourceKind::Dir);
    assert_eq!(fingerprint(source.as_ref()).unwrap(), fingerprint_of(&one));
}

#[test]
fn cache_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey("name-0123456789ab".to_string());
    let session = cache.session(&key);
    let base = tmp.path().join("sessions").join("name-0123456789ab");
    assert_eq!(session.dir, base);
    assert_eq!(session.meta_path(), base.join("meta.json"));
    assert_eq!(session.report_path(), base.join("report.json"));
    assert_eq!(session.schema_path(), base.join("schema.json"));
    assert_eq!(
        session.table_path("robot_pose"),
        base.join("tables/robot_pose.parquet")
    );
    assert_eq!(
        session.table_path("rover_can_driver_devices_status__data"),
        base.join("tables/rover_can_driver_devices_status__data.parquet")
    );
    assert_eq!(session.events_path(), base.join("events.parquet"));
    assert_eq!(session.workspaces_dir(), base.join("workspaces"));
    assert_eq!(
        session.voxel_updates_path("voxels_recording"),
        base.join("voxels/voxels_recording/updates.bin")
    );
}

#[test]
fn status_transitions() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey::new("name", &"c".repeat(64));
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::NotIngested
    );

    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );

    // A cache of an older ingest is stale, whatever else is in it.
    let old = SessionKey::new("old", &"d".repeat(64));
    commit_meta(&cache, &old, &meta("old", 0));
    assert_eq!(
        cache.status(
            &old,
            "/data/old",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );

    let mut other_layout = meta("layout", INGEST_VERSION);
    other_layout.cache_version = CACHE_VERSION + 1;
    let layout = SessionKey::new("layout", &"e".repeat(64));
    commit_meta(&cache, &layout, &other_layout);
    assert_eq!(
        cache.status(
            &layout,
            "/data/layout",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );

    let failed = SessionKey::new("bad", &"f".repeat(64));
    cache.write_failed(&failed, "ingest_io", "boom").unwrap();
    assert_eq!(
        cache.status(
            &failed,
            "/data/bad",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Failed {
            code: "ingest_io".to_string(),
            reason: "boom".to_string()
        }
    );
    // A record without a code (written before codes existed) reads as `internal`.
    std::fs::write(
        tmp.path()
            .join("sessions")
            .join(format!("{}.failed.json", failed.0)),
        br#"{"reason": "old"}"#,
    )
    .unwrap();
    assert_eq!(
        cache.status(
            &failed,
            "/data/bad",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Failed {
            code: "internal".to_string(),
            reason: "old".to_string()
        }
    );

    // A committed ingest replaces the failure of an earlier run.
    commit_meta(&cache, &failed, &meta("bad", INGEST_VERSION));
    assert_eq!(
        cache.status(
            &failed,
            "/data/bad",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );

    cache.remove(&key).unwrap();
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::NotIngested
    );
    cache.remove(&key).unwrap();
}

#[test]
fn status_source_changed_is_stale() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let ingested = SessionKey("name-aaaaaaaaaaaa".to_string());
    commit_meta(&cache, &ingested, &meta("name", INGEST_VERSION));
    let changed = SessionKey("name-bbbbbbbbbbbb".to_string());
    assert_eq!(
        cache.status(
            &changed,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );
    assert_eq!(
        cache.status(
            &ingested,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );

    // A session whose name only starts the same is not a sibling: `name-more-cccccccccccc` has
    // 17 characters after `name-`, not 12 hex digits.
    let longer = SessionKey("name-more-cccccccccccc".to_string());
    commit_meta(&cache, &longer, &meta("name-more", INGEST_VERSION));
    let other = SessionKey("name-dddddddddddd".to_string());
    assert_eq!(
        cache.status(
            &other,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale,
        "sibling aaaa"
    );
    let lonely = SessionKey("lonely-eeeeeeeeeeee".to_string());
    commit_meta(
        &cache,
        &SessionKey("lonely-more-ffffffffffff".to_string()),
        &meta("lonely-more", INGEST_VERSION),
    );
    assert_eq!(
        cache.status(
            &lonely,
            "/data/lonely",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::NotIngested
    );
}

#[test]
fn status_sibling_of_another_source_is_not_stale() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    // `sub/name` was ingested; `name` at the top is another session with the same name.
    let mut nested = meta("name", INGEST_VERSION);
    nested.source_path = "/data/sub/name".to_string();
    commit_meta(
        &cache,
        &SessionKey("name-aaaaaaaaaaaa".to_string()),
        &nested,
    );
    let top = SessionKey("name-bbbbbbbbbbbb".to_string());
    assert_eq!(
        cache.status(
            &top,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::NotIngested
    );
    assert_eq!(
        cache.status(
            &top,
            "/data/sub/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );
}

fn session_names(cache: &CacheDir) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(cache.root.join("sessions"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn remove_superseded_deletes_older_caches_of_the_source() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let old = SessionKey("name-aaaaaaaaaaaa".to_string());
    let older = SessionKey("name-cccccccccccc".to_string());
    let other_source = SessionKey("name-dddddddddddd".to_string());
    let new = SessionKey("name-bbbbbbbbbbbb".to_string());
    commit_meta(&cache, &old, &meta("name", INGEST_VERSION));
    commit_meta(&cache, &older, &meta("name", 0));
    let mut elsewhere = meta("name", INGEST_VERSION);
    elsewhere.source_path = "/data/sub/name".to_string();
    commit_meta(&cache, &other_source, &elsewhere);
    // Saved workspaces of the old cache move to the new one.
    fs::create_dir_all(cache.session(&old).workspaces_dir()).unwrap();
    fs::write(cache.session(&old).workspaces_dir().join("w.json"), b"{}").unwrap();
    commit_meta(&cache, &new, &meta("name", INGEST_VERSION));

    assert_eq!(cache.remove_superseded(&new, "/data/name").unwrap(), 2);
    assert_eq!(
        session_names(&cache),
        [new.0.clone(), other_source.0.clone()]
    );
    assert_eq!(
        fs::read(cache.session(&new).workspaces_dir().join("w.json")).unwrap(),
        b"{}"
    );
    assert_eq!(
        cache.status(
            &new,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );
    assert_eq!(cache.remove_superseded(&new, "/data/name").unwrap(), 0);
}

#[test]
fn remove_superseded_keeps_a_cache_whose_ingest_runs() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let old = SessionKey("name-aaaaaaaaaaaa".to_string());
    let new = SessionKey("name-bbbbbbbbbbbb".to_string());
    commit_meta(&cache, &old, &meta("name", 0));
    commit_meta(&cache, &new, &meta("name", INGEST_VERSION));
    // The old key is being ingested again (its staging dir holds the lock).
    let running = cache.begin(&old).unwrap();
    assert_eq!(cache.remove_superseded(&new, "/data/name").unwrap(), 0);
    assert!(cache.session(&old).meta_path().is_file());
    drop(running);
    assert_eq!(cache.remove_superseded(&new, "/data/name").unwrap(), 1);
    assert_eq!(session_names(&cache), [new.0]);
}

/// Workspace file name -> content of the `workspaces/` dir of `key`.
fn workspace_files(cache: &CacheDir, key: &SessionKey) -> Vec<(String, String)> {
    let mut files: Vec<(String, String)> = fs::read_dir(cache.session(key).workspaces_dir())
        .unwrap()
        .map(|e| {
            let e = e.unwrap();
            (
                e.file_name().into_string().unwrap(),
                fs::read_to_string(e.path()).unwrap(),
            )
        })
        .collect();
    files.sort();
    files
}

fn save_workspace(cache: &CacheDir, key: &SessionKey, name: &str, content: &str) {
    let dir = cache.session(key).workspaces_dir();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join(name), content).unwrap();
}

#[test]
fn remove_superseded_keeps_the_workspaces_of_every_sibling() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let first = SessionKey("name-aaaaaaaaaaaa".to_string());
    let second = SessionKey("name-cccccccccccc".to_string());
    let new = SessionKey("name-bbbbbbbbbbbb".to_string());
    commit_meta(&cache, &first, &meta("name", INGEST_VERSION));
    commit_meta(&cache, &second, &meta("name", INGEST_VERSION));
    commit_meta(&cache, &new, &meta("name", INGEST_VERSION));
    // The same name in both siblings and in the new cache: nothing is overwritten.
    save_workspace(&cache, &first, "w.json", "first");
    save_workspace(&cache, &first, "only_first.json", "a");
    save_workspace(&cache, &second, "w.json", "second");
    save_workspace(&cache, &new, "w.json", "new");

    assert_eq!(cache.remove_superseded(&new, "/data/name").unwrap(), 2);
    assert_eq!(session_names(&cache), std::slice::from_ref(&new.0));
    let files = workspace_files(&cache, &new);
    let mut contents: Vec<&str> = files.iter().map(|(_, c)| c.as_str()).collect();
    contents.sort_unstable();
    assert_eq!(contents, ["a", "first", "new", "second"], "{files:?}");
    assert!(files.contains(&("w.json".to_string(), "new".to_string())));
    assert!(files.contains(&("only_first.json".to_string(), "a".to_string())));
    // A moved file that clashed carries the hex part of the key it came from.
    assert!(files.contains(&("w-aaaaaaaaaaaa.json".to_string(), "first".to_string())));
    assert!(files.contains(&("w-cccccccccccc.json".to_string(), "second".to_string())));
}

#[test]
fn remove_superseded_keeps_newer_caches() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let older = SessionKey("name-aaaaaaaaaaaa".to_string());
    let newer = SessionKey("name-cccccccccccc".to_string());
    let no_field_old = SessionKey("name-dddddddddddd".to_string());
    let no_field_new = SessionKey("name-eeeeeeeeeeee".to_string());
    let current = SessionKey("name-bbbbbbbbbbbb".to_string());
    commit_meta(&cache, &older, &meta("name", INGEST_VERSION));
    let mut later = meta("name", INGEST_VERSION);
    later.fingerprinted_at = "2026-11-30T11:30:00Z".to_string();
    commit_meta(&cache, &newer, &later);
    // A meta.json without the field is ordered by its mtime.
    for (key, mtime) in [
        (
            &no_field_old,
            std::time::UNIX_EPOCH + Duration::from_secs(1_000_000_000),
        ),
        (&no_field_new, std::time::SystemTime::now()),
    ] {
        let mut json = serde_json::to_value(meta("name", INGEST_VERSION)).unwrap();
        json.as_object_mut().unwrap().remove("fingerprinted_at");
        let staging = cache.begin(key).unwrap();
        fs::write(staging.cache.meta_path(), json.to_string()).unwrap();
        staging.commit().unwrap();
        fs::File::options()
            .write(true)
            .open(cache.session(key).meta_path())
            .unwrap()
            .set_modified(mtime)
            .unwrap();
    }
    commit_meta(&cache, &current, &meta("name", INGEST_VERSION));

    assert_eq!(cache.remove_superseded(&current, "/data/name").unwrap(), 2);
    assert_eq!(
        session_names(&cache),
        [current.0.clone(), newer.0.clone(), no_field_new.0.clone()]
    );
}

#[test]
fn source_path_text_is_canonical() {
    let tmp = tempfile::tempdir().unwrap();
    let session = tmp.path().join("data").join(SESSION);
    fs::create_dir_all(&session).unwrap();
    let canonical = fs::canonicalize(&session).unwrap().display().to_string();
    let dotted = tmp.path().join("data/../data/.").join(SESSION);
    assert_eq!(source_path_text(&dotted), canonical);
    std::os::unix::fs::symlink(tmp.path().join("data"), tmp.path().join("link")).unwrap();
    assert_eq!(
        source_path_text(&tmp.path().join("link").join(SESSION)),
        canonical
    );
    // A path that does not resolve is kept as written.
    assert_eq!(source_path_text(Path::new("missing/x")), "missing/x");
}

fn tmp_dirs(cache: &CacheDir) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(cache.root.join("sessions"))
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n.contains(".tmp-"))
        .collect();
    names.sort();
    names
}

#[test]
fn staging_commit_is_atomic_and_cleanup_removes_leftovers() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey::new("name", &"1".repeat(64));

    // A leftover of a run that died: a pid no process can have.
    let dead = cache
        .root
        .join("sessions")
        .join(format!("{}.tmp-{}-0", key.0, u32::MAX - 1));
    fs::create_dir_all(dead.join("tables")).unwrap();
    fs::write(dead.join("tables/x.parquet"), b"x").unwrap();
    assert_eq!(cache.cleanup_staging().unwrap(), 1);
    assert!(!dead.exists());

    // The old cache of the key stays complete until the new one is renamed over it.
    commit_meta(&cache, &key, &meta("name", 0));
    fs::write(cache.session(&key).dir.join("old_only.txt"), b"old").unwrap();
    let staging = cache.begin(&key).unwrap();
    assert!(staging.cache.dir.starts_with(cache.root.join("sessions")));
    assert!(
        staging
            .cache
            .dir
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with(&format!("{}.tmp-{}-", key.0, std::process::id()))
    );
    assert!(staging.cache.dir.is_dir());
    assert!(cache.session(&key).dir.join("old_only.txt").exists());
    // A live staging dir of this process is not a leftover.
    assert_eq!(cache.cleanup_staging().unwrap(), 0);
    assert!(staging.cache.dir.is_dir());
    fs::write(
        staging.cache.meta_path(),
        serde_json::to_vec(&meta("name", INGEST_VERSION)).unwrap(),
    )
    .unwrap();
    let committed = staging.commit().unwrap();
    assert_eq!(committed.dir, cache.session(&key).dir);
    assert!(committed.meta_path().is_file());
    assert!(!committed.dir.join("old_only.txt").exists());
    assert!(tmp_dirs(&cache).is_empty(), "{:?}", tmp_dirs(&cache));
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );

    // A staging dir that is dropped without a commit is removed.
    let staging = cache.begin(&key).unwrap();
    let dir = staging.cache.dir.clone();
    drop(staging);
    assert!(!dir.exists());
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );

    // A leftover with this process id that no `Staging` owns (a previous run in the same
    // container) is removed too.
    let mine =
        cache
            .root
            .join("sessions")
            .join(format!("{}.tmp-{}-99999", key.0, std::process::id()));
    fs::create_dir_all(&mine).unwrap();
    assert_eq!(cache.cleanup_staging().unwrap(), 1);
    assert!(!mine.exists());
}

/// A staging dir of another process (here: a lock held by an open handle) is never removed,
/// whatever pid its name has: processes of other pid namespaces share the cache.
#[test]
fn cleanup_keeps_a_staging_dir_whose_lock_is_held() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let sessions = cache.root.join("sessions");
    let held = |pid: u32| {
        let dir = sessions.join(format!("name-0123456789ab.tmp-{pid}-0"));
        fs::create_dir_all(&dir).unwrap();
        let lock = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(false)
            .open(dir.join(".lock"))
            .unwrap();
        lock.try_lock().unwrap();
        (dir, lock)
    };
    let (dead, dead_lock) = held(u32::MAX - 1);
    let (own, own_lock) = held(std::process::id());
    let (foreign, foreign_lock) = held(1);
    assert_eq!(cache.cleanup_staging().unwrap(), 0);
    assert!(dead.exists() && own.exists() && foreign.exists());
    drop((dead_lock, own_lock));
    assert_eq!(cache.cleanup_staging().unwrap(), 2);
    assert!(!dead.exists() && !own.exists());
    assert!(foreign.exists());
    drop(foreign_lock);
    assert_eq!(cache.cleanup_staging().unwrap(), 1);
    assert!(!foreign.exists());
}

#[test]
fn cleanup_without_a_cache_dir_is_zero() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().join("missing"));
    assert_eq!(cache.cleanup_staging().unwrap(), 0);
    assert_eq!(
        cache.status(
            &SessionKey("a-000000000000".to_string()),
            "/data/a",
            &TimingConfig::default(),
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::NotIngested
    );
}

#[test]
fn meta_json_fields() {
    let json = serde_json::to_value(meta("name", INGEST_VERSION)).unwrap();
    let mut keys: Vec<&str> = json
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    let mut expected = [
        "cache_version",
        "ingest_version",
        "session_name",
        "source_path",
        "source_kind",
        "fingerprint",
        "fingerprinted_at",
        "ingested_at",
        "start_ns",
        "end_ns",
        "timing",
    ];
    expected.sort_unstable();
    assert_eq!(keys, expected);
    assert_eq!(json["source_kind"], "dir");
    let back: Meta = serde_json::from_value(json).unwrap();
    assert_eq!(back, meta("name", INGEST_VERSION));
}

#[test]
fn same_key_commit_keeps_saved_workspaces() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey::new("name", &"a".repeat(64));
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    let workspaces = cache.session(&key).workspaces_dir();
    fs::create_dir_all(&workspaces).unwrap();
    fs::write(workspaces.join("default.json"), b"{\"saved\": 1}").unwrap();
    fs::write(workspaces.join("other.json"), b"{\"saved\": 2}").unwrap();

    // The same key ingested again: the new cache replaces the old one, the workspaces stay.
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    assert_eq!(
        fs::read(workspaces.join("default.json")).unwrap(),
        b"{\"saved\": 1}"
    );
    assert_eq!(
        fs::read(workspaces.join("other.json")).unwrap(),
        b"{\"saved\": 2}"
    );
    // No leftover of the old cache.
    let mut names: Vec<String> = fs::read_dir(tmp.path().join("sessions"))
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    assert_eq!(names, std::slice::from_ref(&key.0));
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn two_commits_of_one_key_both_succeed() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey("name-0123456789ab".to_string());
    for round in 0..40 {
        let barrier = std::sync::Barrier::new(2);
        std::thread::scope(|s| {
            for _ in 0..2 {
                s.spawn(|| {
                    let staging = cache.begin(&key).unwrap();
                    fs::write(
                        staging.cache.meta_path(),
                        serde_json::to_vec(&meta("name", INGEST_VERSION)).unwrap(),
                    )
                    .unwrap();
                    barrier.wait();
                    staging
                        .commit()
                        .unwrap_or_else(|e| panic!("round {round}: {e}"));
                });
            }
        });
        assert!(cache.session(&key).meta_path().exists(), "round {round}");
    }
    let names = names_in(&cache.root.join("sessions"));
    assert!(
        !names.iter().any(|n| n.ends_with(".failed.json")),
        "{names:?}"
    );
    assert!(
        !names
            .iter()
            .any(|n| n.contains(".tmp-") || n.contains(".kept-")),
        "{names:?}"
    );
}

#[test]
fn kept_fallback_keeps_the_workspaces() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey("name-0123456789ab".to_string());
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    let ws = cache.session(&key).workspaces_dir();
    fs::create_dir_all(ws.join("stuck")).unwrap();
    fs::write(ws.join("default.json"), b"{\"a\":1}").unwrap();
    // a directory cannot move file by file (hard link), so the old cache is kept
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    let moved = cache.session(&key).workspaces_dir().join("default.json");
    assert_eq!(fs::read(moved).unwrap(), b"{\"a\":1}");
    let kept = cache.kept_dirs().unwrap();
    assert_eq!(kept.len(), 1, "{kept:?}");
    assert!(kept[0].join("workspaces/stuck").is_dir());
    assert!(
        kept[0]
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("name-0123456789ab.kept-")
    );
    // cleanup leaves it alone
    cache.cleanup_staging().unwrap();
    assert!(kept[0].is_dir());
}

#[test]
fn cleanup_keeps_workspaces_of_a_leftover_tmp_dir() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let sessions = tmp.path().join("sessions");
    let with = sessions.join("name-0123456789ab.tmp-1-1");
    fs::create_dir_all(with.join("workspaces")).unwrap();
    fs::write(with.join("workspaces/default.json"), b"{}").unwrap();
    let without = sessions.join("name-0123456789ab.tmp-1-2");
    fs::create_dir_all(&without).unwrap();
    assert_eq!(cache.cleanup_staging().unwrap(), 1);
    let names = names_in(&sessions);
    assert_eq!(names.len(), 1, "{names:?}");
    assert!(names[0].starts_with("name-0123456789ab.kept-"), "{names:?}");
    assert_eq!(
        fs::read(sessions.join(&names[0]).join("workspaces/default.json")).unwrap(),
        b"{}"
    );
}

#[test]
fn status_is_stale_when_the_timing_differs() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey("name-0123456789ab".to_string());
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    let default = TimingConfig::default();
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &default,
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );
    let other = TimingConfig {
        periodic_hold_factor: 4.0,
        ..default
    };
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &other,
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );
    // a cache from before the field existed is stale too
    let mut old = meta("name", INGEST_VERSION);
    old.timing = None;
    commit_meta(&cache, &key, &old);
    assert_eq!(
        cache.status(
            &key,
            "/data/name",
            &default,
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );
}

#[test]
fn a_failed_ingest_over_a_stale_cache_is_failed() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let key = SessionKey("name-0123456789ab".to_string());
    let timing = TimingConfig::default();
    let status = || {
        cache.status(
            &key,
            "/data/name",
            &timing,
            &rde_ingest::VoxelConfig::default(),
        )
    };
    let failed = CacheStatus::Failed {
        code: "ingest_io".to_string(),
        reason: "disk full".to_string(),
    };

    // A cache of an older version whose new ingest failed: the old cache stays, the failure shows.
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION - 1));
    assert_eq!(status(), CacheStatus::Stale);
    cache.write_failed(&key, "ingest_io", "disk full").unwrap();
    assert_eq!(status(), failed);
    assert_eq!(
        cache.status_in(
            &cache.listing(),
            &key,
            "/data/name",
            &timing,
            &rde_ingest::VoxelConfig::default()
        ),
        failed
    );
    assert!(cache.session(&key).meta_path().is_file());

    // The next ingest that works ends it.
    commit_meta(&cache, &key, &meta("name", INGEST_VERSION));
    assert_eq!(status(), CacheStatus::Ingested);
    // A current cache can still be read, so a failed ingest over it does not hide it.
    cache.write_failed(&key, "ingest_io", "disk full").unwrap();
    assert_eq!(status(), CacheStatus::Ingested);

    // Removing the cache removes the failure too; a failure after that shows again.
    cache.remove(&key).unwrap();
    assert_eq!(status(), CacheStatus::NotIngested);
    cache.write_failed(&key, "ingest_io", "disk full").unwrap();
    assert_eq!(status(), failed);
}

#[test]
fn status_in_a_listing_looks_for_siblings_only_in_it() {
    let tmp = tempfile::tempdir().unwrap();
    let cache = CacheDir::new(tmp.path().to_path_buf());
    let changed = SessionKey("name-bbbbbbbbbbbb".to_string());
    let before = cache.listing();
    let ingested = SessionKey("name-aaaaaaaaaaaa".to_string());
    commit_meta(&cache, &ingested, &meta("name", INGEST_VERSION));
    let after = cache.listing();
    let timing = TimingConfig::default();
    // The listing was taken before the sibling existed: no sibling, so not ingested.
    assert_eq!(
        cache.status_in(
            &before,
            &changed,
            "/data/name",
            &timing,
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::NotIngested
    );
    assert_eq!(
        cache.status_in(
            &after,
            &changed,
            "/data/name",
            &timing,
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Stale
    );
    // The cache of the key itself is read directly, whatever the listing holds.
    assert_eq!(
        cache.status_in(
            &before,
            &ingested,
            "/data/name",
            &timing,
            &rde_ingest::VoxelConfig::default()
        ),
        CacheStatus::Ingested
    );
}
