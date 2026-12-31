import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { applySecurityFile, SECURITY_FILE_SCHEMA } from '../scripts/sync-security.ts';

// A made-up catalog and a made-up partial security file. Nothing here is site data.
const catalogText = await readFile(fileURLToPath(new URL('./fixtures/site/catalog.json', import.meta.url)), 'utf8');
const catalog = JSON.parse(catalogText) as { skills: Array<{ slug: string; digest: string | null; closureDigest: string | null }> };
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
const [first, second] = catalog.skills;

const report = (state = 'complete') => ({ id: 'made-up-1', state, provider: 'dbg-static', providerVersion: '1', decision: 'no-blocking-findings', reasons: [], counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, findings: [], suppressed: 0, files: { analyzed: 1, total: 1 }, advisories: 'checked', analyzedAt: '2026-12-31T00:00:00.000Z', expiresAt: null });

function file(entries: unknown[], overrides: Record<string, unknown> = {}) {
  return JSON.stringify({ schemaVersion: SECURITY_FILE_SCHEMA, catalogSha256: hash(catalogText), entries, ...overrides });
}

test('a partial file applies only the entries it has; the rest show as not scanned', () => {
  const entry = { skill: first.slug, digest: first.digest, closureDigest: first.closureDigest, scanned: true, security: [report()] };
  const result = applySecurityFile(catalogText, file([entry]));
  assert.equal(result.applied, 1);
  assert.equal(result.notScanned, catalog.skills.length - 1);
  const out = JSON.parse(result.catalogText) as { skills: Array<{ slug: string; security: unknown[] }> };
  assert.equal(out.skills.find((skill) => skill.slug === first.slug)?.security.length, 1);
  assert.equal(out.skills.find((skill) => skill.slug === second.slug)?.security.length, 0);
});

test('evidence for another version of a skill is not shown', () => {
  const entry = { skill: first.slug, digest: 'sha256:other', closureDigest: first.closureDigest, scanned: true, security: [report()] };
  const result = applySecurityFile(catalogText, file([entry]));
  assert.equal(result.applied, 0);
});

test('refuses a file for another schema or another snapshot', () => {
  assert.throws(() => applySecurityFile(catalogText, file([], { schemaVersion: 'dbg.catalog-security/v0' })), /must use/);
  assert.throws(() => applySecurityFile(catalogText, file([], { catalogSha256: 'sha256:0' })), /another catalog snapshot/);
});

test('refuses an entry that says scanned without complete reports', () => {
  const partial = { skill: first.slug, digest: first.digest, closureDigest: first.closureDigest, scanned: true, security: [report('partial')] };
  assert.throws(() => applySecurityFile(catalogText, file([partial])), /not complete/);
  const none = { skill: first.slug, digest: first.digest, closureDigest: first.closureDigest, scanned: true, security: [] };
  assert.throws(() => applySecurityFile(catalogText, file([none])), /not complete/);
});

test('refuses an entry for a skill the catalog does not have', () => {
  const entry = { skill: 'no/such/skill', digest: null, closureDigest: null, scanned: false, security: [] };
  assert.throws(() => applySecurityFile(catalogText, file([entry])), /unknown skill/);
});

test('a skill with one complete and one failed report is not shown as scanned', () => {
  const failed = { ...report('failed'), id: 'made-up-2', reasons: [{ message: 'made up' }] };
  const entry = { skill: first.slug, digest: first.digest, closureDigest: first.closureDigest, scanned: false, security: [report(), failed] };
  const result = applySecurityFile(catalogText, file([entry]));
  const out = JSON.parse(result.catalogText) as { counts: { securityComplete: number } };
  assert.equal(out.counts.securityComplete, 0);
});

test('refuses an entry without a digest, even when the skill has none either', () => {
  const entry = { skill: first.slug, digest: null, closureDigest: null, scanned: false, security: [] };
  assert.throws(() => applySecurityFile(catalogText, file([entry])), /no digest/);
});
