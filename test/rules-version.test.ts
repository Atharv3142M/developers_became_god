import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { createHash } from 'node:crypto';
import { identityOf } from '../src/catalog/security.ts';
import { RULES_VERSION } from '../src/evidence/findings.ts';
import { NATIVE_PROVIDER } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityReport } from '../src/security/types.ts';

/** The digest of src/evidence/findings.ts as it was when each rules version was raised. */
const RECORDED: Record<number, string> = {
  1: 'sha256:4570bd70052e1b31a940516935425f1655b9f28eb09688035bf1fa8bcd031a5a',
};

describe('the built-in rules version', () => {
  it('changes only with the rules: a change to findings.ts without a new version fails here', async () => {
    const text = await readFile(new URL('../src/evidence/findings.ts', import.meta.url));
    const digest = `sha256:${createHash('sha256').update(text).digest('hex')}`;
    assert.equal(
      digest,
      RECORDED[RULES_VERSION],
      'findings.ts changed. Raise RULES_VERSION, record the new digest here, and rescan the built-in checks.',
    );
  });

  it('does not make a built-in report out of date when only the package version changes', () => {
    const report = (version: string) =>
      ({
        state: 'complete',
        provider: { ...NATIVE_PROVIDER, version, rules: String(RULES_VERSION) },
        subject: { skillDigest: 'sha256:a', closureDigest: 'sha256:b' },
        advisories: { snapshot: null },
        policy: { version: POLICY_VERSION },
      }) as unknown as SecurityReport;
    assert.deepEqual(identityOf(report('1.0.0')), identityOf(report('1.0.1')));
  });

  it('keeps the package version for SkillSpector, which is a different program', () => {
    const skill = (version: string) =>
      ({
        state: 'complete',
        provider: { name: 'skillspector', version, rules: null, config: 'sha256:c' },
        subject: { skillDigest: 'sha256:a', closureDigest: 'sha256:b' },
        advisories: { snapshot: null },
        policy: { version: POLICY_VERSION },
      }) as unknown as SecurityReport;
    assert.notDeepEqual(identityOf(skill('2.14.0')), identityOf(skill('2.15.0')));
  });
});
