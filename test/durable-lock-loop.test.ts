// Repeats the lock scenarios that failed on Windows in CI: a killed owner must
// be replaced, and a busy live owner must keep its lock, every time.
import assert from 'node:assert/strict';
import { waitForFirstBeat } from './support/heartbeat.ts';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { acquireLock } from '../src/fs/durable.ts';

const owner = fileURLToPath(new URL('./support/lock-owner.ts', import.meta.url));
const ROUNDS = 15;

test(`a killed owner is replaced in each of ${ROUNDS} rounds, though its pid is reused (macOS: refused, documented limit)`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-loop-'));
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const path = join(dir, `apply-${round}.lock`);
      assert.equal(spawnSync(process.execPath, [owner, 'exit', path]).status, 0);
      const body = JSON.parse(await readFile(path, 'utf8'));
      await writeFile(path, `${JSON.stringify({ ...body, pid: process.pid, host: hostname() })}\n`);
      if (process.platform === 'darwin') {
        // Documented limit: macOS cannot tell a refused endpoint from a busy one, so a
        // reused pid keeps the lock until someone deletes it. It must fail closed.
        await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/);
        continue;
      }
      const lock = await acquireLock(path, 'this project');
      await lock.release();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test(`a busy live owner keeps its lock in each of ${ROUNDS} rounds`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-loop-'));
  const { spawn } = await import('node:child_process');
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      const path = join(dir, `busy-${round}.lock`);
      const busy = spawn(process.execPath, [owner, 'busy', path, '800'], { stdio: 'pipe' });
      await new Promise((resolve) => busy.stdout.once('data', resolve));
      await waitForFirstBeat(path, busy);
      await assert.rejects(acquireLock(path, 'this project'), /Another process is using this project/, `round ${round}`);
      await new Promise((resolve) => busy.once('exit', resolve));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
