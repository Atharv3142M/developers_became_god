// In-memory provider for offline tests. It models refs, commits and trees with
// real Git blob ids so the scanner's integrity checks run unchanged.

import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings, gitBlobSha } from '../scanner/hash.ts';
import type {
  CommitComparison,
  RefKind,
  RepoCoordinates,
  RepositoryInfo,
  ResolvedRef,
  SourceProvider,
  TreeEntry,
  TreeListing,
} from '../scanner/types.ts';

export type FixtureFiles = Map<string, Uint8Array>;

export interface FixtureCommitInput {
  files: FixtureFiles;
  committedAt: string;
  /** Mark the tree response as truncated, as GitHub does for large trees. */
  truncated?: boolean;
  /** Raw entries added as-is, such as symlinks or hostile paths. */
  extraEntries?: TreeEntry[];
  /** File modes by path, e.g. 100755 for executables. */
  modes?: Record<string, string>;
  /** Parent commit ids, for ancestry checks. */
  parents?: string[];
}

interface StoredCommit {
  sha: string;
  treeSha: string;
  committedAt: string;
  entries: TreeEntry[];
  files: FixtureFiles;
  truncated: boolean;
  parents: string[];
}

export class FixtureProvider implements SourceProvider {
  readonly name: string;
  readonly reads: string[] = [];
  /** Bytes served instead of the stored ones, to simulate a tampered response. */
  readonly tamper = new Map<string, Uint8Array>();
  private readonly repo: RepositoryInfo;
  private readonly commits = new Map<string, StoredCommit>();
  private readonly refs = new Map<string, { sha: string; kind: RefKind }>();

  constructor(repo: Partial<RepositoryInfo> & { fullName: string }, name = 'github') {
    this.name = name;
    this.repo = {
      id: repo.id ?? 1,
      fullName: repo.fullName,
      defaultBranch: repo.defaultBranch ?? 'main',
      private: repo.private ?? false,
      htmlUrl: repo.htmlUrl ?? `https://github.com/${repo.fullName}`,
    };
  }

  addCommit(input: FixtureCommitInput): string {
    const entries: TreeEntry[] = [];
    const dirs = new Set<string>();
    for (const [path, bytes] of input.files) {
      entries.push({ path, mode: input.modes?.[path] ?? '100644', type: 'blob', sha: gitBlobSha(bytes), size: bytes.byteLength });
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
    }
    for (const dir of dirs) entries.push({ path: dir, mode: '040000', type: 'tree', sha: sha1(`tree:${dir}`), size: null });
    entries.push(...(input.extraEntries ?? []));
    entries.sort((a, b) => compareStrings(a.path, b.path));
    const treeSha = sha1(entries.map((entry) => `${entry.mode} ${entry.sha} ${entry.path}`).join('\n'));
    const parents = input.parents ?? [];
    const sha = sha1(`commit ${treeSha} ${input.committedAt}${parents.length > 0 ? ` ${parents.join(',')}` : ''}`);
    this.commits.set(sha, { sha, treeSha, committedAt: input.committedAt, entries, files: input.files, truncated: input.truncated ?? false, parents });
    return sha;
  }

  setBranch(name: string, sha: string): void {
    this.refs.set(`refs/heads/${name}`, { sha, kind: 'branch' });
  }

  setTag(name: string, sha: string): void {
    this.refs.set(`refs/tags/${name}`, { sha, kind: 'tag' });
  }

  /** Same contract as GitHubProvider.compareCommits, computed from recorded parents. */
  async compareCommits(_repo: RepoCoordinates, base: string, head: string): Promise<CommitComparison> {
    if (!this.commits.has(base) || !this.commits.has(head)) throw new ScanError('not-found', 'GitHub has no comparison at that location, or it is private.');
    if (base === head) return { base, head, status: 'identical', aheadBy: 0, behindBy: 0 };
    const headAncestors = this.ancestors(head);
    const baseAncestors = this.ancestors(base);
    const aheadBy = [...headAncestors].filter((sha) => !baseAncestors.has(sha)).length;
    const behindBy = [...baseAncestors].filter((sha) => !headAncestors.has(sha)).length;
    const status = behindBy === 0 ? 'ahead' : aheadBy === 0 ? 'behind' : 'diverged';
    return { base, head, status, aheadBy, behindBy };
  }

  private ancestors(sha: string): Set<string> {
    const seen = new Set<string>();
    const stack = [sha];
    while (stack.length > 0) {
      const next = stack.pop() as string;
      if (seen.has(next)) continue;
      seen.add(next);
      stack.push(...(this.commits.get(next)?.parents ?? []));
    }
    return seen;
  }

  async getRepository(repo: RepoCoordinates): Promise<RepositoryInfo> {
    if (`${repo.owner}/${repo.name}`.toLowerCase() !== this.repo.fullName.toLowerCase()) {
      throw new ScanError('not-found', 'GitHub has no repository at that location, or it is private.');
    }
    return { ...this.repo };
  }

  async resolveRef(_repo: RepoCoordinates, ref: string): Promise<ResolvedRef> {
    let sha: string;
    let kind: RefKind;
    let qualifiedRef: string | null = null;
    if (/^[0-9a-f]{40}$/.test(ref)) {
      sha = ref;
      kind = 'commit';
    } else {
      const names = ref.startsWith('refs/') ? [ref] : [`refs/heads/${ref}`, `refs/tags/${ref}`];
      const found = names.filter((name) => this.refs.has(name));
      if (found.length === 0) throw new ScanError('not-found', `Ref ${ref} was not found. Use a branch, tag or full commit SHA.`);
      if (found.length > 1) throw new ScanError('ambiguous-ref', `Ref ${ref} names both a branch and a tag.`);
      qualifiedRef = found[0];
      const target = this.refs.get(qualifiedRef) as { sha: string; kind: RefKind };
      sha = target.sha;
      kind = target.kind;
    }
    const commit = this.commits.get(sha);
    if (!commit) throw new ScanError('not-found', 'GitHub has no commit at that location, or it is private.');
    return { requestedRef: ref, kind, qualifiedRef, commitSha: sha, treeSha: commit.treeSha, committedAt: commit.committedAt };
  }

  async getTree(_repo: RepoCoordinates, resolved: ResolvedRef): Promise<TreeListing> {
    const commit = this.commits.get(resolved.commitSha) as StoredCommit;
    const entries = commit.truncated ? commit.entries.slice(0, Math.ceil(commit.entries.length / 2)) : commit.entries;
    return { treeSha: commit.treeSha, entries: entries.map((entry) => ({ ...entry })), truncated: commit.truncated };
  }

  async readBlob(_repo: RepoCoordinates, commitSha: string, entry: TreeEntry): Promise<Uint8Array> {
    const commit = this.commits.get(commitSha);
    const bytes = this.tamper.get(entry.path) ?? commit?.files.get(entry.path);
    if (!bytes) throw new ScanError('not-found', `GitHub has no file ${entry.path} at that location.`);
    this.reads.push(entry.path);
    return bytes;
  }
}

function sha1(value: string): string {
  return createHash('sha1').update(value).digest('hex');
}

/** Loads a directory into a path → bytes map with forward-slash paths. */
export async function loadFixtureDirectory(root: string): Promise<FixtureFiles> {
  const files: FixtureFiles = new Map();
  const walk = async (dir: string, prefix: string) => {
    const items = await readdir(dir, { withFileTypes: true });
    for (const item of items.sort((a, b) => compareStrings(a.name, b.name))) {
      const path = prefix === '' ? item.name : `${prefix}/${item.name}`;
      if (item.isDirectory()) await walk(join(dir, item.name), path);
      else if (item.isFile()) files.set(path, new Uint8Array(await readFile(join(dir, item.name))));
    }
  };
  await walk(root, '');
  return files;
}

export function textBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
