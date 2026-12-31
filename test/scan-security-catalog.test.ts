import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matches } from '../scripts/scan-security-catalog.ts';
import { NATIVE_PROVIDER } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityReport } from '../src/security/types.ts';

function report(overrides: Partial<SecurityReport['provider']> & { closureDigest?: string | null; policy?: number } = {}): SecurityReport {
  const { closureDigest = 'sha256:abc', policy = POLICY_VERSION, ...provider } = overrides;
  return {
    state: 'complete',
    provider: { ...NATIVE_PROVIDER, ...provider },
    subject: { closureDigest },
    policy: { version: policy },
  } as unknown as SecurityReport;
}

const identity = { name: NATIVE_PROVIDER.name, version: NATIVE_PROVIDER.version, config: NATIVE_PROVIDER.config };

describe('report reuse in the catalog security scan', () => {
  it('reuses a report only with the same provider version, settings and policy', () => {
    assert.equal(matches(report(), identity), true);
    assert.equal(matches(report({ version: '9.9.9' }), identity), false);
    assert.equal(matches(report({ config: 'sha256:other' }), identity), false);
    assert.equal(matches(report({ policy: POLICY_VERSION + 1 }), identity), false);
  });

  it('reuses a report only for the same skill digest and closure digest', () => {
    const made = { ...NATIVE_PROVIDER, skillDigest: 'sha256:skill', closureDigest: 'sha256:closure' };
    const stored = { ...report(), subject: { closureDigest: 'sha256:closure', skillDigest: 'sha256:skill' }, provider: made } as unknown as SecurityReport;
    assert.equal(matches(stored, { ...identity, skillDigest: 'sha256:skill', closureDigest: 'sha256:closure' }), true);
    assert.equal(matches(stored, { ...identity, skillDigest: 'sha256:other', closureDigest: 'sha256:closure' }), false);
    assert.equal(matches(stored, { ...identity, skillDigest: 'sha256:skill', closureDigest: 'sha256:other' }), false);
  });

  it('never reuses a partial, failed or unavailable report', () => {
    for (const state of ['partial', 'failed', 'unavailable']) {
      assert.equal(matches({ ...report(), state } as unknown as SecurityReport, identity), false);
    }
  });

  it('never reuses a report for a skill whose closure could not be made', () => {
    assert.equal(matches(report({ closureDigest: null }), identity), false);
  });

  it('reuses a SkillSpector report only with the same advisory snapshot', () => {
    const skill = (snapshot: string | null) => ({ state: 'complete', provider: { name: 'skillspector', version: '2.14.0' }, advisories: { snapshot: snapshot === null ? null : { digest: snapshot, takenAt: '2026-12-01T00:00:00.000Z' } }, subject: { closureDigest: 'sha256:abc' }, policy: { version: POLICY_VERSION } }) as unknown as SecurityReport;
    assert.equal(matches(skill('sha256:one'), { name: 'skillspector', version: '2.14.0', advisories: 'sha256:one' }), true);
    assert.equal(matches(skill('sha256:one'), { name: 'skillspector', version: '2.14.0', advisories: 'sha256:two' }), false);
    assert.equal(matches(skill(null), { name: 'skillspector', version: '2.14.0', advisories: 'sha256:one' }), false);
    assert.equal(matches(skill(null), { name: 'skillspector', version: '2.14.0', advisories: null }), true);
  });

  it('scans a SkillSpector skill again when only its settings differ', () => {
    const stored = { state: 'complete', provider: { name: 'skillspector', version: '2.14.0', config: 'sha256:args-a' }, advisories: { snapshot: null }, subject: { closureDigest: 'sha256:abc' }, policy: { version: POLICY_VERSION } } as unknown as SecurityReport;
    assert.equal(matches(stored, { name: 'skillspector', version: '2.14.0', config: 'sha256:args-a', advisories: null }), true);
    assert.equal(matches(stored, { name: 'skillspector', version: '2.14.0', config: 'sha256:args-b', advisories: null }), false);
  });

  it('keeps a SkillSpector report apart from a native one', () => {
    assert.equal(matches(report({ name: 'skillspector' }), { name: 'skillspector', version: '2.14.0' }), false);
  });
});
