// Turns one run of the scheduled catalog maintenance into a plan: which sources
// moved, whether the result may be published, and whether it is worth a pull
// request. It reads only the files it is given, so it needs no network and
// writes only its own output file.
//
//   node scripts/catalog-maintenance.ts --previous <sources.json> --sources <sources.json>
//     --previous-evidence <evidence.json> [--next-evidence <evidence.json>]
//     [--previous-catalog <catalog.json>] [--next-catalog <catalog.json>]
//     [--failures <file>] [--build ok|failed] [--output <plan.json>]
//
// --failures holds the stderr lines of check-sources.ts (`Failed: owner/name: …`).
// --build says whether scan-catalog.ts produced a complete snapshot this run.
// Exit codes: 0 plan written, 1 the inputs are not valid.

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { writeFileAtomic } from '../src/fs/durable.ts';
import { toSafeError } from '../src/scanner/errors.ts';
import { parseCuratedSources, type CuratedSources, type Pin, type SourceEvidence } from './catalog-sources.ts';
import { DAY, planRefresh, STALE_AFTER_DAYS, type Decision, type SourceOutcome } from './catalog-refresh.ts';

export const MAINTENANCE_VERSION = 'dbg.catalog-maintenance/v1';

/** A refresh is due once the committed check times are this old: half the limit, so the branch is committed before a source goes stale. */
export const REFRESH_AFTER_DAYS = STALE_AFTER_DAYS / 2;

const DECISIONS: Decision[] = ['current', 'updated', 'stale', 'kept', 'license-review', 'withdrawn'];
/** Decisions that make a change material. `updated` is material only when the listing changed, see maintenancePlan. Freshness alone never does. */
const MATERIAL: ReadonlySet<Decision> = new Set(['updated', 'license-review', 'withdrawn']);

export interface MaintenanceInput {
  previous: CuratedSources;
  next: CuratedSources;
  previousEvidence: SourceEvidence[];
  nextEvidence: SourceEvidence[];
  /** The committed catalog.json, and the one this run built. Null when unavailable. */
  previousCatalog?: unknown;
  nextCatalog?: unknown;
  failures: string[];
  build: 'ok' | 'failed';
  now: number;
}

type Record_ = Record<string, unknown>;

const fingerprint = (value: unknown): string => JSON.stringify(value);

function coverageOf(revision: unknown): unknown {
  return (revision as Record_ | null | undefined)?.coverage ?? null;
}

/** Provider, state and decision of each security report. The scan time is left out: it changes on every run. */
function securityStates(security: unknown): unknown {
  if (!Array.isArray(security)) return null;
  return security.map((report) => {
    const item = report as Record_ | null;
    return [item?.provider, item?.state, item?.decision];
  });
}

/**
 * What a listing is made of: for each skill and pack, the fields a reader sees. The commit is
 * left out on purpose, so a pin that moved without changing any of these is not a change.
 * Returns null when the catalog has no readable skills list.
 */
export function listingFingerprints(catalog: unknown): Map<string, string> | null {
  const value = catalog as { skills?: unknown; packs?: unknown } | null;
  if (!value || !Array.isArray(value.skills)) return null;
  const map = new Map<string, string>();
  for (const skill of value.skills as Record_[]) {
    if (typeof skill?.id !== 'string') return null;
    map.set(
      `skill ${skill.id}`,
      fingerprint([
        skill.digest,
        skill.closureDigest,
        skill.license,
        skill.versionState,
        coverageOf(skill.revision),
        securityStates(skill.security),
      ]),
    );
  }
  const packs = value.packs ?? [];
  if (!Array.isArray(packs)) return null;
  for (const pack of packs as Record_[]) {
    if (typeof pack?.id !== 'string') return null;
    map.set(
      `pack ${pack.id}`,
      fingerprint([
        pack.slug,
        pack.name,
        pack.version,
        pack.skills,
        pack.relations,
        pack.nativeOnly,
        pack.nativePlugins,
        pack.dependencyCounts,
        coverageOf(pack.revision),
      ]),
    );
  }
  return map;
}

/** True unless both catalogs are known and give a reader the same skills and packs. */
export function contentChanged(previous: unknown, next: unknown): boolean {
  const before = listingFingerprints(previous);
  const after = listingFingerprints(next);
  if (before === null || after === null) return true;
  if (before.size !== after.size) return true;
  for (const [id, value] of after) {
    if (before.get(id) !== value) return true;
  }
  return false;
}

/**
 * What the evidence says about each repository, without its commit: the repository name and id,
 * its license and notice files (path, kind, blob, spdx) and the skills left out on purpose.
 */
export function evidenceFingerprints(evidence: SourceEvidence[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const item of evidence) {
    map.set(String(item.id), fingerprint([item.repository, item.licenseFiles, item.leftOut]));
  }
  return map;
}

/** True when a license or notice file, a left-out skill, a repository name or a repository id changed. */
export function evidenceChanged(previous: SourceEvidence[], next: SourceEvidence[]): boolean {
  const before = evidenceFingerprints(previous);
  const after = evidenceFingerprints(next);
  if (before.size !== after.size) return true;
  for (const [id, value] of after) {
    if (before.get(id) !== value) return true;
  }
  return false;
}

export interface PinMove {
  repository: string;
  from: string;
  to: string;
}

const shortPins = (pins: Pin[]): string => pins.map((pin) => pin.commit.slice(0, 7)).join(',');

/** Sources that are still listed and whose pinned commits differ from the committed list. */
export function pinMoves(previous: CuratedSources, next: CuratedSources): PinMove[] {
  const before = new Map(previous.sources.map((source) => [source.repository.toLowerCase(), source]));
  const moves: PinMove[] = [];
  for (const source of next.sources) {
    const old = before.get(source.repository.toLowerCase());
    if (!old || source.withdrawn) continue;
    const from = shortPins(old.pins);
    const to = shortPins(source.pins);
    if (from !== to) moves.push({ repository: source.repository, from, to });
  }
  return moves;
}

/** True when a listed source, not kept on a failed check, has check times older than REFRESH_AFTER_DAYS. */
function refreshDue(previous: CuratedSources, outcomes: SourceOutcome[], now: number): boolean {
  const kept = new Set(
    outcomes.filter((outcome) => outcome.decision === 'kept').map((outcome) => outcome.repository.toLowerCase()),
  );
  return previous.sources.some((source) => {
    if (source.withdrawn || kept.has(source.repository.toLowerCase())) return false;
    if (!source.checked) return true;
    const age = (now - Date.parse(source.checked.at)) / DAY;
    // A check time in the future, or one that does not parse, is not evidence of a recent check.
    if (!(age >= 0)) return true;
    return age > REFRESH_AFTER_DAYS;
  });
}

export interface MaintenancePlan {
  schemaVersion: typeof MAINTENANCE_VERSION;
  build: 'ok' | 'failed';
  /** True when the listing or the evidence changed, a source was added or withdrawn, or a license needs a reader. A moved pin alone is not. */
  material: boolean;
  /** False when the snapshot must not be published: the build failed, or a license change is waiting for a reader. */
  publish: boolean;
  /** True when the committed check times are older than REFRESH_AFTER_DAYS. */
  refreshDue: boolean;
  /** True when the branch should be pushed: publish, and material or refreshDue. */
  propose: boolean;
  /** Pins that moved in this run, with or without a change to the listing. */
  pinsMoved: PinMove[];
  counts: Record<Decision, number>;
  outcomes: SourceOutcome[];
}

export function maintenancePlan(input: MaintenanceInput): MaintenancePlan {
  const refresh = planRefresh({
    previous: input.previous,
    next: input.next,
    failures: input.failures,
    previousEvidence: input.previousEvidence,
    nextEvidence: input.nextEvidence,
    now: input.now,
    staleAfterDays: STALE_AFTER_DAYS,
    acceptLicenses: false,
  });
  const counts = Object.fromEntries(DECISIONS.map((decision) => [decision, 0])) as Record<Decision, number>;
  for (const outcome of refresh.outcomes) counts[outcome.decision] += 1;
  // A moved pin is material only when a reader would see a change: a skill or pack differs, or the
  // evidence differs (license or notice files, left-out skills, repository name or id). A pin that
  // moved with none of those (docs-only commits, or DBG's own pin following main) is not.
  // Without a complete build the listing is unknown, so a moved pin counts as a change.
  const listingMoved = input.build !== 'ok' || contentChanged(input.previousCatalog, input.nextCatalog);
  const material =
    evidenceChanged(input.previousEvidence, input.nextEvidence) ||
    refresh.outcomes.some((outcome) => {
      if (outcome.decision === 'updated') return listingMoved;
      return MATERIAL.has(outcome.decision);
    });
  const publish = input.build === 'ok' && refresh.publish;
  const due = refreshDue(input.previous, refresh.outcomes, input.now);
  return {
    schemaVersion: MAINTENANCE_VERSION,
    build: input.build,
    material,
    publish,
    refreshDue: due,
    propose: publish && (material || due),
    pinsMoved: pinMoves(input.previous, input.next),
    counts,
    outcomes: refresh.outcomes,
  };
}

/** The job summary line for a run that pushes nothing although pins moved. Empty when there is nothing to say. */
export function skipSummary(plan: MaintenancePlan): string {
  if (plan.propose || plan.build !== 'ok' || plan.material || plan.pinsMoved.length === 0) return '';
  const moves = plan.pinsMoved.map((move) => `${move.repository} ${move.from} → ${move.to}`).join('; ');
  return `Pins moved without a listing change: ${moves}. Nothing is pushed until a listing changes or the check times are ${REFRESH_AFTER_DAYS} days old.`;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, 'utf8'));
}

/** evidence.json holds `{ schemaVersion, sources }`, as written by scan-catalog.ts. */
async function readEvidence(file: string): Promise<SourceEvidence[]> {
  const value = (await readJson(file)) as { sources?: unknown } | null;
  if (!value || !Array.isArray(value.sources)) throw new Error(`${file} is not a catalog evidence file.`);
  return value.sources as SourceEvidence[];
}

/** check-sources.ts prints `Failed: owner/name: …`. Only the part after the prefix is a source line. */
export function failureLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/^Failed: /, '').trim())
    .filter((line) => /^[^:\s]+\/[^:\s]+:/.test(line));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({
      options: {
        previous: { type: 'string' },
        sources: { type: 'string' },
        'previous-evidence': { type: 'string' },
        'next-evidence': { type: 'string' },
        'previous-catalog': { type: 'string' },
        'next-catalog': { type: 'string' },
        failures: { type: 'string' },
        build: { type: 'string' },
        output: { type: 'string' },
      },
    });
    const previousPath = values.previous;
    const sourcesPath = values.sources;
    const evidencePath = values['previous-evidence'];
    if (!previousPath || !sourcesPath || !evidencePath)
      throw new Error('--previous, --sources and --previous-evidence are required.');
    const build = values.build ?? 'failed';
    if (build !== 'ok' && build !== 'failed') throw new Error('--build must be ok or failed.');
    if (build === 'ok' && !values['next-evidence'])
      throw new Error('--next-evidence is required when the build is ok.');
    const failures = values.failures ? failureLines(await readFile(resolve(values.failures), 'utf8')) : [];
    const plan = maintenancePlan({
      previous: parseCuratedSources(await readJson(resolve(previousPath))),
      next: parseCuratedSources(await readJson(resolve(sourcesPath))),
      previousEvidence: await readEvidence(resolve(evidencePath)),
      previousCatalog: values['previous-catalog'] ? await readJson(resolve(values['previous-catalog'])) : null,
      nextCatalog: values['next-catalog'] ? await readJson(resolve(values['next-catalog'])) : null,
      nextEvidence: values['next-evidence'] ? await readEvidence(resolve(values['next-evidence'])) : [],
      failures,
      build,
      now: Date.now(),
    });
    const text = `${JSON.stringify(plan, null, 2)}\n`;
    if (values.output) await writeFileAtomic(resolve(values.output), text);
    console.log(
      `material: ${plan.material}, publish: ${plan.publish}, propose: ${plan.propose}, refreshDue: ${plan.refreshDue}, build: ${plan.build}`,
    );
    console.log(DECISIONS.map((decision) => `${decision}: ${plan.counts[decision]}`).join(', '));
    for (const outcome of plan.outcomes) {
      if (outcome.decision !== 'current') console.log(`${outcome.decision} ${outcome.repository}: ${outcome.note}`);
    }
    const skipped = skipSummary(plan);
    if (skipped) console.log(skipped);
  } catch (error) {
    const { message } = toSafeError(error);
    console.error(`catalog-maintenance: ${message}`);
    process.exitCode = 1;
  }
}
