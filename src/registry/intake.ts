// Keeps a registry up to date from a list of sources. One run asks GitHub, one
// request at a time, which refs moved, and scans only those. The queue is a
// file, so a run that stops half-way continues where it was.

import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLock, errno, writeFileAtomic } from '../fs/durable.ts';
import { ScanError, toSafeError, type ScanErrorCode } from '../scanner/errors.ts';
import { compareStrings } from '../scanner/hash.ts';
import { parseRepository, validateRef } from '../scanner/input.ts';
import { licenseEvidence, remembering } from '../scanner/license.ts';
import { scanRepository } from '../scanner/scan.ts';
import type { CommitComparison, RepoCoordinates, SourceProvider } from '../scanner/types.ts';
import { channelOf, type Registry } from './store.ts';
import { ANCESTRY_SCHEMA_VERSION, type AncestryEvidence } from './types.ts';

export const SOURCES_SCHEMA_VERSION = 'dbg.sources/v1';
export const INTAKE_SCHEMA_VERSION = 'dbg.intake/v1';
export const INTAKE_REPORT_SCHEMA_VERSION = 'dbg.intake-report/v1';

export type Priority = 'high' | 'normal' | 'low';

export interface SourceEntry {
  repository: string;
  /** `releases` follows the latest GitHub release. `branch:<name>` follows a branch. */
  track: string;
  priority: Priority;
}

/** What GitHub says about a tracked ref. */
export type PollResult = { changed: false } | { changed: true; etag: string | null; ref: string; sha: string };

export interface IntakeProvider extends SourceProvider {
  /** API requests made so far. */
  readonly requests: number;
  poll(repo: RepoCoordinates, track: string, etag: string | null): Promise<PollResult>;
  compareCommits(repo: RepoCoordinates, base: string, head: string): Promise<CommitComparison>;
}

const HOUR = 3_600_000;
/** How often a source is checked, and how old its last check may be before it counts as late. */
export const TIERS: Record<Priority, { every: number; target: number }> = {
  high: { every: 6 * HOUR, target: 24 * HOUR },
  normal: { every: 24 * HOUR, target: 72 * HOUR },
  low: { every: 72 * HOUR, target: 168 * HOUR },
};
const MAX_ATTEMPTS = 6;
/** Not found this many times in a row, a source counts as gone. */
const GONE_AFTER = 3;
const GONE_EVERY = 168 * HOUR;
const FIRST_RETRY = 5 * 60_000;
const LONGEST_RETRY = 24 * HOUR;
/** GitHub asks for at least a minute when it gives no time. */
const RATE_LIMIT_WAIT = 60_000;

type JobState = 'active' | 'gone' | 'dead';

interface Job extends SourceEntry {
  state: JobState;
  /** Numeric source id once known. A name that later means another repository is refused. */
  source: string | null;
  etag: string | null;
  /** The commit or tag object that the ref named at the last successful check. */
  seen: string | null;
  nextAt: number;
  attempts: number;
  checkedAt: number | null;
  /** Set before the work and cleared after it. Found at the start, it means that the last run died here. */
  leased: boolean;
  error: { code: ScanErrorCode; message: string } | null;
}

interface IntakeState {
  schemaVersion: typeof INTAKE_SCHEMA_VERSION;
  pausedUntil: number;
  jobs: Record<string, Job>;
}

export type Outcome = 'unchanged' | 'recorded' | 'partial' | 'held' | 'failed' | 'gone' | 'dead' | 'withdrawn';

export interface IntakeReport {
  schemaVersion: typeof INTAKE_REPORT_SCHEMA_VERSION;
  results: Array<{ repository: string; track: string; outcome: Outcome; message: string | null }>;
  requests: number;
  /** Why work was left for a later run. */
  stopped: 'request-budget' | 'rate-limited' | null;
  resumeAt: string | null;
  queue: { sources: number; due: number; failing: number; gone: number; dead: number };
  /** Sources checked within the target of their tier. */
  fresh: Record<Priority, { sources: number; onTime: number }>;
}

export function parseSources(value: unknown): SourceEntry[] {
  const fail = (message: string): never => {
    throw new ScanError('invalid-input', `The source list is invalid: ${message}`);
  };
  const document = value as { schemaVersion?: unknown; sources?: unknown } | null;
  if (document?.schemaVersion !== SOURCES_SCHEMA_VERSION) fail(`schemaVersion must be ${SOURCES_SCHEMA_VERSION}.`);
  if (!Array.isArray(document?.sources)) return fail('sources must be a list.');
  const keys = new Set<string>();
  return document.sources.map((item: Partial<SourceEntry> | null) => {
    if (typeof item?.repository !== 'string' || typeof item.track !== 'string') return fail('each source needs a repository and a track.');
    const { owner, name } = parseRepository(item.repository);
    if (item.track !== 'releases') {
      if (!item.track.startsWith('branch:')) return fail(`track of ${owner}/${name} must be releases or branch:<name>.`);
      validateRef(`refs/heads/${item.track.slice('branch:'.length)}`);
    }
    const priority = item.priority ?? 'normal';
    if (!Object.hasOwn(TIERS, priority)) fail(`priority of ${owner}/${name} must be high, normal or low.`);
    const entry: SourceEntry = { repository: `${owner}/${name}`, track: item.track, priority };
    if (keys.has(jobKey(entry))) fail(`${owner}/${name} ${item.track} is listed twice.`);
    keys.add(jobKey(entry));
    return entry;
  });
}

function jobKey(entry: SourceEntry): string {
  return `${entry.repository.toLowerCase()} ${entry.track}`;
}

export interface IntakeOptions {
  registry: Registry;
  sources: SourceEntry[];
  provider: IntakeProvider;
  /** No new source is started once this many API requests were made. One source can go over it. */
  maxRequests: number;
  /** Tries sources again that were given up. */
  retryDead?: boolean;
  now?: () => number;
  random?: () => number;
}

export async function runIntake(options: IntakeOptions): Promise<IntakeReport> {
  const { registry, sources, provider } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  await mkdir(registry.dir, { recursive: true });
  const path = join(registry.dir, 'intake.json');
  const lock = await acquireLock(join(registry.dir, 'intake.lock'), 'this source queue');
  try {
    const state = await readState(path, sources, now());
    const save = () => writeFileAtomic(path, `${JSON.stringify(state, null, 2)}\n`);
    const results: IntakeReport['results'] = [];
    let stopped: IntakeReport['stopped'] = null;

    for (const job of Object.values(state.jobs)) {
      if (job.leased) {
        job.leased = false;
        // A source that keeps killing the run ends up set aside like any other failure.
        failed(job, { code: 'provider-error', message: 'The last run stopped while it worked on this source.' }, now(), random);
      }
      if (options.retryDead && job.state === 'dead') Object.assign(job, { state: 'active', attempts: 0, nextAt: now(), etag: null });
    }
    await save();

    const queue = Object.values(state.jobs).filter((job) => job.state !== 'dead' && job.nextAt <= now());
    // The most overdue for its tier goes first, so a full queue starves nobody.
    const lateness = (job: Job) => (now() - job.nextAt) / TIERS[job.priority].every;
    queue.sort((a, b) => lateness(b) - lateness(a) || TIERS[a.priority].every - TIERS[b.priority].every || compareStrings(jobKey(a), jobKey(b)));
    const before = provider.requests;
    for (const job of queue) {
      if (state.pausedUntil > now()) {
        stopped = 'rate-limited';
        break;
      }
      if (provider.requests - before >= options.maxRequests) {
        stopped = 'request-budget';
        break;
      }
      const add = (outcome: Outcome, message: string | null = null) => results.push({ repository: job.repository, track: job.track, outcome, message });
      if (job.source && registry.withdrawn.has(job.source)) {
        job.nextAt = now() + TIERS[job.priority].every;
        add('withdrawn');
        continue;
      }
      job.leased = true;
      await save();
      try {
        const { outcome, message } = await refresh(registry, provider, job);
        job.checkedAt = now();
        succeeded(job, now(), random);
        add(outcome, message);
      } catch (error) {
        if (!(error instanceof ScanError)) throw error;
        if (error.code === 'rate-limited') {
          // Not the fault of this source, so it keeps its place.
          state.pausedUntil = Math.max(error.retryAt ?? 0, now() + RATE_LIMIT_WAIT);
        } else {
          failed(job, toSafeError(error), now(), random);
          add(job.state === 'active' ? 'failed' : job.state, error.message);
        }
      }
      job.leased = false;
      await save();
    }
    if (state.pausedUntil > now()) stopped = 'rate-limited';
    await save();
    return { ...summarize(state, now()), results, requests: provider.requests - before, stopped };
  } finally {
    await lock.release();
  }
}

/** The state of the queue, without any request or write. */
export async function intakeStatus(dir: string, sources: SourceEntry[], now = Date.now()): Promise<IntakeReport> {
  return { ...summarize(await readState(join(dir, 'intake.json'), sources, now), now), results: [], requests: 0, stopped: null };
}

async function refresh(registry: Registry, provider: IntakeProvider, job: Job): Promise<{ outcome: Outcome; message: string | null }> {
  const repo = parseRepository(job.repository);
  const poll = await provider.poll(repo, job.track, job.etag);
  if (!poll.changed) return { outcome: 'unchanged', message: null };
  if (poll.sha === job.seen) {
    job.etag = poll.etag;
    return { outcome: 'unchanged', message: null };
  }
  const memory = remembering(provider);
  const scan = await scanRepository({ provider: memory, repository: job.repository, ref: poll.ref });
  // Names are reused after a rename or deletion. The numeric id is not.
  if (job.source && job.source !== scan.source.id) throw new ScanError('integrity', `${job.repository} now belongs to another repository (${scan.source.id}, was ${job.source}). Check it, then remove and add the source again.`);
  if (registry.withdrawn.has(scan.source.id)) {
    job.source = scan.source.id;
    return { outcome: 'withdrawn', message: null };
  }

  const channel = channelOf(scan);
  const pointer = channel ? registry.pointers.get(channel) : undefined;
  let ancestry: AncestryEvidence | null = null;
  if (pointer && pointer.commit !== scan.revision.commit) {
    const comparison = await provider.compareCommits(repo, pointer.commit, scan.revision.commit);
    ancestry = { schemaVersion: ANCESTRY_SCHEMA_VERSION, source: scan.source.id, ...comparison, via: 'github-compare' };
  }
  const result = await registry.ingestScan(scan, { ancestry });
  await registry.recordLicense(await licenseEvidence(scan, memory.tree(), memory));
  job.source = scan.source.id;
  const partial = scan.coverage.state !== 'complete';
  // A partial scan is tried again next time, even if the ref stays.
  job.etag = partial ? null : poll.etag;
  job.seen = partial ? null : poll.sha;
  const held = result.events.find((event) => event.type === 'pointer-held');
  if (partial) return { outcome: 'partial', message: 'The scan is incomplete, so the current version stays.' };
  return held?.type === 'pointer-held' ? { outcome: 'held', message: held.message } : { outcome: 'recorded', message: null };
}

/** Up to 10% later, so that sources added together drift apart. */
function succeeded(job: Job, now: number, random: () => number): void {
  Object.assign(job, { state: 'active', attempts: 0, error: null, nextAt: Math.round(now + TIERS[job.priority].every * (1 + random() * 0.1)) });
}

function failed(job: Job, error: { code: ScanErrorCode; message: string }, now: number, random: () => number): void {
  job.attempts += 1;
  job.error = error;
  const missing = error.code === 'not-found' || error.code === 'private-repository';
  if (missing && (job.state === 'gone' || job.attempts >= GONE_AFTER)) {
    // What the registry knows stays. The source is asked for again once a week.
    Object.assign(job, { state: 'gone', etag: null, seen: null, nextAt: now + GONE_EVERY });
  } else if (error.code === 'integrity' || job.attempts >= MAX_ATTEMPTS) {
    job.state = 'dead';
  } else {
    const wait = Math.min(FIRST_RETRY * 2 ** (job.attempts - 1), LONGEST_RETRY);
    job.nextAt = Math.round(now + wait * (0.5 + random() * 0.5));
  }
}

function summarize(state: IntakeState, now: number): Omit<IntakeReport, 'results' | 'requests' | 'stopped'> {
  const jobs = Object.values(state.jobs);
  const count = (test: (job: Job) => boolean) => jobs.filter(test).length;
  const tier = (priority: Priority) => {
    const own = jobs.filter((job) => job.priority === priority);
    return { sources: own.length, onTime: own.filter((job) => job.state === 'active' && job.checkedAt !== null && now - job.checkedAt <= TIERS[priority].target).length };
  };
  return {
    schemaVersion: INTAKE_REPORT_SCHEMA_VERSION,
    resumeAt: state.pausedUntil > now ? new Date(state.pausedUntil).toISOString() : null,
    queue: {
      sources: jobs.length,
      due: count((job) => job.state !== 'dead' && job.nextAt <= now),
      failing: count((job) => job.state === 'active' && job.attempts > 0),
      gone: count((job) => job.state === 'gone'),
      dead: count((job) => job.state === 'dead'),
    },
    fresh: { high: tier('high'), normal: tier('normal'), low: tier('low') },
  };
}

/** The list decides which jobs exist. The file only remembers their progress. */
async function readState(path: string, sources: SourceEntry[], now: number): Promise<IntakeState> {
  let known: Partial<IntakeState> = {};
  try {
    known = JSON.parse(await readFile(path, 'utf8')) as Partial<IntakeState>;
    if (known?.schemaVersion !== INTAKE_SCHEMA_VERSION || typeof known.jobs !== 'object' || known.jobs === null) throw new SyntaxError();
  } catch (error) {
    if (errno(error) !== 'ENOENT') {
      if (!(error instanceof SyntaxError)) throw error;
      throw new ScanError('integrity', `${path} is damaged. Delete it to check every source again. The registry itself is not affected.`);
    }
  }
  const jobs: Record<string, Job> = {};
  for (const entry of sources) {
    const key = jobKey(entry);
    const fresh: Job = { ...entry, state: 'active', source: null, etag: null, seen: null, nextAt: now, attempts: 0, checkedAt: null, leased: false, error: null };
    jobs[key] = { ...fresh, ...(Object.hasOwn(known.jobs ?? {}, key) ? known.jobs?.[key] : {}), ...entry };
  }
  return { schemaVersion: INTAKE_SCHEMA_VERSION, pausedUntil: Number(known.pausedUntil) || 0, jobs };
}

export function describeIntake(report: IntakeReport): string {
  const lines = report.results.map((item) => `${item.repository} ${item.track}: ${item.outcome}${item.message ? ` (${item.message})` : ''}`);
  const { queue, fresh } = report;
  lines.push(`${queue.sources} sources, ${queue.due} still due, ${queue.failing} failing, ${queue.gone} gone, ${queue.dead} given up. ${report.requests} API requests.`);
  for (const priority of Object.keys(TIERS) as Priority[]) {
    if (fresh[priority].sources > 0) lines.push(`  ${priority}: ${fresh[priority].onTime} of ${fresh[priority].sources} checked in the last ${TIERS[priority].target / HOUR} hours`);
  }
  if (report.stopped === 'request-budget') lines.push('Stopped at the request limit. Run it again for the rest.');
  if (report.resumeAt) lines.push(`GitHub's rate limit is reached. Run it again after ${report.resumeAt}.`);
  if (queue.dead > 0) lines.push('Add --retry to try the sources again that were given up.');
  return lines.join('\n');
}
