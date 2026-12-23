//! What ground the final map covers: one row per cell of the ground plane with occupied voxels,
//! in ROS map coordinates (r3v `(x, y, z)` is ROS `(x, -z, y)`).

use std::collections::HashMap;
use std::sync::Arc;

use arrow::array::{ArrayRef, Float64Array, Int64Array, UInt32Array, UInt64Array};
use arrow::record_batch::RecordBatch;

use crate::first_seen::FirstSeen;
use crate::lod::voxels_of;
use crate::store::BlockStore;
use crate::wire::BlockKey;

/// `(t_ns, cell, its voxels)`.
type CellRow = (i64, (i64, i64), Cell);

struct Cell {
    voxels: u32,
    z_min: f64,
    z_max: f64,
}

/// The cell of the ROS ground plane of an r3v voxel, by the corner of the voxel with its
/// smallest indices.
fn cell_of(voxel: [i32; 3], resolution: f64, cell_m: f64) -> (i64, i64) {
    let [x, _, z] = voxel.map(|v| f64::from(v) * resolution);
    // A corner on a cell border must not fall below it by rounding.
    let at = |m: f64| (m / cell_m + 1e-9).floor() as i64;
    (at(x), at(-z))
}

/// Calls `f` with the voxels of `mask` of each cell the block at `key` has voxels in.
fn by_cell(
    key: BlockKey,
    mask: u32,
    resolution: f64,
    cell_m: f64,
    mut f: impl FnMut((i64, i64), u32),
) {
    let low = cell_of([key.x, key.y, key.z], resolution, cell_m);
    let high = cell_of([key.x + 3, key.y, key.z + 1], resolution, cell_m);
    if low == high {
        f(low, mask);
        return;
    }
    for (voxel, bit) in voxels_of(key, mask) {
        f(cell_of(voxel, resolution, cell_m), 1 << bit);
    }
}

/// The coverage table of `final_blocks`, voxels of edge `resolution` (a voxel `first_seen` does
/// not know was there from the start of the segment): `row`, `t_ns` (when a
/// voxel of the cell was first seen), `stamp_ns` (null), `x`, `y` (cell center),
/// `occupied_voxels`, `z_min`, `z_max`. Rows are ordered by `t_ns`, then `x` and `y`.
pub fn coverage_table(
    final_blocks: &BlockStore,
    first_seen: &FirstSeen,
    resolution: f64,
    cell_m: f64,
) -> RecordBatch {
    // Whole blocks where they lie in one cell, which most do: a large map has hundreds of
    // millions of voxels.
    let mut cells: HashMap<(i64, i64), Cell> = HashMap::new();
    for (key, mask) in final_blocks.blocks() {
        by_cell(key, mask, resolution, cell_m, |at, part| {
            // Bits of `ly` 0 to 3, the r3v y and so the ROS z.
            for ly in 0..4 {
                let count = (part & (0x000f_000f << (4 * ly))).count_ones();
                if count == 0 {
                    continue;
                }
                let z = f64::from(key.y + ly) * resolution;
                let cell = cells.entry(at).or_insert(Cell {
                    voxels: 0,
                    z_min: z,
                    z_max: z,
                });
                cell.voxels += count;
                cell.z_min = cell.z_min.min(z);
                cell.z_max = cell.z_max.max(z);
            }
        });
    }
    let mut first: HashMap<(i64, i64), u16> = HashMap::with_capacity(cells.len());
    for (key, mask, second) in first_seen.blocks() {
        by_cell(key, mask, resolution, cell_m, |at, part| {
            if cells.contains_key(&at) {
                let earliest = voxels_of(key, part).map(|(_, bit)| second(bit)).min();
                if let Some(earliest) = earliest {
                    let slot = first.entry(at).or_insert(earliest);
                    *slot = (*slot).min(earliest);
                }
            }
        });
    }
    // A voxel of the final map that never changed was there from the start.
    for (key, mask) in final_blocks.blocks() {
        by_cell(
            key,
            mask & !first_seen.mask(key),
            resolution,
            cell_m,
            |at, part| {
                if part != 0 {
                    first.insert(at, 0);
                }
            },
        );
    }
    let mut rows: Vec<CellRow> = cells
        .into_iter()
        .map(|(at, cell)| {
            let t_ns = first_seen.time_ns(first.get(&at).copied().unwrap_or(0));
            (t_ns, at, cell)
        })
        .collect();
    rows.sort_by_key(|&(t_ns, at, _)| (t_ns, at));

    let center = |i: i64| (i as f64 + 0.5) * cell_m;
    let floats = |f: &dyn Fn(&CellRow) -> f64| -> ArrayRef {
        Arc::new(Float64Array::from_iter_values(rows.iter().map(f)))
    };
    RecordBatch::try_from_iter_with_nullable([
        (
            "row",
            Arc::new(UInt64Array::from_iter_values(0..rows.len() as u64)) as ArrayRef,
            false,
        ),
        (
            "t_ns",
            Arc::new(Int64Array::from_iter_values(rows.iter().map(|r| r.0))) as ArrayRef,
            false,
        ),
        (
            "stamp_ns",
            Arc::new(Int64Array::new_null(rows.len())) as ArrayRef,
            true,
        ),
        ("x", floats(&|r| center(r.1.0)), false),
        ("y", floats(&|r| center(r.1.1)), false),
        (
            "occupied_voxels",
            Arc::new(UInt32Array::from_iter_values(
                rows.iter().map(|r| r.2.voxels),
            )) as ArrayRef,
            false,
        ),
        ("z_min", floats(&|r| r.2.z_min), false),
        ("z_max", floats(&|r| r.2.z_max), false),
    ])
    .expect("columns of one length")
}
