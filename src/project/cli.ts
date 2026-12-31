// dbg-skills project commands. Only init, apply, restore, revert and recover
// write to the project.

import { realpath, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { visible } from '../evidence/findings.ts';
import { writeFileAtomic } from '../fs/durable.ts';
import { GitHubProvider } from '../providers/github.ts';
import { ScanError, toSafeError } from '../scanner/errors.ts';
import type { Recipe, SourceProvider } from '../scanner/types.ts';
import { parseSecurityReports } from '../security/saved.ts';
import { readTrust } from '../trust/store.ts';
import { KNOWN_IDS } from '../scanner/license.ts';
import { CatalogQuery } from '../registry/query.ts';
import { Registry } from '../registry/store.ts';
import { takeInventory } from '../routing/inventory.ts';
import { describeRecommendation, recommend } from '../routing/recommend.ts';
import { defaultCache } from './content.ts';
import { describeDiff, diffPack } from './diff.ts';
import { describeExplanation, explainPack } from './explain.ts';
import { HOST_IDS, HOSTS } from './hosts.ts';
import { describeImpact, planImpact } from './impact.ts';
import { previewImport, type ImportPreview } from './import.ts';
import { checkHosts, parseJson, readConfig, readLock, readProjectFile } from './lock.ts';
import { invocationHelp, licenseText, parsePlan, planChange, type Change } from './plan.ts';
import { checkUpstream, detectHosts, doctor, fileStates } from './status.ts';
import { describeProof, verifyProject } from './verify.ts';
import { applyPlan, recover, restore, revert, type ApplyResult } from './transaction.ts';
import { CONFIG_FILE, CONFIG_SCHEMA_VERSION, type Operation, type ProjectConfig, type ProjectPlan } from './types.ts';

export const PROJECT_COMMANDS = ['init', 'plan', 'apply', 'restore', 'revert', 'recover', 'list', 'check', 'doctor', 'import', 'recommend', 'impact', 'verify', 'explain', 'diff'];

export const PROJECT_USAGE = `Project commands (run in the project root, or pass --project <dir>):
  init [--host <ids>]        Write dbg-skills.json. Hosts: ${HOST_IDS.join(', ')}.
  plan <owner/name> --ref <ref> --skill <names> [--recipe <file>]
                             Plan an install. Changes nothing in the project.
  plan --update <owner/name> [--ref <ref>]
  plan --remove <names>
  plan --sync                Follow a changed host list and put back missing files.
                             Add --output <file> to any plan to save it, and
                             --security <file> to check it against saved reports
                             from "dbg-skills security".
  explain <owner/name> --ref <ref> --skill <names> [--recipe <file>]
                             Show what a skill needs from its pack and why, and
                             whether it can be installed without the rest.
  diff <owner/name> --from <ref> --ref <ref> --skill <names> [--recipe <file>]
                             Show what changed in a skill, and in what it needs,
                             between two versions. Installs nothing.
  impact <plan file> [--offline]
                             Show what a saved plan changes about each skill.
  apply <plan file>          Apply exactly that plan, or nothing.
  restore [--offline]        Put back what the lock lists, byte for byte.
  revert [--dry-run]         Undo the last change made on this machine.
  recover                    Clean up after an interrupted change.
  list                       Installed skills and the state of their files.
  check                      Ask GitHub whether locked refs moved.
  doctor [--security <file>] Check the project's setup.
  verify                     Compare the project with its lock, for CI. Offline.
  import                     Show skills that other installers put here, and the
                             plans that would replace them. Changes nothing.
  recommend <task> [--package <dir>] [--license <ids>] [--data <dir>]
                             Suggest at most two skills from the local catalog
                             for a task in plain words, or none. Works offline
                             and changes nothing.

--json prints machine-readable output. Exit codes: 0 done, 1 failed, 2 wrong
usage, 3 blocked plan, edited files, moved refs or problems found.`;

interface Output {
  code: number;
  json: unknown;
  text: string;
}

export async function projectMain(argv: string[], injected?: SourceProvider): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        project: { type: 'string' },
        host: { type: 'string' },
        ref: { type: 'string' },
        from: { type: 'string' },
        skill: { type: 'string', multiple: true },
        recipe: { type: 'string' },
        security: { type: 'string' },
        update: { type: 'string' },
        remove: { type: 'string', multiple: true },
        sync: { type: 'boolean' },
        output: { type: 'string' },
        offline: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        json: { type: 'boolean' },
        package: { type: 'string' },
        license: { type: 'string', multiple: true },
        data: { type: 'string' },
      },
    });
  } catch (error) {
    return usage(error instanceof Error ? error.message : 'Invalid arguments.');
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  const allowed: Record<string, string[]> = {
    init: ['host'],
    plan: ['ref', 'skill', 'recipe', 'update', 'remove', 'sync', 'output', 'security'],
    doctor: ['security'],
    restore: ['offline'],
    apply: ['offline'],
    revert: ['dry-run', 'offline'],
    impact: ['offline'],
    explain: ['ref', 'skill', 'recipe'],
    diff: ['from', 'ref', 'skill', 'recipe'],
    recommend: ['package', 'license', 'data'],
  };
  const extra = Object.keys(values).find((name) => !['project', 'json', ...(allowed[command] ?? [])].includes(name));
  if (extra) return usage(`${command} does not take --${extra}.`);
  if (rest.length > (['plan', 'apply', 'impact', 'recommend', 'explain', 'diff'].includes(command) ? 1 : 0)) return usage(`Unexpected argument: ${rest.at(-1)}`);

  try {
    const root = await realpath(resolve(values.project ?? '.')).catch(() => {
      throw new ScanError('not-found', 'The project folder does not exist.');
    });
    const provider = injected ?? new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined });
    const cache = defaultCache();
    const trust = ['plan', 'apply', 'restore', 'revert', 'doctor', 'recommend', 'impact', 'verify', 'explain', 'diff'].includes(command) ? await readTrust() : null;
    const security = values.security === undefined ? null : parseSecurityReports(await readFile(values.security, 'utf8').catch(() => {
      throw new ScanError('not-found', 'Could not read the security report file.');
    }));
    const writer = { root, cache, trust, provider: values.offline ? null : provider };
    let output: Output;
    switch (command) {
      case 'init':
        output = await init(root, values.host);
        break;
      case 'plan': {
        const change = await parseChange(rest[0], values);
        if (typeof change === 'string') return usage(change);
        const plan = await planChange({ root, cache, provider, trust, security }, change);
        if (values.output) await writeFile(values.output, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');
        output = { code: plan.status === 'blocked' ? 3 : 0, json: plan, text: describePlan(plan, values.output) };
        break;
      }
      case 'apply': {
        if (!rest[0]) return usage('apply needs a plan file.');
        const plan = await readPlan(rest[0]);
        const result = await applyPlan(writer, plan);
        const help = plan.lock.sources.length > 0 ? ['', 'Start a new session, then call a skill to confirm that it loaded:', ...invocationHelp(plan.lock).map((line) => `  ${line}`)] : [];
        output = { code: 0, json: { status: 'applied', ...result }, text: [describeResult(result, 'Applied'), ...help].join('\n') };
        break;
      }
      case 'impact': {
        if (!rest[0]) return usage('impact needs a plan file.');
        const impact = await planImpact({ root, cache, trust, provider: writer.provider, now: new Date() }, await readPlan(rest[0]));
        output = { code: impact.recommendation === 'blocked' ? 3 : 0, json: impact, text: describeImpact(impact) };
        break;
      }
      case 'explain': {
        const skills = split(values.skill);
        if (!rest[0] || !values.ref || skills.length === 0) return usage('explain needs <owner/name>, --ref and --skill.');
        const result = await explainPack({ provider, repository: rest[0], ref: values.ref, skills, recipe: await readRecipe(values.recipe), trust });
        output = { code: ['installable', 'needs-consent'].includes(result.verdict) ? 0 : 3, json: result, text: describeExplanation(result) };
        break;
      }
      case 'diff': {
        const skills = split(values.skill);
        if (!rest[0] || !values.from || !values.ref || skills.length === 0) return usage('diff needs <owner/name>, --from, --ref and --skill.');
        const result = await diffPack({ provider, repository: rest[0], from: values.from, ref: values.ref, skills, recipe: await readRecipe(values.recipe), trust, now: new Date() });
        output = { code: 0, json: result, text: describeDiff(result) };
        break;
      }
      case 'verify': {
        const proof = await verifyProject(root, trust);
        output = { code: proof.result === 'pass' ? 0 : 3, json: proof, text: describeProof(proof) };
        break;
      }
      case 'restore': {
        const result = await restore(writer);
        output = { code: result.keptEdits.length > 0 ? 3 : 0, json: { status: result.keptEdits.length > 0 ? 'edited' : 'restored', ...result }, text: describeResult(result, 'Restored') };
        break;
      }
      case 'revert': {
        const result = await revert(writer, { dryRun: values['dry-run'] });
        output = { code: 0, json: { status: values['dry-run'] ? 'preview' : 'reverted', ...result }, text: describeResult(result, values['dry-run'] ? 'Would revert' : 'Reverted') };
        break;
      }
      case 'recover': {
        const recovered = await recover(writer);
        output = { code: 0, json: { recovered }, text: recovered ? 'Cleaned up the interrupted change.' : 'No change was interrupted.' };
        break;
      }
      case 'list':
        output = await list(root);
        break;
      case 'check': {
        const sources = await checkUpstream(root, provider);
        const moved = sources.some((source) => !['current', 'pinned'].includes(source.state));
        const lines = sources.map((source) => `${source.repository} ${source.ref}: ${source.state}${source.upstream && source.upstream !== source.locked ? ` (${source.locked} -> ${source.upstream})` : ''}`);
        output = { code: moved ? 3 : 0, json: { sources }, text: lines.join('\n') || 'Nothing is installed in this project.' };
        break;
      }
      case 'recommend': {
        if (!rest[0]?.trim()) return usage('recommend needs a task, such as "write tests for the parser".');
        const licenses = values.license === undefined ? null : split(values.license);
        const unknown = licenses?.find((id) => !KNOWN_IDS.includes(id));
        if (licenses?.length === 0 || unknown) return usage(`--license takes SPDX ids that dbg-skills can recognize: ${KNOWN_IDS.join(', ')}.`);
        const registry = await Registry.open(resolve(values.data ?? '.dbg-registry'));
        if (registry.generation === 0) throw new ScanError('not-found', 'There is no local catalog here. Make one with "dbg-skills registry ingest", or try "dbg-skills registry demo --no-serve".');
        const config = (await readProjectFile(root, CONFIG_FILE)) === null ? null : await readConfig(root);
        const result = recommend({
          task: rest[0].slice(0, 2_000),
          catalog: new CatalogQuery(registry),
          policy: { hosts: config?.hosts ?? (await detectHosts(root)), allowPrivileged: config?.allowPrivileged ?? false, licenses },
          inventory: await takeInventory(root, await packageFolder(root, values.package)),
          lock: (await readLock(root)).lock,
          trust,
        });
        output = { code: 0, json: result, text: describeRecommendation(result) };
        break;
      }
      case 'import': {
        const preview = await previewImport(root);
        output = { code: 0, json: preview, text: describeImport(preview) };
        break;
      }
      default: {
        const report = await doctor(root, trust, security);
        const lines = [...report.problems.map((item) => `Problem: ${item.message}`), ...report.notes.map((note) => `Note: ${note}`)];
        output = { code: report.problems.length > 0 ? 3 : 0, json: report, text: [report.problems.length === 0 ? 'No problems found.' : null, ...lines].filter(Boolean).join('\n') };
      }
    }
    process.stdout.write(values.json ? `${JSON.stringify(output.json, null, 2)}\n` : `${output.text.split('\n').map(visible).join('\n')}\n`);
    return output.code;
  } catch (error) {
    const safe = error instanceof ScanError ? toSafeError(error) : { code: 'internal', message: `Unexpected failure${(error as NodeJS.ErrnoException)?.code ? ` (${(error as NodeJS.ErrnoException).code})` : ''}.` };
    process.stderr.write(values.json ? `${JSON.stringify({ schemaVersion: 'dbg.error/v1', error: safe })}\n` : `${visible(safe.message)}\n`);
    return 1;
  }
}

function usage(message: string): number {
  process.stderr.write(`${message}\n\n${PROJECT_USAGE}\n`);
  return 2;
}

const split = (items: string[] | undefined): string[] => (items ?? []).flatMap((item) => item.split(',')).map((item) => item.trim()).filter(Boolean);

async function parseChange(
  repository: string | undefined,
  values: { ref?: string; skill?: string[]; recipe?: string; update?: string; remove?: string[]; sync?: boolean },
): Promise<Change | string> {
  const kinds = [repository, values.update, values.remove, values.sync].filter((item) => item !== undefined).length;
  if (kinds !== 1) return 'plan needs exactly one of: <owner/name>, --update, --remove or --sync.';
  if (repository !== undefined) {
    const skills = split(values.skill);
    if (!values.ref || skills.length === 0) return 'plan <owner/name> needs --ref and --skill.';
    return { kind: 'add', repository, ref: values.ref, skills, recipe: await readRecipe(values.recipe) };
  }
  if (values.skill) return '--skill only goes with plan <owner/name>.';
  if (values.update !== undefined) return { kind: 'update', repository: values.update, ref: values.ref, recipe: await readRecipe(values.recipe) };
  if (values.ref || values.recipe) return '--ref and --recipe need a repository.';
  if (values.remove) return split(values.remove).length > 0 ? { kind: 'remove', skills: split(values.remove) } : '--remove needs a skill name.';
  return { kind: 'sync' };
}

async function readRecipe(path: string | undefined): Promise<Recipe | undefined> {
  if (path === undefined) return undefined;
  const text = await readFile(path, 'utf8').catch(() => {
    throw new ScanError('not-found', 'Could not read the recipe file.');
  });
  return parseJson(text, 'The recipe') as Recipe;
}

async function readPlan(path: string): Promise<ProjectPlan> {
  return parsePlan(await readFile(path, 'utf8').catch(() => {
    throw new ScanError('not-found', 'Could not read the plan file.');
  }));
}

/** `--package`, as a path inside the project. Links that lead outside are refused. */
async function packageFolder(root: string, value: string | undefined): Promise<string> {
  if (value === undefined) return '';
  const inside = relative(root, await realpath(resolve(root, value)).catch(() => {
    throw new ScanError('not-found', 'The --package folder does not exist.');
  }));
  if (isAbsolute(inside) || inside.split(sep)[0] === '..') throw new ScanError('invalid-input', '--package must be a folder inside the project.');
  return inside.split(sep).join('/');
}

async function init(root: string, host: string | undefined): Promise<Output> {
  if ((await readProjectFile(root, CONFIG_FILE)) !== null) throw new ScanError('conflict', `${CONFIG_FILE} already exists. Edit it to change hosts.`);
  const detected = await detectHosts(root);
  const hosts = checkHosts(host === undefined ? (detected.length > 0 ? detected : HOST_IDS) : split([host]), '--host');
  const config: ProjectConfig = { schemaVersion: CONFIG_SCHEMA_VERSION, hosts, allowPrivileged: false };
  await writeFileAtomic(join(root, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
  return { code: 0, json: config, text: `Wrote ${CONFIG_FILE} for ${hosts.map((id) => HOSTS[id].label).join(' and ')}.` };
}

async function list(root: string): Promise<Output> {
  const { lock } = await readLock(root);
  if (!lock || lock.sources.length === 0) return { code: 0, json: { sources: [], files: [] }, text: 'Nothing is installed in this project.' };
  const files = await fileStates(root, lock);
  const lines = lock.sources.flatMap((source) => [
    `${source.alias} ${source.requestedRef} (${source.commit})`,
    ...source.skills.map((skill) => `  ${skill.name}${skill.requested ? '' : ' (required by another skill)'}${skill.privileges.length > 0 ? ` [${skill.privileges.join('; ')}]` : ''}\n    license evidence: ${licenseText(skill.license)}`),
  ]);
  const bad = files.filter((file) => file.state !== 'ok');
  return { code: bad.length > 0 ? 3 : 0, json: { sources: lock.sources, files }, text: [...lines, ...bad.map((file) => `${file.path}: ${file.state}`)].join('\n') };
}

function describeImport(preview: ImportPreview): string {
  if (preview.skills.length === 0) return 'No skills from other installers were found.';
  // Names come from project files, so they can't be trusted to be plain text.
  const plain = (value: string) => value.replace(/[^\x20-\x7e]/g, '?');
  const tools = { skills: 'npm skills', gh: 'GitHub CLI' };
  const changes = { no: 'no local changes', yes: 'has local changes', unknown: 'local changes unknown' };
  const lines = preview.skills.flatMap((skill) => [
    `${plain(skill.name)}${skill.tool ? ` (${tools[skill.tool]})` : ''}: ${skill.repository ? `${skill.repository} ${skill.ref ?? 'at an unknown version'}, ${skill.folders.length > 0 ? changes[skill.localChanges] : 'not on disk'}` : 'no usable source'}`,
    ...(skill.problem ? [`  ${plain(skill.problem)}`] : []),
  ]);
  if (preview.plans.length > 0) lines.push('', 'To move them to dbg-skills, first remove the old folders with the tool that made them or by hand. Then review these plans:', ...preview.plans.map((plan) => `  ${plan.command}`));
  return [...lines, ...preview.notes.map((note) => `Note: ${note}`), 'Nothing was changed.'].join('\n');
}

function describeOperation(operation: Operation): string {
  const verb = operation.after === null ? 'delete' : operation.before === null ? 'create' : 'replace';
  return `  ${verb.padEnd(7)} ${operation.path}`;
}

function describePlan(plan: ProjectPlan, output: string | undefined): string {
  if (plan.status === 'blocked') {
    return ['Blocked. Nothing can be installed until this is settled:', ...plan.blockers.map((item) => `  - ${item.message}`), ...plan.notes.map((note) => `Note: ${note}`)].join('\n');
  }
  const lines = plan.status === 'no-changes'
    ? ['Nothing to change.']
    : [
        `${plan.operations.length} file change${plan.operations.length === 1 ? '' : 's'}:`,
        ...plan.operations.map(describeOperation),
        '',
        'Skills after this change:',
        ...(plan.lock.sources.length === 0 ? ['  none'] : []),
        ...plan.lock.sources.flatMap((source) => source.skills.map((skill) => `  ${skill.name}${skill.requested ? '' : ' (required by another skill)'} from ${source.alias} at ${source.commit}\n    license evidence: ${licenseText(skill.license)}${skill.privileges.length > 0 ? `\n    can also: ${skill.privileges.join('; ')}` : ''}`)),
      ];
  lines.push(...plan.keptEdits.map((path) => `Kept: ${path} has your edits and stays as it is.`), ...plan.notes.map((note) => `Note: ${note}`));
  if (plan.status === 'ready') lines.push('', output ? `To apply it: dbg-skills apply ${output}` : 'Nothing was changed. Add --output <file> to save this plan and apply it.');
  return lines.join('\n');
}

function describeResult(result: ApplyResult, verb: string): string {
  const count = result.operations.length;
  return [
    result.recovered ? 'Cleaned up an interrupted change first.' : null,
    `${verb} ${count} file change${count === 1 ? '' : 's'}${count > 0 ? ':' : '.'}`,
    ...result.operations.map(describeOperation),
    ...result.keptEdits.map((path) => `Kept: ${path} has your edits and stays as it is.`),
  ].filter((line) => line !== null).join('\n');
}
