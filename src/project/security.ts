// Links saved security reports to the skills in a lock. The lock has no closure
// digest, so it is worked out again from the hashes of the upstream files.

import { compareStrings, listingDigest } from '../scanner/hash.ts';
import { isWithin } from '../scanner/paths.ts';
import { evidenceFor, type SecurityEvidence } from '../security/saved.ts';
import type { SecurityReport } from '../security/types.ts';
import type { LockSkill, LockSource, Problem, ProjectLock } from './types.ts';

/** With more shared files than this, only "none" and "all" are tried. */
const MAX_SHARED = 10;

/**
 * Digests that the files of one skill and everything it requires can have. The
 * lock does not say which skill uses a shared file, so each choice counts.
 */
export function closureDigests(lock: ProjectLock, source: LockSource, skill: LockSkill): string[] {
  const byId = new Map(source.skills.map((item) => [item.id, item]));
  const needed = new Set<string>();
  const visit = (id: string) => {
    if (needed.has(id)) return;
    needed.add(id);
    byId.get(id)?.requires.forEach(visit);
  };
  visit(skill.id);
  const folder = (id: string) => id.slice(source.id.length + 1);
  const files = lock.files.filter((file) => file.source === source.id).map((file) => ({ path: file.upstreamPath, sha256: file.sha256 }));
  const own = files.filter((file) => [...needed].some((id) => isWithin(file.path, folder(id))));
  const shared = files.filter((file) => !source.skills.some((item) => isWithin(file.path, folder(item.id))));
  const choices = shared.length > MAX_SHARED
    ? [[], shared]
    : Array.from({ length: 2 ** shared.length }, (_, mask) => shared.filter((_file, index) => mask & (1 << index)));
  return choices.map((some) => listingDigest([...own, ...some])).filter((digest) => digest !== null);
}

/** Evidence for each skill the user asked for, and for others that a report covers. */
export function lockSecurity(lock: ProjectLock, reports: SecurityReport[], now: Date): SecurityEvidence[] {
  return lock.sources.flatMap((source) => source.skills.flatMap((skill) => {
    const found = evidenceFor(reports, skill, closureDigests(lock, source, skill), now);
    return skill.requested ? found : found.filter((item) => item.provider !== null);
  })).sort((a, b) => compareStrings(a.skill, b.skill) || compareStrings(a.provider ?? '', b.provider ?? '') || compareStrings(a.report ?? '', b.report ?? ''));
}

export function securityProblems(evidence: SecurityEvidence[]): Problem[] {
  return evidence.filter((item) => item.standing === 'blocked').map((item) => ({ code: 'security', message: item.reason }));
}
