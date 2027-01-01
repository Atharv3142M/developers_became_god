// NVIDIA SkillSpector as an optional security provider. It is a separate Python
// program that the user installs. DBG starts it without a shell, model use or
// network lookups, and trusts nothing it prints until every expectation below
// holds. Observed behavior and reasons: docs/adr/0005-external-skill-scanner.md.

import { createReadStream } from 'node:fs';
import { access, constants, readdir, realpath, stat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { isWithin, relativeTo } from '../scanner/paths.ts';
import type { AnalysisCache } from './cache.ts';
import { withStage, type Closure, type ClosureFile, type Stage } from './closure.ts';
import { run, type RunResult } from './process.ts';
import { emptyAnalysis, NOT_CHECKED, type Analysis, type SecurityProvider } from './provider.ts';
import { clean, MAX_EXCERPT, MAX_MESSAGE } from './text.ts';
import { SEVERITIES, type SecurityFinding, type SecurityReason, type Severity } from './types.ts';

/** The only version whose options and output were checked. */
export const SKILLSPECTOR_VERSION = '2.14.0';

/** Raise this when the way DBG reads the output changes, so older cached results are not used. */
export const ADAPTER = 1;
const ARGS = ['scan', '--no-llm', '--format', 'json', '--fail-on-incomplete', '--'];
const MAX_FINDINGS = 1_000;
/** Analyzers that need a model. DBG keeps them off. */
const MODEL_ANALYZERS = /^(?:semantic_|meta_analyzer$)/;

export interface SkillSpectorOptions {
  /** The program and any leading arguments. Null means that none was found. */
  command: string[] | null;
  /** Folder with `PyPI/all.zip` and `npm/all.zip` from OSV. */
  advisories?: string | null;
  cache?: AnalysisCache | null;
  timeoutMs?: number;
  maxOutput?: number;
}

/** `DBG_SKILLSPECTOR`, or `skillspector` in an absolute folder of PATH. */
export async function findSkillSpector(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  const windows = process.platform === 'win32';
  const usable = async (path: string) => {
    try {
      await access(path, windows ? constants.F_OK : constants.X_OK);
      return (await stat(path)).isFile();
    } catch {
      return false;
    }
  };
  if (env.DBG_SKILLSPECTOR)
    return isAbsolute(env.DBG_SKILLSPECTOR) && (await usable(env.DBG_SKILLSPECTOR)) ? env.DBG_SKILLSPECTOR : null;
  for (const dir of (env.PATH ?? env.Path ?? '').split(windows ? ';' : ':')) {
    const path = join(dir, windows ? 'skillspector.exe' : 'skillspector');
    if (isAbsolute(dir) && (await usable(path))) return path;
  }
  return null;
}

/** The version the program reports, or null when it gives no usable answer. */
export async function skillSpectorVersion(
  command: string[],
  timeoutMs = 30_000,
  signal?: AbortSignal,
): Promise<string | null> {
  return withStage([], async (stage) => {
    const result = await run([...command, '--version'], {
      cwd: stage.home,
      env: environment(stage.home, stage.empty),
      timeoutMs,
      maxOutput: 4_096,
      signal,
    });
    if (result.stopped !== null || result.code !== 0) return null;
    return (
      /^SkillSpector v(\d{1,5}\.\d{1,5}\.\d{1,5}[\w.+-]{0,40})\s*$/.exec(
        new TextDecoder().decode(result.stdout),
      )?.[1] ?? null
    );
  });
}

/** Nothing from the user's environment: no keys, tokens, proxies or Python settings. */
function environment(home: string, advisories: string): Record<string, string> {
  const base = {
    // A folder without a snapshot also keeps SkillSpector from asking osv.dev.
    SKILLSPECTOR_OSV_DB_PATH: advisories,
    LANGSMITH_TRACING: 'false',
    LANGCHAIN_TRACING_V2: 'false',
    PYTHONNOUSERSITE: '1',
    PYTHONSAFEPATH: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONUTF8: '1',
    NO_COLOR: '1',
  };
  if (process.platform !== 'win32')
    return { ...base, HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' };
  const system = process.env.SystemRoot ?? 'C:\\Windows';
  return {
    ...base,
    USERPROFILE: home,
    APPDATA: home,
    LOCALAPPDATA: home,
    TEMP: home,
    TMP: home,
    SystemRoot: system,
    PATH: join(system, 'System32'),
  };
}

/** Why a result cannot be used. The message is DBG's own text. */
class Refused extends Error {
  readonly reason: SecurityReason;
  readonly usedModel: boolean;
  constructor(code: string, message: string, usedModel = false) {
    super(message);
    this.reason = { code, message };
    this.usedModel = usedModel;
  }
}

/** The settings a SkillSpector run records in its report, for these targets. */
export function skillSpectorConfig(targets: string[], timeoutMs = 300_000, maxOutput = 33_554_432): string {
  return `sha256:${sha256Hex(JSON.stringify({ adapter: ADAPTER, args: ARGS, timeoutMs, maxOutput, targets }))}`;
}

export function skillSpectorProvider(options: SkillSpectorOptions): SecurityProvider {
  const timeoutMs = options.timeoutMs ?? 300_000;
  const maxOutput = options.maxOutput ?? 33_554_432;
  const describe = (version: string | null, targets: string[], usedModel = false): Analysis['provider'] => ({
    name: 'skillspector',
    version,
    rules: null,
    config: skillSpectorConfig(targets, timeoutMs, maxOutput),
    usedModel,
  });
  return {
    name: 'skillspector',
    refuse: (reasons) => emptyAnalysis(describe(null, []), 'failed', reasons, new Date().toISOString()),
    async analyze(closure, signal) {
      const startedAt = new Date().toISOString();
      const targets = scanTargets(closure);
      const unavailable = (version: string | null, code: string, message: string) =>
        emptyAnalysis(describe(version, targets), 'unavailable', [{ code, message }], startedAt);
      if (!options.command)
        return unavailable(null, 'not-installed', 'SkillSpector was not found. Run "dbg-skills security status".');
      const version = await skillSpectorVersion(options.command, Math.min(timeoutMs, 30_000), signal);
      if (signal?.aborted)
        return emptyAnalysis(
          describe(version, targets),
          'failed',
          [{ code: 'aborted', message: 'The analysis was stopped.' }],
          startedAt,
        );
      if (version === null) return unavailable(null, 'not-working', 'SkillSpector did not report a version.');
      if (version !== SKILLSPECTOR_VERSION)
        return unavailable(
          version,
          'unsupported-version',
          `SkillSpector ${version} is not supported. DBG was checked with ${SKILLSPECTOR_VERSION} only.`,
        );
      const provider = describe(version, targets);

      let advisories: Snapshot | null = null;
      try {
        advisories = options.advisories ? await readSnapshot(options.advisories) : null;
      } catch (error) {
        return emptyAnalysis(provider, 'failed', [reasonOf(error)], startedAt);
      }
      const key = { closureDigest: closure.subject.closureDigest, provider, advisories: advisories?.record ?? null };
      // Without a digest, two different closures would share one key.
      const cache = closure.subject.closureDigest === null ? null : options.cache;
      const known = await cache?.get(key);
      if (known) return known;

      const deadline = Date.now() + timeoutMs;
      const command = options.command;
      const analysis = await withStage(closure.files, async (stage) => {
        const results: TargetResult[] = [];
        let failure: Refused | null = null;
        for (const target of targets) {
          try {
            const files = closure.files.filter((file) => isWithin(file.path, target));
            const result = await run([...command, ...ARGS, join(stage.root, ...target.split('/'))], {
              cwd: stage.home,
              env: environment(stage.home, advisories?.dir ?? stage.empty),
              timeoutMs: Math.max(1, deadline - Date.now()),
              maxOutput,
              signal,
            });
            results.push(readResult(result, target, files));
          } catch (error) {
            if (!(error instanceof Refused)) throw error;
            failure = error;
            break;
          }
        }
        // Checked after a failure as well, because earlier results of this run may still be used.
        failure = (await tamperedWith(stage, advisories)) ?? failure;
        if (failure && (results.length === 0 || TRUST_LOST.has(failure.reason.code))) {
          return emptyAnalysis({ ...provider, usedModel: failure.usedModel }, 'failed', [failure.reason], startedAt);
        }
        return combine(provider, closure.files, targets, results, failure, advisories, startedAt);
      });
      if (analysis.state === 'complete') await cache?.put(key, analysis);
      return analysis;
    },
  };
}

/** After one of these, earlier results of the same run are not used either. */
const TRUST_LOST = new Set(['model-used', 'online-lookup', 'files-changed', 'advisories-changed', 'aborted']);

function reasonOf(error: unknown): SecurityReason {
  if (error instanceof Refused) return error.reason;
  throw error;
}

async function tamperedWith(stage: Stage, advisories: Snapshot | null): Promise<Refused | null> {
  if (!(await stage.intact())) return new Refused('files-changed', 'The staged files changed while SkillSpector ran.');
  if (advisories && !(await advisories.unchanged()))
    return new Refused('advisories-changed', 'The advisory snapshot changed while SkillSpector ran.');
  return null;
}

/**
 * Each skill folder on its own, because some checks need its SKILL.md at the
 * top. The whole tree as well when a file lies outside every skill folder.
 */
export function scanTargets(closure: Pick<Closure, 'skills' | 'files'>): string[] {
  const folders = [...new Set(closure.skills.map((skill) => skill.path))];
  const outside = closure.files.some((file) => !folders.some((folder) => isWithin(file.path, folder)));
  return outside ? [...folders, ''] : folders;
}

// ---------------------------------------------------------------------------
// Advisory snapshot
// ---------------------------------------------------------------------------

interface Snapshot {
  dir: string;
  record: { digest: string; takenAt: string };
  unchanged(): Promise<boolean>;
}

/** The digest of the advisory snapshot that a scan at this folder would use. */
export async function advisoryDigest(path: string): Promise<string> {
  return (await readSnapshot(path)).record.digest;
}

async function readSnapshot(path: string): Promise<Snapshot> {
  const dir = await realpath(path).catch(() => {
    throw new Refused('no-advisories', 'The advisory folder could not be read.');
  });
  const found: Array<{ path: string; line: string; stamp: string; time: number }> = [];
  const stampOf = async (file: string) => {
    const info = await stat(file).catch(() => null);
    return info?.isFile() ? { stamp: `${info.size}:${info.mtimeMs}`, time: info.mtimeMs } : null;
  };
  for (const ecosystem of (await readdir(dir).catch(() => []))
    .filter((name) => name === 'PyPI' || name === 'npm')
    .sort(compareStrings)) {
    const file = join(dir, ecosystem, 'all.zip');
    const info = await stampOf(file);
    if (!info) continue;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    found.push({ path: file, line: `${ecosystem}\0${hash.digest('hex')}\n`, ...info });
  }
  if (found.length === 0) throw new Refused('no-advisories', 'The advisory folder has no PyPI/all.zip or npm/all.zip.');
  return {
    dir,
    record: {
      digest: `sha256:${sha256Hex(found.map((item) => item.line).join(''))}`,
      takenAt: new Date(Math.min(...found.map((item) => item.time))).toISOString(),
    },
    unchanged: async () =>
      (await Promise.all(found.map(async (item) => (await stampOf(item.path))?.stamp === item.stamp))).every(Boolean),
  };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

interface TargetResult {
  findings: SecurityFinding[];
  suppressed: Analysis['suppressed'];
  omitted: Analysis['omitted'];
  reasons: SecurityReason[];
  cautions: string[];
  lookedUp: boolean;
  score: number;
  recommendation: string;
}

type Json = Record<string, unknown>;

/** Every check that a result must pass. A surprise is never read as a clean result. */
export function readResult(
  result: Pick<RunResult, 'code' | 'stdout' | 'stopped'>,
  target: string,
  files: ClosureFile[],
): TargetResult {
  const stops: Record<NonNullable<RunResult['stopped']>, [string, string]> = {
    'not-started': ['not-started', 'SkillSpector could not be started.'],
    timeout: ['timeout', 'SkillSpector did not finish in time and was stopped.'],
    'too-much-output': ['too-much-output', 'SkillSpector printed too much and was stopped.'],
    aborted: ['aborted', 'The analysis was stopped.'],
    killed: ['killed', 'SkillSpector was stopped by the system.'],
  };
  if (result.stopped) throw new Refused(...stops[result.stopped]);
  if (result.code !== 0 && result.code !== 1)
    throw new Refused('scanner-error', `SkillSpector failed with exit code ${result.code}.`);
  const invalid = (what: string): never => {
    throw new Refused('unexpected-output', `SkillSpector gave output that DBG does not understand (${what}).`);
  };
  const object = (value: unknown, what: string): Json =>
    typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : invalid(what);
  const list = (value: unknown, what: string): Json[] =>
    Array.isArray(value) ? value.map((item) => object(item, what)) : invalid(what);
  const count = (value: unknown, what: string): number =>
    Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : invalid(what);

  let data: Json;
  try {
    data = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(result.stdout)), 'report');
  } catch (error) {
    if (error instanceof Refused) throw error;
    return invalid('not JSON');
  }
  const metadata = object(data.metadata, 'metadata');
  const coverage = object(data.analysis_completeness, 'completeness');
  const risk = object(data.risk_assessment, 'risk');

  // The mode that was asked for.
  if (metadata.skillspector_version !== SKILLSPECTOR_VERSION)
    throw new Refused('version-mismatch', 'The report names another SkillSpector version.');
  if (typeof metadata.llm_requested !== 'boolean' || !Array.isArray(metadata.inference_usage)) invalid('model use');
  if (
    metadata.llm_requested !== false ||
    metadata.llm_available !== false ||
    metadata.meta_analysis_applied !== false ||
    (metadata.inference_usage as unknown[]).length > 0
  ) {
    throw new Refused('model-used', 'The report does not confirm that no model was used.', true);
  }
  const lookup = object(metadata.osv_lookup, 'advisory lookup');
  if (lookup.source !== 'local')
    throw new Refused('online-lookup', 'The report does not confirm that the advisory lookup stayed offline.');
  if (data.execution_successful !== true || coverage.execution_successful !== true)
    throw new Refused('scanner-error', 'SkillSpector reported that the analysis failed.');

  // The files that were staged, no more and no fewer.
  const staged = new Map(files.map((file) => [relativeTo(file.path, target), file]));
  const seen = new Set<string>();
  for (const component of list(data.components, 'components')) {
    if (typeof component.path !== 'string') invalid('component path');
    const path = component.path as string;
    if (
      typeof component.outer_path === 'string' &&
      staged.has(component.outer_path.split('!/')[0]) &&
      path.startsWith(`${component.outer_path}!/`)
    )
      continue; // Inside an archive.
    const file = staged.get(path);
    if (!file || seen.has(path) || component.size_bytes !== file.bytes.byteLength)
      throw new Refused('files-mismatch', 'The report covers other files than the ones DBG staged.');
    seen.add(path);
  }
  if (seen.size !== staged.size) throw new Refused('files-mismatch', 'The report leaves out files that DBG staged.');

  let strayPath = false;
  const locate = (value: unknown): string | null => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') return invalid('path');
    const file = staged.get(value) ?? staged.get(value.split('!/')[0]);
    if (!file) strayPath = true;
    return file?.path ?? null;
  };
  const finding = (raw: Json): SecurityFinding => {
    const location = object(raw.location, 'location');
    const rule = typeof raw.id === 'string' && /^[A-Za-z0-9][\w.:-]{0,63}$/.test(raw.id) ? raw.id : invalid('rule');
    const severity = typeof raw.severity === 'string' ? raw.severity.toLowerCase() : 'unknown';
    const path = locate(location.file);
    const text = [raw.explanation, raw.pattern].find(
      (item): item is string => typeof item === 'string' && item.trim() !== '',
    );
    return {
      rule,
      category: typeof raw.category === 'string' ? clean(raw.category, 80) : null,
      severity: (SEVERITIES as readonly string[]).includes(severity) ? (severity as Severity) : 'unknown',
      path,
      line:
        path !== null &&
        location.file === relativeTo(path, target) &&
        Number.isSafeInteger(location.start_line) &&
        (location.start_line as number) > 0
          ? (location.start_line as number)
          : null,
      message: clean(text ?? 'No explanation was given.', MAX_MESSAGE),
      excerpt: typeof raw.finding === 'string' && raw.finding !== '' ? clean(raw.finding, MAX_EXCERPT) : null,
    };
  };
  const findings = list(data.issues, 'issues').map(finding);
  const suppressed = list(data.suppressed, 'suppressed').map((raw) => ({
    finding: finding(raw),
    reason:
      typeof raw.suppression_reason === 'string' ? clean(raw.suppression_reason, MAX_MESSAGE) : 'No reason was given.',
  }));
  if (
    count(data.suppressed_count, 'suppressed count') !== suppressed.length ||
    count(coverage.findings_after_filtering, 'finding count') > findings.length
  ) {
    throw new Refused('count-mismatch', 'The report lists fewer findings than it counts.');
  }

  // What it did not look at. SkillSpector calls a skill complete even when it skipped a binary file.
  const omitted: Analysis['omitted'] = [];
  const reasons: SecurityReason[] = [];
  const cautions: string[] = [];
  let missing = 0;
  for (const item of [
    ...list(coverage.ledger_exceptions, 'exceptions'),
    ...list(coverage.scope_exclusions, 'exclusions'),
  ]) {
    const code =
      typeof item.reason_code === 'string' && /^[a-z_]{1,64}$/.test(item.reason_code) ? item.reason_code : 'unknown';
    if (code === 'reference_missing') missing += 1;
    else {
      const path =
        typeof item.path === 'string'
          ? (staged.get(item.path)?.path ?? staged.get(item.path.split('!/')[0])?.path)
          : undefined;
      if (path) omitted.push({ path, reason: code.replaceAll('_', ' ') });
      else
        reasons.push({
          code: 'not-analyzed',
          message: `SkillSpector left something out: ${code.replaceAll('_', ' ')}.`,
        });
    }
  }
  if (missing > 0) cautions.push('The text names local files that are not in the skill.');
  if (
    list(coverage.analyzer_statuses, 'analyzers').some(
      (item) =>
        item.status !== 'completed' &&
        item.status !== 'not_applicable' &&
        !(item.status === 'disabled' && MODEL_ANALYZERS.test(String(item.analyzer_id))),
    )
  ) {
    reasons.push({ code: 'check-incomplete', message: 'Some of its checks did not finish.' });
  }
  const complete =
    coverage.is_complete === true && (coverage.status === 'complete' || coverage.status === 'complete_with_caveats');
  if (typeof coverage.is_complete !== 'boolean') invalid('completeness');
  if (!complete || count(coverage.scanned_components, 'scanned') !== count(coverage.total_components, 'total')) {
    reasons.push({ code: 'incomplete', message: 'SkillSpector says that its analysis is incomplete.' });
  }
  if (strayPath) reasons.push({ code: 'unknown-path', message: 'A finding names a file that DBG did not stage.' });

  // Exit code 1 means a critical finding, a score over 50 or an incomplete analysis.
  const score = count(risk.score, 'score');
  if (score > 100 || typeof risk.recommendation !== 'string' || !/^[A-Z_]{1,40}$/.test(risk.recommendation))
    invalid('risk');
  const expected = !complete || score > 50 || findings.some((item) => item.severity === 'critical') ? 1 : 0;
  if (result.code !== expected)
    throw new Refused('exit-mismatch', 'The exit code of SkillSpector does not match its report.');

  return {
    findings,
    suppressed,
    omitted,
    reasons,
    cautions,
    lookedUp: list(lookup.snapshots, 'snapshots').length > 0,
    score,
    recommendation: risk.recommendation as string,
  };
}

function combine(
  provider: Analysis['provider'],
  files: ClosureFile[],
  targets: string[],
  results: TargetResult[],
  failure: Refused | null,
  advisories: Snapshot | null,
  startedAt: string,
): Analysis {
  const reasons = results.flatMap((item) => item.reasons);
  const omitted = new Map(results.flatMap((item) => item.omitted).map((item) => [item.path, item]));
  if (failure) {
    reasons.push(failure.reason);
    for (const file of files) {
      const covered = targets.slice(0, results.length).some((target) => isWithin(file.path, target));
      if (!covered) omitted.set(file.path, { path: file.path, reason: 'not analyzed' });
    }
  }
  if (omitted.size > 0)
    reasons.push({ code: 'files-not-analyzed', message: 'Some files were not analyzed, or only in part.' });

  // The scan of the whole tree finds again what the folder scans found, sometimes with a longer path in the text.
  const keyOf = (item: SecurityFinding) =>
    JSON.stringify([item.rule, item.severity, item.path, item.line, item.path === null ? item.excerpt : null]);
  const once = <T>(items: T[], findingOf: (item: T) => SecurityFinding): T[] => {
    const known = new Map<string, T>();
    for (const item of items) if (!known.has(keyOf(findingOf(item)))) known.set(keyOf(findingOf(item)), item);
    return [...known.values()].sort((a, b) => compareFindings(findingOf(a), findingOf(b)));
  };
  const findings = once(
    results.flatMap((item) => item.findings),
    (item) => item,
  );
  const suppressed = once(
    results.flatMap((item) => item.suppressed),
    (item) => item.finding,
  );
  if (findings.length > MAX_FINDINGS || suppressed.length > MAX_FINDINGS)
    reasons.push({ code: 'too-many-findings', message: `Only the ${MAX_FINDINGS} most severe findings are listed.` });

  const unique = [...new Map(reasons.map((item) => [JSON.stringify(item), item])).values()];
  const worst = [...results].sort((a, b) => b.score - a.score)[0];
  const lookedUp = advisories !== null && results.some((item) => item.lookedUp);
  return {
    provider,
    state: unique.length > 0 ? 'partial' : 'complete',
    reasons: unique,
    findings: findings.slice(0, MAX_FINDINGS),
    suppressed: suppressed.slice(0, MAX_FINDINGS),
    analyzed: files.length - omitted.size,
    omitted: [...omitted.values()].sort((a, b) => compareStrings(a.path, b.path)),
    advisories: lookedUp
      ? {
          state: unique.length > 0 ? 'partial' : 'checked',
          mode: 'offline-snapshot',
          snapshot: (advisories as Snapshot).record,
        }
      : NOT_CHECKED,
    upstream: { recommendation: worst.recommendation, score: worst.score },
    cautions: [...new Set(results.flatMap((item) => item.cautions))],
    startedAt,
    finishedAt: new Date().toISOString(),
  };
}

export function compareFindings(a: SecurityFinding, b: SecurityFinding): number {
  const rank = (item: SecurityFinding) => (item.severity === 'unknown' ? -1 : SEVERITIES.indexOf(item.severity));
  return (
    rank(a) - rank(b) ||
    compareStrings(a.path ?? '', b.path ?? '') ||
    (a.line ?? 0) - (b.line ?? 0) ||
    compareStrings(a.rule, b.rule) ||
    compareStrings(a.excerpt ?? '', b.excerpt ?? '')
  );
}
