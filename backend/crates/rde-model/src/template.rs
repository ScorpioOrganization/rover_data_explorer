//! Templates: workspaces whose field references name `${placeholder}`s instead of entries, and
//! their binding to the topics of one session. The rules are written out in `docs/templates.md`.

use std::collections::{HashMap, HashSet};

use rde_schema::Role;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::condition::{CondExpr, Condition};
use crate::error::ModelError;
use crate::field_ref::{FieldRef, PathSeg};
use crate::schema::{ColumnType, SessionSchema, TopicInfo};
use crate::view::{Encoding, ViewSpec};
use crate::workspace::Workspace;

/// What makes a workspace a template: its id, i18n keys, placeholders and row arrangement.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TemplateMeta {
    /// The file stem, e.g. `radio_coverage`.
    pub id: String,
    /// i18n key of the title, `templates.<id>.title`.
    pub title_key: String,
    /// i18n key of the description, `templates.<id>.description`.
    pub description_key: String,
    pub placeholders: Vec<Placeholder>,
    /// View ids per layout row, top to bottom.
    pub rows: Vec<Vec<String>>,
}

/// A named slot of a template that binds to one entry (or every matching entry with `many`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Placeholder {
    /// `[a-z][a-z0-9_]*`, written `${name}` in the template.
    pub name: String,
    /// i18n key of the label the UI shows, `templates.placeholder.<name>`.
    pub label_key: String,
    /// Bind every match instead of the first.
    pub many: bool,
    /// Tried in order; the first rule with a match decides.
    pub rules: Vec<MatchRule>,
}

/// How a placeholder finds its entries. JSON: `{"entry": ..}`, `{"entry_glob": ..}`,
/// `{"type": ..}` or `{"role": ..}`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum MatchRule {
    /// The entry with this name.
    Entry(String),
    /// Entries matching a pattern with `*` (any text) and `?` (one character).
    EntryGlob(String),
    /// Entries of this full type (`pkg/Name`); an entry without a full type matches when its
    /// short type is the part after `/`.
    Type(String),
    /// Entries whose main table has a field with this role (child tables do not count).
    Role(Role),
}

/// A template bound to a session.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BindResult {
    /// `session_key` set, `template` None, `layout` null, `revision` 0.
    pub workspace: Workspace,
    /// The bound view ids per layout row.
    pub rows: Vec<Vec<String>>,
    /// Every placeholder in template order with its entries (empty when nothing matched).
    pub bound: Vec<BoundPlaceholder>,
    pub skipped_views: Vec<SkippedView>,
    pub partial_views: Vec<PartialView>,
    pub skipped_conditions: Vec<SkippedCondition>,
}

/// The entries a placeholder bound to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BoundPlaceholder {
    pub name: String,
    pub entries: Vec<String>,
}

/// A view of the template left out of the bound workspace.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkippedView {
    pub view_id: String,
    pub title: String,
    pub reason: SkipReason,
}

/// A bound view that lost optional parts (Y or tooltip items, style parts).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PartialView {
    pub view_id: String,
    pub title: String,
    /// Distinct reasons, in the order found.
    pub dropped: Vec<SkipReason>,
}

/// A workspace condition of the template left out of the bound workspace.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkippedCondition {
    pub condition_id: String,
    pub reason: SkipReason,
}

/// Why a part of a template did not bind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum SkipReason {
    /// No entry of the session matched the placeholder.
    Unbound {
        placeholder: String,
        label_key: String,
    },
    /// The field (a FieldRef, or an entry for `align.base`) is not in the session.
    MissingField { field: String },
}

fn template_error(message: impl Into<String>) -> ModelError {
    ModelError::Template(message.into())
}

/// An entry name that stands in for a placeholder when a FieldRef is checked for syntax only.
const SYNTAX_ENTRY: &str = "e";

/// A string of a template split at its placeholder.
enum Parsed<'a> {
    Literal(&'a str),
    /// `${name}` followed by `rest`, which is empty or starts with `.`.
    Placeholder {
        name: &'a str,
        rest: &'a str,
    },
}

/// Splits a string of a FieldRef, entry or style place: a placeholder is allowed only at the start
/// and must be a whole entry.
fn parse(s: &str) -> Result<Parsed<'_>, ModelError> {
    let Some(after) = s.strip_prefix("${") else {
        if s.contains("${") {
            return Err(template_error(format!(
                "{s:?}: a placeholder may only stand at the start"
            )));
        }
        return Ok(Parsed::Literal(s));
    };
    let close = after
        .find('}')
        .ok_or_else(|| template_error(format!("{s:?}: unterminated placeholder")))?;
    let (name, rest) = (&after[..close], &after[close + 1..]);
    if !(rest.is_empty() || rest.starts_with('.')) {
        return Err(template_error(format!(
            "{s:?}: a placeholder must be a whole entry"
        )));
    }
    if rest.contains("${") {
        return Err(template_error(format!(
            "{s:?}: a placeholder may only stand at the start"
        )));
    }
    Ok(Parsed::Placeholder { name, rest })
}

/// The FieldRef of `rest` (`.path`) on `entry`, or a template error when it is not one.
fn field_ref_on(entry: &str, rest: &str, original: &str) -> Result<FieldRef, ModelError> {
    let parsed = FieldRef::parse(&format!("{SYNTAX_ENTRY}{rest}"))
        .map_err(|e| template_error(format!("{original:?}: {e}")))?;
    Ok(FieldRef {
        entry: entry.to_string(),
        path: parsed.path,
    })
}

fn literal_field_ref(s: &str) -> Result<FieldRef, ModelError> {
    FieldRef::parse(s).map_err(|e| template_error(e.to_string()))
}

/// The names of the `${name}` placeholders anywhere in a title.
fn title_names(title: &str) -> Result<Vec<&str>, ModelError> {
    let mut names = Vec::new();
    let mut rest = title;
    while let Some(start) = rest.find("${") {
        let after = &rest[start + 2..];
        let close = after
            .find('}')
            .ok_or_else(|| template_error(format!("title {title:?}: unterminated placeholder")))?;
        names.push(&after[..close]);
        rest = &after[close + 1..];
    }
    Ok(names)
}

fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// `*` matches any text, `?` one character.
fn glob(pattern: &str, text: &str) -> bool {
    let p: Vec<char> = pattern.chars().collect();
    let t: Vec<char> = text.chars().collect();
    let (mut pi, mut ti) = (0, 0);
    // Position of the last `*` and the text position it was tried at.
    let mut star: Option<(usize, usize)> = None;
    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = Some((pi, ti));
            pi += 1;
        } else if let Some((sp, st)) = star {
            pi = sp + 1;
            ti = st + 1;
            star = Some((sp, st + 1));
        } else {
            return false;
        }
    }
    p[pi..].iter().all(|&c| c == '*')
}

fn rule_matches(rule: &MatchRule, topic: &TopicInfo) -> bool {
    match rule {
        MatchRule::Entry(name) => topic.entry == *name,
        MatchRule::EntryGlob(pattern) => glob(pattern, &topic.entry),
        MatchRule::Type(ty) => match &topic.full_type {
            Some(full) => full == ty,
            None => {
                let short = ty.rsplit('/').next().unwrap_or(ty);
                topic.short_type.as_deref() == Some(short)
            }
        },
        MatchRule::Role(role) => topic.fields.iter().any(|f| f.role == Some(*role)),
    }
}

/// The entries of a placeholder: those of the first rule with a match, sorted by name; only the
/// first unless `many`.
fn match_entries(placeholder: &Placeholder, schema: &SessionSchema) -> Vec<String> {
    for rule in &placeholder.rules {
        let mut found: Vec<&str> = schema
            .topics
            .iter()
            .filter(|t| rule_matches(rule, t))
            .map(|t| t.entry.as_str())
            .collect();
        if found.is_empty() {
            continue;
        }
        found.sort_unstable();
        found.dedup();
        if !placeholder.many {
            found.truncate(1);
        }
        return found.into_iter().map(str::to_string).collect();
    }
    Vec::new()
}

/// The entries and fields of the session.
struct Index<'s> {
    entries: HashSet<&'s str>,
    fields: HashSet<&'s str>,
    /// Fields whose elements a FieldRef may name with `[i]`.
    lists: HashSet<&'s str>,
}

impl<'s> Index<'s> {
    fn new(schema: &'s SessionSchema) -> Self {
        let mut index = Index {
            entries: HashSet::new(),
            fields: HashSet::new(),
            lists: HashSet::new(),
        };
        for topic in &schema.topics {
            index.entries.insert(&topic.entry);
            let children = topic.children.iter().flat_map(|c| &c.fields);
            for field in topic.fields.iter().chain(children) {
                index.fields.insert(&field.field);
                if matches!(
                    field.ty,
                    ColumnType::FloatList | ColumnType::IntList | ColumnType::TextList
                ) {
                    index.lists.insert(&field.field);
                }
            }
        }
        index
    }

    /// `@time`, a field of a main or child table, or an element `[i]` of a list field.
    fn has_field(&self, field: &FieldRef) -> bool {
        if field.is_time() || self.fields.contains(field.to_string().as_str()) {
            return true;
        }
        if let Some((PathSeg::Index(_), head)) = field.path.split_last() {
            let list = FieldRef {
                entry: field.entry.clone(),
                path: head.to_vec(),
            };
            return self.lists.contains(list.to_string().as_str());
        }
        false
    }
}

/// How a placeholder resolves in one bound view.
enum Resolved<'a> {
    One(&'a str),
    Many(&'a [String]),
    Unbound,
}

/// The binding of every placeholder, plus the entry the view being bound is duplicated for.
struct Binder<'a> {
    placeholders: &'a HashMap<&'a str, (&'a Placeholder, Vec<String>)>,
    index: &'a Index<'a>,
    /// The `many` placeholder fixed to one entry in a duplicated view.
    fixed: Option<(&'a str, &'a str)>,
}

/// One string of a template, bound: the result, or why it did not bind.
type Bound<T> = Result<T, SkipReason>;

impl<'a> Binder<'a> {
    fn resolve(&self, name: &str) -> Result<(Resolved<'_>, &'a Placeholder), ModelError> {
        let (placeholder, entries) = self
            .placeholders
            .get(name)
            .ok_or_else(|| template_error(format!("unknown placeholder {name:?}")))?;
        if let Some((fixed, entry)) = self.fixed
            && fixed == name
        {
            return Ok((Resolved::One(entry), placeholder));
        }
        let resolved = match entries.as_slice() {
            [] => Resolved::Unbound,
            _ if placeholder.many => Resolved::Many(entries),
            [first, ..] => Resolved::One(first),
        };
        Ok((resolved, placeholder))
    }

    fn unbound(placeholder: &Placeholder) -> SkipReason {
        SkipReason::Unbound {
            placeholder: placeholder.name.clone(),
            label_key: placeholder.label_key.clone(),
        }
    }

    fn checked(&self, field: FieldRef) -> Bound<String> {
        let text = field.to_string();
        if self.index.has_field(&field) {
            Ok(text)
        } else {
            Err(SkipReason::MissingField { field: text })
        }
    }

    /// A FieldRef place: one result, or one per entry of a `many` placeholder when `expand`.
    fn field(&self, s: &str, expand: bool) -> Result<Vec<Bound<String>>, ModelError> {
        match parse(s)? {
            Parsed::Literal(text) => Ok(vec![self.checked(literal_field_ref(text)?)]),
            Parsed::Placeholder { name, rest } => {
                if rest.is_empty() {
                    return Err(template_error(format!(
                        "{s:?}: an entry alone is not a field"
                    )));
                }
                let (resolved, placeholder) = self.resolve(name)?;
                match resolved {
                    Resolved::Unbound => Ok(vec![Err(Self::unbound(placeholder))]),
                    Resolved::One(entry) => Ok(vec![self.checked(field_ref_on(entry, rest, s)?)]),
                    Resolved::Many(entries) if expand => entries
                        .iter()
                        .map(|entry| Ok(self.checked(field_ref_on(entry, rest, s)?)))
                        .collect(),
                    Resolved::Many(_) => Err(template_error(format!(
                        "{s:?}: a many placeholder is not allowed here"
                    ))),
                }
            }
        }
    }

    /// A FieldRef place that takes one field.
    fn one_field(&self, s: &str) -> Result<Bound<String>, ModelError> {
        let mut bound = self.field(s, false)?;
        Ok(bound.remove(0))
    }

    /// An entry place (`align.base`).
    fn entry(&self, s: &str) -> Result<Bound<String>, ModelError> {
        match parse(s)? {
            Parsed::Literal(entry) => Ok(if self.index.entries.contains(entry) {
                Ok(entry.to_string())
            } else {
                Err(SkipReason::MissingField {
                    field: entry.to_string(),
                })
            }),
            Parsed::Placeholder { name, rest } => {
                if !rest.is_empty() {
                    return Err(template_error(format!("{s:?}: an entry is expected")));
                }
                let (resolved, placeholder) = self.resolve(name)?;
                match resolved {
                    Resolved::Unbound => Ok(Err(Self::unbound(placeholder))),
                    Resolved::One(entry) => Ok(Ok(entry.to_string())),
                    Resolved::Many(_) => Err(template_error(format!(
                        "{s:?}: a many placeholder is not allowed here"
                    ))),
                }
            }
        }
    }

    /// A string of `style`: bound when it starts with a placeholder, kept as it is otherwise.
    fn style_string(&self, s: &str) -> Result<Bound<String>, ModelError> {
        match parse(s)? {
            Parsed::Literal(text) => Ok(Ok(text.to_string())),
            Parsed::Placeholder { rest: "", .. } => self.entry(s),
            Parsed::Placeholder { .. } => self.one_field(s),
        }
    }

    /// The bound style, and whether it held a failing string outside an array (so the array
    /// element around it is removed).
    fn style(
        &self,
        value: &Value,
        dropped: &mut Vec<SkipReason>,
    ) -> Result<(Value, bool), ModelError> {
        Ok(match value {
            Value::String(s) => match self.style_string(s)? {
                Ok(text) => (Value::String(text), false),
                Err(reason) => {
                    dropped.push(reason);
                    (Value::Null, true)
                }
            },
            Value::Array(items) => {
                let mut kept = Vec::with_capacity(items.len());
                for item in items {
                    let (bound, failed) = self.style(item, dropped)?;
                    if !failed {
                        kept.push(bound);
                    }
                }
                (Value::Array(kept), false)
            }
            Value::Object(members) => {
                let mut out = serde_json::Map::new();
                let mut failed = false;
                for (key, member) in members {
                    let (bound, member_failed) = self.style(member, dropped)?;
                    failed |= member_failed;
                    out.insert(key.clone(), bound);
                }
                (Value::Object(out), failed)
            }
            other => (other.clone(), false),
        })
    }

    fn condition(&self, condition: &Condition) -> Result<Bound<Condition>, ModelError> {
        let expr = match &condition.expr {
            CondExpr::Compare { field, op, value } => match self.one_field(field)? {
                Ok(field) => CondExpr::Compare {
                    field,
                    op: *op,
                    value: value.clone(),
                },
                Err(reason) => return Ok(Err(reason)),
            },
            CondExpr::InArea {
                x,
                y,
                x0,
                x1,
                y0,
                y1,
            } => {
                let (x, y) = (self.one_field(x)?, self.one_field(y)?);
                match (x, y) {
                    (Ok(x), Ok(y)) => CondExpr::InArea {
                        x,
                        y,
                        x0: *x0,
                        x1: *x1,
                        y0: *y0,
                        y1: *y1,
                    },
                    (Err(reason), _) | (_, Err(reason)) => return Ok(Err(reason)),
                }
            }
        };
        Ok(Ok(Condition {
            expr,
            ..condition.clone()
        }))
    }

    /// The title with each `${name}` replaced: the entry; the entries joined by `, ` for a
    /// `many` placeholder of a view that is not duplicated; the name when unbound.
    fn title(&self, title: &str) -> Result<String, ModelError> {
        let mut out = String::new();
        let mut rest = title;
        while let Some(start) = rest.find("${") {
            out.push_str(&rest[..start]);
            let after = &rest[start + 2..];
            let close = after.find('}').ok_or_else(|| {
                template_error(format!("title {title:?}: unterminated placeholder"))
            })?;
            let name = &after[..close];
            match self.resolve(name)?.0 {
                Resolved::One(entry) => out.push_str(entry),
                Resolved::Many(entries) => out.push_str(&entries.join(", ")),
                Resolved::Unbound => out.push_str(name),
            }
            rest = &after[close + 1..];
        }
        out.push_str(rest);
        Ok(out)
    }

    fn encoding(enc: &Encoding, field: String) -> Encoding {
        Encoding {
            field,
            ..enc.clone()
        }
    }

    /// Binds one view (one duplicate of a `many` view) under the id `id`. Required places, in
    /// the order their failure is reported: x, color, size, split, align.base, filters.
    fn view(&self, view: &ViewSpec, id: String) -> Result<ViewOutcome, ModelError> {
        let title = self.title(&view.title)?;
        let mut first_failure: Option<SkipReason> = None;
        let mut fail = |reason: SkipReason| {
            first_failure.get_or_insert(reason);
        };
        let e = &view.encodings;
        let mut required = |slot: &Option<Encoding>| -> Result<Option<Encoding>, ModelError> {
            let Some(enc) = slot else { return Ok(None) };
            Ok(match self.one_field(&enc.field)? {
                Ok(field) => Some(Self::encoding(enc, field)),
                Err(reason) => {
                    fail(reason);
                    None
                }
            })
        };
        let x = required(&e.x)?;
        let color = required(&e.color)?;
        let size = required(&e.size)?;
        let split = required(&e.split)?;
        let align = match &view.align {
            None => None,
            Some(align) => match self.entry(&align.base)? {
                Ok(base) => Some(crate::view::Align {
                    base,
                    ..align.clone()
                }),
                Err(reason) => {
                    fail(reason);
                    None
                }
            },
        };
        // A view filter is required too: the view without it would show unfiltered data under
        // the same title.
        let mut filters = Vec::new();
        for filter in &view.filters {
            match self.condition(filter)? {
                Ok(bound) => filters.push(bound),
                Err(reason) => fail(reason),
            }
        }
        if let Some(reason) = first_failure {
            return Ok(ViewOutcome::Skipped { id, title, reason });
        }

        let mut dropped = Vec::new();
        let mut optional = |items: &[Encoding]| -> Result<Vec<Encoding>, ModelError> {
            let mut out = Vec::new();
            for enc in items {
                for bound in self.field(&enc.field, true)? {
                    match bound {
                        Ok(field) => out.push(Self::encoding(enc, field)),
                        Err(reason) => dropped.push(reason),
                    }
                }
            }
            Ok(out)
        };
        let y = optional(&e.y)?;
        if !e.y.is_empty() && y.is_empty() {
            let reason = dropped.swap_remove(0);
            return Ok(ViewOutcome::Skipped { id, title, reason });
        }
        let tooltip = optional(&e.tooltip)?;
        let (style, _) = self.style(&view.style, &mut dropped)?;
        let mut distinct: Vec<SkipReason> = Vec::new();
        for reason in dropped {
            if !distinct.contains(&reason) {
                distinct.push(reason);
            }
        }
        let bound = ViewSpec {
            id,
            title,
            encodings: crate::view::Encodings {
                x,
                y,
                color,
                size,
                split,
                tooltip,
            },
            align,
            filters,
            style,
            ..view.clone()
        };
        Ok(ViewOutcome::Bound {
            view: Box::new(bound),
            dropped: distinct,
        })
    }
}

enum ViewOutcome {
    Bound {
        view: Box<ViewSpec>,
        dropped: Vec<SkipReason>,
    },
    Skipped {
        id: String,
        title: String,
        reason: SkipReason,
    },
}

/// The placeholder named by a string of a FieldRef, entry or style place, if any.
fn placeholder_of<'p>(
    s: &str,
    placeholders: &HashMap<&str, &'p Placeholder>,
) -> Result<Option<&'p Placeholder>, ModelError> {
    match parse(s)? {
        Parsed::Literal(_) => Ok(None),
        Parsed::Placeholder { name, .. } => placeholders
            .get(name)
            .copied()
            .map(Some)
            .ok_or_else(|| template_error(format!("{s:?}: unknown placeholder {name:?}"))),
    }
}

/// Checks a FieldRef place for syntax; returns its placeholder.
fn check_field<'p>(
    s: &str,
    placeholders: &HashMap<&str, &'p Placeholder>,
) -> Result<Option<&'p Placeholder>, ModelError> {
    match parse(s)? {
        Parsed::Literal(text) => {
            literal_field_ref(text)?;
        }
        Parsed::Placeholder { rest, .. } => {
            if rest.is_empty() {
                return Err(template_error(format!(
                    "{s:?}: an entry alone is not a field"
                )));
            }
            field_ref_on(SYNTAX_ENTRY, rest, s)?;
        }
    }
    placeholder_of(s, placeholders)
}

/// Checks a style value; returns the placeholders of its strings.
fn check_style<'p>(
    value: &Value,
    placeholders: &HashMap<&str, &'p Placeholder>,
    out: &mut Vec<&'p Placeholder>,
) -> Result<(), ModelError> {
    match value {
        Value::String(s) => {
            if let Parsed::Placeholder { rest, .. } = parse(s)?
                && !rest.is_empty()
            {
                field_ref_on(SYNTAX_ENTRY, rest, s)?;
            }
            out.extend(placeholder_of(s, placeholders)?);
        }
        Value::Array(items) => {
            for item in items {
                check_style(item, placeholders, out)?;
            }
        }
        Value::Object(members) => {
            for member in members.values() {
                check_style(member, placeholders, out)?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Checks a condition (rule 6: no `many` placeholder).
fn check_condition(
    condition: &Condition,
    placeholders: &HashMap<&str, &Placeholder>,
) -> Result<(), ModelError> {
    let fields = match &condition.expr {
        CondExpr::Compare { field, .. } => vec![field],
        CondExpr::InArea { x, y, .. } => vec![x, y],
    };
    for field in fields {
        if let Some(p) = check_field(field, placeholders)?
            && p.many
        {
            return Err(template_error(format!(
                "condition {:?}: many placeholder {:?} is not allowed in a condition",
                condition.id, p.name
            )));
        }
    }
    Ok(())
}

/// Checks a view for syntax and names; returns the `many` placeholder the view is duplicated for.
fn check_view<'p>(
    view: &ViewSpec,
    placeholders: &HashMap<&str, &'p Placeholder>,
) -> Result<Option<&'p Placeholder>, ModelError> {
    for name in title_names(&view.title)? {
        if !placeholders.contains_key(name) {
            return Err(template_error(format!(
                "view {:?}: unknown placeholder {name:?} in the title",
                view.id
            )));
        }
    }
    let e = &view.encodings;
    let mut duplicating: Vec<&'p Placeholder> = Vec::new();
    for enc in e.x.iter().chain(&e.color).chain(&e.size).chain(&e.split) {
        duplicating.extend(check_field(&enc.field, placeholders)?);
    }
    for enc in e.y.iter().chain(&e.tooltip) {
        check_field(&enc.field, placeholders)?;
    }
    if let Some(align) = &view.align {
        if let Parsed::Placeholder { rest, .. } = parse(&align.base)?
            && !rest.is_empty()
        {
            return Err(template_error(format!(
                "view {:?}: align.base {:?} must be an entry",
                view.id, align.base
            )));
        }
        duplicating.extend(placeholder_of(&align.base, placeholders)?);
    }
    check_style(&view.style, placeholders, &mut duplicating)?;
    for filter in &view.filters {
        check_condition(filter, placeholders)?;
    }
    let mut many = duplicating.into_iter().filter(|p| p.many);
    let first = many.next();
    if let Some(a) = first
        && let Some(b) = many.find(|p| p.name != a.name)
    {
        return Err(template_error(format!(
            "view {:?} uses two many placeholders {:?} and {:?} outside y and tooltip",
            view.id, a.name, b.name
        )));
    }
    Ok(first)
}

/// View ids are unique, no id of a view can be taken by a copy of a duplicated view
/// (`<view id>__<entry>`), and `rows` names each view at most once and no other id.
fn check_ids(
    template: &Workspace,
    meta: &TemplateMeta,
    duplicating: &[Option<&Placeholder>],
) -> Result<(), ModelError> {
    let mut ids = HashSet::new();
    for view in &template.views {
        if !ids.insert(view.id.as_str()) {
            return Err(template_error(format!("view id {:?} used twice", view.id)));
        }
    }
    for (view, dup) in template.views.iter().zip(duplicating) {
        if dup.is_none() {
            continue;
        }
        let prefix = format!("{}__", view.id);
        if let Some(other) = template.views.iter().find(|v| v.id.starts_with(&prefix)) {
            return Err(template_error(format!(
                "view id {:?} may collide with a copy of the many view {:?}",
                other.id, view.id
            )));
        }
    }
    let mut listed = HashSet::new();
    for id in meta.rows.iter().flatten() {
        if !ids.contains(id.as_str()) {
            return Err(template_error(format!(
                "rows name {id:?}, which is no view"
            )));
        }
        if !listed.insert(id.as_str()) {
            return Err(template_error(format!("rows name {id:?} twice")));
        }
    }
    Ok(())
}

/// Binds a template to a session; the rules are in `docs/templates.md`.
///
/// The result is a fresh workspace: `name` the template id, `session_key` the schema's,
/// `template` None, `layout` null, `window` and `playhead_ns` None, `revision` 0 (a template never
/// carries a revision; the save path sets the one of the workspace it replaces).
pub fn bind_template(
    template: &Workspace,
    schema: &SessionSchema,
) -> Result<BindResult, ModelError> {
    if template.session_key.is_some() {
        return Err(template_error("a template has no session_key"));
    }
    let meta = template
        .template
        .as_ref()
        .ok_or_else(|| template_error("the workspace is not a template (no template field)"))?;
    let mut placeholders: HashMap<&str, &Placeholder> = HashMap::new();
    for p in &meta.placeholders {
        if !valid_name(&p.name) {
            return Err(template_error(format!("bad placeholder name {:?}", p.name)));
        }
        if placeholders.insert(&p.name, p).is_some() {
            return Err(template_error(format!(
                "placeholder {:?} defined twice",
                p.name
            )));
        }
    }
    let duplicating: Vec<Option<&Placeholder>> = template
        .views
        .iter()
        .map(|v| check_view(v, &placeholders))
        .collect::<Result<_, _>>()?;
    for condition in &template.conditions {
        check_condition(condition, &placeholders)?;
    }
    check_ids(template, meta, &duplicating)?;

    let bindings: HashMap<&str, (&Placeholder, Vec<String>)> = meta
        .placeholders
        .iter()
        .map(|p| (p.name.as_str(), (p, match_entries(p, schema))))
        .collect();
    let index = Index::new(schema);
    let binder = Binder {
        placeholders: &bindings,
        index: &index,
        fixed: None,
    };

    let mut views = Vec::new();
    let mut skipped_views = Vec::new();
    let mut partial_views = Vec::new();
    // Template view id -> ids of its bound views, in entry order.
    let mut bound_ids: HashMap<&str, Vec<String>> = HashMap::new();
    for (view, dup) in template.views.iter().zip(duplicating) {
        // A `many` view is bound once per entry with that placeholder fixed to the entry.
        let entries: &[String] = dup.map_or(&[], |p| &bindings[p.name.as_str()].1);
        let runs: Vec<(Option<(&str, &str)>, String)> = match dup {
            Some(p) if !entries.is_empty() => entries
                .iter()
                .map(|entry| {
                    let fixed = (p.name.as_str(), entry.as_str());
                    (Some(fixed), format!("{}__{entry}", view.id))
                })
                .collect(),
            _ => vec![(None, view.id.clone())],
        };
        let duplicated = runs.len() > 1 || runs[0].0.is_some();
        let mut skipped = Vec::new();
        for (fixed, id) in runs {
            let run = Binder { fixed, ..binder };
            match run.view(view, id)? {
                ViewOutcome::Bound {
                    view: bound,
                    dropped,
                } => {
                    if !dropped.is_empty() {
                        partial_views.push(PartialView {
                            view_id: bound.id.clone(),
                            title: bound.title.clone(),
                            dropped,
                        });
                    }
                    bound_ids
                        .entry(view.id.as_str())
                        .or_default()
                        .push(bound.id.clone());
                    views.push(*bound);
                }
                ViewOutcome::Skipped { id, title, reason } => skipped.push(SkippedView {
                    view_id: id,
                    title,
                    reason,
                }),
            }
        }
        if duplicated && !bound_ids.contains_key(view.id.as_str()) {
            // Every copy was skipped: one entry under the template view id, with the reason of
            // the first copy (ruling R-M3-17).
            let reason = skipped.swap_remove(0).reason;
            skipped = vec![SkippedView {
                view_id: view.id.clone(),
                title: binder.title(&view.title)?,
                reason,
            }];
        }
        skipped_views.extend(skipped);
    }

    let mut conditions = Vec::new();
    let mut skipped_conditions = Vec::new();
    for condition in &template.conditions {
        match binder.condition(condition)? {
            Ok(bound) => conditions.push(bound),
            Err(reason) => skipped_conditions.push(SkippedCondition {
                condition_id: condition.id.clone(),
                reason,
            }),
        }
    }

    let mut rows: Vec<Vec<String>> = meta
        .rows
        .iter()
        .map(|row| {
            row.iter()
                .flat_map(|id| bound_ids.get(id.as_str()).cloned().unwrap_or_default())
                .collect::<Vec<_>>()
        })
        .filter(|row| !row.is_empty())
        .collect();
    // A view listed in no row gets a row of its own at the end, so no bound view is hidden.
    let listed: HashSet<&str> = meta.rows.iter().flatten().map(String::as_str).collect();
    for view in &template.views {
        if !listed.contains(view.id.as_str())
            && let Some(ids) = bound_ids.get(view.id.as_str())
        {
            rows.push(ids.clone());
        }
    }
    let bound = meta
        .placeholders
        .iter()
        .map(|p| BoundPlaceholder {
            name: p.name.clone(),
            entries: bindings[p.name.as_str()].1.clone(),
        })
        .collect();

    Ok(BindResult {
        workspace: Workspace {
            workspace_version: Workspace::VERSION,
            name: meta.id.clone(),
            session_key: Some(schema.session_key.clone()),
            layout: Value::Null,
            views,
            conditions,
            window: None,
            playhead_ns: None,
            revision: 0,
            template: None,
        },
        rows,
        bound,
        skipped_views,
        partial_views,
        skipped_conditions,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_matches_star_and_question_mark() {
        assert!(glob("routerboard_*", "routerboard_base_link_5ghz"));
        assert!(glob("vesc?_current", "vesc1_current"));
        assert!(!glob("vesc?_current", "vesc10_current"));
        assert!(glob("*_*_c", "a_b_x_c"));
        assert!(glob("a*b*c", "axxbyybc"));
        assert!(!glob("a*b*c", "axxbyyb"));
        assert!(glob("*", ""));
        assert!(!glob("?", ""));
        assert!(glob("ping_*", "ping_"));
    }

    #[test]
    fn placeholder_names() {
        assert!(valid_name("pose") && valid_name("vesc_temp2"));
        assert!(!valid_name("") && !valid_name("Pose") && !valid_name("2x") && !valid_name("a-b"));
    }
}
