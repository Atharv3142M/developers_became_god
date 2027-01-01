// Public catalog snapshot (`dbg.catalog/v1`): the one document that the website
// is built from. It is made from a registry and holds metadata only. There are
// no skill bodies, no lines quoted from upstream files and no local paths.
// Text from upstream is bounded and has its invisible characters written out,
// but it is still untrusted: escape it wherever it is shown.
//
// The same registry and inputs give the same bytes. Lists have a fixed order.

import type { DependencyStatus, VersionState } from '../registry/query.ts';
import type { LicenseStatus } from '../scanner/license.ts';
import type { SecurityState, Severity } from '../security/types.ts';

export const CATALOG_SCHEMA_VERSION = 'dbg.catalog/v1';

export interface Catalog {
  schemaVersion: typeof CATALOG_SCHEMA_VERSION;
  /** `synthetic` data is made up for tests. A site built from it says so on every page. */
  data: 'registry' | 'synthetic';
  /** When the snapshot's sources were last checked: the oldest and the newest time, or null when none is recorded. */
  checked: { oldest: string; newest: string } | null;
  counts: {
    sources: number;
    skills: number;
    packs: number;
    /** Skills whose source was read completely at the shown commit. */
    completeScans: number;
    /** Skills with a SkillSpector report in state `complete` for the shown digest. This is the headline security coverage. */
    securityComplete: number;
    /** Skills with a built-in (dbg-static) report in state `complete` for the shown digest. Counted apart from SkillSpector. */
    builtinComplete: number;
    /** Skills with a recorded human review of the shown digest. */
    reviewed: number;
  };
  sources: CatalogSource[];
  skills: CatalogSkill[];
  packs: CatalogPack[];
  /** Newest first, and bounded. */
  changes: CatalogChange[];
}

export interface CatalogSource {
  /** Numeric identity, such as `github:1073224795`. */
  id: string;
  /** `owner/repo` as last seen. */
  alias: string;
  url: string;
  /** `owner/repo` in lower case. Path of the source's page. */
  slug: string;
  /** Repository stars at `checkedAt`. They are not skill installs. Null when not recorded. */
  stars: number | null;
  tracks: string;
  revision: CatalogRevision;
  checkedAt: string | null;
  freshness: 'fresh' | 'stale' | 'unknown';
  skills: number;
  packs: number;
}

export interface CatalogRevision {
  ref: string;
  refKind: 'branch' | 'tag' | 'commit';
  commit: string;
  committedAt: string | null;
  coverage: 'complete' | 'partial';
  /** What a partial scan did not read. */
  gaps: string[];
}

export interface CatalogSkill {
  /** Registry id, such as `github:1073224795:skills/debugging`. */
  id: string;
  /**
   * `owner/repo/skill` in lower case, stable for one registry id. Two skills with
   * the same name in one repository get the folder path instead of the name.
   */
  slug: string;
  name: string;
  description: string | null;
  source: string;
  /** Folder in the source repository. */
  path: string;
  /** Link to that folder at the pinned commit. */
  sourceUrl: string;
  pack: string | null;
  topics: string[];
  revision: CatalogRevision;
  versionState: VersionState;
  digest: string | null;
  closureDigest: string | null;
  files: Array<{ path: string; size: number | null; sha256: string | null; executable: boolean }>;
  /** Files from other skills or shared folders that an install would also need. */
  supportingFiles: Array<{ path: string; size: number | null; sha256: string | null }>;
  dependency: {
    status: DependencyStatus;
    requires: Array<{ skill: string; name: string; reason: string }>;
    unresolved: Array<{ target: string; explanation: string; at: { path: string; line: number } | null }>;
    blockers: Array<{ code: string; message: string }>;
    conflicts: string[];
    recipe: { id: string; reviewedBy: string } | null;
  };
  /** Null means that nothing was recorded, not that there is no license. */
  license: { status: LicenseStatus; licenses: string[]; files: string[] } | null;
  /** What it does beyond instructions, such as scripts. */
  scripts: string[];
  /** Host features that its text mentions or a recipe declares. */
  capabilities: { mentioned: string[]; declared: string[] };
  hosts: CatalogHost[];
  security: CatalogSecurity[];
  /** A person's recorded review of this digest. */
  review: { decision: 'approved-standalone' | 'rejected'; reviewedBy: string; notes: string } | null;
  /** Why it can't be installed as it is, in plain words. Empty when nothing known stops a plan. */
  attention: string[];
  /** Oldest first. */
  versions: CatalogVersion[];
}

export interface CatalogHost {
  host: 'claude-code' | 'codex';
  /** `listed` and `ran` need a recorded test of this digest. A manifest or a folder layout is not a test. */
  evidence: 'untested' | 'listed' | 'ran';
  tested: { version: string; os: string; at: string } | null;
  /** The publisher ships a native plugin for this host. */
  nativePlugin: boolean;
}

export interface CatalogSecurity {
  provider: 'dbg-static' | 'skillspector';
  providerVersion: string | null;
  state: SecurityState;
  decision: 'blocked' | 'needs-review' | 'no-blocking-findings';
  reasons: string[];
  counts: Record<Severity, number>;
  /** Without the quoted text. */
  findings: Array<{ rule: string; category: string | null; severity: Severity; path: string | null; line: number | null; message: string }>;
  suppressed: number;
  files: { analyzed: number | null; total: number };
  advisories: 'checked' | 'not-checked' | 'partial';
  analyzedAt: string;
  expiresAt: string | null;
}

export interface CatalogVersion {
  digest: string;
  revision: CatalogRevision;
  current: boolean;
  /** Against the version before it. Null for the first one. */
  changes: {
    files: { added: string[]; removed: string[]; changed: string[] };
    dependencies: { added: string[]; removed: string[] };
    capabilities: { added: string[]; removed: string[] };
    scripts: { added: string[]; removed: string[] };
  } | null;
}

export interface CatalogPack {
  id: string;
  /** `owner/repo/pack`, unique among packs. */
  slug: string;
  name: string;
  version: string | null;
  source: string;
  revision: CatalogRevision;
  skills: string[];
  /** Hosts with a native plugin manifest. `portable` is a manifest that names no host. */
  nativePlugins: string[];
  /** Parts that only a native install brings. */
  nativeOnly: { hooks: string[]; mcpServers: boolean; commands: boolean; agents: boolean };
  dependencyCounts: Record<DependencyStatus, number>;
  relations: Array<{ from: string; to: string; relation: 'requires' | 'recommends' | 'conflicts'; basis: 'observed' | 'recipe' }>;
}

export interface CatalogChange {
  seq: number;
  type: 'source-added' | 'version-changed' | 'skill-added' | 'skill-removed' | 'held' | 'reviewed' | 'withdrawn';
  source: string;
  skills: string[];
  commit: string | null;
  at: string | null;
  message: string;
}
