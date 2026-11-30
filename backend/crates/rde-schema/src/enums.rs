//! Enum labels from message constants.

use crate::{ArrayKind, FieldKind, MsgType, PrimType, Registry};

impl Registry {
    /// Labels for the integer field at `path` (dotted, `[]` after a message array field), from
    /// the constants of the type that owns the last segment:
    ///
    /// - a constant of the field's primitive type whose name starts with the field name
    ///   uppercased plus `_` belongs to that field, the prefix is removed from the label;
    /// - when the field has none, it gets the constants of that primitive type that no field
    ///   claims by prefix, but only when it is the only non array field of that primitive type
    ///   without prefixed constants of its own;
    /// - array fields never get labels.
    pub fn enum_labels(&self, full_name: &str, path: &str) -> Option<Vec<(i64, String)>> {
        let mut cur = self.get(full_name)?;
        let mut segments = path.split('.').peekable();
        let last = loop {
            let seg = segments.next()?;
            let name = seg.split('[').next().unwrap_or(seg);
            if segments.peek().is_none() {
                break name;
            }
            let field = cur.fields.iter().find(|f| f.name == name)?;
            let FieldKind::Msg(ty) = &field.kind else {
                return None;
            };
            cur = self.types.get(ty)?;
        };
        labels_of(cur, last)
    }
}

fn labels_of(t: &MsgType, field_name: &str) -> Option<Vec<(i64, String)>> {
    let field = t.fields.iter().find(|f| f.name == field_name)?;
    let FieldKind::Prim(prim) = field.kind else {
        return None;
    };
    if field.array != ArrayKind::None || !is_integer_like(prim) {
        return None;
    }
    let prefix_of = |name: &str| format!("{}_", name.to_ascii_uppercase());
    let owns = |f_name: &str, c_name: &str| {
        let p = prefix_of(f_name);
        c_name.len() > p.len() && c_name.starts_with(&p)
    };
    let same_prim = |c: &&crate::MsgConstant| c.prim == prim;
    let prefixed: Vec<(i64, String)> = t
        .constants
        .iter()
        .filter(same_prim)
        .filter(|c| owns(field_name, &c.name))
        .filter_map(|c| {
            Some((
                parse_value(&c.value)?,
                c.name[field_name.len() + 1..].to_string(),
            ))
        })
        .collect();
    let out = if !prefixed.is_empty() {
        prefixed
    } else {
        let competitors = t
            .fields
            .iter()
            .filter(|f| {
                f.name != field_name
                    && f.array == ArrayKind::None
                    && f.kind == FieldKind::Prim(prim)
                    && !t
                        .constants
                        .iter()
                        .filter(same_prim)
                        .any(|c| owns(&f.name, &c.name))
            })
            .count();
        if competitors > 0 {
            return None;
        }
        t.constants
            .iter()
            .filter(same_prim)
            .filter(|c| {
                !t.fields
                    .iter()
                    .any(|f| f.array == ArrayKind::None && owns(&f.name, &c.name))
            })
            .filter_map(|c| Some((parse_value(&c.value)?, c.name.clone())))
            .collect()
    };
    (!out.is_empty()).then_some(out)
}

fn is_integer_like(p: PrimType) -> bool {
    !matches!(
        p,
        PrimType::F32 | PrimType::F64 | PrimType::String | PrimType::WString
    )
}

/// Decimal, `0x` hex, negative numbers, `true` and `false`.
fn parse_value(v: &str) -> Option<i64> {
    let v = v.trim();
    match v {
        "true" | "True" => return Some(1),
        "false" | "False" => return Some(0),
        _ => {}
    }
    let (neg, digits) = match v.strip_prefix('-') {
        Some(d) => (true, d),
        None => (false, v.strip_prefix('+').unwrap_or(v)),
    };
    let n = match digits
        .strip_prefix("0x")
        .or_else(|| digits.strip_prefix("0X"))
    {
        Some(h) => i64::from_str_radix(h, 16).ok()?,
        None => digits.parse::<i64>().ok()?,
    };
    Some(if neg { -n } else { n })
}
