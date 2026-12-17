//! Raw records of a topic and the value tree of one record.

use arrow::record_batch::RecordBatch;
use duckdb::types::Value;
use rde_model::{FieldInfo, FieldRef, Interval, PathSeg, RecordTree, TopicInfo};
use serde_json::{Map, Value as Json};

use crate::QueryError;
use crate::session::{Ctx, ident, is_second_level};
use crate::table::{count, output_column_sql, query_batch, result_metadata};

/// Most rows of one page of [`records`].
pub(crate) const MAX_RECORDS_LIMIT: u32 = 10_000;

fn topic<'a>(ctx: &'a Ctx, entry: &str) -> Result<&'a TopicInfo, QueryError> {
    ctx.schema
        .topics
        .iter()
        .find(|t| t.entry == entry)
        .ok_or_else(|| QueryError::UnknownEntry(entry.to_string()))
}

/// Main table rows of `entry` (`row, t_ns, stamp_ns`, then every column; nan and inf as null)
/// with `t_ns` in the window, ordered by `t_ns, row`, `limit` rows (at most 10 000) after
/// `offset`. `rde.rows_in_window` counts every row of the window, not only the page.
pub(crate) fn records(
    ctx: &Ctx,
    entry: &str,
    window: Interval,
    limit: u32,
    offset: u32,
) -> Result<RecordBatch, QueryError> {
    window.check()?;
    if limit > MAX_RECORDS_LIMIT {
        return Err(QueryError::InvalidRequest(format!(
            "limit {limit} above {MAX_RECORDS_LIMIT}"
        )));
    }
    let topic = topic(ctx, entry)?;
    let select: Vec<String> = ["row", "t_ns", "stamp_ns"]
        .iter()
        .map(|c| ident(c))
        .chain(
            topic
                .fields
                .iter()
                .map(|f| output_column_sql(&ident(&f.column), f.ty, &f.column)),
        )
        .collect();
    let from = format!(
        "FROM {} WHERE \"t_ns\" >= {} AND \"t_ns\" < {}",
        ident(entry),
        window.t0_ns,
        window.t1_ns
    );
    let in_window = count(ctx, &format!("SELECT count(*) {from}"))?;
    let sql = format!(
        "SELECT {} {from} ORDER BY \"t_ns\", \"row\" LIMIT {limit} OFFSET {offset}",
        select.join(", ")
    );
    let metadata = result_metadata("records", entry, in_window, in_window, &[]);
    query_batch(ctx, &sql, metadata)
}

/// A cell as JSON: None for null, non finite floats as `"nan"`, `"inf"`, `"-inf"`, lists as
/// arrays.
fn json_of(v: Value) -> Option<Json> {
    let float = |f: f64| {
        if f.is_nan() {
            Json::from("nan")
        } else if f.is_infinite() {
            Json::from(if f > 0.0 { "inf" } else { "-inf" })
        } else {
            Json::from(f)
        }
    };
    Some(match v {
        Value::Null => return None,
        Value::Boolean(b) => Json::from(b),
        Value::TinyInt(x) => Json::from(x),
        Value::SmallInt(x) => Json::from(x),
        Value::Int(x) => Json::from(x),
        Value::BigInt(x) => Json::from(x),
        Value::UTinyInt(x) => Json::from(x),
        Value::USmallInt(x) => Json::from(x),
        Value::UInt(x) => Json::from(x),
        Value::UBigInt(x) => Json::from(x),
        Value::HugeInt(x) => {
            i64::try_from(x).map_or_else(|_| Json::from(x.to_string()), Json::from)
        }
        Value::Float(x) => float(f64::from(x)),
        Value::Double(x) => float(x),
        Value::Text(s) | Value::Enum(s) => Json::from(s),
        Value::List(items) | Value::Array(items) => Json::Array(
            items
                .into_iter()
                .map(|i| json_of(i).unwrap_or(Json::Null))
                .collect(),
        ),
        _ => return None,
    })
}

/// The named path segments of a FieldRef string (`[]` and `[i]` kept as `None`).
fn segments(field: &str) -> Vec<Option<String>> {
    FieldRef::parse(field).map_or_else(
        |_| Vec::new(),
        |f| {
            f.path
                .into_iter()
                .map(|s| match s {
                    PathSeg::Field(name) => Some(name),
                    PathSeg::Index(_) | PathSeg::Each => None,
                })
                .collect()
        },
    )
}

/// Sets `value` at the dotted path `path` below `obj`, creating objects on the way.
fn insert_at(obj: &mut Map<String, Json>, path: &[String], value: Json) {
    let Some((last, parents)) = path.split_last() else {
        return;
    };
    let mut cur = obj;
    for p in parents {
        let next = cur
            .entry(p.clone())
            .or_insert_with(|| Json::Object(Map::new()));
        if !next.is_object() {
            *next = Json::Object(Map::new());
        }
        let Json::Object(next) = next else { return };
        cur = next;
    }
    cur.insert(last.clone(), value);
}

/// The array at the dotted path `path` below `obj`.
fn array_at<'a>(obj: &'a mut Map<String, Json>, path: &[String]) -> Option<&'a mut Vec<Json>> {
    let (first, rest) = path.split_first()?;
    match obj.get_mut(first)? {
        Json::Array(list) if rest.is_empty() => Some(list),
        Json::Object(o) if !rest.is_empty() => array_at(o, rest),
        _ => None,
    }
}

/// The named segments of `field` after its first `skip` segments.
fn relative(field: &str, skip: usize) -> Vec<String> {
    segments(field).into_iter().skip(skip).flatten().collect()
}

/// A row read by [`read_objects`]: its leading integer columns and the object of its fields.
type KeyedObject = (Vec<Option<i64>>, Map<String, Json>);

/// An element of a child table array: its `idx` and object.
type Element = (i64, Map<String, Json>);

/// Reads rows of `sql`: `lead` leading integer columns (null as None), then one value per field of `fields`,
/// each row as (lead values, object of the fields nested by their path after `skip` segments).
fn read_objects(
    ctx: &Ctx,
    sql: &str,
    lead: usize,
    fields: &[&FieldInfo],
    skip: usize,
) -> Result<Vec<KeyedObject>, QueryError> {
    let mut stmt = ctx.conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(row) = rows.next()? {
        let mut keys = Vec::with_capacity(lead);
        for i in 0..lead {
            keys.push(row.get::<_, Option<i64>>(i)?);
        }
        let mut obj = Map::new();
        for (i, f) in fields.iter().enumerate() {
            if let Some(v) = json_of(row.get(lead + i)?) {
                insert_at(&mut obj, &relative(&f.field, skip), v);
            }
        }
        out.push((keys, obj));
    }
    Ok(out)
}

fn recorded(fields: &[FieldInfo]) -> Vec<&FieldInfo> {
    fields.iter().filter(|f| !f.derived).collect()
}

fn columns_sql(fields: &[&FieldInfo]) -> String {
    fields
        .iter()
        .map(|f| format!(", {}", ident(&f.column)))
        .collect()
}

/// The fields of one object that holds message arrays, in the order of the message.
struct ObjectLevel {
    /// Where the object is; `None` is every element of the array before it.
    at: Vec<Option<String>>,
    names: Vec<String>,
}

impl ObjectLevel {
    /// One per object of the topic that holds a message array.
    fn of_topic(topic: &TopicInfo) -> Vec<Self> {
        // The objects with an array, and all members that are an array or hold one, in the order
        // of the message: (path of the object, name, position when it is an array).
        let mut objects: Vec<Vec<Option<String>>> = Vec::new();
        let mut members: Vec<(Vec<Option<String>>, String, Option<u32>)> = Vec::new();
        for child in &topic.children {
            let mut path = segments(&child.field);
            path.pop(); // the `[]` of the array itself
            for depth in 0..path.len() {
                let Some(name) = &path[depth] else { continue };
                let (at, is_array) = (path[..depth].to_vec(), depth + 1 == path.len());
                if is_array && !objects.contains(&at) {
                    objects.push(at.clone());
                }
                if !members.iter().any(|(a, n, _)| *a == at && n == name) {
                    members.push((at, name.clone(), is_array.then_some(child.position)));
                }
            }
        }
        let leaves: Vec<Vec<Option<String>>> = std::iter::once(&topic.fields)
            .chain(topic.children.iter().map(|c| &c.fields))
            .flat_map(|fields| recorded(fields))
            .map(|f| segments(&f.field))
            .collect();
        objects
            .into_iter()
            .map(|at| {
                let mut names: Vec<String> = Vec::new();
                for leaf in leaves.iter().filter(|l| l.starts_with(&at)) {
                    // A field below a further array does not place the member that holds it.
                    if let Some(Some(name)) = leaf.get(at.len())
                        && !leaf[at.len()..].contains(&None)
                        && !names.contains(name)
                    {
                        names.push(name.clone());
                    }
                }
                let placed: Vec<(&String, Option<u32>)> = members
                    .iter()
                    .filter(|(a, name, _)| *a == at && !names.contains(name))
                    .map(|(_, name, position)| (name, *position))
                    .collect();
                // Last one first. An object that holds only arrays has no known position: it
                // goes right before the array after it, which counts it in its own position.
                let mut slots = vec![0; placed.len()];
                let mut end = names.len() + placed.len();
                for (i, (_, position)) in placed.iter().enumerate().rev() {
                    let wanted = position.map_or(usize::MAX, |p| p as usize);
                    end = wanted.min(end - 1).max(i);
                    slots[i] = end;
                }
                for ((name, _), slot) in placed.into_iter().zip(slots) {
                    names.insert(slot, name.clone());
                }
                Self { at, names }
            })
            .collect()
    }

    /// Sorts the members of this object, wherever it is below `root`.
    fn place_arrays(&self, root: &mut Map<String, Json>) {
        self.visit(&self.at, root);
    }

    fn visit(&self, at: &[Option<String>], obj: &mut Map<String, Json>) {
        let Some((step, rest)) = at.split_first() else {
            let mut members = std::mem::take(obj);
            for name in &self.names {
                if let Some(value) = members.shift_remove(name) {
                    obj.insert(name.clone(), value);
                }
            }
            obj.extend(members);
            return;
        };
        let Some(name) = step else { return };
        match obj.get_mut(name) {
            Some(Json::Object(inner)) => self.visit(rest, inner),
            Some(Json::Array(elements)) if rest.first() == Some(&None) => {
                for element in elements {
                    if let Json::Object(inner) = element {
                        self.visit(&rest[1..], inner);
                    }
                }
            }
            _ => {}
        }
    }
}

/// One record of `entry` rebuilt into its value tree: the main row's recorded (not derived)
/// fields in `FieldInfo` order nested by their dotted path, child tables as arrays of objects
/// ordered by `idx` (second level ones inside the elements of their parent array), lists as
/// arrays, enums as integers, non finite floats as strings. Null cells are left out. An array
/// stands at its `position` among the fields of its object.
pub(crate) fn record_tree(ctx: &Ctx, entry: &str, row: u64) -> Result<RecordTree, QueryError> {
    let topic = topic(ctx, entry)?;
    let main_fields = recorded(&topic.fields);
    let sql = format!(
        "SELECT \"t_ns\", \"stamp_ns\"{} FROM {} WHERE \"row\" = {row}",
        columns_sql(&main_fields),
        ident(entry)
    );
    let mut main = read_objects(ctx, &sql, 2, &main_fields, 0)?;
    if main.is_empty() {
        return Err(QueryError::InvalidRequest(format!(
            "{entry} has no row {row}"
        )));
    }
    let (keys, mut root) = main.swap_remove(0);
    let t_ns = keys[0].unwrap_or_default();
    let stamp_ns = keys[1];

    // First level arrays: (path segments of the child field, elements as (idx, object)).
    let mut arrays: Vec<(Vec<Option<String>>, Vec<Element>)> = Vec::new();
    for child in topic.children.iter().filter(|c| !is_second_level(&c.field)) {
        let prefix = segments(&child.field);
        let fields = recorded(&child.fields);
        let sql = format!(
            "SELECT \"idx\"{} FROM {} WHERE \"parent_row\" = {row} ORDER BY \"idx\"",
            columns_sql(&fields),
            ident(&child.table)
        );
        let elements = read_objects(ctx, &sql, 1, &fields, prefix.len())?
            .into_iter()
            .map(|(k, o)| (k[0].unwrap_or_default(), o))
            .collect();
        arrays.push((prefix, elements));
    }
    for child in topic.children.iter().filter(|c| is_second_level(&c.field)) {
        let prefix = segments(&child.field);
        // The parent array: the first level child field up to the first `[]`.
        let Some(first_each) = prefix.iter().position(Option::is_none) else {
            continue;
        };
        let Some((_, parents)) = arrays
            .iter_mut()
            .find(|(p, _)| p.as_slice() == &prefix[..=first_each])
        else {
            continue;
        };
        let inner: Vec<String> = prefix[first_each + 1..].iter().flatten().cloned().collect();
        for (_, element) in parents.iter_mut() {
            insert_at(element, &inner, Json::Array(Vec::new()));
        }
        let fields = recorded(&child.fields);
        let sql = format!(
            "SELECT \"parent_idx\", \"idx\"{} FROM {} WHERE \"parent_row\" = {row} \
             ORDER BY \"parent_idx\", \"idx\"",
            columns_sql(&fields),
            ident(&child.table)
        );
        for (k, obj) in read_objects(ctx, &sql, 2, &fields, prefix.len())? {
            let Some((_, element)) = parents.iter_mut().find(|(idx, _)| Some(*idx) == k[0]) else {
                continue;
            };
            if let Some(list) = array_at(element, &inner) {
                list.push(Json::Object(obj));
            }
        }
    }
    for (prefix, elements) in arrays {
        let path: Vec<String> = prefix.into_iter().flatten().collect();
        let list = elements.into_iter().map(|(_, o)| Json::Object(o)).collect();
        insert_at(&mut root, &path, Json::Array(list));
    }
    for level in ObjectLevel::of_topic(topic) {
        level.place_arrays(&mut root);
    }

    Ok(RecordTree {
        entry: entry.to_string(),
        row,
        t_ns,
        stamp_ns,
        format: topic.format.clone(),
        value: Json::Object(root),
    })
}
