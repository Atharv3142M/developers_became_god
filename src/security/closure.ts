// The exact files that a security provider may see: one skill and everything it
// needs, from one commit. Every byte is checked against the scan before use, and
// a closure with anything unsafe in it is refused as a whole.

import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitBlobSha, sha256Hex } from '../scanner/hash.ts';
import { remembering } from '../scanner/license.ts';
import { unsafeModeReason, unsafePathReason } from '../scanner/paths.ts';
import { planSelection } from '../scanner/plan.ts';
import { ScanError } from '../scanner/errors.ts';
import { scanRepository } from '../scanner/scan.ts';
import type { ScanResult, TreeListing } from '../scanner/types.ts';

/** A repository scan and its tree, as one caller got them, so a closure can be selected without scanning again. */
export interface PriorScan {
  /** The repository and the full commit the scan is of. A closure refuses a prior scan of any other. */
  repository: string;
  commit: string;
  scan: ScanResult;
  tree: TreeListing;
}
import {
  DEFAULT_LIMITS,
  type ModuleRecord,
  type Recipe,
  type ScanLimits,
  type SourceProvider,
} from '../scanner/types.ts';
import type { SecurityReason, SecurityReport } from './types.ts';

export interface ClosureFile {
  /** Path in the source repository. */
  path: string;
  sha256: string;
  bytes: Uint8Array;
}

export interface Closure {
  subject: SecurityReport['subject'];
  /** Folders of the skills in the closure, the selected one first. */
  skills: Array<{ id: string; path: string }>;
  files: ClosureFile[];
  /** Files in scope that the scan could not read. */
  omitted: Array<{ path: string; reason: string }>;
  /** Why no provider may run on this closure. */
  refused: SecurityReason[];
  /** What the closure may lack. */
  cautions: string[];
}

export interface StageLimits {
  maxFiles: number;
  maxBytes: number;
}
export const STAGE_LIMITS: StageLimits = { maxFiles: 1_000, maxBytes: 16_777_216 };

export interface ClosureOptions {
  provider: SourceProvider;
  /**
   * The repository scan of this commit and its tree, when the caller already has them. They must come from the same
   * repository and commit with the default recipe and limits; the caller keeps that promise. Without them the
   * repository is scanned here.
   */
  prior?: PriorScan;
  /** The full commit the closure is for. Required with prior, and checked against it. */
  commit?: string;
  repository: string;
  ref: string;
  skill: string;
  recipe?: Recipe | null;
  limits?: Partial<ScanLimits>;
  stageLimits?: Partial<StageLimits>;
}

export async function selectClosure(options: ClosureOptions): Promise<Closure> {
  if (options.prior) {
    const { prior } = options;
    if (options.recipe || options.limits) {
      throw new ScanError('invalid-input', 'A prior scan can only be used with the default recipe and limits.');
    }
    if (
      options.commit === undefined ||
      prior.repository !== options.repository ||
      prior.commit !== options.commit ||
      prior.scan.revision.commit !== options.commit
    ) {
      throw new ScanError('invalid-input', 'The prior scan is not of this repository and commit.');
    }
  }
  const provider = remembering(options.provider);
  const limits: ScanLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const stage: StageLimits = { ...STAGE_LIMITS, ...options.stageLimits };
  const scan =
    options.prior?.scan ??
    (await scanRepository({
      provider,
      repository: options.repository,
      ref: options.ref,
      recipe: options.recipe,
      limits: options.limits,
    }));
  const plan = planSelection(scan, [options.skill]);
  const byId = new Map(scan.modules.map((module) => [module.id, module]));
  const ids = [...plan.modules]
    .sort((a, b) => Number(b.reason === 'selected') - Number(a.reason === 'selected'))
    .map((item) => item.id);
  const modules = ids.map((id) => byId.get(id) as ModuleRecord);
  const skill = modules[0];
  const closure: Closure = {
    subject: {
      source: scan.source.id,
      alias: scan.source.alias,
      commit: scan.revision.commit,
      skill: skill.id,
      skillDigest: skill.digest,
      closureDigest: plan.closureDigest,
    },
    skills: modules.map((module) => ({ id: module.id, path: module.path })),
    files: [],
    omitted: [],
    refused: plan.blockers.map((item) => fixedReason(item.code)),
    cautions:
      plan.unresolved.length > 0
        ? ['Some references to other skills or files are unresolved. What they point to was not analyzed.']
        : [],
  };
  // Only a fixed code and its fixed text are kept. Paths and quoted skill text never enter a reason.
  const refuse = (code: string) => closure.refused.push(fixedReason(code));

  const paths = plan.files.map((file) => file.path);
  if (paths.length > stage.maxFiles) refuse('too-many-files');
  if (plan.files.reduce((sum, file) => sum + (file.size ?? 0), 0) > stage.maxBytes) refuse('too-large');
  if (pathCollision(paths)) refuse('path-collision');

  const [owner, name] = scan.source.alias.split('/');
  const listing = options.prior?.tree ?? provider.tree();
  const entries = new Map(listing.entries.map((entry) => [entry.path, entry]));
  if (closure.refused.length === 0) {
    for (const file of plan.files) {
      const entry = entries.get(file.path);
      const unsafe =
        unsafePathReason(file.path, limits.maxPathLength) ??
        (entry && (unsafeModeReason(entry) ?? (/^100(?:644|755|664)$/.test(entry.mode) ? null : 'unusual file mode')));
      if (unsafe) {
        refuse('unsafe-path');
      } else if (!entry || file.sha256 === null) {
        closure.omitted.push({ path: file.path, reason: 'not read' });
      } else {
        const bytes = await provider.readBlob({ owner, name }, scan.revision.commit, entry, limits.maxFileBytes);
        if (gitBlobSha(bytes) !== file.blobSha || sha256Hex(bytes) !== file.sha256) refuse('integrity-mismatch');
        else closure.files.push({ path: file.path, sha256: file.sha256, bytes });
      }
    }
  }
  if (closure.refused.length > 0) {
    closure.files = [];
    closure.omitted = [];
    closure.subject.closureDigest = null;
  }
  return closure;
}

/** Messages can hold an upstream name. */
/**
 * The only failure reasons a report may hold: a known code with its fixed text. Any other code from the
 * scanner becomes `blocked`, so no path, link target or quoted skill text is ever saved or published.
 */
export const FIXED_REASONS: Readonly<Record<string, string>> = {
  'dangling-reference': 'A reference in the skill points to a file that is not in the source.',
  'reference-outside-repository': 'A reference in the skill points outside the repository.',
  'dependency-cycle': 'The skill depends on itself through other skills.',
  'fallback-depth': 'The skill refers to other skills more deeply than the scanner follows.',
  'unsafe-reference': 'A reference in the skill has an unsafe form.',
  'unsafe-entry': 'The source has an entry of an unsafe kind.',
  'unsafe-path': 'A file path in the skill is unsafe.',
  'path-collision': 'Two files in the skill share a path on some systems.',
  'integrity-mismatch': 'A file changed after the scan read it.',
  'too-many-files': 'The skill has more files than the scanner reads.',
  'too-large': 'The skill is larger than the scanner reads.',
  'tree-entry-limit': 'The source tree is larger than the scanner reads.',
  'tree-truncated': 'The source tree could not be read in full.',
  'unread-file': 'A file could not be read from the source.',
  'unread-license-file': 'A license file could not be read from the source.',
  'missing-required-sibling': 'A file the skill needs is missing.',
  'not-found': 'The skill was not found at this commit.',
  'forbidden-host': 'The source host is not allowed.',
  'method-not-allowed': 'The source method is not allowed.',
  internal: 'The scanner stopped on an internal error.',
  conflict: 'Two parts of the skill disagree.',
  'name-differs-from-folder': 'The skill name differs from its folder.',
  'provider-error': 'The provider stopped on an unexpected error.',
};

export function fixedReason(code: string): SecurityReason {
  const message = Object.hasOwn(FIXED_REASONS, code) ? FIXED_REASONS[code] : undefined;
  return message === undefined
    ? { code: 'blocked', message: 'The skill is blocked at this commit.' }
    : { code, message };
}

/** Two paths, or a file and a folder, that some file system would merge. */
export function pathCollision(paths: string[]): [string, string] | null {
  const seen = new Map<string, { path: string; file: boolean }>();
  for (const path of paths) {
    const parts = path.split('/');
    for (let length = 1; length <= parts.length; length += 1) {
      const part = parts.slice(0, length).join('/');
      const file = length === parts.length;
      const key = part.normalize('NFC').toLowerCase();
      const known = seen.get(key);
      if (known && (known.path !== part || known.file || file)) return [known.path, part];
      if (!known) seen.set(key, { path: part, file });
    }
  }
  return null;
}

export interface Stage {
  /** Holds the files at their repository paths. */
  root: string;
  /** Home and temporary folder for the scanner. */
  home: string;
  /** Empty, so a lookup that is pointed at it finds nothing. */
  empty: string;
  /** False when a staged file is not what was written. */
  intact(): Promise<boolean>;
}

/** Writes the files into a private folder for the time that `use` runs. */
export async function withStage<T>(files: ClosureFile[], use: (stage: Stage) => Promise<T>): Promise<T> {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'dbg-security-')); // Mode 0700.
  const target = (file: ClosureFile) => join(base, 'root', ...file.path.split('/'));
  const written: string[] = [];
  try {
    const stage: Stage = {
      root: join(base, 'root'),
      home: join(base, 'home'),
      empty: join(base, 'empty'),
      intact: async () => {
        for (const file of files) {
          const bytes = await readFile(target(file)).catch(() => null);
          if (!bytes || sha256Hex(bytes) !== file.sha256) return false;
        }
        return true;
      },
    };
    for (const dir of [stage.root, stage.home, stage.empty]) await mkdir(dir);
    for (const file of files) {
      const path = target(file);
      await mkdir(join(path, '..'), { recursive: true });
      await writeFile(path, file.bytes, { flag: 'wx', mode: 0o400 });
      written.push(path);
    }
    return await use(stage);
  } finally {
    // Windows does not remove a read-only file.
    if (process.platform === 'win32') for (const path of written) await chmod(path, 0o600).catch(() => undefined);
    await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
