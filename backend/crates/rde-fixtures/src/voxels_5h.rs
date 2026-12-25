//! A synthetic voxel history of hours (`rde-fixtures voxels-5h`), for the memory and latency
//! checks of the 3D view (docs/measurements.md). It is written to `.rde_cache/bench-data/` and
//! never committed.
//!
//! A robot drives a lawnmower pattern over 60 m x 60 m and scans a band of [`LANE`] voxels around
//! its lane: gently rolling ground with rocks and boxes, all at 0.02 m. The recording is a FULL
//! with the first [`BLOCKS_PER_S`] blocks and one DELTA a second with the next ones; one pass over
//! the area takes a few minutes, later passes see some voxels differently. The robot pose is
//! recorded once a second.

use std::fs::File;
use std::io::{self, BufWriter, Write};
use std::path::{Path, PathBuf};

use std::collections::HashMap;

use crate::emit::{header, record};
use crate::entries::{
    Clock, Rnd, header_val, local_start, msg, point, short_type, shuffled, stamp_before,
    voxel_update_at, yaw_quaternion,
};
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};
use crate::voxel_payload::{DELTA, FULL, ZSTD, delta_payload, morton};
use crate::zst::{Compressor, zstd_standalone_frame};

const VERSION: FormatVersion = FormatVersion::V4;
/// Voxel edge in meters.
const RESOLUTION: f64 = 0.02;
/// Edge of the square area in voxels (60 m).
const AREA: i32 = 3000;
/// Width of a lane of the lawnmower pattern in voxels (6 m).
const LANE: i32 = 300;
/// Blocks of one DELTA, and of the FULL at the start.
const BLOCKS_PER_S: usize = 2000;
/// Rocks and boxes in the area.
const OBSTACLES: usize = 250;
/// The session id of the voxelizer.
const SESSION: u64 = 4_242_424_242_424_242;
/// zstd level of the entry files and of the payloads.
const LEVEL: i32 = 3;

/// Origin and mask of one 4x4x2 block, in voxels of the r3v Y-up world.
type Block = (i32, i32, i32, u32);

/// A box on the ground: `x0..x1` and `z0..z1` in voxels, `height` voxels above the ground.
struct Obstacle {
    x: [i32; 2],
    z: [i32; 2],
    height: i32,
}

/// The height of the ground at a column, in voxels.
fn ground(x: i32, z: i32) -> i32 {
    let (x, z) = (f64::from(x), f64::from(z));
    (3.0 * (x / 170.0).sin() * (z / 230.0).cos() + 2.0 * ((x + z) / 97.0).sin()).round() as i32
}

/// What the robot can see, one lane at a time.
struct World {
    seed: u64,
    obstacles: Vec<Obstacle>,
    /// The blocks of every lane already built, in the order the robot scans them.
    lanes: Vec<Option<Vec<Block>>>,
}

impl World {
    fn new(seed: u64) -> Self {
        let mut rnd = Rnd::seeded(seed);
        let obstacles = (0..OBSTACLES)
            .map(|_| {
                let (w, d) = (rnd.range(10, 75) as i32, rnd.range(10, 75) as i32);
                let x = rnd.range(0, i64::from(AREA - w)) as i32;
                let z = rnd.range(0, i64::from(AREA - d)) as i32 - AREA;
                Obstacle {
                    x: [x, x + w],
                    z: [z, z + d],
                    height: rnd.range(10, 50) as i32,
                }
            })
            .collect();
        Self {
            seed,
            obstacles,
            lanes: (0..(AREA / LANE)).map(|_| None).collect(),
        }
    }

    /// The z range of a lane.
    fn lane_z(lane: usize) -> [i32; 2] {
        let z0 = -AREA + lane as i32 * LANE;
        [z0, z0 + LANE]
    }

    /// The surface voxels of a lane as blocks, sorted the way the lane is driven: even lanes
    /// towards larger x.
    fn build_lane(&self, lane: usize) -> Vec<Block> {
        let [z0, z1] = Self::lane_z(lane);
        let near: Vec<&Obstacle> = self
            .obstacles
            .iter()
            .filter(|o| o.z[0] < z1 && o.z[1] > z0)
            .collect();
        let mut blocks: HashMap<(i32, i32, i32), u32> = HashMap::new();
        for z in z0..z1 {
            for x in 0..AREA {
                let floor = ground(x, z);
                let (mut top, mut side) = (floor, floor);
                for o in &near {
                    if x >= o.x[0] && x < o.x[1] && z >= o.z[0] && z < o.z[1] {
                        top = top.max(floor + o.height);
                        // the walls are seen down to the ground, the inside of a box is not
                        let is_wall =
                            x == o.x[0] || x == o.x[1] - 1 || z == o.z[0] || z == o.z[1] - 1;
                        if !is_wall {
                            side = top;
                        }
                    }
                }
                let low = if top == floor { floor } else { side.min(top) };
                for y in low..=top {
                    let key = (
                        x.div_euclid(4) * 4,
                        y.div_euclid(4) * 4,
                        z.div_euclid(2) * 2,
                    );
                    let bit = x.rem_euclid(4) + 4 * y.rem_euclid(4) + 16 * z.rem_euclid(2);
                    *blocks.entry(key).or_default() |= 1 << bit;
                }
            }
        }
        let mut out: Vec<Block> = blocks
            .into_iter()
            .map(|((x, y, z), mask)| (x, y, z, mask))
            .collect();
        let forward = lane.is_multiple_of(2);
        out.sort_unstable_by_key(|&(x, y, z, _)| (if forward { x } else { -x }, z, y));
        out
    }

    fn lane(&mut self, lane: usize) -> &[Block] {
        if self.lanes[lane].is_none() {
            self.lanes[lane] = Some(self.build_lane(lane));
        }
        self.lanes[lane].as_deref().unwrap_or_default()
    }

    /// `block` as seen in `pass`: after the first one, a quarter of the blocks miss one of their
    /// voxels.
    fn seen(&self, (x, y, z, mask): Block, pass: u64) -> Block {
        if pass == 0 || mask.count_ones() < 2 {
            return (x, y, z, mask);
        }
        let mut hash = self.seed ^ pass.wrapping_mul(0x9e37_79b9_7f4a_7c15);
        for v in [x, y, z] {
            hash = (hash ^ v as u64).wrapping_mul(0xff51_afd7_ed55_8ccd);
            hash ^= hash >> 33;
        }
        if !hash.is_multiple_of(4) {
            return (x, y, z, mask);
        }
        let mut rest = mask;
        for _ in 0..(hash >> 8) % u64::from(mask.count_ones()) {
            rest &= rest - 1;
        }
        (x, y, z, mask & !(1 << rest.trailing_zeros()))
    }
}

/// Where the robot is in the scan.
struct Scan {
    world: World,
    pass: u64,
    lane: usize,
    at: usize,
}

impl Scan {
    /// The blocks of the next second.
    fn next(&mut self) -> Vec<Block> {
        let mut out = Vec::with_capacity(BLOCKS_PER_S);
        while out.len() < BLOCKS_PER_S {
            let (lane, at, pass) = (self.lane, self.at, self.pass);
            let blocks = self.world.lane(lane);
            let take = (BLOCKS_PER_S - out.len()).min(blocks.len() - at);
            let part = blocks[at..at + take].to_vec();
            let is_done = at + take == blocks.len();
            out.extend(part.into_iter().map(|b| self.world.seen(b, pass)));
            self.at += take;
            if is_done {
                self.at = 0;
                self.lane = (self.lane + 1) % self.world.lanes.len();
                self.pass += u64::from(self.lane == 0);
            }
        }
        out
    }
}

/// FULL groups (64x64x64 voxels) of `blocks`, which have distinct origins.
fn full_of_blocks(blocks: &[Block]) -> Vec<u8> {
    let mut groups: std::collections::BTreeMap<[i32; 3], Vec<u64>> = Default::default();
    for &(x, y, z, mask) in blocks {
        let words = groups
            .entry([x, y, z].map(|v| v.div_euclid(64)))
            .or_insert_with(|| vec![0; 4096]);
        let at = |v: i32| (v.rem_euclid(64) / 4) as usize;
        // a wire block is half of a page word: the lower or upper two layers in z
        let half = if z.rem_euclid(4) == 2 { 32 } else { 0 };
        words[morton(at(x), at(y), at(z))] |= u64::from(mask) << half;
    }
    let mut out = Vec::new();
    for (key, words) in groups {
        for v in key {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out.extend_from_slice(&0u32.to_le_bytes());
        for word in words {
            out.extend_from_slice(&word.to_le_bytes());
        }
    }
    out
}

/// One entry file, written record by record as one zstd frame that is flushed after each.
struct Entry {
    path: PathBuf,
    out: BufWriter<File>,
    zstd: Compressor,
    fields: u64,
    buffer: Vec<u8>,
}

impl Entry {
    fn create(
        session: &Path,
        name: &str,
        full_type: &str,
        start_ns: i64,
        fields: u64,
    ) -> io::Result<Self> {
        let path = session.join(format!("{name}.yaml.zst"));
        let mut entry = Self {
            out: BufWriter::new(File::create(&path)?),
            path,
            zstd: Compressor::new(LEVEL),
            fields,
            buffer: Vec::new(),
        };
        entry.write(
            &header(VERSION, start_ns, Some(&short_type(full_type))),
            false,
        )?;
        Ok(entry)
    }

    fn write(&mut self, text: &str, end: bool) -> io::Result<()> {
        self.buffer.clear();
        self.zstd.compress(text.as_bytes(), end, &mut self.buffer);
        self.out.write_all(&self.buffer)
    }

    fn record(&mut self, recv_ns: i64, value: Val) -> io::Result<()> {
        let text = record(VERSION, recv_ns, &shuffled(value, self.fields));
        self.write(&text, false)
    }

    /// Ends the frame and writes the backup copy.
    fn finish(mut self) -> io::Result<()> {
        self.write("", true)?;
        self.out.flush()?;
        let backup = self
            .path
            .with_extension("")
            .with_extension("backup.yaml.zst");
        std::fs::copy(&self.path, backup)?;
        Ok(())
    }
}

/// Writes one session of `seconds` of recording into the data dir `root` and returns the session
/// directory. The result depends only on the arguments.
pub fn write_voxels_5h(root: &Path, seconds: u64, seed: u64) -> io::Result<PathBuf> {
    let session = root.join(session_name(0, local_start(), NameStyle::Underscore));
    std::fs::create_dir_all(&session)?;
    let mut rnd = Rnd::seeded(seed ^ 0x35_68);
    let clock = Clock::random(&mut rnd);
    let mut voxels = Entry::create(
        &session,
        "r3v_voxels_recording",
        "r3v_interfaces/VoxelMapUpdate",
        clock.start_ns,
        rnd.u64(),
    )?;
    let mut poses = Entry::create(
        &session,
        "robot_pose",
        "geometry_msgs/PoseStamped",
        clock.start_ns,
        rnd.u64(),
    )?;
    let mut scan = Scan {
        world: World::new(seed),
        pass: 0,
        lane: 0,
        at: 0,
    };
    for second in 0..seconds {
        let recv_ns = clock.at_s((second + 1) as f64);
        let lane = scan.lane;
        let blocks = scan.next();
        let (kind, payload) = if second == 0 {
            (FULL, full_of_blocks(&blocks))
        } else {
            (DELTA, delta_payload(&blocks))
        };
        let data = zstd_standalone_frame(&payload, LEVEL);
        let update = voxel_update_at(
            recv_ns - 30_000_000,
            SESSION,
            second + 1,
            kind,
            ZSTD,
            RESOLUTION,
            &data,
        );
        voxels.record(recv_ns, update)?;

        // over the middle of the lane, where the scan of this second begins
        let x = blocks.first().map_or(0, |b| b.0);
        let [z0, z1] = World::lane_z(lane);
        let z = (z0 + z1) / 2;
        let yaw = if lane.is_multiple_of(2) {
            0.0
        } else {
            std::f64::consts::PI
        };
        let meters = |v: i32| f64::from(v) * RESOLUTION;
        // r3v (x, y up, z) is ROS (x, -z, y)
        let pose = msg([
            ("header", header_val(stamp_before(&mut rnd, recv_ns), "map")),
            (
                "pose",
                msg([
                    (
                        "position",
                        point(meters(x), -meters(z), meters(ground(x, z))),
                    ),
                    ("orientation", yaw_quaternion(yaw, 0.0)),
                ]),
            ),
        ]);
        poses.record(recv_ns, pose)?;
    }
    voxels.finish()?;
    poses.finish()?;
    Ok(session)
}

/// `rde-fixtures voxels-5h --hours <h> --seed <n> --out <dir>`: as [`write_voxels_5h`], into an
/// empty or new directory.
pub fn run_voxels_5h(out: &Path, hours: f64, seed: u64) -> anyhow::Result<()> {
    anyhow::ensure!(hours > 0.0 && hours.is_finite(), "--hours must be positive");
    match std::fs::read_dir(out) {
        Ok(mut items) => anyhow::ensure!(items.next().is_none(), "{} is not empty", out.display()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    let session = write_voxels_5h(out, (hours * 3600.0).round() as u64, seed)?;
    println!("{}", session.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use rde_formats::{
        FormatRegistry, RawRecord, RecordSink, Value, open_source, pick_entries, read_entry_from,
    };

    use super::*;

    #[derive(Default)]
    struct Collect(Vec<RawRecord>);

    impl RecordSink for Collect {
        fn header(&mut self, _: rde_formats::FileHeader) {}
        fn record(&mut self, record: RawRecord) {
            self.0.push(record);
        }
    }

    fn records(session: &Path, name: &str) -> Vec<RawRecord> {
        let source = open_source(session).unwrap();
        let info = pick_entries(&source.entries().unwrap())
            .into_iter()
            .find(|e| e.entry_name == name)
            .unwrap_or_else(|| panic!("no entry {name}"));
        let mut sink = Collect::default();
        read_entry_from(
            &info,
            source.open(&info).unwrap(),
            &FormatRegistry::with_defaults(),
            &mut sink,
        )
        .unwrap();
        sink.0
    }

    fn uint(record: &RawRecord, field: &str) -> u64 {
        match record.value.get(field) {
            Some(Value::UInt(v)) => *v,
            Some(Value::Int(v)) => *v as u64,
            other => panic!("{field}: {other:?}"),
        }
    }

    fn payload(record: &RawRecord) -> Vec<u8> {
        let data = match record.value.get("data") {
            Some(Value::Bytes(b)) => b.clone(),
            Some(Value::NumList(n)) => n.iter().map(|&v| v as u8).collect(),
            other => panic!("data: {other:?}"),
        };
        assert_eq!(uint(record, "compression"), 1);
        zstd::decode_all(data.as_slice()).unwrap()
    }

    #[test]
    fn one_minute_has_one_full_and_59_deltas() {
        let tmp = tempfile::tempdir().unwrap();
        let session = write_voxels_5h(tmp.path(), 60, 1).unwrap();

        let voxels = records(&session, "r3v_voxels_recording");
        assert_eq!(voxels.len(), 60);
        assert_eq!(uint(&voxels[0], "kind"), 1);
        assert!(voxels[1..].iter().all(|r| uint(r, "kind") == 0));
        for pair in voxels.windows(2) {
            assert_eq!(uint(&pair[1], "sequence"), uint(&pair[0], "sequence") + 1);
            assert_eq!(pair[1].recv_ns - pair[0].recv_ns, 1_000_000_000);
        }
        let full = payload(&voxels[0]);
        assert!(!full.is_empty() && full.len().is_multiple_of(32_784));
        for delta in &voxels[1..] {
            let bytes = payload(delta);
            assert_eq!(bytes.len(), 2000 * 16);
            for block in bytes.chunks(16) {
                let at = |i: usize| i32::from_le_bytes(block[4 * i..4 * i + 4].try_into().unwrap());
                assert!(at(0) % 4 == 0 && at(1) % 4 == 0 && at(2) % 2 == 0);
                assert_ne!(at(3), 0);
                // the area of 60 m x 60 m at 0.02 m, ROS y up to +60 m
                assert!((0..3000).contains(&at(0)) && (-3000..0).contains(&at(2)));
            }
        }
        assert_eq!(records(&session, "robot_pose").len(), 60);
    }

    #[test]
    fn an_output_directory_that_is_not_empty_is_refused() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::write(tmp.path().join("kept"), b"x").unwrap();
        let error = run_voxels_5h(tmp.path(), 0.001, 1).unwrap_err();
        assert!(error.to_string().contains("not empty"), "{error}");
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 1);
    }
}
