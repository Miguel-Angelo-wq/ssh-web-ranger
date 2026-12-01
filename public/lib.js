// Pure helpers (no DOM), shared with the tests.
const set = (s) => new Set(s.split(' '));
export const IMAGE = set('jpg jpeg jfif png gif webp avif svg bmp ico tif tiff heic heif tga ppm pgm jp2 psd');
export const VIDEO = set('mp4 m4v webm mov mkv avi ogv wmv flv mpg mpeg 3gp');
export const AUDIO = set('mp3 m4a ogg oga opus wav flac aac');
export const ARCH = set('zip tar gz tgz bz2 xz zst 7z rar deb rpm jar apk iso');
// Formats a browser can draw from the original file.
export const NATIVE = set('jpg jpeg jfif png gif webp avif svg bmp ico');

export const extOf = (n) => (/\.([^./]+)$/.exec(n)?.[1] ?? '').toLowerCase();
export function typeOf(name) {
  const e = extOf(name);
  return IMAGE.has(e) ? 'image' : VIDEO.has(e) ? 'video' : AUDIO.has(e) ? 'audio' : ARCH.has(e) ? 'arch' : e === 'pdf' ? 'pdf' : 'text';
}
// Same hidden_filter as ~/.config/ranger/rc.conf
export const HIDDEN = /^\.|\.(?:pyc|pyo|bak|swp)$|^lost\+found$|^__(py)?cache__$/;

// Collator is slow for 100k names; a padded key compared with < is ~10x faster.
export const naturalKey = (s) => {
  let k = s.toLowerCase();
  if (/[^\x00-\x7f]/.test(k)) k = k.normalize('NFD').replace(/[̀-ͯ]/g, '');
  return k.replace(/\d+/g, (d) => d.replace(/^0+(?=\d)/, '').padStart(16, '0'));
};
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byName = (a, b) => cmp(a.key, b.key) || cmp(a.name, b.name);
const SORTS = {
  natural: byName,
  size: (a, b) => b.size - a.size || byName(a, b),
  mtime: (a, b) => b.mtime - a.mtime || byName(a, b),
  type: (a, b) => cmp(extOf(a.name), extOf(b.name)) || byName(a, b),
};
export function arrange(entries, { sort = 'natural', reverse = false, hidden = false, filter = '' } = {}) {
  const f = filter.toLowerCase();
  const out = entries.filter((e) => (hidden || !HIDDEN.test(e.name)) && (!f || e.name.toLowerCase().includes(f)));
  const c = SORTS[sort], r = reverse ? -1 : 1;
  return out.sort((a, b) => (a.kind === 'd' ? 0 : 1) - (b.kind === 'd' ? 0 : 1) || r * c(a, b));
}
export function human(n) {
  if (n < 1024) return n + ' B';
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1023.95 && i < 4);
  return n.toFixed(n < 10 ? 2 : 1) + ' ' + 'KMGTP'[i];
}
export const join = (d, n) => (d === '/' ? '/' + n : d + '/' + n);
export const dirname = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
export const basename = (p) => p.slice(p.lastIndexOf('/') + 1);
// Bytes from non-UTF-8 names travel as U+F780..F7FF; show them as latin-1.
export const show = (s) => s.replace(/[-]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xf700));
export function hexdump(bytes) {
  const L = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const r = [...bytes.slice(i, i + 16)];
    L.push(i.toString(16).padStart(8, '0') + '  ' + r.map((b) => b.toString(16).padStart(2, '0')).join(' ').padEnd(47)
      + '  ' + r.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''));
  }
  return L.join('\n');
}

/** Absolute paths a pasted text may mean, likeliest first (the literal text wins). */
export function pathCandidates(text, cwd, home) {
  const line = text.split(/[\r\n]+/).map((s) => s.trim()).find(Boolean) ?? '';
  const forms = [line];
  const add = (s) => { if (s && !forms.includes(s)) forms.push(s); };
  const quoted = /^(['"`])(.*)\1$/.exec(line);
  if (quoted) add(quoted[2]);
  if (/^file:\/\//.test(line)) {
    try { add(decodeURIComponent(line.replace(/^file:\/\/[^/]*/, ''))); } catch { /* malformed escape */ }
  }
  add(/^[\w.-]+(?:@[\w.-]+)?:([/~].*)$/.exec(line)?.[1]); // scp style host:/path
  for (const f of [...forms]) if (f.includes('\\')) add(f.replace(/\\(.)/g, '$1')); // shell escapes
  for (const f of [...forms]) add(/^(.+?)(?::\d+){1,2}:?$/.exec(f)?.[1]); // file:line:col
  const out = [];
  for (let p of forms) {
    if (!p) continue;
    if (p === '~' || p.startsWith('~/')) p = home + p.slice(1);
    if (!p.startsWith('/')) p = join(cwd, p);
    const parts = [];
    for (const s of p.split('/')) { if (s === '..') parts.pop(); else if (s && s !== '.') parts.push(s); }
    p = '/' + parts.join('/');
    if (!out.includes(p)) out.push(p);
  }
  return out;
}
