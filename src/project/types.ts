// Contracts for the project manager. The lock holds everything needed to put
// the same bytes back on another machine.

import type { LicenseStatus } from '../scanner/license.ts';
import type { Recipe, RefKind } from '../scanner/types.ts';
import type { SecurityEvidence } from '../security/saved.ts';
import type { HostId } from './hosts.ts';

export const CONFIG_SCHEMA_VERSION = 'dbg.project/v1';
export const LOCK_SCHEMA_VERSION = 'dbg.lock/v1';
export const PLAN_SCHEMA_VERSION = 'dbg.plan/v1';
export const JOURNAL_SCHEMA_VERSION = 'dbg.journal/v1';

export const CONFIG_FILE = 'dbg-skills.json';
export const LOCK_FILE = 'dbg-skills.lock.json';
/** Machine-local state: the transaction journal and the bytes that undo it. */
export const STATE_DIR = '.dbg-skills';

/** `dbg-skills.json`. Written once by `init`, then owned by the user. */
export interface ProjectConfig {
  schemaVersion: typeof CONFIG_SCHEMA_VERSION;
  hosts: HostId[];
  /** Allow skills that carry scripts, hooks, pre-approved tools or embedded commands. */
  allowPrivileged: boolean;
}

/** A summary of `dbg.license/v1`. It is evidence, not permission. */
export interface LockLicense {
  status: LicenseStatus;
  /** SPDX ids named by a text or a declaration. */
  licenses: string[];
  /** License and notice files in the source repository. */
  files: string[];
}

export interface LockSkill {
  /** Scanner module id: `<source id>:<upstream path>`. */
  id: string;
  /** Folder name under each host's skills directory. */
  name: string;
  digest: string;
  /** True when the user named it, false when another skill requires it. */
  requested: boolean;
  /** Ids of required skills from the same commit. */
  requires: string[];
  /** What the skill can do beyond giving instructions. See content.ts. */
  privileges: string[];
  /** The `license` value in SKILL.md, or null. It is the publisher's claim. */
  declaredLicense: string | null;
  /** Evidence at the locked commit. Null in locks written before it was collected. */
  license: LockLicense | null;
}

export interface LockSource {
  id: string;
  alias: string;
  requestedRef: string;
  refKind: RefKind;
  qualifiedRef: string | null;
  commit: string;
  scannerVersion: string;
  recipe: Recipe | null;
  skills: LockSkill[];
}

export interface LockFileEntry {
  /** Relative to every host's skills directory. */
  path: string;
  source: string;
  upstreamPath: string;
  blobSha: string;
  sha256: string;
  size: number;
  executable: boolean;
}

export interface ProjectLock {
  schemaVersion: typeof LOCK_SCHEMA_VERSION;
  hosts: HostId[];
  sources: LockSource[];
  files: LockFileEntry[];
}

/** One file change. `before` and `after` are SHA-256 hashes; null means absent. */
export interface Operation {
  path: string;
  before: string | null;
  after: string | null;
  executable: boolean;
}

export interface Problem {
  code: string;
  message: string;
}

export interface ProjectPlan {
  schemaVersion: typeof PLAN_SCHEMA_VERSION;
  /** Hash of the rest of the document. */
  id: string;
  status: 'ready' | 'blocked' | 'no-changes';
  /** SHA-256 of the lock this plan starts from, or null when there is none. */
  baseLock: string | null;
  lock: ProjectLock;
  operations: Operation[];
  /** Files you changed that this plan leaves as they are. */
  keptEdits: string[];
  blockers: Problem[];
  notes: string[];
  /** What saved security reports say about the skills. Empty when none were given. */
  security: SecurityEvidence[];
}

export interface Journal {
  schemaVersion: typeof JOURNAL_SCHEMA_VERSION;
  oldLock: string | null;
  newLock: string | null;
  operations: Operation[];
}
