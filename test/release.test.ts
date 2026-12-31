import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ContentStore } from '../src/project/content.ts';
import { planChange } from '../src/project/plan.ts';
import { applyPlan } from '../src/project/transaction.ts';
import { FixtureProvider, loadFixtureDirectory } from '../src/providers/fixture.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { startServer } from '../src/registry/server.ts';
import { Registry } from '../src/registry/store.ts';
import { recognizeLicense } from '../src/scanner/license-text.ts';
import { scanRepository } from '../src/scanner/scan.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const run = promisify(execFile);
const readJson = async (path: string) => JSON.parse(await readFile(join(ROOT, path), 'utf8'));
const base = await mkdtemp(join(tmpdir(), 'dbg-rc-'));
after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }));

/** Enough of JSON Schema for the files in docs/schemas. An unknown keyword is an error. */
function check(schema: any, value: any, at = '$'): string[] {
  const errors: string[] = [];
  const typeOf = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
  for (const [key, rule] of Object.entries<any>(schema)) {
    if (['$schema', 'title', 'description', 'properties'].includes(key)) continue;
    else if (key === 'type') { if (![rule].flat().includes(typeOf)) return [`${at}: is ${typeOf}`]; }
    else if (key === 'const') { if (value !== rule) errors.push(`${at}: not ${rule}`); }
    else if (key === 'enum') { if (!rule.includes(value)) errors.push(`${at}: not in the list`); }
    else if (key === 'pattern') { if (typeof value === 'string' && !new RegExp(rule).test(value)) errors.push(`${at}: pattern`); }
    else if (key === 'minLength' || key === 'minItems') { if (value.length < rule) errors.push(`${at}: too short`); }
    else if (key === 'minimum') { if (value < rule) errors.push(`${at}: too small`); }
    else if (key === 'required') errors.push(...rule.filter((name: string) => !Object.hasOwn(value, name)).map((name: string) => `${at}.${name}: missing`));
    else if (key === 'items') errors.push(...value.flatMap((item: any, i: number) => check(rule, item, `${at}[${i}]`)));
    else if (key === 'anyOf') { if (!rule.some((option: any) => check(option, value, at).length === 0)) errors.push(`${at}: no option fits`); }
    else if (key === 'additionalProperties') { for (const [name, item] of Object.entries(value)) if (!schema.properties?.[name]) errors.push(...check(rule, item, `${at}.${name}`)); }
    else throw new Error(`Unknown keyword ${key}`);
  }
  if (schema.properties && typeOf === 'object') {
    for (const [name, rule] of Object.entries(schema.properties)) if (Object.hasOwn(value, name)) errors.push(...check(rule, value[name], `${at}.${name}`));
  }
  return errors;
}

/** Field names that a document uses and its schema does not describe. */
function unknownFields(schema: any, value: any, at = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => unknownFields(schema.items ?? {}, item, `${at}[${i}]`));
  if (typeof value !== 'object' || value === null) return [];
  const use = schema.anyOf?.find((option: any) => option.type === 'object') ?? schema;
  return Object.entries(value).flatMap(([name, item]) => {
    const rule = use.properties?.[name] ?? use.additionalProperties;
    return rule ? unknownFields(rule, item, `${at}.${name}`) : [`${at}.${name}`];
  });
}

test('the published schemas describe real settings, locks and recipes, and catch wrong ones', async () => {
  const [project, lock, recipeSchema] = await Promise.all(['project', 'lock', 'recipe'].map((name) => readJson(`docs/schemas/dbg.${name}.v1.schema.json`)));
  const recipe = await readJson('test/fixtures/recipes/sample-pack.recipe.json');
  const provider = new FixtureProvider({ id: 4242, fullName: 'fixture/sample-pack' });
  provider.setTag('v1', provider.addCommit({ files: await loadFixtureDirectory(join(ROOT, 'test/fixtures/sample-pack')), committedAt: '2026-12-01T00:00:00Z' }));
  const root = join(base, 'project');
  await mkdir(root);
  const settings = { schemaVersion: 'dbg.project/v1', hosts: ['claude-code', 'codex'], allowPrivileged: false };
  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify(settings));
  const context = { root, provider, cache: new ContentStore(join(base, 'cache')) };
  await applyPlan(context, await planChange(context, { kind: 'add', repository: 'fixture/sample-pack', ref: 'v1', skills: ['debug'], recipe }));
  const written = JSON.parse(await readFile(join(root, 'dbg-skills.lock.json'), 'utf8'));
  assert.ok(written.sources[0].recipe && written.files.length > 0);

  for (const [schema, document] of [[project, settings], [lock, written], [recipeSchema, recipe], [recipeSchema, await readJson('recipes/superpowers-7.1.0.recipe.json')]]) {
    assert.deepEqual(check(schema, document), []);
    assert.deepEqual(unknownFields(schema, document), []);
  }
  assert.deepEqual(check(project, { ...settings, hosts: ['other'] }), ['$.hosts[0]: not in the list']);
  assert.deepEqual(check(lock, { ...written, sources: [{ ...written.sources[0], commit: 'main' }] }), ['$.sources[0].commit: pattern']);
  assert.ok(check(recipeSchema, { ...recipe, edges: [{}] }).length > 0);
});

test('every repository in the shipped demo data has its license text in the notices', async () => {
  const notices = (await readFile(join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8')).replaceAll('\r\n', '\n');
  const { steps } = await readJson('demo/seed/manifest.json');
  for (const { scan } of steps) {
    const { source, revision } = await readJson(`demo/seed/${scan}`);
    if (source.alias === 'Atharv3142M/developers_became_god') continue;
    const section = notices.split('\n## ').find((part) => part.includes(`https://github.com/${source.alias}\n`)) ?? '';
    assert.ok(section.includes(revision.commit), `${source.alias} at ${revision.commit}`);
    assert.equal(recognizeLicense(/```text\n([\s\S]*?)```/.exec(section)?.[1] ?? ''), 'MIT', source.alias);
    assert.match(section, /^Copyright \(c\) \d{4} \S+/m);
  }
});

test('a copy with the ledger first restores the registry, and a damaged copy is refused', async () => {
  const live = join(base, 'live');
  const registry = await Registry.open(live, { write: true });
  await ingestSeed(registry, SEED_MANIFEST);
  const copy = join(base, 'copy');
  await mkdir(copy);
  await cp(join(live, 'ledger.jsonl'), join(copy, 'ledger.jsonl'));
  // More arrives between the two steps of the backup.
  const provider = new FixtureProvider({ id: 77, fullName: 'fixture/late' });
  provider.setBranch('main', provider.addCommit({ files: await loadFixtureDirectory(join(ROOT, 'test/fixtures/sample-pack')), committedAt: '2026-12-01T00:00:00Z' }));
  const before = registry.generation;
  await registry.ingestScan(await scanRepository({ provider, repository: 'fixture/late', ref: 'main' }));
  await registry.close();
  await cp(join(live, 'objects'), join(copy, 'objects'), { recursive: true });

  assert.equal((await Registry.open(copy)).generation, before);
  const ledger = await readFile(join(copy, 'ledger.jsonl'), 'utf8');
  const hash = /"obs:([0-9a-f]{64})"/.exec(ledger)?.[1];
  await writeFile(join(copy, 'objects', 'observations', `${hash}.json`), '{}');
  await assert.rejects(Registry.open(copy), /does not match its name/);
});

test('the example client works against the read API', async () => {
  const registry = await Registry.open(join(base, 'example'), { write: true });
  await ingestSeed(registry, SEED_MANIFEST);
  await registry.close();
  const { server, url } = await startServer(await Registry.open(join(base, 'example')), { port: 0 });
  try {
    const { stdout } = await run(process.execPath, [join(ROOT, 'examples', 'find-skill.mjs'), 'systematic debugging', url]);
    assert.match(stdout, /^"systematic-debugging" github:1073224795:skills\/systematic-debugging\n {2}digest sha256:[0-9a-f]{64}\n {2}versions recorded: 2$/m);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('the lifecycle demo passes from install to undo', async () => {
  const { stdout } = await run(process.execPath, [join(ROOT, 'scripts', 'demo-lifecycle.ts')]);
  assert.match(stdout, /Every step behaved as described/);
});
