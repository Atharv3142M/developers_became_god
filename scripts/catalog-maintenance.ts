// Turns one run of the scheduled catalog maintenance into a plan: which sources
// moved, whether the result may be published, and whether it is worth a pull
// request. It reads only the files it is given, so it needs no network and
// writes only its own output file.
//
//   node scripts/catalog-maintenance.ts --previous <sources.json> --sources <sources.json>
//     --previous-evidence <evidence.json> [--next-evidence <evidence.json>]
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
import { parseCuratedSources, type CuratedSources, type SourceEvidence } from './catalog-sources.ts';
import { planRefresh, STALE_AFTER_DAYS, type Decision, type SourceOutcome } from './catalog-refresh.ts';

export const MAINTENANCE_VERSION = 'dbg.catalog-maintenance/v1';

const DECISIONS: Decision[] = ['current', 'updated', 'stale', 'kept', 'license-review', 'withdrawn'];
/** Decisions that change what the catalog lists or where it points. Freshness alone never makes a change material. */
const MATERIAL: ReadonlySet<Decision> = new Set(['updated', 'license-review', 'withdrawn']);

export interface MaintenanceInput {
  previous: CuratedSources;
  next: CuratedSources;
  previousEvidence: SourceEvidence[];
  nextEvidence: SourceEvidence[];
  failures: string[];
  build: 'ok' | 'failed';
  now: number;
}

export interface MaintenancePlan {
  schemaVersion: typeof MAINTENANCE_VERSION;
  build: 'ok' | 'failed';
  /** True when a pin moved, a source was added or withdrawn, or a license needs a reader. */
  material: boolean;
  /** False when the snapshot must not be published: the build failed, or a license change is waiting for a reader. */
  publish: boolean;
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
  const material = refresh.outcomes.some((outcome) => MATERIAL.has(outcome.decision));
  return {
    schemaVersion: MAINTENANCE_VERSION,
    build: input.build,
    material,
    publish: input.build === 'ok' && refresh.publish,
    counts,
    outcomes: refresh.outcomes,
  };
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

/** check-sources.ts prints `Failed: owner/name: message`. Only the part after the prefix is a source line. */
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
      nextEvidence: values['next-evidence'] ? await readEvidence(resolve(values['next-evidence'])) : [],
      failures,
      build,
      now: Date.now(),
    });
    const text = `${JSON.stringify(plan, null, 2)}\n`;
    if (values.output) await writeFileAtomic(resolve(values.output), text);
    console.log(`material: ${plan.material}, publish: ${plan.publish}, build: ${plan.build}`);
    console.log(DECISIONS.map((decision) => `${decision}: ${plan.counts[decision]}`).join(', '));
    for (const outcome of plan.outcomes) {
      if (outcome.decision !== 'current') console.log(`${outcome.decision} ${outcome.repository}: ${outcome.note}`);
    }
  } catch (error) {
    const { message } = toSafeError(error);
    console.error(`catalog-maintenance: ${message}`);
    process.exitCode = 1;
  }
}
