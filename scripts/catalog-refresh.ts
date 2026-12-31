// Decides what one refresh of the curated catalog may publish, source by source.
// Pure functions: no network and no files. check-sources.ts reads GitHub,
// scan-catalog.ts builds the snapshot, and this file says which results are
// fit to replace the committed ones. docs/catalog.md has the rules.

import { licenseChanges, type CuratedSource, type CuratedSources, type SourceEvidence } from './catalog-sources.ts';

export type Decision = 'current' | 'updated' | 'stale' | 'kept' | 'license-review' | 'withdrawn';

export interface SourceOutcome {
  repository: string;
  decision: Decision;
  note: string;
}

export interface RefreshInput {
  /** The list that is committed now. */
  previous: CuratedSources;
  /** The list after check-sources.ts. */
  next: CuratedSources;
  /** Lines from check-sources.ts, each starting with `owner/name:`. */
  failures: readonly string[];
  /** Evidence of the committed snapshot and of the new build. */
  previousEvidence: readonly SourceEvidence[];
  nextEvidence: readonly SourceEvidence[];
  now: number;
  /** A source whose last check is older than this is marked stale. */
  staleAfterDays: number;
  /** Set only after someone has read the changed license files. */
  acceptLicenses: boolean;
}

export interface RefreshPlan {
  outcomes: SourceOutcome[];
  /** False when a license change is waiting for a reader. The committed snapshot then stays as it is. */
  publish: boolean;
}

export const DAY = 86_400_000;
/** Two weeks without a check makes a source stale. The catalog's freshness uses the same limit. */
export const STALE_AFTER_DAYS = 14;

export function planRefresh(input: RefreshInput): RefreshPlan {
  const previous = new Map(input.previous.sources.map((source) => [key(source.repository), source]));
  const failed = new Set(input.failures.map((line) => key(line.split(':')[0] ?? '')));
  const changed = new Set(licenseChanges(input.previousEvidence, input.nextEvidence).map((line) => key(line.replace(/ \(new\)$/, ''))));
  const outcomes: SourceOutcome[] = [];

  for (const source of input.next.sources) {
    outcomes.push(decide(source, previous.get(key(source.repository)), { failed, changed, input }));
  }
  const listed = new Set(input.next.sources.map((source) => key(source.repository)));
  for (const source of input.previous.sources) {
    if (!listed.has(key(source.repository))) outcomes.push({ repository: source.repository, decision: 'withdrawn', note: 'It is no longer in the list.' });
  }

  const reviews = outcomes.filter((outcome) => outcome.decision === 'license-review');
  return { outcomes, publish: reviews.length === 0 || input.acceptLicenses };
}

function decide(source: CuratedSource, before: CuratedSource | undefined, context: { failed: Set<string>; changed: Set<string>; input: RefreshInput }): SourceOutcome {
  const { repository } = source;
  const name = key(repository);
  if (source.withdrawn) return { repository, decision: 'withdrawn', note: `${source.withdrawn.kind}: ${source.withdrawn.reason}` };
  if (context.failed.has(name)) return { repository, decision: 'kept', note: 'The check failed, so the last good snapshot is kept for this source.' };
  if (context.changed.has(name)) return { repository, decision: 'license-review', note: 'Its license files changed. Read them, then run again with the license acceptance.' };
  const moved = before === undefined || lastCommit(before) !== lastCommit(source);
  if (moved) return { repository, decision: 'updated', note: `Tracked ref now at ${lastCommit(source).slice(0, 7)}.` };
  if (!source.checked) return { repository, decision: 'stale', note: 'It has never been checked.' };
  const age = (context.input.now - Date.parse(source.checked.at)) / DAY;
  if (age > context.input.staleAfterDays) return { repository, decision: 'stale', note: `Last checked ${Math.floor(age)} days ago.` };
  return { repository, decision: 'current', note: 'Unchanged and recently checked.' };
}

function lastCommit(source: CuratedSource): string {
  return source.pins[source.pins.length - 1]?.commit ?? '';
}

function key(repository: string): string {
  return repository.toLowerCase();
}
