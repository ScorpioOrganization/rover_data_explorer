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
/// View queries: JSON array of the ids of the conditions in effect that could not be evaluated
/// and were left out, in request order, "[]" if none (M3.24).
pub const FAILED_CONDITIONS: &str = "rde.failed_conditions";
/// Bucket width in ns when downsampled; for time bins of a time series the bin width used (wider
/// than asked when the bins were over the point cap); else "0".
pub const BUCKET_NS: &str = "rde.bucket_ns";
/// Table: "true" when the rows were capped.
pub const TRUNCATED: &str = "rde.truncated";
/// Table, Map2d and Scatter points: rows before the cap.
pub const TOTAL_ROWS: &str = "rde.total_rows";
/// TimeSeries (by series name) and the 2D kinds (by field) with `use_stamp`: JSON object name ->
/// rows of the window (by receive time)
/// left out because their `stamp_ns` is null (ruling R-M2-3); "{}" if none.
pub const NULL_STAMP_ROWS: &str = "rde.null_stamp_rows";
/// TimeSeries: how many values of the split field are not drawn, as only the 15 with the most
/// samples are; "0" when all are, or without a split (M3.22).
pub const SPLIT_VALUES_LEFT_OUT: &str = "rde.split_values_left_out";
/// Binned results: the width of the bins of the x axis as decimal text, in ns on a time axis; ""
/// for categories (M3.4).
pub const BIN_X: &str = "rde.bin_x";
/// Binned results: the same for the y axis; "" without one (Bar, Histogram) too (M3.4).
pub const BIN_Y: &str = "rde.bin_y";
/// Binned results: "true" when the bins were made wider to stay below `max_bins` (M3.4).
pub const BINS_RAISED: &str = "rde.bins_raised";
/// Summary: the fields the session does not have, comma separated; "" if none (M3.5).
pub const MISSING_FIELDS: &str = "rde.missing_fields";
