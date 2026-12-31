// File-backed registry store. Layout under the data directory:
//
//   ledger.jsonl                  append-only change events, one JSON array per ingest
//   objects/observations/<h>.json write-once dbg.scan/v1 documents
//   objects/ancestry/<h>.json     write-once ancestry evidence
//   objects/reviews/<h>.json      write-once digest reviews
//   objects/licenses/<h>.json     write-once dbg.license/v1 reports
//
// Object names are SHA-256 hashes of their bytes, so re-ingesting the same
// scan finds the same object and records nothing new. State is rebuilt by
// replaying the ledger; recorded events and objects are never rewritten.
//
// One ledger line is one ingest. Its objects are synced to disk first, then the
// line is appended and synced. A line without its newline was interrupted, so it
// never happened: readers ignore it and the next writer cuts it off.

import { mkdir, open, readFile, truncate } from 'node:fs/promises';
import { join } from 'node:path';
import { acquireLock, errno, syncDirectory, writeFileAtomic, type Lock } from '../fs/durable.ts';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { KNOWN_IDS, LICENSE_SCHEMA_VERSION, LICENSE_STATUSES, type LicenseFile, type LicenseReport, type SkillLicense } from '../scanner/license.ts';
import { serializeScan } from '../scanner/scan.ts';
import type { ModuleRecord, ScanResult } from '../scanner/types.ts';
import { validateScan } from './scan-shape.ts';
import {
  ANCESTRY_SCHEMA_VERSION,
  CHANGE_SCHEMA_VERSION,
  REVIEW_SCHEMA_VERSION,
  type AncestryEvidence,
  type ChangeEvent,
  type HoldReason,
  type IngestResult,
  type NewChangeEvent,
  type ObservationRef,
  type ReviewRecord,
} from './types.ts';

const SHA = /^[0-9a-f]{40}$/;

export interface Observation {
  id: string;
  seq: number;
  channel: string | null;
  scan: ScanResult;
}

export interface ModuleVersion {
  module: string;
  digest: string;
  firstSeq: number;
  /** Observations that saw this exact digest, in ledger order. */
  observations: string[];
}

/** License evidence for one skill at one commit, from the last report recorded for it. */
export interface RecordedLicense {
  /** Object id of the stored report. */
  report: string;
  skill: SkillLicense;
  /** The report's records for `skill.files`. */
  files: LicenseFile[];
}

export interface SourceState {
  id: string;
  alias: string;
  url: string;
  defaultBranch: string;
}

export class Registry {
  readonly dir: string;
  readonly events: ChangeEvent[] = [];
  readonly sources = new Map<string, SourceState>();
  readonly observations = new Map<string, Observation>();
  /** module id → versions in first-seen order. */
  readonly versions = new Map<string, ModuleVersion[]>();
  /** channel → current observation. */
  readonly pointers = new Map<string, ObservationRef & { seq: number }>();
  /** `source base...head` → evidence. */
  readonly ancestry = new Map<string, AncestryEvidence & { id: string }>();
  readonly reviews = new Map<string, ReviewRecord>();
  private readonly licenses = new Map<string, RecordedLicense>();
  /** module id → seq of the pointer-advanced event that removed it, while it stays absent. */
  readonly removed = new Map<string, number>();
  /** `source qualifiedRef` for tags → first commit observed. */
  private readonly tagCommits = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();
  /** Length of the ledger's committed bytes. */
  private ledgerBytes = 0;
  /** Sources that the catalog hides. */
  readonly withdrawn = new Set<string>();
  private lock: Lock | null = null;

  private constructor(dir: string) {
    this.dir = dir;
  }

  /**
   * Replays the ledger. The default is read-only and takes no lock. A writer
   * holds the directory's lock until `close()`.
   */
  static async open(dir: string, options: { write?: boolean } = {}): Promise<Registry> {
    const registry = new Registry(dir);
    if (options.write) registry.lock = await acquireLock(join(dir, 'writer.lock'), 'this registry');
    try {
      await registry.replay();
      return registry;
    } catch (error) {
      await registry.close();
      throw error;
    }
  }

  /** Waits for queued writes and releases the writer lock. Reads keep working. */
  async close(): Promise<void> {
    await this.queue;
    const lock = this.lock;
    this.lock = null;
    await lock?.release();
  }

  private async replay(): Promise<void> {
    let bytes = Buffer.alloc(0);
    try {
      bytes = await readFile(this.ledgerPath);
    } catch (error) {
      if (errno(error) !== 'ENOENT') throw error;
    }
    this.ledgerBytes = bytes.lastIndexOf(0x0a) + 1;
    if (this.lock && this.ledgerBytes < bytes.length) await truncate(this.ledgerPath, this.ledgerBytes);
    const lines = bytes.toString('utf8', 0, this.ledgerBytes).split('\n');
    for (const [index, line] of lines.entries()) {
      if (line.trim() === '') continue;
      const value = parseJson(line, `registry ledger line ${index + 1}`);
      for (const event of (Array.isArray(value) ? value : [value]) as ChangeEvent[]) {
        if (event?.schemaVersion !== CHANGE_SCHEMA_VERSION || event.seq !== this.events.length + 1) {
          throw new ScanError('integrity', `The registry ledger is damaged at line ${index + 1}.`);
        }
        await this.apply(event);
      }
    }
  }

  private get ledgerPath(): string {
    return join(this.dir, 'ledger.jsonl');
  }

  get generation(): number {
    return this.events.length;
  }

  /** Ingest one scan. Calls are serialized so the ledger has one writer. */
  ingestScan(input: ScanResult | string, options: { ancestry?: AncestryEvidence | null } = {}): Promise<IngestResult> {
    const run = this.queue.then(() => this.ingestNow(input, options.ancestry ?? null));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Record a license report for a commit that already has a scan. Null when it was recorded before. */
  recordLicense(report: LicenseReport): Promise<ChangeEvent | null> {
    const run = this.queue.then(() => this.recordLicenseNow(report));
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Evidence counts only for the commit and digest it was collected at. A later version starts without any. */
  licenseOf(module: Pick<ModuleRecord, 'id' | 'digest'>, commit: string): RecordedLicense | null {
    return this.licenses.get(licenseKey(module, commit)) ?? null;
  }

  /** Hides a source from the catalog and refuses new scans of it, or takes that back. Null when nothing changes. */
  setWithdrawn(source: string, withdrawn: boolean, reason: string): Promise<ChangeEvent | null> {
    const run = this.queue.then(async () => {
      this.requireWriter();
      if (!this.sources.has(source)) throw new ScanError('not-found', `The registry has no source ${source}.`);
      if (this.withdrawn.has(source) === withdrawn) return null;
      const [event] = await this.commit([{ type: withdrawn ? 'source-withdrawn' : 'source-readmitted', source, reason }]);
      return event;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  recordReview(review: ReviewRecord): Promise<ChangeEvent | null> {
    const run = this.queue.then(() => this.recordReviewNow(review));
    this.queue = run.catch(() => undefined);
    return run;
  }

  // -------------------------------------------------------------------------

  private requireWriter(): void {
    if (!this.lock) throw new ScanError('invalid-input', 'This registry was opened read-only.');
  }

  private async ingestNow(input: ScanResult | string, ancestry: AncestryEvidence | null): Promise<IngestResult> {
    this.requireWriter();
    const scan = normalizeScan(typeof input === 'string' ? parseJson(input, 'scan') : input);
    const text = serializeScan(scan);
    const id = `obs:${sha256Hex(text)}`;
    if (this.withdrawn.has(scan.source.id)) throw new ScanError('conflict', `${scan.source.alias} was withdrawn from this registry.`);
    const pending: NewChangeEvent[] = [];
    const duplicate = this.observations.has(id);
    const channel = channelOf(scan);

    let evidence: (AncestryEvidence & { id: string }) | null = null;
    if (ancestry) {
      evidence = validateAncestry(ancestry);
      if (evidence.source !== scan.source.id) throw new ScanError('invalid-input', 'Ancestry evidence names a different source.');
    }

    if (!duplicate) {
      await this.writeObject('observations', id, text);
      if (!this.sources.has(scan.source.id)) {
        pending.push({ type: 'source-added', source: scan.source.id, alias: scan.source.alias, url: scan.source.url });
      }
      pending.push({
        type: 'observation-recorded',
        observation: id,
        source: scan.source.id,
        channel,
        ref: scan.revision.qualifiedRef ?? scan.revision.requestedRef,
        refKind: scan.revision.refKind,
        commit: scan.revision.commit,
        coverage: scan.coverage.state,
        gaps: scan.coverage.gaps.length,
        modules: scan.modules.length,
      });
      for (const module of scan.modules) {
        if (module.digest === null) continue;
        const known = this.versions.get(module.id)?.some((version) => version.digest === module.digest);
        if (!known) {
          pending.push({ type: 'version-observed', module: module.id, name: module.name, digest: module.digest, observation: id, commit: scan.revision.commit });
        }
      }
    }
    const newEvidence = evidence !== null && this.ancestry.get(ancestryKeyOf(evidence))?.id !== evidence.id;
    if (evidence && newEvidence) {
      await this.writeObject('ancestry', evidence.id, `${JSON.stringify(stripId(evidence), null, 2)}\n`);
      pending.push({ type: 'ancestry-recorded', evidence: evidence.id, source: evidence.source, base: evidence.base, head: evidence.head, status: evidence.status });
    }
    // A duplicate is re-evaluated only when it brings new ancestry evidence.
    if (channel !== null && (!duplicate || newEvidence)) pending.push(...this.decidePointer(id, channel, scan, duplicate, evidence));
    return { observation: id, duplicate, events: await this.commit(pending) };
  }

  /** The pointer rules. See docs/registry.md, "When the current pointer advances". */
  private decidePointer(
    id: string,
    channel: string,
    scan: ScanResult,
    duplicate: boolean,
    offered: (AncestryEvidence & { id: string }) | null,
  ): NewChangeEvent[] {
    const current = this.pointers.get(channel) ?? null;
    const candidate = { observation: id, commit: scan.revision.commit };
    const source = scan.source.id;
    const currentRef = current ? { observation: current.observation, commit: current.commit } : null;
    const hold = (reason: HoldReason, message: string, evidence: string | null = null): NewChangeEvent[] =>
      duplicate && this.lastHold(channel, id, reason) ? [] : [{ type: 'pointer-held', channel, source, candidate, current: currentRef, reason, message, evidence }];

    if (current?.observation === id) return [];
    if (scan.coverage.state !== 'complete') {
      return hold('partial-coverage', 'The scan has partial coverage. It is stored, but it cannot replace the current version or remove skills.');
    }
    if (scan.revision.refKind === 'tag' && scan.revision.qualifiedRef) {
      const first = this.tagCommits.get(`${source} ${scan.revision.qualifiedRef}`);
      if (first && first !== scan.revision.commit) {
        return hold('tag-moved', `Tag ${scan.revision.qualifiedRef} now names another commit. Earlier records stay; the new bytes need fresh admission.`);
      }
    }
    if (!current) return [this.advance(channel, scan, null, candidate, 'first-complete-observation', null)];
    if (current.commit === scan.revision.commit) return [this.advance(channel, scan, current, candidate, 'same-commit', null)];

    const key = ancestryKey(source, current.commit, scan.revision.commit);
    const evidence = offered && ancestryKeyOf(offered) === key ? offered : this.ancestry.get(key);
    if (!evidence) {
      return hold('order-unproven', 'No upstream comparison shows that this commit descends from the current one. Commit dates are not used as proof.');
    }
    switch (evidence.status) {
      case 'ahead':
        return [this.advance(channel, scan, current, candidate, 'ancestry', evidence.id)];
      case 'identical':
        return [this.advance(channel, scan, current, candidate, 'same-commit', evidence.id)];
      case 'behind':
        return hold('out-of-order', 'Upstream says this commit is older than the current one. It is kept as history only.', evidence.id);
      default:
        return hold('diverged', 'Upstream says this commit is on a diverged line. A maintainer must choose before the pointer moves.', evidence.id);
    }
  }

  private advance(
    channel: string,
    scan: ScanResult,
    current: ObservationRef | null,
    to: ObservationRef,
    basis: 'first-complete-observation' | 'same-commit' | 'ancestry',
    evidence: string | null,
  ): NewChangeEvent {
    const before = new Map<string, string | null>();
    if (current) for (const module of (this.observations.get(current.observation) as Observation).scan.modules) before.set(module.id, module.digest);
    const after = new Map(scan.modules.map((module) => [module.id, module.digest] as const));
    const added = [...after.keys()].filter((key) => !before.has(key)).sort(compareStrings);
    const removed = [...before.keys()].filter((key) => !after.has(key)).sort(compareStrings);
    const changed = [...after.keys()].filter((key) => before.has(key) && before.get(key) !== after.get(key)).sort(compareStrings);
    return {
      type: 'pointer-advanced',
      channel,
      source: scan.source.id,
      from: current ? { observation: current.observation, commit: current.commit } : null,
      to,
      basis,
      evidence,
      modules: current ? { added, changed, removed } : { added: [], changed: [], removed: [] },
    };
  }

  private lastHold(channel: string, observation: string, reason: HoldReason): boolean {
    for (let i = this.events.length - 1; i >= 0; i -= 1) {
      const event = this.events[i];
      if (event.type === 'pointer-held' && event.channel === channel && event.candidate.observation === observation) return event.reason === reason;
    }
    return false;
  }

  private async recordReviewNow(input: ReviewRecord): Promise<ChangeEvent | null> {
    this.requireWriter();
    const review = validateReview(input);
    if (this.reviews.has(review.id)) return null;
    await this.writeObject('reviews', review.id, reviewText(review));
    const [event] = await this.commit([{ type: 'review-recorded', review: review.id, module: review.module, digest: review.digest, decision: review.decision }]);
    return event;
  }

  private async recordLicenseNow(input: LicenseReport): Promise<ChangeEvent | null> {
    this.requireWriter();
    const report = validateLicense(input);
    const text = `${JSON.stringify(report, null, 2)}\n`;
    const id = `lic:${sha256Hex(text)}`;
    if (this.events.some((event) => event.type === 'license-recorded' && event.report === id)) return null;
    const { commit } = report.revision;
    const scanned = [...this.observations.values()].filter((item) => item.scan.source.id === report.source.id && item.scan.revision.commit === commit);
    if (scanned.length === 0) throw new ScanError('invalid-input', `Ingest a scan of ${commit} first. A license report is kept with the scan of the same commit.`);
    const known = new Set(scanned.flatMap((item) => item.scan.modules.map((module) => licenseKey(module, commit))));
    const stranger = report.skills.find((skill) => !known.has(licenseKey(skill, commit)));
    if (stranger) throw new ScanError('invalid-input', `The license report describes ${stranger.id} with a digest that no recorded scan of this commit has.`);
    await this.writeObject('licenses', id, text);
    const [event] = await this.commit([{ type: 'license-recorded', report: id, source: report.source.id, commit, skills: report.skills.length }]);
    return event;
  }

  /** Append one line of events to the ledger, sync it, then apply them. */
  private async commit(pending: NewChangeEvent[]): Promise<ChangeEvent[]> {
    if (pending.length === 0) return [];
    const events = pending.map((event, index) => ({ schemaVersion: CHANGE_SCHEMA_VERSION, seq: this.events.length + index + 1, ...event }) as ChangeEvent);
    const line = Buffer.from(`${JSON.stringify(events)}\n`, 'utf8');
    const created = this.ledgerBytes === 0;
    const handle = await open(this.ledgerPath, 'a');
    try {
      await handle.writeFile(line);
      await handle.sync();
    } catch (error) {
      await handle.truncate(this.ledgerBytes); // drop a half-written line, e.g. on a full disk
      throw error;
    } finally {
      await handle.close();
    }
    if (created) await syncDirectory(this.dir);
    this.ledgerBytes += line.length;
    for (const event of events) await this.apply(event);
    return events;
  }

  private async apply(event: ChangeEvent): Promise<void> {
    this.events.push(event);
    switch (event.type) {
      case 'source-added':
        this.sources.set(event.source, { id: event.source, alias: event.alias, url: event.url, defaultBranch: '' });
        break;
      case 'observation-recorded': {
        const scan = normalizeScan(parseJson(await this.readObject('observations', event.observation), 'stored scan'));
        this.observations.set(event.observation, { id: event.observation, seq: event.seq, channel: event.channel, scan });
        const source = this.sources.get(scan.source.id);
        if (source) Object.assign(source, { alias: scan.source.alias, url: scan.source.url, defaultBranch: scan.source.defaultBranch });
        if (scan.revision.refKind === 'tag' && scan.revision.qualifiedRef) {
          const key = `${scan.source.id} ${scan.revision.qualifiedRef}`;
          if (!this.tagCommits.has(key)) this.tagCommits.set(key, scan.revision.commit);
        }
        for (const module of scan.modules) {
          if (module.digest === null) continue;
          const list = this.versions.get(module.id) ?? [];
          let version = list.find((item) => item.digest === module.digest);
          if (!version) {
            version = { module: module.id, digest: module.digest, firstSeq: event.seq, observations: [] };
            list.push(version);
            this.versions.set(module.id, list);
          }
          version.observations.push(event.observation);
        }
        break;
      }
      case 'ancestry-recorded': {
        const evidence = validateAncestry(parseJson(await this.readObject('ancestry', event.evidence), 'stored ancestry') as AncestryEvidence);
        this.ancestry.set(ancestryKeyOf(evidence), evidence);
        break;
      }
      case 'pointer-advanced':
        if (this.observations.get(event.to.observation)?.channel !== event.channel || (event.from?.observation ?? null) !== (this.pointers.get(event.channel)?.observation ?? null)) {
          throw new ScanError('integrity', `Registry event ${event.seq} moves a pointer from a state the ledger does not show.`);
        }
        this.pointers.set(event.channel, { ...event.to, seq: event.seq });
        for (const id of event.modules.removed) this.removed.set(id, event.seq);
        for (const module of (this.observations.get(event.to.observation) as Observation).scan.modules) this.removed.delete(module.id);
        break;
      case 'review-recorded':
        this.reviews.set(event.review, validateReview(parseJson(await this.readObject('reviews', event.review), 'stored review') as ReviewRecord));
        break;
      case 'license-recorded': {
        const report = validateLicense(parseJson(await this.readObject('licenses', event.report), 'stored license report'));
        const files = new Map(report.files.map((file) => [file.path, file]));
        for (const skill of report.skills) {
          this.licenses.set(licenseKey(skill, report.revision.commit), { report: event.report, skill, files: skill.files.map((path) => files.get(path) as LicenseFile) });
        }
        break;
      }
      case 'version-observed':
        if (!this.versions.get(event.module)?.some((version) => version.digest === event.digest)) {
          throw new ScanError('integrity', `Registry event ${event.seq} names a version that no recorded scan contains.`);
        }
        break;
      case 'pointer-held':
        break;
      case 'source-withdrawn':
      case 'source-readmitted':
        if (!this.sources.has(event.source)) throw new ScanError('integrity', `Registry event ${event.seq} names a source that was never added.`);
        if (event.type === 'source-withdrawn') this.withdrawn.add(event.source);
        else this.withdrawn.delete(event.source);
        break;
      default:
        throw new ScanError('integrity', 'The registry ledger has an event type this version does not know. Update dbg-skills.');
    }
  }

  private objectPath(kind: string, id: string): string {
    const hex = id.slice(id.indexOf(':') + 1);
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new ScanError('invalid-input', 'Malformed object id.');
    return join(this.dir, 'objects', kind, `${hex}.json`);
  }

  /** The name is the hash of the bytes, so replacing a damaged leftover is safe. */
  private async writeObject(kind: string, id: string, text: string): Promise<void> {
    const path = this.objectPath(kind, id);
    if ((await readFile(path, 'utf8').catch(() => null)) === text) return;
    await mkdir(join(this.dir, 'objects', kind), { recursive: true });
    await writeFileAtomic(path, text);
  }

  private async readObject(kind: string, id: string): Promise<string> {
    let text: string;
    try {
      text = await readFile(this.objectPath(kind, id), 'utf8');
    } catch (error) {
      if (errno(error) === 'ENOENT') throw new ScanError('integrity', `Stored object ${id} is missing.`);
      throw error;
    }
    if (`${id.slice(0, id.indexOf(':'))}:${sha256Hex(text)}` !== id) throw new ScanError('integrity', `Stored object ${id} does not match its name.`);
    return text;
  }
}

// ---------------------------------------------------------------------------

/** `branch:<name>` per branch; every tag of a source shares one `releases` channel; commits have none. */
export function channelOf(scan: ScanResult): string | null {
  const ref = scan.revision.qualifiedRef;
  if (scan.revision.refKind === 'branch' && ref?.startsWith('refs/heads/')) return `${scan.source.id}#branch:${ref.slice('refs/heads/'.length)}`;
  if (scan.revision.refKind === 'tag') return `${scan.source.id}#releases`;
  return null;
}

export function ancestryKey(source: string, base: string, head: string): string {
  return `${source} ${base}...${head}`;
}

/** The stored form drops per-request fields so the same commit and inputs give the same object. */
function normalizeScan(value: unknown): ScanResult {
  const scan = validateScan(value);
  if (!scan.modules.every((module: ModuleRecord) => module.id.startsWith(`${scan.source.id}:`))) throw new ScanError('invalid-input', 'The scan lists a skill from another source.');
  return { ...scan, selection: null, comparison: null };
}

function validateAncestry(value: AncestryEvidence): AncestryEvidence & { id: string } {
  const ok =
    value?.schemaVersion === ANCESTRY_SCHEMA_VERSION &&
    typeof value.source === 'string' &&
    typeof value.base === 'string' &&
    SHA.test(value.base) &&
    typeof value.head === 'string' &&
    SHA.test(value.head) &&
    ['ahead', 'behind', 'identical', 'diverged'].includes(value.status) &&
    ['github-compare', 'git-history', 'fixture'].includes(value.via);
  if (!ok) throw new ScanError('invalid-input', `Ancestry evidence must be a valid ${ANCESTRY_SCHEMA_VERSION} document.`);
  const clean: AncestryEvidence = {
    schemaVersion: ANCESTRY_SCHEMA_VERSION,
    source: value.source,
    base: value.base,
    head: value.head,
    status: value.status,
    aheadBy: Number(value.aheadBy) || 0,
    behindBy: Number(value.behindBy) || 0,
    via: value.via,
  };
  return { ...clean, id: `anc:${sha256Hex(`${JSON.stringify(clean, null, 2)}\n`)}` };
}

function stripId(evidence: AncestryEvidence & { id: string }): AncestryEvidence {
  const { id: _id, ...rest } = evidence;
  return rest;
}

export function ancestryKeyOf(evidence: AncestryEvidence): string {
  return ancestryKey(evidence.source, evidence.base, evidence.head);
}

function validateReview(value: ReviewRecord): ReviewRecord {
  const ok =
    value?.schemaVersion === REVIEW_SCHEMA_VERSION &&
    typeof value.module === 'string' &&
    typeof value.digest === 'string' &&
    value.digest.startsWith('sha256:') &&
    (value.decision === 'approved-standalone' || value.decision === 'rejected') &&
    typeof value.reviewedBy === 'string' &&
    (value.distribution === 'repo-owned' || value.distribution === 'redistribution-approved');
  if (!ok) throw new ScanError('invalid-input', `Reviews must be valid ${REVIEW_SCHEMA_VERSION} documents.`);
  const review = { ...value, id: '' };
  return { ...review, id: `rev:${sha256Hex(reviewText(review))}` };
}

/** Stored review bytes: the record without its id, which is the hash of these bytes. */
function reviewText(review: ReviewRecord): string {
  const { id: _id, ...rest } = review;
  return `${JSON.stringify(rest, null, 2)}\n`;
}

function licenseKey(module: Pick<ModuleRecord, 'id' | 'digest'>, commit: string): string {
  return `${commit} ${module.digest} ${module.id}`;
}

function validateLicense(value: unknown): LicenseReport {
  const report = value as LicenseReport;
  const text = (item: unknown) => typeof item === 'string';
  const textOrNull = (item: unknown) => item === null || text(item);
  const spdxOrNull = (item: unknown) => item === null || KNOWN_IDS.includes(item as string);
  const list = (items: unknown, check: (item: any) => boolean) => Array.isArray(items) && items.every((item) => typeof item === 'object' && item !== null && check(item));
  const ok =
    report?.schemaVersion === LICENSE_SCHEMA_VERSION &&
    text(report.source?.id) &&
    text(report.revision?.commit) &&
    SHA.test(report.revision.commit) &&
    list(report.files, (file: LicenseFile) => text(file.path) && (file.kind === 'license' || file.kind === 'notice') && spdxOrNull(file.spdx) && textOrNull(file.unread)) &&
    list(report.skills, (skill: SkillLicense) =>
      text(skill.id) &&
      skill.id.startsWith(`${report.source.id}:`) &&
      textOrNull(skill.digest) &&
      LICENSE_STATUSES.includes(skill.status) &&
      Array.isArray(skill.licenses) &&
      skill.licenses.every((id) => KNOWN_IDS.includes(id)) &&
      // These two statuses claim one license, so the search filter can rely on it.
      (!['consistent', 'declared-only'].includes(skill.status) || skill.licenses.length === 1) &&
      list(skill.declarations, (item) => text(item.path) && text(item.value) && (item.line === null || Number.isInteger(item.line)) && spdxOrNull(item.spdx)) &&
      Array.isArray(skill.files) &&
      skill.files.every((path) => report.files.some((file) => file.path === path)));
  if (!ok) throw new ScanError('invalid-input', `License evidence must be a valid ${LICENSE_SCHEMA_VERSION} document.`);
  return report;
}

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ScanError('invalid-input', `The ${what} is not valid JSON.`);
  }
}
