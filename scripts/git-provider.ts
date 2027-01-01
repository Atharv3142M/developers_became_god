// Reads public GitHub repositories with git instead of the API. One commit is
// fetched into a bare folder. Nothing is checked out, so no hook, filter,
// submodule or LFS download can run. git checks each object it receives against
// its id, and the scanner checks each file again.
//
// It lives in scripts/ because src/ must never start another program (test/scanner.test.ts).
//
// git does not know GitHub's numeric repository id, the default branch or what
// is a release. The caller gives the first two and pins each ref to a commit.

import { execFile, spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ScanError } from '../src/scanner/errors.ts';
import { validateRef } from '../src/scanner/input.ts';
import type {
  CommitComparison,
  RepoCoordinates,
  RepositoryInfo,
  ResolvedRef,
  SourceProvider,
  TreeEntry,
  TreeListing,
} from '../src/scanner/types.ts';

export interface GitRepository {
  info: RepositoryInfo;
  /** Full ref name, such as `refs/heads/main`, to the commit that is read for it. */
  refs: Record<string, string>;
}

export interface GitProviderOptions {
  /** Folder for the bare repositories. It can be deleted at any time. */
  dir: string;
  repositories: GitRepository[];
  /** Where to fetch from. Only tests change this. */
  remote?: (repo: RepoCoordinates) => string;
  timeoutMs?: number;
}

const SHA = /^[0-9a-f]{40}$/;
/** The literal name works on every system. git refuses Node's name for it on Windows. */
const NOTHING = '/dev/null';
const MAX_TREE_BYTES = 64 * 1024 * 1024;

/** Variables that let git reach the network through a proxy. Nothing else of the environment is passed on. */
const KEPT =
  /^(path|pathext|systemroot|temp|tmp|tmpdir|https_proxy|http_proxy|no_proxy|all_proxy|ssl_cert_file|ssl_cert_dir|git_ssl_cainfo|curl_ca_bundle)$/i;

const SETTINGS = [
  `core.hooksPath=${NOTHING}`,
  'core.fsmonitor=false',
  'credential.helper=',
  'protocol.allow=never',
  'http.followRedirects=false',
  'fetch.recurseSubmodules=false',
  'gc.auto=0',
  'maintenance.auto=false',
];

function environment(): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => KEPT.test(key))),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: NOTHING,
    GIT_TERMINAL_PROMPT: '0',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    LC_ALL: 'C',
  };
}

function settingsFor(protocol: 'https' | 'file'): string[] {
  return [...SETTINGS, `protocol.${protocol}.allow=always`].flatMap((item) => ['-c', item]);
}

/** Runs git without the user's settings, hooks, credentials or prompts. */
export async function runGit(
  args: string[],
  options: { protocol?: 'https' | 'file'; maxBytes?: number; timeoutMs?: number } = {},
): Promise<Buffer> {
  const env = environment();
  const settings = settingsFor(options.protocol ?? 'https');
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...settings, ...args],
      {
        env,
        encoding: 'buffer',
        maxBuffer: options.maxBytes ?? MAX_TREE_BYTES,
        timeout: options.timeoutMs ?? 300_000,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

export function githubRemote(repo: RepoCoordinates): string {
  return `https://github.com/${repo.owner}/${repo.name}.git`;
}

/** Where a branch or tag points now. An annotated tag gives its commit. Null when there is no such ref. */
export async function lookUpRef(repo: RepoCoordinates, ref: string, remote = githubRemote): Promise<string | null> {
  if (!/^refs\/(heads|tags)\/./.test(validateRef(ref)))
    throw new ScanError('invalid-input', 'Give a full ref name, such as refs/heads/main.');
  const url = remote(repo);
  const text = (
    await run(['ls-remote', '--', url, ref, `${ref}^{}`], `refs of ${repo.owner}/${repo.name}`, {
      protocol: protocolOf(url),
      timeoutMs: 60_000,
    })
  ).toString('utf8');
  const found = new Map(
    text
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t', 2).reverse() as [string, string]),
  );
  const sha = found.get(`${ref}^{}`) ?? found.get(ref);
  if (sha !== undefined && !SHA.test(sha)) throw new ScanError('provider-error', 'git returned an invalid commit id.');
  return sha ?? null;
}

/** A byte stream that hands out exact counts and lines as they arrive. */
/** The longest header git may send: an object name, a type, a size, or a missing-object line. */
const HEADER_LIMIT = 256;

class ByteQueue {
  private parts: Buffer[] = [];
  private size = 0;
  private failure: Error | null = null;
  private wake: (() => void) | null = null;

  push(chunk: Buffer): void {
    this.parts.push(chunk);
    this.size += chunk.length;
    this.notify();
  }

  fail(error: Error): void {
    this.failure = error;
    this.notify();
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }

  private async until(ready: () => boolean): Promise<void> {
    while (!ready()) {
      if (this.failure) throw this.failure;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private newline(): number {
    let offset = 0;
    for (const part of this.parts) {
      const at = part.indexOf(10);
      if (at >= 0) return offset + at;
      offset += part.length;
    }
    return -1;
  }

  /** Takes the bytes of the next line, without the newline. */
  /** One line, at most limit bytes long. A longer line is an error, so untrusted output cannot grow without bound. */
  async line(limit: number): Promise<string> {
    await this.until(() => this.newline() >= 0 || this.size > limit);
    const at = this.newline();
    if (at < 0 || at > limit) throw new ScanError('provider-error', 'git sent a line that is too long.');
    return this.consume(at + 1)
      .subarray(0, at)
      .toString('utf8');
  }

  async take(count: number): Promise<Buffer> {
    await this.until(() => this.size >= count);
    return this.consume(count);
  }

  /** Drops count bytes as they arrive, so a large file is never held in memory. */
  async skip(count: number): Promise<void> {
    let left = count;
    while (left > 0) {
      await this.until(() => this.size > 0);
      const first = this.parts[0];
      const used = Math.min(left, first.length);
      if (used === first.length) this.parts.shift();
      else this.parts[0] = first.subarray(used);
      this.size -= used;
      left -= used;
    }
  }

  private consume(count: number): Buffer {
    const out: Buffer[] = [];
    let left = count;
    while (left > 0) {
      const first = this.parts[0];
      if (first.length <= left) {
        out.push(first);
        this.parts.shift();
        left -= first.length;
      } else {
        out.push(first.subarray(0, left));
        this.parts[0] = first.subarray(left);
        left = 0;
      }
    }
    this.size -= count;
    return Buffer.concat(out, count);
  }
}

type Session = { child: ChildProcessByStdio<Writable, Readable, null>; queue: ByteQueue; closed: boolean };

/**
 * Lets the child and its pipes keep Node running only while a read waits for them, so a batch that is never closed
 * does not hold the process open. Node does not expose a pipe's reference, so its handle is used.
 */
function holdOpen(session: Session, hold: boolean): void {
  const streams: unknown[] = [session.child, session.child.stdin, session.child.stdout];
  for (const stream of streams) {
    const handle = (stream as { _handle?: { ref?: () => void; unref?: () => void } | null } | null)?._handle;
    const target = handle ?? (stream as { ref?: () => void; unref?: () => void } | null);
    if (hold) target?.ref?.();
    else target?.unref?.();
  }
}

/** Reads blobs from one repository folder through one `git cat-file --batch` process, not one process per file. */
export class CatFileBatch {
  private session: Session | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  private readonly folder: string;
  private readonly launch: { command: string; args: string[] } | null;

  /** launch replaces the git command, so a test can use a process that never answers. */
  constructor(folder: string, launch: { command: string; args: string[] } | null = null) {
    this.folder = folder;
    this.launch = launch;
  }

  /** Reads one blob. A blob larger than limit is refused, and its bytes are drained so the next read is in step. */
  read(sha: string, limit: number, what: string, timeoutMs: number): Promise<Uint8Array> {
    const next = this.chain.then(() => this.readOne(sha, limit, what, timeoutMs));
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** Ends the process. It exits once its input is closed, so the wait is short. */
  async close(): Promise<void> {
    await this.chain;
    const session = this.session;
    this.session = null;
    if (!session) return;
    holdOpen(session, true);
    const { child } = session;
    // Returns once the process has exited, so the caller can delete its folder: Windows does not let a folder that git
    // reads be deleted while the process runs. Node's 'close' also waits for the pipes, and another process can keep
    // a pipe open after git exits, so 'exit' is the event that counts. The whole wait is bounded.
    if (!session.closed) {
      await new Promise<void>((resolve) => {
        const kill = setTimeout(() => child.kill(), 5_000);
        const give = setTimeout(resolve, 10_000);
        child.once('exit', () => {
          clearTimeout(kill);
          clearTimeout(give);
          resolve();
        });
        child.stdin.end();
      });
    }
    child.stdin.destroy();
    child.stdout.destroy();
  }

  private async readOne(sha: string, limit: number, what: string, timeoutMs: number): Promise<Uint8Array> {
    const session = this.start();
    holdOpen(session, true);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        this.stop();
        reject(new ScanError('provider-error', 'git did not answer in time.'));
      }, timeoutMs);
    });
    try {
      return await Promise.race([this.request(session, sha, limit, what), timeout]);
    } catch (error) {
      // Any other failure after the request was written leaves unread output in the pipe, so the process is ended and
      // the next read starts a new one. A refused large blob is drained, so it keeps the process.
      if (!(error instanceof ScanError && error.code === 'too-large')) this.stop();
      throw error;
    } finally {
      clearTimeout(timer);
      if (this.session === session) holdOpen(session, false);
    }
  }

  private async request(session: Session, sha: string, limit: number, what: string): Promise<Uint8Array> {
    session.child.stdin.write(`${sha}\n`);
    const header = await session.queue.line(HEADER_LIMIT);
    const match = /^([0-9a-f]{40}) (\S+) (\d+)$/.exec(header);
    if (!match || match[1] !== sha || match[2] !== 'blob')
      throw new ScanError('provider-error', `git could not read the ${what}.`);
    const size = Number(match[3]);
    if (size > limit) {
      await session.queue.skip(size + 1);
      throw new ScanError('too-large', `The ${what} is larger than the read limit.`);
    }
    const bytes = await session.queue.take(size);
    await session.queue.skip(1);
    return bytes;
  }

  private start(): Session {
    if (this.session && this.session.child.exitCode === null && this.session.child.signalCode === null)
      return this.session;
    const command = this.launch ?? {
      command: 'git',
      args: [...settingsFor('file'), '-C', this.folder, 'cat-file', '--batch'],
    };
    const child = spawn(command.command, command.args, {
      env: environment(),
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const queue = new ByteQueue();
    child.stdout.on('data', (chunk: Buffer) => queue.push(chunk));
    child.on('error', (error: NodeJS.ErrnoException) =>
      queue.fail(
        error.code === 'ENOENT'
          ? new ScanError('provider-error', 'git is not installed or not on the PATH.')
          : new ScanError('provider-error', 'git could not be started.'),
      ),
    );
    child.on('exit', () => queue.fail(new ScanError('provider-error', 'git stopped while reading a file.')));
    // A write to a child that has already exited is refused by its stdin; the batch has no use for that error.
    child.stdin.on('error', () => undefined);
    const session: Session = { child, queue, closed: false };
    child.once('exit', () => {
      session.closed = true;
    });
    this.session = session;
    return session;
  }

  private stop(): void {
    const session = this.session;
    this.session = null;
    session?.child.kill();
  }
}

export class GitProvider implements SourceProvider {
  /** The same repositories as the API provider, so the same source ids. */
  readonly name = 'github';
  private readonly dir: string;
  private readonly repositories: Map<string, GitRepository>;
  private readonly remote: (repo: RepoCoordinates) => string;
  private readonly timeoutMs: number;
  private readonly batches = new Map<string, CatFileBatch>();

  constructor(options: GitProviderOptions) {
    this.dir = options.dir;
    this.remote = options.remote ?? githubRemote;
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.repositories = new Map(options.repositories.map((item) => [item.info.fullName.toLowerCase(), item]));
  }

  async getRepository(repo: RepoCoordinates): Promise<RepositoryInfo> {
    return { ...this.known(repo).info };
  }

  async resolveRef(repo: RepoCoordinates, ref: string): Promise<ResolvedRef> {
    const { refs } = this.known(repo);
    const names = SHA.test(ref) ? [] : ref.startsWith('refs/') ? [ref] : [`refs/heads/${ref}`, `refs/tags/${ref}`];
    const found = names.filter((name) => Object.hasOwn(refs, name));
    if (names.length > 0 && found.length === 0) throw new ScanError('not-found', `Ref ${ref} has no pinned commit.`);
    if (found.length > 1) throw new ScanError('ambiguous-ref', `Ref ${ref} names both a branch and a tag.`);
    const qualifiedRef = found[0] ?? null;
    const commitSha = qualifiedRef === null ? ref : refs[qualifiedRef];
    if (!SHA.test(commitSha)) throw new ScanError('invalid-input', 'A pin must be a full commit SHA.');

    const folder = await this.open(repo);
    if (!(await this.has(folder, commitSha))) await this.fetch(folder, repo, ['--depth=1'], [commitSha]);
    const [commit, treeSha, seconds] = (
      await run(['-C', folder, 'show', '-s', '--no-show-signature', '--format=%H %T %ct', commitSha, '--'], 'commit')
    )
      .toString('utf8')
      .trim()
      .split(' ');
    if (commit !== commitSha || !SHA.test(treeSha))
      throw new ScanError('provider-error', 'git returned another commit than the pinned one.');
    return {
      requestedRef: ref,
      kind: qualifiedRef === null ? 'commit' : qualifiedRef.startsWith('refs/tags/') ? 'tag' : 'branch',
      qualifiedRef,
      commitSha,
      treeSha,
      committedAt: new Date(Number(seconds) * 1000).toISOString().replace('.000Z', 'Z'),
    };
  }

  async getTree(repo: RepoCoordinates, resolved: ResolvedRef): Promise<TreeListing> {
    const listing = await run(
      ['-C', this.folder(repo), 'ls-tree', '-r', '-t', '-l', '-z', '--full-tree', resolved.treeSha],
      'tree',
    );
    const entries = listing
      .toString('utf8')
      .split('\0')
      .filter(Boolean)
      .map((line): TreeEntry => {
        const match = /^(\d{6}) (blob|tree|commit) ([0-9a-f]{40}) +(-|\d+)\t([\s\S]+)$/.exec(line);
        if (!match) throw new ScanError('provider-error', 'git returned an unreadable tree.');
        return {
          path: match[5],
          mode: match[1],
          type: match[2] as TreeEntry['type'],
          sha: match[3],
          size: match[4] === '-' ? null : Number(match[4]),
        };
      });
    return { treeSha: resolved.treeSha, entries, truncated: false };
  }

  async readBlob(repo: RepoCoordinates, _commitSha: string, entry: TreeEntry, maxBytes: number): Promise<Uint8Array> {
    if (!SHA.test(entry.sha)) throw new ScanError('invalid-input', 'Malformed blob id.');
    const folder = this.folder(repo);
    let batch = this.batches.get(folder);
    if (!batch) {
      batch = new CatFileBatch(folder);
      this.batches.set(folder, batch);
    }
    // The same limit as before: a blob of up to maxBytes + 1 bytes is returned, and a larger one is refused.
    return batch.read(entry.sha, maxBytes + 1, `file ${entry.path}`, this.timeoutMs);
  }

  /** Ends the cat-file processes this provider started. Call it when the provider is no longer used. */
  async close(): Promise<void> {
    const batches = [...this.batches.values()];
    this.batches.clear();
    await Promise.all(batches.map((batch) => batch.close()));
  }

  /** The same answer as GitHub's compare API, from the commit graph alone. */
  async compareCommits(repo: RepoCoordinates, base: string, head: string): Promise<CommitComparison> {
    if (!SHA.test(base) || !SHA.test(head))
      throw new ScanError('invalid-input', 'Comparisons require full commit SHAs.');
    if (base === head) return { base, head, status: 'identical', aheadBy: 0, behindBy: 0 };
    this.known(repo);
    // Kept apart from the shallow folder, whose history ends at the pinned commit.
    const folder = await this.open(repo, 'history');
    await this.fetch(folder, repo, ['--filter=tree:0'], [base, head]);
    const [behindBy, aheadBy] = (
      await run(['-C', folder, 'rev-list', '--left-right', '--count', `${base}...${head}`, '--'], 'history')
    )
      .toString('utf8')
      .trim()
      .split('\t')
      .map(Number);
    if (!Number.isSafeInteger(behindBy) || !Number.isSafeInteger(aheadBy))
      throw new ScanError('provider-error', 'git returned an unreadable history.');
    return { base, head, status: behindBy === 0 ? 'ahead' : aheadBy === 0 ? 'behind' : 'diverged', aheadBy, behindBy };
  }

  private known(repo: RepoCoordinates): GitRepository {
    const known = this.repositories.get(`${repo.owner}/${repo.name}`.toLowerCase());
    if (!known)
      throw new ScanError(
        'not-found',
        `Nothing is recorded about ${repo.owner}/${repo.name}. Its GitHub id must be looked up first.`,
      );
    return known;
  }

  private folder(repo: RepoCoordinates, kind = 'commit'): string {
    return join(this.dir, `${this.known(repo).info.id}-${kind}.git`);
  }

  private async open(repo: RepoCoordinates, kind?: string): Promise<string> {
    const folder = this.folder(repo, kind);
    await mkdir(folder, { recursive: true });
    await run(['init', '--quiet', '--bare', '--template=', folder], 'local folder');
    return folder;
  }

  private async has(folder: string, commit: string): Promise<boolean> {
    return runGit(['-C', folder, 'cat-file', '-e', `${commit}^{commit}`]).then(
      () => true,
      () => false,
    );
  }

  private async fetch(folder: string, repo: RepoCoordinates, options: string[], commits: string[]): Promise<void> {
    const url = this.remote(repo);
    await run(
      [
        '-C',
        folder,
        'fetch',
        '--quiet',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-write-fetch-head',
        ...options,
        '--',
        url,
        ...commits,
      ],
      `commit of ${repo.owner}/${repo.name}`,
      { protocol: protocolOf(url), timeoutMs: this.timeoutMs },
    );
  }
}

function protocolOf(url: string): 'https' | 'file' {
  return url.startsWith('https://') ? 'https' : 'file';
}

/** git's own messages can hold text from the server, so they are not passed on. */
async function run(args: string[], what: string, options: Parameters<typeof runGit>[1] = {}): Promise<Buffer> {
  try {
    return await runGit(args, options);
  } catch (error) {
    const { code } = error as { code?: unknown };
    if (code === 'ENOENT') throw new ScanError('provider-error', 'git is not installed or not on the PATH.');
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
      throw new ScanError('too-large', `The ${what} is larger than the read limit.`);
    throw new ScanError(options.protocol ? 'network' : 'provider-error', `git could not read the ${what}.`);
  }
}
