// Picks at most two catalog skills for a task, or none. Skills that can't be
// installed here are left out before the choice. Nothing is installed or run.

import type { HostId } from '../project/hosts.ts';
import { licenseText } from '../project/plan.ts';
import type { ProjectLock } from '../project/types.ts';
import type { CatalogQuery, LicenseSummary, SkillHit } from '../registry/query.ts';
import { revocationOf, type TrustState } from '../trust/store.ts';
import { technologiesIn, type Inventory } from './inventory.ts';
import { rankByFields } from './match.ts';
import { terms, type Ranked } from './rank.ts';

export const RECOMMENDATION_SCHEMA_VERSION = 'dbg.recommendation/v1';

export interface Limits {
  /**
   * The score divided by the weight of a word that one skill has, so that it
   * means the same in a small and a large catalog.
   */
  strength: number;
  /** The best skill must score this many times the next one. */
  lead: number;
}

/** Chosen with the `tune` and `tune-extra` tasks only (docs/evaluation.md). */
export const LIMITS: Limits = { strength: 1.4, lead: 1.1 };
export const MIN_WORDS = 2;

export interface Decision {
  status: 'match' | 'unsure' | 'no-match';
  primary: Ranked | null;
  complementary: Ranked | null;
  /** Skills that passed the bar and were not chosen. */
  others: Ranked[];
}

export function isStrong(item: Ranked, catalogSize: number, limits = LIMITS): boolean {
  const rare = Math.log(1 + (catalogSize - 0.5) / 1.5);
  return (item.clear || item.matched.join(' ').split(' ').length >= MIN_WORDS) && item.score / rare >= limits.strength;
}

/** Packs often carry their own version of one skill, under one folder name. */
const folderOf = (item: Ranked): string => item.id.slice(item.id.lastIndexOf('/') + 1).toLowerCase();

/** `ranked` is best first, over a catalog of `catalogSize` skills. */
export function decide(ranked: readonly Ranked[], catalogSize: number, limits = LIMITS): Decision {
  const strong = ranked.filter((item) => isStrong(item, catalogSize, limits));
  if (strong.length === 0) return { status: 'no-match', primary: null, complementary: null, others: [] };
  const [primary, ...rest] = strong;
  const next = ranked.find((item) => item !== primary && folderOf(item) !== folderOf(primary));
  if (next && primary.score < next.score * limits.lead) return { status: 'unsure', primary: null, complementary: null, others: strong };
  // A second skill has to cover a part of the task that the first does not.
  const complementary = rest.find((item) => folderOf(item) !== folderOf(primary) && item.matched.some((word) => !primary.matched.includes(word))) ?? null;
  return { status: 'match', primary, complementary, others: rest.filter((item) => item !== complementary) };
}

export interface Policy {
  hosts: HostId[];
  allowPrivileged: boolean;
  /** SPDX ids. Null accepts any license evidence and shows it. */
  licenses: string[] | null;
}

export interface Suggestion {
  id: string;
  name: string;
  description: string | null;
  source: string;
  commit: string;
  matched: string[];
  score: number;
  installed: boolean;
  dependency: string;
  license: LicenseSummary;
  /** Makes a plan for exactly this commit, and changes nothing. Null when the skill is installed. */
  plan: string | null;
}

export interface Rejection {
  id: string;
  name: string;
  matched: string[];
  score: number;
  reasons: string[];
}

export interface Recommendation {
  schemaVersion: typeof RECOMMENDATION_SCHEMA_VERSION;
  task: string;
  status: 'recommended' | 'unsure' | 'no-match' | 'blocked';
  project: Inventory & { hosts: HostId[] };
  catalog: { generation: number; skills: number };
  primary: Suggestion | null;
  complementary: Suggestion | null;
  alternatives: Suggestion[];
  /** Skills that fit the words of the task but can't be used here. */
  rejected: Rejection[];
  notes: string[];
}

export function recommend(input: {
  task: string;
  catalog: CatalogQuery;
  policy: Policy;
  inventory: Inventory;
  lock: ProjectLock | null;
  trust: TrustState | null;
}): Recommendation {
  const { task, catalog, policy, inventory, lock, trust } = input;
  const skills = catalog.allSkills();
  const byId = new Map(skills.map((skill) => [skill.id, skill]));
  const installed = new Map((lock?.sources ?? []).flatMap((source) => source.skills.map((skill) => [skill.id, skill] as const)));
  const names = new Map([...installed.values()].map((skill) => [skill.name.toLowerCase(), skill.id]));
  const used = new Set([...inventory.packages.flatMap((item) => item.technologies), ...technologiesIn(task)]);

  const reasonsAgainst = (hit: SkillHit): string[] => {
    const detail = catalog.skill(hit.id);
    if (!detail) return ['its record could not be read'];
    const reasons: string[] = [];
    const files = [...detail.files, ...detail.supportingFiles].flatMap((file) => file.sha256 ?? []);
    const locked = installed.get(hit.id);
    if (trust && revocationOf(trust, locked?.digest ?? hit.digest ?? '', files)) reasons.push('a signer you trust revoked it');
    if (hit.review?.decision === 'rejected') reasons.push('a reviewer rejected this version');
    if (locked) return reasons;
    if (hit.versionState !== 'current') reasons.push(hit.versionState === 'removed-upstream' ? 'its publisher removed it' : 'it was only seen in a scan that is not current');
    if (hit.dependency.status === 'needs-review') reasons.push('nobody has reviewed whether it needs other skills or files that it mentions');
    if (hit.dependency.status === 'blocked') reasons.push('it cannot be installed as a single skill');
    if (!policy.allowPrivileged && detail.scripts.length > 0) reasons.push('it has scripts, and dbg-skills.json does not allow those');
    if (policy.licenses && !(hit.license?.status === 'consistent' && hit.license.licenses.length > 0 && hit.license.licenses.every((id) => policy.licenses?.includes(id)))) {
      reasons.push(`its license evidence does not match --license (${licenseWords(hit.license)})`);
    }
    if (names.has(hit.name.toLowerCase())) reasons.push('another skill with this name is installed');
    // Only the name counts. Descriptions often list technologies as examples.
    const about = technologiesIn(hit.name);
    if (inventory.complete && inventory.packages.length > 0 && about.length > 0 && !about.some((id) => used.has(id))) reasons.push(`it is about ${about.join(' and ')}, which this project does not seem to use`);
    return reasons;
  };

  // Scores come from the whole catalog, so a policy changes who may be chosen, not the scores.
  const ranked = rankByFields(task, skills);
  const rejected: Rejection[] = [];
  const eligible = ranked.filter((item) => {
    if (!isStrong(item, skills.length)) return true;
    const hit = byId.get(item.id) as SkillHit;
    const reasons = reasonsAgainst(hit);
    if (reasons.length > 0) rejected.push({ id: item.id, name: hit.name, matched: item.matched, score: item.score, reasons });
    return reasons.length === 0;
  });
  const decision = decide(eligible, skills.length);

  const suggest = (item: Ranked): Suggestion => {
    const hit = byId.get(item.id) as SkillHit;
    return {
      id: hit.id,
      name: hit.name,
      description: hit.description,
      source: hit.source.alias,
      commit: hit.revision.commit,
      matched: item.matched,
      score: item.score,
      installed: installed.has(hit.id),
      dependency: hit.dependency.summary,
      license: hit.license,
      plan: installed.has(hit.id) ? null : planCommand(hit),
    };
  };
  const notes: string[] = [];
  const primary = decision.primary && suggest(decision.primary);
  if (primary && rejected[0]?.score > primary.score) notes.push(`${rejected[0].name} matches the task better, but it can't be used here.`);
  if (primary && !primary.installed && byId.get(primary.id)?.dependency.status === 'needs-siblings') notes.push(`${primary.name} needs other skills from its pack. Add the reviewed recipe to the plan with --recipe.`);
  let second = decision.complementary && suggest(decision.complementary);
  // Two skills with one name can't be installed together.
  if (second && second.name.toLowerCase() === primary?.name.toLowerCase()) second = null;
  if (terms(task).length < MIN_WORDS) notes.push('The task has too few meaningful words. Describe it in a sentence.');
  if (!inventory.complete) notes.push('The project could not be read completely, so no skill was left out for its technology.');
  return {
    schemaVersion: RECOMMENDATION_SCHEMA_VERSION,
    task,
    status: decision.status === 'match' ? 'recommended' : decision.status === 'no-match' && rejected.length > 0 ? 'blocked' : decision.status,
    project: { hosts: policy.hosts, ...inventory },
    catalog: { generation: catalog.generation, skills: skills.length },
    primary,
    complementary: second,
    alternatives: decision.others.slice(0, 3).map(suggest),
    rejected: rejected.slice(0, 5),
    notes,
  };
}

/** Null when a part could mean something to a shell. */
function planCommand(hit: SkillHit): string | null {
  const path = hit.id.slice(hit.source.id.length + 1) || hit.name;
  const parts = [hit.source.alias, hit.revision.commit, path];
  if (!parts.every((part) => /^[A-Za-z0-9_.][A-Za-z0-9_./-]*$/.test(part))) return null;
  return `dbg-skills plan ${hit.source.alias} --ref ${hit.revision.commit} --skill ${path}`;
}

function licenseWords(license: LicenseSummary): string {
  return licenseText(license && { ...license, files: [] });
}

export function describeRecommendation(result: Recommendation): string {
  const lines: string[] = [];
  const show = (title: string, item: Suggestion) => {
    lines.push(`${title}: ${item.name} from ${item.source} at ${item.commit}`);
    if (item.description) lines.push(`  ${item.description}`);
    lines.push(`  matching words: ${item.matched.join(', ')}`, `  license evidence: ${licenseWords(item.license)}`);
    lines.push(item.installed ? '  already installed in this project' : item.plan ? `  to see the plan: ${item.plan}` : '  its name is not safe to paste into a shell, so no command is shown');
  };
  if (result.primary) show('Recommended', result.primary);
  if (result.complementary) show('Goes with it', result.complementary);
  if (result.status === 'unsure') lines.push('No clear choice. The closest skills are:');
  if (result.status === 'no-match') lines.push('No skill in the catalog clearly fits this task.');
  if (result.status === 'blocked') lines.push('No recommendation. The skills that match cannot be used here.');
  if (result.primary && result.alternatives.length > 0) lines.push('Also considered:');
  for (const item of result.alternatives) lines.push(`  ${item.name} from ${item.source} (${item.matched.join(', ')})`);
  if (result.rejected.length > 0) lines.push('Left out:', ...result.rejected.map((item) => `  ${item.name}: ${item.reasons.join('; ')}`));
  lines.push(...result.notes.map((note) => `Note: ${note}`));
  lines.push('This compares words only. Read a skill before you use it. Nothing was installed.');
  return lines.join('\n');
}
