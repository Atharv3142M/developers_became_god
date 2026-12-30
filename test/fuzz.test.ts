// Hostile input: slow patterns, and documents with one value replaced or
// removed. The generator is seeded, so every run checks the same cases.
// Try others with DBG_FUZZ_SEED=<number> and DBG_FUZZ_RUNS=<number>.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { FixtureProvider, loadFixtureDirectory } from '../src/providers/fixture.ts';
import { ContentStore, privilegesOf, declaredLicense } from '../src/project/content.ts';
import { validateLock } from '../src/project/lock.ts';
import { parsePlan, planChange } from '../src/project/plan.ts';
import { CatalogQuery } from '../src/registry/query.ts';
import { Registry } from '../src/registry/store.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { recognizeLicense } from '../src/scanner/license-text.ts';
import { classifyManifestPath, readHooks, readManifest } from '../src/scanner/manifests.ts';
import { validateRecipe } from '../src/scanner/recipe.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import { findCapabilityHints, findFileReferences, findSkillMentions, frontmatterScalars, linkTargets } from '../src/scanner/text.ts';

const SEED = Number(process.env.DBG_FUZZ_SEED ?? 1);
const RUNS = Number(process.env.DBG_FUZZ_RUNS ?? 400);
const fixtures = new URL('./fixtures/', import.meta.url);
const base = await mkdtemp(join(tmpdir(), 'dbg-fuzz-'));
after(() => rm(base, { recursive: true, force: true }));

/** mulberry32 */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
  };
}

const ODD: unknown[] = [null, true, -1, 1e999, '', '..', '__proto__', '\u0000', [], {}, [null], { toString: 1 }];

/** A copy of `value` with one to three places replaced by an odd value or removed. */
function mutate(value: unknown, next: (below: number) => number): any {
  const copy = structuredClone(value);
  for (let i = next(3); i >= 0; i -= 1) {
    let node = copy as any;
    while (true) {
      const keys = Object.keys(node);
      if (keys.length === 0) break;
      const key = keys[next(keys.length)];
      if (typeof node[key] === 'object' && node[key] !== null && next(4) !== 0) {
        node = node[key];
        continue;
      }
      if (next(4) === 0) delete node[key];
      else node[key] = structuredClone(ODD[next(ODD.length)]);
      break;
    }
  }
  return copy;
}

/** Runs `check` on mutated documents. It may accept one or throw a ScanError, but nothing else. */
async function survives(document: unknown, check: (value: any) => unknown): Promise<void> {
  const next = random(SEED);
  let refused = 0;
  for (let run = 0; run < RUNS; run += 1) {
    const value = mutate(document, next);
    try {
      await check(value);
    } catch (error) {
      if (!(error instanceof ScanError)) throw new Error(`Run ${run} with seed ${SEED} ended in an unplanned error for ${JSON.stringify(value)?.slice(0, 2000)}`, { cause: error });
      refused += 1;
    }
  }
  assert.ok(refused > 0, 'some documents are refused');
}

const fixtureJson = async (path: string) => JSON.parse(await readFile(new URL(path, fixtures), 'utf8'));

async function samplePack() {
  const provider = new FixtureProvider({ id: 4242, fullName: 'fixture/sample-pack' });
  const sha = provider.addCommit({ files: await loadFixtureDirectory(join(import.meta.dirname, 'fixtures/sample-pack')), committedAt: '2026-12-01T00:00:00Z' });
  provider.setBranch('main', sha);
  return provider;
}

test('text parsers stay fast on repeated punctuation', () => {
  const parsers: Record<string, (text: string) => unknown> = {
    findFileReferences,
    findSkillMentions: (text) => findSkillMentions(text, 'p', new Set(['a-a']), new Set(['a'])),
    findCapabilityHints: (text) => findCapabilityHints(text, 'p'),
    frontmatterScalars: (text) => frontmatterScalars(`---\n${text}\n---\n`),
    recognizeLicense,
    privilegesOf: (text) => privilegesOf('x/SKILL.md', new TextEncoder().encode(`---\nname: x\n---\n${text}`), false),
    declaredLicense: (text) => declaredLicense(new TextEncoder().encode(`---\n${text}`)),
  };
  const units = ['[', '![', '[a](', '[](', '[](a ', '[](a "', '[](<', '`', '`a.', '`a/', 'a-', 'a:', 'a-a:', '-', '---\n', 'a: >\n x\n', ' ', '\n', '\r', '\t', '```\n', '!`', '(', '1. ', '# ', 'copyright '];
  for (const [name, parse] of Object.entries(parsers)) {
    for (const unit of units) {
      const text = unit.repeat(Math.ceil(200_000 / unit.length));
      const start = performance.now();
      parse(text);
      const ms = performance.now() - start;
      // Linear work takes milliseconds. The patterns this guards against took over ten seconds.
      assert.ok(ms < 3000, `${name} took ${Math.round(ms)} ms on ${JSON.stringify(unit)}`);
    }
  }
});

test('the link scanner finds what one regular expression would', () => {
  const pattern = /!?\[[^\]\n]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
  const parts = ['[', ']', '(', ')', '](', '<', '>', '"', "'", ' ', 'a', '!', '.', '\t'];
  const next = random(SEED);
  let links = 0;
  for (let run = 0; run < RUNS * 100; run += 1) {
    const line = Array.from({ length: 1 + next(16) }, () => parts[next(parts.length)]).join('');
    const expected = [...line.matchAll(pattern)].map((match) => match[1]);
    assert.deepEqual(linkTargets(line), expected, JSON.stringify(line));
    links += expected.length;
  }
  assert.ok(links > 100);
});

test('a damaged recipe is refused, not a crash', async () => {
  const recipe = await fixtureJson('recipes/sample-pack.recipe.json');
  const provider = await samplePack();
  await survives(recipe, async (value) => {
    validateRecipe(value);
    await scanRepository({ provider, repository: 'fixture/sample-pack', ref: 'main', recipe: value });
  });
});

test('a skill folder named after an object property is only a folder', async () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  const files = new Map([
    ['constructor/SKILL.md', bytes('---\nname: constructor\ndescription: x\n---\nx\n')],
    ['.constructor-plugin/plugin.json', bytes('{"name":"x"}')],
  ]);
  const provider = new FixtureProvider({ id: 7, fullName: 'fixture/names' });
  const sha = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
  provider.setBranch('main', sha);
  const recipe = { schemaVersion: 'dbg.recipe/v1' as const, id: 'r', reviewedBy: 'fixture', source: { repositoryId: 7 }, edges: [], capabilities: {}, hooks: {} };
  const scan = await scanRepository({ provider, repository: 'fixture/names', ref: 'main', recipe });
  assert.deepEqual(scan.modules.map((module) => [module.path, module.capabilities]), [['constructor', []]]);
  assert.deepEqual(scan.manifests.map((manifest) => manifest.host), ['constructor']);
});

test('a damaged lock or plan is refused, not a crash', async () => {
  const root = await mkdtemp(join(base, 'project-'));
  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code', 'codex'], allowPrivileged: false }));
  const recipe = await fixtureJson('recipes/sample-pack.recipe.json');
  const plan = await planChange({ root, cache: new ContentStore(join(base, 'cache')), provider: await samplePack() }, { kind: 'add', repository: 'fixture/sample-pack', ref: 'main', skills: ['debug'], recipe });
  assert.equal(plan.status, 'ready');
  await survives(plan.lock, validateLock);
  const listed = structuredClone(plan.lock) as any;
  listed.sources[0].commit = [listed.sources[0].commit];
  assert.throws(() => validateLock(listed), /not pinned to a full commit SHA/);
  await survives(plan, (value) => parsePlan(JSON.stringify(value)));
});

test('damaged manifests and hooks are read as data', () => {
  const next = random(SEED);
  const manifest = { name: 'x', version: '1', skills: ['./skills'], hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'x' }] }] }, mcpServers: {}, plugins: [{ name: 'a', source: './a' }, { name: 'b', source: { source: 'github', repo: 'a/b' } }] };
  for (const path of ['.claude-plugin/plugin.json', '.claude-plugin/marketplace.json', '.codex-plugin/plugin.json', 'plugin.json']) {
    const candidate = classifyManifestPath(path);
    assert.ok(candidate, path);
    for (let run = 0; run < RUNS; run += 1) {
      const value = mutate(manifest, next);
      readManifest(candidate, value);
      readHooks(value);
    }
  }
});

test('a damaged scan is refused by the registry, or can be browsed', async () => {
  const scan = JSON.parse(JSON.stringify(await scanRepository({ provider: await samplePack(), repository: 'fixture/sample-pack', ref: 'main' })));
  const registry = await Registry.open(await mkdtemp(join(base, 'registry-')), { write: true });
  try {
    await survives(scan, async (value) => {
      await registry.ingestScan(value);
      const query = new CatalogQuery(registry);
      for (const hit of query.search('').results) (hit.kind === 'skill' ? query.skill(hit.id) : query.pack(hit.id));
      query.sources();
    });
  } finally {
    await registry.close();
  }
  const replayed = await Registry.open(registry.dir);
  assert.equal(replayed.generation, registry.generation, 'everything accepted can be read back');
});
