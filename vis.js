'use strict';
// ---------- core: no DOM ----------
const TAU = Math.PI * 2;
const ALIAS = { user: 'actor', author: 'actor', who: 'actor', file: 'path', url: 'path',
  timestamp: 'time', ts: 'time', date: 'time', type: 'action', op: 'action' };
const DEFAULT_ROLES = ['time', 'actor', 'action', 'path'];
const FIXED_LEN = depth => 520 * Math.pow(0.55, depth - 1); // fixed substrate: arm length per tree level
const ACT_HUE = { a: 120, add: 120, m: 35, modify: 35, d: 0, delete: 0, '': 200 };

function hash(s) { // -> [0,1)
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
const normRole = s => { const k = s.trim().toLowerCase(); return ALIAS[k] || k; };
const parseRoles = s => s.split(/[|,\s]+/).filter(Boolean).map(normRole);
const detectDelim = line => ['|', '\t', ','].map(d => [line.split(d).length, d]).sort((a, b) => b[0] - a[0])[0][1];
const actionHue = a => { const k = a.toLowerCase(); return k in ACT_HUE ? ACT_HUE[k] : Math.floor(hash('act' + k) * 360); };
const isDel = a => /^(d|del|delete|rm|remove)$/i.test(a);

function splitLine(line, d) {
  if (!line.includes('"')) return line.split(d);
  const out = []; let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c !== '"') cur += c; else if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; }
    else if (c === '"') q = true;
    else if (c === d) { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

function parseTime(s) { // -> seconds or null
  const n = Number(s);
  if (s !== '' && isFinite(n)) return n > 1e11 ? n / 1000 : n;
  const d = Date.parse(s);
  return isNaN(d) ? null : d / 1000;
}

function toEvent(fields, roles, seq) {
  const e = { t: seq, actor: '', action: '', path: '' };
  for (let i = 0; i < roles.length; i++) {
    const r = roles[i], v = (fields[i] || '').trim();
    if (r === 'time') e.t = parseTime(v);
    else if (r === 'actor' || r === 'action' || r === 'path') e[r] = v;
  }
  return e.path && e.t != null ? e : null;
}

// ---------- world ----------
function mkNode(name, parent) {
  const key = parent ? parent.key + '/' + name : '';
  const depth = parent ? parent.depth + 1 : 0;
  const a = hash(key) * TAU, lf = 0.35 + 0.65 * hash(key + '#'), len = FIXED_LEN(depth) * lf;
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')) : parent ? parent.name : '';
  return { name, key, parent, depth, kids: new Map(), leaves: [], dir: false,
    x: parent ? parent.x + Math.cos(a) * 8 : 0, y: parent ? parent.y + Math.sin(a) * 8 : 0, vx: 0, vy: 0,
    fx: parent ? parent.fx + Math.cos(a) * len : 0, fy: parent ? parent.fy + Math.sin(a) * len : 0, // fixed substrate slot
    r: 8, lf, host: null, cnt: 0, tot: 0, sx: null, sy: 0, heat: 0, flash: 0, dead: false, a, last: 0, attic: false, ai: -1, g: null, asleep: false, live: 0, hue: Math.floor(hash(ext) * 360) };
}

function newWorld() {
  const root = mkNode('', null); root.dir = true;
  return { root, dirs: [root], groups: new Map(), glist: [], cell: 4, mr: 12, mb: 12, boxes: false, compact: false, actors: new Map(), beams: [] };
}

function promote(W, n) {
  n.dir = true;
  const i = n.parent.leaves.indexOf(n);
  if (i >= 0) n.parent.leaves.splice(i, 1);
  n.parent.live++;
  W.dirs.push(n);
}

// attic: idle leaves leave the layout for a block per top-level directory; empty dirs sleep. Both come back when touched.
function toAttic(W, n, depth) {
  const segs = [];
  for (let p = n.parent; p && p.parent; p = p.parent) segs.unshift(p.name);
  const key = segs.length ? segs.slice(0, depth).join('/') + '/' : '.';
  let g = W.groups.get(key);
  if (!g) { g = { name: key, nodes: [], side: 0, w: 0, ox: 0, oy: 0 }; W.groups.set(key, g); W.glist.push(g); }
  n.attic = true; n.sx = null; n.g = g; n.ai = g.nodes.length; g.nodes.push(n);
}
function regroup(W, depth) {
  const all = W.glist.flatMap(g => g.nodes);
  W.groups.clear(); W.glist.length = 0;
  for (const n of all) toAttic(W, n, depth);
}

// blocks flow right-to-left in rows stacked upward; sets each block's offset from the corner, returns the packed size
function shelve(glist, cell, maxW, gap) {
  let ox = 0, oy = 0, rowH = 0, mw = 0;
  for (const g of glist) {
    g.side = Math.ceil(Math.sqrt(g.nodes.length));
    if (!g.side) continue;
    g.w = g.side * cell;
    if (ox && ox + g.w > maxW) { ox = 0; oy += rowH + gap; rowH = 0; }
    g.ox = ox; g.oy = oy; ox += g.w + gap;
    if (ox - gap > mw) mw = ox - gap;
    if (g.w > rowH) rowH = g.w;
  }
  return { w: mw, h: oy + rowH };
}

function revive(W, n, keep) { // keep: leave an attic file in its box (boxes mode)
  if (n.attic && !keep) {
    const tail = n.g.nodes.pop();
    if (tail !== n) { n.g.nodes[n.ai] = tail; tail.ai = n.ai; }
    n.attic = false; n.parent.leaves.push(n);
  }
  if (n.asleep) {
    n.asleep = false; n.parent.live++; W.dirs.push(n);
    n.x = n.parent.x + Math.cos(n.a) * 8; n.y = n.parent.y + Math.sin(n.a) * 8; n.vx = n.vy = 0;
  }
}

function emptyAttic(W) { // everything back into the layout
  const wake = n => { if (n.parent) { wake(n.parent); revive(W, n); } };
  for (const n of W.glist.flatMap(g => g.nodes)) wake(n);
}

function touch(W, parts, wall, keep) {
  let n = W.root;
  for (const p of parts) {
    let c = n.kids.get(p);
    if (!c) {
      if (!n.dir) { revive(W, n); promote(W, n); }
      c = mkNode(p, n); n.kids.set(p, c); n.leaves.push(c);
    } else revive(W, c, keep);
    c.last = wall; n = c;
  }
  return n;
}

function applyEvent(W, e, sep, wall, keep) {
  const parts = e.path.split(sep).filter(Boolean);
  if (!parts.length) return;
  const n = touch(W, parts, wall, keep), hue = actionHue(e.action);
  n.heat = 1; n.flash = hue; n.dead = isDel(e.action) && !n.dir;
  if (n.parent) n.parent.heat = Math.max(n.parent.heat, 0.8);
  if (!e.actor) return;
  let a = W.actors.get(e.actor);
  if (!a) {
    const ang = hash(e.actor) * TAU;
    a = { i: W.actors.size, home: false, seated: false, sx: null, sy: 0, n: null, name: e.actor, hue: Math.floor(hash(e.actor) * 360), x: n.x + Math.cos(ang) * 80, y: n.y + Math.sin(ang) * 80, tx: 0, ty: 0, last: wall };
    W.actors.set(e.actor, a);
  }
  const dx = a.x - n.x, dy = a.y - n.y, d = Math.hypot(dx, dy) || 1;
  a.tx = n.x + dx / d * 45; a.ty = n.y + dy / d * 45; a.last = wall; a.n = n;
  W.beams.push({ a, n, hue, life: 1 });
}

function step(W, dt, wall, view, o) {
  const layout = o.layout, atticAfter = o.attic, boxes = layout === 'boxes';
  const dirs = W.dirs, ease = 1 - Math.exp(-dt * 8);
  // directories deeper than o.depth are folded into their ancestor at that depth (their host): no node, files pooled around the host
  for (const d of dirs) { let hst = d; while (hst.depth > o.depth) hst = hst.parent; d.host = hst; d.cnt = d.tot = 0; }
  for (const d of dirs) d.host.tot += d.leaves.length;
  const act = dirs.filter(d => d.host === d);
  if (layout === 'bloom') {
    for (const d of act) d.r = 7 * Math.sqrt(d.tot + 1) + 8;
    for (let i = 0; i < act.length; i++) {
      const a = act[i];
      for (let j = i + 1; j < act.length; j++) { // repel
        const b = act[j], dx = b.x - a.x, dy = b.y - a.y, min = a.r + b.r + 40;
        const d2 = dx * dx + dy * dy;
        if (d2 > min * min * 9) continue;
        const d = Math.sqrt(d2) || 0.01, q = Math.min(4, min / d), f = 400 * q * q * dt / d;
        a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
      }
      const p = a.parent;
      if (p) { // spring to parent
        const dx = p.x - a.x, dy = p.y - a.y, d = Math.hypot(dx, dy) || 0.01;
        const f = 10 * (d - (a.r + p.r + 30)) * dt / d;
        a.vx += dx * f; a.vy += dy * f;
      }
    }
    const damp = Math.pow(0.82, dt * 60);
    for (const d of act) {
      if (!d.parent) { d.x = d.y = d.vx = d.vy = 0; continue; }
      d.vx *= damp; d.vy *= damp; d.x += d.vx * dt; d.y += d.vy * dt;
    }
  } else {
    for (const d of act) { d.vx = d.vy = 0; d.x += (d.fx - d.x) * ease; d.y += (d.fy - d.y) * ease; }
  }
  for (const d of dirs) {
    const hst = d.host, base = hst.cnt;
    hst.cnt += d.leaves.length;
    if (hst !== d) { d.x = hst.x; d.y = hst.y; d.vx = d.vy = 0; if (d.heat > hst.heat) hst.heat = d.heat; }
    d.heat = Math.max(0, d.heat - dt * 0.5);
    for (let i = d.leaves.length - 1; i >= 0; i--) {
      const n = d.leaves[i];
      n.heat = Math.max(0, n.heat - dt * 0.7);
      if (n.dead && n.heat === 0) { d.leaves.splice(i, 1); d.kids.delete(n.name); continue; }
      if (boxes || (atticAfter && n.heat === 0 && wall - n.last > atticAfter)) { d.leaves.splice(i, 1); toAttic(W, n, o.depth); continue; }
      let tx = n.fx, ty = n.fy;
      if (layout === 'bloom') { const idx = base + i, rr = 7 * Math.sqrt(idx + 0.5), a = idx * 2.39996; tx = hst.x + Math.cos(a) * rr; ty = hst.y + Math.sin(a) * rr; }
      else if (hst !== d) { const len = FIXED_LEN(hst.depth + 1) * n.lf; tx = hst.fx + Math.cos(n.a) * len; ty = hst.fy + Math.sin(n.a) * len; }
      n.x += (tx - n.x) * ease; n.y += (ty - n.y) * ease;
    }
  }
  if (atticAfter || boxes) for (let i = dirs.length - 1; i > 0; i--) { // empty idle dirs sleep
    const d = dirs[i];
    if (!d.leaves.length && !d.live && (boxes || wall - d.last > atticAfter)) { dirs.splice(i, 1); d.asleep = true; d.parent.live--; }
  }
  const rows = Math.max(1, Math.floor(view.h * 0.6 / 14)), compact = W.compact = W.actors.size > rows * 2;
  const rc = compact ? Math.max(1, Math.floor(view.h * 0.6 / 8)) : rows, cw = compact ? 8 : 120, rh = compact ? 8 : 14;
  const rosterW = W.actors.size ? Math.ceil(W.actors.size / rc) * cw + 24 : 0, avail = view.w - rosterW;
  // attic: one square block per directory prefix; cells shrink until it fits. Bottom-right corner, or large and centered in boxes mode
  const hw = view.w / 2, hh = view.h / 2, k = view.k, gap = boxes ? 18 : 4;
  let cell = 1, ext = null;
  for (const c of boxes ? [14, 12, 10, 8, 6, 5, 4, 3, 2, 1.5, 1] : [4, 3, 2, 1.5, 1]) {
    cell = c; ext = shelve(W.glist, c, boxes ? avail * 0.9 : view.w * 0.4, gap);
    if (ext.h <= view.h * (boxes ? 0.75 : 0.25)) break;
  }
  const mr = W.mr = boxes ? rosterW + (avail - ext.w) / 2 : 12, mb = W.mb = boxes ? (view.h - ext.h) / 2 : 12;
  W.cell = cell; W.boxes = boxes;
  for (const g of W.glist) {
    for (let i = g.nodes.length - 1; i >= 0; i--) {
      const n = g.nodes[i];
      n.heat = Math.max(0, n.heat - dt * 0.7);
      if (n.dead && n.heat === 0) { // deleted while boxed
        const tail = g.nodes.pop();
        if (tail !== n) { g.nodes[i] = tail; tail.ai = i; }
        n.attic = false; n.parent.kids.delete(n.name); continue;
      }
      // square shells from the block's bottom-right: slots are stable as it grows
      const s = Math.floor(Math.sqrt(i)), j = i - s * s, col = j <= s ? s : 2 * s - j, row = j <= s ? j : s;
      // eased in screen space, then mapped back to the world, so the attic stays put while the camera moves
      if (n.sx == null) { n.sx = (n.x - view.x) * k + hw; n.sy = (n.y - view.y) * k + hh; }
      n.sx += (view.w - mr - g.ox - (col + 0.5) * cell - n.sx) * ease; n.sy += (view.h - mb - g.oy - (row + 0.5) * cell - n.sy) * ease;
      n.x = view.x + (n.sx - hw) / k; n.y = view.y + (n.sy - hh) / k;
    }
  }
  // roster: idle actors go home to a fixed slot at the top-right, in order of first appearance
  const ae = 1 - Math.exp(-dt * 4);
  for (const a of W.actors.values()) {
    a.home = wall - a.last > 6;
    if (a.home) { // screen space, like the attic
      const tsx = view.w - 14 - Math.floor(a.i / rc) * cw, tsy = 16 + (a.i % rc) * rh;
      if (a.sx == null) { a.sx = (a.x - view.x) * k + hw; a.sy = (a.y - view.y) * k + hh; }
      a.sx += (tsx - a.sx) * ae; a.sy += (tsy - a.sy) * ae;
      a.x = view.x + (a.sx - hw) / k; a.y = view.y + (a.sy - hh) / k;
      a.seated = Math.abs(tsx - a.sx) < 2 && Math.abs(tsy - a.sy) < 2;
      continue;
    }
    a.sx = null; a.seated = false;
    if (a.n) { const dx = a.x - a.n.x, dy = a.y - a.n.y, d = Math.hypot(dx, dy) || 1; a.tx = a.n.x + dx / d * 45; a.ty = a.n.y + dy / d * 45; } // stand off from the file being touched
    a.x += (a.tx - a.x) * ae; a.y += (a.ty - a.y) * ae;
  }
  for (const b of W.beams) b.life -= dt * 2.5;
  W.beams = W.beams.filter(b => b.life > 0);
}

// greedy text placement: highest priority first; a label that would overlap one already placed is dropped.
// label: { t, alt?, x, y, right?, max?, pri, ... } -> placed labels with x0 (left edge) set
function placeLabels(labels, measure) {
  const out = [];
  labels.sort((a, b) => b.pri - a.pri);
  for (const L of labels) {
    for (const t of L.alt && L.alt !== L.t ? [L.t, L.alt] : [L.t]) {
      const tw = measure(t), x0 = L.right ? L.x - tw : L.x, x1 = x0 + tw, y0 = L.y - 10, y1 = L.y + 3;
      if (tw > (L.max == null ? Infinity : L.max)) continue;
      if (out.some(p => x0 < p.x1 + 4 && x1 + 4 > p.x0 && y0 < p.y1 && y1 > p.y0)) continue;
      out.push({ t, x0, x1, y0, y1, y: L.y, color: L.color, alpha: L.alpha, src: L });
      break;
    }
  }
  return out;
}

function bounds(W) {
  let x0 = -100, y0 = -100, x1 = 100, y1 = 100;
  const add = p => { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; };
  for (const d of W.dirs) { add(d); d.leaves.forEach(add); }
  for (const a of W.actors.values()) if (!a.home) add(a);
  return { x0, y0, x1, y1 };
}

// ---------- shell: DOM ----------
function main() {
  const $ = id => document.getElementById(id);
  const cv = $('c'), ctx = cv.getContext('2d');
  const ui = { schema: $('schema'), sep: $('sep'), url: $('url'), file: $('file'), layout: $('layout'), pause: $('pause'), attic: $('attic'), atticOn: $('atticOn'), goto: $('goto'), depth: $('depth'), dir: $('dir'), eps: $('eps'), hud: $('hud'), hint: $('hint') };
  let W = newWorld(), gen = 0;
  const cam = { x: 0, y: 0, k: 1 };
  let Q = [], head = 0, seq = 0, parse = null, now = null, shown = null, count = 0, paused = false, wall = 0, last = 0, err = '';

  const depth = () => Math.max(1, +ui.depth.value || 1);
  let mx = -1, my = -1, skipLeft = 0, skipTo = null, starve = 0, follow = null, hot = null; // follow: person name; hot: person under the pointer
  function setPaused(p) { paused = p; ui.pause.textContent = p ? '▶' : '❚❚'; }
  function reset() { // also cancels in-flight streams via gen
    gen++; chain = Promise.resolve(); W = newWorld(); follow = null; skipLeft = 0; skipTo = null; ui.goto.value = ''; Q = []; head = seq = count = wall = 0; parse = now = shown = null; err = '';
    ui.schema.placeholder = DEFAULT_ROLES.join('|'); setPaused(false);
  }

  function ingestLine(raw) {
    const line = raw.replace(/\r$/, '');
    if (!line.trim()) return;
    if (!parse) {
      const delim = detectDelim(line), hdr = splitLine(line, delim).map(normRole), given = parseRoles(ui.schema.value);
      const isHdr = hdr.includes('path');
      parse = { delim, roles: given.length ? given : isHdr ? hdr : DEFAULT_ROLES, timed: false };
      parse.timed = parse.roles.includes('time');
      if (!given.length) ui.schema.placeholder = parse.roles.join('|');
      if (isHdr) return;
    }
    const e = toEvent(splitLine(line, parse.delim), parse.roles, seq++);
    if (e) Q.push(e);
  }
  const ingestText = t => t.split('\n').forEach(ingestLine);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function ingestStream(stream) {
    const g = gen;
    const rd = stream.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await rd.read();
      if (done) break;
      if (g !== gen) return rd.cancel();
      const lines = (buf + value).split('\n');
      buf = lines.pop();
      lines.forEach(ingestLine);
      while (Q.length - head > 20000 && g === gen) await sleep(50); // backpressure
    }
    ingestLine(buf);
  }
  const fail = e => { err = String(e.message || e); };
  let chain = Promise.resolve(); // sources play one after another, in order
  const enqueue = mk => { const g = gen; chain = chain.then(() => g === gen ? mk() : null).catch(fail); };
  const fetchStream = u => fetch(u).then(r => r.ok ? ingestStream(r.body) : Promise.reject(r.status + ' ' + u));
  const openFiles = items => items.filter(x => !/(^|\/)\./.test(x.path))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }))
    .forEach(x => enqueue(() => ingestStream(x.file.stream())));
  const pickFiles = input => { openFiles([...input.files].map(file => ({ path: file.webkitRelativePath || file.name, file }))); input.value = ''; };
  async function entryFiles(entry) { // dropped file or directory -> [{path, file}]
    if (entry.isFile) return [{ path: entry.fullPath, file: await new Promise((ok, no) => entry.file(ok, no)) }];
    const rd = entry.createReader(), out = [];
    for (;;) {
      const batch = await new Promise((ok, no) => rd.readEntries(ok, no));
      if (!batch.length) return out;
      for (const e of batch) out.push(...await entryFiles(e));
    }
  }
  function openDir(u) { // u/index.txt lists chunk names; re-polled so new chunks stream in
    const g = gen, seen = new Set();
    (async function poll() {
      if (g !== gen) return;
      try {
        const r = await fetch(u + 'index.txt', { cache: 'no-store' });
        if (!r.ok) throw r.status + ' ' + u + 'index.txt';
        for (const name of (await r.text()).split('\n').map(s => s.trim()).filter(Boolean)) {
          if (!seen.has(name)) { seen.add(name); enqueue(() => fetchStream(u + name)); }
        }
      } catch (e) { fail(e); }
      setTimeout(poll, 5000);
    })();
  }
  const openUrl = u => u.endsWith('/') ? openDir(u) : enqueue(() => fetchStream(u));

  function demo() {
    const users = ['ada', 'bob', 'cy', 'dee'], dirs = ['src', 'src/core', 'src/ui', 'docs', 'test', 'test/unit', 'lib/x/y'], ext = ['js', 'css', 'md', 'json'];
    const pick = a => a[Math.random() * a.length | 0];
    let t = 1.7e9, i = 0;
    const g = gen;
    (function tick() {
      if (g !== gen) return;
      for (let j = 0; j < 20; j++) {
        t += Math.random() * 3600 | 0;
        ingestLine(`${t}|${pick(users)}|${pick('AMMMD')}|${pick(dirs)}/f${Math.random() * 30 | 0}.${pick(ext)}`);
      }
      if (++i < 200) setTimeout(tick, 250);
    })();
  }

  function advance(dt) {
    const n = Q.length - head;
    if (!n) return;
    const eps = Math.pow(2, +ui.eps.value), look = Math.min(n - 1, 200);
    if (now == null) now = Q[head].t;
    // data-seconds per wall-second so the next `look` events take look/eps seconds
    const rate = look < 1 ? 0 : Math.max(0, Q[head + look].t - Q[head].t) * eps / look;
    now = Math.max(now + rate * dt, Q[head].t - rate * 0.5); // skip idle gaps
    let cap = Math.ceil(eps * dt * 3) + 1;
    const sep = ui.sep.value || '/';
    while (head < Q.length && Q[head].t <= now && cap-- > 0) {
      const e = Q[head++];
      applyEvent(W, e, sep, wall, ui.layout.value === 'boxes'); shown = e.t; count++;
    }
    if (head > 50000) { Q = Q.slice(head); head = 0; }
  }

  const opts = () => ({ layout: ui.layout.value, attic: ui.atticOn.checked ? +ui.attic.value || 0 : 0, depth: depth() });

  // skip ahead: the same simulation in 0.1s ticks, as many as fit in ~12ms per frame, so it still plays, just very fast
  function turbo() {
    const t0 = performance.now(), per = Math.ceil(Math.pow(2, +ui.eps.value) * 0.1), sep = ui.sep.value || '/', o = opts();
    if (Q.length === head) { if (++starve > 60) { skipLeft = 0; skipTo = null; } return; } // nothing buffered: wait a second for the reader, then give up
    starve = 0;
    const going = () => head < Q.length && (skipLeft > 0 || (skipTo != null && Q[head].t < skipTo));
    while (going() && performance.now() - t0 < 12) {
      for (let n = skipTo != null ? Math.max(per, 2000) : per; n > 0 && going(); n--) { const e = Q[head++]; applyEvent(W, e, sep, wall, o.layout === 'boxes'); shown = e.t; count++; if (skipLeft > 0) skipLeft--; }
      wall += 0.1; step(W, 0.1, wall, cam, o);
    }
    if (skipTo != null && head < Q.length && Q[head].t >= skipTo) skipTo = null; // arrived
    now = null; // normal playback resumes from the next queued event
    if (head > 50000) { Q = Q.slice(head); head = 0; }
  }
  const skip = () => { skipLeft += Math.ceil(Math.pow(2, +ui.eps.value) * 30); starve = 0; }; // 30s of playback at the current speed

  function resize() {
    const r = devicePixelRatio || 1;
    cv.width = innerWidth * r; cv.height = innerHeight * r;
    ctx.setTransform(r, 0, 0, r, 0, 0);
  }

  const widths = new Map();
  function textWidth(t) {
    let tw = widths.get(t);
    if (tw == null) { if (widths.size > 20000) widths.clear(); tw = ctx.measureText(t).width; widths.set(t, tw); }
    return tw;
  }

  function camera(dt) { // fit everything, or stay on the directory the followed person is working in
    const w = cam.w = innerWidth, h = cam.h = innerHeight, e = 1 - Math.exp(-dt * 2);
    if (W.boxes) return;
    const b = bounds(W), fit = Math.min(w / (b.x1 - b.x0 + 160), h / (b.y1 - b.y0 + 160), 1.6);
    const f = follow && W.actors.get(follow);
    if (f && f.home) return; // hold the view while they are idle
    const p = f && f.n ? f.n.parent || f.n : null;
    cam.x += ((p ? p.x : (b.x0 + b.x1) / 2) - cam.x) * e; cam.y += ((p ? p.y : (b.y0 + b.y1) / 2) - cam.y) * e;
    cam.k += ((p ? Math.max(fit, 1.2) : fit) - cam.k) * e;
  }

  function draw() {
    const w = innerWidth, h = innerHeight;
    const k = cam.k, X = x => (x - cam.x) * k + w / 2, Y = y => (y - cam.y) * k + h / 2;
    ctx.globalAlpha = 1; ctx.fillStyle = '#0b0d12'; ctx.fillRect(0, 0, w, h);
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(255,255,255,.13)'; ctx.beginPath();
    for (const d of W.dirs) if (d.parent && d.host === d) { ctx.moveTo(X(d.x), Y(d.y)); ctx.lineTo(X(d.parent.x), Y(d.parent.y)); }
    ctx.stroke();
    for (const m of W.beams) {
      ctx.globalAlpha = m.life; ctx.strokeStyle = `hsl(${m.hue},90%,65%)`;
      ctx.beginPath(); ctx.moveTo(X(m.a.x), Y(m.a.y)); ctx.lineTo(X(m.n.x), Y(m.n.y)); ctx.stroke();
    }
    ctx.font = '11px ui-monospace,Menlo,monospace';
    const labels = []; // all text is collected, then placed by priority so nothing overlaps
    let hit = null, hd = 81, hx = 0, hy = 0; // nearest file or person within 9px of the pointer
    const near = (px, py, o) => { const d = (px - mx) ** 2 + (py - my) ** 2; if (d < hd) { hd = d; hit = o; hx = px; hy = py; } };
    const lr = Math.max(1.2, 3 * k);
    for (const d of W.dirs) {
      for (const n of d.leaves) {
        ctx.globalAlpha = n.dead ? n.heat : 1;
        ctx.fillStyle = n.heat > 0 ? `hsl(${n.flash},90%,${50 + 30 * n.heat}%)` : `hsl(${n.hue},55%,50%)`;
        ctx.beginPath(); ctx.arc(X(n.x), Y(n.y), lr * (1 + 1.5 * n.heat), 0, TAU); ctx.fill();
        near(X(n.x), Y(n.y), n);
        if (n.heat > 0.5) labels.push({ t: n.name, x: X(n.x) + lr + 5, y: Y(n.y) + 3, pri: 3 - n.heat, color: '#fff', alpha: n.heat });
      }
      if (d.heat > 0.05 && d.parent && d.host === d) labels.push({ t: d.name + '/', x: X(d.x) + 4, y: Y(d.y) - 6, pri: 1 + d.heat / 2, color: '#9ab', alpha: d.heat * 0.7 });
    }
    ctx.globalAlpha = 0.8;
    const cs = W.cell >= 3 ? W.cell - 1 : W.cell;
    let hover = null;
    for (let gi = 0; gi < W.glist.length; gi++) {
      const g = W.glist[gi];
      if (!g.nodes.length) continue;
      for (const n of g.nodes) {
        const px = X(n.x), py = Y(n.y);
        if (n.heat > 0) {
          const z = cs * (1 + n.heat);
          ctx.globalAlpha = n.dead ? n.heat : 1; ctx.fillStyle = `hsl(${n.flash},90%,${50 + 30 * n.heat}%)`; ctx.fillRect(px - z / 2, py - z / 2, z, z);
          if (n.heat > 0.5) labels.push({ t: n.name, x: px + z, y: py + 3, pri: 3 - n.heat, color: '#fff', alpha: n.heat });
          ctx.globalAlpha = 0.8;
        } else { ctx.fillStyle = W.boxes ? `hsl(${n.hue},55%,50%)` : `hsl(${n.hue},45%,42%)`; ctx.fillRect(px - cs / 2, py - cs / 2, cs, cs); }
        near(px, py, n);
      }
      const r = w - W.mr - g.ox, bt = h - W.mb - g.oy;
      if (W.boxes) { // block name above it, or just the last directory; may run left over shorter neighbours, never into a taller one
        let room = r - 2;
        for (let j = gi + 1; j < W.glist.length && W.glist[j].oy === g.oy; j++) {
          const o = W.glist[j];
          if (o.side && o.w > g.w) { room = o.ox - g.ox - 6; break; }
        }
        labels.push({ t: g.name, alt: g.name.split('/').slice(-2)[0] + '/', x: r, y: bt - g.w - 5, right: true, max: room, pri: Math.min(0.99, g.nodes.length / 5000), color: '#9ab', alpha: 0.9, g });
      }
      if (mx <= r && mx >= r - g.w && my <= bt && my >= bt - g.w) hover = g;
    }
    if (hover) { // name the block under the pointer
      const r = w - W.mr - hover.ox, bt = h - W.mb - hover.oy;
      ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.strokeRect(r - hover.w - 1.5, bt - hover.w - 1.5, hover.w + 3, hover.w + 3);
    }
    for (const a of W.actors.values()) {
      const ax = X(a.x), ay = Y(a.y);
      near(ax, ay, a);
      if (a.name === follow) { ctx.globalAlpha = 1; ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(ax, ay, 10, 0, TAU); ctx.stroke(); }
      ctx.globalAlpha = a.home ? 0.5 : 1;
      ctx.fillStyle = `hsl(${a.hue},80%,70%)`;
      ctx.beginPath(); ctx.arc(ax, ay, a.home ? (W.compact ? 2.5 : 4) : 6, 0, TAU); ctx.fill();
      if (a.home && W.compact) continue;
      labels.push({ t: a.name, x: ax + (a.home ? -8 : 9), y: ay + 4, right: a.home, pri: a.name === follow ? 6 : a.home ? (a.seated ? 4 : 3.5) : 5, color: '#fff', alpha: a.home ? 0.5 : 1 });
    }
    let named = false; // hovered block: light up its own label if it has one, else draw one
    for (const L of placeLabels(labels, textWidth)) {
      const hi = hover && L.src.g === hover;
      if (hi) named = true;
      ctx.globalAlpha = hi ? 1 : L.alpha; ctx.fillStyle = hi ? '#fff' : L.color; ctx.fillText(L.t, L.x0, L.y);
    }
    if (hover && !named) {
      const t = hover.name, tw = textWidth(t), tx = Math.max(2, w - W.mr - hover.ox - tw), ty = h - W.mb - hover.oy - hover.w - 5;
      ctx.globalAlpha = 1; ctx.fillStyle = 'rgba(11,13,18,.9)'; ctx.fillRect(tx - 3, ty - 11, tw + 6, 15);
      ctx.fillStyle = '#fff'; ctx.fillText(t, tx, ty);
    }
    if (hit) { // full path or person name
      const t = hit.key ? hit.key.slice(1) : hit.name, tw = ctx.measureText(t).width, tx = hx > w / 2 ? hx - 10 - tw : hx + 10;
      ctx.globalAlpha = 1; ctx.fillStyle = 'rgba(11,13,18,.9)'; ctx.fillRect(tx - 3, hy - 11, tw + 6, 16);
      ctx.fillStyle = '#fff'; ctx.fillText(t, tx, hy + 2);
    }
    hot = hit && !hit.key ? hit.name : null;
    cv.style.cursor = hot ? 'pointer' : '';
    ctx.globalAlpha = 1;
    const dated = shown != null && parse && parse.timed && shown > 1e8; // real timestamps: the clock is the date field, editable to skip ahead
    if (dated && document.activeElement !== ui.goto) { const v = new Date(shown * 1000).toISOString().slice(0, 16); if (ui.goto.value !== v) ui.goto.value = v; }
    ui.goto.hidden = !dated || !!err;
    const clock = dated || shown == null ? '' : String(shown) + '   ';
    ui.hud.textContent = err || (count ? `${clock}${count}${Q.length - head ? ' +' + (Q.length - head) : ''}${skipLeft > 0 || skipTo != null ? '   ⏩' : ''}${follow ? '   ◎ ' + follow : ''}` : '');
    ui.hint.hidden = count > 0 || Q.length > 0;
  }

  function frame(ts) {
    const dt = Math.min(0.05, (ts - last) / 1000 || 0); last = ts;
    if (skipLeft > 0 || skipTo != null) turbo(); else if (!paused) { wall += dt; advance(dt); }
    camera(dt);
    step(W, paused ? 0 : dt, wall, cam, opts()); // dt 0 while paused: nothing moves but screen-anchored things track the camera
    draw();
    requestAnimationFrame(frame);
  }

  const typing = e => e.target.matches && e.target.matches('input:not([type=range]), select, textarea');
  addEventListener('resize', resize);
  addEventListener('mousemove', e => { mx = e.clientX; my = e.clientY; });
  cv.addEventListener('click', () => { follow = hot && hot !== follow ? hot : null; }); // click a person to follow, again or elsewhere to stop
  ui.depth.onchange = () => regroup(W, depth());
  ui.layout.onchange = ui.atticOn.onchange = () => { if (ui.layout.value !== 'boxes' && !ui.atticOn.checked) emptyAttic(W); };
  const showSpeed = () => { $('epsv').textContent = Math.round(Math.pow(2, +ui.eps.value)) + '/s'; };
  ui.eps.oninput = showSpeed;
  const nudge = d => { ui.eps.value = +ui.eps.value + d; showSpeed(); };
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => {
    e.preventDefault();
    const jobs = [...e.dataTransfer.items].filter(i => i.kind === 'file').map(i => { // entry.file() fails on file:// pages, so plain files use getAsFile
      const entry = i.webkitGetAsEntry && i.webkitGetAsEntry(), file = i.getAsFile();
      return entry && entry.isDirectory ? entryFiles(entry) : file ? [{ path: file.name, file }] : [];
    });
    Promise.all(jobs).then(a => openFiles(a.flat())).catch(fail);
  });
  addEventListener('paste', e => { if (!typing(e)) ingestText(e.clipboardData.getData('text')); });
  addEventListener('keydown', e => {
    if (typing(e)) return;
    if (e.key === ' ') { setPaused(!paused); e.preventDefault(); }
    if (e.key === 'Escape') follow = null;
    if (e.key === 'ArrowRight') skip();
    if (e.key === '[') nudge(-1);
    if (e.key === ']') nudge(1);
  });
  ui.file.onchange = () => pickFiles(ui.file);
  ui.dir.onchange = () => pickFiles(ui.dir);
  ui.url.onchange = () => ui.url.value && openUrl(ui.url.value);
  ui.schema.onchange = () => { parse = null; };
  $('demo').onclick = demo;
  ui.pause.onclick = () => setPaused(!paused);
  $('skip').onclick = skip;
  ui.goto.onkeydown = e => { if (e.key === 'Enter') ui.goto.blur(); };
  ui.goto.onchange = () => { const t = Date.parse(ui.goto.value + 'Z'); skipTo = isNaN(t) ? null : t / 1000; starve = 0; };
  $('reset').onclick = reset;

  const qs = new URLSearchParams(location.search);
  for (const k of ['schema', 'sep', 'layout', 'eps', 'attic', 'depth']) if (qs.has(k)) ui[k].value = qs.get(k);
  if (qs.get('attic') === '0') ui.atticOn.checked = false;
  if (qs.has('src')) { ui.url.value = qs.get('src'); openUrl(qs.get('src')); }
  if (qs.has('demo')) demo();
  showSpeed();
  resize();
  requestAnimationFrame(frame);
}

if (typeof document !== 'undefined') main();
