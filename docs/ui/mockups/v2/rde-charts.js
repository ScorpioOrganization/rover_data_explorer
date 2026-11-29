/* RDE mock: DOM helpers and SVG view renderers (time series, map, 3D, table, histogram, scatter, events). */
(function () {
  'use strict';
  var RDE = window.RDE;
  var S = RDE.S;

  /* ---------- helpers ---------- */
  function h(tag, attrs, kids) {
    var e = document.createElement(tag), k;
    if (attrs) for (k in attrs) {
      var v = attrs[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'html') e.innerHTML = v;
      else if (k === 'text') e.textContent = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
      else if (v === true) e.setAttribute(k, '');
      else e.setAttribute(k, v);
    }
    (kids || []).forEach(function (c) { if (c == null || c === false) return; e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  RDE.h = h;
  var ICONS = {
    grid: '<rect x="2" y="2" width="5" height="5"/><rect x="9" y="2" width="5" height="5"/><rect x="2" y="9" width="5" height="5"/><rect x="9" y="9" width="5" height="5"/>',
    help: '<circle cx="8" cy="8" r="6.2"/><path d="M6 6.3c0-1.2 1-2 2.1-2s2 .7 2 1.8c0 1.5-2 1.4-2 3M8 11.6v.4"/>',
    menu: '<circle cx="3.5" cy="8" r="1.1" fill="currentColor"/><circle cx="8" cy="8" r="1.1" fill="currentColor"/><circle cx="12.5" cy="8" r="1.1" fill="currentColor"/>',
    gear: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    play: '<path d="M4.5 3l8 5-8 5z" fill="currentColor"/>',
    pause: '<path d="M4.5 3v10M11.5 3v10" stroke-width="2.4"/>',
    info: '<circle cx="8" cy="8" r="6.2"/><path d="M8 7v4.5M8 4.6v.3"/>',
    down: '<path d="M4 6l4 4 4-4"/>',
    close: '<path d="M4 4l8 8M12 4l-8 8"/>',
    export: '<path d="M8 2v8M5 5l3-3 3 3M3 10v3h10v-3"/>',
    folder: '<path d="M2 4h4l1.5 1.5H14v7H2z"/>',
    book: '<path d="M3 3h4.5a1.5 1.5 0 011.5 1.5V13a1.2 1.2 0 00-1.2-1.2H3zM13 3H8.5M13 3v8.8H9"/>',
    line: '<path d="M2 12l3-5 3 3 3-6 3 4"/>',
    scatter: '<circle cx="4" cy="11" r="1.2"/><circle cx="7" cy="7" r="1.2"/><circle cx="10" cy="9" r="1.2"/><circle cx="12" cy="4" r="1.2"/>',
    heat: '<rect x="2" y="2" width="4" height="4"/><rect x="6" y="2" width="4" height="4" fill="currentColor" opacity=".5"/><rect x="10" y="6" width="4" height="4" fill="currentColor"/><rect x="2" y="10" width="4" height="4" fill="currentColor" opacity=".3"/><rect x="6" y="6" width="4" height="4" fill="currentColor" opacity=".8"/>',
    path: '<path d="M2 13c3-1 2-5 5-5s2-4 7-5"/>',
    bar: '<rect x="2" y="8" width="3" height="6"/><rect x="6.5" y="3" width="3" height="11"/><rect x="11" y="6" width="3" height="8"/>',
    hist: '<rect x="2" y="9" width="2.4" height="5"/><rect x="4.4" y="5" width="2.4" height="9"/><rect x="6.8" y="2.5" width="2.4" height="11.5"/><rect x="9.2" y="6" width="2.4" height="8"/><rect x="11.6" y="10" width="2.4" height="4"/>',
    cube: '<path d="M8 2l5.5 3v6L8 14l-5.5-3V5zM8 8l5.5-3M8 8L2.5 5M8 8v6"/>',
    table: '<rect x="2" y="3" width="12" height="10"/><path d="M2 6.5h12M6 3v10"/>',
    events: '<path d="M2 4h5M9 4h5M2 8h8M12 8h2M2 12h3M7 12h7" stroke-width="2.6"/>',
    trash: '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
    copy: '<rect x="5" y="5" width="8" height="8"/><path d="M3 10.5V3h7.5"/>',
    up: '<path d="M4 10l4-4 4 4"/>',
    clock: '<circle cx="8" cy="8" r="6.2"/><path d="M8 4.5V8l2.5 1.6"/>',
    note: '<path d="M3 2.5h10v9H8l-3 2.5v-2.5H3z"/>'
  };
  RDE.ico = function (n, cls) { return '<svg class="ico ' + (cls || '') + '" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[n] || '') + '</svg>'; };
  RDE.iconBtn = function (n, title, fn, cls) { var b = h('button', { class: 'btn ghost icon ' + (cls || ''), title: title, html: RDE.ico(n) }); if (fn) b.addEventListener('click', function (e) { e.stopPropagation(); fn(e, b); }); return b; };

  function nice(lo, hi, n) {
    var span = (hi - lo) || 1, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    var step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * mag, out = [];
    for (var v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }
  RDE.niceTicks = nice;
  function tticks(t0, t1, maxN) {
    var steps = [10, 30, 60, 120, 300, 600, 900, 1800, 3600], st = steps[steps.length - 1];
    for (var i = 0; i < steps.length; i++) if ((t1 - t0) / steps[i] <= maxN) { st = steps[i]; break; }
    var out = [], first = Math.ceil(t0 / st) * st;
    for (var t = first; t <= t1; t += st) out.push(t);
    return out;
  }
  RDE.timeTicks = tticks;
  RDE.tfmt = function (view, t, short) {
    var f = view && view.time && view.time.fmt;
    if (f === 'sec') return Math.round(t) + (short ? '' : ' s');
    var old = S.timeMode; if (f) S.timeMode = f === 'rel' ? 'rel' : 'clock';
    var r = short ? RDE.fmtShort(t) : RDE.fmt(t); S.timeMode = old; return r;
  };
  function fnum(v, d) { if (!isFinite(v)) return '-'; var a = Math.abs(v); if (d == null) d = a >= 100 ? 0 : a >= 10 ? 1 : 2; return v.toFixed(d); }
  RDE.fnum = fnum;
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
  RDE.esc = esc;
  function svgOpen(W, H) { return '<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">'; }

  var tipEl = null;
  RDE.showTip = function (html, ev) {
    if (!tipEl) { tipEl = h('div', { class: 'tip' }); document.body.appendChild(tipEl); }
    tipEl.innerHTML = html; tipEl.style.display = 'block';
    var w = tipEl.offsetWidth, hh = tipEl.offsetHeight, x = ev.clientX + 14, y = ev.clientY + 14;
    if (x + w > window.innerWidth - 4) x = ev.clientX - w - 14;
    if (y + hh > window.innerHeight - 4) y = ev.clientY - hh - 14;
    tipEl.style.left = x + 'px'; tipEl.style.top = y + 'px';
  };
  RDE.hideTip = function () { if (tipEl) tipEl.style.display = 'none'; };

  /* conditions as filters */
  RDE.passes = function (t) {
    for (var i = 0; i < S.conds.length; i++) {
      var c = S.conds[i];
      if (c.mode === 'only' && !RDE.inIv(c.iv, t)) return false;
      if (c.mode === 'exclude' && RDE.inIv(c.iv, t)) return false;
    }
    return true;
  };
  RDE.bandCols = ['229,72,77', '242,169,59', '169,139,242', '79,209,197'];

  function localX(ev, el) { var r = el.getBoundingClientRect(); return ev.clientX - r.left; }
  function localY(ev, el) { var r = el.getBoundingClientRect(); return ev.clientY - r.top; }

  /* ---------- time series ---------- */
  function decimate(s, t0, t1, maxPts) {
    var n = s.t.length, i0 = Math.max(0, RDE.bsearch(s.t, t0) - 1), i1 = Math.min(n - 1, RDE.bsearch(s.t, t1) + 1), pts = [], i;
    var cnt = i1 - i0 + 1;
    if (cnt <= maxPts) { for (i = i0; i <= i1; i++) pts.push([s.t[i], s.v[i]]); return pts; }
    var bk = Math.ceil(cnt / (maxPts / 2));
    for (i = i0; i <= i1; i += bk) {
      var mn = Infinity, mx = -Infinity, imn = i, imx = i;
      for (var j = i; j < Math.min(i + bk, i1 + 1); j++) { if (s.v[j] < mn) { mn = s.v[j]; imn = j; } if (s.v[j] > mx) { mx = s.v[j]; imx = j; } }
      if (imn < imx) { pts.push([s.t[imn], mn]); pts.push([s.t[imx], mx]); } else { pts.push([s.t[imx], mx]); if (imn !== imx) pts.push([s.t[imn], mn]); }
    }
    return pts;
  }
  function bandsSvg(X, y0, y1, id, t0, t1) {
    var out = '', defs = '<defs><pattern id="hatch' + id + '" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="rgba(0,0,0,.35)"/><line x1="0" y1="0" x2="0" y2="6" stroke="#999" stroke-width="2"/></pattern></defs>';
    S.conds.forEach(function (c, ci) {
      var col = RDE.bandCols[ci % RDE.bandCols.length];
      if (c.mode === 'only') {
        RDE.invert(c.iv, t0, t1).forEach(function (r) { out += '<rect x="' + X(Math.max(r[0], t0)) + '" y="' + y0 + '" width="' + Math.max(0, X(Math.min(r[1], t1)) - X(Math.max(r[0], t0))) + '" height="' + (y1 - y0) + '" fill="rgba(0,0,0,.55)"/>'; });
      } else {
        c.iv.forEach(function (r) {
          if (r[1] < t0 || r[0] > t1) return;
          var xa = X(Math.max(r[0], t0)), xb = X(Math.min(r[1], t1));
          out += '<rect x="' + xa + '" y="' + y0 + '" width="' + Math.max(1.5, xb - xa) + '" height="' + (y1 - y0) + '" fill="' + (c.mode === 'exclude' ? 'url(#hatch' + id + ')' : 'rgba(' + col + ',.22)') + '"/>';
        });
      }
    });
    return defs + out;
  }

  function renderTS(view, body) {
    body.innerHTML = '';
    var fids = (view.shelves.y || []).filter(function (f) { return RDE.series(f); });
    view.hidden = view.hidden || {};
    var legend = h('div', { class: 'legend' }), wrap = h('div', { class: 'chartwrap' });
    body.appendChild(legend); body.appendChild(wrap);
    if (!fids.length) { wrap.appendChild(h('div', { class: 'empty-hint', html: '<div class="big">No fields on the Y shelf yet</div>Drag fields from the data tree onto the Y shelf of this view.' })); return; }
    var units = [];
    fids.forEach(function (f) { var u = RDE.series(f).unit; if (units.indexOf(u) < 0) units.push(u); });
    var axOf = function (f) { return units.indexOf(RDE.series(f).unit) === 0 ? 0 : 1; };
    fids.forEach(function (f, i) {
      var s = RDE.series(f), col = RDE.COLORS[i % RDE.COLORS.length];
      var it = h('span', { class: 'lg-item' + (view.hidden[f] ? ' off' : ''), onclick: function () { view.hidden[f] = !view.hidden[f]; renderTS(view, body); } },
        [h('span', { class: 'sw', style: { background: col } }), RDE.shortLabel(f), h('span', { class: 'ax', text: s.unit ? '(' + s.unit + (axOf(f) ? ', right' : '') + ')' : '' })]);
      legend.appendChild(it);
    });
    var W = wrap.clientWidth, H = wrap.clientHeight;
    if (W < 60 || H < 50) return;
    var ml = 48, mr = units.length > 1 ? 52 : 14, mt = 8, mb = 22, pw = W - ml - mr, ph = H - mt - mb;
    var t0 = S.w0, t1 = S.w1;
    var X = function (t) { return ml + (t - t0) / (t1 - t0) * pw; };
    var rng = [[Infinity, -Infinity], [Infinity, -Infinity]], data = [];
    fids.forEach(function (f, i) {
      if (view.hidden[f]) { data.push(null); return; }
      var s = RDE.series(f), pts = decimate(s, t0, t1, Math.max(60, pw * 1.4)), a = axOf(f);
      pts.forEach(function (p) { if (p[1] < rng[a][0]) rng[a][0] = p[1]; if (p[1] > rng[a][1]) rng[a][1] = p[1]; });
      data.push(pts);
    });
    var Y = [null, null], tk = [[], []];
    [0, 1].forEach(function (a) {
      var lo = rng[a][0], hi = rng[a][1];
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
      var pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
      Y[a] = function (v) { return mt + ph - (v - lo) / (hi - lo) * ph; };
      tk[a] = nice(lo, hi, Math.max(3, Math.round(ph / 42)));
    });
    var id = 'ts' + (view.id || 'x'), svg = svgOpen(W, H);
    svg += bandsSvg(X, mt, mt + ph, id, t0, t1);
    tk[0].forEach(function (v) { svg += '<line class="gridl" x1="' + ml + '" x2="' + (ml + pw) + '" y1="' + Y[0](v) + '" y2="' + Y[0](v) + '"/><text class="axis" fill="#bbb" font-size="10.5" x="' + (ml - 5) + '" y="' + (Y[0](v) + 3.5) + '" text-anchor="end">' + fnum(v) + '</text>'; });
    if (units.length > 1) tk[1].forEach(function (v) { svg += '<text fill="#bbb" font-size="10.5" x="' + (ml + pw + 5) + '" y="' + (Y[1](v) + 3.5) + '">' + fnum(v) + '</text>'; });
    var tt = tticks(t0, t1, Math.max(3, Math.floor(pw / 80)));
    tt.forEach(function (t) { svg += '<line class="gridl" x1="' + X(t) + '" x2="' + X(t) + '" y1="' + mt + '" y2="' + (mt + ph) + '"/><text fill="#bbb" font-size="10.5" x="' + X(t) + '" y="' + (H - 6) + '" text-anchor="middle">' + RDE.tfmt(view, t, true) + '</text>'; });
    svg += '<text class="ax-title" x="12" y="' + (mt + ph / 2) + '" transform="rotate(-90 12 ' + (mt + ph / 2) + ')" text-anchor="middle" fill="#aaa" font-size="11">' + esc(view.style && view.style.ylabel ? view.style.ylabel : units[0] || '') + '</text>';
    if (units.length > 1) svg += '<text x="' + (W - 10) + '" y="' + (mt + ph / 2) + '" transform="rotate(90 ' + (W - 10) + ' ' + (mt + ph / 2) + ')" text-anchor="middle" fill="#aaa" font-size="11">' + esc(units.slice(1).join(' / ')) + '</text>';
    svg += '<rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '" fill="none" stroke="#666"/>';
    svg += '<clipPath id="clip' + id + '"><rect x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '"/></clipPath><g clip-path="url(#clip' + id + ')">';
    fids.forEach(function (f, i) {
      if (!data[i]) return;
      var d = '', a = axOf(f), pts = data[i];
      for (var k = 0; k < pts.length; k++) d += (k ? 'L' : 'M') + X(pts[k][0]).toFixed(1) + ' ' + Y[a](pts[k][1]).toFixed(1);
      svg += '<path d="' + d + '" fill="none" stroke="' + RDE.COLORS[i % RDE.COLORS.length] + '" stroke-width="1.4" stroke-linejoin="round"/>';
    });
    RDE.ERRORS.forEach(function (e) { if (e >= t0 && e <= t1) svg += '<path d="M' + X(e) + ' ' + mt + 'V' + (mt + 12) + '" stroke="#e5484d" stroke-width="2"/><path d="M' + (X(e) - 4) + ' ' + mt + 'h8l-4 7z" fill="#e5484d"/>'; });
    svg += '</g><line class="playline" id="pl' + id + '" x1="0" x2="0" y1="' + mt + '" y2="' + (mt + ph) + '"/>';
    svg += '<line id="cx' + id + '" y1="' + mt + '" y2="' + (mt + ph) + '" stroke="#fff" stroke-opacity=".6" display="none"/><rect id="zr' + id + '" y="' + mt + '" height="' + ph + '" fill="rgba(204,96,24,.25)" stroke="#e8863a" display="none"/>';
    svg += '<rect id="ov' + id + '" x="' + ml + '" y="' + mt + '" width="' + pw + '" height="' + ph + '" fill="transparent" style="cursor:crosshair"/></svg>';
    wrap.innerHTML = svg;
    var q = function (p) { return wrap.querySelector('#' + p + id); };
    var ov = q('ov'), cx = q('cx'), zr = q('zr'), pl = q('pl'), drag = null;
    body._upd = function () {
      var x = X(S.play);
      if (S.play >= t0 && S.play <= t1) { pl.setAttribute('x1', x); pl.setAttribute('x2', x); pl.style.display = ''; } else pl.style.display = 'none';
    };
    body._upd();
    function tAt(ev) { return t0 + RDE.clamp((localX(ev, wrap) - ml) / pw, 0, 1) * (t1 - t0); }
    ov.addEventListener('mousemove', function (ev) {
      if (drag) return;
      var t = tAt(ev), x = X(t); cx.setAttribute('x1', x); cx.setAttribute('x2', x); cx.setAttribute('display', 'inline');
      var rows = '';
      fids.forEach(function (f, i) {
        if (view.hidden[f]) return;
        var s = RDE.series(f), k = RDE.bsearch(s.t, t), v = s.v[k];
        rows += '<div class="tr"><span><span class="sw" style="background:' + RDE.COLORS[i % RDE.COLORS.length] + '"></span>' + esc(RDE.shortLabel(f)) + '</span><b>' + fnum(v) + ' ' + esc(s.unit) + '</b></div>';
      });
      var extra = '';
      S.conds.forEach(function (c) { if (RDE.inIv(c.iv, t)) extra += '<div style="color:#ff9a9d">' + esc(c.field.split('.').pop()) + ' ' + c.op + ' ' + esc(c.value) + '</div>'; });
      RDE.ERRORS.forEach(function (e) { if (Math.abs(e - t) < (t1 - t0) / 120) extra += '<div style="color:#ff6a6e">Error recorded</div>'; });
      RDE.showTip('<div class="tt">' + RDE.tfmt(view, t) + '</div>' + rows + extra, ev);
    });
    ov.addEventListener('mouseleave', function () { cx.setAttribute('display', 'none'); RDE.hideTip(); });
    ov.addEventListener('dblclick', function () { RDE.setWindow(0, RDE.DUR); });
    ov.addEventListener('mousedown', function (ev) {
      ev.preventDefault(); drag = { x0: localX(ev, wrap) }; RDE.hideTip(); cx.setAttribute('display', 'none');
      function mv(e2) { var x = RDE.clamp(localX(e2, wrap), ml, ml + pw), a = Math.min(drag.x0, x), b = Math.max(drag.x0, x); zr.setAttribute('x', a); zr.setAttribute('width', b - a); zr.setAttribute('display', 'inline'); drag.x1 = x; }
      function up() {
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
        var d = drag; drag = null; zr.setAttribute('display', 'none');
        if (d && d.x1 != null && Math.abs(d.x1 - d.x0) > 6) { var a = t0 + (Math.min(d.x0, d.x1) - ml) / pw * (t1 - t0), b = t0 + (Math.max(d.x0, d.x1) - ml) / pw * (t1 - t0); RDE.setWindow(a, b); }
      }
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
  }

  /* ---------- map 2D ---------- */
  var AGGS = { avg: 'average', min: 'minimum', max: 'maximum', median: 'median', count: 'count' };
  RDE.AGGS = AGGS;
  function colorRange(fid, vals) {
    var s = RDE.series(fid);
    if (s && s.unit === 'dBm') return [-95, -45];
    if (fid === '@time') return [0, RDE.DUR];
    var lo = Infinity, hi = -Infinity;
    for (var i = 0; i < vals.length; i += 3) { var v = vals[i]; if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } }
    return isFinite(lo) ? [lo, hi] : [0, 1];
  }
  RDE.setArea = function (r) {
    if (!r) { S.area = null; S.areaIv = []; S.areaInfo = null; RDE.emit('area'); return; }
    var x0 = Math.min(r.x0, r.x1), x1 = Math.max(r.x0, r.x1), y0 = Math.min(r.y0, r.y1), y1 = Math.max(r.y0, r.y1);
    var runs = [], st = -1, prev = -9;
    for (var i = 0; i <= RDE.DUR; i++) {
      var inside = RDE.px[i] >= x0 && RDE.px[i] <= x1 && RDE.py[i] >= y0 && RDE.py[i] <= y1;
      if (inside) { if (st < 0) st = i; prev = i; }
      else if (st >= 0 && i - prev > 2) { runs.push([st, prev + 1]); st = -1; }
    }
    if (st >= 0) runs.push([st, prev + 1]);
    S.area = { x0: x0, y0: y0, x1: x1, y1: y1 }; S.areaIv = runs;
    S.areaInfo = { visits: runs.length, secs: RDE.ivTotal(runs) };
    RDE.emit('area');
  };

  function renderMap(view, body) {
    body.innerHTML = '';
    view.map = view.map || { mode: 'path', bin: 2 };
    var st = view.style = view.style || {};
    var bin = +st.bin || view.map.bin || 2;
    var fid = (view.shelves.color && view.shelves.color[0]) || 'routerboard_base_link_5ghz.signal_dbm';
    var agg = view.colorAgg || 'avg';
    var tol = view.align && view.align.tol != null ? +view.align.tol : 4.5;
    var tool = h('div', { class: 'vtool' });
    var seg = h('div', { class: 'seg small' });
    [['path', 'Path'], ['heat', 'Heatmap bins ' + bin + ' m']].forEach(function (m) {
      seg.appendChild(h('button', { class: view.map.mode === m[0] ? 'on' : '', text: m[1], onclick: function () { view.map.mode = m[0]; view.mark = m[0] === 'heat' ? 'heatmap' : 'path'; RDE.viewChanged(view, true); } }));
    });
    tool.appendChild(seg);
    if (body.clientWidth > 560) tool.appendChild(h('span', { class: 'muted', text: 'Colour: ' + RDE.shortLabel(fid) + (view.map.mode === 'heat' ? ' (' + AGGS[agg] + ')' : '') }));
    tool.appendChild(h('span', { class: 'sp' }));
    if (S.areaInfo) {
      tool.appendChild(h('span', { class: 'area-chip' }, ['Area selected: ' + S.areaInfo.visits + ' visits, ' + RDE.fmtDur(S.areaInfo.secs),
        h('button', { class: 'btn small', text: 'Add as condition', onclick: function () { RDE.addAreaCondition(); } }),
        h('span', { class: 'x chip', style: { cursor: 'pointer', padding: '0 5px', border: 0 }, text: 'x', title: 'Clear area', onclick: function () { RDE.setArea(null); } })]));
    } else tool.appendChild(h('span', { class: 'muted', text: 'Drag on the map to select an area' }));
    body.appendChild(tool);
    var wrap = h('div', { class: 'chartwrap' }); body.appendChild(wrap);
    var W = wrap.clientWidth, H = wrap.clientHeight;
    if (W < 80 || H < 80) return;
    var ml = 44, mr = 76, mt = 8, mb = 32, pw = W - ml - mr, ph = H - mt - mb;
    var X0 = -25, X1 = 85, Y0 = -45, Y1 = 36;
    var sc = Math.min(pw / (X1 - X0), ph / (Y1 - Y0)), ox = ml + (pw - sc * (X1 - X0)) / 2, oy = mt + (ph - sc * (Y1 - Y0)) / 2;
    var sx = function (x) { return ox + (x - X0) * sc; }, sy = function (y) { return oy + (Y1 - y) * sc; };
    var vals = RDE.valAtPoses(fid, tol), rg = colorRange(fid, vals), ramp = st.scale || 'viridis';
    var isDbm = RDE.series(fid) && RDE.series(fid).unit === 'dBm', isTime = fid === '@time';
    var u = function (v) { return (v - rg[0]) / ((rg[1] - rg[0]) || 1); };
    var i0 = Math.max(0, Math.floor(S.w0)), i1 = Math.min(RDE.DUR, Math.ceil(S.w1));
    var svg = svgOpen(W, H);
    // grid + axes
    nice(X0, X1, 10).forEach(function (x) { svg += '<line class="gridl" x1="' + sx(x) + '" x2="' + sx(x) + '" y1="' + sy(Y1) + '" y2="' + sy(Y0) + '"/><text fill="#bbb" font-size="10" x="' + sx(x) + '" y="' + (sy(Y0) + 12) + '" text-anchor="middle">' + x + '</text>'; });
    nice(Y0, Y1, 8).forEach(function (y) { svg += '<line class="gridl" x1="' + sx(X0) + '" x2="' + sx(X1) + '" y1="' + sy(y) + '" y2="' + sy(y) + '"/><text fill="#bbb" font-size="10" x="' + (sx(X0) - 4) + '" y="' + (sy(y) + 3.5) + '" text-anchor="end">' + y + '</text>'; });
    svg += '<rect x="' + sx(X0) + '" y="' + sy(Y1) + '" width="' + (sx(X1) - sx(X0)) + '" height="' + (sy(Y0) - sy(Y1)) + '" fill="none" stroke="#666"/>';
    svg += '<text fill="#aaa" font-size="11" x="' + (sx((X0 + X1) / 2)) + '" y="' + (H - 4) + '" text-anchor="middle">' + esc(st.xlabel || 'x (m)') + '</text>';
    svg += '<text fill="#aaa" font-size="11" x="11" y="' + (sy((Y0 + Y1) / 2)) + '" transform="rotate(-90 11 ' + sy((Y0 + Y1) / 2) + ')" text-anchor="middle">' + esc(st.ylabel || 'y (m)') + '</text>';
    // faint full path as context
    var d = '';
    for (var i = 0; i <= RDE.DUR; i += 2) d += (i ? 'L' : 'M') + sx(RDE.px[i]).toFixed(1) + ' ' + sy(RDE.py[i]).toFixed(1);
    svg += '<path d="' + d + '" fill="none" stroke="#777" stroke-opacity=".45" stroke-width="1"/>';
    if (isDbm) svg += '<circle cx="' + sx(RDE.DEAD.x) + '" cy="' + sy(RDE.DEAD.y) + '" r="' + (RDE.DEAD.r * sc) + '" fill="rgba(229,72,77,.08)" stroke="#e5484d" stroke-dasharray="4 3"/><text x="' + sx(RDE.DEAD.x) + '" y="' + (sy(RDE.DEAD.y) + RDE.DEAD.r * sc + 13) + '" fill="#ff8a8e" stroke="#1f1f1f" stroke-width="3" paint-order="stroke" font-size="10.5" text-anchor="middle">dead zone (behind the hill)</text>';
    var info = '';
    if (view.map.mode === 'heat') {
      var cells = {}, i, k;
      for (i = i0; i <= i1; i++) {
        if (!RDE.passes(i) || !isFinite(vals[i])) continue;
        var cx0 = Math.floor(RDE.px[i] / bin), cy0 = Math.floor(RDE.py[i] / bin), key = cx0 + ',' + cy0;
        var c = cells[key] || (cells[key] = { x: cx0, y: cy0, n: 0, s: 0, mn: Infinity, mx: -Infinity, a: [] });
        c.n++; c.s += vals[i]; if (vals[i] < c.mn) c.mn = vals[i]; if (vals[i] > c.mx) c.mx = vals[i]; if (agg === 'median') c.a.push(vals[i]);
      }
      var cnt = 0, maxN = 1;
      for (k in cells) maxN = Math.max(maxN, cells[k].n);
      for (k in cells) {
        var c2 = cells[k], v;
        v = agg === 'min' ? c2.mn : agg === 'max' ? c2.mx : agg === 'count' ? c2.n : agg === 'median' ? (c2.a.sort(function (a, b) { return a - b; })[c2.a.length >> 1]) : c2.s / c2.n;
        var uu = agg === 'count' ? c2.n / maxN : u(v);
        svg += '<rect x="' + sx(c2.x * bin).toFixed(1) + '" y="' + (sy((c2.y + 1) * bin)).toFixed(1) + '" width="' + (bin * sc + 0.4).toFixed(1) + '" height="' + (bin * sc + 0.4).toFixed(1) + '" fill="' + RDE.rampColor(ramp, uu) + '" data-v="' + fnum(v) + '"/>';
        cnt++;
      }
    } else {
      var runs = [], cur = null, lastB = -2;
      for (i = i0; i <= i1; i++) {
        if (!RDE.passes(i)) { cur = null; continue; }
        var b = isFinite(vals[i]) ? Math.round(RDE.clamp(u(vals[i]), 0, 1) * 31) : -1;
        if (cur && cur.b === b) cur.pts.push(i);
        else { cur = { b: b, pts: cur ? [cur.pts[cur.pts.length - 1], i] : [i] }; runs.push(cur); }
      }
      runs.forEach(function (r) {
        var dd = '';
        r.pts.forEach(function (p, j) { dd += (j ? 'L' : 'M') + sx(RDE.px[p]).toFixed(1) + ' ' + sy(RDE.py[p]).toFixed(1); });
        svg += '<path d="' + dd + '" fill="none" stroke="' + (r.b < 0 ? '#1a1a1a' : RDE.rampColor(ramp, r.b / 31)) + '" stroke-width="' + (r.b < 0 ? 3.2 : 3) + '" stroke-linecap="round" stroke-linejoin="round"' + (r.b < 0 ? ' stroke-dasharray="1 5" stroke-opacity=".9"' : '') + '/>';
      });
    }
    // highlighted condition spots
    S.conds.forEach(function (c, ci) {
      if (c.mode !== 'highlight') return;
      c.iv.forEach(function (r) {
        var p = RDE.poseAt((r[0] + r[1]) / 2);
        svg += '<circle cx="' + sx(p.x) + '" cy="' + sy(p.y) + '" r="8" fill="none" stroke="rgb(' + RDE.bandCols[ci % 4] + ')" stroke-width="2"/>';
      });
    });
    // base + goals
    svg += '<rect x="' + (sx(0) - 5) + '" y="' + (sy(0) - 5) + '" width="10" height="10" fill="#fff" stroke="#000"/><text x="' + (sx(0) + 8) + '" y="' + (sy(0) + 14) + '" fill="#fff" font-size="10.5" font-weight="700">Base</text>';
    RDE.GOALS.forEach(function (g) { svg += '<path d="M' + sx(g.x) + ' ' + (sy(g.y) - 7) + 'l6 7-6 7-6-7z" fill="#cc6018" stroke="#fff" stroke-width="1.2"/><text x="' + (sx(g.x) + 9) + '" y="' + (sy(g.y) + 4) + '" fill="#fff" font-size="10.5" font-weight="700">' + g.n + '</text>'; });
    // scale bar
    var sbx = sx(X0) + 12, sby = sy(Y1) + 24;
    svg += '<g><path d="M' + sbx + ' ' + sby + 'h' + (20 * sc) + 'M' + sbx + ' ' + (sby - 4) + 'v8M' + (sbx + 20 * sc) + ' ' + (sby - 4) + 'v8" stroke="#fff" stroke-width="2"/><text x="' + (sbx + 10 * sc) + '" y="' + (sby - 7) + '" fill="#fff" font-size="10.5" text-anchor="middle">20 m</text></g>';
    // area rect
    if (S.area) svg += '<rect x="' + sx(S.area.x0) + '" y="' + sy(S.area.y1) + '" width="' + (sx(S.area.x1) - sx(S.area.x0)) + '" height="' + (sy(S.area.y0) - sy(S.area.y1)) + '" fill="rgba(204,96,24,.12)" stroke="#e8863a" stroke-dasharray="5 3" stroke-width="1.5"/>';
    // colour bar
    var cbx = W - mr + 18, cby = mt + 20, cbh = Math.min(ph - 50, 200);
    svg += '<defs><linearGradient id="cb' + (view.id || 'x') + '" x1="0" y1="1" x2="0" y2="0">' + [0, 0.25, 0.5, 0.75, 1].map(function (q) { return '<stop offset="' + q * 100 + '%" stop-color="' + RDE.rampColor(ramp, q) + '"/>'; }).join('') + '</linearGradient></defs>';
    svg += '<rect x="' + cbx + '" y="' + cby + '" width="12" height="' + cbh + '" fill="url(#cb' + (view.id || 'x') + ')" stroke="#888"/>';
    var lbl = RDE.series(fid) ? RDE.series(fid).unit : '';
    if (isTime) lbl = '';
    svg += '<text x="' + cbx + '" y="' + (cby - 8) + '" fill="#ddd" font-size="10.5">' + (isDbm ? 'strong' : isTime ? 'late' : 'high') + '</text><text x="' + (cbx + 16) + '" y="' + (cby + 8) + '" fill="#bbb" font-size="10">' + (isTime ? RDE.tfmt(view, rg[1], true) : fnum(rg[1], 0)) + '</text>';
    svg += '<text x="' + cbx + '" y="' + (cby + cbh + 14) + '" fill="#ddd" font-size="10.5">' + (isDbm ? 'weak' : isTime ? 'early' : 'low') + '</text><text x="' + (cbx + 16) + '" y="' + (cby + cbh) + '" fill="#bbb" font-size="10">' + (isTime ? RDE.tfmt(view, rg[0], true) : fnum(rg[0], 0)) + '</text><text x="' + cbx + '" y="' + (cby + cbh + 28) + '" fill="#999" font-size="10">' + esc(lbl) + '</text>';
    if (!isDbm || true) svg += '<g><line x1="' + cbx + '" x2="' + (cbx + 12) + '" y1="' + (cby + cbh + 42) + '" y2="' + (cby + cbh + 42) + '" stroke="#1a1a1a" stroke-width="3" stroke-dasharray="1 4"/><text x="' + (cbx + 16) + '" y="' + (cby + cbh + 45) + '" fill="#999" font-size="10">no data</text></g>';
    svg += '<g id="robot"><polygon points="11,0 -8,-7 -4,0 -8,7" fill="#cc6018" stroke="#fff" stroke-width="1.5"/></g>';
    svg += '<rect id="mov" x="' + sx(X0) + '" y="' + sy(Y1) + '" width="' + (sx(X1) - sx(X0)) + '" height="' + (sy(Y0) - sy(Y1)) + '" fill="transparent" style="cursor:crosshair"/>';
    svg += '<rect id="mbr" display="none" fill="rgba(204,96,24,.2)" stroke="#e8863a" stroke-dasharray="4 3"/><circle id="mhov" r="5" fill="none" stroke="#fff" stroke-width="2" display="none"/></svg>';
    wrap.innerHTML = svg;
    var robot = wrap.querySelector('#robot'), mov = wrap.querySelector('#mov'), mbr = wrap.querySelector('#mbr'), mhov = wrap.querySelector('#mhov');
    body._upd = function () { var p = RDE.poseAt(S.play); robot.setAttribute('transform', 'translate(' + sx(p.x) + ' ' + sy(p.y) + ') rotate(' + (-p.yaw) + ')'); };
    body._upd();
    var wx = function (px_) { return X0 + (px_ - ox) / sc; }, wy = function (py_) { return Y1 - (py_ - oy) / sc; };
    var brush = null;
    mov.addEventListener('mousemove', function (ev) {
      if (brush) return;
      var mx = localX(ev, wrap), my = localY(ev, wrap), bx = wx(mx), by = wy(my), best = -1, bd = 1e9;
      for (var i = i0; i <= i1; i++) { var dd = (RDE.px[i] - bx) * (RDE.px[i] - bx) + (RDE.py[i] - by) * (RDE.py[i] - by); if (dd < bd && RDE.passes(i)) { bd = dd; best = i; } }
      if (best < 0 || bd > 16) { mhov.setAttribute('display', 'none'); RDE.hideTip(); return; }
      mhov.setAttribute('cx', sx(RDE.px[best])); mhov.setAttribute('cy', sy(RDE.py[best])); mhov.setAttribute('display', 'inline');
      var v = vals[best];
      RDE.showTip('<div class="tt">' + RDE.fmt(best) + '</div><div class="tr"><span>' + esc(RDE.shortLabel(fid)) + '</span><b>' + (isFinite(v) ? (isTime ? RDE.tfmt(view, v) : fnum(v) + ' ' + esc(lbl)) : 'no data (link down)') + '</b></div><div class="tr"><span>position</span><b>' + fnum(RDE.px[best], 1) + ', ' + fnum(RDE.py[best], 1) + ' m</b></div>', ev);
    });
    mov.addEventListener('mouseleave', function () { mhov.setAttribute('display', 'none'); RDE.hideTip(); });
    mov.addEventListener('mousedown', function (ev) {
      ev.preventDefault(); RDE.hideTip(); mhov.setAttribute('display', 'none');
      brush = { x0: localX(ev, wrap), y0: localY(ev, wrap) };
      function mv(e2) { var x = localX(e2, wrap), y = localY(e2, wrap); brush.x1 = x; brush.y1 = y; mbr.setAttribute('x', Math.min(brush.x0, x)); mbr.setAttribute('y', Math.min(brush.y0, y)); mbr.setAttribute('width', Math.abs(x - brush.x0)); mbr.setAttribute('height', Math.abs(y - brush.y0)); mbr.setAttribute('display', 'inline'); }
      function up() {
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
        var b = brush; brush = null; mbr.setAttribute('display', 'none');
        if (b.x1 != null && Math.abs(b.x1 - b.x0) > 5 && Math.abs(b.y1 - b.y0) > 5) RDE.setArea({ x0: wx(b.x0), y0: wy(b.y0), x1: wx(b.x1), y1: wy(b.y1) });
      }
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
  }

  /* ---------- 3D scene ---------- */
  function rgbOf(c) { return c.match(/\d+/g).map(Number); }
  function shade(rgb, f) { return 'rgb(' + Math.round(rgb[0] * f) + ',' + Math.round(rgb[1] * f) + ',' + Math.round(rgb[2] * f) + ')'; }
  function render3D(view, body) {
    body.innerHTML = '';
    var v3 = view.v3 = view.v3 || { mode: 'playhead', detail: 'coarse', crop: false, color: 'height' };
    var tool = h('div', { class: 'vtool' });
    var pbtn = h('button', { class: 'btn small', html: RDE.ico(S.playing ? 'pause' : 'play') + (S.playing ? ' Pause' : ' Play'), onclick: function () { RDE.togglePlay(); } });
    function sel(label, key, opts) {
      var s = h('select', { onchange: function () { v3[key] = s.value; render3D(view, body); } }, opts.map(function (o) { return h('option', { value: o[0], text: o[1], selected: v3[key] === o[0] }); }));
      return h('label', { class: 'lbl' }, [label + ' ', s]);
    }
    tool.appendChild(pbtn);
    tool.appendChild(sel('', 'mode', [['playhead', 'Map at playhead'], ['final', 'Final map']]));
    tool.appendChild(sel('Detail', 'detail', [['coarse', 'coarse 0.08 m (whole area)'], ['full', 'full 0.02 m (inside crop box)']]));
    tool.appendChild(h('label', { class: 'chk' }, [h('input', { type: 'checkbox', checked: v3.crop, onchange: function (e) { v3.crop = e.target.checked; render3D(view, body); } }), 'Crop box']));
    tool.appendChild(sel('Colour by', 'color', [['height', 'height'], ['time', 'time first seen']]));
    var cntEl = h('span', { class: 'muted' });
    tool.appendChild(cntEl);
    body.appendChild(tool);
    var wrap = h('div', { class: 'chartwrap' }); body.appendChild(wrap);
    var W = wrap.clientWidth, H = wrap.clientHeight;
    if (W < 80 || H < 80) return;
    var zk = 1.5, P1 = function (x, y, z) { return [(x - y) * 0.866, (x + y) * 0.5 - z * zk]; };
    var corners = [[-25, -45], [85, -45], [-25, 36], [85, 36]], bx0 = 1e9, bx1 = -1e9, by0 = 1e9, by1 = -1e9;
    corners.forEach(function (c) { [0, 9].forEach(function (z) { var p = P1(c[0], c[1], z); bx0 = Math.min(bx0, p[0]); bx1 = Math.max(bx1, p[0]); by0 = Math.min(by0, p[1]); by1 = Math.max(by1, p[1]); }); });
    var k = Math.min((W - 24) / (bx1 - bx0), (H - 24) / (by1 - by0)), offx = (W - (bx1 - bx0) * k) / 2 - bx0 * k, offy = (H - (by1 - by0) * k) / 2 - by0 * k;
    var P = function (x, y, z) { var p = P1(x, y, z); return [p[0] * k + offx, p[1] * k + offy]; };
    var f2 = function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); };
    var cs = RDE.vox.cs, cropR = { x0: 34, y0: -34, x1: 62, y1: -12 };
    function prism(x0, y0, x1, y1, z, rgb) {
      var A = P(x0, y0, z), B = P(x1, y0, z), C = P(x1, y1, z), D = P(x0, y1, z), B0 = P(x1, y0, 0), C0 = P(x1, y1, 0), D0 = P(x0, y1, 0);
      return '<polygon points="' + f2(D) + ' ' + f2(C) + ' ' + f2(C0) + ' ' + f2(D0) + '" fill="' + shade(rgb, 0.55) + '"/>' +
        '<polygon points="' + f2(B) + ' ' + f2(C) + ' ' + f2(C0) + ' ' + f2(B0) + '" fill="' + shade(rgb, 0.75) + '"/>' +
        '<polygon points="' + f2(A) + ' ' + f2(B) + ' ' + f2(C) + ' ' + f2(D) + '" fill="' + shade(rgb, 1) + '"/>';
    }
    function draw() {
      var svg = svgOpen(W, H), cols = RDE.vox.cols.filter(function (c) { return v3.mode === 'final' || c.t <= S.play; });
      cols.sort(function (a, b) { return (a.x + a.y) - (b.x + b.y); });
      // ground outline
      svg += '<polygon points="' + [P(-25, -45, 0), P(85, -45, 0), P(85, 36, 0), P(-25, 36, 0)].map(f2).join(' ') + '" fill="#262626" stroke="#555"/>';
      var vox = 0, sub = 0;
      cols.forEach(function (c) {
        var u = v3.color === 'time' ? c.t / RDE.DUR : (c.h - 1) / 7.5, rgb = rgbOf(RDE.rampColor('viridis', u));
        var inCrop = v3.crop && c.x > cropR.x0 && c.x < cropR.x1 && c.y > cropR.y0 && c.y < cropR.y1;
        vox += 1;
        if (inCrop && v3.detail === 'full') {
          var q = cs / 2;
          [[0, 0], [1, 0], [0, 1], [1, 1]].forEach(function (o) {
            var x0 = c.x - cs / 2 + o[0] * q, y0 = c.y - cs / 2 + o[1] * q, hh = c.h + (RDE.rng(RDE.hash(c.i + ',' + c.j + ',' + o))() - 0.5) * 1.2;
            svg += prism(x0, y0, x0 + q, y0 + q, Math.max(0.3, hh), rgb); sub++;
          });
        } else svg += prism(c.x - cs / 2, c.y - cs / 2, c.x + cs / 2, c.y + cs / 2, c.h, rgb);
      });
      // path
      var pre = '', post = '', i;
      for (i = 0; i <= RDE.DUR; i += 3) { var p = P(RDE.px[i], RDE.py[i], RDE.pz[i] + 0.8); (i <= S.play ? pre = pre + (pre ? 'L' : 'M') : post = post + (post ? 'L' : 'M')); if (i <= S.play) pre += p[0].toFixed(1) + ' ' + p[1].toFixed(1); else post += p[0].toFixed(1) + ' ' + p[1].toFixed(1); }
      svg += '<path d="' + post + '" fill="none" stroke="#ddd" stroke-opacity=".35" stroke-dasharray="3 3"/><path d="' + pre + '" fill="none" stroke="#e8863a" stroke-width="2.2" stroke-linejoin="round"/>';
      // crop box
      if (v3.crop) {
        var cb = [P(cropR.x0, cropR.y0, 0), P(cropR.x1, cropR.y0, 0), P(cropR.x1, cropR.y1, 0), P(cropR.x0, cropR.y1, 0)], ct = [P(cropR.x0, cropR.y0, 9), P(cropR.x1, cropR.y0, 9), P(cropR.x1, cropR.y1, 9), P(cropR.x0, cropR.y1, 9)];
        svg += '<polygon points="' + cb.map(f2).join(' ') + '" fill="rgba(204,96,24,.12)" stroke="#e8863a" stroke-dasharray="5 3" stroke-width="1.5"/><polygon points="' + ct.map(f2).join(' ') + '" fill="none" stroke="#e8863a" stroke-dasharray="5 3"/>';
        for (i = 0; i < 4; i++) svg += '<line x1="' + cb[i][0] + '" y1="' + cb[i][1] + '" x2="' + ct[i][0] + '" y2="' + ct[i][1] + '" stroke="#e8863a" stroke-dasharray="5 3"/>';
        svg += '<text x="' + (ct[0][0]) + '" y="' + (ct[0][1] - 5) + '" fill="#e8863a" font-size="11">crop box' + (v3.detail === 'full' ? ' (0.02 m detail)' : '') + '</text>';
      }
      // robot
      var rp = RDE.poseAt(S.play), rz = RDE.terrain(rp.x, rp.y);
      svg += prism(rp.x - 2.2, rp.y - 1.6, rp.x + 2.2, rp.y + 1.6, rz + 2.2, [204, 96, 24]);
      var ra = P(rp.x, rp.y, rz + 1.5), rb = P(rp.x + Math.cos(rp.yaw * Math.PI / 180) * 4.5, rp.y + Math.sin(rp.yaw * Math.PI / 180) * 4.5, rz + 1.5);
      svg += '<line x1="' + ra[0] + '" y1="' + ra[1] + '" x2="' + rb[0] + '" y2="' + rb[1] + '" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="' + rb[0] + '" cy="' + rb[1] + '" r="3" fill="#fff"/>';
      var b0 = P(0, 0, 0);
      svg += '<text x="' + (b0[0] + 8) + '" y="' + (b0[1] + 4) + '" fill="#fff" font-size="11" font-weight="700">Base</text>';
      // colour legend
      var lx = 14, ly = H - 22;
      svg += '<defs><linearGradient id="g3' + (view.id || '') + '"><stop offset="0" stop-color="' + RDE.rampColor('viridis', 0) + '"/><stop offset=".5" stop-color="' + RDE.rampColor('viridis', .5) + '"/><stop offset="1" stop-color="' + RDE.rampColor('viridis', 1) + '"/></linearGradient></defs><rect x="' + lx + '" y="' + ly + '" width="120" height="8" fill="url(#g3' + (view.id || '') + ')"/><text x="' + lx + '" y="' + (ly - 4) + '" fill="#bbb" font-size="10">' + (v3.color === 'time' ? 'seen early' : 'low') + '</text><text x="' + (lx + 120) + '" y="' + (ly - 4) + '" fill="#bbb" font-size="10" text-anchor="end">' + (v3.color === 'time' ? 'seen late' : 'high') + '</text>';
      svg += '<text x="' + (W - 10) + '" y="' + (H - 22) + '" fill="#bbb" font-size="11" text-anchor="end">rendered by r3v-renderer (WebGPU)</text><text x="' + (W - 10) + '" y="' + (H - 8) + '" fill="#888" font-size="10" text-anchor="end">Placeholder: blocks scaled up (real map is 0.08 m / 0.02 m voxels)</text></svg>';
      wrap.innerHTML = svg;
      cntEl.textContent = 'Voxels: ' + (vox * 1.9).toFixed(0) + 'k' + (v3.crop && v3.detail === 'full' ? ' + ' + (sub * 0.4).toFixed(0) + 'k in crop' : '') + ' (fake)';
      pbtn.innerHTML = RDE.ico(S.playing ? 'pause' : 'play') + (S.playing ? ' Pause' : ' Play');
    }
    body._upd = draw; draw();
  }

  /* ---------- table ---------- */
  function tableModel(view) {
    var tp = view.topic || 'routerboard_base_link_5ghz', R, rows = [], i;
    if (tp === 'routerboard_base_link_5ghz' || tp === 'routerboard_base_link_2_4ghz') {
      R = tp === 'routerboard_base_link_5ghz' ? RDE.rb5 : RDE.rb24;
      var cols = [['t', 'time'], ['signal_dbm', 'signal_dbm'], ['tx_rate_mbps', 'tx_rate_mbps'], ['rx_rate_mbps', 'rx_rate_mbps'], ['link_up', 'link_up']];
      for (i = 0; i < R.t.length; i++) rows.push({ t: R.t[i], signal_dbm: R.sig[i], tx_rate_mbps: R.tx[i], rx_rate_mbps: R.rx[i], link_up: R.up[i] ? 'true' : 'false' });
      return { cols: cols, rows: rows, raw: function (r) {
        var sec = Math.floor(RDE.T0 + r.t);
        return { header: { stamp: { sec: 1786000000 + Math.floor(r.t), nanosec: Math.round((r.t % 1) * 1e9) }, frame_id: 'base_link' }, interface: tp === 'routerboard_base_link_5ghz' ? 'wlan1' : 'wlan0', ip_address: '192.0.2.21', signal_dbm: +r.signal_dbm.toFixed(6), tx_rate_mbps: +r.tx_rate_mbps.toFixed(6), rx_rate_mbps: +r.rx_rate_mbps.toFixed(6), tx_throughput_bps: Math.round(r.tx_rate_mbps * 3.5e5), rx_throughput_bps: Math.round(r.rx_rate_mbps * 3.5e5), link_up: r.link_up === 'true', router_connected: true };
      } };
    }
    var t = RDE.topicByName[tp] || RDE.topics[0], fl = t.fields.filter(function (f) { return f.k === 'num' || f.k === 'bool'; }).slice(0, 4);
    var base = RDE.series(fl[0].topic + '.' + fl[0].n); var n = base.t.length;
    var cols2 = [['t', 'time']].concat(fl.map(function (f) { return [f.n, f.n]; }));
    for (i = 0; i < n; i += Math.max(1, Math.floor(n / 1500))) {
      var r = { t: base.t[i] }; fl.forEach(function (f) { r[f.n] = RDE.series(f.fid).v[Math.min(i, RDE.series(f.fid).v.length - 1)]; }); rows.push(r);
    }
    return { cols: cols2, rows: rows, raw: function (r) { var o = { header: { stamp: { sec: 1786000000 + Math.floor(r.t), nanosec: 0 }, frame_id: 'base_link' } }; fl.forEach(function (f) { o[f.n] = +r[f.n].toFixed(6); }); return o; } };
  }
  function renderTable(view, body) {
    body.innerHTML = '';
    var m = tableModel(view), ts = view.table = view.table || { sort: 't', dir: 1, filters: {} };
    var wrap = h('div', { class: 'tblwrap' }), foot = h('div', { class: 'tbl-foot' });
    body.appendChild(wrap); body.appendChild(foot);
    var tbl = h('table', { class: 'dt' }), thead = h('thead'), tb = h('tbody');
    var trh = h('tr'), trf = h('tr', { class: 'flt' });
    m.cols.forEach(function (c) {
      trh.appendChild(h('th', { text: c[1] + (ts.sort === c[0] ? (ts.dir > 0 ? ' ^' : ' v') : ''), onclick: function () { if (ts.sort === c[0]) ts.dir = -ts.dir; else { ts.sort = c[0]; ts.dir = 1; } renderTable(view, body); } }));
      trf.appendChild(h('th', {}, [h('input', { type: 'text', placeholder: c[0] === 't' ? 'time' : 'e.g. <-80', value: ts.filters[c[0]] || '', oninput: function (e) { ts.filters[c[0]] = e.target.value; fill(); } })]));
    });
    thead.appendChild(trh); thead.appendChild(trf); tbl.appendChild(thead); tbl.appendChild(tb); wrap.appendChild(tbl);
    var selRow = null;
    function match(v, q) {
      q = q.trim(); if (!q) return true;
      var mm = /^(<=|>=|!=|<|>|=)\s*(-?[\d.]+)$/.exec(q);
      if (mm && typeof v === 'number') { var x = +mm[2]; switch (mm[1]) { case '<': return v < x; case '>': return v > x; case '<=': return v <= x; case '>=': return v >= x; case '=': return v === x; case '!=': return v !== x; } }
      return String(typeof v === 'number' ? v.toFixed(2) : v).toLowerCase().indexOf(q.toLowerCase()) >= 0;
    }
    function fill() {
      var rows = m.rows.filter(function (r) {
        if (r.t < S.w0 || r.t > S.w1 || !RDE.passes(r.t)) return false;
        return m.cols.every(function (c) { var q = ts.filters[c[0]]; if (!q) return true; return c[0] === 't' ? RDE.fmt(r.t).indexOf(q) >= 0 : match(r[c[0]], q); });
      });
      rows.sort(function (a, b) { var x = a[ts.sort], y = b[ts.sort]; return (x < y ? -1 : x > y ? 1 : 0) * ts.dir; });
      var total = rows.length; rows = rows.slice(0, 250);
      tb.innerHTML = '';
      rows.forEach(function (r) {
        var tr = h('tr', { onclick: function () { if (selRow) selRow.classList.remove('sel'); selRow = tr; tr.classList.add('sel'); RDE.openRaw(view.topic || 'routerboard_base_link_5ghz', RDE.fmt(r.t), m.raw(r)); } });
        m.cols.forEach(function (c) {
          var v = r[c[0]]; tr.appendChild(h('td', { class: c[0] === 'link_up' && v === 'false' ? 'bad' : '', text: c[0] === 't' ? RDE.fmt(r.t) : typeof v === 'number' ? v.toFixed(c[0].indexOf('dbm') >= 0 ? 1 : 2) : v }));
        });
        tb.appendChild(tr);
      });
      foot.textContent = 'Showing ' + rows.length + ' of ' + total + ' records in the time window. Click a row to see the raw message.';
    }
    fill();
  }
  RDE.openRaw = function (topic, time, obj) {
    var old = document.getElementById('rawdrawer'); if (old) old.remove();
    function y(o, ind) {
      var s = '';
      Object.keys(o).forEach(function (k) {
        var v = o[k], pad = '  '.repeat(ind);
        if (v && typeof v === 'object') s += pad + '<span class="yk">' + k + '</span>:\n' + y(v, ind + 1);
        else s += pad + '<span class="yk">' + k + '</span>: <span class="' + (typeof v === 'string' ? 'ys' : 'yv') + '">' + esc(v) + '</span>\n';
      });
      return s;
    }
    var d = h('div', { class: 'drawer', id: 'rawdrawer' }, [
      h('div', { class: 'd-head' }, [h('span', { html: RDE.ico('note') }), 'Raw message', h('span', { class: 'muted mono', text: time }), h('span', { class: 'sp' }), RDE.iconBtn('close', 'Close', function () { d.remove(); })]),
      h('div', { class: 'sec muted', text: 'topic: ' + topic }), h('pre', { html: y(obj, 0) })]);
    document.body.appendChild(d);
  };

  /* ---------- histogram / bar ---------- */
  function axesBox(W, H, ml, mr, mt, mb) { return { ml: ml, mr: mr, mt: mt, mb: mb, pw: W - ml - mr, ph: H - mt - mb }; }
  function renderHist(view, body) {
    body.innerHTML = '';
    var wrap = h('div', { class: 'chartwrap' }); body.appendChild(wrap);
    var realF = function (a) { return a.filter(function (f) { return f !== '@time'; })[0]; };
    var isBar = view.mark === 'bar' || view.type === 'bar';
    var fid = (isBar ? (realF(view.shelves.y) || realF(view.shelves.x)) : (realF(view.shelves.x) || realF(view.shelves.y))) || 'routerboard_base_link_5ghz.signal_dbm';
    var s = RDE.series(fid), W = wrap.clientWidth, H = wrap.clientHeight;
    if (!s || W < 80 || H < 80) return;
    var A = axesBox(W, H, 46, 14, 10, 30), svg = svgOpen(W, H), i, vals = [];
    for (i = 0; i < s.t.length; i++) if (s.t[i] >= S.w0 && s.t[i] <= S.w1 && RDE.passes(s.t[i]) && isFinite(s.v[i])) vals.push(s.v[i]);
    var title = view.mark === 'bar';
    var bars = [], lo = Infinity, hi = -Infinity;
    if (title) {
      var bk = (view.time && +view.time.bin) || 300, nb = Math.ceil((S.w1 - S.w0) / bk), acc = [];
      for (i = 0; i < nb; i++) acc.push([0, 0]);
      for (i = 0; i < s.t.length; i++) { if (s.t[i] < S.w0 || s.t[i] > S.w1) continue; var q = Math.min(nb - 1, Math.floor((s.t[i] - S.w0) / bk)); acc[q][0] += s.v[i]; acc[q][1]++; }
      bars = acc.map(function (a, q) { return { a: S.w0 + q * bk, b: S.w0 + (q + 1) * bk, v: a[1] ? a[0] / a[1] : 0 }; });
      bars.forEach(function (b) { lo = Math.min(lo, 0); hi = Math.max(hi, b.v); });
    } else {
      vals.forEach(function (v) { lo = Math.min(lo, v); hi = Math.max(hi, v); });
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      var nb2 = 22, step = (hi - lo) / nb2 || 1, cnts = new Array(nb2).fill(0);
      vals.forEach(function (v) { cnts[Math.min(nb2 - 1, Math.floor((v - lo) / step))]++; });
      bars = cnts.map(function (c, q) { return { a: lo + q * step, b: lo + (q + 1) * step, v: c }; });
      lo = 0; hi = Math.max.apply(null, cnts) || 1;
    }
    var xa = bars.length ? bars[0].a : 0, xb = bars.length ? bars[bars.length - 1].b : 1;
    var X = function (v) { return A.ml + (v - xa) / (xb - xa) * A.pw; }, Y = function (v) { return A.mt + A.ph - (v - lo) / ((hi - lo) || 1) * A.ph; };
    nice(lo, hi, 5).forEach(function (v) { svg += '<line class="gridl" x1="' + A.ml + '" x2="' + (A.ml + A.pw) + '" y1="' + Y(v) + '" y2="' + Y(v) + '"/><text fill="#bbb" font-size="10.5" x="' + (A.ml - 5) + '" y="' + (Y(v) + 3.5) + '" text-anchor="end">' + fnum(v) + '</text>'; });
    var xt = title ? tticks(xa, xb, 6) : nice(xa, xb, 6);
    xt.forEach(function (v) { svg += '<text fill="#bbb" font-size="10.5" x="' + X(v) + '" y="' + (H - 12) + '" text-anchor="middle">' + (title ? RDE.tfmt(view, v, true) : (fid === '@time' ? RDE.tfmt(view, v, true) : fnum(v))) + '</text>'; });
    bars.forEach(function (b) { svg += '<rect x="' + (X(b.a) + 1) + '" y="' + Y(b.v) + '" width="' + Math.max(1, X(b.b) - X(b.a) - 2) + '" height="' + Math.max(0, Y(0) - Y(b.v)) + '" fill="' + RDE.COLORS[0] + '" data-v="' + fnum(b.v) + '"/>'; });
    svg += '<rect x="' + A.ml + '" y="' + A.mt + '" width="' + A.pw + '" height="' + A.ph + '" fill="none" stroke="#666"/>';
    svg += '<text fill="#aaa" font-size="11" x="' + (A.ml + A.pw / 2) + '" y="' + (H - 1) + '" text-anchor="middle">' + esc((view.style && view.style.xlabel) || (title ? 'Time (' + (bk >= 60 ? bk / 60 + ' min' : bk + ' s') + ' bins)' : RDE.shortLabel(fid) + (s.unit ? ' (' + s.unit + ')' : ''))) + '</text>';
    svg += '<text fill="#aaa" font-size="11" x="11" y="' + (A.mt + A.ph / 2) + '" transform="rotate(-90 11 ' + (A.mt + A.ph / 2) + ')" text-anchor="middle">' + (title ? 'mean ' + esc(RDE.shortLabel(fid)) : 'count') + '</text></svg>';
    wrap.innerHTML = svg;
    wrap.querySelectorAll('rect[data-v]').forEach(function (r) {
      r.addEventListener('mousemove', function (ev) { RDE.showTip('<b>' + r.getAttribute('data-v') + '</b> ' + (title ? 'mean' : 'samples'), ev); r.setAttribute('fill', RDE.COLORS[1]); });
      r.addEventListener('mouseleave', function () { RDE.hideTip(); r.setAttribute('fill', RDE.COLORS[0]); });
    });
  }

  /* ---------- scatter ---------- */
  function renderScatter(view, body) {
    body.innerHTML = '';
    var wrap = h('div', { class: 'chartwrap' }); body.appendChild(wrap);
    var fx = view.shelves.x[0] || 'routerboard_base_link_5ghz.signal_dbm', fy = view.shelves.y[0] || 'ping_5_ghz.data';
    var sx_ = RDE.series(fx), sy_ = RDE.series(fy), W = wrap.clientWidth, H = wrap.clientHeight;
    if (!sx_ || !sy_ || W < 80 || H < 80) return;
    var A = axesBox(W, H, 48, 14, 10, 32), pts = [], t, cf = view.shelves.color[0], sc_ = cf ? RDE.series(cf) : null;
    for (t = Math.ceil(S.w0); t <= S.w1; t += 3) {
      if (!RDE.passes(t)) continue;
      var a = RDE.interp(sx_, t, 6), b = RDE.interp(sy_, t, 6);
      if (isFinite(a) && isFinite(b)) pts.push([a, b, t, sc_ ? RDE.interp(sc_, t, 6) : NaN]);
    }
    var xr = [Infinity, -Infinity], yr = [Infinity, -Infinity];
    pts.forEach(function (p) { xr = [Math.min(xr[0], p[0]), Math.max(xr[1], p[0])]; yr = [Math.min(yr[0], p[1]), Math.max(yr[1], p[1])]; });
    if (!pts.length) { wrap.innerHTML = '<div class="empty-hint">No overlapping samples in this window.</div>'; return; }
    var xp = (xr[1] - xr[0]) * 0.05 || 1, yp = (yr[1] - yr[0]) * 0.05 || 1; xr = [xr[0] - xp, xr[1] + xp]; yr = [yr[0] - yp, yr[1] + yp];
    var X = function (v) { return A.ml + (v - xr[0]) / (xr[1] - xr[0]) * A.pw; }, Y = function (v) { return A.mt + A.ph - (v - yr[0]) / (yr[1] - yr[0]) * A.ph; };
    var svg = svgOpen(W, H);
    nice(yr[0], yr[1], 5).forEach(function (v) { svg += '<line class="gridl" x1="' + A.ml + '" x2="' + (A.ml + A.pw) + '" y1="' + Y(v) + '" y2="' + Y(v) + '"/><text fill="#bbb" font-size="10.5" x="' + (A.ml - 5) + '" y="' + (Y(v) + 3.5) + '" text-anchor="end">' + fnum(v) + '</text>'; });
    nice(xr[0], xr[1], 7).forEach(function (v) { svg += '<line class="gridl" x1="' + X(v) + '" x2="' + X(v) + '" y1="' + A.mt + '" y2="' + (A.mt + A.ph) + '"/><text fill="#bbb" font-size="10.5" x="' + X(v) + '" y="' + (H - 15) + '" text-anchor="middle">' + (fx === '@time' ? RDE.tfmt(view, v, true) : fnum(v)) + '</text>'; });
    var cr_ = null; if (sc_) { var lo = Infinity, hi = -Infinity; pts.forEach(function (p) { if (isFinite(p[3])) { lo = Math.min(lo, p[3]); hi = Math.max(hi, p[3]); } }); cr_ = [lo, hi]; }
    pts.forEach(function (p) { svg += '<circle cx="' + X(p[0]).toFixed(1) + '" cy="' + Y(p[1]).toFixed(1) + '" r="2.6" fill="' + (cr_ && isFinite(p[3]) ? RDE.rampColor('viridis', (p[3] - cr_[0]) / ((cr_[1] - cr_[0]) || 1)) : RDE.COLORS[0]) + '" fill-opacity=".7"/>'; });
    svg += '<rect x="' + A.ml + '" y="' + A.mt + '" width="' + A.pw + '" height="' + A.ph + '" fill="none" stroke="#666"/><text fill="#aaa" font-size="11" x="' + (A.ml + A.pw / 2) + '" y="' + (H - 2) + '" text-anchor="middle">' + esc((view.style && view.style.xlabel) || (fx === '@time' ? 'Time' : RDE.shortLabel(fx) + ' (' + sx_.unit + ')')) + '</text><text fill="#aaa" font-size="11" x="11" y="' + (A.mt + A.ph / 2) + '" transform="rotate(-90 11 ' + (A.mt + A.ph / 2) + ')" text-anchor="middle">' + esc((view.style && view.style.ylabel) || RDE.shortLabel(fy) + ' (' + sy_.unit + ')') + '</text></svg>';
    wrap.innerHTML = svg;
  }

  /* ---------- events and states ---------- */
  function renderEvents(view, body) {
    body.innerHTML = '';
    var wrap = h('div', { class: 'chartwrap' }); body.appendChild(wrap);
    var W = wrap.clientWidth, H = wrap.clientHeight; if (W < 80 || H < 60) return;
    var ml = 120, mr = 14, pw = W - ml - mr, t0 = S.w0, t1 = S.w1, X = function (t) { return ml + (t - t0) / (t1 - t0) * pw; };
    var lanes = [['safety_monitor_state', RDE.SAFETY, RDE.SAFE_COL], ['autonomy_manager_state', RDE.AUTONOMY, RDE.AUTO_COL]];
    var svg = svgOpen(W, H), y = 14, lh = Math.min(34, (H - 70) / 3), tip = [];
    lanes.forEach(function (ln) {
      svg += '<text fill="#ccc" font-size="11" x="' + (ml - 8) + '" y="' + (y + lh / 2 + 4) + '" text-anchor="end">' + ln[0].replace(/_/g, ' ') + '</text>';
      ln[1].forEach(function (b) {
        if (b[1] < t0 || b[0] > t1) return;
        var xa = X(Math.max(b[0], t0)), xb = X(Math.min(b[1], t1));
        svg += '<rect x="' + xa + '" y="' + y + '" width="' + Math.max(1, xb - xa) + '" height="' + lh + '" fill="' + ln[2][b[2]] + '" fill-opacity=".85" stroke="#222" data-l="' + b[2] + ' ' + RDE.fmt(b[0]) + ' - ' + RDE.fmt(b[1]) + '"/>';
        if (xb - xa > 46) svg += '<text x="' + ((xa + xb) / 2) + '" y="' + (y + lh / 2 + 4) + '" fill="#fff" font-size="10.5" text-anchor="middle" pointer-events="none">' + b[2] + '</text>';
      });
      y += lh + 12;
    });
    svg += '<text fill="#ccc" font-size="11" x="' + (ml - 8) + '" y="' + (y + lh / 2 + 4) + '" text-anchor="end">errors_counter</text><rect x="' + ml + '" y="' + y + '" width="' + pw + '" height="' + lh + '" fill="#2d2d2d"/>';
    RDE.ERRORS.forEach(function (e) { if (e >= t0 && e <= t1) svg += '<path d="M' + X(e) + ' ' + y + 'v' + lh + '" stroke="#e5484d" stroke-width="3" data-l="Error at ' + RDE.fmt(e) + '"/>'; });
    y += lh + 14;
    tticks(t0, t1, Math.max(3, Math.floor(pw / 80))).forEach(function (t) { svg += '<line class="gridl" x1="' + X(t) + '" x2="' + X(t) + '" y1="10" y2="' + y + '"/><text fill="#bbb" font-size="10.5" x="' + X(t) + '" y="' + (y + 12) + '" text-anchor="middle">' + RDE.fmtShort(t) + '</text>'; });
    svg += '<line class="playline" id="evpl" y1="8" y2="' + y + '"/></svg>';
    wrap.innerHTML = svg;
    var pl = wrap.querySelector('#evpl');
    body._upd = function () { var x = X(S.play); pl.setAttribute('x1', x); pl.setAttribute('x2', x); pl.style.display = (S.play >= t0 && S.play <= t1) ? '' : 'none'; }; body._upd();
    wrap.querySelectorAll('[data-l]').forEach(function (r) {
      r.addEventListener('mousemove', function (ev) { RDE.showTip(r.getAttribute('data-l'), ev); });
      r.addEventListener('mouseleave', RDE.hideTip);
    });
  }

  /* ---------- dispatch ---------- */
  RDE.VIEW_HELP = {
    ts: ['Time series', 'Shows numeric fields over time. Hover for values, drag inside the chart to zoom the global time window, double click to reset. Click legend entries to hide lines. Red bands are condition matches (STOPPED).'],
    map: ['Map 2D', 'Top-down map of the path. Colour is the value at each position, interpolated at the pose times. Switch to Heatmap to average values per cell. Drag a rectangle to select the times when the rover was in that area.'],
    '3d': ['3D scene', 'Voxel map from r3v_interfaces with the robot and its path. Move the playhead and the map grows as it did during the drive. Crop box with full detail shows the fine 0.02 m map only where you look.'],
    table: ['Table', 'Raw records for one topic inside the time window. Click headers to sort, type in the filter row (for example <-80), click a row for the raw message.'],
    hist: ['Distribution', 'Histogram of one field inside the time window and condition filter.'],
    bar: ['Bar chart', 'Mean of the field per 5 minute bucket inside the time window.'],
    scatter: ['Scatter', 'Compares two fields. The second field is aligned on the first one at 3 s steps (see Align on).'],
    events: ['Events and states', 'Safety state, autonomy state and error markers as lanes over time.'],
    empty: ['Empty view', 'Drag fields from the data tree onto the shelves (X, Y, Color). The Show me row lights up the chart types that fit.']
  };
  RDE.typeOfMark = function (m) { return { line: 'ts', scatter: 'scatter', heatmap: 'map', path: 'map', bar: 'bar', histogram: 'hist', '3d': '3d' }[m] || 'ts'; };
  RDE.renderView = function (view, body) {
    body.classList.add('view-body'); body._upd = null;
    var t = view.type;
    if (t === 'ts') renderTS(view, body);
    else if (t === 'map') renderMap(view, body);
    else if (t === '3d') render3D(view, body);
    else if (t === 'table') renderTable(view, body);
    else if (t === 'hist' || t === 'bar') { view.mark = t === 'bar' ? 'bar' : view.mark; renderHist(view, body); }
    else if (t === 'scatter') renderScatter(view, body);
    else if (t === 'events') renderEvents(view, body);
    else { body.innerHTML = ''; body.appendChild(h('div', { class: 'empty-hint', html: '<div class="big">Empty view</div>Drag fields from the data tree onto <b>X</b>, <b>Y</b> and <b>Color</b> in the shelves. The Show me row tells you which chart types fit.' })); }
  };
})();
