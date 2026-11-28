// Linux filenames are bytes, not text. Valid UTF-8 names are ordinary strings;
// for anything else, each high byte becomes a private-use char (U+F780..U+F7FF)
// so the name survives a JSON/URL round trip and can be turned back into bytes.
import { isUtf8 } from 'node:buffer';
import path from 'node:path';

export function decodeName(buf) {
  if (isUtf8(buf)) return buf.toString('utf8');
  let s = '';
  for (const b of buf) s += String.fromCharCode(b < 0x80 ? b : 0xf700 + b);
  return s;
}

/** String path from the client -> something fs accepts (string, or Buffer for non-UTF-8). */
export function encodePath(p) {
  if (!/[\uf780-\uf7ff]/.test(p)) return p;
  const parts = [];
  for (const ch of p) {
    const c = ch.codePointAt(0);
    parts.push(c >= 0xf780 && c <= 0xf7ff ? Buffer.from([c - 0xf700]) : Buffer.from(ch, 'utf8'));
  }
  return Buffer.concat(parts);
}

/** Validate and normalise a client-supplied path. */
export function cleanPath(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) {
    throw Object.assign(new Error('path must be absolute'), { status: 400 });
  }
  const n = path.posix.normalize(p);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}
