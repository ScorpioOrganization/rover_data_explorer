/* RDE mock: fake data generation. Deterministic (seeded PRNG). */
(function () {
  'use strict';
  var RDE = window.RDE = window.RDE || {};
  var DUR = 4320, T0 = 12 * 3600 + 58 * 60 + 1;
  RDE.DUR = DUR; RDE.T0 = T0;
  RDE.S = { timeMode: 'clock' };

  function mulberry32(a) {
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hashStr(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  RDE.rng = mulberry32; RDE.hash = hashStr;
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  RDE.pad = pad;
  RDE.fmtClock = function (t) {
    var s = Math.floor(T0 + t) % 86400;
    return pad((s / 3600) | 0) + ':' + pad(((s / 60) | 0) % 60) + ':' + pad(s % 60);
  };
  RDE.fmtRel = function (t) {
    t = Math.max(0, Math.floor(t));
    return 'T+' + pad((t / 3600) | 0) + ':' + pad(((t / 60) | 0) % 60) + ':' + pad(t % 60);
  };
  RDE.fmt = function (t) { return RDE.S.timeMode === 'rel' ? RDE.fmtRel(t) : RDE.fmtClock(t); };
  RDE.fmtShort = function (t) {
    if (RDE.S.timeMode === 'rel') { t = Math.max(0, Math.round(t)); return 'T+' + pad((t / 3600) | 0) + ':' + pad(((t / 60) | 0) % 60); }
    var s = Math.round(T0 + t) % 86400; return pad((s / 3600) | 0) + ':' + pad(((s / 60) | 0) % 60);
  };
  RDE.fmtDur = function (s) {
    s = Math.round(s); var m = Math.floor(s / 60), r = s % 60;
    if (m >= 60) return Math.floor(m / 60) + ' h ' + (m % 60) + ' min';
    return m ? m + ' min ' + r + ' s' : r + ' s';
  };
  RDE.clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };

  /* ---------- events ---------- */
  RDE.STOPPED = [[849, 879], [1864, 1939], [3119, 3134]];
  RDE.ERRORS = [412, 851, 1250, 1870, 2600, 3125];
  RDE.AUTONOMY = [
    [0, 120, 'IDLE'], [120, 840, 'DRIVE'], [840, 905, 'RECOVERY'], [905, 1860, 'DRIVE'], [1860, 1950, 'RECOVERY'],
    [1950, 2500, 'DRIVE'], [2500, 2530, 'PLANNING'], [2530, 3100, 'DRIVE'], [3100, 3150, 'FAIL'], [3150, 3175, 'CANCEL'],
    [3175, 3500, 'IDLE'], [3500, 4190, 'DRIVE'], [4190, 4320, 'IDLE']
  ];
  RDE.AUTO_COL = { IDLE: '#6b7280', PLANNING: '#4fd1c5', DRIVE: '#4e9af1', RECOVERY: '#f2a93b', CANCEL: '#a98bf2', FAIL: '#e5484d' };
  RDE.SAFE_COL = { IDLE: '#6b7280', OK: '#3d8f62', SLOWED: '#f2a93b', STOPPED: '#e5484d', BACKING_OFF: '#a98bf2' };
  var SAFE_NAMES = ['IDLE', 'OK', 'SLOWED', 'STOPPED', 'BACKING_OFF'];
  RDE.SAFE_NAMES = SAFE_NAMES;
  (function () {
    var arr = new Array(DUR + 1), i;
    for (i = 0; i <= DUR; i++) arr[i] = 1;
    function fill(a, b, v) { for (var k = a; k < b && k <= DUR; k++) arr[k] = v; }
    fill(0, 120, 0); fill(4200, DUR + 1, 0);
    [[300, 380], [2200, 2290], [3300, 3350]].forEach(function (r) { fill(r[0], r[1], 2); });
    [[879, 895], [1939, 1955]].forEach(function (r) { fill(r[0], r[1], 4); });
    RDE.STOPPED.forEach(function (r) { fill(r[0], r[1], 3); });
    RDE.safetyIdx = arr;
    var bands = [], cur = arr[0], st = 0;
    for (i = 1; i <= DUR; i++) { if (arr[i] !== cur) { bands.push([st, i, SAFE_NAMES[cur]]); cur = arr[i]; st = i; } }
    bands.push([st, DUR, SAFE_NAMES[cur]]);
    RDE.SAFETY = bands;
  })();

  /* ---------- route, pose, terrain ---------- */
  RDE.GOALS = [{ n: 'G1', x: 70, y: 21 }, { n: 'G2', x: 56, y: -26 }, { n: 'G3', x: -12, y: -37 }, { n: 'G4', x: 28, y: -4 }];
  RDE.DEAD = { x: 55, y: -25, r: 9 };
  var HILL = { x: 42, y: -14 };
  RDE.terrain = function (x, y) {
    var dx = x - HILL.x, dy = y - HILL.y;
    return 2.6 + 1.2 * Math.sin(x / 14) + 0.9 * Math.cos(y / 11) + 6.5 * Math.exp(-(dx * dx + dy * dy) / (2 * 9 * 9)) + 1.5 * Math.exp(-((x + 12) * (x + 12) + (y + 30) * (y + 30)) / 120);
  };
  var lap = [[0, 0], [12, 9], [26, 19], [40, 27], [56, 27], [70, 21], [77, 9], [71, -3], [58, -9], [44, -5], [30, 3], [16, 1], [4, -8],
    [-8, -18], [-17, -30], [-12, -37], [0, -33], [14, -27], [26, -20], [38, -14], [48, -18], [56, -26], [62, -33], [52, -38], [40, -35], [30, -30],
    [22, -16], [28, -4], [42, 6], [52, 14], [40, 18], [28, 12], [18, 6], [8, 0], [0, 0]];
  var rr = mulberry32(77);
  function jitter(a, amp) { return a.map(function (p, i) { return (i === 0 || i === a.length - 1) ? p.slice() : [p[0] + (rr() - 0.5) * amp, p[1] + (rr() - 0.5) * amp]; }); }
  var route = lap.concat(jitter(lap, 7).slice(1), jitter(lap, 7).slice().reverse().slice(1), jitter(lap, 9).slice(1));

  function cr(p0, p1, p2, p3, t) {
    var t2 = t * t, t3 = t2 * t;
    return [0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
      0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)];
  }
  function dense(wig) {
    var pts = [], n = route.length, i, k;
    for (i = 0; i < n - 1; i++) {
      var p0 = route[Math.max(0, i - 1)], p1 = route[i], p2 = route[i + 1], p3 = route[Math.min(n - 1, i + 2)];
      for (k = 0; k < 12; k++) pts.push(cr(p0, p1, p2, p3, k / 12));
    }
    pts.push(route[n - 1].slice());
    // cumulative arc, then wiggle
    var arc = [0], L = 0;
    for (i = 1; i < pts.length; i++) { L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); arc.push(L); }
    var out = pts.map(function (p, i) {
      var a = pts[Math.min(pts.length - 1, i + 1)], b = pts[Math.max(0, i - 1)];
      var tx = a[0] - b[0], ty = a[1] - b[1], tl = Math.hypot(tx, ty) || 1;
      var taper = Math.min(1, arc[i] / 15, (L - arc[i]) / 15);
      var o = wig * Math.sin(arc[i] / 3.1) * taper;
      return [p[0] - ty / tl * o, p[1] + tx / tl * o];
    });
    var L2 = 0, cum = [0];
    for (i = 1; i < out.length; i++) { L2 += Math.hypot(out[i][0] - out[i - 1][0], out[i][1] - out[i - 1][1]); cum.push(L2); }
    return { pts: out, cum: cum, L: L2 };
  }
  var lo = 0, hi = 3, best = dense(0), a;
  for (a = 0; a < 12; a++) { var mid = (lo + hi) / 2; best = dense(mid); if (best.L < 1900) lo = mid; else hi = mid; }
  var D = best;
  RDE.pathLength = D.L;

  // speed profile -> arc(t)
  var N = DUR + 1;
  var px = new Float64Array(N), py = new Float64Array(N), pz = new Float64Array(N), pyaw = new Float64Array(N), pspeed = new Float64Array(N);
  (function () {
    var sp = new Float64Array(N), i, tot = 0;
    var r2 = mulberry32(5);
    for (i = 0; i < N; i++) {
      var stopped = false;
      for (var k = 0; k < RDE.STOPPED.length; k++) if (i >= RDE.STOPPED[k][0] && i < RDE.STOPPED[k][1]) stopped = true;
      var idle = i < 120 || i >= 4200 || (i >= 3150 && i < 3500);
      sp[i] = (stopped || idle) ? 0 : Math.max(0.2, 0.75 + 0.35 * Math.sin(i / 90) + 0.15 * Math.sin(i / 17) + (r2() - 0.5) * 0.1);
      tot += sp[i];
    }
    var arcT = new Float64Array(N), acc = 0;
    for (i = 0; i < N; i++) { arcT[i] = acc; acc += sp[i]; }
    var scale = D.L / acc, j = 0;
    for (i = 0; i < N; i++) {
      var s = arcT[i] * scale * 0.9999;
      while (j < D.cum.length - 2 && D.cum[j + 1] < s) j++;
      var f = (s - D.cum[j]) / ((D.cum[j + 1] - D.cum[j]) || 1);
      px[i] = D.pts[j][0] + (D.pts[j + 1][0] - D.pts[j][0]) * f;
      py[i] = D.pts[j][1] + (D.pts[j + 1][1] - D.pts[j][1]) * f;
      pz[i] = RDE.terrain(px[i], py[i]);
      pyaw[i] = Math.atan2(D.pts[j + 1][1] - D.pts[j][1], D.pts[j + 1][0] - D.pts[j][0]) * 180 / Math.PI;
      pspeed[i] = sp[i] * scale;
    }
  })();
  RDE.px = px; RDE.py = py; RDE.pz = pz; RDE.pyaw = pyaw; RDE.pspeed = pspeed;
  RDE.poseAt = function (t) {
    t = RDE.clamp(t, 0, DUR); var i = Math.min(DUR - 1, Math.floor(t)), f = t - i;
    var dy = pyaw[i + 1] - pyaw[i]; if (dy > 180) dy -= 360; if (dy < -180) dy += 360;
    return { x: px[i] + (px[i + 1] - px[i]) * f, y: py[i] + (py[i + 1] - py[i]) * f, z: pz[i] + (pz[i + 1] - pz[i]) * f, yaw: pyaw[i] + dy * f };
  };

  /* ---------- signals ---------- */
  function sigAt(x, y, band5) {
    var d = Math.hypot(x, y);
    var dz = Math.hypot(x - RDE.DEAD.x, y - RDE.DEAD.y);
    if (band5) return -45 - 40 * (d / 85) - 38 * Math.exp(-dz * dz / (2 * 7.5 * 7.5));
    return -42 - 32 * (d / 85) - 14 * Math.exp(-dz * dz / (2 * 7.5 * 7.5));
  }
  RDE.sigAt = sigAt;

  var cache = {};
  function mk(t, v, unit, kind, extra) { return Object.assign({ t: t, v: v, unit: unit || '', kind: kind || 'num' }, extra || {}); }

  function buildRouter(band5, seed) {
    var r = mulberry32(seed), n = 1440, tt = [], ss = [], up = [], txs = [], rxs = [], i;
    for (i = 0; i < n; i++) {
      var t = i * 3 + r() * 0.3;
      var p = RDE.poseAt(t);
      var sg = sigAt(p.x, p.y, band5) + (r() - 0.5) * 3 + 2 * Math.sin(t / 55);
      if (band5 && sg < -101) continue; // no record while the link is down
      tt.push(t); ss.push(sg);
      up.push(sg < -96 ? 0 : 1);
      var tx = RDE.clamp(15 + (sg + 90) * 5.5 + (r() - 0.5) * 12, 1, 300);
      txs.push(tx); rxs.push(RDE.clamp(tx * 0.8 + (r() - 0.5) * 10, 1, 300));
    }
    return { t: Float64Array.from(tt), sig: Float64Array.from(ss), up: Float64Array.from(up), tx: Float64Array.from(txs), rx: Float64Array.from(rxs) };
  }
  var RB5 = buildRouter(true, 11), RB24 = buildRouter(false, 12);
  RDE.rb5 = RB5; RDE.rb24 = RB24;

  var VESC = (function () {
    var n = 2 * DUR + 1, t = new Float64Array(n), cur = [], i, w;
    for (i = 0; i < n; i++) t[i] = i * 0.5;
    var r = mulberry32(33);
    for (w = 0; w < 4; w++) {
      var c = new Float64Array(n);
      for (i = 0; i < n; i++) {
        var ti = Math.min(DUR - 1, Math.floor(t[i]));
        var sp = pspeed[ti], ds = Math.max(0.2, pspeed[ti]);
        var slope = (pz[ti + 1] - pz[ti]) / ds;
        var idle = sp < 0.01;
        var v = idle ? 2.0 + r() * 0.3 : 2.4 + 5.5 * Math.min(1.5, sp / 0.45) + 20 * Math.max(0, slope) * 0.9 + (w - 1.5) * 0.35 + (r() - 0.5) * 1.1;
        if (!idle && r() < 0.004) v += 4 + r() * 3;
        c[i] = RDE.clamp(v, 2, 15);
      }
      cur.push(c);
    }
    var volt = new Float64Array(n), temp = [], vel = [];
    var vmin = 1e9, vmax = -1e9;
    for (i = 0; i < n; i++) {
      var avg = (cur[0][i] + cur[1][i] + cur[2][i] + cur[3][i]) / 4;
      volt[i] = 48 - 2.6 * Math.pow(t[i] / DUR, 0.9) - 0.1 * (avg - 3) + (r() - 0.5) * 0.04;
      vmin = Math.min(vmin, volt[i]); vmax = Math.max(vmax, volt[i]);
    }
    for (i = 0; i < n; i++) volt[i] = 45.2 + (volt[i] - vmin) * (48.0 - 45.2) / (vmax - vmin);
    var tmax = 0;
    for (w = 0; w < 4; w++) {
      var T = new Float64Array(n), cT = 30;
      for (i = 0; i < n; i++) { cT += ((26 + 2.4 * cur[w][i]) - cT) * 0.5 / 260; T[i] = cT; tmax = Math.max(tmax, cT); }
      temp.push(T);
      var V = new Float64Array(n);
      for (i = 0; i < n; i++) V[i] = (pspeed[Math.min(DUR - 1, Math.floor(t[i]))] / 0.45) * 4200 * (w % 2 ? 1 : 0.98) + (r() - 0.5) * 150;
      vel.push(V);
    }
    var k = 31 / (tmax - 30);
    temp.forEach(function (T) { for (var q = 0; q < n; q++) T[q] = 30 + (T[q] - 30) * k; });
    return { t: t, cur: cur, volt: volt, temp: temp, vel: vel };
  })();
  RDE.vesc = VESC;

  /* ---------- data tree ---------- */
  function f(n, u, k, x) { return Object.assign({ n: n, u: u || '', k: k || 'num' }, x || {}); }
  var topics = [];
  function T(name, type, rate, fields, x) { topics.push(Object.assign({ name: name, type: type, rate: rate, count: Math.round(rate * DUR), fields: fields }, x || {})); }
  T('robot_pose', 'geometry_msgs/PoseStamped', 1, [f('header.frame_id', '', 'text'), f('pose.position.x', 'm', 'num', { pos: 1 }), f('pose.position.y', 'm', 'num', { pos: 1 }), f('pose.position.z', 'm'),
    f('pose.orientation.x'), f('pose.orientation.y'), f('pose.orientation.z'), f('pose.orientation.w'), f('yaw', 'deg', 'num', { derived: 1 })], { note: 'Timestamps are receive time, 100 ms resolution.' });
  var rbf = function () { return [f('signal_dbm', 'dBm'), f('tx_rate_mbps', 'Mbps'), f('rx_rate_mbps', 'Mbps'), f('tx_throughput_bps', 'bps'), f('rx_throughput_bps', 'bps'), f('link_up', '', 'bool'), f('router_connected', '', 'bool'), f('interface', '', 'text'), f('ip_address', '', 'text')]; };
  T('routerboard_base_link_5ghz', 'scorpio_interfaces/RouterboardLink', 1 / 3, rbf(), { note: 'Published every 3 s. No records while the link is down (see gaps on the timeline).' });
  T('routerboard_base_link_2_4ghz', 'scorpio_interfaces/RouterboardLink', 1 / 3, rbf());
  T('ping_5_ghz', 'std_msgs/Float32', 1, [f('data', 'ms')]);
  T('ping_2_4_ghz', 'std_msgs/Float32', 1, [f('data', 'ms')]);
  [1, 2, 3, 4].forEach(function (i) { T('vesc' + i + '_current', 'std_msgs/Float32', 2, [f('data', 'A')], i === 1 ? { note: 'Timestamps are receive time, 100 ms resolution. Values have 6 decimals.' } : null); });
  [1, 2, 3, 4].forEach(function (i) { T('vesc' + i + '_temperature', 'std_msgs/Float32', 1, [f('data', 'deg C')]); });
  [1, 2, 3, 4].forEach(function (i) { T('vesc' + i + '_velocity', 'std_msgs/Int32', 2, [f('data', 'ERPM')]); });
  [1, 2, 3, 4].forEach(function (i) { T('vesc' + i + '_input_voltage', 'std_msgs/Float64', 2, [f('data', 'V')]); });
  T('machine_resources', 'scorpio_interfaces/MachineResources', 1, [f('cpu_percent[]', '%'), f('ram_used', 'MB'), f('cpu_temp', 'deg C'), f('disk_available_mb', 'MB')]);
  T('safety_monitor_state', 'scorpio_interfaces/SafetyMonitorState', 2, [f('state', '', 'enum', { e: SAFE_NAMES }), f('latched', '', 'bool'), f('reason', '', 'text'), f('speed_scale'), f('pitch', 'deg'), f('roll', 'deg'), f('obstacle_distance', 'm')]);
  T('autonomy_manager_state', 'scorpio_interfaces/AutonomyState', 1, [f('state', '', 'enum', { e: ['IDLE', 'PLANNING', 'DRIVE', 'RECOVERY', 'CANCEL', 'FAIL'] })]);
  T('autonomy_manager_status', 'scorpio_interfaces/AutonomyStatus', 1, [f('instruction', '', 'text'), f('recovery_rung', '', 'enum', { e: ['NONE', 'WAIT', 'LOOK_AROUND', 'RETRACE', 'RELAXED', 'CLEAR_MAP', 'DIRECT'] }), f('failures')]);
  T('path_planner_goal_reached', 'scorpio_interfaces/PathPlannerResult', 0.01, [f('result', '', 'enum', { e: ['REACHED', 'NOT_REACHED', 'REFUSED', 'CANCELED'] }), f('reason', '', 'text')]);
  T('path_planner_path', 'nav_msgs/Path', 0.2, [f('poses[]', '', 'path', { badge: 'path' })]);
  T('errors_counter', 'std_msgs/UInt16', 1, [f('data')]);
  T('warnings_counter', 'std_msgs/UInt16', 1, [f('data')]);
  T('rover_can_driver_devices_status', 'scorpio_interfaces/CbHeartbeatStatus[]', 1, [f('device_name', '', 'text'), f('restart_counter'), f('time_from_last_heartbeat', 'ms')]);
  T('joint_states', 'sensor_msgs/JointState', 10, [f('name[]', '', 'text'), f('position[]', 'rad'), f('velocity[]', 'rad/s'), f('effort[]', 'Nm')]);
  T('r3v_voxels', 'r3v_interfaces/VoxelMapUpdate', 2, [f('voxels', '', 'vox', { badge: '3D voxels' }), f('resolution', 'm')], { badge: '3D voxels 0.02 m', note: 'Voxel updates only. The renderer rebuilds the map from all updates up to the playhead.' });
  T('cmd_vel', 'geometry_msgs/Twist', 10, [f('linear.x', 'm/s'), f('angular.z', 'rad/s')]);
  T('imu_data', 'sensor_msgs/Imu', 50, [f('angular_velocity.z', 'rad/s'), f('linear_acceleration.x', 'm/s2'), f('linear_acceleration.z', 'm/s2')], { note: 'Timestamps are receive time, 100 ms resolution.' });
  T('odom', 'nav_msgs/Odometry', 20, [f('pose.pose.position.x', 'm', 'num', { pos: 1 }), f('pose.pose.position.y', 'm', 'num', { pos: 1 }), f('twist.twist.linear.x', 'm/s')]);
  T('lidar_points', 'sensor_msgs/PointCloud2', 10, [f('width'), f('height')]);
  RDE.topics = topics;
  RDE.moreTopics = 61 - topics.length;
  RDE.topicByName = {}; topics.forEach(function (t) { RDE.topicByName[t.name] = t; });
  RDE.fields = [];
  topics.forEach(function (t) {
    t.fields.forEach(function (fl) {
      fl.fid = t.name + '.' + fl.n; fl.topic = t.name;
      RDE.fields.push(fl);
    });
  });
  RDE.fieldByFid = {}; RDE.fields.forEach(function (fl) { RDE.fieldByFid[fl.fid] = fl; });
  RDE.TIME = '@time';
  RDE.fieldByFid['@time'] = { fid: '@time', n: 'Time', u: 's', k: 'num', topic: 'builtin', builtin: 1 };
  RDE.TIME_HELP = 'Time is always available. With fields from one topic it uses that topic\'s timestamps (receive time). With fields from several topics it uses the timestamps of the base topic chosen in Align on.';
  var ALIAS = { routerboard_base_link_5ghz: 'routerboard 5 GHz', routerboard_base_link_2_4ghz: 'routerboard 2.4 GHz' };
  RDE.label = function (fid) {
    var fl = RDE.fieldByFid[fid]; if (!fl) return fid;
    if (fl.builtin) return 'Time (built-in)';
    if (fl.n === 'data') return fl.topic;
    return (ALIAS[fl.topic] || fl.topic) + ' > ' + fl.n;
  };
  RDE.shortLabel = function (fid) {
    var fl = RDE.fieldByFid[fid]; if (!fl) return fid;
    if (fl.n === 'data') return fl.topic;
    return fl.topic === 'routerboard_base_link_5ghz' ? '5GHz ' + fl.n : fl.topic === 'routerboard_base_link_2_4ghz' ? '2.4GHz ' + fl.n : fl.n;
  };
  RDE.isNumeric = function (fid) { var fl = RDE.fieldByFid[fid]; return !!fl && (fl.k === 'num' || fl.k === 'bool' || fl.k === 'enum'); };

  /* ---------- series ---------- */
  var RANGE = { 'A': [2, 15], 'V': [44, 49], 'deg C': [28, 62], 'dBm': [-90, -45], 'ms': [4, 60], 'm': [0, 10], 'deg': [-20, 20], '%': [10, 90], 'ERPM': [-5000, 5000], 'bps': [1e6, 5e7], 'Mbps': [10, 200], 'MB': [200, 4000], 'rad': [-3, 3], 'rad/s': [-2, 2], 'Nm': [-10, 10], 'm/s': [0, 1.2], 'm/s2': [-2, 12], 'ms2': [0, 1] };
  RDE.unitRange = function (u) { return RANGE[u] || [0, 100]; };
  RDE.series = function (fid) {
    if (cache[fid]) return cache[fid];
    var fl = RDE.fieldByFid[fid], s = null, i, n;
    if (!fl) return null;
    if (fid === '@time') { var tv = Float64Array.from({ length: N }, function (_, k) { return k; }); cache[fid] = mk(tv, tv, 's', 'num'); return cache[fid]; }
    var tp = fl.topic, m;
    if (tp === 'robot_pose' && fl.n.indexOf('pose.position') === 0) {
      var arr = fl.n.slice(-1) === 'x' ? px : fl.n.slice(-1) === 'y' ? py : pz;
      s = mk(Float64Array.from({ length: N }, function (_, k) { return k; }), arr, 'm');
    } else if (tp === 'robot_pose' && fl.n === 'yaw') {
      s = mk(Float64Array.from({ length: N }, function (_, k) { return k; }), pyaw, 'deg');
    } else if (tp === 'routerboard_base_link_5ghz' || tp === 'routerboard_base_link_2_4ghz') {
      var R = tp === 'routerboard_base_link_5ghz' ? RB5 : RB24;
      var map = { signal_dbm: R.sig, tx_rate_mbps: R.tx, rx_rate_mbps: R.rx, link_up: R.up, router_connected: R.up };
      if (map[fl.n]) s = mk(R.t, map[fl.n], fl.u, fl.k);
      else if (fl.n === 'tx_throughput_bps' || fl.n === 'rx_throughput_bps') s = mk(R.t, Float64Array.from(fl.n[0] === 't' ? R.tx : R.rx, function (v) { return v * 1e6 * 0.35; }), 'bps');
    } else if ((m = /^vesc(\d)_(current|temperature|velocity|input_voltage)$/.exec(tp))) {
      var w = +m[1] - 1;
      var v = m[2] === 'current' ? VESC.cur[w] : m[2] === 'temperature' ? VESC.temp[w] : m[2] === 'velocity' ? VESC.vel[w] : VESC.volt;
      if (m[2] === 'input_voltage' && w > 0) { v = Float64Array.from(VESC.volt, function (x, k) { return x - 0.02 * w + 0.01 * Math.sin(k / 40 + w); }); }
      s = mk(VESC.t, v, fl.u);
    } else if (tp === 'safety_monitor_state' && fl.n === 'state') {
      s = mk(Float64Array.from({ length: N }, function (_, k) { return k; }), Float64Array.from(RDE.safetyIdx), '', 'enum', { e: SAFE_NAMES });
    }
    if (!s) {
      var h = hashStr(fid), r = mulberry32(h), period = Math.max(1, 1 / (RDE.topicByName[tp].rate || 1));
      period = Math.max(period, 2);
      n = Math.floor(DUR / period) + 1;
      var t = new Float64Array(n), v2 = new Float64Array(n);
      var rg = RDE.unitRange(fl.u), span = rg[1] - rg[0];
      var ph = (h % 628) / 100, pw = 150 + (h % 500), walk = 0.5;
      for (i = 0; i < n; i++) {
        t[i] = i * period;
        walk += (r() - 0.5) * 0.06; walk = RDE.clamp(walk, 0.1, 0.9);
        var u = 0.5 + 0.28 * Math.sin(t[i] / pw + ph) + 0.12 * Math.sin(t[i] / (pw / 7) + ph * 2) + (walk - 0.5) * 0.4 + (r() - 0.5) * 0.04;
        if (fl.k === 'bool') v2[i] = u > 0.12 ? 1 : 0;
        else if (fl.k === 'enum') v2[i] = Math.floor(RDE.clamp(u, 0, 0.999) * fl.e.length);
        else v2[i] = rg[0] + span * RDE.clamp(u, 0, 1);
      }
      s = mk(t, v2, fl.u, fl.k, fl.e ? { e: fl.e } : null);
    }
    cache[fid] = s; return s;
  };
  function bs(a, t) { var lo2 = 0, hi2 = a.length - 1; while (lo2 < hi2) { var m2 = (lo2 + hi2 + 1) >> 1; if (a[m2] <= t) lo2 = m2; else hi2 = m2 - 1; } return lo2; }
  RDE.bsearch = bs;
  RDE.interp = function (s, t, maxGap) {
    var a = s.t, i = bs(a, t);
    if (t < a[0] || t > a[a.length - 1]) return NaN;
    if (i >= a.length - 1) return s.v[a.length - 1];
    var t0 = a[i], t1 = a[i + 1];
    if (maxGap && (t1 - t0) > maxGap) return NaN;
    if (s.kind !== 'num') return s.v[i];
    return s.v[i] + (s.v[i + 1] - s.v[i]) * (t - t0) / (t1 - t0 || 1);
  };
  var atPose = {};
  RDE.valAtPoses = function (fid, tol) {
    var key = fid + '|' + tol;
    if (atPose[key]) return atPose[key];
    var s = RDE.series(fid), out = new Float64Array(N);
    for (var i = 0; i < N; i++) out[i] = s ? RDE.interp(s, i, tol) : NaN;
    atPose[key] = out; return out;
  };
  RDE.availability = function (fid, minGap) {
    var s = RDE.series(fid); if (!s) return [[0, DUR]];
    var out = [], st = s.t[0], prev = s.t[0], gap = minGap || Math.max(3, 3 * (s.t[1] - s.t[0] || 1));
    for (var i = 1; i < s.t.length; i++) {
      if (s.t[i] - prev > gap) { out.push([st, prev]); st = s.t[i]; }
      prev = s.t[i];
    }
    out.push([st, prev]);
    return out;
  };

  /* ---------- intervals ---------- */
  RDE.invert = function (iv, a, b) {
    var out = [], c = a;
    iv.slice().sort(function (x, y) { return x[0] - y[0]; }).forEach(function (r) { if (r[0] > c) out.push([c, r[0]]); c = Math.max(c, r[1]); });
    if (c < b) out.push([c, b]);
    return out;
  };
  RDE.inIv = function (iv, t) { for (var i = 0; i < iv.length; i++) if (t >= iv[i][0] && t < iv[i][1]) return true; return false; };
  RDE.ivTotal = function (iv) { return iv.reduce(function (a, r) { return a + (r[1] - r[0]); }, 0); };
  RDE.condIntervals = function (c) {
    if (c.field === 'safety_monitor_state.state' && c.op === '==' && c.value === 'STOPPED') return RDE.STOPPED.slice();
    var s = RDE.series(c.field); if (!s) return [];
    var val = c.value, fl = RDE.fieldByFid[c.field];
    if (fl && fl.k === 'enum') val = fl.e.indexOf(c.value); else if (fl && fl.k === 'bool') val = (c.value === 'true' || c.value === true) ? 1 : 0; else val = parseFloat(c.value);
    var out = [], st = null, i;
    function test(x) { switch (c.op) { case '==': return x === val; case '!=': return x !== val; case '>': return x > val; case '<': return x < val; case '>=': return x >= val; case '<=': return x <= val; } return false; }
    for (i = 0; i < s.t.length; i++) {
      var ok = test(s.v[i]);
      if (ok && st === null) st = s.t[i];
      if (!ok && st !== null) { out.push([st, s.t[i]]); st = null; }
    }
    if (st !== null) out.push([st, s.t[s.t.length - 1]]);
    var md = +c.minDur || 0;
    return out.filter(function (r) { return r[1] - r[0] >= md; });
  };

  /* ---------- voxel columns ---------- */
  (function () {
    var cs = 4, x0 = -24, y0 = -44, nx = 27, ny = 20, cols = [], i, j, k;
    for (i = 0; i < nx; i++) for (j = 0; j < ny; j++) {
      var cx = x0 + (i + 0.5) * cs, cy = y0 + (j + 0.5) * cs, first = Infinity;
      for (k = 0; k < N; k += 4) { if (Math.hypot(px[k] - cx, py[k] - cy) < 11) { first = k; break; } }
      if (first < Infinity) cols.push({ i: i, j: j, x: cx, y: cy, h: RDE.terrain(cx, cy), t: first });
    }
    RDE.vox = { cs: cs, cols: cols, x0: x0, y0: y0 };
  })();

  /* ---------- palettes ---------- */
  function hex(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }
  var RAMPS = {
    viridis: ['#440154', '#472d7b', '#3b528b', '#2c728e', '#21918c', '#28ae80', '#5ec962', '#addc30', '#fde725'].map(hex),
    magma: ['#000004', '#1d1147', '#51127c', '#822681', '#b73779', '#e75263', '#fc8961', '#fec287', '#fcfdbf'].map(hex)
  };
  RDE.rampColor = function (name, u) {
    var st = RAMPS[name] || RAMPS.viridis; u = RDE.clamp(u, 0, 1);
    var x = u * (st.length - 1), i = Math.min(st.length - 2, Math.floor(x)), f2 = x - i;
    var a2 = st[i], b = st[i + 1];
    return 'rgb(' + Math.round(a2[0] + (b[0] - a2[0]) * f2) + ',' + Math.round(a2[1] + (b[1] - a2[1]) * f2) + ',' + Math.round(a2[2] + (b[2] - a2[2]) * f2) + ')';
  };
  RDE.rampCss = function (name) {
    var st = RAMPS[name] || RAMPS.viridis;
    return st.map(function (c, i) { return 'rgb(' + c.join(',') + ') ' + Math.round(i / (st.length - 1) * 100) + '%'; }).join(',');
  };
  RDE.COLORS = ['#4e9af1', '#f2a93b', '#5cc98b', '#e0607e', '#a98bf2', '#4fd1c5'];
})();
