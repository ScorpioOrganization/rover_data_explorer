//! The settings of rde-voxels, `voxels.*` in `rde.toml` (docs/configuration.md). The start values
//! are tuned by M6.3.

/// Built by `Config::voxel_config()` of rde-server.
#[derive(Clone, PartialEq, Debug)]
pub struct VoxelConfig {
    /// `voxels.keyframe_period_s`: a LOD 0 keyframe at least this often inside a valid segment.
    pub keyframe_period_s: f64,
    /// `voxels.keyframe_changed_blocks`: or after this many changed blocks since the last one.
    pub keyframe_changed_blocks: u64,
    /// `voxels.lod_levels`: voxel edge lengths in meters, ascending; the first is the native one.
    pub lod_levels: Vec<f64>,
    /// `voxels.coverage_cell_m`: ground cell of the coverage table.
    pub coverage_cell_m: f64,
}

impl Default for VoxelConfig {
    fn default() -> Self {
        Self {
            keyframe_period_s: 120.0,
            keyframe_changed_blocks: 300_000,
            lod_levels: vec![0.02, 0.08, 0.32],
            coverage_cell_m: 0.5,
        }
    }
}
