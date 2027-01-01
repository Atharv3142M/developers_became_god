import assert from 'node:assert/strict';
import { type Identity, sameIdentity } from '../src/catalog/security.ts';
import { describe, it } from 'node:test';
import {
  chooseReport,
  currentForRecords,
  identityOf,
  parseCurrentRecords,
  securityFor,
} from '../src/catalog/security.ts';
import type { SecurityReport } from '../src/security/types.ts';

const DIGEST = `sha256:${'d'.repeat(64)}`;
const CLOSURE = `sha256:${'c'.repeat(64)}`;

function report(
  id: string,
  state: string,
  finishedAt: string,
  options: { decision?: string; rule?: string; expiresAt?: string | null } = {},
): SecurityReport {
  return {
    id,
    schemaVersion: 'dbg.security/v1',
    provider: {
      name: 'dbg-static',
      version: '1.0.0-rc.1',
      rules: '1',
      config: `sha256:${'e'.repeat(64)}`,
      usedModel: false,
    },
    subject: {
      source: 'github:1',
      alias: 'o/r',
      commit: 'c'.repeat(40),
      skill: 'github:1:skills/x',
      skillDigest: DIGEST,
      closureDigest: CLOSURE,
    },
    scope: { files: 1, analyzed: 1 },
    state,
    reasons: state === 'complete' ? [] : [{ code: 'x', message: 'The analysis is partial.' }],
    findings: options.rule
      ? [
          {
            rule: options.rule,
            message: 'An HTML comment. A rendered page hides it, but an agent reads it.',
            category: null,
            severity: 'low',
            path: 'SKILL.md',
            line: 3,
            excerpt: null,
          },
        ]
      : [],
    suppressed: [],
    advisories: { state: 'not-checked', mode: null, snapshot: null },
    upstream: null,
    policy: { version: 1, decision: options.decision ?? 'no-blocking-findings', reasons: [] },
    time: {
      startedAt: finishedAt,
      finishedAt,
      expiresAt: options.expiresAt === undefined ? '2027-02-01T00:00:00.000Z' : options.expiresAt,
    },
  } as unknown as SecurityReport;
}

const NOW = Date.parse('2027-01-10T00:00:00.000Z');
/** The configuration the build runs with: the same as the fixtures below. */
const CURRENT = identityOf(report('current', 'complete', '2027-01-01T00:00:00.000Z'));
const CURRENTS = new Map([['dbg-static', CURRENT]]);

describe('report choice', () => {
  it('takes the newest complete report that has not expired', () => {
    const older = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const newer = report('b', 'complete', '2027-01-03T00:00:00.000Z');
    assert.equal(chooseReport([newer, older], NOW, CURRENT)?.report.id, 'b');
    assert.equal(chooseReport([older, newer], NOW, CURRENT)?.report.id, 'b');
  });

  it('never treats an expired complete report as complete', () => {
    const expired = report('old', 'complete', '2027-01-02T00:00:00.000Z', { expiresAt: '2027-01-05T00:00:00.000Z' });
    const choice = chooseReport([expired], NOW, CURRENT);
    assert.equal(choice?.outOfDate, true);
    assert.equal(choice?.needsRescan, true);
    assert.deepEqual(securityFor({ digest: DIGEST, closureDigest: CLOSURE }, [expired], NOW, CURRENTS), []);
  });

  it('keeps a newer partial report that disagrees, uses the stricter decision and asks for a rescan', () => {
    const complete = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const partial = report('b', 'partial', '2027-01-04T00:00:00.000Z', { decision: 'blocked' });
    const choice = chooseReport([complete, partial], NOW, CURRENT);
    assert.equal(choice?.report.id, 'b');
    assert.equal(choice?.needsRescan, true);
  });

  it('keeps a newer partial report with a finding the complete one lacks, and asks for a rescan', () => {
    const complete = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const partial = report('b', 'partial', '2027-01-04T00:00:00.000Z', { rule: 'hidden-comment' });
    assert.equal(chooseReport([complete, partial], NOW, CURRENT)?.needsRescan, true);
  });

  it('keeps the choice when a newer partial report agrees, but asks for a rescan', () => {
    const complete = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const partial = report('b', 'partial', '2027-01-04T00:00:00.000Z');
    const choice = chooseReport([complete, partial], NOW, CURRENT);
    assert.equal(choice?.report.id, 'a');
    assert.equal(choice?.needsRescan, true);
  });

  it('breaks a tie by id, whatever the order of the reports', () => {
    const first = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const second = report('b', 'complete', '2027-01-02T00:00:00.000Z');
    assert.equal(chooseReport([first, second], NOW, CURRENT)?.report.id, 'b');
    assert.equal(chooseReport([second, first], NOW, CURRENT)?.report.id, 'b');
  });

  it('returns null for no reports', () => {
    assert.equal(chooseReport([], NOW, CURRENT), null);
  });

  it('treats a report from another configuration as out of date, one field at a time', () => {
    const base = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const current = identityOf(base);
    const changes: Array<(r: SecurityReport) => void> = [
      (r) => {
        r.provider.version = '1.0.0';
      },
      (r) => {
        r.provider.rules = '2';
      },
      (r) => {
        r.provider.config = `sha256:${'f'.repeat(64)}`;
      },
      (r) => {
        r.policy.version = 2;
      },
      (r) => {
        (r as unknown as { advisories: unknown }).advisories = {
          state: 'checked',
          mode: 'x',
          snapshot: { digest: `sha256:${'9'.repeat(64)}`, takenAt: '2027-01-01T00:00:00.000Z' },
        };
      },
      (r) => {
        r.subject.skillDigest = `sha256:${'8'.repeat(64)}`;
      },
    ];
    for (const change of changes) {
      const other = report('b', 'complete', '2027-01-03T00:00:00.000Z');
      change(other);
      const choice = chooseReport([other], NOW, current);
      assert.equal(choice?.outOfDate, true);
      assert.equal(choice?.needsRescan, true);
      assert.deepEqual(
        securityFor({ digest: DIGEST, closureDigest: CLOSURE }, [other], NOW, new Map([['dbg-static', current]])),
        [],
      );
    }
  });

  it('does not let an expired complete report hide a newer blocking partial report', () => {
    const expired = report('old', 'complete', '2027-01-02T00:00:00.000Z', { expiresAt: '2027-01-05T00:00:00.000Z' });
    const partial = report('new', 'partial', '2027-01-06T00:00:00.000Z', { decision: 'blocked' });
    const choice = chooseReport([expired, partial], NOW, CURRENT);
    assert.equal(choice?.report.id, 'new');
    assert.equal(choice?.needsRescan, true);
  });

  it('publishes an expired partial report only as out of date', () => {
    const partial = report('p', 'partial', '2027-01-02T00:00:00.000Z', { expiresAt: '2027-01-05T00:00:00.000Z' });
    assert.equal(chooseReport([partial], NOW, CURRENT)?.outOfDate, true);
    assert.deepEqual(securityFor({ digest: DIGEST, closureDigest: CLOSURE }, [partial], NOW, CURRENTS), []);
  });
});

describe('the current identities file', () => {
  it('finds the identities of one skill version and refuses an unknown one', () => {
    const records = parseCurrentRecords([{ skillDigest: DIGEST, closureDigest: CLOSURE, identities: [CURRENT] }]);
    const currentFor = currentForRecords(records);
    assert.equal(currentFor({ digest: DIGEST, closureDigest: CLOSURE })?.get('dbg-static'), CURRENT);
    assert.equal(currentFor({ digest: DIGEST, closureDigest: `sha256:${'9'.repeat(64)}` }), undefined);
    assert.equal(currentFor({ digest: null, closureDigest: null }), undefined);
  });

  it('refuses a file that is not in the expected format', () => {
    assert.throws(() => parseCurrentRecords({}), /expected format/);
    assert.throws(
      () =>
        parseCurrentRecords([
          { skillDigest: DIGEST, closureDigest: CLOSURE, identities: [{ provider: 'dbg-static' }] },
        ]),
      /expected format/,
    );
  });
});

describe('identity comparison', () => {
  it('ignores the order of the keys, which the scan and the reports do not share', () => {
    const made = identityOf(report('made', 'complete', '2027-01-02T00:00:00.000Z'));
    const reordered = {
      advisories: made.advisories,
      policy: made.policy,
      config: made.config,
      rules: made.rules,
      providerVersion: made.providerVersion,
      provider: made.provider,
      closureDigest: made.closureDigest,
      skillDigest: made.skillDigest,
    } as Identity;
    assert.equal(sameIdentity(made, reordered), true);
    assert.equal(sameIdentity(made, { ...reordered, config: 'sha256:other' }), false);
  });
});
