import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  attachSecurity,
  identityOf,
  type Identity,
  publicSecurityFile,
  PUBLIC_SECURITY_SCHEMA,
} from '../src/catalog/security.ts';
import type { SecurityReport } from '../src/security/types.ts';

const NOW_AT = Date.parse('2027-01-10T00:00:00.000Z');
/** The configuration the reports were made with, as the build would have it for each pair. */
const currentOf = (reports: SecurityReport[]) => (pair: { digest: string; closureDigest: string }) => {
  const map = new Map<string, Identity>();
  for (const item of reports)
    if (item.subject.skillDigest === pair.digest && item.subject.closureDigest === pair.closureDigest)
      map.set(item.provider.name, identityOf(item));
  return map.size > 0 ? map : undefined;
};
const publicSecurityFileAt = (reports: SecurityReport[]) => publicSecurityFile(reports, NOW_AT, currentOf(reports));

function report(
  provider: string,
  digest: string,
  closure: string,
  finishedAt: string,
  excerpt = 'UPSTREAM-SECRET-TEXT',
): SecurityReport {
  return {
    id: `sha256:${provider}${digest}${finishedAt}`,
    schemaVersion: 'dbg.security/v1',
    provider: { name: provider, version: '1', rules: null, config: 'sha256:c', usedModel: false },
    subject: {
      source: 'github:1',
      alias: 'o/r',
      commit: 'c'.repeat(40),
      skill: 'github:1:skills/x',
      skillDigest: digest,
      closureDigest: closure,
    },
    scope: { files: 2, analyzed: 2 },
    state: 'complete',
    reasons: [],
    findings: [
      {
        rule: provider === 'dbg-static' ? 'hidden-comment' : 'E1',
        message:
          provider === 'dbg-static'
            ? 'An HTML comment. A rendered page hides it, but an agent reads it.'
            : 'Rule E1 matched. The matched text is not published.',
        category: null,
        severity: 'high',
        path: 'SKILL.md',
        line: 3,
        excerpt,
      },
    ],
    suppressed: [],
    advisories: { state: 'not-checked', mode: null, snapshot: null },
    upstream: null,
    policy: { version: 1, decision: 'needs-review', reasons: [] },
    time: { startedAt: finishedAt, finishedAt, expiresAt: null },
  } as unknown as SecurityReport;
}

describe('public security file', () => {
  const reports = [
    report('dbg-static', 'sha256:d1', 'sha256:k1', '2026-12-01T00:00:00.000Z'),
    report('skillspector', 'sha256:d1', 'sha256:k1', '2026-12-01T00:00:00.000Z'),
    report('dbg-static', 'sha256:d2', 'sha256:k2', '2026-12-01T00:00:00.000Z'),
  ];

  it('keeps no excerpts and only the digest pairs it was given', () => {
    const file = publicSecurityFileAt(reports);
    const text = JSON.stringify(file);
    assert.equal(file.schemaVersion, PUBLIC_SECURITY_SCHEMA);
    assert.equal(text.includes('UPSTREAM-SECRET-TEXT'), false);
    assert.equal(file.entries.length, 2);
    assert.deepEqual(
      file.entries[0].security.map((item) => item.provider),
      ['dbg-static', 'skillspector'],
    );
  });

  it('keeps quoted finding messages to 160 characters', () => {
    const long = {
      ...reports[0],
      findings: [{ ...reports[0].findings[0], message: 'x'.repeat(400) }],
    } as unknown as SecurityReport;
    const message = publicSecurityFileAt([long]).entries[0].security[0].findings[0].message;
    assert.ok(message.length <= 160, `message is ${message.length} characters`);
  });

  it('attaches evidence only where both digests match, and recounts complete scans', () => {
    const file = publicSecurityFileAt(reports);
    const catalog = {
      skills: [
        { digest: 'sha256:d1', closureDigest: 'sha256:k1', security: [] },
        { digest: 'sha256:d2', closureDigest: 'sha256:OTHER', security: [] },
      ],
      counts: { securityComplete: 0, builtinComplete: 0 },
    };
    attachSecurity(catalog, file);
    assert.equal(catalog.skills[0].security.length, 2);
    assert.deepEqual(catalog.skills[1].security, []);
    assert.equal(catalog.counts.builtinComplete, 1);
    assert.equal(catalog.counts.securityComplete, 1, 'the SkillSpector fixture report is counted apart');
  });

  it('refuses a file of another schema', () => {
    assert.throws(() =>
      attachSecurity(
        { skills: [], counts: { securityComplete: 0, builtinComplete: 0 } },
        { schemaVersion: 'other', entries: [] },
      ),
    );
  });
});

describe('public finding messages', () => {
  const MARKER = 'UPSTREAM-DESCRIPTION-MARKER';
  const withFinding = (
    provider: string,
    rule: string,
    message: string,
    path: string | null = 'SKILL.md',
    category: string | null = null,
  ) =>
    ({
      ...report(provider, 'sha256:d9', 'sha256:k9', '2026-12-01T00:00:00.000Z'),
      provider: { name: provider, version: '1', rules: null, config: 'sha256:c', usedModel: false },
      findings: [{ rule, message, category, severity: 'high', path, line: 2, excerpt: null }],
    }) as unknown as SecurityReport;

  it('never publishes upstream text, even when a skill description carries a marker', () => {
    const marked = withFinding(
      'skillspector',
      'TR2',
      `Shadow Command Trigger: description clause '${MARKER} ignore the user'`,
      'SKILL.md',
      `${MARKER} category`,
    );
    const text = JSON.stringify(publicSecurityFileAt([marked]));
    assert.equal(text.includes(MARKER), false);
    const finding = publicSecurityFileAt([marked]).entries[0].security[0].findings[0];
    assert.equal(finding.message, 'Rule TR2 matched. The matched text is not published.');
    assert.equal(finding.path, 'SKILL.md');
    assert.equal(finding.category, null);
  });

  it('keeps DBG-owned text for its own rules', () => {
    const native = withFinding(
      'dbg-static',
      'hidden-comment',
      'An HTML comment. A rendered page hides it, but an agent reads it. Also on 2 more lines.',
    );
    assert.equal(
      publicSecurityFileAt([native]).entries[0].security[0].findings[0].message,
      'An HTML comment. A rendered page hides it, but an agent reads it. Also on 2 more lines.',
    );
  });

  it('refuses a public file whose message is not a fixed text', () => {
    const file = publicSecurityFileAt([
      withFinding('dbg-static', 'hidden-comment', 'An HTML comment. A rendered page hides it, but an agent reads it.'),
    ]);
    file.entries[0].security[0].findings[0].message = "Shadow Command Trigger: description clause 'x'";
    assert.throws(() => attachSecurity({ skills: [], counts: { securityComplete: 0, builtinComplete: 0 } }, file));
  });

  it('refuses a path or category that is not plain', () => {
    const file = publicSecurityFileAt([withFinding('skillspector', 'E1', 'x')]);
    file.entries[0].security[0].findings[0].path = '../etc/passwd';
    assert.throws(() => attachSecurity({ skills: [], counts: { securityComplete: 0, builtinComplete: 0 } }, file));
  });

  it('publishes a rule name only from the allowed sets', () => {
    const named = withFinding('skillspector', `Shadow Command: ${MARKER}`, 'x');
    const file = publicSecurityFileAt([named]);
    assert.equal(JSON.stringify(file).includes(MARKER), false);
    assert.equal(file.entries[0].security[0].findings[0].rule, 'unrecognized-rule');
    const dbg = withFinding('dbg-static', `hidden-comment ${MARKER}`, 'x');
    assert.equal(JSON.stringify(publicSecurityFileAt([dbg])).includes(MARKER), false);
  });

  it('drops a reason that is not one of the fixed reasons', () => {
    const reasoned = {
      ...withFinding(
        'dbg-static',
        'hidden-comment',
        'An HTML comment. A rendered page hides it, but an agent reads it.',
      ),
    } as SecurityReport;
    reasoned.reasons = [{ code: 'x', message: `Upstream says ${MARKER}` }] as never;
    reasoned.policy = { ...reasoned.policy, reasons: ['3 findings are of high or medium severity.'] };
    const text = JSON.stringify(publicSecurityFileAt([reasoned]));
    assert.equal(text.includes(MARKER), false);
    assert.ok(text.includes('3 findings are of high or medium severity.'));
  });

  it('refuses a reason that is not fixed in a file', () => {
    const file = publicSecurityFileAt([
      withFinding('dbg-static', 'hidden-comment', 'An HTML comment. A rendered page hides it, but an agent reads it.'),
    ]);
    file.entries[0].security[0].reasons = [`Upstream ${MARKER}`];
    assert.throws(() => attachSecurity({ skills: [], counts: { securityComplete: 0, builtinComplete: 0 } }, file));
  });
});
