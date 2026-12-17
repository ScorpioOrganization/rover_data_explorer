//! Schemas of entries whose type is unknown: the first records decide the columns.

use std::collections::BTreeMap;

use rde_formats::Value;
use rde_schema::Semantics;

use super::child::Plan;
use super::columns::{ColKind, ColSpec};

/// What the elements of the lists seen at a path have in common, widest last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum ListKind {
    /// Only empty lists so far.
    Empty,
    Int,
    Float,
    Text,
}

/// Everything the first records showed about one path.
#[derive(Debug, Default)]
pub(crate) struct Acc {
    bool_seen: bool,
    int_seen: bool,
    negative: bool,
    /// An unsigned integer above `i64::MAX`.
    big: bool,
    char_seen: bool,
    float_seen: bool,
    text_seen: bool,
    list: Option<ListKind>,
    /// The fields of a message at this path.
    map: Option<BTreeMap<String, Acc>>,
    /// The fields of the elements of a message array at this path.
    elems: Option<BTreeMap<String, Acc>>,
}

impl Acc {
    /// The column of this path, if it has one: widening Int to Float, Int with Char to UInt,
    /// anything with Text to Text.
    fn leaf_kind(&self) -> Option<ColKind> {
        if self.text_seen {
            Some(ColKind::Text)
        } else if self.float_seen {
            Some(ColKind::Float)
        } else if self.char_seen || self.big {
            Some(if self.negative {
                ColKind::Float
            } else {
                ColKind::UInt
            })
        } else if self.int_seen {
            Some(ColKind::Int)
        } else if self.bool_seen {
            Some(ColKind::Bool)
        } else if let Some(list) = self.list {
            // Empty lists next to message arrays are the empty message array, not a column.
            if list == ListKind::Empty && self.elems.is_some() {
                return None;
            }
            Some(match list {
                ListKind::Int => ColKind::IntList,
                ListKind::Text => ColKind::TextList,
                ListKind::Empty | ListKind::Float => ColKind::FloatList,
            })
        } else if self.map.is_none() && self.elems.is_none() {
            // Only nulls were seen.
            Some(ColKind::Text)
        } else {
            None
        }
    }

    fn see_list(&mut self, kind: ListKind) {
        self.list = Some(self.list.map_or(kind, |k| k.max(kind)));
    }

    fn see(&mut self, value: &Value) {
        match value {
            Value::Null => {}
            Value::Bool(_) => self.bool_seen = true,
            Value::Int(i) => {
                self.int_seen = true;
                self.negative |= *i < 0;
            }
            Value::UInt(u) => {
                if i64::try_from(*u).is_ok() {
                    self.int_seen = true;
                } else {
                    self.big = true;
                }
            }
            Value::Float(_) => self.float_seen = true,
            Value::Char(_) => self.char_seen = true,
            Value::Text(_) => self.text_seen = true,
            Value::NumList(v) => self.see_list(if v.is_empty() {
                ListKind::Empty
            } else {
                ListKind::Float
            }),
            Value::BoolList(v) => self.see_list(if v.is_empty() {
                ListKind::Empty
            } else {
                ListKind::Int
            }),
            Value::Bytes(v) => self.see_list(if v.is_empty() {
                ListKind::Empty
            } else {
                ListKind::Int
            }),
            Value::Map(fields) => observe(self.map.get_or_insert_with(BTreeMap::new), fields),
            Value::List(items) => {
                if items.iter().any(|i| matches!(i, Value::Map(_))) {
                    let elems = self.elems.get_or_insert_with(BTreeMap::new);
                    for item in items {
                        if let Value::Map(fields) = item {
                            observe(elems, fields);
                        }
                    }
                } else {
                    self.see_list(list_kind(items));
                }
            }
        }
    }
}

fn list_kind(items: &[Value]) -> ListKind {
    let mut kind = ListKind::Empty;
    for item in items {
        let this = match item {
            Value::Int(_) | Value::UInt(_) | Value::Char(_) | Value::Bool(_) => ListKind::Int,
            Value::Float(_) => ListKind::Float,
            _ => ListKind::Text,
        };
        kind = kind.max(this);
    }
    kind
}

/// Adds what a message shows to the accumulated paths.
pub(crate) fn observe(paths: &mut BTreeMap<String, Acc>, fields: &[(String, Value)]) {
    for (name, value) in fields {
        paths.entry(name.clone()).or_default().see(value);
    }
}

struct Leaf {
    name: String,
    full_path: String,
    kind: ColKind,
}

struct ArrayAt<'a> {
    rel: String,
    full: String,
    /// Index among the sorted fields of its object.
    position: usize,
    elems: &'a BTreeMap<String, Acc>,
}

fn collect<'a>(
    paths: &'a BTreeMap<String, Acc>,
    rel_prefix: &str,
    full_prefix: &str,
    leaves: &mut Vec<Leaf>,
    arrays: &mut Vec<ArrayAt<'a>>,
) {
    for (position, (name, acc)) in paths.iter().enumerate() {
        let rel = format!("{rel_prefix}{name}");
        let full = format!("{full_prefix}{name}");
        if let Some(kind) = acc.leaf_kind() {
            leaves.push(Leaf {
                name: rel.clone(),
                full_path: full.clone(),
                kind,
            });
        }
        if let Some(map) = &acc.map {
            collect(map, &format!("{rel}."), &format!("{full}."), leaves, arrays);
        }
        if let Some(elems) = &acc.elems {
            arrays.push(ArrayAt {
                rel,
                full,
                position,
                elems,
            });
        }
    }
}

/// The plan of an entry from the accumulated paths of its first records: columns sorted by path,
/// child tables sorted by field.
pub(crate) fn plan_from(entry: &str, root: &BTreeMap<String, Acc>, semantics: &Semantics) -> Plan {
    let mut plan = Plan::new(entry, true);
    fill_table(&mut plan, entry, 0, root, "", semantics);
    plan
}

fn fill_table(
    plan: &mut Plan,
    entry: &str,
    table: usize,
    paths: &BTreeMap<String, Acc>,
    full_prefix: &str,
    semantics: &Semantics,
) {
    let mut leaves = Vec::new();
    let mut arrays = Vec::new();
    collect(paths, "", full_prefix, &mut leaves, &mut arrays);
    leaves.sort_by(|a, b| a.name.cmp(&b.name));
    for leaf in leaves {
        let sem = semantics.entry_field(entry, None, &leaf.full_path);
        plan.add_col(
            table,
            ColSpec {
                name: leaf.name,
                full_path: leaf.full_path,
                kind: leaf.kind,
                lossy_text: matches!(leaf.kind, ColKind::Text | ColKind::TextList),
                enum_labels: None,
                sem,
                hidden: false,
            },
        );
    }
    arrays.sort_by(|a, b| a.rel.cmp(&b.rel));
    for array in arrays {
        let Some(child) = plan.add_child(entry, table, &array.full, array.position) else {
            plan.set_unstored(table, &array.rel);
            continue;
        };
        plan.set_array(table, &array.rel, child);
        let child_prefix = format!("{}[].", array.full);
        fill_table(plan, entry, child, array.elems, &child_prefix, semantics);
    }
}
