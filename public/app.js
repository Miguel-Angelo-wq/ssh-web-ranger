import { NATIVE, arrange, basename, dirname, extOf, hexdump, human, join, naturalKey, pathCandidates, show, typeOf } from './lib.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const q = (p) => encodeURIComponent(p);
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('wr.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wr.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

// ---------- state ----------
const ROW = 22;
const S = {
  info: null, cwd: '/', all: [], view: [], cur: 0, mtime: 0, error: '', loading: false,
  opts: store.get('opts', { sort: 'natural', reverse: false, hidden: false }), filter: '', search: '',
  grid: store.get('grid', false), cell: store.get('cell', 170), wrap: store.get('wrap', false),
  marks: store.get('marks', {}), memo: new Map(), viewer: false,
};
const opts = () => ({ ...S.opts, filter: S.filter });
const sel = () => S.view[S.cur];
const pathOf = (e) => join(S.cwd, e.name);
const isImg = (e) => e.kind === 'f' && typeOf(e.name) === 'image';

// ---------- api ----------
class ApiError extends Error {}
async function api(name, params, signal) {
  const r = await fetch(`/api/${name}?${new URLSearchParams(params)}`, { signal });
  if (r.status === 401) { location.reload(); throw new ApiError('not authorised'); }
  const j = await r.json();
  if (!r.ok) throw new ApiError(j.error);
  return j;
}
const unpack = (rows) => rows.map(([name, kind, size, mtime, link]) => ({ name, kind, size, mtime, link, key: naturalKey(name) }));
const ver = (e) => `${Math.round(e.mtime).toString(36)}${e.size.toString(36)}`;
const thumbURL = (p, e, w) => `/api/thumb?path=${q(p)}&w=${w}&v=${ver(e)}`;
const rawURL = (p, e) => `/api/raw?path=${q(p)}${e ? '&v=' + ver(e) : ''}`;

// ---------- virtual list / grid: only what is on screen is in the DOM ----------
class Virtual {
  constructor(box, { columns, width, height, make, onClick, onOpen }) {
    Object.assign(this, { box, columns, width, height, make, items: [], sel: -1, live: new Map() });
    this.spacer = el('div', 'spacer');
    box.addEventListener('scroll', () => this.draw(), { passive: true });
    new ResizeObserver(() => { this.draw(); if (this.follow) this.reveal(); }).observe(box);
    const at = (ev) => ev.target.closest('[data-i]');
    box.addEventListener('click', (ev) => { const n = at(ev); if (n && onClick) onClick(+n.dataset.i); });
    box.addEventListener('dblclick', (ev) => { const n = at(ev); if (n && onOpen) onOpen(+n.dataset.i); });
  }
  get cols() { return Math.max(1, this.columns()); }
  set(items, sel = -1) {
    this.clear();
    this.items = items; this.sel = sel;
    this.box.replaceChildren(this.spacer);
    this.draw(); this.reveal();
  }
  clear() { for (const n of this.live.values()) this.drop(n); this.live.clear(); }
  drop(n) {
    clearTimeout(n._t);
    const img = n.querySelector('img');
    if (img && !img.complete) img.removeAttribute('src'); // cancels the request: frees server and tunnel
    n.remove();
  }
  message(text, err) { this.clear(); this.items = []; this.box.replaceChildren(el('div', 'msg' + (err ? ' err' : ''), text)); }
  draw() {
    if (!this.items.length || !this.box.clientHeight) return;
    const c = this.cols, h = this.height(), w = this.width();
    this.spacer.style.height = Math.ceil(this.items.length / c) * h + 'px';
    const top = this.box.scrollTop, over = 2;
    const a = Math.max(0, (Math.floor(top / h) - over) * c);
    const b = Math.min(this.items.length, (Math.ceil((top + this.box.clientHeight) / h) + over) * c);
    for (const [i, n] of this.live) if (i < a || i >= b) { this.drop(n); this.live.delete(i); }
    for (let i = a; i < b; i++) {
      let n = this.live.get(i);
      if (!n) { n = this.make(this.items[i], i); n.dataset.i = i; this.live.set(i, n); this.spacer.append(n); }
      n.style.top = Math.floor(i / c) * h + 'px';
      if (w) { n.style.left = (i % c) * w + 'px'; n.style.width = w + 'px'; n.style.height = h + 'px'; }
      n.classList.toggle('sel', i === this.sel);
    }
  }
  select(i) { this.sel = i; this.reveal(); this.draw(); }
  reveal() {
    if (this.sel < 0 || !this.box.clientHeight) return;
    const h = this.height(), y = Math.floor(this.sel / this.cols) * h, H = this.box.clientHeight;
    const pad = Math.min(h === ROW ? 4 * h : 0, H / 3);
    if (y - pad < this.box.scrollTop) this.box.scrollTop = Math.max(0, y - pad);
    else if (y + h + pad > this.box.scrollTop + H) this.box.scrollTop = y + h + pad - H;
  }
}
const cls = (e) => `${e.kind} ${e.link ? 'l' : ''} ${e.kind === 'f' ? 't-' + typeOf(e.name) : ''}`;
function makeRow(e) {
  const r = el('div', 'row ' + cls(e));
  r.append(el('span', 'n', show(e.name)), el('span', 'i', (e.link ? '→ ' : '') + (e.kind === 'f' ? human(e.size) : e.kind === 'd' ? '/' : e.kind === 'b' ? 'broken' : 'special')));
  r.title = show(e.name) + (e.link ? ' → ' + show(e.link) : '');
  return r;
}
const THUMB = new Set(['image', 'video', 'pdf']);
function makeCell(e) {
  const c = el('div', 'cell ' + cls(e)), box = el('div', 'box'), t = typeOf(e.name);
  c.title = `${show(e.name)}  ${human(e.size)}`;
  c.append(box, el('div', 'n', show(e.name)));
  if (e.kind !== 'f') box.textContent = e.kind === 'd' ? '📁' : '?';
  else if (!THUMB.has(t)) box.textContent = t === 'audio' ? '♪' : extOf(e.name).slice(0, 5) || '≡';
  else {
    // Wait a beat so cells flying past during a fast scroll never hit the server.
    c._t = setTimeout(() => {
      const img = el('img');
      img.decoding = 'async'; img.draggable = false;
      img.onerror = () => { if (img.hasAttribute('src')) box.textContent = extOf(e.name); };
      img.src = thumbURL(pathOf(e), e, S.cell > 260 ? 512 : 256);
      box.append(img);
    }, 70);
  }
  return c;
}
const listOpt = { columns: () => 1, width: () => 0, height: () => ROW, make: makeRow };
const V = {
  parent: new Virtual($('parent'), { ...listOpt, onClick: (i) => { const e = V.parent.items[i]; if (e.kind === 'd') cd(join(dirname(S.cwd), e.name)); } }),
  current: new Virtual($('current'), { ...listOpt, onClick: (i) => move(i), onOpen: (i) => { move(i); open(); } }),
  dir: new Virtual($('preview'), { ...listOpt, onClick: (i) => { const d = sel(), n = V.dir.items[i]?.name; if (d?.kind === 'd' && n !== undefined) cd(pathOf(d), n); } }),
  grid: new Virtual($('grid'), {
    columns: () => Math.floor($('grid').clientWidth / S.cell),
    width: () => Math.floor($('grid').clientWidth / Math.max(1, Math.floor($('grid').clientWidth / S.cell))),
    height: () => S.cell + 10, make: makeCell, onClick: (i) => move(i), onOpen: (i) => { move(i); open(); },
  }),
};
V.current.follow = V.grid.follow = true;
const main = () => (S.grid ? V.grid : V.current);

// ---------- navigation ----------
let cdSeq = 0, cdAbort;
async function cd(path, name, { push = true } = {}) {
  const seq = ++cdSeq;
  cdAbort?.abort(); cdAbort = new AbortController();
  remember();
  const changed = path !== S.cwd;
  S.loading = true;
  const slow = setTimeout(() => { if (seq === cdSeq) status('loading ' + show(path) + ' …'); }, 150);
  let r, error = '';
  try { r = await api('list', { path }, cdAbort.signal); } catch (e) { if (e.name === 'AbortError') return; error = e.message; }
  finally { clearTimeout(slow); }
  if (seq !== cdSeq) return;
  S.loading = false;
  if (changed) S.filter = '';
  S.cwd = path; S.error = error; S.all = r ? unpack(r.entries) : []; S.mtime = r?.mtime ?? 0;
  S.view = arrange(S.all, opts());
  S.cur = indexOf(name ?? S.memo.get(path));
  if (push && changed) history.pushState(null, '', '#' + encodeURI(path).replace(/#/g, '%23'));
  store.set('last', path);
  render();
  loadParent();
}
const indexOf = (name) => Math.max(0, name === undefined ? 0 : S.view.findIndex((e) => e.name === name));
const remember = () => { const e = sel(); if (e) S.memo.set(S.cwd, e.name); };
const up = () => { if (S.cwd !== '/') cd(dirname(S.cwd), basename(S.cwd)); };
function rearrange() {
  const keep = sel()?.name;
  S.view = arrange(S.all, opts());
  S.cur = indexOf(keep);
  render();
}
function move(i) {
  if (!S.view.length) return;
  const n = Math.max(0, Math.min(S.view.length - 1, i));
  if (n === S.cur) return;
  S.cur = n;
  remember();
  main().select(n);
  bars();
  if (!S.grid) preview();
}
function open() {
  const e = sel();
  if (!e) return;
  if (e.kind === 'd') cd(pathOf(e));
  else if (e.kind === 'f') openViewer();
}
let parSeq = 0;
async function loadParent() {
  const seq = ++parSeq;
  if (S.cwd === '/') return V.parent.message('');
  try {
    const dir = dirname(S.cwd), r = await api('list', { path: dir });
    if (seq !== parSeq) return;
    const me = basename(S.cwd);
    const items = arrange(unpack(r.entries), { ...S.opts, hidden: true }).filter((e) => e.name === me || S.opts.hidden || arrange([e], S.opts).length);
    V.parent.set(items, items.findIndex((e) => e.name === me));
  } catch (e) { if (seq === parSeq) V.parent.message(e.message, true); }
}

// ---------- rendering ----------
function render() {
  for (const id of ['parent', 'current', 'preview']) $(id).hidden = S.grid;
  $('grid').hidden = !S.grid;
  const v = main();
  if (S.error) v.message(S.error, true);
  else if (!S.view.length) v.message(S.filter ? 'nothing matches the filter' : S.all.length ? 'only hidden files (zh shows them)' : 'empty');
  else v.set(S.view, S.cur);
  (S.grid ? V.current : V.grid).clear();
  bars();
  if (!S.grid) preview(); else stopPreview();
}
let flash;
function status(t) { $('stat-l').textContent = t; }
function notify(t) { clearTimeout(flash); status(t); flash = setTimeout(bars, 2500); }
function bars() {
  const e = sel(), h = $('crumbs');
  h.replaceChildren();
  if (S.info) h.append(el('span', 'user', `${S.info.user}@${S.info.host}`));
  const root = el('a', '', '/'); root.onclick = () => cd('/'); h.append(root);
  let p = '';
  for (const part of S.cwd.split('/').filter(Boolean)) {
    p += '/' + part;
    const to = p, a = el('a', '', show(part));
    a.onclick = () => cd(to);
    h.append(a, '/');
  }
  if (e) h.append(el('span', 'file', show(e.name)));
  document.title = (show(basename(S.cwd)) || '/') + ' · web-ranger';
  status(e ? `${e.kind === 'f' ? human(e.size) : e.kind === 'd' ? 'directory' : e.kind === 'b' ? 'broken link' : 'special'}  ${e.mtime ? new Date(e.mtime).toLocaleString() : ''}${e.link ? '  → ' + show(e.link) : ''}` : '');
  const o = S.opts;
  $('stat-r').textContent = [S.filter && `filter:${S.filter}`, o.hidden && 'hidden', (o.sort !== 'natural' || o.reverse) && `sort:${o.sort}${o.reverse ? '↑' : ''}`,
    S.view.length ? `${S.cur + 1}/${S.view.length}` : '0/0', '? help'].filter(Boolean).join('   ');
}

// ---------- preview ----------
let pvTimer, pvAbort;
function stopMedia(box) { for (const m of box.querySelectorAll('video,audio,img')) { if (m.pause) m.pause(); if (m.pause || !m.complete) { m.removeAttribute('src'); m.load?.(); } } }
function stopPreview() { clearTimeout(pvTimer); pvAbort?.abort(); V.dir.clear(); stopMedia($('preview')); $('preview').replaceChildren(); }
function preview() {
  clearTimeout(pvTimer);
  pvAbort?.abort();
  pvTimer = setTimeout(doPreview, 60);
}
async function doPreview() {
  const box = $('preview'), e = sel(), ac = (pvAbort = new AbortController());
  V.dir.clear(); V.dir.items = []; stopMedia(box);
  box.scrollTop = 0;
  if (!e || S.error) return box.replaceChildren();
  const p = pathOf(e);
  const put = (...n) => { if (!ac.signal.aborted) { stopMedia(box); box.replaceChildren(...n); } };
  try {
    if (e.kind === 'd') {
      const r = await api('list', { path: p, limit: 300 }, ac.signal);
      const items = arrange(unpack(r.entries), S.opts);
      if (ac.signal.aborted) return;
      if (items.length) {
        V.dir.set(items);
        if (r.partial) V.dir.spacer.after(el('div', 'msg', `… ${r.total} entries in total`));
      } else V.dir.message('empty');
    } else if (e.kind !== 'f') put(el('div', 'msg', e.kind === 'b' ? `broken link → ${show(e.link)}` : 'special file (fifo, socket or device)'));
    else put(...(await content(p, e, ac.signal, 1600)));
  } catch (x) { if (x.name !== 'AbortError') put(el('div', 'msg err', x.message)); }
}
function fit(...n) { const f = el('div', 'fit'); f.append(...n); return f; }
async function content(p, e, signal, w) {
  const t = typeOf(e.name), ext = extOf(e.name);
  if (t === 'image') {
    const img = el('img');
    img.src = ext === 'gif' ? rawURL(p, e) : thumbURL(p, e, w);
    img.onerror = () => { if (img.hasAttribute('src')) img.replaceWith(el('div', 'msg err', 'cannot decode this image')); };
    return [fit(img)];
  }
  if (t === 'video') {
    const v = el('video');
    v.controls = true; v.preload = 'none'; v.poster = thumbURL(p, e, 1600); v.src = rawURL(p, e);
    const note = el('div', 'msg');
    v.onerror = () => { if (v.hasAttribute('src')) note.textContent = 'this browser cannot play the format; press D to download'; };
    return [fit(v, note)];
  }
  if (t === 'audio') { const a = el('audio'); a.controls = true; a.preload = 'metadata'; a.src = rawURL(p, e); return [fit(a)]; }
  if (t === 'pdf') {
    if (w < 2000) { const img = el('img'); img.src = thumbURL(p, e, w); img.onerror = () => img.replaceWith(el('div', 'msg', 'PDF: Enter to open')); return [fit(img)]; }
    const f = el('iframe'); f.src = rawURL(p, e); return [f];
  }
  const r = await api('text', { path: p }, signal);
  if (r.binary) {
    const b = Uint8Array.from(atob(r.head), (c) => c.charCodeAt(0));
    return [el('div', 'msg', `binary file, ${human(r.size)}. D downloads it.`), el('pre', '', hexdump(b))];
  }
  const pre = el('pre', S.wrap ? 'wrap' : ''), lang = ext || e.name.toLowerCase();
  if (r.text.length < 200000 && window.hljs?.getLanguage(lang)) pre.innerHTML = window.hljs.highlight(r.text, { language: lang, ignoreIllegals: true }).value; // hljs escapes its input
  else pre.textContent = r.text;
  return [pre, ...(r.truncated ? [el('div', 'msg', `… first 512 K of ${human(r.size)}`)] : []), ...(r.text ? [] : [el('div', 'msg', 'empty file')])];
}

// ---------- full-screen viewer ----------
let vAbort, show_ = null, Z = { k: 1, x: 0, y: 0 }, vImg = null;
function openViewer() { S.viewer = true; $('viewer').hidden = false; stopPreview(); drawViewer(); }
function closeViewer() {
  S.viewer = false; slideshow(false); vAbort?.abort();
  stopMedia($('stage')); $('stage').replaceChildren(); $('viewer').hidden = true; vImg = null;
  main().select(S.cur); bars(); if (!S.grid) preview();
}
/** Next/previous file. From an image, skip to the next image. */
function step(d) {
  const same = isImg(sel()) ? isImg : (e) => e.kind === 'f';
  for (let i = S.cur + d; i >= 0 && i < S.view.length; i += d) {
    if (same(S.view[i])) { S.cur = i; remember(); drawViewer(); return true; }
  }
  slideshow(false);
  return false;
}
const fullSize = () => (Math.max(innerWidth, innerHeight) * devicePixelRatio > 1700 ? 2560 : 1600);
const viewURL = (e) => (['gif', 'svg'].includes(extOf(e.name)) ? rawURL(pathOf(e), e) : thumbURL(pathOf(e), e, fullSize()));
const ahead = new Map();
function preload(dir) {
  const want = new Set();
  for (const d of [dir, 2 * dir, -dir]) { const e = S.view[S.cur + d]; if (e && isImg(e)) want.add(viewURL(e)); }
  for (const [u, im] of ahead) if (!want.has(u)) { if (!im.complete) im.removeAttribute('src'); ahead.delete(u); }
  for (const u of want) if (!ahead.has(u)) { const im = new Image(); im.src = u; ahead.set(u, im); }
}
let lastCur = 0;
async function drawViewer() {
  const e = sel(), st = $('stage'), ac = new AbortController();
  vAbort?.abort(); vAbort = ac;
  stopMedia(st); st.className = ''; vImg = null; Z = { k: 1, x: 0, y: 0 };
  $('viewer-l').textContent = show(e.name);
  const n = S.view.length;
  $('viewer-r').textContent = `${human(e.size)}   ${S.cur + 1}/${n}   ${isImg(e) ? 'h/l prev·next  +/- zoom  o original  space slideshow  ' : ''}q close`;
  if (isImg(e)) {
    // The grid-size thumbnail shows at once while the sharp version loads over it.
    const low = el('img', 'big'), img = el('img', 'big');
    low.src = thumbURL(pathOf(e), e, S.cell > 260 ? 512 : 256);
    low.onerror = () => low.remove();
    img.onload = () => { if (!ac.signal.aborted) { low.remove(); preload(S.cur >= lastCur ? 1 : -1); lastCur = S.cur; tick(); } };
    img.onerror = () => { if (!ac.signal.aborted && img.hasAttribute('src')) { st.replaceChildren(el('div', 'msg err', 'cannot decode this image')); tick(); } };
    img.draggable = low.draggable = false;
    img.src = viewURL(e);
    st.replaceChildren(low, img);
    vImg = img;
    return;
  }
  st.replaceChildren();
  try {
    const nodes = await content(pathOf(e), e, ac.signal, 2560);
    if (ac.signal.aborted) return;
    st.classList.toggle('scroll', !['video', 'audio', 'pdf'].includes(typeOf(e.name)));
    st.replaceChildren(...nodes);
    st.querySelector('video')?.play().catch(() => {});
    st.scrollTop = 0;
  } catch (x) { if (x.name !== 'AbortError') st.replaceChildren(el('div', 'msg err', x.message)); }
}
function zoom(f, cx = $('stage').clientWidth / 2, cy = $('stage').clientHeight / 2) {
  if (!vImg) return;
  const k = Math.max(1, Math.min(40, Z.k * f)), r = k / Z.k;
  Z = k === 1 ? { k: 1, x: 0, y: 0 } : { k, x: cx - (cx - Z.x) * r, y: cy - (cy - Z.y) * r };
  vImg.style.transform = `translate(${Z.x}px,${Z.y}px) scale(${Z.k})`;
  if (Z.k > 1.5) original();
}
/** Swap in the original pixels once they matter. */
function original() {
  const e = sel(), img = vImg;
  if (!img || img._orig || !NATIVE.has(extOf(e.name))) return;
  img._orig = true;
  const o = new Image();
  o.onload = () => { if (vImg === img) img.src = o.src; };
  o.src = rawURL(pathOf(e), e);
}
function oneToOne() {
  if (!vImg) return;
  if (Z.k > 1) return zoom(1 / Z.k);
  const img = vImg, o = new Image(), e = sel();
  o.onload = () => {
    if (vImg !== img) return;
    img.src = o.src; img._orig = true;
    const s = $('stage'), fitK = Math.min(s.clientWidth / o.naturalWidth, s.clientHeight / o.naturalHeight);
    zoom(1 / (fitK * devicePixelRatio));
  };
  o.onerror = () => notify('original not viewable in the browser');
  o.src = NATIVE.has(extOf(e.name)) ? rawURL(pathOf(e), e) : viewURL(e);
}
// Slideshow advances only after the current image has loaded, so it never outruns the tunnel.
function tick() { if (show_) { clearTimeout(show_.t); show_.t = setTimeout(() => step(1), 3000); } }
function slideshow(on) { if (show_) clearTimeout(show_.t); show_ = on ? { t: 0 } : null; if (on) tick(); }
const stage = $('stage');
stage.addEventListener('wheel', (ev) => {
  if (!vImg) return;
  ev.preventDefault();
  if (ev.ctrlKey || Z.k > 1) { const b = stage.getBoundingClientRect(); zoom(ev.deltaY < 0 ? 1.25 : 0.8, ev.clientX - b.left, ev.clientY - b.top); }
  else if (Math.abs(ev.deltaY) > 3 && ev.timeStamp - (stage._w ?? 0) > 90) { stage._w = ev.timeStamp; step(ev.deltaY > 0 ? 1 : -1); }
}, { passive: false });
let drag = null;
stage.addEventListener('pointerdown', (ev) => { if (vImg && ev.button === 0) { drag = { x: ev.clientX, y: ev.clientY, zx: Z.x, zy: Z.y, moved: false }; stage.setPointerCapture(ev.pointerId); } });
stage.addEventListener('pointermove', (ev) => {
  if (!drag) return;
  const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
  if (Math.hypot(dx, dy) > 4) drag.moved = true;
  if (Z.k > 1 && vImg) { Z.x = drag.zx + dx; Z.y = drag.zy + dy; vImg.style.transform = `translate(${Z.x}px,${Z.y}px) scale(${Z.k})`; }
});
stage.addEventListener('pointerup', (ev) => {
  if (drag && !drag.moved && Z.k === 1) step(ev.clientX < innerWidth / 3 ? -1 : 1);
  drag = null;
});
$('viewer-bar').onclick = closeViewer;

// ---------- prompt ----------
let P = null;
function prompt(label, value, { input, done, cancel }) {
  P = { input, done, cancel };
  $('prompt').hidden = false;
  $('prompt-label').textContent = label;
  const i = $('prompt-in'); i.value = value; i.focus(); i.select();
}
function endPrompt(ok) {
  const p = P; P = null;
  $('prompt').hidden = true; $('prompt-in').blur();
  if (ok) p?.done?.($('prompt-in').value); else p?.cancel?.();
}
$('prompt').onsubmit = (ev) => { ev.preventDefault(); endPrompt(true); };
$('prompt-in').oninput = () => P?.input?.($('prompt-in').value);
$('prompt-in').onkeydown = (ev) => { ev.stopPropagation(); if (ev.key === 'Escape') endPrompt(false); };
$('prompt-in').onblur = () => { if (P) endPrompt(false); };

function find(text, from, d = 1) {
  const t = text.toLowerCase(), n = S.view.length;
  for (let k = 0; k < n && t; k++) { const i = (((from + d * k) % n) + n) % n; if (S.view[i].name.toLowerCase().includes(t)) return i; }
  return -1;
}
function next(d) { const i = find(S.search, S.cur + d, d); if (i >= 0) move(i); else if (S.search) notify('no match'); }
function setFilter(v) { S.filter = v; rearrange(); }
async function goto(text) {
  const tries = pathCandidates(text, S.cwd, S.info.home);
  let why = 'not a path';
  for (const p of tries) {
    try {
      const dir = await api('list', { path: p, limit: 1 }).then(() => true, (e) => { if (e.message !== 'not a directory') throw e; return false; });
      if (dir) { leave(); await cd(p); return true; }
      // A file: open its directory with the cursor on it.
      const name = basename(p), up = dirname(p), r = await api('list', { path: up });
      if (!r.entries.some((e) => e[0] === name)) throw new ApiError('no such file or directory');
      leave();
      if (!arrange([{ name, kind: 'f' }], S.opts).length) { S.opts.hidden = true; store.set('opts', S.opts); }
      await cd(up, name);
      return true;
    } catch (e) { if (why === 'not a path') why = e.message; }
  }
  notify(tries.length ? `${show(tries[0])}: ${why}` : why);
  return false;
}
function leave() { S.filter = ''; if (S.viewer) closeViewer(); }
const box = $('pathbox');
async function gotoBox(text) {
  box.value = text;
  box.classList.remove('bad');
  if (await goto(text)) { box.value = ''; box.blur(); } else { box.classList.add('bad'); box.focus(); box.select(); }
}
box.onkeydown = (ev) => {
  ev.stopPropagation(); // typing here must not trigger shortcuts
  if (ev.key === 'Enter') { ev.preventDefault(); if (box.value.trim()) gotoBox(box.value); }
  if (ev.key === 'Escape') { box.value = ''; box.classList.remove('bad'); box.blur(); }
};
box.oninput = () => box.classList.remove('bad');
// Ctrl+V goes straight there, from the box (unless editing inside longer text) or anywhere else.
addEventListener('paste', (ev) => {
  const t = ev.target;
  if (P || (t instanceof HTMLInputElement && t !== box)) return;
  const all = box.selectionStart === 0 && box.selectionEnd === box.value.length;
  if (t === box && box.value && !all) return;
  const text = ev.clipboardData?.getData('text/plain') ?? '';
  if (!text.trim()) return;
  ev.preventDefault();
  gotoBox(text.trim());
});
async function copy(t) {
  try { await navigator.clipboard.writeText(t); notify('copied ' + t); } catch { prompt('copy:', t, {}); }
}
function download() {
  const e = sel();
  if (e?.kind !== 'f') return notify('only files can be downloaded');
  const a = el('a'); a.href = rawURL(pathOf(e)) + '&dl=1'; a.download = ''; document.body.append(a); a.click(); a.remove();
}

// ---------- keys ----------
const HELP = `  ssh-web-ranger  (read-only)

  h j k l / arrows   move; l or Enter opens, h goes up
  Backspace u        parent directory (also in grid)
  gg G  Ctrl-d/u  J/K  PgUp/PgDn   jump
  H L                history back / forward
  gh gr gs           home / root / start directory
  :  or Ctrl-V       go to path / paste a path
  m<key>  \`<key>     set / jump to bookmark

  v                  thumbnail grid on/off      +/-  thumbnail size
  i                  full-screen viewer
  / n N              search, next, previous
  f                  filter (Esc clears)
  zh                 hidden files               zw   wrap text
  on os om ot or     sort name/size/mtime/type, reverse
  yp yn yd           copy path / name / directory
  D                  download file              R    reload

  Viewer: h/l previous/next   +/-/wheel zoom   o 1:1   0 fit
          space slideshow     q/Esc close`;
const step_ = (n) => move(S.cur + n);
const page = () => { const v = main(); return Math.max(1, Math.floor(v.box.clientHeight / v.height()) - 1) * v.cols; };
const sortBy = (k) => { if (k === 'reverse') S.opts.reverse = !S.opts.reverse; else S.opts.sort = k; store.set('opts', S.opts); rearrange(); loadParent(); };
const goGrid = () => { S.grid = !S.grid; store.set('grid', S.grid); render(); };
const cell = (f) => { if (!S.grid) return; S.cell = Math.round(Math.max(90, Math.min(500, S.cell * f))); store.set('cell', S.cell); render(); };
const vert = (d) => step_(d * main().cols);
const horiz = (d) => (S.grid ? step_(d) : d > 0 ? open() : up());
const KEYS = {
  j: () => vert(1), ArrowDown: () => vert(1), k: () => vert(-1), ArrowUp: () => vert(-1),
  l: () => horiz(1), ArrowRight: () => horiz(1), h: () => horiz(-1), ArrowLeft: () => horiz(-1),
  Enter: open, '-': () => (S.grid ? cell(1 / 1.2) : up()), Backspace: up, u: up, '+': () => cell(1.2), '=': () => cell(1.2),
  gg: () => move(0), Home: () => move(0), G: () => move(S.view.length - 1), End: () => move(S.view.length - 1),
  'C-d': () => step_(Math.ceil(page() / 2)), 'C-u': () => step_(-Math.ceil(page() / 2)), J: () => step_(Math.ceil(page() / 2)), K: () => step_(-Math.ceil(page() / 2)),
  PageDown: () => step_(page()), PageUp: () => step_(-page()), 'C-f': () => step_(page()), 'C-b': () => step_(-page()),
  H: () => history.back(), L: () => history.forward(),
  gh: () => cd(S.info.home), gr: () => cd('/'), 'g/': () => cd('/'), gs: () => cd(S.info.start), '~': () => cd(S.info.home),
  ':': () => prompt('cd', show(S.cwd) + '/', { done: goto }),
  v: goGrid, i: () => { if (sel()?.kind === 'f') openViewer(); },
  '/': () => { const at = S.cur; prompt('/', '', { input: (t) => { const i = find(t, at); move(i >= 0 ? i : at); }, done: (t) => { if (t) S.search = t; }, cancel: () => move(at) }); },
  n: () => next(1), N: () => next(-1),
  f: () => { const was = S.filter; prompt('filter:', was, { input: setFilter, done: () => {}, cancel: () => setFilter(was) }); },
  Escape: () => { if (S.filter) setFilter(''); },
  zh: () => { S.opts.hidden = !S.opts.hidden; store.set('opts', S.opts); rearrange(); loadParent(); },
  zw: () => { S.wrap = !S.wrap; store.set('wrap', S.wrap); preview(); },
  on: () => sortBy('natural'), os: () => sortBy('size'), om: () => sortBy('mtime'), ot: () => sortBy('type'), or: () => sortBy('reverse'),
  yp: () => sel() && copy(pathOf(sel())), yn: () => sel() && copy(sel().name), yd: () => copy(S.cwd),
  D: download, R: () => cd(S.cwd, sel()?.name), '?': () => { $('help').replaceChildren(el('div', '', HELP)); $('help').hidden = false; },
};
const scrollStage = (d) => { stage.scrollTop += d * 60; };
const VKEYS = {
  q: closeViewer, Escape: closeViewer, i: closeViewer, l: () => step(1), ArrowRight: () => step(1), h: () => step(-1), ArrowLeft: () => step(-1),
  j: () => (vImg ? step(1) : scrollStage(1)), ArrowDown: () => (vImg ? step(1) : scrollStage(1)), k: () => (vImg ? step(-1) : scrollStage(-1)), ArrowUp: () => (vImg ? step(-1) : scrollStage(-1)),
  '+': () => zoom(1.25), '=': () => zoom(1.25), '-': () => zoom(0.8), 0: () => zoom(1 / Z.k), o: oneToOne,
  ' ': () => { const v = stage.querySelector('video,audio'); if (v) v.paused ? v.play() : v.pause(); else if (vImg) { slideshow(!show_); } else stage.scrollTop += stage.clientHeight * 0.9; },
  PageDown: () => { stage.scrollTop += stage.clientHeight * 0.9; }, PageUp: () => { stage.scrollTop -= stage.clientHeight * 0.9; },
  D: download, yp: () => copy(pathOf(sel())),
};
let pend = '', pendT;
addEventListener('keydown', (ev) => {
  if (P || ev.altKey || ev.metaKey || ['Shift', 'Control', 'Alt', 'Meta'].includes(ev.key)) return;
  if (!$('help').hidden) { $('help').hidden = true; ev.preventDefault(); return; }
  const map = S.viewer ? VKEYS : KEYS;
  const k = ev.ctrlKey ? 'C-' + ev.key : ev.key;
  const was = pend; pend = ''; clearTimeout(pendT);
  if (!S.viewer && (was === 'm' || was === '`') && k.length === 1) {
    ev.preventDefault();
    if (was === 'm') { S.marks[k] = S.cwd; store.set('marks', S.marks); notify(`bookmark ${k} → ${show(S.cwd)}`); }
    else if (S.marks[k]) cd(S.marks[k]); else notify('no such bookmark');
    return;
  }
  const fn = map[was + k] ?? (was ? null : map[k]);
  if (fn) { ev.preventDefault(); fn(); return; }
  if (!was && !ev.ctrlKey && (k === 'm' || k === '`' || Object.keys(map).some((x) => x.length > 1 && x.length < 3 && x[0] === k))) {
    ev.preventDefault();
    pend = k; pendT = setTimeout(() => { pend = ''; bars(); }, 1500);
    if (!S.viewer) status(k === '`' ? 'bookmarks: ' + (Object.entries(S.marks).map(([a, b]) => `${a}=${show(b)}`).join('  ') || 'none') : k + '…');
  }
});
$('help').onclick = () => { $('help').hidden = true; };

// ---------- boot ----------
function hashPath() {
  try { const p = decodeURIComponent(location.hash.slice(1)); return p.startsWith('/') ? p : ''; } catch { return ''; }
}
addEventListener('popstate', () => { const p = hashPath(); if (S.viewer) closeViewer(); if (p && p !== S.cwd) cd(p, undefined, { push: false }); });
// Notice files appearing or disappearing without holding a connection open.
setInterval(async () => {
  if (document.hidden || S.viewer || S.loading || S.error || P) return;
  const at = S.cwd, seq = cdSeq;
  try { const r = await api('mtime', { path: at }); if (seq === cdSeq && !S.viewer && !P && r.mtime !== S.mtime) cd(at, sel()?.name); } catch { /* tunnel down; try again later */ }
}, 5000);

S.info = await api('info', {});
const first = hashPath() || S.info.start;
history.replaceState(null, '', '/#' + encodeURI(first).replace(/#/g, '%23'));
S.cwd = first;
await cd(first, undefined, { push: false });
