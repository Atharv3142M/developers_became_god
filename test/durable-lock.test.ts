import assert from 'node:assert/strict';
import { waitForFirstBeat } from './support/heartbeat.ts';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { acquireLock } from '../src/fs/durable.ts';

// A process that has exited: its pid is dead on this machine.
async function deadPid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.on('exit', resolve));
  assert.ok(child.pid);
  return child.pid;
}

async function folder(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dbg-lock-'));
}

test('a lock left by a dead process on this machine is replaced', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    await writeFile(path, `${JSON.stringify({ pid: await deadPid(), host: hostname(), token: 'old' })}\n`);
    const lock = await acquireLock(path, 'this project');
    assert.equal(JSON.parse(await readFile(path, 'utf8')).token === 'old', false);
    await lock.release();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a lock held by a live process is refused', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    await writeFile(path, `${JSON.stringify({ pid: process.pid, host: hostname(), token: 'mine' })}\n`);
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a busy lock tells the reader to wait and never to delete the lock file', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    await writeFile(path, `${JSON.stringify({ pid: process.pid, host: hostname(), token: 'mine' })}\n`);
    const error = await acquireLock(path, 'this project').then(
      () => assert.fail('a live lock must be refused'),
      (refused: unknown) => refused as Error,
    );
    assert.match(error.message, /Wait for it to finish, then try again/);
    assert.match(error.message, /Stale lock recovery/);
    assert.match(error.message, /https:\/\/github\.com\/Atharv3142M\/developers_became_god\/blob\/main\/docs\/project\.md#stale-lock-recovery/);
    assert.doesNotMatch(error.message, /If none is running/);
    assert.doesNotMatch(error.message, /delete .* and try again/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('on Windows a process that has just exited is judged once it is gone, not on the first refusal', async () => {
  const dir = await folder();
  const kill = process.kill;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  let calls = 0;
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    // The first two answers are "access denied" for a process that is ending, then it is gone.
    process.kill = ((pid: number, signal?: string | number) => {
      calls += 1;
      if (calls <= 2) throw Object.assign(new Error('access denied'), { code: 'EPERM' });
      return kill.call(process, pid, signal);
    }) as typeof process.kill;
    const path = join(dir, 'apply.lock');
    await writeFile(path, `${JSON.stringify({ pid: 999999999, host: hostname(), token: 'old' })}\n`);
    const lock = await acquireLock(path, 'this project');
    assert.ok(calls >= 3, 'the answer was asked again');
    await lock.release();
  } finally {
    process.kill = kill;
    if (platform) Object.defineProperty(process, 'platform', platform);
    await rm(dir, { recursive: true, force: true });
  }
});

test('on Windows a lock whose process stays refused is still not taken', async () => {
  const dir = await folder();
  const kill = process.kill;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    process.kill = (() => {
      throw Object.assign(new Error('access denied'), { code: 'EPERM' });
    }) as typeof process.kill;
    const path = join(dir, 'apply.lock');
    await writeFile(path, `${JSON.stringify({ pid: 4242, host: hostname(), token: 'other' })}\n`);
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
  } finally {
    process.kill = kill;
    if (platform) Object.defineProperty(process, 'platform', platform);
    await rm(dir, { recursive: true, force: true });
  }
});

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const owner = fileURLToPath(new URL('./support/lock-owner.ts', import.meta.url));

test('a lock whose owner died is replaced, even when its pid now belongs to a live process', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    // The owner acquires the lock and dies without releasing it.
    assert.equal(spawnSync(process.execPath, [owner, 'exit', path]).status, 0);
    // Make the lock name a pid that is alive right now: this test process.
    const body = JSON.parse(await readFile(path, 'utf8'));
    await writeFile(path, `${JSON.stringify({ ...body, pid: process.pid })}\n`);
    if (process.platform === 'darwin') {
      // Documented limit: on macOS a refusal is ambiguous, so a reused pid keeps the lock.
      await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
      return;
    }
    const lock = await acquireLock(path, 'this project');
    assert.notEqual(JSON.parse(await readFile(path, 'utf8')).token, body.token);
    await lock.release();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a lock whose owner is busy in synchronous code is never taken', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    const child = spawnSync(process.execPath, [owner, 'busy', path, '1500'], { encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await readFile(path, 'utf8').then(() => true, () => false), false);
    // Start a busy owner in the background, then try to take its lock while it is busy.
    const { spawn } = await import('node:child_process');
    const busy = spawn(process.execPath, [owner, 'busy', path, '2000'], { stdio: 'pipe' });
    await new Promise((resolve) => busy.stdout.once('data', resolve));
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
    await new Promise((resolve) => busy.once('exit', resolve));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('when the owner cannot listen, the lock says so and is judged by its pid', async () => {
  const dir = await folder();
  try {
    // A name inside a folder that does not exist cannot be listened on, on any platform.
    const path = join(dir, 'apply.lock');
    const lock = await acquireLock(path, 'this project', (token) => join(dir, 'missing', `${token}.sock`));
    assert.equal(JSON.parse(await readFile(path, 'utf8')).endpoint, null);
    await lock.release();
    // Such a lock is still refused while its pid is alive…
    await writeFile(path, `${JSON.stringify({ pid: process.pid, host: hostname(), token: 'x', endpoint: null })}\n`);
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
    // …and recovered once its pid is gone.
    await writeFile(path, `${JSON.stringify({ pid: await deadPid(), host: hostname(), token: 'x', endpoint: null })}\n`);
    const again = await acquireLock(path, 'this project');
    await again.release();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a dead owner whose pid now belongs to a process we may not signal is recovered by its endpoint', async () => {
  const dir = await folder();
  const realKill = process.kill;
  try {
    const path = join(dir, 'apply.lock');
    // A owner that is killed while holding the lock leaves its endpoint named, with nothing listening.
    const owner = join(import.meta.dirname, 'support', 'lock-owner.ts');
    const busy = spawn(process.execPath, [owner, 'busy', path, '60000'], { stdio: 'pipe' });
    await new Promise((resolve) => busy.stdout.once('data', resolve));
    const named = JSON.parse(await readFile(path, 'utf8')) as { pid: number; endpoint: string };
    busy.kill('SIGKILL');
    await new Promise((resolve) => busy.once('exit', resolve));
    const pid = named.pid;
    // Signalling the reused pid is refused, as it is for a process owned by someone else.
    process.kill = ((target: number, signal?: string | number) => {
      if (target === pid && signal === 0) throw Object.assign(new Error('denied'), { code: 'EPERM' });
      return realKill(target, signal);
    }) as typeof process.kill;
    if (process.platform === 'darwin') {
      // Documented limit: on macOS a refused endpoint is ambiguous, so the lock is kept.
      await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
      return;
    }
    const again = await acquireLock(path, 'this project');
    await again.release();
  } finally {
    process.kill = realKill;
    await rm(dir, { recursive: true, force: true });
  }
});

test('a lock file that holds null is refused as malformed, not as a crash', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    await writeFile(path, 'null\n');
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a live owner that is blocked, with a fresh heartbeat, keeps its lock against contenders', async () => {
  const dir = await folder();
  const { connect } = await import('node:net');
  const { existsSync } = await import('node:fs');
  const sockets: import('node:net').Socket[] = [];
  const owner = join(import.meta.dirname, 'support', 'lock-owner.ts');
  const path = join(dir, 'apply.lock');
  // The busy window outlasts every probe; the owner is killed at the end, so it cannot release early.
  const busy = spawn(process.execPath, [owner, 'busy', path, '120000'], { stdio: 'pipe' });
  const log: unknown[] = [];
  const state = async (label: string, token: string) => {
    const lockToken = (JSON.parse(await readFile(path, 'utf8')) as { token: string }).token;
    // The owner rewrites the heartbeat every 100 ms, so a read can catch it empty mid-write.
    // Read again until it holds a timestamp; an empty read must never look like an old beat.
    let beat = Number.NaN;
    for (let attempt = 0; attempt < 50 && !(beat > 0); attempt += 1) {
      // A missing file means the owner has not written its first beat yet; it counts as empty.
      beat = Number(await readFile(`${path}.heartbeat`, 'utf8').catch(() => ''));
      if (!(beat > 0)) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(beat > 0, `${label}: the heartbeat never held a timestamp`);
    return {
      label,
      at: Date.now(),
      ownerAlive: busy.exitCode === null && busy.signalCode === null,
      heartbeatAgeMs: Date.now() - beat,
      tokenHeld: lockToken === token,
      leftFileExists: existsSync(`${path}.left`),
    };
  };
  const failure = (message: string) => new Error(`${message}
${JSON.stringify(log, null, 1)}`);
  try {
    await new Promise((resolve) => busy.stdout.once('data', resolve));
    await waitForFirstBeat(path, busy);
    const { endpoint, token } = JSON.parse(await readFile(path, 'utf8')) as { endpoint: string; token: string };
    for (let round = 0; round < 4; round += 1) {
      const before = await state(`probe ${round} before`, token);
      log.push(before);
      assert.ok(
        before.ownerAlive && before.tokenHeld && !before.leftFileExists && before.heartbeatAgeMs < 1_000,
        failure(`probe ${round}: the owner must be alive and blocked before the probe`),
      );
      // Each probe opens 60 connections, keeps the ones that connect, and records each outcome.
      const outcomes = { connected: 0, timedOut: 0, ENOENT: 0, other: 0 };
      await Promise.all(
        Array.from({ length: 60 }, () => new Promise<void>((resolve) => {
          const socket = connect(endpoint);
          socket.once('connect', () => { outcomes.connected += 1; sockets.push(socket); resolve(); });
          socket.once('error', (error) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') outcomes.ENOENT += 1; else outcomes.other += 1;
            resolve();
          });
          socket.setTimeout(2_000, () => { outcomes.timedOut += 1; socket.destroy(); resolve(); });
        })),
      );
      log.push({ label: `probe ${round} outcomes`, at: Date.now(), outcomes });
      let contenderGotLock = false;
      try {
        await acquireLock(path, 'this project');
        contenderGotLock = true;
      } catch (error) {
        assert.match(
          String((error as Error).message),
          /Another process is using this project/,
          failure(`probe ${round}: unexpected error from the contender`),
        );
      }
      const after = await state(`probe ${round} after`, token);
      log.push(after);
      assert.equal(contenderGotLock, false, failure(`probe ${round}: a contender took the lock from a blocked owner`));
      assert.ok(
        after.ownerAlive && after.tokenHeld && !after.leftFileExists && after.heartbeatAgeMs < 1_000,
        failure(`probe ${round}: the owner must still be alive and blocked after the probe`),
      );
      if (process.platform === 'win32') {
        assert.equal(outcomes.ENOENT, 0, failure(`probe ${round}: ENOENT while busy: ${JSON.stringify(outcomes)}`));
      }
    }
    assert.equal(existsSync(`${path}.left`), false, failure('the owner left its busy loop before all probes were done'));
  } finally {
    for (const socket of sockets) socket.destroy();
    busy.kill();
    await new Promise((resolve) => busy.once('exit', resolve));
    await rm(dir, { recursive: true, force: true });
  }
});
