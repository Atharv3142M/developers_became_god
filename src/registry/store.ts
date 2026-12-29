// File-backed registry store. Layout under the data directory:
//
//   ledger.jsonl                  append-only change events (the change feed)
//   objects/observations/<h>.json write-once dbg.scan/v1 documents
//   objects/ancestry/<h>.json     write-once ancestry evidence
//   objects/reviews/<h>.json      write-once digest reviews
//
// Object names are SHA-256 hashes of their bytes, so re-ingesting the same
// scan finds the same object and records nothing new. State is rebuilt by
// replaying the ledger; no file is ever rewritten.

import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ScanError } from '../scanner/errors.ts';
import { compareStrings, sha256Hex } from '../scanner/hash.ts';
import { serializeScan } from '../scanner/scan.ts';
import { SCAN_SCHEMA_VERSION, type ModuleRecord, type ScanResult } from '../scanner/types.ts';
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
  /** module id → seq of the pointer-advanced event that removed it, while it stays absent. */
  readonly removed = new Map<string, number>();
  /** `source qualifiedRef` for tags → first commit observed. */
  private readonly tagCommits = new Map<string, string>();
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(dir: string) {
    this.dir = dir;
  }

  static async open(dir: string): Promise<Registry> {
    const registry = new Registry(dir);
    for (const kind of ['observations', 'ancestry', 'reviews']) await mkdir(join(dir, 'objects', kind), { recursive: true });
    let text = '';
    try {
      text = await readFile(join(dir, 'ledger.jsonl'), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      const event = JSON.parse(line) as ChangeEvent;
      if (event.seq !== registry.events.length + 1) throw new ScanError('invalid-input', 'The registry ledger is out of sequence.');
      await registry.apply(event);
    }
    return registry;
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

  recordReview(review: ReviewRecord): Promise<ChangeEvent | null> {
    const run = this.queue.then(() => this.recordReviewNow(review));
    this.queue = run.catch(() => undefined);
    return run;
  }

  // -------------------------------------------------------------------------

  private async ingestNow(input: ScanResult | string, ancestry: AncestryEvidence | null): Promise<IngestResult> {
    const scan = normalizeScan(typeof input === 'string' ? parseJson(input, 'scan') : input);
    const text = serializeScan(scan);
    const id = `obs:${sha256Hex(text)}`;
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
    if (evidence && this.ancestry.get(ancestryKeyOf(evidence))?.id !== evidence.id) {
      await this.writeObject('ancestry', evidence.id, `${JSON.stringify(stripId(evidence), null, 2)}\n`);
      pending.push({ type: 'ancestry-recorded', evidence: evidence.id, source: evidence.source, base: evidence.base, head: evidence.head, status: evidence.status });
    }
    // Commit the observation first so the pointer decision sees it.
    const recorded = await this.commit(pending);

    // A duplicate is re-evaluated only when it brings new ancestry evidence.
    const evaluate = channel !== null && (!duplicate || (evidence !== null && recorded.some((event) => event.type === 'ancestry-recorded')));
    if (evaluate) recorded.push(...(await this.commit(this.decidePointer(id, channel as string, scan, duplicate))));
    return { observation: id, duplicate, events: recorded };
  }

  /** The pointer rules. See docs/registry.md, "When the current pointer advances". */
  private decidePointer(id: string, channel: string, scan: ScanResult, duplicate: boolean): NewChangeEvent[] {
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

    const evidence = this.ancestry.get(ancestryKey(source, current.commit, scan.revision.commit));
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
    const review = validateReview(input);
    if (this.reviews.has(review.id)) return null;
    await this.writeObject('reviews', review.id, reviewText(review));
    const [event] = await this.commit([{ type: 'review-recorded', review: review.id, module: review.module, digest: review.digest, decision: review.decision }]);
    return event;
  }

  /** Append events to the ledger, then apply them. */
  private async commit(pending: NewChangeEvent[]): Promise<ChangeEvent[]> {
    if (pending.length === 0) return [];
    const events = pending.map((event, index) => ({ schemaVersion: CHANGE_SCHEMA_VERSION, seq: this.events.length + index + 1, ...event }) as ChangeEvent);
    await appendFile(join(this.dir, 'ledger.jsonl'), events.map((event) => `${JSON.stringify(event)}\n`).join(''), 'utf8');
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
        this.pointers.set(event.channel, { ...event.to, seq: event.seq });
        for (const id of event.modules.removed) this.removed.set(id, event.seq);
        for (const module of (this.observations.get(event.to.observation) as Observation).scan.modules) this.removed.delete(module.id);
        break;
      case 'review-recorded':
        this.reviews.set(event.review, validateReview(parseJson(await this.readObject('reviews', event.review), 'stored review') as ReviewRecord));
        break;
      default:
        break;
    }
  }

  private objectPath(kind: string, id: string): string {
    const hex = id.slice(id.indexOf(':') + 1);
    if (!/^[0-9a-f]{64}$/.test(hex)) throw new ScanError('invalid-input', 'Malformed object id.');
    return join(this.dir, 'objects', kind, `${hex}.json`);
  }

  private async writeObject(kind: string, id: string, text: string): Promise<void> {
    const path = this.objectPath(kind, id);
    try {
      await writeFile(path, text, { encoding: 'utf8', flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Left by an interrupted ingest. Same name means same bytes, unless the file was damaged.
      if ((await readFile(path, 'utf8')) !== text) throw new ScanError('invalid-input', `Stored object ${id} does not match its name.`);
    }
  }

  private async readObject(kind: string, id: string): Promise<string> {
    const text = await readFile(this.objectPath(kind, id), 'utf8');
    if (`${id.slice(0, id.indexOf(':'))}:${sha256Hex(text)}` !== id) throw new ScanError('invalid-input', `Stored object ${id} does not match its name.`);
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
  const scan = value as ScanResult;
  if (scan?.schemaVersion !== SCAN_SCHEMA_VERSION) throw new ScanError('invalid-input', `Scans must use schema ${SCAN_SCHEMA_VERSION}.`);
  const ok =
    typeof scan.source?.id === 'string' &&
    typeof scan.source.alias === 'string' &&
    typeof scan.revision?.commit === 'string' &&
    SHA.test(scan.revision.commit) &&
    (scan.coverage?.state === 'complete' || scan.coverage?.state === 'partial') &&
    Array.isArray(scan.modules) &&
    Array.isArray(scan.packages) &&
    Array.isArray(scan.dependencies) &&
    scan.modules.every((module: ModuleRecord) => typeof module.id === 'string' && module.id.startsWith(`${scan.source.id}:`));
  if (!ok) throw new ScanError('invalid-input', 'The scan is missing required dbg.scan/v1 fields.');
  return { ...scan, selection: null, comparison: null };
}

function validateAncestry(value: AncestryEvidence): AncestryEvidence & { id: string } {
  const ok =
    value?.schemaVersion === ANCESTRY_SCHEMA_VERSION &&
    typeof value.source === 'string' &&
    SHA.test(value.base) &&
    SHA.test(value.head) &&
    ['ahead', 'behind', 'identical', 'diverged'].includes(value.status) &&
    (value.via === 'github-compare' || value.via === 'fixture');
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

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ScanError('invalid-input', `The ${what} is not valid JSON.`);
  }
}
