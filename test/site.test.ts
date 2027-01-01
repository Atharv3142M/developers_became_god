import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { MARKER, serveSite, writeSite } from '../scripts/build-site.ts';
import { buildSite, CHUNK, weigh, type Files } from '../site/build.ts';
import { githubUrl, html } from '../site/client/html.js';
import { freshnessAt } from '../site/client/freshness.js';
import { decode, near, OVERALL_STATES, parseState, search, suggest, terms, toParams, typos, type IndexMeta, type IndexRow } from '../site/client/search.js';
import * as words from '../site/client/words.js';
import { buildModel, overallKey, planCommand, readCatalog, readDistinct, readSecurityFile, scanKey } from '../site/model.ts';
import { readiness } from '../site/passport.ts';
import { skillRow } from '../site/client/rows.js';
import { COMMANDS } from '../site/pages/text.ts';
import type { Catalog, CatalogSecurity } from '../src/catalog/types.ts';
import { syntheticCatalog } from './fixtures/site/synthetic.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const notices = 'Notices <for> tests';
const text = (files: Files, path: string) => {
  const bytes = files.get(path);
  assert.ok(bytes, `${path} is missing`);
  return new TextDecoder().decode(bytes);
};
const build = (catalog: Catalog, options = {}) => buildSite({ catalog: JSON.stringify(catalog), notices, ...options });
const base = '/some/base/';
const { files, pages } = await build(syntheticCatalog(), { base });
const htmlFiles = [...files.keys()].filter((path) => path.endsWith('.html'));

test('the stored test catalog is the output of its generator', async () => {
  const stored = (await readFile(join(ROOT, 'test', 'fixtures', 'site', 'catalog.json'), 'utf8')).replaceAll('\r\n', '\n');
  assert.equal(stored, `${JSON.stringify(syntheticCatalog(), null, 2)}\n`);
});

test('the bundled snapshot is real data and builds', async () => {
  const catalog = readCatalog(await readFile(join(ROOT, 'site', 'catalog.json'), 'utf8'));
  assert.equal(catalog.data, 'registry');
  const site = await build(catalog);
  assert.doesNotMatch(text(site.files, 'index.html'), /Synthetic data/);
  assert.equal([...site.files.keys()].filter((path) => /^skills\/.*index\.html$/.test(path)).length, catalog.skills.length);
});

test('every link, script, style and image inside the site leads to a file', () => {
  const missing = new Set<string>();
  for (const path of htmlFiles) {
    const page = text(files, path);
    const ids = new Set([...page.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
    for (const [, raw] of page.matchAll(/\s(?:href|src|action)="([^"]*)"/g)) {
      const link = raw.replaceAll('&amp;', '&');
      if (link.startsWith('https://github.com/')) continue;
      if (link.startsWith('#')) {
        if (!ids.has(link.slice(1))) missing.add(`${path}: ${link}`);
        continue;
      }
      if (link.startsWith('?') && path === 'explore/index.html') continue;
      const [address, hash] = link.split('?')[0].split('#');
      if (!address.startsWith(base)) {
        missing.add(`${path}: ${link}`);
        continue;
      }
      const target = decodeURIComponent(address.slice(base.length));
      const file = target === '' || target.endsWith('/') ? `${target}index.html` : target;
      if (!files.has(file)) missing.add(`${path}: ${link}`);
      else if (hash && !text(files, file).includes(`id="${hash}"`)) missing.add(`${path}: ${link}`);
    }
  }
  assert.deepEqual([...missing], []);
});

test('pages have one main heading, a title, a description and no inline code', () => {
  const titles = new Map<string, string>();
  for (const path of htmlFiles) {
    const page = text(files, path);
    assert.equal(page.match(/<h1[ >]/g)?.length, 1, path);
    const title = /<title>([^<]+)<\/title>/.exec(page)?.[1] as string;
    assert.ok(title && !titles.has(title), `${path} has the title of ${titles.get(title)}: ${title}`);
    titles.set(title, path);
    assert.match(page, /<meta name="description" content="[^"]{20,}/, path);
    assert.doesNotMatch(page, /<style|\sstyle="|\son[a-z]+="|<script(?![^>]*\ssrc=)|javascript:/i, path);
    assert.match(page, /Synthetic data\./, path);
    assert.match(page, /<meta name="robots" content="noindex">/, path);
    const ids = [...page.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, `${path} uses an id twice`);
  }
});

test('text from a publisher can not become markup, a link or part of a command', async () => {
  const catalog = syntheticCatalog();
  const evil = '"><script>alert(1)</script><img src=x onerror=alert(1)>\'`\u202Egnp.exe\u200B';
  const [skill] = catalog.skills;
  const source = catalog.sources.find((item) => item.id === skill.source);
  assert.ok(source);
  skill.name = evil;
  skill.description = evil;
  skill.topics = [evil];
  skill.sourceUrl = 'javascript:alert(1)';
  skill.path = `skills/${evil}`;
  skill.files[0].path = `skills/${evil}/SKILL.md`;
  skill.scripts = [evil];
  skill.attention = [evil];
  skill.dependency.unresolved = [{ target: evil, explanation: evil, at: { path: `../${evil}`, line: 1 } }];
  skill.dependency.requires = [{ skill: 'github:1:none', name: evil, reason: evil }];
  skill.dependency.blockers = [{ code: evil, message: evil }];
  skill.license = { status: 'multiple', licenses: [evil], files: [evil] };
  skill.review = { decision: 'rejected', reviewedBy: evil, notes: evil };
  skill.capabilities = { mentioned: [evil], declared: [evil] };
  source.url = 'https://github.com.evil.example/x';
  source.revision.ref = evil;
  source.revision.gaps = [evil];
  if (catalog.packs[0]) Object.assign(catalog.packs[0], { name: evil, version: evil, nativePlugins: [evil] });
  catalog.changes[0].message = evil;
  const site = await build(catalog);
  for (const path of [...site.files.keys()].filter((name) => name.endsWith('.html'))) {
    const page = text(site.files, path);
    assert.doesNotMatch(page, /<script>|<img|[\u200B\u202E]|href="javascript|evil\.example/, path);
  }
  const own = text(site.files, `skills/${skill.slug}/index.html`);
  assert.match(own, /&lt;script&gt;alert\(1\)/);
  assert.match(own, /\\u\{202e\}/);
  assert.doesNotMatch(own, /data-copy="dbg-skills plan/);
  assert.match(own, /no command is shown/);

  assert.equal(html`<b title="${'"\'`<&'}">${['<i>', html`<u>`, null, false]}</b>`.toString(), '<b title="&quot;&#39;&#96;&lt;&amp;">&lt;i&gt;<u></b>');
  for (const url of ['https://github.com@evil.example/', 'http://github.com/', '//github.com/', 'https://user:pass@github.com/', 'https://github.com.evil.example/', 7]) assert.equal(githubUrl(url), null);
});

test('a command is offered only for names that a shell reads as they are', () => {
  const [source] = syntheticCatalog().sources;
  const commit = 'a'.repeat(40);
  assert.equal(planCommand(source, commit, ['one', 'two']), `dbg-skills plan ${source.alias} --ref ${commit} --skill one,two --output plan.json`);
  for (const name of ['', '-x', 'a b', '$(id)', '`id`', 'a;b', 'a,b', 'a"b', '~', 'a\nb']) assert.equal(planCommand(source, commit, [name]), null, name);
  assert.equal(planCommand({ ...source, alias: 'a/b;c' }, commit, ['one']), null);
});

test('a skill with scripts or an open question is never shown as ready', () => {
  const { catalog, rowBySlug } = buildModel(syntheticCatalog());
  for (const skill of catalog.skills) {
    const states = rowBySlug.get(skill.slug)?.states ?? [];
    assert.equal(states.includes('plannable'), skill.attention.length === 0 && skill.scripts.length === 0, skill.slug);
    const page = text(files, `skills/${skill.slug}/index.html`);
    assert.equal(page.includes('<h3>No known blocker</h3>'), states.includes('plannable') && skill.versionState !== 'removed-upstream', skill.slug);
    assert.doesNotMatch(page, /Something stops|something stops/, skill.slug);
  }
});

test('every skill page has the seven sections in order, and a jump link to each', () => {
  const order = ['overview', 'installation', 'dependencies', 'security', 'versions', 'compatibility', 'provenance'];
  for (const skill of buildModel(syntheticCatalog()).catalog.skills) {
    const page = text(files, `skills/${skill.slug}/index.html`);
    const at = order.map((id) => page.indexOf(`<section id="${id}"`));
    assert.ok(at.every((position) => position >= 0), `${skill.slug} is missing a section`);
    assert.deepEqual([...at].sort((a, b) => a - b), at, `${skill.slug} sections are out of order`);
    for (const id of order) assert.ok(page.includes(`href="#${id}"`), `${skill.slug} has no link to ${id}`);
  }
});

test('a scan names its scanner, its version, what it covered and the bytes it covers', () => {
  const { catalog } = buildModel(syntheticCatalog());
  const skill = catalog.skills.find((item) => item.security.length > 0);
  assert.ok(skill, 'the synthetic data has a scanned skill');
  const page = text(files, `skills/${skill.slug}/index.html`);
  for (const report of skill.security) {
    assert.ok(page.includes(words.PROVIDERS[report.provider]), report.provider);
    assert.ok(page.includes(report.providerVersion ?? 'Not recorded'), `${report.provider} version`);
  }
  assert.ok(page.includes('Scanner version'));
  assert.ok(page.includes('Analysis scope'));
  assert.ok(page.includes('Hash with everything it needs'));
  assert.ok(page.includes(skill.closureDigest?.replace('sha256:', '').slice(0, 16) ?? 'Not recorded'));
});

test('a skill that another one requires says so on its own page', () => {
  const { catalog } = buildModel(syntheticCatalog());
  const edges = catalog.skills.flatMap((skill) => skill.dependency.requires.map((edge) => ({ target: edge.skill, from: skill })));
  assert.ok(edges.length > 0, 'the synthetic data has a required skill');
  for (const { target, from } of edges) {
    const required = catalog.skills.find((item) => item.id === target);
    assert.ok(required, target);
    const page = text(files, `skills/${required.slug}/index.html`);
    assert.ok(page.includes(`href="${base}skills/${from.slug}/"`), `${required.slug} does not list ${from.slug} under Required by`);
  }
});

test('a skill with several versions can compare any two of them, and the security page shows review and dependency risks', () => {
  const { catalog } = buildModel(syntheticCatalog());
  const multi = catalog.skills.find((skill) => skill.versions.length >= 3);
  if (multi) assert.ok(text(files, `skills/${multi.slug}/index.html`).includes('Compare two versions'), multi.slug);
  assert.ok(text(files, 'security/index.html').includes('Review, freshness and dependency risks'));
});

test('no label calls a skill safe, verified or trusted', () => {
  const labels = Object.values(words).flatMap((group) => (typeof group === 'object' ? Object.values(group) : [])).map((word) => (typeof word === 'string' ? word : word.label));
  assert.ok(labels.length > 40);
  for (const label of labels) assert.doesNotMatch(label, /\b(?:safe|secure|verified|trusted)\b/i);
});

test('one bad or missing scan outweighs a clean one', () => {
  const catalog = syntheticCatalog();
  const clean = catalog.skills.flatMap((skill) => skill.security).find((report) => report.state === 'complete' && report.decision === 'no-blocking-findings');
  assert.ok(clean);
  const report: CatalogSecurity = { ...clean, provider: 'skillspector', expiresAt: null };
  const key = (...security: Array<typeof report>) => scanKey({ ...catalog.skills[0], security }, catalog);
  assert.equal(key(), 'none');
  assert.equal(key(report), 'complete');
  // Built-in checks alone are never a full scan.
  assert.equal(key({ ...report, provider: 'dbg-static' }), 'builtin');
  assert.equal(key(report, { ...report, state: 'partial' }), 'partial');
  assert.equal(key(report, { ...report, decision: 'blocked' }), 'blocked');
  assert.equal(key({ ...report, state: 'failed' }), 'failed');
  assert.equal(key({ ...report, expiresAt: '2020-01-01T00:00:00.000Z' }), 'expired');
});

test('a snapshot that does not hold together is refused', () => {
  const refuse = (change: (catalog: any) => void, message: RegExp) => {
    const catalog = structuredClone(syntheticCatalog());
    change(catalog);
    assert.throws(() => readCatalog(JSON.stringify(catalog)), message);
  };
  assert.throws(() => readCatalog('{'), /not valid JSON/);
  refuse((c) => { c.schemaVersion = 'dbg.catalog/v2'; }, /schemaVersion/);
  refuse((c) => { c.skills[0].slug = '../../etc/passwd'; }, /path/);
  refuse((c) => { c.skills[1].slug = c.skills[0].slug; }, /twice/);
  refuse((c) => { c.skills.pop(); }, /counts/);
  refuse((c) => { c.skills[0].source = 'github:1'; }, /not in sources/);
  refuse((c) => { c.skills[0].revision.commit = 'main'; }, /commit SHA/);
  refuse((c) => { c.skills[0].dependency.status = 'verified'; }, /does not know/);
  refuse((c) => { Object.assign(c.skills[0].hosts[0], { evidence: 'ran', tested: null }); }, /without saying which/);
});

test('search finds, filters, sorts and pages, and its state survives the address bar', () => {
  const { rows } = buildModel(syntheticCatalog());
  const find = (query: string) => search(rows, parseState(new URLSearchParams(query)));
  assert.deepEqual(terms('Debugging, debugged!'), ['debug']);
  assert.equal(find('q=trace+failure').items[0].name, 'trace-a-failure');
  assert.equal(find('q=%21%3F').total, 0);
  assert.equal(find('q=zzzz').total, 0);
  const all = find('');
  assert.equal(all.total, rows.length);
  for (const facet of all.facets) {
    for (const value of facet.values) {
      const narrowed = find(new URLSearchParams({ [facet.key]: value.value }).toString());
      assert.equal(narrowed.total, value.count, `${facet.key}=${value.value}`);
      assert.deepEqual(narrowed.facets.find((item) => item.key === facet.key)?.values.map((item) => item.count), facet.values.map((item) => item.count));
    }
  }
  assert.equal(find('needs=blocked&needs=needs-siblings').total, find('needs=blocked').total + find('needs=needs-siblings').total);
  assert.equal(search(rows, { ...parseState(new URLSearchParams('page=999')) }, 10).page, Math.ceil(rows.length / 10));
  for (const query of ['q=plan&topic=planning&needs=blocked&sort=name&page=2', 'license=MIT', '']) assert.equal(toParams(parseState(new URLSearchParams(query))).toString(), query);
  assert.equal(toParams(parseState(new URLSearchParams('sort=__proto__&page=-1&constructor=x'))).toString(), '');
});

test('a typo in a long word still finds the skill, and a short word must be exact', () => {
  const { rows } = buildModel(syntheticCatalog());
  const words = (row: { name: string }) => row.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const named = rows.find((row) => words(row).some((part) => part.length >= 6 && !part.endsWith('s')));
  assert.ok(named, 'the fixture has a name to misspell');
  const word = words(named).find((part) => part.length >= 6 && !part.endsWith('s')) as string;
  const typo = word.slice(0, 2) + word.slice(3);
  const found = search(rows, parseState(new URLSearchParams({ q: typo }))).items.map((row) => row.slug);
  assert.ok(found.includes(named.slug), `${typo} should find ${named.slug}`);
  assert.equal(typos('ci'), 0);
  assert.equal(typos('trace'), 1);
  assert.equal(typos('deployment'), 2);
  assert.equal(near('debug', 'dbg', 1), false);
  assert.equal(near('plannning', 'planning', 1), true);
  assert.equal(near('planning', 'plan', 1), false);
  // A typo does not outrank an exact name match.
  const exact = search(rows, parseState(new URLSearchParams({ q: word }))).items[0];
  assert.equal(exact.slug, named.slug);
});

test('suggestions name the best skills and topics for what was typed so far', () => {
  const { rows } = buildModel(syntheticCatalog());
  assert.deepEqual(suggest(rows, '  '), { skills: [], topics: [] });
  assert.deepEqual(suggest(rows, '!!'), { skills: [], topics: [] });
  const found = suggest(rows, 'trace a failure');
  assert.equal(found.skills[0].name, 'trace-a-failure');
  assert.ok(found.skills.length <= 6);
  for (const topic of found.topics) assert.ok(rows.some((row) => row.topics.includes(topic)));
  assert.ok(suggest(rows, 'debugging').skills.length > 0);
});

test('a check older than 14 days is stale on the visitor\'s own date', () => {
  const day = 86_400_000;
  const now = Date.parse('2027-01-20T00:00:00Z');
  assert.equal(freshnessAt('2027-01-10T00:00:00Z', now), 'fresh');
  assert.equal(freshnessAt('2026-12-31T00:00:00Z', now), 'stale');
  assert.equal(freshnessAt(new Date(now - 14 * day).toISOString(), now), 'fresh');
  assert.equal(freshnessAt(new Date(now - 15 * day).toISOString(), now), 'stale');
  assert.equal(freshnessAt(null, now), 'unknown');
  assert.equal(freshnessAt('not a date', now), 'unknown');
  assert.equal(freshnessAt('2027-02-01T00:00:00Z', now), 'unknown', 'a check in the future is not fresh');
});

test('the freshness filter follows the visitor\'s date, not the build\'s', () => {
  const model = buildModel(syntheticCatalog());
  const old = decode({ ...model.meta, chunks: [] }, model.index, Date.parse('2035-01-01T00:00:00Z'));
  const dated = old.filter((row) => row.source.checkedAt !== null);
  assert.ok(dated.length > 0);
  for (const row of dated) assert.ok(row.states.includes('stale'), row.slug);
  const undated = old.filter((row) => row.source.checkedAt === null);
  for (const row of undated) assert.ok(row.states.includes('check-unknown') && !row.states.includes('stale'), row.slug);
  assert.equal(search(old, parseState(new URLSearchParams('review=stale'))).total, old.length - undated.length);
});

test('a large index is split, stays complete and stays small', async () => {
  const site = await build(syntheticCatalog(CHUNK + 5));
  const folder = [...site.files.keys()].find((path) => path.endsWith('/index.json')) as string;
  const meta = JSON.parse(text(site.files, folder)) as IndexMeta;
  assert.equal(meta.chunks.length, 2);
  const rows = decode(meta, meta.chunks.flatMap((name) => JSON.parse(text(site.files, folder.replace('index.json', name))) as IndexRow[]));
  assert.equal(rows.length, CHUNK + 5);
  assert.equal(new Set(rows.map((row) => row.slug)).size, rows.length);
  assert.equal(text(site.files, 'explore/index.html').match(/<li class="skill[ "]/g)?.length, 40);
  assert.ok(weigh(site.files).scripts < 40 * 1024, 'the browse path should stay far below 250 KB of scripts');
});

test('the same snapshot gives the same bytes, and asset names follow their content', async () => {
  const again = await build(syntheticCatalog(), { base });
  assert.deepEqual([...again.files.keys()], [...files.keys()]);
  for (const [path, bytes] of files) assert.ok(Buffer.from(bytes).equals(Buffer.from(again.files.get(path) as Uint8Array)), path);
  const changed = syntheticCatalog();
  changed.skills[0].description = 'Something else.';
  const other = await build(changed, { base });
  const folder = (set: Files, kind: string) => [...set.keys()].find((path) => path.startsWith(kind))?.split('/')[0];
  assert.equal(folder(other.files, 'assets-'), folder(files, 'assets-'));
  assert.notEqual(folder(other.files, 'data-'), folder(files, 'data-'));
});

test('only a real, public build is offered to search engines', async () => {
  const real: Catalog = { ...syntheticCatalog(), data: 'registry' };
  await assert.rejects(build(syntheticCatalog(), { origin: 'https://example.org', indexable: true }), /made-up/);
  await assert.rejects(build(real, { indexable: true }), /origin/);
  await assert.rejects(build(real, { base: '/a/../' }), /base/);
  await assert.rejects(build(real, { base: 'a' }), /base/);
  await assert.rejects(build(real, { origin: 'https://example.org/x' }), /origin/);
  const site = await build(real, { base, origin: 'https://example.org', indexable: true });
  const map = text(site.files, 'sitemap.xml');
  assert.match(map, /<loc>https:\/\/example\.org\/some\/base\/explore\/<\/loc>/);
  for (const hidden of ['terms', 'privacy', '404']) assert.ok(!map.includes(hidden), hidden);
  assert.match(text(site.files, 'index.html'), /<link rel="canonical" href="https:\/\/example\.org\/some\/base\/">/);
  assert.doesNotMatch(text(site.files, 'index.html'), /noindex/);
  assert.equal(files.has('sitemap.xml'), false);
});

test('the default build has no privacy or terms page and no link to one', async () => {
  const real: Catalog = { ...syntheticCatalog(), data: 'registry' };
  const site = await build(real, { base, origin: 'https://example.org', indexable: true });
  for (const name of site.files.keys()) assert.doesNotMatch(name, /^(privacy|terms)(\/|\.html)/, name);
  for (const [name, bytes] of site.files) {
    if (!/\.(html|json|xml|txt)$/.test(name)) continue;
    assert.doesNotMatch(Buffer.from(bytes).toString('utf8'), /(?:privacy|terms)\/|href="[^"]*\/(?:privacy|terms)"/, name);
  }
  const off = await build(real, { base, origin: 'https://example.org', indexable: true, legalPages: true });
  assert.match(text(off.files, 'terms/index.html'), /noindex/);
  assert.match(text(off.files, 'privacy/index.html'), /noindex/);
});

test('a finished scan on the real snapshot always includes a finished SkillSpector scan', async () => {
  const catalog = readCatalog(await readFile(join(ROOT, 'site', 'catalog.json'), 'utf8'));
  for (const skill of catalog.skills) {
    const key = scanKey(skill, catalog);
    if (key === 'complete') assert.ok(skill.security.some((report) => report.provider === 'skillspector' && report.state === 'complete'), skill.id);
    if (key === 'builtin') assert.ok(skill.security.every((report) => report.provider !== 'skillspector' || report.state !== 'complete'), skill.id);
  }
});

test('the security file is read with or without its newer fields, and a missing field is never shown as zero', async () => {
  const catalogText = await readFile(join(ROOT, 'site', 'catalog.json'), 'utf8');
  const duplicates = await readFile(join(ROOT, 'site', 'duplicates.json'), 'utf8');
  const current = await readFile(join(ROOT, 'catalog', 'security.json'), 'utf8');
  const bare = await buildSite({ catalog: catalogText, duplicates, notices, base, security: current });
  const bareLine = text(bare.files, 'security/index.html');
  assert.match(bareLine, /coverage matches the page/);
  assert.match(bareLine, /generated time unavailable/);
  assert.match(bareLine, /scanner versions unavailable/);
  assert.match(bareLine, /changes since the last refresh unavailable/);
  const newer = JSON.parse(current);
  newer.generatedAt = '2027-01-01T00:00:00.000Z';
  newer.scanner = { dbg: '1.0.0', skillspector: '2.14.0' };
  newer.snapshot = createHash('sha256').update(catalogText).digest('hex');
  newer.changes = { added: 0, updated: 0, removed: 0, newlyFound: 0, expired: 0 };
  const full = await buildSite({ catalog: catalogText, duplicates, notices, base, security: JSON.stringify(newer) });
  const fullLine = text(full.files, 'security/index.html');
  assert.match(fullLine, /generated 2027-01-01/);
  assert.match(fullLine, /skillspector 2\.14\.0/);
  assert.match(fullLine, /changes since the last refresh supplied/);
  assert.throws(() => readSecurityFile('{"schemaVersion":"dbg.catalog-security/v0"}'), /another schemaVersion/);
});

test('the Security page counts agree with security.json and the snapshot', async () => {
  const catalogText = await readFile(join(ROOT, 'site', 'catalog.json'), 'utf8');
  const duplicates = await readFile(join(ROOT, 'site', 'duplicates.json'), 'utf8');
  const security = JSON.parse(await readFile(join(ROOT, 'catalog', 'security.json'), 'utf8'));
  const catalog = JSON.parse(catalogText);
  const { coverage } = security;
  // The snapshot's own counts are the same numbers as the security file's coverage.
  assert.equal(catalog.counts.skills, coverage.listings);
  assert.equal(catalog.counts.securityComplete, coverage.securityComplete.listings);
  assert.equal(catalog.counts.builtinComplete, coverage.byProvider['dbg-static'].complete.listings);
  assert.equal(coverage.byProvider.skillspector.complete.listings, coverage.securityComplete.listings);
  const site = await buildSite({ catalog: catalogText, duplicates, notices, base });
  const page = text(site.files, 'security/index.html');
  // The headline numbers appear in the summary, out of the listings total.
  assert.match(page, new RegExp(`${coverage.securityComplete.listings} of ${coverage.listings}`));
  assert.match(page, new RegExp(`${coverage.byProvider['dbg-static'].complete.listings} of ${coverage.listings}`));
  // Every listing is in exactly one scan state, so the states add up to the total.
  const from = page.indexOf('Scan states, counted');
  assert.ok(from >= 0, 'the states table is on the page');
  const table = page.slice(from, page.indexOf('</table>', from));
  const rows = [...table.matchAll(/<tr><(?:th|td)[^>]*>(?:<a[^>]*>)?([^<]+?)(?:<\/a>)?<\/(?:th|td)><td>([\d,]+)<\/td><td>([\d,]+)<\/td>/g)];
  const listed = rows.filter((row) => row[1] !== 'Total').reduce((sum, row) => sum + Number(row[2].replaceAll(',', '')), 0);
  const total = rows.find((row) => row[1] === 'Total');
  assert.ok(total, 'the states table has a total row');
  assert.equal(listed, coverage.listings);
  assert.equal(Number(total[2].replaceAll(',', '')), coverage.listings);
  assert.equal(Number(total[3].replaceAll(',', '')), coverage.distinctSkills);
});

test('a build replaces its own folder and nothing else', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-site-'));
  try {
    const out = join(dir, 'site');
    const small: Files = new Map([['a/b.txt', new Uint8Array([1])]]);
    await writeSite(small, out);
    await writeSite(new Map([['c.txt', new Uint8Array([2])]]), out);
    assert.deepEqual((await readdir(out)).sort(), [MARKER, 'c.txt']);
    const foreign = join(dir, 'mine');
    await mkdir(foreign);
    await writeFile(join(foreign, 'notes.txt'), 'keep');
    await assert.rejects(writeSite(small, foreign), /did not make/);
    assert.equal(await readFile(join(foreign, 'notes.txt'), 'utf8'), 'keep');
    assert.deepEqual((await readdir(dir)).sort(), ['mine', 'site']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('the local server answers pages, redirects, errors and nothing outside the site', async () => {
  const server = serveSite(files, base);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  try {
    const { port } = server.address() as { port: number };
    const get = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual', ...init });
    const page = await get(`${base}explore/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type') as string, /^text\/html/);
    assert.equal((await get('/')).headers.get('location'), base);
    assert.equal((await get(`${base}explore`)).headers.get('location'), `${base}explore/`);
    for (const path of [`${base}nope/`, `${base}..%2f..%2fpackage.json`, '/etc/passwd']) {
      const lost = await get(path);
      assert.equal(lost.status, 404, path);
      assert.match(await lost.text(), /There is no page here/);
    }
    assert.equal((await get(base, { method: 'POST' })).status, 405);
    assert.equal((await get(`${base}%zz`)).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
});

test('the commands page lists what the program offers', () => {
  const run = spawnSync(process.execPath, [join(ROOT, 'src', 'cli.ts'), '--help'], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const names = COMMANDS.flatMap(([, items]) => items.map(([name]) => name));
  for (const name of names) assert.match(run.stdout, new RegExp(`(?:^  |dbg-skills )${name}\\b`, 'm'), name);
  const offered = [...run.stdout.matchAll(/^  ([a-z]+)(?= |$)/gm), ...run.stdout.matchAll(/dbg-skills ([a-z]+)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(offered)].sort(), [...names].sort());
  assert.ok(pages.some((page) => page.path === 'docs/cli/'));
});

test('the distinct count is shown only when duplicates.json belongs to the snapshot', async () => {
  const catalog = readCatalog(await readFile(join(ROOT, 'site', 'catalog.json'), 'utf8'));
  const [first, second] = catalog.skills;
  const file = (overrides: object) => JSON.stringify({ schemaVersion: 'dbg.catalog-duplicates/v1', skills: catalog.skills.length, distinct: catalog.skills.length - 1, groups: [{ digest: 'sha256:0', main: first.id, copies: [first.id, second.id] }], ...overrides });
  assert.equal(readDistinct(null, catalog), null, 'no file, no claim');
  assert.equal(readDistinct('not json', catalog), null);
  assert.equal(readDistinct(file({ schemaVersion: 'other' }), catalog), null);
  assert.equal(readDistinct(file({ skills: catalog.skills.length + 1 }), catalog), null, 'a file from another snapshot');
  assert.equal(readDistinct(file({ distinct: catalog.skills.length }), catalog), null, 'a wrong distinct count');
  assert.equal(readDistinct(file({ groups: [{ digest: 'sha256:0', main: 'github:1:missing', copies: ['github:1:missing'] }] }), catalog), null, 'an unknown skill');
  const distinct = readDistinct(file({}), catalog);
  assert.deepEqual(distinct && { listed: distinct.listed, distinct: distinct.distinct, groups: distinct.groups }, { listed: catalog.skills.length, distinct: catalog.skills.length - 1, groups: 1 });
  assert.equal(distinct?.copies.get(first.id), 1, 'the main copy lists one other location');
  assert.equal(distinct?.copies.get(second.id), -1, 'the other copy is hidden');
});

test('the home page and the topic lists count distinct skills the same way', async () => {
  const { readFile: read } = await import('node:fs/promises');
  const { buildModel, distinctIn, readCatalog, readDistinct } = await import('../site/model.ts');
  const catalog = readCatalog(await read(join(ROOT, 'site', 'catalog.json'), 'utf8'));
  const distinct = readDistinct(await read(join(ROOT, 'site', 'duplicates.json'), 'utf8'), catalog);
  assert.ok(distinct, 'the bundled duplicates file must match the bundled snapshot');
  const model = buildModel(catalog, distinct.copies);
  assert.equal(distinctIn(model, catalog.skills).length, distinct.distinct);
  for (const [, topic] of model.topics) {
    const shown = distinctIn(model, topic.skills).length;
    assert.ok(shown <= topic.skills.length, 'a topic never counts more than its listings');
  }
});

const scanRowMarkup = (row: object, options: object = {}) => String(skillRow(row as never, '/', options as never));

test('a row shows its scan state only once a skill has a complete scan', () => {
  const { rows } = buildModel(syntheticCatalog());
  const [row] = rows;
  const unscanned = { ...row, scan: 'none' };
  const complete = { ...row, scan: 'complete' };

  // Until one listed skill has a complete scan, rows look as they did before.
  assert.doesNotMatch(scanRowMarkup(unscanned), /<dt>Scan<\/dt>/);
  // Once one exists, every row says its state, including "Not scanned".
  assert.match(scanRowMarkup(unscanned, { scanned: true }), /<dt>Scan<\/dt>[\s\S]*Not scanned/);
  // A complete scan is named as nothing blocking, never as safe.
  const shown = scanRowMarkup(complete, { scanned: true });
  assert.match(shown, /Scan finished, nothing blocking/);
  assert.doesNotMatch(shown, />safe</i);
});

test('every skill has exactly one overall state, and the Explore filter agrees with the Passport verdict', () => {
  const catalog = syntheticCatalog();
  const { rows } = buildModel(catalog);
  const counts = new Map<string, number>(OVERALL_STATES.map((state) => [state, 0]));
  for (const row of rows) {
    const found = row.states.filter((state) => OVERALL_STATES.includes(state));
    assert.equal(found.length, 1, `${row.slug} has ${found.length} overall states`);
    counts.set(found[0], (counts.get(found[0]) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  assert.equal(total, rows.length, 'the three counts add up to every distinct skill');
  assert.ok((counts.get('blocked') ?? 0) > 0, 'the fixture has a blocked skill, so Blocked is counted');

  for (const skill of catalog.skills) {
    const scan = scanKey(skill, catalog);
    assert.equal(overallKey(skill, scan), readiness(skill, scan).key, skill.slug);
  }
});

test('a needs-review notice and a blocked notice never share a style', async () => {
  const css = await readFile(join(ROOT, 'site', 'assets', 'site.css'), 'utf8');
  const rule = (name: string) => (css.match(new RegExp(`\\.${name} \\{[^}]*\\}`)) ?? [''])[0];
  const blocked = rule('skill-blocked');
  const review = rule('skill-review');
  assert.ok(blocked.includes('var(--bad)'), 'a blocked notice is red');
  assert.ok(review.includes('var(--amber)'), 'a needs-review notice is amber');
  assert.ok(!review.includes('var(--bad)'), 'red is only for Blocked');
});
