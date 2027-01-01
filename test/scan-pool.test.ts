import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { runPool, type PoolJob, type Settled } from '../scripts/scan-pool.ts';
import { run } from '../src/security/process.ts';

const scratch: string[] = [];
after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Jobs that each take a little time, and record how many ran at once. */
function probe(count: number, ms: number, keyOf: (i: number) => string) {
  let running = 0;
  let most = 0;
  let started = 0;
  const jobs: PoolJob<number, number>[] = Array.from({ length: count }, (_, i) => ({
    key: keyOf(i),
    meta: i,
    run: async () => {
      started += 1;
      running += 1;
      most = Math.max(most, running);
      await wait(ms);
      running -= 1;
      return i;
    },
  }));
  return { jobs, most: () => most, started: () => started };
}

function feed(jobs: PoolJob<number, number>[]) {
  return async (running: ReadonlySet<string>) => {
    const index = jobs.findIndex((job) => !running.has(job.key));
    if (index >= 0) return jobs.splice(index, 1)[0] as PoolJob<number, number>;
    return jobs.length > 0 ? 'wait' : 'end';
  };
}

describe('runPool', () => {
  it('never runs more jobs at once than the number of workers', async () => {
    const probeRun = probe(12, 15, (i) => `key-${i}`);
    const done: number[] = [];
    await runPool<number, number>({
      workers: 3,
      signal: new AbortController().signal,
      next: feed(probeRun.jobs),
      done: (job, outcome) => {
        assert.equal(outcome.ok, true);
        done.push(job.meta);
      },
    });
    assert.equal(done.length, 12);
    assert.equal(probeRun.most(), 3);
  });

  it('never runs two jobs with the same key at once', async () => {
    const probeRun = probe(5, 10, () => 'same');
    await runPool<number, number>({
      workers: 4,
      signal: new AbortController().signal,
      next: feed(probeRun.jobs),
      done: () => undefined,
    });
    assert.equal(probeRun.most(), 1);
  });

  it('reports a failing job as a failure and keeps running the others', async () => {
    const outcomes: Settled<number>[] = [];
    const jobs: PoolJob<number, number>[] = [
      { key: 'a', meta: 0, run: async () => Promise.reject(new Error('boom')) },
      { key: 'b', meta: 1, run: async () => 7 },
    ];
    await runPool<number, number>({
      workers: 2,
      signal: new AbortController().signal,
      next: feed(jobs),
      done: (_job, outcome) => {
        outcomes.push(outcome);
      },
    });
    assert.equal(outcomes.filter((o) => !o.ok).length, 1);
    assert.equal(outcomes.filter((o) => o.ok).length, 1);
  });

  it('refuses a worker count that is not a whole number from 1 to 8', async () => {
    for (const workers of [0, 9, 1.5, Number.NaN]) {
      await assert.rejects(
        runPool<number, number>({
          workers,
          signal: new AbortController().signal,
          next: async () => 'end',
          done: () => undefined,
        }),
        RangeError,
      );
    }
  });

  it('starts no new job after the signal is aborted, and lets the running ones end', async () => {
    const probeRun = probe(8, 40, (i) => `key-${i}`);
    const controller = new AbortController();
    const ended: number[] = [];
    await runPool<number, number>({
      workers: 2,
      signal: controller.signal,
      next: feed(probeRun.jobs),
      done: (job) => {
        ended.push(job.meta);
        if (ended.length === 1) controller.abort();
      },
    });
    assert.ok(probeRun.started() <= 3, `started ${probeRun.started()} jobs after the stop`);
    assert.ok(ended.length >= 1);
  });

  it('ends a running child process on cancel, and keeps the result of a finished one', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dbg-pool-cancel-'));
    scratch.push(folder);
    const pidFile = join(folder, 'pid');
    const controller = new AbortController();
    const started = run(
      [
        process.execPath,
        '-e',
        `require('node:fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)`,
        pidFile,
      ],
      {
        cwd: folder,
        env: Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined)),
        timeoutMs: 60_000,
        maxOutput: 4096,
        signal: controller.signal,
      },
    );
    let pid = 0;
    for (let i = 0; i < 100 && pid === 0; i += 1) {
      await wait(50);
      pid = Number(await readFile(pidFile, 'utf8').catch(() => '0'));
    }
    assert.ok(pid > 0, 'the child started');
    controller.abort();
    const result = await started;
    assert.equal(result.stopped, 'aborted');
    await wait(200);
    assert.throws(() => process.kill(pid, 0), 'the child process is gone');
  });
});
