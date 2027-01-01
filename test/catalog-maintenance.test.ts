import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CATALOG_SOURCES_VERSION,
  parseCuratedSources,
  type CuratedSource,
  type CuratedSources,
  type SourceEvidence,
} from '../scripts/catalog-sources.ts';
import { contentChanged, failureLines, maintenancePlan } from '../scripts/catalog-maintenance.ts';

const NOW = Date.parse('2027-01-01T12:00:00Z');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

function source(over: Partial<CuratedSource> = {}): CuratedSource {
  return {
    repository: 'owner/repo',
    id: 42,
    defaultBranch: 'main',
    track: 'branch:main',
    pins: [{ ref: 'refs/heads/main', commit: A }],
    checked: { at: '2027-01-01T00:00:00Z', stars: 1, run: null },
    ...over,
  };
}
const list = (sources: CuratedSource[]): CuratedSources =>
  parseCuratedSources({ schemaVersion: CATALOG_SOURCES_VERSION, sources });
const evidence = (blob = 'x'.repeat(40)): SourceEvidence => ({
  repository: 'owner/repo',
  id: 42,
  commit: A,
  licenseFiles: [{ path: 'LICENSE', kind: 'license', blob, spdx: 'MIT' }],
  listed: 1,
  leftOut: [],
});

function plan(over: Partial<Parameters<typeof maintenancePlan>[0]> = {}) {
  return maintenancePlan({
    previous: list([source()]),
    next: list([source()]),
    previousEvidence: [evidence()],
    nextEvidence: [evidence()],
    failures: [],
    build: 'ok',
    now: NOW,
    ...over,
  });
}

test('an unchanged catalog is not material and may be published', () => {
  const result = plan();
  assert.equal(result.material, false);
  assert.equal(result.publish, true);
  assert.equal(result.counts.current, 1);
});

test('a moved pin is material', () => {
  const next = list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);
  const result = plan({ next });
  assert.equal(result.material, true);
  assert.equal(result.counts.updated, 1);
  assert.equal(result.publish, true);
});

test('a new check time or new stars alone are not material', () => {
  const next = list([source({ checked: { at: '2027-01-01T06:00:00Z', stars: 99, run: null } })]);
  const result = plan({ next });
  assert.equal(result.material, false);
  assert.equal(result.publish, true);
});

test('a failed build never publishes, even when a pin moved', () => {
  const next = list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);
  const result = plan({ next, build: 'failed', nextEvidence: [] });
  assert.equal(result.material, true);
  assert.equal(result.publish, false);
  assert.equal(result.build, 'failed');
});

test('a changed license file waits for a reader and is not published', () => {
  const result = plan({ nextEvidence: [evidence('y'.repeat(40))] });
  assert.equal(result.counts['license-review'], 1);
  assert.equal(result.material, true);
  assert.equal(result.publish, false);
});

test('a failed source check keeps that source and is not material', () => {
  const result = plan({ failures: ['owner/repo: GitHub answered 500.'] });
  assert.equal(result.counts.kept, 1);
  assert.equal(result.material, false);
});

test('a withdrawn source is material', () => {
  const previous = list([source()]);
  const next = list([]);
  const result = plan({ previous, next, previousEvidence: [evidence()], nextEvidence: [] });
  assert.equal(result.counts.withdrawn, 1);
  assert.equal(result.material, true);
});

test('failure lines from check-sources are read without their prefix', () => {
  const text = 'Failed: owner/repo: GitHub answered 500.\nWARNING: something else\nFailed: owner/other: not public.\n';
  assert.deepEqual(failureLines(text), ['owner/repo: GitHub answered 500.', 'owner/other: not public.']);
});

const listing = (digest: string) => ({
  skills: [{ id: 'github:42:skill', digest, closureDigest: 'c'.repeat(8), license: { spdx: 'MIT' } }],
});

test('a moved pin that leaves every skill the same is not material and may be published', () => {
  const next = list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);
  const result = plan({ next, previousCatalog: listing('d'.repeat(8)), nextCatalog: listing('d'.repeat(8)) });
  assert.equal(result.counts.updated, 1);
  assert.equal(result.material, false);
  assert.equal(result.publish, true);
});

test('a moved pin that changes a skill digest is material', () => {
  const next = list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);
  const result = plan({ next, previousCatalog: listing('d'.repeat(8)), nextCatalog: listing('e'.repeat(8)) });
  assert.equal(result.material, true);
  assert.equal(result.publish, true);
});

test('a moved pin is material when the catalogs are not given', () => {
  const next = list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);
  assert.equal(plan({ next }).material, true);
});

test('a skill that is added or removed changes the listing', () => {
  const before = listing('d'.repeat(8));
  const after = { skills: [] };
  assert.equal(contentChanged(before, after), true);
  assert.equal(contentChanged(before, listing('d'.repeat(8))), false);
});
