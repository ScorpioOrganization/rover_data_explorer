//! The block store and the payload codec.

use rde_voxels::testing::{blocks_of, delta_payload, full_payload};
use rde_voxels::{
    BlockKey, BlockStore, CropBox, CropMode, UpdateKind, VoxelError, VoxelUpdate, decode_payload,
};

fn key(x: i32, y: i32, z: i32) -> BlockKey {
    BlockKey { x, y, z }
}

fn update(compression: u8, data: Vec<u8>) -> VoxelUpdate {
    VoxelUpdate {
        t_ns: 0,
        session: 1,
        sequence: 0,
        kind: UpdateKind::Delta,
        compression,
        resolution: 0.02,
        data,
    }
}

#[test]
fn decode_delta_blocks() {
    let mut store = BlockStore::new();
    let changed = store
        .apply_delta(&delta_payload(&[(4, 8, 2, 1), (-4, 0, 0, u32::MAX)]))
        .unwrap();
    assert_eq!(changed, [key(4, 8, 2), key(-4, 0, 0)]);
    assert_eq!(store.get(key(4, 8, 2)), 1);
    assert_eq!(store.get(key(-4, 0, 0)), 0xFFFF_FFFF);
    assert_eq!(store.len_blocks(), 2);
    assert_eq!(store.voxel_count(), 33);
}

#[test]
fn delta_replaces_the_mask_and_zero_clears() {
    let mut store = BlockStore::new();
    store
        .apply_delta(&delta_payload(&[(0, 0, 0, 0b11)]))
        .unwrap();
    let changed = store.apply_delta(&delta_payload(&[(0, 0, 0, 0)])).unwrap();
    assert_eq!(changed, [key(0, 0, 0)]);
    assert_eq!(store.len_blocks(), 0);
    // Nothing changes: no changed key.
    assert!(
        store
            .apply_delta(&delta_payload(&[(0, 0, 0, 0)]))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn unaligned_block_is_rejected_and_nothing_applied() {
    let mut store = BlockStore::new();
    let err = store
        .apply_delta(&delta_payload(&[(0, 0, 0, 1), (3, 0, 0, 1), (4, 0, 0, 1)]))
        .unwrap_err();
    assert!(matches!(err, VoxelError::Unaligned { x: 3, .. }), "{err:?}");
    assert_eq!(store.len_blocks(), 0);
    for bad in [(0, -2, 0, 1), (0, 0, 1, 1)] {
        assert!(
            store.apply_delta(&delta_payload(&[bad])).is_err(),
            "{bad:?}"
        );
    }
}

#[test]
fn full_group_decodes_to_blocks() {
    let mut payload = vec![0u8; 32_784];
    payload[16..24].copy_from_slice(&1u64.to_le_bytes());
    payload[24..32].copy_from_slice(&0x8000_0000_0000_0000u64.to_le_bytes());
    let mut store = BlockStore::new();
    store.replace_full(&payload).unwrap();
    assert_eq!(store.get(key(0, 0, 0)), 1);
    assert_eq!(store.get(key(4, 0, 2)), 0x8000_0000);
    assert_eq!(store.len_blocks(), 2);
    assert_eq!(store.voxel_count(), 2);
}

#[test]
fn to_full_bytes_round_trips() {
    // Several groups, negative coordinates and both halves of a page.
    let payload = full_payload(&[
        (-68, 0, -2, 7),
        (-4, 60, 0, 1),
        (0, 0, 0, 1),
        (0, 0, 2, 2),
        (60, 60, 62, u32::MAX),
        (64, -64, 4, 9),
    ]);
    let mut store = BlockStore::new();
    store.replace_full(&payload).unwrap();
    assert_eq!(store.len_blocks(), 6);
    assert_eq!(store.to_full_bytes(0.02, None), payload);
}

#[test]
fn empty_full_clears_the_map() {
    let mut store = BlockStore::new();
    store.apply_delta(&delta_payload(&[(0, 0, 0, 1)])).unwrap();
    store.replace_full(&[]).unwrap();
    assert_eq!(store.len_blocks(), 0);
    assert!(store.to_full_bytes(0.02, None).is_empty());
}

#[test]
fn crop_inside_and_outside_partition_the_map() {
    let mut store = BlockStore::new();
    store
        .apply_delta(&delta_payload(&[
            (0, 0, 0, u32::MAX),
            (-4, 4, 2, 0xF0F0_1234),
            (100, -8, 0, 77),
        ]))
        .unwrap();
    // Cuts through blocks: at resolution 0.5 voxel centers are at 0.25, 0.75, ...
    let crop = CropBox {
        min: [-1.0, 0.0, 0.0],
        max: [1.0, 3.0, 0.6],
    };
    let voxels = |bytes: Vec<u8>| {
        let mut part = BlockStore::new();
        part.replace_full(&bytes).unwrap();
        blocks_of(part.blocks())
    };
    let inside = voxels(store.to_full_bytes(0.5, Some((crop.clone(), CropMode::Inside))));
    let outside = voxels(store.to_full_bytes(0.5, Some((crop, CropMode::Outside))));
    let mut in_count = 0;
    for (x, y, z, mask) in blocks_of(store.blocks()) {
        for bit in 0..32 {
            let (lx, ly, lz) = (bit & 3, (bit >> 2) & 3, bit >> 4);
            let has = |part: &[(i32, i32, i32, u32)]| {
                part.iter()
                    .any(|b| (b.0, b.1, b.2) == (x, y, z) && b.3 >> bit & 1 == 1)
            };
            if mask >> bit & 1 == 0 {
                assert!(!has(&inside) && !has(&outside));
                continue;
            }
            let c = [x + lx, y + ly, z + lz].map(|v| (f64::from(v) + 0.5) * 0.5);
            let is_in = (-1.0..=1.0).contains(&c[0])
                && (0.0..=3.0).contains(&c[1])
                && (0.0..=0.6).contains(&c[2]);
            assert_eq!(has(&inside), is_in, "{c:?}");
            assert_eq!(has(&outside), !is_in, "{c:?}");
            in_count += u32::from(is_in);
        }
    }
    assert!(in_count > 0);
}

#[test]
fn payload_limits() {
    assert_eq!(
        decode_payload(&update(2, Vec::new())),
        Err(VoxelError::UnknownCompression(2))
    );
    // A zstd frame header announcing 2^31 bytes of content (single segment, 4 byte size).
    let mut frame = vec![0x28, 0xB5, 0x2F, 0xFD, 0xA0];
    frame.extend_from_slice(&(1u32 << 31).to_le_bytes());
    assert_eq!(
        decode_payload(&update(1, frame)),
        Err(VoxelError::TooBig(1 << 31))
    );
    let err = BlockStore::new().apply_delta(&[0; 17]).unwrap_err();
    assert_eq!(err, VoxelError::BadLength { len: 17, unit: 16 });
}
