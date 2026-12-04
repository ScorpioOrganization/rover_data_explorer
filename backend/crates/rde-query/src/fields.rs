//! Field resolution: a FieldRef string to its table, SQL column and schema information.

use rde_model::{ColumnType, FieldInfo, FieldRef, PathSeg, TopicInfo, TopicTiming};

use crate::QueryError;
use crate::session::{Ctx, ident, is_second_level};

/// A field of the session, ready for SQL.
#[derive(Debug, Clone)]
pub(crate) struct ResolvedField {
    /// The FieldRef string as requested.
    pub field: String,
    pub entry: String,
    /// Main table `<entry>` or child table `<entry>__<field>`.
    pub table: String,
    pub child: bool,
    /// Quoted column, a list element as `"col"[i + 1]` (DuckDB lists are 1 based).
    pub column_sql: String,
    /// The type of the value `column_sql` gives (the element type for a list element).
    pub ty: ColumnType,
    /// The schema entry of the column (of the whole list for a list element).
    #[allow(dead_code)] // read by conditions (M2.4), events and table (M2.5)
    pub info: FieldInfo,
    pub timing: TopicTiming,
    pub has_stamp: bool,
}

/// Where a field (as `FieldInfo.field`) lives: table name, child flag and its info.
fn find<'a>(
    topic: &'a TopicInfo,
    canonical: &str,
    requested: &str,
) -> Result<Option<(&'a str, bool, &'a FieldInfo)>, QueryError> {
    if let Some(info) = topic.fields.iter().find(|f| f.field == canonical) {
        return Ok(Some((&topic.entry, false, info)));
    }
    for child in &topic.children {
        if let Some(info) = child.fields.iter().find(|f| f.field == canonical) {
            if is_second_level(&child.field) {
                return Err(QueryError::Unsupported(format!(
                    "{requested}: fields of second level child tables ({}) are not queried",
                    child.table
                )));
            }
            return Ok(Some((&child.table, true, info)));
        }
    }
    Ok(None)
}

fn element_type(ty: ColumnType) -> Option<ColumnType> {
    match ty {
        ColumnType::FloatList => Some(ColumnType::Float),
        ColumnType::IntList => Some(ColumnType::Int),
        ColumnType::TextList => Some(ColumnType::Text),
        _ => None,
    }
}

/// Resolves `field` (`<entry>.<path>`, `[i]` for a list element, `[]` for a child table
/// field). `@time` is no column: callers handle it before.
pub(crate) fn resolve(ctx: &Ctx, field: &str) -> Result<ResolvedField, QueryError> {
    let unknown = || QueryError::UnknownField(field.to_string());
    let parsed = FieldRef::parse(field).map_err(|_| unknown())?;
    if parsed.is_time() {
        return Err(unknown());
    }
    let topic = ctx
        .schema
        .topics
        .iter()
        .find(|t| t.entry == parsed.entry)
        .ok_or_else(|| QueryError::UnknownEntry(parsed.entry.clone()))?;
    let make = |table: &str, child: bool, info: &FieldInfo, column_sql: String, ty| ResolvedField {
        field: field.to_string(),
        entry: topic.entry.clone(),
        table: table.to_string(),
        child,
        column_sql,
        ty,
        info: info.clone(),
        timing: topic.timing.clone(),
        has_stamp: topic.has_stamp,
    };
    if let Some((table, child, info)) = find(topic, &parsed.to_string(), field)? {
        return Ok(make(table, child, info, ident(&info.column), info.ty));
    }
    // A list element: the list column indexed.
    if let Some(PathSeg::Index(i)) = parsed.path.last() {
        let list = FieldRef {
            entry: parsed.entry.clone(),
            path: parsed.path[..parsed.path.len() - 1].to_vec(),
        };
        if let Some((table, child, info)) = find(topic, &list.to_string(), field)?
            && let Some(ty) = element_type(info.ty)
        {
            let column_sql = format!("{}[{}]", ident(&info.column), i + 1);
            return Ok(make(table, child, info, column_sql, ty));
        }
    }
    Err(unknown())
}
