// Reviewed exceptions and the decision. There is no decision that approves a
// skill: the best one says that nothing found here blocks a review.

import { visible } from '../evidence/findings.ts';
import { ScanError } from '../scanner/errors.ts';
import type { Closure } from './closure.ts';
import type { Analysis } from './provider.ts';
import type { SecurityFinding, SecurityReport } from './types.ts';

/** Raise this when the same analysis could get another decision. */
export const POLICY_VERSION = 1;
/** Later, a complete external analysis has to be repeated. */
export const MAX_AGE_DAYS = 30;
/** An older advisory snapshot counts as a partial lookup. */
export const MAX_ADVISORY_AGE_DAYS = 14;
const DAY = 86_400_000;

export const EXCEPTIONS_SCHEMA_VERSION = 'dbg.security-exceptions/v1';
const MAX_EXCEPTION_DAYS = 366;

/** One finding that a person read and accepted, in one exact version. */
export interface SecurityException {
  provider: SecurityReport['provider']['name'];
  rule: string;
  closureDigest: string;
  path: string;
  reason: string;
  reviewedBy: string;
  /** `YYYY-MM-DD`. It stops counting when that day starts, in UTC. */
  expires: string;
}

export function parseExceptions(value: unknown, now: Date): SecurityException[] {
  const fail = (message: string): never => {
    throw new ScanError('invalid-input', `The exceptions file is invalid: ${message}`);
  };
  const fields = ['provider', 'rule', 'closureDigest', 'path', 'reason', 'reviewedBy', 'expires'];
  const exact = (item: unknown, keys: string[]) => typeof item === 'object' && item !== null && Object.keys(item).sort().join() === [...keys].sort().join();
  if (!exact(value, ['schemaVersion', 'exceptions'])) fail('expected schemaVersion and exceptions, and nothing else.');
  const { schemaVersion, exceptions } = value as { schemaVersion: unknown; exceptions: unknown };
  if (schemaVersion !== EXCEPTIONS_SCHEMA_VERSION) fail(`schemaVersion must be ${EXCEPTIONS_SCHEMA_VERSION}.`);
  if (!Array.isArray(exceptions)) return fail('exceptions must be a list.');
  exceptions.forEach((item, index) => {
    const where = `exception ${index + 1}`;
    if (!exact(item, fields)) fail(`${where} needs exactly ${fields.join(', ')}.`);
    if (fields.some((field) => typeof item[field] !== 'string' || item[field].trim() === '' || item[field].length > 1_000)) fail(`${where} has an empty or invalid field.`);
    if (item.provider !== 'dbg-static' && item.provider !== 'skillspector') fail(`${where} names an unknown provider.`);
    if (!/^sha256:[0-9a-f]{64}$/.test(item.closureDigest)) fail(`${where} needs a full closure digest.`);
    const time = /^\d{4}-\d{2}-\d{2}$/.test(item.expires) ? Date.parse(`${item.expires}T00:00:00Z`) : NaN;
    if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== item.expires) fail(`${where} needs an expiry date such as 2027-01-31.`);
    if (time - now.getTime() > MAX_EXCEPTION_DAYS * DAY) fail(`${where} lasts longer than a year.`);
  });
  return exceptions as SecurityException[];
}

const severe = (finding: SecurityFinding) => finding.severity === 'critical' || finding.severity === 'unknown';

type Judged = Pick<SecurityReport, 'state' | 'reasons' | 'findings' | 'suppressed' | 'advisories' | 'policy'> & { expiresAt: string | null };

export function judge(closure: Closure, analysis: Analysis, exceptions: SecurityException[], now: Date): Judged {
  const findings: SecurityFinding[] = [];
  const suppressed: SecurityReport['suppressed'] = analysis.suppressed.map((item) => ({ ...item, by: 'provider' as const }));
  const expiries: number[] = [];
  let expired = 0;
  for (const finding of analysis.findings) {
    const matching = exceptions.filter((item) => item.provider === analysis.provider.name && item.rule === finding.rule && item.path === finding.path && item.closureDigest === closure.subject.closureDigest);
    const until = (item: SecurityException) => Date.parse(`${item.expires}T00:00:00Z`);
    const valid = matching.find((item) => until(item) > now.getTime());
    if (valid) {
      expiries.push(until(valid));
      suppressed.push({ finding, by: 'exception', reason: visible(`${valid.reason} (${valid.reviewedBy}, until ${valid.expires})`) });
    } else {
      if (matching.length > 0) expired += 1;
      findings.push(finding);
    }
  }

  let advisories = analysis.advisories;
  const snapshotAge = advisories.snapshot ? now.getTime() - Date.parse(advisories.snapshot.takenAt) : 0;
  const stale = snapshotAge > MAX_ADVISORY_AGE_DAYS * DAY;
  if (stale && advisories.state === 'checked') advisories = { ...advisories, state: 'partial' };
  if (analysis.state === 'complete' && analysis.provider.name === 'skillspector') {
    expiries.push(Date.parse(analysis.finishedAt) + MAX_AGE_DAYS * DAY);
    if (advisories.snapshot) expiries.push(Date.parse(advisories.snapshot.takenAt) + MAX_ADVISORY_AGE_DAYS * DAY);
  }

  const blocked: string[] = [];
  const review: string[] = [];
  const count = (items: unknown[], one: string, many: string) => `${items.length} ${items.length === 1 ? one : many}`;
  if (closure.refused.length > 0) blocked.push('The skill and what it needs could not be put together, so nothing was analyzed.');
  const active = findings.filter(severe);
  if (active.length > 0) blocked.push(`${count(active, 'finding is', 'findings are')} critical or of unknown severity.`);
  const hidden = suppressed.filter((item) => item.by === 'provider');
  if (hidden.some((item) => severe(item.finding))) blocked.push('The provider set aside a critical finding. DBG does not accept that.');
  else if (hidden.length > 0) review.push('The provider set aside findings.');
  if (closure.refused.length === 0 && analysis.state !== 'complete') {
    review.push({ partial: 'The analysis is partial.', failed: 'The analysis failed.', unavailable: 'The analysis was not done.' }[analysis.state]);
  }
  const notable = findings.filter((item) => item.severity === 'high' || item.severity === 'medium');
  if (notable.length > 0) review.push(`${count(notable, 'finding is', 'findings are')} of high or medium severity.`);
  if (suppressed.some((item) => item.by === 'exception' && severe(item.finding))) review.push('A critical finding is set aside by an exception.');
  if (expired > 0) review.push(`${expired} ${expired === 1 ? 'finding has' : 'findings have'} an expired exception.`);
  if (stale) review.push(`The advisory snapshot is older than ${MAX_ADVISORY_AGE_DAYS} days.`);
  review.push(...closure.cautions, ...analysis.cautions);

  const decision = blocked.length > 0 ? 'blocked' : review.length > 0 ? 'needs-review' : 'no-blocking-findings';
  return {
    state: analysis.state,
    reasons: analysis.reasons,
    findings,
    suppressed,
    advisories,
    policy: { version: POLICY_VERSION, decision, reasons: decision === 'no-blocking-findings' ? ['This is not an approval. It does not prove that the skill is harmless.'] : [...blocked, ...review] },
    expiresAt: expiries.length > 0 ? new Date(Math.min(...expiries)).toISOString() : null,
  };
}
