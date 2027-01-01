// The `dbg.catalog-security/v2` public file. The scanner still writes v1. This file
// defines the v2 shape and checks every field, at every level: unknown fields are refused,
// and each value has a strict pattern, a fixed list or a length limit.

import { createHash } from 'node:crypto';
import { ScanError } from '../scanner/errors.ts';

export const PUBLIC_SECURITY_SCHEMA_V2 = 'dbg.catalog-security/v2';
export const SCANNER_NAME = 'dbg-security-scan';
export const PROVIDER_NAMES = ['dbg-static', 'skillspector'] as const;
export const STATES = ['complete', 'partial', 'failed', 'unavailable'] as const;
export const CHANGE_REASONS = ['no previous snapshot'] as const;

const SHA256 = /^sha256:[0-9a-f]{64}$/;
const VERSION = /^[0-9][0-9A-Za-z.+-]{0,39}$/;
const RULES = /^[0-9][0-9A-Za-z.-]{0,19}$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,9})?Z$/;
const MAX_ENTRIES = 100_000;

export interface ProviderVersion {
  name: (typeof PROVIDER_NAMES)[number];
  version: string;
  rules: string | null;
  config: string;
  policy: number;
}

export interface PublicSecurityFileV2 {
  schemaVersion: typeof PUBLIC_SECURITY_SCHEMA_V2;
  generatedAt: string;
  scanner: { name: typeof SCANNER_NAME; version: string };
  snapshot: {
    /** sha256 of the sorted listing pairs, see snapshotDigestOf. */
    digest: string;
    takenAt: string | null;
    /** Optional: sha256 of catalog/sources.json as committed. Not used to check the snapshot. */
    sourcesDigest: string | null;
  };
  providers: ProviderVersion[];
  changes: {
    previous: { digest: string; takenAt: string | null } | null;
    reason: (typeof CHANGE_REASONS)[number] | null;
    added: number | null;
    updated: number | null;
    removed: number | null;
    newlyFound: number | null;
    expired: number | null;
  };
  entries: Entry[];
  coverage: {
    entries: number;
    distinctDigests: number;
    providers: Record<string, Record<(typeof STATES)[number], number>>;
  };
  run: {
    listings: number;
    scanned: number;
    reused: number;
    timedOut: number;
    blocked: number;
    notRun: number;
    outOfDate: number;
    newFindings: number | null;
  };
}

export interface Entry {
  digest: string;
  closureDigest: string;
  security: Array<Record<string, unknown> & { provider: string; state: string }>;
}

export interface Pair {
  digest: string;
  /** null when the listing has no closure digest; it is written as "-". */
  closureDigest: string | null;
}

/**
 * The snapshot digest. Bytes hashed: one line per listing, "<digest> <closureDigest>\n", where
 * both digests are written exactly as the file holds them (with the "sha256:" prefix), and a
 * listing with no closure digest writes "-" in its place. Lines are sorted by code point, and
 * duplicate listings are kept. UTF-8, no byte order mark. The site can compute it from its listings.
 */
export function snapshotDigestOf(pairs: readonly Pair[]): string {
  const lines = pairs
    .map((pair) => `${pair.digest} ${pair.closureDigest ?? '-'}`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `sha256:${createHash('sha256')
    .update(lines.map((line) => `${line}\n`).join(''), 'utf8')
    .digest('hex')}`;
}

/** Fails on any key the v2 shape does not list. */
function onlyKeys(value: object, allowed: readonly string[], where: string, fail: (why: string) => never): void {
  for (const key of Object.keys(value))
    if (!allowed.includes(key)) fail(`${where} has the unknown field ${key.slice(0, 40)}`);
}

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown) => typeof value === 'string' && TIME.test(value) && !Number.isNaN(Date.parse(value));
const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Coverage from entries alone. */
export function coverageOf(entries: Entry[]): PublicSecurityFileV2['coverage'] {
  const providers: PublicSecurityFileV2['coverage']['providers'] = {};
  for (const entry of entries)
    for (const security of entry.security) {
      if (providers[security.provider] === undefined)
        providers[security.provider] = { complete: 0, partial: 0, failed: 0, unavailable: 0 };
      const row = providers[security.provider];
      if ((STATES as readonly string[]).includes(security.state)) row[security.state as (typeof STATES)[number]] += 1;
    }
  return { entries: entries.length, distinctDigests: new Set(entries.map((entry) => entry.digest)).size, providers };
}

/**
 * Checks the whole v2 file. `checkEntries` runs the text checks for entries (fixed
 * messages and so on), so a caller can pass the v1 entry checks. Throws ScanError.
 */
export function validatePublicFileV2(
  value: unknown,
  checkEntries: (entries: Entry[]) => void = () => {},
): PublicSecurityFileV2 {
  const fail = (why: string): never => {
    throw new ScanError('invalid-input', `The v2 security file ${why}.`);
  };
  if (!isObject(value)) fail('is not an object');
  const file = value as unknown as PublicSecurityFileV2;
  onlyKeys(
    value as object,
    ['schemaVersion', 'generatedAt', 'scanner', 'snapshot', 'providers', 'changes', 'entries', 'coverage', 'run'],
    'the file',
    fail,
  );
  if (file.schemaVersion !== PUBLIC_SECURITY_SCHEMA_V2) fail('has another schema');
  if (!isTime(file.generatedAt)) fail('has no valid generatedAt');
  if (!isObject(file.scanner)) fail('has no scanner');
  onlyKeys(file.scanner, ['name', 'version'], 'scanner', fail);
  if (
    file.scanner.name !== SCANNER_NAME ||
    typeof file.scanner.version !== 'string' ||
    !VERSION.test(file.scanner.version)
  )
    fail('has an invalid scanner');
  if (!isObject(file.snapshot)) fail('has no snapshot');
  onlyKeys(file.snapshot, ['digest', 'takenAt', 'sourcesDigest'], 'snapshot', fail);
  if (!SHA256.test(file.snapshot.digest ?? '')) fail('has no valid snapshot digest');
  if (file.snapshot.takenAt !== null && !isTime(file.snapshot.takenAt)) fail('has an invalid snapshot time');
  if (file.snapshot.sourcesDigest !== null && !SHA256.test(file.snapshot.sourcesDigest ?? ''))
    fail('has an invalid sources digest');
  if (!Array.isArray(file.providers) || file.providers.length > 2) fail('has no valid providers list');
  const names = new Set<string>();
  for (const provider of file.providers as unknown[]) {
    if (!isObject(provider)) fail('has an invalid provider');
    const item = provider as Record<string, unknown>;
    onlyKeys(item, ['name', 'version', 'rules', 'config', 'policy'], 'a provider', fail);
    if (!(PROVIDER_NAMES as readonly unknown[]).includes(item.name) || names.has(item.name as string))
      fail('has a provider that is not allowed or is listed twice');
    names.add(item.name as string);
    if (typeof item.version !== 'string' || !VERSION.test(item.version)) fail('has an invalid provider version');
    if (!(item.rules === null || (typeof item.rules === 'string' && RULES.test(item.rules))))
      fail('has an invalid rules version');
    if (typeof item.config !== 'string' || !SHA256.test(item.config)) fail('has an invalid provider config digest');
    if (item.policy !== 1) fail('has a policy version this validator does not know');
  }
  if (!isObject(file.changes)) fail('has no changes');
  onlyKeys(
    file.changes,
    ['previous', 'reason', 'added', 'updated', 'removed', 'newlyFound', 'expired'],
    'changes',
    fail,
  );
  const numbers = ['added', 'updated', 'removed', 'newlyFound', 'expired'] as const;
  if (file.changes.previous === null) {
    if (
      !(CHANGE_REASONS as readonly unknown[]).includes(file.changes.reason) ||
      numbers.some((key) => file.changes[key] !== null)
    )
      fail('must say why its changes are empty, with null numbers');
  } else {
    if (!isObject(file.changes.previous)) fail('has an invalid previous snapshot');
    onlyKeys(file.changes.previous, ['digest', 'takenAt'], 'previous', fail);
    if (
      !SHA256.test(file.changes.previous.digest as string) ||
      (file.changes.previous.takenAt !== null && !isTime(file.changes.previous.takenAt))
    )
      fail('has an invalid previous snapshot');
    if (file.changes.reason !== null) fail('has a reason although it compares with a previous snapshot');
    if (numbers.some((key) => !isCount(file.changes[key]))) fail('has invalid change counts');
  }
  if (!Array.isArray(file.entries) || file.entries.length > MAX_ENTRIES) fail('has no valid entries list');
  for (const entry of file.entries) {
    if (!isObject(entry)) fail('has an invalid entry');
    onlyKeys(entry, ['digest', 'closureDigest', 'security'], 'an entry', fail);
    if (
      !SHA256.test(entry.digest as string) ||
      !SHA256.test(entry.closureDigest as string) ||
      !Array.isArray(entry.security)
    )
      fail('has an invalid entry');
    for (const security of entry.security as Array<Record<string, unknown>>) {
      if (
        !isObject(security) ||
        !(PROVIDER_NAMES as readonly unknown[]).includes(security.provider) ||
        !(STATES as readonly unknown[]).includes(security.state)
      )
        fail('has a report with an invalid provider or state');
      if (!names.has(security.provider as string)) fail('has a report from a provider that is not listed');
    }
  }
  checkEntries(file.entries as Entry[]);
  if (!isObject(file.coverage)) fail('has no coverage');
  onlyKeys(file.coverage, ['entries', 'distinctDigests', 'providers'], 'coverage', fail);
  if (JSON.stringify(file.coverage) !== JSON.stringify(coverageOf(file.entries as Entry[])))
    fail('has coverage that does not match its entries');
  if (!isObject(file.run)) fail('has no run');
  onlyKeys(
    file.run,
    ['listings', 'scanned', 'reused', 'timedOut', 'blocked', 'notRun', 'outOfDate', 'newFindings'],
    'run',
    fail,
  );
  const run = file.run;
  for (const key of ['listings', 'scanned', 'reused', 'timedOut', 'blocked', 'notRun', 'outOfDate'] as const)
    if (!isCount(run[key])) fail(`has an invalid run count ${key}`);
  if (!(run.newFindings === null || isCount(run.newFindings))) fail('has an invalid run count newFindings');
  // The run's listings are split into outcomes, and every entry is one of them.
  if (run.scanned + run.reused + run.timedOut + run.blocked + run.notRun !== run.listings)
    fail('has run counts that do not add up to the listings');
  if (file.coverage.entries > run.listings) fail('has more entries than listings');
  if (run.outOfDate > file.coverage.entries) fail('has more out-of-date entries than entries');
  if ((file.changes.previous === null) !== (run.newFindings === null))
    fail('has newFindings that does not match whether a previous snapshot exists');
  return file;
}
