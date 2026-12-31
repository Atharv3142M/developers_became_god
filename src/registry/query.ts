// Read model over a Registry: search, skill and pack detail, version history,
// sources and the change feed. Everything here is derived from the ledger and
// immutable objects; nothing writes.

import { compareStrings } from '../scanner/hash.ts';
import { ScanError } from '../scanner/errors.ts';
import type { LicenseStatus } from '../scanner/license.ts';
import { planSelection } from '../scanner/plan.ts';
import type { DependencyRecord, ModuleRecord, PackageRecord, ScanResult, SelectionPlan } from '../scanner/types.ts';
import type { Observation, Registry } from './store.ts';
import type { ChangeEvent, ReviewRecord } from './types.ts';

export type DependencyStatus = 'standalone' | 'needs-siblings' | 'needs-review' | 'blocked';

export interface SourceSummary {
  id: string;
  alias: string;
  url: string;
}

export interface RevisionSummary {
  observation: string;
  ref: string;
  refKind: string;
  commit: string;
  committedAt: string | null;
  coverage: 'complete' | 'partial';
}

export interface DependencySummary {
  status: DependencyStatus;
  summary: string;
  requiredSiblings: Array<{ id: string; name: string; reason: string }>;
  unresolved: Array<{ target: string; explanation: string; evidence: Array<{ path: string; line: number; excerpt: string }> }>;
  blockers: Array<{ code: string; message: string }>;
}

/** Null means that no license evidence was recorded for this commit, so nothing is known. */
export type LicenseSummary = { status: LicenseStatus; licenses: string[] } | null;

export interface SkillHit {
  kind: 'skill';
  id: string;
  name: string;
  description: string | null;
  source: SourceSummary;
  pack: { id: string; name: string } | null;
  installUnit: 'individual skill' | 'part of a pack';
  revision: RevisionSummary;
  digest: string | null;
  versionState: VersionState;
  dependency: Pick<DependencySummary, 'status' | 'summary'>;
  license: LicenseSummary;
  review: ReviewSummary | null;
  score: number;
}

export interface PackHit {
  kind: 'pack';
  id: string;
  name: string;
  source: SourceSummary;
  revision: RevisionSummary;
  skills: number;
  matchedSkills: string[];
  nativePlugins: string[];
  dependencyCounts: Record<DependencyStatus, number>;
  score: number;
}

export type VersionState = 'current' | 'not-current' | 'removed-upstream';

export interface ReviewSummary {
  decision: ReviewRecord['decision'];
  reviewedBy: string;
  distribution: ReviewRecord['distribution'];
  notes: string;
}

interface Entry {
  module: ModuleRecord;
  observation: Observation;
  state: VersionState;
  stateNote: string;
}

interface SearchFields {
  name: string;
  lowerName: string;
  nameParts: string[];
  description: string;
  packName: string;
  sourceName: string;
}

interface SkillItem extends SearchFields {
  kind: 'skill';
  id: string;
  entry: Entry;
  observation: Observation;
  pack: PackageRecord | null;
  /** Used within one search, which never waits for anything. Zero in between. */
  score: number;
}

interface PackItem extends SearchFields {
  kind: 'pack';
  id: string;
  observation: Observation;
  pack: PackageRecord;
}

type IndexItem = SkillItem | PackItem;

interface Index {
  skills: SkillItem[];
  packs: PackItem[];
  /** Skills and packs by name, then id. */
  all: IndexItem[];
}

export interface SearchOptions {
  kind?: 'skill' | 'pack';
  source?: string;
  /** Only results whose package has a native plugin manifest for this host. */
  host?: string;
  /** Only skills with this dependency status. Packs have no single status, so they are left out. */
  dependency?: DependencyStatus;
  /** Only skills whose recorded evidence names this SPDX license and no other. Packs are left out. */
  license?: string;
  /** Only skills with this evidence status, or `not-recorded`. Packs are left out. */
  licenseStatus?: LicenseStatus | 'not-recorded';
  limit?: number;
  cursor?: string;
}

export const DEPENDENCY_STATUSES: readonly DependencyStatus[] = ['standalone', 'needs-siblings', 'needs-review', 'blocked'];

const WEIGHTS = { nameExact: 12, name: 8, description: 4, pack: 3, source: 2 };

export class CatalogQuery {
  private readonly registry: Registry;
  private readonly plans = new Map<string, SelectionPlan>();
  private entryCache: { generation: number; entries: Entry[] } | null = null;
  private indexCache: { generation: number; index: Index } | null = null;

  constructor(registry: Registry) {
    this.registry = registry;
  }

  get generation(): number {
    return this.registry.generation;
  }

  // ---- Search ---------------------------------------------------------------

  /**
   * Ranked results. A cursor is `<generation>.<offset>`, so pages never mix two
   * catalog states: once the ledger grows, an old cursor is refused.
   */
  search(query: string, options: SearchOptions = {}): {
    query: string;
    generation: number;
    total: number;
    nextCursor: string | null;
    results: Array<SkillHit | PackHit>;
  } {
    const offset = this.cursorOffset(options.cursor);
    const terms = tokenize(query);
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const inSource = (scan: ScanResult) => !options.source || scan.source.id === options.source || scan.source.alias === options.source;
    const wantPacks = !(options.kind === 'skill' || options.dependency || options.license || options.licenseStatus);
    const filtered = Boolean(options.dependency || options.license || options.licenseStatus);

    // Scores first. Full results are built only for the page that is returned.
    const byScore = new Map<number, IndexItem[]>();
    let total = 0;
    const keep = (item: IndexItem, value: number) => {
      const score = round(value);
      const list = byScore.get(score);
      if (list) list.push(item);
      else byScore.set(score, [item]);
      total += 1;
    };
    const index = this.index();
    const matched = new Map<string, { best: number; names: string[] }>();
    const packScores = new Map<IndexItem, number>();
    for (const item of index.skills) {
      const scan = item.observation.scan;
      if (!inSource(scan) || (options.host && !hostsOf(scan, item.entry.module.package).includes(options.host))) continue;
      const score = terms.length === 0 ? 1 : scoreFields(terms, item);
      if (score === 0) continue;
      if (item.pack) {
        const members = matched.get(item.pack.id);
        if (members) {
          members.best = Math.max(members.best, score);
          members.names.push(item.name);
        } else {
          matched.set(item.pack.id, { best: score, names: [item.name] });
        }
      }
      item.score = score;
    }
    for (const item of index.packs) {
      const scan = item.observation.scan;
      if (!wantPacks || !inSource(scan) || (options.host && !hostsOf(scan, item.pack.id).includes(options.host))) continue;
      const own = terms.length === 0 ? 1 : scoreFields(terms, item);
      packScores.set(item, own + (matched.get(item.pack.id)?.best ?? 0) * 0.9);
    }
    // `all` is in name order already, so each score keeps that order.
    for (const item of index.all) {
      if (item.kind === 'pack') {
        const score = packScores.get(item) ?? 0;
        if (score > 0) keep(item, score);
      } else if (item.score > 0) {
        const { score } = item;
        item.score = 0;
        if (options.kind === 'pack' || (filtered && !matchesFilters(this.skillHit(item.entry, score), options))) continue;
        keep(item, score);
      }
    }
    const hits: Array<SkillHit | PackHit> = [];
    let position = 0;
    for (const score of [...byScore.keys()].sort((a, b) => b - a)) {
      const list = byScore.get(score) as IndexItem[];
      for (const item of list.slice(Math.max(0, offset - position), Math.max(0, offset + limit - position))) {
        hits.push(item.kind === 'skill' ? this.skillHit(item.entry, score) : this.packHit(item.observation, item.pack, matched.get(item.pack.id)?.names ?? [], score));
      }
      position += list.length;
      if (position >= offset + limit) break;
    }
    const end = offset + limit;
    return {
      query,
      generation: this.generation,
      total,
      nextCursor: end < total ? `${this.generation}.${end}` : null,
      results: hits,
    };
  }

  /** Every skill shown, without paging. */
  allSkills(): SkillHit[] {
    return this.entries().map((entry) => this.skillHit(entry, 1));
  }

  private cursorOffset(cursor: string | undefined): number {
    if (cursor === undefined) return 0;
    const match = /^(\d{1,15})\.(\d{1,15})$/.exec(cursor);
    if (!match) throw new ScanError('invalid-input', 'Malformed search cursor.');
    if (Number(match[1]) !== this.generation) throw new ScanError('conflict', 'The catalog changed since this cursor was issued. Search again.');
    return Number(match[2]);
  }

  // ---- Detail ---------------------------------------------------------------

  skill(id: string) {
    const entry = this.entries().find((item) => item.module.id === id);
    if (!entry) return null;
    const scan = entry.observation.scan;
    const plan = this.plan(entry.observation, entry.module.id);
    const dependency = summarizePlan(scan, entry.module, plan);
    const pack = packOf(scan, entry.module);
    const byId = new Map(scan.modules.map((module) => [module.id, module]));
    const supportingFiles = plan.files.map((file) => ({
      path: file.path,
      owner: file.module === entry.module.id ? 'this skill' : file.module ? `sibling ${byId.get(file.module)?.name ?? file.module}` : 'shared file',
      size: file.size,
      sha256: file.sha256,
    }));
    return {
      ...this.skillHit(entry, 0),
      stateNote: entry.stateNote,
      path: entry.module.path,
      discovery: entry.module.discovery,
      status: entry.module.status,
      files: entry.module.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256, executable: file.executable })),
      supportingFiles,
      scripts: plan.modules.flatMap((item) => byId.get(item.id)?.executables ?? []),
      closureDigest: plan.closureDigest,
      dependency,
      license: this.license(entry.module, scan),
      capabilities: entry.module.capabilities,
      capabilityHints: entry.module.capabilityHints.map((hint) => ({ capability: hint.capability, evidence: hint.evidence.slice(0, 3) })),
      references: entry.module.references.map((ref) => ({ from: ref.from, line: ref.line, raw: ref.raw, status: ref.status, module: ref.module })),
      excluded: plan.excluded,
      installTargets: scan.distribution
        .filter((target) => target.package === entry.module.package)
        .map((target) => ({ target: target.target, host: target.host, versionOwner: target.versionOwner, hooks: target.components.hooks })),
      packSkills: pack ? pack.modules.map((moduleId) => ({ id: moduleId, name: byId.get(moduleId)?.name ?? moduleId })) : [],
      reviewRecord: this.reviewFor(entry.module.id, entry.module.digest),
      versions: this.versions(id),
    };
  }

  pack(id: string) {
    for (const observation of this.displayObservations()) {
      const pack = observation.scan.packages.find((item) => item.id === id);
      if (!pack) continue;
      const scan = observation.scan;
      const skills = pack.modules.map((moduleId) => {
        const module = scan.modules.find((item) => item.id === moduleId) as ModuleRecord;
        const dependency = summarizePlan(scan, module, this.plan(observation, moduleId));
        return { id: moduleId, name: module.name, description: module.description, dependency: { status: dependency.status, summary: dependency.summary }, license: summarizeLicense(this.license(module, scan)) };
      });
      return {
        kind: 'pack' as const,
        id: pack.id,
        name: pack.name,
        version: pack.version,
        source: sourceOf(scan),
        revision: revisionOf(observation),
        skills,
        manifests: scan.manifests.filter((item) => item.package === pack.id).map((item) => ({ path: item.path, format: item.format, host: item.host, version: item.version })),
        hooks: scan.hooks.filter((item) => item.package === pack.id).map((item) => ({ path: item.path, events: item.events, executed: item.executed })),
        installTargets: scan.distribution
          .filter((target) => target.package === pack.id)
          .map((target) => ({ target: target.target, host: target.host, versionOwner: target.versionOwner, hooks: target.components.hooks, mcpServers: target.components.mcpServers })),
      };
    }
    return null;
  }

  /** Every distinct digest observed for a skill, oldest first. */
  versions(id: string) {
    const list = this.isHidden(id) ? undefined : this.registry.versions.get(id);
    if (!list) return null;
    const current = this.currentDigest(id);
    return list.map((version) => {
      const observations = version.observations.map((obs) => revisionOf(this.registry.observations.get(obs) as Observation));
      return {
        digest: version.digest,
        firstSeen: observations[0],
        observations,
        current: version.digest === current,
        review: summarizeReview(this.reviewFor(id, version.digest)),
      };
    });
  }

  /** What changed in one skill between two observed digests. Metadata only. */
  diff(id: string, from: string, to: string) {
    if (this.isHidden(id)) return null;
    const load = (digest: string) => {
      const version = this.registry.versions.get(id)?.find((item) => item.digest === digest);
      if (!version) return null;
      const observation = this.registry.observations.get(version.observations[0]) as Observation;
      return { observation, module: observation.scan.modules.find((item) => item.id === id) as ModuleRecord };
    };
    const before = load(from);
    const after = load(to);
    if (!before || !after) return null;
    const files = (module: ModuleRecord) => new Map([...module.files, ...module.sharedFiles].map((file) => [file.path, file.sha256]));
    const mentions = (side: NonNullable<ReturnType<typeof load>>) =>
      side.observation.scan.dependencies.filter((edge) => edge.from === id).map((edge) => `${edge.relation} ${edge.targetName} (${edge.status})`);
    return {
      id,
      generation: this.generation,
      from: { digest: from, revision: revisionOf(before.observation) },
      to: { digest: to, revision: revisionOf(after.observation) },
      files: diffMaps(files(before.module), files(after.module)),
      dependencies: diffLists(mentions(before), mentions(after)),
      capabilityHints: diffLists(before.module.capabilityHints.map((hint) => hint.capability), after.module.capabilityHints.map((hint) => hint.capability)),
      executables: diffLists(before.module.executables, after.module.executables),
    };
  }

  /** The observation that each source is shown from. It is partial when no complete scan was recorded. */
  shown(): readonly Observation[] {
    return this.displayObservations();
  }

  sources() {
    return this.sourceStates().map((source) => {
      const observations = [...this.registry.observations.values()].filter((item) => item.scan.source.id === source.id);
      const channels = [...new Set(observations.map((item) => item.channel).filter((item): item is string => item !== null))].sort(compareStrings);
      return {
        id: source.id,
        alias: source.alias,
        url: source.url,
        observations: observations.map(revisionOf),
        channels: channels.map((channel) => {
          const pointer = this.registry.pointers.get(channel);
          return { channel, current: pointer ? revisionOf(this.registry.observations.get(pointer.observation) as Observation) : null };
        }),
      };
    });
  }

  changes(cursor: number, limit: number): { events: ChangeEvent[]; nextCursor: number; generation: number } {
    const start = Math.max(0, Math.floor(cursor));
    const events = this.registry.events.slice(start, start + Math.min(Math.max(limit, 1), 500));
    return { events, nextCursor: start + events.length, generation: this.generation };
  }

  reviewFor(module: string, digest: string | null): ReviewRecord | null {
    if (!digest) return null;
    const matches = [...this.registry.reviews.values()].filter((review) => review.module === module && review.digest === digest);
    return matches.length > 0 ? matches[matches.length - 1] : null;
  }

  /** The evidence recorded for this skill at the scan's commit, or null. */
  private license(module: ModuleRecord, scan: ScanResult) {
    const found = this.registry.licenseOf(module, scan.revision.commit);
    if (!found) return null;
    const { status, licenses, declarations } = found.skill;
    return { status, licenses, declarations, files: found.files.map(({ path, kind, spdx, unread }) => ({ path, kind, spdx, unread })), report: found.report };
  }

  // ---- Internals ------------------------------------------------------------

  private sourceStates() {
    return [...this.registry.sources.values()].filter((source) => !this.registry.withdrawn.has(source.id));
  }

  /** Module ids start with their source id. */
  private isHidden(id: string): boolean {
    return this.registry.withdrawn.has(id.split(':', 2).join(':'));
  }

  /** The observation each source is shown from: its primary channel's current pointer. */
  private primaryPointer(sourceId: string): Observation | null {
    const channels = [`${sourceId}#releases`];
    const source = this.registry.sources.get(sourceId);
    if (source?.defaultBranch) channels.push(`${sourceId}#branch:${source.defaultBranch}`);
    for (const [channel] of this.registry.pointers) if (channel.startsWith(`${sourceId}#`)) channels.push(channel);
    for (const channel of channels) {
      const pointer = this.registry.pointers.get(channel);
      if (pointer) return this.registry.observations.get(pointer.observation) as Observation;
    }
    return null;
  }

  private displayObservations(): Observation[] {
    const out: Observation[] = [];
    for (const source of this.sourceStates()) {
      const primary = this.primaryPointer(source.id) ?? this.latestObservation(source.id);
      if (primary) out.push(primary);
    }
    return out;
  }

  private latestObservation(sourceId: string, moduleId?: string): Observation | null {
    let best: Observation | null = null;
    for (const observation of this.registry.observations.values()) {
      if (observation.scan.source.id !== sourceId) continue;
      if (moduleId && !observation.scan.modules.some((module) => module.id === moduleId)) continue;
      if (!best || observation.seq > best.seq) best = observation;
    }
    return best;
  }

  /** One entry per skill ever observed. Partial or stale scans never hide an entry. */
  private entries(): Entry[] {
    if (this.entryCache?.generation !== this.generation) this.entryCache = { generation: this.generation, entries: this.buildEntries() };
    return this.entryCache.entries;
  }

  /** Lowercase search fields for everything shown, rebuilt when the ledger grows. */
  private index(): Index {
    if (this.indexCache?.generation !== this.generation) {
      const skills = this.entries().map((entry): SkillItem => {
        const { module, observation } = entry;
        const pack = packOf(observation.scan, module);
        return { kind: 'skill', id: module.id, entry, observation, pack, score: 0, ...fields(module.name, module.description ?? '', pack?.name ?? '', observation.scan.source.alias) };
      });
      const packs = this.displayObservations().flatMap((observation) => observation.scan.packages
        .filter((pack) => pack.kind === 'pack')
        .map((pack): PackItem => ({ kind: 'pack', id: pack.id, observation, pack, ...fields(pack.name, '', '', observation.scan.source.alias) })));
      const all = [...skills, ...packs].sort((a, b) => compareStrings(a.name, b.name) || compareStrings(a.id, b.id));
      this.indexCache = { generation: this.generation, index: { skills, packs, all } };
    }
    return this.indexCache.index;
  }

  private buildEntries(): Entry[] {
    const entries: Entry[] = [];
    const seen = new Set<string>();
    for (const source of this.sourceStates()) {
      const primary = this.primaryPointer(source.id);
      if (primary) {
        for (const module of primary.scan.modules) {
          seen.add(module.id);
          entries.push({ module, observation: primary, state: 'current', stateNote: 'Shown from the current pointer of its channel.' });
        }
      }
    }
    const others = [...this.registry.observations.values()].filter((item) => !this.registry.withdrawn.has(item.scan.source.id)).sort((a, b) => b.seq - a.seq);
    for (const observation of others) {
      for (const module of observation.scan.modules) {
        if (seen.has(module.id)) continue;
        seen.add(module.id);
        const removed = this.registry.removed.has(module.id);
        entries.push({
          module,
          observation,
          state: removed ? 'removed-upstream' : 'not-current',
          stateNote: removed
            ? 'A complete scan of the current revision no longer contains this skill. Its last version stays browsable.'
            : 'Only seen in a scan that is not current (partial, commit-pinned, or held). Shown from the latest such scan.',
        });
      }
    }
    return entries;
  }

  private currentDigest(id: string): string | null {
    const entry = this.entries().find((item) => item.module.id === id);
    return entry && entry.state === 'current' ? entry.module.digest : null;
  }

  private plan(observation: Observation, moduleId: string): SelectionPlan {
    const key = `${observation.id} ${moduleId}`;
    let plan = this.plans.get(key);
    if (!plan) {
      plan = planSelection(observation.scan, [moduleId]);
      this.plans.set(key, plan);
    }
    return plan;
  }

  private skillHit(entry: Entry, score: number): SkillHit {
    const scan = entry.observation.scan;
    const pack = packOf(scan, entry.module);
    const dependency = summarizePlan(scan, entry.module, this.plan(entry.observation, entry.module.id));
    return {
      kind: 'skill',
      id: entry.module.id,
      name: entry.module.name,
      description: entry.module.description,
      source: sourceOf(scan),
      pack: pack ? { id: pack.id, name: pack.name } : null,
      installUnit: pack ? 'part of a pack' : 'individual skill',
      revision: revisionOf(entry.observation),
      digest: entry.module.digest,
      versionState: entry.state,
      dependency: { status: dependency.status, summary: dependency.summary },
      license: summarizeLicense(this.license(entry.module, scan)),
      review: summarizeReview(this.reviewFor(entry.module.id, entry.module.digest)),
      score: round(score),
    };
  }

  private packHit(observation: Observation, pack: PackageRecord, names: string[], score: number): PackHit {
    const scan = observation.scan;
    const counts: Record<DependencyStatus, number> = { standalone: 0, 'needs-siblings': 0, 'needs-review': 0, blocked: 0 };
    const byId = new Map(scan.modules.map((module) => [module.id, module]));
    for (const moduleId of pack.modules) {
      const module = byId.get(moduleId);
      if (module) counts[summarizePlan(scan, module, this.plan(observation, moduleId)).status] += 1;
    }
    return {
      kind: 'pack',
      id: pack.id,
      name: pack.name,
      source: sourceOf(scan),
      revision: revisionOf(observation),
      skills: pack.modules.length,
      matchedSkills: [...names].sort(compareStrings),
      nativePlugins: scan.distribution.filter((item) => item.package === pack.id && item.target === 'native-plugin').map((item) => item.host ?? 'portable (Agent Plugin)'),
      dependencyCounts: counts,
      score: round(score),
    };
  }
}

// ---------------------------------------------------------------------------

export function summarizePlan(scan: ScanResult, module: ModuleRecord, plan: SelectionPlan): DependencySummary {
  const byId = new Map(scan.modules.map((item) => [item.id, item]));
  const edges = new Map(scan.dependencies.map((edge) => [edge.id, edge]));
  const requiredSiblings = plan.modules
    .filter((item) => item.id !== module.id)
    .map((item) => ({ id: item.id, name: byId.get(item.id)?.name ?? item.id, reason: item.reason }));
  const unresolved = plan.unresolved.map((key) => explainUnresolved(key, edges.get(key)));
  const blockers = plan.blockers.map((item) => ({ code: item.code, message: item.message }));
  let status: DependencyStatus;
  let summary: string;
  if (plan.status === 'blocked') {
    status = 'blocked';
    summary = `Blocked: ${blockers.map((item) => item.message).join(' ')}`;
  } else if (plan.status === 'needs-review') {
    status = 'needs-review';
    const targets = [...new Set(unresolved.map((item) => item.target))];
    summary = `Needs review: ${targets.length} unresolved reference${targets.length === 1 ? '' : 's'} (${targets.join(', ')}). Browsable, not installable as a slice yet.`;
  } else if (requiredSiblings.length > 0) {
    status = 'needs-siblings';
    summary = `Installs with ${requiredSiblings.length} reviewed sibling${requiredSiblings.length === 1 ? '' : 's'}: ${requiredSiblings.map((item) => item.name).join(', ')}.`;
  } else {
    status = 'standalone';
    summary = 'Standalone: every file and reference is accounted for at this commit.';
  }
  return { status, summary, requiredSiblings, unresolved, blockers };
}

function explainUnresolved(key: string, edge: DependencyRecord | undefined) {
  if (!edge) {
    const gap = key.split(':').slice(-2).join(':');
    return { target: gap, explanation: `A linked file could not be verified (${gap}). The closure is incomplete until it is.`, evidence: [] };
  }
  const where = edge.evidence[0];
  const found =
    edge.targetFound === false
      ? 'No skill with that name exists at this commit.'
      : edge.targetFound === null
        ? 'The tree was partial, so the target could not be checked.'
        : 'The target exists at this commit.';
  const basis =
    edge.basis === 'recipe'
      ? `A reviewed recipe declares this ${edge.relation} edge but it is ${edge.status}.`
      : 'The scanner saw this mention, but no reviewed recipe says whether it is required.';
  return {
    target: edge.targetName,
    explanation: `${where ? `Mentions "${edge.targetName}" at ${where.path} line ${where.line}. ` : ''}${found} ${basis}`,
    evidence: edge.evidence.slice(0, 3),
  };
}

function packOf(scan: ScanResult, module: ModuleRecord): PackageRecord | null {
  const pack = scan.packages.find((item) => item.id === module.package);
  return pack && pack.kind === 'pack' ? pack : null;
}

function hostsOf(scan: ScanResult, packageId: string): string[] {
  return scan.distribution.flatMap((item) => (item.package === packageId && item.target === 'native-plugin' && item.host ? [item.host] : []));
}

function diffLists(before: string[], after: string[]): { added: string[]; removed: string[] } {
  const minus = (a: string[], b: string[]) => [...new Set(a)].filter((item) => !b.includes(item)).sort(compareStrings);
  return { added: minus(after, before), removed: minus(before, after) };
}

function diffMaps(before: Map<string, string | null>, after: Map<string, string | null>) {
  const changed = [...after.keys()].filter((key) => before.has(key) && before.get(key) !== after.get(key)).sort(compareStrings);
  return { ...diffLists([...before.keys()], [...after.keys()]), changed };
}

function sourceOf(scan: ScanResult): SourceSummary {
  return { id: scan.source.id, alias: scan.source.alias, url: scan.source.url };
}

function revisionOf(observation: Observation): RevisionSummary {
  const revision = observation.scan.revision;
  return {
    observation: observation.id,
    ref: revision.qualifiedRef ?? revision.requestedRef,
    refKind: revision.refKind,
    commit: revision.commit,
    committedAt: revision.committedAt,
    coverage: observation.scan.coverage.state,
  };
}

function summarizeReview(review: ReviewRecord | null): ReviewSummary | null {
  return review ? { decision: review.decision, reviewedBy: review.reviewedBy, distribution: review.distribution, notes: review.notes } : null;
}

function summarizeLicense(license: NonNullable<LicenseSummary> | null): LicenseSummary {
  return license ? { status: license.status, licenses: license.licenses } : null;
}

/** Unclear or missing evidence never counts as a named license. */
function matchesFilters(hit: SkillHit, options: SearchOptions): boolean {
  if (options.dependency && hit.dependency.status !== options.dependency) return false;
  if (options.licenseStatus && (hit.license?.status ?? 'not-recorded') !== options.licenseStatus) return false;
  if (!options.license) return true;
  return (hit.license?.status === 'consistent' || hit.license?.status === 'declared-only') && hit.license.licenses[0] === options.license;
}

const SUFFIXES = ['ging', 'ing', 'ers', 'ed', 'es', 's'];

/** Lowercase terms with light suffix stripping, so "debugging" also matches "debug". */
export function tokenize(query: string): string[] {
  const terms = new Set<string>();
  for (const raw of query.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2) continue;
    let term = raw;
    for (const suffix of SUFFIXES) {
      if (term.length - suffix.length >= 4 && term.endsWith(suffix)) {
        term = term.slice(0, -suffix.length);
        break;
      }
    }
    terms.add(term);
  }
  return [...terms];
}

function fields(name: string, description: string, pack: string, source: string): SearchFields {
  const lowerName = name.toLowerCase();
  return { name, lowerName, nameParts: lowerName.split(/[^a-z0-9]+/), description: description.toLowerCase(), packName: pack.toLowerCase(), sourceName: source.toLowerCase() };
}

function scoreFields(terms: string[], item: SearchFields): number {
  let total = 0;
  for (const term of terms) {
    let score = 0;
    if (item.lowerName.includes(term)) score = item.lowerName === term || item.nameParts.includes(term) ? WEIGHTS.nameExact : WEIGHTS.name;
    if (item.description.includes(term)) score += WEIGHTS.description;
    if (item.packName.includes(term)) score += WEIGHTS.pack;
    if (item.sourceName.includes(term)) score += WEIGHTS.source;
    if (score === 0) return 0; // every term must match somewhere
    total += score;
  }
  return total;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
