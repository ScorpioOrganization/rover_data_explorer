//! Leaf paths of an observed value, in the syntax `Registry::leaf_paths` uses.

use std::collections::BTreeSet;

use rde_formats::Value;

/// Leaf paths of one record, sorted and deduplicated, in the observed paths syntax: dotted
/// leaves (`pose.position.x`), `field[].leaf` for the elements of a message array (never a
/// bare `field[]`), the plain field name for primitive and empty lists. A value that
/// is not a map has no paths.
pub fn leaf_paths(value: &Value) -> Vec<String> {
    let mut out = BTreeSet::new();
    if let Value::Map(fields) = value {
        collect_map(fields, "", &mut out);
    }
    out.into_iter().collect()
}

fn collect_map(fields: &[(String, Value)], prefix: &str, out: &mut BTreeSet<String>) {
    for (name, value) in fields {
        let path = format!("{prefix}{name}");
        match value {
            Value::Map(inner) => collect_map(inner, &format!("{path}."), out),
            Value::List(items) => {
                let mut element_paths = BTreeSet::new();
                for item in items {
                    if let Value::Map(inner) = item {
                        collect_map(inner, &format!("{path}[]."), &mut element_paths);
                    }
                }
                // No element gave a leaf (empty list, strings, elements without fields): the
                // list is its own leaf.
                if element_paths.is_empty() {
                    out.insert(path);
                } else {
                    out.extend(element_paths);
                }
            }
            _ => {
                out.insert(path);
            }
        }
    }
}
