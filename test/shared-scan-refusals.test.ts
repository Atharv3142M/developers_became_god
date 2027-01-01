import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { scanCatalogSecurity } from '../scripts/scan-security-catalog.ts';
import { parseCuratedSources } from '../scripts/catalog-sources.ts';
import { GitProvider } from '../scripts/git-provider.ts';
import { remembering } from '../src/scanner/license.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import { selectClosure } from '../src/security/closure.ts';

const scratch: string[] = [];
const providers: GitProvider[] = [];
after(async () => {
  await Promise.all(providers.map((git) => git.close()));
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
  const folder = await mkdtemp(join(tmpdir(), 'dbg-refusal-'));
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

describe('a prior scan is refused unless it is of the requested repository and commit', () => {
  it('refuses another repository, another or missing commit, a recipe, and limits', async () => {
    const { folder, commit } = await fixture();
    const cache = await mkdtemp(join(tmpdir(), 'dbg-refusal-cache-'));
    scratch.push(cache);
    const git0 = new GitProvider({
      dir: cache,
      repositories: [
        {
          info: {
            id: 1,
            fullName: 'dbg-fixture/local',
            defaultBranch: 'main',
            private: false,
            htmlUrl: 'https://example.invalid/local',
          },
          refs: { 'refs/heads/main': commit },
        },
      ],
      remote: () => folder,
    });
    providers.push(git0);
    const recording = remembering(git0);
    const scan = await scanRepository({ provider: recording, repository: 'dbg-fixture/local', ref: 'refs/heads/main' });
    const prior = { repository: 'dbg-fixture/local', commit, scan, tree: recording.tree() };
    const base = { provider: git0, ref: 'refs/heads/main', skill: 'github:1:skills/alpha', prior };
    const refuse = (extra: Record<string, unknown>, message: RegExp) =>
      assert.rejects(
        () =>
          selectClosure({ ...base, repository: 'dbg-fixture/local', commit, ...extra } as Parameters<
            typeof selectClosure
          >[0]),
        message,
      );
    await refuse({ repository: 'other/repo' }, /not of this repository and commit/);
    await refuse({ commit: 'a'.repeat(40) }, /not of this repository and commit/);
    await refuse({ commit: undefined }, /not of this repository and commit/);
    await refuse({ recipe: {} }, /default recipe and limits/);
    await refuse({ limits: { maxFiles: 1 } }, /default recipe and limits/);
  });
});

describe('a repository that cannot be scanned is recorded, not dropped', () => {
  it('records each of its skills with a fixed reason and the scan goes on', async () => {
    const out = await mkdtemp(join(tmpdir(), 'dbg-refusal-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-refusal-cache2-'));
    scratch.push(out, cache);
    const list = parseCuratedSources({
      schemaVersion: 'dbg.catalog-sources/v1',
      sources: [
        {
          repository: 'dbg-fixture/missing',
          id: 1,
          defaultBranch: 'main',
          track: 'branch:main',
          pins: [{ ref: 'refs/heads/main', commit: 'b'.repeat(40) }],
          checked: null,
        },
      ],
    });
    const result = await scanCatalogSecurity({
      now: Date.parse('2027-01-02T00:00:00Z'),
      list,
      cache,
      output: out,
      skillspector: false,
      skillTimeoutMs: 120_000,
      remote: () => join(out, 'no-such-repository'),
      log: () => {},
    });
    assert.equal(result.reports.length, 0);
    assert.deepEqual(
      result.notScanned.map((item) => [item.skill, item.repository, item.reason]),
      [
        [
          'dbg-fixture/missing',
          'dbg-fixture/missing',
          'The repository could not be scanned at this commit, so its skills were not scanned.',
        ],
      ],
    );
  });
});
