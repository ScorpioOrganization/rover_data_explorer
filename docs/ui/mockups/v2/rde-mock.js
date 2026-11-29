/* RDE mock: router, mockup control bar, screens, layouts A/B/C, help sheet and tour. */
(function () {
  'use strict';
  var RDE = window.RDE, S = RDE.S, h = RDE.h, esc = RDE.esc;
  var L = null; // hooks of the current layout

  /* ---------- router ---------- */
  function parseHash() {
    var o = { screen: 'workspace', layout: 'docking' };
    (location.hash || '').replace(/^#/, '').split('&').forEach(function (kv) { var p = kv.split('='); if (p[0]) o[p[0]] = decodeURIComponent(p[1] || ''); });
    if (['sessions', 'workspace', 'help'].indexOf(o.screen) < 0) o.screen = 'sessions';
    if (['docking', 'dashboard', 'notebook'].indexOf(o.layout) < 0) o.layout = 'docking';
    return o;
  }
  function setHash(p) {
    var o = parseHash(); Object.assign(o, p);
    var s = 'screen=' + o.screen + '&layout=' + o.layout;
    ['demo', 'tour', 'debug', 'step'].forEach(function (k) { if (p[k]) s += '&' + k + '=' + p[k]; });
    if (location.hash.replace(/^#/, '') === s) route(true); else location.hash = s;
  }
  RDE.setHash = setHash;
  var lastKey = '', demoDone = '';
  function route(force) {
    var o = parseHash(), key = o.screen + '|' + (o.screen === 'help' ? 'docking' : o.layout) + '|' + (o.demo || '') + (o.tour || '');
    S.screen = o.screen; S.layout = o.screen === 'help' ? 'docking' : o.layout; S.builder = 'shelves';
    syncBar(o);
    if (key === lastKey && !force) return;
    lastKey = key;
    closeAll();
    RDE.unmountAll(); RDE.resetChrome();
    var app = document.getElementById('app'); app.innerHTML = '';
    try {
      if (o.screen === 'sessions') buildSessions(app);
      else buildWorkspace(app, S.layout);
      if (o.screen === 'help') startTour();
      else if (o.tour === '1') startTour();
      if (o.demo && o.demo !== demoDone) { demoDone = o.demo; demo(o.demo); } else if (!o.demo) demoDone = '';
      requestAnimationFrame(function () { RDE.refreshDirty(); });
      if (o.debug) (function () {
        var q = function (sel) { var e = document.querySelector(sel); if (!e) return sel + ': none'; var r = e.getBoundingClientRect(); return sel + ': ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); };
        var d = h('pre', { id: 'errbox', style: { background: '#003', top: '80px', bottom: 'auto' }, text: ['inner ' + innerWidth + 'x' + innerHeight, q('#app'), q('.ws'), q('.ws-main'), q('.timeline'), q('.dock-center'), q('.dock-left'), q('.dock-right'), q('.tree-wrap'), q('.view-body'), q('#mockbar'), 'mounted ' + Object.keys(RDE.mounted).map(function (k) { var m = RDE.mounted[k]; return k + ':' + m.body.clientWidth + 'x' + m.body.clientHeight + (m.dirty ? 'd' : ''); }).join(' ')].join('\n') });
        document.body.appendChild(d);
      })();
    } catch (e) { RDE.showErr(e); }
  }
  function closeAll() {
    RDE.closeFloat(); stopTour();
    ['.modal-back', '.sheet', '.drawer', '.pop', '.menu'].forEach(function (q) { document.querySelectorAll(q).forEach(function (e) { e.remove(); }); });
  }
  RDE.rebuild = function () { route(true); };
  window.addEventListener('hashchange', function () { route(false); });
  window.addEventListener('resize', function () { if (bar) setTop(); });

  /* ---------- mockup control bar ---------- */
  var bar = null, banner = null;
  function topH() { return (bar ? bar.offsetHeight : 0) + (banner ? banner.offsetHeight : 0); }
  function setTop() { document.documentElement.style.setProperty('--mbh', topH() + 'px'); }
  function buildBar() {
    bar = document.getElementById('mockbar'); banner = document.getElementById('banner');
    var btn = function (grp, val, label) { return h('button', { 'data-grp': grp, 'data-val': val, text: label, onclick: function () { var p = {}; p[grp] = val; setHash(p); } }); };
    [h('span', { class: 'mb-title', text: 'MOCKUP CONTROLS' }),
      h('span', { class: 'mb-group' }, [h('span', { class: 'mb-label', text: 'Screen:' }), btn('screen', 'sessions', 'Session picker'), btn('screen', 'workspace', 'Workspace'), btn('screen', 'help', 'Help and tour')]),
      h('span', { class: 'mb-group' }, [h('span', { class: 'mb-label', text: 'Layout:' }), btn('layout', 'docking', 'Docking workspace'), btn('layout', 'dashboard', 'Later idea: Dashboard grid'), btn('layout', 'notebook', 'Later idea: Notebook / report')]),
      h('span', { class: 'mb-group' }, [h('button', { class: 'q', text: 'Open questions', onclick: openQuestions })])
    ].forEach(function (e) { bar.appendChild(e); });
    banner.textContent = 'Discussion draft v2 - fake data - not the final design';
  }
  function syncBar(o) {
    if (!bar) return;
    setTop();
    Array.prototype.forEach.call(bar.querySelectorAll('[data-grp]'), function (b) { b.classList.toggle('on', (b.getAttribute('data-grp') === 'layout' && o.screen === 'help' ? 'docking' : o[b.getAttribute('data-grp')]) === b.getAttribute('data-val')); });
  }
  function openQuestions() {
    document.querySelectorAll('.sheet').forEach(function (e) { e.remove(); });
    var sh = h('div', { class: 'sheet' }), body = h('div', { class: 'sh-body' });
    sh.appendChild(h('div', { class: 'sh-head' }, [h('span', { html: RDE.ico('help') }), 'Open questions for the team', h('span', { class: 'sp' }), RDE.iconBtn('close', 'Close', function () { sh.remove(); })]));
    body.appendChild(h('p', { text: 'This is a discussion draft with fake data. It shows ideas, not decisions. Please think about these questions while you click around.' }));
    var ol = h('ol', { style: { paddingLeft: '20px' } });
    ['Which views do you need first?', 'Is the shelves builder clear without the wizard?', 'What should the Time field offer (time of day, bins, header stamp vs receive time)?', 'Which templates do you want (Health check, Radio coverage, Drive and power, Autonomy run, 3D map, others)?', 'Do we need the dashboard or notebook layout later?', 'What must be exportable for reports?', 'What else would you look for after a long drive?'].forEach(function (q) { ol.appendChild(h('li', { text: q, style: { margin: '8px 0' } })); });
    body.appendChild(ol);
    body.appendChild(h('h3', { text: 'How to give feedback' }));
    body.appendChild(h('p', { text: 'Send comments to the person who shared this page.' }));
    sh.appendChild(body); document.body.appendChild(sh);
  }

  /* ---------- initial workspace content ---------- */
  var gid = 0;
  function mkGroup(tabs) { return { type: 'group', id: 'g' + (++gid), tabs: tabs, active: tabs[0] }; }
  function mkSplit(dir, ch, sz) { return { type: 'split', dir: dir, children: ch, sizes: sz }; }
  function mkTS(fids, title) { var v = RDE.makeView('ts'); v.shelves.y = fids; v.title = title; return v; }
  function cur(n) { var o = []; for (var i = 1; i <= n; i++) o.push('vesc' + i + '_current.data'); return o; }
  function initWorkspace() {
    var v1 = mkTS(cur(4).concat(['vesc1_input_voltage.data']), 'Drive and power');
    var v2 = RDE.makeView('table'); v2.title = 'routerboard 5 GHz records';
    var v3 = RDE.makeView('map'); v3.title = 'Signal strength map';
    var v4 = RDE.makeView('3d'); v4.title = '3D voxel map';
    S.views = [v1, v3, v4, v2]; S.sel = v1.id;
    S.dock = mkSplit('v', [mkSplit('h', [mkGroup([v1.id, v2.id]), mkGroup([v3.id])], [0.55, 0.45]), mkGroup([v4.id])], [0.6, 0.4]);
    S.cells = [
      { kind: 'text', html: '<h2>Radio coverage</h2><p>Dead zone behind the hill at (55, -25), consider a relay. Signal drops below -88 dBm for about 20 s on every pass.</p>' },
      { kind: 'view', id: v3.id }, { kind: 'cond' },
      { kind: 'text', html: '<h3>Drive and power</h3><p>Currents rise on climbs, voltage sags from 48.0 V to 45.2 V over the session.</p>' },
      { kind: 'view', id: v1.id },
      { kind: 'text', html: '<h3>3D map</h3><p>The voxel map at the playhead. Move the playhead in the timeline to see the map grow.</p>' },
      { kind: 'view', id: v4.id },
      { kind: 'text', html: '<h3>Raw link records</h3>' }, { kind: 'view', id: v2.id }
    ];
    S.area = null; RDE.setArea({ x0: 46, y0: -34, x1: 64, y1: -16 });
  }
  function autoDock(ids) {
    if (ids.length === 1) return mkGroup(ids);
    if (ids.length === 2) return mkSplit('h', [mkGroup([ids[0]]), mkGroup([ids[1]])], [0.5, 0.5]);
    return mkSplit('v', [mkSplit('h', [mkGroup([ids[0]]), mkGroup([ids[1]])], [0.5, 0.5]), mkGroup(ids.slice(2))], [0.6, 0.4]);
  }
  function groupsOf(n, out) { out = out || []; if (n.type === 'group') out.push(n); else n.children.forEach(function (c) { groupsOf(c, out); }); return out; }
  function prune(n, id) {
    if (n.type === 'group') { n.tabs = n.tabs.filter(function (t) { return t !== id; }); if (!n.tabs.length) return null; if (n.tabs.indexOf(n.active) < 0) n.active = n.tabs[0]; return n; }
    var kids = [], sz = [];
    n.children.forEach(function (c, i) { var r = prune(c, id); if (r) { kids.push(r); sz.push(n.sizes[i]); } });
    if (!kids.length) return null; if (kids.length === 1) return kids[0];
    n.children = kids; n.sizes = sz; return n;
  }
  RDE.addView = function (v, at) {
    S.views.push(v);
    var g = groupsOf(S.dock).filter(function (x) { return x.tabs.indexOf(S.sel) >= 0; })[0] || groupsOf(S.dock)[0];
    g.tabs.push(v.id); g.active = v.id;
    var cell = { kind: 'view', id: v.id };
    if (at == null || at > S.cells.length) S.cells.push(cell); else S.cells.splice(at, 0, cell);
    S.sel = v.id; S.scrollTo = v.id; RDE.toast('View created: ' + v.title);
    route(true);
  };
  RDE.removeView = function (id) {
    S.views = S.views.filter(function (v) { return v.id !== id; }); S.dock = prune(S.dock, id) || mkGroup([]);
    S.cells = S.cells.filter(function (c) { return !(c.kind === 'view' && c.id === id); });
    if (S.sel === id) S.sel = S.views.length ? S.views[0].id : null;
    route(true);
  };
  RDE.duplicateView = function (id) {
    var v = RDE.getView(id), c = JSON.parse(JSON.stringify(v)); c.id = 'v' + (++S.nid); c.title = v.title + ' (copy)'; c.autoTitle = false;
    var idx = S.cells.findIndex(function (x) { return x.kind === 'view' && x.id === id; });
    RDE.addView(c, idx + 1);
  };
  RDE.newViewFlow = function (at, mode) {
    function after(v) { if (S.layout === 'notebook') openSide(v.id); else if (S.layout === 'dashboard') setTimeout(function () { openSettings(v); }, 60); }
    if (mode === 'wizard') { RDE.openWizard(function (v) { RDE.addView(v, at); after(v); }); return; }
    var v = RDE.makeView('empty'); v.title = 'New view'; v.autoTitle = true; v.shelves.x = []; RDE.addView(v, at); after(v);
  };
  RDE.on('sel', function () { if (L && L.onSel) L.onSel(); });
  RDE.on('views', function () {
    document.querySelectorAll('[data-vtitle]').forEach(function (el) { var v = RDE.getView(el.getAttribute('data-vtitle')); if (v) el.textContent = v.title; });
  });
  function selectView(id) { if (S.sel === id) return; S.sel = id; RDE.emit('sel'); }

  /* ---------- templates ---------- */
  var TEMPLATES = ['Health check', 'Radio coverage', 'Drive and power', 'Autonomy run', '3D map'];
  function templateViews(name) {
    var mk = function (type, o) { return Object.assign(RDE.makeView(type), o || {}); };
    var map = function (t, mode, color) { var v = mk('map', { title: t }); v.map.mode = mode; v.mark = mode === 'heat' ? 'heatmap' : 'path'; if (color) v.shelves.color = [color]; return v; };
    var temps = [1, 2, 3, 4].map(function (i) { return 'vesc' + i + '_temperature.data'; });
    if (name === 'Health check') return [mkTS(temps.concat(['machine_resources.cpu_temp']), 'Temperatures'), mk('events', { title: 'Safety and autonomy states' }), mk('table', { title: 'Machine resources', topic: 'machine_resources' })];
    if (name === 'Radio coverage') return [map('Signal heatmap (2 m bins)', 'heat'), mkTS([RDE.RB5S, 'routerboard_base_link_2_4ghz.signal_dbm', 'ping_5_ghz.data'], 'Signal and ping'), mk('table', { title: 'routerboard 5 GHz records' })];
    if (name === 'Drive and power') return [mkTS(cur(4).concat(['vesc1_input_voltage.data']), 'Currents and voltage'), mkTS(temps, 'VESC temperatures'), map('Path coloured by current', 'path', 'vesc1_current.data')];
    if (name === 'Autonomy run') return [mk('events', { title: 'Autonomy run' }), map('Path coloured by Time', 'path', '@time'), mkTS(['vesc1_velocity.data', 'vesc2_velocity.data'], 'Wheel speed')];
    return [mk('3d', { title: '3D voxel map' }), map('Path', 'path')];
  }
  function applyTemplate(name) {
    var vs = templateViews(name); S.views = vs; S.sel = vs[0].id; S.dock = autoDock(vs.map(function (v) { return v.id; }));
    S.cells = [{ kind: 'text', html: '<h2>' + name + '</h2><p>Template applied. Edit this text or add cells.</p>' }].concat(vs.map(function (v) { return { kind: 'view', id: v.id }; }));
    RDE.toast('Template applied: ' + name); route(true);
  }

  /* ---------- header ---------- */
  function header(extra) {
    var hd = h('div', { class: 'app-header' });
    hd.appendChild(h('span', { class: 'app-name' }, [h('span', { class: 'logo', text: 'RDE' }), 'Rover Data Explorer']));
    hd.appendChild(h('span', { class: 'sess-chip', title: S.session }, [h('span', { class: 'nm', text: S.session }), h('span', { class: 'muted', text: '1 h 12 min' })]));
    hd.appendChild(h('button', { class: 'btn small', 'data-tour': 'sessions', html: RDE.ico('folder') + ' Sessions', onclick: function () { setHash({ screen: 'sessions' }); } }));
    if (extra) extra.forEach(function (e) { hd.appendChild(e); });
    hd.appendChild(h('span', { class: 'sp' }));
    var r = h('div', { class: 'hdr-r' });
    var tpl = h('button', { class: 'btn small', 'data-tour': 'templates', html: RDE.ico('grid') + ' Templates ' + RDE.ico('down'), onclick: function (e) { e.stopPropagation(); RDE.menu(tpl, TEMPLATES.map(function (n) { return { label: n, fn: function () { applyTemplate(n); } }; })); } });
    var exp = h('button', { class: 'btn small', 'data-tour': 'export', html: RDE.ico('export') + ' Export ' + RDE.ico('down'), onclick: function (e) {
      e.stopPropagation(); var v = RDE.getView(S.sel) || S.views[0];
      RDE.menu(exp, [{ header: 'Selected view' }, { label: 'View as PNG', fn: function () { RDE.exportView(v, 'png'); } }, { label: 'View as SVG', fn: function () { RDE.exportView(v, 'svg'); } }, { label: 'Data as CSV', fn: function () { RDE.exportView(v, 'csv'); } }, { label: 'Data as JSON', fn: function () { RDE.exportView(v, 'json'); } }, '-', { label: 'Workspace as JSON', fn: RDE.exportWorkspace }], { right: true });
    } });
    var hl = h('button', { class: 'btn small', title: 'Help (?)', html: RDE.ico('help') + ' Help', onclick: function (e) { e.stopPropagation(); RDE.menu(hl, [{ label: 'Help panel', fn: openHelp }, { label: 'Start the tour', fn: startTour }, { label: 'Keyboard shortcuts', fn: openHelp }], { right: true }); } });
    var nvMain = h('button', { class: 'btn primary small', title: 'Create an empty view and fill its shelves', html: RDE.ico('plus') + ' New view', onclick: function () { RDE.newViewFlow(); } });
    var nvCaret = h('button', { class: 'btn primary small caret', title: 'More ways to create a view', html: RDE.ico('down'), onclick: function (e) {
      e.stopPropagation();
      RDE.menu(nv, [{ label: 'Empty view (shelves)', fn: function () { RDE.newViewFlow(); } }, { label: 'Guided setup (wizard)...', fn: function () { RDE.newViewFlow(null, 'wizard'); } },
        { label: 'From template...', fn: function () { RDE.menu(nv, [{ header: 'Replaces the current views' }].concat(TEMPLATES.map(function (n) { return { label: n, fn: function () { applyTemplate(n); } }; })), { right: true }); } }], { right: true });
    } });
    var nv = h('div', { class: 'split-btn', 'data-tour': 'newview' }, [nvMain, nvCaret]);
    [tpl, exp, hl, nv].forEach(function (e) { r.appendChild(e); });
    hd.appendChild(r); return hd;
  }

  /* ---------- workspace ---------- */
  function buildWorkspace(app, layout) {
    var ws = h('div', { class: 'ws' }); app.appendChild(ws);
    if (layout === 'docking') L = layoutDocking(ws);
    else if (layout === 'dashboard') L = layoutDashboard(ws);
    else L = layoutNotebook(ws);
  }
  function viewHead(v, o) {
    return [h('span', { class: 'ct', 'data-vtitle': v.id, text: v.title })];
  }
  function viewMenu(v, anchor) {
    RDE.menu(anchor, [{ label: 'Duplicate', fn: function () { RDE.duplicateView(v.id); } }, '-', { header: 'Export' }, { label: 'PNG', fn: function () { RDE.exportView(v, 'png'); } }, { label: 'SVG', fn: function () { RDE.exportView(v, 'svg'); } }, { label: 'CSV', fn: function () { RDE.exportView(v, 'csv'); } }, { label: 'JSON', fn: function () { RDE.exportView(v, 'json'); } }, '-', { label: 'Close', fn: function () { RDE.removeView(v.id); } }], { right: true });
  }

  function laterNote() { return h('div', { class: 'later-note', text: 'Possible later expansion, not planned for the first versions.' }); }

  /* Layout A: docking */
  function layoutDocking(ws) {
    ws.appendChild(header());
    var cb = h('div', { class: 'condbar', 'data-tour': 'cond' }); RDE.buildCondBar(cb); ws.appendChild(cb);
    var main = h('div', { class: 'ws-main' }), left = h('div', { class: 'dock-left', 'data-tour': 'tree' }), center = h('div', { class: 'dock-center' }), right = h('div', { class: 'dock-right' });
    main.appendChild(left); main.appendChild(center); main.appendChild(right); ws.appendChild(main);
    RDE.buildTree(left);
    RDE.buildTimeline(ws, { tour: true });
    center.appendChild(dockNode(S.dock));
    function fillInsp() {
      right.innerHTML = '';
      var v = RDE.getView(S.sel);
      if (!v) { right.appendChild(h('div', { class: 'empty-hint', html: '<div class="big">Inspector</div>Click a panel to edit it here.' })); return; }
      right.appendChild(h('div', { class: 'insp-head' }, [h('span', { class: 'muted', text: 'Inspector' }), h('b', { 'data-vtitle': v.id, text: v.title })]));
      var sc = h('div', { class: 'insp-scroll' }); right.appendChild(sc);
      RDE.buildBuilder(v, sc);
    }
    fillInsp();
    function markSel() {
      var v = RDE.getView(S.sel);
      center.querySelectorAll('.group').forEach(function (g) { g.classList.toggle('sel', !!v && g.getAttribute('data-active') === v.id); });
    }
    markSel();
    return { onSel: function () { markSel(); fillInsp(); } };
  }
  function dockNode(n) {
    if (n.type === 'group') return groupEl(n);
    var el = h('div', { class: 'split ' + n.dir });
    n.children.forEach(function (c, i) {
      if (i) el.appendChild(splitter(n, el));
      el.appendChild(h('div', { class: 'node', style: { flex: n.sizes[i] + ' 1 0px' } }, [dockNode(c)]));
    });
    return el;
  }
  function splitter(n, el) {
    var sp = h('div', { class: 'splitter' });
    sp.addEventListener('mousedown', function (ev) {
      ev.preventDefault(); sp.classList.add('drag');
      var nodes = Array.prototype.filter.call(el.children, function (c) { return c.classList.contains('node'); }), idx = Array.prototype.indexOf.call(el.children, sp) / 2 | 0;
      var horiz = n.dir === 'h', px = nodes.map(function (nd) { return horiz ? nd.offsetWidth : nd.offsetHeight; });
      n.sizes = px.slice(); nodes.forEach(function (nd, i) { nd.style.flex = px[i] + ' 1 0px'; });
      var start = horiz ? ev.clientX : ev.clientY, a0 = px[idx], b0 = px[idx + 1];
      function mv(e2) {
        var d = (horiz ? e2.clientX : e2.clientY) - start, a = RDE.clamp(a0 + d, 90, a0 + b0 - 90), b = a0 + b0 - a;
        n.sizes[idx] = a; n.sizes[idx + 1] = b; nodes[idx].style.flex = a + ' 1 0px'; nodes[idx + 1].style.flex = b + ' 1 0px';
      }
      function up() { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); sp.classList.remove('drag'); }
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
    return sp;
  }
  function groupEl(g) {
    var el = h('div', { class: 'group', 'data-active': g.active }), tabs = h('div', { class: 'tabs' }), btns = h('div', { class: 'panel-btns' }), body = h('div', { class: 'group-body' });
    var wraps = {}, tabEls = {};
    function activate(id) {
      g.active = id; el.setAttribute('data-active', id);
      g.tabs.forEach(function (t) { wraps[t].classList.toggle('on', t === id); tabEls[t].classList.toggle('on', t === id); });
      selectView(id); RDE.refreshDirty();
      el.parentNode && el.ownerDocument.querySelectorAll('.group').forEach(function (x) { x.classList.toggle('sel', x.getAttribute('data-active') === id); });
    }
    g.tabs.forEach(function (id) {
      var v = RDE.getView(id); if (!v) return;
      tabEls[id] = h('div', { class: 'tab' + (id === g.active ? ' on' : ''), onclick: function (e) { e.stopPropagation(); activate(id); } }, [h('span', { 'data-vtitle': id, text: v.title })]);
      tabs.appendChild(tabEls[id]);
      var bd = h('div', { class: 'view-body' });
      wraps[id] = h('div', { class: 'view-wrap' + (id === g.active ? ' on' : '') }, [bd]); body.appendChild(wraps[id]);
      RDE.mount(v, bd);
    });
    btns.appendChild(RDE.iconBtn('help', 'About this view', function (e, b) { RDE.viewHelp(RDE.getView(g.active), b); }));
    btns.appendChild(RDE.iconBtn('menu', 'Panel menu', function (e, b) { viewMenu(RDE.getView(g.active), b); }));
    el.appendChild(h('div', { class: 'group-head' }, [tabs, btns])); el.appendChild(body);
    el.addEventListener('mousedown', function () { selectView(g.active); });
    return el;
  }

  /* Layout B: dashboard */
  function layoutDashboard(ws) {
    var drawer = null;
    var dataBtn = h('button', { class: 'btn small', 'data-tour': 'tree', html: RDE.ico('folder') + ' Data', onclick: function (e) { e.stopPropagation(); drawer.classList.toggle('open'); } });
    ws.appendChild(header([dataBtn])); ws.appendChild(laterNote());
    var cb = h('div', { class: 'condbar', 'data-tour': 'cond' }); RDE.buildCondBar(cb); ws.appendChild(cb);
    var main = h('div', { class: 'ws-main' }); ws.appendChild(main);
    drawer = h('div', { class: 'drawer-left' }); RDE.buildTree(drawer); main.appendChild(drawer);
    drawer.appendChild(h('div', { style: { position: 'absolute', top: '6px', right: '6px' } }, [RDE.iconBtn('close', 'Close drawer', function () { drawer.classList.remove('open'); })]));
    var sc = h('div', { class: 'dash-scroll' }); main.appendChild(sc);
    var kp = h('div', { class: 'kpis' });
    [['Distance driven', (RDE.pathLength / 1000).toFixed(1), 'km', 'from robot_pose'], ['Min voltage', '45.2', 'V', 'vesc1_input_voltage'], ['Max VESC temp', '61', 'C', 'vesc4_temperature'], ['Errors', '12', '', 'errors_counter'], ['Time STOPPED', '2 min 0 s', '', '3 intervals', 'red'], ['Mean 5 GHz signal', '-67', 'dBm', 'routerboard 5 GHz']].forEach(function (k) {
      kp.appendChild(h('div', { class: 'kpi ' + (k[4] || '') }, [h('div', { class: 'kl', text: k[0] }), h('div', { class: 'kv' }, [k[1], k[2] ? h('small', { text: k[2] }) : null]), h('div', { class: 'ks', text: k[3] })]));
    });
    sc.appendChild(kp);
    var grid = h('div', { class: 'grid' }); sc.appendChild(grid);
    S.views.forEach(function (v) {
      var card = h('div', { class: 'card', 'data-vid': v.id, style: { gridColumn: 'span ' + (v.w || 6), gridRow: 'span ' + (v.hh || 9) } });
      var head = h('div', { class: 'card-head', draggable: 'true' }, [h('span', { class: 'grab', text: '::' }), h('span', { class: 'ct', 'data-vtitle': v.id, text: v.title }),
        RDE.iconBtn('help', 'About this view', function (e, b) { RDE.viewHelp(v, b); }), RDE.iconBtn('gear', 'View settings', function () { openSettings(v); }), RDE.iconBtn('menu', 'Menu', function (e, b) { viewMenu(v, b); })]);
      head.addEventListener('dragstart', function (e) { e.dataTransfer.setData('text/rde-card', v.id); e.dataTransfer.effectAllowed = 'move'; card.classList.add('dragging'); });
      head.addEventListener('dragend', function () { card.classList.remove('dragging'); });
      card.addEventListener('dragover', function (e) { if (e.dataTransfer.types.indexOf('text/rde-card') >= 0) { e.preventDefault(); card.classList.add('over'); } });
      card.addEventListener('dragleave', function () { card.classList.remove('over'); });
      card.addEventListener('drop', function (e) {
        var id = e.dataTransfer.getData('text/rde-card'); card.classList.remove('over'); if (!id || id === v.id) return; e.preventDefault();
        var a = RDE.getView(id), from = S.views.indexOf(a), to = S.views.indexOf(v); S.views.splice(from, 1); S.views.splice(to, 0, a); route(true);
      });
      var bd = h('div', { class: 'view-body' }); card.appendChild(head); card.appendChild(bd); grid.appendChild(card); RDE.mount(v, bd);
    });
    RDE.buildTimeline(ws, { tour: true });
    return { onSel: function () { } };
  }
  function openSettings(v) {
    var m = RDE.modal({ title: 'View settings: ', cls: 'set-dialog', onClose: function () { RDE.preview = null; } });
    m.head.firstChild.appendChild(h('span', { 'data-vtitle': v.id, text: v.title }));
    m.body.innerHTML = '';
    var left = h('div', { class: 'sd-left' }), mid = h('div', { class: 'sd-mid' }), prev = h('div', { class: 'sd-prev view-body' }), fields = h('div', { class: 'sd-fields' });
    mid.appendChild(prev); mid.appendChild(fields); m.body.appendChild(left); m.body.appendChild(mid);
    RDE.buildBuilder(v, left, { openGuided: true }); RDE.buildTree(fields);
    RDE.preview = { view: v, body: prev };
    RDE.renderView(v, prev);
    var sz = RDE.selectEl([[6, 'Half width'], [12, 'Full width']], v.w || 6, function (x) { v.w = +x; });
    m.foot.appendChild(h('span', { class: 'muted', text: 'Card size' })); m.foot.appendChild(sz);
    m.foot.appendChild(h('span', { class: 'sp' }));
    m.foot.appendChild(h('button', { class: 'btn primary', text: 'Done', onclick: function () { m.close(); route(true); } }));
  }

  /* Layout C: notebook */
  var sideId = null;
  function openSide(id) { sideId = id; route(true); }
  function layoutNotebook(ws) {
    var drawer = null;
    var dataBtn = h('button', { class: 'btn small', 'data-tour': 'tree', html: RDE.ico('folder') + ' Data', onclick: function (e) { e.stopPropagation(); drawer.classList.toggle('open'); } });
    var rep = h('button', { class: 'btn small', html: RDE.ico('book') + ' Export report (HTML / PDF)', onclick: function (e) { e.stopPropagation(); RDE.menu(rep, [{ label: 'Report as HTML', fn: function () { RDE.toast('Mock: would write report.html'); } }, { label: 'Report as PDF', fn: function () { RDE.toast('Mock: would write report.pdf'); } }], { right: true }); } });
    ws.appendChild(header([dataBtn, rep])); ws.appendChild(laterNote());
    var wrap = h('div', { class: 'nb-wrap' }), mid = h('div', { class: 'nb-mid' }), top = h('div', { class: 'nb-top' }), scroll = h('div', { class: 'nb-scroll' }), col = h('div', { class: 'nb-col' }), out = h('div', { class: 'nb-out' });
    top.appendChild(h('div', { class: 'tl-ctl', style: { background: '#2b2b2b', borderBottom: '1px solid #444' } }, [h('span', { class: 'muted', text: 'Notebook time window' }), h('span', { class: 'muted', text: '(drag the orange window to change what all cells show)' })]));
    RDE.buildTimeline(top, { compact: true, tour: true });
    mid.appendChild(top); scroll.appendChild(col); mid.appendChild(scroll); wrap.appendChild(mid); wrap.appendChild(out); ws.appendChild(wrap);
    drawer = h('div', { class: 'drawer-left' }); RDE.buildTree(drawer); wrap.appendChild(drawer);
    drawer.appendChild(h('div', { style: { position: 'absolute', top: '6px', right: '6px' } }, [RDE.iconBtn('close', 'Close drawer', function () { drawer.classList.remove('open'); })]));
    function outline() {
      out.innerHTML = '<h4>Outline</h4>';
      col.querySelectorAll('.md h2, .md h3').forEach(function (hd) { out.appendChild(h('a', { class: hd.tagName === 'H3' ? 'l3' : '', text: hd.textContent || '(empty heading)', onclick: function () { hd.scrollIntoView({ behavior: 'smooth', block: 'center' }); } })); });
      S.cells.forEach(function (c) { if (c.kind === 'view') { var v = RDE.getView(c.id); if (v) out.appendChild(h('a', { class: 'l3', style: { color: '#888' }, text: v.title, onclick: function () { var e = col.querySelector('[data-cell="' + c.id + '"]'); if (e) e.scrollIntoView({ behavior: 'smooth', block: 'center' }); } })); } });
    }
    function addBtn(at) {
      var b = h('button', { class: 'btn small', html: RDE.ico('plus') + ' Add cell', onclick: function (e) {
        e.stopPropagation();
        RDE.menu(b, [{ label: 'Text', fn: function () { S.cells.splice(at, 0, { kind: 'text', html: '<p>Write your notes here.</p>' }); route(true); } },
          { label: 'Chart (empty, shelves)', fn: function () { RDE.newViewFlow(at); } },
          { label: 'Chart (guided setup)...', fn: function () { RDE.newViewFlow(at, 'wizard'); } },
          { label: '3D', fn: function () { var v = RDE.makeView('3d'); RDE.addView(v, at); } },
          { label: 'Table', fn: function () { var v = RDE.makeView('table'); v.title = 'Table: routerboard_base_link_5ghz'; RDE.addView(v, at); } },
          { label: 'Condition', fn: function () { S.cells.splice(at, 0, { kind: 'cond' }); route(true); } }]);
      } });
      return h('div', { class: 'addcell' }, [b]);
    }
    S.cells.forEach(function (c, i) {
      col.appendChild(addBtn(i));
      if (c.kind === 'text') {
        var md = h('div', { class: 'md', contenteditable: 'true', html: c.html, oninput: function () { c.html = md.innerHTML; outline(); } });
        col.appendChild(h('div', { class: 'cell text' }, [md]));
      } else if (c.kind === 'cond') {
        var cbx = h('div', { class: 'condbar', 'data-tour': 'cond' }); RDE.buildCondBar(cbx);
        col.appendChild(h('div', { class: 'cell cond' }, [h('div', { class: 'cell-head' }, [h('span', { class: 'kind', text: 'Condition' }), h('span', { class: 'ct', text: 'Filter the whole notebook' }), RDE.iconBtn('trash', 'Delete cell', function () { S.cells.splice(i, 1); route(true); })]), cbx]));
      } else {
        var v = RDE.getView(c.id); if (!v) return;
        var bd = h('div', { class: 'cell-body view-body' + (v.type === 'table' || v.type === '3d' ? ' tall' : '') });
        var cell = h('div', { class: 'cell', 'data-cell': v.id }, [h('div', { class: 'cell-head' }, [h('span', { class: 'kind', text: v.type === 'ts' ? 'Chart' : v.type }), h('span', { class: 'ct', 'data-vtitle': v.id, text: v.title }),
          h('button', { class: 'btn small', text: 'Edit', onclick: function () { openSide(v.id); } }),
          RDE.iconBtn('help', 'About this view', function (e, b) { RDE.viewHelp(v, b); }),
          RDE.iconBtn('up', 'Move up', function () { if (i > 0) { var t = S.cells[i - 1]; S.cells[i - 1] = c; S.cells[i] = t; route(true); } }),
          RDE.iconBtn('down', 'Move down', function () { if (i < S.cells.length - 1) { var t = S.cells[i + 1]; S.cells[i + 1] = c; S.cells[i] = t; route(true); } }),
          RDE.iconBtn('trash', 'Delete cell', function () { RDE.removeView(v.id); })]), bd]);
        col.appendChild(cell); RDE.mount(v, bd);
      }
    });
    col.appendChild(addBtn(S.cells.length));
    outline();
    if (S.scrollTo) { var stEl = col.querySelector('[data-cell="' + S.scrollTo + '"]'); S.scrollTo = null; if (stEl) setTimeout(function () { stEl.scrollIntoView({ block: 'center' }); }, 50); }
    var sv = sideId && RDE.getView(sideId);
    if (sv) {
      var side = h('div', { class: 'nb-side' }, [h('div', { class: 'insp-head' }, [h('span', { class: 'muted', text: 'Edit cell' }), h('b', { 'data-vtitle': sv.id, text: sv.title }), h('span', { class: 'sp' }), RDE.iconBtn('close', 'Close', function () { sideId = null; route(true); })])]);
      var sc = h('div', { class: 'insp-scroll' }), fl = h('div', { style: { flex: '0 0 220px', minHeight: 0, borderTop: '2px solid #555' } });
      side.appendChild(sc); side.appendChild(fl); wrap.appendChild(side);
      RDE.buildBuilder(sv, sc, { openGuided: true }); RDE.buildTree(fl);
    }
    return { onSel: function () { } };
  }

  /* ---------- sessions screen ---------- */
  var SESS = [
    { n: '00000000000000000003_2026-08-08_12:58:01', d: '2026-08-08 12:58:01', dur: '1 h 12 min', size: '48 MB', fm: ['.tar.xz', 'contains .zst'], tp: 61, vox: true, st: 'ing' },
    { n: '00000000000000000002_2026-08-08_10:14:37', d: '2026-08-08 10:14:37', dur: '38 min', size: '22 MB', fm: ['.tar.xz'], tp: 61, vox: true, st: 'ing' },
    { n: '00000000000000000001_2026-08-07_16:03:12', d: '2026-08-07 16:03:12', dur: '1 h 41 min', size: '71 MB', fm: ['folder', 'contains .zst'], tp: 61, vox: true, st: 'prog', pr: 42 },
    { n: '00000000000000000000_2026-08-06_09:30:00', d: '2026-08-06 09:30:00', dur: '12 min', size: '6 MB', fm: ['folder'], tp: 58, vox: false, st: 'no' },
    { n: '00000000000000000012_2026-03-28_10:05:30', d: '2026-03-28 10:05:30', dur: '44 min', size: '19 MB', fm: ['.tar.xz'], tp: 47, vox: false, st: 'ing', warn: 'old format: no type names' },
    { n: '00000000000000000011_2026-03-21_15:20:09', d: '2026-03-21 15:20:09', dur: '27 min', size: '12 MB', fm: ['folder'], tp: 47, vox: false, st: 'no', warn: 'last record cut off (crash): 1 incomplete record skipped' },
    { n: '00000000000000000010_2026-03-14_13:44:10', d: '2026-03-14 13:44:10', dur: '55 min', size: '31 MB', fm: ['.tar.xz'], tp: 47, vox: false, st: 'no', warn: 'old format: no type names' },
    { n: '00000000000000000009_2026-03-14_11:02:45', d: '2026-03-14 11:02:45', dur: '28 min', size: '14 MB', fm: ['folder'], tp: 46, vox: false, st: 'no', warn: 'old format: no type names' }
  ];
  var sessTimer = null;
  function buildSessions(app) {
    var hd = h('div', { class: 'app-header' }, [h('span', { class: 'app-name' }, [h('span', { class: 'logo', text: 'RDE' }), 'Rover Data Explorer']), h('span', { class: 'sp' }),
      h('button', { class: 'btn small', html: RDE.ico('help') + ' Help', onclick: function (e) { e.stopPropagation(); RDE.menu(e.currentTarget, [{ label: 'Help panel', fn: openHelp }, { label: 'Start the tour', fn: function () { S.session = 'sample_session'; setHash({ screen: 'workspace', tour: '1' }); } }], { right: true }); } })]);
    app.appendChild(hd);
    var sc = h('div', { class: 'sess' }), inn = h('div', { class: 'sess-in' }); sc.appendChild(inn); app.appendChild(sc);
    inn.appendChild(h('div', { class: 'sess-top' }, [h('b', { style: { fontSize: '16px' }, text: 'Sessions' }), h('span', { class: 'muted', text: 'Data folder' }), h('span', { class: 'path', text: '~/rover_data' }),
      h('button', { class: 'btn small', text: 'Change', onclick: function () { RDE.toast('Mock: a folder chooser would open here'); } }), h('span', { class: 'sp' }),
      h('span', { class: 'sample-link', text: 'Open sample session (tutorial)', onclick: function () { S.session = 'sample_session'; setHash({ screen: 'workspace', tour: '1' }); } })]));
    var q = h('input', { type: 'text', placeholder: 'Search sessions by name or date' });
    inn.appendChild(h('div', { class: 'sess-bar' }, [q, h('span', { class: 'muted', text: SESS.length + ' sessions found. 48 MB ingested cache in ~/.cache/rde.' })]));
    var tbl = h('table', { class: 'stbl' }); inn.appendChild(tbl);
    function draw() {
      var f = q.value.toLowerCase(); tbl.innerHTML = '<thead><tr><th>Session</th><th>Started</th><th>Duration</th><th>Size</th><th>Format</th><th>Topics</th><th>3D voxels</th><th>Cache</th><th>Actions</th></tr></thead>';
      var tb = h('tbody'); tbl.appendChild(tb);
      SESS.forEach(function (s) {
        if (f && (s.n + s.d).toLowerCase().indexOf(f) < 0) return;
        var cache = s.st === 'ing' ? h('span', { class: 'badge b-ok', text: 'Ingested' }) : s.st === 'no' ? h('span', { class: 'badge', text: 'Not ingested' }) : h('span', {}, [h('span', { class: 'prog' }, [h('i', { style: { width: s.pr + '%' } })]), 'Ingesting ' + Math.round(s.pr) + '%']);
        var acts = h('div', { class: 'acts' }, [
          h('button', { class: 'btn small' + (s.st === 'ing' ? ' primary' : ''), text: 'Open', disabled: s.st !== 'ing', title: s.st === 'ing' ? 'Open this session' : 'Ingest it first', onclick: function () { S.session = s.n; setHash({ screen: 'workspace' }); } }),
          s.st === 'no' ? h('button', { class: 'btn small', text: 'Ingest', onclick: function () { s.st = 'prog'; s.pr = 0; draw(); } }) : null,
          s.st === 'ing' ? h('button', { class: 'btn small ghost', text: 'Remove from cache', onclick: function () { s.st = 'no'; draw(); RDE.toast('Removed from cache (the recording stays in the data folder)'); } }) : null]);
        tb.appendChild(h('tr', {}, [
          h('td', {}, [h('span', { class: 'nm', text: s.n }), s.warn ? h('span', { class: 'warn' }, [h('span', { class: 'badge b-warn', text: s.warn })]) : null]),
          h('td', { text: s.d }), h('td', { text: s.dur }), h('td', { text: s.size }),
          h('td', {}, s.fm.map(function (x) { return h('span', { class: 'badge b-fmt', text: x, style: { marginRight: '3px' } }); })),
          h('td', { text: String(s.tp) }), h('td', { text: s.vox ? 'yes' : 'no' }), h('td', {}, [cache]), h('td', {}, [acts])]));
      });
    }
    q.addEventListener('input', draw); draw();
    var dz = h('div', { class: 'dropzone' }, [h('div', { class: 'big', text: 'Drop a session folder or .tar.xz here' }), h('div', { text: 'It is copied into the data folder and ingested. Nothing leaves your computer.' })]);
    dz.addEventListener('dragover', function (e) { e.preventDefault(); dz.classList.add('over'); });
    dz.addEventListener('dragleave', function () { dz.classList.remove('over'); });
    dz.addEventListener('drop', function (e) { e.preventDefault(); dz.classList.remove('over'); var f = e.dataTransfer.files && e.dataTransfer.files[0]; RDE.toast('Mock: would ingest ' + (f ? f.name : 'the dropped session')); });
    inn.appendChild(dz);
    clearInterval(sessTimer);
    sessTimer = setInterval(function () {
      if (S.screen !== 'sessions') { clearInterval(sessTimer); return; }
      var ch = false; SESS.forEach(function (s) { if (s.st === 'prog') { s.pr += 1.5; ch = true; if (s.pr >= 100) { s.st = 'ing'; } } });
      if (ch && document.activeElement !== q) draw();
    }, 500);
  }

  /* ---------- help sheet ---------- */
  function openHelp() {
    document.querySelectorAll('.sheet').forEach(function (e) { e.remove(); });
    var sh = h('div', { class: 'sheet' }), body = h('div', { class: 'sh-body' });
    sh.appendChild(h('div', { class: 'sh-head' }, [h('span', { html: RDE.ico('help') }), 'Help', h('span', { class: 'sp' }), h('button', { class: 'btn small', text: 'Start the tour', onclick: function () { sh.remove(); startTour(); } }), RDE.iconBtn('close', 'Close', function () { sh.remove(); })]));
    var sec = function (t, html) { body.appendChild(h('h3', { text: t })); body.appendChild(h('div', { html: html })); };
    sec('Getting started', '<p>1. Open the Sessions screen and ingest a recording (once). 2. Open it. 3. Pick a template from the Templates menu or press New view and fill the shelves. 4. Use the timeline at the bottom to choose a time window.</p><p>If you only want a quick health check, choose Templates, then Health check.</p>');
    sec('Building a view', '<p>New view creates an empty view with shelves. Drag fields from the data tree onto X, Y, Color, Size, Split by, Filter and Tooltip, remove a field with the small x. The Show me row lights up the chart types that fit your fields. The arrow next to New view also offers a guided setup (wizard) and templates.</p><p>Time is a built-in field at the top of the data tree. It can go on any shelf, for example Time on X of a bar chart or the map path coloured by Time.</p><p>Align on tells RDE how to match values from different topics in time (nearest, previous or linear, with a tolerance in seconds).</p>');
    sec('Time window and playhead', '<p>Drag the orange window in the timeline to move it, drag its edges to resize it, or drag on empty space to draw a new one. Every view shows only the window. The white playhead marks one moment: the robot marker on the maps, the vertical line in charts. Press Space to play.</p>');
    sec('Conditions', '<p>A condition finds the times when something was true, for example <span class="mono">safety_monitor_state.state == STOPPED</span>. Choose Highlight to see those times, Only these times to hide everything else, or Exclude these times to remove them. On the map, drag a rectangle to select the times when the rover was in that area.</p>');
    sec('Exporting', '<p>Export in the header saves the selected view as PNG or SVG, its data as CSV or JSON, or the whole workspace as JSON. In the notebook layout you can export the whole report as HTML or PDF.</p>');
    sec('Keyboard shortcuts', '<table>' + [['Space', 'Play / pause'], ['Left / Right', 'Step the playhead by 10 s'], ['Ctrl+K', 'Search the data tree'], ['N', 'New view'], ['?', 'Open this help'], ['Esc', 'Close dialogs and panels']].map(function (r) { return '<tr><td><span class="kbd">' + r[0] + '</span></td><td>' + r[1] + '</td></tr>'; }).join('') + '</table>');
    sec('About the data', '<ul><li>Timestamps are the time the recorder received a message, with 100 ms resolution.</li><li>Numbers are stored with 6 decimals.</li><li>Old sessions (March 2026) have no type names, so some fields show as unknown types.</li><li>Some topics have a data notes icon with caveats.</li></ul>');
    sh.appendChild(body); document.body.appendChild(sh);
  }
  RDE.openHelp = openHelp;

  /* ---------- tour ---------- */
  var TOUR = [
    ['[data-tour=sessions]', '1 Open a session', 'Start here. The Sessions screen lists every recording in your data folder. Ingest a session once, then open it. We already opened one for you.'],
    ['[data-tour=tree]', '2 Data tree and search', 'Every topic and field of the session. Type in the search box to filter. Drag a field onto a chart or onto a shelf to use it. The i icon shows data notes.'],
    ['[data-tour=newview]', '3 New view', 'New view creates an empty view with shelves: drag fields from the data tree onto X, Y and Color, and the Show me row offers the chart types that fit. The small arrow next to it opens the guided setup (wizard) or a template.'],
    ['[data-tour=timeline]', '4 Time window and playhead', 'Drag the orange window to choose the time range, drag the white playhead to move the robot on the maps. All views follow. Space plays.'],
    ['[data-tour=cond]', '5 Conditions', 'Find the moments you care about, for example when the rover was STOPPED. Highlight them, keep only them or exclude them.'],
    ['[data-tour=export]', '6 Export', 'Save the selected view as PNG or SVG, its data as CSV or JSON, or the whole workspace.'],
    ['[data-tour=templates]', '7 Templates', 'Start from a ready made set of views: Health check, Radio coverage, Drive and power, Autonomy run or 3D map.']
  ];
  var tour = null;
  var tourRaf = 0;
  RDE.onTimelineRender = function () { if (!tour || tourRaf) return; tourRaf = requestAnimationFrame(function () { tourRaf = 0; if (tour) showTour(); }); };
  function stopTour() { if (tour) { tour.els.forEach(function (e) { e.remove(); }); tour = null; } }
  function startTour() {
    stopTour(); document.querySelectorAll('.sheet').forEach(function (e) { e.remove(); });
    tour = { i: Math.max(0, Math.min(TOUR.length - 1, (+parseHash().step || 1) - 1)), els: [] }; showTour();
    window.addEventListener('resize', showTour);
  }
  function showTour() {
    if (!tour) { window.removeEventListener('resize', showTour); return; }
    tour.els.forEach(function (e) { e.remove(); }); tour.els = [];
    var st = TOUR[tour.i], el = document.querySelector(st[0]), r = el ? el.getBoundingClientRect() : null;
    var block = h('div', { class: 'tour-block', style: { top: topH() + 'px' } }); tour.els.push(block); document.body.appendChild(block);
    var spot = h('div', { class: 'tour-spot' });
    if (r && r.width > 0) { spot.style.left = (r.left - 5) + 'px'; spot.style.top = (r.top - 5) + 'px'; spot.style.width = (r.width + 10) + 'px'; spot.style.height = (r.height + 10) + 'px'; }
    else { spot.style.left = '50%'; spot.style.top = '40%'; spot.style.width = '0'; spot.style.height = '0'; }
    tour.els.push(spot); document.body.appendChild(spot);
    var last = tour.i === TOUR.length - 1;
    var call = h('div', { class: 'tour-call' }, [h('h4', { text: st[1] }), h('p', { text: st[2] }), h('div', { class: 'tc-foot' }, [h('span', { class: 'cnt', text: 'Step ' + (tour.i + 1) + ' of ' + TOUR.length }),
      h('button', { class: 'btn', text: 'Skip', onclick: endTour }), tour.i ? h('button', { class: 'btn', text: 'Back', onclick: function () { tour.i--; showTour(); } }) : null,
      h('button', { class: 'btn primary', text: last ? 'Done' : 'Next', onclick: function () { if (last) endTour(); else { tour.i++; showTour(); } } })])]);
    tour.els.push(call); document.body.appendChild(call);
    var cw = 340, ch = call.offsetHeight, x, y;
    if (r && r.width > 0) {
      x = RDE.clamp(r.left, 12, window.innerWidth - cw - 12);
      y = r.bottom + 16; if (y + ch > window.innerHeight - 10) y = Math.max(10, r.top - ch - 16);
      if (r.height > window.innerHeight * 0.5) { x = Math.min(window.innerWidth - cw - 12, r.right + 16); y = 120; }
    } else { x = (window.innerWidth - cw) / 2; y = window.innerHeight * 0.3; }
    call.style.left = x + 'px'; call.style.top = y + 'px';
  }
  function endTour() { stopTour(); window.removeEventListener('resize', showTour); if (S.screen === 'help') openHelp(); }

  /* ---------- keyboard ---------- */
  document.addEventListener('keydown', function (e) {
    var t = e.target, typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (e.key === 'Escape') { closeAll(); return; }
    if (e.ctrlKey && (e.key === 'k' || e.key === 'K')) { e.preventDefault(); var d = document.querySelector('.drawer-left'); if (d) d.classList.add('open'); var i = document.querySelector('.tree-head input'); if (i) i.focus(); return; }
    if (typing || S.screen === 'sessions') return;
    if (e.key === ' ') { e.preventDefault(); RDE.togglePlay(); }
    else if (e.key === 'ArrowLeft') RDE.setPlay(S.play - 10);
    else if (e.key === 'ArrowRight') RDE.setPlay(S.play + 10);
    else if (e.key === 'n' || e.key === 'N') RDE.newViewFlow();
    else if (e.key === '?') openHelp();
  });

  function fakeDrop(el, fid) {
    var dt = new DataTransfer(); dt.setData('text/rde-field', fid);
    el.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }
  /* ---------- demo states for screenshots (#...&demo=name) ---------- */
  function demo(name) {
    if (!name) return;
    (function () {
      try {
        var v = S.views[0];
        if (name === 'wizard') RDE.openWizard(function () { });
        else if (name === 'wizard2') RDE.openWizard(function () { }, 'position');
        else if (name === 'wizard3') { var w = RDE.openWizard(function () { }, 'position'); w.foot.querySelector('.btn.primary').click(); }
        else if (name === 'gear') openSettings(S.views[2]);
        else if (name === 'cond') RDE.openCondForm(document.querySelector('.condbar .btn'));
        else if (name === 'raw') { var tr = document.querySelector('table.dt tbody tr'); if (tr) tr.click(); }
        else if (name === 'sheet') openHelp();
        else if (name === 'edit') openSide(S.views[2].id);
        else if (name === 'empty') { RDE.newViewFlow(); }
        else if (name === 'zoom') { RDE.setWindow(700, 1100); RDE.setPlay(900); }
        else if (name === 'tab2') { var g = document.querySelectorAll('.tab')[1]; if (g) g.click(); }
        else if (name === 'tip') { RDE.refreshDirty(); var ov = document.querySelector('.chartwrap rect[style*=crosshair]'); if (ov) { var r = ov.getBoundingClientRect(); ov.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.4, bubbles: true })); } }
        else if (name === 'drop') { var dz = document.querySelectorAll('.dock-right .drop'); fakeDrop(dz[1], 'ping_5_ghz.data'); fakeDrop(document.querySelectorAll('.dock-right .drop')[1], 'vesc3_temperature.data'); }
        else if (name === 'drop2') {
          RDE.newViewFlow();
          var nv = S.views[S.views.length - 1], at = function (i, f) { fakeDrop(document.querySelectorAll('.dock-right .drop')[i], f); };
          at(0, 'robot_pose.pose.position.x'); at(1, 'robot_pose.pose.position.y'); at(2, 'routerboard_base_link_5ghz.signal_dbm');
        }
        else if (name === 'smoke') {
          var res = [];
          RDE.GOALS_DEF.forEach(function (g) {
            try {
              var sv = RDE.makeView('ts'); RDE.applyGoal(sv, g[0], RDE.defaultCfg(g[0]));
              var dv = h('div', { style: { position: 'fixed', left: '0', top: '0', width: '520px', height: '360px', display: 'flex', flexDirection: 'column', zIndex: -1 } });
              document.body.appendChild(dv); RDE.renderView(sv, dv); res.push(g[0] + ':' + (dv.innerHTML.length > 80 ? 'ok' : 'EMPTY')); dv.remove();
            } catch (e) { res.push(g[0] + ':ERR ' + e.message); }
          });
          ['Health check', 'Radio coverage', 'Drive and power', 'Autonomy run', '3D map'].forEach(function (t) { try { templateViews(t).forEach(function (tv) { var dv = h('div', { style: { position: 'fixed', left: '0', top: '0', width: '520px', height: '360px', display: 'flex', flexDirection: 'column', zIndex: -1 } }); document.body.appendChild(dv); RDE.renderView(tv, dv); if (dv.innerHTML.length < 80) res.push(t + '/' + tv.type + ':EMPTY'); dv.remove(); }); res.push(t + ':ok'); } catch (e) { res.push(t + ':ERR ' + e.message); } });
          document.body.appendChild(h('pre', { style: { position: 'fixed', left: '10px', top: '60px', zIndex: 9000, background: '#003', color: '#fff', padding: '8px', fontSize: '12px' }, text: 'SMOKE ' + res.join('\n') }));
        }
        else if (name === 'create') { var cw = RDE.openWizard(function (nv2) { RDE.addView(nv2); }, 'position'); cw.foot.querySelector('.btn.primary').click(); cw.foot.querySelector('.btn.primary').click(); }
        else if (name === 'tpl') applyTemplate('Radio coverage');
        else if (name === 'timebar' || name === 'timescatter') {
          RDE.newViewFlow();
          var at2 = function (i, f) { fakeDrop(document.querySelectorAll('.dock-right .drop')[i], f); };
          at2(0, '@time'); at2(1, 'vesc1_current.data');
          var want = name === 'timebar' ? 'Bar' : 'Scatter';
          Array.prototype.forEach.call(document.querySelectorAll('.showme button'), function (b) { if (b.textContent.indexOf(want) >= 0) b.click(); });
          var tv = S.views[S.views.length - 1]; tv.time.bin = '60'; RDE.refreshDirty(); RDE.refreshView(tv);
        }
        else if (name === 'newmenu') { var cb = document.querySelector('.split-btn .caret'); if (cb) cb.click(); }
        else if (name === 'timechip') { var tc = document.querySelector('.dock-right .fchip .x[title^="Time options"]'); if (tc) tc.click(); }
        else if (name === 'timecolor') { var mv = S.views.filter(function (x) { return x.type === 'map'; })[0]; mv.shelves.color = ['@time']; S.sel = mv.id; route(true); }
        else if (name === 'questions') openQuestions();
        else if (name === 'menu') { var b = document.querySelector('[data-tour=templates]'); if (b) b.click(); }
      } catch (e) { RDE.showErr(e); }
    })();
  }

  window.addEventListener('error', function (e) { if (/ResizeObserver/.test(e.message || '')) return; RDE.showErr(e.error || e.message); });
  buildBar();
  initWorkspace();
  route(true);
})();
