import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { projectMain } from '../src/project/cli.ts';
import { ContentStore, installPathReason, privilegesOf } from '../src/project/content.ts';
import { readLock, serializeLock, validateLock } from '../src/project/lock.ts';
import { parsePlan, planChange, type Change } from '../src/project/plan.ts';
import { checkUpstream, doctor, fileStates } from '../src/project/status.ts';
import { applyPlan, recover, restore, revert } from '../src/project/transaction.ts';
import type { ProjectConfig, ProjectLock, ProjectPlan } from '../src/project/types.ts';
import { FixtureProvider, loadFixtureDirectory, textBytes, type FixtureFiles } from '../src/providers/fixture.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { Recipe } from '../src/scanner/types.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const REPO = 'fixture/sample-pack';
const recipe = JSON.parse(await readFile(join(fixtures, 'recipes/sample-pack.recipe.json'), 'utf8')) as Recipe;
const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-project-')));
after(() => rm(base, { recursive: true, force: true }));
let counter = 0;

function edit(files: FixtureFiles, changes: Record<string, string | null>): FixtureFiles {
  const copy = new Map(files);
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) copy.delete(path);
    else copy.set(path, textBytes(text));
  }
  return copy;
}

const skill = (name: string, body = 'Do the work.', extra = '') => `---\nname: ${name}\ndescription: Test skill ${name}.\n${extra}---\n\n${body}\n`;

/** A repository with the sample pack at v1, and a changed debug reference at v2. */
async function setup(config: Partial<ProjectConfig> = {}, extra: Record<string, string | null> = {}) {
  const files = edit(await loadFixtureDirectory(join(fixtures, 'sample-pack')), extra);
  const provider = new FixtureProvider({ id: 4242, fullName: REPO });
  const v1 = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
  const v2 = provider.addCommit({
    files: edit(files, { 'skills/debug/references/trace-guide.md': '# Trace guide\n\nChanged in v2.\n', 'skills/debug/references/new.md': 'New in v2.\n' }),
    committedAt: '2026-12-02T00:00:00Z',
    parents: [v1],
  });
  provider.setTag('v1', v1);
  provider.setTag('v2', v2);
  provider.setBranch('main', v1);
  const cache = new ContentStore(join(base, `cache-${(counter += 1)}`));
  const project = async (overrides: Partial<ProjectConfig> = {}) => {
    const root = join(base, `project-${(counter += 1)}`);
    await mkdir(root);
    await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code', 'codex'], allowPrivileged: false, ...config, ...overrides }));
    return root;
  };
  const root = await project();
  const context = { root, cache, provider };
  const plan = (change: Change) => planChange(context, change);
  const install = async (change: Change) => {
    const made = await plan(change);
    assert.equal(made.status, 'ready', JSON.stringify(made.blockers));
    return applyPlan(context, made);
  };
  return { files, provider, commits: { v1, v2 }, cache, project, root, context, plan, install };
}

const addDebug = (ref: string): Change => ({ kind: 'add', repository: REPO, ref, skills: ['debug'], recipe });

/** Every file under a folder, with its text. State that only this machine uses is left out. */
async function snapshot(root: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const item of await readdir(root, { recursive: true, withFileTypes: true })) {
    const path = join(item.parentPath, item.name).slice(root.length + 1).replaceAll('\\', '/');
    if (item.isFile() && !path.startsWith('.dbg-skills/')) out[path] = await readFile(join(root, path), 'utf8');
  }
  return out;
}

/** Leftover temporary files that a killed write can leave in the project or its state folder. */
async function temporaryFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  for (const dir of [root, join(root, '.dbg-skills')]) {
    for (const name of await readdir(dir).catch(() => [])) if (name.endsWith('.tmp')) found.push(name);
  }
  return found.sort();
}
const codes = (plan: ProjectPlan) => plan.blockers.map((item) => item.code);

// ---------------------------------------------------------------------------

test('planning writes nothing, and applying installs the closure for both hosts', async () => {
  const { root, context, plan, commits, files } = await setup();
  const before = await snapshot(root);
  const made = await plan(addDebug('v1'));
  assert.deepEqual(await snapshot(root), before);
  await assert.rejects(stat(join(root, '.dbg-skills')), { code: 'ENOENT' });
  assert.equal(made.status, 'ready');

  await applyPlan(context, parsePlan(JSON.stringify(made)));
  const { lock } = await readLock(root);
  assert.deepEqual(lock, made.lock);
  assert.equal(lock?.sources[0].commit, commits.v1);
  assert.deepEqual(lock?.sources[0].skills.map((item) => [item.name, item.requested]), [['debug', true], ['verify', false]]);
  const installed = ['debug/SKILL.md', 'debug/references/trace-guide.md', 'verify/SKILL.md'];
  const after = await snapshot(root);
  for (const dir of ['.claude/skills', '.agents/skills']) {
    assert.deepEqual(Object.keys(after).filter((path) => path.startsWith(dir)).sort(), installed.map((path) => `${dir}/${path}`));
    for (const path of installed) assert.equal(after[`${dir}/${path}`], new TextDecoder().decode(files.get(`skills/${path}`)));
  }
  assert.equal((await plan(addDebug('v1'))).status, 'no-changes');
  assert.ok(made.notes.some((note) => note.includes('hooks/hooks.json')), 'left-out hooks are named');
});

test('an unreviewed or broken dependency blocks the plan', async () => {
  const { plan, provider, files } = await setup();
  const unreviewed = await plan({ kind: 'add', repository: REPO, ref: 'v1', skills: ['debug'] });
  assert.equal(unreviewed.status, 'blocked');
  assert.deepEqual(codes(unreviewed), ['unresolved-dependency']);
  provider.setTag('broken', provider.addCommit({ files: edit(files, { 'skills/verify/SKILL.md': null }), committedAt: '2026-12-03T00:00:00Z' }));
  assert.ok(codes(await plan(addDebug('broken'))).includes('missing-required-sibling'));
});

test('a blocked, altered or outdated plan is refused', async () => {
  const { root, context, plan, install } = await setup();
  const blocked = await plan({ kind: 'add', repository: REPO, ref: 'v1', skills: ['debug'] });
  await assert.rejects(applyPlan(context, blocked), /blocked/);
  const made = await plan(addDebug('v1'));
  const altered = structuredClone(made);
  altered.lock.files[0].sha256 = '0'.repeat(64);
  assert.throws(() => parsePlan(JSON.stringify(altered)), { code: 'integrity' });

  await install(addDebug('v2'));
  const before = await snapshot(root);
  await assert.rejects(applyPlan(context, made), { code: 'conflict' });
  assert.deepEqual(await snapshot(root), before);
});

test('a second machine restores the same bytes offline, and fails without them', async () => {
  const { root, context, project, install, cache, provider } = await setup();
  await install(addDebug('v2'));
  const lock = await readFile(join(root, 'dbg-skills.lock.json'), 'utf8');
  const second = await project();
  await writeFile(join(second, 'dbg-skills.lock.json'), lock);
  await restore({ root: second, cache, provider: null });
  assert.deepEqual({ ...(await snapshot(second)) }, await snapshot(root));

  const third = await project();
  await writeFile(join(third, 'dbg-skills.lock.json'), lock);
  const empty = new ContentStore(join(base, 'cache-empty'));
  const untouched = await snapshot(third);
  await assert.rejects(restore({ root: third, cache: empty, provider: null }), { code: 'not-found' });
  assert.deepEqual(await snapshot(third), untouched);
  // Upstream answers with other bytes for the same commit and path.
  provider.tamper.set('skills/verify/SKILL.md', textBytes('tampered'));
  await assert.rejects(restore({ root: third, cache: empty, provider }), { code: 'integrity' });
  assert.deepEqual(await snapshot(third), untouched);
  provider.tamper.clear();
  await restore({ root: third, cache: empty, provider });
  assert.deepEqual(await snapshot(third), await snapshot(root));

  await rm(join(root, '.claude/skills/verify/SKILL.md'));
  assert.equal((await restore(context)).operations.length, 1);
  assert.equal(await readFile(join(root, 'dbg-skills.lock.json'), 'utf8'), lock);
});

test('a damaged cache entry is not used', async () => {
  const { cache, project, root, install } = await setup();
  await install(addDebug('v1'));
  for (const name of await readdir(cache.dir)) await writeFile(join(cache.dir, name), 'damaged');
  const second = await project();
  await writeFile(join(second, 'dbg-skills.lock.json'), await readFile(join(root, 'dbg-skills.lock.json')));
  await assert.rejects(restore({ root: second, cache, provider: null }), { code: 'not-found' });
});

test('update, revert and revert again move between two exact states', async () => {
  const { root, context, install } = await setup();
  const empty = await snapshot(root);
  await install(addDebug('v1'));
  const one = await snapshot(root);
  await install({ kind: 'update', repository: REPO, ref: 'v2' });
  const two = await snapshot(root);
  assert.notDeepEqual(one, two);

  const preview = await revert(context, { dryRun: true });
  assert.ok(preview.operations.length > 0);
  assert.deepEqual(await snapshot(root), two);
  await revert({ ...context, provider: null });
  assert.deepEqual(await snapshot(root), one);
  await revert({ ...context, provider: null });
  assert.deepEqual(await snapshot(root), two);

  const fresh = await setup();
  await fresh.install(addDebug('v1'));
  await revert(fresh.context);
  assert.deepEqual(await snapshot(fresh.root), empty, 'reverting the first install removes the lock too');
});

test('edited files are never replaced or deleted', async () => {
  const { root, context, plan, install } = await setup({ hosts: ['claude-code'] });
  await install(addDebug('v1'));
  const guide = '.claude/skills/debug/references/trace-guide.md';
  const entry = '.claude/skills/debug/SKILL.md';
  await writeFile(join(root, entry), 'my own words');
  // v2 does not touch SKILL.md, so the edit can stay.
  const compatible = await plan({ kind: 'update', repository: REPO, ref: 'v2' });
  assert.equal(compatible.status, 'ready');
  assert.deepEqual(compatible.keptEdits, [entry]);
  await writeFile(join(root, guide), 'my guide');
  assert.deepEqual(codes(await plan({ kind: 'update', repository: REPO, ref: 'v2' })), ['edited-file']);
  await writeFile(join(root, '.claude/skills/debug/notes.md'), 'mine, never installed');

  assert.deepEqual((await restore(context)).keptEdits, [entry, guide]);
  const { lock } = await readLock(root);
  assert.deepEqual((await fileStates(root, lock as ProjectLock)).filter((file) => file.state === 'edited').map((file) => file.path), [entry, guide]);

  await install({ kind: 'remove', skills: ['debug'] });
  const left = await snapshot(root);
  assert.equal(left[entry], 'my own words');
  assert.equal(left[guide], 'my guide');
  assert.equal(left['.claude/skills/debug/notes.md'], 'mine, never installed');
  assert.ok(!Object.keys(left).some((path) => path.includes('verify')), 'an unedited dependency is removed');
});

test('an existing skill folder or file is not taken over', async () => {
  const { root, plan } = await setup({ hosts: ['claude-code'] });
  await mkdir(join(root, '.claude/skills/debug'), { recursive: true });
  await writeFile(join(root, '.claude/skills/debug/other.md'), 'mine');
  assert.deepEqual(codes(await plan(addDebug('v1'))), ['folder-in-use']);
  await writeFile(join(root, '.claude/skills/debug/SKILL.md'), 'mine');
  assert.deepEqual(codes(await plan(addDebug('v1'))).sort(), ['folder-in-use', 'unowned-file']);
});

test('nothing is written through a linked folder', async () => {
  const { root, context, plan } = await setup({ hosts: ['claude-code'] });
  const made = await plan(addDebug('v1'));
  const outside = join(base, `outside-${(counter += 1)}`);
  await mkdir(outside);
  await mkdir(join(root, '.claude'));
  // A junction needs no special rights on Windows.
  await symlink(outside, join(root, '.claude/skills'), 'junction');
  assert.ok(codes(await plan(addDebug('v1'))).includes('unsafe-path'));
  await assert.rejects(applyPlan(context, made), { code: 'conflict' });
  assert.deepEqual(await readdir(outside), []);

  const other = await setup();
  await symlink(outside, join(other.root, '.dbg-skills'), 'junction');
  await assert.rejects(other.install(addDebug('v1')), /real folder/);
  assert.deepEqual(await readdir(outside), []);
});

test('skills that do more than instruct need allowPrivileged', async () => {
  const extra = {
    'skills/tool/SKILL.md': skill('tool', 'Run the script.', 'license: MIT\nallowed-tools: Bash\n'),
    'skills/tool/scripts/run.sh': 'echo hi\n',
  };
  const change: Change = { kind: 'add', repository: REPO, ref: 'v1', skills: ['tool'] };
  const strict = await setup({}, extra);
  const blocked = await strict.plan(change);
  assert.deepEqual(codes(blocked), ['privileged']);
  assert.match(blocked.blockers[0].message, /frontmatter allowed-tools.*script: tool\/scripts\/run\.sh/);

  const open = await setup({ allowPrivileged: true }, extra);
  await open.install(change);
  const { lock, text } = await readLock(open.root);
  assert.equal(lock?.sources[0].skills[0].declaredLicense, 'MIT');

  // A lock that hides the script is caught when its bytes are read.
  const forged = JSON.parse(text as string);
  forged.sources[0].skills[0].privileges = [];
  const victim = await open.project({ allowPrivileged: false });
  await writeFile(join(victim, 'dbg-skills.lock.json'), JSON.stringify(forged));
  await assert.rejects(restore({ ...open.context, root: victim }), /allowPrivileged/);
  assert.ok(!Object.keys(await snapshot(victim)).some((path) => path.includes('skills/')));
});

test('the plan shows license evidence, the lock keeps it, and older locks still load', async () => {
  const mit = await readFile(join(fixtures, 'licenses/MIT.txt'), 'utf8');
  const { root, plan, install } = await setup({}, {
    LICENSE: mit,
    'skills/plain/SKILL.md': skill('plain'),
    'skills/mixed/SKILL.md': skill('mixed', 'Do the work.', 'license: Apache-2.0\n'),
    'skills/mixed/LICENSE.txt': 'All use needs written approval.',
  });
  const made = await plan({ kind: 'add', repository: REPO, ref: 'v1', skills: ['plain'] });
  assert.equal(made.status, 'ready');
  assert.deepEqual(made.lock.sources[0].skills[0].license, { status: 'consistent', licenses: ['MIT'], files: ['LICENSE'] });
  assert.ok(!made.notes.some((note) => note.startsWith('plain:')));

  await install({ kind: 'add', repository: REPO, ref: 'v1', skills: ['plain', 'mixed'] });
  const { lock } = await readLock(root);
  const mixed = lock?.sources[0].skills.find((item) => item.name === 'mixed');
  assert.deepEqual(mixed?.license, { status: 'multiple', licenses: ['Apache-2.0', 'MIT'], files: ['LICENSE', 'skills/mixed/LICENSE.txt'] });
  assert.ok((await plan({ kind: 'update', repository: REPO })).notes.some((note) => note.startsWith('mixed: more than one license')));

  const old = structuredClone(lock) as ProjectLock;
  for (const item of old.sources[0].skills) delete (item as Partial<typeof item>).license;
  assert.ok(validateLock(old).sources[0].skills.every((item) => item.license === null));
  const hostile = structuredClone(lock) as ProjectLock;
  hostile.sources[0].skills[0].license = { status: 'consistent', licenses: ['\u001b[2J'], files: [] };
  assert.throws(() => validateLock(hostile), /malformed license evidence/);
});

test('privileges are found in unusual frontmatter and command syntax', () => {
  const of = (text: string) => privilegesOf('x/SKILL.md', textBytes(text), false);
  assert.deepEqual(of(skill('x')), []);
  assert.deepEqual(of(skill('x', 'Use `!important` and wow!', 'metadata:\n  hooks: no\n')), []);
  for (const text of [
    skill('x', 'ok', 'hooks:\n  Stop: []\n'),
    skill('x', 'ok', 'hooks : {}\n'),
    skill('x', 'ok', '"hooks": {}\n'),
    skill('x', 'ok', '? hooks\n: {}\n'),
    skill('x', 'ok', 'some-future-key: 1\n'),
    skill('x', 'Status: !`git status`'),
    skill('x', '```!\ngit status\n```'),
    '---\n{name: x, hooks: {}}\n---\n',
    '---\n  name: x\n  hooks: {}\n---\n',
    '---\rname: x\rhooks: {}\r---\r',
    'no frontmatter',
  ]) assert.notDeepEqual(of(text), [], JSON.stringify(text));
  assert.notDeepEqual(privilegesOf('x/agents/openai.yaml', textBytes(''), false), []);
  assert.notDeepEqual(privilegesOf('x/tool', textBytes(''), true), []);
  assert.notDeepEqual(privilegesOf('x/scripts/run', textBytes('#!/bin/sh\n'), false), []);
});

test('an update to a version the recipe was not reviewed at is blocked and says why', async () => {
  const { provider, plan, install } = await setup();
  const { modules } = await scanRepository({ provider, repository: REPO, ref: 'v1' });
  const pinned: Recipe = { ...recipe, capabilities: {}, reviewedDigests: { 'skills/debug': modules.find((module) => module.path === 'skills/debug')?.digest as string } };
  await install({ kind: 'add', repository: REPO, ref: 'v1', skills: ['debug'], recipe: pinned });
  const update = await plan({ kind: 'update', repository: REPO, ref: 'v2' });
  assert.equal(update.status, 'blocked');
  assert.match(update.blockers[0].message, /reviewed for another version of debug/);
});

test('shared files keep their place, and unsafe locations are refused', async () => {
  const extra = {
    'skills/one/SKILL.md': skill('one', 'See [the guide](../_shared/guide.md).'),
    'skills/_shared/guide.md': 'Shared.\n',
    'skills/two/SKILL.md': skill('two', 'See [settings](../../settings.json).'),
    'settings.json': '{}',
    'skills/three/SKILL.md': skill('three'),
    'skills/three/.claude-plugin/plugin.json': '{"name":"three"}',
  };
  const { root, install, plan } = await setup({ hosts: ['claude-code'] }, extra);
  const add = (name: string): Change => ({ kind: 'add', repository: REPO, ref: 'v1', skills: [name] });
  await install(add('one'));
  assert.equal((await snapshot(root))['.claude/skills/_shared/guide.md'], 'Shared.\n');
  assert.ok(codes(await plan(add('two'))).includes('not-installable'), 'would land on .claude/settings.json');
  assert.ok(codes(await plan(add('three'))).includes('not-installable'), 'would load as a plugin');
  await install({ kind: 'remove', skills: ['one'] });
  assert.deepEqual(Object.keys(await snapshot(root)).sort(), ['dbg-skills.json', 'dbg-skills.lock.json']);
});

test('install paths that hosts or filesystems treat specially are refused', () => {
  for (const path of ['../settings.json', 'a/../../b', '/a/b', 'a\\b/c', 'SKILL.md', 'a/.mcp.json', '.x/SKILL.md', 'a/con.md', 'a/b.', 'a/plugin.json', `a/${'x'.repeat(300)}`]) {
    assert.ok(installPathReason(path), path);
  }
  assert.equal(installPathReason('debug/references/a b.md'), null);
});

test('a hostile lock is rejected before any path is used', async () => {
  const { root, install } = await setup();
  await install(addDebug('v1'));
  const good = (await readLock(root)).lock as ProjectLock;
  assert.equal(serializeLock(validateLock(good)), await readFile(join(root, 'dbg-skills.lock.json'), 'utf8'));
  const bad = (change: (lock: any) => void) => {
    const lock = structuredClone(good);
    change(lock);
    assert.throws(() => validateLock(lock), { code: 'invalid-input' }, change.toString());
  };
  bad((lock) => (lock.files[0].path = '../settings.json'));
  bad((lock) => (lock.files[0].path = 'debug/.claude-plugin/plugin.json'));
  bad((lock) => (lock.files[1].path = lock.files[0].path.toUpperCase()));
  bad((lock) => (lock.files[0].path = 'debug/references'));
  bad((lock) => (lock.files[0].source = 'github:1'));
  bad((lock) => (lock.files[0].sha256 = '../x'));
  bad((lock) => (lock.sources[0].alias = 'https://evil.example/x'));
  bad((lock) => (lock.sources[0].commit = 'main'));
  bad((lock) => (lock.sources[0].skills[0].name = '..'));
  bad((lock) => (lock.sources[0].skills[0].requires = ['github:4242:skills/other']));
  bad((lock) => (lock.hosts = ['constructor']));
  bad((lock) => (lock.schemaVersion = 'dbg.lock/v2'));
  bad((lock) => lock.sources.push(lock.sources[0]));
});

test('a moved tag blocks the update, and a moved branch shows both commits', async () => {
  const { root, provider, plan, install, commits } = await setup();
  await install(addDebug('v1'));
  assert.equal((await checkUpstream(root, provider))[0].state, 'current');
  provider.setTag('v1', commits.v2);
  assert.equal((await checkUpstream(root, provider))[0].state, 'tag-moved');
  assert.deepEqual(codes(await plan({ kind: 'update', repository: REPO })), ['tag-moved']);
  assert.equal((await plan({ kind: 'update', repository: REPO, ref: commits.v2 })).status, 'ready');

  const branch = await setup();
  await branch.install(addDebug('main'));
  branch.provider.setBranch('main', branch.commits.v2);
  assert.equal((await checkUpstream(branch.root, branch.provider))[0].state, 'changed');
  const made = await branch.plan({ kind: 'update', repository: REPO });
  assert.equal(made.status, 'ready');
  assert.ok(made.notes.some((note) => note.includes(branch.commits.v1) && note.includes(branch.commits.v2)));
});

test('removing a skill keeps what others need, and changing hosts moves files', async () => {
  const { root, plan, install } = await setup();
  await install(addDebug('v1'));
  await assert.rejects(plan({ kind: 'remove', skills: ['verify'] }), /because debug requires it/);
  await install({ kind: 'add', repository: REPO, ref: 'v1', skills: ['verify'] });
  assert.equal((await readLock(root)).lock?.sources[0].recipe?.id, recipe.id, 'the reviewed recipe is kept');
  await install({ kind: 'remove', skills: ['debug'] });
  assert.deepEqual((await readLock(root)).lock?.sources[0].skills.map((item) => item.name), ['verify']);

  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['codex'], allowPrivileged: false }));
  assert.ok((await doctor(root)).problems.some((item) => item.code === 'hosts-changed'));
  await install({ kind: 'sync' });
  assert.deepEqual(Object.keys(await snapshot(root)).filter((path) => path.includes('skills/')), ['.agents/skills/verify/SKILL.md']);
  assert.deepEqual((await doctor(root)).problems, []);
});

test('a process killed at any step leaves the old state or the new state', async () => {
  const { root, context, plan, install, cache } = await setup();
  await install(addDebug('v1'));
  const one = await snapshot(root);
  const made = await plan({ kind: 'update', repository: REPO, ref: 'v2' });
  const file = join(base, 'crash-plan.json');
  await writeFile(file, JSON.stringify(made));
  await applyPlan(context, made);
  const two = await snapshot(root);
  await revert(context);

  const crash = fileURLToPath(new URL('./support/crash.ts', import.meta.url));
  const outcomes = new Set<string>();
  for (const [mode, from, to] of [['apply', one, two], ['revert', two, one]] as const) {
    if (mode === 'revert') await applyPlan(context, await plan({ kind: 'update', repository: REPO, ref: 'v2' }));
    let step = 1;
    for (; ; step += 1) {
      assert.ok(step < 50);
      const child = spawnSync(process.execPath, [crash, mode, root, cache.dir, file, String(step)], { encoding: 'utf8' });
      if (child.status === 0) break; // ran past the last step
      assert.equal(child.stderr.includes('Error'), false, child.stderr);
      const interrupted = await readdir(join(root, '.dbg-skills')).then((names) => names.includes('journal.json'));
      if (interrupted) await assert.rejects(plan({ kind: 'sync' }), /interrupted/);
      assert.equal(await recover(context), interrupted);
      assert.deepEqual(await temporaryFiles(root), [], `${mode} stopped at step ${step} left a temporary file`);
      const state = await snapshot(root);
      const finished = JSON.stringify(state) === JSON.stringify(to);
      if (!finished) assert.deepEqual(state, from, `${mode} stopped at step ${step}`);
      outcomes.add(`${mode} ${finished ? 'finished' : 'undone'}`);
      if (finished) await revert(context);
      assert.deepEqual(await snapshot(root), from);
      // An undone attempt must not disturb what the next revert goes back to.
      if (mode === 'revert') assert.ok((await revert(context, { dryRun: true })).operations.length > 0);
    }
    assert.ok(step > 6, `${mode} has steps to stop at`);
    assert.deepEqual(await snapshot(root), to);
  }
  assert.deepEqual([...outcomes].sort(), ['apply finished', 'apply undone', 'revert finished', 'revert undone']);
});

test('recovery leaves a file alone if the user changed it after the crash', async () => {
  const { root, context, plan, install, cache } = await setup({ hosts: ['claude-code'] });
  await install(addDebug('v1'));
  const file = join(base, 'crash-edit.json');
  await writeFile(file, JSON.stringify(await plan({ kind: 'update', repository: REPO, ref: 'v2' })));
  const crash = fileURLToPath(new URL('./support/crash.ts', import.meta.url));
  // Steps: staged, journal, new.md, trace-guide.md.
  spawnSync(process.execPath, [crash, 'apply', root, cache.dir, file, '4']);
  const guide = join(root, '.claude/skills/debug/references/trace-guide.md');
  await writeFile(guide, 'edited after the crash');
  assert.equal(await recover(context), true);
  assert.equal(await readFile(guide, 'utf8'), 'edited after the crash');
  await assert.rejects(stat(join(root, '.claude/skills/debug/references/new.md')), { code: 'ENOENT' });
});

test('a journal cannot point outside the skill folders', async () => {
  const { root, context, install } = await setup();
  await install(addDebug('v1'));
  const journal = { schemaVersion: 'dbg.journal/v1', oldLock: null, newLock: 'x', operations: [{ path: '.claude/skills/../settings.json', before: null, after: null, executable: false }] };
  await writeFile(join(root, '.dbg-skills/journal.json'), JSON.stringify(journal));
  await assert.rejects(recover(context), { code: 'integrity' });
});

test('doctor explains missing files and changed line endings', async () => {
  const { root, install } = await setup({ hosts: ['claude-code'] });
  await install(addDebug('v1'));
  const path = join(root, '.claude/skills/verify/SKILL.md');
  await writeFile(path, (await readFile(path, 'utf8')).replaceAll('\n', '\r\n'));
  await rm(join(root, '.claude/skills/debug/SKILL.md'));
  assert.deepEqual((await doctor(root)).problems.map((item) => item.code), ['missing', 'line-endings']);
});

// ---------------------------------------------------------------------------

async function cli(provider: FixtureProvider, ...argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const streams = { out: '', err: '' };
  const real = { out: process.stdout.write, err: process.stderr.write };
  process.stdout.write = ((text: string) => ((streams.out += text), true)) as typeof process.stdout.write;
  process.stderr.write = ((text: string) => ((streams.err += text), true)) as typeof process.stderr.write;
  try {
    return { code: await projectMain(argv, provider), ...streams };
  } finally {
    process.stdout.write = real.out;
    process.stderr.write = real.err;
  }
}

test('the commands work end to end with documented exit codes', async () => {
  const { provider, commits } = await setup();
  const root = join(base, `cli-${(counter += 1)}`);
  await mkdir(root);
  await writeFile(join(root, 'AGENTS.md'), '');
  const saved = process.env.DBG_CACHE_DIR;
  process.env.DBG_CACHE_DIR = join(base, 'cli-cache');
  try {
    const run = (...argv: string[]) => cli(provider, ...argv, '--project', root);
    const planFile = join(base, 'cli-plan.json');
    const recipeFile = join(fixtures, 'recipes/sample-pack.recipe.json');

    assert.equal((await run('plan', '--sync')).code, 1, 'init comes first');
    assert.match((await run('init')).out, /for Codex\./);
    assert.equal((await run('init')).code, 1, 'init never overwrites');
    assert.equal((await run('plan')).code, 2);
    assert.equal((await run('plan', REPO, '--skill', 'debug')).code, 2);
    assert.equal((await run('list', '--offline')).code, 2);
    const blocked = await run('plan', REPO, '--ref', 'v1', '--skill', 'debug');
    assert.equal(blocked.code, 3);
    assert.match(blocked.out, /mentions verify \(skills\/debug\/SKILL\.md:\d+\)/);

    const planned = await run('plan', REPO, '--ref', 'v1', '--skill', 'debug', '--recipe', recipeFile, '--output', planFile);
    assert.equal(planned.code, 0);
    assert.match(planned.out, /create {2}\.agents\/skills\/debug\/SKILL\.md/);
    const applied = await run('apply', planFile);
    assert.equal(applied.code, 0);
    assert.match(applied.out, /Codex: \$debug/);
    const listed = JSON.parse((await run('list', '--json')).out);
    assert.equal(listed.sources[0].commit, commits.v1);
    assert.equal((await run('check')).code, 0);
    assert.equal((await run('doctor')).code, 0);
    await writeFile(join(root, '.agents/skills/debug/SKILL.md'), 'edited');
    assert.equal((await run('restore', '--offline')).code, 3);
    assert.equal((await run('list')).code, 3);
    const failure = await run('apply', join(base, 'nope.json'), '--json');
    assert.equal(failure.code, 1);
    assert.equal(JSON.parse(failure.err).error.code, 'not-found');
    assert.equal((await run('revert')).code, 0);
    assert.equal(await readFile(join(root, '.agents/skills/debug/SKILL.md'), 'utf8'), 'edited');
  } finally {
    if (saved === undefined) delete process.env.DBG_CACHE_DIR;
    else process.env.DBG_CACHE_DIR = saved;
  }
});

test('a file name cannot pose as another type, and printed text shows hidden characters', async () => {
  const name = 'x\u202egnp.sh';
  assert.match(installPathReason(`debug/${name}`) ?? '', /invisible or text-reversing/);
  assert.equal(installPathReason('debug/\u65e5\u672c\u8a9e.md'), null);
  const { root, provider } = await setup({}, { [`skills/verify/${name}`]: 'echo' });
  const written: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((text: string) => written.push(text) > 0) as typeof process.stdout.write;
  try {
    assert.equal(await projectMain(['plan', REPO, '--ref', 'main', '--skill', 'verify', '--project', root], provider), 3);
  } finally {
    process.stdout.write = write;
  }
  assert.doesNotMatch(written.join(''), /\u202e/);
  assert.match(written.join(''), /x\\u\{202e\}gnp\.sh/);
});

test('a file edited after the plan was made is not overwritten when the plan is applied', async () => {
  const { root, context, plan, install, commits } = await setup({ hosts: ['claude-code'] });
  await install(addDebug('v1'));
  const guide = '.claude/skills/debug/references/trace-guide.md';
  const made = await plan({ kind: 'update', repository: REPO, ref: 'v2' });
  assert.equal(made.status, 'ready', JSON.stringify(made.blockers));
  assert.ok(commits.v2);
  // The file the plan will replace has not changed yet; the user edits it between planning and applying.
  await writeFile(join(root, guide), 'my guide, written after the plan');
  await assert.rejects(applyPlan(context, made), (error: unknown) => error instanceof Error && /changed (after this plan was made|while dbg-skills was working)/.test(error.message));
  assert.equal((await snapshot(root))[guide], 'my guide, written after the plan');
  assert.equal(await readFile(join(root, '.claude/skills/debug/references/new.md'), 'utf8').catch(() => null), null, 'no part of the plan was applied');
});

test('a shared file that differs only by case from another source is refused, not overwritten', async () => {
  const { root, context, install } = await setup({ hosts: ['claude-code'] }, {
    'skills/a/SKILL.md': skill('a', 'Read [the guide](../shared/Guide.md).'),
    'skills/shared/Guide.md': 'guide from the first source\n',
  });
  await install({ kind: 'add', repository: REPO, ref: 'v1', skills: ['a'] });
  const provider = new FixtureProvider({ id: 4343, fullName: 'fixture/other-source' });
  const other = provider.addCommit({
    files: new Map([
      ['skills/b/SKILL.md', textBytes(skill('b', 'Read [the guide](../Shared/GUIDE.md).'))],
      ['skills/Shared/GUIDE.md', textBytes('guide from the second source\n')],
    ]),
    committedAt: '2026-12-01T00:00:00Z',
  });
  provider.setTag('v1', other);
  const made = await planChange({ ...context, provider }, { kind: 'add', repository: 'fixture/other-source', ref: 'v1', skills: ['b'] });
  assert.deepEqual(codes(made), ['path-clash'], JSON.stringify(made.blockers));
  assert.equal(made.status, 'blocked');
  assert.equal((await snapshot(root))['.claude/skills/shared/Guide.md'], 'guide from the first source\n', 'the first source keeps its guide');
});

test('recover removes a temporary file that a killed write left in the state folder', async () => {
  const { root, context } = await setup({ hosts: ['claude-code'] });
  await mkdir(join(root, '.dbg-skills'));
  // A killed writeFileAtomic leaves its sibling temporary file, and no journal exists yet.
  const leftover = join(root, '.dbg-skills', '.gitignore.0123456789ab.tmp');
  await writeFile(leftover, '*\n');
  assert.equal(await recover(context), false, 'nothing was interrupted');
  await assert.rejects(stat(leftover), { code: 'ENOENT' }, 'the temporary file of our own is removed');
});
