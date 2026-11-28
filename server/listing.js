import fs from 'node:fs/promises';
import { decodeName, encodePath } from './paths.js';

/** Run fn over items with at most n in flight. */
async function pool(items, n, fn) {
  let i = 0;
  const worker = async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

// Entry row: [name, kind, size, mtimeMs, linkTarget|0]
// kind: d directory, f file, o other (fifo/socket/device), b broken link
export async function list(dir, limit = Infinity) {
  const enc = encodePath(dir);
  const st = await fs.stat(enc);
  const raw = await fs.readdir(enc, { encoding: 'buffer', withFileTypes: true });
  const total = raw.length;
  let names = raw;
  if (total > limit) {
    // Previews only need a screenful; put directories first before cutting.
    names = raw.map((d) => [d.isDirectory() ? 0 : 1, d.name.toString('latin1').toLowerCase(), d])
      .sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1)).slice(0, limit).map((x) => x[2]);
  }
  const base = Buffer.from(dir === '/' ? '/' : dir + '/', 'utf8');
  const prefix = Buffer.isBuffer(enc) ? Buffer.concat([enc, Buffer.from('/')]) : base;
  const rows = new Array(names.length);
  await pool(names, 64, async (d, k) => {
    const full = Buffer.concat([prefix, d.name]);
    let kind = d.isDirectory() ? 'd' : d.isFile() ? 'f' : 'o', size = 0, mtime = 0, link = 0;
    try {
      if (d.isSymbolicLink()) {
        link = decodeName(await fs.readlink(full, { encoding: 'buffer' }));
        kind = 'b';
      }
      const s = await fs.stat(full);
      kind = s.isDirectory() ? 'd' : s.isFile() ? 'f' : 'o';
      size = s.size;
      mtime = Math.round(s.mtimeMs);
    } catch { /* broken link, or removed while listing: show what we know */ }
    rows[k] = [decodeName(d.name), kind, size, mtime, link];
  });
  return { path: dir, mtime: st.mtimeMs, total, partial: total > limit, entries: rows };
}
