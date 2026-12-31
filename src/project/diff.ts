// What changed in a skill, and in what it needs, between two versions
// (`dbg.diff/v1`, see docs/pack-doctor.md). It compares two plans made from
// nothing, with the same checks as `impact`, and installs neither.

import { ScanError } from '../scanner/errors.ts';
import { compareStrings } from '../scanner/hash.ts';
import type { HookRecord, ScanResult } from '../scanner/types.ts';
import { explainReading, memoryStore, readPack, type ExplainOptions, type Explanation, type PackReading } from './explain.ts';
import { compareLocks, delta, describeSkills, type Delta, type Impact, type SkillImpact } from './impact.ts';
import type { Problem } from './types.ts';

export const DIFF_SCHEMA_VERSION = 'dbg.diff/v1';

interface Version {
  revision: ScanResult['revision'];
  coverage: ScanResult['coverage']['state'];
  recipe: ScanResult['recipe'];
  /** Can this version be installed? Null when none of the skills is in it. */
  verdict: Explanation['verdict'] | null;
  blockers: Problem[];
}

export interface PackDiff {
  schemaVersion: typeof DIFF_SCHEMA_VERSION;
  source: ScanResult['source'];
  /** In the order you gave. Nobody checked which one is newer. */
  from: Version;
  to: Version;
  recommendation: 'no-changes' | 'read-changes' | 'look-closely';
  reasons: string[];
  /** Every skill that either version would install and that differs. */
  skills: Array<SkillImpact & {
    /** Host features that a recipe says are needed, or that the text mentions. */
    hostFeatures: Delta;
  }>;
  sharedFiles: Impact['sharedFiles'];
  /** Hooks of the pack. An install of single skills leaves them out. */
  packHooks: Delta & { changed: string[] };
}

export interface DiffOptions extends ExplainOptions {
  from: string;
  now: Date;
}

export async function diffPack(options: DiffOptions): Promise<PackDiff> {
  const cache = memoryStore();
  const read = (ref: string) => readPack({ ...options, ref, skipMissing: true }, cache);
  const before = await read(options.from);
  const after = await read(options.ref);
  // An owner can delete a repository between two requests and give its name to another.
  if (before.scan.source.id !== after.scan.source.id) throw new ScanError('conflict', 'The repository was replaced while it was read. Try again.');
  for (const key of options.skills) {
    if ([before, after].some(({ scan }) => scan.modules.some((module) => [module.id, module.path, module.name].includes(key)))) continue;
    throw new ScanError('invalid-input', `${after.scan.source.alias} has no skill named ${key} in either version.`);
  }

  const compared = await compareLocks({ cache, provider: null, trust: options.trust ?? null, now: options.now }, before.lock, after.lock);
  const reasons = new Set(compared.reasons);
  const skills = compared.skills.map((skill) => {
    const hostFeatures = delta(featuresOf(before, skill.id), featuresOf(after, skill.id));
    // A blocked version leaves files out of its lock, so they were not compared.
    const unchecked = [...new Set([...skill.unchecked, ...leftOut(before, skill.id), ...leftOut(after, skill.id)])].sort(compareStrings);
    if (unchecked.length > 0) reasons.add(`Part of ${skill.name} could not be compared.`);
    if (skill.change === 'changed' && hostFeatures.added.length > 0) reasons.add(`${skill.name} now names host features that it did not name before: ${hostFeatures.added.join(', ')}.`);
    if (skill.change === 'removed') reasons.add(`${skill.name} is no longer installed with this choice.`);
    return { ...skill, unchecked, hostFeatures };
  });
  const [from, to] = [describe(before), describe(after)];
  if (from.verdict !== to.verdict && to.verdict !== null && to.verdict !== 'installable') reasons.add(`The verdict changes from ${from.verdict ?? 'not there'} to ${to.verdict}.`);
  for (const side of [from, to]) if (side.coverage === 'partial') reasons.add(`The repository was not read completely at ${side.revision.commit}.`);
  const packHooks = compareHooks(before, after);
  const changed = skills.length + Object.values(compared.sharedFiles).flat().length + Object.values(packHooks).flat().length > 0;
  return {
    schemaVersion: DIFF_SCHEMA_VERSION,
    source: after.scan.source,
    from,
    to,
    recommendation: reasons.size > 0 ? 'look-closely' : changed ? 'read-changes' : 'no-changes',
    reasons: [...reasons],
    skills,
    sharedFiles: compared.sharedFiles,
    packHooks,
  };
}

function describe(reading: PackReading): Version {
  const { scan, lock, blockers } = reading;
  return {
    revision: scan.revision,
    coverage: scan.coverage.state,
    recipe: scan.recipe,
    verdict: lock.sources[0].skills.length === 0 ? null : explainReading(reading).verdict,
    blockers,
  };
}

function featuresOf({ scan }: PackReading, id: string): string[] {
  const module = scan.modules.find((item) => item.id === id);
  return module ? [...module.capabilities, ...module.capabilityHints.map((hint) => hint.capability)] : [];
}

/** Files of a chosen skill that the planner refused to put in the lock. */
function leftOut({ scan, lock }: PackReading, id: string): string[] {
  if (!lock.sources[0].skills.some((skill) => skill.id === id)) return [];
  const module = scan.modules.find((item) => item.id === id);
  const locked = new Set(lock.files.map((file) => file.upstreamPath));
  return [...(module?.files ?? []), ...(module?.sharedFiles ?? [])].map((file) => file.path).filter((path) => !locked.has(path));
}

function compareHooks(before: PackReading, after: PackReading): PackDiff['packHooks'] {
  const hooks = ({ scan, lock }: PackReading) => {
    const chosen = new Set(lock.sources[0].skills.map((skill) => skill.id));
    const packages = new Set(scan.modules.filter((module) => chosen.has(module.id)).map((module) => module.package));
    return new Map(scan.hooks.filter((hook) => packages.has(hook.package)).map((hook) => [hook.path, hook]));
  };
  const [old, next] = [hooks(before), hooks(after)];
  const content = (hook: HookRecord | undefined) => JSON.stringify([hook?.parsed, hook?.events, hook?.commands]);
  return {
    ...delta([...old.keys()], [...next.keys()]),
    changed: [...next.keys()].filter((path) => old.has(path) && content(old.get(path)) !== content(next.get(path))).sort(compareStrings),
  };
}

/** Plain text. The caller makes upstream names safe to print. */
export function describeDiff(result: PackDiff): string {
  const { from, to } = result;
  const advice = {
    'no-changes': 'Nothing changed in these skills or in what they need.',
    'read-changes': 'Read the changed files. Nothing else stood out.',
    'look-closely': 'Look closely before you move to it:',
  };
  const version = (label: string, side: Version) => [
    `${label} ${side.revision.commit} (${side.revision.requestedRef}): ${side.verdict ?? 'none of these skills is in it'}`,
    ...side.blockers.map((item) => `  - ${item.message}`),
  ];
  const lines = [
    `${result.source.alias}, in the order you gave. Nobody checked which version is newer.`,
    ...version('From', from),
    ...version('To  ', to),
    '',
    advice[result.recommendation],
    ...result.reasons.map((reason) => `  - ${reason}`),
    ...describeSkills(result.skills, result.sharedFiles),
  ];
  const features = result.skills.filter((skill) => skill.change === 'changed' && skill.hostFeatures.added.length + skill.hostFeatures.removed.length > 0);
  if (features.length > 0) lines.push('', 'Host features named:');
  for (const skill of features) lines.push(`  ${skill.name}: ${[...skill.hostFeatures.added.map((item) => `+ ${item}`), ...skill.hostFeatures.removed.map((item) => `- ${item}`)].join(', ')}`);
  const hooks = (['added', 'changed', 'removed'] as const).flatMap((kind) => result.packHooks[kind].map((path) => `  ${kind.padEnd(7)} ${path}`));
  if (hooks.length > 0) lines.push('', 'Hooks of the pack, which an install of single skills leaves out:', ...hooks);
  lines.push('', 'Nothing was installed. These checks find some patterns only. They do not show that a skill is safe.');
  return lines.join('\n');
}
