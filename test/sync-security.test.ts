import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applySecurityFile, SECURITY_FILE_SCHEMA } from '../scripts/sync-security.ts';

// A made-up catalog and made-up security files. The real files are tested at the end.
const fixture = await readFile(fileURLToPath(new URL('./fixtures/site/catalog.json', import.meta.url)), 'utf8');
const catalog = JSON.parse(fixture) as {
  skills: Array<{ slug: string; digest: string | null; closureDigest: string | null }>;
};
const [first, second] = catalog.skills;

const counts = { critical: 0, high: 0, medium: 0, low: 0, info: 0, unknown: 0 };
const report = (provider: string, state = 'complete') => ({
  provider,
  providerVersion: '1',
  state,
  decision: 'no-blocking-findings',
  reasons: [],
  counts,
  findings: [],
  suppressed: 0,
  files: { analyzed: 1, total: 1 },
  advisories: 'checked',
  analyzedAt: '2026-12-31T00:00:00Z',
  expiresAt: null,
});

const entry = (listing: { digest: string | null; closureDigest: string | null }, security: unknown[]) => ({
  digest: listing.digest,
  closureDigest: listing.closureDigest,
  security,
});

// The coverage a file must state for these entries, counted the way the file counts it.
function coverage(entries: Array<{ security: Array<{ provider: string; state: string }> }>) {
  const n = catalog.skills.length;
  const state = (provider: string, s: string) =>
    entries.filter((e) => e.security.some((r) => r.provider === provider && r.state === s)).length;
  const providers = ['dbg-static', 'skillspector'];
  const byProvider: Record<string, Record<string, { listings: number }>> = {};
  for (const provider of providers) {
    byProvider[provider] = {};
    const fin = (s: string) => state(provider, s);
    const notRun = n - entries.filter((e) => e.security.some((r) => r.provider === provider)).length;
    byProvider[provider] = {
      complete: { listings: fin('complete') },
      partial: { listings: fin('partial') },
      failed: { listings: fin('failed') },
      unavailable: { listings: fin('unavailable') },
      'not-run': { listings: notRun },
    };
  }
  return {
    listings: n,
    securityComplete: { listings: state('skillspector', 'complete') },
    builtinComplete: { listings: state('dbg-static', 'complete') },
    byProvider,
  };
}

function file(entries: unknown[], overrides: Record<string, unknown> = {}) {
  const typed = entries as Array<{ security: Array<{ provider: string; state: string }> }>;
  return JSON.stringify({ schemaVersion: SECURITY_FILE_SCHEMA, entries, coverage: coverage(typed), ...overrides });
}

test('a partial file applies only the listings it has; the rest show as not scanned', () => {
  const result = applySecurityFile(fixture, file([entry(first, [report('dbg-static')])]));
  assert.equal(result.applied, 1);
  assert.equal(result.notScanned, catalog.skills.length - 1);
  const out = JSON.parse(result.catalogText) as { skills: Array<{ slug: string; security: unknown[] }> };
  assert.equal(out.skills.find((skill) => skill.slug === first.slug)?.security.length, 1);
  assert.equal(out.skills.find((skill) => skill.slug === second.slug)?.security.length, 0);
});

test('a listing with only built-in checks is counted as built-in complete, not SkillSpector complete', () => {
  const result = applySecurityFile(fixture, file([entry(first, [report('dbg-static')])]));
  const out = JSON.parse(result.catalogText) as { counts: { securityComplete: number; builtinComplete: number } };
  assert.equal(out.counts.builtinComplete, 1);
  assert.equal(out.counts.securityComplete, 0);
});

test('refuses a file whose stated counts do not match its entries', () => {
  const tampered = { ...JSON.parse(file([entry(first, [report('dbg-static')])])) };
  tampered.coverage.builtinComplete.listings = 5;
  assert.throws(
    () => applySecurityFile(fixture, JSON.stringify(tampered)),
    /do not match its entries[\s\S]*builtinComplete/,
  );
});

test('refuses an entry that matches no listing, so a file made for another catalog fails', () => {
  const other = entry(first, [report('dbg-static')]);
  other.digest = 'sha256:not-in-this-catalog';
  assert.throws(() => applySecurityFile(fixture, file([other])), /made for another catalog/);
});

test('refuses a file for another schema', () => {
  assert.throws(() => applySecurityFile(fixture, file([], { schemaVersion: 'dbg.catalog-security/v0' })), /must use/);
});

test('evidence for another version of a skill is not shown for this one', () => {
  const stale = { ...entry(first, [report('dbg-static')]), digest: 'sha256:other-version' };
  assert.throws(() => applySecurityFile(fixture, file([stale])), /made for another catalog/);
});

test('refuses an entry without a digest pair', () => {
  const none = { digest: null, closureDigest: null, security: [] };
  assert.throws(() => applySecurityFile(fixture, file([none])), /no digest pair/);
});

test('the real snapshot and the real security file tie together and give the stated counts', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const site = await readFile(`${root}site/catalog.json`, 'utf8');
  const security = await readFile(`${root}catalog/security.json`, 'utf8');
  const result = applySecurityFile(site, security);
  assert.equal(result.applied, 560);
  assert.equal(result.notScanned, 19);
  // The counts stored in catalog/catalog.json (main's file, copied here) must equal the counts
  // that the sync recomputes from the entries. Comparing the stored ones catches a stale file.
  const out = JSON.parse(result.catalogText) as { counts: { securityComplete: number; builtinComplete: number } };
  const stored = JSON.parse(await readFile(`${root}catalog/catalog.json`, 'utf8')) as {
    counts: { securityComplete: number; builtinComplete: number };
  };
  assert.equal(stored.counts.securityComplete, out.counts.securityComplete);
  assert.equal(stored.counts.builtinComplete, out.counts.builtinComplete);
  // The audit totals for the refresh in main 2a001a4 (PR 141): 425 complete, 121 partial, 14 failed, 19 not run.
  assert.equal(out.counts.securityComplete, 425);
  assert.equal(out.counts.builtinComplete, 536);
});

// The built Security page lists every state with its count. Each count must match the number of listings in that state
// under the shared classifier, and the states must add up to every listing.
test('the built Security page states add up to every listing, and match the classifier', async () => {
  const { buildSite } = await import('../site/build.ts');
  const { readCatalog, scanKey } = await import('../site/model.ts');
  const { SCAN } = await import('../site/client/words.js');
  const root = fileURLToPath(new URL('..', import.meta.url));
  const siteText = await readFile(`${root}site/catalog.json`, 'utf8');
  const duplicates = await readFile(`${root}site/duplicates.json`, 'utf8');
  const built = await buildSite({ catalog: siteText, duplicates, notices: 'Notices', base: '/b/' });
  const page = new TextDecoder().decode(built.files.get('security/index.html'));
  const rows = [...page.matchAll(/scan=([a-z-]+)">([^<]+)<\/a><\/td><td>(\d+)<\/td>/g)].map((m) => ({
    key: m[1],
    label: m[2],
    listings: Number(m[3]),
  }));
  assert.ok(rows.length > 0, 'the Security page has scan-state rows');
  const snapshot = readCatalog(siteText);
  const expected = new Map<string, number>();
  for (const skill of snapshot.skills)
    expected.set(scanKey(skill, snapshot), (expected.get(scanKey(skill, snapshot)) ?? 0) + 1);
  for (const row of rows) {
    assert.equal(row.label, SCAN[row.key as keyof typeof SCAN].label, `${row.key} is labelled from the shared table`);
    assert.equal(row.listings, expected.get(row.key) ?? 0, `${row.key} count on the page matches the classifier`);
  }
  assert.equal(
    rows.reduce((sum, row) => sum + row.listings, 0),
    snapshot.skills.length,
  );
});

test('refuses an unknown provider, and an unknown field in a report', () => {
  const unknownProvider = entry(first, [{ ...report('dbg-static'), provider: 'other-scanner' }]);
  assert.throws(() => applySecurityFile(fixture, file([unknownProvider])), /provider is not one of the known values/);
  const extraField = entry(first, [{ ...report('dbg-static'), raw: 'copied' }]);
  assert.throws(() => applySecurityFile(fixture, file([extraField])), /unknown field "raw"/);
});

test('refuses a complete report with no analysis date or no counts', () => {
  const noDate = { ...report('skillspector'), analyzedAt: null };
  assert.throws(() => applySecurityFile(fixture, file([entry(first, [noDate])])), /no analysis date or counts/);
  const { counts: _counts, ...noCounts } = report('skillspector');
  assert.throws(
    () => applySecurityFile(fixture, file([entry(first, [noCounts])])),
    /no counts|unknown|not an object|missing/,
  );
});

test('refuses text that is too long', () => {
  const long = { ...report('dbg-static'), reasons: ['x'.repeat(301)] };
  assert.throws(() => applySecurityFile(fixture, file([entry(first, [long])])), /at most 300 characters/);
});

const finding = (overrides: Record<string, unknown>) => ({
  rule: 'TR2',
  category: null,
  severity: 'high',
  path: 'SKILL.md',
  line: 3,
  message: 'Rule TR2 matched. The matched text is not published.',
  ...overrides,
});
const withFinding = (item: Record<string, unknown>) => entry(first, [{ ...report('skillspector'), findings: [item] }]);

test('a finding with DBG fixed text for a published rule is kept, and its upstream text is not', () => {
  const result = applySecurityFile(
    fixture,
    file([withFinding(finding({ message: 'Rule TR2 matched. The matched text is not published.' }))]),
  );
  assert.match(result.catalogText, /"rule": "TR2"/);
  assert.doesNotMatch(result.catalogText, /Shadow Command Trigger/);
});

test('refuses a finding whose message is not DBG fixed text for its rule', () => {
  assert.throws(
    () =>
      applySecurityFile(
        fixture,
        file([withFinding(finding({ message: "Shadow Command Trigger: description clause 'x'" }))]),
      ),
    /not DBG's fixed text/,
  );
});

test('refuses a finding whose rule is not published for its provider', () => {
  assert.throws(
    () => applySecurityFile(fixture, file([withFinding(finding({ rule: 'not a rule!' }))])),
    /not a published rule/,
  );
});

test('refuses a finding whose category is not published', () => {
  assert.throws(
    () => applySecurityFile(fixture, file([withFinding(finding({ category: 'Made Up Category' }))])),
    /not a published category/,
  );
});

test('refuses a finding whose path is long, traversing or odd', () => {
  assert.throws(
    () => applySecurityFile(fixture, file([withFinding(finding({ path: '../../etc/passwd' }))])),
    /short, plain relative path/,
  );
  assert.throws(
    () => applySecurityFile(fixture, file([withFinding(finding({ path: `${'a/'.repeat(120)}x.md` }))])),
    /short, plain relative path/,
  );
});

test('refuses a reason that DBG did not write', () => {
  const odd = { ...report('dbg-static'), reasons: ['A sentence that a skill wrote itself.'] };
  assert.throws(() => applySecurityFile(fixture, file([entry(first, [odd])])), /not one of the fixed DBG reasons/);
});

// v2: the same entries, with the snapshot digest of the listing pairs, the run and the provider versions.
const { coverageOf: coverageV2, snapshotDigestOf } = await import('../src/catalog/security-v2.ts');
const pairsOf = () =>
  catalog.skills.map((listing) => ({ digest: listing.digest as string, closureDigest: listing.closureDigest }));
const run = (listings: number) => ({
  listings,
  scanned: 1,
  reused: 0,
  timedOut: 0,
  blocked: 0,
  notRun: listings - 1,
  outOfDate: 0,
  newFindings: null,
});
function v2File(entries: unknown[], overrides: Record<string, unknown> = {}) {
  const typed = entries as Array<{
    digest: string;
    closureDigest: string;
    security: Array<{ provider: string; state: string }>;
  }>;
  const file = {
    schemaVersion: 'dbg.catalog-security/v2',
    generatedAt: '2027-01-01T00:00:00.000Z',
    scanner: { name: 'dbg-security-scan', version: '1.0.0' },
    snapshot: { digest: snapshotDigestOf(pairsOf()), takenAt: null, sourcesDigest: null },
    providers: [
      { name: 'dbg-static', version: '1.0.0-rc.1', rules: '1', config: `sha256:${'3'.repeat(64)}`, policy: 1 },
    ],
    changes: {
      previous: null,
      reason: 'no previous snapshot',
      added: null,
      updated: null,
      removed: null,
      newlyFound: null,
      expired: null,
    },
    entries,
    coverage: coverageV2(typed),
    run: run(catalog.skills.length),
    ...overrides,
  };
  return JSON.stringify(file);
}

test('accepts a v2 file whose snapshot digest matches the listings, and returns its run details', () => {
  const result = applySecurityFile(fixture, v2File([entry(first, [report('dbg-static')])]));
  assert.equal(result.applied, 1);
  assert.equal(result.securityRun.schemaVersion, 'dbg.catalog-security/v2');
  assert.equal(result.securityRun.generatedAt, '2027-01-01T00:00:00.000Z');
  assert.equal(result.securityRun.run?.scanned, 1);
  assert.deepEqual(result.securityRun.providers, [{ name: 'dbg-static', version: '1.0.0-rc.1' }]);
  assert.match(result.catalogText, /"securityRun"/);
});

test('a v1 file gives no run details, so each field is null for the page to show as unavailable', () => {
  const result = applySecurityFile(fixture, file([entry(first, [report('dbg-static')])]));
  assert.equal(result.securityRun.schemaVersion, SECURITY_FILE_SCHEMA);
  assert.equal(result.securityRun.generatedAt, null);
  assert.equal(result.securityRun.run, null);
  assert.equal(result.securityRun.providers, null);
});

test('refuses a v2 file made for another catalog snapshot', () => {
  assert.throws(
    () =>
      applySecurityFile(
        fixture,
        v2File([entry(first, [report('dbg-static')])], {
          snapshot: { digest: `sha256:${'f'.repeat(64)}`, takenAt: null, sourcesDigest: null },
        }),
      ),
    /another catalog snapshot/,
  );
});

test('refuses a v2 run whose listing count is not this catalog', () => {
  assert.throws(
    () => applySecurityFile(fixture, v2File([entry(first, [report('dbg-static')])], { run: run(999) })),
    /run has 999 listings/,
  );
});

test('refuses a v2 file with an unknown field, which the v2 validator owns', () => {
  assert.throws(
    () => applySecurityFile(fixture, v2File([entry(first, [report('dbg-static')])], { extra: 1 })),
    /unknown field extra/,
  );
});

test('refuses a v2 file whose provider counts do not match its entries', () => {
  const good = JSON.parse(v2File([entry(first, [report('dbg-static')])]));
  good.coverage.providers['dbg-static'].complete = 5;
  assert.throws(() => applySecurityFile(fixture, JSON.stringify(good)), /coverage that does not match its entries/);
});

test('refuses a schema that is neither v1 nor v2', () => {
  assert.throws(
    () => applySecurityFile(fixture, file([], { schemaVersion: 'dbg.catalog-security/v3' })),
    /must use dbg.catalog-security\/v1 or dbg.catalog-security\/v2/,
  );
});
