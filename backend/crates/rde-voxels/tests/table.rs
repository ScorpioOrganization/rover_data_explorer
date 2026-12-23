//! Reading the voxel table of the ingest (M1.12 layout).

use rde_voxels::testing::HistoryBuilder;
use rde_voxels::{VoxelError, VoxelUpdate, read_updates};

fn history() -> HistoryBuilder {
    let mut h = HistoryBuilder::new();
    h.session(7)
        .full(10, 100, &[(0, 0, 0, 3), (64, 4, 2, 1)])
        .zstd(true)
        .delta(20, 101, &[(4, 8, 2, 1)])
        .zstd(false)
        .resolution(0.04)
        .delta(30, 102, &[(-4, 0, 0, 5)]);
    h
}

#[test]
fn read_updates_follows_data_offset_and_len() {
    let tmp = tempfile::tempdir().unwrap();
    let h = history();
    let (table, updates) = h.write_cache(tmp.path(), "v").unwrap();
    let read: Vec<VoxelUpdate> = read_updates(&table, &updates)
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert_eq!(read, h.build());

    // The payload comes from updates.bin: changing a byte there changes what is read.
    let mut bytes = std::fs::read(&updates).unwrap();
    let at = h.build()[0].data.len();
    bytes[at] ^= 0xFF;
    std::fs::write(&updates, bytes).unwrap();
    let second = read_updates(&table, &updates)
        .unwrap()
        .nth(1)
        .unwrap()
        .unwrap();
    assert_eq!(second.data[0], h.build()[1].data[0] ^ 0xFF);
}

#[test]
fn read_updates_reports_a_truncated_updates_file() {
    let tmp = tempfile::tempdir().unwrap();
    let h = history();
    let (table, updates) = h.write_cache(tmp.path(), "v").unwrap();
    let len = std::fs::metadata(&updates).unwrap().len();
    std::fs::File::options()
        .write(true)
        .open(&updates)
        .unwrap()
        .set_len(len - 1)
        .unwrap();
    let read: Vec<_> = read_updates(&table, &updates).unwrap().collect();
    assert_eq!(read.len(), 3);
    assert_eq!(read[0].as_ref().unwrap(), &h.build()[0]);
    assert_eq!(read[1].as_ref().unwrap(), &h.build()[1]);
    assert!(
        matches!(read[2], Err(VoxelError::Table(_))),
        "{:?}",
        read[2]
    );
}
