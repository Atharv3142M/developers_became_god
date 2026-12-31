// Attacks on the project lifecycle that test/project.test.ts does not cover.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ContentStore, installPathReason } from '../src/project/content.ts';
import { readLock, validateLock } from '../src/project/lock.ts';
import { planChange, type Change } from '../src/project/plan.ts';
import { applyPlan, recover, restore, revert } from '../src/project/transaction.ts';
import type { ProjectLock } from '../src/project/types.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';

const REPO = 'fixture/attacks';
const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-lifecycle-')));
after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }));
let counter = 0;

const skill = (name: string, body = 'Do the work.') => `---\nname: ${name}\ndescription: Test skill ${name}.\n---\n\n${body}\n`;

async function setup(files: Record<string, string>) {
  const provider = new FixtureProvider({ id: 77, fullName: REPO });
  const commit = (all: Record<string, string>, at: string) => provider.addCommit({ files: new Map(Object.entries(all).map(([path, text]) => [path, textBytes(text)])), committedAt: at });
  provider.setTag('v1', commit(files, '2026-12-01T00:00:00Z'));
  const root = join(base, `project ${(counter += 1)}`);
  await mkdir(root);
  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code'], allowPrivileged: false }));
  const context = { root, provider, cache: new ContentStore(join(base, `cache-${counter}`)) };
  const add = (...skills: string[]): Change => ({ kind: 'add', repository: REPO, ref: 'v1', skills });
  const install = async (change: Change) => {
    const made = await planChange(context, change);
    assert.equal(made.status, 'ready', JSON.stringify(made.blockers));
    return applyPlan(context, made);
  };
  return { root, context, provider, commit, add, install };
}

test('two first changes at once: one wins, the other is told that the project is busy', async () => {
  for (let round = 0; round < 5; round += 1) {
    const { root, context, add } = await setup({ 'skills/a/SKILL.md': skill('a') });
    const plan = await planChange(context, add('a'));
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => applyPlan(context, plan)));
    const codes = results.map((item) => (item.status === 'fulfilled' ? 'applied' : (item.reason as { code?: string }).code));
    assert.equal(codes.filter((code) => code === 'applied').length, 1, codes.join());
    assert.equal(codes.filter((code) => code === 'conflict').length, 3, codes.join());
    assert.equal(await readFile(join(root, '.claude/skills/a/SKILL.md'), 'utf8'), skill('a'));
    assert.ok(!(await readdir(join(root, '.dbg-skills'))).some((name) => name.startsWith('apply.lock')));
  }
});

test('names that one disk keeps apart and another merges are refused', async () => {
  const composed = 'caf\u00e9.md';
  const pairs = [[composed, composed.normalize('NFD')], ['stra\u00dfe.md', 'STRASSE.md'], ['\u017fide.md', 'side.md']];
  for (const [one, two] of pairs) {
    const { context, add, install, root } = await setup({ 'skills/a/SKILL.md': skill('a'), [`skills/a/${one}`]: 'one', [`skills/a/${two}`]: 'two', 'skills/b/SKILL.md': skill('b'), 'skills/b/x.md': 'x', 'skills/b/y.md': 'y' });
    assert.deepEqual((await planChange(context, add('a'))).blockers.map((item) => item.code), ['path-clash']);
    // The same pair in a lock from someone else.
    await install(add('b'));
    const lock = structuredClone((await readLock(root)).lock) as ProjectLock;
    lock.files[1].path = `b/${one}`;
    validateLock(lock);
    lock.files[2].path = `b/${two}`;
    assert.throws(() => validateLock(lock), { code: 'invalid-input' });
  }
});

test('a skill that the lock does not name cannot come along as an extra file', async () => {
  const { root, context, add, install } = await setup({
    'skills/a/SKILL.md': skill('a'),
    'skills/a/note.md': 'Note.\n',
    'skills/b/SKILL.md': skill('b', 'See [an example](../examples/SKILL.md).'),
    'skills/examples/SKILL.md': skill('examples'),
  });
  const plan = await planChange(context, add('b'));
  assert.ok(plan.status === 'blocked' || plan.lock.sources[0].skills.some((item) => item.name === 'examples'), JSON.stringify(plan.lock.files.map((file) => file.path)));

  await install(add('a'));
  const lock = structuredClone((await readLock(root)).lock) as ProjectLock;
  for (const path of ['hidden/SKILL.md', 'hidden/skill.md']) {
    (lock.files.find((file) => file.path !== 'a/SKILL.md') as { path: string }).path = path;
    assert.throws(() => validateLock(lock), { code: 'invalid-input' });
  }
});

test('file names that some system cannot hold are refused before anything is written', async () => {
  for (const name of ['COM\u00b9.md', 'lpt\u00b2', 'CONIN$', 'conout$.txt', 'nul .txt', '\ud800.md', `${'\u65e5'.repeat(80)}.md`]) assert.ok(installPathReason(`a/${name}`), JSON.stringify(name));
  for (const name of ['console.md', 'com.md', 'com10.md', 'nullable.md', `${'\u65e5'.repeat(70)}.md`, '\ud83d\ude00.md']) assert.equal(installPathReason(`a/${name}`), null, name);
  // The longest accepted name has to fit on the disk, with room for the temporary file.
  const name = `${'\u00e9'.repeat(117)}.md`;
  assert.equal(installPathReason(`a/${name}`), null);
  const { root, add, install } = await setup({ 'skills/a/SKILL.md': skill('a'), [`skills/a/${name}`]: 'long' });
  await install(add('a'));
  assert.equal(await readFile(join(root, '.claude/skills/a', name), 'utf8'), 'long');
});

test('a damaged undo record does not turn a finished restore into a failure', async () => {
  const { root, context, add, install } = await setup({ 'skills/a/SKILL.md': skill('a') });
  await install(add('a'));
  for (const damage of ['not json', '{"lock":"not json"}', '{"lock":7}', 'null']) {
    await writeFile(join(root, '.dbg-skills/previous.json'), damage);
    await rm(join(root, '.claude/skills/a/SKILL.md'));
    assert.equal((await restore(context)).operations.length, 1, damage);
    assert.equal(await readFile(join(root, '.claude/skills/a/SKILL.md'), 'utf8'), skill('a'));
  }
  await writeFile(join(root, '.dbg-skills/previous.json'), 'null');
  await assert.rejects(revert(context), { code: 'invalid-input' });
});

test('a restore that has to stop puts back what it had already written', async () => {
  const { root, context, add, install } = await setup({ 'skills/a/SKILL.md': skill('a'), 'skills/a/one.md': 'one', 'skills/a/two.md': 'two' });
  await install(add('a'));
  const folder = join(root, '.claude/skills/a');
  await rm(join(folder, 'one.md'));
  await rm(join(folder, 'two.md'));
  const { writeFileSync } = await import('node:fs');
  const onStep = (step: string) => {
    if (step.endsWith('one.md')) writeFileSync(join(folder, 'two.md'), 'mine');
  };
  await assert.rejects(restore({ ...context, onStep }), /Nothing was applied/);
  assert.equal(await readFile(join(folder, 'two.md'), 'utf8'), 'mine');
  await assert.rejects(stat(join(folder, 'one.md')), { code: 'ENOENT' });
});

test('a file renamed only by case updates, or says why this disk cannot do it', async () => {
  const { root, context, provider, commit, add, install } = await setup({ 'skills/a/SKILL.md': skill('a'), 'skills/a/Guide.md': 'one' });
  await install(add('a'));
  provider.setTag('v2', commit({ 'skills/a/SKILL.md': skill('a'), 'skills/a/guide.md': 'two' }, '2026-12-02T00:00:00Z'));
  await writeFile(join(base, 'CASE'), '');
  const merges = await stat(join(base, 'case')).then(() => true, () => false);
  // Two names for one file are what a disk that ignores case shows. A hard link does the same elsewhere.
  if (!merges) await link(join(root, '.claude/skills/a/Guide.md'), join(root, '.claude/skills/a/guide.md'));
  const update: Change = { kind: 'update', repository: REPO, ref: 'v2' };
  const plan = await planChange(context, update);
  assert.deepEqual(plan.blockers.map((item) => item.code), ['case-rename']);
  assert.match(plan.blockers[0].message, /Guide\.md.*guide\.md.*Remove the skill/);
  assert.equal(await readFile(join(root, '.claude/skills/a/Guide.md'), 'utf8'), 'one');
  if (!merges) {
    await rm(join(root, '.claude/skills/a/guide.md'));
    await install(update);
    assert.deepEqual((await readdir(join(root, '.claude/skills/a'))).sort(), ['SKILL.md', 'guide.md']);
  }
});

test('recovery removes a half-written lock, and nothing with a similar name', async () => {
  const { root, context, add } = await setup({ 'skills/a/SKILL.md': skill('a') });
  const plan = await planChange(context, add('a'));
  const stop = (step: string) => {
    if (step === 'journal') throw new Error('stopped');
  };
  await assert.rejects(applyPlan({ ...context, onStep: stop }, plan), /stopped/);
  await writeFile(join(root, 'dbg-skills.lock.json.0123456789ab.tmp'), '{');
  await writeFile(join(root, 'dbg-skills.lock.json.backup.tmp'), 'mine');
  assert.equal(await recover(context), true);
  assert.deepEqual((await readdir(root)).filter((name) => name.endsWith('.tmp')), ['dbg-skills.lock.json.backup.tmp']);
});

test('--version prints only the version', async () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, '../src/cli.ts'), ...args], { encoding: 'utf8' });
  const { version } = JSON.parse(await readFile(join(import.meta.dirname, '../package.json'), 'utf8'));
  assert.equal(run('--version').stdout, `${version}\n`);
  assert.equal(run('--version', 'extra').status, 2);
});
