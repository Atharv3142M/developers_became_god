import type { TreeEntry } from './types.ts';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * Returns a reason when a repository path is unsafe to materialize on any
 * supported OS, or null when it is acceptable.
 */
export function unsafePathReason(path: string, maxLength: number): string | null {
  if (path.length === 0) return 'empty path';
  if (path.length > maxLength) return `path longer than ${maxLength} characters`;
  if (path.startsWith('/')) return 'absolute path';
  if (/^[A-Za-z]:/.test(path)) return 'drive-qualified path';
  if (path.includes('\\')) return 'backslash in path';
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'control character in path';
  if (/[<>:"|?*]/.test(path)) return 'character not allowed on Windows';
  for (const segment of path.split('/')) {
    if (segment === '') return 'empty path segment';
    if (segment === '.' || segment === '..') return 'relative segment in path';
    if (WINDOWS_RESERVED.test(segment)) return 'Windows reserved name';
    if (/[. ]$/.test(segment)) return 'segment ends with a dot or space';
    if (segment.toLowerCase() === '.git') return '.git segment';
  }
  return null;
}

export function unsafeModeReason(entry: TreeEntry): string | null {
  if (entry.mode === '120000') return 'symbolic link is not followed';
  if (entry.mode === '160000' || entry.type === 'commit') return 'submodule is not followed';
  return null;
}

/** Paths that collide when the checkout filesystem is case-insensitive. */
export function caseCollisions(paths: string[]): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const key = path.toLowerCase();
    const group = groups.get(key);
    if (group) group.push(path);
    else groups.set(key, [path]);
  }
  const collisions = new Map<string, string[]>();
  for (const group of groups.values()) {
    if (group.length > 1) for (const path of group) collisions.set(path, group);
  }
  return collisions;
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function joinPath(...parts: string[]): string {
  return parts.filter((part) => part !== '').join('/');
}

/**
 * Resolves a relative reference against a directory inside the repository.
 * Returns null when the result would leave the repository root.
 */
export function resolveRelative(baseDir: string, target: string): string | null {
  const segments = baseDir === '' ? [] : baseDir.split('/');
  for (const segment of target.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return segments.join('/');
}

export function isWithin(path: string, dir: string): boolean {
  return dir === '' || path === dir || path.startsWith(`${dir}/`);
}

export function relativeTo(path: string, dir: string): string {
  return dir === '' ? path : path.slice(dir.length + 1);
}
