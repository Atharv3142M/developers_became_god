// Scans every standalone skill in the curated sources with the built-in checks,
// and with SkillSpector when it is installed, and writes one report per skill
// and provider. Reports keep upstream excerpts, so they stay out of git: the
// catalog build reads them with --security, and only the public form ships.
//
//   node scripts/scan-security-catalog.ts [--sources <file>] [--cache <folder>] [--output <folder>] [--skillspector] [--advisories <folder>] [--public <file>]
//
// --public writes the excerpt-free file that the site build reads (catalog/security.json).
//
// A report is reused only when its closure digest and provider version and
// configuration match what this run would produce. Anything else is scanned again.

import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scanRepository } from '../src/scanner/scan.ts';
import { fixedReason, selectClosure, type Closure, type PriorScan } from '../src/security/closure.ts';
import { remembering } from '../src/scanner/license.ts';
import { defaultAnalysisCache } from '../src/security/cache.ts';
import { NATIVE_PROVIDER, nativeProvider } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityProvider } from '../src/security/provider.ts';
import { makeSecurityReport } from '../src/security/report.ts';
import {
  advisoryDigest,
  findSkillSpector,
  scanTargets,
  skillSpectorConfig,
  skillSpectorProvider,
  skillSpectorVersion,
} from '../src/security/skillspector.ts';
import type { SecurityReport } from '../src/security/types.ts';
import type { ScanResult } from '../src/scanner/types.ts';
import {
  identityOf,
  isExpired,
  type Identity,
  PUBLIC_SECURITY_SCHEMA,
  publicSecurityFile,
  type PublicSecurityEntry,
  sameIdentity,
} from '../src/catalog/security.ts';
import type { CatalogSecurity } from '../src/catalog/types.ts';
import { compareStrings } from '../src/scanner/hash.ts';
import { checkManifestFiles, emptyManifest, sha256Of, writeManifest } from '../src/security/manifest.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { RULES_VERSION } from '../src/evidence/findings.ts';
import {
  parseCuratedSources,
  type CuratedSource,
  type CuratedSources,
  type Pin as CuratedPin,
} from './catalog-sources.ts';
import { MAX_WORKERS, type PoolJob, runPool, type Settled } from './scan-pool.ts';
import { GitProvider, type GitProviderOptions } from './git-provider.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** One provider of a run. `wanted` limits it to some skills: a skill it does not want is not run with it. */
interface ProviderRun {
  provider: SecurityProvider;
  identity: (closure: Closure) => Identity;
  wanted?: (closure: Closure) => boolean;
}

interface Options {
  /**
   * Skill id to digest, as the published catalog lists them. When given, other skills are not scanned: they are
   * left out on purpose. A listed skill whose digest differs from the pin is recorded as "catalog and pin disagree".
   */
  listed?: ReadonlyMap<string, string | null>;
  /**
   * The public file of an earlier run. SkillSpector then runs only for a skill with no published result for its digests
   * and the current version, and the published results are carried over for the others.
   */
  published?: readonly PublicSecurityEntry[];
  /** The one time the whole run uses for expiry: reuse, and the public file. */
  now: number;
  list: CuratedSources;
  cache: string;
  output: string;
  /** How many skills are scanned at once. The default is 1. */
  workers?: number;
  /** Stops the run: no new skill starts, and running ones are ended. Finished reports are kept. */
  signal?: AbortSignal;
  /** Where to fetch from. Only the tests change this; the scan reads GitHub. */
  remote?: GitProviderOptions['remote'];
  skillspector: boolean;
  advisories?: string;
  /** The longest time one skill may take, in milliseconds, across all providers. */
  skillTimeoutMs: number;
  /**
   * Runs inside the time limit before each attempt at a skill. Only the tests set it, to make an attempt slow on purpose.
   * It ends when the signal aborts, which happens at the time limit or when the run stops.
   */
  beforeAttempt?: (skill: string, attempt: number, signal: AbortSignal) => Promise<void>;
  log: (line: string) => void;
}

export interface Unfinished {
  skill: string;
  repository: string;
  /** Why no result exists: a timeout, or a skill the scanner blocks at this commit. */
  reason: string;
}

/**
 * Runs the work with at most `ms`. When the time runs out the work gets an abort
 * signal, which stops any scanner process it started, and the result is null.
 */
async function withLimit<T>(
  work: (signal: AbortSignal) => Promise<T>,
  ms: number,
  outer?: AbortSignal,
): Promise<T | null> {
  const stop = new AbortController();
  const forward = () => stop.abort();
  outer?.addEventListener('abort', forward, { once: true });
  const running = work(stop.signal);
  running.catch(() => undefined);
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const result = await Promise.race([running, limit]);
    if (result === null) stop.abort();
    return result;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forward);
  }
}

export interface ScanCounts {
  skills: number;
  scanned: number;
  reused: number;
  refused: number;
}

const DIGEST = /^sha256:[0-9a-f]{64}$/;

/**
 * The stem of a report file name: the provider and the closure digest. The colon of `sha256:` is written as a
 * dash, because Windows does not allow a colon in a file name. Every file name the scan writes goes through here.
 */
function reportStem(provider: string, closureDigest: string | null): string {
  if (closureDigest === null || !DIGEST.test(closureDigest))
    throw new Error('A report needs a closure digest of sha256: followed by 64 lowercase hex characters.');
  return `${provider}-${closureDigest.replace(':', '-')}`;
}

/** The entries of the public file already on disk, or none when there is no readable file yet. */
async function readPublishedEntries(path: string): Promise<PublicSecurityEntry[]> {
  try {
    const parsed = JSON.parse(await readFile(resolve(path), 'utf8')) as { entries?: PublicSecurityEntry[] };
    return Array.isArray(parsed.entries) ? parsed.entries : [];
  } catch {
    return [];
  }
}

/** The keys of the published SkillSpector results. A skill with one of these for the current version is not run again. */
export function publishedSkillSpectorKeys(entries: readonly PublicSecurityEntry[]): Set<string> {
  return new Set(
    entries.flatMap((entry) =>
      entry.security
        .filter((item) => item.provider === 'skillspector')
        .map((item) => publishedKey(entry.digest, entry.closureDigest, item.provider, item.providerVersion)),
    ),
  );
}

/**
 * Adds the published SkillSpector result to each entry this run did not scan, when the published result has the same
 * digests, closure and SkillSpector version. Returns the entries and the keys that were carried over.
 */
export function carryOver(
  entries: readonly PublicSecurityEntry[],
  published: readonly PublicSecurityEntry[],
  version: string | null,
): { entries: PublicSecurityEntry[]; carried: string[] } {
  const byKey = new Map<string, CatalogSecurity>();
  if (version !== null)
    for (const entry of published)
      for (const item of entry.security)
        if (item.provider === 'skillspector' && item.providerVersion === version)
          byKey.set(publishedKey(entry.digest, entry.closureDigest, item.provider, item.providerVersion), item);
  const carried: string[] = [];
  const out = entries.map((entry) => {
    if (entry.security.some((item) => item.provider === 'skillspector')) return entry;
    const key = publishedKey(entry.digest, entry.closureDigest, 'skillspector', version);
    const item = byKey.get(key);
    if (item === undefined) return entry;
    carried.push(key);
    return { ...entry, security: [...entry.security, item] };
  });
  return { entries: out, carried };
}

export interface EntryChange {
  key: string;
  change: 'added' | 'changed' | 'dropped';
}

/** The published items that a run adds, changes or drops. Analysis times are not a change. */
export function changesAgainst(
  entries: readonly PublicSecurityEntry[],
  previous: readonly PublicSecurityEntry[],
): EntryChange[] {
  const flat = (list: readonly PublicSecurityEntry[]) => {
    const map = new Map<string, CatalogSecurity>();
    for (const entry of list)
      for (const item of entry.security)
        map.set(publishedKey(entry.digest, entry.closureDigest, item.provider, item.providerVersion), item);
    return map;
  };
  const now = flat(entries);
  const before = flat(previous);
  const withoutTime = (item: CatalogSecurity) => JSON.stringify({ ...item, analyzedAt: null });
  const changes: EntryChange[] = [];
  for (const [key, item] of now) {
    const old = before.get(key);
    if (old === undefined) changes.push({ key, change: 'added' });
    else if (withoutTime(old) !== withoutTime(item)) changes.push({ key, change: 'changed' });
  }
  for (const key of before.keys()) if (!now.has(key)) changes.push({ key, change: 'dropped' });
  return changes.sort((a, b) => compareStrings(a.key, b.key));
}

/** A published file from an earlier run. Anything else is an error, never an empty baseline. */
export async function readPublishedFile(path: string): Promise<PublicSecurityEntry[]> {
  const parsed = JSON.parse(await readFile(resolve(path), 'utf8')) as { schemaVersion?: unknown; entries?: unknown };
  if (parsed.schemaVersion !== PUBLIC_SECURITY_SCHEMA || !Array.isArray(parsed.entries))
    throw new ScanError('invalid-input', `${path} is not a public security file.`);
  return parsed.entries as PublicSecurityEntry[];
}

/** Reports that this run read from the output folder rather than scanned. Their analysis time is not new. */
const REUSED = new WeakSet<SecurityReport>();

/** The key of one published item: its digests, provider and provider version. */
export function publishedKey(digest: string, closureDigest: string, provider: string, version: string | null): string {
  return [digest, closureDigest, provider, version ?? ''].join('|');
}

/** True for a report this run reused from the output folder. */
export function isReusedReport(report: SecurityReport): boolean {
  return REUSED.has(report);
}

/**
 * Keeps the published evidence that a run would otherwise lose. A run without an advisory check does not replace a
 * published one for the same digests and provider version. A reused result keeps the analysis time it was published with.
 */
export function keepPublished(
  entries: readonly PublicSecurityEntry[],
  previous: readonly PublicSecurityEntry[],
  reused: ReadonlySet<string>,
): PublicSecurityEntry[] {
  const before = new Map<string, CatalogSecurity>();
  for (const entry of previous)
    for (const item of entry.security)
      before.set(publishedKey(entry.digest, entry.closureDigest, item.provider, item.providerVersion), item);
  return entries.map((entry) => ({
    ...entry,
    security: entry.security.map((item) => {
      const key = publishedKey(entry.digest, entry.closureDigest, item.provider, item.providerVersion);
      const published = before.get(key);
      if (published === undefined) return item;
      if (item.advisories === 'not-checked' && published.advisories !== 'not-checked') return published;
      return reused.has(key) ? { ...item, analyzedAt: published.analyzedAt } : item;
    }),
  }));
}

/** Reports saved before the dash rule used the colon. They are still found, so they are reused, not scanned again. */
function legacyReportName(provider: string, closureDigest: string): string {
  return `${provider}-${closureDigest}.json`;
}

/** A report file name is stable for one skill version and provider. */
function fileName(report: Pick<SecurityReport, 'provider' | 'subject'>): string {
  return `${reportStem(report.provider.name, report.subject.closureDigest)}.json`;
}

/** A partial or failed report is saved under its own name, so it never replaces a complete one. */
function unfinishedFileName(report: Pick<SecurityReport, 'provider' | 'subject' | 'state'>): string {
  return `${reportStem(report.provider.name, report.subject.closureDigest)}.${report.state}.json`;
}

/**
 * The SHA-256 of each file the last run wrote, from its manifest.json. Null when there is no usable record, which
 * makes every saved report unusable for reuse (fail closed). A report that was added or changed after that run has
 * no matching record, so it is scanned again.
 */
async function recordedFiles(output: string): Promise<Record<string, string> | null> {
  let text: string;
  try {
    text = await readFile(join(output, 'manifest.json'), 'utf8');
  } catch {
    return null;
  }
  try {
    const manifest = JSON.parse(text) as { files?: unknown };
    return manifest.files === undefined ? null : checkManifestFiles(manifest.files);
  } catch {
    return null;
  }
}

/** The SHA-256 of every report file in the folder, as the scan records them in manifest.json. */
export async function fileDigests(output: string): Promise<Record<string, string>> {
  const digests: Record<string, string> = {};
  for (const name of (await readdir(output).catch(() => [])).filter(
    (item) => item.endsWith('.json') && item !== 'manifest.json',
  )) {
    digests[name] = sha256Of(await readFile(join(output, name)));
  }
  return digests;
}

async function existing(output: string, recorded: Record<string, string> | null): Promise<Map<string, SecurityReport>> {
  const found = new Map<string, SecurityReport>();
  if (recorded === null) return found;
  for (const name of Object.keys(recorded)) {
    try {
      const text = await readFile(join(output, name), 'utf8');
      // The bytes must be the ones the last run recorded. A changed or unrecorded file is never reused.
      if (sha256Of(text) !== recorded[name]) continue;
      found.set(name, JSON.parse(text) as SecurityReport);
    } catch {
      // A missing or damaged file is replaced by a fresh scan.
    }
  }
  return found;
}

/**
 * True when a stored report can be reused: complete, made with the same settings and policy, and not expired
 * at `now`. The same rule and the same `now` decide the public file, so a report is never reused and then
 * judged out of date. An expired report is scanned again.
 */
export function matches(report: SecurityReport, identity: Identity, now: number): boolean {
  return (
    (report.state === 'complete' || (report.state === 'partial' && permanentlyPartial(report))) &&
    report.subject.closureDigest !== null &&
    sameIdentity(identityOf(report), identity) &&
    !isExpired(report, now)
  );
}

/**
 * Reasons that come from the content of the skill, so the same input and settings give the same result.
 * A partial report with only these reasons is reused. Any other reason (a timeout, a network error, a
 * provider failure, an unknown code) is not permanent, so the skill is scanned again.
 */
const PERMANENT_REASONS = new Set([
  'files-not-analyzed',
  'unknown-path',
  'not-analyzed',
  'unread-files',
  'too-many-findings',
]);

export function permanentlyPartial(report: SecurityReport): boolean {
  const reasons = report.reasons ?? [];
  return (
    report.state === 'partial' && reasons.length > 0 && reasons.every((reason) => PERMANENT_REASONS.has(reason.code))
  );
}

/** Writes under a temporary name first, then renames, so a reader never sees a half-written report. */
async function writeFinal(folder: string, name: string, report: SecurityReport): Promise<void> {
  const temporary = join(folder, `${name}.tmp`);
  await writeFile(temporary, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await rename(temporary, join(folder, name));
}

interface SkillResult {
  refused: boolean;
  scanned: number;
  reused: number;
  reports: SecurityReport[];
}

/** Fixed reasons for skills that are not scanned because their repository could not be used. */
export const REPOSITORY_INCOMPLETE =
  'The repository was not read completely at this commit, so this skill was not scanned.';
export const REPOSITORY_FAILED = 'The repository could not be scanned at this commit, so its skills were not scanned.';
/** A listed skill the pinned commit does not have. It is recorded, never dropped silently. */
const SKILL_MISSING_AT_PIN =
  'The catalog lists this skill, but the pinned commit does not have it, so it was not scanned.';
export const REPOSITORY_NOT_LISTED = 'The source has no GitHub id yet, so its skills were not scanned.';

/**
 * The notScanned records for one repository that is skipped: one per skill it holds, or one for the repository when
 * its skills are not known. Nothing is dropped without a record.
 */
export function unscannedRecords(repository: string, skills: string[], reason: string): Unfinished[] {
  const ids = skills.length > 0 ? skills : [repository];
  return ids.map((skill) => ({ skill, repository, reason }));
}

/** One skill with every provider. A refused closure has no reports and is not scanned. */
async function scanSkill(
  git: GitProvider,
  repository: string,
  ref: string,
  skill: string,
  providers: ProviderRun[],
  stored: Map<string, SecurityReport>,
  output: string,
  signal: AbortSignal,
  current: Map<string, Map<string, Identity>>,
  now: number,
  prior: PriorScan,
  commit: string,
): Promise<SkillResult> {
  const result: SkillResult = { refused: false, scanned: 0, reused: 0, reports: [] };
  // The repository is scanned once per pinned commit, in the caller. Every skill of that commit reuses the scan.
  const closure: Closure = await selectClosure({ provider: git, repository, ref, skill, prior, commit });
  if (closure.subject.closureDigest === null) return { ...result, refused: true };
  const configuration = new Map<string, Identity>();
  current.set(`${closure.subject.skillDigest}|${closure.subject.closureDigest}`, configuration);
  for (const { provider, identity: identityOf, wanted } of providers) {
    if (wanted !== undefined && !wanted(closure)) continue;
    const identity = identityOf(closure);
    configuration.set(identity.provider, identity);
    const name = `${reportStem(identity.provider, closure.subject.closureDigest)}.json`;
    const previous =
      stored.get(name) ??
      stored.get(legacyReportName(identity.provider, closure.subject.closureDigest ?? '')) ??
      stored.get(`${reportStem(identity.provider, closure.subject.closureDigest)}.partial.json`);
    if (previous && matches(previous, identity, now)) {
      result.reused += 1;
      REUSED.add(previous);
      result.reports.push(previous);
      continue;
    }
    const report = await makeSecurityReport({ closure, provider, exceptions: [], signal });
    // An abandoned scan writes nothing. A complete report keeps the stable name that matches() reuses.
    // A partial or failed report gets its own name, so it can never overwrite a complete one.
    if (signal.aborted) throw new Error('The scan was stopped after its time limit.');
    await writeFinal(output, report.state === 'complete' ? fileName(report) : unfinishedFileName(report), report);
    result.scanned += 1;
    result.reports.push(report);
  }
  return result;
}

export async function scanCatalogSecurity(options: Options): Promise<{
  counts: ScanCounts;
  reports: SecurityReport[];
  unfinished: Unfinished[];
  notScanned: Unfinished[];
  currentByPair: Map<string, Map<string, Identity>>;
  skillspectorVersion: string | null;
  retries: Array<{ skill: string; repository: string; first: string }>;
  tries: { attempts: number; timeouts: number; crashed: number; stopped: number; retried: number; partial: number };
}> {
  await mkdir(options.output, { recursive: true });
  const stored = await existing(options.output, await recordedFiles(options.output));
  const providers: ProviderRun[] = [
    {
      provider: nativeProvider,
      identity: (closure) => ({
        provider: NATIVE_PROVIDER.name,
        providerVersion: null,
        rules: String(RULES_VERSION),
        config: NATIVE_PROVIDER.config,
        policy: POLICY_VERSION,
        advisories: null,
        skillDigest: closure.subject.skillDigest,
        closureDigest: closure.subject.closureDigest,
      }),
    },
  ];
  let skillspectorVersionFound: string | null = null;
  if (options.skillspector) {
    const command = await findSkillSpector();
    if (command === null)
      throw new Error(
        'SkillSpector was not found. Set DBG_SKILLSPECTOR to its full path, or leave out --skillspector.',
      );
    const version = await skillSpectorVersion([command]);
    if (version === null) throw new Error(`${command} did not report a version.`);
    const advisories = options.advisories === undefined ? null : await advisoryDigest(options.advisories);
    skillspectorVersionFound = version;
    // A skill with a published SkillSpector result for this version is not run again when a baseline was given.
    const published = publishedSkillSpectorKeys(options.published ?? []);
    // The settings depend on the files a scan targets, so they are worked out per skill.
    providers.push({
      provider: skillSpectorProvider({
        command: [command],
        advisories: options.advisories,
        cache: defaultAnalysisCache(),
      }),
      wanted:
        options.published === undefined
          ? undefined
          : (closure) =>
              !published.has(
                publishedKey(
                  closure.subject.skillDigest ?? '',
                  closure.subject.closureDigest ?? '',
                  'skillspector',
                  version,
                ),
              ),
      identity: (closure) => ({
        provider: 'skillspector',
        providerVersion: version,
        rules: null,
        config: skillSpectorConfig(scanTargets(closure)),
        policy: POLICY_VERSION,
        advisories,
        skillDigest: closure.subject.skillDigest,
        closureDigest: closure.subject.closureDigest,
      }),
    });
  }
  const counts: ScanCounts = { skills: 0, scanned: 0, reused: 0, refused: 0 };
  const currentByPair = new Map<string, Map<string, Identity>>();
  const unfinished: Unfinished[] = [];
  const notScanned: Unfinished[] = [];
  const workers = options.workers ?? 1;
  const stopSignal = options.signal ?? new AbortController().signal;
  // A repository stays open from its listing until its last skill ends, and only a few are open at once.
  const openLimit = Math.max(2, Math.min(workers, MAX_WORKERS));
  const opened: GitProvider[] = [];
  const pending = new Map<GitProvider, number>();
  const slots: Slot[] = [];
  const queue: PoolJob<Outcome, Attempt>[] = [];
  const sources = options.list.sources;
  let nextSource = 0;

  const openRepository = (source: CuratedSource, pin: CuratedPin, id: number): GitProvider => {
    const git = new GitProvider({
      dir: options.cache,
      repositories: [
        {
          info: {
            id,
            fullName: source.repository,
            defaultBranch: source.defaultBranch,
            private: false,
            htmlUrl: `https://github.com/${source.repository}`,
          },
          refs: { [pin.ref]: pin.commit },
        },
      ],
      remote: options.remote,
    });
    opened.push(git);
    return git;
  };

  // Lists one repository and queues its skills. A repository that cannot be read is recorded, never dropped.
  async function prepare(source: CuratedSource): Promise<void> {
    if (source.id === null) {
      notScanned.push({ skill: source.repository, repository: source.repository, reason: REPOSITORY_NOT_LISTED });
      options.log(`${source.repository}: no GitHub id recorded yet, skipped`);
      return;
    }
    const id = source.id;
    for (const pin of source.pins.slice(-1)) {
      const git = openRepository(source, pin, id);
      const listing = remembering(git);
      let scan: ScanResult;
      try {
        scan = await scanRepository({ provider: listing, repository: source.repository, ref: pin.ref });
        if (scan.revision.commit !== pin.commit) throw new Error('the scan is of another commit than the pin');
      } catch {
        notScanned.push({ skill: source.repository, repository: source.repository, reason: REPOSITORY_FAILED });
        options.log(`${source.repository}: could not be scanned, skipped`);
        await git.close();
        continue;
      }
      if (scan.coverage.state !== 'complete') {
        for (const module of scan.modules.length > 0 ? scan.modules : [{ id: source.repository }]) {
          notScanned.push({ skill: module.id, repository: source.repository, reason: REPOSITORY_INCOMPLETE });
        }
        options.log(`${source.repository}: not read completely, skipped`);
        await git.close();
        continue;
      }
      const prior: PriorScan = { repository: source.repository, commit: pin.commit, scan, tree: listing.tree() };
      const wanted = (skill: string) => options.listed === undefined || options.listed.has(skill);
      const indexed = scan.modules.filter(
        (module) => module.status === 'indexed' && module.digest !== null && wanted(module.id),
      );
      const agrees = (module: { id: string; digest: string | null }) =>
        options.listed === undefined || options.listed.get(module.id) === module.digest;
      // The catalog and the pin must agree on the digest. A mismatch is recorded, never scanned silently.
      for (const module of indexed.filter((item) => !agrees(item))) {
        notScanned.push({ skill: module.id, repository: source.repository, reason: 'catalog and pin disagree' });
      }
      const skills = indexed.filter((module) => agrees(module));
      // A listed skill of this repository that the pinned commit does not have is recorded with a fixed reason.
      if (options.listed !== undefined) {
        const present = new Set(scan.modules.map((module) => module.id));
        for (const skill of options.listed.keys()) {
          if (skill.startsWith(`${scan.source.id}:`) && !present.has(skill))
            notScanned.push({ skill, repository: source.repository, reason: SKILL_MISSING_AT_PIN });
        }
      }
      // A blocked skill has no closure to scan at this commit. It is recorded, never left out silently.
      for (const module of scan.modules.filter((item) => item.status === 'blocked' && wanted(item.id))) {
        const issue = module.issues[0];
        notScanned.push({
          skill: module.id,
          repository: source.repository,
          reason: `blocked at the pinned commit: ${issue ? fixedReason(issue.code).code : 'no reason recorded'}`,
        });
      }
      options.log(`${source.repository} ${scan.revision.commit.slice(0, 7)}: ${skills.length} skills queued`);
      if (skills.length === 0) {
        await git.close();
        continue;
      }
      counts.skills += skills.length;
      pending.set(git, skills.length);
      for (const skill of skills) {
        const slot: Slot = {
          index: slots.length,
          source,
          pin,
          repository: source.repository,
          skill: skill.id,
          digest: String(skill.digest),
          prior,
          attempts: [],
        };
        slots.push(slot);
        queue.push({ key: slot.digest, meta: { slot, git }, run: (signal) => runSlot(slot, git, signal) });
      }
    }
  }

  // One skill with the time limit. The run's stop signal ends it, and its result is then a stop, not a result.
  async function runSlot(slot: Slot, git: GitProvider, signal: AbortSignal): Promise<Outcome> {
    if (signal.aborted) return { kind: 'stopped' };
    try {
      const result = await withLimit(
        async (inner) => {
          await options.beforeAttempt?.(slot.skill, slot.attempts.length + 1, inner);
          // An attempt that the limit has already ended does not start its scan.
          if (inner.aborted) throw new Error('the attempt ended before it began');
          return scanSkill(
            git,
            slot.repository,
            slot.pin.ref,
            slot.skill,
            providers,
            stored,
            options.output,
            inner,
            currentByPair,
            options.now,
            slot.prior,
            slot.pin.commit,
          );
        },
        options.skillTimeoutMs,
        signal,
      );
      return result === null ? { kind: 'timeout' } : { kind: 'done', result };
    } catch (error) {
      if (signal.aborted) return { kind: 'stopped' };
      return { kind: 'crashed', message: error instanceof Error ? error.message : String(error) };
    }
  }

  // Records each attempt, and closes a repository after its last attempt.
  async function finish(job: PoolJob<Outcome, Attempt>, outcome: Settled<Outcome>): Promise<void> {
    const { slot, git } = job.meta;
    const result: Outcome = outcome.ok ? outcome.value : { kind: 'crashed', message: messageOf(outcome.error) };
    slot.attempts.push(result);
    options.log(`${slot.skill}: ${result.kind}`);
    const left = (pending.get(git) ?? 1) - 1;
    if (left > 0) {
      pending.set(git, left);
    } else {
      pending.delete(git);
      await git.close();
    }
  }

  async function next(running: ReadonlySet<string>): Promise<PoolJob<Outcome, Attempt> | 'wait' | 'end'> {
    for (;;) {
      const index = queue.findIndex((job) => !running.has(job.key));
      if (index >= 0) {
        const [job] = queue.splice(index, 1);
        if (job !== undefined) return job;
      }
      if (pending.size < openLimit && nextSource < sources.length) {
        await prepare(sources[nextSource++] as CuratedSource);
        continue;
      }
      return nextSource < sources.length || queue.length > 0 || running.size > 0 ? 'wait' : 'end';
    }
  }

  try {
    await runPool<Outcome, Attempt>({ workers, signal: stopSignal, next, done: finish });
    // One retry for a skill that timed out or crashed. It runs after the pool, with nothing else running.
    const failed = slots.filter((slot) => slot.attempts.length === 1 && isFailure(slot.attempts[0]));
    if (!stopSignal.aborted && failed.length > 0) {
      const gits = new Map<string, GitProvider>();
      const again: PoolJob<Outcome, Attempt>[] = failed.map((slot) => {
        const key = `${slot.repository}|${slot.pin.commit}`;
        let git = gits.get(key);
        if (git === undefined) {
          git = openRepository(slot.source, slot.pin, slot.source.id as number);
          gits.set(key, git);
          pending.set(git, 0);
        }
        pending.set(git, (pending.get(git) ?? 0) + 1);
        const owner = git;
        return { key: slot.digest, meta: { slot, git: owner }, run: (signal) => runSlot(slot, owner, signal) };
      });
      await runPool<Outcome, Attempt>({
        workers: 1,
        signal: stopSignal,
        next: async () => again.shift() ?? 'end',
        done: finish,
      });
    }
  } finally {
    await Promise.all(opened.map((git) => git.close()));
  }

  const reports: SecurityReport[] = [];
  const retries: Array<{ skill: string; repository: string; first: string }> = [];
  const tries = { attempts: 0, timeouts: 0, crashed: 0, stopped: 0, retried: 0, partial: 0 };
  for (const slot of slots) {
    for (const attempt of slot.attempts) {
      tries.attempts += 1;
      if (attempt.kind === 'timeout') tries.timeouts += 1;
      if (attempt.kind === 'crashed') tries.crashed += 1;
      if (attempt.kind === 'stopped') tries.stopped += 1;
    }
    if (slot.attempts.length > 1) tries.retried += 1;
    const last = slot.attempts[slot.attempts.length - 1];
    if (last?.kind === 'done') {
      counts.scanned += last.result.scanned;
      counts.reused += last.result.reused;
      if (last.result.refused) counts.refused += 1;
      reports.push(...last.result.reports);
      if (slot.attempts.length > 1) {
        retries.push({
          skill: slot.skill,
          repository: slot.repository,
          first: describe(slot.attempts[0], options.skillTimeoutMs),
        });
      }
    } else {
      unfinished.push({
        skill: slot.skill,
        repository: slot.repository,
        reason: describeAll(slot.attempts, options.skillTimeoutMs),
      });
    }
  }
  tries.partial = reports.filter((report) => report.state !== 'complete').length;
  return {
    counts,
    reports,
    unfinished,
    notScanned,
    currentByPair,
    skillspectorVersion: skillspectorVersionFound,
    retries,
    tries,
  };
}

/** One skill's place in the run. Results are merged by this order, so the output does not depend on the workers. */
interface Slot {
  index: number;
  source: CuratedSource;
  pin: CuratedPin;
  repository: string;
  skill: string;
  digest: string;
  prior: PriorScan;
  attempts: Outcome[];
}

type Outcome =
  | { kind: 'done'; result: SkillResult }
  | { kind: 'timeout' }
  | { kind: 'crashed'; message: string }
  | { kind: 'stopped' };

interface Attempt {
  slot: Slot;
  git: GitProvider;
}

function isFailure(outcome: Outcome): boolean {
  return outcome.kind === 'timeout' || outcome.kind === 'crashed';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function describe(outcome: Outcome, ms: number): string {
  if (outcome.kind === 'timeout') return `scan did not finish within ${ms} ms`;
  if (outcome.kind === 'crashed') return `scan failed: ${outcome.message}`;
  if (outcome.kind === 'stopped') return 'scan stopped before it finished';
  return 'finished';
}

function describeAll(attempts: Outcome[], ms: number): string {
  if (attempts.length === 0) return 'the run was stopped before this skill started';
  if (attempts.length === 1) return describe(attempts[0] as Outcome, ms);
  return attempts.map((attempt, i) => `try ${i + 1}: ${describe(attempt, ms)}`).join('; ');
}

type Listing = { id: string; digest: string | null; closureDigest: string | null };
type Entry = {
  digest: string;
  closureDigest: string;
  security: Array<{ provider: string; state: string; reasons: string[] }>;
};

/**
 * Coverage per listing and per distinct skill digest. The built-in checks and
 * SkillSpector are counted apart, and every listing that is not complete is named
 * with its state and reason.
 */
export function coverageOf(
  listed: Listing[],
  entries: Entry[],
  excludedFromPublic: number,
  unfinished: Unfinished[],
  notScanned: Unfinished[],
) {
  const byKey = new Map(entries.map((entry) => [`${entry.digest}\0${entry.closureDigest}`, entry]));
  const distinct = [...new Map(listed.map((item) => [item.digest, item])).values()];
  const stateOf = (item: Listing, provider: string): string => {
    const entry = byKey.get(`${item.digest}\0${item.closureDigest}`);
    const found = entry?.security.find((report) => report.provider === provider);
    return found ? found.state : 'not-run';
  };
  const tally = (provider: string) => {
    const counts: Record<string, { listings: number; distinctSkills: number }> = {};
    for (const state of ['complete', 'partial', 'failed', 'unavailable', 'not-run']) {
      counts[state] = {
        listings: listed.filter((item) => stateOf(item, provider) === state).length,
        distinctSkills: distinct.filter((item) => stateOf(item, provider) === state).length,
      };
    }
    return counts;
  };
  const incomplete: Array<{ skill: string; provider: string; state: string; reasons: string[] }> = [];
  for (const item of listed) {
    for (const provider of ['dbg-static', 'skillspector']) {
      const state = stateOf(item, provider);
      if (state === 'complete' || state === 'not-run') continue;
      const entry = byKey.get(`${item.digest}\0${item.closureDigest}`);
      incomplete.push({
        skill: item.id,
        provider,
        state,
        reasons: entry?.security.find((report) => report.provider === provider)?.reasons ?? [],
      });
    }
  }
  const blockedIds = new Map(notScanned.map((item) => [item.skill, item.reason]));
  const notRun = listed
    .filter((item) => stateOf(item, 'dbg-static') === 'not-run' && stateOf(item, 'skillspector') === 'not-run')
    .map((item) => ({
      skill: item.id,
      reason: blockedIds.get(item.id) ?? 'no scan result was produced for this listing',
    }));
  return {
    listings: listed.length,
    distinctSkills: distinct.length,
    securityComplete: {
      meaning: 'SkillSpector complete (headline)',
      listings: listed.filter((item) => stateOf(item, 'skillspector') === 'complete').length,
      distinctSkills: distinct.filter((item) => stateOf(item, 'skillspector') === 'complete').length,
    },
    builtinComplete: {
      meaning: 'built-in checks (dbg-static) complete',
      listings: listed.filter((item) => stateOf(item, 'dbg-static') === 'complete').length,
      distinctSkills: distinct.filter((item) => stateOf(item, 'dbg-static') === 'complete').length,
    },
    byProvider: { 'dbg-static': tally('dbg-static'), skillspector: tally('skillspector') },
    notRun,
    incomplete,
    unfinished: unfinished.map((item) => ({ skill: item.skill, reason: item.reason })),
    excludedFromPublic,
  };
}

/**
 * The catalog's skill list as id to digest. An empty list or a duplicate id is refused: an empty list would scan
 * nothing and report success, and a duplicate would be overwritten without a trace.
 */
export function listedSkills(skills: unknown): Map<string, string | null> {
  if (!Array.isArray(skills) || skills.length === 0)
    throw new ScanError(
      'invalid-input',
      'The catalog lists no skills, so there is nothing to scan. Refusing an empty list.',
    );
  const listed = new Map<string, string | null>();
  for (const item of skills as Array<{ id?: unknown; digest?: unknown }>) {
    if (typeof item?.id !== 'string' || item.id.length === 0)
      throw new ScanError('invalid-input', 'A catalog entry has no skill id.');
    if (listed.has(item.id))
      throw new ScanError('invalid-input', `The catalog lists ${item.id} twice. Refusing a duplicate id.`);
    listed.set(item.id, typeof item.digest === 'string' ? item.digest : null);
  }
  return listed;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      sources: { type: 'string' },
      cache: { type: 'string' },
      output: { type: 'string' },
      skillspector: { type: 'boolean' },
      advisories: { type: 'string' },
      public: { type: 'string' },
      'skillspector-missing': { type: 'string' },
      snapshot: { type: 'string' },
      'skill-timeout': { type: 'string' },
      workers: { type: 'string' },
      catalog: { type: 'string' },
      'all-skills': { type: 'boolean' },
    },
  });
  const list = parseCuratedSources(
    JSON.parse(await readFile(resolve(values.sources ?? join(ROOT, 'catalog', 'sources.json')), 'utf8')),
  );
  const timeoutSeconds = values['skill-timeout'] === undefined ? 120 : Number(values['skill-timeout']);
  const workers = values.workers === undefined ? 1 : Number(values.workers);
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_WORKERS)
    throw new Error(`--workers must be a whole number from 1 to ${MAX_WORKERS}.`);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0)
    throw new Error('--skill-timeout must be a number of seconds above zero.');
  const work = await mkdtemp(join(tmpdir(), 'dbg-security-'));
  try {
    const output = resolve(values.output ?? join(ROOT, 'dist', 'security-reports'));
    // One time for the whole run: expiry in the reuse rule and in the public file agree.
    const now = Date.now();
    // The skills the published catalog lists. Left-out skills are not scanned.
    const catalogPath =
      values['all-skills'] === true ? undefined : resolve(values.catalog ?? join(ROOT, 'catalog', 'catalog.json'));
    const listed =
      catalogPath === undefined
        ? undefined
        : listedSkills((JSON.parse(await readFile(catalogPath, 'utf8')) as { skills?: unknown }).skills);
    const published =
      values['skillspector-missing'] === undefined
        ? undefined
        : await readPublishedFile(values['skillspector-missing']);
    // Ctrl+C stops new work and keeps what finished. A second Ctrl+C is the default, which ends the process.
    const stopper = new AbortController();
    const interrupt = () => {
      console.error('Stopping: no new skill will start. Finished reports are kept.');
      stopper.abort();
    };
    process.once('SIGINT', interrupt);
    const { counts, reports, unfinished, notScanned, currentByPair, skillspectorVersion, retries, tries } =
      await scanCatalogSecurity({
        now,
        listed,
        published,
        list,
        cache: resolve(values.cache ?? join(work, 'git')),
        output,
        skillspector: values.skillspector ?? false,
        advisories: values.advisories,
        skillTimeoutMs: timeoutSeconds * 1000,
        workers,
        signal: stopper.signal,
        log: (line) => console.log(line),
      });
    process.off('SIGINT', interrupt);
    console.log(JSON.stringify({ workers, tries, rssMiB: Math.round(process.resourceUsage().maxRSS / 1024) }));
    await writeFile(
      join(output, 'unfinished.json'),
      `${JSON.stringify({ schemaVersion: 'dbg.security-unfinished/v1', skills: unfinished, notScanned, retries }, null, 2)}\n`,
      'utf8',
    );
    // The current identity of each skill version and provider. The build reads it with --identities.
    const identities = [...currentByPair.entries()]
      .map(([key, map]) => {
        const [skillDigest, closureDigest] = key.split('|');
        return { skillDigest, closureDigest, identities: [...map.values()] };
      })
      .sort((a, b) => compareStrings(`${a.skillDigest}|${a.closureDigest}`, `${b.skillDigest}|${b.closureDigest}`));
    await writeFile(join(output, 'identities.json'), `${JSON.stringify(identities, null, 2)}\n`, 'utf8');
    // The manifest records the SHA-256 of every file in the folder, so the build can refuse a changed or mixed-up file.
    const files: Record<string, string> = {};
    for (const name of (await readdir(output))
      .filter((item) => item.endsWith('.json') && item !== 'manifest.json')
      .sort(compareStrings)) {
      files[name] = sha256Of(await readFile(join(output, name)));
    }
    await writeManifest(join(output, 'manifest.json'), {
      ...emptyManifest(null),
      identities: { file: 'identities.json', sha256: files['identities.json'] },
      files,
    });
    console.log(JSON.stringify({ ...counts, unfinished: unfinished.length }));
    if (values.public) {
      const snapshot = values.snapshot ? JSON.parse(await readFile(resolve(values.snapshot), 'utf8')) : null;
      const key = (digest: string | null, closure: string | null) => `${digest}\0${closure}`;
      const listed = (snapshot?.skills ?? []) as Array<{ digest: string | null; closureDigest: string | null }>;
      const allowed = new Set(listed.map((item) => key(item.digest, item.closureDigest)));
      const inSnapshot =
        snapshot === null
          ? reports
          : reports.filter((report) => allowed.has(key(report.subject.skillDigest, report.subject.closureDigest)));
      const built = publicSecurityFile(inSnapshot, now, (pair) =>
        currentByPair.get(`${pair.digest}|${pair.closureDigest}`),
      );
      const reusedKeys = new Set(
        inSnapshot
          .filter(isReusedReport)
          .map((report) =>
            publishedKey(
              report.subject.skillDigest ?? '',
              report.subject.closureDigest ?? '',
              report.provider.name,
              report.provider.version,
            ),
          ),
      );
      const baseline = published ?? (await readPublishedEntries(values.public));
      const kept = keepPublished(built.entries, baseline, reusedKeys);
      const carry =
        published === undefined
          ? { entries: kept, carried: [] as string[] }
          : carryOver(kept, published, skillspectorVersion);
      const file = { ...built, entries: carry.entries };
      if (published !== undefined) {
        const changes = changesAgainst(file.entries, published);
        const summary = {
          schemaVersion: 'dbg.catalog-security-changes/v1',
          baseline: { entries: published.length },
          entriesWithSkillSpectorFromThisRun: file.entries.filter(
            (entry) =>
              entry.security.some((item) => item.provider === 'skillspector') &&
              !carry.carried.includes(
                publishedKey(entry.digest, entry.closureDigest, 'skillspector', skillspectorVersion),
              ),
          ).length,
          carriedFromBaseline: carry.carried.length,
          changes: {
            added: changes.filter((c) => c.change === 'added').length,
            changed: changes.filter((c) => c.change === 'changed').length,
            dropped: changes.filter((c) => c.change === 'dropped').length,
          },
          list: changes,
        };
        await writeFile(
          resolve(values.public).replace(/\.json$/, '.changes.json'),
          `${JSON.stringify(summary, null, 2)}\n`,
          'utf8',
        );
        console.log(JSON.stringify({ ...summary, list: undefined }));
      }
      const coverage = coverageOf(
        snapshot?.skills ?? [],
        file.entries,
        reports.length - inSnapshot.length,
        unfinished,
        notScanned,
      );
      // The raw lists let a later merge of shards rebuild the coverage without rescanning.
      await writeFile(
        resolve(values.public),
        `${JSON.stringify({ ...file, coverage, records: { unfinished, notScanned } }, null, 2)}\n`,
        'utf8',
      );
      console.log(`Wrote the public security file: ${resolve(values.public)}`);
    }
    return 0;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exit(code);
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : 'The security scan failed.');
      process.exitCode = 1;
    },
  );
}
