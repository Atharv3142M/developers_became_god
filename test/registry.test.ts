import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FixtureProvider, loadFixtureDirectory, textBytes, type FixtureFiles } from '../src/providers/fixture.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { CatalogQuery, tokenize } from '../src/registry/query.ts';
import { startServer } from '../src/registry/server.ts';
import { Registry } from '../src/registry/store.ts';
import { ANCESTRY_SCHEMA_VERSION, type AncestryEvidence, type ChangeEvent } from '../src/registry/types.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { ScanResult } from '../src/scanner/types.ts';

const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const REPO = 'fixture/sample-pack';
const REPO_ID = 4242;
const SOURCE = `github:${REPO_ID}`;
const DEBUG = `${SOURCE}:skills/debug`;
const VERIFY = `${SOURCE}:skills/verify`;
const STARTUP = `${SOURCE}:skills/startup`;
const MAIN = `${SOURCE}#branch:main`;

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function freshRegistry(): Promise<Registry> {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-registry-'));
  dirs.push(dir);
  return Registry.open(dir);
}

function edit(files: FixtureFiles, path: string, text: string | null): FixtureFiles {
  const copy = new Map(files);
  if (text === null) copy.delete(path);
  else copy.set(path, textBytes(text));
  return copy;
}

/**
 * A deterministic history on `main`: A → B (changed debug reference) → C
 * (verify removed). D is a truncated listing of B's child, and X is a
 * diverged commit from A.
 */
async function history() {
  const files = await loadFixtureDirectory(join(fixtures, 'sample-pack'));
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const a = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
  const changedFiles = edit(files, 'skills/debug/references/trace-guide.md', '# Trace guide\n\nRead the stack from the bottom up. Added in B.\n');
  const b = provider.addCommit({ files: changedFiles, committedAt: '2026-12-02T00:00:00Z', parents: [a] });
  // C removes the verify skill and the mention of it, so the scan stays complete.
  let removedFiles = edit(changedFiles, 'skills/verify/SKILL.md', null);
  removedFiles = edit(removedFiles, 'skills/debug/SKILL.md', '---\nname: debug\ndescription: Debug failing tests step by step.\n---\n\n# Debug\n\nSee [the trace guide](references/trace-guide.md).\n');
  const c = provider.addCommit({ files: removedFiles, committedAt: '2026-12-03T00:00:00Z', parents: [b] });
  const d = provider.addCommit({ files: removedFiles, committedAt: '2026-12-04T00:00:00Z', parents: [b], truncated: true });
  // X carries an older committer date than B but is on another line from A.
  const x = provider.addCommit({ files: edit(files, 'skills/startup/SKILL.md', '---\nname: startup\ndescription: Diverged.\n---\n'), committedAt: '2026-12-05T00:00:00Z', parents: [a] });

  const scanAt = async (sha: string): Promise<ScanResult> => {
    provider.setBranch('main', sha);
    return scanRepository({ provider, repository: REPO, ref: 'main' });
  };
  const ancestry = async (base: string, head: string): Promise<AncestryEvidence> => ({
    schemaVersion: ANCESTRY_SCHEMA_VERSION,
    source: SOURCE,
    ...(await provider.compareCommits({ owner: 'fixture', name: 'sample-pack' }, base, head)),
    via: 'fixture',
  });
  return { provider, commits: { a, b, c, d, x }, scanAt, ancestry };
}

const types = (events: ChangeEvent[]) => events.map((event) => event.type);

// ---------------------------------------------------------------------------

test('ingest → search → version history → change feed over a changed scan', async () => {
  const { commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  const query = new CatalogQuery(registry);

  const first = await registry.ingestScan(await scanAt(commits.a));
  assert.equal(first.duplicate, false);
  assert.deepEqual(types(first.events), ['source-added', 'observation-recorded', 'version-observed', 'version-observed', 'version-observed', 'version-observed', 'pointer-advanced']);
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.a);

  const search = query.search('debugging');
  const debugHit = search.results.find((hit) => hit.id === DEBUG);
  assert.ok(debugHit && debugHit.kind === 'skill', 'debugging finds the debug skill through suffix stripping');
  assert.equal(debugHit.revision.commit, commits.a);
  assert.equal(debugHit.revision.ref, 'refs/heads/main');
  assert.equal(debugHit.installUnit, 'part of a pack');
  assert.equal(debugHit.pack?.name, 'sample-pack');
  assert.equal(debugHit.dependency.status, 'needs-review', 'the verify mention is observed, not reviewed');
  const packHit = search.results.find((hit) => hit.kind === 'pack');
  assert.ok(packHit && packHit.kind === 'pack' && packHit.matchedSkills.includes('debug'));

  const second = await registry.ingestScan(await scanAt(commits.b), { ancestry: await ancestry(commits.a, commits.b) });
  assert.deepEqual(types(second.events), ['observation-recorded', 'version-observed', 'ancestry-recorded', 'pointer-advanced']);
  const advanced = second.events.at(-1);
  assert.ok(advanced?.type === 'pointer-advanced');
  assert.equal(advanced.basis, 'ancestry');
  assert.deepEqual(advanced.modules, { added: [], changed: [DEBUG], removed: [] });

  const versions = query.versions(DEBUG);
  assert.ok(versions);
  assert.equal(versions.length, 2);
  assert.deepEqual(versions.map((version) => version.current), [false, true]);
  assert.equal(versions[0].firstSeen.commit, commits.a);
  assert.equal(versions[1].firstSeen.commit, commits.b);
  assert.equal(query.versions(VERIFY)?.length, 1, 'unchanged skills keep one version');

  const page1 = query.changes(0, 5);
  const page2 = query.changes(page1.nextCursor, 100);
  assert.deepEqual([...page1.events, ...page2.events].map((event) => event.seq), registry.events.map((_, index) => index + 1));
  assert.equal(page2.nextCursor, registry.generation);
  assert.equal(query.changes(registry.generation, 10).events.length, 0);
});

test('re-ingesting the same scan records nothing and rewrites no file', async () => {
  const { commits, scanAt } = await history();
  const registry = await freshRegistry();
  const scan = await scanAt(commits.a);
  await registry.ingestScan(scan);
  const ledger = await readFile(join(registry.dir, 'ledger.jsonl'), 'utf8');
  const objectDir = join(registry.dir, 'objects', 'observations');
  const [object] = await readdir(objectDir);
  const before = await stat(join(objectDir, object));

  const again = await registry.ingestScan(scan);
  const rescanned = await registry.ingestScan(await scanAt(commits.a));
  for (const result of [again, rescanned]) {
    assert.equal(result.duplicate, true);
    assert.deepEqual(result.events, []);
  }
  assert.equal(await readFile(join(registry.dir, 'ledger.jsonl'), 'utf8'), ledger);
  assert.deepEqual(await readdir(objectDir), [object]);
  assert.equal((await stat(join(objectDir, object))).mtimeMs, before.mtimeMs);

  // A scan with a selection plan or comparison is the same observation.
  const withExtras = { ...scan, selection: null, comparison: null };
  assert.equal((await registry.ingestScan(withExtras)).duplicate, true);

  // Reopening replays the ledger to the same state.
  const reopened = await Registry.open(registry.dir);
  assert.equal(reopened.generation, registry.generation);
  assert.deepEqual(reopened.pointers, registry.pointers);
});

test('a partial scan is stored but cannot mark skills removed or replace the current version', async () => {
  const { commits, scanAt } = await history();
  const registry = await freshRegistry();
  const query = new CatalogQuery(registry);
  await registry.ingestScan(await scanAt(commits.a));

  const partial = await scanAt(commits.d);
  assert.equal(partial.coverage.state, 'partial');
  const result = await registry.ingestScan(partial);
  const held = result.events.at(-1);
  assert.ok(held?.type === 'pointer-held');
  assert.equal(held.reason, 'partial-coverage');
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.a, 'the current pointer did not move');
  assert.equal(registry.removed.size, 0);
  assert.ok(!registry.events.some((event) => event.type === 'pointer-advanced' && event.modules.removed.length > 0));

  // Every skill from the complete scan is still listed as current.
  const listed = query.search('');
  for (const id of [DEBUG, VERIFY, STARTUP]) {
    const hit = listed.results.find((item) => item.id === id);
    assert.ok(hit && hit.kind === 'skill', `${id} is still listed`);
    assert.equal(hit.versionState, 'current');
    assert.equal(hit.revision.commit, commits.a);
  }
});

test('an out-of-order scan cannot overwrite the current version', async () => {
  const { commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  await registry.ingestScan(await scanAt(commits.b));
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.b);

  // An older scan arrives late, without proof of order. Commit dates are not proof.
  const late = await registry.ingestScan(await scanAt(commits.a));
  const held = late.events.at(-1);
  assert.ok(held?.type === 'pointer-held');
  assert.equal(held.reason, 'order-unproven');
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.b);

  // Upstream says A is behind B: still held, now for a stated reason.
  const proven = await registry.ingestScan(await scanAt(commits.a), { ancestry: await ancestry(commits.b, commits.a) });
  assert.equal(proven.duplicate, true);
  assert.deepEqual(types(proven.events), ['ancestry-recorded', 'pointer-held']);
  assert.equal(proven.events[1].type === 'pointer-held' && proven.events[1].reason, 'out-of-order');
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.b);

  // A diverged commit with a later date is held too.
  const diverged = await registry.ingestScan(await scanAt(commits.x), { ancestry: await ancestry(commits.b, commits.x) });
  assert.equal(diverged.events.at(-1)?.type === 'pointer-held' && (diverged.events.at(-1) as { reason: string }).reason, 'diverged');
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.b);

  // The older version stays in history, marked as not current.
  const versions = new CatalogQuery(registry).versions(DEBUG);
  assert.equal(versions?.length, 2);
  assert.deepEqual(versions?.map((version) => version.current), [true, false]);
});

test('held scans can advance later when ancestry evidence arrives', async () => {
  const { commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  await registry.ingestScan(await scanAt(commits.a));
  const scanB = await scanAt(commits.b);
  const held = await registry.ingestScan(scanB);
  assert.equal(held.events.at(-1)?.type, 'pointer-held');
  const later = await registry.ingestScan(scanB, { ancestry: await ancestry(commits.a, commits.b) });
  assert.deepEqual(types(later.events), ['ancestry-recorded', 'pointer-advanced']);
  assert.equal(registry.pointers.get(MAIN)?.commit, commits.b);
});

test('a complete, ordered scan that drops a skill marks it removed but keeps it browsable', async () => {
  const { commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  const query = new CatalogQuery(registry);
  await registry.ingestScan(await scanAt(commits.b));
  const result = await registry.ingestScan(await scanAt(commits.c), { ancestry: await ancestry(commits.b, commits.c) });
  const advanced = result.events.at(-1);
  assert.ok(advanced?.type === 'pointer-advanced');
  assert.deepEqual(advanced.modules.removed, [VERIFY]);

  const verify = query.search('verify').results.find((hit) => hit.id === VERIFY);
  assert.ok(verify && verify.kind === 'skill');
  assert.equal(verify.versionState, 'removed-upstream');
  assert.equal(query.skill(VERIFY)?.revision.commit, commits.b, 'shown from its last observation');
});

test('a moved tag is held for fresh admission', async () => {
  const files = await loadFixtureDirectory(join(fixtures, 'sample-pack'));
  const provider = new FixtureProvider({ id: REPO_ID, fullName: REPO });
  const a = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
  const b = provider.addCommit({ files: edit(files, 'skills/verify/SKILL.md', '---\nname: verify\ndescription: Moved.\n---\n'), committedAt: '2026-12-02T00:00:00Z', parents: [a] });
  const registry = await freshRegistry();
  provider.setTag('v1.0.0', a);
  await registry.ingestScan(await scanRepository({ provider, repository: REPO, ref: 'v1.0.0' }));
  provider.setTag('v1.0.0', b);
  const evidence: AncestryEvidence = { schemaVersion: ANCESTRY_SCHEMA_VERSION, source: SOURCE, ...(await provider.compareCommits({ owner: 'fixture', name: 'sample-pack' }, a, b)), via: 'fixture' };
  const moved = await registry.ingestScan(await scanRepository({ provider, repository: REPO, ref: 'v1.0.0' }), { ancestry: evidence });
  assert.equal(moved.events.at(-1)?.type === 'pointer-held' && (moved.events.at(-1) as { reason: string }).reason, 'tag-moved');
  assert.equal(registry.pointers.get(`${SOURCE}#releases`)?.commit, a);
});

test('a commit-pinned scan is history only and evidence for another source is refused', async () => {
  const { commits, provider, ancestry } = await history();
  const registry = await freshRegistry();
  const pinned = await scanRepository({ provider, repository: REPO, ref: commits.a });
  const result = await registry.ingestScan(pinned);
  assert.ok(!result.events.some((event) => event.type === 'pointer-advanced' || event.type === 'pointer-held'));
  assert.equal(registry.pointers.size, 0);
  const wrong = { ...(await ancestry(commits.a, commits.b)), source: 'github:1' };
  await assert.rejects(registry.ingestScan(pinned, { ancestry: wrong }), /different source/);
});

test('search tokenization strips common suffixes', () => {
  assert.deepEqual(tokenize('Debugging'), ['debug']);
  assert.deepEqual(tokenize('testing reviews'), ['test', 'review']);
});

// ---------------------------------------------------------------------------
// The bundled demo seed, offline.

test('the demo seed shows Superpowers for "debugging", keeps its slice reviewable, and reviews one standalone skill', async () => {
  const registry = await freshRegistry();
  const summary = await ingestSeed(registry, SEED_MANIFEST);
  assert.match(summary, /Recorded \d+ new change events/);
  const generation = registry.generation;
  assert.match(await ingestSeed(registry, SEED_MANIFEST), /No new events/);
  assert.equal(registry.generation, generation, 'seeding twice is idempotent');

  const query = new CatalogQuery(registry);
  const results = query.search('debugging').results;
  const systematic = results.find((hit) => hit.kind === 'skill' && hit.name === 'systematic-debugging');
  assert.ok(systematic && systematic.kind === 'skill');
  assert.equal(systematic.source.alias, 'obra/superpowers');
  assert.equal(systematic.revision.ref, 'refs/tags/v7.1.0');
  assert.equal(systematic.revision.commit, '522986dabe61efd8bee711a6ffe30df679cf6195');
  assert.equal(systematic.pack?.name, 'superpowers');
  assert.equal(systematic.dependency.status, 'needs-review');
  assert.ok(results.some((hit) => hit.kind === 'pack' && hit.name === 'superpowers'));

  const detail = query.skill(systematic.id);
  assert.ok(detail);
  assert.ok(detail.dependency.unresolved.some((item) => item.target === 'verification-before-completion' && /no reviewed recipe/.test(item.explanation)));
  assert.ok(detail.supportingFiles.some((file) => file.path === 'skills/systematic-debugging/SKILL.md'));
  assert.ok(detail.excluded.hooks.length > 0, 'hooks stay with the native plugin');
  assert.equal(detail.versions?.length, 2, 'v7.0.2 and v7.1.0 differ for this skill');

  const plan = query.search('plan project skills').results.find((hit) => hit.kind === 'skill' && hit.name === 'plan-project-skills');
  assert.ok(plan && plan.kind === 'skill');
  assert.equal(plan.dependency.status, 'standalone');
  assert.equal(plan.review?.decision, 'approved-standalone');
});

test('the read API serves search, skill detail, versions, changes and the page', async () => {
  const registry = await freshRegistry();
  await ingestSeed(registry, SEED_MANIFEST);
  const { server, url } = await startServer(registry, { port: 0 });
  try {
    const get = async (path: string): Promise<{ status: number; headers: Headers; body: any }> => {
      const response = await fetch(new URL(path, url));
      return { status: response.status, headers: response.headers, body: response.headers.get('content-type')?.includes('json') ? await response.json() : await response.text() };
    };
    const search = await get('v1/search?q=debugging&kind=skill');
    assert.equal(search.status, 200);
    assert.ok(search.body.results.every((hit: { kind: string }) => hit.kind === 'skill'));
    const plan = (await get('v1/search?q=plan-project-skills')).body.results.find((hit: { name: string }) => hit.name === 'plan-project-skills');
    const detail = await get(`v1/skills/${encodeURIComponent(plan.id)}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.tryIt.matchesReviewedDigest, true, 'the checked-out skill is the reviewed digest');
    assert.match(detail.body.tryIt.steps[1].command, /^claude --plugin-dir "/);
    const versions = await get(`v1/skills/${encodeURIComponent('github:1073224795:skills/systematic-debugging')}/versions`);
    assert.equal(versions.body.versions.length, 2);
    const changes = await get('v1/changes?cursor=0&limit=3');
    assert.deepEqual(changes.body.events.map((event: { seq: number }) => event.seq), [1, 2, 3]);
    assert.equal(changes.body.nextCursor, 3);
    assert.equal((await get('v1/sources')).body.sources.length, 3);
    assert.equal((await get('v1/skills/nope')).status, 404);
    const page = await get('');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    const post = await fetch(new URL('v1/search', url), { method: 'POST' });
    assert.equal(post.status, 405);
    await post.body?.cancel();
  } finally {
    server.close();
  }
});
