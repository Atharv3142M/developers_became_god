import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.ts';
import { FixtureProvider, loadFixtureDirectory, textBytes, type FixtureFiles } from '../src/providers/fixture.ts';
import { GitHubProvider } from '../src/providers/github.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { validateRecipe } from '../src/scanner/recipe.ts';
import { scanRepository, serializeScan, type ScanOptions } from '../src/scanner/scan.ts';
import type { Recipe, RepoCoordinates, ResolvedRef, ScanResult, TreeListing } from '../src/scanner/types.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const REPO = 'fixture/sample-pack';
const REPO_ID = 4242;
const DEBUG = `github:${REPO_ID}:skills/debug`;
const VERIFY = `github:${REPO_ID}:skills/verify`;
const STARTUP = `github:${REPO_ID}:skills/startup`;
const REVIEW = `github:${REPO_ID}:skills/delegated-review`;

async function samplePack(): Promise<FixtureFiles> {
  return loadFixtureDirectory(join(fixtures, 'sample-pack'));
}

async function recipe(): Promise<Recipe> {
  return JSON.parse(await readFile(join(fixtures, 'recipes', 'sample-pack.recipe.json'), 'utf8'));
}

function providerWith(files: FixtureFiles, extra: Partial<Parameters<FixtureProvider['addCommit']>[0]> = {}) {
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const sha = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z', ...extra });
  provider.setBranch('main', sha);
  provider.setTag('v1.0.0', sha);
  return { provider, sha };
}

function scan(provider: FixtureProvider, options: Partial<ScanOptions> = {}): Promise<ScanResult> {
  return scanRepository({ provider, repository: REPO, ref: 'v1.0.0', ...options });
}

function edit(files: FixtureFiles, path: string, text: string | null): FixtureFiles {
  const copy = new Map(files);
  if (text === null) copy.delete(path);
  else copy.set(path, textBytes(text));
  return copy;
}

// ---------------------------------------------------------------------------
// Pack discovery
// ---------------------------------------------------------------------------

test('scanning the sample pack finds four modules, one pack, one host variant and runs no hooks', async () => {
  const { provider, sha } = providerWith(await samplePack());
  const result = await scan(provider);

  assert.equal(result.schemaVersion, 'dbg.scan/v1');
  assert.equal(result.revision.commit, sha);
  assert.equal(result.revision.refKind, 'tag');
  assert.equal(result.source.repositoryId, REPO_ID);
  assert.equal(result.source.alias, REPO);
  assert.equal(result.coverage.state, 'complete');
  assert.deepEqual(result.modules.map((module) => module.name), ['debug', 'delegated-review', 'startup', 'verify']);
  assert.ok(result.modules.every((module) => module.status === 'indexed' && module.digest?.startsWith('sha256:')));
  assert.equal(result.packages.length, 1);
  assert.equal(result.packages[0].kind, 'pack');
  assert.equal(result.packages[0].name, 'sample-pack');

  const native = result.distribution.filter((item) => item.target === 'native-plugin');
  assert.equal(native.length, 1);
  assert.equal(native[0].host, 'claude-code');
  assert.equal(native[0].versionOwner, 'host');
  assert.deepEqual(native[0].components.hooks, ['hooks/hooks.json']);

  assert.equal(result.hooks.length, 1);
  assert.deepEqual(result.hooks[0].events, ['SessionStart']);
  assert.equal(result.hooks[0].executed, false);
  assert.equal(process.exitCode ?? 0, 0, 'the hook command exits 99 if it ever runs');
});

test('a sibling mention is reported as an unresolved observation with evidence', async () => {
  const { provider } = providerWith(await samplePack());
  const result = await scan(provider);
  const edge = result.dependencies.find((item) => item.from === DEBUG && item.to === VERIFY);
  assert.ok(edge);
  assert.equal(edge.basis, 'observed');
  assert.equal(edge.status, 'unresolved');
  assert.equal(edge.relation, 'references');
  assert.ok(edge.evidence.some((item) => item.path === 'skills/debug/SKILL.md' && item.line === 11));

  const plan = (await scan(provider, { select: ['debug'] })).selection;
  assert.ok(plan);
  assert.equal(plan.status, 'needs-review');
  assert.deepEqual(plan.unresolved, [edge.id]);
  assert.deepEqual(plan.modules.map((module) => module.id), [DEBUG]);
});

test('selecting debug with the reviewed recipe includes verify and reference files from the same commit', async () => {
  const { provider, sha } = providerWith(await samplePack());
  const result = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  const plan = result.selection;
  assert.ok(plan);
  assert.equal(plan.status, 'complete');
  assert.equal(plan.commit, sha);
  assert.equal(plan.sameCommit, true);
  assert.deepEqual(plan.modules, [
    { id: DEBUG, reason: 'selected' },
    { id: VERIFY, reason: `required by ${DEBUG}` },
  ]);
  assert.deepEqual(plan.files.map((file) => file.path), [
    'skills/debug/SKILL.md',
    'skills/debug/references/trace-guide.md',
    'skills/verify/SKILL.md',
  ]);
  assert.ok(plan.files.every((file) => /^[0-9a-f]{64}$/.test(file.sha256 ?? '') && /^[0-9a-f]{40}$/.test(file.blobSha)));
  assert.match(plan.closureDigest ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(plan.excluded.modules.map((module) => module.id).sort(), [REVIEW, STARTUP]);
  assert.deepEqual(plan.excluded.hooks.map((hook) => hook.path), ['hooks/hooks.json']);
  assert.match(plan.excluded.hooks[0].reason, /startup-only/);
  assert.deepEqual(plan.blockers, []);

  const edge = result.dependencies.find((item) => item.from === DEBUG && item.to === VERIFY);
  assert.equal(edge?.basis, 'recipe');
  assert.equal(edge?.status, 'resolved');
  assert.equal(edge?.relation, 'requires');
  assert.ok(edge?.evidence.length, 'the reviewed edge keeps the observed evidence');

  const review = result.modules.find((module) => module.id === REVIEW);
  assert.deepEqual(review?.capabilities, ['subagents']);
  assert.equal(review?.capabilityHints[0]?.capability, 'subagents');
  const reviewPlan = (await scan(provider, { recipe: await recipe(), select: ['delegated-review'] })).selection;
  assert.deepEqual(reviewPlan?.requirements.capabilities, ['subagents']);
});

test('a missing required sibling keeps the source indexed and explains why the slice cannot install', async () => {
  const files = edit(await samplePack(), 'skills/verify/SKILL.md', null);
  const { provider } = providerWith(files);
  const result = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  assert.deepEqual(result.modules.map((module) => module.name), ['debug', 'delegated-review', 'startup']);
  const edge = result.dependencies.find((item) => item.from === DEBUG && item.basis === 'recipe');
  assert.equal(edge?.status, 'broken');
  assert.equal(edge?.targetFound, false);
  const plan = result.selection;
  assert.equal(plan?.status, 'blocked');
  assert.ok(plan?.blockers.some((item) => item.code === 'missing-required-sibling'));
  assert.ok(plan?.blockers.some((item) => item.code === 'dangling-reference'));
});

test('an unresolved relative target blocks the slice even when the sibling exists', async () => {
  const pack = await samplePack();
  const original = new TextDecoder().decode(pack.get('skills/debug/SKILL.md'));
  const files = edit(pack, 'skills/debug/SKILL.md', original.replace('../verify/SKILL.md', '../verifier/SKILL.md'));
  const { provider } = providerWith(files);
  const result = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  const debug = result.modules.find((module) => module.id === DEBUG);
  assert.equal(debug?.status, 'blocked');
  const reference = debug?.references.find((item) => item.raw === '../verifier/SKILL.md');
  assert.equal(reference?.status, 'missing');
  assert.equal(result.selection?.status, 'blocked');
  assert.ok(result.selection?.blockers.some((item) => item.code === 'dangling-reference'));
});

test('a root skill is a standalone package', async () => {
  const files: FixtureFiles = new Map([
    ['SKILL.md', textBytes('---\nname: lonely\ndescription: Use for one thing.\n---\n\nSee [notes](notes/usage.md).\n\n```md\nExample only: [guide](missing/guide.md)\n```\n')],
    ['notes/usage.md', textBytes('# Usage\n')],
    ['README.md', textBytes('# Lonely skill\n')],
  ]);
  const provider = new FixtureProvider({ id: 7, fullName: 'fixture/lonely' });
  provider.setBranch('main', provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' }));
  const result = await scanRepository({ provider, repository: 'fixture/lonely', ref: 'main' });
  assert.equal(result.modules.length, 1);
  assert.equal(result.modules[0].discovery, 'root-skill');
  assert.equal(result.modules[0].id, 'github:7:.');
  assert.equal(result.packages[0].kind, 'standalone-skill');
  assert.deepEqual(result.modules[0].references.map((ref) => [ref.raw, ref.status]), [['notes/usage.md', 'internal']]);
  assert.equal(result.modules[0].status, 'indexed', 'links inside fenced examples are not references');
});

test('a marketplace with nested plugin folders yields one package per plugin', async () => {
  const skill = (name: string) => textBytes(`---\nname: ${name}\ndescription: Use for ${name}.\n---\n`);
  const files: FixtureFiles = new Map([
    ['.claude-plugin/marketplace.json', textBytes(JSON.stringify({ name: 'm', plugins: [{ name: 'alpha', source: './plugins/alpha' }, { name: 'beta', source: './plugins/beta' }] }))],
    ['.agents/plugins/marketplace.json', textBytes(JSON.stringify({ name: 'm', plugins: [{ name: 'alpha', source: { source: 'local', path: './plugins/alpha' } }] }))],
    ['plugins/alpha/.claude-plugin/plugin.json', textBytes(JSON.stringify({ name: 'alpha', version: '2.0.0' }))],
    ['plugins/alpha/.codex-plugin/plugin.json', textBytes(JSON.stringify({ name: 'alpha', version: '2.0.0', skills: './skills/' }))],
    ['plugins/alpha/skills/one/SKILL.md', skill('one')],
    ['plugins/alpha/skills/two/SKILL.md', skill('two')],
    ['plugins/beta/skills/three/SKILL.md', skill('three')],
  ]);
  const provider = new FixtureProvider({ id: 8, fullName: 'fixture/market' });
  provider.setBranch('main', provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' }));
  const result = await scanRepository({ provider, repository: 'fixture/market', ref: 'main' });
  const alpha = result.packages.find((item) => item.path === 'plugins/alpha');
  const beta = result.packages.find((item) => item.path === 'plugins/beta');
  assert.equal(alpha?.name, 'alpha');
  assert.equal(alpha?.version, '2.0.0');
  assert.deepEqual(alpha?.modules, ['github:8:plugins/alpha/skills/one', 'github:8:plugins/alpha/skills/two']);
  assert.deepEqual(beta?.modules, ['github:8:plugins/beta/skills/three']);
  const marketplace = result.manifests.find((item) => item.path === '.claude-plugin/marketplace.json');
  assert.deepEqual(marketplace?.plugins.map((item) => item.resolvedPath), ['plugins/alpha', 'plugins/beta']);
  const codex = result.manifests.find((item) => item.path === 'plugins/alpha/.codex-plugin/plugin.json');
  assert.deepEqual(codex?.declares.skills, { kind: 'string', paths: ['plugins/alpha/skills'] });
  const hosts = result.distribution.filter((item) => item.target === 'native-plugin').map((item) => item.host).sort();
  assert.deepEqual(hosts, ['claude-code', 'codex']);
});

test('generated host copies and examples are recorded but not indexed as publishers', async () => {
  const pack = await samplePack();
  const files = new Map(pack);
  files.set('.agents/skills/debug/SKILL.md', pack.get('skills/debug/SKILL.md') as Uint8Array);
  files.set('.agents/skills/debug/references/trace-guide.md', pack.get('skills/debug/references/trace-guide.md') as Uint8Array);
  files.set('examples/demo-skill/SKILL.md', textBytes('---\nname: demo-skill\ndescription: Example.\n---\n'));
  files.set('skills/debug/examples/inner/SKILL.md', textBytes('---\nname: inner\ndescription: Nested.\n---\n'));
  const { provider } = providerWith(files);
  const result = await scan(provider);
  assert.deepEqual(result.modules.map((module) => module.name), ['debug', 'delegated-review', 'startup', 'verify']);
  assert.deepEqual(
    result.ignoredCopies.map((item) => [item.path, item.reason, item.duplicateOf]),
    [
      ['.agents/skills/debug', 'generated-host-copy', DEBUG],
      ['examples/demo-skill', 'example-or-fixture', null],
      ['skills/debug/examples/inner', 'example-or-fixture', null],
    ],
  );
});

test('a plugin with a declared hook file records it without running it', async () => {
  const files = edit(
    await samplePack(),
    '.claude-plugin/plugin.json',
    JSON.stringify({ name: 'sample-pack', version: '1.0.0', hooks: './hooks/extra.json', mcpServers: { db: { command: 'node' } } }),
  );
  files.set('hooks/extra.json', textBytes(JSON.stringify({ hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'exit 99' }] }] } })));
  const { provider } = providerWith(files);
  const result = await scan(provider);
  const extra = result.hooks.find((hook) => hook.path === 'hooks/extra.json');
  assert.deepEqual(extra?.declaredBy, ['.claude-plugin/plugin.json']);
  assert.deepEqual(extra?.events, ['PreToolUse']);
  assert.deepEqual(extra?.commands, ['exit 99']);
  assert.equal(extra?.executed, false);
  const native = result.distribution.find((item) => item.target === 'native-plugin');
  assert.deepEqual(native?.components.hooks, ['hooks/extra.json', 'hooks/hooks.json']);
  assert.equal(native?.components.mcpServers, true);
});

// ---------------------------------------------------------------------------
// Repeat crawls, changes and ordering
// ---------------------------------------------------------------------------

test('an unchanged scan is byte-identical and creates no new artifacts', async () => {
  const { provider } = providerWith(await samplePack());
  const first = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  const second = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  assert.equal(serializeScan(first), serializeScan(second));
  const third = await scan(provider, { previous: JSON.parse(serializeScan(first)) });
  assert.equal(third.comparison?.pointer, 'unchanged');
  assert.equal(third.comparison?.advancePointer, false);
  assert.deepEqual(third.comparison?.newArtifacts, []);
  assert.ok(third.comparison?.modules.every((module) => module.change === 'unchanged'));
});

test('changing only a reference file publishes a new slice digest and leaves other modules alone', async () => {
  const pack = await samplePack();
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const before = provider.addCommit({ files: pack, committedAt: '2026-12-01T00:00:00Z' });
  const changed = edit(pack, 'skills/debug/references/trace-guide.md', '# Trace guide\n\nNew advice.\n');
  const after = provider.addCommit({ files: changed, committedAt: '2026-12-02T00:00:00Z' });
  provider.setBranch('main', before);
  const old = await scanRepository({ provider, repository: REPO, ref: 'main', recipe: await recipe(), select: ['debug'] });
  provider.setBranch('main', after);
  const next = await scanRepository({ provider, repository: REPO, ref: 'main', recipe: await recipe(), select: ['debug'], previous: old });

  const skillFile = (result: ScanResult) => result.modules.find((module) => module.id === DEBUG)?.files.find((file) => file.path === 'skills/debug/SKILL.md');
  assert.equal(skillFile(old)?.sha256, skillFile(next)?.sha256, 'SKILL.md is byte-identical');
  assert.notEqual(old.selection?.closureDigest, next.selection?.closureDigest);
  const changes = Object.fromEntries((next.comparison?.modules ?? []).map((module) => [module.id, module.change]));
  assert.equal(changes[DEBUG], 'changed');
  assert.equal(changes[VERIFY], 'unchanged');
  // Branch commits are not ordered by this scanner, so the pointer does not advance without upstream proof.
  assert.equal(next.comparison?.pointer, 'uncertain-order');
  assert.equal(next.comparison?.advancePointer, false);
  const newDebug = next.modules.find((module) => module.id === DEBUG)?.digest;
  assert.deepEqual(next.comparison?.newArtifacts, [newDebug]);
  assert.ok(next.comparison?.retainedArtifacts.includes(old.modules.find((module) => module.id === DEBUG)?.digest as string));
  assert.ok(next.comparison?.notes.some((note) => /previous digest/.test(note)));
});

test('a replayed older event does not move the current pointer', async () => {
  const pack = await samplePack();
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const older = provider.addCommit({ files: pack, committedAt: '2026-12-01T00:00:00Z' });
  const newer = provider.addCommit({ files: edit(pack, 'skills/verify/SKILL.md', '---\nname: verify\ndescription: v2\n---\n'), committedAt: '2026-12-05T00:00:00Z' });
  provider.setBranch('main', newer);
  const current = await scanRepository({ provider, repository: REPO, ref: 'main' });
  const replay = await scanRepository({ provider, repository: REPO, ref: older, previous: current });
  assert.equal(replay.revision.refKind, 'commit');
  assert.equal(replay.comparison?.pointer, 'commit-pinned');
  assert.equal(replay.comparison?.advancePointer, false);
});

test('a moved tag keeps old records and requires fresh admission', async () => {
  const pack = await samplePack();
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const first = provider.addCommit({ files: pack, committedAt: '2026-12-01T00:00:00Z' });
  const second = provider.addCommit({ files: edit(pack, 'skills/debug/SKILL.md', '---\nname: debug\ndescription: moved\n---\n'), committedAt: '2026-11-01T00:00:00Z' });
  provider.setTag('v1.0.0', first);
  const original = await scan(provider);
  provider.setTag('v1.0.0', second);
  const moved = await scan(provider, { previous: original });
  assert.equal(moved.comparison?.pointer, 'tag-moved');
  assert.equal(moved.comparison?.requiresFreshAdmission, true);
  assert.equal(moved.comparison?.previous.commit, first);
  assert.ok(moved.comparison?.retainedArtifacts.length === 4);
});

// ---------------------------------------------------------------------------
// Safety, partial results and inputs
// ---------------------------------------------------------------------------

test('unsafe paths, symlinks and case collisions are reported and never read', async () => {
  const files = new Map(await samplePack());
  files.set('skills/debug/NOTES.md', textBytes('a'));
  files.set('skills/debug/notes.md', textBytes('b'));
  files.set('skills/startup/con.md', textBytes('reserved'));
  const { provider } = providerWith(files, {
    extraEntries: [
      { path: 'skills/debug/escape', mode: '120000', type: 'blob', sha: 'a'.repeat(40), size: 20 },
      { path: 'skills/debug/../../etc/passwd', mode: '100644', type: 'blob', sha: 'b'.repeat(40), size: 10 },
    ],
  });
  const result = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  const unsafe = result.diagnostics.filter((item) => item.code === 'unsafe-entry').map((item) => item.path);
  assert.deepEqual(unsafe.sort(), [
    'skills/debug/../../etc/passwd',
    'skills/debug/NOTES.md',
    'skills/debug/escape',
    'skills/debug/notes.md',
    'skills/startup/con.md',
  ]);
  for (const path of unsafe) assert.ok(!provider.reads.includes(path as string), `${path} must not be read`);
  assert.equal(result.modules.find((module) => module.id === DEBUG)?.status, 'blocked');
  assert.equal(result.selection?.status, 'blocked');
  assert.ok(result.selection?.blockers.some((item) => item.code === 'unsafe-entry'));
});

test('a truncated tree returns a partial state and an unconfirmed closure', async () => {
  const { provider } = providerWith(await samplePack(), { truncated: true });
  const result = await scan(provider, { recipe: await recipe(), select: ['debug'] });
  assert.equal(result.coverage.state, 'partial');
  assert.equal(result.coverage.truncated, true);
  assert.ok(result.coverage.gaps.some((gap) => gap.code === 'tree-truncated'));
  assert.notEqual(result.selection?.status, 'complete');
});

test('bytes that do not match the tree blob id are rejected', async () => {
  const { provider } = providerWith(await samplePack());
  provider.tamper.set('skills/verify/SKILL.md', textBytes('---\nname: verify\ndescription: swapped\n---\n'));
  const result = await scan(provider);
  const verify = result.modules.find((module) => module.id === VERIFY);
  assert.equal(verify?.status, 'blocked');
  assert.equal(verify?.digest, null);
  assert.ok(result.diagnostics.some((item) => item.code === 'integrity-mismatch'));
});

test('inputs are validated before any provider call', async () => {
  const { provider } = providerWith(await samplePack());
  const fails = (options: Partial<ScanOptions>, code: string) =>
    assert.rejects(scanRepository({ provider, repository: REPO, ref: 'main', ...options }), (error) => error instanceof ScanError && error.code === code);
  await fails({ repository: 'https://example.com/a/b' }, 'invalid-input');
  await fails({ repository: 'not a repo' }, 'invalid-input');
  await fails({ ref: '' }, 'invalid-input');
  await fails({ ref: 'main..other' }, 'invalid-input');
  await fails({ ref: 'missing' }, 'not-found');
  await fails({ select: ['nope'] }, 'invalid-input');
  const privateProvider = new FixtureProvider({ id: 9, fullName: 'fixture/secret', private: true });
  await assert.rejects(
    scanRepository({ provider: privateProvider, repository: 'fixture/secret', ref: 'main' }),
    (error) => error instanceof ScanError && error.code === 'private-repository',
  );
});

test('a recipe for another repository is not applied', async () => {
  const { provider } = providerWith(await samplePack());
  const other = { ...(await recipe()), source: { alias: 'someone/else' } };
  const result = await scan(provider, { recipe: other, select: ['debug'] });
  assert.equal(result.recipe, null);
  assert.ok(result.diagnostics.some((item) => item.code === 'recipe-source-mismatch'));
  assert.equal(result.selection?.status, 'needs-review');
});

// ---------------------------------------------------------------------------
// Review findings: partial scans, cross-ref comparisons, graph constraints,
// shared-file closure and portable MCP metadata
// ---------------------------------------------------------------------------

test('a truncated scan never reports unseen skills as removed or advances the pointer', async () => {
  const pack = await samplePack();
  const full = providerWith(pack).provider;
  const previous = await scan(full);
  const truncatedProvider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const moved = truncatedProvider.addCommit({
    files: edit(pack, 'README.md', '# moved\n'),
    committedAt: '2026-12-03T00:00:00Z',
    truncated: true,
  });
  truncatedProvider.setTag('v1.0.0', moved);
  const current = await scan(truncatedProvider, { previous });
  assert.equal(current.coverage.state, 'partial');
  const changes = current.comparison?.modules ?? [];
  assert.ok(!changes.some((item) => item.change === 'removed'), 'nothing is removed on a partial listing');
  assert.ok(changes.some((item) => item.change === 'unknown'), 'unseen skills are unknown');
  assert.equal(current.comparison?.pointer, 'tag-moved');
  assert.equal(current.comparison?.advancePointer, false);
  assert.equal(current.comparison?.requiresFreshAdmission, true);
});

test('comparing scans from different branches does not move either pointer', async () => {
  const pack = await samplePack();
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  provider.setBranch('main', provider.addCommit({ files: pack, committedAt: '2026-12-01T00:00:00Z' }));
  provider.setBranch('next', provider.addCommit({ files: edit(pack, 'skills/verify/SKILL.md', '---\nname: verify\ndescription: next\n---\n'), committedAt: '2026-12-09T00:00:00Z' }));
  const main = await scanRepository({ provider, repository: REPO, ref: 'main' });
  const next = await scanRepository({ provider, repository: REPO, ref: 'next', previous: main });
  assert.equal(next.comparison?.pointer, 'different-ref');
  assert.equal(next.comparison?.advancePointer, false);
  assert.deepEqual(next.comparison?.modules, []);
});

const FINISH = 'skills/finish';

async function withSkill(name: string, body: string): Promise<FixtureFiles> {
  return edit(await samplePack(), `skills/${name}/SKILL.md`, `---\nname: ${name}\ndescription: Use for ${name}.\n---\n${body}\n`);
}

test('a conflict is checked after the whole required closure, so debug → verify → finish is blocked', async () => {
  const files = edit(await withSkill('verify', 'Before done, use the finish skill.'), 'skills/finish/SKILL.md', '---\nname: finish\ndescription: Use to finish.\n---\n');
  const { provider } = providerWith(files);
  const reviewed = {
    ...(await recipe()),
    edges: [
      { from: 'skills/debug', to: 'skills/verify', type: 'requires', scope: 'same-commit' },
      { from: 'skills/verify', to: 'skills/finish', type: 'requires', scope: 'same-commit' },
      { from: 'skills/debug', to: 'skills/finish', type: 'conflicts', scope: 'same-commit' },
    ],
  } as Recipe;
  const result = await scan(provider, { recipe: reviewed, select: ['debug'] });
  assert.deepEqual(result.selection?.modules.map((item) => item.id).sort(), [DEBUG, VERIFY, `github:${REPO_ID}:${FINISH}`].sort());
  assert.equal(result.selection?.status, 'blocked');
  const conflict = result.selection?.blockers.find((item) => item.code === 'conflict');
  assert.ok(conflict, 'conflict is reported');
  assert.match(conflict.message, /debug conflicts with finish/);
});

test('a required dependency cycle is blocked and names every skill in it', async () => {
  const { provider } = providerWith(await samplePack());
  const reviewed = {
    ...(await recipe()),
    edges: [
      { from: 'skills/debug', to: 'skills/verify', type: 'requires', scope: 'same-commit' },
      { from: 'skills/verify', to: 'skills/debug', type: 'requires', scope: 'same-commit' },
    ],
  } as Recipe;
  const result = await scan(provider, { recipe: reviewed, select: ['debug'] });
  assert.equal(result.selection?.status, 'blocked');
  const cycle = result.selection?.blockers.find((item) => item.code === 'dependency-cycle');
  assert.ok(cycle, 'cycle is reported');
  assert.match(cycle.message, /debug, verify/);
});

test('a link inside a shared guide is followed into the closure and changes the digest', async () => {
  const guideFiles = async (template: string): Promise<FixtureFiles> => {
    const files = new Map(await samplePack());
    files.set('skills/guided/SKILL.md', textBytes('---\nname: guided\ndescription: Use for guided work.\n---\n\nRead [the guide](../../shared/guide.md).\n'));
    files.set('shared/guide.md', textBytes('# Guide\n\nFill in the [template](template.md).\n'));
    files.set('shared/template.md', textBytes(template));
    return files;
  };
  const first = providerWith(await guideFiles('# Template v1\n')).provider;
  const reviewed = await scanRepository({ provider: first, repository: REPO, ref: 'v1.0.0', select: ['guided'] });
  const guided = reviewed.modules.find((module) => module.name === 'guided');
  assert.deepEqual(guided?.sharedFiles.map((file) => file.path), ['shared/guide.md', 'shared/template.md']);
  assert.equal(reviewed.selection?.status, 'complete');
  assert.deepEqual(reviewed.selection?.files.map((file) => file.path), ['shared/guide.md', 'shared/template.md', 'skills/guided/SKILL.md']);

  const second = providerWith(await guideFiles('# Template v2\n')).provider;
  const changed = await scanRepository({ provider: second, repository: REPO, ref: 'v1.0.0', select: ['guided'] });
  const changedGuided = changed.modules.find((module) => module.name === 'guided');
  assert.notEqual(changedGuided?.digest, guided?.digest, 'a change to the template changes the module digest');
  assert.equal(
    changedGuided?.files.find((file) => file.path === 'skills/guided/SKILL.md')?.sha256,
    guided?.files.find((file) => file.path === 'skills/guided/SKILL.md')?.sha256,
    'SKILL.md bytes are unchanged',
  );
});

test('a shared-file closure deeper than the link limit is needs-review, not complete', async () => {
  const files = new Map(await samplePack());
  files.set('skills/guided/SKILL.md', textBytes('---\nname: guided\ndescription: Use for guided work.\n---\n\nRead [the guide](../../shared/guide.md).\n'));
  files.set('shared/guide.md', textBytes('See [the template](template.md).\n'));
  files.set('shared/template.md', textBytes('# Template\n'));
  const { provider } = providerWith(files);
  const result = await scan(provider, { select: ['guided'], limits: { maxLinkDepth: 1 } });
  const plan = result.selection;
  assert.equal(plan?.status, 'needs-review');
  assert.ok(plan?.unresolved.some((item) => item.startsWith('closure:') && item.includes('link-depth')));
});

test('a root mcp.json makes a portable plugin an MCP-carrying native target, and a legacy .mcp.json still counts', async () => {
  const files = new Map(await samplePack());
  files.set('plugin.json', textBytes(JSON.stringify({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'portable', version: '1.0.0' })));
  files.set('mcp.json', textBytes(JSON.stringify({ mcpServers: { db: { command: 'node', args: ['server.js'] } } })));
  const { provider } = providerWith(files);
  const result = await scan(provider);
  const portable = result.distribution.find((item) => item.target === 'native-plugin' && item.host === null);
  assert.ok(portable, 'portable manifest is a native target');
  assert.equal(portable.components.mcpServers, true);
  assert.deepEqual(portable.components.mcpFiles, ['mcp.json']);

  const legacy = new Map(await samplePack());
  legacy.set('.mcp.json', textBytes('{"mcpServers":{}}'));
  const legacyResult = await scan(providerWith(legacy).provider);
  const claude = legacyResult.distribution.find((item) => item.target === 'native-plugin' && item.host === 'claude-code');
  assert.equal(claude?.components.mcpServers, true);
  assert.deepEqual(claude?.components.mcpFiles, ['.mcp.json']);
});

class PartialTree extends FixtureProvider {
  override async getTree(repo: RepoCoordinates, resolved: ResolvedRef): Promise<TreeListing> {
    return { ...(await super.getTree(repo, resolved)), truncated: true };
  }
}

const GUIDE_DEBUG = '---\nname: debug\ndescription: Use for debugging.\n---\n\nFollow the [guide](../../shared/guide.md) step by step.\n';

async function guideFixture(): Promise<FixtureFiles> {
  const files = new Map(await samplePack());
  files.set('skills/debug/SKILL.md', textBytes(GUIDE_DEBUG));
  files.set('shared/guide.md', textBytes('# Guide\n\nFill in the [template](../skills/verify/template.md).\n'));
  files.set('skills/verify/template.md', textBytes('# Template\n'));
  return files;
}

test('a shared guide that links into verify is an observed dependency, so debug alone needs review', async () => {
  const { provider } = providerWith(await guideFixture());
  const result = await scan(provider, { select: ['debug'] });
  const edge = result.dependencies.find((item) => item.from === DEBUG && item.to === VERIFY);
  assert.ok(edge, 'the guide link is recorded as a dependency');
  assert.equal(edge.basis, 'observed');
  assert.equal(edge.status, 'unresolved');
  assert.deepEqual(edge.evidence, [{ path: 'shared/guide.md', line: 3, excerpt: 'Fill in the [template](../skills/verify/template.md).' }]);
  assert.equal(result.selection?.status, 'needs-review');
  assert.deepEqual(result.selection?.unresolved, [edge.id]);
  assert.ok(!result.selection?.files.some((file) => file.path === 'skills/verify/template.md'));
});

test('a shared guide with verify in the closure includes the template and is complete', async () => {
  const { provider } = providerWith(await guideFixture());
  const result = await scan(provider, { select: ['debug', 'verify'] });
  assert.equal(result.selection?.status, 'complete');
  assert.ok(result.selection?.files.some((file) => file.path === 'skills/verify/template.md'));
  assert.ok(result.selection?.files.some((file) => file.path === 'shared/guide.md'));
});

test('a shared guide linking to a missing template blocks a complete slice', async () => {
  const files = await guideFixture();
  files.delete('skills/verify/template.md');
  const { provider } = providerWith(files);
  const result = await scan(provider, { select: ['debug', 'verify'] });
  assert.equal(result.selection?.status, 'blocked');
  const blocker = result.selection?.blockers.find((item) => item.code === 'dangling-reference');
  assert.ok(blocker, 'the missing target is reported');
  assert.equal(blocker.path, 'shared/guide.md');
  assert.match(blocker.message, /template\.md/);
});

test('the same missing template on a partial tree requires review instead of completing', async () => {
  const files = await guideFixture();
  files.delete('skills/verify/template.md');
  const provider = new PartialTree({ id: REPO_ID, fullName: REPO });
  provider.setTag('v1.0.0', provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' }));
  const result = await scan(provider, { select: ['debug', 'verify'] });
  assert.equal(result.coverage.state, 'partial');
  assert.equal(result.selection?.status, 'needs-review');
  assert.ok(result.selection?.unresolved.some((item) => /^closure:.*unknown:skills\/verify\/template\.md$/.test(item)));
  assert.ok(!result.selection?.blockers.some((item) => item.code === 'dangling-reference'));
});

test('a recipe settles nothing for a skill it was not reviewed at', async () => {
  const files = await samplePack();
  const { provider } = providerWith(files);
  const digest = (await scan(provider)).modules.find((module) => module.id === DEBUG)?.digest as string;
  const pinned: Recipe = { ...(await recipe()), capabilities: { 'skills/debug': ['shell'] }, reviewedDigests: { 'skills/debug': digest } };
  const fresh = await scan(provider, { recipe: pinned, select: ['debug'] });
  assert.equal(fresh.selection?.status, 'complete');
  assert.deepEqual(fresh.modules.find((module) => module.id === DEBUG)?.capabilities, ['shell']);

  // The new version no longer mentions verify, so only the recipe remembers the need.
  const { provider: later } = providerWith(edit(files, 'skills/debug/SKILL.md', '---\nname: debug\ndescription: Debug.\n---\nRewritten.\n'));
  for (const type of ['requires', 'recommends'] as const) {
    const changed = await scan(later, { recipe: { ...pinned, edges: [{ ...pinned.edges[0], type }] }, select: ['debug'] });
    assert.ok(changed.diagnostics.some((item) => item.code === 'recipe-outdated' && item.path === 'skills/debug'));
    assert.deepEqual(changed.modules.find((module) => module.id === DEBUG)?.capabilities, []);
    assert.equal(changed.dependencies.some((edge) => edge.from === DEBUG && edge.basis === 'recipe'), type === 'requires');
    assert.equal(changed.selection?.status, type === 'requires' ? 'needs-review' : 'complete');
  }

  // A mention that an outdated "recommends" used to settle is open again.
  const { provider: touched } = providerWith(edit(files, 'skills/debug/references/trace-guide.md', '# Trace guide\n\nChanged.\n'));
  const reopened = await scan(touched, { recipe: { ...pinned, edges: [{ ...pinned.edges[0], type: 'recommends' }] }, select: ['debug'] });
  assert.equal(reopened.selection?.status, 'needs-review');
});

test('reviewedDigests must be well formed and cover every rule', () => {
  const base = { schemaVersion: 'dbg.recipe/v1', id: 'r', reviewedBy: 'x', source: { repositoryId: 1 }, edges: [{ from: 'skills/a', to: 'skills/b', type: 'requires', scope: 'same-commit' }] };
  assert.throws(() => validateRecipe({ ...base, reviewedDigests: { 'skills/a': 'latest' } }), /sha256/);
  assert.throws(() => validateRecipe({ ...base, reviewedDigests: {} }), /no entry for skills\/a/);
  assert.throws(() => validateRecipe({ ...base, reviewedDigests: [] }), /must map/);
});

test('the Superpowers recipe names exactly the skills and mentions in the bundled v7.1.0 scan', async () => {
  const load = async (path: string) => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'));
  const reviewed = validateRecipe(await load('../recipes/superpowers-7.1.0.recipe.json'));
  const seed = (await load('../demo/seed/superpowers-v7.1.0.scan.json')) as ScanResult;
  assert.equal(reviewed.source.repositoryId, seed.source.repositoryId);
  const covered = reviewed.reviewedDigests ?? {};
  const byPath = new Map(seed.modules.map((module) => [module.path, module]));
  for (const [path, digest] of Object.entries(covered)) assert.equal(byPath.get(path)?.digest, digest, path);
  for (const edge of reviewed.edges) assert.ok(byPath.has(edge.to), edge.to);
  const pathOf = new Map(seed.modules.map((module) => [module.id, module.path]));
  const ruled = new Set(reviewed.edges.map((edge) => `${edge.from} ${edge.to}`));
  const open = seed.dependencies.filter((edge) => !ruled.has(`${pathOf.get(edge.from)} ${edge.to && pathOf.get(edge.to)}`));
  assert.deepEqual([...new Set(open.map((edge) => pathOf.get(edge.from)))], ['skills/using-superpowers'], 'only the skipped skill has open mentions');
});

test('contradictory recipe rules fail the scan in either order, naming both modules and rules', async () => {
  const { provider } = providerWith(await samplePack());
  const requires = { from: 'debug', to: 'skills/verify', type: 'requires', scope: 'same-commit' };
  const conflicts = { from: 'skills/debug', to: 'verify', type: 'conflicts', scope: 'same-commit' };
  for (const edges of [[requires, conflicts], [conflicts, requires]]) {
    await assert.rejects(
      scan(provider, { recipe: { ...(await recipe()), edges } as Recipe, select: ['debug'] }),
      (error) => {
        assert.ok(error instanceof ScanError);
        assert.equal(error.code, 'invalid-input');
        assert.match(error.message, /contradicts itself/);
        assert.match(error.message, /debug \(skills\/debug\) requires verify \(skills\/verify\)/);
        assert.match(error.message, /debug \(skills\/debug\) conflicts with verify \(skills\/verify\)/);
        return true;
      },
    );
  }
});

// ---------------------------------------------------------------------------
// GitHub provider (offline) and CLI
// ---------------------------------------------------------------------------

function fakeGitHub(routes: Record<string, unknown>, seen: string[] = []) {
  return async (url: string, init?: { headers?: Record<string, string> }) => {
    seen.push(url);
    if (init?.headers?.authorization) seen.push(`auth:${init.headers.authorization}`);
    if (url in routes) {
      const body = routes[url];
      if (typeof body === 'number') return new Response('{"message":"nope"}', { status: body, headers: { 'x-ratelimit-remaining': '0' } });
      return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
    }
    return new Response('{"message":"Not Found"}', { status: 404 });
  };
}

test('the GitHub provider resolves an annotated tag to one commit and reads blobs by commit', async () => {
  const api = 'https://api.github.com/repos/obra/superpowers';
  const commit = '5'.repeat(40);
  const seen: string[] = [];
  const provider = new GitHubProvider({
    fetch: fakeGitHub({
      [`${api}/git/ref/tags/v1`]: { ref: 'refs/tags/v1', object: { sha: 't'.repeat(40), type: 'tag' } },
      [`${api}/git/tags/${'t'.repeat(40)}`]: { object: { sha: commit, type: 'commit' } },
      [`${api}/git/commits/${commit}`]: { sha: commit, tree: { sha: 'e'.repeat(40) }, committer: { date: '2026-10-01T00:00:00Z' } },
      [`https://raw.githubusercontent.com/obra/superpowers/${commit}/skills/a%20b/SKILL.md`]: 'hello',
    }, seen),
  });
  const coords = { owner: 'obra', name: 'superpowers' };
  const resolved = await provider.resolveRef(coords, 'v1');
  assert.deepEqual(resolved, {
    requestedRef: 'v1',
    kind: 'tag',
    qualifiedRef: 'refs/tags/v1',
    commitSha: commit,
    treeSha: 'e'.repeat(40),
    committedAt: '2026-10-01T00:00:00Z',
  });
  const bytes = await provider.readBlob(coords, commit, { path: 'skills/a b/SKILL.md', mode: '100644', type: 'blob', sha: 'x', size: 5 }, 100);
  assert.equal(new TextDecoder().decode(bytes), 'hello');
  assert.ok(seen.every((url) => !url.startsWith('auth:')), 'no token, no authorization header');
});

test('the GitHub provider refuses ambiguous refs and keeps tokens out of errors', async () => {
  const api = 'https://api.github.com/repos/o/r';
  const secret = 'ghp_example_secret_value';
  const seen: string[] = [];
  const provider = new GitHubProvider({
    token: secret,
    fetch: fakeGitHub({
      [`${api}/git/ref/heads/v1`]: { ref: 'refs/heads/v1', object: { sha: '1'.repeat(40), type: 'commit' } },
      [`${api}/git/ref/tags/v1`]: { ref: 'refs/tags/v1', object: { sha: '2'.repeat(40), type: 'commit' } },
      [`${api}`]: 403,
    }, seen),
  });
  await assert.rejects(provider.resolveRef({ owner: 'o', name: 'r' }, 'v1'), (error) => error instanceof ScanError && error.code === 'ambiguous-ref');
  await assert.rejects(provider.getRepository({ owner: 'o', name: 'r' }), (error) => {
    assert.ok(error instanceof ScanError);
    assert.equal(error.code, 'rate-limited');
    assert.ok(!error.message.includes(secret));
    return true;
  });
  assert.ok(seen.includes(`auth:Bearer ${secret}`), 'the token is sent only as a header');
});

test('the CLI writes versioned JSON and rejects a missing ref', async () => {
  const { provider } = providerWith(await samplePack());
  const dir = await mkdtemp(join(tmpdir(), 'dbg-scan-'));
  try {
    const out = join(dir, 'scan.json');
    const code = await main(['scan', REPO, '--ref', 'v1.0.0', '--recipe', join(fixtures, 'recipes', 'sample-pack.recipe.json'), '--select', 'debug', '--output', out], provider);
    assert.equal(code, 0);
    const written = JSON.parse(await readFile(out, 'utf8')) as ScanResult;
    assert.equal(written.schemaVersion, 'dbg.scan/v1');
    assert.equal(written.selection?.status, 'complete');
    const originalWrite = process.stderr.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      assert.equal(await main(['scan', REPO], provider), 2);
    } finally {
      process.stderr.write = originalWrite;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only the optional external scanner can start a program, and nothing evaluates code', async () => {
  const runner = join(srcDir, 'security', 'process.ts');
  const user = join(srcDir, 'security', 'skillspector.ts');
  const files = (await readdir(srcDir, { recursive: true })).filter((name) => /\.(?:ts|js)$/.test(name)).map((name) => join(srcDir, name));
  assert.ok(files.length > 5 && files.includes(runner) && files.includes(user));
  const imports = new Map<string, string[]>();
  for (const file of files) {
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, /\beval\s*\(|new Function\s*\(|\bimport\s*\(|\brequire\s*\(|createRequire|getBuiltinModule|node:vm|worker_threads|node:cluster/, file);
    if (file === runner) assert.doesNotMatch(text, /shell:(?!\s*false\b)|\bexec(?:File)?(?:Sync)?\s*\(|\bfork\s*\(/, 'the runner uses no shell');
    else assert.doesNotMatch(text, /child_process/, file);
    imports.set(file, [...text.matchAll(/\bfrom\s+'(\.[^']+)'|^import\s+'(\.[^']+)'/gm)].map((match) => join(file, '..', match[1] ?? match[2])));
  }
  const importersOf = (target: string) => files.filter((file) => imports.get(file)?.includes(target)).map((file) => relative(srcDir, file));
  assert.deepEqual(importersOf(runner), [join('security', 'skillspector.ts')]);
  assert.deepEqual(importersOf(user), [join('security', 'cli.ts')]);

  // The scanner, the registry, the installer and the MCP server can't reach it through any import.
  const reaches = (file: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(file)) return seen;
    seen.add(file);
    for (const next of imports.get(file) ?? []) reaches(next, seen);
    return seen;
  };
  for (const file of files) {
    const area = relative(srcDir, file).split(sep)[0];
    if (['scanner', 'registry', 'project', 'mcp', 'providers', 'evidence', 'routing', 'trust', 'catalog'].includes(area)) assert.ok(!reaches(file).has(runner), file);
  }
});

test('the GitHub provider follows redirects only inside the same host', async () => {
  const seen: string[] = [];
  const provider = (location: string) => new GitHubProvider({
    token: 'secret-token',
    fetch: async (url) => {
      seen.push(url);
      return url.endsWith('/repositories/7')
        ? Response.json({ id: 7, full_name: 'new/name', default_branch: 'main', private: false })
        : new Response(null, { status: 301, headers: { location } });
    },
  });
  assert.equal((await provider('https://api.github.com/repositories/7').getRepository({ owner: 'old', name: 'name' })).fullName, 'new/name');
  for (const location of ['https://evil.example/x', 'http://api.github.com/x', 'http://169.254.169.254/latest', '']) {
    seen.length = 0;
    await assert.rejects(provider(location).getRepository({ owner: 'old', name: 'name' }), /not followed/);
    assert.ok(seen.every((url) => url.startsWith('https://api.github.com/')), location);
  }
  seen.length = 0;
  await assert.rejects(provider('https://api.github.com/loop').getRepository({ owner: 'old', name: 'name' }), /not followed/);
  assert.equal(seen.length, 4);
});
