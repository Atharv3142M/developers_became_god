// Commit-pinned scan: resolve the ref once, read the tree for that commit,
// read only the files needed to describe skills, packs and manifests, and emit
// a deterministic `dbg.scan/v1` document. Upstream files are inert data.

import { compareObservations } from './compare.ts';
import { ScanError } from './errors.ts';
import { compareStrings, gitBlobSha, listingDigest, sha256Hex } from './hash.ts';
import { parseRepository, validateRef } from './input.ts';
import {
  classifyManifestPath,
  conventionalHookPaths,
  isPortableManifest,
  parseJson,
  readHooks,
  readManifest,
  type ManifestCandidate,
  type ParsedManifest,
} from './manifests.ts';
import {
  basename,
  caseCollisions,
  dirname,
  isWithin,
  joinPath,
  relativeTo,
  resolveRelative,
  unsafeModeReason,
  unsafePathReason,
} from './paths.ts';
import { planSelection } from './plan.ts';
import { isOutdated, validateRecipe } from './recipe.ts';
import { findCapabilityHints, findFileReferences, findSkillMentions, normalizeLinkTarget, parseFrontmatter } from './text.ts';
import {
  DEFAULT_LIMITS,
  SCAN_SCHEMA_VERSION,
  SCANNER_NAME,
  SCANNER_VERSION,
  type CoverageRecord,
  type DependencyRecord,
  type Diagnostic,
  type DistributionRecord,
  type Evidence,
  type FileRecord,
  type HookRecord,
  type IgnoredCopy,
  type ManifestRecord,
  type ModuleRecord,
  type PackageRecord,
  type Recipe,
  type ReferenceRecord,
  type ScanLimits,
  type ScanResult,
  type SourceProvider,
  type TreeEntry,
} from './types.ts';

export interface ScanOptions {
  provider: SourceProvider;
  repository: string;
  ref: string;
  recipe?: Recipe | null;
  select?: string[];
  previous?: ScanResult | null;
  limits?: Partial<ScanLimits>;
}

const VENDORED_SEGMENTS = new Set(['node_modules', 'vendor', 'dist', 'build', 'out', '.venv', 'site-packages']);
const EXAMPLE_SEGMENTS = new Set([
  'example', 'examples', 'fixture', 'fixtures', '__fixtures__', 'test', 'tests', 'testdata', 'archive', 'archived',
]);
export const SCRIPT_EXTENSIONS = /\.(sh|bash|zsh|ps1|cmd|bat|js|cjs|mjs|ts|py|rb|pl)$/i;
const MAX_EVIDENCE = 5;

interface SkillCandidate {
  dir: string;
  discovery: ModuleRecord['discovery'];
  ignored: IgnoredCopy['reason'] | null;
  gitDigest: string;
  twin?: string;
}

class Reader {
  filesRead = 0;
  bytesRead = 0;
  readonly gaps: CoverageRecord['gaps'] = [];
  private readonly cache = new Map<string, Uint8Array | null>();
  private readonly failures = new Map<string, string>();
  private readonly options: ScanOptions;
  private readonly limits: ScanLimits;
  private readonly coords: { owner: string; name: string };
  private readonly commit: string;

  constructor(options: ScanOptions, limits: ScanLimits, coords: { owner: string; name: string }, commit: string) {
    this.options = options;
    this.limits = limits;
    this.coords = coords;
    this.commit = commit;
  }

  failure(path: string): string | null {
    return this.failures.get(path) ?? null;
  }

  async read(entry: TreeEntry): Promise<Uint8Array | null> {
    if (this.cache.has(entry.path)) return this.cache.get(entry.path) ?? null;
    const fail = (code: string, message: string) => {
      this.failures.set(entry.path, code);
      this.gaps.push({ code, path: entry.path, message });
      this.cache.set(entry.path, null);
      return null;
    };
    if (entry.size !== null && entry.size > this.limits.maxFileBytes) {
      return fail('file-too-large', `File exceeds ${this.limits.maxFileBytes} bytes and was not read.`);
    }
    if (this.filesRead >= this.limits.maxFilesRead) {
      return fail('file-budget-exhausted', `More than ${this.limits.maxFilesRead} files needed reading.`);
    }
    if (this.bytesRead + (entry.size ?? 0) > this.limits.maxTotalBytes) {
      return fail('byte-budget-exhausted', `Reading would exceed ${this.limits.maxTotalBytes} bytes.`);
    }
    let bytes: Uint8Array;
    try {
      bytes = await this.options.provider.readBlob(this.coords, this.commit, entry, this.limits.maxFileBytes);
    } catch (error) {
      if (error instanceof ScanError && error.code === 'too-large') {
        return fail('file-too-large', `File exceeds ${this.limits.maxFileBytes} bytes and was not read.`);
      }
      throw error;
    }
    this.filesRead += 1;
    this.bytesRead += bytes.byteLength;
    if (bytes.byteLength > this.limits.maxFileBytes) {
      return fail('file-too-large', `File exceeds ${this.limits.maxFileBytes} bytes and was not used.`);
    }
    if (gitBlobSha(bytes) !== entry.sha) {
      this.failures.set(entry.path, 'integrity-mismatch');
      this.cache.set(entry.path, null);
      return null;
    }
    this.cache.set(entry.path, bytes);
    return bytes;
  }

  async readText(entry: TreeEntry): Promise<string | null> {
    const bytes = await this.read(entry);
    return bytes === null ? null : new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }

  async fileRecord(entry: TreeEntry): Promise<FileRecord> {
    const bytes = await this.read(entry);
    return {
      path: entry.path,
      blobSha: entry.sha,
      sha256: bytes === null ? null : sha256Hex(bytes),
      size: entry.size ?? (bytes === null ? null : bytes.byteLength),
      executable: entry.mode === '100755',
    };
  }
}

export async function scanRepository(options: ScanOptions): Promise<ScanResult> {
  const coords = parseRepository(options.repository);
  const ref = validateRef(options.ref);
  const limits: ScanLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const provider = options.provider;
  const recipe = options.recipe ? validateRecipe(options.recipe) : null;

  const repo = await provider.getRepository(coords);
  if (repo.private) throw new ScanError('private-repository', 'Only public repositories can be scanned.');
  const resolved = await provider.resolveRef(coords, ref);
  if (!/^[0-9a-f]{40}$/.test(resolved.commitSha)) throw new ScanError('provider-error', 'Provider returned an invalid commit id.');
  const tree = await provider.getTree(coords, resolved);

  const sourceId = `${provider.name}:${repo.id}`;
  const diagnostics: Diagnostic[] = [];
  const reader = new Reader(options, limits, coords, resolved.commitSha);
  const gaps = reader.gaps;

  // ---- Tree safety --------------------------------------------------------
  let entries = tree.entries;
  if (entries.length > limits.maxTreeEntries) {
    gaps.push({ code: 'tree-entry-limit', path: null, message: `Only the first ${limits.maxTreeEntries} tree entries were inspected.` });
    entries = entries.slice(0, limits.maxTreeEntries);
  }
  if (tree.truncated) {
    gaps.push({ code: 'tree-truncated', path: null, message: 'The provider returned a truncated tree. Absent paths are unknown, not missing.' });
  }
  const unsafe = new Map<string, string>();
  for (const entry of entries) {
    const reason = unsafePathReason(entry.path, limits.maxPathLength) ?? unsafeModeReason(entry);
    if (reason) unsafe.set(entry.path, reason);
  }
  for (const [path, group] of caseCollisions(entries.map((entry) => entry.path))) {
    if (!unsafe.has(path)) unsafe.set(path, `case-insensitive collision with ${group.filter((other) => other !== path).join(', ')}`);
  }
  for (const [path, reason] of unsafe) {
    diagnostics.push({ severity: 'warning', code: 'unsafe-entry', path, message: `Not read: ${reason}.` });
  }
  const partial = tree.truncated || entries.length < tree.entries.length;
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  const blobs = new Map(entries.filter((entry) => entry.type === 'blob' && !unsafe.has(entry.path)).map((entry) => [entry.path, entry]));
  const dirs = new Set(entries.filter((entry) => entry.type === 'tree').map((entry) => entry.path));
  for (const path of byPath.keys()) {
    for (let dir = dirname(path); dir !== ''; dir = dirname(dir)) dirs.add(dir);
  }
  const blobsUnder = (dir: string) => [...blobs.values()].filter((entry) => isWithin(entry.path, dir) && entry.path !== dir);
  const entriesUnder = (dir: string) => entries.filter((entry) => dir === '' || entry.path.startsWith(`${dir}/`));

  // ---- Skill candidates -------------------------------------------------
  const skillDirs = [...blobs.values()]
    .filter((entry) => basename(entry.path) === 'SKILL.md')
    .map((entry) => dirname(entry.path))
    .sort(compareStrings);
  const gitDigest = (dir: string) =>
    listingDigest(blobsUnder(dir).map((entry) => ({ path: relativeTo(entry.path, dir), sha256: entry.sha }))) ?? '';

  const candidates: SkillCandidate[] = [];
  for (const dir of skillDirs) {
    const segments = dir === '' ? [] : dir.split('/');
    let ignored: IgnoredCopy['reason'] | null = null;
    if (segments.some((segment) => VENDORED_SEGMENTS.has(segment))) ignored = 'vendored-or-build';
    else if (segments.some((segment) => EXAMPLE_SEGMENTS.has(segment.toLowerCase()))) ignored = 'example-or-fixture';
    let discovery: ModuleRecord['discovery'];
    if (dir === '') discovery = 'root-skill';
    else if (segments.some((segment, index) => segment.startsWith('.') && segments[index + 1] === 'skills')) discovery = 'host-directory';
    else if (segments.at(-2) === 'skills') discovery = 'skills-directory';
    else discovery = 'fallback';
    if (discovery === 'fallback' && segments.length > limits.maxFallbackDepth) {
      gaps.push({ code: 'fallback-depth', path: dir, message: 'Skill folder is deeper than the fallback discovery limit.' });
      continue;
    }
    candidates.push({ dir, discovery, ignored, gitDigest: gitDigest(dir) });
  }
  // A SKILL.md inside another module folder belongs to that module.
  for (const candidate of candidates) {
    const outer = candidates.find((other) => other !== candidate && other.dir !== '' && !other.ignored && isWithin(candidate.dir, other.dir));
    if (outer && !candidate.ignored) candidate.ignored = 'nested-in-module';
  }
  // A root SKILL.md next to a skills/ tree is documentation for the pack, not a nested owner.
  const canonical = candidates.filter((candidate) => !candidate.ignored && candidate.discovery !== 'host-directory');
  const ignoredCopies: IgnoredCopy[] = [];
  for (const candidate of candidates) {
    if (candidate.discovery !== 'host-directory' || candidate.ignored) continue;
    const twin = canonical.find((other) => other.gitDigest === candidate.gitDigest) ??
      canonical.find((other) => basename(other.dir) === basename(candidate.dir));
    if (twin) {
      candidate.ignored = 'generated-host-copy';
      candidate.twin = twin.dir;
    }
  }
  const moduleCandidates = candidates.filter((candidate) => !candidate.ignored);
  const moduleId = (dir: string) => `${sourceId}:${dir === '' ? '.' : dir}`;
  for (const candidate of candidates.filter((item) => item.ignored)) {
    const owner = candidate.ignored === 'nested-in-module'
      ? moduleCandidates.find((other) => other.dir !== '' && isWithin(candidate.dir, other.dir))
      : candidate.twin !== undefined
        ? moduleCandidates.find((other) => other.dir === candidate.twin)
        : moduleCandidates.find((other) => other.gitDigest === candidate.gitDigest);
    ignoredCopies.push({
      path: candidate.dir,
      reason: candidate.ignored as IgnoredCopy['reason'],
      duplicateOf: owner ? moduleId(owner.dir) : null,
      digest: candidate.gitDigest === '' ? null : `git:${candidate.gitDigest.slice('sha256:'.length)}`,
    });
  }

  // ---- Manifests ----------------------------------------------------------
  const manifestCandidates: ManifestCandidate[] = [];
  for (const entry of blobs.values()) {
    const candidate = classifyManifestPath(entry.path);
    if (!candidate) continue;
    const segments = entry.path.split('/');
    if (segments.some((segment) => VENDORED_SEGMENTS.has(segment) || EXAMPLE_SEGMENTS.has(segment.toLowerCase()))) continue;
    manifestCandidates.push(candidate);
  }
  const parsedManifests: Array<{ candidate: ManifestCandidate; parsed: ParsedManifest; ok: boolean }> = [];
  for (const candidate of manifestCandidates.sort((a, b) => compareStrings(a.path, b.path))) {
    const entry = blobs.get(candidate.path) as TreeEntry;
    const isJson = candidate.path.endsWith('.json');
    const text = isJson ? await reader.readText(entry) : null;
    const data = text === null ? undefined : parseJson(text);
    if (candidate.kind === 'portable-candidate') {
      if (!isPortableManifest(data)) continue;
      candidate.kind = 'plugin';
    }
    if (isJson && data === undefined) {
      diagnostics.push({ severity: 'warning', code: 'manifest-unreadable', path: candidate.path, message: 'Manifest could not be read as JSON.' });
    }
    parsedManifests.push({ candidate, parsed: readManifest(candidate, data), ok: data !== undefined });
  }

  // ---- Packages -----------------------------------------------------------
  const packRoots = new Set<string>();
  for (const { candidate, parsed } of parsedManifests) {
    if (candidate.kind === 'plugin') packRoots.add(candidate.root);
    for (const plugin of parsed.plugins) {
      if (plugin.resolvedPath !== null && (dirs.has(plugin.resolvedPath) || plugin.resolvedPath === '')) packRoots.add(plugin.resolvedPath);
    }
  }
  for (const candidate of moduleCandidates) {
    if (candidate.discovery === 'skills-directory') packRoots.add(dirname(dirname(candidate.dir)));
  }
  const packageRootFor = (path: string): string => {
    let best: string | null = null;
    for (const root of packRoots) {
      if (isWithin(path, root) && (best === null || root.length > best.length)) best = root;
    }
    return best ?? '';
  };
  const packageId = (root: string) => `${sourceId}:package:${root === '' ? '.' : root}`;

  // ---- Modules ------------------------------------------------------------
  const nameCounts = new Map<string, number>();
  const modules: ModuleRecord[] = [];
  const moduleTexts = new Map<string, Array<{ path: string; text: string }>>();
  for (const candidate of moduleCandidates) {
    const issues: ModuleRecord['issues'] = [];
    // Files inside a deeper module folder belong to that module (matters for a root skill).
    const inner = moduleCandidates.filter((other) => other.dir !== candidate.dir && isWithin(other.dir, candidate.dir));
    const ownedBy = (path: string) => !inner.some((other) => isWithin(path, other.dir));
    for (const entry of entriesUnder(candidate.dir).filter((item) => ownedBy(item.path))) {
      const reason = unsafe.get(entry.path);
      if (reason) issues.push({ code: 'unsafe-entry', path: entry.path, message: `Module contains an entry that is not materialized: ${reason}.` });
    }
    const files: FileRecord[] = [];
    const texts: Array<{ path: string; text: string }> = [];
    const owned = blobsUnder(candidate.dir).filter((entry) => ownedBy(entry.path));
    for (const entry of owned.sort((a, b) => compareStrings(a.path, b.path))) {
      const record = await reader.fileRecord(entry);
      files.push(record);
      const failure = reader.failure(entry.path);
      if (failure === 'integrity-mismatch') {
        issues.push({ code: 'integrity-mismatch', path: entry.path, message: 'File bytes did not match the tree blob id.' });
        diagnostics.push({ severity: 'error', code: 'integrity-mismatch', path: entry.path, message: 'File bytes did not match the tree blob id.' });
      } else if (failure) {
        issues.push({ code: 'unread-file', path: entry.path, message: `File was not read (${failure}).` });
      } else if (/\.(md|markdown)$/i.test(entry.path)) {
        const text = await reader.readText(entry);
        if (text !== null) texts.push({ path: entry.path, text });
      }
    }
    const skillText = texts.find((item) => item.path === joinPath(candidate.dir, 'SKILL.md'))?.text ?? null;
    const frontmatter = skillText === null ? { name: null, description: null, error: 'SKILL.md not read' } : parseFrontmatter(skillText);
    const folderName = candidate.dir === '' ? repo.fullName.split('/')[1] : basename(candidate.dir);
    if (frontmatter.name && frontmatter.name !== folderName) {
      diagnostics.push({
        severity: 'info',
        code: 'name-differs-from-folder',
        path: joinPath(candidate.dir, 'SKILL.md'),
        message: `Frontmatter name "${frontmatter.name}" differs from folder "${folderName}". The folder name is used for identity.`,
      });
    }
    if (frontmatter.error) {
      diagnostics.push({ severity: 'warning', code: 'frontmatter', path: joinPath(candidate.dir, 'SKILL.md'), message: frontmatter.error });
    }
    nameCounts.set(folderName, (nameCounts.get(folderName) ?? 0) + 1);
    const root = packageRootFor(candidate.dir);
    modules.push({
      id: moduleId(candidate.dir),
      name: folderName,
      path: candidate.dir,
      package: packageId(root),
      discovery: candidate.discovery,
      description: frontmatter.description,
      frontmatter,
      status: 'indexed',
      digest: listingDigest(files.map((file) => ({ path: relativeTo(file.path, candidate.dir), sha256: file.sha256 }))),
      files,
      sharedFiles: [],
      references: [],
      capabilityHints: [],
      capabilities: [],
      closureGaps: [],
      executables: files
        .filter((file) => file.executable || SCRIPT_EXTENSIONS.test(file.path))
        .map((file) => file.path),
      issues,
    });
    moduleTexts.set(moduleId(candidate.dir), texts);
  }
  modules.sort((a, b) => compareStrings(a.path, b.path));
  const moduleByDir = (path: string) => {
    let best: ModuleRecord | null = null;
    for (const module of modules) {
      if (isWithin(path, module.path) && (best === null || module.path.length > best.path.length)) {
        best = module;
      }
    }
    return best;
  };

  // ---- Package records ----------------------------------------------------
  const packages = new Map<string, PackageRecord>();
  const ensurePackage = (root: string): PackageRecord => {
    const id = packageId(root);
    let record = packages.get(id);
    if (!record) {
      record = {
        id,
        kind: 'pack',
        path: root,
        name: root === '' ? repo.fullName.split('/')[1] : basename(root),
        version: null,
        modules: [],
        manifests: [],
        hooks: [],
      };
      packages.set(id, record);
    }
    return record;
  };
  for (const module of modules) ensurePackage(packageRootFor(module.path)).modules.push(module.id);
  const manifests: ManifestRecord[] = [];
  const preference = ['agent-plugin', 'claude-plugin', 'codex-plugin'];
  const rank = (format: string) => (preference.includes(format) ? preference.indexOf(format) : preference.length);
  for (const { candidate, parsed, ok } of parsedManifests) {
    const root = candidate.kind === 'plugin' ? candidate.root : packageRootFor(candidate.root);
    const record = ensurePackage(root);
    record.manifests.push(candidate.path);
    manifests.push({
      path: candidate.path,
      format: candidate.format,
      host: candidate.host,
      package: record.id,
      parsed: ok,
      name: parsed.name,
      version: parsed.version,
      declares: parsed.declares,
      plugins: parsed.plugins,
    });
  }
  for (const record of packages.values()) {
    const owned = manifests
      .filter((manifest) => manifest.package === record.id && !manifest.format.endsWith('marketplace') && manifest.name)
      .sort((a, b) => rank(a.format) - rank(b.format) || compareStrings(a.path, b.path));
    if (owned[0]) {
      record.name = owned[0].name as string;
      record.version = owned.find((manifest) => manifest.version)?.version ?? null;
    }
    const only = record.modules.length === 1 ? modules.find((module) => module.id === record.modules[0]) : null;
    if (only && only.path === record.path) record.kind = 'standalone-skill';
  }

  // ---- Hooks --------------------------------------------------------------
  const hooks: HookRecord[] = [];
  for (const record of [...packages.values()].sort((a, b) => compareStrings(a.path, b.path))) {
    const declared = new Map<string, string[]>();
    for (const path of conventionalHookPaths(record.path, blobs.keys())) declared.set(path, ['convention']);
    for (const manifest of manifests.filter((item) => item.package === record.id)) {
      for (const path of manifest.declares.hooks?.paths ?? []) declared.set(path, [...(declared.get(path) ?? []), manifest.path]);
    }
    for (const [path, by] of [...declared].sort((a, b) => compareStrings(a[0], b[0]))) {
      const entry = blobs.get(path);
      const text = entry ? await reader.readText(entry) : null;
      const parsedHooks = readHooks(text === null ? undefined : parseJson(text));
      if (!entry) diagnostics.push({ severity: 'warning', code: 'hook-file-missing', path, message: 'Declared hook file is not in the tree.' });
      hooks.push({
        path,
        package: record.id,
        declaredBy: [...new Set(by)].sort(),
        parsed: parsedHooks.parsed,
        events: parsedHooks.events,
        commands: parsedHooks.commands,
        scope: recipe?.hooks?.[path]?.scope ?? null,
        executed: false,
      });
      record.hooks.push(path);
    }
    for (const manifest of manifests.filter((item) => item.package === record.id && item.declares.hooks?.kind === 'inline')) {
      const source = parsedManifests.find((item) => item.candidate.path === manifest.path);
      const parsedHooks = readHooks({ hooks: source?.parsed.inlineHooks });
      const path = `${manifest.path}#hooks`;
      hooks.push({ path, package: record.id, declaredBy: [manifest.path], parsed: parsedHooks.parsed, events: parsedHooks.events, commands: parsedHooks.commands, scope: recipe?.hooks?.[path]?.scope ?? null, executed: false });
      record.hooks.push(path);
    }
  }

  // ---- References and observed dependencies -------------------------------
  const namespaces = new Set<string>([repo.fullName.split('/')[1].toLowerCase()]);
  for (const record of packages.values()) namespaces.add(record.name.toLowerCase());
  const moduleNames = new Map<string, ModuleRecord>();
  for (const module of modules) if (nameCounts.get(module.name) === 1) moduleNames.set(module.name, module);
  const observed = new Map<string, DependencyRecord>();
  const addObserved = (from: ModuleRecord, target: ModuleRecord | null, targetName: string, evidence: Evidence) => {
    if (target?.id === from.id) return;
    const id = `${from.id}->${target ? target.id : `name:${targetName}`}`;
    let record = observed.get(id);
    if (!record) {
      record = {
        id,
        from: from.id,
        to: target?.id ?? null,
        targetName,
        relation: 'references',
        status: 'unresolved',
        basis: 'observed',
        sameCommit: true,
        targetFound: target ? true : partial ? null : false,
        evidence: [],
        recipe: null,
      };
      observed.set(id, record);
    }
    record.evidence.push(evidence);
  };

  for (const module of modules) {
    const texts = moduleTexts.get(module.id) ?? [];
    const references = new Map<string, ReferenceRecord>();
    const shared = new Map<string, TreeEntry>();
    const others = new Set([...moduleNames.keys()].filter((name) => name !== module.name));
    const packageRoot = packages.get(module.package)?.path ?? '';
    for (const { path, text } of texts) {
      for (const ref of findFileReferences(text)) {
        const target = ref.kind === 'link' ? normalizeLinkTarget(ref.raw) : ref.raw;
        if (target === null) continue;
        const bases = ref.kind === 'link' ? [dirname(path)] : [dirname(path), module.path, packageRoot];
        let resolvedPath: string | null = null;
        let escaped = target.startsWith('/');
        for (const base of bases) {
          if (escaped) break;
          const candidate = resolveRelative(base, target);
          if (candidate === null) {
            escaped = true;
            break;
          }
          if (byPath.has(candidate) || dirs.has(candidate)) {
            resolvedPath = candidate;
            break;
          }
          resolvedPath ??= candidate;
        }
        if (ref.kind === 'path-mention' && !escaped && resolvedPath !== null && !byPath.has(resolvedPath) && !dirs.has(resolvedPath)) {
          if (!target.includes('/')) continue; // a bare file name such as `CLAUDE.md` is prose, not a path
        }
        let status: ReferenceRecord['status'];
        let owner: ModuleRecord | null = null;
        if (escaped || resolvedPath === null) status = 'outside-repository';
        else if (byPath.has(resolvedPath) || dirs.has(resolvedPath)) {
          owner = moduleByDir(resolvedPath);
          if (owner?.id === module.id) status = 'internal';
          else if (owner) status = 'sibling-module';
          else {
            status = 'shared-file';
            const entry = blobs.get(resolvedPath);
            // Only links pull a shared file into the closure; a backticked path is an observation.
            if (entry) {
              if (ref.kind === 'link') shared.set(entry.path, entry);
            } else if (unsafe.has(resolvedPath)) {
              module.issues.push({ code: 'unsafe-reference', path, message: `Reference ${ref.raw} points to an entry that is not materialized.` });
            } else {
              status = 'unknown';
            }
          }
        } else status = partial ? 'unknown' : 'missing';
        const key = `${path}:${ref.line}:${ref.raw}`;
        if (references.has(key)) continue;
        references.set(key, {
          from: path,
          line: ref.line,
          kind: ref.kind,
          raw: ref.raw,
          target: escaped ? null : resolvedPath,
          status,
          module: owner && owner.id !== module.id ? owner.id : null,
        });
        if (ref.kind === 'link' && status === 'missing') {
          module.issues.push({ code: 'dangling-reference', path, message: `Link target ${ref.raw} does not exist at this commit.` });
        }
        if (ref.kind === 'link' && status === 'outside-repository') {
          module.issues.push({ code: 'reference-outside-repository', path, message: `Link target ${ref.raw} leaves the repository.` });
        }
        if (status === 'sibling-module' && owner) {
          const line = text.split(/\r?\n/)[ref.line - 1] ?? '';
          addObserved(module, owner, owner.name, { path, line: ref.line, excerpt: line.trim().slice(0, 160) });
        }
      }
      const namespacedAny = new Set([...others, ...findNamespacedNames(text, namespaces)]);
      for (const mention of findSkillMentions(text, path, namespacedAny, namespaces)) {
        const target = moduleNames.get(mention.name) ?? null;
        if (!target && mention.namespace === null) continue;
        addObserved(module, target, mention.name, mention.evidence);
      }
    }
    const skillPath = joinPath(module.path, 'SKILL.md');
    const skillText = texts.find((item) => item.path === skillPath)?.text;
    if (skillText) {
      const hints = new Map<string, Evidence[]>();
      for (const hint of findCapabilityHints(skillText, skillPath)) hints.set(hint.capability, [hint.evidence]);
      module.capabilityHints = [...hints].map(([capability, evidence]) => ({ capability, evidence })).sort((a, b) => compareStrings(a.capability, b.capability));
    }
    module.references = [...references.values()].sort((a, b) => compareStrings(a.from, b.from) || a.line - b.line || compareStrings(a.raw, b.raw));
    // Follow local links through shared files (outside any module) within the link-depth limit.
    const visited = new Set<string>();
    const closure: Array<{ entry: TreeEntry; depth: number }> = [...shared.values()]
      .sort((a, b) => compareStrings(a.path, b.path))
      .map((entry) => ({ entry, depth: 1 }));
    const closureEntries: TreeEntry[] = [];
    while (closure.length > 0) {
      const { entry, depth } = closure.shift() as { entry: TreeEntry; depth: number };
      if (visited.has(entry.path)) continue;
      visited.add(entry.path);
      closureEntries.push(entry);
      if (!/\.(md|markdown)$/i.test(entry.path)) continue;
      const text = await reader.readText(entry);
      if (text === null) {
        if (reader.failure(entry.path) !== 'integrity-mismatch') module.closureGaps.push(`unread:${entry.path}`);
        continue;
      }
      for (const ref of findFileReferences(text)) {
        if (ref.kind !== 'link') continue;
        const target = normalizeLinkTarget(ref.raw);
        if (target === null) continue;
        const resolvedPath = resolveRelative(dirname(entry.path), target);
        if (resolvedPath === null) {
          module.issues.push({ code: 'reference-outside-repository', path: entry.path, message: `Shared file link ${ref.raw} leaves the repository.` });
          continue;
        }
        const owner = moduleByDir(resolvedPath);
        // A link counts as a sibling dependency only when its target exists at this commit.
        if (owner && (byPath.has(resolvedPath) || dirs.has(resolvedPath))) {
          // A shared file that points into another module is an observed dependency of this module.
          if (owner.id !== module.id) {
            const line = (text.split(/\r?\n/)[ref.line - 1] ?? '').trim().slice(0, 160);
            addObserved(module, owner, owner.name, { path: entry.path, line: ref.line, excerpt: line });
          }
          continue;
        }
        const next = blobs.get(resolvedPath);
        if (next) {
          if (depth + 1 > limits.maxLinkDepth) module.closureGaps.push(`link-depth:${entry.path}`);
          else closure.push({ entry: next, depth: depth + 1 });
        } else if (dirs.has(resolvedPath)) {
          continue;
        } else if (unsafe.has(resolvedPath)) {
          module.issues.push({ code: 'unsafe-reference', path: entry.path, message: `Link ${ref.raw} points to an entry that is not materialized.` });
        } else if (partial) {
          module.closureGaps.push(`unknown:${resolvedPath}`);
        } else {
          module.issues.push({ code: 'dangling-reference', path: entry.path, message: `Link target ${ref.raw} does not exist at this commit.` });
        }
      }
    }
    for (const entry of closureEntries.sort((a, b) => compareStrings(a.path, b.path))) {
      const record = await reader.fileRecord(entry);
      module.sharedFiles.push(record);
      const failure = reader.failure(entry.path);
      if (failure) module.issues.push({ code: failure === 'integrity-mismatch' ? 'integrity-mismatch' : 'unread-file', path: entry.path, message: `Shared file was not usable (${failure}).` });
    }
    // The digest covers the module's own files and every shared file in its closure.
    module.digest = listingDigest([
      ...module.files.map((file) => ({ path: relativeTo(file.path, module.path), sha256: file.sha256 })),
      ...module.sharedFiles.map((file) => ({ path: `shared:${file.path}`, sha256: file.sha256 })),
    ]);
  }

  // ---- Recipe edges ---------------------------------------------------------
  let recipeApplied: ScanResult['recipe'] = null;
  const dependencies = new Map(observed);
  if (recipe) {
    const matches =
      (recipe.source.repositoryId === undefined || recipe.source.repositoryId === repo.id) &&
      (recipe.source.alias === undefined || recipe.source.alias.toLowerCase() === repo.fullName.toLowerCase());
    if (!matches) {
      diagnostics.push({ severity: 'warning', code: 'recipe-source-mismatch', path: null, message: `Recipe ${recipe.id} does not describe this repository and was not applied.` });
    } else {
      recipeApplied = { id: recipe.id, reviewedBy: recipe.reviewedBy };
      const findModule = (key: string) => modules.find((module) => module.path === key) ?? moduleNames.get(key) ?? null;
      // Resolve every rule to module identity before applying any of them, so a contradiction
      // cannot be hidden by one rule overwriting another.
      const rulesByPair = new Map<string, Array<{ index: number; type: string; from: ModuleRecord; to: ModuleRecord }>>();
      recipe.edges.forEach((edge, index) => {
        const from = findModule(edge.from);
        const to = findModule(edge.to);
        if (!from || !to || from.id === to.id) return;
        const pair = [from.id, to.id].sort(compareStrings).join('|');
        const rules = rulesByPair.get(pair) ?? [];
        rules.push({ index, type: edge.type, from, to });
        rulesByPair.set(pair, rules);
      });
      for (const rules of rulesByPair.values()) {
        const requires = rules.find((rule) => rule.type === 'requires');
        const conflicts = rules.find((rule) => rule.type === 'conflicts');
        if (requires && conflicts) {
          throw new ScanError(
            'invalid-input',
            `Recipe ${recipe.id} contradicts itself: rule ${requires.index} says ${requires.from.name} (${requires.from.path}) requires ${requires.to.name} (${requires.to.path}), but rule ${conflicts.index} says ${conflicts.from.name} (${conflicts.from.path}) conflicts with ${conflicts.to.name} (${conflicts.to.path}). Remove one rule.`,
          );
        }
      }
      const outdated = new Set(modules.filter((module) => isOutdated(recipe, module)));
      for (const module of outdated) {
        diagnostics.push({ severity: 'warning', code: 'recipe-outdated', path: module.path, message: `Recipe ${recipe.id} was reviewed for another version of ${module.name}, so its rules for this skill settle nothing.` });
      }
      for (const edge of recipe.edges) {
        const from = findModule(edge.from);
        if (!from) {
          diagnostics.push({ severity: 'warning', code: 'recipe-module-missing', path: edge.from, message: `Recipe ${recipe.id} names a module that is not at this commit.` });
          continue;
        }
        // An outdated "recommends" would wave a mention through, so the mention stays unresolved.
        // An outdated "requires" is kept as unresolved: the scanner may not see that need by itself.
        const stale = outdated.has(from);
        if (stale && edge.type === 'recommends') continue;
        const target = findModule(edge.to);
        const targetName = target?.name ?? basename(edge.to);
        const observedId = `${from.id}->${target ? target.id : `name:${targetName}`}`;
        const prior = dependencies.get(observedId);
        const id = target ? `${from.id}->${target.id}` : `${from.id}->path:${edge.to}`;
        dependencies.delete(observedId);
        dependencies.set(id, {
          id,
          from: from.id,
          to: target?.id ?? null,
          targetName,
          relation: edge.type,
          status: stale && edge.type === 'requires' ? 'unresolved' : target ? 'resolved' : partial ? 'unresolved' : 'broken',
          basis: 'recipe',
          sameCommit: true,
          targetFound: target ? true : partial ? null : false,
          evidence: prior?.evidence ?? [],
          recipe: { id: recipe.id, reviewedBy: recipe.reviewedBy, note: edge.note ?? null },
        });
      }
      for (const module of modules) module.capabilities = outdated.has(module) ? [] : [...(recipe.capabilities?.[module.path] ?? [])].sort();
    }
  }
  const dependencyList = [...dependencies.values()]
    .map((record) => ({
      ...record,
      evidence: dedupeEvidence(record.evidence).slice(0, MAX_EVIDENCE),
    }))
    .sort((a, b) => compareStrings(a.id, b.id));

  for (const module of modules) {
    module.issues.sort((a, b) => compareStrings(a.code, b.code) || compareStrings(a.path ?? '', b.path ?? '') || compareStrings(a.message, b.message));
    module.issues = module.issues.filter((issue, index, all) => index === 0 || JSON.stringify(issue) !== JSON.stringify(all[index - 1]));
    if (module.issues.length > 0) module.status = 'blocked';
  }

  // ---- Distribution ---------------------------------------------------------
  const distribution: DistributionRecord[] = [];
  // Hooks a host would load for one native variant: declared paths and inline
  // hooks, plus hooks/hooks.json where the host loads it by convention (Claude
  // Code) or the manifest says nothing about hooks.
  const variantHooks = (manifest: ManifestRecord, root: string): string[] => {
    const list = new Set<string>();
    const declared = manifest.declares.hooks;
    for (const path of declared?.paths ?? []) list.add(path);
    if (declared?.kind === 'inline') list.add(`${manifest.path}#hooks`);
    const conventional = joinPath(root, 'hooks/hooks.json');
    if (blobs.has(conventional) && (manifest.host === 'claude-code' || declared === undefined)) list.add(conventional);
    return [...list].sort(compareStrings);
  };
  const packageList = [...packages.values()].sort((a, b) => compareStrings(a.path, b.path));
  for (const record of packageList) {
    record.modules.sort(compareStrings);
    record.manifests.sort(compareStrings);
    record.hooks.sort(compareStrings);
    if (record.modules.length > 0) {
      distribution.push({
        target: 'module',
        package: record.id,
        host: null,
        manifest: null,
        modules: record.modules,
        components: { hooks: [], mcpServers: false, mcpFiles: [], commands: false, agents: false },
        versionOwner: 'registry-lock',
      });
    }
    for (const manifest of manifests.filter((item) => item.package === record.id && !item.format.endsWith('marketplace'))) {
      const declares = (key: string) => {
        const value = manifest.declares[key];
        return value !== undefined && value.kind !== 'empty';
      };
      // Root MCP configuration is read as data (presence only); no server is started.
      const mcpFiles = ['.mcp.json', 'mcp.json'].map((name) => joinPath(record.path, name)).filter((path) => blobs.has(path));
      distribution.push({
        target: 'native-plugin',
        package: record.id,
        host: manifest.host,
        manifest: manifest.path,
        modules: record.modules,
        components: {
          hooks: variantHooks(manifest, record.path),
          mcpServers: declares('mcpServers') || mcpFiles.length > 0,
          mcpFiles,
          commands: declares('commands') || dirs.has(joinPath(record.path, 'commands')),
          agents: declares('agents') || dirs.has(joinPath(record.path, 'agents')),
        },
        versionOwner: 'host',
      });
    }
  }

  const coverage: CoverageRecord = {
    state: partial || gaps.length > 0 ? 'partial' : 'complete',
    treeEntries: tree.entries.length,
    truncated: tree.truncated,
    filesRead: reader.filesRead,
    bytesRead: reader.bytesRead,
    gaps: [...gaps].sort((a, b) => compareStrings(a.path ?? '', b.path ?? '') || compareStrings(a.code, b.code)),
    limits,
  };

  const result: ScanResult = {
    schemaVersion: SCAN_SCHEMA_VERSION,
    scanner: { name: SCANNER_NAME, version: SCANNER_VERSION },
    source: {
      id: sourceId,
      provider: provider.name,
      repositoryId: repo.id,
      alias: repo.fullName,
      url: repo.htmlUrl,
      defaultBranch: repo.defaultBranch,
    },
    revision: {
      requestedRef: resolved.requestedRef,
      refKind: resolved.kind,
      qualifiedRef: resolved.qualifiedRef,
      commit: resolved.commitSha,
      tree: resolved.treeSha,
      committedAt: resolved.committedAt,
    },
    coverage,
    recipe: recipeApplied,
    packages: packageList,
    modules,
    manifests: manifests.sort((a, b) => compareStrings(a.path, b.path)),
    hooks: hooks.sort((a, b) => compareStrings(a.path, b.path)),
    dependencies: dependencyList,
    ignoredCopies: ignoredCopies.sort((a, b) => compareStrings(a.path, b.path)),
    distribution,
    diagnostics: diagnostics.sort(
      (a, b) => compareStrings(a.path ?? '', b.path ?? '') || compareStrings(a.code, b.code) || compareStrings(a.message, b.message),
    ),
    selection: null,
    comparison: null,
  };
  if (options.select && options.select.length > 0) result.selection = planSelection(result, options.select);
  if (options.previous) result.comparison = compareObservations(options.previous, result);
  return result;
}

function findNamespacedNames(text: string, namespaces: Set<string>): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(/(?<![\w/.-])([a-z0-9][a-z0-9-]*):([a-z0-9][a-z0-9-]*)(?![\w-])/g)) {
    if (namespaces.has(match[1])) names.push(match[2]);
  }
  return names;
}

function dedupeEvidence(evidence: Evidence[]): Evidence[] {
  const seen = new Set<string>();
  return [...evidence]
    .sort((a, b) => compareStrings(a.path, b.path) || a.line - b.line)
    .filter((item) => {
      const key = `${item.path}:${item.line}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function serializeScan(result: ScanResult): string {
  return `${JSON.stringify(result, null, 2)}\n`;
}
