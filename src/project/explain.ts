// Pack Doctor (`dbg.explain/v1`, see docs/pack-doctor.md): what a skill needs
// from its pack and why, and whether it can be installed without the rest of
// it. The answer comes from the planner itself, so `plan` never disagrees.
// Nothing is written and nothing from the repository runs.

import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { remembering } from '../scanner/license.ts';
import { scanRepository } from '../scanner/scan.ts';
import type { DependencyRecord, DistributionRecord, Evidence, ModuleRecord, Recipe, ScanResult, SourceProvider } from '../scanner/types.ts';
import type { TrustState } from '../trust/store.ts';
import type { ContentStore } from './content.ts';
import { licenseText, resolveSource } from './plan.ts';
import { revokedSkills } from './revoked.ts';
import { LOCK_SCHEMA_VERSION, type LockLicense, type Problem, type ProjectLock } from './types.ts';

export const EXPLAIN_SCHEMA_VERSION = 'dbg.explain/v1';

export type LinkKind = 'requires' | 'recommends' | 'conflicts' | 'unreviewed';

export interface SkillLink {
  /** Skill ids. `to` is null when no such skill is at this commit. */
  from: string;
  to: string | null;
  name: string;
  /** `unreviewed`: the text mentions it, and nobody has said whether it is needed. */
  kind: LinkKind;
  state: DependencyRecord['status'];
  /** The recipe's reason. */
  note: string | null;
  /** Lines of the skill that mention the other one. */
  evidence: Evidence[];
}

export interface ExplainedSkill {
  id: string;
  name: string;
  path: string;
  digest: string | null;
  /** False when it only comes along because another skill requires it. */
  requested: boolean;
  requiredBy: string[];
  /** Host features that a reviewed recipe says it needs. */
  needsFromHost: string[];
  /** Host features that its text mentions. Nobody checked whether it needs them. */
  mentionsFromHost: string[];
  /** What it does beyond giving instructions. A project has to allow this. */
  privileges: string[];
  license: LockLicense | null;
}

export interface NativePlugin {
  host: string | null;
  manifest: string;
  skills: number;
  hooks: Array<{ path: string; scope: string | null }>;
  mcpServers: boolean;
  commands: boolean;
  agents: boolean;
}

export interface Explanation {
  schemaVersion: typeof EXPLAIN_SCHEMA_VERSION;
  source: ScanResult['source'];
  revision: ScanResult['revision'];
  recipe: ScanResult['recipe'];
  coverage: ScanResult['coverage']['state'];
  /**
   * `installable`: nothing in the pack stands in the way.
   * `needs-consent`: the same, once the project allows what the skills do.
   * `needs-review`: only unreviewed links stand in the way.
   * `native-only`: its files can't be installed apart from the pack, and the pack has a plugin.
   * `blocked`: something else is wrong, or there is no plugin to fall back on.
   */
  verdict: 'installable' | 'needs-consent' | 'needs-review' | 'native-only' | 'blocked';
  skills: ExplainedSkill[];
  /** Links from the skills above, and conflicts in both directions. */
  links: SkillLink[];
  blockers: Problem[];
  /** Files outside every skill folder, and the skills that use them. */
  sharedFiles: Array<{ path: string; usedBy: string[] }>;
  /** The other way to install: the publisher's plugin, with everything in it. */
  nativePlugins: NativePlugin[];
  /** Parts of the pack that an install of only these skills leaves out. */
  leftOut: { skills: string[]; hooks: string[] };
}

export interface ExplainOptions {
  provider: SourceProvider;
  repository: string;
  ref: string;
  skills: string[];
  recipe?: Recipe | null;
  trust?: TrustState | null;
}

const NATIVE_CODES = new Set(['not-installable', 'layout']);

/** One commit of a pack, with what the planner makes of the chosen skills. */
export interface PackReading {
  scan: ScanResult;
  lock: ProjectLock;
  blockers: Problem[];
}

/** With `skipMissing`, a skill that is not at this commit is left out instead of being an error. */
export async function readPack(options: ExplainOptions & { skipMissing?: boolean }, cache: ContentStore = memoryStore()): Promise<PackReading> {
  const provider = remembering(options.provider);
  const scan = await scanRepository({ provider, repository: options.repository, ref: options.ref, recipe: options.recipe });
  const blockers: Problem[] = [];
  const isHere = (key: string) => scan.modules.some((module) => [module.id, module.path, module.name].includes(key));
  const skills = options.skipMissing ? options.skills.filter(isHere) : options.skills;
  // The planner gets the commit, so a ref that moves meanwhile changes nothing.
  const lock = await resolveSource(
    { root: '', cache, provider },
    { schemaVersion: LOCK_SCHEMA_VERSION, hosts: [], sources: [], files: [] },
    { kind: 'add', repository: scan.source.alias, ref: scan.revision.commit, skills, recipe: options.recipe ?? null },
    blockers,
    [],
  );
  blockers.push(...revokedSkills(lock, options.trust ?? null));
  return { scan, lock, blockers: uniqueProblems(blockers) };
}

export async function explainPack(options: ExplainOptions): Promise<Explanation> {
  return explainReading(await readPack(options));
}

export function explainReading({ scan, lock, blockers }: PackReading): Explanation {
  const locked = lock.sources[0].skills;
  const included = new Set(locked.map((skill) => skill.id));
  const byId = new Map(scan.modules.map((module) => [module.id, module]));
  const packages = new Set(locked.map((skill) => (byId.get(skill.id) as ModuleRecord).package));
  const modules = scan.modules.filter((module) => included.has(module.id));
  const links = scan.dependencies
    .filter((edge) => included.has(edge.from) || (edge.relation === 'conflicts' && edge.to !== null && included.has(edge.to)))
    .map(toLink);

  const users = new Map<string, string[]>();
  for (const module of modules) for (const file of module.sharedFiles) users.set(file.path, [...(users.get(file.path) ?? []), module.id]);

  const nativePlugins = scan.distribution.filter((item) => item.target === 'native-plugin' && packages.has(item.package)).map((item) => toNative(item, scan));
  const privileged = locked.some((skill) => skill.privileges.length > 0);
  return {
    schemaVersion: EXPLAIN_SCHEMA_VERSION,
    source: scan.source,
    revision: scan.revision,
    recipe: scan.recipe,
    coverage: scan.coverage.state,
    verdict: judge(blockers, privileged, nativePlugins.length > 0),
    skills: locked.map((skill) => {
      const module = byId.get(skill.id) as ModuleRecord;
      return {
        id: skill.id,
        name: module.name,
        path: module.path,
        digest: module.digest,
        requested: skill.requested,
        requiredBy: locked.filter((item) => item.requires.includes(skill.id)).map((item) => item.id).sort(compareStrings),
        needsFromHost: module.capabilities,
        mentionsFromHost: module.capabilityHints.map((hint) => hint.capability).sort(compareStrings),
        privileges: skill.privileges,
        license: skill.license,
      };
    }).sort((a, b) => compareStrings(a.id, b.id)),
    links,
    blockers,
    sharedFiles: [...users].map(([path, usedBy]) => ({ path, usedBy: usedBy.sort(compareStrings) })).sort((a, b) => compareStrings(a.path, b.path)),
    nativePlugins,
    leftOut: {
      skills: scan.modules.filter((module) => packages.has(module.package) && !included.has(module.id)).map((module) => module.name).sort(compareStrings),
      hooks: scan.hooks.filter((hook) => packages.has(hook.package)).map((hook) => hook.path),
    },
  };
}

function judge(blockers: Problem[], privileged: boolean, hasPlugin: boolean): Explanation['verdict'] {
  if (blockers.length === 0) return privileged ? 'needs-consent' : 'installable';
  if (blockers.every((item) => item.code === 'unresolved-dependency')) return 'needs-review';
  // A revoked, broken or unread skill is no better inside a plugin.
  if (hasPlugin && blockers.every((item) => NATIVE_CODES.has(item.code) || item.code === 'unresolved-dependency')) return 'native-only';
  return 'blocked';
}

function toLink(edge: DependencyRecord): SkillLink {
  return {
    from: edge.from,
    to: edge.to,
    name: edge.targetName,
    kind: edge.relation === 'references' ? 'unreviewed' : edge.relation,
    state: edge.status,
    note: edge.recipe?.note ?? null,
    evidence: edge.evidence,
  };
}

function toNative(item: DistributionRecord, scan: ScanResult): NativePlugin {
  return {
    host: item.host,
    manifest: item.manifest ?? '',
    skills: item.modules.length,
    hooks: item.components.hooks.map((path) => ({ path, scope: scan.hooks.find((hook) => hook.path === path)?.scope ?? null })),
    mcpServers: item.components.mcpServers,
    commands: item.components.commands,
    agents: item.components.agents,
  };
}

function uniqueProblems(problems: Problem[]): Problem[] {
  return [...new Map(problems.map((item) => [`${item.code}\n${item.message}`, item])).values()];
}

/** The planner keeps the bytes it reads. An explanation has no use for them later. */
export function memoryStore(): ContentStore {
  const kept = new Map<string, Uint8Array>();
  return {
    dir: '',
    get: async (sha256) => kept.get(sha256) ?? null,
    put: async (bytes) => {
      const sha256 = sha256Hex(bytes);
      kept.set(sha256, bytes);
      return sha256;
    },
  };
}

// ---------------------------------------------------------------------------

const VERDICTS: Record<Explanation['verdict'], string> = {
  installable: 'Can be installed without the rest of the pack.',
  'needs-consent': 'Can be installed without the rest of the pack, if the project allows what it does beyond giving instructions ("allowPrivileged").',
  'needs-review': 'Not yet. Nobody has reviewed whether it needs the skills or files that it mentions.',
  'native-only': 'Not by itself. Some of its files cannot be installed apart from the pack. Use the publisher\'s plugin:',
  blocked: 'Cannot be installed:',
};

/** Plain text. The caller makes upstream names safe to print. */
export function describeExplanation(result: Explanation): string {
  const names = new Map(result.skills.map((skill) => [skill.id, skill.name]));
  const name = (id: string) => names.get(id) ?? id.slice(result.source.id.length + 1);
  const requested = result.skills.filter((skill) => skill.requested);
  const extra = result.skills.length - requested.length;
  const lines = [
    `${requested.map((skill) => skill.name).join(', ')} from ${result.source.alias} at ${result.revision.commit} (${result.revision.requestedRef})`,
    '',
    VERDICTS[result.verdict],
    ...result.blockers.map((item) => `  - ${item.message}`),
  ];
  if (extra > 0) lines.push(`${extra} more skill${extra === 1 ? ' comes' : 's come'} along, from the same commit.`);
  if (result.recipe) lines.push(`Which skills are required was decided by the recipe ${result.recipe.id}. Reviewed by: ${result.recipe.reviewedBy}.`);
  if (result.coverage === 'partial') lines.push('The repository was not read completely, so something may be missing here.');

  lines.push('', 'What needs what:');
  const shown = new Set<string>();
  const walk = (id: string, depth: number, trail: string[]) => {
    for (const link of result.links.filter((item) => item.from === id && item.kind !== 'conflicts').sort(byKind)) {
      const at = link.evidence[0] ? ` (${link.evidence[0].path}:${link.evidence[0].line})` : '';
      const note = link.note ? `: ${link.note}` : '';
      const target = link.to;
      const follow = link.kind === 'requires' && target !== null && names.has(target);
      const repeated = !follow ? '' : trail.includes(target as string) ? ' [this closes a cycle]' : shown.has(target as string) ? ' [shown above]' : '';
      lines.push(`${'  '.repeat(depth)}${wording(link, target !== null && names.has(target))}${at}${note}${repeated}`);
      if (follow && repeated === '') {
        shown.add(target as string);
        walk(target as string, depth + 1, [...trail, target as string]);
      }
    }
  };
  for (const skill of requested) {
    lines.push(`  ${skill.name}`);
    const before = lines.length;
    // A requested skill that another one requires was printed there already.
    if (shown.has(skill.id)) lines.push('    [shown above]');
    else {
      shown.add(skill.id);
      walk(skill.id, 2, [skill.id]);
    }
    if (lines.length === before) lines.push('    nothing else that is known');
  }
  for (const link of result.links.filter((item) => item.kind === 'conflicts')) {
    lines.push(`  ${name(link.from)} conflicts with ${link.to === null ? link.name : name(link.to)}${link.note ? `: ${link.note}` : ''}`);
  }
  if (result.sharedFiles.length > 0) {
    lines.push('', 'Shared files:', ...result.sharedFiles.map((file) => `  ${file.path}, used by ${file.usedBy.map(name).join(', ')}`));
  }

  lines.push('', 'Each skill:');
  for (const skill of result.skills) {
    lines.push(`  ${skill.name}${skill.requested ? '' : ` (required by ${skill.requiredBy.map(name).join(', ')})`}`);
    lines.push(`    license evidence: ${licenseText(skill.license)}`);
    if (skill.privileges.length > 0) lines.push(`    can also: ${skill.privileges.join('; ')}`);
    if (skill.needsFromHost.length > 0) lines.push(`    needs from the host: ${skill.needsFromHost.join(', ')}`);
    const mentions = skill.mentionsFromHost.filter((item) => !skill.needsFromHost.includes(item));
    if (mentions.length > 0) lines.push(`    mentions, not reviewed: ${mentions.join(', ')}`);
  }

  if (result.leftOut.skills.length + result.leftOut.hooks.length > 0) lines.push('', 'Left out when you install only these skills:');
  if (result.leftOut.skills.length > 0) lines.push(`  skills: ${result.leftOut.skills.join(', ')}`);
  if (result.leftOut.hooks.length > 0) lines.push(`  hooks: ${result.leftOut.hooks.join(', ')}`);

  lines.push('', result.nativePlugins.length > 0 ? 'The publisher\'s plugin instead installs the whole pack, and the host decides its version:' : 'This pack has no plugin that the scanner knows.');
  for (const plugin of result.nativePlugins) {
    const parts = [
      `${plugin.skills} skill${plugin.skills === 1 ? '' : 's'}`,
      ...plugin.hooks.map((hook) => `hook ${hook.path}${hook.scope ? ` (${hook.scope})` : ''}`),
      ...(plugin.mcpServers ? ['MCP servers'] : []),
      ...(plugin.commands ? ['commands'] : []),
      ...(plugin.agents ? ['agents'] : []),
    ];
    lines.push(`  ${plugin.host ?? 'unknown host'} (${plugin.manifest}): ${parts.join(', ')}`);
  }
  lines.push('', 'Nothing was installed. This shows how the pack fits together. It does not show that a skill is safe.');
  return lines.join('\n');
}

const ORDER: LinkKind[] = ['requires', 'unreviewed', 'recommends', 'conflicts'];

function byKind(a: SkillLink, b: SkillLink): number {
  return ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || compareStrings(a.name, b.name);
}

function wording(link: SkillLink, included: boolean): string {
  if (link.kind === 'recommends') return `goes well with ${link.name}, which is ${included ? 'included' : 'optional and left out'}`;
  if (link.kind === 'unreviewed') return `mentions ${link.name}, not reviewed`;
  if (link.state === 'broken') return `requires ${link.name}, which is not at this commit`;
  if (link.state === 'unresolved') return `may require ${link.name}, but that needs a new review`;
  return `requires ${link.name}`;
}
