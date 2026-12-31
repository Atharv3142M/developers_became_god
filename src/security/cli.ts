// dbg-skills security: static analysis of one skill and everything it needs.

import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { visible } from '../evidence/findings.ts';
import { GitHubProvider } from '../providers/github.ts';
import { ScanError, toSafeError } from '../scanner/errors.ts';
import type { Recipe, SourceProvider } from '../scanner/types.ts';
import { defaultAnalysisCache } from './cache.ts';
import { selectClosure } from './closure.ts';
import { nativeProvider } from './native.ts';
import { parseExceptions } from './policy.ts';
import type { SecurityProvider } from './provider.ts';
import { makeSecurityReport } from './report.ts';
import { findSkillSpector, SKILLSPECTOR_VERSION, skillSpectorProvider, skillSpectorVersion } from './skillspector.ts';
import type { SecurityReport } from './types.ts';

export const SECURITY_USAGE = `Security commands:
  security <owner/name> --ref <branch|tag|sha> --skill <name|path>
         [--recipe <file>] [--provider native|skillspector|all]
         [--advisories <dir>] [--exceptions <file>] [--json] [--output <file>]
                             Analyze one skill and everything it needs, without
                             running it. --json and --output give a list with one
                             dbg.security/v1 report per provider.
  security status [--json]   Is the optional SkillSpector scanner installed?
                             It is never installed for you.
Exit code 3 means that something blocks the skill or needs a person.`;

const INSTALL = `Install SkillSpector ${SKILLSPECTOR_VERSION} (Python 3.12 to 3.15) in its own environment:
  python3 -m venv skillspector-env
  skillspector-env/bin/pip install --only-binary :all: skillspector==${SKILLSPECTOR_VERSION}
Then set DBG_SKILLSPECTOR to the full path of skillspector-env/bin/skillspector.
On Windows the folder is Scripts instead of bin. docs/security-scanning.md
describes an install with a checked hash for every package.`;

export async function securityMain(argv: string[], source?: SourceProvider): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        ref: { type: 'string' },
        skill: { type: 'string' },
        recipe: { type: 'string' },
        provider: { type: 'string' },
        advisories: { type: 'string' },
        exceptions: { type: 'string' },
        json: { type: 'boolean' },
        output: { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch {
    return usage();
  }
  const { values, positionals: [repository, ...rest] } = parsed;
  if (values.help) {
    process.stdout.write(`${SECURITY_USAGE}\n`);
    return 0;
  }
  if (repository === 'status') {
    const { json, ...others } = values;
    return rest.length > 0 || Object.keys(others).length > 0 ? usage() : status(json ?? false);
  }
  const which = values.provider ?? 'native';
  if (!repository || rest.length > 0 || !values.ref || !values.skill || !['native', 'skillspector', 'all'].includes(which)) return usage();
  if (values.advisories !== undefined && which === 'native') return usage();

  const stop = new AbortController();
  const interrupt = () => stop.abort();
  try {
    const recipe = values.recipe ? ((await readJson(values.recipe, 'recipe')) as Recipe) : null;
    const exceptions = values.exceptions ? parseExceptions(await readJson(values.exceptions, 'exceptions'), new Date()) : [];
    const closure = await selectClosure({ provider: source ?? new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined }), repository, ref: values.ref, skill: values.skill, recipe });
    const providers: SecurityProvider[] = [];
    if (which !== 'skillspector') providers.push(nativeProvider);
    if (which !== 'native') {
      const found = await findSkillSpector();
      providers.push(skillSpectorProvider({ command: found ? [found] : null, advisories: values.advisories, cache: defaultAnalysisCache() }));
    }
    // From here on there can be a temporary folder and a running scanner to clean up.
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);
    const reports: SecurityReport[] = [];
    for (const provider of providers) reports.push(await makeSecurityReport({ closure, provider, exceptions, signal: stop.signal }));
    if (stop.signal.aborted) {
      process.stderr.write('Stopped. No report was written.\n');
      return 1;
    }
    const text = values.json || values.output ? `${JSON.stringify(reports, null, 2)}\n` : `${reports.map(describeReport).join('\n')}${which === 'native' ? NATIVE_ONLY : ''}`;
    if (values.output) await writeFile(values.output, text, 'utf8');
    else process.stdout.write(text);
    return reports.every((report) => report.policy.decision === 'no-blocking-findings') ? 0 : 3;
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ schemaVersion: 'dbg.error/v1', error: toSafeError(error) })}\n`);
    return 1;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

const NATIVE_ONLY = '\nOnly the built-in checks ran. SkillSpector was not used. See --provider.\n';

function usage(): number {
  process.stderr.write(`${SECURITY_USAGE}\n`);
  return 2;
}

async function readJson(path: string, what: string): Promise<unknown> {
  const text = await readFile(path, 'utf8').catch(() => {
    throw new ScanError('invalid-input', `Could not read the ${what} file.`);
  });
  try {
    return JSON.parse(text);
  } catch {
    throw new ScanError('invalid-input', `The ${what} file is not valid JSON.`);
  }
}

async function status(json: boolean): Promise<number> {
  const path = await findSkillSpector();
  const version = path ? await skillSpectorVersion([path]) : null;
  const state = !path ? 'not-found' : version === null ? 'not-working' : version === SKILLSPECTOR_VERSION ? 'ready' : 'unsupported-version';
  if (json) {
    process.stdout.write(`${JSON.stringify({ provider: 'skillspector', state, path, version, supported: SKILLSPECTOR_VERSION }, null, 2)}\n`);
  } else {
    const lines = {
      'not-found': process.env.DBG_SKILLSPECTOR ? 'DBG_SKILLSPECTOR is set, but it is not the full path of a program.' : 'SkillSpector was not found.',
      'not-working': `${path} did not report a version.`,
      'unsupported-version': `${path} is version ${version}. DBG supports ${SKILLSPECTOR_VERSION} only.`,
      ready: `SkillSpector ${version} is ready: ${path}`,
    };
    process.stdout.write(`Built-in checks: ready.\n${lines[state]}\n${state === 'ready' ? '' : `\n${INSTALL}\n`}`);
  }
  return state === 'ready' ? 0 : 3;
}

/** A report as plain text. Upstream values cannot hide, reorder or control the output. */
export function describeReport(report: SecurityReport): string {
  const { provider, scope, policy, subject } = report;
  const lines: string[] = [];
  const add = (label: string, values: string[]) => values.forEach((value, index) => lines.push(`${(index === 0 ? label : '').padEnd(14)}${visible(value)}`));
  add('Provider', [provider.name === 'dbg-static' ? `DBG built-in checks, rules ${provider.rules}` : `SkillSpector ${provider.version ?? '(no version)'}`]);
  add('Skill', [subject.skill, `commit ${subject.commit}`, `closure ${subject.closureDigest ?? 'could not be established'}`]);
  add('Analysis', [report.state, ...report.reasons.map((item) => item.message)]);
  add('Files', [scope.analyzed === null ? 'none analyzed' : `${scope.analyzed} of ${scope.files} analyzed`, ...scope.omitted.map((item) => `left out: ${item.path} (${item.reason})`)]);
  if (provider.name === 'skillspector') {
    add('Advisories', [report.advisories.state === 'not-checked' ? 'dependencies were not looked up' : `${report.advisories.state}, snapshot from ${report.advisories.snapshot?.takenAt}`]);
  }
  add('Findings', report.findings.length === 0 ? ['none reported'] : report.findings.map((item) => `${item.severity}: ${item.rule}${item.path ? ` at ${item.path}${item.line ? `:${item.line}` : ''}` : ''}: ${item.message}${item.excerpt ? ` [${item.excerpt}]` : ''}`));
  add('Set aside', report.suppressed.map((item) => `${item.finding.severity}: ${item.finding.rule} at ${item.finding.path ?? 'no file'}, by ${item.by}: ${item.reason}`));
  add('Decision', [policy.decision, ...policy.reasons]);
  return `${lines.join('\n')}\n`;
}
