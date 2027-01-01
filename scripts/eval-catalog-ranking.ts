// Measures the recommendation ranking on the shipped catalog (catalog/catalog.json).
// Reports top-1, top-3, MRR and nDCG@5 for the fitting requests, and how many
// requests with nothing to fit get an answer. Content copies (same digest) count
// as one answer. Nothing is installed or fetched.
//
//   node scripts/eval-catalog-ranking.ts --set <name> [--json]
//
// Sets are files in eval/retrieval/. Say which ones guided tuning when you report.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { decide, LIMITS } from '../src/routing/recommend.ts';
import { rankByFields } from '../src/routing/match.ts';

export interface Task {
  id: string;
  query: string;
  relevant: string[];
}

export interface CatalogSkill {
  id: string;
  name: string;
  description: string | null;
  digest: string;
}

export interface Report {
  set: string;
  catalog: number;
  fitting: number;
  top1: number;
  top3: number;
  mrr: number;
  ndcg5: number;
  answeredFitting: number;
  wrongFirst: number;
  noFit: number;
  noFitAnswered: number;
  /** Fitting requests whose only right skills are no longer in the catalog. */
  droppedOnly: number;
}

/** Right answers by content digest, so a copy of the right skill counts. */
export type Matching = 'digest' | 'id';

/** `digest` counts any skill with the same content as the right one. `id` counts only the same id, as the earlier measure did. */
export function measure(
  name: string,
  tasks: readonly Task[],
  catalog: readonly CatalogSkill[],
  matching: Matching = 'digest',
): Report {
  const digestOf = new Map(catalog.map((skill) => [skill.id, matching === 'digest' ? skill.digest : skill.id]));
  const known = new Set(catalog.map((skill) => skill.id));
  const report: Report = {
    set: name,
    catalog: catalog.length,
    fitting: 0,
    top1: 0,
    top3: 0,
    mrr: 0,
    ndcg5: 0,
    answeredFitting: 0,
    wrongFirst: 0,
    noFit: 0,
    noFitAnswered: 0,
    droppedOnly: 0,
  };
  let mrr = 0;
  let ndcg = 0;
  for (const task of tasks) {
    const relevant = task.relevant.filter((id) => known.has(id));
    if (task.relevant.length > 0 && relevant.length === 0) report.droppedOnly += 1;
    // A content copy is the same answer, so only its first place in the list counts.
    const seen = new Set<string | undefined>();
    const ranked = rankByFields(task.query, catalog as never).filter((item) => {
      const key = digestOf.get(item.id);
      if (matching === 'digest' && seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const answer = decide(ranked, catalog.length, LIMITS).primary;
    if (relevant.length === 0) {
      report.noFit += 1;
      if (answer) report.noFitAnswered += 1;
      continue;
    }
    report.fitting += 1;
    const rightDigests = new Set(relevant.map((id) => digestOf.get(id)));
    const hits = ranked.map((item) => rightDigests.has(digestOf.get(item.id)));
    const first = hits.indexOf(true);
    if (first === 0) report.top1 += 1;
    if (first !== -1 && first < 3) report.top3 += 1;
    if (first !== -1) mrr += 1 / (first + 1);
    const gains = hits.slice(0, 5).reduce((sum, hit, index) => sum + (hit ? 1 / Math.log2(index + 2) : 0), 0);
    const ideal = Array.from(
      { length: Math.min(new Set(relevant.map((id) => digestOf.get(id))).size, 5) },
      (_, index) => 1 / Math.log2(index + 2),
    ).reduce((sum, gain) => sum + gain, 0);
    ndcg += ideal === 0 ? 0 : gains / ideal;
    if (answer) {
      report.answeredFitting += 1;
      if (!rightDigests.has(digestOf.get(answer.id))) report.wrongFirst += 1;
    }
  }
  report.mrr = round(mrr / Math.max(report.fitting, 1));
  report.ndcg5 = round(ndcg / Math.max(report.fitting, 1));
  return report;
}

const round = (value: number) => Math.round(value * 1000) / 1000;

async function readSet(name: string): Promise<Task[]> {
  const file = new URL(`../eval/retrieval/${name}.json`, import.meta.url);
  const parsed = JSON.parse(await readFile(file, 'utf8')) as { tasks: Task[] };
  return parsed.tasks;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { set: { type: 'string' }, json: { type: 'boolean' }, matching: { type: 'string' } },
  });
  const matching: Matching = values.matching === 'id' ? 'id' : 'digest';
  const catalog = (
    JSON.parse(await readFile(new URL('../catalog/catalog.json', import.meta.url), 'utf8')) as {
      skills: CatalogSkill[];
    }
  ).skills;
  const names = values.set ? [values.set] : ['tune-597'];
  const reports = [];
  for (const name of names) reports.push(measure(name, await readSet(name), catalog, matching));
  console.log(
    values.json
      ? JSON.stringify(reports, null, 2)
      : reports
          .map(
            (r) =>
              `${r.set} on ${r.catalog} skills\n  top1 ${r.top1}/${r.fitting}, top3 ${r.top3}, MRR ${r.mrr}, nDCG@5 ${r.ndcg5}\n  answered ${r.answeredFitting}, wrong first ${r.wrongFirst}\n  no-fit answered ${r.noFitAnswered}/${r.noFit}, labels only in dropped skills ${r.droppedOnly}`,
          )
          .join('\n\n'),
  );
}
