// `dbg-skills verify`: checks a project against its lock without network and
// without writing, for CI. The result has no times and no local paths, so the
// same files always give the same document.

import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { errno } from '../fs/durable.ts';
import { ScanError, toSafeError } from '../scanner/errors.ts';
import { compareStrings } from '../scanner/hash.ts';
import type { TrustState } from '../trust/store.ts';
import { privilegesOf } from './content.ts';
import { inspectPath, skillFolder } from './disk.ts';
import { HOSTS } from './hosts.ts';
import { lockHash, ownedFiles, readConfig, readLock } from './lock.ts';
import { revokedSkills } from './revoked.ts';
import { fileStates } from './status.ts';
import { assertNoJournal } from './transaction.ts';
import { CONFIG_FILE, LOCK_FILE, type Problem, type ProjectConfig, type ProjectLock } from './types.ts';

export const PROOF_SCHEMA_VERSION = 'dbg.proof/v1';

export type CheckId = 'settings' | 'lock' | 'no-interrupted-change' | 'files' | 'no-extra-files' | 'abilities' | 'revocations';

export interface Proof {
  schemaVersion: typeof PROOF_SCHEMA_VERSION;
  result: 'pass' | 'fail';
  /** SHA-256 of the lock file, or null when there is none. */
  lock: string | null;
  allowPrivileged: boolean | null;
  sources: Array<{ id: string; alias: string; commit: string; skills: string[] }>;
  files: number;
  checks: Array<{ id: CheckId; state: 'pass' | 'fail' | 'not-checked'; problems: Problem[] }>;
}

export async function verifyProject(root: string, trust: TrustState | null): Promise<Proof> {
  const checks: Proof['checks'] = [];
  const check = async (id: CheckId, work: (() => Promise<Problem[]>) | null): Promise<void> => {
    let problems: Problem[] = [];
    try {
      problems = work ? await work() : [];
    } catch (error) {
      if (!(error instanceof ScanError)) throw error;
      problems = [toSafeError(error)];
    }
    checks.push({ id, state: work === null ? 'not-checked' : problems.length > 0 ? 'fail' : 'pass', problems });
  };

  let config: ProjectConfig | null = null;
  let lock: ProjectLock | null = null;
  let text: string | null = null;
  await check('settings', async () => {
    config = await readConfig(root);
    return [];
  });
  await check('lock', async () => {
    ({ text, lock } = await readLock(root));
    if (!lock) return [{ code: 'no-lock', message: `There is no ${LOCK_FILE}, so there is nothing to check against.` }];
    if (config && JSON.stringify(config.hosts) !== JSON.stringify(lock.hosts)) return [{ code: 'hosts-changed', message: `${CONFIG_FILE} lists other hosts than the lock.` }];
    return [];
  });
  await check('no-interrupted-change', async () => {
    await assertNoJournal(root);
    return [];
  });
  const locked = lock as ProjectLock | null;
  const allowPrivileged = (config as ProjectConfig | null)?.allowPrivileged ?? null;
  await check('files', locked && (async () => (await fileStates(root, locked)).flatMap(({ path, state }) => (state === 'ok' ? [] : [{
    code: state,
    message: { missing: `${path} is missing.`, edited: `${path} differs from the lock.`, 'line-endings': `${path} differs only in line endings. Add "* -text" for the skill folders to .gitattributes.`, unsafe: `${path} is not a regular file in a real folder.` }[state],
  }]))));
  await check('no-extra-files', locked && (() => extraFiles(root, locked)));
  // The list in a lock is only a claim, so the bytes are read again.
  await check('abilities', locked && allowPrivileged !== null ? async () => {
    if (allowPrivileged) return [];
    const found = new Set<string>(locked.sources.flatMap((source) => source.skills.flatMap((skill) => skill.privileges)));
    for (const [path, file] of ownedFiles(locked)) {
      const disk = await inspectPath(root, path);
      if (disk.kind === 'file') for (const item of privilegesOf(file.path, disk.bytes, file.executable)) found.add(item);
    }
    return [...found].sort(compareStrings).map((item) => ({ code: 'privileged', message: `${item}. ${CONFIG_FILE} does not allow this ("allowPrivileged").` }));
  } : null);
  await check('revocations', locked && trust ? async () => revokedSkills(locked, trust) : null);

  return {
    schemaVersion: PROOF_SCHEMA_VERSION,
    result: checks.some((item) => item.state === 'fail') ? 'fail' : 'pass',
    lock: lockHash(text),
    allowPrivileged,
    sources: (locked?.sources ?? []).map(({ id, alias, commit, skills }) => ({ id, alias, commit, skills: skills.map((skill) => skill.name) })),
    files: ownedFiles(locked).size,
    checks,
  };
}

/** Anything in an installed skill's folder that the lock does not list. A host would read it too. */
async function extraFiles(root: string, lock: ProjectLock): Promise<Problem[]> {
  const owned = ownedFiles(lock);
  const folders = new Set([...owned.keys()].map(skillFolder));
  for (const host of lock.hosts) for (const source of lock.sources) for (const skill of source.skills) folders.add(`${HOSTS[host].skillsDir}/${skill.name}`);
  const problems: Problem[] = [];
  const visit = async (path: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(join(root, path), { withFileTypes: true });
    } catch (error) {
      if (['ENOENT', 'ENOTDIR'].includes(errno(error) ?? '')) return;
      throw error;
    }
    for (const entry of entries.sort((a, b) => compareStrings(a.name, b.name))) {
      const inside = `${path}/${entry.name}`;
      if (entry.isDirectory()) await visit(inside);
      else if (!owned.has(inside)) problems.push({ code: 'extra-file', message: `${inside} is in an installed skill but not in the lock.` });
    }
  };
  for (const folder of [...folders].sort(compareStrings)) await visit(folder);
  return problems;
}

export function describeProof(proof: Proof): string {
  const marks = { pass: 'ok', fail: 'FAIL', 'not-checked': 'not checked' };
  const lines = proof.checks.flatMap((item) => [`${marks[item.state]}: ${item.id}`, ...item.problems.map((problem) => `  ${problem.message}`)]);
  const skills = proof.sources.reduce((sum, source) => sum + source.skills.length, 0);
  lines.push(proof.result === 'pass'
    ? `The project matches its lock: ${skills} skill${skills === 1 ? '' : 's'}, ${proof.files} file${proof.files === 1 ? '' : 's'}. This does not say that the skills are safe.`
    : 'The project does not match its lock.');
  if (proof.allowPrivileged) lines.push('Note: dbg-skills.json accepts skills with scripts and other abilities, so those were not checked.');
  return lines.join('\n');
}
