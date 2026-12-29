// Reads what other skill installers left in a project and suggests the plans
// that would replace it. It writes nothing and uses no network.
//
// Formats, checked against the published code of each tool:
//   skills-lock.json      npm `skills` 1.13.1 (lock versions 1 and 2)
//   SKILL.md `metadata`   GitHub CLI 2.108.0, `gh skill install`
//
// Both are project files that anyone may have edited. Values are checked before
// they go into a suggested command, because people paste commands into a shell.

import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, realpath } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { errno } from '../fs/durable.ts';
import { compareStrings } from '../scanner/hash.ts';
import { parseRepository, validateRef } from '../scanner/input.ts';
import { splitLines } from '../scanner/text.ts';
import { HOST_IDS, HOSTS } from './hosts.ts';
import { parseJson, readLock, readProjectFile } from './lock.ts';

export const IMPORT_SCHEMA_VERSION = 'dbg.import/v1';
const LOCK_FILE = 'skills-lock.json';
const MAX_FILES = 2000;
const MAX_BYTES = 50_000_000;

export interface FoundSkill {
  /** Folder name, or the lock key when no folder exists. */
  name: string;
  tool: 'skills' | 'gh' | null;
  /** Project folders that hold it, relative to the project root. */
  folders: string[];
  /** `owner/name` on github.com, or null when there is none that can be used. */
  repository: string | null;
  ref: string | null;
  /** True when `ref` is a full commit, so a plan starts from the same upstream files. */
  exact: boolean;
  /** Folder of the skill in the repository. */
  path: string | null;
  /** Compared with the hash the other tool recorded. `unknown` when it recorded none that can be checked. */
  localChanges: 'no' | 'yes' | 'unknown';
  /** Why no plan is suggested, or null. */
  problem: string | null;
}

export interface ImportPreview {
  schemaVersion: typeof IMPORT_SCHEMA_VERSION;
  skills: FoundSkill[];
  /** One per repository and ref, because skills from one repository share a commit. */
  plans: Array<{ repository: string; ref: string; skills: string[]; command: string }>;
  notes: string[];
}

export async function previewImport(project: string): Promise<ImportPreview> {
  const root = await realpath(project);
  const notes: string[] = [];
  const { lock } = await readLock(root);
  const managed = new Set((lock?.sources ?? []).flatMap((source) => source.skills.map((skill) => skill.name)));
  const { version, entries } = await readSkillsLock(root);
  const skills: FoundSkill[] = [];

  const folders = new Map<string, Array<{ path: string; real: string | null }>>();
  for (const dir of [...new Set(HOST_IDS.map((id) => HOSTS[id].skillsDir))]) {
    for (const name of await listFolder(join(root, dir))) {
      if (managed.has(name)) continue;
      const path = `${dir}/${name}`;
      const real = await insideProject(root, join(root, dir, name));
      if (real !== null && !(await isFile(join(real, 'SKILL.md')))) continue;
      folders.set(name, [...(folders.get(name) ?? []), { path, real }]);
    }
  }

  for (const [name, places] of folders) {
    const base = { name, folders: places.map((place) => place.path) };
    const outside = places.find((place) => place.real === null);
    if (outside) {
      skills.push({ ...base, tool: null, ...nothing, problem: `${outside.path} is a link that leaves the project.` });
      continue;
    }
    const entry = entries.get(name);
    if (entry) {
      skills.push({ ...base, tool: 'skills', ...fromSkillsLock(entry), localChanges: await localChanges(places.map((place) => place.real as string), entry, version) });
      continue;
    }
    const metadata = await Promise.all(places.map(async (place) => frontmatterMetadata(await readFile(join(place.real as string, 'SKILL.md'), 'utf8'))));
    const tracked = metadata.filter((item) => item.has('github-repo') || item.has('local-path'));
    const origins = tracked.map((item) => fromGitHubCli(item));
    if (tracked.length === 0) skills.push({ ...base, tool: null, ...nothing, problem: 'No installer recorded where it came from.' });
    else if (tracked.length < metadata.length || new Set(origins.map((item) => JSON.stringify(item))).size > 1) skills.push({ ...base, tool: 'gh', ...nothing, problem: 'Its folders do not come from the same source.' });
    else skills.push({ ...base, tool: 'gh', ...origins[0], localChanges: 'unknown' });
  }
  for (const [name, entry] of entries) {
    if (folders.has(name) || managed.has(name)) continue;
    skills.push({ name, tool: 'skills', folders: [], ...fromSkillsLock(entry), localChanges: 'unknown' });
  }
  skills.sort((a, b) => compareStrings(a.name, b.name));

  const groups = new Map<string, { repository: string; ref: string; skills: string[] }>();
  for (const skill of skills) {
    if (skill.problem !== null || skill.repository === null || skill.ref === null || skill.path === null) continue;
    const key = `${skill.repository.toLowerCase()} ${skill.ref}`;
    const group = groups.get(key) ?? { repository: skill.repository, ref: skill.ref, skills: [] };
    group.skills.push(skill.path);
    groups.set(key, group);
  }
  const plans = [...groups.values()].map((group) => ({ ...group, command: `dbg-skills plan ${group.repository} --ref ${group.ref} --skill ${group.skills.join(',')}` }));
  const perRepository = plans.map((plan) => plan.repository.toLowerCase());
  if (new Set(perRepository).size < perRepository.length) notes.push('Some skills come from different versions of one repository. dbg-skills keeps one commit for each repository, so choose one ref for all of them.');
  if (skills.some((skill) => skill.ref !== null && !skill.exact)) notes.push('A branch or tag may have moved since the skill was installed. The plan shows which commit it uses now.');
  if (skills.some((skill) => skill.localChanges === 'yes')) notes.push('Some skills have local changes. Save them first, because a plan installs the upstream files.');
  return { schemaVersion: IMPORT_SCHEMA_VERSION, skills, plans, notes };
}

type Origin = Pick<FoundSkill, 'repository' | 'ref' | 'exact' | 'path' | 'problem'>;
const nothing = { repository: null, ref: null, exact: false, path: null, localChanges: 'unknown' } as const;
const unusable = (problem: string): Origin => ({ repository: null, ref: null, exact: false, path: null, problem });

/** Keeps only values that are safe in a shell command and that a plan would accept. */
function origin(repository: string, ref: string | null, path: string): Origin {
  let name: string;
  try {
    const repo = parseRepository(repository);
    name = `${repo.owner}/${repo.name}`;
    if (ref !== null) validateRef(ref);
  } catch {
    return unusable('Its recorded source is not a valid GitHub repository and ref.');
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(name) || (ref !== null && !/^\w[\w./+@-]*$/.test(ref))) return unusable('Its recorded source has unusual characters.');
  if (!/^[\w.][\w.-]*(\/[\w.][\w.-]*)*$/.test(path) || path.split('/').includes('..')) return unusable('Its recorded folder in the repository is missing, unusual or the top level.');
  if (ref === null) return { repository: name, ref, exact: false, path, problem: 'No branch, tag or commit was recorded. Choose one.' };
  return { repository: name, ref, exact: /^[0-9a-f]{40}$/.test(ref), path, problem: null };
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);

// ---------------------------------------------------------------------------
// npm `skills`

type LockEntry = Record<string, unknown>;

async function readSkillsLock(root: string): Promise<{ version: unknown; entries: Map<string, LockEntry> }> {
  const content = await readProjectFile(root, LOCK_FILE);
  if (content === null) return { version: null, entries: new Map() };
  const value = parseJson(content, LOCK_FILE) as { version?: unknown; skills?: unknown } | null;
  const skills = typeof value?.skills === 'object' && value.skills !== null ? value.skills : {};
  return { version: value?.version, entries: new Map(Object.entries(skills).filter((item): item is [string, LockEntry] => typeof item[1] === 'object' && item[1] !== null)) };
}

function fromSkillsLock(entry: LockEntry): Origin {
  if (entry.sourceType !== 'github') return unusable('It does not come from a GitHub repository.');
  const file = text(entry.skillPath) ?? '';
  return origin(text(entry.source) ?? '', text(entry.commit) ?? text(entry.ref), file.replace(/\/?SKILL\.md$/i, ''));
}

async function localChanges(dirs: string[], entry: LockEntry, version: unknown): Promise<FoundSkill['localChanges']> {
  // Version 1 hashed file names in the order of the machine's language, so it can't be repeated reliably.
  const recorded = text(entry.computedHash);
  if (version !== 2 || recorded === null || entry.computedHashScope !== undefined) return 'unknown';
  const hashes = await Promise.all([...new Set(dirs)].map(skillsHash));
  if (hashes.includes(null)) return 'unknown';
  return hashes.every((hash) => hash === recorded) ? 'no' : 'yes';
}

/** The folder hash in version 2 of skills-lock.json. Null when the folder has links or is too large. */
export async function skillsHash(dir: string): Promise<string | null> {
  const files: Array<{ path: Buffer; content: Buffer }> = [];
  let bytes = 0;
  const walk = async (folder: string, prefix: string): Promise<boolean> => {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (item.name === 'metadata.json' || (item.isDirectory() && ['.git', '__pycache__', '__pypackages__'].includes(item.name))) continue;
      const path = join(folder, item.name);
      if (item.isDirectory()) {
        if (!(await walk(path, `${prefix}${item.name}/`))) return false;
        continue;
      }
      if (!item.isFile()) return false;
      bytes += (await lstat(path)).size;
      if (files.length >= MAX_FILES || bytes > MAX_BYTES) return false;
      let content = await readFile(path);
      if (!content.includes(0)) content = Buffer.from(content.toString('latin1').replaceAll('\r\n', '\n'), 'latin1');
      files.push({ path: Buffer.from(`${prefix}${item.name}`), content });
    }
    return true;
  };
  if (!(await walk(dir, ''))) return null;
  const hash = createHash('sha256');
  for (const file of files.sort((a, b) => Buffer.compare(a.path, b.path))) hash.update(file.path).update(`\0${file.content.length}\0`).update(file.content);
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------
// GitHub CLI

function fromGitHubCli(metadata: Map<string, string>): Origin {
  const url = metadata.get('github-repo');
  if (url === undefined) return unusable('It was installed from a local folder.');
  const repository = /^https:\/\/github\.com\/([^/]+\/[^/]+?)(\.git)?$/i.exec(url)?.[1];
  if (repository === undefined) return unusable('It does not come from a GitHub.com repository.');
  return origin(repository, metadata.get('github-ref') || null, metadata.get('github-path') ?? '');
}

/** The text values of the frontmatter's `metadata` map, in the block style that the GitHub CLI writes. */
export function frontmatterMetadata(content: string): Map<string, string> {
  const values = new Map<string, string>();
  const lines = splitLines(content);
  const end = lines.indexOf('---', 1);
  if (lines[0] !== '---' || end === -1) return values;
  const start = lines.findIndex((line, index) => index < end && /^metadata:\s*$/.test(line));
  if (start === -1) return values;
  for (const line of lines.slice(start + 1, end)) {
    if (!/^\s/.test(line)) break;
    const match = /^\s+([\w-]+):\s+(\S.*?)\s*$/.exec(line);
    if (match) values.set(match[1], match[2].replace(/^(["'])(.*)\1$/, '$2'));
  }
  return values;
}

// ---------------------------------------------------------------------------
// Disk

async function listFolder(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort(compareStrings);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(errno(error) ?? '')) return [];
    throw error;
  }
}

/** Where a folder really is, or null when it is broken or outside the project. `skills` links host folders to one copy. */
async function insideProject(root: string, path: string): Promise<string | null> {
  const real = await realpath(path).catch(() => null);
  if (real === null) return null;
  const away = relative(root, real);
  return away === '..' || away.startsWith(`..${sep}`) || away === '' || join(root, away) !== real ? null : real;
}

async function isFile(path: string): Promise<boolean> {
  return lstat(path).then((stat) => stat.isFile(), () => false);
}
