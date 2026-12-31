// Saved `dbg.security/v1` reports, read as evidence by the project commands and
// the Skill Passport. Nothing here starts a scanner. A report is an unsigned
// file that the user names, so it can stop an install but never approve one.

import { ScanError } from '../scanner/errors.ts';
import { sha256Hex } from '../scanner/hash.ts';
import { MAX_AGE_DAYS } from './policy.ts';
import { canonical } from './report.ts';
import { SECURITY_SCHEMA_VERSION, SEVERITIES, type SecurityReport } from './types.ts';

const MAX_REPORTS = 200;
const DAY = 86_400_000;

export interface SecurityEvidence {
  /** Module id of the skill. */
  skill: string;
  /** Null when no report covers this exact version. */
  provider: SecurityReport['provider']['name'] | null;
  report: string | null;
  closureDigest: string | null;
  /** `unknown` is never a pass. Neither is `no-blocking-findings`: it is not an approval. */
  standing: 'blocked' | 'needs-review' | 'no-blocking-findings' | 'unknown';
  reason: string;
  expiresAt: string | null;
}

/** Checks the output of `dbg-skills security --json` before anything in it is used. */
export function parseSecurityReports(text: string): SecurityReport[] {
  const fail = (message: string): never => {
    throw new ScanError('invalid-input', `The security report file is invalid: ${message}`);
  };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return fail('it is not JSON.');
  }
  const reports = Array.isArray(value) ? value : [value];
  if (reports.length === 0) fail('it has no report.');
  if (reports.length > MAX_REPORTS) fail(`it has more than ${MAX_REPORTS} reports.`);
  reports.forEach((report, index) => {
    if (typeof report !== 'object' || report === null || report.schemaVersion !== SECURITY_SCHEMA_VERSION) fail(`report ${index + 1} does not use ${SECURITY_SCHEMA_VERSION}.`);
    const { id, time, ...content } = report;
    if (id !== `sha256:${sha256Hex(canonical(content))}`) fail(`report ${index + 1} was changed after it was made.`);
    if (!wellFormed(report)) fail(`report ${index + 1} has missing or unknown values.`);
  });
  return reports as SecurityReport[];
}

const isTime = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) && !Number.isNaN(Date.parse(value));
const isDigest = (value: unknown) => value === null || (typeof value === 'string' && /^sha256:[0-9a-f]{64}$/.test(value));

function wellFormed({ provider, subject, state, reasons, findings, policy, time }: SecurityReport): boolean {
  return (provider?.name === 'dbg-static' || provider?.name === 'skillspector')
    && typeof subject?.skill === 'string' && isDigest(subject.closureDigest)
    && ['complete', 'partial', 'failed', 'unavailable'].includes(state)
    && Array.isArray(reasons) && (state === 'complete') === (reasons.length === 0)
    && Array.isArray(findings) && findings.every((item) => SEVERITIES.includes(item?.severity))
    && ['blocked', 'needs-review', 'no-blocking-findings'].includes(policy?.decision)
    && isTime(time?.finishedAt) && (time.expiresAt === null || isTime(time.expiresAt));
}

/** What the reports say about one skill, whose exact files have one of these digests. */
export function evidenceFor(reports: SecurityReport[], skill: { id: string; name: string }, digests: string[], now: Date): SecurityEvidence[] {
  const about = reports.filter((report) => report.subject.skill === skill.id);
  const matching = about.filter((report) => report.subject.closureDigest !== null && digests.includes(report.subject.closureDigest));
  if (matching.length === 0) {
    const reason = about.length > 0 ? `The security report on ${skill.name} is for other files than these.` : `No security report covers ${skill.name}.`;
    return [{ skill: skill.id, provider: null, report: null, closureDigest: null, standing: 'unknown', reason, expiresAt: null }];
  }
  return matching.map((report) => {
    const { provider, subject, time } = report;
    const limit = provider.name === 'skillspector' ? Date.parse(time.finishedAt) + MAX_AGE_DAYS * DAY : Infinity;
    const expires = Math.min(limit, time.expiresAt === null ? Infinity : Date.parse(time.expiresAt));
    const evidence: SecurityEvidence = {
      skill: skill.id, provider: provider.name, report: report.id, closureDigest: subject.closureDigest,
      ...standing(report, `${skill.name} (${provider.name})`),
      expiresAt: Number.isFinite(expires) ? new Date(expires).toISOString() : null,
    };
    if (evidence.standing !== 'blocked' && Date.parse(time.finishedAt) > now.getTime() + DAY) return { ...evidence, standing: 'unknown', reason: `The security report on ${skill.name} is dated in the future.` };
    return currentEvidence(evidence, skill.name, now);
  });
}

function standing(report: SecurityReport, label: string): Pick<SecurityEvidence, 'standing' | 'reason'> {
  const has = (...severities: string[]) => report.findings.some((item) => severities.includes(item.severity));
  if (report.policy.decision === 'blocked' || has('critical', 'unknown')) return { standing: 'blocked', reason: `A security report blocks ${label}. Read its findings.` };
  if (report.state !== 'complete') return { standing: 'unknown', reason: `The security analysis of ${label} is ${report.state}.` };
  if (report.policy.decision === 'needs-review' || has('high', 'medium')) return { standing: 'needs-review', reason: `The security report on ${label} needs a review.` };
  return { standing: 'no-blocking-findings', reason: `The security report on ${label} has no blocking findings. That is not an approval.` };
}

/** Evidence as it stands now. An expired report stops counting, unless it blocks. */
export function currentEvidence(evidence: SecurityEvidence, name: string, now: Date): SecurityEvidence {
  if (evidence.standing === 'blocked' || evidence.expiresAt === null || Date.parse(evidence.expiresAt) > now.getTime()) return evidence;
  return { ...evidence, standing: 'unknown', reason: `The security report on ${name} has expired.` };
}
