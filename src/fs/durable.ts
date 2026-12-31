// Small filesystem helpers shared by code that must survive a crash.

import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { hostname } from 'node:os';
import { dirname } from 'node:path';
import { ScanError } from '../scanner/errors.ts';

export function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** Makes a rename or create in `dir` durable. Windows cannot sync a directory. */
export async function syncDirectory(dir: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(dir, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Matches the temporary names `writeFileAtomic` can leave behind after a crash. */
export function isTemporaryFor(name: string, target: string): boolean {
  return name.startsWith(`${target}.`) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(target.length + 1));
}

/** Writes a sibling temporary file, syncs it, then renames it over `path`. */
export async function writeFileAtomic(path: string, data: string | Uint8Array, mode = 0o666): Promise<void> {
  const temporary = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    const handle = await open(temporary, 'wx', mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await syncDirectory(dirname(path));
}

export interface Lock {
  release(): Promise<void>;
}

/**
 * An exclusive lock file. A lock whose process is gone from this machine is
 * replaced. Any other existing lock is refused, and the error names the file.
 */
export async function acquireLock(path: string, what: string): Promise<Lock> {
  await mkdir(dirname(path), { recursive: true });
  const token = randomBytes(12).toString('hex');
  // A pid can be reused, so the lock also records when its owner started.
  const started = Math.round(Date.now() - process.uptime() * 1000);
  const body = `${JSON.stringify({ pid: process.pid, host: hostname(), started, token })}\n`;
  // A lock can be released between our failed create and our read. Then there is
  // nothing to judge, so the create is tried again instead of refusing.
  for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt += 1) {
    if (await createExclusive(path, body)) return ownLock(path, body);
    const held = await readHeld(path, what);
    if (held === null) continue;
    if (!(await isStale(held))) throw busy(path, what);
    // Only one process may replace a stale lock, and only the one it judged stale.
    const takeover = `${path}.takeover`;
    if (!(await createExclusive(takeover, body))) throw busy(takeover, what);
    try {
      if ((await readHeld(path, what)) !== held) throw busy(path, what);
      await writeFileAtomic(path, body);
    } finally {
      await rm(takeover, { force: true });
    }
    return ownLock(path, body);
  }
  throw busy(path, what);
}

const LOCK_ATTEMPTS = 50;

function ownLock(path: string, body: string): Lock {
  return {
    async release() {
      if ((await readFile(path, 'utf8').catch(() => '')) === body) await rm(path, { force: true });
    },
  };
}

/**
 * The text of a lock file. Null when it is gone. Windows refuses to read a file
 * for a moment while another process is writing or deleting it, so that is
 * asked again. Any other failure refuses, instead of reading as an empty lock.
 */
async function readHeld(path: string, what: string): Promise<string | null> {
  const attempts = process.platform === 'win32' ? 20 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      if (errno(error) === 'ENOENT') return null;
      if (attempt >= attempts) throw busy(path, what);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function createExclusive(path: string, body: string): Promise<boolean> {
  try {
    const handle = await open(path, 'wx');
    try {
      await handle.writeFile(body);
    } finally {
      await handle.close();
    }
    return true;
  } catch (error) {
    if (errno(error) === 'EEXIST') return false;
    throw error;
  }
}

async function isStale(text: string): Promise<boolean> {
  let pid: unknown;
  let host: unknown;
  let started: unknown;
  try {
    ({ pid, host, started } = JSON.parse(text) as { pid: unknown; host: unknown; started?: unknown });
  } catch {
    return false;
  }
  if (host !== hostname() || typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  // Windows can refuse access to a process that has just exited, so that answer
  // is asked again for a moment. A process that is alive stays alive, so it is
  // never judged stale. Elsewhere the first answer is final.
  const attempts = process.platform === 'win32' ? 20 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      process.kill(pid, 0);
      break;
    } catch (error) {
      if (errno(error) === 'ESRCH') return true;
      if (attempt >= attempts) return false;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  // The pid answers. It may belong to a new process that reused the number of
  // the dead owner. Then its start time is far from the one the lock recorded.
  if (typeof started !== 'number' || !Number.isFinite(started)) return false;
  const actual = await processStart(pid);
  return actual !== null && Math.abs(actual - started) > START_TOLERANCE_MS;
}

/** How far apart two start times of the same process can be, in ms. */
const START_TOLERANCE_MS = 2_000;

/**
 * When a process started, in epoch ms, or null when this machine can't say.
 * Only Linux can say, from /proc. Elsewhere the answer is null, and the lock is
 * then treated as live, as before. Only a pid that answers to a signal gets here.
 */
async function processStart(pid: number): Promise<number | null> {
  try {
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8');
      // Field 22 is the start in clock ticks since boot. Fields after the name start at 3.
      const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
      const boot = Number(/^btime (\d+)$/m.exec(await readFile('/proc/stat', 'utf8'))?.[1]);
      if (!Number.isFinite(ticks) || !Number.isFinite(boot)) return null;
      // The kernel counts 100 ticks a second on every Linux that Node runs on in practice.
      return boot * 1000 + (ticks * 1000) / 100;
    }
  } catch {
    return null;
  }
  // Windows and macOS need a program to ask, and this module may not start one.
  return null;
}

function busy(path: string, what: string): ScanError {
  return new ScanError('conflict', `Another process is using ${what}. If none is running, delete ${path} and try again.`);
}
