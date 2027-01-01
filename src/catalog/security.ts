// Turns `dbg.security/v1` reports into the public form. A report counts for a
// skill only when it was made for the same skill digest and the same closure.

import { RULES } from '../evidence/findings.ts';
import { ScanError } from '../scanner/errors.ts';
import { NATIVE_PROVIDER } from '../security/native.ts';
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

/** What the choice of a report found, beyond the report itself. */
export interface ReportChoice {
  report: SecurityReport;
  /** True when a newer or a stale report disagrees, or the choice is out of date. A new scan is queued. */
  needsRescan: boolean;
  /** True when the choice is out of date (expired, or made by another configuration). It is not published as current. */
  outOfDate: boolean;
}

/** The configuration a report was made with. Two reports with the same identity may be compared. */
export interface Identity {
  skillDigest: string | null;
  closureDigest: string | null;
  provider: string;
  providerVersion: string | null;
  rules: string | null;
  config: string;
  policy: number;
  advisories: string | null;
}

/**
 * The identity of a report. The built-in checks are identified by their rules version, not by the
 * package version, so a release does not make their reports out of date. RULES_VERSION changes
 * when a rule changes (tests/rules-version.test.ts fails otherwise).
 */
export function identityOf(report: SecurityReport): Identity {
  return {
    skillDigest: report.subject.skillDigest,
    closureDigest: report.subject.closureDigest,
    provider: report.provider.name,
    providerVersion: report.provider.name === NATIVE_PROVIDER.name ? null : report.provider.version,
    rules: report.provider.rules,
    config: report.provider.config,
    policy: report.policy.version,
    advisories: report.advisories.snapshot?.digest ?? null,
  };
}

const IDENTITY_FIELDS = [
  'skillDigest',
  'closureDigest',
  'provider',
  'providerVersion',
  'rules',
  'config',
  'policy',
  'advisories',
] as const;

/** Compares the fields in a fixed order, so the order of keys in an object never matters. */
export const sameIdentity = (a: Identity, b: Identity) =>
  IDENTITY_FIELDS.every((field) => (a[field] ?? null) === (b[field] ?? null));
const finishedOrder = (a: SecurityReport, b: SecurityReport) =>
  Date.parse(a.time.finishedAt) - Date.parse(b.time.finishedAt) || compareStrings(a.id, b.id);
export const isExpired = (report: SecurityReport, now: number) =>
  report.time.expiresAt !== null && Date.parse(report.time.expiresAt) <= now;
const findingKeys = (report: SecurityReport) =>
  new Set(report.findings.map((item) => JSON.stringify([item.rule, item.severity, item.path, item.line])));

/**
 * Chooses one report of one provider for one skill version, from the reports made with the
 * current configuration. `current` is that configuration; reports made with another one are
 * out of date. Fixed order:
 * 1. The newest complete report that has not expired is the best.
 * 2. Newer partial or failed reports ask for a rescan. One with a blocking decision, or a finding
 *    the best lacks, replaces the best, so that a newer problem is never hidden.
 * 3. With no fresh complete report, an expired complete one is the best, and it is out of date.
 * 4. With no complete report, the newest one is used, and it is out of date when it has expired.
 * 5. With no report of the current configuration, the newest report of another one is out of date.
 * Ties: finish time, then id. Nothing depends on file order, except through `now`.
 */
export function chooseReport(
  candidates: readonly SecurityReport[],
  now: number,
  current: Identity,
): ReportChoice | null {
  if (candidates.length === 0) return null;
  const all = [...candidates].sort(finishedOrder);
  const matching = all.filter((item) => sameIdentity(identityOf(item), current));
  if (matching.length === 0) return { report: all[all.length - 1], needsRescan: true, outOfDate: true };
  const complete = matching.filter((item) => item.state === 'complete');
  const fresh = complete.filter((item) => !isExpired(item, now));
  const best = fresh.length > 0 ? fresh[fresh.length - 1] : (complete[complete.length - 1] ?? null);
  if (best === null) {
    const newest = matching[matching.length - 1];
    return { report: newest, needsRescan: true, outOfDate: isExpired(newest, now) };
  }
  const known = findingKeys(best);
  const newer = matching.filter(
    (item) => item.state !== 'complete' && (best === null || finishedOrder(item, best) > 0),
  );
  const disagrees = (item: SecurityReport) =>
    item.policy.decision === 'blocked' || [...findingKeys(item)].some((key) => !known.has(key));
  const stricter = newer.filter(disagrees);
  if (stricter.length > 0) {
    const report = stricter[stricter.length - 1];
    return { report, needsRescan: true, outOfDate: isExpired(report, now) };
  }
  if (fresh.length === 0) return { report: best, needsRescan: true, outOfDate: true };
  return { report: best, needsRescan: newer.length > 0, outOfDate: false };
}

/**
 * The current choice of each provider for a skill version. `current` holds the configuration each
 * provider runs with for this skill version, as the build computes it. A provider with reports but
 * no current configuration is an error: nothing is published from an unknown configuration.
 * Out-of-date choices are not published as evidence, because the public file cannot show them as out of date.
 */
export function securityFor(
  skill: Pick<CatalogSkill, 'digest' | 'closureDigest'>,
  reports: readonly SecurityReport[],
  now: number,
  current: ReadonlyMap<string, Identity>,
): CatalogSecurity[] {
  if (skill.digest === null || skill.closureDigest === null) return [];
  const byProvider = new Map<string, SecurityReport[]>();
  for (const report of reports) {
    if (report.subject.skillDigest !== skill.digest || report.subject.closureDigest !== skill.closureDigest) continue;
    byProvider.set(report.provider.name, [...(byProvider.get(report.provider.name) ?? []), report]);
  }
  const chosen: SecurityReport[] = [];
  for (const [name, candidates] of byProvider) {
    const configuration = current.get(name);
    if (configuration === undefined)
      throw new ScanError(
        'invalid-input',
        `No current configuration is known for ${name} on ${skill.digest}. Nothing is published for it.`,
      );
    const choice = chooseReport(candidates, now, configuration);
    if (choice !== null && !choice.outOfDate) chosen.push(choice.report);
  }
  return chosen.sort((a, b) => compareStrings(a.provider.name, b.provider.name)).map(publicForm);
}

/** One skill version's current identities, as the scan writes them to identities.json. */
export interface CurrentRecord {
  skillDigest: string;
  closureDigest: string;
  identities: Identity[];
}

const isRecordString = (value: unknown): value is string => typeof value === 'string';
const isNullableString = (value: unknown): value is string | null => value === null || typeof value === 'string';

/** Reads identities.json. Any other shape is refused: a current configuration is never guessed. */
export function parseCurrentRecords(value: unknown): CurrentRecord[] {
  const bad = () => new ScanError('invalid-input', 'The current identities file is not in the expected format.');
  if (!Array.isArray(value)) throw bad();
  return value.map((record) => {
    const r = record as Record<string, unknown>;
    if (
      typeof r !== 'object' ||
      r === null ||
      !isRecordString(r.skillDigest) ||
      !isRecordString(r.closureDigest) ||
      !Array.isArray(r.identities)
    )
      throw bad();
    const identities = r.identities.map((item) => {
      const i = item as Record<string, unknown>;
      if (
        typeof i !== 'object' ||
        i === null ||
        !isRecordString(i.provider) ||
        !isNullableString(i.providerVersion) ||
        !isNullableString(i.rules) ||
        !isRecordString(i.config) ||
        typeof i.policy !== 'number' ||
        !isNullableString(i.advisories) ||
        !isNullableString(i.skillDigest) ||
        !isNullableString(i.closureDigest)
      )
        throw bad();
      return i as unknown as Identity;
    });
    return { skillDigest: r.skillDigest, closureDigest: r.closureDigest, identities };
  });
}

/** The current identity of each provider for a skill version, for the export and the public file. */
export function currentForRecords(
  records: readonly CurrentRecord[],
): (pair: { digest: string | null; closureDigest: string | null }) => Map<string, Identity> | undefined {
  const byPair = new Map<string, Map<string, Identity>>();
  for (const record of records) {
    const map = new Map<string, Identity>();
    for (const identity of record.identities) map.set(identity.provider, identity);
    byPair.set(`${record.skillDigest}|${record.closureDigest}`, map);
  }
  return (pair) =>
    pair.digest === null || pair.closureDigest === null
      ? undefined
      : byPair.get(`${pair.digest}|${pair.closureDigest}`);
}

/** Fails when the build has no current configuration for a skill version that has reports. */
function missingConfiguration(digest: string, closureDigest: string): Map<string, Identity> {
  throw new ScanError(
    'invalid-input',
    `No current configuration is known for ${digest} with ${closureDigest}. Nothing is published for it.`,
  );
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
export function publicSecurityFile(
  reports: readonly SecurityReport[],
  now: number,
  currentFor: (pair: { digest: string; closureDigest: string }) => Map<string, Identity> | undefined,
): { schemaVersion: string; entries: PublicSecurityEntry[] } {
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
      security: securityFor(
        { digest, closureDigest },
        reports,
        now,
        currentFor({ digest, closureDigest }) ?? missingConfiguration(digest, closureDigest),
      ),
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
