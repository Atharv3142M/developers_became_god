import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { GitHubProvider } from '../src/providers/github.ts';
import { main } from '../src/registry/cli.ts';
import { intakeStatus, parseSources, runIntake, TIERS, type IntakeOptions, type IntakeProvider, type PollResult, type SourceEntry } from '../src/registry/intake.ts';
import { CatalogQuery } from '../src/registry/query.ts';
import { Registry } from '../src/registry/store.ts';
import { ScanError } from '../src/scanner/errors.ts';
import type { RepoCoordinates, ResolvedRef, TreeEntry } from '../src/scanner/types.ts';

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

const HOUR = 3_600_000;
const START = Date.parse('2026-12-30T00:00:00Z');
const skill = (name: string, body = 'Work.') => new Map([[`skills/${name}/SKILL.md`, textBytes(`---\nname: ${name}\ndescription: Test ${name}.\n---\n\n${body}\n`)]]);

/** Several repositories behind one provider, with ETags, request counts and failures on demand. */
class Hub implements IntakeProvider {
  readonly name = 'github';
  readonly repos = new Map<string, FixtureProvider>();
  readonly fail = new Map<string, Error>();
  readonly log: string[] = [];
  requests = 0;

  private at(repo: RepoCoordinates): FixtureProvider {
    this.requests += 1;
    const key = `${repo.owner}/${repo.name}`;
    const error = this.fail.get(key);
    if (error) throw error;
    const found = this.repos.get(key);
    if (!found) throw new ScanError('not-found', 'GitHub has no repository at that location, or it is private.');
    return found;
  }
  async poll(repo: RepoCoordinates, track: string, etag: string | null): Promise<PollResult> {
    this.log.push(`poll ${repo.name}`);
    const ref = `refs/heads/${track.slice('branch:'.length)}`;
    const { commitSha } = await this.at(repo).resolveRef(repo, ref);
    return etag === commitSha ? { changed: false } : { changed: true, etag: commitSha, ref, sha: commitSha };
  }
  async getRepository(repo: RepoCoordinates) { return this.at(repo).getRepository(repo); }
  async resolveRef(repo: RepoCoordinates, ref: string) { return this.at(repo).resolveRef(repo, ref); }
  async getTree(repo: RepoCoordinates, resolved: ResolvedRef) { this.log.push(`tree ${repo.name}`); return this.at(repo).getTree(repo, resolved); }
  async readBlob(repo: RepoCoordinates, commit: string, entry: TreeEntry, _max: number) { return (this.repos.get(`${repo.owner}/${repo.name}`) as FixtureProvider).readBlob(repo, commit, entry); }
  async compareCommits(repo: RepoCoordinates, base: string, head: string) { return this.at(repo).compareCommits(repo, base, head); }
}

function addRepo(hub: Hub, name: string, id: number) {
  const provider = new FixtureProvider({ id, fullName: `o/${name}` });
  const first = provider.addCommit({ files: skill(name), committedAt: '2026-12-01T00:00:00Z' });
  provider.setBranch('main', first);
  hub.repos.set(`o/${name}`, provider);
  return { provider, first };
}

async function setup(names: string[]) {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-intake-'));
  dirs.push(dir);
  const hub = new Hub();
  const repos = Object.fromEntries(names.map((name, index) => [name, addRepo(hub, name, index + 1)]));
  const sources: SourceEntry[] = names.map((name) => ({ repository: `o/${name}`, track: 'branch:main', priority: 'normal' }));
  const clock = { now: START };
  const run = async (options: Partial<IntakeOptions> = {}) => {
    const registry = await Registry.open(dir, { write: true });
    try {
      return await runIntake({ registry, sources, provider: hub, maxRequests: 1_000, now: () => clock.now, random: () => 0, ...options });
    } finally {
      await registry.close();
    }
  };
  const outcomes = async (options?: Partial<IntakeOptions>) => (await run(options)).results.map((item) => item.outcome);
  return { dir, hub, repos, sources, clock, run, outcomes };
}

test('only sources that moved are scanned, and a new commit advances on ancestry', async () => {
  const { dir, hub, repos, clock, run, outcomes } = await setup(['a', 'b']);
  assert.deepEqual(await outcomes(), ['recorded', 'recorded']);
  assert.deepEqual(await outcomes(), [], 'nothing is due yet');
  clock.now += TIERS.normal.every;
  hub.log.length = 0;
  const { provider, first } = repos.a;
  provider.setBranch('main', provider.addCommit({ files: skill('a', 'Changed.'), committedAt: '2026-12-02T00:00:00Z', parents: [first] }));
  assert.deepEqual(await outcomes(), ['recorded', 'unchanged']);
  assert.deepEqual(hub.log, ['poll a', 'tree a', 'poll b']);
  const registry = await Registry.open(dir);
  assert.equal(registry.events.filter((event) => event.type === 'pointer-advanced' && event.basis === 'ancestry').length, 1);
  assert.equal(registry.events.filter((event) => event.type === 'license-recorded').length, 3);
  const report = await run();
  assert.deepEqual(report.fresh.normal, { sources: 2, onTime: 2 });
  assert.equal((await intakeStatus(dir, [], clock.now)).queue.sources, 0);
});

test('a partial scan keeps the current version and is tried again', async () => {
  const { dir, repos, clock, outcomes } = await setup(['a']);
  await outcomes();
  const { provider, first } = repos.a;
  provider.setBranch('main', provider.addCommit({ files: new Map(), committedAt: '2026-12-02T00:00:00Z', parents: [first], truncated: true }));
  for (let i = 0; i < 2; i += 1) {
    clock.now += TIERS.normal.every;
    assert.deepEqual(await outcomes(), ['partial']);
  }
  const skills = new CatalogQuery(await Registry.open(dir)).search('', { kind: 'skill' }).results;
  assert.deepEqual(skills.map((item) => item.kind === 'skill' && item.versionState), ['current']);
});

test('failures back off, are given up after six tries, and can be retried', async () => {
  const { hub, clock, run, outcomes } = await setup(['a', 'b']);
  hub.fail.set('o/a', new ScanError('provider-error', 'GitHub returned HTTP 502.'));
  assert.deepEqual(await outcomes(), ['failed', 'recorded']);
  clock.now += 2 * 60_000;
  assert.deepEqual(await outcomes(), [], 'the first wait is two and a half to five minutes');
  const seen: string[] = [];
  for (let i = 0; i < 5; i += 1) {
    clock.now += 2.6 * HOUR;
    seen.push(...(await outcomes()));
  }
  assert.deepEqual(seen, ['failed', 'failed', 'failed', 'failed', 'dead']);
  clock.now += 1_000 * HOUR;
  assert.deepEqual(await outcomes(), ['unchanged']);
  assert.equal((await run()).queue.dead, 1);
  hub.fail.clear();
  assert.deepEqual(await outcomes({ retryDead: true }), ['recorded']);
});

test('a rate limit stops the run without blaming the source', async () => {
  const { hub, clock, run } = await setup(['a', 'b']);
  hub.fail.set('o/a', new ScanError('rate-limited', 'Limit.', START + HOUR));
  const report = await run();
  assert.deepEqual([report.results, report.stopped, report.resumeAt, report.queue.failing, report.queue.due], [[], 'rate-limited', '2026-12-30T01:00:00.000Z', 0, 2]);
  hub.fail.clear();
  const requests = hub.requests;
  assert.equal((await run()).stopped, 'rate-limited');
  assert.equal(hub.requests, requests, 'no request before the limit resets');
  clock.now += HOUR;
  assert.equal((await run()).results.length, 2);
});

test('a missing repository is kept as history, and a reused name is refused', async () => {
  const { dir, hub, clock, outcomes } = await setup(['a']);
  await outcomes();
  hub.repos.delete('o/a');
  const seen: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    clock.now += TIERS.normal.every * 1.1;
    seen.push(...(await outcomes()));
  }
  assert.deepEqual(seen, ['failed', 'failed', 'gone']);
  assert.equal(new CatalogQuery(await Registry.open(dir)).search('', { kind: 'skill' }).total, 1);
  addRepo(hub, 'a', 99);
  clock.now += 168 * HOUR;
  assert.deepEqual(await outcomes(), ['dead']);
  assert.deepEqual([...(await Registry.open(dir)).sources.keys()], ['github:1']);
});

test('the request limit leaves the rest for the next run, the most overdue first', async () => {
  const { hub, clock, run, sources } = await setup(['a', 'b', 'c']);
  sources[2].priority = 'high';
  const first = await run({ maxRequests: 1 });
  assert.deepEqual([first.results.map((item) => item.repository), first.stopped, first.queue.due], [['o/c'], 'request-budget', 2]);
  clock.now += 7 * HOUR;
  hub.log.length = 0;
  // c is due again after six hours, and a and b have waited longer for their tier only by share.
  const second = await run({ maxRequests: 1_000 });
  assert.equal(second.results.length, 3);
  assert.equal(second.queue.due, 0);
});

test('a run that died is picked up, and a source that keeps killing runs is set aside', async () => {
  const { dir, hub, clock, outcomes } = await setup(['a']);
  hub.fail.set('o/a', new TypeError('crash'));
  // Each crash costs two runs: one that dies, and one that notices and waits.
  for (let i = 0; i < 11; i += 1) {
    await outcomes().catch((error) => assert.ok(error instanceof TypeError));
    clock.now += 25 * HOUR;
  }
  await outcomes().catch(() => undefined);
  assert.equal(JSON.parse(await readFile(join(dir, 'intake.json'), 'utf8')).jobs['o/a branch:main'].state, 'dead');
  await writeFile(join(dir, 'intake.json'), '{');
  await assert.rejects(outcomes(), /is damaged/);
});

test('a withdrawn source disappears, is not scanned, and can come back', async () => {
  const { dir, hub, clock, outcomes } = await setup(['a', 'b']);
  await outcomes();
  assert.equal(await main(['withdraw', 'O/A', '--reason', 'Asked by the publisher', '--data', dir]), 0);
  const query = new CatalogQuery(await Registry.open(dir));
  assert.deepEqual(query.search('', { kind: 'skill' }).results.map((item) => item.name), ['b']);
  assert.deepEqual([query.skill('github:1:skills/a'), query.versions('github:1:skills/a'), query.sources().length], [null, null, 1]);
  clock.now += 2 * TIERS.normal.every;
  hub.log.length = 0;
  assert.deepEqual(await outcomes(), ['withdrawn', 'unchanged']);
  assert.deepEqual(hub.log, ['poll b']);
  assert.equal(await main(['withdraw', 'github:1', '--undo', '--reason', 'Publisher agreed', '--data', dir]), 0);
  assert.equal(new CatalogQuery(await Registry.open(dir)).search('', { kind: 'skill' }).total, 2);
});

test('source lists are checked', () => {
  const list = (...sources: unknown[]) => ({ schemaVersion: 'dbg.sources/v1', sources });
  assert.deepEqual(parseSources(list({ repository: 'https://github.com/o/a', track: 'releases' })), [{ repository: 'o/a', track: 'releases', priority: 'normal' }]);
  for (const bad of [null, {}, list(null), list({ repository: 'o/a', track: 'main' }), list({ repository: 'https://evil.example/o/a', track: 'releases' }), list({ repository: 'o/a', track: 'releases', priority: 'toString' }), list({ repository: 'o/a', track: 'releases' }, { repository: 'O/A', track: 'releases' }), list({ repository: 'o/a', track: 'branch:../x' })]) {
    assert.throws(() => parseSources(bad), ScanError, JSON.stringify(bad));
  }
});

test('the GitHub provider polls with an ETag and reads the rate limit headers', async () => {
  const sha = 'a'.repeat(40);
  const sent: Array<Record<string, string>> = [];
  let next: () => Response = () => new Response(null, { status: 500 });
  const provider = new GitHubProvider({ token: 't', fetch: async (_url, init) => (sent.push(init?.headers ?? {}), next()) });
  const repo = { owner: 'o', name: 'a' };
  next = () => Response.json({ ref: 'refs/heads/main', object: { sha } }, { headers: { etag: '"1"' } });
  assert.deepEqual(await provider.poll(repo, 'branch:main', null), { changed: true, etag: '"1"', ref: 'refs/heads/main', sha });
  next = () => new Response(null, { status: 304 });
  assert.deepEqual(await provider.poll(repo, 'branch:main', '"1"'), { changed: false });
  assert.equal(sent[1]['if-none-match'], '"1"');
  assert.equal(provider.requests, 2);
  const limited = async (status: number, headers: Record<string, string>) => {
    next = () => new Response(null, { status, headers });
    const error = await provider.poll(repo, 'branch:main', null).then(() => null, (reason) => reason);
    assert.equal(error.code, 'rate-limited');
    return error.retryAt === null ? null : Math.round((error.retryAt - Date.now()) / 1000);
  };
  assert.equal(await limited(403, { 'retry-after': '90', 'x-ratelimit-remaining': '10' }), 90);
  assert.equal(await limited(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 600) }) !== null, true);
  assert.equal(await limited(429, {}), null);
  assert.equal(await limited(429, { 'retry-after': '1e300' }), null);

  const answers = [{ tag_name: 'v2' }, { ref: 'refs/tags/v2', object: { sha } }];
  next = () => Response.json(answers.shift());
  assert.deepEqual(await provider.poll(repo, 'releases', 'x'), { changed: true, etag: null, ref: 'refs/tags/v2', sha });
  assert.equal(sent.at(-2)?.['if-none-match'], undefined);
});
