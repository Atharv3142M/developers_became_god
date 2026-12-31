// The exact files that a security provider may see: one skill and everything it
// needs, from one commit. Every byte is checked against the scan before use, and
// a closure with anything unsafe in it is refused as a whole.

import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { visible } from '../evidence/findings.ts';
import { gitBlobSha, sha256Hex } from '../scanner/hash.ts';
import { remembering } from '../scanner/license.ts';
import { unsafeModeReason, unsafePathReason } from '../scanner/paths.ts';
import { planSelection } from '../scanner/plan.ts';
import { scanRepository } from '../scanner/scan.ts';
import { DEFAULT_LIMITS, type ModuleRecord, type Recipe, type ScanLimits, type SourceProvider } from '../scanner/types.ts';
import { MAX_MESSAGE } from './text.ts';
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
  repository: string;
  ref: string;
  skill: string;
  recipe?: Recipe | null;
  limits?: Partial<ScanLimits>;
  stageLimits?: Partial<StageLimits>;
}

export async function selectClosure(options: ClosureOptions): Promise<Closure> {
  const provider = remembering(options.provider);
  const limits: ScanLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const stage: StageLimits = { ...STAGE_LIMITS, ...options.stageLimits };
  const scan = await scanRepository({ provider, repository: options.repository, ref: options.ref, recipe: options.recipe, limits: options.limits });
  const plan = planSelection(scan, [options.skill]);
  const byId = new Map(scan.modules.map((module) => [module.id, module]));
  const ids = [...plan.modules].sort((a, b) => Number(b.reason === 'selected') - Number(a.reason === 'selected')).map((item) => item.id);
  const modules = ids.map((id) => byId.get(id) as ModuleRecord);
  const skill = modules[0];
  const closure: Closure = {
    subject: { source: scan.source.id, alias: scan.source.alias, commit: scan.revision.commit, skill: skill.id, skillDigest: skill.digest, closureDigest: plan.closureDigest },
    skills: modules.map((module) => ({ id: module.id, path: module.path })),
    files: [],
    omitted: [],
    refused: plan.blockers.map((item) => ({ code: item.code, message: bounded(item.message) })),
    cautions: plan.unresolved.length > 0 ? ['Some references to other skills or files are unresolved. What they point to was not analyzed.'] : [],
  };
  const refuse = (code: string, message: string) => closure.refused.push({ code, message: bounded(message) });

  const paths = plan.files.map((file) => file.path);
  if (paths.length > stage.maxFiles) refuse('too-many-files', `More than ${stage.maxFiles} files.`);
  if (plan.files.reduce((sum, file) => sum + (file.size ?? 0), 0) > stage.maxBytes) refuse('too-large', `More than ${stage.maxBytes} bytes.`);
  const collision = pathCollision(paths);
  if (collision) refuse('path-collision', `${collision[0]} and ${collision[1]} are the same path on some systems.`);

  const [owner, name] = scan.source.alias.split('/');
  const entries = new Map(provider.tree().entries.map((entry) => [entry.path, entry]));
  if (closure.refused.length === 0) {
    for (const file of plan.files) {
      const entry = entries.get(file.path);
      const unsafe = unsafePathReason(file.path, limits.maxPathLength) ?? (entry && (unsafeModeReason(entry) ?? (/^100(?:644|755|664)$/.test(entry.mode) ? null : 'unusual file mode')));
      if (unsafe) {
        refuse('unsafe-path', `${file.path}: ${unsafe}.`);
      } else if (!entry || file.sha256 === null) {
        closure.omitted.push({ path: file.path, reason: 'not read' });
      } else {
        const bytes = await provider.readBlob({ owner, name }, scan.revision.commit, entry, limits.maxFileBytes);
        if (gitBlobSha(bytes) !== file.blobSha || sha256Hex(bytes) !== file.sha256) refuse('integrity-mismatch', `${file.path}: the bytes changed after the scan.`);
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
const bounded = (message: string) => visible(message).slice(0, MAX_MESSAGE);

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
