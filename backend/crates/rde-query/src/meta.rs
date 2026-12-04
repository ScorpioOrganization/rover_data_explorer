//! Schema metadata keys of every query result; every value is a string.

/// The result kind: "timeseries", "table", "events", ...
pub const KIND: &str = "rde.kind";
/// "true" when some series was downsampled, else "false".
pub const DOWNSAMPLED: &str = "rde.downsampled";
/// The base topic of an aligned result; "" for TimeSeries (no base).
pub const BASE_ENTRY: &str = "rde.base_entry";
/// Source rows in the window, before conditions (TimeSeries: summed over the Y series).
pub const ROWS_IN_WINDOW: &str = "rde.rows_in_window";
/// Source rows in the window left by the conditions (TimeSeries: summed over the Y series).
pub const ROWS_AFTER_CONDITIONS: &str = "rde.rows_after_conditions";
/// JSON array of the series names with no matched value, "[]" if none.
pub const UNMATCHED_SERIES: &str = "rde.unmatched_series";
/// Bucket width in ns when downsampled, else "0".
pub const BUCKET_NS: &str = "rde.bucket_ns";
/// Table: "true" when the rows were capped.
pub const TRUNCATED: &str = "rde.truncated";
/// Table: rows before the cap.
pub const TOTAL_ROWS: &str = "rde.total_rows";
/// TimeSeries with `use_stamp`: JSON object series name -> rows of the window (by receive time)
/// left out because their `stamp_ns` is null (ruling R-M2-3); "{}" if none.
pub const NULL_STAMP_ROWS: &str = "rde.null_stamp_rows";
