// Registry contracts. A registry is an append-only ledger of change events
// plus write-once objects (scans, ancestry evidence, reviews, license reports). Nothing that was
// recorded is rewritten; the current pointer of a channel moves only through a
// `pointer-advanced` event that names its evidence.

import type { CommitComparison } from '../scanner/types.ts';

export const CHANGE_SCHEMA_VERSION = 'dbg.change/v1';
export const ANCESTRY_SCHEMA_VERSION = 'dbg.ancestry/v1';
export const REVIEW_SCHEMA_VERSION = 'dbg.review/v1';
export const SEED_SCHEMA_VERSION = 'dbg.seed/v1';

/** Upstream proof that `head` descends from `base`, captured from the provider. */
export interface AncestryEvidence extends CommitComparison {
  schemaVersion: typeof ANCESTRY_SCHEMA_VERSION;
  /** Registry source id, e.g. `github:1073224795`. */
  source: string;
  /** `git-history`: worked out from the commit graph that git fetched from the source itself. */
  via: 'github-compare' | 'git-history' | 'fixture';
}

/**
 * A human review of one exact module digest. It applies to that digest only:
 * a changed digest is unreviewed until someone reviews it again.
 */
export interface ReviewRecord {
  schemaVersion: typeof REVIEW_SCHEMA_VERSION;
  id: string;
  module: string;
  digest: string;
  decision: 'approved-standalone' | 'rejected';
  reviewedBy: string;
  distribution: 'repo-owned' | 'redistribution-approved';
  notes: string;
  tryIt: TryItRecord | null;
}

/** A documented native path for loading the reviewed skill in a disposable project. */
export interface TryItRecord {
  host: 'claude-code';
  /** Plugin directory, relative to this repository's root. */
  pluginDir: string;
  /** Skill path in this repository, relative to its root, used for the local digest check. */
  skillPath: string;
  invoke: string;
  prompt: string;
}

export interface ObservationRef {
  observation: string;
  commit: string;
}

export type HoldReason = 'partial-coverage' | 'order-unproven' | 'out-of-order' | 'diverged' | 'tag-moved';

interface EventBase {
  schemaVersion: typeof CHANGE_SCHEMA_VERSION;
  seq: number;
}

export type ChangeEvent = EventBase &
  (
    | { type: 'source-added'; source: string; alias: string; url: string }
    | {
        type: 'observation-recorded';
        observation: string;
        source: string;
        channel: string | null;
        ref: string;
        refKind: string;
        commit: string;
        coverage: 'complete' | 'partial';
        gaps: number;
        modules: number;
      }
    | { type: 'version-observed'; module: string; name: string; digest: string; observation: string; commit: string }
    | { type: 'ancestry-recorded'; evidence: string; source: string; base: string; head: string; status: CommitComparison['status'] }
    | {
        type: 'pointer-advanced';
        channel: string;
        source: string;
        from: ObservationRef | null;
        to: ObservationRef;
        basis: 'first-complete-observation' | 'same-commit' | 'ancestry';
        evidence: string | null;
        modules: { added: string[]; changed: string[]; removed: string[] };
      }
    | {
        type: 'pointer-held';
        channel: string;
        source: string;
        candidate: ObservationRef;
        current: ObservationRef | null;
        reason: HoldReason;
        message: string;
        evidence: string | null;
      }
    | { type: 'review-recorded'; review: string; module: string; digest: string; decision: ReviewRecord['decision'] }
    | { type: 'license-recorded'; report: string; source: string; commit: string; skills: number }
    /** Hides a source, for example because its publisher asked. Its history stays in the ledger. */
    | { type: 'source-withdrawn'; source: string; reason: string }
    | { type: 'source-readmitted'; source: string; reason: string }
  );

export type ChangeEventType = ChangeEvent['type'];

/** Distributive omit, so each event variant keeps its own fields. */
export type NewChangeEvent = ChangeEvent extends infer E ? (E extends ChangeEvent ? Omit<E, 'seq' | 'schemaVersion'> : never) : never;

export interface IngestResult {
  observation: string;
  duplicate: boolean;
  events: ChangeEvent[];
}

export interface SeedManifest {
  schemaVersion: typeof SEED_SCHEMA_VERSION;
  description: string;
  steps: Array<{ scan: string; ancestry?: string; note?: string }>;
  reviews: string[];
  /** `dbg.license/v1` files, recorded after the scans they describe. */
  licenses?: string[];
}
