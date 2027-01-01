import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readSecurityReports, seedCatalog } from '../scripts/build-catalog.ts';
import { syntheticCatalog } from '../scripts/make-synthetic-catalog.ts';
import { exportCatalog, type ExportOptions } from '../src/catalog/export.ts';
import { identityOf, type Identity, parseSecurityReport } from '../src/catalog/security.ts';
import type { Catalog, CatalogSkill } from '../src/catalog/types.ts';
import {
  LIMITS,
  parseCatalog,
  readCatalog,
  serializeCatalog,
  validateCatalog,
  writeCatalog,
} from '../src/catalog/validate.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { Registry } from '../src/registry/store.ts';
import { ANCESTRY_SCHEMA_VERSION, REVIEW_SCHEMA_VERSION, type AncestryEvidence } from '../src/registry/types.ts';
import { sha256Hex } from '../src/scanner/hash.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { Recipe, ScanResult } from '../src/scanner/types.ts';
import { SECURITY_SCHEMA_VERSION, type SecurityReport } from '../src/security/types.ts';

const ID = 5150;
const SOURCE = `github:${ID}`;
const ALIAS = 'Fixture/Kit';
const CHECKED = '2026-12-30T06:00:00Z';
const NOW = Date.parse('2026-12-31T06:00:00Z');

const dirs: string[] = [];
after(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
});

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-catalog-test-'));
  dirs.push(dir);
  return dir;
}

const skillText = (name: string, description: string, body = 'Do the work.') =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
const filesFrom = (texts: Record<string, string>) =>
  new Map(Object.entries(texts).map(([path, text]) => [path, textBytes(text)]));

const FILES = {
  'skills/alpha/SKILL.md': skillText('alpha', 'Test a parser.'),
  'skills/beta/SKILL.md': skillText('beta', 'Deploy a worker.'),
};

/** A registry over one fixture repository. `add` records the next commit of `main`. */
async function history(id = ID, fullName = ALIAS) {
  const registry = await Registry.open(await folder(), { write: true });
  let last: string | null = null;
  const provider = new FixtureProvider({ id, fullName });
  const [owner, name] = fullName.split('/');
  const add = async (
    texts: Record<string, string>,
    options: { truncated?: boolean; recipe?: Recipe; ancestry?: boolean } = {},
  ): Promise<ScanResult> => {
    const commit = provider.addCommit({
      files: filesFrom(texts),
      committedAt: '2026-12-01T00:00:00Z',
      parents: last ? [last] : [],
      truncated: options.truncated,
    });
    provider.setBranch('main', commit);
    const scan = await scanRepository({ provider, repository: fullName, ref: 'main', recipe: options.recipe ?? null });
    const ancestry: AncestryEvidence | null =
      last === null || options.ancestry === false
        ? null
        : {
            schemaVersion: ANCESTRY_SCHEMA_VERSION,
            source: `github:${id}`,
            ...(await provider.compareCommits({ owner, name }, last, commit)),
            via: 'fixture',
          };
    await registry.ingestScan(scan, { ancestry });
    if (!options.truncated) last = commit;
    return scan;
  };
  return { registry, provider, add };
}

const checked = (options: ExportOptions = {}): ExportOptions => ({
  checks: new Map([[SOURCE, { checkedAt: CHECKED, stars: 7 }]]),
  asOf: NOW,
  ...options,
});
const bySlug = (catalog: Catalog, slug: string) => catalog.skills.find((skill) => skill.slug === slug) as CatalogSkill;

/** The build passes the configuration each provider runs with. Here it is the one the reports were made with. */
function withCurrent(security: SecurityReport[]): ExportOptions {
  const currentFor = (pair: { digest: string | null; closureDigest: string | null }) => {
    const map = new Map<string, Identity>();
    for (const item of security)
      if (item.subject.skillDigest === pair.digest && item.subject.closureDigest === pair.closureDigest)
        map.set(item.provider.name, identityOf(item));
    return map.size > 0 ? map : undefined;
  };
  return { security, currentFor };
}

function report(skill: CatalogSkill, changes: Partial<SecurityReport> = {}): SecurityReport {
  return {
    schemaVersion: SECURITY_SCHEMA_VERSION,
    id: `sha256:${sha256Hex(skill.id)}`,
    provider: { name: 'dbg-static', version: '1.0.0', rules: null, config: '0'.repeat(64), usedModel: false },
    subject: {
      source: SOURCE,
      alias: ALIAS,
      commit: skill.revision.commit,
      skill: skill.id,
      skillDigest: skill.digest,
      closureDigest: skill.closureDigest,
    },
    scope: { skills: [skill.id], files: 1, bytes: 10, analyzed: 1, omitted: [] },
    state: 'complete',
    reasons: [],
    findings: [],
    suppressed: [],
    advisories: { state: 'not-checked', mode: null, snapshot: null },
    upstream: { recommendation: 'SAFE', score: 0 },
    policy: { version: 1, decision: 'no-blocking-findings', reasons: [] },
    time: { startedAt: CHECKED, finishedAt: CHECKED, expiresAt: null },
    ...changes,
  };
}

// ---------------------------------------------------------------------------

test('the bundled seed exports the same bytes twice, and they survive a round trip', async () => {
  const first = serializeCatalog(await seedCatalog());
  assert.equal(serializeCatalog(await seedCatalog()), first);
  const catalog = parseCatalog(first);
  assert.equal(serializeCatalog(catalog), first);
  assert.equal(catalog.counts.sources, 3);
  assert.equal(catalog.checked, null);
  assert.ok(
    catalog.sources.every((source) => source.freshness === 'unknown' && source.stars === null),
    'nothing is called fresh without a recorded check',
  );
  assert.ok(catalog.skills.every((skill) => skill.hosts.every((host) => host.evidence === 'untested')));
});

test('the order in which sources are recorded does not change the lists', async () => {
  const build = async (order: number[]) => {
    const registry = await Registry.open(await folder(), { write: true });
    for (const id of order) {
      const provider = new FixtureProvider({ id, fullName: `owner/repo-${id}` });
      provider.setBranch('main', provider.addCommit({ files: filesFrom(FILES), committedAt: '2026-12-01T00:00:00Z' }));
      await registry.ingestScan(await scanRepository({ provider, repository: `owner/repo-${id}`, ref: 'main' }));
    }
    const { sources, skills, packs } = exportCatalog(registry);
    return JSON.stringify({ sources, skills, packs });
  };
  assert.equal(await build([1, 2, 3]), await build([3, 1, 2]));
});

test('synthetic data says so, and shows partial and unchecked sources', async () => {
  const catalog = await syntheticCatalog(800);
  assert.equal(catalog.data, 'synthetic');
  assert.deepEqual(new Set(catalog.sources.map((source) => source.freshness)), new Set(['fresh', 'stale', 'unknown']));
  assert.ok(catalog.counts.completeScans < catalog.counts.skills);
  assert.equal(serializeCatalog(await syntheticCatalog(800)), serializeCatalog(catalog));
});

test('a damaged snapshot is refused', async () => {
  const good = await seedCatalog();
  assert.doesNotThrow(() => validateCatalog(structuredClone(good)));
  // A test damages a copy of the file in ways the type does not allow, so the parameter is left untyped.
  // biome-ignore lint/suspicious/noExplicitAny: see the comment above
  const damage: Array<[string, (catalog: any) => void]> = [
    [
      'missing field',
      (c) => {
        delete c.skills[0].license;
      },
    ],
    [
      'extra field',
      (c) => {
        c.skills[0].safe = true;
      },
    ],
    [
      'other version',
      (c) => {
        c.schemaVersion = 'dbg.catalog/v2';
      },
    ],
    [
      'wrong total',
      (c) => {
        c.counts.skills += 1;
      },
    ],
    [
      'wrong count of a source',
      (c) => {
        c.sources[0].skills += 1;
      },
    ],
    [
      'skill dropped',
      (c) => {
        c.skills.pop();
      },
    ],
    [
      'same skill twice',
      (c) => {
        c.skills.splice(1, 0, c.skills[0]);
      },
    ],
    [
      'wrong order',
      (c) => {
        c.skills.reverse();
      },
    ],
    [
      'short commit',
      (c) => {
        c.skills[0].revision.commit = 'abc';
      },
    ],
    [
      'link to another site',
      (c) => {
        c.skills[0].sourceUrl = 'https://example.com/';
      },
    ],
    [
      'script link',
      (c) => {
        c.sources[0].url = 'javascript:alert(1)';
      },
    ],
    [
      'link to another repository',
      (c) => {
        c.skills[0].sourceUrl = 'https://github.com/other/repo';
      },
    ],
    [
      'slug that climbs',
      (c) => {
        c.skills[0].slug = '../../etc';
      },
    ],
    [
      'long text',
      (c) => {
        c.skills[0].description = 'x'.repeat(LIMITS.text + 1);
      },
    ],
    [
      'hidden character',
      (c) => {
        c.skills[0].description = 'a\u202eb';
      },
    ],
    [
      'fresh without a check',
      (c) => {
        c.sources[0].freshness = 'fresh';
      },
    ],
    [
      'gaps on a complete scan',
      (c) => {
        c.sources[0].revision.gaps = ['x'];
      },
    ],
    [
      'unknown required skill',
      (c) => {
        c.skills[0].dependency.requires = [{ skill: 'github:1:x', name: 'x', reason: 'x' }];
      },
    ],
    [
      'blocked without a reason',
      (c) => {
        c.skills[0].dependency.status = 'blocked';
        c.skills[0].attention = [];
      },
    ],
    [
      'unknown source',
      (c) => {
        c.skills[0].source = 'github:1';
      },
    ],
    [
      'list instead of an object',
      (c) => {
        c.skills[0] = [];
      },
    ],
    [
      'prototype key',
      (c) => {
        c.skills[0].files = [JSON.parse('{"path":"a","size":1,"sha256":null,"executable":false,"__proto__":{}}')];
      },
    ],
  ];
  for (const [name, change] of damage) {
    const copy = structuredClone(good);
    change(copy);
    assert.throws(() => validateCatalog(copy), { code: 'invalid-input' }, name);
  }
  for (const text of ['', '{', 'null', '[]', '1'])
    assert.throws(() => parseCatalog(text), { code: 'invalid-input' }, text);
});

test('the last good snapshot stays when a build fails', async () => {
  const dir = await folder();
  const file = join(dir, 'site', 'catalog.json');
  const good = await seedCatalog();
  const json = await writeCatalog(file, good);
  const bad = structuredClone(good);
  bad.counts.skills += 1;
  await assert.rejects(writeCatalog(file, bad), { code: 'invalid-input' });
  assert.equal(await readFile(file, 'utf8'), json);
  assert.deepEqual(await readdir(join(dir, 'site')), ['catalog.json'], 'no temporary file is left');
  assert.deepEqual(await readCatalog(file), good);
});

test('a source that was only read in part is never current or fresh', async () => {
  const { registry, add } = await history();
  await add(FILES, { truncated: true });
  const catalog = exportCatalog(registry, checked());
  assert.equal(catalog.sources[0].freshness, 'stale');
  assert.equal(catalog.counts.completeScans, 0);
  assert.ok(catalog.skills.length > 0);
  for (const skill of catalog.skills) {
    assert.notEqual(skill.versionState, 'current');
    assert.equal(skill.revision.coverage, 'partial');
    assert.ok(skill.revision.gaps.length > 0);
    assert.ok(skill.attention.some((text) => text.includes('could not read all')));
    assert.ok(skill.versions.every((version) => !version.current));
  }
});

test('a partial scan after a good one leaves the good one shown, as stale', async () => {
  const { registry, add } = await history();
  const good = await add(FILES);
  assert.equal(exportCatalog(registry, checked()).sources[0].freshness, 'fresh');
  await add({ ...FILES, 'skills/gamma/SKILL.md': skillText('gamma', 'New.') }, { truncated: true });
  const catalog = exportCatalog(registry, checked());
  assert.equal(catalog.sources[0].revision.commit, good.revision.commit);
  assert.equal(catalog.sources[0].freshness, 'stale');
  assert.equal(catalog.changes[0].type, 'held');
  assert.ok(catalog.skills.every((skill) => skill.revision.coverage === 'complete'));
});

test('freshness follows the recorded check', async () => {
  const { registry, add } = await history();
  await add(FILES);
  const freshness = (options: ExportOptions) => exportCatalog(registry, options).sources[0].freshness;
  assert.equal(freshness(checked()), 'fresh');
  assert.equal(freshness(checked({ asOf: null })), 'unknown');
  assert.equal(freshness({ asOf: NOW }), 'unknown');
  assert.equal(freshness(checked({ asOf: NOW + 30 * 24 * 3_600_000 })), 'stale');
  const catalog = exportCatalog(registry, checked());
  assert.equal(catalog.sources[0].stars, 7);
  assert.deepEqual(catalog.checked, { oldest: CHECKED, newest: CHECKED });
});

test('a withdrawn source is gone, and only its number is left in the changes', async () => {
  const { registry, add } = await history();
  await add(FILES);
  await registry.setWithdrawn(SOURCE, true, 'The publisher asked. private-note');
  const catalog = exportCatalog(registry, checked());
  assert.deepEqual([catalog.sources, catalog.skills, catalog.packs], [[], [], []]);
  assert.deepEqual(
    catalog.changes.map((change) => change.type),
    ['withdrawn'],
  );
  const json = serializeCatalog(catalog);
  for (const hidden of ['Fixture', 'alpha', 'private-note']) assert.ok(!json.includes(hidden), hidden);
  await registry.setWithdrawn(SOURCE, false, 'Back.');
  assert.equal(exportCatalog(registry).skills.length, 2);
});

test('a removed skill keeps its last version and is marked', async () => {
  const { registry, add } = await history();
  const first = await add(FILES);
  await add({ 'skills/alpha/SKILL.md': skillText('alpha', 'Test a parser.', 'Changed.') });
  const catalog = exportCatalog(registry);
  const beta = bySlug(catalog, 'fixture/kit/beta');
  assert.equal(beta.versionState, 'removed-upstream');
  assert.equal(beta.revision.commit, first.revision.commit);
  assert.ok(beta.attention[0].includes('removed'));
  assert.ok(beta.versions.every((version) => !version.current));
  const alpha = bySlug(catalog, 'fixture/kit/alpha');
  assert.deepEqual(
    alpha.versions.map((version) => version.current),
    [false, true],
  );
  assert.deepEqual(alpha.versions[1].changes?.files.changed, ['skills/alpha/SKILL.md']);
  assert.deepEqual(
    catalog.changes.map((change) => change.type),
    ['version-changed', 'skill-removed', 'source-added'],
  );
});

test('a renamed repository keeps its ids and gets its new address', async () => {
  const { registry, add } = await history();
  await add(FILES);
  const before = exportCatalog(registry);
  const provider = new FixtureProvider({ id: ID, fullName: 'New-Owner/Kit2' });
  provider.setBranch('main', provider.addCommit({ files: filesFrom(FILES), committedAt: '2026-12-01T00:00:00Z' }));
  await registry.ingestScan(await scanRepository({ provider, repository: 'New-Owner/Kit2', ref: 'main' }));
  const catalog = exportCatalog(registry);
  assert.deepEqual(
    catalog.skills.map((skill) => skill.id),
    before.skills.map((skill) => skill.id),
  );
  assert.deepEqual(
    catalog.sources.map((source) => [source.id, source.alias, source.slug]),
    [[SOURCE, 'New-Owner/Kit2', 'new-owner/kit2']],
  );
  assert.ok(
    catalog.skills.every(
      (skill) =>
        skill.slug.startsWith('new-owner/kit2/') &&
        skill.sourceUrl.startsWith('https://github.com/New-Owner/Kit2/tree/'),
    ),
  );
});

test('skills with one name get separate addresses', async () => {
  const { registry, add } = await history();
  await add({
    'one/tool/SKILL.md': skillText('Same Name', 'First.'),
    'two/tool/SKILL.md': skillText('same-name', 'Second.'),
    'other/SKILL.md': skillText('other', 'Third.'),
  });
  assert.deepEqual(
    exportCatalog(registry).skills.map((skill) => skill.slug),
    ['fixture/kit/one/tool', 'fixture/kit/other', 'fixture/kit/two/tool'],
  );
});

test('folders that would share an address get a part of the id hash', async () => {
  const { registry, add } = await history();
  await add({
    'a b/tool/SKILL.md': skillText('tool', 'First.'),
    'a-b/tool/SKILL.md': skillText('tool', 'Second.'),
  });
  const slugs = exportCatalog(registry).skills.map((skill) => skill.slug);
  assert.equal(new Set(slugs).size, 2);
  for (const slug of slugs) assert.match(slug, /^fixture\/kit\/tool-[0-9a-f]{12}$/);
});

test('hostile names, descriptions and paths stay bounded text', async () => {
  const { registry, add } = await history();
  await add({
    'skills/x/SKILL.md': skillText(
      '"<img src=x onerror=alert(1)>"',
      `"</script><script>alert(1)</script> \u202e hidden \u200b ${'long '.repeat(300)}"`,
    ),
    'skills/y/SKILL.md': skillText('"../../../etc/passwd"', 'Climbs.'),
    'skills/日本語/SKILL.md': skillText('"日本語"', 'Not Latin.'),
    [`skills/${'n'.repeat(150)}/SKILL.md`]: skillText('long', 'Long name.'),
    'skills/odd #% name/SKILL.md': skillText('odd', 'Odd folder.'),
  });
  const catalog = exportCatalog(registry);
  assert.equal(catalog.skills.length, 5);
  for (const skill of catalog.skills) {
    assert.match(skill.slug, /^fixture\/kit(\/[a-z0-9_][a-z0-9._-]*)+$/);
    assert.ok(!skill.slug.split('/').includes('..'));
    assert.ok((skill.description ?? '').length <= LIMITS.text);
    assert.doesNotMatch(skill.description ?? '', /[\u202e\u200b]/);
    assert.equal(new URL(skill.sourceUrl).origin, 'https://github.com');
    assert.doesNotMatch(skill.sourceUrl, /[#?<>" ]/);
  }
});

test('nothing in the snapshot quotes the body of a skill', async () => {
  const { registry, add } = await history();
  await add({
    ...FILES,
    'skills/alpha/SKILL.md': skillText('alpha', 'Test a parser.', 'SECRET-BODY-LINE then use `beta`.'),
  });
  assert.ok(!serializeCatalog(exportCatalog(registry)).includes('SECRET-BODY-LINE'));
});

test('a skill that is left out is named nowhere as a link, and its dependents say so', async () => {
  const { registry, add } = await history();
  const texts = { ...FILES, 'skills/alpha/SKILL.md': skillText('alpha', 'Test a parser.', 'Then use `beta`.') };
  const recipe: Recipe = {
    schemaVersion: 'dbg.recipe/v1',
    id: 'kit',
    reviewedBy: 'tester',
    source: { repositoryId: ID },
    edges: [
      { from: 'skills/alpha', to: 'skills/beta', type: 'requires', scope: 'same-commit', note: 'It hands over.' },
    ],
  };
  await add(texts, { recipe });
  const beta = `${SOURCE}:skills/beta`;
  assert.deepEqual(
    exportCatalog(registry).skills[0].dependency.requires.map((item) => item.skill),
    [beta],
  );
  const catalog = exportCatalog(registry, { omit: new Set([beta]) });
  assert.deepEqual(
    catalog.skills.map((skill) => skill.name),
    ['alpha'],
  );
  assert.deepEqual(catalog.skills[0].dependency.requires, []);
  assert.ok(catalog.skills[0].attention.some((text) => text.includes('"beta"') && text.includes('leaves out')));
  assert.ok(catalog.changes.every((change) => !change.skills.includes(beta)));
});

test('a security report counts only for the same digest and closure', async () => {
  const { registry, add } = await history();
  await add(FILES);
  const alpha = bySlug(exportCatalog(registry), 'fixture/kit/alpha');
  const other = `sha256:${'1'.repeat(64)}`;
  const shown = (...security: SecurityReport[]) => exportCatalog(registry, withCurrent(security));

  assert.equal(shown(report(alpha)).counts.builtinComplete, 1);
  assert.equal(
    shown(report(alpha, { subject: { ...report(alpha).subject, skillDigest: other } })).counts.builtinComplete,
    0,
  );
  assert.equal(
    shown(report(alpha, { subject: { ...report(alpha).subject, closureDigest: other } })).counts.builtinComplete,
    0,
  );
  assert.equal(
    shown(report(alpha, { subject: { ...report(alpha).subject, closureDigest: null } })).counts.builtinComplete,
    0,
  );

  const skillspector = report(alpha, {
    provider: { name: 'skillspector', version: '2.14.0', rules: null, config: '0'.repeat(64), usedModel: false },
  });
  assert.equal(shown(skillspector).counts.securityComplete, 1, 'the headline counts SkillSpector only');
  assert.equal(shown(skillspector).counts.builtinComplete, 0, 'a SkillSpector report is not a built-in one');

  const failed = report(alpha, {
    state: 'failed',
    reasons: [{ code: 'x', message: 'It stopped.' }],
    policy: { version: 1, decision: 'needs-review', reasons: [] },
    time: { startedAt: CHECKED, finishedAt: '2026-12-30T07:00:00Z', expiresAt: null },
  });
  const latest = shown(failed, report(alpha));
  assert.equal(
    latest.counts.builtinComplete,
    1,
    'a later failure that agrees does not replace the complete report; it asks for a rescan',
  );
  assert.equal(bySlug(latest, alpha.slug).security[0].state, 'complete');
});

test('security reports are refused without the current configuration of each provider', async () => {
  const { registry, add } = await history();
  await add(FILES);
  const alpha = bySlug(exportCatalog(registry), 'fixture/kit/alpha');
  assert.throws(() => exportCatalog(registry, { security: [report(alpha)] }), /current configuration/);
  assert.equal(exportCatalog(registry, withCurrent([report(alpha)])).counts.builtinComplete, 1);
});

test('findings are shown without excerpts, and a blocking one needs attention', async () => {
  const { registry, add } = await history();
  await add(FILES);
  const alpha = bySlug(exportCatalog(registry), 'fixture/kit/alpha');
  const finding = {
    rule: 'hidden-comment',
    category: null,
    severity: 'critical' as const,
    path: 'skills/alpha/SKILL.md',
    line: 3,
    message: 'Found \u202e it.',
    excerpt: 'token=SECRET-EXCERPT',
  };
  const catalog = exportCatalog(
    registry,
    withCurrent([
      report(alpha, {
        findings: [{ ...finding, rule: 'hidden-characters', severity: 'low' }, finding],
        suppressed: [{ finding, by: 'provider', reason: 'known' }],
        policy: { version: 1, decision: 'blocked', reasons: ['A critical finding.'] },
      }),
    ]),
  );
  const shown = bySlug(catalog, alpha.slug);
  assert.deepEqual(
    shown.security[0].findings.map((item) => item.rule),
    ['hidden-comment', 'hidden-characters'],
  );
  assert.equal(shown.security[0].suppressed, 1);
  assert.ok(shown.attention.some((text) => text.includes('security check')));
  assert.ok(!serializeCatalog(catalog).includes('SECRET-EXCERPT'));
});

test('a damaged security report stops the build', async () => {
  const { registry, add } = await history();
  await add(FILES);
  const good = report(exportCatalog(registry).skills[0]);
  assert.equal(parseSecurityReport(good), good);
  const bad: unknown[] = [
    null,
    {},
    [],
    { ...good, schemaVersion: 'dbg.security/v2' },
    { ...good, state: 'clean' },
    { ...good, state: 'partial', reasons: [] },
    { ...good, policy: { ...good.policy, decision: 'safe' } },
    { ...good, findings: [null] },
    { ...good, scope: { ...good.scope, files: -1 } },
  ];
  for (const value of bad)
    assert.throws(() => parseSecurityReport(value), { code: 'invalid-input' }, JSON.stringify(value));
  const dir = await folder();
  await writeFile(join(dir, 'a.json'), JSON.stringify(good));
  assert.equal((await readSecurityReports([dir])).length, 1);
  await writeFile(join(dir, 'b.json'), '{');
  await assert.rejects(readSecurityReports([dir]), { code: 'invalid-input' });
});

test('a review counts only for the digest it names', async () => {
  const { registry, add } = await history();
  const scan = await add(FILES);
  const module = scan.modules.find((item) => item.id === `${SOURCE}:skills/alpha`) as ScanResult['modules'][number];
  await registry.recordReview({
    schemaVersion: REVIEW_SCHEMA_VERSION,
    id: 'review-1',
    module: module.id,
    digest: module.digest as string,
    decision: 'rejected',
    reviewedBy: 'tester',
    distribution: 'repo-owned',
    notes: 'No.',
    tryIt: null,
  });
  const rejected = exportCatalog(registry);
  assert.equal(rejected.counts.reviewed, 1);
  assert.ok(bySlug(rejected, 'fixture/kit/alpha').attention.some((text) => text.includes('rejected')));
  await add({ ...FILES, 'skills/alpha/SKILL.md': skillText('alpha', 'Test a parser.', 'New text.') });
  assert.equal(exportCatalog(registry).counts.reviewed, 0);
});
