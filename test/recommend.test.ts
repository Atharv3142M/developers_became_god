import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { projectMain } from '../src/project/cli.ts';
import { planChange } from '../src/project/plan.ts';
import { ContentStore } from '../src/project/content.ts';
import { applyPlan } from '../src/project/transaction.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { CatalogQuery } from '../src/registry/query.ts';
import { Registry } from '../src/registry/store.ts';
import { isIgnored, parseIgnore, takeInventory, technologiesIn } from '../src/routing/inventory.ts';
import { decide, recommend, type Policy, type Recommendation } from '../src/routing/recommend.ts';
import { readLock } from '../src/project/lock.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { TrustState } from '../src/trust/store.ts';

const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-recommend-')));
after(() => rm(base, { recursive: true, force: true }));
let counter = 0;

async function project(files: Record<string, string>): Promise<string> {
  const root = join(base, `project-${(counter += 1)}`);
  await mkdir(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const REPO = 'fixture/skills';
const skill = (name: string, description: string, body = 'Do it.') => `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const FILES: Record<string, string> = {
  'skills/changelog/SKILL.md': skill('changelog', 'Write release notes and a changelog entry.'),
  'skills/tests/SKILL.md': skill('tests', 'Write unit tests for a parser or a function.'),
  'skills/mocks/SKILL.md': skill('mocks', 'Write unit mocks for a network client.'),
  'skills/deploy/SKILL.md': skill('deploy', 'Deploy a container image to staging.'),
  'skills/deploy/run.sh': 'echo deploy\n',
  'skills/django-models/SKILL.md': skill('django-models', 'Design database models and migrations.'),
  'skills/linked/SKILL.md': skill('linked', 'Tune garbage collector pauses.', 'Use the `changelog` skill afterwards.'),
};

async function catalog(files = FILES) {
  const provider = new FixtureProvider({ id: 77, fullName: REPO });
  const commit = provider.addCommit({ files: new Map(Object.entries(files).map(([path, text]) => [path, textBytes(text)])), committedAt: '2026-12-01T00:00:00Z' });
  provider.setBranch('main', commit);
  const dir = join(base, `registry-${(counter += 1)}`);
  const registry = await Registry.open(dir, { write: true });
  await registry.ingestScan(await scanRepository({ provider, repository: REPO, ref: 'main' }));
  await registry.close();
  return { provider, commit, dir, query: new CatalogQuery(registry) };
}

async function ask(task: string, query: CatalogQuery, options: { root?: string; policy?: Partial<Policy>; trust?: TrustState } = {}): Promise<Recommendation> {
  const root = options.root ?? (await project({ 'package.json': '{}' }));
  return recommend({
    task,
    catalog: query,
    policy: { hosts: ['claude-code'], allowPrivileged: false, licenses: null, ...options.policy },
    inventory: await takeInventory(root),
    lock: (await readLock(root)).lock,
    trust: options.trust ?? null,
  });
}

test('the choice needs two words, enough weight and a clear lead', () => {
  const item = (id: string, score: number, matched: string[]) => ({ id, score, matched });
  assert.equal(decide([], 42).status, 'no-match');
  assert.equal(decide([item('a', 9, ['x'])], 42).status, 'no-match');
  assert.equal(decide([item('a', 3, ['x', 'y'])], 42).status, 'no-match');
  assert.equal(decide([item('a', 9, ['x', 'y']), item('b', 8.5, ['z'])], 42).status, 'unsure');
  // One plainly technical word is enough. Another pack's version of the same skill is not a rival.
  assert.equal(decide([{ ...item('a', 9, ['graphql']), clear: true }], 42).status, 'match');
  const twins = decide([item('one:skills/tdd', 9, ['x', 'y']), item('two:skills/tdd', 9, ['x', 'z'])], 42);
  assert.deepEqual([twins.primary?.id, twins.complementary], ['one:skills/tdd', null]);
  // The second skill has to add something.
  assert.equal(decide([item('a', 12, ['x', 'y']), item('b', 6, ['x', 'y'])], 42).complementary, null);
  const both = decide([item('a', 12, ['x', 'y']), item('b', 7, ['x', 'y']), item('c', 6, ['y', 'z'])], 42);
  assert.deepEqual([both.primary?.id, both.complementary?.id, both.others.map((other) => other.id)], ['a', 'c', ['b']]);
  // The same score means less in a larger catalog.
  assert.equal(decide([item('a', 6, ['x', 'y'])], 5_000).status, 'no-match');
});

test('a clear match is explained and points at one commit, and the rest is silence', async () => {
  const { query, commit } = await catalog();
  const found = await ask('write a changelog entry for the release', query);
  assert.equal(found.status, 'recommended');
  assert.equal(found.primary?.name, 'changelog');
  assert.deepEqual(found.primary?.matched, ['write', 'changelog', 'entry', 'release']);
  assert.equal(found.primary?.plan, `dbg-skills plan ${REPO} --ref ${commit} --skill skills/changelog`);
  assert.equal(found.primary?.license, null);
  assert.deepEqual(await ask('write a changelog entry for the release', query, { root: await project({ 'package.json': '{}' }) }), found);
  for (const task of ['book a flight to Lisbon', 'release', 'the and of']) {
    const nothing = await ask(task, query);
    assert.deepEqual([nothing.status, nothing.primary, nothing.complementary], ['no-match', null, null], task);
  }
});

test('skills that cannot be used here are left out with a reason', async () => {
  const { query } = await catalog();
  const reasons = async (task: string, options = {}) => {
    const result = await ask(task, query, options);
    assert.equal(result.primary, null, task);
    assert.equal(result.status, 'blocked', task);
    return result.rejected[0].reasons.join('; ');
  };
  assert.match(await reasons('deploy the container image to staging'), /has scripts/);
  assert.equal((await ask('deploy the container image to staging', query, { policy: { allowPrivileged: true } })).primary?.name, 'deploy');
  assert.match(await reasons('tune the garbage collector pauses'), /nobody has reviewed/);
  assert.match(await reasons('design database models and migrations'), /about django/);
  assert.match(await reasons('write a changelog entry for the release', { policy: { licenses: ['MIT'] } }), /license evidence does not match/);
  const django = await project({ 'requirements.txt': 'Django==5.1\n' });
  assert.equal((await ask('design database models and migrations', query, { root: django })).primary?.name, 'django-models');
  // Without a full view of the project, its technology is not a reason.
  const broken = await project({ 'package.json': '{' });
  assert.equal((await ask('design database models and migrations', query, { root: broken })).primary?.name, 'django-models');
  const digest = query.skill('github:77:skills/changelog')?.digest as string;
  const trust = { revoked: [{ digest, files: [], reason: 'test' }] } as unknown as TrustState;
  assert.match(await reasons('write a changelog entry for the release', { trust }), /revoked/);
});

test('an installed skill is named as installed', async () => {
  const { query, provider } = await catalog();
  const root = await project({ 'dbg-skills.json': JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code'], allowPrivileged: false }) });
  const context = { root, provider, cache: new ContentStore(join(base, 'cache')) };
  await applyPlan(context, await planChange(context, { kind: 'add', repository: REPO, ref: 'main', skills: ['changelog'] }));
  const found = await ask('write a changelog entry for the release', query, { root });
  assert.deepEqual([found.primary?.installed, found.primary?.plan], [true, null]);
});

test('a name that a shell could misread gets no command', async () => {
  const { query } = await catalog({ 'skills/a;b/SKILL.md': skill('a-b', 'Write release notes and a changelog entry.') });
  const found = await ask('write a changelog entry for the release', query);
  assert.deepEqual([found.primary?.name, found.primary?.plan], ['a;b', null]);
});

test('the inventory reads manifests per package and skips what the project ignores', async () => {
  const root = await project({
    'package.json': JSON.stringify({ workspaces: ['packages/*'], devDependencies: { typescript: '5' } }),
    'packages/web/package.json': JSON.stringify({ dependencies: { react: '19', next: '16' } }),
    'services/api/pyproject.toml': '[project]\ndependencies = ["fastapi>=0.1"]\n',
    'node_modules/vue/package.json': '{}',
    '.hidden/go.mod': 'module x\n',
    '.gitignore': '/old/\n*.tmp\n',
    'old/Cargo.toml': '[package]\n',
    'main.py': 'import django\n',
  });
  assert.deepEqual(await takeInventory(root), {
    packages: [
      { path: '.', manifests: ['package.json'], technologies: ['javascript', 'typescript'] },
      { path: 'packages/web', manifests: ['package.json'], technologies: ['javascript', 'nextjs', 'react'] },
      { path: 'services/api', manifests: ['pyproject.toml'], technologies: ['fastapi', 'python'] },
    ],
    complete: true,
  });
  assert.deepEqual((await takeInventory(root, 'services/api')).packages.map((item) => item.path), ['services/api']);
  assert.equal((await takeInventory(await project({ 'package.json': '{' }))).complete, false);
  assert.deepEqual(technologiesIn('next.js-forms for React, not reactive'), ['nextjs', 'react']);
});

test('the inventory does not follow links out of the project', { skip: process.platform === 'win32' }, async () => {
  const outside = await project({ 'go.mod': 'module x\n' });
  const root = await project({ 'package.json': '{}' });
  await symlink(outside, join(root, 'linked'));
  await symlink(join(outside, 'go.mod'), join(root, 'go.mod'));
  assert.deepEqual((await takeInventory(root)).packages, [{ path: '.', manifests: ['package.json'], technologies: ['javascript'] }]);
  assert.equal(await projectMain(['recommend', 'x', '--project', root, '--package', 'linked', '--data', (await catalog()).dir]), 1);
});

test('ignore rules follow Git for the supported patterns, in bounded time', () => {
  const rules = parseIgnore('# note\n*.log\n!keep.log\n/top\nlogs/\na/**/z\ndocs/*.md\n', '');
  const cases: Array<[string, boolean, boolean]> = [
    ['x/y.log', false, true], ['x/keep.log', false, false], ['top', true, true], ['x/top', true, false],
    ['x/logs', true, true], ['logs', false, false], ['a/z', false, true], ['a/b/c/z', false, true], ['a/b', true, false],
    ['docs/a.md', false, true], ['docs/x/a.md', false, false],
  ];
  for (const [path, folder, expected] of cases) assert.equal(isIgnored(path, folder, rules), expected, path);
  assert.equal(isIgnored('sub/top', true, parseIgnore('/top', 'sub')), true);
  const started = performance.now();
  isIgnored(Array(200).fill('a'.repeat(200)).join('/'), true, parseIgnore(`${'**/'.repeat(500)}${'*a'.repeat(2_000)}b`, ''));
  assert.ok(performance.now() - started < 2_000);
});

test('the command works offline and checks its input', async () => {
  const { dir } = await catalog();
  const root = await project({ 'package.json': '{}' });
  const run = async (...args: string[]) => {
    const text: string[] = [];
    const streams = [process.stdout, process.stderr].map((stream) => [stream, stream.write] as const);
    for (const [stream] of streams) stream.write = ((chunk: string) => text.push(String(chunk)) > 0) as typeof stream.write;
    try {
      return { code: await projectMain(['recommend', ...args, '--project', root]), text: text.join('') };
    } finally {
      for (const [stream, write] of streams) stream.write = write;
    }
  };
  const json = await run('write a changelog entry for the release', '--data', dir, '--json');
  assert.equal(json.code, 0);
  assert.equal(JSON.parse(json.text).primary.name, 'changelog');
  assert.match((await run('book a flight to Lisbon', '--data', dir)).text, /No skill in the catalog clearly fits/);
  assert.match((await run('x', '--data', join(base, 'nothing'))).text, /no local catalog/);
  assert.equal((await run('x', '--data', dir, '--package', '..')).code, 1);
  assert.equal((await run('x', '--data', dir, '--license', 'Nope')).code, 2);
  assert.equal((await run(' ', '--data', dir)).code, 2);
});
