// Security evidence contract (`dbg.security/v1`). One report is what one
// provider said about one closure of one skill. It is evidence for a person or
// a policy, never proof of safety. What a provider did not do is said here, so
// a missing or partial analysis can't be read as a clean one.

export const SECURITY_SCHEMA_VERSION = 'dbg.security/v1';

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'info', 'unknown'] as const;
/** `unknown` is a severity this version does not recognize. A policy treats it like `critical`. */
export type Severity = (typeof SEVERITIES)[number];

/**
 * `complete`: every staged file was analyzed and the output was understood.
 * `partial`: the provider ran, but something in scope was not analyzed.
 * `failed`: it ran and gave nothing that can be trusted.
 * `unavailable`: it is not installed, or not in a supported version.
 */
export type SecurityState = 'complete' | 'partial' | 'failed' | 'unavailable';

export interface SecurityReason {
  code: string;
  message: string;
}

export interface SecurityFinding {
  rule: string;
  category: string | null;
  severity: Severity;
  /** Path in the source repository. Null when the provider named no file. */
  path: string | null;
  line: number | null;
  message: string;
  /** Short, with invisible characters written out and likely secrets removed. Kept out of public snapshots. */
  excerpt: string | null;
}

export interface SecurityReport {
  schemaVersion: typeof SECURITY_SCHEMA_VERSION;
  /** SHA-256 over everything except `id` and `time`, so the same analysis has the same id. */
  id: string;
  provider: {
    name: 'dbg-static' | 'skillspector';
    /** The version that answered, or null when none did. */
    version: string | null;
    /** The rule set, when the provider names one. */
    rules: string | null;
    /** SHA-256 of the options, limits and pinned environment that DBG used. */
    config: string;
    /** False for every analysis DBG runs by default. */
    usedModel: boolean;
  };
  subject: {
    source: string;
    alias: string;
    commit: string;
    skill: string;
    skillDigest: string | null;
    /** The exact skills and files that were staged. Null when they could not be established. */
    closureDigest: string | null;
  };
  scope: {
    skills: string[];
    files: number;
    bytes: number;
    analyzed: number | null;
    omitted: Array<{ path: string; reason: string }>;
  };
  state: SecurityState;
  /** Why the state is not `complete`. Never empty for the other states. */
  reasons: SecurityReason[];
  findings: SecurityFinding[];
  /** Findings that the provider or a reviewed exception set aside. They stay visible. */
  suppressed: Array<{ finding: SecurityFinding; by: 'provider' | 'exception'; reason: string }>;
  /** Known-vulnerability lookup for dependencies that the skill's files name. */
  advisories: {
    state: 'checked' | 'not-checked' | 'partial';
    mode: 'offline-snapshot' | 'online' | null;
    snapshot: { digest: string; takenAt: string } | null;
  };
  /** The provider's own words. DBG does not act on a favorable one. */
  upstream: { recommendation: string | null; score: number | null };
  policy: {
    version: number;
    /** There is no "safe". `no-blocking-findings` still needs a review before an approval. */
    decision: 'blocked' | 'needs-review' | 'no-blocking-findings';
    reasons: string[];
  };
  time: { startedAt: string; finishedAt: string; expiresAt: string | null };
}
