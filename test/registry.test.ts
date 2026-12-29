import assert from 'node:assert/strict';
import { appendFile, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FixtureProvider, loadFixtureDirectory, textBytes, type FixtureFiles } from '../src/providers/fixture.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { CatalogQuery, tokenize } from '../src/registry/query.ts';
import { startServer, tryItFor } from '../src/registry/server.ts';
import { Registry } from '../src/registry/store.ts';
import { ANCESTRY_SCHEMA_VERSION, type AncestryEvidence, type ChangeEvent } from '../src/registry/types.ts';
import { collectLicenseEvidence, type LicenseReport } from '../src/scanner/license.ts';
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
  return Registry.open(dir, { write: true });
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
    assert.equal(await tryItFor(detail.body.reviewRecord, detail.body.digest, join(tmpdir(), 'no-such-checkout')), null, 'no steps without the local files');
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

// ---------------------------------------------------------------------------
// License evidence.

test('license evidence is kept per commit, filters search and never carries to a later version', async () => {
  const { provider, commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  const licensesAt = (sha: string) => collectLicenseEvidence({ provider, repository: REPO, ref: sha });
  const report = await licensesAt(commits.a);
  await assert.rejects(registry.recordLicense(report), /Ingest a scan/);
  await registry.ingestScan(await scanAt(commits.a));
  const query = new CatalogQuery(registry);
  const names = (options: object) => query.search('', options).results.map((hit) => hit.name);
  assert.equal(query.skill(DEBUG)?.license, null);
  assert.equal(names({ licenseStatus: 'not-recorded' }).length, report.skills.length, 'only skills, no packs');

  // One skill for each kind of evidence the filter has to tell apart.
  const cases: Record<string, Partial<LicenseReport['skills'][number]>> = {
    [DEBUG]: { status: 'declared-only', licenses: ['MIT'] },
    [VERIFY]: { status: 'multiple', licenses: ['Apache-2.0', 'MIT'] },
    [STARTUP]: { status: 'incomplete', licenses: ['MIT'] },
  };
  const varied: LicenseReport = { ...report, skills: report.skills.map((skill) => ({ ...skill, ...cases[skill.id] })) };
  assert.equal((await registry.recordLicense(varied))?.type, 'license-recorded');
  assert.equal(await registry.recordLicense(varied), null, 'recording twice adds nothing');
  assert.deepEqual(names({ license: 'MIT' }), ['debug'], 'unclear evidence is not a match');
  assert.deepEqual(names({ license: 'Apache-2.0' }), []);
  assert.deepEqual(names({ licenseStatus: 'multiple' }), ['verify']);
  assert.deepEqual(names({ licenseStatus: 'not-recorded' }), []);
  assert.equal(query.skill(DEBUG)?.license?.status, 'declared-only');

  const reopened = new CatalogQuery(await Registry.open(registry.dir));
  assert.deepEqual(reopened.skill(VERIFY)?.license, query.skill(VERIFY)?.license, 'replay gives the same answer');

  // verify and startup are byte-identical in B, but a license file above them could have changed.
  await registry.ingestScan(await scanAt(commits.b), { ancestry: await ancestry(commits.a, commits.b) });
  assert.equal(query.skill(VERIFY)?.revision.commit, commits.b);
  assert.equal(query.skill(VERIFY)?.license, null);
  await registry.recordLicense(await licensesAt(commits.b));
  const current = query.skill(VERIFY)?.license;
  assert.ok(current);
  assert.equal((await registry.recordLicense(report))?.type, 'license-recorded');
  assert.deepEqual(query.skill(VERIFY)?.license, current, 'later evidence for A does not replace evidence for B');
  await registry.close();
});

test('a malformed or mismatched license report is refused and records nothing', async () => {
  const { provider, commits, scanAt } = await history();
  const registry = await freshRegistry();
  await registry.ingestScan(await scanAt(commits.a));
  const report = await collectLicenseEvidence({ provider, repository: REPO, ref: commits.a });
  const first = (change: object): LicenseReport => ({ ...report, skills: [{ ...report.skills[0], ...change }] });
  const generation = registry.generation;
  for (const bad of [
    null,
    { ...report, schemaVersion: 'dbg.license/v2' },
    { ...report, revision: { ...report.revision, commit: 'main' } },
    first({ status: 'approved' }),
    first({ licenses: ['Made-Up-1.0'] }),
    first({ status: 'consistent', licenses: [] }),
    first({ status: 'consistent', licenses: ['Apache-2.0', 'MIT'] }),
    first({ files: ['LICENSE-not-listed'] }),
    first({ id: 'github:1:skills/debug' }),
  ]) {
    await assert.rejects(registry.recordLicense(bad as LicenseReport), /must be a valid dbg\.license\/v1/);
  }
  await assert.rejects(registry.recordLicense(first({ digest: `sha256:${'0'.repeat(64)}` })), /no recorded scan/);
  assert.equal(registry.generation, generation);
  await registry.close();
});

test('the seed records evidence for this repository only, and the API filters by it', async () => {
  const registry = await freshRegistry();
  await ingestSeed(registry, SEED_MANIFEST);
  const { server, url } = await startServer(registry, { port: 0 });
  try {
    const search = async (params: string): Promise<{ status: number; body: any }> => {
      const response = await fetch(new URL(`v1/search?${params}`, url));
      return { status: response.status, body: await response.json() };
    };
    const apache = await search('license=Apache-2.0');
    assert.deepEqual(apache.body.results.map((hit: { name: string }) => hit.name), ['plan-project-skills']);
    const unknown = await search('licenseStatus=not-recorded&limit=200');
    assert.ok(unknown.body.total > 20 && unknown.body.results.every((hit: { license: unknown }) => hit.license === null));
    assert.equal((await search('license=apache')).status, 400);
    assert.equal((await search('licenseStatus=fine')).status, 400);
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------------------
// Crash safety and the single writer.

test('an interrupted append is ignored by readers and cut off by the next writer', async () => {
  const { commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  await registry.ingestScan(await scanAt(commits.a));
  const ledger = join(registry.dir, 'ledger.jsonl');
  const committed = await readFile(ledger, 'utf8');
  const scanB = await scanAt(commits.b);
  const evidence = await ancestry(commits.a, commits.b);
  const expected = await registry.ingestScan(scanB, { ancestry: evidence });
  await registry.close();
  const line = (await readFile(ledger, 'utf8')).slice(committed.length);

  // Cut the second ingest at several points, including just before its newline.
  for (const kept of [1, Math.floor(line.length / 2), line.length - 1]) {
    await writeFile(ledger, committed + line.slice(0, kept));
    const reader = await Registry.open(registry.dir);
    assert.equal(reader.pointers.get(MAIN)?.commit, commits.a);
    const writer = await Registry.open(registry.dir, { write: true });
    assert.equal(await readFile(ledger, 'utf8'), committed);
    const retried = await writer.ingestScan(scanB, { ancestry: evidence });
    assert.deepEqual(retried.events, expected.events, 'the retry records the whole ingest');
    await writer.close();
    assert.equal(await readFile(ledger, 'utf8'), committed + line);
  }
});

test('a ledger written one event per line still replays', async () => {
  const { commits, scanAt } = await history();
  const registry = await freshRegistry();
  await registry.ingestScan(await scanAt(commits.a));
  await writeFile(join(registry.dir, 'ledger.jsonl'), registry.events.map((event) => `${JSON.stringify(event)}\n`).join(''));
  assert.deepEqual((await Registry.open(registry.dir)).pointers, registry.pointers);
});

test('replay refuses damaged ledgers and objects', async () => {
  const { commits, scanAt } = await history();
  const registry = await freshRegistry();
  await registry.ingestScan(await scanAt(commits.a));
  const ledger = join(registry.dir, 'ledger.jsonl');
  const good = await readFile(ledger, 'utf8');
  const damaged = async (events: unknown[]) => {
    await writeFile(ledger, good);
    await appendFile(ledger, `${JSON.stringify(events)}\n`);
    return Registry.open(registry.dir);
  };
  const next = { schemaVersion: 'dbg.change/v1', seq: registry.generation + 1 };
  const ref = { observation: `obs:${'0'.repeat(64)}`, commit: commits.b };
  await assert.rejects(damaged([{ ...next, seq: 1, type: 'pointer-held' }]), { code: 'integrity' });
  await assert.rejects(damaged([{ ...next, type: 'something-new' }]), { code: 'integrity' });
  await assert.rejects(damaged([{ ...next, type: 'version-observed', module: DEBUG, digest: 'sha256:0' }]), { code: 'integrity' });
  await assert.rejects(damaged([{ ...next, type: 'pointer-advanced', channel: MAIN, from: null, to: ref, modules: { added: [], changed: [], removed: [] } }]), { code: 'integrity' });

  await writeFile(ledger, good);
  const objects = join(registry.dir, 'objects', 'observations');
  const [object] = await readdir(objects);
  await writeFile(join(objects, object), '{}');
  await assert.rejects(Registry.open(registry.dir), { code: 'integrity' });
  await rm(join(objects, object));
  await assert.rejects(Registry.open(registry.dir), { code: 'integrity' });
});

test('one writer at a time, and a lock left by a dead process is replaced', async () => {
  const registry = await freshRegistry();
  const lock = join(registry.dir, 'writer.lock');
  await assert.rejects(Registry.open(registry.dir, { write: true }), { code: 'conflict' });
  const reader = await Registry.open(registry.dir);
  const { commits, scanAt } = await history();
  await assert.rejects(reader.ingestScan(await scanAt(commits.a)), /read-only/);
  await registry.close();
  await assert.rejects(stat(lock), { code: 'ENOENT' });

  // No process has this id: it is above every supported platform's limit.
  await writeFile(lock, JSON.stringify({ pid: 2 ** 31 - 1, host: hostname(), token: 'x' }));
  await (await Registry.open(registry.dir, { write: true })).close();
  // A lock from another machine cannot be checked, so it is respected.
  await writeFile(lock, JSON.stringify({ pid: 2 ** 31 - 1, host: 'elsewhere.invalid', token: 'x' }));
  await assert.rejects(Registry.open(registry.dir, { write: true }), { code: 'conflict' });
});

test('parallel ingests of the same scan record one observation', async () => {
  const { commits, scanAt } = await history();
  const registry = await freshRegistry();
  const scan = await scanAt(commits.a);
  const results = await Promise.all(Array.from({ length: 5 }, () => registry.ingestScan(scan)));
  assert.deepEqual(results.map((result) => result.duplicate), [false, true, true, true, true]);
  assert.equal(registry.events.filter((event) => event.type === 'observation-recorded').length, 1);
});

// ---------------------------------------------------------------------------
// Search pages, version diffs and request validation.

test('search pages are complete, ordered and bound to one generation', async () => {
  const registry = await freshRegistry();
  await ingestSeed(registry, SEED_MANIFEST);
  const query = new CatalogQuery(registry);
  const all = query.search('', { limit: 200 });
  assert.equal(all.nextCursor, null);
  const paged: string[] = [];
  let cursor: string | undefined;
  do {
    const page = query.search('', { limit: 7, cursor });
    assert.equal(page.total, all.total);
    paged.push(...page.results.map((hit) => hit.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  assert.deepEqual(paged, all.results.map((hit) => hit.id));

  const stale = query.search('', { limit: 7 }).nextCursor as string;
  const { commits, scanAt } = await history();
  await registry.ingestScan(await scanAt(commits.a));
  assert.throws(() => query.search('', { cursor: stale }), { code: 'conflict' });

  const review = query.search('', { dependency: 'needs-review' }).results;
  assert.ok(review.length > 0 && review.every((hit) => hit.kind === 'skill' && hit.dependency.status === 'needs-review'));
  assert.ok(query.search('debugging', { host: 'codex' }).results.some((hit) => hit.name === 'systematic-debugging'));
  assert.equal(query.search('debugging', { host: 'no-such-host' }).total, 0);
});

test('a version diff names the files that changed', async () => {
  const { commits, scanAt, ancestry } = await history();
  const registry = await freshRegistry();
  const query = new CatalogQuery(registry);
  await registry.ingestScan(await scanAt(commits.a));
  await registry.ingestScan(await scanAt(commits.b), { ancestry: await ancestry(commits.a, commits.b) });
  await registry.ingestScan(await scanAt(commits.c), { ancestry: await ancestry(commits.b, commits.c) });
  const [a, b, c] = (query.versions(DEBUG) ?? []).map((version) => version.digest);
  assert.deepEqual(query.diff(DEBUG, a, b)?.files, { added: [], removed: [], changed: ['skills/debug/references/trace-guide.md'] });
  assert.deepEqual(query.diff(DEBUG, b, c)?.dependencies, { added: [], removed: ['references verify (unresolved)'] });
  assert.equal(query.diff(DEBUG, a, `sha256:${'0'.repeat(64)}`), null);
});

test('the read API rejects bad requests, foreign hosts and non-loopback binds', async () => {
  const registry = await freshRegistry();
  await ingestSeed(registry, SEED_MANIFEST);
  await assert.rejects(startServer(registry, { port: 0, host: '0.0.0.0' }), /loopback/);
  const { server, url } = await startServer(registry, { port: 0 });
  const port = Number(new URL(url).port);
  /** node:http sends the path and Host header exactly as given. */
  const raw = (path: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; etag: string | undefined; body: string }>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path, headers }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, etag: res.headers.etag, body }));
      }).on('error', reject).end();
    });
  try {
    for (const path of [
      '/v1/search?limit=0', '/v1/search?limit=201', '/v1/search?limit=ten', '/v1/search?kind=plugin', '/v1/search?dependency=fine',
      '/v1/search?cursor=abc', `/v1/search?q=${'a'.repeat(201)}`, `/v1/search?source=${'a'.repeat(5000)}`,
      '/v1/changes?cursor=-1', '/v1/changes?cursor=1e400', '/v1/changes?limit=501',
      '/v1/skills/%E0%A4%A', '/v1/packages/%E0%A4%A', '/v1/skills/x/diff', '/v1/skills/x/diff?from=sha256:1&to=sha256:2',
    ]) {
      const response = await raw(path);
      assert.equal(response.status, 400, path);
      assert.equal(JSON.parse(response.body).error.code, 'invalid-input', path);
    }
    for (const path of ['//', '//evil.example/v1/search', '/../package.json', '/%2e%2e/package.json', '/__proto__', '/v1/skills/%252e%252e']) {
      assert.equal((await raw(path)).status, 404, path);
    }
    assert.equal((await raw('/v1/search?cursor=1.0')).status, 409);
    assert.equal((await raw('/v1/sources', { host: `rebound.example:${port}` })).status, 403);
    const first = await raw('/v1/sources');
    assert.ok(first.etag);
    const second = await raw('/v1/sources', { 'if-none-match': first.etag });
    assert.equal(second.status, 304);
    assert.equal(second.body, '');
  } finally {
    server.close();
  }
});

test('docs/openapi.json matches the routes, their required fields and their parameters', async () => {
  const contract = JSON.parse(await readFile(new URL('../docs/openapi.json', import.meta.url), 'utf8'));
  const registry = await freshRegistry();
  await ingestSeed(registry, SEED_MANIFEST);
  const id = 'github:1073224795:skills/systematic-debugging';
  const [from, to] = (new CatalogQuery(registry).versions(id) ?? []).map((version) => version.digest);
  const { server, url } = await startServer(registry, { port: 0 });
  try {
    assert.equal(Object.keys(contract.paths).length, 7);
    for (const [path, { get }] of Object.entries<any>(contract.paths)) {
      const target = new URL(path.replace('{id}', encodeURIComponent(path.includes('packages') ? 'github:1073224795:package:.' : id)), url);
      if (path.endsWith('/diff')) target.search = `from=${from}&to=${to}`;
      const response = await fetch(target);
      assert.equal(response.status, 200, path);
      const body = (await response.json()) as Record<string, unknown>;
      for (const field of get.responses['200'].content['application/json'].schema.required) assert.ok(field in body, `${path} returns ${field}`);
    }
  } finally {
    server.close();
  }
});
