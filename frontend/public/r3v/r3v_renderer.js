/**
 * What the renderer needs to know about a camera (`camera::CameraState`).
 * `view_proj` is projection times view, column-major: `view_proj[column][row]`.
 */
export class CameraState {
    static __wrap(ptr) {
        const obj = Object.create(CameraState.prototype);
        obj.__wbg_ptr = ptr;
        CameraStateFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CameraStateFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_camerastate_free(ptr, 0);
    }
    /**
     * @returns {Vec3}
     */
    get forward() {
        const ret = wasm.camerastate_forward(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Mat4} view_proj
     * @param {Vec3} position
     * @param {Vec3} forward
     */
    constructor(view_proj, position, forward) {
        const ret = wasm.camerastate_new(view_proj, position, forward);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        CameraStateFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Vec3}
     */
    get position() {
        const ret = wasm.camerastate_position(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Vec3} forward
     */
    set forward(forward) {
        const ret = wasm.camerastate_set_forward(this.__wbg_ptr, forward);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Vec3} position
     */
    set position(position) {
        const ret = wasm.camerastate_set_position(this.__wbg_ptr, position);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Mat4} view_proj
     */
    set view_proj(view_proj) {
        const ret = wasm.camerastate_set_view_proj(this.__wbg_ptr, view_proj);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {Mat4}
     */
    get view_proj() {
        const ret = wasm.camerastate_view_proj(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) CameraState.prototype[Symbol.dispose] = CameraState.prototype.free;

/**
 * Turns blocks of voxels into triangles (`tesselator::CpuTesselator`).
 * Configure it before use.
 */
export class CpuTesselator {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CpuTesselatorFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_cputesselator_free(ptr, 0);
    }
    /**
     * `Tesselator::configure`. `RangeError` unless `voxel_size` is positive.
     * `marching_cubes_enabled` is false when left out.
     * @param {{ voxel_size: number; marching_cubes_enabled?: boolean }} configuration
     */
    configure(configuration) {
        const ret = wasm.cputesselator_configure(this.__wbg_ptr, configuration);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Tesselator::get_output_geometry_delta`: the chunks changed since the
     * last call, `undefined` when nothing changed. With a `camera_state`,
     * only the chunks in its view; the others stay changed for a later call.
     * @param {CameraStateLike | undefined} camera_state
     * @returns {GeometryDelta | undefined}
     */
    get_output_geometry_delta(camera_state) {
        const ret = wasm.cputesselator_get_output_geometry_delta(this.__wbg_ptr, camera_state);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] === 0 ? undefined : GeometryDelta.__wrap(ret[0]);
    }
    /**
     * `CpuTesselator::marching_cubes_enabled`.
     * @returns {boolean}
     */
    marching_cubes_enabled() {
        const ret = wasm.cputesselator_marching_cubes_enabled(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * `CpuTesselator::new`, with marching cubes disabled.
     */
    constructor() {
        const ret = wasm.cputesselator_new();
        this.__wbg_ptr = ret;
        CpuTesselatorFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * `replace_input_geometry` with the groups in their wire layout: 32784
     * bytes each, the key as a 16 byte block (mask ignored) followed by the
     * 4096 little endian uint64 words of its pages, as the data of an
     * r3v_interfaces VoxelMapUpdate FULL (decompressed) holds them. Every
     * voxel the tesselator held before is dropped, as there.
     *
     * `RangeError` when the length is not a multiple of 32784 or a key
     * coordinate is outside [-2^25, 2^25); none of the groups is applied
     * then.
     * @param {Uint8Array | number[]} bytes
     */
    replace_input_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cputesselator_replace_input_bytes(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `CpuTesselator::replace_input_geometry`: drops every voxel the
     * tesselator holds and keeps only the ones of `groups`. `groups` is an
     * array of `VoxelGroup`s or of other objects with `point` and `values`
     * properties, e.g. what r3v-voxelizer's `get_all_points_compressed`
     * returns. Groups sharing a key add up. Only the chunks whose voxels
     * changed come out of the next `get_output_geometry_delta`, the ones left
     * without voxels with no triangles.
     *
     * `TypeError` when `values` of a group is not a `BigUint64Array`,
     * `RangeError` when it does not hold a word for every page (4096) or a
     * key coordinate is outside [-2^25, 2^25); none of the groups is applied
     * then.
     * @param {VoxelGroupLike[]} groups
     */
    replace_input_geometry(groups) {
        const ret = wasm.cputesselator_replace_input_geometry(this.__wbg_ptr, groups);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `CpuTesselator::set_marching_cubes_enabled`: a change re-tesselates
     * every chunk with voxels, and the chunks next to them, on the next
     * `get_output_geometry_delta`.
     * @param {boolean} enabled
     */
    set_marching_cubes_enabled(enabled) {
        wasm.cputesselator_set_marching_cubes_enabled(this.__wbg_ptr, enabled);
    }
    /**
     * `update_input_geometry` with the blocks in their wire layout: 16
     * bytes each, little endian int32 x, y, z and uint32 mask, as the data
     * of an r3v_interfaces VoxelMapUpdate DELTA (decompressed) holds them.
     *
     * `RangeError` when the length is not a multiple of 16 or a block is not
     * aligned to the 4x4x2 grid; none of the blocks is applied then.
     * @param {Uint8Array | number[]} bytes
     */
    update_input_bytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.cputesselator_update_input_bytes(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Tesselator::update_input_geometry`: every block replaces the mask the
     * tesselator had for it. `blocks` is an array of `PointI`s or of other
     * objects with `x`, `y`, `z` and `i` properties, e.g. what r3v-voxelizer
     * returns in compress mode.
     *
     * `RangeError` when a block is not aligned to the 4x4x2 grid (x and y
     * multiples of 4, z of 2); none of the blocks is applied then.
     * @param {PointILike[]} blocks
     */
    update_input_geometry(blocks) {
        const ret = wasm.cputesselator_update_input_geometry(this.__wbg_ptr, blocks);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
}
if (Symbol.dispose) CpuTesselator.prototype[Symbol.dispose] = CpuTesselator.prototype.free;

/**
 * `tesselator::CpuTesselatorConfiguration`: `voxel_size` is the edge length
 * of a voxel in world units, `marching_cubes_enabled` smooths the surface
 * with marching cubes instead of meshing the voxel faces.
 */
export class CpuTesselatorConfiguration {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        CpuTesselatorConfigurationFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_cputesselatorconfiguration_free(ptr, 0);
    }
    /**
     * `marching_cubes_enabled` is false when left out.
     * @param {number} voxel_size
     * @param {boolean | null} [marching_cubes_enabled]
     */
    constructor(voxel_size, marching_cubes_enabled) {
        const ret = wasm.cputesselatorconfiguration_new(voxel_size, isLikeNone(marching_cubes_enabled) ? 0xFFFFFF : marching_cubes_enabled ? 1 : 0);
        this.__wbg_ptr = ret;
        CpuTesselatorConfigurationFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {boolean}
     */
    get marching_cubes_enabled() {
        const ret = wasm.__wbg_get_cputesselatorconfiguration_marching_cubes_enabled(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get voxel_size() {
        const ret = wasm.__wbg_get_cputesselatorconfiguration_voxel_size(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {boolean} arg0
     */
    set marching_cubes_enabled(arg0) {
        wasm.__wbg_set_cputesselatorconfiguration_marching_cubes_enabled(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set voxel_size(arg0) {
        wasm.__wbg_set_cputesselatorconfiguration_voxel_size(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) CpuTesselatorConfiguration.prototype[Symbol.dispose] = CpuTesselatorConfiguration.prototype.free;

/**
 * Triangles of every chunk that changed (`Vec<TriangleChunk>`).
 * `WgpuRenderer.update_geometry` takes the chunks out of it, using it
 * afterwards throws.
 */
export class GeometryDelta {
    static __wrap(ptr) {
        const obj = Object.create(GeometryDelta.prototype);
        obj.__wbg_ptr = ptr;
        GeometryDeltaFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        GeometryDeltaFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_geometrydelta_free(ptr, 0);
    }
    /**
     * Chunk number `index`, as a copy.
     * @param {number} index
     * @returns {TriangleChunk}
     */
    chunk(index) {
        const ret = wasm.geometrydelta_chunk(this.__wbg_ptr, index);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * Number of chunks.
     * @returns {number}
     */
    get length() {
        const ret = wasm.geometrydelta_length(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] >>> 0;
    }
}
if (Symbol.dispose) GeometryDelta.prototype[Symbol.dispose] = GeometryDelta.prototype.free;

/**
 * Triangle mesh for `WgpuRenderer.upload_asset` (`mesh::Mesh`).
 */
export class Mesh {
    static __wrap(ptr) {
        const obj = Object.create(Mesh.prototype);
        obj.__wbg_ptr = ptr;
        MeshFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        MeshFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_mesh_free(ptr, 0);
    }
    /**
     * `shapes::tessellate`: a mesh of a box, sphere, cylinder or capsule
     * centered on its origin, the cylinder and capsule along Z, as URDF
     * places them. `geometry` is a `UrdfGeometry`, e.g. of a visual of
     * `UrdfDescription.links`. `RangeError` for a mesh geometry, which is
     * read from its file (`read_stl_bytes`), and for sizes that are not
     * positive.
     * @param {UrdfGeometry} geometry
     * @returns {Mesh}
     */
    static from_geometry(geometry) {
        const ret = wasm.mesh_from_geometry(geometry);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Mesh.__wrap(ret[0]);
    }
    /**
     * A mesh of `triangles`. `uvs` are the texture coordinates of their
     * corners, 6 numbers per triangle (`u0 v0 u1 v1 u2 v2`), `(0, 0)` the top
     * left corner of the texture, which repeats outside 0 to 1. Without them
     * (`undefined` or `null`) the texture is projected on the bounding box of
     * the mesh. `RangeError` for another number of them or one that is not
     * finite.
     * @param {TriangleLike[]} triangles
     * @param {Float32Array | null} [uvs]
     */
    constructor(triangles, uvs) {
        const ret = wasm.mesh_new(triangles, isLikeNone(uvs) ? 0 : addToExternrefTable0(uvs));
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        MeshFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * A rectangle of `width` along X and `height` along Z around the origin,
     * facing +Y (it is not drawn from below), with the whole texture on it:
     * the top of the texture toward -Z, its left toward -X. `RangeError`
     * unless both sides are positive and finite.
     * @param {number} width
     * @param {number} height
     * @returns {Mesh}
     */
    static quad(width, height) {
        const ret = wasm.mesh_quad(width, height);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Mesh.__wrap(ret[0]);
    }
    /**
     * `stl::read_bytes`: reads the contents of an ASCII or binary STL file
     * and winds every triangle to match the normal declared for it. `Error`
     * when they are no STL.
     * @param {Uint8Array | ArrayBuffer} bytes
     * @returns {Mesh}
     */
    static read_stl_bytes(bytes) {
        const ret = wasm.mesh_read_stl_bytes(bytes);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return Mesh.__wrap(ret[0]);
    }
    /**
     * Replaces the triangles and drops the texture coordinates.
     * @param {TriangleLike[]} triangles
     */
    set triangles(triangles) {
        const ret = wasm.mesh_set_triangles(this.__wbg_ptr, triangles);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * The triangles, as copies: assign an array to change them.
     * @returns {Triangle[]}
     */
    get triangles() {
        const ret = wasm.mesh_triangles(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) Mesh.prototype[Symbol.dispose] = Mesh.prototype.free;

/**
 * Camera circling `target` (`camera::OrbitCamera`). Angles are in radians,
 * `near` and `far` are the clip planes. `new_uniform_available` is set by
 * every change and never cleared by the library.
 */
export class OrbitCamera {
    static __wrap(ptr) {
        const obj = Object.create(OrbitCamera.prototype);
        obj.__wbg_ptr = ptr;
        OrbitCameraFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        OrbitCameraFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_orbitcamera_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get distance() {
        const ret = wasm.__wbg_get_orbitcamera_distance(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get far() {
        const ret = wasm.__wbg_get_orbitcamera_far(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get near() {
        const ret = wasm.__wbg_get_orbitcamera_near(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {boolean}
     */
    get new_uniform_available() {
        const ret = wasm.__wbg_get_orbitcamera_new_uniform_available(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {number}
     */
    get pitch() {
        const ret = wasm.__wbg_get_orbitcamera_pitch(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get yaw() {
        const ret = wasm.__wbg_get_orbitcamera_yaw(this.__wbg_ptr);
        return ret;
    }
    /**
     * `OrbitCamera::forward`: unit vector from the eye towards `target`.
     * @returns {Vec3}
     */
    forward() {
        const ret = wasm.orbitcamera_forward(this.__wbg_ptr);
        return ret;
    }
    /**
     * `Camera::get_state` for a view of `aspect_ratio` (width / height).
     * `RangeError` unless `aspect_ratio` > 0, `near` > 0 and `far` > `near`
     * (all finite).
     * @param {number} aspect_ratio
     * @returns {CameraState}
     */
    get_state(aspect_ratio) {
        const ret = wasm.orbitcamera_get_state(this.__wbg_ptr, aspect_ratio);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return CameraState.__wrap(ret[0]);
    }
    /**
     * `Camera::look_at`: angles in degrees. The distance is kept at 0.1 or
     * more and the pitch short of the poles.
     * @param {Vec3} target
     * @param {number} distance
     * @param {number} yaw_deg
     * @param {number} pitch_deg
     */
    look_at(target, distance, yaw_deg, pitch_deg) {
        const ret = wasm.orbitcamera_look_at(this.__wbg_ptr, target, distance, yaw_deg, pitch_deg);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `OrbitCamera::new`: `target` is a `Vec3`, angles are in degrees,
     * clip planes at 0.1 and 100.
     * Without arguments `OrbitCamera::default`, looking at the origin from 5
     * units along +Z.
     * @param {Vec3} [target]
     * @param {number} [distance]
     * @param {number} [yaw_deg]
     * @param {number} [pitch_deg]
     */
    constructor(target, distance, yaw_deg, pitch_deg) {
        const val1 = +(isLikeNone(distance) ? Number.MAX_SAFE_INTEGER : Math.fround(distance));
        const val2 = +(isLikeNone(yaw_deg) ? Number.MAX_SAFE_INTEGER : Math.fround(yaw_deg));
        const val3 = +(isLikeNone(pitch_deg) ? Number.MAX_SAFE_INTEGER : Math.fround(pitch_deg));
        const ret = wasm.orbitcamera_new(isLikeNone(target) ? 0 : addToExternrefTable0(target), val1, val2, val3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        OrbitCameraFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * `Camera::pan`: moves `target` along the screen's right and up axes.
     * @param {number} delta_x
     * @param {number} delta_y
     */
    pan(delta_x, delta_y) {
        wasm.orbitcamera_pan(this.__wbg_ptr, delta_x, delta_y);
    }
    /**
     * `Camera::rotate`: deltas in radians, unlike the degrees of `look_at`.
     * The pitch is kept short of the poles.
     * @param {number} delta_yaw
     * @param {number} delta_pitch
     */
    rotate(delta_yaw, delta_pitch) {
        wasm.orbitcamera_rotate(this.__wbg_ptr, delta_yaw, delta_pitch);
    }
    /**
     * @param {Vec3} target
     */
    set target(target) {
        const ret = wasm.orbitcamera_set_target(this.__wbg_ptr, target);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {Vec3}
     */
    get target() {
        const ret = wasm.orbitcamera_target(this.__wbg_ptr);
        return ret;
    }
    /**
     * `OrbitCamera::with_clip_planes`: a copy with these clip planes.
     * @param {number} near
     * @param {number} far
     * @returns {OrbitCamera}
     */
    with_clip_planes(near, far) {
        const ret = wasm.orbitcamera_with_clip_planes(this.__wbg_ptr, near, far);
        return OrbitCamera.__wrap(ret);
    }
    /**
     * `Camera::zoom`: changes the distance, which is kept at 0.1 or more.
     * @param {number} delta_distance
     */
    zoom(delta_distance) {
        wasm.orbitcamera_zoom(this.__wbg_ptr, delta_distance);
    }
    /**
     * @param {number} arg0
     */
    set distance(arg0) {
        wasm.__wbg_set_orbitcamera_distance(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set far(arg0) {
        wasm.__wbg_set_orbitcamera_far(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set near(arg0) {
        wasm.__wbg_set_orbitcamera_near(this.__wbg_ptr, arg0);
    }
    /**
     * @param {boolean} arg0
     */
    set new_uniform_available(arg0) {
        wasm.__wbg_set_orbitcamera_new_uniform_available(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set pitch(arg0) {
        wasm.__wbg_set_orbitcamera_pitch(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set yaw(arg0) {
        wasm.__wbg_set_orbitcamera_yaw(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) OrbitCamera.prototype[Symbol.dispose] = OrbitCamera.prototype.free;

/**
 * One 4x4x2 block of voxels (`geometry::PointI`): x, y, z are the voxel
 * origin of the block, i its occupancy mask with bit x + 4 * y + 16 * z for
 * the voxel at (x, y, z) inside the block. Same interface as r3v-voxelizer's
 * `PointI`, whose compress mode output can be passed on as it is.
 */
export class PointI {
    static __wrap(ptr) {
        const obj = Object.create(PointI.prototype);
        obj.__wbg_ptr = ptr;
        PointIFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        PointIFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_pointi_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get i() {
        const ret = wasm.__wbg_get_pointi_i(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get x() {
        const ret = wasm.__wbg_get_pointi_x(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get y() {
        const ret = wasm.__wbg_get_pointi_y(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get z() {
        const ret = wasm.__wbg_get_pointi_z(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {number} x
     * @param {number} y
     * @param {number} z
     * @param {number} i
     */
    constructor(x, y, z, i) {
        const ret = wasm.pointi_new(x, y, z, i);
        this.__wbg_ptr = ret;
        PointIFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {number} arg0
     */
    set i(arg0) {
        wasm.__wbg_set_pointi_i(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set x(arg0) {
        wasm.__wbg_set_pointi_x(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set y(arg0) {
        wasm.__wbg_set_pointi_y(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set z(arg0) {
        wasm.__wbg_set_pointi_z(this.__wbg_ptr, arg0);
    }
}
if (Symbol.dispose) PointI.prototype[Symbol.dispose] = PointI.prototype.free;

/**
 * Transforms of every link and visual for one set of joint positions
 * (`robot::RobotTransforms`).
 */
export class RobotTransforms {
    static __wrap(ptr) {
        const obj = Object.create(RobotTransforms.prototype);
        obj.__wbg_ptr = ptr;
        RobotTransformsFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        RobotTransformsFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_robottransforms_free(ptr, 0);
    }
    /**
     * `RobotTransforms::get_link_origin`: world position of `link`,
     * `undefined` when there is no such link.
     * @param {string} link
     * @returns {Vec3 | undefined}
     */
    get_link_origin(link) {
        const ret = wasm.robottransforms_get_link_origin(this.__wbg_ptr, link);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * World transform of every link, by link name.
     * @returns {Record<string, TwistLike>}
     */
    get links() {
        const ret = wasm.robottransforms_links(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * `RobotTransforms::transform_visual_point`: `point` given in the frame
     * of visual number `visual_index` of `link`, in world space. `undefined`
     * when there is no such visual.
     * @param {string} link
     * @param {number} visual_index
     * @param {Vec3} point
     * @returns {Vec3 | undefined}
     */
    transform_visual_point(link, visual_index, point) {
        const ret = wasm.robottransforms_transform_visual_point(this.__wbg_ptr, link, visual_index, point);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * World transform of every visual, by link name and then visual index.
     * @returns {Record<string, TwistLike[]>}
     */
    get visuals() {
        const ret = wasm.robottransforms_visuals(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
}
if (Symbol.dispose) RobotTransforms.prototype[Symbol.dispose] = RobotTransforms.prototype.free;

/**
 * Triangle (`geometry::RealTriangle`), counter-clockwise when seen from its
 * front side.
 */
export class Triangle {
    static __wrap(ptr) {
        const obj = Object.create(Triangle.prototype);
        obj.__wbg_ptr = ptr;
        TriangleFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TriangleFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_triangle_free(ptr, 0);
    }
    /**
     * @param {Vec3} v0
     * @param {Vec3} v1
     * @param {Vec3} v2
     */
    constructor(v0, v1, v2) {
        const ret = wasm.triangle_new(v0, v1, v2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        TriangleFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {Vec3} v0
     */
    set v0(v0) {
        const ret = wasm.triangle_set_v0(this.__wbg_ptr, v0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Vec3} v1
     */
    set v1(v1) {
        const ret = wasm.triangle_set_v1(this.__wbg_ptr, v1);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Vec3} v2
     */
    set v2(v2) {
        const ret = wasm.triangle_set_v2(this.__wbg_ptr, v2);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {Vec3}
     */
    get v0() {
        const ret = wasm.triangle_v0(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Vec3}
     */
    get v1() {
        const ret = wasm.triangle_v1(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {Vec3}
     */
    get v2() {
        const ret = wasm.triangle_v2(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) Triangle.prototype[Symbol.dispose] = Triangle.prototype.free;

/**
 * Rigid transform (`geometry::RealTwist`): rotation by the quaternion
 * `rotational` (x, y, z, w), then translation by `linear`.
 */
export class Twist {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        TwistFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_twist_free(ptr, 0);
    }
    /**
     * @returns {Vec3}
     */
    get linear() {
        const ret = wasm.twist_linear(this.__wbg_ptr);
        return ret;
    }
    /**
     * `linear` is a `Vec3`, `rotational` a `Vec4`. Without them the
     * identity: no translation, no rotation.
     * @param {Vec3} [linear]
     * @param {Vec4} [rotational]
     */
    constructor(linear, rotational) {
        const ret = wasm.twist_new(isLikeNone(linear) ? 0 : addToExternrefTable0(linear), isLikeNone(rotational) ? 0 : addToExternrefTable0(rotational));
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        TwistFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {Vec4}
     */
    get rotational() {
        const ret = wasm.twist_rotational(this.__wbg_ptr);
        return ret;
    }
    /**
     * @param {Vec3} linear
     */
    set linear(linear) {
        const ret = wasm.twist_set_linear(this.__wbg_ptr, linear);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {Vec4} rotational
     */
    set rotational(rotational) {
        const ret = wasm.twist_set_rotational(this.__wbg_ptr, rotational);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
}
if (Symbol.dispose) Twist.prototype[Symbol.dispose] = Twist.prototype.free;

/**
 * Robot description read from URDF (`urdf::UrdfRobot`).
 */
export class UrdfDescription {
    static __wrap(ptr) {
        const obj = Object.create(UrdfDescription.prototype);
        obj.__wbg_ptr = ptr;
        UrdfDescriptionFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        UrdfDescriptionFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_urdfdescription_free(ptr, 0);
    }
    /**
     * @returns {UrdfJoint[]}
     */
    get joints() {
        const ret = wasm.urdfdescription_joints(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {UrdfLink[]}
     */
    get links() {
        const ret = wasm.urdfdescription_links(this.__wbg_ptr);
        return ret;
    }
    /**
     * Top level materials.
     * @returns {UrdfMaterial[]}
     */
    get materials() {
        const ret = wasm.urdfdescription_materials(this.__wbg_ptr);
        return ret;
    }
    /**
     * Name of the robot.
     * @returns {string}
     */
    get name() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.urdfdescription_name(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * `urdf::read_str`: reads URDF from a string. Mesh file names are kept as
     * they are. `Error` when it is no valid URDF.
     * @param {string} xml
     * @returns {UrdfDescription}
     */
    static read_str(xml) {
        const ret = wasm.urdfdescription_read_str(xml);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return UrdfDescription.__wrap(ret[0]);
    }
}
if (Symbol.dispose) UrdfDescription.prototype[Symbol.dispose] = UrdfDescription.prototype.free;

/**
 * Robot computing link transforms from joint positions
 * (`robot::UrdfRobot`). Create it with `from_description`.
 */
export class UrdfRobot {
    static __wrap(ptr) {
        const obj = Object.create(UrdfRobot.prototype);
        obj.__wbg_ptr = ptr;
        UrdfRobotFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        UrdfRobotFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_urdfrobot_free(ptr, 0);
    }
    /**
     * `UrdfRobot::description`, as a copy.
     * @returns {UrdfDescription}
     */
    description() {
        const ret = wasm.urdfrobot_description(this.__wbg_ptr);
        return UrdfDescription.__wrap(ret);
    }
    /**
     * `Robot::feed_sensor_input`: transforms for joint positions (radians or
     * meters) by joint name, in a plain object or a `Map`. Joints left out
     * are at 0.
     * @param {Record<string, number> | Map<string, number>} input
     * @returns {RobotTransforms}
     */
    feed_sensor_input(input) {
        const ret = wasm.urdfrobot_feed_sensor_input(this.__wbg_ptr, input);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return RobotTransforms.__wrap(ret[0]);
    }
    /**
     * `Robot::from_description` with a copy of `description`.
     * @param {UrdfDescription} description
     * @returns {UrdfRobot}
     */
    static from_description(description) {
        _assertClass(description, UrdfDescription);
        const ret = wasm.urdfrobot_from_description(description.__wbg_ptr);
        return UrdfRobot.__wrap(ret);
    }
    /**
     * `Robot::last_transform`: a copy of what the last `feed_sensor_input`
     * returned, `undefined` before the first one.
     * @returns {RobotTransforms | undefined}
     */
    last_transform() {
        const ret = wasm.urdfrobot_last_transform(this.__wbg_ptr);
        return ret === 0 ? undefined : RobotTransforms.__wrap(ret);
    }
}
if (Symbol.dispose) UrdfRobot.prototype[Symbol.dispose] = UrdfRobot.prototype.free;

/**
 * Constructed voxels of a cube of 64x64x64 voxels (`geometry::VoxelGroup`):
 * `point` is the key of the group, voxel coordinates shifted right by 6 (its
 * `i` is ignored), `values` the occupancy of every 4x4x4 page of the group,
 * in z-order (bits of x, y and z interleaved from the lowest one). Bit
 * `x + 4 * y + 16 * z` of a word is set when voxel (x, y, z) of its page is
 * constructed. Same interface as r3v-voxelizer's `CompressedVoxelGroup`,
 * which can be passed on as it is.
 */
export class VoxelGroup {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        VoxelGroupFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_voxelgroup_free(ptr, 0);
    }
    /**
     * `RangeError` unless `values` holds a word for every page of the group
     * (4096).
     * @param {PointILike} point
     * @param {BigUint64Array} values
     */
    constructor(point, values) {
        const ret = wasm.voxelgroup_new(point, values);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        VoxelGroupFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Key of the group, as a copy.
     * @returns {PointI}
     */
    get point() {
        const ret = wasm.voxelgroup_point(this.__wbg_ptr);
        return PointI.__wrap(ret);
    }
    /**
     * Words of the group, as a copy.
     * @returns {BigUint64Array}
     */
    get values() {
        const ret = wasm.voxelgroup_values(this.__wbg_ptr);
        var v1 = getArrayU64FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 8, 8);
        return v1;
    }
}
if (Symbol.dispose) VoxelGroup.prototype[Symbol.dispose] = VoxelGroup.prototype.free;

/**
 * Renders voxel geometry and mesh instances on WebGPU
 * (`renderer::WgpuAccelerated`). Created with the async `create`, which
 * renders frames into arrays (`render`), or `create_for_canvas`, which draws
 * them on a canvas (`present`). Configure it before rendering.
 *
 * `render` returns a Promise. Until it settles the renderer is busy: every
 * other call throws, or rejects for `render`.
 */
export class WgpuRenderer {
    static __wrap(ptr) {
        const obj = Object.create(WgpuRenderer.prototype);
        obj.__wbg_ptr = ptr;
        WgpuRendererFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WgpuRendererFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wgpurenderer_free(ptr, 0);
    }
    /**
     * `Renderer::clear_geometry_layer`: drops every chunk of layer `layer`.
     * Its visibility, color and opacity stay. `RangeError` unless it is 0 to
     * 63.
     * @param {number} layer
     */
    clear_geometry_layer(layer) {
        const ret = wasm.wgpurenderer_clear_geometry_layer(this.__wbg_ptr, layer);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::configure`: sets the frame size, the background color, the
     * colormap depth range and the terrain's coloring (black, 50 and by
     * depth when left out). At an unchanged frame size only the settings
     * change, from the next frame on. `RangeError` unless both sides are
     * between 1 and 8192, the color components between 0 and 1, the depth
     * range, `height_knee` and `height_gain` positive and `height_offset` and
     * `robot_height` finite.
     * @param {{ width: number; height: number; background_color?: Vec3; color_depth_range?: number; terrain_coloring?: TerrainColoring }} configuration
     */
    configure(configuration) {
        const ret = wasm.wgpurenderer_configure(this.__wbg_ptr, configuration);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `WgpuAccelerated::new_async`: a renderer on a device of the default
     * WebGPU adapter. Rejects when there is no adapter or no device.
     * @returns {Promise<WgpuRenderer>}
     */
    static create() {
        const ret = wasm.wgpurenderer_create();
        return ret;
    }
    /**
     * `Renderer::create_billboards`: adds a set of billboards, textured
     * rectangles facing the camera, one at each of the `positions` (a flat
     * `Float32Array` of `3 * n` coordinates, in the world, Y up). `sizes` are
     * width and height, in pixels when `size_in_pixels` is true and else in
     * meters. `texture`, which may be left out, is an id of `upload_texture`,
     * and `uv_rects`, which may be left out too, the regions of it they show
     * (u0 v0 u1 v1). `colors` are sRGB between 0 and 1 and multiply the
     * texture; `sizes`, `uv_rects` and `colors` are one for all billboards or
     * one per billboard. `opacity`, 1 when left out, is between 0 and 1, and
     * without `depth_test` they are drawn over everything. Returns its id;
     * ids count up from 0, apart from all other ids, and are not reused.
     * `RangeError` (and nothing is changed) for a length that does not fit, a
     * value that is not finite or out of range, more than 2**16 billboards
     * and a texture that does not exist or was removed; `TypeError` for
     * fields of the wrong type or missing.
     * @param {BillboardsDescription} description
     * @returns {number}
     */
    create_billboards(description) {
        const ret = wasm.wgpurenderer_create_billboards(this.__wbg_ptr, description);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * `WgpuAccelerated::new_for_surface_async`: a renderer drawing into
     * `canvas` (an `OffscreenCanvas`, e.g. in a worker, or an
     * `HTMLCanvasElement`) on a device of a WebGPU adapter that can. Its
     * frames go to the canvas with `present`; `render` and `render_rgba`
     * reject. `configure` sets the canvas size too. The canvas is
     * configured `rgba8unorm`, not the browser's preferred format (Firefox
     * swaps red and blue of a `bgra8unorm` one). Rejects with a
     * `TypeError` for anything else than a canvas, with an `Error` when there
     * is no such adapter or device.
     * @param {OffscreenCanvas | HTMLCanvasElement} canvas
     * @returns {Promise<WgpuRenderer>}
     */
    static create_for_canvas(canvas) {
        const ret = wasm.wgpurenderer_create_for_canvas(canvas);
        return ret;
    }
    /**
     * `Renderer::create_grid`: adds a grid and returns its id. Ids count up
     * from 0 and are not reused. `RangeError` for a negative or non finite
     * size, a resolution that is not positive, color components outside
     * 0..1, an empty frame name or more than 2**20 lines.
     * @param {GridDescription} description
     * @returns {number}
     */
    create_grid(description) {
        const ret = wasm.wgpurenderer_create_grid(this.__wbg_ptr, description);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * `Renderer::create_line_strip`: adds a polyline of `points` (a flat
     * `Float32Array` of `3 * n` coordinates, which is the fast path, or `n`
     * arrays of 3 numbers, in the world, Y up) with `colors` (sRGB between 0
     * and 1: one color for the whole strip or one per point, in either
     * form), `width_px` wide on the screen (1 to 32) and hidden by what is
     * in front of it when `depth_test` is true. `opacity`, 1 when left out, is
     * between 0 (not drawn) and 1 (opaque). Returns its id; ids count up
     * from 0 and are not reused. Fewer than 2 points draw nothing.
     * `RangeError` (and nothing is changed) for a coordinate that is not
     * finite, a number of colors that is neither 1 nor the number of points,
     * a color component or opacity outside 0..1, a width outside 1..32 or more than
     * 2**20 points; `TypeError` for fields of the wrong type or missing.
     * @param {LineDescription} description
     * @returns {number}
     */
    create_line_strip(description) {
        const ret = wasm.wgpurenderer_create_line_strip(this.__wbg_ptr, description);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * `Renderer::create_markers`: adds a set of markers, one `shape`
     * (`"sphere"`, `"cube"`, `"cone"` or `"arrow"`, the last two pointing
     * along +X) at each of the `positions` (a flat `Float32Array` of `3 * n`
     * coordinates, in the world, Y up). `scales` is the edge, diameter or
     * arrow length in meters and `colors` are sRGB between 0 and 1, both one
     * for all markers or one per marker; `orientations`, which may be left
     * out, a quaternion x, y, z, w per marker, and `opacity`, 1 when left out,
     * is between 0 (not drawn) and 1 (opaque). Returns its id; ids count up
     * from 0, apart from the ids of assets and other things, and are not
     * reused. `RangeError` (and nothing is changed) for an unknown shape, a
     * length that does not fit, a value that is not finite or out of range or
     * more than 2**20 markers; `TypeError` for fields of the wrong type or
     * missing.
     * @param {MarkersDescription} description
     * @returns {number}
     */
    create_markers(description) {
        const ret = wasm.wgpurenderer_create_markers(this.__wbg_ptr, description);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
    /**
     * Whether the voxel geometry is drawn.
     * @returns {boolean}
     */
    environment_visible() {
        const ret = wasm.wgpurenderer_environment_visible(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * Resolves once the GPU has finished all work submitted before the call,
     * such as the frames of `present` and `render`. A caller that presents
     * faster than the GPU draws can wait for it, so that frames do not queue
     * up and lag behind its input. The renderer stays usable meanwhile.
     * @returns {Promise<void>}
     */
    frame_done() {
        const ret = wasm.wgpurenderer_frame_done(this.__wbg_ptr);
        return ret;
    }
    /**
     * `WgpuAccelerated::present`: draws a frame seen by `camera_state` on the
     * canvas of a renderer made by `create_for_canvas`, without reading it
     * back. False when the canvas had no texture to draw into (e.g. it was
     * resized meanwhile): the frame is skipped, draw the next one later.
     * `Error` for a renderer made by `create`.
     * @param {CameraStateLike} camera_state
     * @returns {boolean}
     */
    present(camera_state) {
        const ret = wasm.wgpurenderer_present(this.__wbg_ptr, camera_state);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * `Renderer::remove_asset`: removes the asset `instance_id` belongs to,
     * with all its instances. `RangeError` for an id that was never returned
     * by `upload_asset` or whose asset was removed.
     * @param {number} instance_id
     */
    remove_asset(instance_id) {
        const ret = wasm.wgpurenderer_remove_asset(this.__wbg_ptr, instance_id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::remove_billboards`. `RangeError` for an id that is not a set
     * of billboards (any more).
     * @param {number} id
     */
    remove_billboards(id) {
        const ret = wasm.wgpurenderer_remove_billboards(this.__wbg_ptr, id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::remove_frame`: forgets a frame, its grids are not drawn
     * until it is set again. Nothing happens for an unknown frame.
     * @param {string} frame
     */
    remove_frame(frame) {
        const ret = wasm.wgpurenderer_remove_frame(this.__wbg_ptr, frame);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::remove_grid`. `RangeError` for an id that is not a grid
     * (any more).
     * @param {number} grid_id
     */
    remove_grid(grid_id) {
        const ret = wasm.wgpurenderer_remove_grid(this.__wbg_ptr, grid_id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::remove_line_strip`. `RangeError` for an id that is not a
     * strip (any more).
     * @param {number} id
     */
    remove_line_strip(id) {
        const ret = wasm.wgpurenderer_remove_line_strip(this.__wbg_ptr, id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::remove_markers`. `RangeError` for an id that is not a set of
     * markers (any more).
     * @param {number} id
     */
    remove_markers(id) {
        const ret = wasm.wgpurenderer_remove_markers(this.__wbg_ptr, id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::remove_texture`: removes a texture, the instances and
     * billboards that have it are left without one. `RangeError` for a texture
     * that does not exist or was removed.
     * @param {number} texture_id
     */
    remove_texture(texture_id) {
        const ret = wasm.wgpurenderer_remove_texture(this.__wbg_ptr, texture_id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `WgpuAccelerated::render_async`: renders a frame seen by
     * `camera_state` and writes the previous one to `out` (frames are read
     * back one call late). After `configure` changed the frame size, and on
     * the first call, `out` is filled with zeros instead.
     *
     * Pixels are BGRA, 8 bit sRGB, rows top to bottom without padding, as in
     * the other bindings; `render_rgba` gives RGBA. `out` is a `Uint8Array`
     * or a `Uint8ClampedArray` with room for `width * height * 4` bytes.
     * @param {CameraStateLike} camera_state
     * @param {Uint8Array | Uint8ClampedArray} out
     * @returns {Promise<void>}
     */
    render(camera_state, out) {
        const ret = wasm.wgpurenderer_render(this.__wbg_ptr, camera_state, out);
        return ret;
    }
    /**
     * `render` with RGBA pixels, as `ImageData` takes them: the channels are
     * swapped before the frame is written to `out`.
     * @param {CameraStateLike} camera_state
     * @param {Uint8Array | Uint8ClampedArray} out
     * @returns {Promise<void>}
     */
    render_rgba(camera_state, out) {
        const ret = wasm.wgpurenderer_render_rgba(this.__wbg_ptr, camera_state, out);
        return ret;
    }
    /**
     * `Renderer::set_asset_color`: the color of an instance, multiplied with
     * its texture. It is linear RGB with components in 0..1, unlike the colors
     * of layers, line strips, markers and billboards, which are sRGB.
     * `RangeError` for a component outside that range and for an id that was
     * never returned by `upload_asset` or whose asset was removed.
     * @param {number} instance_id
     * @param {[number, number, number]} color
     */
    set_asset_color(instance_id, color) {
        const ret = wasm.wgpurenderer_set_asset_color(this.__wbg_ptr, instance_id, color);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_asset_opacity`: how much an instance covers what is
     * behind it, from 0 (not drawn) to 1 (opaque, as instances start). Below
     * 1 it is drawn blended, after everything opaque, the farthest from the
     * camera first. `RangeError` for an opacity outside 0..1 and for an id
     * that was never returned by `upload_asset` or whose asset was removed.
     * @param {number} instance_id
     * @param {number} opacity
     */
    set_asset_opacity(instance_id, opacity) {
        const ret = wasm.wgpurenderer_set_asset_opacity(this.__wbg_ptr, instance_id, opacity);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_asset_texture`: puts a texture on an instance, `null`
     * takes it off. The color of the instance multiplies the texture, whose
     * alpha is ignored. `RangeError` for an instance or a texture that does
     * not exist or was removed.
     * @param {number} instance_id
     * @param {number | null} texture_id
     */
    set_asset_texture(instance_id, texture_id) {
        const ret = wasm.wgpurenderer_set_asset_texture(this.__wbg_ptr, instance_id, texture_id);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_asset_transform`. `RangeError` for an id that was never
     * returned by `upload_asset` or whose asset was removed.
     * @param {number} instance_id
     * @param {TwistLike} transform
     */
    set_asset_transform(instance_id, transform) {
        const ret = wasm.wgpurenderer_set_asset_transform(this.__wbg_ptr, instance_id, transform);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_asset_visibility`. `RangeError` for an id that was never
     * returned by `upload_asset` or whose asset was removed.
     * @param {number} instance_id
     * @param {boolean} visible
     */
    set_asset_visibility(instance_id, visible) {
        const ret = wasm.wgpurenderer_set_asset_visibility(this.__wbg_ptr, instance_id, visible);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `WgpuAccelerated::set_environment_visible`: hides or shows the voxel
     * geometry, which is kept and updated while hidden.
     * @param {boolean} visible
     */
    set_environment_visible(visible) {
        const ret = wasm.wgpurenderer_set_environment_visible(this.__wbg_ptr, visible);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_frame_transform`: sets the world pose of the frame
     * named `frame` (e.g. a robot link), which the grids placed relative to
     * it follow. `RangeError` for an empty name.
     * @param {string} frame
     * @param {TwistLike} transform
     */
    set_frame_transform(frame, transform) {
        const ret = wasm.wgpurenderer_set_frame_transform(this.__wbg_ptr, frame, transform);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_geometry_layer_color`: draws layer `layer` in one flat
     * sRGB color, still lit, instead of by the colormap; `null` goes back to
     * the colormap. `RangeError` unless the layer is 0 to 63 and the color
     * components are between 0 and 1.
     * @param {number} layer
     * @param {[number, number, number] | null} color
     */
    set_geometry_layer_color(layer, color) {
        const ret = wasm.wgpurenderer_set_geometry_layer_color(this.__wbg_ptr, layer, color);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_geometry_layer_opacity`: how much layer `layer` covers
     * what is behind it, from 0 (not drawn) to 1 (opaque, the default). Below
     * 1 it is drawn blended, after everything opaque. `RangeError` unless the
     * layer is 0 to 63 and the opacity between 0 and 1.
     * @param {number} layer
     * @param {number} opacity
     */
    set_geometry_layer_opacity(layer, opacity) {
        const ret = wasm.wgpurenderer_set_geometry_layer_opacity(this.__wbg_ptr, layer, opacity);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::set_geometry_layer_visible`: shows or hides layer `layer`
     * (shown by default). Its chunks are kept and updated while it is hidden.
     * `RangeError` unless it is 0 to 63.
     * @param {number} layer
     * @param {boolean} visible
     */
    set_geometry_layer_visible(layer, visible) {
        const ret = wasm.wgpurenderer_set_geometry_layer_visible(this.__wbg_ptr, layer, visible);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_asset`: replaces the geometry of the asset
     * `instance_id` belongs to with a copy of `mesh`. Instance ids,
     * transforms, colors, opacity, visibility and textures stay. `RangeError`
     * for an id that was never returned by `upload_asset` or whose asset was
     * removed, and for a mesh that does not fit into the largest buffer of the
     * GPU.
     * @param {number} instance_id
     * @param {Mesh} mesh
     */
    update_asset(instance_id, mesh) {
        _assertClass(mesh, Mesh);
        const ret = wasm.wgpurenderer_update_asset(this.__wbg_ptr, instance_id, mesh.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_billboards`: replaces the description of a set, with
     * any number of billboards, checked as by `create_billboards`.
     * `RangeError` for an id that is not a set of billboards (any more) too.
     * @param {number} id
     * @param {BillboardsDescription} description
     */
    update_billboards(id, description) {
        const ret = wasm.wgpurenderer_update_billboards(this.__wbg_ptr, id, description);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_geometry`: replaces the triangles of every chunk in
     * `delta`, which can not be used afterwards. `RangeError`, with nothing
     * changed and the delta not taken, when the chunks would not fit into the
     * largest buffer of the GPU.
     * @param {GeometryDelta} delta
     */
    update_geometry(delta) {
        _assertClass(delta, GeometryDelta);
        const ret = wasm.wgpurenderer_update_geometry(this.__wbg_ptr, delta.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_geometry_layer`: like `update_geometry` for geometry
     * layer `layer`, which keeps chunks of its own. Layers are numbered 0 to
     * 63, `RangeError` beyond and, as `update_geometry`, when the chunks do
     * not fit (the delta is not taken then).
     * @param {number} layer
     * @param {GeometryDelta} delta
     */
    update_geometry_layer(layer, delta) {
        _assertClass(delta, GeometryDelta);
        const ret = wasm.wgpurenderer_update_geometry_layer(this.__wbg_ptr, layer, delta.__wbg_ptr);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_grid`: replaces the description of a grid, checked
     * as by `create_grid`. `RangeError` for an id that is not a grid (any
     * more) too.
     * @param {number} grid_id
     * @param {GridDescription} description
     */
    update_grid(grid_id, description) {
        const ret = wasm.wgpurenderer_update_grid(this.__wbg_ptr, grid_id, description);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_line_strip`: replaces the description of a strip,
     * checked as by `create_line_strip`. `RangeError` for an id that is not
     * a strip (any more) too.
     * @param {number} id
     * @param {LineDescription} description
     */
    update_line_strip(id, description) {
        const ret = wasm.wgpurenderer_update_line_strip(this.__wbg_ptr, id, description);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_markers`: replaces the description of a set, with any
     * number of markers, checked as by `create_markers`. `RangeError` for an
     * id that is not a set of markers (any more) too.
     * @param {number} id
     * @param {MarkersDescription} description
     */
    update_markers(id, description) {
        const ret = wasm.wgpurenderer_update_markers(this.__wbg_ptr, id, description);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::update_texture`: replaces the pixels of a texture, `rgba` as
     * for `upload_texture` and as large. `RangeError` for another number of
     * bytes and for a texture that does not exist or was removed.
     * @param {number} texture_id
     * @param {Uint8Array | Uint8ClampedArray} rgba
     */
    update_texture(texture_id, rgba) {
        const ret = wasm.wgpurenderer_update_texture(this.__wbg_ptr, texture_id, rgba);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * `Renderer::upload_asset`: uploads a copy of `mesh` with `instances`
     * instances and returns their ids. Instances start visible, with the
     * identity transform. Ids count up from 0 over all uploads and are never
     * reused. `RangeError` for more triangles or instances than fit into the
     * largest buffer of the GPU.
     * @param {Mesh} mesh
     * @param {number} instances
     * @returns {number[]}
     */
    upload_asset(mesh, instances) {
        _assertClass(mesh, Mesh);
        const ret = wasm.wgpurenderer_upload_asset(this.__wbg_ptr, mesh.__wbg_ptr, instances);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return takeFromExternrefTable0(ret[0]);
    }
    /**
     * `Renderer::upload_texture`: uploads a texture of `width` by `height`
     * pixels of 8 bit sRGB RGBA, rows from the top, and returns its id. `rgba`
     * is a `Uint8Array` or a `Uint8ClampedArray` (the data of an `ImageData`)
     * of `width * height * 4` bytes. Ids count up from 1 and are not reused.
     * `RangeError` (and nothing is uploaded) for a side that is 0 or longer
     * than the device takes (8192) and for another number of bytes.
     * @param {number} width
     * @param {number} height
     * @param {Uint8Array | Uint8ClampedArray} rgba
     * @returns {number}
     */
    upload_texture(width, height, rgba) {
        const ret = wasm.wgpurenderer_upload_texture(this.__wbg_ptr, width, height, rgba);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0];
    }
}
if (Symbol.dispose) WgpuRenderer.prototype[Symbol.dispose] = WgpuRenderer.prototype.free;

/**
 * `renderer::WgpuAcceleratedConfiguration`: the frame size in pixels, the
 * opaque sRGB background color (components between 0 and 1), the distance
 * along the camera's forward axis over which the voxel colormap runs once
 * and the terrain's coloring.
 */
export class WgpuRendererConfiguration {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WgpuRendererConfigurationFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wgpurendererconfiguration_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get color_depth_range() {
        const ret = wasm.__wbg_get_wgpurendererconfiguration_color_depth_range(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {number}
     */
    get height() {
        const ret = wasm.__wbg_get_wgpurendererconfiguration_height(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @returns {number}
     */
    get width() {
        const ret = wasm.__wbg_get_wgpurendererconfiguration_width(this.__wbg_ptr);
        return ret >>> 0;
    }
    /**
     * @param {number} arg0
     */
    set color_depth_range(arg0) {
        wasm.__wbg_set_wgpurendererconfiguration_color_depth_range(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set height(arg0) {
        wasm.__wbg_set_wgpurendererconfiguration_height(this.__wbg_ptr, arg0);
    }
    /**
     * @param {number} arg0
     */
    set width(arg0) {
        wasm.__wbg_set_wgpurendererconfiguration_width(this.__wbg_ptr, arg0);
    }
    /**
     * @returns {Vec3}
     */
    get background_color() {
        const ret = wasm.wgpurendererconfiguration_background_color(this.__wbg_ptr);
        return ret;
    }
    /**
     * Without them the background is black, the depth range 50 and the
     * terrain colored by depth.
     * @param {number} width
     * @param {number} height
     * @param {Vec3} [background_color]
     * @param {number} [color_depth_range]
     * @param {TerrainColoring} [terrain_coloring]
     */
    constructor(width, height, background_color, color_depth_range, terrain_coloring) {
        const val1 = +width;
        const val2 = +height;
        const ret = wasm.wgpurendererconfiguration_new(val1, val2, isLikeNone(background_color) ? 0 : addToExternrefTable0(background_color), isLikeNone(color_depth_range) ? 0 : addToExternrefTable0(color_depth_range), isLikeNone(terrain_coloring) ? 0 : addToExternrefTable0(terrain_coloring));
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WgpuRendererConfigurationFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {Vec3} background_color
     */
    set background_color(background_color) {
        const ret = wasm.wgpurendererconfiguration_set_background_color(this.__wbg_ptr, background_color);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {TerrainColoring} coloring
     */
    set terrain_coloring(coloring) {
        const ret = wasm.wgpurendererconfiguration_set_terrain_coloring(this.__wbg_ptr, coloring);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @returns {Required<TerrainColoring>}
     */
    get terrain_coloring() {
        const ret = wasm.wgpurendererconfiguration_terrain_coloring(this.__wbg_ptr);
        return ret;
    }
}
if (Symbol.dispose) WgpuRendererConfiguration.prototype[Symbol.dispose] = WgpuRendererConfiguration.prototype.free;
function __wbg_get_imports() {
    const import0 = {
        __proto__: null,
        __wbg_Error_208446807d0d1e30: function(arg0, arg1) {
            const ret = Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_Window_2805651c516cb7aa: function(arg0) {
            const ret = arg0.Window;
            return ret;
        },
        __wbg_WorkerGlobalScope_174390815d0a4893: function(arg0) {
            const ret = arg0.WorkerGlobalScope;
            return ret;
        },
        __wbg___wbindgen_boolean_get_4f1baf9a00be3c74: function(arg0) {
            const v = arg0;
            const ret = typeof(v) === 'boolean' ? v : undefined;
            return isLikeNone(ret) ? 0xFFFFFF : ret ? 1 : 0;
        },
        __wbg___wbindgen_debug_string_f249a2a76caa9a55: function(arg0, arg1) {
            const ret = debugString(arg1);
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_is_function_741ff2bb612836f5: function(arg0) {
            const ret = typeof(arg0) === 'function';
            return ret;
        },
        __wbg___wbindgen_is_null_c22311b1cc228e3a: function(arg0) {
            const ret = arg0 === null;
            return ret;
        },
        __wbg___wbindgen_is_object_8b968c3ab8e96595: function(arg0) {
            const val = arg0;
            const ret = typeof(val) === 'object' && val !== null;
            return ret;
        },
        __wbg___wbindgen_is_string_fc456fee5d3317de: function(arg0) {
            const ret = typeof(arg0) === 'string';
            return ret;
        },
        __wbg___wbindgen_is_undefined_be5b34249ff1fc15: function(arg0) {
            const ret = arg0 === undefined;
            return ret;
        },
        __wbg___wbindgen_number_get_934b640d0889af78: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'number' ? obj : undefined;
            getDataViewMemory0().setFloat64((arg0 >>> 0) + 8 * 1, isLikeNone(ret) ? 0 : ret, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, !isLikeNone(ret), true);
        },
        __wbg___wbindgen_string_get_7ce8eee7fd327545: function(arg0, arg1) {
            const obj = arg1;
            const ret = typeof(obj) === 'string' ? obj : undefined;
            var ptr1 = isLikeNone(ret) ? 0 : passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            var len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg___wbindgen_throw_4c88d8bf264fd984: function(arg0, arg1) {
            throw new Error(getStringFromWasm0(arg0, arg1));
        },
        __wbg___wbindgen_typeof_ee4990276e02f607: function(arg0) {
            const ret = typeof arg0;
            return ret;
        },
        __wbg__wbg_cb_unref_09736879a3f67559: function(arg0) {
            arg0._wbg_cb_unref();
        },
        __wbg_beginRenderPass_597e3973321fd369: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.beginRenderPass(arg1);
            return ret;
        }, arguments); },
        __wbg_buffer_773be2267a7c73bc: function(arg0) {
            const ret = arg0.buffer;
            return ret;
        },
        __wbg_byteOffset_cabcfd37fd37e947: function(arg0) {
            const ret = arg0.byteOffset;
            return ret;
        },
        __wbg_call_a410eb4b59ed5965: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.call(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_configure_8e04ab1a867d31e1: function() { return handleError(function (arg0, arg1) {
            arg0.configure(arg1);
        }, arguments); },
        __wbg_copyBufferToBuffer_0c93ff5b22a585e9: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5) {
            arg0.copyBufferToBuffer(arg1, arg2, arg3, arg4, arg5);
        }, arguments); },
        __wbg_copyBufferToBuffer_d04fe4341d6e0f6a: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4) {
            arg0.copyBufferToBuffer(arg1, arg2, arg3, arg4);
        }, arguments); },
        __wbg_copyTextureToBuffer_2a1eda98bb347f8c: function() { return handleError(function (arg0, arg1, arg2, arg3) {
            arg0.copyTextureToBuffer(arg1, arg2, arg3);
        }, arguments); },
        __wbg_createBindGroupLayout_5699617270d84042: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.createBindGroupLayout(arg1);
            return ret;
        }, arguments); },
        __wbg_createBindGroup_f539b26ca341308f: function(arg0, arg1) {
            const ret = arg0.createBindGroup(arg1);
            return ret;
        },
        __wbg_createBuffer_b8c5b520d2c822b8: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.createBuffer(arg1);
            return ret;
        }, arguments); },
        __wbg_createCommandEncoder_3352d1ffc36c6fc0: function(arg0, arg1) {
            const ret = arg0.createCommandEncoder(arg1);
            return ret;
        },
        __wbg_createPipelineLayout_6eab52c327118937: function(arg0, arg1) {
            const ret = arg0.createPipelineLayout(arg1);
            return ret;
        },
        __wbg_createRenderPipeline_58390ba302107691: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.createRenderPipeline(arg1);
            return ret;
        }, arguments); },
        __wbg_createSampler_9bd91d7e928c0060: function(arg0, arg1) {
            const ret = arg0.createSampler(arg1);
            return ret;
        },
        __wbg_createShaderModule_cefa51336cb288ae: function(arg0, arg1) {
            const ret = arg0.createShaderModule(arg1);
            return ret;
        },
        __wbg_createTexture_2c95e64f50008aea: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.createTexture(arg1);
            return ret;
        }, arguments); },
        __wbg_createView_96e5e405cc3c01e8: function() { return handleError(function (arg0, arg1) {
            const ret = arg0.createView(arg1);
            return ret;
        }, arguments); },
        __wbg_destroy_249478e98a7943d5: function(arg0) {
            arg0.destroy();
        },
        __wbg_destroy_637537007d9eaa44: function(arg0) {
            arg0.destroy();
        },
        __wbg_document_3b5c3071b43e97ee: function(arg0) {
            const ret = arg0.document;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_drawIndirect_269c8a4880a070c8: function(arg0, arg1, arg2) {
            arg0.drawIndirect(arg1, arg2);
        },
        __wbg_draw_086a9578fc9898c2: function(arg0, arg1, arg2, arg3, arg4) {
            arg0.draw(arg1 >>> 0, arg2 >>> 0, arg3 >>> 0, arg4 >>> 0);
        },
        __wbg_end_b57473834b877409: function(arg0) {
            arg0.end();
        },
        __wbg_entries_54196278ac45dd71: function(arg0) {
            const ret = arg0.entries();
            return ret;
        },
        __wbg_entries_7bb1459bd9b5c2b9: function(arg0) {
            const ret = Object.entries(arg0);
            return ret;
        },
        __wbg_finish_09ec094c10f41e7b: function(arg0) {
            const ret = arg0.finish();
            return ret;
        },
        __wbg_finish_ec1c191f66a895b1: function(arg0, arg1) {
            const ret = arg0.finish(arg1);
            return ret;
        },
        __wbg_fromEntries_d7c8cd4202f2bba8: function() { return handleError(function (arg0) {
            const ret = Object.fromEntries(arg0);
            return ret;
        }, arguments); },
        __wbg_from_eac91875c8a5ffa4: function(arg0) {
            const ret = Array.from(arg0);
            return ret;
        },
        __wbg_getContext_1938edb9a972f63d: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.getContext(getStringFromWasm0(arg1, arg2));
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        }, arguments); },
        __wbg_getContext_d93f904b714852ae: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.getContext(getStringFromWasm0(arg1, arg2));
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        }, arguments); },
        __wbg_getCurrentTexture_c3b1727224d7f6e6: function() { return handleError(function (arg0) {
            const ret = arg0.getCurrentTexture();
            return ret;
        }, arguments); },
        __wbg_getMappedRange_28e816a763520e01: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.getMappedRange(arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_getPreferredCanvasFormat_0ef5034c8902201b: function(arg0) {
            const ret = arg0.getPreferredCanvasFormat();
            return (__wbindgen_enum_GpuTextureFormat.indexOf(ret) + 1 || 102) - 1;
        },
        __wbg_get_0c55869fe53c7d14: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_get_2080c49015e35254: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1);
            return ret;
        }, arguments); },
        __wbg_get_bb8b6b35041e00c9: function() { return handleError(function (arg0, arg1) {
            const ret = Reflect.get(arg0, arg1 >>> 0);
            return ret;
        }, arguments); },
        __wbg_get_d7176cfb76d71114: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_get_unchecked_e6325ad374eff861: function(arg0, arg1) {
            const ret = arg0[arg1 >>> 0];
            return ret;
        },
        __wbg_gpu_514705c6dd1f0dab: function(arg0) {
            const ret = arg0.gpu;
            return ret;
        },
        __wbg_instanceof_ArrayBuffer_12cdaa4161423e6b: function(arg0) {
            let result;
            try {
                result = arg0 instanceof ArrayBuffer;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_BigUint64Array_b7138a187432f337: function(arg0) {
            let result;
            try {
                result = arg0 instanceof BigUint64Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Float32Array_94718abab7dc1d7f: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Float32Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_HtmlCanvasElement_89f280683e987b9e: function(arg0) {
            let result;
            try {
                result = arg0 instanceof HTMLCanvasElement;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Map_0b4fc8b62e73f163: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Map;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_OffscreenCanvas_fcf6ec01367f54ec: function(arg0) {
            let result;
            try {
                result = arg0 instanceof OffscreenCanvas;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Uint8Array_d7aeb0dcb3108fea: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint8Array;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Uint8ClampedArray_9fe0171273992aa0: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Uint8ClampedArray;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_instanceof_Window_5cf453f5639aa1a2: function(arg0) {
            let result;
            try {
                result = arg0 instanceof Window;
            } catch (_) {
                result = false;
            }
            const ret = result;
            return ret;
        },
        __wbg_isArray_bcf1376d0d732d08: function(arg0) {
            const ret = Array.isArray(arg0);
            return ret;
        },
        __wbg_label_fceb40a43a358e62: function(arg0, arg1) {
            const ret = arg1.label;
            const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 1, len1, true);
            getDataViewMemory0().setInt32((arg0 >>> 0) + 4 * 0, ptr1, true);
        },
        __wbg_length_186163212ffe79c3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_1e6e6766bd656de2: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_6e9d2869242cabf3: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_b03a0fabb109b1e9: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_length_f44a8927f9058599: function(arg0) {
            const ret = arg0.length;
            return ret;
        },
        __wbg_limits_4e444eb8c2e61c45: function(arg0) {
            const ret = arg0.limits;
            return ret;
        },
        __wbg_limits_98515cc885d709ef: function(arg0) {
            const ret = arg0.limits;
            return ret;
        },
        __wbg_mapAsync_b0597127f5037286: function(arg0, arg1, arg2, arg3) {
            const ret = arg0.mapAsync(arg1 >>> 0, arg2, arg3);
            return ret;
        },
        __wbg_maxBindGroupsPlusVertexBuffers_1face4afb5363937: function(arg0) {
            const ret = arg0.maxBindGroupsPlusVertexBuffers;
            return ret;
        },
        __wbg_maxBindGroups_a0b7e55762f095b9: function(arg0) {
            const ret = arg0.maxBindGroups;
            return ret;
        },
        __wbg_maxBindingsPerBindGroup_ec9067be38d6ec72: function(arg0) {
            const ret = arg0.maxBindingsPerBindGroup;
            return ret;
        },
        __wbg_maxBufferSize_a9ce15e541c64cd2: function(arg0) {
            const ret = arg0.maxBufferSize;
            return ret;
        },
        __wbg_maxColorAttachmentBytesPerSample_44089e129e1a2a1d: function(arg0) {
            const ret = arg0.maxColorAttachmentBytesPerSample;
            return ret;
        },
        __wbg_maxColorAttachments_6bd8156394ba618c: function(arg0) {
            const ret = arg0.maxColorAttachments;
            return ret;
        },
        __wbg_maxComputeInvocationsPerWorkgroup_7b086f15ef868934: function(arg0) {
            const ret = arg0.maxComputeInvocationsPerWorkgroup;
            return ret;
        },
        __wbg_maxComputeWorkgroupSizeX_8bbe505e0ac8dc18: function(arg0) {
            const ret = arg0.maxComputeWorkgroupSizeX;
            return ret;
        },
        __wbg_maxComputeWorkgroupSizeY_7228ed3935eecc31: function(arg0) {
            const ret = arg0.maxComputeWorkgroupSizeY;
            return ret;
        },
        __wbg_maxComputeWorkgroupSizeZ_6092b56a967f6f8d: function(arg0) {
            const ret = arg0.maxComputeWorkgroupSizeZ;
            return ret;
        },
        __wbg_maxComputeWorkgroupStorageSize_4773e3bd3936df36: function(arg0) {
            const ret = arg0.maxComputeWorkgroupStorageSize;
            return ret;
        },
        __wbg_maxComputeWorkgroupsPerDimension_79222bf8e8a90fbd: function(arg0) {
            const ret = arg0.maxComputeWorkgroupsPerDimension;
            return ret;
        },
        __wbg_maxDynamicStorageBuffersPerPipelineLayout_3ab5762b1b2c7fc2: function(arg0) {
            const ret = arg0.maxDynamicStorageBuffersPerPipelineLayout;
            return ret;
        },
        __wbg_maxDynamicUniformBuffersPerPipelineLayout_722da31d0de1c256: function(arg0) {
            const ret = arg0.maxDynamicUniformBuffersPerPipelineLayout;
            return ret;
        },
        __wbg_maxInterStageShaderVariables_821096d4b3020715: function(arg0) {
            const ret = arg0.maxInterStageShaderVariables;
            return ret;
        },
        __wbg_maxSampledTexturesPerShaderStage_c6aea9e05c0a02ca: function(arg0) {
            const ret = arg0.maxSampledTexturesPerShaderStage;
            return ret;
        },
        __wbg_maxSamplersPerShaderStage_3aa30f6c002d3a99: function(arg0) {
            const ret = arg0.maxSamplersPerShaderStage;
            return ret;
        },
        __wbg_maxStorageBufferBindingSize_84a2c2433627fca2: function(arg0) {
            const ret = arg0.maxStorageBufferBindingSize;
            return ret;
        },
        __wbg_maxStorageBuffersPerShaderStage_25b96748df28dc20: function(arg0) {
            const ret = arg0.maxStorageBuffersPerShaderStage;
            return ret;
        },
        __wbg_maxStorageTexturesPerShaderStage_53ed734f26e6c1ad: function(arg0) {
            const ret = arg0.maxStorageTexturesPerShaderStage;
            return ret;
        },
        __wbg_maxTextureArrayLayers_9ec487f1ce102992: function(arg0) {
            const ret = arg0.maxTextureArrayLayers;
            return ret;
        },
        __wbg_maxTextureDimension1D_faef91b2e9fa6740: function(arg0) {
            const ret = arg0.maxTextureDimension1D;
            return ret;
        },
        __wbg_maxTextureDimension2D_3a923eb2df4d9124: function(arg0) {
            const ret = arg0.maxTextureDimension2D;
            return ret;
        },
        __wbg_maxTextureDimension3D_943321fe5945464e: function(arg0) {
            const ret = arg0.maxTextureDimension3D;
            return ret;
        },
        __wbg_maxUniformBufferBindingSize_21e89ff761d576db: function(arg0) {
            const ret = arg0.maxUniformBufferBindingSize;
            return ret;
        },
        __wbg_maxUniformBuffersPerShaderStage_19a0bfb0189f7254: function(arg0) {
            const ret = arg0.maxUniformBuffersPerShaderStage;
            return ret;
        },
        __wbg_maxVertexAttributes_49aef6c51d07a280: function(arg0) {
            const ret = arg0.maxVertexAttributes;
            return ret;
        },
        __wbg_maxVertexBufferArrayStride_f68c4029e6f047ec: function(arg0) {
            const ret = arg0.maxVertexBufferArrayStride;
            return ret;
        },
        __wbg_maxVertexBuffers_ce9f15a623f9aac7: function(arg0) {
            const ret = arg0.maxVertexBuffers;
            return ret;
        },
        __wbg_minStorageBufferOffsetAlignment_529f1f52e61188fc: function(arg0) {
            const ret = arg0.minStorageBufferOffsetAlignment;
            return ret;
        },
        __wbg_minUniformBufferOffsetAlignment_519e26287e1996a3: function(arg0) {
            const ret = arg0.minUniformBufferOffsetAlignment;
            return ret;
        },
        __wbg_navigator_9641ab32fa612dd1: function(arg0) {
            const ret = arg0.navigator;
            return ret;
        },
        __wbg_navigator_c17f443a6fe5d38d: function(arg0) {
            const ret = arg0.navigator;
            return ret;
        },
        __wbg_new_13de428334042d26: function(arg0) {
            const ret = new Uint8Array(arg0);
            return ret;
        },
        __wbg_new_2bfd0f45e60518b1: function() { return handleError(function (arg0, arg1) {
            const ret = new OffscreenCanvas(arg0 >>> 0, arg1 >>> 0);
            return ret;
        }, arguments); },
        __wbg_new_37eb45aaf5eeb820: function() {
            const ret = new Array();
            return ret;
        },
        __wbg_new_4416a2fe2fac9c65: function(arg0, arg1) {
            const ret = new TypeError(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_787b9fb330d55d78: function(arg0, arg1) {
            const ret = new Error(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_8a1847cd91d0d7fb: function(arg0, arg1) {
            const ret = new RangeError(getStringFromWasm0(arg0, arg1));
            return ret;
        },
        __wbg_new_cd4348290afae586: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_typed_6b60b99917da27d6: function() {
            const ret = new Object();
            return ret;
        },
        __wbg_new_typed_e09da9dae6ee5935: function(arg0, arg1) {
            try {
                var state0 = {a: arg0, b: arg1};
                var cb0 = (arg0, arg1) => {
                    const a = state0.a;
                    state0.a = 0;
                    try {
                        return wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___js_sys_6759326dcdcaa2e5___Function_fn_wasm_bindgen_f46a8e7005748a90___JsValue_____wasm_bindgen_f46a8e7005748a90___sys__Undefined___js_sys_6759326dcdcaa2e5___Function_fn_wasm_bindgen_f46a8e7005748a90___JsValue_____wasm_bindgen_f46a8e7005748a90___sys__Undefined_______true_(a, state0.b, arg0, arg1);
                    } finally {
                        state0.a = a;
                    }
                };
                const ret = new Promise(cb0);
                return ret;
            } finally {
                state0.a = 0;
            }
        },
        __wbg_new_with_byte_offset_and_length_3cd32055a417f095: function(arg0, arg1, arg2) {
            const ret = new Uint8Array(arg0, arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_of_e7ea0fcd535c1444: function(arg0, arg1) {
            const ret = Array.of(arg0, arg1);
            return ret;
        },
        __wbg_onSubmittedWorkDone_1190213cee1ecf7e: function(arg0) {
            const ret = arg0.onSubmittedWorkDone();
            return ret;
        },
        __wbg_prototypesetcall_13162965d1fe7aa3: function(arg0, arg1, arg2) {
            Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_prototypesetcall_22b1bb88c4ec5c5a: function(arg0, arg1, arg2) {
            Float32Array.prototype.set.call(getArrayF32FromWasm0(arg0, arg1), arg2);
        },
        __wbg_prototypesetcall_991a3d9a5b981243: function(arg0, arg1, arg2) {
            BigUint64Array.prototype.set.call(getArrayU64FromWasm0(arg0, arg1), arg2);
        },
        __wbg_prototypesetcall_e760fe902661189e: function(arg0, arg1, arg2) {
            Uint8ClampedArray.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
        },
        __wbg_push_c9f4893fc209f768: function(arg0, arg1) {
            const ret = arg0.push(arg1);
            return ret;
        },
        __wbg_querySelectorAll_6c1bd81d448fb480: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = arg0.querySelectorAll(getStringFromWasm0(arg1, arg2));
            return ret;
        }, arguments); },
        __wbg_queueMicrotask_1e8503a8a690f0a3: function(arg0) {
            const ret = arg0.queueMicrotask;
            return ret;
        },
        __wbg_queueMicrotask_4a1a4d8dd332373b: function(arg0) {
            queueMicrotask(arg0);
        },
        __wbg_queue_e250e2ebc49b39e0: function(arg0) {
            const ret = arg0.queue;
            return ret;
        },
        __wbg_reject_334b730b3c00849b: function(arg0) {
            const ret = Promise.reject(arg0);
            return ret;
        },
        __wbg_requestAdapter_a539af006419f2e9: function(arg0, arg1) {
            const ret = arg0.requestAdapter(arg1);
            return ret;
        },
        __wbg_requestDevice_5cb8a582e55d08cb: function(arg0, arg1) {
            const ret = arg0.requestDevice(arg1);
            return ret;
        },
        __wbg_resolve_dbf78ab4942478b0: function(arg0) {
            const ret = Promise.resolve(arg0);
            return ret;
        },
        __wbg_setBindGroup_418c3e0eb6943ce0: function(arg0, arg1, arg2) {
            arg0.setBindGroup(arg1 >>> 0, arg2);
        },
        __wbg_setBindGroup_82d014e8f799f053: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5, arg6) {
            arg0.setBindGroup(arg1 >>> 0, arg2, getArrayU32FromWasm0(arg3, arg4), arg5, arg6 >>> 0);
        }, arguments); },
        __wbg_setPipeline_b6f981027e02cd16: function(arg0, arg1) {
            arg0.setPipeline(arg1);
        },
        __wbg_setVertexBuffer_6db3b60e99280744: function(arg0, arg1, arg2, arg3) {
            arg0.setVertexBuffer(arg1 >>> 0, arg2, arg3);
        },
        __wbg_setVertexBuffer_cbf4ca1627c02f4c: function(arg0, arg1, arg2, arg3, arg4) {
            arg0.setVertexBuffer(arg1 >>> 0, arg2, arg3, arg4);
        },
        __wbg_set_118fefd528ab0a79: function(arg0, arg1, arg2) {
            arg0.set(arg1, arg2 >>> 0);
        },
        __wbg_set_2793479888329cb6: function() { return handleError(function (arg0, arg1, arg2) {
            const ret = Reflect.set(arg0, arg1, arg2);
            return ret;
        }, arguments); },
        __wbg_set_a_1c94f1413a06c773: function(arg0, arg1) {
            arg0.a = arg1;
        },
        __wbg_set_access_b0a6fbebfbe53242: function(arg0, arg1) {
            arg0.access = __wbindgen_enum_GpuStorageTextureAccess[arg1];
        },
        __wbg_set_address_mode_u_a39aefdf030758ae: function(arg0, arg1) {
            arg0.addressModeU = __wbindgen_enum_GpuAddressMode[arg1];
        },
        __wbg_set_address_mode_v_999ec6ed4d587e8c: function(arg0, arg1) {
            arg0.addressModeV = __wbindgen_enum_GpuAddressMode[arg1];
        },
        __wbg_set_address_mode_w_a936c884ccf08234: function(arg0, arg1) {
            arg0.addressModeW = __wbindgen_enum_GpuAddressMode[arg1];
        },
        __wbg_set_alpha_84214d12347c6647: function(arg0, arg1) {
            arg0.alpha = arg1;
        },
        __wbg_set_alpha_mode_278c6649365aff36: function(arg0, arg1) {
            arg0.alphaMode = __wbindgen_enum_GpuCanvasAlphaMode[arg1];
        },
        __wbg_set_alpha_to_coverage_enabled_1e879520cab4bb05: function(arg0, arg1) {
            arg0.alphaToCoverageEnabled = arg1 !== 0;
        },
        __wbg_set_array_layer_count_bd7a074559a0abaa: function(arg0, arg1) {
            arg0.arrayLayerCount = arg1 >>> 0;
        },
        __wbg_set_array_stride_f64_b132c6a79afeae43: function(arg0, arg1) {
            arg0.arrayStride = arg1;
        },
        __wbg_set_aspect_3b0dceed92671cc1: function(arg0, arg1) {
            arg0.aspect = __wbindgen_enum_GpuTextureAspect[arg1];
        },
        __wbg_set_aspect_8c866a3891032753: function(arg0, arg1) {
            arg0.aspect = __wbindgen_enum_GpuTextureAspect[arg1];
        },
        __wbg_set_attributes_67bbc44b08e038d6: function(arg0, arg1, arg2) {
            arg0.attributes = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_b_a93bcfdd1c29a0bd: function(arg0, arg1) {
            arg0.b = arg1;
        },
        __wbg_set_base_array_layer_e745f84c2e5437e2: function(arg0, arg1) {
            arg0.baseArrayLayer = arg1 >>> 0;
        },
        __wbg_set_base_mip_level_fe08854fab09de85: function(arg0, arg1) {
            arg0.baseMipLevel = arg1 >>> 0;
        },
        __wbg_set_beginning_of_pass_write_index_a13b608f19d6a2f0: function(arg0, arg1) {
            arg0.beginningOfPassWriteIndex = arg1 >>> 0;
        },
        __wbg_set_bind_group_layouts_383f681565a30d8a: function(arg0, arg1, arg2) {
            arg0.bindGroupLayouts = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_binding_bd7d6b01bb08823a: function(arg0, arg1) {
            arg0.binding = arg1 >>> 0;
        },
        __wbg_set_binding_dbed4a234264971a: function(arg0, arg1) {
            arg0.binding = arg1 >>> 0;
        },
        __wbg_set_blend_1f3e5b36f9c246cb: function(arg0, arg1) {
            arg0.blend = arg1;
        },
        __wbg_set_buffer_292fb3c30928dc50: function(arg0, arg1) {
            arg0.buffer = arg1;
        },
        __wbg_set_buffer_76841cdbff393f1d: function(arg0, arg1) {
            arg0.buffer = arg1;
        },
        __wbg_set_buffer_91f4e8e05066c37a: function(arg0, arg1) {
            arg0.buffer = arg1;
        },
        __wbg_set_buffers_47665c552e27672c: function(arg0, arg1, arg2) {
            arg0.buffers = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_bytes_per_row_4ef9c2c51932b041: function(arg0, arg1) {
            arg0.bytesPerRow = arg1 >>> 0;
        },
        __wbg_set_bytes_per_row_75441352f606ebc8: function(arg0, arg1) {
            arg0.bytesPerRow = arg1 >>> 0;
        },
        __wbg_set_clear_value_gpu_color_dict_303e0009591e5d26: function(arg0, arg1) {
            arg0.clearValue = arg1;
        },
        __wbg_set_code_130aebc49c4cadd3: function(arg0, arg1, arg2) {
            arg0.code = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_color_6d2de56a2224ec57: function(arg0, arg1) {
            arg0.color = arg1;
        },
        __wbg_set_color_attachments_e83f79badceda8b4: function(arg0, arg1, arg2) {
            arg0.colorAttachments = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_compare_159af15eb77dbcd2: function(arg0, arg1) {
            arg0.compare = __wbindgen_enum_GpuCompareFunction[arg1];
        },
        __wbg_set_compare_4db27ced1edc0322: function(arg0, arg1) {
            arg0.compare = __wbindgen_enum_GpuCompareFunction[arg1];
        },
        __wbg_set_count_4d1e9559a7f1b993: function(arg0, arg1) {
            arg0.count = arg1 >>> 0;
        },
        __wbg_set_cull_mode_31293d13bc064271: function(arg0, arg1) {
            arg0.cullMode = __wbindgen_enum_GpuCullMode[arg1];
        },
        __wbg_set_depth_bias_b30728f3ab3f643e: function(arg0, arg1) {
            arg0.depthBias = arg1;
        },
        __wbg_set_depth_bias_clamp_5b58fd4819283038: function(arg0, arg1) {
            arg0.depthBiasClamp = arg1;
        },
        __wbg_set_depth_bias_slope_scale_8b8b20db6b43c43b: function(arg0, arg1) {
            arg0.depthBiasSlopeScale = arg1;
        },
        __wbg_set_depth_clear_value_1165941523836019: function(arg0, arg1) {
            arg0.depthClearValue = arg1;
        },
        __wbg_set_depth_compare_81dd71de7e433cc2: function(arg0, arg1) {
            arg0.depthCompare = __wbindgen_enum_GpuCompareFunction[arg1];
        },
        __wbg_set_depth_fail_op_ddf822c573cdf0c1: function(arg0, arg1) {
            arg0.depthFailOp = __wbindgen_enum_GpuStencilOperation[arg1];
        },
        __wbg_set_depth_load_op_ca270acab0c1ca69: function(arg0, arg1) {
            arg0.depthLoadOp = __wbindgen_enum_GpuLoadOp[arg1];
        },
        __wbg_set_depth_or_array_layers_e59f3988a095ccac: function(arg0, arg1) {
            arg0.depthOrArrayLayers = arg1 >>> 0;
        },
        __wbg_set_depth_read_only_49ca399f98b97955: function(arg0, arg1) {
            arg0.depthReadOnly = arg1 !== 0;
        },
        __wbg_set_depth_stencil_41e94739225cb2c3: function(arg0, arg1) {
            arg0.depthStencil = arg1;
        },
        __wbg_set_depth_stencil_attachment_36ce3695dfcb6b85: function(arg0, arg1) {
            arg0.depthStencilAttachment = arg1;
        },
        __wbg_set_depth_store_op_6cd6bdde49f9050d: function(arg0, arg1) {
            arg0.depthStoreOp = __wbindgen_enum_GpuStoreOp[arg1];
        },
        __wbg_set_depth_write_enabled_4b5da11c77fbdab7: function(arg0, arg1) {
            arg0.depthWriteEnabled = arg1 !== 0;
        },
        __wbg_set_device_1940fd5f9e2a7fee: function(arg0, arg1) {
            arg0.device = arg1;
        },
        __wbg_set_dimension_88d0c9f16bb079fb: function(arg0, arg1) {
            arg0.dimension = __wbindgen_enum_GpuTextureDimension[arg1];
        },
        __wbg_set_dimension_bab9530fa3e311d8: function(arg0, arg1) {
            arg0.dimension = __wbindgen_enum_GpuTextureViewDimension[arg1];
        },
        __wbg_set_dst_factor_80c13f29a3e117cb: function(arg0, arg1) {
            arg0.dstFactor = __wbindgen_enum_GpuBlendFactor[arg1];
        },
        __wbg_set_end_of_pass_write_index_793fcfe3141dc357: function(arg0, arg1) {
            arg0.endOfPassWriteIndex = arg1 >>> 0;
        },
        __wbg_set_entries_552f52b2aa3b346d: function(arg0, arg1, arg2) {
            arg0.entries = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_entries_d9929dbfa2aaa9a7: function(arg0, arg1, arg2) {
            arg0.entries = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_entry_point_0eacf7b26b3637b0: function(arg0, arg1, arg2) {
            arg0.entryPoint = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_entry_point_bb3692db4a6065d0: function(arg0, arg1, arg2) {
            arg0.entryPoint = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_external_texture_1bef5ba626275d0a: function(arg0, arg1) {
            arg0.externalTexture = arg1;
        },
        __wbg_set_fail_op_739cc3815d38c95f: function(arg0, arg1) {
            arg0.failOp = __wbindgen_enum_GpuStencilOperation[arg1];
        },
        __wbg_set_feb3714f475485ba: function(arg0, arg1, arg2) {
            arg0.set(getArrayU8FromWasm0(arg1, arg2));
        },
        __wbg_set_format_1119b9930bd324e1: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_format_443ea19e2d25a1e2: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_format_459792306baadae5: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_format_46b1c6b3acc10b24: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_format_5a62f31a4690f935: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuVertexFormat[arg1];
        },
        __wbg_set_format_efec4f7d9471ddbb: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_format_fd579d96fa4e468c: function(arg0, arg1) {
            arg0.format = __wbindgen_enum_GpuTextureFormat[arg1];
        },
        __wbg_set_fragment_bea523f8973c326e: function(arg0, arg1) {
            arg0.fragment = arg1;
        },
        __wbg_set_front_face_30951d0404e9e6d4: function(arg0, arg1) {
            arg0.frontFace = __wbindgen_enum_GpuFrontFace[arg1];
        },
        __wbg_set_g_90eacc6608e549f8: function(arg0, arg1) {
            arg0.g = arg1;
        },
        __wbg_set_has_dynamic_offset_6e5f3385eb579529: function(arg0, arg1) {
            arg0.hasDynamicOffset = arg1 !== 0;
        },
        __wbg_set_height_3f64e19acf29f5fb: function(arg0, arg1) {
            arg0.height = arg1 >>> 0;
        },
        __wbg_set_height_ae0610d318c3428c: function(arg0, arg1) {
            arg0.height = arg1 >>> 0;
        },
        __wbg_set_height_ae24c2f7d580ae0a: function(arg0, arg1) {
            arg0.height = arg1 >>> 0;
        },
        __wbg_set_label_08745022b1ec7b66: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_11c9eb57693a8459: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_20c42b4ebeb250d5: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_22e3966c8d513ba6: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_5347fc976d15e94c: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_644bc1b32c7917b0: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_73c99dab6708c962: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_85a21b5fdd57fd91: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_89d2ffaf598df6a4: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_9e68078b9533426b: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_a80ced9a51c33d0f: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_cba03ffef7ae90a3: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_label_f654bcb731d4d9ca: function(arg0, arg1, arg2) {
            arg0.label = getStringFromWasm0(arg1, arg2);
        },
        __wbg_set_layout_200fc3b143da0a9e: function(arg0, arg1) {
            arg0.layout = arg1;
        },
        __wbg_set_layout_3f0cb99635c33123: function(arg0, arg1) {
            arg0.layout = arg1;
        },
        __wbg_set_layout_gpu_auto_layout_mode_2e8a53f8643b4f69: function(arg0, arg1) {
            arg0.layout = __wbindgen_enum_GpuAutoLayoutMode[arg1];
        },
        __wbg_set_load_op_e8c33d4bdd2772aa: function(arg0, arg1) {
            arg0.loadOp = __wbindgen_enum_GpuLoadOp[arg1];
        },
        __wbg_set_lod_max_clamp_fcbef26e87120fac: function(arg0, arg1) {
            arg0.lodMaxClamp = arg1;
        },
        __wbg_set_lod_min_clamp_f5b6ddca1e4d813f: function(arg0, arg1) {
            arg0.lodMinClamp = arg1;
        },
        __wbg_set_mag_filter_ba0a2f25ad41eea8: function(arg0, arg1) {
            arg0.magFilter = __wbindgen_enum_GpuFilterMode[arg1];
        },
        __wbg_set_mapped_at_creation_8af5b87ccb898bbe: function(arg0, arg1) {
            arg0.mappedAtCreation = arg1 !== 0;
        },
        __wbg_set_mask_0de0e782abec3c25: function(arg0, arg1) {
            arg0.mask = arg1 >>> 0;
        },
        __wbg_set_max_anisotropy_8361213d3df93532: function(arg0, arg1) {
            arg0.maxAnisotropy = arg1;
        },
        __wbg_set_min_binding_size_f64_c6d68d773b7051d3: function(arg0, arg1) {
            arg0.minBindingSize = arg1;
        },
        __wbg_set_min_filter_8aa8b0f7523a0281: function(arg0, arg1) {
            arg0.minFilter = __wbindgen_enum_GpuFilterMode[arg1];
        },
        __wbg_set_mip_level_count_c0ac46de264d83ec: function(arg0, arg1) {
            arg0.mipLevelCount = arg1 >>> 0;
        },
        __wbg_set_mip_level_count_cd650972803ed9eb: function(arg0, arg1) {
            arg0.mipLevelCount = arg1 >>> 0;
        },
        __wbg_set_mip_level_f0c5ed95eedda453: function(arg0, arg1) {
            arg0.mipLevel = arg1 >>> 0;
        },
        __wbg_set_mipmap_filter_1cbdec28d1b54d9d: function(arg0, arg1) {
            arg0.mipmapFilter = __wbindgen_enum_GpuMipmapFilterMode[arg1];
        },
        __wbg_set_mode_51d2c5a5ac0f7ac9: function(arg0, arg1) {
            arg0.mode = __wbindgen_enum_GpuCanvasToneMappingMode[arg1];
        },
        __wbg_set_module_3dec1a50bca7870a: function(arg0, arg1) {
            arg0.module = arg1;
        },
        __wbg_set_module_b42baf3925e2a94a: function(arg0, arg1) {
            arg0.module = arg1;
        },
        __wbg_set_multisample_6af76792fae6efb1: function(arg0, arg1) {
            arg0.multisample = arg1;
        },
        __wbg_set_multisampled_ae3f9f01a324f57c: function(arg0, arg1) {
            arg0.multisampled = arg1 !== 0;
        },
        __wbg_set_offset_f64_15176b737de7dde0: function(arg0, arg1) {
            arg0.offset = arg1;
        },
        __wbg_set_offset_f64_18de9c771f307302: function(arg0, arg1) {
            arg0.offset = arg1;
        },
        __wbg_set_offset_f64_52f728fc5c98a52c: function(arg0, arg1) {
            arg0.offset = arg1;
        },
        __wbg_set_offset_f64_9374d9e912985773: function(arg0, arg1) {
            arg0.offset = arg1;
        },
        __wbg_set_operation_e103287df7ac9cf6: function(arg0, arg1) {
            arg0.operation = __wbindgen_enum_GpuBlendOperation[arg1];
        },
        __wbg_set_origin_gpu_origin_3d_dict_26016670147a706c: function(arg0, arg1) {
            arg0.origin = arg1;
        },
        __wbg_set_pass_op_4d08c3105f64a17a: function(arg0, arg1) {
            arg0.passOp = __wbindgen_enum_GpuStencilOperation[arg1];
        },
        __wbg_set_power_preference_6bc1d2697a0e7374: function(arg0, arg1) {
            arg0.powerPreference = __wbindgen_enum_GpuPowerPreference[arg1];
        },
        __wbg_set_primitive_ef867d733c4efb1c: function(arg0, arg1) {
            arg0.primitive = arg1;
        },
        __wbg_set_query_set_765c4c9ab99342cb: function(arg0, arg1) {
            arg0.querySet = arg1;
        },
        __wbg_set_r_1116d6a5f656263d: function(arg0, arg1) {
            arg0.r = arg1;
        },
        __wbg_set_required_features_5bda1420e19461b2: function(arg0, arg1, arg2) {
            arg0.requiredFeatures = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_required_limits_e78b923d73f9b596: function(arg0, arg1) {
            arg0.requiredLimits = arg1;
        },
        __wbg_set_resolve_target_gpu_texture_view_a7a97a7c04d84698: function(arg0, arg1) {
            arg0.resolveTarget = arg1;
        },
        __wbg_set_resource_0f960a4279e7e400: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_resource_gpu_buffer_binding_53a2189a77dd38be: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_resource_gpu_texture_view_9153a2356b958667: function(arg0, arg1) {
            arg0.resource = arg1;
        },
        __wbg_set_rows_per_image_11e9552fb5c5c5ab: function(arg0, arg1) {
            arg0.rowsPerImage = arg1 >>> 0;
        },
        __wbg_set_rows_per_image_df6af33a5492c1cf: function(arg0, arg1) {
            arg0.rowsPerImage = arg1 >>> 0;
        },
        __wbg_set_sample_count_8262aacc91878e4d: function(arg0, arg1) {
            arg0.sampleCount = arg1 >>> 0;
        },
        __wbg_set_sample_type_563589178fc892fe: function(arg0, arg1) {
            arg0.sampleType = __wbindgen_enum_GpuTextureSampleType[arg1];
        },
        __wbg_set_sampler_ccdca76ef8e642ca: function(arg0, arg1) {
            arg0.sampler = arg1;
        },
        __wbg_set_shader_location_31dc427c303a32aa: function(arg0, arg1) {
            arg0.shaderLocation = arg1 >>> 0;
        },
        __wbg_set_size_f64_3ff72c0d736c42a1: function(arg0, arg1) {
            arg0.size = arg1;
        },
        __wbg_set_size_f64_9b65e4916b2eb111: function(arg0, arg1) {
            arg0.size = arg1;
        },
        __wbg_set_size_gpu_extent_3d_dict_bba6669c79c26190: function(arg0, arg1) {
            arg0.size = arg1;
        },
        __wbg_set_src_factor_7e90d4b7d8227fc5: function(arg0, arg1) {
            arg0.srcFactor = __wbindgen_enum_GpuBlendFactor[arg1];
        },
        __wbg_set_stencil_back_6b5aeefbb90ae3ae: function(arg0, arg1) {
            arg0.stencilBack = arg1;
        },
        __wbg_set_stencil_clear_value_56fa848198a9b430: function(arg0, arg1) {
            arg0.stencilClearValue = arg1 >>> 0;
        },
        __wbg_set_stencil_front_4ffeca9473bca095: function(arg0, arg1) {
            arg0.stencilFront = arg1;
        },
        __wbg_set_stencil_load_op_b7a9fe3ad789b6c6: function(arg0, arg1) {
            arg0.stencilLoadOp = __wbindgen_enum_GpuLoadOp[arg1];
        },
        __wbg_set_stencil_read_mask_7cfe0945679de134: function(arg0, arg1) {
            arg0.stencilReadMask = arg1 >>> 0;
        },
        __wbg_set_stencil_read_only_0dde0c073192b5fa: function(arg0, arg1) {
            arg0.stencilReadOnly = arg1 !== 0;
        },
        __wbg_set_stencil_store_op_d320bcbb72456a4c: function(arg0, arg1) {
            arg0.stencilStoreOp = __wbindgen_enum_GpuStoreOp[arg1];
        },
        __wbg_set_stencil_write_mask_765017d5830ee98a: function(arg0, arg1) {
            arg0.stencilWriteMask = arg1 >>> 0;
        },
        __wbg_set_step_mode_2b1318f00e2ddc02: function(arg0, arg1) {
            arg0.stepMode = __wbindgen_enum_GpuVertexStepMode[arg1];
        },
        __wbg_set_storage_texture_b9e95e260c9d49a3: function(arg0, arg1) {
            arg0.storageTexture = arg1;
        },
        __wbg_set_store_op_e2b740eddfd2713f: function(arg0, arg1) {
            arg0.storeOp = __wbindgen_enum_GpuStoreOp[arg1];
        },
        __wbg_set_strip_index_format_22ddab1b8f352c1d: function(arg0, arg1) {
            arg0.stripIndexFormat = __wbindgen_enum_GpuIndexFormat[arg1];
        },
        __wbg_set_targets_07e15f3cca640faf: function(arg0, arg1, arg2) {
            arg0.targets = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_texture_7b9ace323bfe7938: function(arg0, arg1) {
            arg0.texture = arg1;
        },
        __wbg_set_texture_84a5f84f0f451291: function(arg0, arg1) {
            arg0.texture = arg1;
        },
        __wbg_set_timestamp_writes_1d304b9eb09ff227: function(arg0, arg1) {
            arg0.timestampWrites = arg1;
        },
        __wbg_set_tone_mapping_23fcd4f846a61048: function(arg0, arg1) {
            arg0.toneMapping = arg1;
        },
        __wbg_set_topology_b29804e5549370f5: function(arg0, arg1) {
            arg0.topology = __wbindgen_enum_GpuPrimitiveTopology[arg1];
        },
        __wbg_set_type_ac87cc570da17000: function(arg0, arg1) {
            arg0.type = __wbindgen_enum_GpuBufferBindingType[arg1];
        },
        __wbg_set_type_f3d1ad35dc7889f9: function(arg0, arg1) {
            arg0.type = __wbindgen_enum_GpuSamplerBindingType[arg1];
        },
        __wbg_set_unclipped_depth_59155eb615f193fe: function(arg0, arg1) {
            arg0.unclippedDepth = arg1 !== 0;
        },
        __wbg_set_usage_5ba672bf81ba9859: function(arg0, arg1) {
            arg0.usage = arg1 >>> 0;
        },
        __wbg_set_usage_b0070c2ce47149a6: function(arg0, arg1) {
            arg0.usage = arg1 >>> 0;
        },
        __wbg_set_usage_bac3cabe90090275: function(arg0, arg1) {
            arg0.usage = arg1 >>> 0;
        },
        __wbg_set_usage_f3e1a48118ff483a: function(arg0, arg1) {
            arg0.usage = arg1 >>> 0;
        },
        __wbg_set_vertex_00b1e17dc3fe7fb3: function(arg0, arg1) {
            arg0.vertex = arg1;
        },
        __wbg_set_view_dimension_e9e9cd07d7ad686d: function(arg0, arg1) {
            arg0.viewDimension = __wbindgen_enum_GpuTextureViewDimension[arg1];
        },
        __wbg_set_view_dimension_eb197c35c45e572c: function(arg0, arg1) {
            arg0.viewDimension = __wbindgen_enum_GpuTextureViewDimension[arg1];
        },
        __wbg_set_view_formats_2540cdb8dde31055: function(arg0, arg1, arg2) {
            arg0.viewFormats = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_view_formats_845b425c1d19e1af: function(arg0, arg1, arg2) {
            arg0.viewFormats = getArrayJsValueViewFromWasm0(arg1, arg2);
        },
        __wbg_set_view_gpu_texture_view_9a3c34ba4d1969b8: function(arg0, arg1) {
            arg0.view = arg1;
        },
        __wbg_set_view_gpu_texture_view_efa644c1ce3c4deb: function(arg0, arg1) {
            arg0.view = arg1;
        },
        __wbg_set_visibility_65413465e7b24eb6: function(arg0, arg1) {
            arg0.visibility = arg1 >>> 0;
        },
        __wbg_set_width_5f89a551b5472887: function(arg0, arg1) {
            arg0.width = arg1 >>> 0;
        },
        __wbg_set_width_a2410cafbdefeb5a: function(arg0, arg1) {
            arg0.width = arg1 >>> 0;
        },
        __wbg_set_width_eb3001e1dcabb909: function(arg0, arg1) {
            arg0.width = arg1 >>> 0;
        },
        __wbg_set_write_mask_39ce121635fd4296: function(arg0, arg1) {
            arg0.writeMask = arg1 >>> 0;
        },
        __wbg_set_x_b078c58009aa57bd: function(arg0, arg1) {
            arg0.x = arg1 >>> 0;
        },
        __wbg_set_y_3df92c4bcff23616: function(arg0, arg1) {
            arg0.y = arg1 >>> 0;
        },
        __wbg_set_z_3633c53887a9ff5e: function(arg0, arg1) {
            arg0.z = arg1 >>> 0;
        },
        __wbg_static_accessor_GLOBAL_THIS_003ee833af9699fc: function() {
            const ret = typeof globalThis === 'undefined' ? undefined : globalThis;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_GLOBAL_e4293fb22cbe77da: function() {
            const ret = typeof global === 'undefined' ? undefined : global;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_SELF_53bb20457401453d: function() {
            const ret = typeof self === 'undefined' ? undefined : self;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_static_accessor_WINDOW_b5e0810bfecb7feb: function() {
            const ret = typeof window === 'undefined' ? undefined : window;
            return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
        },
        __wbg_subarray_58f388a9247ac0bb: function(arg0, arg1, arg2) {
            const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
            return ret;
        },
        __wbg_submit_077c85cc28e36892: function(arg0, arg1, arg2) {
            arg0.submit(getArrayJsValueViewFromWasm0(arg1, arg2));
        },
        __wbg_then_656f253a5dd7d8ea: function(arg0, arg1, arg2) {
            const ret = arg0.then(arg1, arg2);
            return ret;
        },
        __wbg_then_e3f7f2d365708be8: function(arg0, arg1) {
            const ret = arg0.then(arg1);
            return ret;
        },
        __wbg_triangle_new: function(arg0) {
            const ret = Triangle.__wrap(arg0);
            return ret;
        },
        __wbg_unconfigure_835307f58dc68d80: function(arg0) {
            arg0.unconfigure();
        },
        __wbg_unmap_6a96b14c9ef5f7f5: function(arg0) {
            arg0.unmap();
        },
        __wbg_wgpurenderer_new: function(arg0) {
            const ret = WgpuRenderer.__wrap(arg0);
            return ret;
        },
        __wbg_writeBuffer_d7640e64ceb69371: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5, arg6) {
            arg0.writeBuffer(arg1, arg2, getArrayU8FromWasm0(arg3, arg4), arg5, arg6);
        }, arguments); },
        __wbg_writeTexture_dba1e801af087dfd: function() { return handleError(function (arg0, arg1, arg2, arg3, arg4, arg5) {
            arg0.writeTexture(arg1, getArrayU8FromWasm0(arg2, arg3), arg4, arg5);
        }, arguments); },
        __wbindgen_generic_0000000000000001: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [Externref], shim_idx: 569, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___JsValue__core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true_);
            return ret;
        },
        __wbindgen_generic_0000000000000002: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("GPUDevice")], shim_idx: 503, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true_);
            return ret;
        },
        __wbindgen_generic_0000000000000003: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("any")], shim_idx: 503, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true__142);
            return ret;
        },
        __wbindgen_generic_0000000000000004: function(arg0, arg1) {
            // Cast intrinsic for `Closure(Closure { owned: true, function: Function { arguments: [NamedExternref("undefined")], shim_idx: 503, ret: Result(Unit), inner_ret: Some(Result(Unit)) }, mutable: true }) -> Externref`.
            const ret = makeMutClosure(arg0, arg1, wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true__143);
            return ret;
        },
        __wbindgen_generic_0000000000000005: function(arg0) {
            // Cast intrinsic for `F64 -> Externref`.
            const ret = arg0;
            return ret;
        },
        __wbindgen_generic_0000000000000006: function(arg0, arg1) {
            // Cast intrinsic for `Ref(Slice(U8)) -> NamedExternref("Uint8Array")`.
            const ret = getArrayU8FromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_generic_0000000000000007: function(arg0, arg1) {
            // Cast intrinsic for `Ref(String) -> Externref`.
            const ret = getStringFromWasm0(arg0, arg1);
            return ret;
        },
        __wbindgen_init_externref_table: function() {
            const table = wasm.__wbindgen_externrefs;
            table.set(0, undefined);
            table.set(1024, undefined);
            table.set(1025, null);
            table.set(1026, true);
            table.set(1027, false);
        },
    };
    return {
        __proto__: null,
        "./r3v_renderer_bg.js": import0,
    };
}

function wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___JsValue__core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true_(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___JsValue__core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true_(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true_(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true_(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true__142(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true__142(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true__143(arg0, arg1, arg2) {
    const ret = wasm.wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___wasm_bindgen_f46a8e7005748a90___sys__JsNullable_wgpu_97f3d51e6ad660eb___backend__webgpu__webgpu_sys__gen_GpuError__GpuError___core_ed718c3d60ebd546___result__Result_____wasm_bindgen_f46a8e7005748a90___JsError___true__143(arg0, arg1, arg2);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

function wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___js_sys_6759326dcdcaa2e5___Function_fn_wasm_bindgen_f46a8e7005748a90___JsValue_____wasm_bindgen_f46a8e7005748a90___sys__Undefined___js_sys_6759326dcdcaa2e5___Function_fn_wasm_bindgen_f46a8e7005748a90___JsValue_____wasm_bindgen_f46a8e7005748a90___sys__Undefined_______true_(arg0, arg1, arg2, arg3) {
    wasm.wasm_bindgen_f46a8e7005748a90___convert__closures_____invoke___js_sys_6759326dcdcaa2e5___Function_fn_wasm_bindgen_f46a8e7005748a90___JsValue_____wasm_bindgen_f46a8e7005748a90___sys__Undefined___js_sys_6759326dcdcaa2e5___Function_fn_wasm_bindgen_f46a8e7005748a90___JsValue_____wasm_bindgen_f46a8e7005748a90___sys__Undefined_______true_(arg0, arg1, arg2, arg3);
}


const __wbindgen_enum_GpuAddressMode = ["clamp-to-edge", "repeat", "mirror-repeat"];


const __wbindgen_enum_GpuAutoLayoutMode = ["auto"];


const __wbindgen_enum_GpuBlendFactor = ["zero", "one", "src", "one-minus-src", "src-alpha", "one-minus-src-alpha", "dst", "one-minus-dst", "dst-alpha", "one-minus-dst-alpha", "src-alpha-saturated", "constant", "one-minus-constant", "src1", "one-minus-src1", "src1-alpha", "one-minus-src1-alpha"];


const __wbindgen_enum_GpuBlendOperation = ["add", "subtract", "reverse-subtract", "min", "max"];


const __wbindgen_enum_GpuBufferBindingType = ["uniform", "storage", "read-only-storage"];


const __wbindgen_enum_GpuCanvasAlphaMode = ["opaque", "premultiplied"];


const __wbindgen_enum_GpuCanvasToneMappingMode = ["standard", "extended"];


const __wbindgen_enum_GpuCompareFunction = ["never", "less", "equal", "less-equal", "greater", "not-equal", "greater-equal", "always"];


const __wbindgen_enum_GpuCullMode = ["none", "front", "back"];


const __wbindgen_enum_GpuFilterMode = ["nearest", "linear"];


const __wbindgen_enum_GpuFrontFace = ["ccw", "cw"];


const __wbindgen_enum_GpuIndexFormat = ["uint16", "uint32"];


const __wbindgen_enum_GpuLoadOp = ["load", "clear"];


const __wbindgen_enum_GpuMipmapFilterMode = ["nearest", "linear"];


const __wbindgen_enum_GpuPowerPreference = ["low-power", "high-performance"];


const __wbindgen_enum_GpuPrimitiveTopology = ["point-list", "line-list", "line-strip", "triangle-list", "triangle-strip"];


const __wbindgen_enum_GpuSamplerBindingType = ["filtering", "non-filtering", "comparison"];


const __wbindgen_enum_GpuStencilOperation = ["keep", "zero", "replace", "invert", "increment-clamp", "decrement-clamp", "increment-wrap", "decrement-wrap"];


const __wbindgen_enum_GpuStorageTextureAccess = ["write-only", "read-only", "read-write"];


const __wbindgen_enum_GpuStoreOp = ["store", "discard"];


const __wbindgen_enum_GpuTextureAspect = ["all", "stencil-only", "depth-only"];


const __wbindgen_enum_GpuTextureDimension = ["1d", "2d", "3d"];


const __wbindgen_enum_GpuTextureFormat = ["r8unorm", "r8snorm", "r8uint", "r8sint", "r16unorm", "r16snorm", "r16uint", "r16sint", "r16float", "rg8unorm", "rg8snorm", "rg8uint", "rg8sint", "r32uint", "r32sint", "r32float", "rg16unorm", "rg16snorm", "rg16uint", "rg16sint", "rg16float", "rgba8unorm", "rgba8unorm-srgb", "rgba8snorm", "rgba8uint", "rgba8sint", "bgra8unorm", "bgra8unorm-srgb", "rgb9e5ufloat", "rgb10a2uint", "rgb10a2unorm", "rg11b10ufloat", "rg32uint", "rg32sint", "rg32float", "rgba16unorm", "rgba16snorm", "rgba16uint", "rgba16sint", "rgba16float", "rgba32uint", "rgba32sint", "rgba32float", "stencil8", "depth16unorm", "depth24plus", "depth24plus-stencil8", "depth32float", "depth32float-stencil8", "bc1-rgba-unorm", "bc1-rgba-unorm-srgb", "bc2-rgba-unorm", "bc2-rgba-unorm-srgb", "bc3-rgba-unorm", "bc3-rgba-unorm-srgb", "bc4-r-unorm", "bc4-r-snorm", "bc5-rg-unorm", "bc5-rg-snorm", "bc6h-rgb-ufloat", "bc6h-rgb-float", "bc7-rgba-unorm", "bc7-rgba-unorm-srgb", "etc2-rgb8unorm", "etc2-rgb8unorm-srgb", "etc2-rgb8a1unorm", "etc2-rgb8a1unorm-srgb", "etc2-rgba8unorm", "etc2-rgba8unorm-srgb", "eac-r11unorm", "eac-r11snorm", "eac-rg11unorm", "eac-rg11snorm", "astc-4x4-unorm", "astc-4x4-unorm-srgb", "astc-5x4-unorm", "astc-5x4-unorm-srgb", "astc-5x5-unorm", "astc-5x5-unorm-srgb", "astc-6x5-unorm", "astc-6x5-unorm-srgb", "astc-6x6-unorm", "astc-6x6-unorm-srgb", "astc-8x5-unorm", "astc-8x5-unorm-srgb", "astc-8x6-unorm", "astc-8x6-unorm-srgb", "astc-8x8-unorm", "astc-8x8-unorm-srgb", "astc-10x5-unorm", "astc-10x5-unorm-srgb", "astc-10x6-unorm", "astc-10x6-unorm-srgb", "astc-10x8-unorm", "astc-10x8-unorm-srgb", "astc-10x10-unorm", "astc-10x10-unorm-srgb", "astc-12x10-unorm", "astc-12x10-unorm-srgb", "astc-12x12-unorm", "astc-12x12-unorm-srgb"];


const __wbindgen_enum_GpuTextureSampleType = ["float", "unfilterable-float", "depth", "sint", "uint"];


const __wbindgen_enum_GpuTextureViewDimension = ["1d", "2d", "2d-array", "cube", "cube-array", "3d"];


const __wbindgen_enum_GpuVertexFormat = ["uint8", "uint8x2", "uint8x4", "sint8", "sint8x2", "sint8x4", "unorm8", "unorm8x2", "unorm8x4", "snorm8", "snorm8x2", "snorm8x4", "uint16", "uint16x2", "uint16x4", "sint16", "sint16x2", "sint16x4", "unorm16", "unorm16x2", "unorm16x4", "snorm16", "snorm16x2", "snorm16x4", "float16", "float16x2", "float16x4", "float32", "float32x2", "float32x3", "float32x4", "uint32", "uint32x2", "uint32x3", "uint32x4", "sint32", "sint32x2", "sint32x3", "sint32x4", "unorm10-10-10-2", "unorm8x4-bgra"];


const __wbindgen_enum_GpuVertexStepMode = ["vertex", "instance"];
const CameraStateFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_camerastate_free(ptr, 1));
const CpuTesselatorFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_cputesselator_free(ptr, 1));
const CpuTesselatorConfigurationFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_cputesselatorconfiguration_free(ptr, 1));
const GeometryDeltaFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_geometrydelta_free(ptr, 1));
const MeshFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_mesh_free(ptr, 1));
const OrbitCameraFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_orbitcamera_free(ptr, 1));
const PointIFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_pointi_free(ptr, 1));
const RobotTransformsFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_robottransforms_free(ptr, 1));
const TriangleFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_triangle_free(ptr, 1));
const TwistFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_twist_free(ptr, 1));
const UrdfDescriptionFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_urdfdescription_free(ptr, 1));
const UrdfRobotFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_urdfrobot_free(ptr, 1));
const VoxelGroupFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_voxelgroup_free(ptr, 1));
const WgpuRendererFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wgpurenderer_free(ptr, 1));
const WgpuRendererConfigurationFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wgpurendererconfiguration_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

const CLOSURE_DTORS = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(state => wasm.__wbindgen_destroy_closure(state.a, state.b));

function debugString(val) {
    switch (typeof val) {
        // primitive types
        case 'number':
        case 'boolean':
        case 'undefined':
        return `${val}`;
        case 'string':
        return JSON.stringify(val);
        case 'bigint':
        return `${val}n`;
        case 'symbol':
        return val.description !== undefined
            ? `Symbol(${val.description})`
            : 'Symbol';
        case 'function':
        return typeof val.name === 'string' && val.name !== ''
            ? `Function(${val.name})`
            : 'Function';
        case 'object': {
            if (val === null) {
                return 'null';
            }
            // objects
            if (Array.isArray(val)) {
                return '[' + Array.from(val, debugString).join(', ') + ']';
            }
            // errors
            if (val instanceof Error) {
                return `${val.name}: ${val.message}\n${val.stack}`;
            }

            const toStringOutput = toString.call(val);
            // Test for built-in
            const className = /\[object ([^\]]+)\]/.exec(toStringOutput)?.[1];

            // Failed to match the standard '[object ClassName]'
            if (className === undefined) {
                return toStringOutput;
            }
            if (className === 'Object') {
                // we're a user defined class or Object
                // JSON.stringify avoids problems with cycles, and is generally much
                // easier than looping through ownProperties of `val`.
                try {
                    return 'Object(' + JSON.stringify(val) + ')';
                } catch (_) {
                    return 'Object';
                }
            }
            // TODO we could test for more things here, like `Set`s and `Map`s.
            return className;
        }
        // Per MDN: 'This list of values is exhaustive.'
        // https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/typeof#description
    }
}

function getArrayF32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getFloat32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayJsValueViewFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    return result;
}

function getArrayU32FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint32ArrayMemory0().subarray(ptr / 4, ptr / 4 + len);
}

function getArrayU64FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getBigUint64ArrayMemory0().subarray(ptr / 8, ptr / 8 + len);
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedBigUint64ArrayMemory0 = null;
function getBigUint64ArrayMemory0() {
    if (cachedBigUint64ArrayMemory0 === null || cachedBigUint64ArrayMemory0.byteLength === 0) {
        cachedBigUint64ArrayMemory0 = new BigUint64Array(wasm.memory.buffer);
    }
    return cachedBigUint64ArrayMemory0;
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

let cachedFloat32ArrayMemory0 = null;
function getFloat32ArrayMemory0() {
    if (cachedFloat32ArrayMemory0 === null || cachedFloat32ArrayMemory0.byteLength === 0) {
        cachedFloat32ArrayMemory0 = new Float32Array(wasm.memory.buffer);
    }
    return cachedFloat32ArrayMemory0;
}

function getStringFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return decodeText(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

let cachedUint32ArrayMemory0 = null;
function getUint32ArrayMemory0() {
    if (cachedUint32ArrayMemory0 === null || cachedUint32ArrayMemory0.byteLength === 0) {
        cachedUint32ArrayMemory0 = new Uint32Array(wasm.memory.buffer);
    }
    return cachedUint32ArrayMemory0;
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function makeMutClosure(arg0, arg1, f) {
    const state = { a: arg0, b: arg1, cnt: 1 };
    const real = (...args) => {

        // First up with a closure we increment the internal reference
        // count. This ensures that the Rust closure environment won't
        // be deallocated while we're invoking it.
        state.cnt++;
        const a = state.a;
        state.a = 0;
        try {
            return f(a, state.b, ...args);
        } finally {
            state.a = a;
            real._wbg_cb_unref();
        }
    };
    real._wbg_cb_unref = () => {
        if (--state.cnt === 0) {
            wasm.__wbindgen_destroy_closure(state.a, state.b);
            state.a = 0;
            CLOSURE_DTORS.unregister(state);
        }
    };
    CLOSURE_DTORS.register(real, state, state);
    return real;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(bytes) {
    numBytesDecoded += bytes.length;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true });
        cachedTextDecoder.decode();
        numBytesDecoded = bytes.length;
    }
    return cachedTextDecoder.decode(bytes);
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;

let wasmModule, wasmInstance, wasm;
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    cachedBigUint64ArrayMemory0 = null;
    cachedDataViewMemory0 = null;
    cachedFloat32ArrayMemory0 = null;
    cachedUint32ArrayMemory0 = null;
    cachedUint8ArrayMemory0 = null;
    wasm.__wbindgen_start();
    return wasm;
}

async function __wbg_load(module, imports) {
    if (typeof Response === 'function' && module instanceof Response) {
        if (!module.ok) {
            throw new Error(`failed to fetch Wasm: ${module.status} ${module.statusText} fetching '${module.url}'`);
        }

        if (typeof WebAssembly.instantiateStreaming === 'function') {
            try {
                return await WebAssembly.instantiateStreaming(module, imports);
            } catch (e) {
                const validResponse = expectedResponseType(module.type);

                if (validResponse && module.headers.get('Content-Type') !== 'application/wasm') {
                    console.warn("`WebAssembly.instantiateStreaming` failed because your server does not serve Wasm with `application/wasm` MIME type. Falling back to `WebAssembly.instantiate` which is slower. Original error:\n", e);

                } else { throw e; }
            }
        }

        const bytes = await module.arrayBuffer();
        return await WebAssembly.instantiate(bytes, imports);
    } else {
        const instance = await WebAssembly.instantiate(module, imports);

        if (instance instanceof WebAssembly.Instance) {
            return { instance, module };
        } else {
            return instance;
        }
    }

    function expectedResponseType(type) {
        switch (type) {
            case 'basic': case 'cors': case 'default': return true;
        }
        return false;
    }
}

function initSync(module) {
    if (wasm !== undefined) return wasm;


    if (module !== undefined) {
        if (Object.getPrototypeOf(module) === Object.prototype) {
            ({module} = module)
        } else {
            console.warn('using deprecated parameters for `initSync()`; pass a single object instead')
        }
    }

    const imports = __wbg_get_imports();
    if (!(module instanceof WebAssembly.Module)) {
        module = new WebAssembly.Module(module);
    }
    const instance = new WebAssembly.Instance(module, imports);
    return __wbg_finalize_init(instance, module);
}

let __wbg_init_promise;
async function __wbg_init(module_or_path) {
    if (wasm !== undefined) return wasm;
    if (__wbg_init_promise === undefined) {
        __wbg_init_promise = __wbg_init_once(module_or_path);
        __wbg_init_promise.catch(() => { __wbg_init_promise = undefined; });
    }
    return __wbg_init_promise;
}

async function __wbg_init_once(module_or_path) {

    if (module_or_path !== undefined) {
        if (Object.getPrototypeOf(module_or_path) === Object.prototype) {
            ({module_or_path} = module_or_path)
        } else {
            console.warn('using deprecated parameters for the initialization function; pass a single object instead')
        }
    }

    if (module_or_path === undefined) {
        module_or_path = new URL('r3v_renderer_bg.wasm', import.meta.url);
    }
    const imports = __wbg_get_imports();

    if (typeof module_or_path === 'string' || (typeof Request === 'function' && module_or_path instanceof Request) || (typeof URL === 'function' && module_or_path instanceof URL)) {
        module_or_path = fetch(module_or_path);
    }

    const { instance, module } = await __wbg_load(await module_or_path, imports);

    return __wbg_finalize_init(instance, module);
}

export { initSync, __wbg_init as default };
