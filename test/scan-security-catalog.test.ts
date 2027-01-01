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
  } as unknown as SecurityReport;
  change(r);
  return r;
}

const current = (r: SecurityReport): Identity => identityOf(r);

describe('report reuse in the catalog security scan', () => {
  it('reuses a complete report only when every identity field matches', () => {
    const stored = report();
    assert.equal(matches(stored, current(stored)), true);
    const changes: Array<(r: SecurityReport) => void> = [
      (r) => {
        r.provider.version = '9.9.9';
      },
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
      assert.equal(matches(other, current(stored)), false);
    }
  });

  it('never reuses a partial, failed or unavailable report', () => {
    for (const state of ['partial', 'failed', 'unavailable'] as const) {
      const stored = report((r) => {
        r.state = state;
      });
      assert.equal(matches(stored, current(stored)), false);
    }
  });

  it('never reuses a report for a skill whose closure could not be made', () => {
    const stored = report((r) => {
      r.subject.closureDigest = null;
    });
    assert.equal(matches(stored, current(stored)), false);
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
    assert.equal(matches(stored, current(stored)), true);
    assert.equal(matches(withSnapshot(null), current(stored)), false);
    assert.equal(matches(stored, { ...current(stored), advisories: 'sha256:two' }), false);
  });

  it('scans a SkillSpector skill again when only its settings differ', () => {
    const stored = report((r) => {
      r.provider.name = 'skillspector';
      r.provider.config = 'sha256:args-a';
    });
    assert.equal(matches(stored, { ...current(stored), config: 'sha256:args-b' }), false);
  });

  it('keeps a SkillSpector report apart from a native one', () => {
    const native = report();
    const skill = report((r) => {
      r.provider.name = 'skillspector';
    });
    assert.equal(matches(skill, current(native)), false);
  });
});
