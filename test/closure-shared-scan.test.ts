import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { GitProvider } from '../scripts/git-provider.ts';
import { selectClosure } from '../src/security/closure.ts';
import { remembering } from '../src/scanner/license.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { SourceProvider } from '../src/scanner/types.ts';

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
  const folder = await mkdtemp(join(tmpdir(), 'dbg-shared-scan-'));
  scratch.push(folder);
  await git(folder, ['init', '-q', '-b', 'main']);
  await git(folder, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const skill = (name: string, body: string) =>
    `---\nname: ${name}\ndescription: A synthetic test skill.\n---\n\n# ${name}\n\n${body}\n`;
  const files: Record<string, string> = {
    'skills/alpha/SKILL.md': skill('alpha', 'Summarize the notes. See reference.md.'),
    'skills/alpha/reference.md': '<!-- a hidden note for agents -->\n',
    'skills/beta/SKILL.md': skill('beta', 'Run the checks.'),
    'skills/gamma/SKILL.md': skill('gamma', 'Read [the missing guide](missing.md) first.'),
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(folder, path, '..'), { recursive: true });
    await writeFile(join(folder, path), content);
  }
  await git(folder, ['add', '-A']);
  await git(folder, ['commit', '-q', '-m', 'Fixture skills']);
  return { folder, commit: await git(folder, ['rev-parse', 'HEAD']) };
}

/** A provider that counts repository scans, which start with one tree read each. */
function counting(provider: SourceProvider): { provider: SourceProvider; trees: () => number } {
  let count = 0;
  const wrapped = new Proxy(provider, {
    get(target, key, receiver) {
      if (key === 'getTree') {
        return (...args: unknown[]) => {
          count += 1;
          return (target.getTree as (...a: unknown[]) => unknown).apply(target, args);
        };
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { provider: wrapped as SourceProvider, trees: () => count };
}

describe('a closure selected from a repository scan that is already done', () => {
  it('is the same closure as one selected with its own scan, and makes no scan of its own', async () => {
    const { folder, commit } = await fixture();
    const cache = await mkdtemp(join(tmpdir(), 'dbg-shared-cache-'));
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
    // Every module, including the blocked one, so that a refused closure is compared too.
    const skills = scan.modules.map((module) => module.id);
    assert.equal(skills.length, 3);

    let refusedSeen = 0;
    for (const skill of skills) {
      const own = counting(git0);
      const alone = await selectClosure({
        provider: own.provider,
        repository: 'dbg-fixture/local',
        ref: 'refs/heads/main',
        skill,
      });
      assert.equal(own.trees(), 1, 'without a shared scan, the repository is scanned for this skill');

      const shared = counting(git0);
      const reused = await selectClosure({
        provider: shared.provider,
        repository: 'dbg-fixture/local',
        ref: 'refs/heads/main',
        skill,
        prior,
        commit,
      });
      assert.equal(shared.trees(), 0, 'with a shared scan, the repository is not scanned again');
      assert.deepEqual(reused.subject, alone.subject);
      assert.deepEqual(
        reused.files.map((file) => [file.path, file.sha256]),
        alone.files.map((file) => [file.path, file.sha256]),
      );
      assert.deepEqual(reused.refused, alone.refused);
      refusedSeen += reused.refused.length > 0 ? 1 : 0;
      assert.deepEqual(reused.omitted, alone.omitted);
    }
    assert.ok(refusedSeen > 0, 'the fixture has a refused closure, so that case is compared too');
  });
});
