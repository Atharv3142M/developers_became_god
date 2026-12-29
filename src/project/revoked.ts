import { revocationOf, type TrustState } from '../trust/store.ts';
import type { Problem, ProjectLock } from './types.ts';

/**
 * Skills in a lock that a trusted signer revoked. The digest in a lock is only
 * a claim, so the files are compared too: their bytes are checked before use.
 */
export function revokedSkills(lock: ProjectLock, trust: TrustState | null): Problem[] {
  if (!trust) return [];
  const problems: Problem[] = [];
  const covered = new Set<string>();
  for (const skill of lock.sources.flatMap((source) => source.skills)) {
    const files = lock.files.filter((file) => file.path.startsWith(`${skill.name}/`)).map((file) => file.sha256);
    const match = revocationOf(trust, skill.digest, files);
    if (!match) continue;
    for (const file of files) covered.add(file);
    problems.push({ code: 'revoked', message: `${skill.name} was revoked: ${match.reason.replace(/[^\x20-\x7e]/g, '?')}. Remove it with "dbg-skills plan --remove ${skill.name}".` });
  }
  // Files shared by several skills sit outside every skill folder.
  for (const file of lock.files) {
    if (covered.has(file.sha256) || !revocationOf(trust, '', [file.sha256])) continue;
    problems.push({ code: 'revoked', message: `${file.path} was revoked. Remove the skill that uses it.` });
  }
  return problems;
}
