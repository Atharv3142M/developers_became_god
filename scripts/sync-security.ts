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

export const SECURITY_FILE_SCHEMA = 'dbg.catalog-security/v1';

const PROVIDERS = ['dbg-static', 'skillspector'] as const;
const STATES = ['complete', 'partial', 'failed', 'unavailable', 'not-run'] as const;

export interface SyncResult {
  catalogText: string;
  /** Listings that got reports from the file. */
  applied: number;
  /** Listings that have no entry in the file and show as not scanned. */
  notScanned: number;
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

/**
 * Applies a security file to the text of a catalog snapshot. Throws on any refusal, with nothing written.
 *
 * The file holds no snapshot hash and no skill names. Each entry is matched to listings by its digest pair,
 * so an entry that matches no listing means the file was made for another catalog. The counts the file states
 * are recomputed from its entries and must match, or the file is refused.
 */
export function applySecurityFile(catalogText: string, fileText: string): SyncResult {
  const file = parse(fileText, 'The security file');
  if (file.schemaVersion !== SECURITY_FILE_SCHEMA) throw new Error(`The security file must use ${SECURITY_FILE_SCHEMA}, not ${String(file.schemaVersion)}.`);
  if (!Array.isArray(file.entries)) throw new Error('The security file has no entries list.');
  if (!file.coverage || typeof file.coverage !== 'object') throw new Error('The security file has no coverage.');

  const catalog = parse(catalogText, 'The catalog');
  if (!Array.isArray(catalog.skills)) throw new Error('The catalog has no skills list.');
  const listings: Listing[] = catalog.skills;

  const byDigest = new Map<string, Listing[]>();
  for (const listing of listings) {
    if (typeof listing.digest !== 'string' || typeof listing.closureDigest !== 'string') continue;
    const key = `${listing.digest}|${listing.closureDigest}`;
    byDigest.set(key, [...(byDigest.get(key) ?? []), listing]);
  }

  const evidence = new Map<Listing, Entry>();
  const seen = new Set<string>();
  for (const raw of file.entries as Entry[]) {
    if (typeof raw.digest !== 'string' || typeof raw.closureDigest !== 'string') throw new Error('An entry has no digest pair, so it cannot be matched to a listing. Refusing the file.');
    if (!Array.isArray(raw.security)) throw new Error('An entry has no security list. Refusing the file.');
    const key = `${raw.digest}|${raw.closureDigest}`;
    if (seen.has(key)) throw new Error('Two entries have the same digest pair. Refusing the file.');
    seen.add(key);
    const matched = byDigest.get(key);
    if (!matched) throw new Error('An entry matches no listing in this catalog, so the file was made for another catalog. Refusing it.');
    for (const listing of matched) evidence.set(listing, raw);
  }

  const expected = coverageOf(listings, evidence);
  const stated = file.coverage as Record<string, any>;
  const mismatches: string[] = [];
  const check = (name: string, computed: number, claimed: unknown) => {
    if (computed !== claimed) mismatches.push(`${name}: file says ${String(claimed)}, entries give ${computed}`);
  };
  check('listings', expected.listings, stated.listings);
  check('securityComplete.listings', expected.securityComplete, stated.securityComplete?.listings);
  check('builtinComplete.listings', expected.builtinComplete, stated.builtinComplete?.listings);
  for (const provider of PROVIDERS) {
    for (const state of STATES) {
      check(`byProvider.${provider}.${state}.listings`, expected.byProvider[provider][state], stated.byProvider?.[provider]?.[state]?.listings);
    }
  }
  if (mismatches.length > 0) throw new Error(`The security file's counts do not match its entries. Refusing it:\n  ${mismatches.join('\n  ')}`);

  for (const listing of listings) listing.security = evidence.get(listing)?.security ?? [];
  const counts = catalog.counts as Record<string, number> | undefined;
  if (counts) {
    counts.securityComplete = expected.securityComplete;
    counts.builtinComplete = expected.builtinComplete;
  }
  const applied = evidence.size;
  return { catalogText: `${JSON.stringify(catalog, null, 2)}\n`, applied, notScanned: listings.length - applied };
}

/** The counts the file must state, computed from its entries. A listing without an entry is not-run for each provider. */
function coverageOf(listings: Listing[], evidence: Map<Listing, Entry>) {
  const byProvider = Object.fromEntries(PROVIDERS.map((provider) => [provider, Object.fromEntries(STATES.map((state) => [state, 0]))])) as Record<string, Record<string, number>>;
  for (const listing of listings) {
    const reports = evidence.get(listing)?.security ?? [];
    for (const provider of PROVIDERS) {
      const report = reports.find((item) => item.provider === provider);
      const state = report ? report.state : 'not-run';
      if (!(state in byProvider[provider])) throw new Error(`A ${provider} report has an unknown state: ${String(state)}.`);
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

/** Reads catalog/security.json from an exact commit on main. */
export function securityFileAt(commit: string): string {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error('--from must be a full 40-character commit SHA.');
  execFileSync('git', ['cat-file', '-e', `${commit}^{commit}`], { stdio: 'ignore' });
  execFileSync('git', ['merge-base', '--is-ancestor', commit, 'origin/main'], { stdio: 'ignore' });
  return execFileSync('git', ['show', `${commit}:catalog/security.json`], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { from: { type: 'string' }, catalog: { type: 'string', default: 'site/catalog.json' } },
  });
  if (!values.from) throw new Error('Pass --from <commit on main>.');
  const catalogText = await readFile(values.catalog, 'utf8');
  const result = applySecurityFile(catalogText, securityFileAt(values.from));
  await writeFile(values.catalog, result.catalogText);
  process.stdout.write(`${result.applied} skill(s) with current evidence, ${result.notScanned} not scanned.\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
