//! `sample`: the synthetic sample session of the app (decision 0016, `fixtures/sample/`). It is
//! not one of the generated cases of `fixtures/generated/` (`extra_case_names`): it is written
//! only by `generate --case sample --out ../fixtures`.
//!
//! One archived v3 session of 20 minutes with every topic the first template set uses. Nothing in
//! it was recorded: the rover starts at the base (0, 0), waits, drives a smooth loop of about
//! 60 m by 40 m around the base and comes back, while the radio, the drive, the computer and the
//! autonomy entries follow from that motion. The numbers are plausible, not real.
//!
//! Timeline (seconds after the start):
//!
//! | Time | What happens |
//! |---|---|
//! | 0 to 90 | the rover stands at the base, `autonomy_manager_state` is IDLE |
//! | 90 | EXECUTE: the planner runs, `path_planner_path` holds the route, the rover drives |
//! | about 206 | the replan at the start of the loop (a second `path_planner_path`) |
//! | 390 to 447 | the 5 GHz link is down in the dead zone, warnings before and an error burst after it starts, the 2.4 GHz link gets weak but stays up |
//! | 418 to 426 | the CAN board `mast` restarts (`rover_can_driver_devices_status`) |
//! | about 852 | the rover is back at the base, FINISH |
//! | until 1200 | the rover stands at the base |

use crate::entries::{
    Clock, EntryPlan, JOINTS, Rnd, build_entry, data_msg, float, float32, fnv, header_val,
    local_start, msg, point, stamp_before, stamped_state_msg, state_msg, text, uint, utc_start_s,
    yaw_quaternion,
};
use crate::expected::{Case, Session};
use crate::long::model;
use crate::names::{NameStyle, session_name};
use crate::val::{FormatVersion, Val};

/// Seconds the session lasts.
const DURATION_S: f64 = 1200.0;
/// The rover starts driving (EXECUTE) this many seconds after the start.
const START_S: f64 = 90.0;
/// Cruise speed in m/s and acceleration in m/s^2.
const CRUISE: f64 = 0.3;
const ACCEL: f64 = 0.15;
/// Half axes of the loop around the base in m (60 m by 40 m).
const LOOP_A: f64 = 30.0;
const LOOP_B: f64 = 20.0;
/// The loop point where the 5 GHz link is dead: the ellipse at 140 degrees, and its radius in m.
const DEAD_ANGLE_DEG: f64 = 140.0;
const DEAD_RADIUS: f64 = 9.0;
/// The 5 GHz signal fades over this many m around the dead zone.
const FADE_RADIUS: f64 = 17.0;
/// Half the distance between the wheels of a side, in m, for the speeds of left and right wheels.
const HALF_TRACK: f64 = 0.4;
/// Wheel radius in m, for the joint states.
const WHEEL_RADIUS: f64 = 0.15;
/// Motor speed in ERPM per m/s (`vescN_velocity`).
const ERPM_PER_MS: f64 = 600.0;

/// The 20 digit index of the session name.
const SESSION_INDEX: u64 = 0;

pub fn build(style: NameStyle) -> Case {
    let mut rnd = Rnd::for_case("sample");
    let clock = Clock::random(&mut rnd);
    let world = World::new();
    let mut case = Case::new("sample");
    let name = session_name(SESSION_INDEX, local_start(), style);
    let mtime = u64::try_from(utc_start_s()).expect("after 1970");
    let mut session = Session::archive(&format!("{name}.tar.xz"), &name, mtime);
    for entry in entries(&world, &clock) {
        let built = build_entry(&entry);
        session.add_entry(&entry.name, built);
    }
    case.sessions.push(session);
    case
}

// ---------------------------------------------------------------------------------------------
// The world: where the rover is, how fast, and what the drive does
// ---------------------------------------------------------------------------------------------

/// Steps per second of the motion tables.
const STEPS: f64 = 10.0;

/// The route of the rover: a polyline with the length driven up to each point.
struct Route {
    points: Vec<(f64, f64)>,
    length_at: Vec<f64>,
}

impl Route {
    /// Base, a curve onto the loop, the loop counter clockwise, a curve back to the base. Every
    /// joint is tangent continuous, so the rover never turns on the spot.
    fn new() -> Self {
        let mut points = Vec::new();
        // out: starts heading +x at the base, arrives heading +y at the east end of the loop
        bezier(
            &mut points,
            [(0.0, 0.0), (18.0, 0.0), (30.0, -12.0), (30.0, 0.0)],
            240,
        );
        for i in 1..=1440 {
            let angle = std::f64::consts::TAU * f64::from(i) / 1440.0;
            points.push((LOOP_A * angle.cos(), LOOP_B * angle.sin()));
        }
        // back: leaves heading +y, arrives at the base heading -x
        bezier(
            &mut points,
            [(30.0, 0.0), (30.0, 12.0), (12.0, 0.0), (0.0, 0.0)],
            240,
        );
        let mut length_at = vec![0.0];
        for pair in points.windows(2) {
            let last = *length_at.last().expect("not empty");
            length_at.push(last + (pair[1].0 - pair[0].0).hypot(pair[1].1 - pair[0].1));
        }
        Self { points, length_at }
    }

    fn length(&self) -> f64 {
        *self.length_at.last().expect("not empty")
    }

    /// Position and heading after driving `d` m.
    fn at(&self, d: f64) -> (f64, f64, f64) {
        let d = d.clamp(0.0, self.length());
        let i = self
            .length_at
            .partition_point(|&l| l <= d)
            .clamp(1, self.points.len() - 1);
        let (a, b) = (self.points[i - 1], self.points[i]);
        let span = self.length_at[i] - self.length_at[i - 1];
        let f = if span > 0.0 {
            (d - self.length_at[i - 1]) / span
        } else {
            0.0
        };
        let yaw = (b.1 - a.1).atan2(b.0 - a.0);
        (a.0 + (b.0 - a.0) * f, a.1 + (b.1 - a.1) * f, yaw)
    }
}

/// Appends the points of a cubic Bezier curve (without its first point when `points` is not
/// empty, which is the last point of the curve before).
fn bezier(points: &mut Vec<(f64, f64)>, p: [(f64, f64); 4], steps: u32) {
    let first = u32::from(!points.is_empty());
    for i in first..=steps {
        let t = f64::from(i) / f64::from(steps);
        let u = 1.0 - t;
        let w = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
        let x: f64 = (0..4).map(|k| w[k] * p[k].0).sum();
        let y: f64 = (0..4).map(|k| w[k] * p[k].1).sum();
        points.push((x, y));
    }
}

/// The motion of the whole session, tabulated every 0.1 s.
struct World {
    route: Route,
    /// Distance driven.
    dist: Vec<f64>,
    /// Speed in m/s.
    speed: Vec<f64>,
    /// Turn rate in rad/s, positive counter clockwise.
    turn: Vec<f64>,
    /// Mean current of each of the four drives in A (without noise).
    current: [Vec<f64>; 4],
    /// Temperature of each of the four drives in degrees C (without noise).
    temperature: [Vec<f64>; 4],
    /// The point of the loop where the 5 GHz link is dead.
    dead_center: (f64, f64),
}

/// Share of the load each drive carries (they are never exactly equal).
const LOAD_SHARE: [f64; 4] = [1.0, 1.06, 0.94, 1.02];

impl World {
    fn new() -> Self {
        let route = Route::new();
        let n = (DURATION_S * STEPS) as usize + 1;
        let dt = 1.0 / STEPS;
        let (mut dist, mut speed) = (vec![0.0; n], vec![0.0; n]);
        for i in 1..n {
            let t = i as f64 * dt;
            let remaining = route.length() - dist[i - 1];
            let mut v = speed[i - 1];
            let mut d = dist[i - 1];
            if t > START_S && remaining > 0.02 {
                let target = CRUISE.min((2.0 * ACCEL * remaining).sqrt());
                v += (target - v).clamp(-ACCEL * dt, ACCEL * dt);
                d += v * dt;
            } else if remaining <= 0.02 {
                d = route.length();
                v = 0.0;
            }
            dist[i] = d;
            speed[i] = v;
        }
        let accel: Vec<f64> = (0..n)
            .map(|i| (speed[(i + 1).min(n - 1)] - speed[i]) / dt)
            .collect();
        let yaw: Vec<f64> = dist.iter().map(|&d| route.at(d).2).collect();
        let turn: Vec<f64> = (0..n)
            .map(|i| {
                let mut step = yaw[(i + 1).min(n - 1)] - yaw[i];
                while step > std::f64::consts::PI {
                    step -= std::f64::consts::TAU;
                }
                while step < -std::f64::consts::PI {
                    step += std::f64::consts::TAU;
                }
                step / dt
            })
            .collect();
        let mut current: [Vec<f64>; 4] = Default::default();
        let mut temperature: [Vec<f64>; 4] = Default::default();
        for w in 0..4 {
            let mut heat = 28.0 + w as f64 * 0.6;
            for i in 0..n {
                let slope = 1.5 * (0.02 * dist[i]).sin();
                let drive =
                    0.4 + 14.0 * speed[i] + 40.0 * accel[i].max(0.0) + 25.0 * accel[i].min(0.0);
                let amps = LOAD_SHARE[w] * (drive + if speed[i] > 0.0 { slope } else { 0.0 });
                current[w].push(amps);
                // heating by the current, cooling towards 25 degrees
                heat += (0.0008 * amps * amps - 0.002 * (heat - 25.0)) * dt;
                temperature[w].push(heat);
            }
        }
        let angle = DEAD_ANGLE_DEG.to_radians();
        Self {
            route,
            dist,
            speed,
            turn,
            current,
            temperature,
            dead_center: (LOOP_A * angle.cos(), LOOP_B * angle.sin()),
        }
    }

    fn index(t: f64) -> usize {
        ((t * STEPS).round() as usize).min((DURATION_S * STEPS) as usize)
    }

    fn pose(&self, t: f64) -> (f64, f64, f64) {
        self.route.at(self.dist[Self::index(t)])
    }

    /// Distance to the base in m.
    fn base_distance(&self, t: f64) -> f64 {
        let (x, y, _) = self.pose(t);
        x.hypot(y)
    }

    /// Distance to the centre of the dead zone in m.
    fn dead_distance(&self, t: f64) -> f64 {
        let (x, y, _) = self.pose(t);
        (x - self.dead_center.0).hypot(y - self.dead_center.1)
    }

    /// How far into the fade around the dead zone the rover is: 0 outside, 1 at its edge.
    fn fade(&self, t: f64) -> f64 {
        ((FADE_RADIUS - self.dead_distance(t)) / (FADE_RADIUS - DEAD_RADIUS)).clamp(0.0, 1.0)
    }

    fn dead(&self, t: f64) -> bool {
        self.dead_distance(t) < DEAD_RADIUS
    }

    /// First and last time (s) the 5 GHz link is dead.
    fn dead_span(&self) -> (f64, f64) {
        let times: Vec<f64> = (0..=(DURATION_S * STEPS) as usize)
            .map(|i| i as f64 / STEPS)
            .filter(|&t| self.dead(t))
            .collect();
        (
            *times.first().expect("the loop crosses the dead zone"),
            *times.last().expect("the loop crosses the dead zone"),
        )
    }

    /// Time (s) the rover has driven `d` m.
    fn time_at_distance(&self, d: f64) -> f64 {
        self.dist
            .iter()
            .position(|&x| x >= d)
            .unwrap_or(self.dist.len() - 1) as f64
            / STEPS
    }

    /// Time (s) the rover has arrived at the base.
    fn finish(&self) -> f64 {
        self.time_at_distance(self.route.length() - 0.03)
    }
}

// ---------------------------------------------------------------------------------------------
// The entries
// ---------------------------------------------------------------------------------------------

/// Type, from the model of the rover config, so the sample cannot drift from it.
fn full_type(name: &str) -> String {
    model()
        .into_iter()
        .find(|e| e.name == name)
        .unwrap_or_else(|| panic!("models/rover.toml has no entry {name}"))
        .full_type
}

/// Entries whose file is zstd in the sample (some of both kinds, like the rover config).
const COMPRESSED: [&str; 5] = [
    "joint_states",
    "machine_resources",
    "obrotowa_enabled",
    "manicam_enabled",
    "routerboard_base_link_5ghz",
];

/// Everything one entry needs: times and values from a closure, with its own random source.
struct Maker<'a> {
    clock: &'a Clock,
    out: Vec<EntryPlan>,
}

impl Maker<'_> {
    /// An entry whose records are at the given times (s), values from `value(rnd, recv_ns, t, k)`.
    fn entry(
        &mut self,
        name: &str,
        times: &[f64],
        mut value: impl FnMut(&mut Rnd, i64, f64, usize) -> Option<Val>,
    ) {
        let mut rnd = Rnd::seeded(fnv("sample") ^ fnv(name));
        let mut records = Vec::new();
        for (k, &t) in times.iter().enumerate() {
            let recv_ns = self.clock.at_s(t);
            if let Some(v) = value(&mut rnd, recv_ns, t, k) {
                records.push((recv_ns, v));
            }
        }
        let mut plan = EntryPlan::new(
            name,
            FormatVersion::V3,
            &full_type(name),
            self.clock.start_ns,
        )
        .shuffled_records(&mut rnd, records);
        if COMPRESSED.contains(&name) {
            plan = plan.zstd(3);
        }
        self.out.push(plan);
    }
}

/// `first, first + period, ...` up to the end of the session.
fn every(first: f64, period: f64) -> Vec<f64> {
    let mut times = Vec::new();
    let mut t = first;
    while t <= DURATION_S + 1e-9 {
        times.push(t);
        t += period;
    }
    times
}

/// The plans of every entry of the sample.
fn entries(world: &World, clock: &Clock) -> Vec<EntryPlan> {
    let mut m = Maker {
        clock,
        out: Vec::new(),
    };
    let (dead_from, dead_to) = world.dead_span();
    let finish = world.finish();
    let loop_start = world.time_at_distance(world.route.length_at[240]);

    // switches of the stream handlers and the drives: the value at the start and the changes
    let flag = |m: &mut Maker<'_>, name: &str, changes: &[(f64, bool)]| {
        let times: Vec<f64> = changes.iter().map(|c| c.0).collect();
        m.entry(name, &times, |_, _, _, k| {
            Some(data_msg(Val::Bool(changes[k].1)))
        });
    };
    flag(&mut m, "obrotowa_enabled", &[(0.1, false)]);
    flag(
        &mut m,
        "birds_eye_enabled",
        &[(0.1, false), (START_S + 2.0, true), (finish + 5.0, false)],
    );
    flag(&mut m, "manicam_enabled", &[(0.1, true)]);
    flag(&mut m, "drillcam_enabled", &[(0.1, false)]);
    flag(&mut m, "samplecam_enabled", &[(0.1, false)]);
    flag(&mut m, "dualaxiscam_enabled", &[(0.1, false)]);
    flag(
        &mut m,
        "mast_rear_enabled",
        &[(0.1, true), (START_S - 5.0, false)],
    );
    flag(
        &mut m,
        "oak_enabled",
        &[(0.1, false), (START_S - 5.0, true), (finish + 5.0, false)],
    );
    flag(
        &mut m,
        "realsense_enabled",
        &[(0.1, false), (START_S - 5.0, true)],
    );
    m.entry("vescs_enabled", &[0.1], |_, _, _, _| {
        Some(msg([
            (
                "layout",
                msg([("dim", Val::Array(Vec::new())), ("data_offset", uint(0))]),
            ),
            ("data", Val::PrimArray(vec![uint(1); 4])),
        ]))
    });

    // drive: ERPM of the wheels (two on each side), current, temperature, input voltage
    for w in 0..4 {
        let side = if w < 2 { -1.0 } else { 1.0 };
        m.entry(
            &format!("vesc{}_velocity", w + 1),
            &every(1.0, 1.0),
            |rnd, _, t, _| {
                let i = World::index(t);
                let ms = world.speed[i] + side * world.turn[i] * HALF_TRACK;
                let erpm = ms * ERPM_PER_MS
                    + if ms.abs() > 0.0 {
                        rnd.normal() * 2.0
                    } else {
                        0.0
                    };
                Some(data_msg(Val::Int(erpm.round() as i64)))
            },
        );
    }
    for w in 0..4 {
        m.entry(
            &format!("vesc{}_current", w + 1),
            &every(0.5, 0.5),
            |rnd, _, t, _| {
                let amps = world.current[w][World::index(t)];
                let noise = if world.speed[World::index(t)] > 0.0 {
                    0.25
                } else {
                    0.03
                };
                Some(data_msg(float32(amps + rnd.normal() * noise)))
            },
        );
    }
    for (w, series) in world.temperature.iter().enumerate() {
        m.entry(
            &format!("vesc{}_temperature", w + 1),
            &every(10.0, 10.0),
            |rnd, _, t, _| {
                Some(data_msg(float32(
                    series[World::index(t)] + rnd.normal() * 0.1,
                )))
            },
        );
    }
    m.entry("vesc1_input_voltage", &every(5.0, 5.0), |rnd, _, t, _| {
        let i = World::index(t);
        let load: f64 = (0..4).map(|w| world.current[w][i]).sum::<f64>() / 4.0;
        let battery = 25.2 - 0.0004 * t;
        Some(data_msg(float(battery - 0.05 * load + rnd.normal() * 0.02)))
    });

    // autonomy: one run
    m.entry(
        "autonomy_manager_state",
        &[0.1, START_S, finish + 2.0],
        |_, _, _, k| Some(state_msg([0, 1, 4][k])),
    );
    // planner: sleeping, then verify data, update the map, verify the path, plan; again for the
    // replan at the start of the loop
    let plan_steps: [(f64, u64); 11] = [
        (0.1, 0),
        (START_S + 0.5, 1),
        (START_S + 1.5, 2),
        (START_S + 3.0, 3),
        (START_S + 4.0, 5),
        (START_S + 6.0, 0),
        (loop_start, 1),
        (loop_start + 1.0, 2),
        (loop_start + 2.5, 3),
        (loop_start + 3.5, 5),
        (loop_start + 5.5, 0),
    ];
    let times: Vec<f64> = plan_steps.iter().map(|s| s.0).collect();
    m.entry("path_planner_state", &times, |_, recv, _, k| {
        Some(stamped_state_msg(recv - 40_000_000, plan_steps[k].1))
    });
    // planned paths: the whole route, then what is left of it
    let path_times = [START_S + 5.5, loop_start + 5.0];
    m.entry("path_planner_path", &path_times, |rnd, recv, t, k| {
        let from = if k == 0 {
            0.0
        } else {
            world.dist[World::index(t)]
        };
        let stamp = recv - 30_000_000;
        let poses = 40usize;
        let list = (0..poses)
            .map(|p| {
                let d = from + (world.route.length() - from) * p as f64 / (poses - 1) as f64;
                let (x, y, yaw) = world.route.at(d);
                msg([
                    ("header", header_val(stamp, "map")),
                    (
                        "pose",
                        msg([
                            ("position", point(x, y, 0.0)),
                            ("orientation", yaw_quaternion(yaw, rnd.normal() * 0.0005)),
                        ]),
                    ),
                ])
            })
            .collect();
        Some(msg([
            ("header", header_val(stamp, "map")),
            ("poses", Val::Array(list)),
        ]))
    });

    // log counters: a few at the start of the run, a burst when the 5 GHz link dies
    let errors = counter_times(
        &[
            (START_S + 20.0, 1),
            (dead_from + 2.0, 9),
            (finish + 30.0, 1),
        ],
        1.7,
    );
    m.entry("errors_counter", &errors, |_, _, _, k| {
        Some(data_msg(uint(k as u64)))
    });
    let warnings = counter_times(
        &[
            (START_S + 20.0, 2),
            (dead_from - 25.0, 6),
            (dead_from + 4.0, 14),
            (dead_to + 3.0, 3),
        ],
        3.1,
    );
    m.entry("warnings_counter", &warnings, |_, _, _, k| {
        Some(data_msg(uint(k as u64)))
    });

    // radio
    for (name, five) in [("2_4ghz", false), ("5ghz", true)] {
        m.entry(
            &format!("routerboard_base_link_{name}"),
            &every(3.0, 3.0),
            |rnd, recv, t, _| Some(link(world, rnd, recv, t, five)),
        );
    }
    for (name, five) in [("2_4_ghz", false), ("5_ghz", true)] {
        m.entry(&format!("ping_{name}"), &every(1.0, 1.0), |rnd, _, t, _| {
            if five && world.dead(t) {
                // no answer from the station: the ping node publishes nothing
                return None;
            }
            let near = world.base_distance(t);
            let (base, per_m, fade) = if five {
                (2.0, 0.08, 14.0)
            } else {
                (3.0, 0.12, 22.0)
            };
            let mut ms = base + per_m * near + fade * world.fade(t).powi(2) + rnd.normal() * 0.4;
            if rnd.chance(0.012) {
                ms += rnd.float(25.0, 70.0);
            }
            Some(data_msg(float32(ms.max(0.8))))
        });
    }

    // computer, CAN, joints, pose
    m.entry("machine_resources", &every(3.0, 3.0), |rnd, recv, t, k| {
        let i = World::index(t);
        let busy = if world.speed[i] > 0.0 { 1.0 } else { 0.0 };
        let cpu = (0..12)
            .map(|_| uint(((8.0 + 22.0 * busy) * rnd.float(0.4, 1.6)) as u64))
            .collect();
        Some(msg([
            (
                "timestamp",
                crate::entries::time_val(stamp_before(rnd, recv)),
            ),
            ("hostname", text("jetson")),
            ("cpu_percent", Val::PrimArray(cpu)),
            ("ram_total", uint(30_990)),
            (
                "ram_available",
                uint(24_000 - (t * 1.5) as u64 + rnd.range(0, 80) as u64),
            ),
            (
                "ram_used",
                uint(5_900 + (t * 1.2) as u64 + rnd.range(0, 80) as u64),
            ),
            (
                "network_received_bps",
                uint((60_000.0 + 700_000.0 * busy * rnd.unit()) as u64),
            ),
            (
                "network_sent_bps",
                uint((20_000.0 + 250_000.0 * busy * rnd.unit()) as u64),
            ),
            (
                "cpu_temp",
                float32(40.0 + 10.0 * (1.0 - (-t / 400.0).exp()) + rnd.normal() * 0.4),
            ),
            ("disk_total_mb", uint(1_906_000)),
            ("disk_used_mb", uint(210_000 + k as u64 * 3)),
            ("disk_available_mb", uint(1_696_000 - k as u64 * 3)),
        ]))
    });
    m.entry(
        "rover_can_driver_devices_status",
        &every(4.0, 4.0),
        |rnd, _, t, _| Some(can_status(rnd, t)),
    );
    m.entry("joint_states", &every(0.5, 0.5), |rnd, recv, t, _| {
        let i = World::index(t);
        let wheel = world.dist[i] / WHEEL_RADIUS;
        let spin = world.speed[i] / WHEEL_RADIUS;
        let stamp = stamp_before(rnd, recv);
        let position: Vec<Val> = (0..JOINTS.len())
            .map(|j| {
                let value = match j {
                    1 | 2 | 4 | 5 => wheel + 0.01 * j as f64,
                    0 | 3 => 0.02 * (0.5 * world.dist[i]).sin(),
                    // the arm is stowed
                    j => 0.003 * j as f64,
                };
                float(value)
            })
            .collect();
        let velocity: Vec<Val> = (0..JOINTS.len())
            .map(|j| {
                float(if matches!(j, 1 | 2 | 4 | 5) {
                    spin
                } else {
                    0.0
                })
            })
            .collect();
        let effort: Vec<Val> = (0..JOINTS.len()).map(|_| float(0.0)).collect();
        Some(msg([
            ("header", header_val(stamp, "")),
            ("name", Val::Array(JOINTS.iter().map(|n| text(n)).collect())),
            ("position", Val::PrimArray(position)),
            ("velocity", Val::PrimArray(velocity)),
            ("effort", Val::PrimArray(effort)),
        ]))
    });
    m.entry("robot_pose", &every(1.0, 1.0), |rnd, recv, t, _| {
        let (x, y, yaw) = world.pose(t);
        let stamp = stamp_before(rnd, recv);
        Some(msg([
            ("header", header_val(stamp, "map")),
            (
                "pose",
                msg([
                    (
                        "position",
                        point(
                            x + rnd.normal() * 0.02,
                            y + rnd.normal() * 0.02,
                            0.003 + rnd.normal() * 0.0005,
                        ),
                    ),
                    (
                        "orientation",
                        yaw_quaternion(yaw + rnd.normal() * 0.004, rnd.normal() * 0.001),
                    ),
                ]),
            ),
        ]))
    });
    m.out
}

/// Times of counter changes: `(start, count)` groups of `count` increments about `gap` s apart
/// (a little irregular but deterministic), preceded by the value 0 at the start of the session.
fn counter_times(groups: &[(f64, u32)], gap: f64) -> Vec<f64> {
    let mut times = vec![0.1];
    for &(start, count) in groups {
        for k in 0..count {
            let wobble = 0.6 * ((f64::from(k) * 2.399 + start).sin());
            times.push(((start + f64::from(k) * gap + wobble) * 10.0).round() / 10.0);
        }
    }
    times.sort_by(f64::total_cmp);
    times.dedup();
    times
}

/// `scorpio_interfaces/RouterboardLink` of one radio at time `t`.
fn link(world: &World, rnd: &mut Rnd, recv: i64, t: f64, five: bool) -> Val {
    let stamp = stamp_before(rnd, recv);
    let near = world.base_distance(t);
    let fade = world.fade(t);
    let up = !(five && world.dead(t));
    // 2.4 GHz reaches farther but is slower; 5 GHz is faster and fades faster
    let (ip, interface, mac, per_m, top_rate, fade_db) = if five {
        ("192.0.2.12", "wlan2", "D4:CA:6D:12:34:57", 1.1, 866.0, 25.0)
    } else {
        ("192.0.2.2", "wlan1", "D4:CA:6D:12:34:56", 0.7, 300.0, 14.0)
    };
    let signal = -46.0 - per_m * near - fade_db * fade + rnd.normal() * 1.0;
    let strength = ((signal + 90.0) / 45.0).clamp(0.05, 1.0);
    let rate = |rnd: &mut Rnd| (top_rate * strength * rnd.float(0.85, 1.0)).round();
    let nan = f64::NAN;
    let (signal, tx, rx, tx_bps, rx_bps) = if up {
        let (tx, rx) = (rate(rnd), rate(rnd));
        let busy = if world.speed[World::index(t)] > 0.0 {
            1.0
        } else {
            0.1
        };
        (
            signal,
            tx,
            rx,
            rnd.float(0.002, 0.03) * tx * 1e6 * busy,
            rnd.float(0.002, 0.03) * rx * 1e6 * busy,
        )
    } else {
        (nan, nan, nan, nan, nan)
    };
    msg([
        ("header", header_val(stamp, "")),
        ("ip_address", text(ip)),
        ("router_connected", Val::Bool(true)),
        ("link_up", Val::Bool(up)),
        ("interface", text(if up { interface } else { "" })),
        ("mac_address", text(mac)),
        ("signal_dbm", float32(signal)),
        ("tx_rate_mbps", float32(tx)),
        ("rx_rate_mbps", float32(rx)),
        ("tx_throughput_bps", float(tx_bps)),
        ("rx_throughput_bps", float(rx_bps)),
    ])
}

/// Devices of `CbHeartbeatStatusArray` (name, type, CAN id), as in `entries::can_status`.
const CAN_DEVICES: [(&str, &str, u64); 7] = [
    ("drive_wheel_1", "vesc", 1),
    ("drive_wheel_2", "vesc", 2),
    ("drive_wheel_3", "vesc", 3),
    ("drive_wheel_4", "vesc", 4),
    ("signaller", "can_board", 48),
    ("mast", "can_board", 49),
    ("science", "can_board", 50),
];
/// The CAN board `mast` loses its heartbeat from `RESTART_FROM` to `RESTART_TO` (s) and comes
/// back as a new start (`restart_counter` 1, `time_from_last_restart` from 0).
const RESTART_DEVICE: &str = "mast";
const RESTART_FROM: f64 = 418.0;
const RESTART_TO: f64 = 426.0;

/// The status of the seven CAN devices at time `t`; the devices have been up for an hour at the
/// start of the session.
fn can_status(rnd: &mut Rnd, t: f64) -> Val {
    let devices = CAN_DEVICES
        .iter()
        .map(|&(name, kind, id)| {
            let restarting = name == RESTART_DEVICE && (RESTART_FROM..RESTART_TO).contains(&t);
            let restarted = name == RESTART_DEVICE && t >= RESTART_TO;
            let since = if restarted {
                t - RESTART_TO
            } else {
                3600.0 + t
            };
            let silence = if restarting {
                t - RESTART_FROM + 0.4
            } else {
                rnd.float(0.0005, 0.0015)
            };
            msg([
                ("any_heartbeat_received", Val::Bool(!restarting)),
                ("restart_counter", uint(u64::from(restarted))),
                ("time_from_last_restart", float32(since)),
                ("time_from_last_heartbeat", float32(silence)),
                ("device_name", text(name)),
                ("device_type", text(kind)),
                ("can_id", uint(id)),
            ])
        })
        .collect();
    msg([("data", Val::Array(devices))])
}
