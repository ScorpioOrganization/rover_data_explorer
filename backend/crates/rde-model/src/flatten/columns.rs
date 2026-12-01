//! Columns of a table: the kind of a column, its Arrow builder, conversion of values and the
//! statistics kept while rows are appended.

use arrow::array::{
    ArrayRef, BooleanBuilder, Float64Builder, Int64Builder, ListBuilder, StringBuilder,
    UInt64Builder,
};
use rde_formats::Value;
use rde_schema::{FieldSemantics, PrimType};

use crate::schema::ColumnType;

/// How the values of a column are stored.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ColKind {
    Bool,
    Int,
    UInt,
    Float,
    Text,
    FloatList,
    IntList,
    TextList,
}

impl ColKind {
    /// Kind of a scalar field of a message type; arrays use [`ColKind::of_list`].
    pub(crate) fn of_prim(prim: PrimType) -> Self {
        match prim {
            PrimType::Bool => ColKind::Bool,
            PrimType::Byte | PrimType::Char | PrimType::U8 | PrimType::U16 | PrimType::U32 => {
                ColKind::UInt
            }
            PrimType::U64 => ColKind::UInt,
            PrimType::I8 | PrimType::I16 | PrimType::I32 | PrimType::I64 => ColKind::Int,
            PrimType::F32 | PrimType::F64 => ColKind::Float,
            PrimType::String | PrimType::WString => ColKind::Text,
        }
    }

    /// Kind of an array field of a message type: integers, bytes, chars and bools are `IntList`.
    pub(crate) fn of_list(prim: PrimType) -> Self {
        match Self::of_prim(prim) {
            ColKind::Float => ColKind::FloatList,
            ColKind::Text => ColKind::TextList,
            _ => ColKind::IntList,
        }
    }

    /// The type the UI sees; enum columns are told apart by their labels.
    pub(crate) fn column_type(self, is_enum: bool) -> ColumnType {
        match self {
            ColKind::Int if is_enum => ColumnType::Enum,
            ColKind::Bool => ColumnType::Bool,
            ColKind::Int => ColumnType::Int,
            ColKind::UInt => ColumnType::UInt,
            ColKind::Float => ColumnType::Float,
            ColKind::Text => ColumnType::Text,
            ColKind::FloatList => ColumnType::FloatList,
            ColKind::IntList => ColumnType::IntList,
            ColKind::TextList => ColumnType::TextList,
        }
    }
}

/// One data column of a table, as planned.
#[derive(Debug, Clone)]
pub(crate) struct ColSpec {
    /// Column name: the dotted path relative to the table (`pose.position.x`).
    pub name: String,
    /// Path from the entry, `[]` after a message array (`data[].restart_counter`).
    pub full_path: String,
    pub kind: ColKind,
    /// Values of other scalar types are stored as their text (inferred Text columns).
    pub lossy_text: bool,
    pub enum_labels: Option<Vec<(i64, String)>>,
    pub sem: FieldSemantics,
    /// Stored, but not listed in `TopicInfo` (`data_offset`).
    pub hidden: bool,
}

enum Builder {
    Bool(BooleanBuilder),
    Int(Int64Builder),
    UInt(UInt64Builder),
    Float(Float64Builder),
    Text(StringBuilder),
    FloatList(ListBuilder<Float64Builder>),
    IntList(ListBuilder<Int64Builder>),
    TextList(ListBuilder<StringBuilder>),
}

impl Builder {
    fn new(kind: ColKind) -> Self {
        match kind {
            ColKind::Bool => Builder::Bool(BooleanBuilder::new()),
            ColKind::Int => Builder::Int(Int64Builder::new()),
            ColKind::UInt => Builder::UInt(UInt64Builder::new()),
            ColKind::Float => Builder::Float(Float64Builder::new()),
            ColKind::Text => Builder::Text(StringBuilder::new()),
            ColKind::FloatList => Builder::FloatList(ListBuilder::new(Float64Builder::new())),
            ColKind::IntList => Builder::IntList(ListBuilder::new(Int64Builder::new())),
            ColKind::TextList => Builder::TextList(ListBuilder::new(StringBuilder::new())),
        }
    }
}

/// A scalar of a record as the integer a column stores.
fn as_i64(v: &Value) -> Option<i64> {
    match v {
        Value::Int(i) => Some(*i),
        Value::UInt(u) => i64::try_from(*u).ok(),
        Value::Char(c) => Some(i64::from(*c)),
        Value::Bool(b) => Some(i64::from(*b)),
        _ => None,
    }
}

fn as_u64(v: &Value) -> Option<u64> {
    match v {
        Value::Int(i) => u64::try_from(*i).ok(),
        Value::UInt(u) => Some(*u),
        Value::Char(c) => Some(u64::from(*c)),
        Value::Bool(b) => Some(u64::from(*b)),
        _ => None,
    }
}

fn as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Float(f) => Some(*f),
        Value::Int(i) => Some(*i as f64),
        Value::UInt(u) => Some(*u as f64),
        Value::Char(c) => Some(f64::from(*c)),
        Value::Bool(b) => Some(f64::from(u8::from(*b))),
        _ => None,
    }
}

/// The text of a scalar, for columns that hold text because some record had text there.
fn scalar_text(v: &Value) -> Option<String> {
    match v {
        Value::Text(s) => Some(s.clone()),
        Value::Int(i) => Some(i.to_string()),
        Value::UInt(u) => Some(u.to_string()),
        Value::Float(f) => Some(f.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Char(c) => Some(format!("0x{c:x}")),
        _ => None,
    }
}

/// A float that is an integer within the range of `i64`.
fn integral(f: f64) -> Option<i64> {
    // 2^63 is exactly representable; every f64 below it converts without loss of range.
    (f.fract() == 0.0 && (-9_223_372_036_854_775_808.0..9_223_372_036_854_775_808.0).contains(&f))
        .then_some(f as i64)
}

/// The elements of a numeric list value; `None` when the value is not a list of numbers.
fn numbers(v: &Value) -> Option<Vec<f64>> {
    match v {
        Value::NumList(n) => Some(n.clone()),
        Value::Bytes(b) => Some(b.iter().map(|x| f64::from(*x)).collect()),
        Value::BoolList(b) => Some(b.iter().map(|x| f64::from(u8::from(*x))).collect()),
        Value::List(items) => items.iter().map(as_f64).collect(),
        _ => None,
    }
}

fn integers(v: &Value) -> Option<Vec<i64>> {
    match v {
        Value::NumList(n) => n.iter().map(|x| integral(*x)).collect(),
        Value::Bytes(b) => Some(b.iter().map(|x| i64::from(*x)).collect()),
        Value::BoolList(b) => Some(b.iter().map(|x| i64::from(*x)).collect()),
        Value::List(items) => items.iter().map(as_i64).collect(),
        _ => None,
    }
}

/// The elements of a list of strings; any other empty list is an empty list of strings.
fn strings(v: &Value, lossy: bool) -> Option<Vec<String>> {
    match v {
        Value::List(items) => items
            .iter()
            .map(|i| match i {
                Value::Text(s) => Some(s.clone()),
                other if lossy => scalar_text(other),
                _ => None,
            })
            .collect(),
        Value::NumList(n) if n.is_empty() => Some(Vec::new()),
        Value::Bytes(b) if b.is_empty() => Some(Vec::new()),
        Value::BoolList(b) if b.is_empty() => Some(Vec::new()),
        Value::NumList(n) if lossy => Some(n.iter().map(f64::to_string).collect()),
        Value::Bytes(b) if lossy => Some(b.iter().map(u8::to_string).collect()),
        Value::BoolList(b) if lossy => Some(b.iter().map(bool::to_string).collect()),
        _ => None,
    }
}

/// A column while rows are appended: the builder and the statistics of its values.
pub(crate) struct ColState {
    kind: ColKind,
    lossy_text: bool,
    builder: Builder,
    min: Option<f64>,
    max: Option<f64>,
    pub(crate) nulls: u64,
    /// Row generation of the last value appended; a column that did not get one gets a null.
    filled: u64,
    bytes: usize,
}

impl ColState {
    pub(crate) fn new(spec: &ColSpec) -> Self {
        ColState {
            kind: spec.kind,
            lossy_text: spec.lossy_text,
            builder: Builder::new(spec.kind),
            min: None,
            max: None,
            nulls: 0,
            filled: 0,
            bytes: 0,
        }
    }

    pub(crate) fn min(&self) -> Option<f64> {
        self.min
    }

    pub(crate) fn max(&self) -> Option<f64> {
        self.max
    }

    /// Bytes appended since the last [`ColState::finish`], an estimate.
    pub(crate) fn bytes(&self) -> usize {
        self.bytes
    }

    pub(crate) fn is_filled(&self, generation: u64) -> bool {
        self.filled == generation
    }

    fn seen(&mut self, x: f64) {
        // Statistics ignore NaN and both infinities.
        if !x.is_finite() {
            return;
        }
        self.min = Some(self.min.map_or(x, |m| m.min(x)));
        self.max = Some(self.max.map_or(x, |m| m.max(x)));
    }

    pub(crate) fn push_null(&mut self, generation: u64) {
        self.filled = generation;
        self.nulls += 1;
        self.bytes += 1;
        match &mut self.builder {
            Builder::Bool(b) => b.append_null(),
            Builder::Int(b) => b.append_null(),
            Builder::UInt(b) => b.append_null(),
            Builder::Float(b) => b.append_null(),
            Builder::Text(b) => b.append_null(),
            Builder::FloatList(b) => b.append_null(),
            Builder::IntList(b) => b.append_null(),
            Builder::TextList(b) => b.append_null(),
        }
    }

    /// Appends the value; a value that does not fit the column becomes a null and gives `false`.
    pub(crate) fn push(&mut self, v: &Value, generation: u64) -> bool {
        if self.try_push(v) {
            self.filled = generation;
            true
        } else {
            self.push_null(generation);
            false
        }
    }

    fn try_push(&mut self, v: &Value) -> bool {
        let lossy = self.lossy_text;
        match self.kind {
            ColKind::Bool => {
                let Value::Bool(x) = v else { return false };
                if let Builder::Bool(b) = &mut self.builder {
                    b.append_value(*x);
                }
                self.bytes += 1;
            }
            ColKind::Int => {
                let Some(x) = as_i64(v) else { return false };
                self.seen(x as f64);
                if let Builder::Int(b) = &mut self.builder {
                    b.append_value(x);
                }
                self.bytes += 8;
            }
            ColKind::UInt => {
                let Some(x) = as_u64(v) else { return false };
                self.seen(x as f64);
                if let Builder::UInt(b) = &mut self.builder {
                    b.append_value(x);
                }
                self.bytes += 8;
            }
            ColKind::Float => {
                let Some(x) = as_f64(v) else { return false };
                self.seen(x);
                if let Builder::Float(b) = &mut self.builder {
                    b.append_value(x);
                }
                self.bytes += 8;
            }
            ColKind::Text => {
                let s = match v {
                    Value::Text(s) => std::borrow::Cow::Borrowed(s.as_str()),
                    other if lossy => match scalar_text(other) {
                        Some(s) => std::borrow::Cow::Owned(s),
                        None => return false,
                    },
                    _ => return false,
                };
                self.bytes += s.len() + 4;
                if let Builder::Text(b) = &mut self.builder {
                    b.append_value(s);
                }
            }
            ColKind::FloatList => {
                let Some(items) = numbers(v) else {
                    return false;
                };
                self.bytes += items.len() * 8 + 4;
                if let Builder::FloatList(b) = &mut self.builder {
                    b.values().append_slice(&items);
                    b.append(true);
                }
            }
            ColKind::IntList => {
                let Some(items) = integers(v) else {
                    return false;
                };
                self.bytes += items.len() * 8 + 4;
                if let Builder::IntList(b) = &mut self.builder {
                    b.values().append_slice(&items);
                    b.append(true);
                }
            }
            ColKind::TextList => {
                let Some(items) = strings(v, lossy) else {
                    return false;
                };
                self.bytes += items.iter().map(|s| s.len() + 4).sum::<usize>() + 4;
                if let Builder::TextList(b) = &mut self.builder {
                    for s in &items {
                        b.values().append_value(s);
                    }
                    b.append(true);
                }
            }
        }
        true
    }

    /// The rows appended since the last call, and the builder starts over.
    pub(crate) fn finish(&mut self) -> ArrayRef {
        self.bytes = 0;
        match &mut self.builder {
            Builder::Bool(b) => std::sync::Arc::new(b.finish()),
            Builder::Int(b) => std::sync::Arc::new(b.finish()),
            Builder::UInt(b) => std::sync::Arc::new(b.finish()),
            Builder::Float(b) => std::sync::Arc::new(b.finish()),
            Builder::Text(b) => std::sync::Arc::new(b.finish()),
            Builder::FloatList(b) => std::sync::Arc::new(b.finish()),
            Builder::IntList(b) => std::sync::Arc::new(b.finish()),
            Builder::TextList(b) => std::sync::Arc::new(b.finish()),
        }
    }
}
