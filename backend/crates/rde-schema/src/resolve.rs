//! Type resolution: manifest type, header name, field set.

use std::collections::BTreeSet;

use crate::registry::normalize_type_name;
use crate::{ArrayKind, EMPTY_MESSAGE_PLACEHOLDER, FieldKind, Registry, Resolution, ResolvedBy};

/// Order of packages when several candidates share a short name; unknown packages come last,
/// alphabetically.
const PACKAGE_ORDER: [&str; 7] = [
    "std_msgs",
    "builtin_interfaces",
    "geometry_msgs",
    "nav_msgs",
    "sensor_msgs",
    "scorpio_interfaces",
    "r3v_interfaces",
];

/// Deeper nesting than this cannot be a real message (ROS forbids recursive types).
const MAX_DEPTH: usize = 32;

fn package_rank(full_name: &str) -> usize {
    let pkg = full_name.split('/').next().unwrap_or("");
    PACKAGE_ORDER
        .iter()
        .position(|p| *p == pkg)
        .unwrap_or(PACKAGE_ORDER.len())
}

/// Leaf paths of a type (observed paths syntax) and the paths of its array fields.
#[derive(Default)]
struct Paths {
    leaves: BTreeSet<String>,
    arrays: BTreeSet<String>,
}

impl Registry {
    fn collect_paths(&self, full_name: &str, prefix: &str, depth: usize, out: &mut Paths) {
        let Some(t) = self.types.get(full_name) else {
            return;
        };
        if depth > MAX_DEPTH {
            return;
        }
        // The elements of a message array without fields have no leaf (the caller makes the
        // list its own leaf); anywhere else such a message has the recorder's placeholder.
        if t.fields.is_empty() && !prefix.ends_with("[].") {
            out.leaves
                .insert(format!("{prefix}{EMPTY_MESSAGE_PLACEHOLDER}"));
            return;
        }
        for f in &t.fields {
            let path = format!("{prefix}{}", f.name);
            let is_array = f.array != ArrayKind::None;
            if is_array {
                out.arrays.insert(path.clone());
            }
            match &f.kind {
                FieldKind::Prim(_) => {
                    out.leaves.insert(path);
                }
                FieldKind::Msg(ty) if is_array => {
                    let before = out.leaves.len();
                    self.collect_paths(ty, &format!("{path}[]."), depth + 1, out);
                    // An element type without fields has no leaf: the list is its own leaf.
                    if out.leaves.len() == before {
                        out.leaves.insert(path);
                    }
                }
                FieldKind::Msg(ty) => {
                    self.collect_paths(ty, &format!("{path}."), depth + 1, out);
                }
            }
        }
    }

    fn paths_of(&self, full_name: &str) -> Option<Paths> {
        let full_name = normalize_type_name(full_name);
        if !self.types.contains_key(&full_name) {
            return None;
        }
        let mut out = Paths::default();
        self.collect_paths(&full_name, "", 0, &mut out);
        Some(out)
    }

    /// Leaf paths of an instance of the type, sorted, in the observed paths syntax: dotted
    /// leaves, `field[].leaf` for the elements of a message array (never a bare `field[]`), the
    /// plain field name for primitive arrays.
    pub fn leaf_paths(&self, full_name: &str) -> Option<Vec<String>> {
        self.paths_of(full_name)
            .map(|p| p.leaves.into_iter().collect())
    }

    /// Leaves of the type missing from `present` (observed paths syntax), sorted. A list seen
    /// empty (its plain name in `present`) has every leaf of its elements. Empty for a type the
    /// registry does not know.
    pub fn missing_leaf_paths(&self, full_name: &str, present: &[String]) -> Vec<String> {
        let present: BTreeSet<&str> = present.iter().map(String::as_str).collect();
        let seen = |leaf: &str| {
            present.contains(leaf)
                || leaf
                    .match_indices("[].")
                    .any(|(at, _)| present.contains(&leaf[..at]))
        };
        self.leaf_paths(full_name)
            .unwrap_or_default()
            .into_iter()
            .filter(|leaf| !seen(leaf))
            .collect()
    }

    /// Manifest type > header short name with a field match > field set match over all types.
    pub fn resolve(
        &self,
        manifest_type: Option<&str>,
        header_type: Option<&str>,
        observed_paths: &[String],
    ) -> Resolution {
        self.resolve_hinted(manifest_type, header_type, observed_paths, None)
    }

    /// Like `resolve`; `entry_type_hint` picks among several candidates.
    pub fn resolve_hinted(
        &self,
        manifest_type: Option<&str>,
        header_type: Option<&str>,
        observed_paths: &[String],
        entry_type_hint: Option<&str>,
    ) -> Resolution {
        if let Some(m) = manifest_type.filter(|m| !m.is_empty()) {
            return Resolution {
                full_type: Some(normalize_type_name(m)),
                how: ResolvedBy::Manifest,
            };
        }
        let hint = entry_type_hint
            .filter(|h| !h.is_empty())
            .map(normalize_type_name);
        let observed: BTreeSet<&str> = observed_paths.iter().map(String::as_str).collect();
        let all: Vec<(&str, Paths)> = self
            .types
            .keys()
            .filter_map(|n| self.paths_of(n).map(|p| (n.as_str(), p)))
            .collect();

        if let Some(short) = header_type.filter(|h| !h.is_empty()) {
            let short = short.rsplit('/').next().unwrap_or(short);
            let mut candidates: Vec<&str> = all
                .iter()
                .filter(|(n, p)| {
                    self.by_short
                        .get(short)
                        .is_some_and(|v| v.iter().any(|x| x == n))
                        && observed
                            .iter()
                            .all(|o| p.leaves.contains(*o) || p.arrays.contains(*o))
                })
                .map(|(n, _)| *n)
                .collect();
            if !candidates.is_empty() {
                candidates.sort_by_key(|n| (package_rank(n), *n));
                let chosen = hint
                    .as_deref()
                    .and_then(|h| candidates.iter().find(|n| **n == h))
                    .unwrap_or(&candidates[0]);
                return Resolution {
                    full_type: Some((*chosen).to_string()),
                    how: ResolvedBy::HeaderName,
                };
            }
        }

        let exact: Vec<&str> = all
            .iter()
            .filter(|(_, p)| {
                p.leaves.len() == observed.len() && observed.iter().all(|o| p.leaves.contains(*o))
            })
            .map(|(n, _)| *n)
            .collect();
        match exact.as_slice() {
            [one] => Resolution {
                full_type: Some((*one).to_string()),
                how: ResolvedBy::FieldSet,
            },
            _ => match hint.as_deref().filter(|h| exact.contains(h)) {
                Some(h) => Resolution {
                    full_type: Some(h.to_string()),
                    how: ResolvedBy::FieldSet,
                },
                None => Resolution {
                    full_type: None,
                    how: ResolvedBy::Unresolved,
                },
            },
        }
    }
}
