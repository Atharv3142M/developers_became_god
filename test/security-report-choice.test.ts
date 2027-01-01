import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chooseReport, securityFor } from '../src/catalog/security.ts';
import type { SecurityReport } from '../src/security/types.ts';

const DIGEST = `sha256:${'d'.repeat(64)}`;
const CLOSURE = `sha256:${'c'.repeat(64)}`;

function report(id: string, state: string, finishedAt: string, options: { decision?: string; rule?: string; expiresAt?: string | null } = {}): SecurityReport {
  return {
    id,
    schemaVersion: 'dbg.security/v1',
    provider: { name: 'dbg-static', version: '1.0.0-rc.1', rules: '1', config: `sha256:${'e'.repeat(64)}`, usedModel: false },
    subject: { source: 'github:1', alias: 'o/r', commit: 'c'.repeat(40), skill: 'github:1:skills/x', skillDigest: DIGEST, closureDigest: CLOSURE },
    scope: { files: 1, analyzed: 1 },
    state,
    reasons: state === 'complete' ? [] : [{ code: 'x', message: 'The analysis is partial.' }],
    findings: options.rule ? [{ rule: options.rule, message: 'An HTML comment. A rendered page hides it, but an agent reads it.', category: null, severity: 'low', path: 'SKILL.md', line: 3, excerpt: null }] : [],
    suppressed: [],
    advisories: { state: 'not-checked', mode: null, snapshot: null },
    upstream: null,
    policy: { version: 1, decision: options.decision ?? 'no-blocking-findings', reasons: [] },
    time: { startedAt: finishedAt, finishedAt, expiresAt: options.expiresAt === undefined ? '2027-02-01T00:00:00.000Z' : options.expiresAt },
  } as unknown as SecurityReport;
}

const NOW = Date.parse('2027-01-10T00:00:00.000Z');

describe('report choice', () => {
  it('takes the newest complete report that has not expired', () => {
    const older = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const newer = report('b', 'complete', '2027-01-03T00:00:00.000Z');
    assert.equal(chooseReport([newer, older], NOW)?.report.id, 'b');
    assert.equal(chooseReport([older, newer], NOW)?.report.id, 'b');
  });

  it('never treats an expired complete report as complete', () => {
    const expired = report('old', 'complete', '2027-01-02T00:00:00.000Z', { expiresAt: '2027-01-05T00:00:00.000Z' });
    const choice = chooseReport([expired], NOW);
    assert.equal(choice?.outOfDate, true);
    assert.equal(choice?.needsRescan, true);
    assert.deepEqual(securityFor({ digest: DIGEST, closureDigest: CLOSURE }, [expired], NOW), []);
  });

  it('keeps a newer partial report that disagrees, uses the stricter decision and asks for a rescan', () => {
    const complete = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const partial = report('b', 'partial', '2027-01-04T00:00:00.000Z', { decision: 'blocked' });
    const choice = chooseReport([complete, partial], NOW);
    assert.equal(choice?.report.id, 'b');
    assert.equal(choice?.needsRescan, true);
  });

  it('keeps a newer partial report with a finding the complete one lacks, and asks for a rescan', () => {
    const complete = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const partial = report('b', 'partial', '2027-01-04T00:00:00.000Z', { rule: 'hidden-comment' });
    assert.equal(chooseReport([complete, partial], NOW)?.needsRescan, true);
  });

  it('keeps the choice when a newer partial report agrees, but asks for a rescan', () => {
    const complete = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const partial = report('b', 'partial', '2027-01-04T00:00:00.000Z');
    const choice = chooseReport([complete, partial], NOW);
    assert.equal(choice?.report.id, 'a');
    assert.equal(choice?.needsRescan, true);
  });

  it('breaks a tie by id, whatever the order of the reports', () => {
    const first = report('a', 'complete', '2027-01-02T00:00:00.000Z');
    const second = report('b', 'complete', '2027-01-02T00:00:00.000Z');
    assert.equal(chooseReport([first, second], NOW)?.report.id, 'b');
    assert.equal(chooseReport([second, first], NOW)?.report.id, 'b');
  });

  it('returns null for no reports', () => {
    assert.equal(chooseReport([], NOW), null);
  });
});
