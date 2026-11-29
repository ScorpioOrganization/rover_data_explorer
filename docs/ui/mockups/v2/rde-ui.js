/* RDE mock: state, event bus, timeline, data tree, shelves/builder, wizard, conditions, menus. */
(function () {
  'use strict';
  var RDE = window.RDE, S = RDE.S, h = RDE.h, esc = RDE.esc;

  /* ---------- state ---------- */
  S.w0 = 0; S.w1 = RDE.DUR; S.play = 1421; S.playing = false; S.speed = 60;
  S.nid = 0; S.views = []; S.sel = null; S.conds = []; S.area = null; S.areaIv = []; S.areaInfo = null;
  S.session = '00000000000000000003_2026-08-08_12:58:01';
  var RB5S = 'routerboard_base_link_5ghz.signal_dbm', POSX = 'robot_pose.pose.position.x', POSY = 'robot_pose.pose.position.y';
  RDE.RB5S = RB5S;

  /* ---------- event bus + scheduler ---------- */
  var handlers = {};
  RDE.on = function (e, fn) { (handlers[e] = handlers[e] || []).push(fn); };
  RDE.emit = function (e, a) { (handlers[e] || []).forEach(function (fn) { fn(a); }); };
  var pend = { all: false, play: false }, raf = 0;
  function flush() {
    raf = 0;
    if (pend.all) { pend.all = false; pend.play = false; refreshAll(); RDE.renderChrome(); }
    else if (pend.play) { pend.play = false; playUpdate(); }
  }
  function sched(k) { pend[k] = true; if (!raf) raf = requestAnimationFrame(flush); }
  RDE.sched = sched;
  ['window', 'filter', 'area', 'timeMode'].forEach(function (e) { RDE.on(e, function () { sched('all'); }); });
  RDE.on('play', function () { sched('play'); });

  RDE.setWindow = function (a, b) {
    a = RDE.clamp(a, 0, RDE.DUR); b = RDE.clamp(b, 0, RDE.DUR);
    if (b - a < 30) { var m = (a + b) / 2; a = Math.max(0, m - 15); b = Math.min(RDE.DUR, a + 30); }
    S.w0 = a; S.w1 = b; RDE.emit('window');
  };
  RDE.setPlay = function (t) { S.play = RDE.clamp(t, 0, RDE.DUR); RDE.emit('play'); };
  RDE.togglePlay = function () {
    S.playing = !S.playing;
    if (S.playing && S.play >= S.w1 - 0.5) S.play = S.w0;
    RDE.emit('play');
  };
  setInterval(function () {
    if (!S.playing) return;
    S.play += S.speed * 0.06;
    if (S.play >= S.w1) { S.play = S.w1; S.playing = false; }
    RDE.emit('play');
  }, 60);

  /* ---------- mounted views ---------- */
  RDE.mounted = {};
  var ro = null;
  RDE.mount = function (view, body) {
    RDE.mounted[view.id] = { view: view, body: body, w: 0, h: 0, dirty: true };
    if (window.ResizeObserver) {
      if (!ro) ro = new ResizeObserver(function (ents) {
        ents.forEach(function (en) {
          var el = en.target, id = el._vid, m = RDE.mounted[id];
          if (!m || m.body !== el) return;
          var w = el.clientWidth, hh = el.clientHeight;
          if (Math.abs(w - m.w) < 2 && Math.abs(hh - m.h) < 2) return;
          var first = !m.w; m.w = w; m.h = hh; if (w > 0) { clearTimeout(m.tm); if (first) renderMounted(m); else m.tm = setTimeout(function () { renderMounted(m); }, 30); }
        });
      });
      body._vid = view.id; ro.observe(body);
    }
    renderMounted(RDE.mounted[view.id]);
  };
  function renderMounted(m) {
    if (!m.body.isConnected) return;
    if (m.body.clientWidth === 0) { m.dirty = true; return; }
    m.dirty = false; m.w = m.body.clientWidth; m.h = m.body.clientHeight;
    try { RDE.renderView(m.view, m.body); } catch (e) { showErr(e); }
  }
  RDE.refreshView = function (view) { var m = RDE.mounted[view.id]; if (m) renderMounted(m); if (RDE.preview && RDE.preview.view === view) { try { RDE.renderView(view, RDE.preview.body); } catch (e) { showErr(e); } } };
  RDE.refreshDirty = function () { Object.keys(RDE.mounted).forEach(function (k) { var m = RDE.mounted[k]; if (m.dirty) renderMounted(m); }); };
  function refreshAll() { Object.keys(RDE.mounted).forEach(function (k) { renderMounted(RDE.mounted[k]); }); }
  function playUpdate() {
    Object.keys(RDE.mounted).forEach(function (k) { var m = RDE.mounted[k]; if (m.body._upd && m.body.isConnected && m.body.clientWidth) { try { m.body._upd(); } catch (e) { showErr(e); } } });
    RDE.renderChrome(true);
  }
  RDE.unmountAll = function () { RDE.mounted = {}; if (ro) { ro.disconnect(); ro = null; } };
  function showErr(e) {
    if (window.console) console.error(e);
    var b = document.getElementById('errbox'); if (!b) { b = h('div', { id: 'errbox' }); document.body.appendChild(b); }
    b.textContent = 'JS error: ' + (e && e.message ? e.message + ' | ' : '') + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n') : e);
  }
  RDE.showErr = showErr;

  /* ---------- views ---------- */
  var TITLES = { ts: 'Time series', map: 'Map 2D', '3d': '3D scene', table: 'Table', hist: 'Distribution', bar: 'Bar chart', scatter: 'Scatter', events: 'Events and states', empty: 'New view' };
  RDE.makeView = function (type, o) {
    var v = {
      id: 'v' + (++S.nid), type: type, mark: null, title: TITLES[type] || 'View', autoTitle: false,
      shelves: { x: [], y: [], color: [], size: [], split: [], filter: [], tooltip: [] },
      time: { fmt: null, bin: 'none' }, align: { base: 'robot_pose', method: 'linear', tol: 4.5 }, style: { scale: 'viridis', bin: 2, xlabel: '', ylabel: '' }, colorAgg: 'avg'
    };
    if (type === 'map') { v.mark = 'path'; v.map = { mode: 'path', bin: 2 }; v.shelves.x = [POSX]; v.shelves.y = [POSY]; v.shelves.color = [RB5S]; }
    if (type === 'ts') { v.mark = 'line'; v.shelves.x = ['@time']; }
    if (type === '3d') { v.mark = '3d'; v.shelves.x = [POSX]; v.shelves.y = [POSY]; }
    if (type === 'hist') v.mark = 'histogram';
    if (type === 'bar') v.mark = 'bar';
    if (type === 'scatter') v.mark = 'scatter';
    if (type === 'table') v.topic = 'routerboard_base_link_5ghz';
    Object.assign(v, o || {});
    return v;
  };
  RDE.getView = function (id) { return S.views.filter(function (v) { return v.id === id; })[0]; };
  function deriveTitle(v) {
    if (!v.autoTitle) return;
    var sl = RDE.shortLabel, sh = v.shelves;
    if (v.type === 'ts') v.title = sh.y.length ? sl(sh.y[0]) + (sh.y.length > 1 ? ' + ' + (sh.y.length - 1) + ' more' : '') + ' over time' : 'Time series';
    else if (v.type === 'map') v.title = (sh.color[0] ? sl(sh.color[0]) : 'Path') + (v.map.mode === 'heat' ? ' heatmap' : ' on map');
    else if (v.type === 'hist') v.title = 'Distribution of ' + sl(sh.x[0] || sh.y[0] || '');
    else if (v.type === 'bar') { var bn = +v.time.bin || 300; v.title = 'Mean ' + sl(sh.y.filter(function (f) { return f !== '@time'; })[0] || sh.x.filter(function (f) { return f !== '@time'; })[0] || '') + ' per ' + (bn >= 60 ? bn / 60 + ' min' : bn + ' s'); }
    else if (v.type === 'scatter') v.title = sl(sh.y[0] || '') + ' vs ' + sl(sh.x[0] || '');
  }
  RDE.viewChanged = function (view, rerender) {
    view.type = view.type === 'empty' && view.mark ? RDE.typeOfMark(view.mark) : view.type;
    deriveTitle(view);
    if (rerender !== false) RDE.refreshView(view);
    RDE.emit('views'); RDE.renderChrome();
  };

  /* ---------- field kinds, marks ---------- */
  var isPos = function (f) { var d = RDE.fieldByFid[f]; return !!d && !!d.pos; };
  var isNum = function (f) { var d = RDE.fieldByFid[f]; return !!d && (d.k === 'num' || d.k === 'bool'); };
  var MARKS = [['line', 'Line', 'line'], ['scatter', 'Scatter', 'scatter'], ['heatmap', 'Heatmap', 'heat'], ['path', 'Path', 'path'], ['bar', 'Bar', 'bar'], ['histogram', 'Histogram', 'hist'], ['3d', '3D', 'cube']];
  function enabledMarks(v) {
    var sh = v.shelves, posXY = sh.x.some(isPos) && sh.y.some(isPos), nx = sh.x.some(isNum), ny = sh.y.some(isNum), nc = sh.color.some(isNum);
    var nxr = sh.x.some(function (f) { return isNum(f) && f !== '@time'; }), nyr = sh.y.some(function (f) { return isNum(f) && f !== '@time'; });
    return { line: ny, scatter: nx && ny, heatmap: posXY && nc, path: posXY, bar: nyr || nxr, histogram: nxr || nyr, '3d': posXY || [].concat(sh.x, sh.y, sh.color).some(function (f) { var d = RDE.fieldByFid[f]; return d && d.k === 'vox'; }) };
  }
  function setMark(v, m) {
    v.mark = m; v.type = RDE.typeOfMark(m); var sh = v.shelves;
    if (m === 'heatmap' || m === 'path') { v.map = v.map || { mode: 'path', bin: 2 }; v.map.mode = m === 'heatmap' ? 'heat' : 'path'; if (!sh.x.length) sh.x = [POSX]; if (!sh.y.length) sh.y = [POSY]; if (!sh.color.length) sh.color = [RB5S]; }
    if (m === 'line') { if (!sh.y.length) sh.y = ['vesc1_current.data']; if (!sh.x.length) sh.x = ['@time']; }
    if (m === 'bar') { if (!sh.y.length) sh.y = ['vesc1_current.data']; if (!sh.x.length) sh.x = ['@time']; }
    if (m === 'histogram' && !sh.x.length && !sh.y.length) sh.x = [RB5S];
    if (m === 'scatter') { if (!sh.x.length) sh.x = [RB5S]; if (!sh.y.length) sh.y = ['ping_5_ghz.data']; }
    if (m === '3d') { if (!sh.x.length) sh.x = [POSX]; if (!sh.y.length) sh.y = [POSY]; }
    deriveTitle(v); RDE.refreshView(v); RDE.emit('views'); RDE.renderChrome();
  }
  RDE.dropField = function (v, shelf, fid) {
    var sh = v.shelves, multi = (shelf === 'y' || shelf === 'filter' || shelf === 'tooltip' || shelf === 'split');
    if (multi) { if (sh[shelf].indexOf(fid) < 0) sh[shelf].push(fid); } else sh[shelf] = [fid];
    if (shelf === 'color' && RDE.fieldByFid[fid] && !isNum(fid)) { /* categorical colour is fine in the mock */ }
    var en = enabledMarks(v);
    if (v.type === 'empty' || !v.mark || !en[v.mark] || v.markAuto) {
      var order = v.shelves.x.indexOf('@time') >= 0 ? ['heatmap', 'path', 'line', 'scatter', 'bar', 'histogram', '3d'] : ['heatmap', 'path', 'scatter', 'line', 'histogram', 'bar', '3d'];
      var pri = order.filter(function (m) { return en[m]; })[0];
      if (pri) { var chg = pri !== v.mark; if (chg) setMark(v, pri); else { deriveTitle(v); RDE.refreshView(v); RDE.emit('views'); RDE.renderChrome(); } v.markAuto = true; RDE.toast('Added ' + RDE.shortLabel(fid) + ' to ' + shelf.toUpperCase() + (chg ? '. Showing as ' + pri : '')); return; }
    }
    deriveTitle(v); RDE.refreshView(v); RDE.emit('views'); RDE.renderChrome();
    RDE.toast('Added ' + RDE.shortLabel(fid) + ' to ' + shelf.toUpperCase());
  };
  RDE.quickAdd = function (fid) {
    var v = RDE.getView(S.sel); if (!v) return RDE.toast('Select a view first');
    RDE.dropField(v, fid === '@time' ? 'x' : (v.type === 'ts' || v.type === 'empty') ? 'y' : v.type === 'map' ? 'color' : 'x', fid);
  };

  /* ---------- goal forms (wizard + guided setup) ---------- */
  var GOALS = [
    ['time', 'Value over time', 'Line chart of one or more fields', 'line'],
    ['position', 'Value over position (map)', 'Average signal per area of the map', 'heat'],
    ['scatter', 'Compare two values (scatter)', 'For example signal against ping', 'scatter'],
    ['hist', 'Distribution (histogram)', 'How often values occur', 'hist'],
    ['3d', '3D map', 'Voxel map with robot and path', 'cube'],
    ['table', 'Table', 'Raw records of one topic', 'table'],
    ['events', 'Events and states', 'Safety and autonomy states, errors', 'events']
  ];
  var GOAL_ART = {
    line: '<path d="M4 44 L30 24 L52 36 L80 10 L110 30 L140 16" stroke="#4e9af1" stroke-width="3" fill="none"/><path d="M4 50 L40 40 L80 46 L140 30" stroke="#f2a93b" stroke-width="3" fill="none"/>',
    heat: '<g>' + [0, 1, 2, 3, 4, 5, 6].map(function (i) { return [0, 1, 2].map(function (j) { return '<rect x="' + (10 + i * 18) + '" y="' + (6 + j * 16) + '" width="17" height="15" fill="' + RDE.rampColor('viridis', ((i * 3 + j * 5) % 9) / 9) + '"/>'; }).join(''); }).join('') + '</g>',
    scatter: [[20, 40], [40, 30], [55, 34], [70, 20], [90, 24], [110, 12], [124, 16], [34, 44], [80, 32], [100, 22]].map(function (p) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="4" fill="#5cc98b"/>'; }).join(''),
    hist: [8, 20, 34, 50, 36, 22, 12].map(function (v, i) { return '<rect x="' + (10 + i * 19) + '" y="' + (54 - v) + '" width="17" height="' + v + '" fill="#a98bf2"/>'; }).join(''),
    cube: '<path d="M70 6 L120 24 L120 44 L70 60 L20 44 L20 24Z" fill="#2c728e"/><path d="M70 6 L120 24 L70 40 L20 24Z" fill="#5ec962"/><path d="M70 40 L70 60 L20 44 L20 24Z" fill="#21918c"/>',
    table: '<rect x="10" y="6" width="130" height="50" fill="none" stroke="#aaa" stroke-width="2"/><path d="M10 20H140M10 34H140M10 46H140M50 6V56M95 6V56" stroke="#888" stroke-width="2"/>',
    events: '<rect x="10" y="8" width="40" height="12" fill="#3d8f62"/><rect x="50" y="8" width="20" height="12" fill="#e5484d"/><rect x="70" y="8" width="70" height="12" fill="#3d8f62"/><rect x="10" y="28" width="30" height="12" fill="#6b7280"/><rect x="40" y="28" width="70" height="12" fill="#4e9af1"/><rect x="110" y="28" width="30" height="12" fill="#e5484d"/><path d="M30 46v10M80 46v10M120 46v10" stroke="#e5484d" stroke-width="3"/>'
  };
  RDE.GOALS_DEF = GOALS;
  function defaultCfg(goal) {
    return { time: { fields: ['vesc1_current.data', 'vesc2_current.data'] }, position: { field: RB5S, agg: 'avg', cell: 2, pos: 'robot_pose' }, scatter: { x: RB5S, y: 'ping_5_ghz.data' }, hist: { field: RB5S }, '3d': { color: 'height', detail: 'coarse' }, table: { topic: 'routerboard_base_link_5ghz' }, events: { safety: true, autonomy: true, errors: true } }[goal];
  }
  function goalOfView(v) { return { ts: 'time', map: 'position', scatter: 'scatter', hist: 'hist', bar: 'hist', '3d': '3d', table: 'table', events: 'events' }[v.type]; }
  function applyGoal(v, goal, cfg) {
    var sh = v.shelves;
    v.wiz = { goal: goal, cfg: cfg };
    if (goal === 'time') { v.type = 'ts'; v.mark = 'line'; sh.x = ['@time']; sh.y = cfg.fields.slice(); v.title = 'Time series'; }
    if (goal === 'position') { v.type = 'map'; v.mark = 'heatmap'; v.map = { mode: 'heat', bin: +cfg.cell }; v.style.bin = +cfg.cell; sh.x = [POSX]; sh.y = [POSY]; sh.color = [cfg.field]; v.colorAgg = cfg.agg; v.align.base = cfg.pos; }
    if (goal === 'scatter') { v.type = 'scatter'; v.mark = 'scatter'; sh.x = [cfg.x]; sh.y = [cfg.y]; }
    if (goal === 'hist') { v.type = 'hist'; v.mark = 'histogram'; sh.x = [cfg.field]; sh.y = []; }
    if (goal === '3d') { v.type = '3d'; v.mark = '3d'; v.v3 = { mode: 'playhead', detail: cfg.detail, crop: cfg.detail === 'full', color: cfg.color }; sh.x = [POSX]; sh.y = [POSY]; }
    if (goal === 'table') { v.type = 'table'; v.mark = null; v.topic = cfg.topic; v.table = null; }
    if (goal === 'events') { v.type = 'events'; v.mark = null; }
    v.autoTitle = true; deriveTitle(v);
    if (v.type === 'table') v.title = 'Table: ' + v.topic;
    if (v.type === '3d') v.title = '3D map';
    if (v.type === 'events') v.title = 'Events and states';
  }
  RDE.applyGoal = applyGoal; RDE.defaultCfg = defaultCfg;
  function row(label, el) { return h('div', { class: 'row' }, [h('label', { text: label }), el]); }
  function selectEl(opts, val, fn) { return h('select', { onchange: function (e) { fn(e.target.value); } }, opts.map(function (o) { o = Array.isArray(o) ? o : [o, o]; return h('option', { value: o[0], text: o[1], selected: String(val) === String(o[0]) }); })); }
  RDE.selectEl = selectEl;
  function buildGoalForm(goal, cfg, box, onChange) {
    box.innerHTML = '';
    var ch = function () { onChange(); };
    if (goal === 'time') {
      var wrap = h('div', { class: 'multi-fields' });
      cfg.fields.forEach(function (f, i) { wrap.appendChild(h('span', { class: 'fchip' }, [h('span', { class: 'nm', text: RDE.shortLabel(f) }), h('span', { class: 'x', text: 'x', onclick: function () { cfg.fields.splice(i, 1); buildGoalForm(goal, cfg, box, onChange); ch(); } })])); });
      wrap.appendChild(RDE.fieldPicker('', function (f) { if (cfg.fields.indexOf(f) < 0) cfg.fields.push(f); buildGoalForm(goal, cfg, box, onChange); ch(); }, { placeholder: '+ Add field' }));
      box.appendChild(row('Values', wrap));
      box.appendChild(h('div', { class: 'hint', text: 'Pick one or more fields. Fields with different units get a second axis on the right.' }));
    } else if (goal === 'position') {
      box.appendChild(row('Value', RDE.fieldPicker(cfg.field, function (f) { cfg.field = f; buildGoalForm(goal, cfg, box, onChange); ch(); })));
      box.appendChild(row('Summary', selectEl([['avg', 'average'], ['min', 'min'], ['max', 'max'], ['count', 'count'], ['median', 'median']], cfg.agg, function (v) { cfg.agg = v; ch(); })));
      box.appendChild(row('Cell size', selectEl([[0.5, '0.5 m'], [1, '1 m'], [2, '2 m'], [5, '5 m']], cfg.cell, function (v) { cfg.cell = +v; ch(); })));
      box.appendChild(row('Position from', selectEl([['robot_pose', 'robot_pose (auto)'], ['odom', 'odom']], cfg.pos, function (v) { cfg.pos = v; ch(); })));
      var fl = RDE.fieldByFid[cfg.field], tp = RDE.topicByName[fl ? fl.topic : ''] || { rate: 1 }, per = Math.round(1 / tp.rate * 10) / 10;
      box.appendChild(h('div', { class: 'hint', text: (fl && fl.u === 'dBm' ? 'signal' : fl ? fl.n : 'value') + ' is recorded every ' + per + ' s, position every 1 s: position is interpolated at signal times (max gap 2 s).' }));
    } else if (goal === 'scatter') {
      box.appendChild(row('X', RDE.fieldPicker(cfg.x, function (f) { cfg.x = f; ch(); }, { time: true })));
      box.appendChild(row('Y', RDE.fieldPicker(cfg.y, function (f) { cfg.y = f; ch(); }, { time: true })));
      box.appendChild(h('div', { class: 'hint', text: 'Y is aligned on the time stamps of X (nearest sample within 6 s).' }));
    } else if (goal === 'hist') {
      box.appendChild(row('Value', RDE.fieldPicker(cfg.field, function (f) { cfg.field = f; ch(); })));
      box.appendChild(row('Bins', selectEl(['auto', '10', '20', '50'], 'auto', function () { ch(); })));
    } else if (goal === '3d') {
      box.appendChild(row('Colour by', selectEl([['height', 'height'], ['time', 'time first seen']], cfg.color, function (v) { cfg.color = v; ch(); })));
      box.appendChild(row('Detail', selectEl([['coarse', 'coarse 0.08 m (whole area)'], ['full', 'full 0.02 m (inside crop box)']], cfg.detail, function (v) { cfg.detail = v; ch(); })));
      box.appendChild(h('div', { class: 'hint', text: 'Needs the r3v_voxels topic. This session has it (3D voxels: yes).' }));
    } else if (goal === 'table') {
      box.appendChild(row('Topic', selectEl(RDE.topics.filter(function (t) { return t.fields.some(function (f) { return f.k === 'num'; }); }).map(function (t) { return t.name; }), cfg.topic, function (v) { cfg.topic = v; ch(); })));
    } else if (goal === 'events') {
      [['safety', 'safety_monitor_state (STOPPED, SLOWED ...)'], ['autonomy', 'autonomy_manager_state (DRIVE, FAIL ...)'], ['errors', 'errors_counter markers']].forEach(function (c) {
        box.appendChild(h('div', { class: 'row' }, [h('label', { class: 'chk' }, [h('input', { type: 'checkbox', checked: cfg[c[0]], onchange: function (e) { cfg[c[0]] = e.target.checked; ch(); } }), c[1]])]));
      });
    }
  }

  /* ---------- wizard ---------- */
  RDE.openWizard = function (onCreate, startGoal) {
    var step = startGoal ? 2 : 1, goal = startGoal || null, cfg = goal ? defaultCfg(goal) : null, title = '';
    var m = RDE.modal({ title: 'New view', cls: 'wiz' });
    var steps = h('div', { class: 'wiz-steps' });
    m.head.appendChild(steps);
    function draw() {
      steps.innerHTML = '';
      ['1 Goal', '2 Data', '3 Preview'].forEach(function (s, i) { steps.appendChild(h('span', { class: step === i + 1 ? 'on' : '', text: s })); });
      m.body.innerHTML = ''; m.foot.innerHTML = '';
      if (step === 1) {
        m.body.appendChild(h('p', { class: 'muted', style: { marginTop: 0 }, text: 'What do you want to see?' }));
        var g = h('div', { class: 'goals' });
        GOALS.forEach(function (gl) {
          g.appendChild(h('button', { class: 'goal-card' + (goal === gl[0] ? ' on' : ''), onclick: function () { goal = gl[0]; cfg = defaultCfg(goal); step = 2; draw(); } },
            [h('span', { html: '<svg viewBox="0 0 150 60">' + GOAL_ART[gl[3]] + '</svg>' }), h('b', { text: gl[1] }), h('span', { text: gl[2] })]));
        });
        m.body.appendChild(g);
        m.foot.appendChild(h('span', { class: 'sp' })); m.foot.appendChild(h('button', { class: 'btn', text: 'Cancel', onclick: m.close }));
      } else if (step === 2) {
        m.body.appendChild(h('h3', { style: { margin: '0 0 8px' }, text: GOALS.filter(function (x) { return x[0] === goal; })[0][1] }));
        var box = h('div', { class: 'wiz-form' }); m.body.appendChild(box);
        buildGoalForm(goal, cfg, box, function () { });
        m.foot.appendChild(h('button', { class: 'btn', text: 'Back', onclick: function () { step = 1; draw(); } }));
        m.foot.appendChild(h('span', { class: 'sp' }));
        m.foot.appendChild(h('button', { class: 'btn primary', text: 'Next: preview', onclick: function () { step = 3; draw(); } }));
      } else {
        var tmp = RDE.makeView('ts'); tmp.id = 'wizprev'; applyGoal(tmp, goal, JSON.parse(JSON.stringify(cfg)));
        if (!title) title = tmp.title;
        var prev = h('div', { class: 'wiz-prev' }); m.body.appendChild(prev);
        var ti = h('input', { type: 'text', value: title, style: { flex: 1 }, oninput: function (e) { title = e.target.value; } });
        m.body.appendChild(h('div', { class: 'row', style: { display: 'flex', gap: '8px', alignItems: 'center' } }, [h('label', { text: 'Title', style: { flex: '0 0 60px' } }), ti]));
        m.body.appendChild(h('div', { class: 'hint', text: 'You can change everything later with the shelves (Mark, X, Y, Color ...) after the view is created.' }));
        try { RDE.renderView(tmp, prev); } catch (e) { showErr(e); }
        m.foot.appendChild(h('button', { class: 'btn', text: 'Back', onclick: function () { step = 2; draw(); } }));
        m.foot.appendChild(h('span', { class: 'sp' }));
        m.foot.appendChild(h('button', { class: 'btn primary', text: 'Create', onclick: function () {
          var v = RDE.makeView('ts'); applyGoal(v, goal, cfg); v.title = title || v.title; v.autoTitle = !title || title === v.title;
          m.close(); onCreate(v);
        } }));
      }
    }
    draw();
    return m;
  };

  /* ---------- builder (shelves, align, style, export) ---------- */
  var SHELVES = [['x', 'X'], ['y', 'Y'], ['color', 'Color'], ['size', 'Size'], ['split', 'Split by'], ['filter', 'Filter'], ['tooltip', 'Tooltip']];
  RDE.buildBuilder = function (view, box, opts) {
    opts = opts || {};
    function rebuild() { RDE.buildBuilder(view, box, opts); }
    box.innerHTML = '';
    var wiz = S.builder === 'wizard', en = enabledMarks(view);
    if (wiz && goalOfView(view)) {
      var goal = goalOfView(view), cfg = view.wiz && view.wiz.goal === goal ? view.wiz.cfg : null;
      if (!cfg) { cfg = defaultCfg(goal); if (goal === 'time') cfg.fields = view.shelves.y.slice(); if (goal === 'position') { cfg.field = view.shelves.color[0] || RB5S; cfg.cell = view.map.bin || 2; cfg.agg = view.colorAgg; } if (goal === 'table') cfg.topic = view.topic; view.wiz = { goal: goal, cfg: cfg }; }
      var gbox = h('div'), det = h('details', { class: 'guided' }, [h('summary', { text: 'Guided setup: ' + GOALS.filter(function (x) { return x[0] === goal; })[0][1] }), gbox]);
      if (opts.openGuided) det.open = true;
      buildGoalForm(goal, cfg, gbox, function () { var keepTitle = view.autoTitle; applyGoal(view, goal, cfg); view.autoTitle = keepTitle || view.autoTitle; deriveTitle(view); RDE.refreshView(view); RDE.emit('views'); RDE.renderChrome(); opts.openGuided = true; rebuild(); });
      var s0 = h('div', { class: 'sec' }); s0.appendChild(det); box.appendChild(s0);
    }
    // mark
    var sm = h('div', { class: 'sec' }); sm.appendChild(h('h4', { text: wiz ? 'Mark' : 'Show me' }));
    if (view.type === 'empty') sm.appendChild(h('div', { class: 'hint', html: 'Drag fields from the data tree onto <b>X</b>, <b>Y</b>, <b>Color</b>.' }));
    if (wiz) {
      var sg = h('div', { class: 'seg small', style: { flexWrap: 'wrap' } });
      MARKS.forEach(function (mk) { sg.appendChild(h('button', { class: view.mark === mk[0] ? 'on' : '', text: mk[1], onclick: function () { view.markAuto = false; setMark(view, mk[0]); rebuild(); } })); });
      sm.appendChild(sg);
    } else {
      var sw = h('div', { class: 'showme' });
      MARKS.forEach(function (mk) {
        sw.appendChild(h('button', { class: view.mark === mk[0] ? 'on' : '', disabled: !en[mk[0]], title: en[mk[0]] ? 'Show as ' + mk[1] : 'Needs more fields: ' + needs(mk[0]), html: RDE.ico(mk[2]) + '<span>' + mk[1] + '</span>', onclick: function () { view.markAuto = false; setMark(view, mk[0]); rebuild(); } }));
      });
      sm.appendChild(sw);
    }
    if (view.type === 'map') {
      var cur = view.shelves.color[0] || RB5S, opts = [[RB5S, '5 GHz signal_dbm'], ['@time', 'Time'], ['vesc1_current.data', 'vesc1_current'], ['ping_5_ghz.data', 'ping 5 GHz']];
      if (!opts.some(function (o2) { return o2[0] === cur; })) opts.push([cur, RDE.shortLabel(cur)]);
      sm.appendChild(row('Colour path by', RDE.selectEl(opts, cur, function (v) { view.shelves.color = [v]; deriveTitle(view); RDE.refreshView(view); RDE.emit('views'); RDE.renderChrome(); rebuild(); })));
    }
    box.appendChild(sm);
    // shelves
    var ss = h('div', { class: 'sec' }); ss.appendChild(h('h4', { text: 'Shelves' }));
    SHELVES.forEach(function (sd) {
      var key = sd[0], drop = h('div', { class: 'drop' });
      var items = view.shelves[key];
      items.forEach(function (fid, i) {
        var isT = fid === '@time';
        var kids = [h('span', { class: 'nm', text: RDE.shortLabel(fid), title: isT ? RDE.TIME_HELP : RDE.label(fid) })];
        if (isT) kids.unshift(h('span', { html: RDE.ico('clock') }));
        if (key === 'color') kids.push(selectEl([['avg', 'avg'], ['min', 'min'], ['max', 'max'], ['median', 'median'], ['count', 'count']], view.colorAgg, function (v) { view.colorAgg = v; RDE.refreshView(view); }));
        if (isT) kids.push(h('span', { class: 'x', title: 'Time options: show as, bin', html: RDE.ico('down'), onclick: function (e) { e.stopPropagation(); timeOptions(view, e.currentTarget, rebuild); } }));
        kids.push(h('span', { class: 'x', text: 'x', title: 'Remove', onclick: function () { view.shelves[key].splice(i, 1); deriveTitle(view); RDE.refreshView(view); RDE.emit('views'); rebuild(); RDE.renderChrome(); } }));
        drop.appendChild(h('span', { class: 'fchip' }, kids));
      });
      if (!items.length && !drop.childNodes.length) drop.appendChild(h('span', { class: 'ph', text: 'drop a field here' }));
      drop.addEventListener('dragover', function (e) { if (e.dataTransfer.types.indexOf('text/rde-field') >= 0) { e.preventDefault(); drop.classList.add('over'); e.dataTransfer.dropEffect = 'copy'; } });
      drop.addEventListener('dragleave', function () { drop.classList.remove('over'); });
      drop.addEventListener('drop', function (e) { e.preventDefault(); drop.classList.remove('over'); var fid = e.dataTransfer.getData('text/rde-field'); if (fid) { RDE.dropField(view, key, fid); rebuild(); } });
      ss.appendChild(h('div', { class: 'shelf' }, [h('div', { class: 'shelf-label', text: sd[1] }), drop]));
    });
    box.appendChild(ss);
    // align
    var sa = h('div', { class: 'sec' }); sa.appendChild(h('h4', { text: 'Align on' }));
    sa.appendChild(row('Base topic', selectEl(RDE.topics.map(function (t) { return t.name; }), view.align.base, function (v) { view.align.base = v; RDE.refreshView(view); })));
    sa.appendChild(row('Method', selectEl(['nearest', 'previous', 'linear'], view.align.method, function (v) { view.align.method = v; RDE.refreshView(view); })));
    sa.appendChild(row('Tolerance', h('input', { type: 'number', value: view.align.tol, step: 0.5, min: 0, onchange: function (e) { view.align.tol = +e.target.value; RDE.refreshView(view); } })));
    sa.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px' }, text: 'Other topics are matched to the times of the base topic (seconds of tolerance).' }));
    box.appendChild(sa);
    // style
    var sy = h('div', { class: 'sec' }); sy.appendChild(h('h4', { text: 'Style' }));
    sy.appendChild(row('Title', h('input', { type: 'text', value: view.title, oninput: function (e) { view.title = e.target.value; view.autoTitle = false; RDE.emit('views'); RDE.renderChrome(); } })));
    sy.appendChild(row('Colour scale', selectEl([['viridis', 'viridis'], ['magma', 'magma']], view.style.scale, function (v) { view.style.scale = v; RDE.refreshView(view); })));
    sy.appendChild(row('Bin size', selectEl([[0.5, '0.5 m'], [1, '1 m'], [2, '2 m'], [5, '5 m']], view.style.bin, function (v) { view.style.bin = +v; if (view.map) view.map.bin = +v; RDE.refreshView(view); })));
    sy.appendChild(row('X label', h('input', { type: 'text', value: view.style.xlabel, placeholder: 'auto', oninput: function (e) { view.style.xlabel = e.target.value; RDE.refreshView(view); } })));
    sy.appendChild(row('Y label', h('input', { type: 'text', value: view.style.ylabel, placeholder: 'auto', oninput: function (e) { view.style.ylabel = e.target.value; RDE.refreshView(view); } })));
    box.appendChild(sy);
    // export
    var se = h('div', { class: 'sec' }); se.appendChild(h('h4', { text: 'Export' }));
    var br = h('div', { class: 'btnrow' });
    ['PNG', 'SVG', 'CSV', 'JSON'].forEach(function (f) { br.appendChild(h('button', { class: 'btn small', text: f, onclick: function () { RDE.exportView(view, f.toLowerCase()); } })); });
    se.appendChild(br); box.appendChild(se);
  };
  function timeOptions(view, anchor, rebuild) {
    var p = RDE.popover(anchor, 'Time options', '<p>' + esc(RDE.TIME_HELP) + '</p>');
    var cur = view.time.fmt || (S.timeMode === 'rel' ? 'rel' : 'clock');
    var r1 = row('Show as', RDE.selectEl([['clock', 'Clock (' + RDE.fmtClock(S.play) + ')'], ['rel', 'Since start (' + RDE.fmtRel(S.play) + ')'], ['sec', 'Seconds since start']], cur, function (v) { view.time.fmt = v; RDE.refreshView(view); }));
    var r2 = row('Bin', RDE.selectEl([['none', 'none'], ['10', '10 s'], ['60', '1 min'], ['300', '5 min']], view.time.bin, function (v) { view.time.bin = v; RDE.refreshView(view); }));
    p.appendChild(r1); p.appendChild(r2);
    p.appendChild(h('div', { class: 'muted', style: { fontSize: '11.5px' }, text: 'Bin applies to bars and heatmaps.' }));
  }
  function needs(m) { return { line: 'a numeric field on Y', scatter: 'numeric fields on X and Y', heatmap: 'positions on X and Y and a numeric Color', path: 'positions on X and Y', bar: 'a numeric field', histogram: 'a numeric field', '3d': 'positions on X and Y or a voxel field' }[m]; }
  RDE.exportView = function (view, fmt) {
    var name = (view.title || 'view').replace(/[^\w]+/g, '_');
    if (fmt === 'svg') {
      var m = RDE.mounted[view.id], svg = m && m.body.querySelector('svg.chartsvg, .chartwrap svg');
      if (svg) { dl(name + '.svg', new XMLSerializer().serializeToString(svg), 'image/svg+xml'); return RDE.toast('Saved ' + name + '.svg'); }
    }
    if (fmt === 'json') { dl(name + '.json', JSON.stringify(view, null, 2), 'application/json'); return RDE.toast('Saved ' + name + '.json (view settings)'); }
    RDE.toast('Mock: would export ' + name + '.' + fmt);
  };
  function dl(name, text, type) {
    try { var a = h('a', { href: URL.createObjectURL(new Blob([text], { type: type })), download: name }); document.body.appendChild(a); a.click(); a.remove(); } catch (e) { /* ignore */ }
  }
  RDE.exportWorkspace = function () { dl('workspace.json', JSON.stringify({ session: S.session, window: [S.w0, S.w1], conditions: S.conds.map(function (c) { return { field: c.field, op: c.op, value: c.value, mode: c.mode }; }), views: S.views }, null, 2), 'application/json'); RDE.toast('Saved workspace.json'); };

  /* ---------- field picker ---------- */
  RDE.fieldPicker = function (val, onPick, o) {
    o = o || {};
    var btn = h('button', { class: 'fpick-btn' + (o.placeholder ? ' btn' : ''), html: '<span>' + esc(val ? RDE.label(val) : o.placeholder || 'Choose field') + '</span><span class="muted">' + (o.placeholder ? '' : 'v') + '</span>' });
    var wrap = h('div', { class: 'fpick', style: o.placeholder ? { flex: 'none' } : null }, [btn]);
    btn.addEventListener('click', function (e) {
      e.stopPropagation(); closeFloat();
      var pop = h('div', { class: 'fpick-pop' }), inp = h('input', { type: 'text', placeholder: 'Search topics and fields' }), list = h('div', { class: 'fpick-list' });
      function fill() {
        list.innerHTML = ''; var q = inp.value.toLowerCase(), n = 0;
        (o.time ? [RDE.fieldByFid['@time']] : []).concat(RDE.fields).forEach(function (f) {
          if (o.any ? false : !(f.k === 'num' || f.k === 'bool')) return;
          if (q && (f.fid + ' ' + RDE.label(f.fid)).toLowerCase().indexOf(q) < 0) return;
          if (n++ > 80) return;
          list.appendChild(h('div', { class: 'fpick-item', onclick: function () { closeFloat(); onPick(f.fid); } }, [h('span', { text: RDE.label(f.fid) }), h('small', { text: f.u })]));
        });
        if (!n) list.appendChild(h('div', { class: 'muted', style: { padding: '6px' }, text: 'No match' }));
      }
      inp.addEventListener('input', fill); pop.appendChild(inp); pop.appendChild(list); fill();
      var r = btn.getBoundingClientRect(); pop.style.left = Math.min(r.left, window.innerWidth - 350) + 'px'; pop.style.top = Math.min(r.bottom + 2, window.innerHeight - 300) + 'px';
      pop.addEventListener('click', function (ev) { ev.stopPropagation(); });
      document.body.appendChild(pop); setFloat(pop); inp.focus();
    });
    return wrap;
  };
  var floatEl = null;
  function setFloat(el) { floatEl = el; }
  function closeFloat() { if (floatEl) { floatEl.remove(); floatEl = null; } }
  RDE.closeFloat = closeFloat;
  document.addEventListener('click', function () { closeFloat(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { closeFloat(); } });

  /* ---------- menus, popovers, modal, toast ---------- */
  RDE.menu = function (anchor, items, o) {
    closeFloat(); o = o || {};
    var m = h('div', { class: 'menu' });
    items.forEach(function (it) {
      if (it === '-') return m.appendChild(h('div', { class: 'msep' }));
      if (it.header) return m.appendChild(h('div', { class: 'mh', text: it.header }));
      m.appendChild(h('div', { class: 'mi', onclick: function (e) { e.stopPropagation(); closeFloat(); if (it.fn) it.fn(); } }, [it.label, it.sub ? h('small', { text: it.sub }) : null]));
    });
    document.body.appendChild(m);
    var r = anchor.getBoundingClientRect(), w = m.offsetWidth;
    m.style.left = (o.right ? Math.max(4, r.right - w) : Math.min(r.left, window.innerWidth - w - 6)) + 'px';
    m.style.top = Math.min(r.bottom + 2, window.innerHeight - m.offsetHeight - 6) + 'px';
    setFloat(m);
  };
  RDE.popover = function (anchor, title, html) {
    closeFloat();
    var p = h('div', { class: 'pop', html: '<h4>' + esc(title) + '</h4>' + html });
    p.addEventListener('click', function (e) { e.stopPropagation(); });
    document.body.appendChild(p);
    var r = anchor.getBoundingClientRect();
    p.style.left = Math.max(6, Math.min(r.left, window.innerWidth - 316)) + 'px'; p.style.top = Math.min(r.bottom + 4, window.innerHeight - p.offsetHeight - 6) + 'px';
    setFloat(p); return p;
  };
  RDE.viewHelp = function (view, anchor) {
    var hp = RDE.VIEW_HELP[view.type] || RDE.VIEW_HELP.ts;
    RDE.popover(anchor, hp[0], '<p>' + esc(hp[1]) + '</p><p class="muted">Tip: the time window and playhead at the bottom control every view.</p><p><b>About Time.</b> ' + esc(RDE.TIME_HELP) + '</p>');
  };
  RDE.modal = function (o) {
    var back = h('div', { class: 'modal-back' }), head = h('div', { class: 'm-head' }, [h('span', { text: o.title || '' })]);
    var body = h('div', { class: 'm-body' }), foot = h('div', { class: 'm-foot' });
    var close = function () { back.remove(); if (o.onClose) o.onClose(); };
    head.appendChild(h('span', { class: 'sp' })); head.appendChild(RDE.iconBtn('close', 'Close', close));
    var md = h('div', { class: 'modal ' + (o.cls || '') }, [head, body, foot]);
    back.appendChild(md);
    back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
    document.body.appendChild(back);
    return { el: md, back: back, head: head, body: body, foot: foot, close: close };
  };
  var toastT = null;
  RDE.toast = function (t) {
    var old = document.querySelector('.toast'); if (old) old.remove();
    var el = h('div', { class: 'toast', text: t }); document.body.appendChild(el);
    clearTimeout(toastT); toastT = setTimeout(function () { el.remove(); }, 2200);
  };

  /* ---------- data tree ---------- */
  var treeState = { q: '', open: { robot_pose: 1, routerboard_base_link_5ghz: 1 } };
  RDE.buildTree = function (container) {
    container.innerHTML = '';
    var wrap = h('div', { class: 'tree-wrap' }), head = h('div', { class: 'tree-head' }), scroll = h('div', { class: 'tree-scroll' });
    var inp = h('input', { type: 'text', placeholder: 'Search topics and fields (Ctrl+K)', value: treeState.q, id: 'tree-search-' + Math.random().toString(36).slice(2, 6) });
    head.appendChild(h('div', { class: 't' }, [h('span', { html: RDE.ico('folder') }), 'Data tree', h('span', { class: 'sp' }), h('span', { class: 'muted', style: { fontWeight: 400 }, text: '61 topics' })]));
    head.appendChild(inp);
    wrap.appendChild(head); wrap.appendChild(scroll);
    wrap.appendChild(h('div', { class: 'tree-foot', text: 'Drag a field onto a shelf. Double click adds it to the selected view. Listed here: ' + RDE.topics.length + ' of 61 topics (rest omitted in this mock).' }));
    container.appendChild(wrap);
    function hlt(s, q) { if (!q) return esc(s); var i = s.toLowerCase().indexOf(q); return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<span class="hl">' + esc(s.slice(i, i + q.length)) + '</span>' + esc(s.slice(i + q.length)); }
    function fill() {
      var q = treeState.q.toLowerCase().trim(); scroll.innerHTML = ''; var shown = 0;
      if (!q || 'built-in time clock'.indexOf(q) >= 0 || 'time'.indexOf(q) >= 0) {
        var bt = h('div', { class: 'topic open builtin' });
        bt.appendChild(h('div', { class: 'topic-head', style: { cursor: 'default' } }, [h('span', { class: 'car', text: '' }), h('span', { class: 'tn', text: 'Built-in' }), h('span', { class: 'tm', text: 'always available' })]));
        var tf = h('div', { class: 'field', draggable: 'true', title: RDE.TIME_HELP, 'data-fid': '@time' }, [h('span', { class: 'grip', text: '::' }), h('span', { html: RDE.ico('clock') }), h('span', { class: 'fn', text: 'Time' }), h('span', { class: 'badge b-unit', text: 'built-in' })]);
        tf.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/rde-field', '@time'); e.dataTransfer.setData('text/plain', '@time'); e.dataTransfer.effectAllowed = 'copy'; });
        tf.addEventListener('dblclick', function () { RDE.quickAdd('@time'); });
        bt.appendChild(h('div', { class: 'topic-fields', style: { display: 'block' } }, [tf]));
        scroll.appendChild(bt);
      }
      RDE.topics.forEach(function (t) {
        var fm = t.fields.filter(function (f) { return !q || f.n.toLowerCase().indexOf(q) >= 0 || t.name.toLowerCase().indexOf(q) >= 0; });
        if (q && !fm.length) return;
        shown++;
        var open = q ? true : !!treeState.open[t.name];
        var tn = h('div', { class: 'topic' + (open ? ' open' : '') });
        var rate = t.rate >= 1 ? t.rate + ' Hz' : t.rate >= 0.1 ? 'every ' + Math.round(1 / t.rate) + ' s' : 'events';
        var hd = h('div', { class: 'topic-head', onclick: function () { treeState.open[t.name] = !tn.classList.contains('open'); tn.classList.toggle('open'); } }, [
          h('span', { class: 'car', text: '>' }), h('span', { class: 'tn', html: hlt(t.name, q), title: t.name }),
          t.note ? h('span', { class: 'note-ico', title: 'Data notes: ' + t.note, html: RDE.ico('info'), onclick: function (e) { e.stopPropagation(); RDE.popover(e.currentTarget, 'Data notes: ' + t.name, '<p>' + esc(t.note) + '</p>'); } }) : null,
          t.badge ? h('span', { class: 'badge b-vox', text: t.badge }) : null]);
        tn.appendChild(hd);
        tn.appendChild(h('div', { class: 'topic-sub' }, [h('span', { text: t.type.split('/').pop() }), h('span', { text: t.count.toLocaleString('en-US') + ' msgs' }), h('span', { text: rate })]));
        var fl = h('div', { class: 'topic-fields' });
        fm.forEach(function (f) {
          var bd = [];
          if (f.u) bd.push(h('span', { class: 'badge b-unit', text: f.u }));
          if (f.k === 'enum') bd.push(h('span', { class: 'badge b-enum', title: f.e.join(', '), text: 'enum' }));
          if (f.k === 'bool') bd.push(h('span', { class: 'badge', text: 'bool' }));
          if (f.k === 'text') bd.push(h('span', { class: 'badge', text: 'text' }));
          if (f.derived) bd.push(h('span', { class: 'badge b-derived', text: 'derived' }));
          if (f.k === 'path') bd.push(h('span', { class: 'badge b-path', text: 'path' }));
          if (f.k === 'vox') bd.push(h('span', { class: 'badge b-vox', text: '3D voxels' }));
          var fe = h('div', { class: 'field', draggable: 'true', title: f.fid, 'data-fid': f.fid }, [h('span', { class: 'grip', text: '::' }), h('span', { class: 'fn', html: hlt(f.n, q) })].concat(bd));
          fe.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/rde-field', f.fid); e.dataTransfer.setData('text/plain', f.fid); e.dataTransfer.effectAllowed = 'copy'; });
          fe.addEventListener('dblclick', function () { RDE.quickAdd(f.fid); });
          fl.appendChild(fe);
        });
        tn.appendChild(fl); scroll.appendChild(tn);
      });
      if (!shown) scroll.appendChild(h('div', { class: 'muted', style: { padding: '12px' }, text: 'No topic or field matches "' + treeState.q + '"' }));
    }
    inp.addEventListener('input', function () { treeState.q = inp.value; fill(); });
    fill(); return wrap;
  };

  /* ---------- conditions ---------- */
  var condBars = [];
  var cid = 0;
  function condSummary(c) { var n = c.iv.length; return n + ' interval' + (n === 1 ? '' : 's') + ', ' + RDE.fmtDur(RDE.ivTotal(c.iv)); }
  RDE.addCondition = function (c) {
    c.id = ++cid; c.mode = c.mode || 'highlight'; c.iv = c.iv || RDE.condIntervals(c);
    S.conds.push(c); RDE.emit('filter');
  };
  RDE.addAreaCondition = function () {
    if (!S.areaInfo) return;
    RDE.addCondition({ field: 'robot_pose.position', op: 'in', value: 'area', label: 'position in selected area', iv: S.areaIv.slice() });
    RDE.toast('Condition added from map area');
  };
  RDE.buildCondBar = function (box) {
    var rec = { box: box }; condBars.push(rec);
    rec.render = function () {
      box.innerHTML = '';
      box.appendChild(h('span', { class: 'cond-label', text: 'Conditions' }));
      S.conds.forEach(function (c, ci) {
        var seg = h('div', { class: 'seg small' });
        [['highlight', 'Highlight'], ['only', 'Only these times'], ['exclude', 'Exclude these times']].forEach(function (m) {
          seg.appendChild(h('button', { class: c.mode === m[0] ? 'on' : '', text: m[1], onclick: function () { c.mode = m[0]; RDE.emit('filter'); } }));
        });
        box.appendChild(h('span', { class: 'cond-chip' + (ci ? ' c2' : '') }, [h('code', { text: c.label || (c.field + ' ' + c.op + ' ' + c.value + (c.minDur ? ' for >= ' + c.minDur + ' s' : '')) }), seg, h('span', { class: 'sum', text: condSummary(c) }),
          h('span', { class: 'x', text: 'x', title: 'Remove condition', onclick: function () { S.conds.splice(ci, 1); RDE.emit('filter'); } })]));
      });
      var add = h('button', { class: 'btn small', html: RDE.ico('plus') + ' Condition', 'data-tour': box.getAttribute('data-first') ? null : null, onclick: function (e) { e.stopPropagation(); openCondForm(add); } });
      box.appendChild(add);
    };
    rec.render(); return rec;
  };
  function openCondForm(anchor) {
    closeFloat();
    var c = { field: 'safety_monitor_state.state', op: '==', value: 'STOPPED', minDur: 0 };
    var pop = h('div', { class: 'pop', style: { width: '400px' } });
    var valBox = h('span');
    function drawVal() {
      valBox.innerHTML = ''; var fl = RDE.fieldByFid[c.field];
      if (fl && fl.k === 'enum') { if (fl.e.indexOf(c.value) < 0) c.value = fl.e[0]; valBox.appendChild(selectEl(fl.e, c.value, function (v) { c.value = v; })); }
      else if (fl && fl.k === 'bool') { c.value = 'true'; valBox.appendChild(selectEl(['true', 'false'], c.value, function (v) { c.value = v; })); }
      else { c.value = isNaN(parseFloat(c.value)) ? '-85' : c.value; valBox.appendChild(h('input', { type: 'number', value: c.value, style: { width: '80px' }, oninput: function (e) { c.value = e.target.value; } })); }
    }
    var fp;
    function pick(f) { c.field = f; c.value = ''; var np = RDE.fieldPicker(f, pick, { any: true }); fp.replaceWith(np); fp = np; drawVal(); }
    fp = RDE.fieldPicker(c.field, pick, { any: true });
    pop.appendChild(h('h4', { text: 'New condition' }));
    pop.appendChild(h('div', { class: 'cond-form' }, [fp]));
    var opSel = selectEl(['==', '!=', '>', '<', '>=', '<='], c.op, function (v) { c.op = v; });
    pop.appendChild(h('div', { class: 'cond-form', style: { marginTop: '6px' } }, [opSel, valBox]));
    pop.appendChild(h('div', { class: 'cond-form', style: { marginTop: '6px' } }, [h('span', { text: 'for at least' }), h('input', { type: 'number', value: 0, min: 0, style: { width: '60px' }, onchange: function (e) { c.minDur = +e.target.value; } }), h('span', { text: 's' })]));
    pop.appendChild(h('div', { class: 'hint', text: 'Example: routerboard 5 GHz > signal_dbm < -85 for at least 6 s finds the weak signal stretches.' }));
    pop.appendChild(h('div', { class: 'btnrow', style: { marginTop: '8px' } }, [h('button', { class: 'btn primary small', text: 'Add condition', onclick: function () { closeFloat(); RDE.addCondition({ field: c.field, op: c.op, value: c.value, minDur: c.minDur }); } }), h('button', { class: 'btn small', text: 'Cancel', onclick: closeFloat })]));
    pop.addEventListener('click', function (e) { e.stopPropagation(); });
    document.body.appendChild(pop); drawVal();
    var r = anchor.getBoundingClientRect(); pop.style.left = Math.min(r.left, window.innerWidth - 420) + 'px'; pop.style.top = (r.bottom + 4) + 'px';
    setFloat(pop);
  }
  RDE.openCondForm = openCondForm;
  RDE.addCondition({ field: 'safety_monitor_state.state', op: '==', value: 'STOPPED', mode: 'highlight' });

  /* ---------- timeline ---------- */
  var timelines = [];
  function lanesForViews() {
    var set = [], add = function (t) { if (t && set.indexOf(t) < 0) set.push(t); };
    S.views.forEach(function (v) {
      [].concat(v.shelves.x, v.shelves.y, v.shelves.color).forEach(function (f) { var d = RDE.fieldByFid[f]; if (d) add(d.topic); });
      if (v.type === 'map') add('robot_pose'); if (v.type === '3d') { add('r3v_voxels'); add('robot_pose'); } if (v.type === 'table') add(v.topic);
      if (v.type === 'events') { add('safety_monitor_state'); add('autonomy_manager_state'); }
    });
    var out = [], seenV = false;
    set.forEach(function (t) { var m = /^vesc\d_current$/.exec(t); if (m) { if (seenV) return; seenV = true; out.push({ name: 'vesc1-4_current', fid: 'vesc1_current.data' }); return; } var tp = RDE.topicByName[t]; if (!tp) return; var f1 = tp.fields.filter(function (f) { return f.k === 'num'; })[0]; if (f1) out.push({ name: t, fid: f1.fid, topic: t }); });
    return out.slice(0, 6);
  }
  function laneAvail(l) {
    if (l.topic === 'r3v_voxels') return [[120, 2010], [2030, 4190]];
    return RDE.availability(l.fid);
  }
  RDE.buildTimeline = function (box, o) {
    o = o || {};
    var compact = !!o.compact, tl = { box: box }; timelines.push(tl);
    var root = h('div', { class: 'timeline' + (compact ? ' compact' : ''), 'data-tour': o.tour ? 'timeline' : null });
    var ctl = h('div', { class: 'tl-ctl' }), wrap = h('div', { class: 'tl-svgwrap' });
    var playB = h('button', { class: 'btn small', onclick: function () { RDE.togglePlay(); } });
    var spd = selectEl([[1, '1x'], [10, '10x'], [60, '60x'], [300, '300x']], S.speed, function (v) { S.speed = +v; });
    var read = h('span', { class: 'tl-read' }), winr = h('span', { class: 'tl-read' });
    var back = h('button', { class: 'btn small icon', title: 'Step back 10 s', text: '<', onclick: function () { RDE.setPlay(S.play - 10); } });
    var fwd = h('button', { class: 'btn small icon', title: 'Step forward 10 s', text: '>', onclick: function () { RDE.setPlay(S.play + 10); } });
    var tm = h('div', { class: 'seg small' });
    [['clock', 'Clock'], ['rel', 'Relative']].forEach(function (m) { tm.appendChild(h('button', { class: S.timeMode === m[0] ? 'on' : '', text: m[1], onclick: function () { S.timeMode = m[0]; RDE.emit('timeMode'); } })); });
    var rs = h('button', { class: 'btn small', text: 'Reset window', onclick: function () { RDE.setWindow(0, RDE.DUR); } });
    [playB, back, fwd, h('span', { class: 'muted', text: 'Speed' }), spd, read, h('span', { class: 'sp' }), winr, rs, tm].forEach(function (e) { ctl.appendChild(e); });
    root.appendChild(ctl); root.appendChild(wrap); box.appendChild(root);
    var geo = null;
    tl.render = function (light) {
      playB.innerHTML = RDE.ico(S.playing ? 'pause' : 'play') + (S.playing ? ' Pause' : ' Play');
      read.innerHTML = 'Playhead <b>' + RDE.fmt(S.play) + '</b>';
      winr.innerHTML = 'Window <b>' + RDE.fmt(S.w0) + '</b> to <b>' + RDE.fmt(S.w1) + '</b> (' + RDE.fmtDur(S.w1 - S.w0) + ')';
      Array.prototype.forEach.call(tm.children, function (b, i) { b.className = S.timeMode === (i ? 'rel' : 'clock') ? 'on' : ''; });
      var W = wrap.clientWidth; if (W < 100) return;
      var L = compact ? 12 : 122, R = 12, pw = W - L - R, X = function (t) { return L + t / RDE.DUR * pw; };
      var lanes = compact ? [] : lanesForViews(), y = 22, svg = '';
      var small = window.innerHeight < 880, yLane0 = y, laneH = small ? 8 : 10, pitch = small ? 11 : 14;
      var yAuto = yLane0 + lanes.length * pitch + 2, yEv = yAuto + 16, H = yEv + (compact ? 0 : 14) + 8;
      if (compact) { yAuto = 24; yEv = 40; H = 46; }
      svg += '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">';
      svg += '<rect x="' + L + '" y="20" width="' + pw + '" height="' + (H - 20) + '" fill="#232323"/>';
      RDE.timeTicks(0, RDE.DUR, Math.max(4, Math.floor(pw / 90))).forEach(function (t) { svg += '<line x1="' + X(t) + '" x2="' + X(t) + '" y1="14" y2="' + H + '" stroke="#444"/><text x="' + X(t) + '" y="11" fill="#bbb" font-size="10.5" text-anchor="middle">' + RDE.fmtShort(t) + '</text>'; });
      // condition bands + area
      S.conds.forEach(function (c, ci) { if (c.mode === 'exclude') return; c.iv.forEach(function (r) { svg += '<rect x="' + X(r[0]) + '" y="20" width="' + Math.max(2, X(r[1]) - X(r[0])) + '" height="' + (H - 20) + '" fill="rgba(' + RDE.bandCols[ci % 4] + ',.3)"/>'; }); });
      S.areaIv.forEach(function (r) { svg += '<rect x="' + X(r[0]) + '" y="20" width="' + Math.max(2, X(r[1]) - X(r[0])) + '" height="' + (H - 20) + '" fill="rgba(204,96,24,.4)" stroke="#e8863a" stroke-width=".8"/>'; });
      lanes.forEach(function (l, i) {
        var yy = yLane0 + i * pitch;
        svg += '<text x="' + (L - 6) + '" y="' + (yy + 9) + '" fill="#bbb" font-size="10" text-anchor="end">' + esc(l.name.length > 19 ? l.name.slice(0, 18) + '..' : l.name) + '</text><rect x="' + L + '" y="' + yy + '" width="' + pw + '" height="' + laneH + '" fill="#2c2c2c"/>';
        laneAvail(l).forEach(function (r) { svg += '<rect x="' + X(r[0]) + '" y="' + yy + '" width="' + Math.max(1.5, X(r[1]) - X(r[0])) + '" height="' + laneH + '" fill="#5a8fc7"/>'; });
      });
      if (!compact) svg += '<text x="' + (L - 6) + '" y="' + (yAuto + 10) + '" fill="#bbb" font-size="10" text-anchor="end">autonomy state</text>';
      RDE.AUTONOMY.forEach(function (b) { svg += '<rect x="' + X(b[0]) + '" y="' + yAuto + '" width="' + Math.max(1, X(b[1]) - X(b[0])) + '" height="' + (compact ? 10 : 12) + '" fill="' + RDE.AUTO_COL[b[2]] + '" opacity=".9"/>'; if (!compact && X(b[1]) - X(b[0]) > 52) svg += '<text x="' + ((X(b[0]) + X(b[1])) / 2) + '" y="' + (yAuto + 9.5) + '" fill="#fff" font-size="9" text-anchor="middle">' + b[2] + '</text>'; });
      if (!compact) { svg += '<text x="' + (L - 6) + '" y="' + (yEv + 10) + '" fill="#bbb" font-size="10" text-anchor="end">errors</text>'; RDE.ERRORS.forEach(function (e) { svg += '<path d="M' + X(e) + ' ' + yEv + 'v12" stroke="#e5484d" stroke-width="2.5"/>'; }); }
      else RDE.ERRORS.forEach(function (e) { svg += '<path d="M' + X(e) + ' 36v8" stroke="#e5484d" stroke-width="2"/>'; });
      // window
      var xa = X(S.w0), xb = X(S.w1);
      svg += '<rect x="' + L + '" y="20" width="' + Math.max(0, xa - L) + '" height="' + (H - 20) + '" fill="rgba(0,0,0,.55)"/><rect x="' + xb + '" y="20" width="' + Math.max(0, L + pw - xb) + '" height="' + (H - 20) + '" fill="rgba(0,0,0,.55)"/>';
      svg += '<rect x="' + xa + '" y="20" width="' + Math.max(1, xb - xa) + '" height="' + (H - 20) + '" fill="rgba(232,134,58,.07)" stroke="#e8863a" stroke-width="1.5"/>';
      svg += '<rect x="' + (xa - 3) + '" y="' + (H / 2) + '" width="6" height="20" rx="2" fill="#e8863a"/><rect x="' + (xb - 3) + '" y="' + (H / 2) + '" width="6" height="20" rx="2" fill="#e8863a"/>';
      // playhead
      var xp = X(S.play);
      svg += '<line x1="' + xp + '" x2="' + xp + '" y1="14" y2="' + H + '" stroke="#fff" stroke-width="1.5"/><path d="M' + (xp - 6) + ' 12h12l-6 9z" fill="#fff" stroke="#cc6018"/></svg>';
      var hBefore = wrap.offsetHeight;
      wrap.innerHTML = svg; geo = { L: L, pw: pw, H: H };
      if (RDE.onTimelineRender && wrap.offsetHeight !== hBefore) RDE.onTimelineRender();
    };
    // interaction
    var drag = null;
    function tOf(ev) { var r = wrap.getBoundingClientRect(); return RDE.clamp((ev.clientX - r.left - geo.L) / geo.pw, 0, 1) * RDE.DUR; }
    wrap.addEventListener('mousedown', function (ev) {
      if (!geo) return; ev.preventDefault();
      var r = wrap.getBoundingClientRect(), y = ev.clientY - r.top, x = ev.clientX - r.left, X = function (t) { return geo.L + t / RDE.DUR * geo.pw; };
      if (y < 22) { drag = { m: 'play' }; RDE.setPlay(tOf(ev)); }
      else if (Math.abs(x - X(S.w0)) < 7) drag = { m: 'l' };
      else if (Math.abs(x - X(S.w1)) < 7) drag = { m: 'r' };
      else if (x > X(S.w0) && x < X(S.w1)) drag = { m: 'move', off: tOf(ev) - S.w0, len: S.w1 - S.w0 };
      else drag = { m: 'new', t0: tOf(ev) };
      function mv(e2) {
        var t = tOf(e2);
        if (drag.m === 'play') RDE.setPlay(t);
        else if (drag.m === 'l') RDE.setWindow(Math.min(t, S.w1 - 30), S.w1);
        else if (drag.m === 'r') RDE.setWindow(S.w0, Math.max(t, S.w0 + 30));
        else if (drag.m === 'move') { var a = RDE.clamp(t - drag.off, 0, RDE.DUR - drag.len); RDE.setWindow(a, a + drag.len); }
        else if (drag.m === 'new') { if (Math.abs(t - drag.t0) > 20) RDE.setWindow(Math.min(t, drag.t0), Math.max(t, drag.t0)); }
      }
      function up() { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); drag = null; }
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
    wrap.addEventListener('mousemove', function (ev) {
      if (!geo || drag) return; var r = wrap.getBoundingClientRect(), y = ev.clientY - r.top, x = ev.clientX - r.left, X = function (t) { return geo.L + t / RDE.DUR * geo.pw; };
      wrap.style.cursor = y < 22 ? 'pointer' : (Math.abs(x - X(S.w0)) < 7 || Math.abs(x - X(S.w1)) < 7) ? 'ew-resize' : (x > X(S.w0) && x < X(S.w1)) ? 'grab' : 'crosshair';
    });
    tl.render(); setTimeout(tl.render, 0);
    if (window.ResizeObserver) new ResizeObserver(function () { tl.render(); }).observe(wrap);
    return tl;
  };
  RDE.resetChrome = function () { timelines.length = 0; condBars.length = 0; };
  RDE.renderChrome = function (light) {
    timelines.forEach(function (t) { if (t.box.isConnected) t.render(light); });
    if (!light) condBars.forEach(function (c) { if (c.box.isConnected) c.render(); });
    if (RDE.onChrome) RDE.onChrome(light);
  };
})();
