//! The type registry loaded from vendored `.msg` files.

use std::collections::BTreeMap;
use std::path::Path;

use crate::{FieldKind, MsgType, SchemaError, parse_msg};

/// All known message types, by full name (`"pkg/Name"`) and by short name.
#[derive(Debug, Clone, Default)]
pub struct Registry {
    pub(crate) types: BTreeMap<String, MsgType>,
    /// short name -> full names, sorted
    pub(crate) by_short: BTreeMap<String, Vec<String>>,
}

/// `pkg/msg/Name` -> `pkg/Name`; anything else is returned as is.
pub fn normalize_type_name(name: &str) -> String {
    match name.split('/').collect::<Vec<_>>().as_slice() {
        [pkg, "msg", short] => format!("{pkg}/{short}"),
        _ => name.to_string(),
    }
}

impl Registry {
    /// Loads every `<dir>/<pkg>/msg/*.msg` and checks that every field type exists.
    pub fn load(dir: &Path) -> Result<Self, SchemaError> {
        let mut types = Vec::new();
        for pkg_dir in sorted_entries(dir)? {
            let msg_dir = pkg_dir.join("msg");
            if !pkg_dir.is_dir() || !msg_dir.is_dir() {
                continue;
            }
            let pkg = file_name(&pkg_dir);
            for file in sorted_entries(&msg_dir)? {
                if file.extension().and_then(|e| e.to_str()) != Some("msg") {
                    continue;
                }
                let name = file.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                let text = std::fs::read_to_string(&file)?;
                types.push(parse_msg(
                    &format!("{pkg}/{name}"),
                    &text,
                    &file.display().to_string(),
                )?);
            }
        }
        Self::from_types(types)
    }

    /// A registry of the given types; fails with `UnknownType` when a field names a missing type.
    pub fn from_types(types: Vec<MsgType>) -> Result<Self, SchemaError> {
        let mut reg = Self::default();
        for t in types {
            let short = t.full_name.rsplit('/').next().unwrap_or("").to_string();
            reg.by_short
                .entry(short)
                .or_default()
                .push(t.full_name.clone());
            reg.types.insert(t.full_name.clone(), t);
        }
        for names in reg.by_short.values_mut() {
            names.sort();
            names.dedup();
        }
        for t in reg.types.values() {
            for f in &t.fields {
                if let FieldKind::Msg(ty) = &f.kind
                    && !reg.types.contains_key(ty)
                {
                    return Err(SchemaError::UnknownType {
                        in_type: t.full_name.clone(),
                        field: f.name.clone(),
                        ty: ty.clone(),
                    });
                }
            }
        }
        Ok(reg)
    }

    /// A type by `pkg/Name` or `pkg/msg/Name`.
    pub fn get(&self, full_name: &str) -> Option<&MsgType> {
        self.types.get(&normalize_type_name(full_name))
    }

    /// Number of types.
    pub fn len(&self) -> usize {
        self.types.len()
    }

    pub fn is_empty(&self) -> bool {
        self.types.is_empty()
    }

    /// Every type, ordered by full name.
    pub fn types(&self) -> impl Iterator<Item = &MsgType> {
        self.types.values()
    }
}

fn sorted_entries(dir: &Path) -> Result<Vec<std::path::PathBuf>, SchemaError> {
    let mut v = Vec::new();
    for e in std::fs::read_dir(dir)? {
        v.push(e?.path());
    }
    v.sort();
    Ok(v)
}

fn file_name(p: &Path) -> String {
    p.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string()
}
