import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function loadToken(file) {
  try {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (t.length >= 32) {
      fs.chmodSync(file, 0o600);
      return t;
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const t = crypto.randomBytes(24).toString('base64url');
  fs.writeFileSync(file, t + '\n', { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return t;
}

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
export const sameToken = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

export function cookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return '';
}

// Stops DNS rebinding: a hostile page can point its own domain at 127.0.0.1, but
// then the Host header carries that domain. Any port is fine (ssh -L may remap it).
export const hostOk = (h) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(h ?? '');
