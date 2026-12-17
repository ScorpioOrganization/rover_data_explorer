//! Semantics (units, labels, roles, timing rules and derived fields) loaded from the YAML files of
//! `schemas/semantics`; see docs/schemas.md "Semantics" for the file format and precedence.

use std::collections::BTreeMap;
use std::path::Path;

use globset::{Glob, GlobMatcher};
use serde::{Deserialize, Serialize};

use crate::error::SchemaError;
use crate::types::{DerivedField, FieldSemantics, Role};

/// A semantics rule that decides how the samples of an entry are classified (decision 0014).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimingRule {
    /// The entry publishes when its value changes (latched topics).
    OnChange,
    /// The entry publishes at a steady rate, however irregular it looks.
    Periodic,
}

/// One field rule as written in a file; unknown keys are an error.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawField {
    unit: Option<String>,
    label: Option<String>,
    role: Option<Role>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawType {
    #[serde(default)]
    fields: BTreeMap<String, RawField>,
    #[serde(default)]
    derived: Vec<DerivedField>,
    element_key: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawEntry {
    timing: Option<TimingRule>,
    #[serde(rename = "type")]
    type_hint: Option<String>,
    #[serde(default)]
    fields: BTreeMap<String, RawField>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawFile {
    #[serde(default)]
    types: BTreeMap<String, RawType>,
    #[serde(default)]
    entries: BTreeMap<String, RawEntry>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct TypeRule {
    fields: BTreeMap<String, FieldSemantics>,
    derived: Vec<DerivedField>,
    element_key: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct EntryRule {
    timing: Option<TimingRule>,
    type_hint: Option<String>,
    fields: BTreeMap<String, FieldSemantics>,
}

/// Units, labels, roles, timing rules and derived fields of the rover's messages.
///
/// Entry rules come from three places, per attribute in this order: an exact entry name of a hand
/// written file, a glob entry name of a hand written file, the generated core entries.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Semantics {
    types: BTreeMap<String, TypeRule>,
    exact: BTreeMap<String, EntryRule>,
    globs: Vec<GlobRule>,
    generated: BTreeMap<String, EntryRule>,
}

fn field_rules(raw: BTreeMap<String, RawField>) -> BTreeMap<String, FieldSemantics> {
    raw.into_iter()
        .map(|(path, f)| {
            (
                path,
                FieldSemantics {
                    unit: f.unit,
                    label: f.label,
                    role: f.role,
                },
            )
        })
        .collect()
}

fn entry_rule(raw: RawEntry) -> EntryRule {
    EntryRule {
        timing: raw.timing,
        type_hint: raw.type_hint,
        fields: field_rules(raw.fields),
    }
}

/// A key is a glob when it holds glob syntax; a literal `*` or `?` is written `[*]` or `[?]`.
fn is_glob(name: &str) -> bool {
    name.contains(['*', '?', '[', '{', '\\'])
}

/// A compiled glob entry key with its rule. Equality compares the pattern text and the rule.
#[derive(Debug, Clone)]
struct GlobRule {
    pattern: String,
    matcher: GlobMatcher,
    rule: EntryRule,
}

impl PartialEq for GlobRule {
    fn eq(&self, other: &Self) -> bool {
        self.pattern == other.pattern && self.rule == other.rule
    }
}

impl Eq for GlobRule {}

/// Unit from the spelling of a name (last path segment or entry name).
fn heuristic_unit(name: &str) -> Option<&'static str> {
    if name.ends_with("_mbps") {
        Some("Mbit/s")
    } else if name.ends_with("_bps") {
        Some("bit/s")
    } else if name.ends_with("_dbm") {
        Some("dBm")
    } else if name.contains("temperature") {
        Some("\u{00b0}C")
    } else {
        None
    }
}

fn last_segment(path: &str) -> &str {
    path.rsplit('.').next().unwrap_or(path)
}

fn sem_err(file: &Path, reason: impl Into<String>) -> SchemaError {
    SchemaError::Semantics {
        file: file.display().to_string(),
        reason: reason.into(),
    }
}

impl Semantics {
    /// Reads every `*.yaml` file of `dir` (sorted by name). Files named `*.generated.yaml` hold
    /// the generated core entries and are overridden per attribute by the hand written ones.
    ///
    /// Errors: an unreadable or malformed file, an unknown key or role, the same type or entry
    /// key in two hand written files, and two globs of hand written files that match one entry.
    pub fn load(dir: &Path) -> Result<Self, SchemaError> {
        let mut files = Vec::new();
        for item in std::fs::read_dir(dir)? {
            let path = item?.path();
            if path.is_file() && path.extension().is_some_and(|e| e == "yaml") {
                files.push(path);
            }
        }
        files.sort();

        let mut sem = Semantics::default();
        let mut glob_files: BTreeMap<String, String> = BTreeMap::new();
        let mut exact_files: BTreeMap<String, String> = BTreeMap::new();
        let mut generated_files: BTreeMap<String, String> = BTreeMap::new();
        let mut type_files: BTreeMap<String, String> = BTreeMap::new();
        let mut globs: BTreeMap<String, GlobRule> = BTreeMap::new();
        for path in &files {
            let text = std::fs::read_to_string(path)?;
            let raw: RawFile =
                serde_yaml_ng::from_str(&text).map_err(|e| sem_err(path, e.to_string()))?;
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_default();
            let generated = name.ends_with(".generated.yaml");
            for (ty, rule) in raw.types {
                if let Some(first) = type_files.insert(ty.clone(), name.clone()) {
                    return Err(sem_err(
                        path,
                        format!("type {ty} is also defined in {first}"),
                    ));
                }
                sem.types.insert(
                    ty,
                    TypeRule {
                        fields: field_rules(rule.fields),
                        derived: rule.derived,
                        element_key: rule.element_key,
                    },
                );
            }
            for (key, rule) in raw.entries {
                let rule = entry_rule(rule);
                if generated {
                    if let Some(first) = generated_files.insert(key.clone(), name.clone()) {
                        return Err(sem_err(
                            path,
                            format!("entry {key} is also defined in {first}"),
                        ));
                    }
                    sem.generated.insert(key, rule);
                } else if is_glob(&key) {
                    if let Some(first) = glob_files.insert(key.clone(), name.clone()) {
                        return Err(sem_err(
                            path,
                            format!("entry {key} is also defined in {first}"),
                        ));
                    }
                    // Default options: `*` also crosses `/`, which is fine, entry names have none.
                    let matcher = Glob::new(&key)
                        .map_err(|e| sem_err(path, format!("entry {key}: {e}")))?
                        .compile_matcher();
                    globs.insert(
                        key.clone(),
                        GlobRule {
                            pattern: key,
                            matcher,
                            rule,
                        },
                    );
                } else {
                    if let Some(first) = exact_files.insert(key.clone(), name.clone()) {
                        return Err(sem_err(
                            path,
                            format!("entry {key} is also defined in {first}"),
                        ));
                    }
                    sem.exact.insert(key, rule);
                }
            }
        }
        sem.globs = globs.into_values().collect();

        // Two hand written globs must not claim the same entry (checked on every known name).
        for name in sem.exact.keys().chain(sem.generated.keys()) {
            let hits: Vec<&str> = sem
                .globs
                .iter()
                .filter(|g| g.matcher.is_match(name))
                .map(|g| g.pattern.as_str())
                .collect();
            if hits.len() > 1 {
                let file = glob_files
                    .get(hits[1])
                    .map(String::as_str)
                    .unwrap_or_default();
                return Err(SchemaError::Semantics {
                    file: dir.join(file).display().to_string(),
                    reason: format!("globs {} and {} both match entry {name}", hits[0], hits[1]),
                });
            }
        }
        Ok(sem)
    }

    /// The rules that apply to an entry, strongest first.
    fn entry_rules(&self, entry: &str) -> Vec<&EntryRule> {
        let mut rules = Vec::with_capacity(3);
        rules.extend(self.exact.get(entry));
        rules.extend(
            self.globs
                .iter()
                .find(|g| g.matcher.is_match(entry))
                .map(|g| &g.rule),
        );
        rules.extend(self.generated.get(entry));
        rules
    }

    fn type_field(&self, full_type: Option<&str>, path: &str) -> Option<&FieldSemantics> {
        self.types.get(full_type?)?.fields.get(path)
    }

    /// Semantics of one field: the type rule, then name heuristics on the last path segment.
    pub fn field(&self, full_type: Option<&str>, path: &str) -> FieldSemantics {
        self.combine(&[], full_type, path, None)
    }

    /// Semantics of one field of an entry, per attribute (unit, label, role): the entry rule, then
    /// the type rule, then heuristics. For a path whose last segment is `data` the heuristics
    /// also look at the entry name.
    pub fn entry_field(&self, entry: &str, full_type: Option<&str>, path: &str) -> FieldSemantics {
        let rules = self.entry_rules(entry);
        let entry_name = (last_segment(path) == "data").then_some(entry);
        self.combine(&rules, full_type, path, entry_name)
    }

    fn combine(
        &self,
        rules: &[&EntryRule],
        full_type: Option<&str>,
        path: &str,
        heuristic_entry: Option<&str>,
    ) -> FieldSemantics {
        let mut sources: Vec<&FieldSemantics> =
            rules.iter().filter_map(|r| r.fields.get(path)).collect();
        sources.extend(self.type_field(full_type, path));
        let heuristic = heuristic_unit(last_segment(path))
            .or_else(|| heuristic_entry.and_then(heuristic_unit))
            .map(str::to_owned);
        FieldSemantics {
            unit: sources.iter().find_map(|f| f.unit.clone()).or(heuristic),
            label: sources.iter().find_map(|f| f.label.clone()),
            role: sources.iter().find_map(|f| f.role),
        }
    }

    /// The timing rule of an entry, if a rule file has one.
    pub fn timing_rule(&self, entry: &str) -> Option<TimingRule> {
        self.entry_rules(entry).iter().find_map(|r| r.timing)
    }

    /// The message type a rule file names for an entry (used to resolve ambiguous types).
    pub fn entry_type_hint(&self, entry: &str) -> Option<&str> {
        self.entry_rules(entry)
            .into_iter()
            .find_map(|r| r.type_hint.as_deref())
    }

    /// Columns computed from other fields of a type, in file order; empty when there are none.
    pub fn derived(&self, full_type: &str) -> &[DerivedField] {
        self.types
            .get(full_type)
            .map_or(&[], |t| t.derived.as_slice())
    }
    /// The field that tells the elements of a list of this type apart (`device_name`), as the
    /// type's `element_key` names it; without one the list index does.
    pub fn element_key(&self, full_type: &str) -> Option<&str> {
        self.types.get(full_type)?.element_key.as_deref()
    }
}
