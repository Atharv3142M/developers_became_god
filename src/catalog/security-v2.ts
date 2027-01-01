// The `dbg.catalog-security/v2` public file. The scanner still writes v1; this file
// defines the v2 shape and checks it. Entry checks (fixed messages, rule names,
// reasons, paths, categories) are the same as for v1 and run through attachSecurity.

import { ScanError } from '../scanner/errors.ts';

export const PUBLIC_SECURITY_SCHEMA_V2 = 'dbg.catalog-security/v2';

const SHA256 = /^sha256:[0-9a-f]{64}$/;
const STATES = ['complete', 'partial', 'failed', 'unavailable'] as const;

export interface ProviderVersion {
  /** The provider's name: dbg-static or skillspector. */
  name: string;
  /** The exact version the provider reports. */
  version: string;
  /** The rule set version the provider reports, or null when it reports none. */
  rules: string | null;
  /** The sha256 of the settings the provider ran with. */
  config: string;
  /** The policy version that turned the findings into a decision. */
  policy: number;
}

export interface PublicSecurityFileV2 {
  schemaVersion: typeof PUBLIC_SECURITY_SCHEMA_V2;
  /** ISO time the file was written. */
  generatedAt: string;
  /** The scan script that wrote the file. Not a provider. */
  scanner: { name: string; version: string };
  /** The catalog snapshot the file was made for. See docs/security-scanning.md for what is hashed. */
  snapshot: { digest: string; takenAt: string | null };
  /** One item per provider used in the file. */
  providers: ProviderVersion[];
  /** What changed since the previous snapshot. Counts are of entries (digest and closure pairs). */
  changes: {
    previous: { digest: string; takenAt: string | null } | null;
    /** Why the numbers are null, when there is no previous snapshot. */
    reason: string | null;
    added: number | null;
    updated: number | null;
    removed: number | null;
    newlyFound: number | null;
    expired: number | null;
  };
  entries: unknown[];
  /** Recomputed from entries. The validator rejects a file whose numbers differ. */
  coverage: {
    entries: number;
    distinctDigests: number;
    providers: Record<string, Record<(typeof STATES)[number], number>>;
  };
  /** Facts of the run that made the file. These cannot be recomputed from entries, so they are only checked for shape. */
  run: {
    listings: number | null;
    scanned: number | null;
    reused: number | null;
    timedOut: number | null;
    blocked: number | null;
    notRun: number | null;
    outOfDate: number | null;
    newFindings: number | null;
  };
}

type Entry = { digest: string; closureDigest: string; security: Array<{ provider: string; state: string }> };

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown) => typeof value === 'string' && !Number.isNaN(Date.parse(value));

/** Coverage from entries alone: the only numbers the validator trusts. */
export function coverageOf(entries: Entry[]): PublicSecurityFileV2['coverage'] {
  const providers: PublicSecurityFileV2['coverage']['providers'] = {};
  for (const entry of entries)
    for (const security of entry.security) {
      const row = (providers[security.provider] ??= { complete: 0, partial: 0, failed: 0, unavailable: 0 });
      if ((STATES as readonly string[]).includes(security.state)) row[security.state as (typeof STATES)[number]] += 1;
    }
  return { entries: entries.length, distinctDigests: new Set(entries.map((entry) => entry.digest)).size, providers };
}

/**
 * Checks the v2 shape, recomputes coverage from entries, and hands the entries to
 * `checkEntries` (the v1 entry checks). Throws ScanError on any mismatch.
 */
export function validatePublicFileV2(value: unknown, checkEntries: (entries: Entry[]) => void): PublicSecurityFileV2 {
  const file = value as PublicSecurityFileV2;
  const fail = (why: string): never => {
    throw new ScanError('invalid-input', `The v2 security file ${why}.`);
  };
  if (file?.schemaVersion !== PUBLIC_SECURITY_SCHEMA_V2) fail('has another schema');
  if (!isTime(file.generatedAt)) fail('has no valid generatedAt');
  if (typeof file.scanner?.name !== 'string' || typeof file.scanner?.version !== 'string') fail('has no scanner');
  if (!SHA256.test(file.snapshot?.digest ?? '')) fail('has no valid snapshot digest');
  if (file.snapshot.takenAt !== null && !isTime(file.snapshot.takenAt)) fail('has an invalid snapshot time');
  if (!Array.isArray(file.providers)) fail('has no providers list');
  for (const provider of file.providers) {
    if (typeof provider?.name !== 'string' || typeof provider.version !== 'string' || !(provider.rules === null || typeof provider.rules === 'string') || !SHA256.test(provider.config) || !isCount(provider.policy)) fail('has an invalid provider');
  }
  const changes = file.changes;
  const numbers = [changes?.added, changes?.updated, changes?.removed, changes?.newlyFound, changes?.expired];
  if (changes?.previous === null) {
    if (typeof changes.reason !== 'string' || numbers.some((item) => item !== null)) fail('must say why its changes are empty, with null numbers');
  } else {
    if (!SHA256.test(changes?.previous?.digest ?? '') || numbers.some((item) => !isCount(item))) fail('has invalid change counts');
  }
  if (!Array.isArray(file.entries)) fail('has no entries list');
  checkEntries(file.entries as Entry[]);
  const recomputed = coverageOf(file.entries as Entry[]);
  if (JSON.stringify(file.coverage) !== JSON.stringify(recomputed)) fail('has coverage that does not match its entries');
  const run = file.run;
  if (!run || Object.values(run).some((item) => item !== null && !isCount(item))) fail('has an invalid run section');
  return file;
}
