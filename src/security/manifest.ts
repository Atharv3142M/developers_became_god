// The scan manifest: one record per job (skill listing) in the output folder, written
// atomically after each job. A saved report is reused only when its record matches:
// the same file bytes (SHA-256), the same adapter version and the same identity.
// A report without a record is never reused as if its adapter were known.

import { createHash } from 'node:crypto';
import { rename, readFile, writeFile } from 'node:fs/promises';
import { ScanError } from '../scanner/errors.ts';

export const MANIFEST_SCHEMA = 'dbg.security-manifest/v1';

export type JobStatus = 'pending' | 'active' | 'complete' | 'partial' | 'failed' | 'timed-out' | 'blocked';

export interface ReportRecord {
  /** The file name in the output folder. */
  file: string;
  /** SHA-256 of the report file's bytes, as written. */
  sha256: string;
  /** The adapter version that made the report. */
  adapter: number;
  /** The identity the report was made for: its provider, digests and configuration. */
  identity: string;
}

export interface JobRecord {
  repository: string;
  skill: string;
  status: JobStatus;
  attempts: number;
  reason: string | null;
  updatedAt: string;
  closureDigest: string | null;
  reports: Record<string, ReportRecord>;
}

export interface Manifest {
  schemaVersion: typeof MANIFEST_SCHEMA;
  /** The catalog snapshot the jobs were made for. A different snapshot makes every job unusable for reuse. */
  snapshot: string | null;
  jobs: Record<string, JobRecord>;
  /**
   * Written by the scan at the end of a run: the SHA-256 of each file in the output folder, and of the
   * current identities. The build checks them, so an accidental change or a mixed-up file is refused.
   * Someone who can edit the folder can also edit this record, so it does not prove who made a change.
   */
  identities?: { file: string; sha256: string };
  files?: Record<string, string>;
}

export const jobKey = (repository: string, skill: string) => `${repository}|${skill}`;

export const sha256Of = (bytes: string | Uint8Array): string =>
  `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

export function emptyManifest(snapshot: string | null): Manifest {
  return { schemaVersion: MANIFEST_SCHEMA, snapshot, jobs: {} };
}

/** Writes through a temporary file and a rename, so a crash never leaves a half-written manifest. */
export async function writeManifest(path: string, manifest: Manifest): Promise<void> {
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await rename(temporary, path);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Reads the manifest. A missing file is an empty manifest. A damaged one is moved aside and
 * replaced by an empty manifest, so that nothing in it is trusted (fail closed).
 */
export async function readManifest(
  path: string,
  snapshot: string | null,
  onDamaged: (moved: string) => void,
): Promise<Manifest> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyManifest(snapshot);
    throw error;
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || value.schemaVersion !== MANIFEST_SCHEMA || !isRecord(value.jobs)) throw new Error('shape');
    const manifest = value as unknown as Manifest;
    return manifest.snapshot === snapshot ? manifest : { ...emptyManifest(snapshot), jobs: {} };
  } catch {
    const moved = `${path}.damaged-${Date.now()}`;
    await rename(path, moved);
    onDamaged(moved);
    return emptyManifest(snapshot);
  }
}

/**
 * A saved report may be reused only when its record exists, was written by the same adapter,
 * and its bytes and identity still match. Anything else is scanned again.
 */
export function canReuse(record: ReportRecord | undefined, bytes: string, adapter: number, identity: string): boolean {
  if (record === undefined) return false;
  return record.adapter === adapter && record.identity === identity && record.sha256 === sha256Of(bytes);
}

/** True once the run has used its time budget. Checked before each new job, never in the middle of one. */
export function budgetUsedUp(startedAt: number, budgetMs: number | null, now: number): boolean {
  return budgetMs !== null && now - startedAt >= budgetMs;
}

const SHA256_VALUE = /^sha256:[0-9a-f]{64}$/;
/**
 * Reports saved before the colon was replaced in file names. The scan still reuses them, so the manifest must accept
 * exactly this form and nothing else with a colon.
 */
const LEGACY_REPORT_NAME = /^(dbg-static|skillspector)-sha256:[0-9a-f]{64}\.json$/;

/**
 * The file list of a manifest: a plain file name in the output folder and a SHA-256 for each. A missing list, a name
 * with a path part, or a malformed hash is refused. Without a valid list the build would check no file at all.
 */
export function checkManifestFiles(value: unknown): Record<string, string> {
  const refuse = (): never => {
    throw new ScanError('invalid-input', 'The scan manifest has no valid list of files.');
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) refuse();
  const files = value as Record<string, unknown>;
  for (const [name, sha] of Object.entries(files)) {
    const plain =
      name.length > 0 &&
      !name.includes('/') &&
      !name.includes('\\') &&
      !name.includes('..') &&
      (!name.includes(':') || LEGACY_REPORT_NAME.test(name));
    if (!plain || typeof sha !== 'string' || !SHA256_VALUE.test(sha)) refuse();
  }
  if (Object.keys(files).length === 0) refuse();
  return files as Record<string, string>;
}
