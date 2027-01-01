// Shared types for the commit-pinned scanner. The output types below are the
// documented `dbg.scan/v1` contract (see docs/scanner-output.md).

export const SCAN_SCHEMA_VERSION = 'dbg.scan/v1';
export const RECIPE_SCHEMA_VERSION = 'dbg.recipe/v1';
export const SCANNER_NAME = 'dbg-skills-scanner';
// The scanner's own version. It is written into scan output (dbg.scan/v1) and into plans and locks.
// Change it only when the scan output changes. It is not the product version: see src/version.ts.
export const SCANNER_VERSION = '1.0.0';

// ---------------------------------------------------------------------------
// Provider boundary
// ---------------------------------------------------------------------------

export interface RepoCoordinates {
  owner: string;
  name: string;
}

export interface RepositoryInfo {
  /** Durable numeric identity. Survives renames and transfers. */
  id: number;
  /** Human alias at observation time, e.g. `obra/superpowers`. */
  fullName: string;
  defaultBranch: string;
  private: boolean;
  htmlUrl: string;
}

export type RefKind = 'branch' | 'tag' | 'commit';

export interface ResolvedRef {
  requestedRef: string;
  kind: RefKind;
  /** Fully qualified ref, or null when the request was a commit SHA. */
  qualifiedRef: string | null;
  commitSha: string;
  treeSha: string;
  /** Committer timestamp of the resolved commit (ISO 8601), when known. */
  committedAt: string | null;
}

export interface TreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size: number | null;
}

export interface TreeListing {
  treeSha: string;
  entries: TreeEntry[];
  truncated: boolean;
}

/**
 * Everything the scanner needs from a source host. Implementations fetch by
 * exact identifiers only: a ref is resolved once, then the tree and blobs are
 * read for that commit.
 */
export interface SourceProvider {
  readonly name: string;
  getRepository(repo: RepoCoordinates): Promise<RepositoryInfo>;
  resolveRef(repo: RepoCoordinates, ref: string): Promise<ResolvedRef>;
  getTree(repo: RepoCoordinates, resolved: ResolvedRef): Promise<TreeListing>;
  readBlob(repo: RepoCoordinates, commitSha: string, entry: TreeEntry, maxBytes: number): Promise<Uint8Array>;
}

/** Result of an upstream ancestry check between two commits of one repository. */
export interface CommitComparison {
  base: string;
  head: string;
  /** 'ahead': head descends from base. 'behind': base descends from head. */
  status: 'ahead' | 'behind' | 'identical' | 'diverged';
  aheadBy: number;
  behindBy: number;
}

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export interface ScanLimits {
  maxTreeEntries: number;
  maxFilesRead: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxPathLength: number;
  maxFallbackDepth: number;
  maxLinkDepth: number;
}

export const DEFAULT_LIMITS: ScanLimits = {
  maxTreeEntries: 50_000,
  maxFilesRead: 2_000,
  maxFileBytes: 1_048_576,
  maxTotalBytes: 33_554_432,
  maxPathLength: 400,
  maxFallbackDepth: 8,
  maxLinkDepth: 8,
};

// ---------------------------------------------------------------------------
// Recipe (reviewed, source-specific knowledge)
// ---------------------------------------------------------------------------

export interface RecipeEdge {
  from: string;
  to: string;
  type: 'requires' | 'recommends' | 'conflicts';
  scope: 'same-commit';
  note?: string;
}

export interface Recipe {
  schemaVersion: typeof RECIPE_SCHEMA_VERSION;
  id: string;
  reviewedBy: string;
  source: { repositoryId?: number; alias?: string };
  /**
   * Module path → the digest that was read for this review. When present, the
   * rules of a module with any other digest are not used.
   */
  reviewedDigests?: Record<string, string>;
  edges: RecipeEdge[];
  capabilities?: Record<string, string[]>;
  hooks?: Record<string, { scope: string; note?: string }>;
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

export interface Evidence {
  path: string;
  line: number;
  excerpt: string;
}

export interface Diagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  path: string | null;
  message: string;
}

export interface FileRecord {
  path: string;
  blobSha: string;
  sha256: string | null;
  size: number | null;
  executable: boolean;
}

export interface ReferenceRecord {
  from: string;
  line: number;
  kind: 'link' | 'path-mention';
  raw: string;
  target: string | null;
  status: 'internal' | 'shared-file' | 'sibling-module' | 'missing' | 'unknown' | 'outside-repository';
  module: string | null;
}

export interface ModuleIssue {
  code: string;
  path: string | null;
  message: string;
}

export interface ModuleRecord {
  id: string;
  name: string;
  path: string;
  package: string;
  discovery: 'skills-directory' | 'root-skill' | 'host-directory' | 'fallback';
  description: string | null;
  frontmatter: { name: string | null; description: string | null; error: string | null };
  status: 'indexed' | 'blocked';
  digest: string | null;
  files: FileRecord[];
  sharedFiles: FileRecord[];
  /** Closure links that could not be verified (depth limit, partial tree, unread file). */
  closureGaps: string[];
  references: ReferenceRecord[];
  capabilityHints: Array<{ capability: string; evidence: Evidence[] }>;
  capabilities: string[];
  executables: string[];
  issues: ModuleIssue[];
}

export interface ManifestRecord {
  path: string;
  format: string;
  host: string | null;
  package: string;
  parsed: boolean;
  name: string | null;
  version: string | null;
  declares: Record<string, { kind: string; paths: string[] }>;
  plugins: Array<{ name: string | null; source: string | null; resolvedPath: string | null }>;
}

export interface HookRecord {
  path: string;
  package: string;
  declaredBy: string[];
  parsed: boolean;
  events: string[];
  commands: string[];
  scope: string | null;
  executed: false;
}

export interface PackageRecord {
  id: string;
  kind: 'pack' | 'standalone-skill';
  path: string;
  name: string;
  version: string | null;
  modules: string[];
  manifests: string[];
  hooks: string[];
}

export interface DependencyRecord {
  id: string;
  from: string;
  to: string | null;
  targetName: string;
  relation: 'references' | 'requires' | 'recommends' | 'conflicts';
  status: 'unresolved' | 'resolved' | 'broken';
  basis: 'observed' | 'recipe';
  sameCommit: boolean;
  targetFound: boolean | null;
  evidence: Evidence[];
  recipe: { id: string; reviewedBy: string; note: string | null } | null;
}

export interface IgnoredCopy {
  path: string;
  reason: 'generated-host-copy' | 'example-or-fixture' | 'vendored-or-build' | 'nested-in-module';
  duplicateOf: string | null;
  digest: string | null;
}

export interface DistributionRecord {
  target: 'module' | 'native-plugin';
  package: string;
  host: string | null;
  manifest: string | null;
  modules: string[];
  components: { hooks: string[]; mcpServers: boolean; mcpFiles: string[]; commands: boolean; agents: boolean };
  versionOwner: 'registry-lock' | 'host';
}

export interface CoverageRecord {
  state: 'complete' | 'partial';
  treeEntries: number;
  truncated: boolean;
  filesRead: number;
  bytesRead: number;
  gaps: Array<{ code: string; path: string | null; message: string }>;
  limits: ScanLimits;
}

export interface PlanFile extends FileRecord {
  module: string | null;
}

export interface SelectionPlan {
  requested: string[];
  status: 'complete' | 'needs-review' | 'blocked';
  commit: string;
  sameCommit: true;
  modules: Array<{ id: string; reason: string }>;
  files: PlanFile[];
  closureDigest: string | null;
  requirements: { capabilities: string[] };
  excluded: {
    modules: Array<{ id: string; reason: string }>;
    hooks: Array<{ path: string; reason: string }>;
    manifests: Array<{ path: string; reason: string }>;
  };
  unresolved: string[];
  blockers: Array<{ code: string; path: string | null; message: string }>;
}

export interface ModuleChange {
  id: string;
  change: 'added' | 'removed' | 'changed' | 'unchanged' | 'unknown';
  previousDigest: string | null;
  digest: string | null;
}

export interface Comparison {
  previous: { commit: string; requestedRef: string; refKind: RefKind; committedAt: string | null };
  pointer: 'unchanged' | 'uncertain-order' | 'tag-moved' | 'different-ref' | 'commit-pinned' | 'different-source';
  advancePointer: boolean;
  requiresFreshAdmission: boolean;
  notes: string[];
  modules: ModuleChange[];
  newArtifacts: string[];
  retainedArtifacts: string[];
}

export interface ScanResult {
  schemaVersion: typeof SCAN_SCHEMA_VERSION;
  scanner: { name: string; version: string };
  source: {
    id: string;
    provider: string;
    repositoryId: number;
    alias: string;
    url: string;
    defaultBranch: string;
  };
  revision: {
    requestedRef: string;
    refKind: RefKind;
    qualifiedRef: string | null;
    commit: string;
    tree: string;
    committedAt: string | null;
  };
  coverage: CoverageRecord;
  recipe: { id: string; reviewedBy: string } | null;
  packages: PackageRecord[];
  modules: ModuleRecord[];
  manifests: ManifestRecord[];
  hooks: HookRecord[];
  dependencies: DependencyRecord[];
  ignoredCopies: IgnoredCopy[];
  distribution: DistributionRecord[];
  diagnostics: Diagnostic[];
  selection: SelectionPlan | null;
  comparison: Comparison | null;
}
