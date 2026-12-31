// Builds a plan: the next lock, the file changes that reach it, and everything
// that stops it. Planning writes nothing to the project.

import { ScanError } from '../scanner/errors.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { licenseEvidence } from '../scanner/license.ts';
import { basename, dirname, relativeTo, resolveRelative } from '../scanner/paths.ts';
import { planSelection } from '../scanner/plan.ts';
import { isOutdated } from '../scanner/recipe.ts';
import type { SecurityReport } from '../security/types.ts';
import type { TrustState } from '../trust/store.ts';
import { scanRepository } from '../scanner/scan.ts';
import type { ModuleRecord, Recipe, ScanResult, SourceProvider, TreeEntry, TreeListing } from '../scanner/types.ts';
import { declaredLicense, foldPath, installPathReason, privilegesOf, skillEntryFolder, type ContentStore } from './content.ts';
import { diffLocks } from './disk.ts';
import { HOSTS } from './hosts.ts';
import { lockHash, parseJson, readConfig, readLock, SKILL_NAME, validateLock } from './lock.ts';
import { revokedSkills } from './revoked.ts';
import { lockSecurity, securityProblems } from './security.ts';
import { assertNoJournal } from './transaction.ts';
import {
  LOCK_SCHEMA_VERSION,
  PLAN_SCHEMA_VERSION,
  type LockFileEntry,
  type LockLicense,
  type LockSkill,
  type LockSource,
  type Problem,
  type ProjectLock,
  type ProjectPlan,
} from './types.ts';

export type Change =
  /** Add skills from a repository. Skills already locked from it move to the same commit. */
  | { kind: 'add'; repository: string; ref: string; skills: string[]; recipe?: Recipe | null }
  /** Re-resolve a locked repository, at its recorded ref unless a new one is given. */
  | { kind: 'update'; repository: string; ref?: string; recipe?: Recipe | null }
  | { kind: 'remove'; skills: string[] }
  /** No new skills: follow a changed host list and put missing files back. */
  | { kind: 'sync' };

export interface PlanContext {
  root: string;
  cache: Pick<ContentStore, 'dir' | 'get' | 'put'>;
  provider: SourceProvider;
  /** What this user's trusted signer revoked. Null when no signer is trusted. */
  trust?: TrustState | null;
  /** Saved security reports. A missing one is `unknown`, and only a blocking one stops the plan. */
  security?: SecurityReport[] | null;
}

export async function planChange(context: PlanContext, change: Change): Promise<ProjectPlan> {
  await assertNoJournal(context.root);
  const config = await readConfig(context.root);
  const { text, lock: current } = await readLock(context.root);
  const base: ProjectLock = { schemaVersion: LOCK_SCHEMA_VERSION, sources: [], files: [], ...current, hosts: config.hosts };
  const blockers: Problem[] = [];
  const notes: string[] = [];

  let next = base;
  if (change.kind === 'remove') next = removeSkills(base, change.skills, notes);
  else if (change.kind !== 'sync') next = await resolveSource(context, base, change, blockers, notes);

  if (!config.allowPrivileged) {
    for (const skill of next.sources.flatMap((source) => source.skills)) {
      if (skill.privileges.length === 0) continue;
      blockers.push({
        code: 'privileged',
        message: `${skill.name} does more than give instructions (${skill.privileges.join('; ')}). Read those files. To accept skills like this, set "allowPrivileged": true in dbg-skills.json.`,
      });
    }
  }

  blockers.push(...revokedSkills(next, context.trust ?? null));
  const security = context.security ? lockSecurity(next, context.security, new Date()) : [];
  blockers.push(...securityProblems(security));
  for (const item of security) if (item.standing !== 'blocked') notes.push(item.reason);

  let lock = next;
  let operations: ProjectPlan['operations'] = [];
  let keptEdits: string[] = [];
  if (blockers.length === 0) {
    lock = validateLock(next);
    const changes = await diffLocks(context.root, current, lock);
    ({ operations, keptEdits } = changes);
    blockers.push(...changes.conflicts);
  }
  const unchanged = operations.length === 0 && JSON.stringify(lock) === JSON.stringify(current);
  return withId({
    schemaVersion: PLAN_SCHEMA_VERSION,
    status: blockers.length > 0 ? 'blocked' : unchanged ? 'no-changes' : 'ready',
    baseLock: lockHash(text),
    lock,
    operations,
    keptEdits,
    blockers,
    notes,
    security,
  });
}

function withId(body: Omit<ProjectPlan, 'id'>): ProjectPlan {
  const { schemaVersion, ...rest } = body;
  return { schemaVersion, id: `plan:${sha256Hex(JSON.stringify(rest))}`, ...rest };
}

/** Checks a plan file before anything in it is used. */
export function parsePlan(text: string): ProjectPlan {
  const plan = parseJson(text, 'The plan') as ProjectPlan;
  if (plan?.schemaVersion !== PLAN_SCHEMA_VERSION) throw new ScanError('invalid-input', `Plans must use schemaVersion ${PLAN_SCHEMA_VERSION}.`);
  const { id, ...body } = plan;
  if (withId(body).id !== id) throw new ScanError('integrity', 'The plan was changed after it was made. Make a new one.');
  if (!Array.isArray(plan.security)) throw new ScanError('invalid-input', 'The plan has no security field. Make a new one with this version.');
  return { ...plan, lock: plan.status === 'blocked' ? plan.lock : validateLock(plan.lock) };
}

// ---------------------------------------------------------------------------

function removeSkills(lock: ProjectLock, names: string[], notes: string[]): ProjectLock {
  const all = lock.sources.flatMap((source) => source.skills);
  const dropped = new Set(names.map((name) => {
    const skill = all.find((item) => item.name === name || item.id === name);
    if (!skill) throw new ScanError('invalid-input', `${name} is not installed.`);
    if (!skill.requested) {
      const users = all.filter((item) => item.requires.includes(skill.id)).map((item) => item.name);
      throw new ScanError('invalid-input', `${name} is installed because ${users.join(', ')} requires it. Remove that skill instead.`);
    }
    return skill.id;
  }));
  const sources = lock.sources.map((source) => {
    const byId = new Map(source.skills.map((skill) => [skill.id, skill]));
    const keep = new Set<string>();
    const visit = (id: string) => {
      if (keep.has(id)) return;
      keep.add(id);
      byId.get(id)?.requires.forEach(visit);
    };
    for (const skill of source.skills) if (skill.requested && !dropped.has(skill.id)) visit(skill.id);
    for (const id of dropped) if (keep.has(id)) notes.push(`${byId.get(id)?.name} stays because another installed skill requires it.`);
    const skills = source.skills.filter((skill) => keep.has(skill.id)).map((skill) => ({ ...skill, requested: skill.requested && !dropped.has(skill.id) }));
    return { ...source, skills };
  }).filter((source) => source.skills.length > 0);

  // Shared files stay while any skill from their source does.
  const removedFolders = new Set(all.filter((skill) => !sources.some((source) => source.skills.some((item) => item.id === skill.id))).map((skill) => skill.name));
  const files = lock.files.filter((file) => sources.some((source) => source.id === file.source) && !removedFolders.has(file.path.split('/')[0]));
  return { ...lock, sources, files };
}

/** The next lock for one source. Adds what stops it to `blockers`. Also used by explain.ts. */
export async function resolveSource(
  context: PlanContext,
  lock: ProjectLock,
  change: Extract<Change, { kind: 'add' | 'update' }>,
  blockers: Problem[],
  notes: string[],
): Promise<ProjectLock> {
  let repository = change.repository;
  let ref = change.ref;
  let recipe = change.recipe;
  if (change.kind === 'update') {
    const locked = lock.sources.find((source) => source.alias.toLowerCase() === repository.toLowerCase() || source.id === repository);
    if (!locked) throw new ScanError('invalid-input', `Nothing is installed from ${repository}.`);
    repository = locked.alias;
    ref ??= locked.qualifiedRef ?? locked.commit;
    recipe ??= locked.recipe;
  }

  const capture = new CapturingProvider(context.provider);
  let scan = await scanRepository({ provider: capture, repository, ref: ref as string, recipe });
  const previous = lock.sources.find((source) => source.id === scan.source.id);
  if (change.kind === 'add' && recipe === undefined && previous?.recipe) {
    recipe = previous.recipe;
    scan = await scanRepository({ provider: capture, repository: scan.source.alias, ref: ref as string, recipe });
  }
  if (previous?.refKind === 'tag' && previous.qualifiedRef === scan.revision.qualifiedRef && previous.commit !== scan.revision.commit) {
    blockers.push({
      code: 'tag-moved',
      message: `${previous.qualifiedRef} named ${previous.commit} when it was installed and now names ${scan.revision.commit}. Review the new commit, then pass its full SHA as the ref.`,
    });
  }
  if (previous && previous.commit !== scan.revision.commit) notes.push(`${scan.source.alias} moves from ${previous.commit} to ${scan.revision.commit}.`);
  const applied = scan.recipe ? (recipe ?? null) : null;
  if (applied) notes.push(`The recipe ${applied.id} decided which sibling skills are required. Reviewed by: ${applied.reviewedBy}.`);
  if (recipe && !applied) notes.push(`The recipe describes another repository, so it was not used for ${scan.source.alias}.`);

  const wanted = new Set(previous?.skills.filter((skill) => skill.requested).map((skill) => skill.id));
  for (const id of [...wanted]) {
    if (scan.modules.some((module) => module.id === id)) continue;
    wanted.delete(id);
    blockers.push({ code: 'skill-gone', message: `${id.slice(scan.source.id.length + 1)} does not exist at this commit. Remove it first, or choose another ref.` });
  }
  if (change.kind === 'add') for (const key of change.skills) wanted.add(findModule(scan, key).id);

  const selection = planSelection(scan, [...wanted].sort(compareStrings));
  for (const item of selection.blockers) blockers.push({ code: item.code, message: item.message });
  const edges = new Map(scan.dependencies.map((edge) => [edge.id, edge]));
  for (const key of selection.unresolved) {
    const edge = edges.get(key);
    const at = edge?.evidence[0];
    blockers.push({
      code: 'unresolved-dependency',
      message: edge && recipe && isOutdated(recipe, scan.modules.find((module) => module.id === edge.from) as ModuleRecord)
        ? `The recipe was reviewed for another version of ${nameOf(scan, edge.from)}, so its link to ${edge.targetName} needs a new review.`
        : edge
        ? `${nameOf(scan, edge.from)} mentions ${edge.targetName}${at ? ` (${at.path}:${at.line})` : ''}, and nobody has reviewed whether it is required. Pass a reviewed recipe with --recipe.`
        : `Part of the skill could not be checked (${key}).`,
    });
  }

  const modules = selection.modules.map((item) => scan.modules.find((module) => module.id === item.id) as ModuleRecord);
  const report = await licenseEvidence(scan, capture.tree as TreeListing, capture, { only: new Set(modules.map((module) => module.id)) });
  const licenses = new Map(report.skills.map((item) => [item.id, item]));
  const files = new Map<string, LockFileEntry>();
  const skills: LockSkill[] = [];
  for (const module of modules) {
    const name = module.path === '' ? (module.frontmatter.name ?? scan.source.alias.split('/')[1]) : basename(module.path);
    if (!SKILL_NAME.test(name)) blockers.push({ code: 'unsafe-name', message: `${JSON.stringify(name)} is not a safe folder name.` });
    const root = module.path === '' ? null : dirname(module.path);
    const privileges = new Set<string>();
    let license: string | null = null;
    for (const file of [...module.files, ...module.sharedFiles]) {
      const own = module.files.includes(file);
      // Shared files keep their place next to the skill, so relative links work.
      const inside = own ? `${name}/${relativeTo(file.path, module.path)}` : root !== null && (root === '' || file.path.startsWith(`${root}/`)) ? relativeTo(file.path, root) : null;
      const reason = inside === null ? 'shared file outside the skills folder' : !own && skillEntryFolder(inside) !== null ? 'a host would load it as another skill' : installPathReason(inside);
      if (inside === null || reason) {
        blockers.push({ code: 'not-installable', message: `${name} needs ${file.path}, which cannot be installed with it: ${reason}. Use the publisher's native plugin instead.` });
        continue;
      }
      const bytes = capture.bytes.get(file.blobSha);
      if (!bytes || file.sha256 === null) {
        blockers.push({ code: 'unverified-file', message: `${file.path} could not be read and checked.` });
        continue;
      }
      await context.cache.put(bytes);
      for (const item of privilegesOf(inside, bytes, file.executable)) privileges.add(item);
      if (own && relativeTo(file.path, module.path) === 'SKILL.md') license = declaredLicense(bytes);
      const entry: LockFileEntry = { path: inside, source: scan.source.id, upstreamPath: file.path, blobSha: file.blobSha, sha256: file.sha256, size: bytes.byteLength, executable: file.executable };
      const clash = files.get(foldPath(inside));
      if (clash && clash.upstreamPath !== entry.upstreamPath) blockers.push({ code: 'path-clash', message: `${clash.upstreamPath} and ${file.path} would be installed at the same path.` });
      files.set(foldPath(inside), entry);
    }
    for (const reference of module.references) {
      const target = modules.find((item) => item.id === reference.module);
      if (reference.kind !== 'link' || !target || target.id === module.id || module.path === '' || reference.target === null) continue;
      const from = `${name}/${relativeTo(dirname(reference.from), module.path)}`.replace(/\/$/, '');
      const expected = `${basename(target.path)}/${relativeTo(reference.target, target.path)}`.replace(/\/$/, '');
      const upstreamFrom = dirname(reference.from);
      const depth = upstreamFrom === '' ? 0 : upstreamFrom.split('/').length;
      const common = commonDepth(upstreamFrom, reference.target);
      const relative = [...Array<string>(depth - common).fill('..'), ...reference.target.split('/').slice(common)].join('/');
      if (resolveRelative(from, relative) !== expected) {
        blockers.push({ code: 'layout', message: `${name} links to ${reference.target}, and that link would break once installed. Use the publisher's native plugin instead.` });
      }
    }
    skills.push({
      id: module.id,
      name,
      digest: module.digest ?? '',
      requested: wanted.has(module.id),
      requires: scan.dependencies.filter((edge) => edge.from === module.id && edge.basis === 'recipe' && edge.relation === 'requires' && edge.to !== null).map((edge) => edge.to as string).sort(compareStrings),
      privileges: [...privileges].sort(compareStrings),
      declaredLicense: license,
      license: summarize(licenses.get(module.id)),
    });
  }
  for (const other of lock.sources) {
    if (other.id === scan.source.id) continue;
    for (const skill of other.skills) {
      if (skills.some((item) => item.name.toLowerCase() === skill.name.toLowerCase())) {
        blockers.push({ code: 'name-clash', message: `${skill.name} is already installed from ${other.alias}. Remove it first to switch.` });
      }
    }
  }
  const otherFiles = lock.files.filter((file) => file.source !== scan.source.id);
  for (const file of otherFiles) {
    if (files.has(foldPath(file.path)) && !blockers.some((item) => item.code === 'name-clash')) {
      blockers.push({ code: 'path-clash', message: `${file.path} is already installed from another source.` });
    }
  }
  const excluded = [...selection.excluded.hooks.map((hook) => hook.path), ...scan.distribution.filter((item) => item.components.mcpServers).flatMap((item) => item.components.mcpFiles)];
  if (excluded.length > 0) notes.push(`Left out: ${[...new Set(excluded)].join(', ')}. Plugin hooks and MCP servers only come with the publisher's native plugin.`);
  for (const skill of skills) {
    if (skill.license?.status !== 'consistent') notes.push(`${skill.name}: ${licenseText(skill.license)}. Check ${scan.source.alias} before you commit or share its files.`);
  }

  const source: LockSource = {
    id: scan.source.id,
    alias: scan.source.alias,
    requestedRef: scan.revision.requestedRef,
    refKind: scan.revision.refKind,
    qualifiedRef: scan.revision.qualifiedRef,
    commit: scan.revision.commit,
    scannerVersion: scan.scanner.version,
    recipe: applied,
    skills,
  };
  return { ...lock, sources: [...lock.sources.filter((item) => item.id !== source.id), source], files: [...otherFiles, ...files.values()] };
}

function summarize(evidence: { status: LockLicense['status']; licenses: string[]; files: string[] } | undefined): LockLicense | null {
  return evidence ? { status: evidence.status, licenses: evidence.licenses, files: evidence.files } : null;
}

/** License evidence in a few words. It never says that a use is allowed. */
export function licenseText(license: LockLicense | null): string {
  const names = license?.licenses.join(', ') ?? '';
  switch (license?.status) {
    case 'consistent': return `${names} license text found`;
    case 'declared-only': return `declares ${names}, but no license text was found`;
    case 'multiple': return `more than one license is named (${names})`;
    case 'unrecognized': return names ? `some license terms were not recognized (${names} is also named)` : 'license terms were found but not recognized';
    case 'none-found': return 'no license was found';
    case 'incomplete': return 'the license evidence could not be read completely';
    default: return 'no license evidence was recorded';
  }
}

function commonDepth(dir: string, path: string): number {
  const a = dir === '' ? [] : dir.split('/');
  const b = path.split('/').slice(0, -1);
  let depth = 0;
  while (depth < a.length && depth < b.length && a[depth] === b[depth]) depth += 1;
  return depth;
}

function findModule(scan: ScanResult, key: string): ModuleRecord {
  const matches = scan.modules.filter((module) => module.id === key || module.path === key || module.name === key);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) throw new ScanError('invalid-input', `${key} is ambiguous. Use one of these paths: ${matches.map((module) => module.path).join(', ')}.`);
  throw new ScanError('invalid-input', `${scan.source.alias} has no skill named ${key} at ${scan.revision.commit}.`);
}

function nameOf(scan: ScanResult, id: string): string {
  return scan.modules.find((module) => module.id === id)?.name ?? id;
}

/** Keeps the bytes the scanner reads, so planning downloads each file once. */
class CapturingProvider implements SourceProvider {
  readonly name: string;
  readonly bytes = new Map<string, Uint8Array>();
  tree: TreeListing | null = null;
  private readonly inner: SourceProvider;

  constructor(inner: SourceProvider) {
    this.inner = inner;
    this.name = inner.name;
  }

  getRepository: SourceProvider['getRepository'] = (repo) => this.inner.getRepository(repo);
  resolveRef: SourceProvider['resolveRef'] = (repo, ref) => this.inner.resolveRef(repo, ref);
  getTree: SourceProvider['getTree'] = async (repo, resolved) => (this.tree = await this.inner.getTree(repo, resolved));

  async readBlob(repo: Parameters<SourceProvider['readBlob']>[0], commit: string, entry: TreeEntry, maxBytes: number): Promise<Uint8Array> {
    const known = this.bytes.get(entry.sha);
    if (known) return known;
    const bytes = await this.inner.readBlob(repo, commit, entry, maxBytes);
    this.bytes.set(entry.sha, bytes);
    return bytes;
  }
}

/** One paragraph per host on how to call the installed skills. */
export function invocationHelp(lock: ProjectLock): string[] {
  const names = lock.sources.flatMap((source) => source.skills.filter((skill) => skill.requested).map((skill) => skill.name));
  return lock.hosts.map((id) => `${HOSTS[id].label}: ${names.map((name) => HOSTS[id].invoke(name)).join(', ')}`);
}
