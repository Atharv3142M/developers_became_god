// Applies file changes so that a crash at any point can be undone.
//
//   1. Copy every new and replaced file into .dbg-skills/objects.
//   2. Write .dbg-skills/journal.json.
//   3. Replace files one at a time, each by an atomic rename.
//   4. Write dbg-skills.lock.json. This is the commit point.
//   5. Remember the old lock for `revert`, then delete the journal.
//
// Recovery reads the journal. If the new lock is in place the change finished,
// so only step 5 is repeated. Otherwise every file goes back to its old bytes.

import { lstat, mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLock, errno, isTemporaryFor, syncDirectory, writeFileAtomic } from '../fs/durable.ts';
import { ScanError } from '../scanner/errors.ts';
import { basename, dirname } from '../scanner/paths.ts';
import type { SourceProvider } from '../scanner/types.ts';
import type { TrustState } from '../trust/store.ts';
import { revokedSkills } from './revoked.ts';
import { closureDigests } from './security.ts';
import { ContentStore, installPathReason, lockedBytes, privilegesOf } from './content.ts';
import { diffLocks, inspectPath } from './disk.ts';
import { HOST_IDS, HOSTS } from './hosts.ts';
import { lockHash, ownedFiles, parseJson, readConfig, readLock, readProjectFile, serializeLock, validateLock } from './lock.ts';
import { JOURNAL_SCHEMA_VERSION, LOCK_FILE, STATE_DIR, type Journal, type Operation, type ProjectLock, type ProjectPlan } from './types.ts';

const JOURNAL = `${STATE_DIR}/journal.json`;
const PREVIOUS = `${STATE_DIR}/previous.json`;
const HEX64 = /^[0-9a-f]{64}$/;

export interface ApplyContext {
  root: string;
  cache: ContentStore;
  /** Null for an offline run. */
  provider: SourceProvider | null;
  /** What this user's trusted signer revoked. Null when no signer is trusted. */
  trust?: TrustState | null;
  /** Called after each durable step. Tests use it to stop the process there. */
  onStep?: (step: string) => void;
}

export interface ApplyResult {
  operations: Operation[];
  keptEdits: string[];
  /** True when an interrupted earlier change was cleaned up first. */
  recovered: boolean;
}

/** Applies exactly the plan the user looked at, or nothing. */
export async function applyPlan(context: ApplyContext, plan: ProjectPlan): Promise<ApplyResult> {
  if (plan.status === 'blocked') throw new ScanError('invalid-input', 'This plan is blocked and cannot be applied.');
  assertNotRevoked(context, plan.lock);
  assertSecurity(plan);
  return exclusive(context, async (recovered) => {
    const { text, lock } = await readLock(context.root);
    const changes = await diffLocks(context.root, lock, plan.lock);
    const config = await readConfig(context.root);
    if (
      lockHash(text) !== plan.baseLock ||
      changes.conflicts.length > 0 ||
      JSON.stringify(config.hosts) !== JSON.stringify(plan.lock.hosts) ||
      JSON.stringify([changes.operations, changes.keptEdits]) !== JSON.stringify([plan.operations, plan.keptEdits])
    ) {
      throw new ScanError('conflict', 'The project changed after this plan was made. Nothing was applied. Make a new plan.');
    }
    if (plan.status === 'ready') await run(context, text, serializeLock(plan.lock), changes.operations, plan.lock);
    return { operations: changes.operations, keptEdits: changes.keptEdits, recovered };
  });
}

/** A plan's security evidence must not block it, and must be about the files in it. */
function assertSecurity(plan: ProjectPlan): void {
  for (const item of plan.security) {
    if (item.standing === 'blocked') throw new ScanError('invalid-input', `${item.reason} Nothing was applied.`);
    if (item.closureDigest === null && item.standing === 'unknown') continue;
    const source = plan.lock.sources.find((entry) => entry.skills.some((skill) => skill.id === item.skill));
    const skill = source?.skills.find((entry) => entry.id === item.skill);
    if (!source || !skill || !closureDigests(plan.lock, source, skill).includes(item.closureDigest ?? '')) {
      throw new ScanError('integrity', 'A security report in this plan is for other files. Nothing was applied. Make a new plan.');
    }
  }
}

/** Puts back missing files, byte for byte. Never changes the lock. */
export async function restore(context: ApplyContext): Promise<ApplyResult> {
  return exclusive(context, async (recovered) => {
    const { text, lock } = await readLock(context.root);
    if (!lock) throw new ScanError('not-found', `No ${LOCK_FILE} here, so there is nothing to restore.`);
    assertNotRevoked(context, lock);
    const changes = await diffLocks(context.root, lock, lock);
    if (changes.conflicts.length > 0) throw new ScanError('conflict', changes.conflicts.map((item) => item.message).join(' '));
    await run(context, text, text, changes.operations, lock);
    return { operations: changes.operations, keptEdits: changes.keptEdits, recovered };
  });
}

/** Undoes the last applied change. Running it again brings the change back. */
export async function revert(context: ApplyContext, options: { dryRun?: boolean } = {}): Promise<ApplyResult> {
  const plan = async () => {
    const saved = await readProjectFile(context.root, PREVIOUS);
    if (saved === null) throw new ScanError('not-found', 'There is no earlier change to undo on this machine.');
    const target = (parseJson(saved, PREVIOUS) as { lock?: unknown } | null)?.lock;
    if (target !== null && typeof target !== 'string') throw new ScanError('invalid-input', `${PREVIOUS} is damaged.`);
    const { text, lock } = await readLock(context.root);
    const next = target === null ? null : validateLock(parseJson(target, PREVIOUS));
    if (next) assertNotRevoked(context, next);
    const changes = await diffLocks(context.root, lock, next);
    if (changes.conflicts.length > 0) throw new ScanError('conflict', changes.conflicts.map((item) => item.message).join(' '));
    return { text, target, next, changes };
  };
  if (options.dryRun) {
    await assertNoJournal(context.root);
    const { changes } = await plan();
    return { operations: changes.operations, keptEdits: changes.keptEdits, recovered: false };
  }
  return exclusive(context, async (recovered) => {
    const { text, target, next, changes } = await plan();
    await run(context, text, target, changes.operations, next);
    return { operations: changes.operations, keptEdits: changes.keptEdits, recovered };
  });
}

/** Finishes or undoes an interrupted change. */
export async function recover(context: ApplyContext): Promise<boolean> {
  return exclusive(context, async (recovered) => recovered);
}

export async function assertNoJournal(root: string): Promise<void> {
  if ((await stateDir(root)) && (await readProjectFile(root, JOURNAL)) !== null) {
    throw new ScanError('conflict', 'An earlier change was interrupted. Run "dbg-skills recover" first.');
  }
}

// ---------------------------------------------------------------------------

/** An old plan, lock or undo cannot bring a revoked skill back. */
function assertNotRevoked(context: ApplyContext, lock: ProjectLock): void {
  const revoked = revokedSkills(lock, context.trust ?? null);
  if (revoked.length > 0) throw new ScanError('integrity', `${revoked.map((item) => item.message).join(' ')} Nothing was changed.`);
}

async function exclusive<T>(context: ApplyContext, work: (recovered: boolean) => Promise<T>): Promise<T> {
  const { root } = context;
  if (!(await stateDir(root))) {
    await mkdir(join(root, STATE_DIR)).catch(async (error: unknown) => {
      // Another process can make the folder first. The lock below decides who continues.
      if (errno(error) !== 'EEXIST' || !(await stateDir(root))) throw error;
    });
    await syncDirectory(root);
  }
  const lock = await acquireLock(join(root, STATE_DIR, 'apply.lock'), 'this project');
  try {
    // A write killed before its rename leaves a temporary file. No journal exists yet, so clear it here.
    await removeTemporaries(join(root, STATE_DIR), '.gitignore');
    // Keeps this machine's state out of version control without editing the user's files.
    if ((await readProjectFile(root, `${STATE_DIR}/.gitignore`)) === null) await writeFileAtomic(join(root, STATE_DIR, '.gitignore'), '*\n');
    const recovered = await finishInterrupted(root);
    return await work(recovered);
  } finally {
    await lock.release();
  }
}

/** Removes only the temporary files that `writeFileAtomic` names after `target`, in `dir`. */
async function removeTemporaries(dir: string, target: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    if (isTemporaryFor(name, target)) await rm(join(dir, name), { force: true });
  }
}

/** True when the state folder exists. A link there is refused. */
async function stateDir(root: string): Promise<boolean> {
  for (const path of [STATE_DIR, `${STATE_DIR}/objects`]) {
    try {
      if (!(await lstat(join(root, path))).isDirectory()) throw new ScanError('invalid-input', `${path} must be a real folder.`);
    } catch (error) {
      if (errno(error) !== 'ENOENT') throw error;
      if (path === STATE_DIR) return false;
    }
  }
  return true;
}

async function run(context: ApplyContext, oldLock: string | null, newLock: string | null, operations: Operation[], lock: ProjectLock | null): Promise<void> {
  const { root, cache, provider } = context;
  const step = context.onStep ?? (() => undefined);
  if (operations.length === 0 && oldLock === newLock) return;
  const objects = new ContentStore(join(root, STATE_DIR, 'objects'));
  const files = ownedFiles(lock);
  const { allowPrivileged } = await readConfig(root);

  for (const operation of operations) {
    if (operation.after !== null) {
      const file = files.get(operation.path);
      const source = lock?.sources.find((item) => item.id === file?.source);
      if (!file || !source) throw new ScanError('invalid-input', `${operation.path} is not in the lock.`);
      const bytes = (await objects.get(file.sha256)) ?? (await lockedBytes(file, source, cache, provider));
      // The lock's own list could be wrong, so look at the bytes again.
      const privileges = privilegesOf(file.path, bytes, file.executable);
      if (privileges.length > 0 && !allowPrivileged) {
        throw new ScanError('invalid-input', `${privileges.join('; ')}. dbg-skills.json does not allow this ("allowPrivileged").`);
      }
      await objects.put(bytes);
    }
    if (operation.before !== null) {
      const disk = await inspectPath(root, operation.path);
      if (disk.kind !== 'file' || disk.sha256 !== operation.before) throw changed(operation.path);
      await objects.put(disk.bytes);
    }
  }
  step('staged');
  const journal: Journal = { schemaVersion: JOURNAL_SCHEMA_VERSION, oldLock, newLock, operations };
  await writeFileAtomic(join(root, JOURNAL), `${JSON.stringify(journal, null, 2)}\n`);
  step('journal');
  try {
    for (const operation of operations) {
      await replace(root, objects, operation.path, operation.before, operation.after, operation.executable);
      step(`file ${operation.path}`);
    }
    await writeLock(root, newLock);
  } catch (error) {
    await finishInterrupted(root, undefined, true);
    throw error;
  }
  step('lock');
  await finishInterrupted(root, step);
}

function changed(path: string): ScanError {
  return new ScanError('conflict', `${path} changed while dbg-skills was working. Nothing was applied.`);
}

/** Moves one file from `before` to `after`, checking `before` just in time. */
async function replace(root: string, objects: ContentStore, path: string, before: string | null, after: string | null, executable: boolean): Promise<void> {
  const disk = await inspectPath(root, path);
  if (disk.kind === 'unsafe' || (disk.kind === 'file' ? disk.sha256 : null) !== before) throw changed(path);
  if (after === null) {
    await rm(join(root, path), { force: true });
    await syncDirectory(join(root, path, '..'));
    await pruneFolders(root, path);
    return;
  }
  const bytes = await objects.get(after);
  if (!bytes) throw new ScanError('integrity', `The staged copy of ${path} is missing or damaged.`);
  await mkdir(join(root, path, '..'), { recursive: true });
  await writeFileAtomic(join(root, path), bytes, executable ? 0o755 : 0o644);
}

/** Removes folders left empty, up to but not including the skills directory. */
async function pruneFolders(root: string, path: string): Promise<void> {
  const parts = path.split('/').slice(0, -1);
  for (; parts.length > 2; parts.pop()) {
    try {
      await rmdir(join(root, ...parts));
    } catch (error) {
      if (['ENOTEMPTY', 'EEXIST', 'ENOENT', 'EPERM', 'EBUSY', 'EACCES'].includes(errno(error) ?? '')) return;
      throw error;
    }
  }
}

async function writeLock(root: string, text: string | null): Promise<void> {
  if (text === null) await rm(join(root, LOCK_FILE), { force: true });
  else await writeFileAtomic(join(root, LOCK_FILE), text);
}

/** `failed` undoes a restore as well. Its lock stays the same, so the lock can't tell how far it came. */
async function finishInterrupted(root: string, step: (name: string) => void = () => undefined, failed = false): Promise<boolean> {
  const text = await readProjectFile(root, JOURNAL);
  if (text === null) return false;
  const journal = checkJournal(parseJson(text, JOURNAL));
  const objects = new ContentStore(join(root, STATE_DIR, 'objects'));

  // The lock sits in the project root, where a leftover copy would end up in version control.
  for (const path of [...journal.operations.map((item) => item.path), LOCK_FILE, JOURNAL, PREVIOUS]) {
    const parent = dirname(path);
    const target = basename(path);
    await removeTemporaries(join(root, parent), target);
  }

  const committed = (await readProjectFile(root, LOCK_FILE)) === journal.newLock && !(failed && journal.oldLock === journal.newLock);
  if (!committed) {
    const original = ownedFiles(journal.oldLock === null ? null : validateLock(parseJson(journal.oldLock, JOURNAL)));
    for (const operation of [...journal.operations].reverse()) {
      const disk = await inspectPath(root, operation.path);
      const current = disk.kind === 'file' ? disk.sha256 : null;
      // Only undo our own writes. Anything else there now is the user's.
      if (disk.kind === 'unsafe' || current === operation.before || current !== operation.after) continue;
      await replace(root, objects, operation.path, operation.after, operation.before, original.get(operation.path)?.executable ?? false);
    }
    for (const { path } of journal.operations) await pruneFolders(root, path);
  } else if (journal.oldLock !== journal.newLock) {
    await writeFileAtomic(join(root, PREVIOUS), `${JSON.stringify({ lock: journal.oldLock }, null, 2)}\n`);
    step('previous');
  }
  await rm(join(root, JOURNAL), { force: true });
  await syncDirectory(join(root, STATE_DIR));
  step('done');
  await collectObjects(root);
  return true;
}

/** Keeps only the bytes `revert` needs, or everything when its record can't be read. */
async function collectObjects(root: string): Promise<void> {
  let keep = new Set<string>();
  try {
    const saved = await readProjectFile(root, PREVIOUS);
    const target = saved === null ? null : (parseJson(saved, PREVIOUS) as { lock: string | null }).lock;
    if (target !== null) keep = new Set(validateLock(parseJson(target, PREVIOUS)).files.map((file) => file.sha256));
  } catch {
    return; // The change itself is done. `revert` reports the damage.
  }
  const dir = join(root, STATE_DIR, 'objects');
  for (const name of await readdir(dir).catch(() => [])) if (!keep.has(name)) await rm(join(dir, name), { force: true });
}

function checkJournal(value: unknown): Journal {
  const journal = value as Journal;
  const hash = (item: unknown) => item === null || (typeof item === 'string' && HEX64.test(item));
  const text = (item: unknown) => item === null || typeof item === 'string';
  const ok =
    journal?.schemaVersion === JOURNAL_SCHEMA_VERSION &&
    text(journal.oldLock) &&
    text(journal.newLock) &&
    Array.isArray(journal.operations) &&
    journal.operations.every((item) => typeof item?.path === 'string' && managed(item.path) && hash(item.before) && hash(item.after));
  if (!ok) throw new ScanError('integrity', `${JOURNAL} is damaged. Compare your skill folders with ${LOCK_FILE}, then delete ${JOURNAL}.`);
  return journal;
}

/** True for a safe path inside a host's skills directory. */
function managed(path: string): boolean {
  const host = HOST_IDS.find((id) => path.startsWith(`${HOSTS[id].skillsDir}/`));
  return host !== undefined && installPathReason(path.slice(HOSTS[host].skillsDir.length + 1)) === null;
}
