import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { identityOf, type Identity } from '../src/catalog/security.ts';
import { matches } from '../scripts/scan-security-catalog.ts';
import { NATIVE_PROVIDER } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityReport } from '../src/security/types.ts';

const SKILL = `sha256:${'a'.repeat(64)}`;
const CLOSURE = `sha256:${'b'.repeat(64)}`;

/** A complete native report, with every field the identity reads. */
const EXPIRES = '2027-02-01T00:00:00.000Z';
const NOW = Date.parse('2027-01-15T00:00:00.000Z');
const matchesAt = (report: SecurityReport, identity: Identity) => matches(report, identity, NOW);

function report(change: (r: SecurityReport) => void = () => {}): SecurityReport {
  const r = {
    id: 'r',
    state: 'complete',
    provider: {
      name: NATIVE_PROVIDER.name,
      version: NATIVE_PROVIDER.version,
      rules: '1',
      config: NATIVE_PROVIDER.config,
      usedModel: false,
    },
    subject: { skillDigest: SKILL, closureDigest: CLOSURE },
    advisories: { state: 'not-checked', mode: null, snapshot: null },
    policy: { version: POLICY_VERSION, decision: 'no-blocking-findings', reasons: [] },
    time: { startedAt: '2027-01-01T00:00:00.000Z', finishedAt: '2027-01-01T00:00:00.000Z', expiresAt: EXPIRES },
  } as unknown as SecurityReport;
  change(r);
  return r;
}

const current = (r: SecurityReport): Identity => identityOf(r);

describe('report reuse in the catalog security scan', () => {
  it('reuses a complete report only when every identity field matches', () => {
    const stored = report();
    assert.equal(matchesAt(stored, current(stored)), true);
    const changes: Array<(r: SecurityReport) => void> = [
      (r) => {
        r.provider.rules = '2';
      },
      (r) => {
        r.provider.config = 'sha256:other';
      },
      (r) => {
        r.policy.version = POLICY_VERSION + 1;
      },
      (r) => {
        r.subject.skillDigest = `sha256:${'c'.repeat(64)}`;
      },
      (r) => {
        r.subject.closureDigest = `sha256:${'d'.repeat(64)}`;
      },
    ];
    for (const change of changes) {
      const other = report(change);
      assert.equal(matchesAt(other, current(stored)), false);
    }
  });

  it('never reuses a failed or unavailable report, or a partial one with no reason', () => {
    for (const state of ['partial', 'failed', 'unavailable'] as const) {
      const stored = report((r) => {
        r.state = state;
      });
      assert.equal(matchesAt(stored, current(stored)), false);
    }
  });

  it('reuses a partial report whose reasons all come from the skill content', () => {
    const stored = report((r) => {
      r.state = 'partial';
      r.reasons = [{ code: 'files-not-analyzed', message: 'Some files were not analyzed.' }];
    });
    assert.equal(matchesAt(stored, current(stored)), true);
    // An analyzer that failed or ran out of time gives the same codes as a real gap, so they are scanned again.
    const kept = report((r) => {
      r.state = 'partial';
      r.reasons = [
        { code: 'check-incomplete', message: 'Some of its checks did not finish.' },
        { code: 'incomplete', message: 'SkillSpector says that its analysis is incomplete.' },
      ];
    });
    assert.equal(matchesAt(kept, current(kept)), false);
  });

  it('scans again a partial report with a temporary reason, and a partial one with an unknown code', () => {
    for (const code of ['aborted', 'provider-error', 'count-mismatch', 'timeout', 'network']) {
      const stored = report((r) => {
        r.state = 'partial';
        r.reasons = [{ code, message: 'A temporary problem.' }];
      });
      assert.equal(matchesAt(stored, current(stored)), false, code);
    }
    const mixed = report((r) => {
      r.state = 'partial';
      r.reasons = [
        { code: 'files-not-analyzed', message: 'Some files were not analyzed.' },
        { code: 'aborted', message: 'The analysis was stopped.' },
      ];
    });
    assert.equal(matchesAt(mixed, current(mixed)), false);
  });

  it('does not reuse a permanent partial report with changed settings or after it expired', () => {
    const stored = report((r) => {
      r.state = 'partial';
      r.reasons = [{ code: 'files-not-analyzed', message: 'Some files were not analyzed.' }];
    });
    const changed = report((r) => {
      r.state = 'partial';
      r.reasons = [{ code: 'files-not-analyzed', message: 'Some files were not analyzed.' }];
      r.provider.rules = '2';
    });
    assert.equal(matchesAt(stored, current(changed)), false);
    assert.equal(matches(stored, current(stored), Date.parse('2027-03-01T00:00:00.000Z')), false);
  });

  it('never reuses a report for a skill whose closure could not be made', () => {
    const stored = report((r) => {
      r.subject.closureDigest = null;
    });
    assert.equal(matchesAt(stored, current(stored)), false);
  });

  it('reuses a SkillSpector report only with the same advisory snapshot', () => {
    const withSnapshot = (digest: string | null) =>
      report((r) => {
        r.provider.name = 'skillspector';
        r.provider.version = '2.14.0';
        r.provider.config = 'sha256:args-a';
        (r as unknown as { advisories: unknown }).advisories = {
          state: 'checked',
          mode: 'x',
          snapshot: digest === null ? null : { digest, takenAt: '2026-12-01T00:00:00.000Z' },
        };
      });
    const stored = withSnapshot('sha256:one');
    assert.equal(matchesAt(stored, current(stored)), true);
    assert.equal(matchesAt(withSnapshot(null), current(stored)), false);
    assert.equal(matchesAt(stored, { ...current(stored), advisories: 'sha256:two' }), false);
  });

  it('scans a SkillSpector skill again when only its settings differ', () => {
    const stored = report((r) => {
      r.provider.name = 'skillspector';
      r.provider.config = 'sha256:args-a';
    });
    assert.equal(matchesAt(stored, { ...current(stored), config: 'sha256:args-b' }), false);
  });

  it('keeps a SkillSpector report apart from a native one', () => {
    const native = report();
    const skill = report((r) => {
      r.provider.name = 'skillspector';
    });
    assert.equal(matchesAt(skill, current(native)), false);
  });

  it('reuses a report just before its expiry, and rescans it at and after the expiry', () => {
    const stored = report();
    const expires = Date.parse(EXPIRES);
    assert.equal(matches(stored, current(stored), expires - 1), true);
    assert.equal(matches(stored, current(stored), expires), false);
    assert.equal(matches(stored, current(stored), expires + 1), false);
  });

  it('never treats a report with no expiry time as expired', () => {
    const stored = report((r) => {
      r.time.expiresAt = null;
    });
    assert.equal(matches(stored, current(stored), Date.parse('2100-01-01T00:00:00.000Z')), true);
  });
});
