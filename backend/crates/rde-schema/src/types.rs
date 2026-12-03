//! Plain data types of messages and resolution.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Built in field types of the `.msg` language. `time` and `duration` are messages in ROS 2
/// (`builtin_interfaces`), so they are not here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum PrimType {
    Bool,
    Byte,
    Char,
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    I64,
    U64,
    F32,
    F64,
    String,
    WString,
}

/// The type of a field: a primitive or a message (`"pkg/Name"`).
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum FieldKind {
    Prim(PrimType),
    Msg(String),
}

/// Array shape of a field.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(tag = "type", content = "value", rename_all = "snake_case")]
pub enum ArrayKind {
    /// Not an array.
    None,
    /// `T[N]`
    Fixed(usize),
    /// `T[<=N]`
    Bounded(usize),
    /// `T[]`
    Unbounded,
}

/// One field of a message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsgField {
    pub name: String,
    pub kind: FieldKind,
    pub array: ArrayKind,
}

/// A constant (`uint8 IDLE = 0`); `value` is the text as written, trimmed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsgConstant {
    pub name: String,
    pub prim: PrimType,
    pub value: String,
}

/// A parsed `.msg` file; fields and constants keep the file order.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsgType {
    /// `"pkg/Name"`
    pub full_name: String,
    pub fields: Vec<MsgField>,
    pub constants: Vec<MsgConstant>,
}

/// How a type was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum ResolvedBy {
    Manifest,
    HeaderName,
    FieldSet,
    Unresolved,
}

/// Result of type resolution. A manifest type the registry does not know is still reported as
/// `Some(name)` with `Manifest`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct Resolution {
    pub full_type: Option<String>,
    pub how: ResolvedBy,
}

/// What a field means to the UI (position, state, ...).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum Role {
    PositionX,
    PositionY,
    PositionZ,
    Orientation,
    Path,
    VoxelStream,
    JointState,
    State,
    Counter,
}

/// Semantics of one field: every attribute is optional.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct FieldSemantics {
    pub unit: Option<String>,
    pub label: Option<String>,
    pub role: Option<Role>,
}

/// How a derived field is computed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum DerivedKind {
    YawFromQuaternion,
    PitchFromQuaternion,
    RollFromQuaternion,
    SpeedFromPosition,
}

/// A column computed from other fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DerivedField {
    pub name: String,
    pub from: Vec<String>,
    pub kind: DerivedKind,
    pub unit: Option<String>,
}

/// The member rosidl adds to the C struct of a message without fields; the recorder writes it
/// (`structure_needs_at_least_one_member: 0`), so it is the one leaf of such a message, at the
/// top level and nested. The Flattener stores no column for it.
pub const EMPTY_MESSAGE_PLACEHOLDER: &str = "structure_needs_at_least_one_member";
