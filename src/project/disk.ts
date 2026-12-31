// What is on disk in the project, compared with what a lock says should be.

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { errno } from '../fs/durable.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { foldPath } from './content.ts';
import { ownedFiles } from './lock.ts';
import type { Operation, Problem, ProjectLock } from './types.ts';

export type DiskState =
  | { kind: 'missing' }
  | { kind: 'file'; sha256: string; bytes: Uint8Array }
  /** A link, junction, folder or special file, here or in a parent folder. */
  | { kind: 'unsafe'; at: string; reason: string };

/** Looks at a project path without following any link inside the project. */
export async function inspectPath(root: string, path: string): Promise<DiskState> {
  const parts = path.split('/');
  for (let i = 1; i <= parts.length; i += 1) {
    const at = parts.slice(0, i).join('/');
    let info;
    try {
      info = await lstat(join(root, at));
    } catch (error) {
      if (errno(error) === 'ENOENT') return { kind: 'missing' };
      throw error;
    }
    if (info.isSymbolicLink()) return { kind: 'unsafe', at, reason: 'is a link' };
    const last = i === parts.length;
    if (!last && !info.isDirectory()) return { kind: 'unsafe', at, reason: 'is not a folder' };
    if (last && !info.isFile()) return { kind: 'unsafe', at, reason: 'is not a regular file' };
  }
  const bytes = await readFile(join(root, path));
  return { kind: 'file', sha256: sha256Hex(bytes), bytes };
}

export interface Changes {
  operations: Operation[];
  keptEdits: string[];
  conflicts: Problem[];
}

/** The file changes that move the project from one lock to another. */
export async function diffLocks(root: string, from: ProjectLock | null, to: ProjectLock | null): Promise<Changes> {
  const before = ownedFiles(from);
  const after = ownedFiles(to);
  const spelled = new Map([...before.keys()].map((path) => [foldPath(path), path]));
  const operations: Operation[] = [];
  const keptEdits: string[] = [];
  const conflicts = new Map<string, Problem>();
  const conflict = (key: string, code: string, message: string) => conflicts.set(key, { code, message });

  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort(compareStrings)) {
    const old = before.get(path);
    const next = after.get(path);
    const disk = await inspectPath(root, path);
    if (disk.kind === 'unsafe') {
      conflict(disk.at, 'unsafe-path', `${disk.at} ${disk.reason}. dbg-skills only writes through real folders.`);
      continue;
    }
    const current = disk.kind === 'file' ? disk.sha256 : null;
    const other = spelled.get(foldPath(path));
    if (current !== null && !old && other !== undefined && (await sameFile(root, path, other))) {
      conflict(path, 'case-rename', `${other} becomes ${path}, and this disk treats both names as one file. Remove the skill first, then install the new version.`);
      continue;
    }
    if (current === (next?.sha256 ?? null)) {
      if (next && !old) conflict(path, 'unowned-file', `${path} already exists and was not installed by dbg-skills.`);
      continue;
    }
    if (current === null || current === old?.sha256) {
      operations.push({ path, before: current, after: next?.sha256 ?? null, executable: next?.executable ?? false });
    } else if (!old) {
      conflict(path, 'unowned-file', `${path} already exists and was not installed by dbg-skills.`);
    } else if (!next || next.sha256 === old.sha256) {
      keptEdits.push(path);
    } else {
      conflict(path, 'edited-file', `${path} has your edits, and this change would replace it. Move your version elsewhere or restore the original first.`);
    }
  }

  // A new skill never moves into a folder that already holds something else.
  const oldFolders = new Set([...before.keys()].map(skillFolder));
  for (const folder of new Set([...after.keys()].map(skillFolder))) {
    if (oldFolders.has(folder)) continue;
    const entries = await readdir(join(root, folder)).catch(() => []);
    if (entries.length > 0) conflict(folder, 'folder-in-use', `${folder} already exists and was not installed by dbg-skills.`);
  }
  return { operations, keptEdits, conflicts: [...conflicts.values()] };
}

async function sameFile(root: string, one: string, two: string): Promise<boolean> {
  const [a, b] = await Promise.all([one, two].map((path) => lstat(join(root, path), { bigint: true }).catch(() => null)));
  return a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;
}

/** `.claude/skills/debug/references/x.md` → `.claude/skills/debug`. */
export function skillFolder(path: string): string {
  return path.split('/').slice(0, 3).join('/');
}
