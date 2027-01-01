import assert from 'node:assert/strict';
import test from 'node:test';
import { passportScan } from '../site/passport.ts';
import type { Catalog, CatalogSkill, CatalogSecurity } from '../src/catalog/types.ts';

// Synthetic records only: the passport maps a listing to one of its seven states from its own reports.
const catalog = { checked: { newest: '2027-01-01T00:00:00Z' } } as unknown as Catalog;
const none = { counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } };

function report(extra: Partial<CatalogSecurity>): CatalogSecurity {
  return {
    provider: 'skillspector', providerVersion: '1', state: 'complete', decision: 'no-blocking-findings', reasons: [],
    ...none, findings: [], suppressed: 0, files: { analyzed: 1, total: 1 }, advisories: 'checked',
    analyzedAt: '2026-12-31T00:00:00Z', expiresAt: '2027-06-01T00:00:00Z', ...extra,
  } as CatalogSecurity;
}

const skill = (security: CatalogSecurity[]) => ({ security }) as unknown as CatalogSkill;

test('each listing maps to one of the seven Passport states', () => {
  assert.equal(passportScan(skill([]), catalog), 'none');
  assert.equal(passportScan(skill([report({ decision: 'blocked', counts: { critical: 1, high: 0, medium: 0, low: 0, info: 0 } } as Partial<CatalogSecurity>)]), catalog), 'findings');
  assert.equal(passportScan(skill([report({})]), catalog), 'clean');
  assert.equal(passportScan(skill([report({ counts: { critical: 0, high: 0, medium: 0, low: 1, info: 0 } } as Partial<CatalogSecurity>)]), catalog), 'complete');
  assert.equal(passportScan(skill([report({ state: 'partial' })]), catalog), 'incomplete');
  assert.equal(passportScan(skill([report({ state: 'unavailable' })]), catalog), 'unavailable');
  assert.equal(passportScan(skill([report({ expiresAt: '2026-06-01T00:00:00Z' })]), catalog), 'expired');
});
