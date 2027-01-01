// Turns `dbg.security/v1` reports into the public form. A report counts for a
// skill only when it was made for the same skill digest and the same closure.

import { ScanError } from '../scanner/errors.ts';
import { PUBLIC_SECURITY_SCHEMA_V2, validatePublicFileV2 } from './security-v2.ts';
import { compareStrings } from '../scanner/hash.ts';
import { SECURITY_SCHEMA_VERSION, SEVERITIES, type SecurityReport, type Severity } from '../security/types.ts';
import { clip } from './text.ts';
import type { CatalogSecurity, CatalogSkill } from './types.ts';
import { LIMITS } from './validate.ts';

/** Checks what the catalog reads. The report's own module owns the full contract. */
export function parseSecurityReport(value: unknown): SecurityReport {
  const report = value as SecurityReport;
  const text = (item: unknown) => typeof item === 'string';
  const textOrNull = (item: unknown) => item === null || text(item);
  const count = (item: unknown) => Number.isSafeInteger(item) && (item as number) >= 0;
  const time = (item: unknown) => text(item) && !Number.isNaN(Date.parse(item as string));
  const finding = (item: SecurityReport['findings'][number] | null) =>
    text(item?.rule) && text(item?.message) && textOrNull(item?.category) && textOrNull(item?.path) && (item?.line === null || count(item?.line)) && SEVERITIES.includes(item?.severity as Severity);
  const ok =
    report?.schemaVersion === SECURITY_SCHEMA_VERSION &&
    text(report.id) &&
    ['dbg-static', 'skillspector'].includes(report.provider?.name) &&
    textOrNull(report.provider.version) &&
    text(report.subject?.skill) &&
    textOrNull(report.subject.skillDigest) &&
    textOrNull(report.subject.closureDigest) &&
    count(report.scope?.files) &&
    (report.scope.analyzed === null || count(report.scope.analyzed)) &&
    ['complete', 'partial', 'failed', 'unavailable'].includes(report.state) &&
    Array.isArray(report.reasons) && report.reasons.every((item) => text(item?.message)) &&
    (report.state === 'complete' || report.reasons.length > 0) &&
    Array.isArray(report.findings) && report.findings.every(finding) &&
    Array.isArray(report.suppressed) &&
    ['checked', 'not-checked', 'partial'].includes(report.advisories?.state) &&
    ['blocked', 'needs-review', 'no-blocking-findings'].includes(report.policy?.decision) &&
    Array.isArray(report.policy.reasons) && report.policy.reasons.every(text) &&
    time(report.time?.finishedAt) &&
    (report.time.expiresAt === null || time(report.time.expiresAt));
  if (!ok) throw new ScanError('invalid-input', `A security report is not a valid ${SECURITY_SCHEMA_VERSION} document.`);
  return report;
}

export type SecurityBySkill = ReadonlyMap<string, readonly SecurityReport[]>;

export function groupBySkill(reports: readonly SecurityReport[]): SecurityBySkill {
  const groups = new Map<string, SecurityReport[]>();
  for (const report of reports) groups.set(report.subject.skill, [...(groups.get(report.subject.skill) ?? []), report]);
  return groups;
}

/** The newest matching report of each provider. */
export function securityFor(skill: Pick<CatalogSkill, 'digest' | 'closureDigest'>, reports: readonly SecurityReport[]): CatalogSecurity[] {
  if (skill.digest === null || skill.closureDigest === null) return [];
  const newest = new Map<string, SecurityReport>();
  const matching = reports.filter((item) => item.subject.skillDigest === skill.digest && item.subject.closureDigest === skill.closureDigest);
  for (const report of [...matching].sort((a, b) => Date.parse(a.time.finishedAt) - Date.parse(b.time.finishedAt) || compareStrings(a.id, b.id))) newest.set(report.provider.name, report);
  return [...newest.values()].sort((a, b) => compareStrings(a.provider.name, b.provider.name)).map(publicForm);
}

export function publicForm(report: SecurityReport): CatalogSecurity {
  const counts = Object.fromEntries(SEVERITIES.map((name) => [name, report.findings.filter((item) => item.severity === name).length])) as Record<Severity, number>;
  const findings = [...report.findings].sort((a, b) =>
    SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || compareStrings(a.path ?? '', b.path ?? '') || (a.line ?? 0) - (b.line ?? 0) || compareStrings(a.rule, b.rule) || compareStrings(a.message, b.message));
  const reasons = new Set([...report.reasons.map((item) => item.message), ...report.policy.reasons].map((item) => clip(item, LIMITS.text)));
  return {
    provider: report.provider.name,
    providerVersion: report.provider.version === null ? null : clip(report.provider.version, 100) || null,
    state: report.state,
    decision: report.policy.decision,
    reasons: [...reasons],
    counts,
    findings: findings.slice(0, LIMITS.findings).map((item) => ({
      rule: clip(item.rule, LIMITS.name) || 'unnamed',
      category: item.category === null ? null : clip(item.category, LIMITS.text),
      severity: item.severity,
      path: item.path === null ? null : clip(item.path, LIMITS.path),
      line: item.line,
      // Upstream text can be quoted in a message. The public form keeps 160 characters at most.
      message: clip(item.message, 160),
    })),
    suppressed: report.suppressed.length,
    files: { analyzed: report.scope.analyzed, total: report.scope.files },
    advisories: report.advisories.state,
    analyzedAt: new Date(report.time.finishedAt).toISOString(),
    expiresAt: report.time.expiresAt === null ? null : new Date(report.time.expiresAt).toISOString(),
  };
}

export const PUBLIC_SECURITY_SCHEMA = 'dbg.catalog-security/v1';

/** One skill version's public scan evidence, keyed by its digests only. */
export interface PublicSecurityEntry {
  digest: string;
  closureDigest: string;
  security: CatalogSecurity[];
}

/**
 * The excerpt-free file that the site build reads. It keeps only the newest
 * report of each provider for each skill digest and closure digest pair.
 */
export function publicSecurityFile(reports: readonly SecurityReport[]): { schemaVersion: string; entries: PublicSecurityEntry[] } {
  const pairs = new Map<string, { digest: string; closureDigest: string }>();
  for (const report of reports) {
    const { skillDigest, closureDigest } = report.subject;
    if (skillDigest !== null && closureDigest !== null) pairs.set(`${skillDigest}\0${closureDigest}`, { digest: skillDigest, closureDigest });
  }
  const entries = [...pairs.values()]
    .map(({ digest, closureDigest }) => ({ digest, closureDigest, security: securityFor({ digest, closureDigest }, reports) }))
    .filter((entry) => entry.security.length > 0)
    .sort((a, b) => compareStrings(a.digest, b.digest) || compareStrings(a.closureDigest, b.closureDigest));
  return { schemaVersion: PUBLIC_SECURITY_SCHEMA, entries };
}

/**
 * Puts the public evidence on each skill whose digests match an entry, and
 * recounts the skills with a complete scan. Entries for other versions are ignored.
 */
export function attachSecurity<T extends { skills: Array<Pick<CatalogSkill, 'digest' | 'closureDigest' | 'security'>>; counts: { securityComplete: number; builtinComplete: number } }>(catalog: T, file: unknown): T {
  const value = file as { schemaVersion?: unknown; entries?: unknown };
  if (value?.schemaVersion === PUBLIC_SECURITY_SCHEMA_V2) validatePublicFileV2(value);
  if ((value?.schemaVersion !== PUBLIC_SECURITY_SCHEMA && value?.schemaVersion !== PUBLIC_SECURITY_SCHEMA_V2) || !Array.isArray(value.entries)) throw new ScanError('invalid-input', `The security file is not a ${PUBLIC_SECURITY_SCHEMA} document.`);
  const byKey = new Map<string, CatalogSecurity[]>();
  for (const entry of value.entries as PublicSecurityEntry[]) byKey.set(`${entry.digest}\0${entry.closureDigest}`, entry.security);
  for (const skill of catalog.skills) {
    if (skill.digest === null || skill.closureDigest === null) continue;
    skill.security = byKey.get(`${skill.digest}\0${skill.closureDigest}`) ?? [];
  }
  catalog.counts.securityComplete = catalog.skills.filter((skill) => skill.security.some((report) => report.provider === 'skillspector' && report.state === 'complete')).length;
  catalog.counts.builtinComplete = catalog.skills.filter((skill) => skill.security.some((report) => report.provider === 'dbg-static' && report.state === 'complete')).length;
  return catalog;
}
