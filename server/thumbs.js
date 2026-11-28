import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { encodePath } from './paths.js';
import { extOf } from './types.js';

sharp.concurrency(1); // parallelism comes from the job queue instead
sharp.cache(false);

export const SIZES = [256, 512, 1600, 2560];
const VIDEO = new Set('mp4 m4v webm mov mkv avi ogv wmv flv mpg mpeg ts 3gp'.split(' '));
const HEIC = new Set(['heic', 'heif']);

const fail = (status, msg) => Object.assign(new Error(msg), { status });

function run(cmd, args, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout, killSignal: 'SIGKILL' });
    const out = [];
    p.stdout.on('data', (b) => out.push(b));
    p.on('error', reject);
    p.on('close', (c) => {
      const b = Buffer.concat(out);
      c === 0 && b.length ? resolve(b) : reject(fail(415, `${cmd} could not read this file`));
    });
  });
}

export class Thumbs {
  #queue = []; #active = 0; #inflight = new Map(); #written = 0; #sweeping = false;

  constructor({ dir, maxBytes, jobs = Math.max(2, Math.min(12, os.availableParallelism() >> 1)) }) {
    this.dir = dir; this.maxBytes = maxBytes; this.jobs = jobs;
  }

  async init() {
    await fs.mkdir(this.dir, { recursive: true, mode: 0o700 });
    await fs.chmod(this.dir, 0o700);
    this.sweep();
  }

  /**
   * Path of a cached webp. Jobs run newest-first, since that is what is on screen,
   * and a queued job is dropped once every request waiting for it has gone away.
   */
  async get(file, width, signal) {
    const enc = encodePath(file);
    const st = await fs.stat(enc);
    if (!st.isFile()) throw fail(415, 'not a regular file');
    const key = crypto.createHash('sha1')
      .update(`${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${width}\0`).update(enc).digest('hex');
    const out = path.join(this.dir, key.slice(0, 2), key + '.webp');
    try {
      const c = await fs.stat(out);
      if (Date.now() - c.mtimeMs > 86400e3) { const n = new Date(); fs.utimes(out, n, n).catch(() => {}); }
      return { file: out, etag: key };
    } catch { /* not cached */ }

    let job = this.#inflight.get(key);
    if (!job) {
      job = { key, waiters: 0, started: false };
      job.promise = new Promise((res, rej) => { job.res = res; job.rej = rej; });
      job.promise.catch(() => {});
      job.work = () => this.#make(enc, file, width, out);
      this.#inflight.set(key, job);
      this.#queue.push(job);
    }
    job.waiters++;
    signal?.addEventListener('abort', () => {
      if (--job.waiters <= 0 && !job.started) {
        const i = this.#queue.indexOf(job);
        if (i >= 0) this.#queue.splice(i, 1);
        this.#inflight.delete(key);
        job.rej(fail(499, 'cancelled'));
      }
    }, { once: true });
    this.#pump();
    await job.promise;
    return { file: out, etag: key };
  }

  #pump() {
    while (this.#active < this.jobs && this.#queue.length) {
      const job = this.#queue.pop();
      job.started = true;
      this.#active++;
      job.work().then(job.res, job.rej).finally(() => {
        this.#active--;
        this.#inflight.delete(job.key);
        this.#pump();
      });
    }
  }

  async #make(enc, name, width, out) {
    // Tools receive /proc/<pid>/fd/N: it works for any byte sequence in the name and
    // cannot be mistaken for an option, protocol or format prefix.
    const fh = await fs.open(enc, constants.O_RDONLY | constants.O_NONBLOCK);
    let data;
    try {
      if (!(await fh.stat()).isFile()) throw fail(415, 'not a regular file');
      const p = `/proc/${process.pid}/fd/${fh.fd}`;
      const ext = extOf(name);
      const webp = (src) => sharp(src, { failOn: 'none', density: ext === 'svg' ? 144 : undefined })
        .rotate()
        .resize(width, width, { fit: 'inside', withoutEnlargement: ext !== 'svg' })
        .webp({ quality: width <= 512 ? 72 : 82, effort: 2 }).toBuffer();
      const frame = (...seek) => run('ffmpeg', ['-v', 'error', '-nostdin', '-protocol_whitelist', 'file',
        ...seek, '-i', p, '-frames:v', '1', '-vf', `scale='min(${width},iw)':-2`, '-f', 'image2pipe', '-c:v', 'png', '-']);
      if (VIDEO.has(ext)) {
        data = await webp(await frame('-ss', '2').catch(() => frame()));
      } else if (ext === 'pdf') {
        data = await webp(await run('pdftoppm', ['-png', '-f', '1', '-l', '1', '-scale-to', String(width), p]));
      } else {
        try { data = await webp(p); }
        catch {
          data = await webp(await (HEIC.has(ext)
            ? run('convert', [`heic:${p}[0]`, '-auto-orient', '-resize', `${width}x${width}>`, 'png:-'])
            : frame()));
        }
      }
    } catch (e) {
      throw e.status ? e : fail(415, e.message);
    } finally {
      await fh.close();
    }
    await fs.mkdir(path.dirname(out), { recursive: true, mode: 0o700 });
    const tmp = `${out}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    await fs.writeFile(tmp, data, { mode: 0o600 });
    await fs.rename(tmp, out);
    this.#written += data.length;
    if (this.#written > this.maxBytes / 10) this.sweep();
  }

  /** Drop least recently used thumbnails down to 80% once the cap is exceeded. */
  async sweep() {
    if (this.#sweeping) return;
    this.#sweeping = true;
    this.#written = 0;
    try {
      const all = [];
      let total = 0;
      for (const d of await fs.readdir(this.dir)) {
        if (!/^[0-9a-f]{2}$/.test(d)) continue;
        for (const f of await fs.readdir(path.join(this.dir, d))) {
          if (!/^[0-9a-f]{40}\.webp(\.[0-9a-f]+\.tmp)?$/.test(f)) continue;
          const p = path.join(this.dir, d, f);
          const s = await fs.stat(p).catch(() => null);
          if (!s) continue;
          if (f.endsWith('.tmp')) { if (Date.now() - s.mtimeMs > 3600e3) await fs.rm(p, { force: true }); continue; }
          all.push([s.mtimeMs, s.size, p]);
          total += s.size;
        }
      }
      if (total > this.maxBytes) {
        all.sort((a, b) => a[0] - b[0]);
        for (const [, size, p] of all) {
          if (total <= this.maxBytes * 0.8) break;
          await fs.rm(p, { force: true });
          total -= size;
        }
      }
    } catch (e) { console.error('cache sweep:', e.message); }
    finally { this.#sweeping = false; }
  }
}
