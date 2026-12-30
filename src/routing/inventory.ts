// What a project is made of, read from its manifests and folder names. It reads
// no source code, starts no program and sends nothing anywhere.

import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { compareStrings } from '../scanner/hash.ts';

export interface ProjectPackage {
  /** Folder relative to the project root, or `.` for the root. */
  path: string;
  manifests: string[];
  technologies: string[];
}

export interface Inventory {
  packages: ProjectPackage[];
  /** False when a limit was reached or something could not be read. */
  complete: boolean;
}

const MAX_DEPTH = 8;
const MAX_FOLDERS = 5_000;
const MAX_MANIFEST = 1024 * 1024;
const SKIP = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', 'target', 'coverage', 'venv', '__pycache__', 'bower_components']);

/** Words that name a technology, and the dependency names that show its use. */
export const TECHNOLOGIES: Record<string, { words: string[]; dependencies?: string[] }> = {
  angular: { words: ['angular'], dependencies: ['@angular/core'] },
  django: { words: ['django'], dependencies: ['django'] },
  docker: { words: ['docker', 'dockerfile'] },
  dotnet: { words: ['dotnet', 'csharp'] },
  express: { words: ['expressjs'], dependencies: ['express'] },
  fastapi: { words: ['fastapi'], dependencies: ['fastapi'] },
  flask: { words: ['flask'], dependencies: ['flask'] },
  flutter: { words: ['flutter', 'dart'] },
  go: { words: ['golang'] },
  java: { words: ['java', 'kotlin', 'gradle', 'maven'] },
  javascript: { words: ['javascript', 'nodejs', 'npm'] },
  laravel: { words: ['laravel'], dependencies: ['laravel/framework'] },
  nextjs: { words: ['nextjs'], dependencies: ['next'] },
  php: { words: ['php'] },
  playwright: { words: ['playwright'], dependencies: ['playwright', '@playwright/test'] },
  python: { words: ['python', 'pytest'] },
  rails: { words: ['rails'], dependencies: ['rails'] },
  react: { words: ['react'], dependencies: ['react'] },
  ruby: { words: ['ruby'] },
  rust: { words: ['rust', 'cargo'] },
  svelte: { words: ['svelte', 'sveltekit'], dependencies: ['svelte'] },
  swift: { words: ['swift', 'swiftui'] },
  tailwind: { words: ['tailwind', 'tailwindcss'], dependencies: ['tailwindcss'] },
  terraform: { words: ['terraform'] },
  typescript: { words: ['typescript'], dependencies: ['typescript'] },
  vue: { words: ['vue', 'vuejs', 'nuxt'], dependencies: ['vue', 'nuxt'] },
};

const MANIFESTS: Array<{ name: RegExp; technology: string; read?: 'json' | 'names' }> = [
  { name: /^package\.json$/, technology: 'javascript', read: 'json' },
  { name: /^tsconfig\.json$/, technology: 'typescript' },
  { name: /^(pyproject\.toml|requirements\.txt|Pipfile)$/, technology: 'python', read: 'names' },
  { name: /^setup\.(py|cfg)$/, technology: 'python' },
  { name: /^Cargo\.toml$/, technology: 'rust' },
  { name: /^go\.mod$/, technology: 'go' },
  { name: /^Gemfile$/, technology: 'ruby', read: 'names' },
  { name: /^composer\.json$/, technology: 'php', read: 'json' },
  { name: /^(pom\.xml|build\.gradle(\.kts)?)$/, technology: 'java' },
  { name: /^[^/]+\.(csproj|fsproj|sln)$/, technology: 'dotnet' },
  { name: /^pubspec\.yaml$/, technology: 'flutter' },
  { name: /^Package\.swift$/, technology: 'swift' },
  { name: /^(Dockerfile|(docker-)?compose\.ya?ml)$/, technology: 'docker' },
  { name: /^[^/]+\.tf$/, technology: 'terraform' },
];

/** The technologies that a text names as whole words. */
export function technologiesIn(text: string): string[] {
  const words = new Set(text.toLowerCase().replace(/\b(next|vue|node|express)\.js\b/g, '$1js').split(/[^a-z0-9]+/));
  return Object.keys(TECHNOLOGIES).filter((id) => TECHNOLOGIES[id].words.some((word) => words.has(word)));
}

/** Looks through `start`, a folder of the project, or the whole project. */
export async function takeInventory(root: string, start = ''): Promise<Inventory> {
  const packages: ProjectPackage[] = [];
  let complete = true;
  let folders = 0;

  const visit = async (path: string, depth: number, inherited: IgnoreRule[]): Promise<void> => {
    folders += 1;
    if (folders > MAX_FOLDERS) {
      complete = false;
      return;
    }
    const entries = await readdir(join(root, path), { withFileTypes: true }).catch(() => null);
    if (!entries) {
      complete = false;
      return;
    }
    let rules = inherited;
    if (entries.some((entry) => entry.name === '.gitignore' && entry.isFile())) {
      const text = await readSmall(join(root, path, '.gitignore'));
      if (text === null) complete = false;
      else rules = [...rules, ...parseIgnore(text, path)];
    }
    const found = new Set<string>();
    const manifests: string[] = [];
    const inside = (name: string) => (path === '' ? name : `${path}/${name}`);
    for (const entry of entries.sort((a, b) => compareStrings(a.name, b.name))) {
      const kind = entry.isFile() && MANIFESTS.find((item) => item.name.test(entry.name));
      if (!kind || isIgnored(inside(entry.name), false, rules)) continue;
      manifests.push(entry.name);
      found.add(kind.technology);
      if (!kind.read) continue;
      const text = await readSmall(join(root, path, entry.name));
      const names = text === null ? null : dependencyNames(text, kind.read);
      if (names === null) complete = false;
      else for (const [id, { dependencies }] of Object.entries(TECHNOLOGIES)) if (dependencies?.some((name) => names.has(name))) found.add(id);
    }
    if (manifests.length > 0) packages.push({ path: path || '.', manifests, technologies: [...found].sort(compareStrings) });
    for (const entry of entries) {
      // Links are not followed: isDirectory() is false for them.
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP.has(entry.name) || isIgnored(inside(entry.name), true, rules)) continue;
      if (depth === MAX_DEPTH) complete = false;
      else await visit(inside(entry.name), depth + 1, rules);
    }
  };
  await visit(start, 0, []);
  return { packages: packages.sort((a, b) => compareStrings(a.path, b.path)), complete };
}

async function readSmall(path: string): Promise<string | null> {
  try {
    const info = await lstat(path);
    return info.isFile() && info.size <= MAX_MANIFEST ? await readFile(path, 'utf8') : null;
  } catch {
    return null;
  }
}

function dependencyNames(text: string, format: 'json' | 'names'): Set<string> | null {
  // Good enough for a hint: every word that could be a package name.
  if (format === 'names') return new Set(text.toLowerCase().split(/[^a-z0-9_-]+/));
  try {
    const value = JSON.parse(text) as Record<string, unknown> | null;
    const groups = ['dependencies', 'devDependencies', 'peerDependencies', 'require', 'require-dev'].map((key) => value?.[key]);
    return new Set(groups.flatMap((group) => (group && typeof group === 'object' ? Object.keys(group) : [])));
  } catch {
    return null;
  }
}

// ---- .gitignore ---------------------------------------------------------------

interface IgnoreRule {
  /** Folder of the .gitignore that holds the rule. */
  base: string;
  segments: string[];
  /** Without a slash inside, a rule matches a name at any depth. */
  anchored: boolean;
  foldersOnly: boolean;
  negated: boolean;
}

export function parseIgnore(text: string, base: string): IgnoreRule[] {
  return text.split(/\r?\n/).flatMap((line) => {
    let pattern = line.trim();
    if (pattern === '' || pattern.startsWith('#')) return [];
    const negated = pattern.startsWith('!');
    if (negated) pattern = pattern.slice(1);
    const foldersOnly = pattern.endsWith('/');
    const segments = pattern.split('/').filter((part) => part !== '');
    return segments.length === 0 ? [] : [{ base, segments, anchored: pattern.replace(/\/$/, '').includes('/'), foldersOnly, negated }];
  });
}

/** The last rule that matches decides, as in Git. Parent folders are never entered when ignored. */
export function isIgnored(path: string, folder: boolean, rules: readonly IgnoreRule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.foldersOnly && !folder) continue;
    const parts = (rule.base === '' ? path : path.slice(rule.base.length + 1)).split('/');
    if (rule.anchored ? matchPath(rule.segments, parts) : matchName(rule.segments[0], parts[parts.length - 1])) ignored = !rule.negated;
  }
  return ignored;
}

function matchPath(pattern: string[], parts: string[]): boolean {
  // reach[i] says whether the first i parts are covered by the pattern so far.
  let reach = Array.from({ length: parts.length + 1 }, (_, index) => index === 0);
  for (const segment of pattern) {
    const next = Array<boolean>(parts.length + 1).fill(false);
    for (let i = 0; i <= parts.length; i += 1) {
      if (segment === '**') next[i] = reach[i] || (i > 0 && next[i - 1]);
      else if (i > 0) next[i] = reach[i - 1] && matchName(segment, parts[i - 1]);
    }
    reach = next;
  }
  return reach[parts.length];
}

/** `*` and `?` only. It goes back to the last star, so its time is bounded. */
function matchName(pattern: string, name: string): boolean {
  let p = 0;
  let n = 0;
  let star = -1;
  let mark = 0;
  while (n < name.length) {
    if (pattern[p] === '*') {
      star = p;
      mark = n;
      p += 1;
    } else if (p < pattern.length && (pattern[p] === '?' || pattern[p] === name[n])) {
      p += 1;
      n += 1;
    } else if (star !== -1) {
      p = star + 1;
      mark += 1;
      n = mark;
    } else {
      return false;
    }
  }
  while (pattern[p] === '*') p += 1;
  return p === pattern.length;
}
