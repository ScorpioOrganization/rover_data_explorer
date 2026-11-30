//! References to a field of an entry: `<entry>.<path>`, or the built-in `@time`.

use std::fmt;

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use ts_rs::TS;

use crate::error::ModelError;

/// One step of a field path.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum PathSeg {
    /// A named field, `x` in `pose.position.x`.
    Field(String),
    /// One element of a list, `[3]`.
    Index(usize),
    /// The fields of a message array (a child table), `[]`.
    Each,
}

/// `"<entry>.<path>"`, `[i]` for an element, `[]` for a child table field, `@time` for the
/// built-in Time. Serializes as that string.
#[derive(Debug, Clone, PartialEq, Eq, Hash, TS)]
#[ts(type = "string", export)]
pub struct FieldRef {
    pub entry: String,
    pub path: Vec<PathSeg>,
}

impl FieldRef {
    /// The text of the built-in Time reference.
    pub const TIME: &'static str = "@time";

    /// The built-in Time reference.
    pub fn time() -> Self {
        FieldRef {
            entry: Self::TIME.to_string(),
            path: Vec::new(),
        }
    }

    /// Parses `@time`, or an entry name (up to the first `.`) followed by one or more
    /// `.`-separated segments, each `name`, `name[<index>]` or `name[]`.
    pub fn parse(s: &str) -> Result<Self, ModelError> {
        let bad = |reason: &str| ModelError::BadFieldRef {
            input: s.to_string(),
            reason: reason.to_string(),
        };
        if s == Self::TIME {
            return Ok(Self::time());
        }
        let Some((entry, rest)) = s.split_once('.') else {
            return Err(bad(if s.is_empty() {
                "empty reference"
            } else {
                "an entry alone is not a field"
            }));
        };
        if entry.is_empty() {
            return Err(bad("empty entry"));
        }
        let mut path = Vec::new();
        for segment in rest.split('.') {
            if segment.is_empty() {
                return Err(bad("empty path segment"));
            }
            let (name, suffix) = match segment.find('[') {
                Some(open) => (&segment[..open], Some(&segment[open..])),
                None => (segment, None),
            };
            if name.is_empty() {
                return Err(bad("segment without a field name"));
            }
            if name.contains(']') {
                return Err(bad("unexpected ']'"));
            }
            path.push(PathSeg::Field(name.to_string()));
            if let Some(suffix) = suffix {
                let Some(inner) = suffix.strip_prefix('[').and_then(|x| x.strip_suffix(']')) else {
                    return Err(bad("unterminated or misplaced '['"));
                };
                if inner.is_empty() {
                    path.push(PathSeg::Each);
                } else if inner.bytes().all(|b| b.is_ascii_digit()) {
                    let index = inner.parse().map_err(|_| bad("index out of range"))?;
                    path.push(PathSeg::Index(index));
                } else {
                    return Err(bad("index is not a number"));
                }
            }
        }
        Ok(FieldRef {
            entry: entry.to_string(),
            path,
        })
    }

    /// True for the built-in Time reference.
    pub fn is_time(&self) -> bool {
        self.entry == Self::TIME && self.path.is_empty()
    }
}

impl fmt::Display for FieldRef {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.entry)?;
        for seg in &self.path {
            match seg {
                PathSeg::Field(name) => {
                    f.write_str(".")?;
                    f.write_str(name)?;
                }
                PathSeg::Index(i) => write!(f, "[{i}]")?,
                PathSeg::Each => f.write_str("[]")?,
            }
        }
        Ok(())
    }
}

impl Serialize for FieldRef {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

impl<'de> Deserialize<'de> for FieldRef {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let text = String::deserialize(deserializer)?;
        FieldRef::parse(&text).map_err(serde::de::Error::custom)
    }
}
