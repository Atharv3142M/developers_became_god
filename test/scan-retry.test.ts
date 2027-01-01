import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { parseCuratedSources } from '../scripts/catalog-sources.ts';
import { scanCatalogSecurity } from '../scripts/scan-security-catalog.ts';

const scratch: string[] = [];
after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      'git',
      ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd },
      (error, stdout) => (error ? fail(error) : done(stdout.trim())),
    );
  });
}

async function fixture(): Promise<{ folder: string; commit: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'dbg-retry-'));
  scratch.push(folder);
  await git(folder, ['init', '-q', '-b', 'main']);
  await git(folder, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  await mkdir(join(folder, 'skills/alpha'), { recursive: true });
  await writeFile(
    join(folder, 'skills/alpha/SKILL.md'),
    '---\nname: alpha\ndescription: A synthetic test skill.\n---\n\n# alpha\n\nSummarize.\n',
  );
  await git(folder, ['add', '-A']);
  await git(folder, ['commit', '-q', '-m', 'Fixture']);
  return { folder, commit: await git(folder, ['rev-parse', 'HEAD']) };
}

describe('a skill that times out once is tried again', () => {
  it('records both tries and keeps the report of the second', async () => {
    const { folder, commit } = await fixture();
    const out = await mkdtemp(join(tmpdir(), 'dbg-retry-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-retry-cache-'));
    scratch.push(out, cache);
    const list = parseCuratedSources({
      schemaVersion: 'dbg.catalog-sources/v1',
      sources: [
        {
          repository: 'dbg-fixture/local',
          id: 1,
          defaultBranch: 'main',
          track: 'branch:main',
          pins: [{ ref: 'refs/heads/main', commit }],
          checked: null,
        },
      ],
    });
    const started: number[] = [];
    const result = await scanCatalogSecurity({
      now: Date.parse('2027-01-02T00:00:00Z'),
      list,
      cache,
      output: out,
      skillspector: false,
      workers: 2,
      skillTimeoutMs: 2_000,
      remote: () => folder,
      // The first attempt is held until the limit ends it. The second runs at once.
      beforeAttempt: (_skill, attempt, signal) => {
        started.push(attempt);
        if (attempt > 1) return Promise.resolve();
        return new Promise<void>((done) => {
          const hold = setTimeout(done, 60_000);
          signal.addEventListener(
            'abort',
            () => {
              clearTimeout(hold);
              done();
            },
            { once: true },
          );
        });
      },
      log: () => {},
    });
    assert.deepEqual(started, [1, 2]);
    assert.equal(result.tries.attempts, 2);
    assert.equal(result.tries.timeouts, 1);
    assert.equal(result.tries.retried, 1);
    assert.deepEqual(result.unfinished, []);
    assert.equal(result.reports.length, 1);
    assert.deepEqual(
      result.retries.map((item) => [item.skill, item.repository]),
      [['github:1:skills/alpha', 'dbg-fixture/local']],
    );
    assert.match(result.retries[0]?.first ?? '', /did not finish within 2000 ms/);
  });
});
