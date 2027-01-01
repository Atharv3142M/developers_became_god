// Turns `dbg.security/v1` reports into the public form. A report counts for a
// skill only when it was made for the same skill digest and the same closure.

import { RULES } from '../evidence/findings.ts';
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
    text(item?.rule) &&
    text(item?.message) &&
    textOrNull(item?.category) &&
    textOrNull(item?.path) &&
    (item?.line === null || count(item?.line)) &&
    SEVERITIES.includes(item?.severity as Severity);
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
    Array.isArray(report.reasons) &&
    report.reasons.every((item) => text(item?.message)) &&
    (report.state === 'complete' || report.reasons.length > 0) &&
    Array.isArray(report.findings) &&
    report.findings.every(finding) &&
    Array.isArray(report.suppressed) &&
    ['checked', 'not-checked', 'partial'].includes(report.advisories?.state) &&
    ['blocked', 'needs-review', 'no-blocking-findings'].includes(report.policy?.decision) &&
    Array.isArray(report.policy.reasons) &&
    report.policy.reasons.every(text) &&
    time(report.time?.finishedAt) &&
    (report.time.expiresAt === null || time(report.time.expiresAt));
  if (!ok)
    throw new ScanError('invalid-input', `A security report is not a valid ${SECURITY_SCHEMA_VERSION} document.`);
  return report;
}

export type SecurityBySkill = ReadonlyMap<string, readonly SecurityReport[]>;

export function groupBySkill(reports: readonly SecurityReport[]): SecurityBySkill {
  const groups = new Map<string, SecurityReport[]>();
  for (const report of reports) groups.set(report.subject.skill, [...(groups.get(report.subject.skill) ?? []), report]);
  return groups;
}

/** The newest matching report of each provider. */
export function securityFor(
  skill: Pick<CatalogSkill, 'digest' | 'closureDigest'>,
  reports: readonly SecurityReport[],
): CatalogSecurity[] {
  if (skill.digest === null || skill.closureDigest === null) return [];
  const newest = new Map<string, SecurityReport>();
  const matching = reports.filter(
    (item) => item.subject.skillDigest === skill.digest && item.subject.closureDigest === skill.closureDigest,
  );
  for (const report of [...matching].sort(
    (a, b) => Date.parse(a.time.finishedAt) - Date.parse(b.time.finishedAt) || compareStrings(a.id, b.id),
  ))
    newest.set(report.provider.name, report);
  return [...newest.values()].sort((a, b) => compareStrings(a.provider.name, b.provider.name)).map(publicForm);
}

/** The only shape a public finding message may take: DBG's own rule text, plus a line count. */
const LINE_NOTE = / Also on \d{1,4} more lines?\.$/;
const PATH = /^[A-Za-z0-9._@+ -]{1,80}(\/[A-Za-z0-9._@+ -]{1,80}){0,7}$/;
/** The categories SkillSpector assigns. Any other label is dropped, because it could be upstream text. */
const CATEGORIES = new Set([
  'MCP Rug Pull',
  'Data Exfiltration',
  'Privilege Escalation',
  'analysis-evasion',
  'Excessive Agency',
  'Agent Snooping',
  'Tool Misuse',
  'Dangerous Code Execution',
  'Supply Chain',
  'Rogue Agent',
  'MCP Least Privilege',
  'Prompt Injection',
  'YARA Match',
  'Anti-Refusal',
  'Data Flow',
  'Trigger Abuse',
  'System Prompt Leakage',
  'Memory Poisoning',
  'Output Handling',
  'Server-Side Request Forgery',
]);

/** SkillSpector's rule codes are short: two to four capitals, then one or two digits. */
const SKILLSPECTOR_RULE = /^[A-Z]{1,4}\d{1,2}$/;

/** The rule name as it may appear publicly, or null. DBG's own keys for DBG's rules; a strict code for SkillSpector's. */
export function publicRule(provider: string, rule: string): string | null {
  if (provider === 'dbg-static') return Object.hasOwn(RULES, rule) ? rule : null;
  if (provider === 'skillspector') return SKILLSPECTOR_RULE.test(rule) ? rule : null;
  return null;
}

/** Reasons DBG writes itself. Counts inside them are the only variable part. */
const REASON_TEXTS = new Set([
  'SkillSpector says that its analysis is incomplete.',
  'Some files are not text, so they were not checked.',
  'Some files were not analyzed, or only in part.',
  'Some of its checks did not finish.',
  'Some references to other skills or files are unresolved. What they point to was not analyzed.',
  'The analysis failed.',
  'The analysis is partial.',
  'The report lists fewer findings than it counts.',
  'The text names local files that are not in the skill.',
  'This is not an approval. It does not prove that the skill is harmless.',
]);
const REASON_COUNT = /^\d{1,4} findings? (?:is|are) (?:of high or medium|critical or of unknown) severity\.$/;

export function isFixedReason(text: string): boolean {
  return REASON_TEXTS.has(text) || REASON_COUNT.test(text);
}

function nativeText(provider: string, rule: string): string | null {
  return provider === 'dbg-static' && Object.hasOwn(RULES, rule) ? RULES[rule as keyof typeof RULES] : null;
}

/** The fixed text for a rule. Upstream wording is never published, for any rule. */
export function fixedMessage(provider: string, rule: string): string {
  return nativeText(provider, rule) ?? `Rule ${rule} matched. The matched text is not published.`;
}

/** True only for a message DBG itself wrote for this provider and rule. */
export function isFixedMessage(provider: string, rule: string, message: string): boolean {
  const base = nativeText(provider, rule);
  if (base === null) return message === fixedMessage(provider, rule);
  return message === base || (message.startsWith(`${base} `) && LINE_NOTE.test(message.slice(base.length)));
}

/** A path is evidence, so it stays only when it is a short, plain relative path. */
export function publicPath(path: string | null): string | null {
  if (path === null) return null;
  return PATH.test(path) && !path.split('/').some((part) => part === '..' || part === '.') ? path : null;
}

export function publicCategory(category: string | null): string | null {
  return category !== null && CATEGORIES.has(category) ? category : null;
}

export function publicForm(report: SecurityReport): CatalogSecurity {
  const counts = Object.fromEntries(
    SEVERITIES.map((name) => [name, report.findings.filter((item) => item.severity === name).length]),
  ) as Record<Severity, number>;
  const findings = [...report.findings].sort(
    (a, b) =>
      SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) ||
      compareStrings(a.path ?? '', b.path ?? '') ||
      (a.line ?? 0) - (b.line ?? 0) ||
      compareStrings(a.rule, b.rule) ||
      compareStrings(a.message, b.message),
  );
  const reasons = new Set(
    [...report.reasons.map((item) => item.message), ...report.policy.reasons]
      .map((item) => clip(item, LIMITS.text))
      .filter(isFixedReason),
  );
  return {
    provider: report.provider.name,
    providerVersion: report.provider.version === null ? null : clip(report.provider.version, 100) || null,
    state: report.state,
    decision: report.policy.decision,
    reasons: [...reasons],
    counts,
    findings: findings.slice(0, LIMITS.findings).map((item) => {
      const rule = publicRule(report.provider.name, clip(item.rule, LIMITS.name)) ?? 'unrecognized-rule';
      return {
        rule,
        category: publicCategory(item.category),
        severity: item.severity,
        path: publicPath(item.path),
        line: item.line,
        // Upstream text can be quoted in a message, so only DBG's own fixed text is kept.
        message: isFixedMessage(report.provider.name, rule, item.message)
          ? item.message
          : fixedMessage(report.provider.name, rule),
      };
    }),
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
export function publicSecurityFile(reports: readonly SecurityReport[]): {
  schemaVersion: string;
  entries: PublicSecurityEntry[];
} {
  const pairs = new Map<string, { digest: string; closureDigest: string }>();
  for (const report of reports) {
    const { skillDigest, closureDigest } = report.subject;
    if (skillDigest !== null && closureDigest !== null)
      pairs.set(`${skillDigest}\0${closureDigest}`, { digest: skillDigest, closureDigest });
  }
  const entries = [...pairs.values()]
    .map(({ digest, closureDigest }) => ({
      digest,
      closureDigest,
      security: securityFor({ digest, closureDigest }, reports),
    }))
    .filter((entry) => entry.security.length > 0)
    .sort((a, b) => compareStrings(a.digest, b.digest) || compareStrings(a.closureDigest, b.closureDigest));
  return { schemaVersion: PUBLIC_SECURITY_SCHEMA, entries };
}

/**
 * Puts the public evidence on each skill whose digests match an entry, and
 * recounts the skills with a complete scan. Entries for other versions are ignored.
 */
export function attachSecurity<
  T extends {
    skills: Array<Pick<CatalogSkill, 'digest' | 'closureDigest' | 'security'>>;
    counts: { securityComplete: number; builtinComplete: number };
  },
>(catalog: T, file: unknown): T {
  const value = file as { schemaVersion?: unknown; entries?: unknown };
  if (value?.schemaVersion === PUBLIC_SECURITY_SCHEMA_V2) validatePublicFileV2(value);
  if (
    (value?.schemaVersion !== PUBLIC_SECURITY_SCHEMA && value?.schemaVersion !== PUBLIC_SECURITY_SCHEMA_V2) ||
    !Array.isArray(value.entries)
  )
    throw new ScanError('invalid-input', `The security file is not a ${PUBLIC_SECURITY_SCHEMA} document.`);
  const byKey = new Map<string, CatalogSecurity[]>();
  for (const entry of value.entries as PublicSecurityEntry[]) {
    for (const security of entry.security ?? []) {
      for (const reason of security.reasons ?? []) {
        if (!isFixedReason(reason)) throw new ScanError('invalid-input', 'A public reason is not a fixed text.');
      }
      for (const item of security.findings ?? []) {
        if (publicRule(security.provider, item.rule) !== item.rule)
          throw new ScanError('invalid-input', 'A public finding has a rule name that is not allowed.');
        if (!isFixedMessage(security.provider, item.rule, item.message))
          throw new ScanError(
            'invalid-input',
            `A public finding for ${item.rule} carries text that is not a fixed message.`,
          );
        if (publicPath(item.path) !== item.path)
          throw new ScanError('invalid-input', `A public finding for ${item.rule} has a path that is not allowed.`);
        if (publicCategory(item.category) !== item.category)
          throw new ScanError('invalid-input', `A public finding for ${item.rule} has a category that is not allowed.`);
      }
    }
    byKey.set(`${entry.digest}\0${entry.closureDigest}`, entry.security);
  }
  for (const skill of catalog.skills) {
    if (skill.digest === null || skill.closureDigest === null) continue;
    skill.security = byKey.get(`${skill.digest}\0${skill.closureDigest}`) ?? [];
  }
  catalog.counts.securityComplete = catalog.skills.filter((skill) =>
    skill.security.some((report) => report.provider === 'skillspector' && report.state === 'complete'),
  ).length;
  catalog.counts.builtinComplete = catalog.skills.filter((skill) =>
    skill.security.some((report) => report.provider === 'dbg-static' && report.state === 'complete'),
  ).length;
  return catalog;
}
