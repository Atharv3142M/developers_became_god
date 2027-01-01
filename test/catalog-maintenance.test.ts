import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CATALOG_SOURCES_VERSION,
  parseCuratedSources,
  type CuratedSource,
  type CuratedSources,
  type SourceEvidence,
} from '../scripts/catalog-sources.ts';
import { contentChanged, failureLines, maintenancePlan, skipSummary } from '../scripts/catalog-maintenance.ts';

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

const moved = () => list([source({ pins: [{ ref: 'refs/heads/main', commit: B }] })]);

test('a moved pin whose license file blob changed is material and waits for a reader', () => {
  const result = plan({ next: moved(), nextEvidence: [{ ...evidence('y'.repeat(40)), commit: B }] });
  assert.equal(result.material, true);
  assert.equal(result.propose, false);
});

test('a moved pin that adds a notice file is material', () => {
  const next = {
    ...evidence(),
    commit: B,
    licenseFiles: [
      ...evidence().licenseFiles,
      { path: 'NOTICE', kind: 'notice' as const, blob: 'n'.repeat(40), spdx: null },
    ],
  };
  const result = plan({ next: moved(), nextEvidence: [next] });
  assert.equal(result.material, true);
});

test('a moved pin that leaves out a skill is material', () => {
  const next = { ...evidence(), commit: B, leftOut: [{ skill: 'x', reason: 'license' }] };
  assert.equal(plan({ next: moved(), nextEvidence: [next] }).material, true);
});

test('a repository renamed under the same id is material', () => {
  const next = { ...evidence(), commit: B, repository: 'owner/renamed' };
  assert.equal(plan({ next: moved(), nextEvidence: [next] }).material, true);
});

test('a moved pin with the same license files, notices and left-out skills is not material', () => {
  const next = { ...evidence(), commit: B };
  const same = listing('d'.repeat(8));
  const result = plan({ next: moved(), nextEvidence: [next], previousCatalog: same, nextCatalog: same });
  assert.equal(result.material, false);
  assert.equal(result.publish, true);
  assert.equal(result.propose, false);
});

test('a moved pin that changes a security decision, or drops a skill to partial coverage, is material', () => {
  const listingWith = (over: Record<string, unknown>) => ({
    skills: [
      {
        id: 'github:42:skill',
        digest: 'd'.repeat(8),
        closureDigest: 'c'.repeat(8),
        license: 'MIT',
        versionState: 'current',
        revision: { coverage: 'complete' },
        security: [{ provider: 'dbg-static', state: 'complete', decision: 'pass' }],
        ...over,
      },
    ],
  });
  const before = listingWith({});
  assert.equal(
    contentChanged(
      before,
      listingWith({ security: [{ provider: 'dbg-static', state: 'complete', decision: 'review' }] }),
    ),
    true,
  );
  assert.equal(contentChanged(before, listingWith({ revision: { coverage: 'partial' } })), true);
  assert.equal(contentChanged(before, listingWith({ versionState: 'superseded' })), true);
  assert.equal(
    contentChanged(
      before,
      listingWith({ security: [{ provider: 'dbg-static', state: 'complete', decision: 'pass', analyzedAt: 'later' }] }),
    ),
    false,
  );
});

test('a pack that changes its skills or relations changes the listing', () => {
  const pack = (skills: string[]) => ({
    packs: [
      {
        id: 'github:42:package:.',
        slug: 'p',
        name: 'p',
        version: '1',
        skills,
        relations: [],
        revision: { coverage: 'complete', commit: 'a' },
      },
    ],
    skills: [],
  });
  assert.equal(contentChanged(pack(['a']), pack(['a', 'b'])), true);
  assert.equal(
    contentChanged(pack(['a']), {
      ...pack(['a']),
      packs: [{ ...pack(['a']).packs[0], revision: { coverage: 'complete', commit: 'b' } }],
    }),
    false,
  );
});

test('check times older than half the staleness limit make a refresh due, even without a change', () => {
  const old = list([source({ checked: { at: '2026-12-20T00:00:00Z', stars: 1, run: null } })]);
  const result = plan({ previous: old, next: old });
  assert.equal(result.refreshDue, true);
  assert.equal(result.material, false);
  assert.equal(result.propose, true);
});

test('recent check times do not make a refresh due', () => {
  const recent = list([source({ checked: { at: '2026-12-27T00:00:00Z', stars: 1, run: null } })]);
  const result = plan({ previous: recent, next: recent });
  assert.equal(result.refreshDue, false);
  assert.equal(result.propose, false);
});

test('a kept source does not keep a refresh due forever', () => {
  const old = list([source({ checked: { at: '2026-12-01T00:00:00Z', stars: 1, run: null } })]);
  const result = plan({ previous: old, next: old, failures: ['owner/repo: GitHub answered 500.'] });
  assert.equal(result.refreshDue, false);
  assert.equal(result.propose, false);
});

test('a run with moved pins but no listing change says so, and pushes nothing', () => {
  const result = plan({
    next: moved(),
    previousCatalog: listing('d'.repeat(8)),
    nextCatalog: listing('d'.repeat(8)),
    nextEvidence: [{ ...evidence(), commit: B }],
  });
  assert.deepEqual(result.pinsMoved, [{ repository: 'owner/repo', from: 'aaaaaaa', to: 'bbbbbbb' }]);
  assert.equal(result.propose, false);
  assert.match(
    skipSummary(result),
    /^Pins moved without a listing change: owner\/repo aaaaaaa → bbbbbbb\. Nothing is pushed/,
  );
});

test('a pushed run and a failed build give no skip summary', () => {
  assert.equal(
    skipSummary(plan({ next: moved(), nextCatalog: listing('e'.repeat(8)), previousCatalog: listing('d'.repeat(8)) })),
    '',
  );
  assert.equal(skipSummary(plan({ next: moved(), build: 'failed', nextEvidence: [] })), '');
});

test('a check time in the future makes a refresh due, because its age is not known', () => {
  const future = list([source({ checked: { at: '2027-06-01T00:00:00Z', stars: 1, run: null } })]);
  const result = plan({ previous: future, next: future });
  assert.equal(result.refreshDue, true);
  assert.equal(result.propose, true);
});

test('the refresh limit is seven days: just under is not due, just over is due', () => {
  const at = (iso: string) => list([source({ checked: { at: iso, stars: 1, run: null } })]);
  // 6.9 days and 7.1 days before NOW (2027-01-01T12:00Z).
  const under = at('2026-12-25T14:24:00Z');
  const over = at('2026-12-25T09:36:00Z');
  assert.equal(plan({ previous: under, next: under }).refreshDue, false);
  assert.equal(plan({ previous: over, next: over }).refreshDue, true);
});
