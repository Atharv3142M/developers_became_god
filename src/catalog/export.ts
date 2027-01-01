// Builds the public catalog snapshot from a registry. Everything comes from the
// read model that the local catalog and the API use. Nothing is fetched here.

import { publicSentence, publicTarget } from './public-text.ts';
import { CatalogQuery } from '../registry/query.ts';
import type { Observation, Registry } from '../registry/store.ts';
import type { ChangeEvent } from '../registry/types.ts';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { parseRepository } from '../scanner/input.ts';
import type { ModuleRecord } from '../scanner/types.ts';
import type { SecurityReport } from '../security/types.ts';
import { groupBySkill, type Identity, securityFor } from './security.ts';
import { clip } from './text.ts';
import { topicsOf } from './topics.ts';
import {
  CATALOG_SCHEMA_VERSION,
  type Catalog,
  type CatalogChange,
  type CatalogHost,
  type CatalogPack,
  type CatalogRevision,
  type CatalogSkill,
  type CatalogSource,
  type CatalogVersion,
} from './types.ts';
import { checkedOf, countsOf, LIMITS, validateCatalog } from './validate.ts';

/** What the registry does not hold about a source. */
export interface SourceCheck {
  /** When someone last asked where the tracked ref points. */
  checkedAt: string;
  /** Stars seen at that same time, or null. */
  stars?: number | null;
  /** How old the check may be before the source counts as stale, in milliseconds. */
  target?: number;
}

export interface ExportOptions {
  data?: Catalog['data'];
  /** By source id. A source without an entry has unknown freshness. */
  checks?: ReadonlyMap<string, SourceCheck>;
  security?: readonly SecurityReport[];
  /** The configuration each provider runs with for a listing. Required when there are reports for it. */
  currentFor?: (skill: {
    digest: string | null;
    closureDigest: string | null;
  }) => ReadonlyMap<string, Identity> | undefined;
  /** Skills that must not be listed, by registry id. */
  omit?: ReadonlySet<string>;
  /** The time that freshness is judged at, in milliseconds. Without it nothing is called fresh. */
  asOf?: number | null;
}

const DAY = 24 * 3_600_000;
export const DEFAULT_TARGET = 3 * DAY;
const HOSTS: CatalogHost['host'][] = ['claude-code', 'codex'];

type Detail = NonNullable<ReturnType<CatalogQuery['skill']>>;

export function exportCatalog(registry: Registry, options: ExportOptions = {}): Catalog {
  if ((options.security?.length ?? 0) > 0 && options.currentFor === undefined) {
    throw new ScanError(
      'invalid-input',
      'Security reports need the current configuration of each provider (currentFor).',
    );
  }
  const query = new CatalogQuery(registry);
  const omit = options.omit ?? new Set<string>();
  const shown = query.shown();
  const revisions = new Map<string, CatalogRevision>();
  const revisionOf = (observation: Observation): CatalogRevision => {
    let revision = revisions.get(observation.id);
    if (!revision) {
      revision = describeRevision(observation);
      revisions.set(observation.id, revision);
    }
    return revision;
  };
  const observationOf = (id: string) => registry.observations.get(id) as Observation;

  const aliases = new Map(
    shown.map((observation) => {
      const { id } = observation.scan.source;
      const { owner, name } = parseRepository((registry.sources.get(id) as { alias: string }).alias);
      return [id, `${owner}/${name}`];
    }),
  );
  const sourceSlugs = uniqueSlugs(
    [...aliases].map(([id, alias]) => ({ id, wanted: alias.toLowerCase(), fallback: null })),
  );

  const listed = query.allSkills().filter((hit) => !omit.has(hit.id));
  const listedIds = new Set(listed.map((hit) => hit.id));
  const packIds = new Set(
    shown.flatMap((observation) =>
      observation.scan.packages
        .filter((pack) => pack.kind === 'pack' && pack.modules.some((id) => listedIds.has(id)))
        .map((pack) => pack.id),
    ),
  );
  const membersOf = new Map(
    shown.flatMap((observation) => observation.scan.packages.map((pack) => [pack.id, new Set(pack.modules)] as const)),
  );
  const reports = groupBySkill(options.security ?? []);

  const names = listed.map((hit) => {
    const path = pathOf(hit.id, hit.source.id);
    const base = sourceSlugs.get(hit.source.id) as string;
    return { id: hit.id, wanted: `${base}/${segment(hit.name)}`, fallback: folderSlug(base, path) };
  });
  const skillSlugs = uniqueSlugs(names);

  const skills = listed
    .map((hit): CatalogSkill => {
      const detail = query.skill(hit.id) as Detail;
      const observation = observationOf(detail.revision.observation);
      const revision = revisionOf(observation);
      const { scan } = observation;
      const alias = aliases.get(hit.source.id) as string;
      const module = scan.modules.find((item) => item.id === hit.id) as ModuleRecord;
      const recipe =
        scan.recipe && scan.dependencies.some((edge) => edge.from === hit.id && edge.basis === 'recipe')
          ? scan.recipe
          : null;
      const security = securityFor(
        detail,
        reports.get(hit.id) ?? [],
        options.asOf ?? 0,
        options.currentFor?.(detail) ?? new Map(),
      );
      const review = detail.review && {
        decision: detail.review.decision,
        reviewedBy: clip(detail.review.reviewedBy, LIMITS.name) || 'not named',
        notes: clip(String(detail.review.notes ?? ''), LIMITS.text),
      };
      return {
        id: clip(hit.id, LIMITS.id),
        slug: skillSlugs.get(hit.id) as string,
        name: clip(hit.name, LIMITS.name) || 'unnamed',
        description: detail.description === null ? null : clip(detail.description, LIMITS.text) || null,
        source: hit.source.id,
        path: clip(detail.path, LIMITS.path),
        sourceUrl: `https://github.com/${alias}/tree/${revision.commit}${
          detail.path === ''
            ? ''
            : `/${detail.path
                .replace(/\p{Surrogate}/gu, '\ufffd')
                .split('/')
                .map(encodeURIComponent)
                .join('/')}`
        }`,
        pack:
          detail.pack && packIds.has(detail.pack.id) && membersOf.get(detail.pack.id)?.has(hit.id)
            ? clip(detail.pack.id, LIMITS.id)
            : null,
        topics: topicsOf(detail.name, detail.description),
        revision,
        versionState: detail.versionState,
        digest: detail.digest,
        closureDigest: detail.closureDigest,
        files: detail.files.map((file) => ({
          path: clip(file.path, LIMITS.path),
          size: file.size,
          sha256: file.sha256,
          executable: file.executable,
        })),
        supportingFiles: detail.supportingFiles
          .filter((file) => file.owner !== 'this skill')
          .map((file) => ({ path: clip(file.path, LIMITS.path), size: file.size, sha256: file.sha256 })),
        dependency: {
          status: detail.dependency.status,
          requires: detail.dependency.requiredSiblings
            .filter((item) => listedIds.has(item.id))
            .map((item) => ({
              skill: clip(item.id, LIMITS.id),
              name: clip(item.name, LIMITS.name),
              reason: clip(item.reason, LIMITS.text),
            })),
          unresolved: detail.dependency.unresolved.map((item) => ({
            target: publicTarget(item.target),
            explanation: publicSentence(clip(item.explanation, LIMITS.text)),
            at: item.evidence[0]
              ? { path: clip(item.evidence[0].path, LIMITS.path), line: item.evidence[0].line }
              : null,
          })),
          blockers: detail.dependency.blockers.map((item) => ({
            code: item.code,
            message: publicSentence(clip(item.message, LIMITS.text)),
          })),
          conflicts: sorted(
            scan.dependencies
              .filter(
                (edge) =>
                  edge.relation === 'conflicts' &&
                  edge.basis === 'recipe' &&
                  edge.to !== null &&
                  (edge.from === hit.id || edge.to === hit.id),
              )
              .map((edge) => (edge.from === hit.id ? (edge.to as string) : edge.from))
              .filter((id) => listedIds.has(id))
              .map((id) => clip(id, LIMITS.id)),
          ),
          recipe: recipe && { id: clip(recipe.id, LIMITS.name), reviewedBy: clip(recipe.reviewedBy, LIMITS.name) },
        },
        license: detail.license && {
          status: detail.license.status,
          licenses: detail.license.licenses,
          files: detail.license.files.map((file) => clip(file.path, LIMITS.path)),
        },
        scripts: sorted(detail.scripts.map((path) => clip(path, LIMITS.path))),
        capabilities: {
          mentioned: detail.capabilityHints.map((hint) => clip(hint.capability, LIMITS.name)),
          declared: module.capabilities.map((name) => clip(name, LIMITS.name)),
        },
        // A plugin manifest says what a publisher ships. No test of a host is recorded yet.
        hosts: HOSTS.map((host) => ({
          host,
          evidence: 'untested',
          tested: null,
          nativePlugin: detail.installTargets.some(
            (target) => target.target === 'native-plugin' && target.host === host,
          ),
        })),
        security,
        review,
        attention: attentionFor(detail, revision, {
          rejected: review?.decision === 'rejected',
          blocked: security.some((item) => item.decision === 'blocked'),
          unlisted: detail.dependency.requiredSiblings
            .filter((item) => !listedIds.has(item.id))
            .map((item) => item.name),
        }),
        versions: versionsOf(query, detail, (id) => revisionOf(observationOf(id))),
      };
    })
    .sort((a, b) => compareStrings(a.slug, b.slug));

  const packs = packsOf(shown, revisionOf, new Map(skills.map((skill) => [skill.id, skill])), sourceSlugs, packIds);
  const sources = shown
    .map((observation): CatalogSource => {
      const { id } = observation.scan.source;
      const alias = aliases.get(id) as string;
      const check = options.checks?.get(id) ?? null;
      return {
        id,
        alias,
        url: `https://github.com/${alias}`,
        slug: sourceSlugs.get(id) as string,
        stars: check?.stars ?? null,
        tracks: clip(observation.channel?.slice(id.length + 1) ?? 'commit', 300),
        revision: revisionOf(observation),
        checkedAt: check?.checkedAt ?? null,
        freshness: freshnessOf(registry, observation, check, options.asOf ?? null),
        skills: skills.filter((skill) => skill.source === id).length,
        packs: packs.filter((pack) => pack.source === id).length,
      };
    })
    .filter((source) => source.skills > 0 || omit.size === 0)
    .sort((a, b) => compareStrings(a.slug, b.slug));

  const content = { sources, skills, packs };
  return validateCatalog({
    schemaVersion: CATALOG_SCHEMA_VERSION,
    data: options.data ?? 'registry',
    checked: checkedOf(content),
    counts: countsOf(content),
    ...content,
    changes: changesOf(registry, new Set(sources.map((source) => source.id)), listedIds),
  });
}

function describeRevision(observation: Observation): CatalogRevision {
  const { revision, coverage } = observation.scan;
  return {
    ref: clip(revision.qualifiedRef ?? revision.requestedRef, 300),
    refKind: revision.refKind,
    commit: revision.commit,
    committedAt: utc(revision.committedAt),
    coverage: coverage.state,
    gaps:
      coverage.state === 'complete'
        ? []
        : coverage.gaps.length === 0
          ? ['The scan did not say what it left out.']
          : coverage.gaps.map((gap) =>
              clip(gap.path === null ? gap.message : `${gap.path}: ${gap.message}`, LIMITS.text),
            ),
  };
}

function utc(time: string | null): string | null {
  const value = time === null ? NaN : Date.parse(time);
  return Number.isNaN(value) ? null : new Date(value).toISOString().replace('.000Z', 'Z');
}

/** Fresh needs a complete current scan, a recent check, and nothing newer that was held back. */
function freshnessOf(
  registry: Registry,
  observation: Observation,
  check: SourceCheck | null,
  asOf: number | null,
): CatalogSource['freshness'] {
  if (check === null || asOf === null) return 'unknown';
  if (observation.scan.coverage.state !== 'complete') return 'stale';
  const last = registry.events.findLast(
    (event) =>
      (event.type === 'pointer-advanced' || event.type === 'pointer-held') && event.channel === observation.channel,
  );
  if (last?.type === 'pointer-held' && last.candidate.commit !== observation.scan.revision.commit) return 'stale';
  return asOf - Date.parse(check.checkedAt) <= (check.target ?? DEFAULT_TARGET) ? 'fresh' : 'stale';
}

function attentionFor(
  detail: Detail,
  revision: CatalogRevision,
  known: { rejected: boolean; blocked: boolean; unlisted: string[] },
): string[] {
  const reasons = new Set<string>();
  if (detail.versionState === 'removed-upstream')
    reasons.add('The publisher removed this skill. This is its last version that DBG saw.');
  else if (revision.coverage === 'partial')
    reasons.add('DBG could not read all of the source at this commit, so something may be missing.');
  else if (detail.versionState === 'not-current') reasons.add('This version is not the current one of its source.');
  if (known.rejected) reasons.add('A reviewer rejected this version.');
  if (known.blocked) reasons.add('A security check has a finding that stops an install.');
  for (const name of known.unlisted) reasons.add(`It needs the skill "${name}", which this catalog leaves out.`);
  for (const item of detail.dependency.blockers) reasons.add(item.message);
  for (const item of detail.dependency.unresolved) reasons.add(item.explanation);
  const list = [...new Set([...reasons].map((item) => publicSentence(clip(item, LIMITS.text))))];
  return list.length <= LIMITS.attention
    ? list
    : [...list.slice(0, LIMITS.attention - 1), `There are ${list.length - LIMITS.attention + 1} more open points.`];
}

function versionsOf(
  query: CatalogQuery,
  detail: Detail,
  revisionOf: (observation: string) => CatalogRevision,
): CatalogVersion[] {
  const versions = detail.versions ?? [];
  const paths = (items: string[]) => sorted(items.map((item) => clip(item, LIMITS.path)));
  const both = (lists: { added: string[]; removed: string[] }) => ({
    added: paths(lists.added),
    removed: paths(lists.removed),
  });
  return versions.map((version, position) => {
    const diff = position === 0 ? null : query.diff(detail.id, versions[position - 1].digest, version.digest);
    return {
      digest: version.digest,
      revision: revisionOf(version.firstSeen.observation),
      current: version.current,
      changes: diff && {
        files: { ...both(diff.files), changed: paths(diff.files.changed) },
        dependencies: both(diff.dependencies),
        capabilities: both(diff.capabilityHints),
        scripts: both(diff.executables),
      },
    };
  });
}

function packsOf(
  shown: readonly Observation[],
  revisionOf: (observation: Observation) => CatalogRevision,
  skills: ReadonlyMap<string, CatalogSkill>,
  sourceSlugs: ReadonlyMap<string, string>,
  packIds: ReadonlySet<string>,
): CatalogPack[] {
  const all = shown.flatMap((observation) =>
    observation.scan.packages.filter((pack) => packIds.has(pack.id)).map((pack) => ({ observation, pack })),
  );
  const slugs = uniqueSlugs(
    all.map(({ observation, pack }) => {
      const base = sourceSlugs.get(observation.scan.source.id) as string;
      return { id: pack.id, wanted: `${base}/${segment(pack.name)}`, fallback: folderSlug(base, pack.path) };
    }),
  );
  return all
    .map(({ observation, pack }): CatalogPack => {
      const { scan } = observation;
      const members = pack.modules
        .map((id) => skills.get(clip(id, LIMITS.id)))
        .filter((skill): skill is CatalogSkill => skill !== undefined);
      const inside = new Set(members.map((skill) => skill.id));
      const native = scan.distribution.filter((item) => item.package === pack.id && item.target === 'native-plugin');
      const dependencyCounts: CatalogPack['dependencyCounts'] = {
        standalone: 0,
        'needs-siblings': 0,
        'needs-review': 0,
        blocked: 0,
      };
      for (const skill of members) dependencyCounts[skill.dependency.status] += 1;
      return {
        id: clip(pack.id, LIMITS.id),
        slug: slugs.get(pack.id) as string,
        name: clip(pack.name, LIMITS.name) || 'unnamed',
        version: pack.version === null ? null : clip(pack.version, LIMITS.text) || null,
        source: scan.source.id,
        revision: revisionOf(observation),
        skills: sorted(members.map((skill) => skill.id)),
        nativePlugins: sorted(native.map((item) => clip(item.host ?? 'portable', 100))),
        nativeOnly: {
          hooks: sorted(native.flatMap((item) => item.components.hooks).map((path) => clip(path, LIMITS.path))),
          mcpServers: native.some((item) => item.components.mcpServers),
          commands: native.some((item) => item.components.commands),
          agents: native.some((item) => item.components.agents),
        },
        dependencyCounts,
        // A plain mention is not a relation. It stays with its skill as an unresolved point.
        relations: scan.dependencies.flatMap((edge) => {
          const from = clip(edge.from, LIMITS.id);
          const to = edge.to === null ? null : clip(edge.to, LIMITS.id);
          if (
            edge.relation === 'references' ||
            edge.status !== 'resolved' ||
            to === null ||
            !inside.has(from) ||
            !inside.has(to)
          )
            return [];
          return [{ from, to, relation: edge.relation, basis: edge.basis }];
        }),
      };
    })
    .sort((a, b) => compareStrings(a.slug, b.slug));
}

/** The ledger records no times, so `at` stays null. */
function changesOf(registry: Registry, sources: ReadonlySet<string>, skills: ReadonlySet<string>): CatalogChange[] {
  const out: CatalogChange[] = [];
  for (let position = registry.events.length - 1; position >= 0 && out.length < LIMITS.changes; position -= 1)
    out.push(...changesFrom(registry.events[position], registry, sources, skills));
  return out.slice(0, LIMITS.changes);
}

function changesFrom(
  event: ChangeEvent,
  registry: Registry,
  sources: ReadonlySet<string>,
  listed: ReadonlySet<string>,
): CatalogChange[] {
  if (event.type === 'source-withdrawn') {
    if (!registry.withdrawn.has(event.source)) return [];
    return [
      {
        seq: event.seq,
        type: 'withdrawn',
        source: event.source,
        skills: [],
        commit: null,
        at: null,
        message: 'A source was withdrawn from the catalog.',
      },
    ];
  }
  const change = (
    type: CatalogChange['type'],
    source: string,
    ids: string[],
    commit: string | null,
    message: string,
  ): CatalogChange[] => {
    const known = ids.filter((id) => listed.has(id));
    if (!sources.has(source) || (ids.length > 0 && known.length === 0)) return [];
    return [
      {
        seq: event.seq,
        type,
        source,
        skills: sorted(known.map((id) => clip(id, LIMITS.id))).slice(0, LIMITS.changeSkills),
        commit,
        at: null,
        message: clip(message, LIMITS.text),
      },
    ];
  };
  const some = (ids: string[], verb: string) => {
    const amount = ids.filter((id) => listed.has(id)).length;
    return `${amount} skill${amount === 1 ? '' : 's'} ${verb}.`;
  };
  switch (event.type) {
    case 'source-added':
      return change('source-added', event.source, [], null, 'A source was added to the catalog.');
    case 'pointer-advanced': {
      const { added, changed, removed } = event.modules;
      return [
        ...(changed.length > 0
          ? change('version-changed', event.source, changed, event.to.commit, some(changed, 'changed'))
          : []),
        ...(added.length > 0 ? change('skill-added', event.source, added, event.to.commit, some(added, 'added')) : []),
        ...(removed.length > 0
          ? change('skill-removed', event.source, removed, event.to.commit, some(removed, 'removed'))
          : []),
      ];
    }
    case 'pointer-held':
      return change('held', event.source, [], event.candidate.commit, event.message);
    case 'review-recorded':
      return change(
        'reviewed',
        event.module.split(':', 2).join(':'),
        [event.module],
        null,
        event.decision === 'rejected'
          ? 'A reviewer rejected one version of this skill.'
          : 'A reviewer approved one version of this skill.',
      );
    default:
      return [];
  }
}

function pathOf(id: string, source: string): string {
  const path = id.slice(source.length + 1);
  return path === '.' ? '' : path;
}

const MAX_SEGMENT = 100;
const MAX_DEPTH = 40;

/** The folder path as an address, or null when it is the root or too deep for one. */
function folderSlug(base: string, path: string): string | null {
  const parts = path.split('/');
  return path === '' || parts.length > MAX_DEPTH ? null : `${base}/${parts.map(segment).join('/')}`;
}

/** A part of a URL and of a file name on every system. */
function segment(text: string): string {
  const plain = text
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return plain === '' || plain.length > MAX_SEGMENT
    ? `${plain.slice(0, MAX_SEGMENT)}-${sha256Hex(text).slice(0, 8)}`.replace(/^-/, 'x-')
    : plain;
}

/** Everyone gets the wanted slug if it is theirs alone, then the fallback, then the wanted one with a part of the id's hash. */
function uniqueSlugs(items: Array<{ id: string; wanted: string; fallback: string | null }>): Map<string, string> {
  const count = (values: string[]) => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
    return counts;
  };
  const wanted = count(items.map((item) => item.wanted));
  const first = items.map((item) => (wanted.get(item.wanted) === 1 ? item.wanted : (item.fallback ?? item.wanted)));
  const taken = count(first);
  const slugs = new Map(
    items.map((item, position) => [
      item.id,
      taken.get(first[position]) === 1 ? first[position] : `${item.wanted}-${sha256Hex(item.id).slice(0, 12)}`,
    ]),
  );
  if (new Set(slugs.values()).size !== items.length)
    throw new ScanError('conflict', 'Two entries of the catalog would share an address.');
  return slugs;
}

function sorted(items: string[]): string[] {
  return [...new Set(items)].sort(compareStrings);
}
