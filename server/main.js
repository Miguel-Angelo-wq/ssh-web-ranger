import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { cookie, hostOk, loadToken, sameToken } from './auth.js';
import { list } from './listing.js';
import { cleanPath, encodePath } from './paths.js';
import { SIZES, Thumbs } from './thumbs.js';
import { mimeOf } from './types.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = process.env;
const PORT = Number(env.WEB_RANGER_PORT ?? 8390);
const CONF = env.WEB_RANGER_CONFIG ?? path.join(os.homedir(), '.config/ssh-web-ranger');
const CACHE = env.WEB_RANGER_CACHE ?? path.join(ROOT, '.cache/thumbs');
const MAX_CACHE = Number(env.WEB_RANGER_CACHE_MB ?? 2048) * 1e6;
const START = env.WEB_RANGER_START ?? os.homedir();
const TEXT_MAX = 512 * 1024;

const token = loadToken(path.join(CONF, 'token'));
const COOKIE = `webranger_${PORT}`; // cookies ignore ports, so make the name unique
const thumbs = new Thumbs({ dir: CACHE, maxBytes: MAX_CACHE });
await thumbs.init();

const err = (status, msg) => Object.assign(new Error(msg), { status });

const hljs = path.join(ROOT, 'node_modules/@highlightjs/cdn-assets');
const STATIC = {
  '/': ['public/index.html', 'text/html; charset=utf-8'],
  '/app.js': ['public/app.js', 'text/javascript; charset=utf-8'],
  '/lib.js': ['public/lib.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['public/style.css', 'text/css; charset=utf-8'],
  '/hljs.js': [path.join(hljs, 'highlight.min.js'), 'text/javascript; charset=utf-8'],
};
const CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
  + "media-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";

function send(req, res, body, type, headers = {}) {
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const h = { 'content-type': type, 'cache-control': 'no-store', ...headers };
  const done = (b) => { res.writeHead(200, { ...h, 'content-length': b.length }); res.end(b); };
  if (buf.length > 1400 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
    zlib.gzip(buf, { level: 4 }, (e, z) => {
      if (e) return done(buf);
      h['content-encoding'] = 'gzip';
      done(z);
    });
  } else done(buf);
}
const json = (req, res, o) => send(req, res, JSON.stringify(o), 'application/json; charset=utf-8');

/** Open a regular file only. O_NONBLOCK so a FIFO cannot hang us between the check and the open. */
async function openFile(p) {
  const enc = encodePath(p);
  if (!(await fsp.stat(enc)).isFile()) throw err(415, 'not a regular file');
  const fh = await fsp.open(enc, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const st = await fh.stat();
  if (!st.isFile()) { await fh.close(); throw err(415, 'not a regular file'); }
  return { fh, st };
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  let a, b;
  if (!m[1]) { a = Math.max(0, size - Number(m[2])); b = size - 1; if (!Number(m[2])) return false; }
  else { a = Number(m[1]); b = m[2] ? Math.min(Number(m[2]), size - 1) : size - 1; }
  return a > b || a >= size ? false : [a, b];
}

async function raw(req, res, p, download) {
  const { fh, st } = await openFile(p);
  try {
    const type = mimeOf(p);
    const etag = `"${st.ino.toString(36)}-${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    const h = {
      'content-type': type, 'cache-control': 'private, no-cache', etag, 'accept-ranges': 'bytes',
      'last-modified': st.mtime.toUTCString(),
    };
    // SVG opened directly could run scripts as this origin. (Chrome's PDF viewer
    // breaks under a sandbox and PDF scripts cannot reach the origin anyway.)
    h['content-security-policy'] = type === 'application/pdf' ? "frame-ancestors 'self'" : "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    if (download) {
      const name = path.posix.basename(p).replace(/[\uf780-\uf7ff]/g, '_').toWellFormed();
      const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, '_');
      const ext = encodeURIComponent(name).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      h['content-disposition'] = `attachment; filename="${ascii}"; filename*=UTF-8''${ext}`;
    }
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); res.end(); return await fh.close(); }
    const ir = req.headers['if-range'];
    const range = st.size && (!ir || ir === etag) ? parseRange(req.headers.range, st.size) : null;
    if (range === false) {
      res.writeHead(416, { 'content-range': `bytes */${st.size}` }); res.end();
      return await fh.close();
    }
    const opts = { autoClose: true, highWaterMark: 256 * 1024 };
    if (range) {
      [opts.start, opts.end] = range;
      h['content-range'] = `bytes ${range[0]}-${range[1]}/${st.size}`;
      h['content-length'] = range[1] - range[0] + 1;
    } else if (st.size) {
      // Never send more than promised if the file (a log) grows meanwhile.
      opts.start = 0; opts.end = st.size - 1;
      h['content-length'] = st.size;
    } // size 0: empty, or /proc-style; stream until EOF
    res.writeHead(range ? 206 : 200, h);
    if (req.method === 'HEAD') { res.end(); return await fh.close(); }
    pipeline(fh.createReadStream(opts), res, () => {});
  } catch (e) { await fh.close().catch(() => {}); throw e; }
}

async function text(req, res, p) {
  const { fh, st } = await openFile(p);
  try {
    const buf = Buffer.alloc(TEXT_MAX);
    let n = 0;
    while (n < TEXT_MAX) {
      const { bytesRead } = await fh.read(buf, n, TEXT_MAX - n, n);
      if (!bytesRead) break;
      n += bytesRead;
    }
    let b = buf.subarray(0, n);
    const truncated = st.size > n;
    const utf16 = n >= 2 && b[0] === 0xff && b[1] === 0xfe;
    if (!utf16 && b.subarray(0, 8192).includes(0)) {
      return json(req, res, { binary: true, size: st.size, head: b.subarray(0, 2048).toString('base64') });
    }
    let t;
    if (utf16) t = new TextDecoder('utf-16le').decode(b);
    else {
      // stream:true ignores a character cut in half at the end of the window
      try { t = new TextDecoder('utf-8', { fatal: true }).decode(b, { stream: truncated }); }
      catch { t = new TextDecoder('windows-1252').decode(b); }
    }
    json(req, res, { binary: false, size: st.size, truncated, text: t });
  } finally { await fh.close(); }
}

async function thumb(req, res, p, w) {
  if (!SIZES.includes(w)) throw err(400, 'bad size');
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const { file, etag: key } = await thumbs.get(p, w, ac.signal);
  const etag = `"${key}"`;
  // The client versions thumbnail URLs with mtime+size, so they never go stale.
  const h = { 'content-type': 'image/webp', 'cache-control': 'private, max-age=604800, immutable', etag };
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
  const b = await fsp.readFile(file);
  res.writeHead(200, { ...h, 'content-length': b.length });
  res.end(b);
}

const loginPage = (why) => `<!doctype html><meta charset=utf-8><title>web-ranger</title>
<body style="background:#111;color:#ccc;font:15px monospace;padding:3em"><p style="color:#f99">${why}</p>
<p>On the server run <b style="color:#8f8">bin/web-ranger url</b> and paste the link (or just the token) here:</p>
<form action="/" method="get"><input name="token" type="password" autofocus autocomplete="off" style="width:34em;max-width:100%;font:inherit;padding:6px"> <button style="font:inherit;padding:6px 14px">Enter</button></form>`;
/** Accept the token or the whole link, with whitespace picked up while copying. */
const extractToken = (v) => v.replace(/\s+/g, '').replace(/^.*token=/, '');

async function handle(req, res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  if (!hostOk(req.headers.host)) throw err(403, 'bad host');
  if (req.method !== 'GET' && req.method !== 'HEAD') throw err(405, 'read-only');
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/ping') return send(req, res, 'web-ranger', 'text/plain');

  const given = url.searchParams.get('token');
  if (url.pathname === '/' && given !== null && sameToken(extractToken(given), token)) {
    res.writeHead(302, {
      location: '/?in=1', 'cache-control': 'no-store',
      'set-cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=31536000`,
    });
    return res.end();
  }
  if (!sameToken(cookie(req, COOKIE), token)) {
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(loginPage(
      given !== null ? 'That token is not correct. It may have been cut off when copied.'
        : url.searchParams.has('in') ? 'The token was right, but this browser did not keep the login cookie. Allow cookies for this address.'
          : 'This address has no login yet (no token in the link).'));
  }

  const st = STATIC[url.pathname];
  if (st) {
    return send(req, res, await fsp.readFile(path.resolve(ROOT, st[0])), st[1],
      { 'cache-control': 'no-cache', 'content-security-policy': CSP });
  }
  if (url.pathname === '/api/info') {
    return json(req, res, { home: os.homedir(), start: START, user: os.userInfo().username, host: os.hostname() });
  }
  const p = cleanPath(url.searchParams.get('path'));
  switch (url.pathname) {
    case '/api/list': return json(req, res, await list(p, Number(url.searchParams.get('limit')) || Infinity));
    case '/api/mtime': return json(req, res, { mtime: (await fsp.stat(encodePath(p))).mtimeMs });
    case '/api/text': return text(req, res, p);
    case '/api/raw': return raw(req, res, p, url.searchParams.has('dl'));
    case '/api/thumb': return thumb(req, res, p, Number(url.searchParams.get('w')));
  }
  throw err(404, 'not found');
}

const CODES = { ENOENT: [404, 'no such file or directory'], EACCES: [403, 'permission denied'], EPERM: [403, 'permission denied'], ENOTDIR: [400, 'not a directory'], ELOOP: [400, 'too many symlinks'] };
const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => {
    const [status, msg] = CODES[e.code] ?? [e.status ?? 500, e.status ? e.message : 'server error'];
    if (status === 500) console.error(req.method, new URL(req.url, 'http://x').pathname, e);
    if (res.headersSent || res.destroyed) return res.destroy();
    res.writeHead(status === 499 ? 503 : status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: msg }));
  });
});
server.keepAliveTimeout = 60000;
server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `port ${PORT} is already in use` : e); process.exit(1); });
// Loopback only: the SSH tunnel is the way in.
server.listen(PORT, '127.0.0.1', () => console.log(`listening on 127.0.0.1:${PORT}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(); server.closeAllConnections(); process.exit(0); });
