// What a plan would change about the skills in a project: files, abilities,
// dependencies, license evidence, static findings and reviews that no longer
// apply. It reads a plan and the lock, and writes nothing.

import { inspectFile, RULES_VERSION, type Finding } from '../evidence/findings.ts';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings } from '../scanner/hash.ts';
import { basename } from '../scanner/paths.ts';
import type { SourceProvider } from '../scanner/types.ts';
import { currentEvidence, type SecurityEvidence } from '../security/saved.ts';
import { standingOf, type TrustState } from '../trust/store.ts';
import { lockedBytes, privilegesOf, type ContentStore } from './content.ts';
import { lockHash, readLock } from './lock.ts';
import { licenseText } from './plan.ts';
import type { LockFileEntry, LockSkill, LockSource, Problem, ProjectLock, ProjectPlan } from './types.ts';

export const IMPACT_SCHEMA_VERSION = 'dbg.impact/v1';

export interface Delta {
  added: string[];
  removed: string[];
}

export interface SkillImpact {
  id: string;
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** Commits, or null where the skill is absent. */
  from: string | null;
  to: string | null;
  files: Delta & { changed: string[] };
  /** What the skill can do beyond giving instructions, read again from the bytes. */
  privileges: Delta;
  /** Names of skills that it requires. */
  requires: Delta;
  license: { from: string | null; to: string | null };
  /** Static findings that the current version does not have. */
  newFindings: Finding[];
  /** Reviews and approvals of the current version that do not cover the new one. */
  staleEvidence: string[];
  /** Files whose text could not be read, so they were not compared. */
  unchecked: string[];
}

export interface Impact {
  schemaVersion: typeof IMPACT_SCHEMA_VERSION;
  plan: string;
  rulesVersion: number;
  recommendation: 'blocked' | 'nothing-to-do' | 'read-changes' | 'look-closely';
  reasons: string[];
  blockers: Problem[];
  skills: SkillImpact[];
  /** Files outside any one skill folder. */
  sharedFiles: Delta & { changed: string[] };
  /** Project files that applying the plan would write or delete. */
  paths: string[];
  /** The plan's evidence from saved security reports, as it stands now. */
  security: SecurityEvidence[];
}

export interface ImpactContext {
  root: string;
  cache: ContentStore;
  provider: SourceProvider | null;
  trust: TrustState | null;
  now: Date;
}

interface Side {
  source: LockSource;
  skill: LockSkill;
  files: LockFileEntry[];
}

export async function planImpact(context: ImpactContext, plan: ProjectPlan): Promise<Impact> {
  const { text, lock: current } = await readLock(context.root);
  if (lockHash(text) !== plan.baseLock) throw new ScanError('conflict', 'The project changed since this plan was made. Make a new plan.');
  const result: Impact = {
    schemaVersion: IMPACT_SCHEMA_VERSION,
    plan: plan.id,
    rulesVersion: RULES_VERSION,
    recommendation: 'nothing-to-do',
    reasons: [],
    blockers: plan.blockers,
    skills: [],
    sharedFiles: { added: [], removed: [], changed: [] },
    paths: plan.operations.map((item) => item.path),
    security: plan.security.map((item) => currentEvidence(item, plan.lock.sources.flatMap((source) => source.skills).find((skill) => skill.id === item.skill)?.name ?? item.skill, context.now)),
  };
  // The lock in a blocked plan is not complete, so it can't be compared.
  if (plan.status === 'blocked') return { ...result, recommendation: 'blocked', reasons: plan.blockers.map((item) => item.message) };

  const { skills, sharedFiles, reasons } = await compareLocks(context, current, plan.lock);
  for (const item of result.security) if (item.standing !== 'no-blocking-findings') reasons.push(item.reason);
  Object.assign(result, { skills, sharedFiles, reasons: [...new Set(reasons)] });
  if (reasons.length > 0) result.recommendation = 'look-closely';
  else if (result.skills.length > 0 || result.paths.length > 0 || hasChanges(result.sharedFiles)) result.recommendation = 'read-changes';
  return result;
}

/** What differs between two locks, skill by skill. Reads the bytes of both, and says what it could not read. */
export async function compareLocks(
  context: Omit<ImpactContext, 'root'>,
  from: ProjectLock | null,
  to: ProjectLock | null,
): Promise<Pick<Impact, 'skills' | 'sharedFiles' | 'reasons'>> {
  const skills: SkillImpact[] = [];
  const before = sides(from);
  const after = sides(to);
  const reasons = new Set<string>();
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort(compareStrings)) {
    const old = before.get(id) ?? null;
    const next = after.get(id) ?? null;
    const files = compareFiles(old?.files ?? [], next?.files ?? []);
    const { name } = (next ?? old as Side).skill;
    if (old && next && !hasChanges(files) && old.skill.digest === next.skill.digest) continue;
    const [was, is] = [await inspect(context, old), await inspect(context, next)];
    const known = new Set(was.findings.map(findingKey));
    const impact: SkillImpact = {
      id,
      name,
      change: !old ? 'added' : !next ? 'removed' : 'changed',
      from: old?.source.commit ?? null,
      to: next?.source.commit ?? null,
      files,
      privileges: delta(was.privileges, is.privileges),
      requires: delta(requiredNames(old), requiredNames(next)),
      license: { from: old && licenseText(old.skill.license), to: next && licenseText(next.skill.license) },
      newFindings: is.findings.filter((item) => !known.has(findingKey(item))),
      staleEvidence: old && next ? staleEvidence(context, old, next) : [],
      unchecked: [...new Set([...was.unchecked, ...is.unchecked])].sort(compareStrings),
    };
    skills.push(impact);
    if (!next) continue;
    if (impact.privileges.added.length > 0) reasons.add(`${name} can do more than before: ${impact.privileges.added.join('; ')}.`);
    if (impact.newFindings.length > 0) reasons.add(`${name} has new lines worth reading (${[...new Set(impact.newFindings.map((item) => item.rule))].join(', ')}).`);
    if (old && impact.requires.added.length > 0) reasons.add(`${name} now requires ${impact.requires.added.join(', ')}.`);
    if (old && impact.license.from !== impact.license.to) reasons.add(`The license evidence of ${name} changed.`);
    for (const item of impact.staleEvidence) reasons.add(item);
    if (impact.unchecked.length > 0) reasons.add(`Part of ${name} could not be compared.`);
  }
  const sharedFiles = compareFiles(shared(from), shared(to));
  if (sharedFiles.added.length + sharedFiles.changed.length > 0) reasons.add('Files shared by several skills change. They are listed, and their text was not compared.');
  return { skills, sharedFiles, reasons: [...reasons] };
}

function sides(lock: ProjectLock | null): Map<string, Side> {
  return new Map((lock?.sources ?? []).flatMap((source) => source.skills.map((skill) => [
    skill.id,
    { source, skill, files: (lock as ProjectLock).files.filter((file) => file.path.startsWith(`${skill.name}/`)) },
  ] as const)));
}

function shared(lock: ProjectLock | null): LockFileEntry[] {
  const folders = new Set((lock?.sources ?? []).flatMap((source) => source.skills.map((skill) => skill.name)));
  return (lock?.files ?? []).filter((file) => !folders.has(file.path.split('/')[0]));
}

function compareFiles(before: LockFileEntry[], after: LockFileEntry[]): SkillImpact['files'] {
  const old = new Map(before.map((file) => [file.path, file]));
  const changed = after.filter((file) => old.has(file.path) && (old.get(file.path)?.sha256 !== file.sha256 || old.get(file.path)?.executable !== file.executable));
  return { ...delta(before.map((file) => file.path), after.map((file) => file.path)), changed: changed.map((file) => file.path).sort(compareStrings) };
}

function hasChanges(files: SkillImpact['files']): boolean {
  return files.added.length + files.removed.length + files.changed.length > 0;
}

export function delta(before: string[], after: string[]): Delta {
  const without = (a: string[], b: string[]) => [...new Set(a)].filter((item) => !b.includes(item)).sort(compareStrings);
  return { added: without(after, before), removed: without(before, after) };
}

/** A version whose links need a new review can require a skill that is not among its own. */
function requiredNames(side: Side | null): string[] {
  return (side?.skill.requires ?? []).map((id) => side?.source.skills.find((skill) => skill.id === id)?.name ?? basename(id));
}

async function inspect(context: Omit<ImpactContext, 'root'>, side: Side | null): Promise<{ privileges: string[]; findings: Finding[]; unchecked: string[] }> {
  const out = { privileges: [] as string[], findings: [] as Finding[], unchecked: [] as string[] };
  for (const file of side?.files ?? []) {
    let bytes: Uint8Array;
    try {
      bytes = await lockedBytes(file, (side as Side).source, context.cache, context.provider);
    } catch (error) {
      // Wrong bytes stop the report. Missing ones are named in it.
      if (!(error instanceof ScanError) || error.code === 'integrity') throw error;
      out.unchecked.push(file.path);
      continue;
    }
    out.privileges.push(...privilegesOf(file.path, bytes, file.executable));
    const findings = inspectFile(file.path, bytes);
    if (findings) out.findings.push(...findings);
    else out.unchecked.push(file.path);
  }
  return out;
}

/** Without the line number, so text that only moved is not new. */
function findingKey(finding: Finding): string {
  return JSON.stringify([finding.rule, finding.path, finding.excerpt, finding.lines]);
}

function staleEvidence(context: Omit<ImpactContext, 'root'>, old: Side, next: Side): string[] {
  const out: string[] = [];
  const standing = (side: Side) => context.trust && standingOf(context.trust, side.skill.id, side.skill.digest, context.now);
  if (standing(old) === 'approved' && standing(next) !== 'approved') out.push(`The signed approval of ${old.skill.name} covers only the current version.`);
  const path = next.skill.id.slice(next.source.id.length + 1);
  const reviewed = next.source.recipe?.reviewedDigests?.[path];
  if (reviewed && reviewed !== next.skill.digest) out.push(`The recipe was reviewed for another version of ${next.skill.name}.`);
  return out;
}

export function describeImpact(impact: Impact): string {
  const advice = {
    blocked: 'Blocked. This plan cannot be applied:',
    'nothing-to-do': 'Nothing changes.',
    'read-changes': 'Read the changed files before you apply this. Nothing else stood out.',
    'look-closely': 'Look closely before you apply this:',
  };
  const lines = [advice[impact.recommendation], ...impact.reasons.map((reason) => `  - ${reason}`)];
  lines.push(...describeSkills(impact.skills, impact.sharedFiles));
  for (const item of impact.security) if (item.standing === 'no-blocking-findings') lines.push('', item.reason);
  if (impact.recommendation !== 'blocked') lines.push('', 'These checks find some patterns only. They do not show that a skill is safe.');
  return lines.join('\n');
}

/** The changes of each skill, and of the files they share. */
export function describeSkills(skills: SkillImpact[], sharedFiles: Impact['sharedFiles']): string[] {
  const lines: string[] = [];
  for (const skill of skills) {
    lines.push('', `${skill.name}: ${skill.change}${skill.from && skill.to && skill.from !== skill.to ? ` (${skill.from} -> ${skill.to})` : ''}`);
    for (const kind of ['added', 'changed', 'removed'] as const) for (const path of skill.files[kind]) lines.push(`  ${kind.padEnd(7)} ${path}`);
    for (const item of skill.privileges.added) lines.push(`  can now: ${item}`);
    for (const item of skill.privileges.removed) lines.push(`  no longer: ${item}`);
    for (const item of skill.requires.added) lines.push(`  now requires: ${item}`);
    for (const item of skill.requires.removed) lines.push(`  no longer requires: ${item}`);
    if (skill.license.from !== skill.license.to) lines.push(`  license evidence: ${skill.license.from ?? 'not installed'} -> ${skill.license.to ?? 'removed'}`);
    for (const item of skill.newFindings) lines.push(`  ${item.rule} at ${item.path}:${item.line}: ${item.excerpt}`);
    for (const path of skill.unchecked) lines.push(`  not compared: ${path}`);
  }
  for (const kind of ['added', 'changed', 'removed'] as const) for (const path of sharedFiles[kind]) lines.push(`shared file ${kind}: ${path}`);
  return lines;
}
