use rde_formats::SourceKind;
use rde_model::*;
use rde_schema::{ResolvedBy, Role};
use serde_json::json;

fn js<T: serde::Serialize>(v: &T) -> serde_json::Value {
    serde_json::to_value(v).unwrap()
}

#[test]
fn cache_status_json() {
    assert_eq!(
        js(&CacheStatus::Ingesting { progress: 0.5 }),
        json!({"type": "ingesting", "progress": 0.5})
    );
    assert_eq!(
        js(&CacheStatus::NotIngested),
        json!({"type": "not_ingested"})
    );
    assert_eq!(
        js(&CacheStatus::Failed {
            code: "internal".into(),
            reason: "x".into()
        }),
        json!({"type": "failed", "code": "internal", "reason": "x"})
    );
    let back: CacheStatus = serde_json::from_value(json!({"type": "stale"})).unwrap();
    assert_eq!(back, CacheStatus::Stale);
}

#[test]
fn timing_class_json() {
    assert_eq!(
        js(&TimingClass::Periodic {
            median_interval_s: 1.0
        }),
        json!({"type": "periodic", "median_interval_s": 1.0})
    );
    assert_eq!(js(&TimingClass::OnChange), json!({"type": "on_change"}));
}

#[test]
fn ingest_event_json() {
    assert_eq!(
        js(&IngestEvent::EntryDone {
            entry: "robot_pose".into(),
            records: 60
        }),
        json!({"type": "entry_done", "entry": "robot_pose", "records": 60})
    );
}

#[test]
fn unit_enums_snake_case() {
    assert_eq!(js(&SourceKind::TarXz), json!("tar_xz"));
    assert_eq!(js(&Role::PositionX), json!("position_x"));
    assert_eq!(js(&ColumnType::FloatList), json!("float_list"));
    assert_eq!(js(&ColumnType::UInt), json!("uint"));
    assert_eq!(js(&ResolvedBy::HeaderName), json!("header_name"));
}

#[test]
fn event_message_json() {
    let msg = EventMessage {
        session_key: SessionKey("k".into()),
        event: IngestEvent::Finished { ok: true },
    };
    assert_eq!(
        js(&msg),
        json!({"session_key": "k", "event": {"type": "finished", "ok": true}})
    );
}

#[test]
fn warning_event_json() {
    let ev = IngestEvent::Warning {
        entry: "robot_pose".into(),
        warning: SessionWarning {
            code: "cut_tail".into(),
            count: 1,
            detail: String::new(),
        },
    };
    assert_eq!(
        js(&ev),
        json!({"type": "warning", "entry": "robot_pose",
               "warning": {"code": "cut_tail", "count": 1, "detail": ""}})
    );
}

#[test]
fn topic_note_json() {
    let note = TopicNote {
        code: "type_by_field_set".into(),
        params: json!({"full_type": "geometry_msgs/PoseStamped"}),
    };
    assert_eq!(
        js(&note),
        json!({"code": "type_by_field_set",
               "params": {"full_type": "geometry_msgs/PoseStamped"}})
    );
}

#[test]
fn summary_roundtrips() {
    let s = SessionSummary {
        key: SessionKey("k".into()),
        name: "n".into(),
        kind: SourceKind::Dir,
        size_bytes: 7,
        start_local: None,
        status: CacheStatus::Ingested,
        warnings: vec![],
        relative_path: "n".into(),
        duration_s: None,
        formats: vec!["rdm-yaml-v3".into()],
        contains_zst: Some(true),
        topic_count: Some(3),
        has_voxels: None,
        is_sample: true,
    };
    let v = js(&s);
    assert_eq!(v["kind"], json!("dir"));
    assert_eq!(v["status"], json!({"type": "ingested"}));
    assert_eq!(v["is_sample"], json!(true));
    assert_eq!(serde_json::from_value::<SessionSummary>(v).unwrap(), s);
}
