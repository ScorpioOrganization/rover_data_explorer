//! The coverage table of the final map.

use arrow::array::{Array, AsArray};
use arrow::datatypes::{Float64Type, Int64Type, UInt32Type, UInt64Type};
use rde_voxels::testing::delta_payload;
use rde_voxels::{BlockKey, BlockStore, FirstSeen, coverage_table};

const S: i64 = 1_000_000_000;

#[test]
fn coverage_columns_and_values() {
    // Voxels (100, 10, -50), (101, 10, -50) and (300, 10, -50) of the r3v world.
    let blocks = [(100, 8, -50, 1 << 8 | 1 << 9), (300, 8, -50, 1 << 8)];
    let mut store = BlockStore::new();
    store.apply_delta(&delta_payload(&blocks)).unwrap();
    let mut seen = FirstSeen::new(100 * S);
    let key = |x| BlockKey { x, y: 8, z: -50 };
    seen.observe(key(100), 1 << 9, 103 * S);
    seen.observe(key(100), 1 << 8 | 1 << 9, 107 * S);
    seen.observe(key(300), 1 << 8, 108 * S);

    let table = coverage_table(&store, &seen, 0.02, 0.5);
    let names: Vec<&str> = table
        .schema_ref()
        .fields()
        .iter()
        .map(|f| f.name().as_str())
        .collect();
    assert_eq!(
        names,
        [
            "row",
            "t_ns",
            "stamp_ns",
            "x",
            "y",
            "occupied_voxels",
            "z_min",
            "z_max"
        ]
    );
    assert_eq!(table.num_rows(), 2);
    let column = |name: &str| table.column_by_name(name).unwrap();
    let floats = |name: &str| column(name).as_primitive::<Float64Type>().values().to_vec();
    assert_eq!(
        column("row").as_primitive::<UInt64Type>().values().to_vec(),
        [0, 1]
    );
    assert_eq!(
        column("t_ns").as_primitive::<Int64Type>().values().to_vec(),
        [103 * S, 108 * S]
    );
    assert_eq!(column("stamp_ns").null_count(), 2);
    assert_eq!(floats("x"), [2.25, 6.25]);
    assert_eq!(floats("y"), [1.25, 1.25]);
    assert_eq!(
        column("occupied_voxels")
            .as_primitive::<UInt32Type>()
            .values()
            .to_vec(),
        [2, 1]
    );
    assert_eq!(floats("z_min"), [0.2, 0.2]);
    assert_eq!(floats("z_max"), [0.2, 0.2]);
}

#[test]
fn a_block_over_a_cell_border_counts_in_both_cells() {
    // x = 0.48 to 0.54 m, a cell border at 0.5: voxels 24 and 25 of the block at x = 24 are on
    // one side, 26 and 27 on the other. Bits ly = 1 and lz = 1 lift and shift one of them.
    let blocks = [(24, 0, 0, 1 | 1 << 1 | 1 << 2 | 1 << (3 + 4 + 16))];
    let mut store = BlockStore::new();
    store.apply_delta(&delta_payload(&blocks)).unwrap();
    let mut seen = FirstSeen::new(0);
    let key = BlockKey { x: 24, y: 0, z: 0 };
    seen.observe(key, 1 << 2, 2 * S);
    seen.observe(key, 1 | 1 << 1 | 1 << 2 | 1 << 23, 9 * S);
    let table = coverage_table(&store, &seen, 0.02, 0.5);
    let column = |name: &str| table.column_by_name(name).unwrap();
    let floats = |name: &str| column(name).as_primitive::<Float64Type>().values().to_vec();
    assert_eq!(
        column("t_ns").as_primitive::<Int64Type>().values().to_vec(),
        [2 * S, 9 * S, 9 * S]
    );
    // lz = 1 is ROS y = -0.02 m, the cell below 0.
    assert_eq!(floats("x"), [0.75, 0.25, 0.75]);
    assert_eq!(floats("y"), [0.25, 0.25, -0.25]);
    assert_eq!(floats("z_max"), [0.0, 0.0, 0.02]);
    assert_eq!(
        column("occupied_voxels")
            .as_primitive::<UInt32Type>()
            .values()
            .to_vec(),
        [2, 1, 1]
    );
}
