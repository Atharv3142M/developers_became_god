import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.ts';
import { ContentStore } from '../src/project/content.ts';
import { describeExplanation, explainPack, type Explanation } from '../src/project/explain.ts';
import { planChange } from '../src/project/plan.ts';
import { FixtureProvider, loadFixtureDirectory, textBytes } from '../src/providers/fixture.ts';
import type { Recipe, RecipeEdge } from '../src/scanner/types.ts';
import type { TrustState } from '../src/trust/store.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const REPO = 'fixture/pack';
const id = (name: string) => `github:7:skills/${name}`;
const skill = (name: string, body = 'Work.') => `---\nname: ${name}\ndescription: Test.\n---\n\n${body}\n`;
const PLUGIN = { '.claude-plugin/plugin.json': '{"name": "pack", "version": "1.0.0"}' };

function pack(files: Record<string, string>) {
  const provider = new FixtureProvider({ id: 7, fullName: REPO });
  provider.setBranch('main', provider.addCommit({
    files: new Map(Object.entries(files).map(([path, text]) => [path, textBytes(text)])),
    committedAt: '2026-12-01T00:00:00Z',
  }));
  return provider;
}

function recipe(...edges: Array<[string, RecipeEdge['type'], string]>): Recipe {
  return {
    schemaVersion: 'dbg.recipe/v1', id: 'test', reviewedBy: 'tests', source: { repositoryId: 7 },
    edges: edges.map(([from, type, to]) => ({ from: `skills/${from}`, to: `skills/${to}`, type, scope: 'same-commit', note: `${from} ${type} ${to}.` })),
  };
}

const explain = (provider: FixtureProvider, skills: string[], withRecipe?: Recipe, trust?: TrustState) =>
  explainPack({ provider, repository: REPO, ref: 'main', skills, recipe: withRecipe, trust });
const kinds = (result: Explanation) => result.links.map((link) => [link.from, link.kind, link.name, link.state]);

test('the sample pack: a required sibling comes along, the hook and the rest do not', async () => {
  const provider = new FixtureProvider({ id: 4242, fullName: 'fixture/sample-pack' });
  provider.setBranch('main', provider.addCommit({ files: await loadFixtureDirectory(join(fixtures, 'sample-pack')), committedAt: '2026-12-01T00:00:00Z' }));
  const reviewed = JSON.parse(await readFile(join(fixtures, 'recipes', 'sample-pack.recipe.json'), 'utf8')) as Recipe;
  const options = { provider, repository: 'fixture/sample-pack', ref: 'main', skills: ['debug'] };
  const result = await explainPack({ ...options, recipe: reviewed });
  assert.equal(result.verdict, 'installable');
  assert.deepEqual(result.skills.map((item) => [item.name, item.requested, item.requiredBy]), [
    ['debug', true, []],
    ['verify', false, ['github:4242:skills/debug']],
  ]);
  assert.equal(result.links.length, 1);
  assert.equal(result.links[0].note, 'Test data: debug ends by invoking verify.');
  assert.equal(result.links[0].evidence[0].path, 'skills/debug/SKILL.md');
  assert.deepEqual(result.leftOut, { skills: ['delegated-review', 'startup'], hooks: ['hooks/hooks.json'] });
  assert.deepEqual(result.nativePlugins, [{
    host: 'claude-code', manifest: '.claude-plugin/plugin.json', skills: 4,
    hooks: [{ path: 'hooks/hooks.json', scope: 'startup-only' }], mcpServers: false, commands: false, agents: false,
  }]);
  const text = describeExplanation(result);
  assert.match(text, /debug\n {4}requires verify \(skills\/debug\/SKILL\.md:\d+\): Test data/);
  assert.match(text, /hook hooks\/hooks\.json \(startup-only\)/);
  assert.deepEqual(await explainPack({ ...options, recipe: reviewed }), result);

  // Without the recipe nobody has said whether verify is needed.
  const unreviewed = await explainPack(options);
  assert.equal(unreviewed.verdict, 'needs-review');
  assert.equal(unreviewed.links[0].kind, 'unreviewed');
  assert.deepEqual(unreviewed.skills.map((item) => item.name), ['debug']);
  assert.match(describeExplanation(unreviewed), /mentions verify, not reviewed/);

  const review = await explainPack({ ...options, skills: ['delegated-review'], recipe: reviewed });
  assert.deepEqual(review.skills[0].needsFromHost, ['subagents']);
});

test('required, optional and conflicting skills are told apart', async () => {
  const provider = pack({ 'skills/a/SKILL.md': skill('a'), 'skills/b/SKILL.md': skill('b'), 'skills/c/SKILL.md': skill('c'), 'skills/d/SKILL.md': skill('d') });
  const rules = recipe(['a', 'requires', 'b'], ['a', 'recommends', 'c'], ['d', 'conflicts', 'b']);
  const alone = await explain(provider, ['a'], rules);
  assert.equal(alone.verdict, 'installable');
  assert.deepEqual(alone.skills.map((item) => item.name), ['a', 'b']);
  assert.deepEqual(kinds(alone), [
    [id('a'), 'requires', 'b', 'resolved'],
    [id('a'), 'recommends', 'c', 'resolved'],
    [id('d'), 'conflicts', 'b', 'resolved'],
  ]);
  assert.match(describeExplanation(alone), /goes well with c, which is optional and left out/);
  assert.match(describeExplanation(alone), /skills\/d conflicts with b/);

  const both = await explain(provider, ['a', 'd'], rules);
  assert.equal(both.verdict, 'blocked');
  assert.deepEqual(both.blockers.map((item) => item.code), ['conflict']);
});

test('a cycle and a missing sibling block, and the text ends', async () => {
  const provider = pack({ ...PLUGIN, 'skills/a/SKILL.md': skill('a'), 'skills/b/SKILL.md': skill('b') });
  const cycle = await explain(provider, ['a'], recipe(['a', 'requires', 'b'], ['b', 'requires', 'a']));
  assert.equal(cycle.verdict, 'blocked');
  assert.deepEqual(cycle.blockers.map((item) => item.code), ['dependency-cycle']);
  assert.match(describeExplanation(cycle), /requires a: b requires a\. \[this closes a cycle\]/);

  const missing = await explain(provider, ['a'], recipe(['a', 'requires', 'gone']));
  // The plugin would not have the missing skill either, so it is not offered as the way out.
  assert.equal(missing.verdict, 'blocked');
  assert.deepEqual(missing.blockers.map((item) => item.code), ['missing-required-sibling']);
  assert.match(describeExplanation(missing), /requires gone, which is not at this commit/);
});

test('files outside the skills folder leave only the plugin, if there is one', async () => {
  const files = { 'docs/guide.md': 'Guide.\n', 'skills/shared.md': 'Shared.\n', 'skills/a/SKILL.md': skill('a', 'Read [the guide](../../docs/guide.md) and [shared](../shared.md).'), 'skills/b/SKILL.md': skill('b', 'Read [shared](../shared.md).') };
  const native = await explain(pack({ ...PLUGIN, ...files }), ['a', 'b']);
  assert.equal(native.verdict, 'native-only');
  assert.deepEqual(native.sharedFiles, [
    { path: 'docs/guide.md', usedBy: [id('a')] },
    { path: 'skills/shared.md', usedBy: [id('a'), id('b')] },
  ]);
  const without = await explain(pack(files), ['a']);
  assert.equal(without.verdict, 'blocked');
  assert.match(describeExplanation(without), /This pack has no plugin that the scanner knows/);
});

test('scripts need consent, and a revoked skill is blocked', async () => {
  const provider = pack({ ...PLUGIN, 'skills/a/SKILL.md': skill('a'), 'skills/a/run.sh': 'echo hi\n' });
  const result = await explain(provider, ['a']);
  assert.equal(result.verdict, 'needs-consent');
  assert.deepEqual(result.skills[0].privileges, ['script: a/run.sh']);
  assert.equal(result.skills[0].license?.status, 'none-found');

  const digest = result.skills[0].digest as string;
  const trust = { revoked: [{ digest, files: [], reason: 'Test.' }] } as unknown as TrustState;
  const revoked = await explain(provider, ['a'], undefined, trust);
  assert.equal(revoked.verdict, 'blocked');
  assert.deepEqual(revoked.blockers.map((item) => item.code), ['revoked']);
});

test('an incomplete listing is said, not passed', async () => {
  const provider = pack({ 'skills/a/SKILL.md': skill('a') });
  const getTree = provider.getTree.bind(provider);
  provider.getTree = async (...args) => ({ ...(await getTree(...args)), truncated: true });
  const result = await explain(provider, ['a']);
  assert.equal(result.coverage, 'partial');
  assert.notEqual(result.verdict, 'installable');
  assert.match(describeExplanation(result), /was not read completely/);
});

test('explain and plan agree, and explain writes nothing', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'dbg-explain-')));
  try {
    const provider = pack({
      'docs/guide.md': 'Guide.\n',
      'skills/a/SKILL.md': skill('a', 'Use [b](../b/SKILL.md).'),
      'skills/b/SKILL.md': skill('b'),
      'skills/c/SKILL.md': skill('c', 'Read [the guide](../../docs/guide.md).'),
    });
    await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['codex'], allowPrivileged: true }));
    const context = { root, provider, cache: new ContentStore(join(root, 'cache')), trust: null };
    for (const name of ['a', 'b', 'c']) {
      const plan = await planChange(context, { kind: 'add', repository: REPO, ref: 'main', skills: [name] });
      const result = await explain(provider, [name]);
      assert.deepEqual(result.blockers, plan.blockers, name);
    }
    await rm(join(root, 'cache'), { recursive: true });
    const before = await readdir(root);
    await explain(provider, ['a']);
    assert.deepEqual(await readdir(root), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the command prints text or JSON, and its exit code says whether it can be installed', async (t) => {
  const provider = pack({ 'skills/a/SKILL.md': skill('a', 'Use [b](../b/SKILL.md).'), 'skills/b/SKILL.md': skill('b\u202e') });
  let out = '';
  // The test runner reports through the same stdout, in buffers. Those pass.
  const capture = (stream: NodeJS.WriteStream) => {
    const write = stream.write.bind(stream) as (chunk: unknown, ...rest: unknown[]) => boolean;
    return t.mock.method(stream, 'write', ((chunk: unknown, ...rest: unknown[]) => {
      if (typeof chunk !== 'string') return write(chunk, ...rest);
      out += chunk;
      return true;
    }) as typeof stream.write);
  };
  const run = async (...args: string[]) => {
    out = '';
    const mocks = [capture(process.stdout), capture(process.stderr)];
    try {
      return await main(['explain', ...args], provider);
    } finally {
      for (const mock of mocks) mock.mock.restore();
    }
  };
  assert.equal(await run(REPO, '--ref', 'main', '--skill', 'skills/b'), 0);
  assert.ok(!out.includes('\u202e'));
  assert.equal(await run(REPO, '--ref', 'main', '--skill', 'a', '--json'), 3);
  assert.equal(JSON.parse(out).schemaVersion, 'dbg.explain/v1');
  assert.equal(await run(REPO, '--ref', 'main'), 2);
  assert.equal(await run(REPO, '--ref', 'main', '--skill', 'nope'), 1);
  assert.match(out, /no skill named nope/);
});
