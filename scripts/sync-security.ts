// Copies validated security evidence from the catalog/security.json of an exact
// commit on main into the website's snapshot. Nothing is hand-kept: the website
// copy is always rebuilt from one commit of main.
//
//   node scripts/sync-security.ts --from <40-character commit on main> [--catalog site/catalog.json]
//
// The file must have been made for the snapshot it is applied to, so run this on the
// clean snapshot, never on a copy that has already been synced.
//
// Refused, with nothing written: a file with another schema, a file made for another
// catalog snapshot, an entry for an unknown skill, or an entry that says "scanned"
// without a complete report. A partial file works: every skill it leaves out shows
// as not scanned. Evidence whose digests do not match the skill's current version is
// ignored, so a new version is never shown as scanned.

import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isFixedMessage, isFixedReason, publicCategory, publicPath, publicRule } from '../src/catalog/security.ts';
import { PUBLIC_SECURITY_SCHEMA_V2, snapshotDigestOf, validatePublicFileV2 } from '../src/catalog/security-v2.ts';

export const SECURITY_FILE_SCHEMA = 'dbg.catalog-security/v1';
const ACCEPTED_SCHEMAS = [SECURITY_FILE_SCHEMA, PUBLIC_SECURITY_SCHEMA_V2];

const PROVIDERS = ['dbg-static', 'skillspector'] as const;
const STATES = ['complete', 'partial', 'failed', 'unavailable', 'not-run'] as const;
const REPORT_STATES = ['complete', 'partial', 'failed', 'unavailable'];
const DECISIONS = ['blocked', 'needs-review', 'no-blocking-findings'];
const ADVISORIES = ['checked', 'not-checked', 'partial'];
const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info', 'unknown'];
/** The only report keys the site copies. Anything else in a report refuses the whole file. */
const REPORT_KEYS = [
  'provider',
  'providerVersion',
  'state',
  'decision',
  'reasons',
  'counts',
  'findings',
  'suppressed',
  'files',
  'advisories',
  'analyzedAt',
  'expiresAt',
];
const FINDING_KEYS = ['rule', 'category', 'severity', 'path', 'line', 'message'];
const MAX_TEXT = 300;
const MAX_LIST = 500;

export interface SyncResult {
  catalogText: string;
  /** Listings that got reports from the file. */
  applied: number;
  /** Listings that have no entry in the file and show as not scanned. */
  notScanned: number;
  /**
   * The run details the site shows on the Security page. A v1 file has none, so each
   * field is null and the page says it is unavailable. A v2 file gives them all.
   */
  securityRun: SecurityRun;
}

export interface SecurityRun {
  schemaVersion: string;
  generatedAt: string | null;
  snapshot: { digest: string; takenAt: string | null } | null;
  providers: Array<{ name: string; version: string }> | null;
  changes: Record<string, unknown> | null;
  run: Record<string, number | null> | null;
}

interface Listing {
  slug: string;
  digest: string | null;
  closureDigest: string | null;
  security: Array<{ provider: string; state: string }>;
  [key: string]: unknown;
}

interface Entry {
  digest: string;
  closureDigest: string;
  security: Array<{ provider: string; state: string }>;
}

type Dict = Record<string, unknown>;
const isDict = (value: unknown): value is Dict => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, what: string, max = MAX_TEXT): string => {
  if (typeof value !== 'string' || value.length > max)
    throw new Error(`${what} must be text of at most ${max} characters. Refusing the file.`);
  return value;
};
const textOrNull = (value: unknown, what: string, max = MAX_TEXT) => (value === null ? null : text(value, what, max));
const count = (value: unknown, what: string) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0)
    throw new Error(`${what} must be a whole number. Refusing the file.`);
  return value as number;
};
const oneOf = (value: unknown, allowed: string[], what: string) => {
  if (typeof value !== 'string' || !allowed.includes(value))
    throw new Error(`${what} is not one of the known values. Refusing the file.`);
  return value;
};
const onlyKeys = (value: Dict, allowed: string[], what: string) => {
  for (const key of Object.keys(value))
    if (!allowed.includes(key))
      throw new Error(`${what} has an unknown field "${key.slice(0, 40)}". Refusing the file.`);
};

/**
 * Copies one report with known keys, known values and limits on every text. Refuses anything that does not fit.
 * A complete report must say when it was analyzed and what it counted. The SkillSpector message is never copied.
 */
export function normalizeReport(raw: unknown): Record<string, unknown> {
  if (!isDict(raw)) throw new Error('A report is not an object. Refusing the file.');
  onlyKeys(raw, REPORT_KEYS, 'A report');
  const provider = oneOf(raw.provider, [...PROVIDERS], 'A report provider');
  const state = oneOf(raw.state, REPORT_STATES, 'A report state');
  const decision = oneOf(raw.decision, DECISIONS, 'A report decision');
  const advisories = oneOf(raw.advisories, ADVISORIES, 'A report advisories');
  if (!Array.isArray(raw.reasons) || raw.reasons.length > 20)
    throw new Error('A report reasons list is missing or too long. Refusing the file.');
  // Every reason must be one DBG wrote itself. Anything else refuses the file.
  const reasons = raw.reasons.map((reason) => {
    const value = text(reason, 'A report reason');
    if (!isFixedReason(value))
      throw new Error('A report reason is not one of the fixed DBG reasons. Refusing the file.');
    return value;
  });
  if (!isDict(raw.counts)) throw new Error('A report has no counts. Refusing the file.');
  onlyKeys(raw.counts, SEVERITIES, 'A report count');
  const counts = Object.fromEntries(
    SEVERITIES.map((severity) => [
      severity,
      count(raw.counts && (raw.counts as Dict)[severity], `A ${severity} count`),
    ]),
  );
  if (!isDict(raw.files)) throw new Error('A report has no file totals. Refusing the file.');
  onlyKeys(raw.files, ['analyzed', 'total'], 'A report file total');
  const files = {
    analyzed: raw.files.analyzed === null ? null : count(raw.files.analyzed, 'Analyzed files'),
    total: count(raw.files.total, 'Total files'),
  };
  if (!Array.isArray(raw.findings) || raw.findings.length > MAX_LIST)
    throw new Error('A report findings list is missing or too long. Refusing the file.');
  const findings = raw.findings.map((finding) => {
    if (!isDict(finding)) throw new Error('A finding is not an object. Refusing the file.');
    onlyKeys(finding, FINDING_KEYS, 'A finding');
    const rule = text(finding.rule, 'A finding rule', 120);
    // The rule must be a name DBG publishes for this provider. The message must be DBG's own fixed text for that rule.
    const publishedRule = publicRule(provider, rule);
    if (publishedRule === null)
      throw new Error(`A finding rule is not a published rule for ${provider}. Refusing the file.`);
    if (!isFixedMessage(provider, rule, text(finding.message, 'A finding message')))
      throw new Error("A finding message is not DBG's fixed text for its rule. Refusing the file.");
    const rawCategory = textOrNull(finding.category, 'A finding category', 80);
    const category = publicCategory(rawCategory);
    if (rawCategory !== null && category === null)
      throw new Error('A finding category is not a published category. Refusing the file.');
    const rawPath = textOrNull(finding.path, 'A finding path');
    const path = publicPath(rawPath);
    if (rawPath !== null && path === null)
      throw new Error('A finding path is not a short, plain relative path. Refusing the file.');
    return {
      rule: publishedRule,
      category,
      severity: oneOf(finding.severity, SEVERITIES, 'A finding severity'),
      path,
      line: finding.line === null ? null : count(finding.line, 'A finding line'),
      message: finding.message,
    };
  });
  const analyzedAt =
    raw.analyzedAt === undefined || raw.analyzedAt === null ? null : text(raw.analyzedAt, 'analyzedAt', 40);
  if (state === 'complete' && (analyzedAt === null || raw.counts === undefined))
    throw new Error(`A complete ${provider} report has no analysis date or counts. Refusing the file.`);
  return {
    provider,
    providerVersion: textOrNull(raw.providerVersion ?? null, 'providerVersion', 80),
    state,
    decision,
    reasons,
    counts,
    findings,
    suppressed: count(raw.suppressed, 'suppressed'),
    files,
    advisories,
    analyzedAt,
    expiresAt: textOrNull(raw.expiresAt ?? null, 'expiresAt', 40),
  };
}

/**
 * Applies a security file to the text of a catalog snapshot. Throws on any refusal, with nothing written.
 *
 * The file holds no snapshot hash and no skill names. Each entry is matched to listings by its digest pair,
 * so an entry that matches no listing means the file was made for another catalog. The counts the file states
 * are recomputed from its entries and must match, or the file is refused.
 */
export function applySecurityFile(catalogText: string, fileText: string): SyncResult {
  const parsed = parse(fileText, 'The security file');
  if (!ACCEPTED_SCHEMAS.includes(parsed.schemaVersion))
    throw new Error(
      `The security file must use ${ACCEPTED_SCHEMAS.join(' or ')}, not ${String(parsed.schemaVersion)}.`,
    );
  const isV2 = parsed.schemaVersion === PUBLIC_SECURITY_SCHEMA_V2;
  // A v2 file is checked in full by its own validator, which throws on any malformed field.
  const file = isV2
    ? validatePublicFileV2(parsed, (entries) => {
        for (const entry of entries) entry.security = entry.security.map(normalizeReport) as Entry['security'];
      })
    : parsed;
  if (!Array.isArray(file.entries)) throw new Error('The security file has no entries list.');
  if (!file.coverage || typeof file.coverage !== 'object') throw new Error('The security file has no coverage.');

  const catalog = parse(catalogText, 'The catalog');
  if (!Array.isArray(catalog.skills)) throw new Error('The catalog has no skills list.');
  const listings: Listing[] = catalog.skills;
  if (isV2) {
    const pairs = listings
      .filter((listing) => typeof listing.digest === 'string')
      .map((listing) => ({ digest: listing.digest as string, closureDigest: listing.closureDigest }));
    if (file.snapshot.digest !== snapshotDigestOf(pairs))
      throw new Error('The security file was made for another catalog snapshot. Refusing it.');
    if (file.run.listings !== listings.length)
      throw new Error(
        `The security file's run has ${file.run.listings} listings, but this catalog has ${listings.length}. Refusing it.`,
      );
  }

  const byDigest = new Map<string, Listing[]>();
  for (const listing of listings) {
    if (typeof listing.digest !== 'string' || typeof listing.closureDigest !== 'string') continue;
    const key = `${listing.digest}|${listing.closureDigest}`;
    byDigest.set(key, [...(byDigest.get(key) ?? []), listing]);
  }

  const evidence = new Map<Listing, Entry>();
  const seen = new Set<string>();
  for (const raw of file.entries as Entry[]) {
    if (typeof raw.digest !== 'string' || typeof raw.closureDigest !== 'string')
      throw new Error('An entry has no digest pair, so it cannot be matched to a listing. Refusing the file.');
    if (!Array.isArray(raw.security)) throw new Error('An entry has no security list. Refusing the file.');
    const security = raw.security.map(normalizeReport) as Entry['security'];
    const key = `${raw.digest}|${raw.closureDigest}`;
    if (seen.has(key)) throw new Error('Two entries have the same digest pair. Refusing the file.');
    seen.add(key);
    const matched = byDigest.get(key);
    if (!matched)
      throw new Error(
        'An entry matches no listing in this catalog, so the file was made for another catalog. Refusing it.',
      );
    for (const listing of matched) evidence.set(listing, { ...raw, security });
  }

  const expected = coverageOf(listings, evidence);
  const mismatches: string[] = [];
  const check = (name: string, computed: number, claimed: unknown) => {
    if (computed !== claimed) mismatches.push(`${name}: file says ${String(claimed)}, entries give ${computed}`);
  };
  if (isV2) {
    // v2 counts per provider for the four real states. not-run is the rest of the listings.
    const stated = file.coverage.providers as Record<string, Record<string, number>>;
    for (const provider of PROVIDERS) {
      for (const state of REPORT_STATES) {
        check(
          `coverage.providers.${provider}.${state}`,
          expected.byProvider[provider][state],
          stated[provider]?.[state] ?? 0,
        );
      }
    }
    check('coverage.entries', evidence.size, file.coverage.entries);
  } else {
    const stated = file.coverage as Record<string, any>;
    check('listings', expected.listings, stated.listings);
    check('securityComplete.listings', expected.securityComplete, stated.securityComplete?.listings);
    check('builtinComplete.listings', expected.builtinComplete, stated.builtinComplete?.listings);
    for (const provider of PROVIDERS) {
      for (const state of STATES) {
        check(
          `byProvider.${provider}.${state}.listings`,
          expected.byProvider[provider][state],
          stated.byProvider?.[provider]?.[state]?.listings,
        );
      }
    }
  }
  if (mismatches.length > 0)
    throw new Error(`The security file's counts do not match its entries. Refusing it:\n  ${mismatches.join('\n  ')}`);

  for (const listing of listings) listing.security = evidence.get(listing)?.security ?? [];
  const counts = catalog.counts as Record<string, number> | undefined;
  if (counts) {
    counts.securityComplete = expected.securityComplete;
    counts.builtinComplete = expected.builtinComplete;
  }
  const applied = evidence.size;
  const securityRun: SecurityRun = isV2
    ? runOf(file)
    : {
        schemaVersion: SECURITY_FILE_SCHEMA,
        generatedAt: null,
        snapshot: null,
        providers: null,
        changes: null,
        run: null,
      };
  catalog.securityRun = securityRun;
  return {
    catalogText: `${JSON.stringify(catalog, null, 2)}\n`,
    applied,
    notScanned: listings.length - applied,
    securityRun,
  };
}

/** The v2 run details, copied as the validator left them. Only numbers and fixed fields are kept. */
function runOf(file: any): SecurityRun {
  return {
    schemaVersion: PUBLIC_SECURITY_SCHEMA_V2,
    generatedAt: file.generatedAt,
    snapshot: { digest: file.snapshot.digest, takenAt: file.snapshot.takenAt },
    providers: file.providers.map((provider: any) => ({ name: provider.name, version: provider.version })),
    changes: file.changes,
    run: { ...file.run },
  };
}

/** The counts the file must state, computed from its entries. A listing without an entry is not-run for each provider. */
function coverageOf(listings: Listing[], evidence: Map<Listing, Entry>) {
  const byProvider = Object.fromEntries(
    PROVIDERS.map((provider) => [provider, Object.fromEntries(STATES.map((state) => [state, 0]))]),
  ) as Record<string, Record<string, number>>;
  for (const listing of listings) {
    const reports = evidence.get(listing)?.security ?? [];
    for (const provider of PROVIDERS) {
      const report = reports.find((item) => item.provider === provider);
      const state = report ? report.state : 'not-run';
      if (!(state in byProvider[provider]))
        throw new Error(`A ${provider} report has an unknown state: ${String(state)}.`);
      byProvider[provider][state] += 1;
    }
  }
  return {
    listings: listings.length,
    securityComplete: byProvider.skillspector.complete,
    builtinComplete: byProvider['dbg-static'].complete,
    byProvider,
  };
}

function parse(text: string, what: string): any {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} is not valid JSON.`);
  }
}

/** The copy of the v2 checks that this branch holds. It must match main's file at the same commit. */
const V2_COPY = 'src/catalog/security-v2.ts';

/** Compares line endings as LF, so a checkout on Windows does not count as a change. */
export function sameText(a: string, b: string): boolean {
  return a.replace(/\r\n/g, '\n') === b.replace(/\r\n/g, '\n');
}

/** main's copy of the v2 checks at an exact commit. */
export function v2CopyAt(commit: string): string {
  return execFileSync('git', ['show', `${commit}:${V2_COPY}`], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

/** Reads catalog/security.json from an exact commit on main. */
export function securityFileAt(commit: string): string {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('--from must be a full 40-character commit SHA.');
  execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { stdio: 'ignore' });
  execFileSync('git', ['merge-base', '--is-ancestor', commit, 'origin/main'], { stdio: 'ignore' });
  return execFileSync('git', ['show', `${commit}:catalog/security.json`], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { from: { type: 'string' }, catalog: { type: 'string', default: 'site/catalog.json' } },
  });
  if (!values.from) throw new Error('Pass --from <commit on main>.');
  const local = await readFile(fileURLToPath(new URL(`../${V2_COPY}`, import.meta.url)), 'utf8');
  if (!sameText(local, v2CopyAt(values.from)))
    throw new Error(`${V2_COPY} differs from main at this commit. Copy main's file again, never edit it here.`);
  const catalogText = await readFile(values.catalog, 'utf8');
  const result = applySecurityFile(catalogText, securityFileAt(values.from));
  await writeFile(values.catalog, result.catalogText);
  process.stdout.write(`${result.applied} skill(s) with current evidence, ${result.notScanned} not scanned.\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
