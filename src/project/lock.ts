// Reading and checking the project's own files. A lock can arrive with a cloned
// repository, so it is validated as strictly as upstream data.

import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errno } from '../fs/durable.ts';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { parseRepository, validateRef } from '../scanner/input.ts';
import { KNOWN_IDS, LICENSE_STATUSES } from '../scanner/license.ts';
import { validateRecipe } from '../scanner/recipe.ts';
import { foldPath, installPathReason, skillEntryFolder } from './content.ts';
import { HOST_IDS, HOSTS, isHostId, type HostId } from './hosts.ts';
import {
  CONFIG_FILE,
  CONFIG_SCHEMA_VERSION,
  LOCK_FILE,
  LOCK_SCHEMA_VERSION,
  type LockFileEntry,
  type LockLicense,
  type LockSkill,
  type LockSource,
  type ProjectConfig,
  type ProjectLock,
} from './types.ts';

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
export const SKILL_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

/** File text, or null when it does not exist. Links and folders are refused. */
export async function readProjectFile(root: string, name: string): Promise<string | null> {
  const path = join(root, name);
  try {
    if (!(await lstat(path)).isFile()) throw new ScanError('invalid-input', `${name} is not a regular file.`);
    return await readFile(path, 'utf8');
  } catch (error) {
    if (errno(error) === 'ENOENT') return null;
    throw error;
  }
}

export function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ScanError('invalid-input', `${what} is not valid JSON.`);
  }
}

export async function readConfig(root: string): Promise<ProjectConfig> {
  const text = await readProjectFile(root, CONFIG_FILE);
  if (text === null) throw new ScanError('not-found', `No ${CONFIG_FILE} here. Run "dbg-skills init" in the project root first.`);
  const value = parseJson(text, CONFIG_FILE) as ProjectConfig;
  if (value?.schemaVersion !== CONFIG_SCHEMA_VERSION) throw new ScanError('invalid-input', `${CONFIG_FILE} must use schemaVersion ${CONFIG_SCHEMA_VERSION}.`);
  if (typeof value.allowPrivileged !== 'boolean') throw new ScanError('invalid-input', `${CONFIG_FILE}: allowPrivileged must be true or false.`);
  return { schemaVersion: CONFIG_SCHEMA_VERSION, hosts: checkHosts(value.hosts, CONFIG_FILE), allowPrivileged: value.allowPrivileged };
}

export function checkHosts(value: unknown, what: string): HostId[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isHostId)) {
    throw new ScanError('invalid-input', `${what}: hosts must list at least one of ${HOST_IDS.join(', ')}.`);
  }
  return HOST_IDS.filter((id) => value.includes(id));
}

export async function readLock(root: string): Promise<{ text: string | null; lock: ProjectLock | null }> {
  const text = await readProjectFile(root, LOCK_FILE);
  return { text, lock: text === null ? null : validateLock(parseJson(text, LOCK_FILE)) };
}

export function lockHash(text: string | null): string | null {
  return text === null ? null : sha256Hex(text);
}

export function serializeLock(lock: ProjectLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`;
}

/** `RegExp.test` alone turns its argument into text, so it accepts `["abc"]` for `abc`. */
function matches(pattern: RegExp, value: unknown): boolean {
  return typeof value === 'string' && pattern.test(value);
}

/** Returns a clean copy with known fields only, in canonical order. */
export function validateLock(value: unknown): ProjectLock {
  const fail = (message: string): never => {
    throw new ScanError('invalid-input', `The lock is invalid: ${message}`);
  };
  const lock = value as ProjectLock;
  if (lock?.schemaVersion !== LOCK_SCHEMA_VERSION) fail(`schemaVersion must be ${LOCK_SCHEMA_VERSION}.`);
  const hosts = checkHosts(lock.hosts, 'The lock');
  if (!Array.isArray(lock.sources) || !Array.isArray(lock.files)) fail('sources and files must be arrays.');

  const names = new Set<string>();
  const sources = lock.sources.map((source): LockSource => {
    if (!matches(/^github:\d+$/, source?.id)) fail('a source has a malformed id.');
    if (typeof source.alias !== 'string' || typeof source.requestedRef !== 'string') fail(`${source.id} needs an alias and a requestedRef.`);
    parseRepository(source.alias);
    validateRef(source.requestedRef);
    if (source.qualifiedRef !== null) {
      if (typeof source.qualifiedRef !== 'string' || !/^refs\/(heads|tags)\//.test(source.qualifiedRef)) fail(`${source.id} has a malformed qualifiedRef.`);
      validateRef(source.qualifiedRef);
    }
    if (!['branch', 'tag', 'commit'].includes(source.refKind)) fail(`${source.id} has an unknown refKind.`);
    if (!matches(HEX40, source.commit)) fail(`${source.id} is not pinned to a full commit SHA.`);
    if (typeof source.scannerVersion !== 'string' || !Array.isArray(source.skills) || source.skills.length === 0) fail(`${source.id} is incomplete.`);
    const ids = new Set(source.skills.map((skill) => skill?.id));
    const skills = source.skills.map((skill): LockSkill => {
      if (typeof skill?.id !== 'string' || !skill.id.startsWith(`${source.id}:`)) fail(`${source.id} lists a skill from another source.`);
      if (typeof skill.name !== 'string' || !SKILL_NAME.test(skill.name)) fail(`${skill.id} has a name that is not a safe folder name.`);
      if (names.has(skill.name.toLowerCase())) fail(`two skills would share the folder ${skill.name}.`);
      names.add(skill.name.toLowerCase());
      if (typeof skill.digest !== 'string' || !DIGEST.test(skill.digest) || typeof skill.requested !== 'boolean') fail(`${skill.id} is incomplete.`);
      if (!isStringArray(skill.requires) || !skill.requires.every((id) => ids.has(id))) fail(`${skill.id} requires a skill that is not in the lock.`);
      if (!isStringArray(skill.privileges) || (skill.declaredLicense !== null && typeof skill.declaredLicense !== 'string')) fail(`${skill.id} is incomplete.`);
      const { id, name, digest, requested, requires, privileges, declaredLicense } = skill;
      return { id, name, digest, requested, requires: [...requires].sort(compareStrings), privileges: [...privileges].sort(compareStrings), declaredLicense, license: checkLicense(skill.license ?? null, () => fail(`${id} has malformed license evidence.`)) };
    });
    const { id, alias, requestedRef, refKind, qualifiedRef, commit, scannerVersion } = source;
    return {
      id, alias, requestedRef, refKind, qualifiedRef, commit, scannerVersion,
      recipe: source.recipe === null ? null : validateRecipe(source.recipe),
      skills: skills.sort((a, b) => compareStrings(a.id, b.id)),
    };
  });
  const sourceIds = new Set(sources.map((source) => source.id));
  if (sourceIds.size !== sources.length) fail('a source appears twice.');

  const paths = new Set<string>();
  const files = lock.files.map((file): LockFileEntry => {
    if (typeof file?.path !== 'string') fail('a file has no path.');
    const reason = installPathReason(file.path);
    if (reason) fail(`${JSON.stringify(file.path)}: ${reason}.`);
    if (paths.has(foldPath(file.path))) fail(`${file.path} appears twice, or differs from another file only in case or accents.`);
    paths.add(foldPath(file.path));
    if (!sourceIds.has(file.source) || typeof file.upstreamPath !== 'string' || file.upstreamPath === '') fail(`${file.path} has no source.`);
    if (!matches(HEX40, file.blobSha) || !matches(HEX64, file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0 || typeof file.executable !== 'boolean') fail(`${file.path} is incomplete.`);
    const { path, source, upstreamPath, blobSha, sha256, size, executable } = file;
    return { path, source, upstreamPath, blobSha, sha256, size, executable };
  });
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i += 1) if (paths.has(parts.slice(0, i).join('/'))) fail(`${path} is inside another file.`);
  }
  // Otherwise a host would load a skill that no command lists.
  for (const path of paths) {
    const folder = skillEntryFolder(path);
    if (folder !== null && !names.has(folder)) fail(`${path} is a skill that the lock does not name.`);
  }
  const exact = new Set(files.map((file) => file.path));
  for (const { name } of sources.flatMap((source) => source.skills)) if (!exact.has(`${name}/SKILL.md`)) fail(`${name} has no SKILL.md.`);
  return {
    schemaVersion: LOCK_SCHEMA_VERSION,
    hosts,
    sources: sources.sort((a, b) => compareStrings(a.id, b.id)),
    files: files.sort((a, b) => compareStrings(a.path, b.path)),
  };
}

function checkLicense(value: LockLicense | null, fail: () => never): LockLicense | null {
  if (value === null) return null;
  if (!LICENSE_STATUSES.includes(value.status) || !isStringArray(value.licenses) || !value.licenses.every((id) => KNOWN_IDS.includes(id)) || !isStringArray(value.files)) return fail();
  return { status: value.status, licenses: [...value.licenses].sort(compareStrings), files: [...value.files].sort(compareStrings) };
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

/** Every project path the lock owns, with its expected content. */
export function ownedFiles(lock: ProjectLock | null): Map<string, LockFileEntry> {
  const owned = new Map<string, LockFileEntry>();
  for (const host of lock?.hosts ?? []) for (const file of lock?.files ?? []) owned.set(`${HOSTS[host].skillsDir}/${file.path}`, file);
  return owned;
}
