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

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
export const SECURITY_FILE_SCHEMA = 'dbg.catalog-security/v1';

export interface SyncResult {
  catalogText: string;
  /** Skills that got a report for their current version. */
  applied: number;
  /** Skills that have no evidence and show as not scanned. */
  notScanned: number;
}

interface SecurityEntry {
  skill: string;
  digest: string | null;
  closureDigest: string | null;
  scanned: boolean;
  security: Array<{ state: string }>;
}

/** Applies a security file to the text of a catalog snapshot. Throws on any refusal. */
export function applySecurityFile(catalogText: string, fileText: string): SyncResult {
  const file = parse(fileText, 'The security file');
  if (file.schemaVersion !== SECURITY_FILE_SCHEMA) throw new Error(`The security file must use ${SECURITY_FILE_SCHEMA}, not ${String(file.schemaVersion)}.`);
  const snapshot = createHash('sha256').update(catalogText).digest('hex');
  if (file.catalogSha256 !== snapshot) throw new Error('The security file was made for another catalog snapshot. Refusing it.');
  if (!Array.isArray(file.entries)) throw new Error('The security file has no entries list.');

  const catalog = parse(catalogText, 'The catalog');
  if (!Array.isArray(catalog.skills)) throw new Error('The catalog has no skills list.');
  const skills = new Map<string, { slug: string; digest: string | null; closureDigest: string | null; security: unknown[] }>(catalog.skills.map((skill: { slug: string }) => [skill.slug, skill]));
  // Everything starts as not scanned, so a partial file leaves the rest honest.
  for (const skill of skills.values()) skill.security = [];

  let applied = 0;
  for (const entry of file.entries as SecurityEntry[]) {
    const skill = skills.get(entry.skill);
    if (!skill) throw new Error(`The security file has an entry for an unknown skill: ${String(entry.skill).slice(0, 120)}`);
    if (!Array.isArray(entry.security)) throw new Error(`${entry.skill} has no security list.`);
    if (typeof entry.digest !== 'string' || typeof entry.closureDigest !== 'string') throw new Error(`${entry.skill} has no digest, so it cannot be matched to a version. Refusing the file.`);
    if (entry.scanned === true && (entry.security.length === 0 || entry.security.some((report) => report.state !== 'complete'))) {
      throw new Error(`${entry.skill} says it was scanned, but its reports are not complete. Refusing the file.`);
    }
    // Evidence for another version of the skill is not shown for this one.
    if (entry.digest !== skill.digest || entry.closureDigest !== skill.closureDigest) continue;
    skill.security = entry.security;
    applied += 1;
  }

  const counts = catalog.counts as Record<string, number> | undefined;
  // The same rules as the catalog's own counts: SkillSpector and the built-in checks are counted apart.
  const complete = (provider: string) => catalog.skills.filter((skill: { security: Array<{ provider: string; state: string }> }) => skill.security.some((report) => report.provider === provider && report.state === 'complete')).length;
  if (counts) {
    counts.securityComplete = complete('skillspector');
    counts.builtinComplete = complete('dbg-static');
  }
  return { catalogText: `${JSON.stringify(catalog, null, 2)}\n`, applied, notScanned: skills.size - applied };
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
