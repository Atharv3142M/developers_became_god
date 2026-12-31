import assert from 'node:assert/strict';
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

test('a lock whose pid now belongs to another process is replaced', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    // This process is alive, but it did not start when the lock says its owner did.
    const started = Date.now() - 24 * 60 * 60 * 1000;
    await writeFile(path, `${JSON.stringify({ pid: process.pid, host: hostname(), started, token: 'reused' })}\n`);
    const lock = await acquireLock(path, 'this project');
    assert.notEqual(JSON.parse(await readFile(path, 'utf8')).token, 'reused');
    await lock.release();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a lock whose owner really is this process is still refused', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    const started = Math.round(Date.now() - process.uptime() * 1000);
    await writeFile(path, `${JSON.stringify({ pid: process.pid, host: hostname(), started, token: 'mine' })}\n`);
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a lock from before start times were recorded is judged by its pid alone', async () => {
  const dir = await folder();
  try {
    const path = join(dir, 'apply.lock');
    await writeFile(path, `${JSON.stringify({ pid: process.pid, host: hostname(), token: 'old' })}\n`);
    await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
