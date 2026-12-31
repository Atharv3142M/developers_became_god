// Read-only reports: what is installed, whether it still matches the lock, and
// whether upstream moved. None of these say that a host loaded a skill.

import { lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { ScanError, toSafeError } from '../scanner/errors.ts';
import { sha256Hex } from '../scanner/hash.ts';
import { parseRepository } from '../scanner/input.ts';
import type { SourceProvider } from '../scanner/types.ts';
import { inspectPath } from './disk.ts';
import { HOST_IDS, HOSTS, type HostId } from './hosts.ts';
import { ownedFiles, readConfig, readLock } from './lock.ts';
import type { SecurityReport } from '../security/types.ts';
import type { TrustState } from '../trust/store.ts';
import { revokedSkills } from './revoked.ts';
import { lockSecurity, securityProblems } from './security.ts';
import { assertNoJournal } from './transaction.ts';
import { CONFIG_FILE, type Problem, type ProjectLock } from './types.ts';

export type FileState = 'ok' | 'missing' | 'edited' | 'line-endings' | 'unsafe';

/** Compares every owned file with the lock. */
export async function fileStates(root: string, lock: ProjectLock): Promise<Array<{ path: string; state: FileState }>> {
  const out: Array<{ path: string; state: FileState }> = [];
  for (const [path, file] of ownedFiles(lock)) {
    const disk = await inspectPath(root, path);
    let state: FileState = disk.kind === 'file' ? 'edited' : disk.kind;
    if (disk.kind === 'file') {
      if (disk.sha256 === file.sha256) state = 'ok';
      else if (sha256Hex(Buffer.from(Buffer.from(disk.bytes).toString('latin1').replaceAll('\r\n', '\n'), 'latin1')) === file.sha256) state = 'line-endings';
    }
    out.push({ path, state });
  }
  return out;
}

export async function doctor(root: string, trust: TrustState | null = null, reports: SecurityReport[] | null = null): Promise<{ problems: Problem[]; notes: string[] }> {
  const problems: Problem[] = [];
  const notes: string[] = [];
  const attempt = async <T>(work: Promise<T>): Promise<T | null> => {
    try {
      return await work;
    } catch (error) {
      if (!(error instanceof ScanError)) throw error;
      problems.push(toSafeError(error));
      return null;
    }
  };
  await attempt(assertNoJournal(root));
  const config = await attempt(readConfig(root));
  const lock = (await attempt(readLock(root)))?.lock ?? null;
  if (!lock) return { problems, notes: [...notes, 'Nothing is installed in this project.'] };
  if (config && JSON.stringify(config.hosts) !== JSON.stringify(lock.hosts)) {
    problems.push({ code: 'hosts-changed', message: `${CONFIG_FILE} lists other hosts than the lock. Make a plan with "dbg-skills plan --sync".` });
  }
  const advice: Record<Exclude<FileState, 'ok'>, string> = {
    missing: 'is missing. Run "dbg-skills restore".',
    edited: 'has local edits. They are kept until you remove them.',
    'line-endings': 'differs only in line endings. Add "* -text" for the skill folders to .gitattributes.',
    unsafe: 'is not a regular file in a real folder.',
  };
  for (const { path, state } of await fileStates(root, lock)) if (state !== 'ok') problems.push({ code: state, message: `${path} ${advice[state]}` });
  problems.push(...revokedSkills(lock, trust));
  const security = reports ? lockSecurity(lock, reports, new Date()) : [];
  problems.push(...securityProblems(security));
  for (const item of security) if (item.standing !== 'blocked') notes.push(item.reason);
  for (const skill of lock.sources.flatMap((source) => source.skills)) {
    for (const id of lock.hosts) {
      const personal = join(homedir(), HOSTS[id].personalDir, skill.name);
      if (await exists(personal)) notes.push(`${HOSTS[id].label} also has a personal skill named ${skill.name} (${personal}). Check which one it uses.`);
    }
  }
  notes.push('These checks cover files only. Start the host and call a skill to confirm that it loaded.');
  return { problems, notes };
}

export interface UpstreamState {
  repository: string;
  ref: string;
  locked: string;
  upstream: string | null;
  state: 'current' | 'changed' | 'tag-moved' | 'pinned' | 'replaced';
}

/** Asks GitHub where each locked ref points now. */
export async function checkUpstream(root: string, provider: SourceProvider): Promise<UpstreamState[]> {
  const { lock } = await readLock(root);
  const out: UpstreamState[] = [];
  for (const source of lock?.sources ?? []) {
    const entry = { repository: source.alias, ref: source.qualifiedRef ?? source.commit, locked: source.commit };
    if (source.qualifiedRef === null) {
      out.push({ ...entry, upstream: null, state: 'pinned' });
      continue;
    }
    const repo = parseRepository(source.alias);
    // The name can be reused after a rename, so compare the numeric id.
    if (`github:${(await provider.getRepository(repo)).id}` !== source.id) {
      out.push({ ...entry, upstream: null, state: 'replaced' });
      continue;
    }
    const upstream = (await provider.resolveRef(repo, source.qualifiedRef)).commitSha;
    out.push({ ...entry, upstream, state: upstream === source.commit ? 'current' : source.refKind === 'tag' ? 'tag-moved' : 'changed' });
  }
  return out;
}

export async function detectHosts(root: string): Promise<HostId[]> {
  const found: HostId[] = [];
  for (const id of HOST_IDS) {
    for (const marker of HOSTS[id].markers) {
      if (await exists(join(root, marker))) {
        found.push(id);
        break;
      }
    }
  }
  return found;
}

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(() => true, () => false);
}
