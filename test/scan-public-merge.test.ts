import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { identityOf, publicSecurityFile, type PublicSecurityEntry } from '../src/catalog/security.ts';
import type { CatalogSecurity } from '../src/catalog/types.ts';
import {
  carryOver,
  changesAgainst,
  keepPublished,
  publishedKey,
  publishedSkillSpectorKeys,
} from '../scripts/scan-security-catalog.ts';
import { NATIVE_PROVIDER } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityReport } from '../src/security/types.ts';

const SKILL = `sha256:${'a'.repeat(64)}`;
const CLOSURE_ONE = `sha256:${'b'.repeat(64)}`;
const CLOSURE_TWO = `sha256:${'c'.repeat(64)}`;
const NOW = Date.parse('2027-01-15T00:00:00.000Z');

/** A complete native report for one closure. Its decision is what the two-closure test reads back. */
function report(closure: string, decision: 'blocked' | 'no-blocking-findings', finishedAt: string): SecurityReport {
  return {
    id: `report-${closure.slice(7, 11)}`,
    state: 'complete',
    provider: {
      name: NATIVE_PROVIDER.name,
      version: NATIVE_PROVIDER.version,
      rules: '1',
      config: NATIVE_PROVIDER.config,
      usedModel: false,
    },
    subject: { skillDigest: SKILL, closureDigest: closure },
    advisories: { state: 'not-checked', mode: null, snapshot: null },
    policy: { version: POLICY_VERSION, decision, reasons: [] },
    scope: { files: 1, analyzed: 1 },
    reasons: [],
    findings: [],
    suppressed: [],
    time: { startedAt: finishedAt, finishedAt, expiresAt: '2027-02-01T00:00:00.000Z' },
  } as unknown as SecurityReport;
}

/** A published item, as the public file stores it. Only the fields the merge reads are meaningful. */
function item(overrides: Partial<CatalogSecurity>): CatalogSecurity {
  return {
    provider: 'dbg-static',
    providerVersion: '1.0.0',
    state: 'complete',
    decision: 'no-blocking-findings',
    reasons: [],
    counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as CatalogSecurity['counts'],
    findings: [],
    suppressed: 0,
    files: { analyzed: 1, total: 1 },
    advisories: 'not-checked',
    analyzedAt: '2027-01-01T00:00:00.000Z',
    expiresAt: null,
    ...overrides,
  } as CatalogSecurity;
}

const entry = (closure: string, security: CatalogSecurity[]): PublicSecurityEntry => ({
  digest: SKILL,
  closureDigest: closure,
  security,
});

describe('one skill digest with two closures', () => {
  it('keeps each closure with its own result', () => {
    const reports = [
      report(CLOSURE_ONE, 'blocked', '2027-01-01T00:00:00.000Z'),
      report(CLOSURE_TWO, 'no-blocking-findings', '2027-01-02T00:00:00.000Z'),
    ];
    // Each closure has its own current configuration, as a real run does.
    const current = new Map(
      reports.map((r) => [`${SKILL}|${r.subject.closureDigest}`, new Map([[r.provider.name, identityOf(r)]])]),
    );
    const file = publicSecurityFile(reports, NOW, (pair) => current.get(`${pair.digest}|${pair.closureDigest}`));
    assert.equal(file.entries.length, 2);
    const one = file.entries.find((e) => e.closureDigest === CLOSURE_ONE);
    const two = file.entries.find((e) => e.closureDigest === CLOSURE_TWO);
    assert.equal(one?.security[0]?.decision, 'blocked');
    assert.equal(two?.security[0]?.decision, 'no-blocking-findings');
    assert.equal(one?.security[0]?.analyzedAt, '2027-01-01T00:00:00.000Z');
    assert.equal(two?.security[0]?.analyzedAt, '2027-01-02T00:00:00.000Z');
  });
});

describe('keepPublished', () => {
  const key = publishedKey(SKILL, CLOSURE_ONE, 'dbg-static', '1.0.0');

  it('does not replace a published advisory check with a run that has none', () => {
    const published = [
      entry(CLOSURE_ONE, [
        item({
          advisories: 'checked',
          counts: { critical: 0, high: 0, medium: 0, low: 3, info: 0 } as CatalogSecurity['counts'],
        }),
      ]),
    ];
    const fresh = [entry(CLOSURE_ONE, [item({ advisories: 'not-checked', analyzedAt: '2027-01-09T00:00:00.000Z' })])];
    const kept = keepPublished(fresh, published, new Set());
    assert.equal(kept[0]?.security[0]?.advisories, 'checked');
    assert.equal(kept[0]?.security[0]?.analyzedAt, '2027-01-01T00:00:00.000Z');
  });

  it('takes an advisory check from a run that has one', () => {
    const published = [entry(CLOSURE_ONE, [item({ advisories: 'not-checked' })])];
    const fresh = [entry(CLOSURE_ONE, [item({ advisories: 'checked', analyzedAt: '2027-01-09T00:00:00.000Z' })])];
    const kept = keepPublished(fresh, published, new Set());
    assert.equal(kept[0]?.security[0]?.advisories, 'checked');
    assert.equal(kept[0]?.security[0]?.analyzedAt, '2027-01-09T00:00:00.000Z');
  });

  it('keeps the published analysis time of a reused result', () => {
    const published = [entry(CLOSURE_ONE, [item({ analyzedAt: '2027-01-01T00:00:00.000Z' })])];
    const fresh = [entry(CLOSURE_ONE, [item({ analyzedAt: '2026-12-20T00:00:00.000Z' })])];
    const kept = keepPublished(fresh, published, new Set([key]));
    assert.equal(kept[0]?.security[0]?.analyzedAt, '2027-01-01T00:00:00.000Z');
  });

  it('takes the new analysis time of a report this run wrote', () => {
    const published = [entry(CLOSURE_ONE, [item({ analyzedAt: '2027-01-01T00:00:00.000Z' })])];
    const fresh = [entry(CLOSURE_ONE, [item({ analyzedAt: '2027-01-09T00:00:00.000Z' })])];
    const kept = keepPublished(fresh, published, new Set());
    assert.equal(kept[0]?.security[0]?.analyzedAt, '2027-01-09T00:00:00.000Z');
  });
});

const spector = (overrides: Partial<CatalogSecurity> = {}) =>
  item({ provider: 'skillspector', providerVersion: '2.14.0', ...overrides });

describe('SkillSpector results from the published file', () => {
  it('lists the published results by digests, closure, provider and version', () => {
    const keys = publishedSkillSpectorKeys([entry(CLOSURE_ONE, [item({}), spector()])]);
    assert.deepEqual([...keys], [publishedKey(SKILL, CLOSURE_ONE, 'skillspector', '2.14.0')]);
  });
});

describe('carryOver', () => {
  it('adds the published SkillSpector result to an entry this run did not scan', () => {
    const published = [entry(CLOSURE_ONE, [item({}), spector({ analyzedAt: '2026-12-01T00:00:00.000Z' })])];
    const fresh = [entry(CLOSURE_ONE, [item({ analyzedAt: '2027-01-09T00:00:00.000Z' })])];
    const result = carryOver(fresh, published, '2.14.0');
    assert.equal(result.carried.length, 1);
    const carried = result.entries[0]?.security.find((i) => i.provider === 'skillspector');
    assert.equal(carried?.analyzedAt, '2026-12-01T00:00:00.000Z');
    assert.equal(result.entries[0]?.security.filter((i) => i.provider === 'dbg-static').length, 1);
  });

  it('does not carry a result for another SkillSpector version', () => {
    const published = [entry(CLOSURE_ONE, [spector({ providerVersion: '2.13.0' })])];
    const result = carryOver([entry(CLOSURE_ONE, [item({})])], published, '2.14.0');
    assert.equal(result.carried.length, 0);
    assert.equal(result.entries[0]?.security.length, 1);
  });

  it('keeps an entry that this run scanned with SkillSpector, and does not duplicate it', () => {
    const published = [entry(CLOSURE_ONE, [spector({ analyzedAt: '2026-12-01T00:00:00.000Z' })])];
    const fresh = [entry(CLOSURE_ONE, [item({}), spector({ analyzedAt: '2027-01-09T00:00:00.000Z' })])];
    const result = carryOver(fresh, published, '2.14.0');
    assert.equal(result.carried.length, 0);
    assert.equal(result.entries[0]?.security.filter((i) => i.provider === 'skillspector').length, 1);
    assert.equal(
      result.entries[0]?.security.find((i) => i.provider === 'skillspector')?.analyzedAt,
      '2027-01-09T00:00:00.000Z',
    );
  });
});

describe('changesAgainst', () => {
  it('reports added, changed and dropped items by full key, and not analysis times', () => {
    const before = [
      entry(CLOSURE_ONE, [
        item({ counts: { critical: 0, high: 0, medium: 0, low: 1, info: 0 } as CatalogSecurity['counts'] }),
        spector(),
      ]),
    ];
    const after = [
      entry(CLOSURE_ONE, [
        item({
          counts: { critical: 0, high: 0, medium: 0, low: 2, info: 0 } as CatalogSecurity['counts'],
          analyzedAt: '2027-01-09T00:00:00.000Z',
        }),
      ]),
      entry(CLOSURE_TWO, [item({})]),
    ];
    const changes = changesAgainst(after, before);
    assert.deepEqual(
      changes.map((c) => [c.change, c.key]),
      [
        ['added', publishedKey(SKILL, CLOSURE_TWO, 'dbg-static', '1.0.0')],
        ['changed', publishedKey(SKILL, CLOSURE_ONE, 'dbg-static', '1.0.0')],
        ['dropped', publishedKey(SKILL, CLOSURE_ONE, 'skillspector', '2.14.0')],
      ].sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)),
    );
  });

  it('reports nothing for an unchanged entry with a new analysis time', () => {
    const before = [entry(CLOSURE_ONE, [item({})])];
    const after = [entry(CLOSURE_ONE, [item({ analyzedAt: '2027-01-09T00:00:00.000Z' })])];
    assert.deepEqual(changesAgainst(after, before), []);
  });
});
