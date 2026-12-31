// Skill Passport (`dbg.passport/v1`, see docs/skill-passport.md): everything DBG
// knows about one skill at one commit, in one document. Each signal stays
// separate. There is no score, and what nobody recorded is null, not a pass.

import { privilegesOf } from '../project/content.ts';
import { compareStrings, gitBlobSha } from '../scanner/hash.ts';
import { licenseEvidence, remembering, type LicenseDeclaration, type LicenseStatus } from '../scanner/license.ts';
import { basename, isWithin, relativeTo } from '../scanner/paths.ts';
import { planSelection } from '../scanner/plan.ts';
import { scanRepository } from '../scanner/scan.ts';
import { DEFAULT_LIMITS, type ModuleRecord, type Recipe, type ScanLimits, type ScanResult, type SelectionPlan, type SourceProvider } from '../scanner/types.ts';
import { evidenceFor, type SecurityEvidence } from '../security/saved.ts';
import type { SecurityReport } from '../security/types.ts';
import { inspectFile, RULES_VERSION, visible, type Finding } from './findings.ts';

export const PASSPORT_SCHEMA_VERSION = 'dbg.passport/v1';

export interface Passport {
  schemaVersion: typeof PASSPORT_SCHEMA_VERSION;
  scanner: ScanResult['scanner'] & { rules: number };
  source: ScanResult['source'];
  revision: ScanResult['revision'];
  /** Scan, license and check gaps. `partial` when anything was not read. */
  coverage: { state: 'complete' | 'partial'; gaps: Array<{ code: string; path: string | null; message: string }> };
  recipe: ScanResult['recipe'];
  skill: { id: string; name: string; path: string; digest: string | null };
  /** What an install of this skill would need, from the same commit. */
  closure: {
    status: SelectionPlan['status'];
    digest: string | null;
    skills: Array<{ id: string; name: string; digest: string | null; reason: string }>;
    files: Array<{ path: string; sha256: string | null; size: number | null }>;
    unresolved: string[];
    blockers: SelectionPlan['blockers'];
  };
  licenses: Array<{ skill: string; status: LicenseStatus; licenses: string[]; declarations: LicenseDeclaration[]; files: string[] }>;
  capabilities: {
    /** What files do beyond instructions: scripts, extra frontmatter, commands run on load. */
    privileges: string[];
    /** Host features the text mentions. */
    mentioned: string[];
    /** Host features a reviewed recipe says the skill needs. */
    declared: string[];
    /** Hooks of the same pack. A slice install leaves them out. */
    packHooks: string[];
  };
  findings: Finding[];
  /** Files the static checks could not read as text. */
  notChecked: Array<{ path: string; reason: string }>;
  /** GitHub account that owns the repository. Nobody checked who is behind it. */
  publisher: { account: string; identity: 'not-verified' };
  /** This document is not signed. */
  signature: null;
  /** What saved security reports say. Null when none were given. */
  security: SecurityEvidence[] | null;
  /** Nothing below is recorded yet. */
  hostTests: null;
  evaluations: null;
  review: null;
  /** Never "approved": that takes a recorded review. */
  decision: { state: 'blocked' | 'needs-review'; reasons: string[] };
}

export interface PassportOptions {
  provider: SourceProvider;
  repository: string;
  ref: string;
  skill: string;
  recipe?: Recipe | null;
  limits?: Partial<ScanLimits>;
  security?: SecurityReport[] | null;
  now?: Date;
}

export async function makePassport(options: PassportOptions): Promise<Passport> {
  const provider = remembering(options.provider);
  const limits: ScanLimits = { ...DEFAULT_LIMITS, ...options.limits };
  const scan = await scanRepository({ provider, repository: options.repository, ref: options.ref, recipe: options.recipe, limits: options.limits });
  const plan = planSelection(scan, [options.skill]);
  const byId = new Map(scan.modules.map((module) => [module.id, module]));
  const modules = plan.modules.map((item) => ({ module: byId.get(item.id) as ModuleRecord, reason: item.reason }));
  const skill = modules.find((item) => item.reason === 'selected')?.module as ModuleRecord;
  const tree = provider.tree();
  const licenses = await licenseEvidence(scan, tree, provider, { limits: options.limits, only: new Set(modules.map((item) => item.module.id)) });

  const [owner, name] = scan.source.alias.split('/');
  const entries = new Map(tree.entries.map((entry) => [entry.path, entry]));
  const findings: Finding[] = [];
  const notChecked: Passport['notChecked'] = [];
  const privileges = new Set<string>();
  const gaps = [...licenses.coverage.gaps];
  for (const file of plan.files) {
    const home = modules.map((item) => item.module).filter((module) => isWithin(file.path, module.path)).sort((a, b) => b.path.length - a.path.length)[0];
    const installed = home ? `${home.name}/${relativeTo(file.path, home.path)}` : `shared/${basename(file.path)}`;
    const entry = entries.get(file.path);
    // The scan has no hash for a file it refused or could not read, so it is not read here either.
    const bytes = file.sha256 !== null && entry ? await provider.readBlob({ owner, name }, scan.revision.commit, entry, limits.maxFileBytes) : null;
    if (!bytes || gitBlobSha(bytes) !== file.blobSha) {
      notChecked.push({ path: file.path, reason: 'not read' });
      if (!gaps.some((gap) => gap.path === file.path)) gaps.push({ code: 'unread-file', path: file.path, message: 'Not read, so not checked.' });
      for (const item of privilegesOf(installed, new Uint8Array(), file.executable)) privileges.add(item.replace(installed, () => file.path));
      continue;
    }
    for (const item of privilegesOf(installed, bytes, file.executable)) privileges.add(item.replace(installed, () => file.path));
    const found = inspectFile(file.path, bytes);
    if (found === null) notChecked.push({ path: file.path, reason: 'not text' });
    else findings.push(...found);
  }

  const packages = new Set(modules.map((item) => item.module.package));
  const list = (values: Iterable<string>) => [...new Set(values)].sort(compareStrings);
  const passport: Omit<Passport, 'decision'> = {
    schemaVersion: PASSPORT_SCHEMA_VERSION,
    scanner: { ...scan.scanner, rules: RULES_VERSION },
    source: scan.source,
    revision: scan.revision,
    coverage: { state: gaps.length > 0 ? 'partial' : 'complete', gaps },
    recipe: scan.recipe,
    skill: { id: skill.id, name: skill.name, path: skill.path, digest: skill.digest },
    closure: {
      status: plan.status,
      digest: plan.closureDigest,
      skills: modules.map(({ module, reason }) => ({ id: module.id, name: module.name, digest: module.digest, reason })),
      files: plan.files.map((file) => ({ path: file.path, sha256: file.sha256, size: file.size })),
      unresolved: plan.unresolved,
      blockers: plan.blockers,
    },
    licenses: licenses.skills.map((item) => ({ skill: item.id, status: item.status, licenses: item.licenses, declarations: item.declarations, files: item.files })),
    capabilities: {
      privileges: list(privileges),
      mentioned: list(modules.flatMap(({ module }) => module.capabilityHints.map((hint) => hint.capability))),
      declared: list(modules.flatMap(({ module }) => module.capabilities)),
      packHooks: list(scan.hooks.filter((hook) => packages.has(hook.package)).map((hook) => hook.path)),
    },
    findings,
    notChecked,
    publisher: { account: owner, identity: 'not-verified' },
    signature: null,
    security: options.security ? evidenceFor(options.security, skill, plan.closureDigest ? [plan.closureDigest] : [], options.now ?? new Date()) : null,
    hostTests: null,
    evaluations: null,
    review: null,
  };
  return { ...passport, decision: decide(passport) };
}

function decide(passport: Omit<Passport, 'decision'>): Passport['decision'] {
  if (passport.closure.status === 'blocked') return { state: 'blocked', reasons: passport.closure.blockers.map((item) => item.message) };
  const stopped = (passport.security ?? []).filter((item) => item.standing === 'blocked');
  if (stopped.length > 0) return { state: 'blocked', reasons: stopped.map((item) => item.reason) };
  const reasons = ['No review is recorded for this version.'];
  if (passport.coverage.state === 'partial') reasons.push('Some files or facts could not be read.');
  if (passport.closure.unresolved.length > 0) reasons.push('Some references to other skills or files are unresolved.');
  if (passport.licenses.some((item) => item.status !== 'consistent')) reasons.push('The license evidence is missing, unclear or incomplete.');
  if (passport.capabilities.privileges.length > 0) reasons.push('It does more than give instructions.');
  if (passport.findings.length > 0) reasons.push('Static checks found lines to read.');
  if (passport.notChecked.length > 0) reasons.push('Some files could not be checked.');
  for (const item of passport.security ?? []) if (item.standing !== 'no-blocking-findings') reasons.push(item.reason);
  return { state: 'needs-review', reasons };
}

/** The passport as plain text. Upstream values cannot hide, reorder or control the output. */
export function describePassport(passport: Passport): string {
  const { skill, source, revision, closure, capabilities } = passport;
  const lines: string[] = [];
  const add = (label: string, values: string[], none: string) => {
    const shown = values.length > 0 ? values : [none];
    shown.forEach((value, index) => lines.push(`${(index === 0 ? label : '').padEnd(14)}${visible(value)}`));
  };
  const siblings = closure.skills.filter((item) => item.id !== skill.id);
  lines.push(`Skill Passport: ${visible(skill.name)}`, '');
  add('Source', [`${source.alias} (${source.id}), folder ${skill.path || '(root)'}`], '');
  add('Commit', [`${revision.commit} (${revision.requestedRef})`], '');
  add('Digest', skill.digest ? [skill.digest] : [], 'none, because a file could not be read');
  add('Publisher', [`GitHub account ${passport.publisher.account}. Identity not verified.`], '');
  add('Needs', siblings.map((item) => `${item.name}: ${item.reason}`), 'no other skill that is known');
  add('Unresolved', closure.unresolved.map((item) => item.replaceAll(`${source.id}:`, '')), 'none');
  if (closure.blockers.length > 0) add('Blocked by', closure.blockers.map((item) => item.message), '');
  add('License', passport.licenses.map((item) => `${closure.skills.find((entry) => entry.id === item.skill)?.name}: ${item.status}${item.licenses.length > 0 ? ` (${item.licenses.join(', ')})` : ''}`), 'none found');
  add('Can do more', capabilities.privileges, 'nothing beyond instructions was found');
  add('Mentions', capabilities.mentioned, 'no host feature that the scanner knows');
  add('Pack hooks', capabilities.packHooks.map((path) => `${path} (left out when only this skill is installed)`), 'none');
  add('Findings', passport.findings.map((item) => `${item.rule} at ${item.path}:${item.line}${item.lines > 1 ? ` and ${item.lines - 1} more` : ''}: ${item.excerpt}`), 'none. That does not prove the skill is safe.');
  add('Not checked', passport.notChecked.map((item) => `${item.path} (${item.reason})`), 'nothing. Every file was read.');
  add('Gaps', passport.coverage.gaps.map((gap) => `${gap.path ? `${gap.path}: ` : ''}${gap.message}`), 'none');
  add('Security', (passport.security ?? []).map((item) => item.reason), 'no report was given');
  add('Not recorded', ['signature, host tests, evaluations and review'], '');
  lines.push('');
  add('Decision', [passport.decision.state, ...passport.decision.reasons], '');
  return `${lines.join('\n')}\n`;
}
