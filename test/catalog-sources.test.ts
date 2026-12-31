import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATALOG_SOURCES_VERSION, duplicateGroups, duplicatesText, licenseChanges, licenseProblem, MAX_PINS, noticesText, parseCuratedSources, type CuratedSource, type SourceEvidence } from '../scripts/catalog-sources.ts';
import { checkSources, type CheckProvider } from '../scripts/check-sources.ts';
import type { LicenseReport, SkillLicense } from '../src/scanner/license.ts';

const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);

function source(overrides: Partial<CuratedSource> = {}): CuratedSource {
  return { repository: 'owner/repo', id: 42, defaultBranch: 'main', track: 'branch:main', pins: [{ ref: 'refs/heads/main', commit: SHA }], checked: null, ...overrides };
}
const list = (sources: CuratedSource[]) => ({ schemaVersion: CATALOG_SOURCES_VERSION as typeof CATALOG_SOURCES_VERSION, sources });

test('a good list parses', () => {
  assert.equal(parseCuratedSources(list([source(), source({ repository: 'other/tool', id: null, track: 'releases', pins: [{ ref: 'refs/tags/v1.0.0', commit: SHA }] })])).sources.length, 2);
});

test('bad lists are refused', () => {
  const bad: Array<[string, unknown]> = [
    ['wrong version', { schemaVersion: 'dbg.catalog-sources/v9', sources: [] }],
    ['no sources list', { schemaVersion: CATALOG_SOURCES_VERSION }],
    ['name not owner/repo', list([source({ repository: 'https://github.com/owner/repo' })])],
    ['listed twice', list([source(), source({ repository: 'OWNER/repo', id: 43 })])],
    ['same id twice', list([source(), source({ repository: 'other/tool', id: 42 })])],
    ['bad track', list([source({ track: 'main' })])],
    ['pin for another ref', list([source({ pins: [{ ref: 'refs/heads/dev', commit: SHA }] })])],
    ['short commit', list([source({ pins: [{ ref: 'refs/heads/main', commit: 'abc' }] })])],
    ['too many pins', list([source({ pins: Array.from({ length: MAX_PINS + 1 }, () => ({ ref: 'refs/heads/main', commit: SHA })) })])],
    ['no pins', list([source({ pins: [] })])],
    ['bad check time', list([source({ checked: { at: 'yesterday', stars: 1, run: null } })])],
    ['link to elsewhere in check', list([source({ checked: { at: '2026-12-31T07:00:00Z', stars: 1, run: 'https://example.com/x' } })])],
  ];
  for (const [name, value] of bad) assert.throws(() => parseCuratedSources(value), { code: 'invalid-input' }, name);
});

function skill(over: Partial<SkillLicense>): SkillLicense {
  return { id: 'github:42:skills/a', name: 'a', path: 'skills/a', digest: null, status: 'consistent', licenses: ['MIT'], declarations: [], files: ['skills/a/LICENSE'], ...over };
}
const report = (files: LicenseReport['files']): LicenseReport => ({ files } as unknown as LicenseReport);
const mit = { path: 'skills/a/LICENSE', kind: 'license' as const, blobSha: SHA, sha256: null, size: 1, spdx: 'MIT', unread: null };

test('a skill is listed only under a clear permissive license', () => {
  assert.equal(licenseProblem(skill({}), report([mit])), null);
  assert.match(licenseProblem(skill({ status: 'incomplete' }), report([mit])) ?? '', /could not be read/);
  assert.match(licenseProblem(skill({ files: [] }), report([mit])) ?? '', /No license text/);
  assert.match(licenseProblem(skill({}), report([{ ...mit, spdx: null }])) ?? '', /word for word/);
  assert.match(licenseProblem(skill({}), report([{ ...mit, spdx: 'MPL-2.0' }])) ?? '', /MPL-2.0/);
  assert.match(licenseProblem(skill({ declarations: [{ path: 'SKILL.md', line: 2, value: 'Proprietary', spdx: null }] }), report([mit])) ?? '', /"Proprietary"/);
});

test('a declaration that only points at the license file is accepted', () => {
  const pointing = [{ path: 'SKILL.md', line: 2, value: 'Complete terms in LICENSE.txt', spdx: null }];
  assert.equal(licenseProblem(skill({ declarations: pointing }), report([mit])), null);
});

test('a change in the license files is reported', () => {
  const evidence = (blob: string): SourceEvidence => ({ repository: 'o/r', id: 1, commit: SHA, licenseFiles: [{ path: 'LICENSE', kind: 'license', blob, spdx: 'MIT' }], listed: 1, leftOut: [] });
  assert.deepEqual(licenseChanges([evidence('x')], [evidence('x')]), []);
  assert.deepEqual(licenseChanges([evidence('x')], [evidence('y')]), ['o/r']);
  assert.deepEqual(licenseChanges([], [evidence('x')]), ['o/r (new)']);
});

test('notices quote the license once, keep the holder, and never break out of their fence', () => {
  const text = noticesText([{ repository: 'o/r', commit: SHA2, files: [
    { path: 'LICENSE', kind: 'license', spdx: 'MIT', text: 'MIT License\n\nCopyright (c) 2026 Someone\n```\nend' },
    { path: 'a/LICENSE', kind: 'license', spdx: 'MIT', text: 'MIT License\n\nCopyright (c) 2026 Someone\n```\nend' },
    { path: 'THIRD_PARTY_NOTICES.md', kind: 'notice', spdx: null, text: 'long list' },
  ] }], 'APACHE TEXT');
  assert.match(text, /## o\/r/);
  assert.match(text, /`LICENSE`, `a\/LICENSE`: MIT/);
  assert.equal(text.split('MIT License').length - 1, 1, 'the same text is quoted once');
  assert.match(text, /````text/, 'a fence longer than the backticks inside');
  assert.match(text, /Its own list of third-party material: https:\/\/github\.com\/o\/r\/blob\/b+\/THIRD_PARTY_NOTICES\.md/);
  assert.match(text, /## Apache License 2.0/);
});

test('checking sources reads ids, stars and the latest pin, and keeps a source it cannot read', async () => {
  const provider: CheckProvider = {
    describeRepository: async ({ owner }: { owner: string }) => {
      if (owner === 'missing') throw Object.assign(new Error('nope'), { code: 'not-found' });
      return { info: { id: 99, fullName: 'owner/repo', defaultBranch: 'main', private: false, htmlUrl: 'https://github.com/owner/repo' }, stars: 12, archived: false };
    },
    poll: async () => ({ changed: false }),
    resolveRef: async (_repo: unknown, ref: string) => ({ requestedRef: ref, kind: 'branch', qualifiedRef: ref, commitSha: SHA2, treeSha: SHA, committedAt: null }),
  } as unknown as CheckProvider;
  const result = await checkSources(list([source({ id: 99 }), source({ repository: 'missing/repo', id: null })]), provider, { now: () => Date.parse('2026-12-31T07:00:00Z'), run: 'https://github.com/x/y/actions/runs/1' });
  const [first, second] = result.list.sources;
  assert.equal(first.id, 99);
  assert.deepEqual(first.checked, { at: '2026-12-31T07:00:00Z', stars: 12, run: 'https://github.com/x/y/actions/runs/1' });
  assert.equal(first.pins.at(-1)?.commit, SHA2);
  assert.equal(second.id, null, 'a failed source keeps its old entry');
  assert.equal(result.failures.length, 1);
  assert.match(result.failures[0], /^missing\/repo:/);
});

test('a skill whose declaration and texts disagree is not listed as clearly licensed', () => {
  const texts = report([{ path: 'skills/a/LICENSE', kind: 'license', spdx: 'MIT', blobSha: 'x' } as never]);
  assert.equal(licenseProblem(skill({ status: 'unrecognized' }), texts)?.includes('not listed as clearly licensed'), true);
  assert.equal(licenseProblem(skill({ status: 'multiple', licenses: ['Apache-2.0', 'MIT'] }), texts)?.includes('"multiple"'), true);
  assert.equal(licenseProblem(skill({ status: 'consistent' }), texts), null);
});

test('copies with the same digest form one group, and the main copy is the first in order', () => {
  const groups = duplicateGroups([{ id: 'b:2', digest: 'x' }, { id: 'a:1', digest: 'x' }, { id: 'c:3', digest: 'y' }]);
  assert.deepEqual(groups, [{ digest: 'x', main: 'a:1', copies: ['a:1', 'b:2'] }]);
  const text = JSON.parse(duplicatesText(groups, 3));
  assert.equal(text.distinct, 2);
  assert.equal(text.skills, 3);
});
