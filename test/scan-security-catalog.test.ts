import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { matches } from '../scripts/scan-security-catalog.ts';
import { NATIVE_PROVIDER } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityReport } from '../src/security/types.ts';

function report(overrides: Partial<SecurityReport['provider']> & { closureDigest?: string | null; policy?: number } = {}): SecurityReport {
  const { closureDigest = 'sha256:abc', policy = POLICY_VERSION, ...provider } = overrides;
  return {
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

  it('never reuses a report for a skill whose closure could not be made', () => {
    assert.equal(matches(report({ closureDigest: null }), identity), false);
  });

  it('keeps a SkillSpector report apart from a native one', () => {
    assert.equal(matches(report({ name: 'skillspector' }), { name: 'skillspector', version: '2.14.0' }), false);
  });
});
