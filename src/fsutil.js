// File helpers: atomic writes, private permissions, durable appends, single-instance lock, path containment.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class FsGuardError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

/** Create `dir` with mode 0700 (or tighten it) and refuse if group/other can still access it. */
export function ensurePrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const mode = fs.statSync(dir).mode & 0o777;
  if (mode & 0o077) throw new FsGuardError('INSECURE_PERMS', `${path.basename(dir)} is ${mode.toString(8)}`);
  return dir;
}

/** @param {string} file */
export function assertPrivateFile(file) {
  const mode = fs.statSync(file).mode & 0o777;
  if (mode & 0o077) throw new FsGuardError('INSECURE_PERMS', `${path.basename(file)} is ${mode.toString(8)}`);
}

function fsyncDir(dir) {
  try {
    const fd = fs.openSync(dir, 'r');
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Some platforms do not allow fsync on directories; the rename is still atomic.
  }
}

/** Write via temp file + fsync + rename, so readers never see a half-written file. */
export function writeFileAtomic(file, data, mode = 0o600) {
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  fsyncDir(path.dirname(file));
}

export function writeJsonAtomic(file, value) {
  writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

/** @template T @param {string} file @param {T} fallback @returns {T} */
export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (/** @type {any} */ (e).code === 'ENOENT') return fallback;
    throw e;
  }
}

/** Append one line with O_APPEND and fsync before returning (used by the ledger). */
export function appendLineDurable(file, line) {
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.writeSync(fd, line.endsWith('\n') ? line : line + '\n');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return /** @type {any} */ (e).code === 'EPERM';
  }
}

/** Single-instance lock: one poller per token, otherwise Telegram answers 409 and updates get split. */
export function acquireLock(file) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return () => fs.rmSync(file, { force: true });
    } catch (e) {
      if (/** @type {any} */ (e).code !== 'EEXIST') throw e;
      const pid = Number(fs.readFileSync(file, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) {
        throw new FsGuardError('LOCKED', `another instance is running (pid ${pid})`);
      }
      fs.rmSync(file, { force: true }); // stale lock from a crashed process
    }
  }
  throw new FsGuardError('LOCKED', 'could not acquire lock');
}

/** Resolve `rel` under `root` and refuse anything that escapes it (../, absolute paths, symlinked parents). */
export function resolveInside(root, rel) {
  const base = path.resolve(root);
  const full = path.resolve(base, rel);
  if (full !== base && !full.startsWith(base + path.sep)) throw new FsGuardError('PATH_OUTSIDE', String(rel));
  let parent = path.dirname(full);
  while (parent.startsWith(base) && !fs.existsSync(parent)) parent = path.dirname(parent);
  if (fs.existsSync(parent)) {
    const real = fs.realpathSync(parent);
    const realBase = fs.realpathSync(base);
    if (real !== realBase && !real.startsWith(realBase + path.sep)) throw new FsGuardError('PATH_OUTSIDE', String(rel));
  }
  return full;
}

/** Short runtime dir for the Unix socket (sun_path is limited to ~104 bytes on macOS, 108 on Linux). */
export function pickRuntimeDir(preferred) {
  if (preferred && path.join(preferred, 'action.sock').length < 100) return ensurePrivateDir(preferred);
  return fs.mkdtempSync(path.join('/tmp', 'tg-agent-')); // mkdtemp creates 0700
}
