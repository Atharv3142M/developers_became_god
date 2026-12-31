import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATALOG_SOURCES_VERSION, parseCuratedSources, type CuratedSource, type CuratedSources, type SourceEvidence } from '../scripts/catalog-sources.ts';
import { planRefresh } from '../scripts/catalog-refresh.ts';

const NOW = Date.parse('2026-12-31T12:00:00Z');
const A = 'a'.repeat(40);
const B = 'b'.repeat(40);

function source(over: Partial<CuratedSource> = {}): CuratedSource {
  return { repository: 'owner/repo', id: 42, defaultBranch: 'main', track: 'branch:main', pins: [{ ref: 'refs/heads/main', commit: A }], checked: { at: '2026-12-30T00:00:00Z', stars: 1, run: null }, ...over };
}
const list = (sources: CuratedSource[]): CuratedSources => ({ schemaVersion: CATALOG_SOURCES_VERSION, sources });
const evidence = (repository: string, blob = 'x'.repeat(40)): SourceEvidence => ({ repository, id: 42, commit: A, licenseFiles: [{ path: 'LICENSE', kind: 'license', blob, spdx: 'MIT' }], listed: 1, leftOut: [] });
const run = (over: Partial<Parameters<typeof planRefresh>[0]> = {}) => planRefresh({ previous: list([source()]), next: list([source()]), failures: [], previousEvidence: [evidence('owner/repo')], nextEvidence: [evidence('owner/repo')], now: NOW, staleAfterDays: 14, acceptLicenses: false, ...over });
const decisionOf = (plan: ReturnType<typeof planRefresh>, repository = 'owner/repo') => plan.outcomes.find((outcome) => outcome.repository === repository)?.decision;

test('an unchanged, recently checked source is current and publishable', () => {
  const plan = run();
  assert.equal(decisionOf(plan), 'current');
  assert.equal(plan.publish, true);
});

test('a moved ref is updated', () => {
  const next = list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);
  assert.equal(decisionOf(run({ next })), 'updated');
});

test('a check that failed keeps the last good snapshot for that source', () => {
  const plan = run({ failures: ['owner/repo: GitHub answered 500.'] });
  assert.equal(decisionOf(plan), 'kept');
});

test('changed license files block publishing until they are accepted', () => {
  const nextEvidence = [evidence('owner/repo', 'y'.repeat(40))];
  const blocked = run({ nextEvidence });
  assert.equal(decisionOf(blocked), 'license-review');
  assert.equal(blocked.publish, false);
  assert.equal(run({ nextEvidence, acceptLicenses: true }).publish, true);
});

test('a source that is new to the snapshot needs its license read', () => {
  const plan = run({ previousEvidence: [], nextEvidence: [evidence('owner/repo')] });
  assert.equal(decisionOf(plan), 'license-review');
  assert.equal(plan.publish, false);
});

test('an old check, or no check, is marked stale', () => {
  assert.equal(decisionOf(run({ next: list([source({ checked: { at: '2026-11-01T00:00:00Z', stars: 1, run: null } })]) })), 'stale');
  assert.equal(decisionOf(run({ next: list([source({ checked: null })]) })), 'stale');
});

test('a withdrawn source is withdrawn, and so is one that left the list', () => {
  const withdrawn = source({ withdrawn: { at: '2026-12-31T10:00:00Z', kind: 'publisher-request', reason: 'The owner asked.' } });
  assert.equal(decisionOf(run({ next: list([withdrawn]) })), 'withdrawn');
  const gone = run({ previous: list([source(), source({ repository: 'other/tool', id: 43 })]), previousEvidence: [], nextEvidence: [] });
  assert.equal(decisionOf(gone, 'other/tool'), 'withdrawn');
});

test('withdrawal records are checked when parsed', () => {
  const ok = { at: '2026-12-31T10:00:00Z', kind: 'source-removed' as const, reason: 'Gone.' };
  assert.equal(parseCuratedSources(list([source({ withdrawn: ok })])).sources.length, 1);
  for (const bad of [{ ...ok, kind: 'other' }, { ...ok, reason: '' }, { ...ok, at: 'today' }]) {
    assert.throws(() => parseCuratedSources(list([source({ withdrawn: bad as never })])), { code: 'invalid-input' });
  }
});
