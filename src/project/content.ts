// Skill bytes: the content-addressed cache, and the checks on what a skill can
// do beyond giving instructions. Bytes are read as data and never run.

import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { writeFileAtomic } from '../fs/durable.ts';
import { ScanError } from '../scanner/errors.ts';
import { gitBlobSha, sha256Hex } from '../scanner/hash.ts';
import { parseRepository } from '../scanner/input.ts';
import { unsafePathReason } from '../scanner/paths.ts';
import { SCRIPT_EXTENSIONS } from '../scanner/scan.ts';
import type { SourceProvider } from '../scanner/types.ts';
import type { LockFileEntry, LockSource } from './types.ts';

export const MAX_PATH = 240;
/** Disks allow 255 bytes in one name, and writeFileAtomic adds up to 17 for its temporary file. */
const MAX_NAME_BYTES = 238;
/** Names Windows keeps for devices that the scanner's own list does not have. */
const DEVICE = /^((con|prn|aux|nul|com[0-9]|lpt[0-9]) +|com[\u00b9\u00b2\u00b3]|lpt[\u00b9\u00b2\u00b3]|conin\$|conout\$)(\..*)?$/i;

/** Files named by the SHA-256 of their bytes. Every read is checked. */
export class ContentStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  async get(sha256: string): Promise<Uint8Array | null> {
    const bytes = await readFile(join(this.dir, sha256)).catch(() => null);
    return bytes && sha256Hex(bytes) === sha256 ? bytes : null;
  }

  async put(bytes: Uint8Array): Promise<string> {
    const sha256 = sha256Hex(bytes);
    if (!(await this.get(sha256))) {
      await mkdir(this.dir, { recursive: true });
      await writeFileAtomic(join(this.dir, sha256), bytes);
    }
    return sha256;
  }
}

/** Shared by every project of this user, so a restore can work offline. */
export function defaultCache(): ContentStore {
  return new ContentStore(process.env.DBG_CACHE_DIR || join(homedir(), '.cache', 'dbg-skills', 'sha256'));
}

/** Locked bytes from the cache, or from the exact upstream commit. */
export async function lockedBytes(file: LockFileEntry, source: LockSource, cache: ContentStore, provider: SourceProvider | null): Promise<Uint8Array> {
  const cached = await cache.get(file.sha256);
  if (cached) return cached;
  if (!provider) throw new ScanError('not-found', `${file.path} is not in the local cache, and this run is offline.`);
  const entry = { path: file.upstreamPath, mode: '100644', type: 'blob' as const, sha: file.blobSha, size: file.size };
  const bytes = await provider.readBlob(parseRepository(source.alias), source.commit, entry, file.size);
  if (gitBlobSha(bytes) !== file.blobSha || sha256Hex(bytes) !== file.sha256) {
    throw new ScanError('integrity', `${source.alias} returned bytes for ${file.upstreamPath} that do not match the lock.`);
  }
  await cache.put(bytes);
  return bytes;
}

/**
 * Equal for two paths that some supported disk treats as one: macOS and Windows
 * ignore case, and macOS also ignores how an accent is encoded.
 */
export function foldPath(path: string): string {
  return path.normalize('NFD').toUpperCase().toLowerCase().normalize('NFC');
}

/** The skill folder when a host would read this file as a skill, or null. */
export function skillEntryFolder(path: string): string | null {
  return /^([^/]+)\/skill\.md$/.exec(foldPath(path))?.[1] ?? null;
}

/** Characters that can make a name look like another one, such as a script like an image. */
const DECEPTIVE = /[\u0080-\u009f\u00ad\u061c\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e0fff}]/u;

/**
 * Why a file cannot go in a skills directory, or null. Dotfiles are refused
 * because hosts read some of them as configuration: a skill folder with a
 * `.claude-plugin/` is loaded as a plugin, hooks included.
 */
export function installPathReason(path: string): string | null {
  const unsafe = unsafePathReason(path, MAX_PATH);
  if (unsafe) return unsafe;
  if (DECEPTIVE.test(path)) return 'invisible or text-reversing character in the name';
  if (/\p{Surrogate}/u.test(path)) return 'broken character in the name';
  const segments = path.split('/');
  if (segments.some((segment) => Buffer.byteLength(segment) > MAX_NAME_BYTES)) return `name longer than ${MAX_NAME_BYTES} bytes`;
  if (segments.some((segment) => DEVICE.test(segment))) return 'Windows reserved name';
  if (segments.length < 2) return 'file outside a skill folder';
  if (segments.some((segment) => segment.startsWith('.'))) return 'hidden file or folder';
  if (segments.length === 2 && /^(plugin|mcp|gemini-extension)\.json$/i.test(segments[1])) return 'plugin manifest inside a skill';
  return null;
}

/** Frontmatter keys that only describe a skill or limit how it is called. */
const INERT_KEYS = new Set([
  'name', 'description', 'license', 'compatibility', 'metadata', 'version', 'author', 'tags',
  'when_to_use', 'argument-hint', 'arguments', 'disable-model-invocation', 'user-invocable',
]);

/**
 * What a file adds beyond instructions. Unknown or unusual frontmatter counts,
 * so a new host feature is not let through by accident.
 */
export function privilegesOf(path: string, bytes: Uint8Array, executable: boolean): string[] {
  const found: string[] = [];
  const shebang = bytes[0] === 0x23 && bytes[1] === 0x21; // "#!", which needs no extension or mode to run
  if (executable || shebang || SCRIPT_EXTENSIONS.test(path)) found.push(`script: ${path}`);
  if (/^[^/]+\/agents\/[^/]+\.ya?ml$/i.test(path)) found.push(`host settings: ${path}`);
  if (!/(^|\/)skill\.md$/i.test(path)) return found;

  const text = new TextDecoder().decode(bytes);
  const { keys, irregular } = frontmatterKeys(text);
  for (const key of keys) if (!INERT_KEYS.has(key)) found.push(`frontmatter ${key}: ${path}`);
  if (irregular) found.push(`frontmatter that could not be read reliably: ${path}`);
  // Claude Code runs !`command` and ```! blocks while it loads the skill.
  if (/!`[^`\n]+`/.test(text) || /^[^\S\r\n\u2028\u2029]*(`{3,}|~{3,})\s*!/m.test(text)) found.push(`command run on load: ${path}`);
  return found;
}

function frontmatterKeys(text: string): { keys: string[]; irregular: boolean } {
  const lines = text.split(/\r\n|\r|\n/);
  if (lines[0].trim() !== '---') return { keys: [], irregular: true };
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (end === -1) return { keys: [], irregular: true };
  const keys: string[] = [];
  let irregular = false;
  for (const line of lines.slice(1, end)) {
    if (line.trim() === '' || /^\s*#/.test(line) || /^[ \t]/.test(line) || /^- /.test(line)) continue;
    const key = /^([A-Za-z0-9_-]+)\s*:(\s|$)/.exec(line)?.[1];
    if (key) keys.push(key);
    else irregular = true;
  }
  // YAML lets the whole block be indented, which would hide every key above.
  if (!keys.includes('name')) irregular = true;
  return { keys, irregular };
}

/** The scalar `license` value in SKILL.md frontmatter. */
export function declaredLicense(bytes: Uint8Array): string | null {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(new TextDecoder().decode(bytes))?.[1] ?? '';
  const value = /^license:[ \t]*(\S.*)$/m.exec(block)?.[1].trim().replace(/^(['"])(.*)\1$/, '$2');
  return value ? value.slice(0, 200) : null;
}
