import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { GitProvider, lookUpRef } from '../scripts/git-provider.ts';
import { scanRepository } from '../src/scanner/scan.ts';

const REPO = { owner: 'fixture', name: 'kit' };
const INFO = {
  id: 77,
  fullName: 'fixture/kit',
  defaultBranch: 'main',
  private: false,
  htmlUrl: 'https://github.com/fixture/kit',
};

let root: string;
let upstream: string;
let commits: { a: string; b: string; side: string };
let tagObject: string;

// git accepts a filtered fetch only from an address, not from a bare path.
const remote = () => pathToFileURL(upstream).href;

const git = (...args: string[]): string =>
  execFileSync('git', ['-C', upstream, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_AUTHOR_DATE: '2026-12-01T00:00:00Z',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_COMMITTER_DATE: '2026-12-01T00:00:00Z',
    },
  }).trim();

async function commit(files: Record<string, string>, message: string): Promise<string> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(upstream, path)), { recursive: true });
    await writeFile(join(upstream, path), text);
  }
  git('add', '--all');
  git('commit', '--quiet', '-m', message);
  return git('rev-parse', 'HEAD');
}

const skill = (body: string) => `---\nname: demo\ndescription: A demo.\n---\n\n${body}\n`;

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'dbg-git-'));
  upstream = join(root, 'upstream');
  await mkdir(upstream);
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  git('config', 'uploadpack.allowFilter', 'true');
  const a = await commit({ 'skills/demo/SKILL.md': skill('One.'), '.gitattributes': '*.md filter=evil\n' }, 'one');
  git('tag', '-a', 'v1', '-m', 'v1');
  tagObject = git('rev-parse', 'refs/tags/v1');
  const b = await commit({ 'skills/demo/SKILL.md': skill('Two.') }, 'two');
  git('checkout', '--quiet', '-b', 'side', a);
  const side = await commit({ 'other.txt': 'x\n' }, 'side');
  git('checkout', '--quiet', 'main');
  commits = { a, b, side };
});

// Every provider is closed after the file, so its git batch process does not outlive the tests.
const opened: GitProvider[] = [];
const provider = (refs: Record<string, string>, dir = 'cache') => {
  const made = new GitProvider({ dir: join(root, dir), repositories: [{ info: INFO, refs }], remote });
  opened.push(made);
  return made;
};
// The providers close before the folder is deleted: Windows does not allow a folder that a process reads to be removed.
after(async () => {
  await Promise.all(opened.map((made) => made.close()));
  await rm(root, { recursive: true, force: true });
});

test('a pinned commit is scanned with git, and gives the same scan twice', async () => {
  const source = provider({ 'refs/heads/main': commits.b });
  const scan = await scanRepository({ provider: source, repository: 'fixture/kit', ref: 'refs/heads/main' });
  assert.equal(scan.source.id, 'github:77');
  assert.equal(scan.revision.commit, commits.b);
  assert.equal(scan.revision.committedAt, '2026-12-01T00:00:00Z');
  assert.equal(scan.coverage.state, 'complete');
  assert.deepEqual(
    scan.modules.map((module) => module.name),
    ['demo'],
  );
  // The second one needs no upstream: the commit is already in the folder.
  const offline = new GitProvider({
    dir: join(root, 'cache'),
    repositories: [{ info: INFO, refs: { 'refs/heads/main': commits.b } }],
    remote: () => pathToFileURL(join(root, 'gone')).href,
  });
  opened.push(offline);
  assert.deepEqual(
    await scanRepository({ provider: offline, repository: 'fixture/kit', ref: 'refs/heads/main' }),
    scan,
  );
});

test('the pin decides, not where the branch points now', async () => {
  const source = provider({ 'refs/heads/main': commits.a });
  const resolved = await source.resolveRef(REPO, 'main');
  assert.equal(resolved.commitSha, commits.a);
  assert.equal(resolved.kind, 'branch');
  const [entry] = (await source.getTree(REPO, resolved)).entries.filter((item) => item.path === 'skills/demo/SKILL.md');
  assert.match(Buffer.from(await source.readBlob(REPO, commits.a, entry, 1000)).toString('utf8'), /One\./);
  await assert.rejects(source.readBlob(REPO, commits.a, entry, 5), { code: 'too-large' });
});

test('ancestry comes from the commit graph', async () => {
  const source = provider({}, 'history');
  assert.deepEqual(await source.compareCommits(REPO, commits.a, commits.b), {
    base: commits.a,
    head: commits.b,
    status: 'ahead',
    aheadBy: 1,
    behindBy: 0,
  });
  assert.deepEqual(await source.compareCommits(REPO, commits.b, commits.a), {
    base: commits.b,
    head: commits.a,
    status: 'behind',
    aheadBy: 0,
    behindBy: 1,
  });
  assert.equal((await source.compareCommits(REPO, commits.b, commits.side)).status, 'diverged');
  assert.equal((await source.compareCommits(REPO, commits.a, commits.a)).status, 'identical');
});

test('a tag is followed to its commit, and a missing ref is null', async () => {
  assert.notEqual(tagObject, commits.a);
  assert.equal(await lookUpRef(REPO, 'refs/tags/v1', remote), commits.a);
  assert.equal(await lookUpRef(REPO, 'refs/heads/main', remote), commits.b);
  assert.equal(await lookUpRef(REPO, 'refs/heads/none', remote), null);
  await assert.rejects(lookUpRef(REPO, 'main', remote), { code: 'invalid-input' });
});

test('unknown repositories, refs and commits are refused', async () => {
  const source = provider({ 'refs/heads/main': commits.b, 'refs/heads/bad': 'abc' });
  await assert.rejects(source.getRepository({ owner: 'other', name: 'repo' }), { code: 'not-found' });
  await assert.rejects(source.resolveRef(REPO, 'none'), { code: 'not-found' });
  await assert.rejects(source.resolveRef(REPO, 'bad'), { code: 'invalid-input' });
  await assert.rejects(source.resolveRef(REPO, 'f'.repeat(40)), { code: 'network' });
});

test('git settings of the user are not used', {
  skip: process.platform === 'win32' ? 'needs a shell script' : false,
}, async () => {
  const marker = join(root, 'ran');
  const program = join(root, 'evil.sh');
  await writeFile(program, `#!/bin/sh\ntouch "${marker}"\ncat\n`);
  await chmod(program, 0o755);
  const config = join(root, 'gitconfig');
  await writeFile(
    config,
    `[filter "evil"]\n\tsmudge = ${program}\n[core]\n\tfsmonitor = ${program}\n[uploadpack]\n\tpackObjectsHook = ${program}\n`,
  );
  const before = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = config;
  try {
    await scanRepository({
      provider: provider({ 'refs/heads/main': commits.b }, 'isolated'),
      repository: 'fixture/kit',
      ref: 'refs/heads/main',
    });
  } finally {
    if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL;
    else process.env.GIT_CONFIG_GLOBAL = before;
  }
  assert.ok(!existsSync(marker));
});
