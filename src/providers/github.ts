// GitHub provider. Uses the REST API for repository metadata, ref resolution
// and the tree, and fetches blob bytes by commit SHA. The scanner verifies
// every blob against its tree id, so bytes are bound to the exact commit.

import { ScanError } from '../scanner/errors.ts';
import type { CommitComparison, RepoCoordinates, RepositoryInfo, ResolvedRef, SourceProvider, TreeEntry, TreeListing } from '../scanner/types.ts';

type FetchLike = (input: string, init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: 'manual' }) => Promise<Response>;

export interface GitHubProviderOptions {
  token?: string;
  fetch?: FetchLike;
  apiBase?: string;
  rawBase?: string;
  timeoutMs?: number;
  maxJsonBytes?: number;
}

const MAX_REDIRECTS = 3;
const MAX_WAIT = 24 * 3_600_000;
const SHA = /^[0-9a-f]{40}$/;

export class GitHubProvider implements SourceProvider {
  readonly name = 'github';
  private readonly token: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly apiBase: string;
  private readonly rawBase: string;
  private readonly timeoutMs: number;
  private readonly maxJsonBytes: number;
  /** API requests made so far. File downloads come from another host with its own limits. */
  requests = 0;

  constructor(options: GitHubProviderOptions = {}) {
    this.token = options.token;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.apiBase = options.apiBase ?? 'https://api.github.com';
    this.rawBase = options.rawBase ?? 'https://raw.githubusercontent.com';
    this.timeoutMs = options.timeoutMs ?? 20_000;
    this.maxJsonBytes = options.maxJsonBytes ?? 32 * 1024 * 1024;
  }

  async getRepository(repo: RepoCoordinates): Promise<RepositoryInfo> {
    return (await this.describeRepository(repo)).info;
  }

  /** One answer with the identity of a repository and what a catalog shows about it. */
  async describeRepository(repo: RepoCoordinates): Promise<{ info: RepositoryInfo; stars: number | null; archived: boolean }> {
    const data = await this.api(`/repos/${seg(repo.owner)}/${seg(repo.name)}`, 'repository');
    return {
      info: {
        id: num(data.id),
        fullName: str(data.full_name),
        defaultBranch: str(data.default_branch),
        private: data.private === true || data.visibility === 'private' || data.visibility === 'internal',
        htmlUrl: `https://github.com/${str(data.full_name)}`,
      },
      stars: typeof data.stargazers_count === 'number' ? data.stargazers_count : null,
      archived: data.archived === true,
    };
  }

  async resolveRef(repo: RepoCoordinates, ref: string): Promise<ResolvedRef> {
    const base = `/repos/${seg(repo.owner)}/${seg(repo.name)}`;
    let kind: ResolvedRef['kind'];
    let qualifiedRef: string | null;
    let objectSha: string;
    let objectType: string;
    if (SHA.test(ref)) {
      kind = 'commit';
      qualifiedRef = null;
      objectSha = ref;
      objectType = 'commit';
    } else {
      const candidates = ref.startsWith('refs/heads/') || ref.startsWith('refs/tags/')
        ? [ref]
        : [`refs/heads/${ref}`, `refs/tags/${ref}`];
      const found: Array<{ ref: string; sha: string; type: string }> = [];
      for (const candidate of candidates) {
        const data = await this.apiOrNull(`${base}/git/ref/${candidate.slice('refs/'.length).split('/').map(seg).join('/')}`, 'ref');
        if (data === null) continue;
        const object = data.object as Record<string, unknown> | undefined;
        if (str(data.ref) !== candidate || !object) continue; // the endpoint can answer with a prefix match
        found.push({ ref: candidate, sha: str(object.sha), type: str(object.type) });
      }
      if (found.length === 0) throw new ScanError('not-found', `Ref ${ref} was not found. Use a branch, tag or full commit SHA.`);
      if (found.length > 1) throw new ScanError('ambiguous-ref', `Ref ${ref} names both a branch and a tag. Use refs/heads/${ref} or refs/tags/${ref}.`);
      qualifiedRef = found[0].ref;
      kind = qualifiedRef.startsWith('refs/tags/') ? 'tag' : 'branch';
      objectSha = found[0].sha;
      objectType = found[0].type;
    }
    for (let depth = 0; objectType === 'tag'; depth += 1) {
      if (depth > 4) throw new ScanError('provider-error', 'Annotated tag chain is too deep.');
      const tag = await this.api(`${base}/git/tags/${objectSha}`, 'tag');
      const object = tag.object as Record<string, unknown>;
      objectSha = str(object.sha);
      objectType = str(object.type);
    }
    if (objectType !== 'commit') throw new ScanError('invalid-input', `Ref ${ref} does not point to a commit.`);
    const commit = await this.api(`${base}/git/commits/${objectSha}`, 'commit');
    const tree = commit.tree as Record<string, unknown>;
    const committer = commit.committer as Record<string, unknown> | undefined;
    const commitSha = str(commit.sha);
    if (!SHA.test(commitSha)) throw new ScanError('provider-error', 'Provider returned an invalid commit id.');
    return {
      requestedRef: ref,
      kind,
      qualifiedRef,
      commitSha,
      treeSha: str(tree.sha),
      committedAt: typeof committer?.date === 'string' ? committer.date : null,
    };
  }

  async getTree(repo: RepoCoordinates, resolved: ResolvedRef): Promise<TreeListing> {
    const data = await this.api(
      `/repos/${seg(repo.owner)}/${seg(repo.name)}/git/trees/${resolved.treeSha}?recursive=1`,
      'tree',
    );
    const entries: TreeEntry[] = [];
    for (const item of Array.isArray(data.tree) ? data.tree : []) {
      const entry = item as Record<string, unknown>;
      const type = entry.type === 'tree' || entry.type === 'commit' ? entry.type : 'blob';
      entries.push({
        path: str(entry.path),
        mode: str(entry.mode),
        type,
        sha: str(entry.sha),
        size: typeof entry.size === 'number' ? entry.size : null,
      });
    }
    return { treeSha: str(data.sha), entries, truncated: data.truncated === true };
  }

  async readBlob(repo: RepoCoordinates, commitSha: string, entry: TreeEntry, maxBytes: number): Promise<Uint8Array> {
    if (!SHA.test(commitSha)) throw new ScanError('invalid-input', 'Blob reads require a full commit SHA.');
    const url = `${this.rawBase}/${seg(repo.owner)}/${seg(repo.name)}/${commitSha}/${entry.path.split('/').map(seg).join('/')}`;
    const response = await this.request(url, {}, `file ${entry.path}`);
    return readLimited(response, maxBytes + 1, `file ${entry.path}`);
  }

  /**
   * Ancestry evidence from the compare API: 'ahead' means head descends from
   * base. The registry uses this, never commit timestamps, to order commits.
   */
  async compareCommits(repo: RepoCoordinates, base: string, head: string): Promise<CommitComparison> {
    if (!SHA.test(base) || !SHA.test(head)) throw new ScanError('invalid-input', 'Comparisons require full commit SHAs.');
    const data = await this.api(`/repos/${seg(repo.owner)}/${seg(repo.name)}/compare/${base}...${head}?per_page=1`, 'comparison');
    const status = str(data.status);
    if (status !== 'ahead' && status !== 'behind' && status !== 'identical' && status !== 'diverged') {
      throw new ScanError('provider-error', 'GitHub returned an unexpected comparison status.');
    }
    return { base, head, status, aheadBy: num(data.ahead_by), behindBy: num(data.behind_by) };
  }

  /**
   * Asks where a tracked ref points. For a branch it sends the ETag of the last
   * answer. With a token, an unchanged answer does not count against GitHub's
   * rate limit. For releases it always looks up the tag as well, because a tag
   * can move while the release stays the same.
   */
  async poll(repo: RepoCoordinates, track: string, etag: string | null): Promise<{ changed: false } | { changed: true; etag: string | null; ref: string; sha: string }> {
    const base = `/repos/${seg(repo.owner)}/${seg(repo.name)}`;
    const branch = track.startsWith('branch:') ? track.slice('branch:'.length) : null;
    const path = branch === null ? `${base}/releases/latest` : `${base}/git/ref/heads/${branch.split('/').map(seg).join('/')}`;
    const what = branch === null ? 'latest release' : 'branch';
    const response = await this.request(`${this.apiBase}${path}`, { ...this.apiHeaders(), ...(etag && branch !== null ? { 'if-none-match': etag } : {}) }, what);
    if (response.status === 304) return { changed: false };
    const data = parseObject(await readLimited(response, this.maxJsonBytes, what), what);
    if (branch === null) {
      const ref = `refs/tags/${str(data.tag_name)}`;
      const found = await this.api(`${base}/git/ref/${ref.slice('refs/'.length).split('/').map(seg).join('/')}`, 'tag');
      if (str(found.ref) !== ref) throw new ScanError('not-found', 'The latest release names a tag that does not exist.');
      return { changed: true, etag: null, ref, sha: str((found.object as Record<string, unknown> | undefined)?.sha) };
    }
    if (str(data.ref) !== `refs/heads/${branch}`) throw new ScanError('not-found', `Branch ${branch} was not found.`);
    return { changed: true, etag: response.headers.get('etag'), ref: str(data.ref), sha: str((data.object as Record<string, unknown> | undefined)?.sha) };
  }

  private async apiOrNull(path: string, what: string): Promise<Record<string, unknown> | null> {
    try {
      return await this.api(path, what);
    } catch (error) {
      if (error instanceof ScanError && error.code === 'not-found') return null;
      throw error;
    }
  }

  private async api(path: string, what: string): Promise<Record<string, unknown>> {
    const response = await this.request(`${this.apiBase}${path}`, this.apiHeaders(), what);
    return parseObject(await readLimited(response, this.maxJsonBytes, what), what);
  }

  private apiHeaders(): Record<string, string> {
    return {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
    };
  }

  private async request(url: string, headers: Record<string, string>, what: string): Promise<Response> {
    let response: Response;
    try {
      const signal = AbortSignal.timeout(this.timeoutMs);
      let target = url;
      for (let hops = 0; ; hops += 1) {
        if (target.startsWith(`${this.apiBase}/`)) this.requests += 1;
        response = await this.fetchImpl(target, { headers: { 'user-agent': 'dbg-skills-scanner', ...headers }, signal, redirect: 'manual' });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        await response.body?.cancel().catch(() => undefined);
        // GitHub redirects a renamed repository within its API. Nothing else is followed.
        const next = URL.parse(response.headers.get('location') ?? '', target);
        if (hops === MAX_REDIRECTS || next?.origin !== new URL(url).origin) {
          throw new ScanError('provider-error', `GitHub redirected the ${what} request to a place that is not followed.`);
        }
        target = next.href;
      }
    } catch (error) {
      if (error instanceof ScanError) throw error;
      const name = error instanceof Error ? error.name : 'Error';
      throw new ScanError('network', `Could not reach GitHub for the ${what} (${name}).`);
    }
    if (response.ok || (response.status === 304 && 'if-none-match' in headers)) return response;
    await response.body?.cancel().catch(() => undefined);
    const remaining = response.headers.get('x-ratelimit-remaining');
    if (response.status === 404) throw new ScanError('not-found', `GitHub has no ${what} at that location, or it is private.`);
    const wait = Number(response.headers.get('retry-after'));
    if (response.status === 429 || (response.status === 403 && (remaining === '0' || wait > 0))) {
      const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000;
      // A bad value must not stop work for years or crash the date below.
      const until = wait > 0 ? Date.now() + wait * 1000 : remaining === '0' && reset > 0 ? reset : null;
      const retryAt = until !== null && until <= Date.now() + MAX_WAIT ? until : null;
      throw new ScanError('rate-limited', `GitHub rate limit reached${retryAt ? ` until ${new Date(retryAt).toISOString()}` : ''}. Set GITHUB_TOKEN to raise it.`, retryAt);
    }
    if (response.status === 401 || response.status === 403) {
      throw new ScanError('unauthorized', `GitHub refused the ${what} request (HTTP ${response.status}).`);
    }
    throw new ScanError('provider-error', `GitHub returned HTTP ${response.status} for the ${what}.`);
  }
}

function parseObject(bytes: Uint8Array, what: string): Record<string, unknown> {
  try {
    const data = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof data !== 'object' || data === null) throw new Error('not an object');
    return data as Record<string, unknown>;
  } catch {
    throw new ScanError('provider-error', `GitHub returned an unreadable ${what} response.`);
  }
}

async function readLimited(response: Response, limit: number, what: string): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel().catch(() => undefined);
    throw new ScanError('too-large', `The ${what} is larger than the read limit.`);
  }
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw new ScanError('too-large', `The ${what} is larger than the read limit.`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function seg(value: string): string {
  return encodeURIComponent(value);
}

function str(value: unknown): string {
  if (typeof value !== 'string') throw new ScanError('provider-error', 'GitHub returned an unexpected response shape.');
  return value;
}

function num(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new ScanError('provider-error', 'GitHub returned an unexpected repository id.');
  return value;
}
