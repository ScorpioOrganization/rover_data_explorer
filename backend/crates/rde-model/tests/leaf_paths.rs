use rde_formats::Value;
use rde_model::leaf_paths;

fn map(fields: Vec<(&str, Value)>) -> Value {
    Value::Map(
        fields
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect(),
    )
}

fn text(s: &str) -> Value {
    Value::Text(s.to_string())
}

#[test]
fn pose_stamped_paths() {
    let record = map(vec![
        (
            "header",
            map(vec![
                (
                    "stamp",
                    map(vec![("sec", Value::Int(1)), ("nanosec", Value::Int(2))]),
                ),
                ("frame_id", text("map")),
            ]),
        ),
        (
            "pose",
            map(vec![
                (
                    "position",
                    map(vec![
                        ("x", Value::Float(1.0)),
                        ("y", Value::Float(2.0)),
                        ("z", Value::Float(3.0)),
                    ]),
                ),
                (
                    "orientation",
                    map(vec![
                        ("x", Value::Float(0.0)),
                        ("y", Value::Float(0.0)),
                        ("z", Value::Float(0.0)),
                        ("w", Value::Float(1.0)),
                    ]),
                ),
            ]),
        ),
    ]);
    assert_eq!(
        leaf_paths(&record),
        [
            "header.frame_id",
            "header.stamp.nanosec",
            "header.stamp.sec",
            "pose.orientation.w",
            "pose.orientation.x",
            "pose.orientation.y",
            "pose.orientation.z",
            "pose.position.x",
            "pose.position.y",
            "pose.position.z",
        ]
    );
}

fn can_device(id: i64, name: &str) -> Value {
    map(vec![
        ("device_name", text(name)),
        ("can_id", Value::Int(id)),
        ("restart_counter", Value::Int(0)),
    ])
}

#[test]
fn message_array_paths() {
    let record = map(vec![(
        "data",
        Value::List(vec![can_device(1, "a"), can_device(2, "b")]),
    )]);
    let paths = leaf_paths(&record);
    assert_eq!(
        paths,
        [
            "data[].can_id",
            "data[].device_name",
            "data[].restart_counter"
        ]
    );
    assert!(!paths.iter().any(|p| p == "data[]"));

    // An empty list gives the plain path.
    let empty = map(vec![("data", Value::List(vec![]))]);
    assert_eq!(leaf_paths(&empty), ["data"]);
}

#[test]
fn array_elements_union_their_paths() {
    let record = map(vec![(
        "data",
        Value::List(vec![
            map(vec![("a", Value::Int(1))]),
            map(vec![("b", Value::Int(1))]),
        ]),
    )]);
    assert_eq!(leaf_paths(&record), ["data[].a", "data[].b"]);
}

#[test]
fn primitive_and_empty_lists() {
    let record = map(vec![
        ("position", Value::NumList(vec![1.0, 2.0])),
        ("name", Value::List(vec![])),
        ("labels", Value::List(vec![text("a"), text("b")])),
        ("flags", Value::BoolList(vec![true])),
        ("data", Value::Bytes(vec![1, 2])),
    ]);
    assert_eq!(
        leaf_paths(&record),
        ["data", "flags", "labels", "name", "position"]
    );
}

#[test]
fn nested_array_inside_array_and_dedup() {
    let record = map(vec![(
        "a",
        Value::List(vec![
            map(vec![(
                "b",
                Value::List(vec![map(vec![("c", Value::Int(1))])]),
            )]),
            map(vec![(
                "b",
                Value::List(vec![map(vec![("c", Value::Int(2))])]),
            )]),
        ]),
    )]);
    assert_eq!(leaf_paths(&record), ["a[].b[].c"]);
}

#[test]
fn non_map_root_has_no_paths() {
    assert!(leaf_paths(&text("recorder failure")).is_empty());
    assert!(leaf_paths(&map(vec![])).is_empty());
}
