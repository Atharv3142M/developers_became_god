// Small filesystem helpers shared by code that must survive a crash.

import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createServer, connect, type Server } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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
 * An exclusive lock file. The owner listens on a local endpoint named in the
 * lock, and keeps listening until it releases the lock. A contender asks that
 * endpoint instead of the process id, because a pid can be reused. Only a
 * definite "nobody is there" makes the lock stale: a refused connection on
 * Unix, or a missing pipe on Windows. Any other answer keeps the lock. A lock
 * without an endpoint, such as one from before this change, is judged by its pid.
 */
export async function acquireLock(
  path: string,
  what: string,
  // Tests pass a name that cannot be listened on, to check the endpoint-less lock.
  nameFor: (token: string) => string = endpointFor,
): Promise<Lock> {
  await mkdir(dirname(path), { recursive: true });
  const token = randomBytes(12).toString('hex');
  // Listening starts before the lock is visible, so no contender can see a lock without its endpoint.
  // When it can't listen, the lock says so (`endpoint: null`) and is judged by its pid alone.
  const endpoint = await listen(nameFor(token));
  const body = `${JSON.stringify({ pid: process.pid, host: hostname(), token, endpoint: endpoint?.path ?? null, started: startTicks(process.pid) })}\n`;
  try {
    // A lock can be released between our failed create and our read. Then there is
    // nothing to judge, so the create is tried again instead of refusing.
    for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt += 1) {
      if (await createExclusive(path, body)) return ownLock(path, body, endpoint);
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
      return ownLock(path, body, endpoint);
    }
    throw busy(path, what);
  } catch (error) {
    await endpoint?.close();
    throw error;
  }
}

const LOCK_ATTEMPTS = 50;

function ownLock(path: string, body: string, endpoint: Listener | null): Lock {
  return {
    async release() {
      if ((await readFile(path, 'utf8').catch(() => '')) === body) await rm(path, { force: true });
      await endpoint?.close();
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

interface Listener {
  path: string;
  close(): Promise<void>;
}

/** The name of an owner's endpoint: a named pipe on Windows, a socket file elsewhere. */
function endpointFor(token: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\dbg-lock-${token}` : join(tmpdir(), `dbg-lock-${token}.sock`);
}

/** Starts listening. Null when the endpoint can't be made, and the lock then falls back to its pid. */
function listen(path: string): Promise<Listener | null> {
  return new Promise((resolve) => {
    const server: Server = createServer((socket) => socket.destroy());
    server.once('error', () => resolve(null));
    server.listen(path, () => {
      server.unref();
      resolve({
        path,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            // Windows removes a pipe with its last handle; a socket file stays.
            if (process.platform !== 'win32') void rm(path, { force: true }).catch(() => undefined);
          }),
      });
    });
  });
}

/**
 * The process's start time in clock ticks since boot, from /proc. Ticks never move with the
 * wall clock. Null where /proc is not available, so the lock falls back to its endpoint.
 */
function startTicks(pid: number): number | null {
  if (process.platform !== 'linux') return null;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22 counts from 1 and the command name in field 2 may hold spaces, so split after ')'.
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ticks = Number(fields[19]);
    return Number.isSafeInteger(ticks) ? ticks : null;
  } catch {
    return null;
  }
}

/** The endpoint a lock names, but only if it is the name we generate for that lock's token. */
function endpointOf(text: string): string | null {
  try {
    const { endpoint, token } = JSON.parse(text) as { endpoint?: unknown; token?: unknown };
    if (typeof endpoint !== 'string' || typeof token !== 'string' || !/^[0-9a-f]{24}$/.test(token)) return null;
    return endpoint === endpointFor(token) ? endpoint : null;
  } catch {
    return null;
  }
}

/** Asks the owner's endpoint. Only a definite "nobody is there" counts as gone. */
function endpointGone(endpoint: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(endpoint);
    socket.setTimeout(5_000, () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
    socket.once('error', (error) => {
      const code = errno(error);
      // Linux: a refused socket has no listener. macOS: a full queue is refused too, so there
      // a refusal keeps the lock. Windows: ENOENT is not enough, because a pipe whose instances
      // are all busy can also fail to connect; the pipe must be absent from the namespace.
      // Windows: a pipe that answers, or refuses, proves nothing about its owner being gone.
      if (process.platform === 'win32') return resolve(false);
      if (process.platform === 'darwin') resolve(false);
      else resolve(code === 'ECONNREFUSED');
    });
  });
}


async function isStale(text: string): Promise<boolean> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return false;
  }
  if (typeof parsed !== 'object' || parsed === null) return false;
  const lock = parsed as { pid?: unknown; host?: unknown; endpoint?: unknown; started?: unknown };
  if (lock.host !== hostname()) return false;
  const pid = lock.pid;
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 0) return false;
  // A pid that is gone means the owner is gone, on every system.
  // Windows can refuse access to a process that has just exited, so that answer
  // is asked again for a moment. A process that is alive is never judged stale here.
  const attempts = process.platform === 'win32' ? 20 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      process.kill(pid, 0);
      break;
    } catch (error) {
      if (errno(error) === 'ESRCH') return true;
      // Any other error (EPERM: the pid now belongs to a process we may not signal) is not
      // proof that the owner is alive. The endpoint decides below.
      if (attempt >= attempts) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  // The pid answers. On Linux the owner's start time settles it: the same start time is the
  // same process, a different one is a reused pid. Anything unreadable keeps the lock.
  if (typeof lock.started === 'number') {
    const now = startTicks(pid);
    return now !== null && now !== lock.started;
  }
  // Otherwise the pid may be a new process with the same number. A lock that names its
  // endpoint asks that endpoint. A lock without one keeps its pid.
  if (typeof lock.endpoint !== 'string') return false;
  const endpoint = endpointOf(text);
  return endpoint !== null && endpointGone(endpoint);
}

function busy(path: string, what: string): ScanError {
  return new ScanError('conflict', `Another process is using ${what}. If none is running, delete ${path} and try again.`);
}
