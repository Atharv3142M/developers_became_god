// Measures how well a ranking finds the right skill for a task
// (docs/evaluation.md). It uses the bundled demo catalog and no network.
//
//   node scripts/eval-retrieval.ts [--json]

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { CatalogQuery, type SkillHit } from '../src/registry/query.ts';
import { Registry } from '../src/registry/store.ts';
import { decide } from '../src/routing/recommend.ts';
import { rank } from '../src/routing/rank.ts';

export interface Task {
  id: string;
  area: string;
  /** `tune` may be used to choose settings. `test` may not. */
  split: 'tune' | 'test';
  query: string;
  /** Every skill that fits. Empty when none does, so the right answer is nothing. */
  relevant: string[];
}

export interface Metrics {
  answerable: number;
  hit1: number;
  hit3: number;
  recall5: number;
  mrr: number;
  ndcg5: number;
  /** Tasks with a fitting skill for which nothing was returned. */
  missed: number;
  unanswerable: number;
  /** Tasks without a fitting skill for which something was returned. */
  wrongAnswers: number;
}

export type Ranker = (query: string) => string[];

export function measure(tasks: readonly Task[], ranker: Ranker): Metrics {
  const sums = { hit1: 0, hit3: 0, recall5: 0, mrr: 0, ndcg5: 0, missed: 0, wrongAnswers: 0 };
  const answerable = tasks.filter((task) => task.relevant.length > 0);
  for (const task of answerable) {
    const found = ranker(task.query);
    const good = found.map((id) => task.relevant.includes(id));
    const first = good.indexOf(true);
    if (found.length === 0) sums.missed += 1;
    if (first === 0) sums.hit1 += 1;
    if (first !== -1 && first < 3) sums.hit3 += 1;
    if (first !== -1) sums.mrr += 1 / (first + 1);
    sums.recall5 += good.slice(0, 5).filter(Boolean).length / Math.min(task.relevant.length, 5);
    const gain = (hits: boolean[]) => hits.reduce((sum, hit, index) => sum + (hit ? 1 / Math.log2(index + 2) : 0), 0);
    sums.ndcg5 += gain(good.slice(0, 5)) / gain(Array(Math.min(task.relevant.length, 5)).fill(true));
  }
  const unanswerable = tasks.filter((task) => task.relevant.length === 0);
  sums.wrongAnswers = unanswerable.filter((task) => ranker(task.query).length > 0).length;
  const share = (value: number) => Math.round((value / Math.max(answerable.length, 1)) * 1000) / 1000;
  return {
    answerable: answerable.length,
    hit1: sums.hit1,
    hit3: sums.hit3,
    recall5: share(sums.recall5),
    mrr: share(sums.mrr),
    ndcg5: share(sums.ndcg5),
    missed: sums.missed,
    unanswerable: unanswerable.length,
    wrongAnswers: sums.wrongAnswers,
  };
}

/** 95% Wilson interval for a share, in percent. Small sets have wide ones. */
export function interval(hits: number, total: number): [number, number] {
  if (total === 0) return [0, 100];
  const z = 1.96;
  const p = hits / total;
  const middle = p + (z * z) / (2 * total);
  const spread = z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total));
  const scale = 100 / (1 + (z * z) / total);
  return [Math.round((middle - spread) * scale), Math.round((middle + spread) * scale)];
}

/** Calls `use` with the skills of the demo catalog in a temporary registry. */
export async function withDemoCatalog<T>(use: (query: CatalogQuery, skills: SkillHit[]) => T | Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-eval-'));
  try {
    const registry = await Registry.open(dir, { write: true });
    try {
      await ingestSeed(registry, SEED_MANIFEST);
      const query = new CatalogQuery(registry);
      return await use(query, query.search('', { kind: 'skill', limit: 200 }).results as SkillHit[]);
    } finally {
      await registry.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function loadTasks(): Promise<Task[]> {
  return (JSON.parse(await readFile(new URL('../eval/retrieval/tasks.json', import.meta.url), 'utf8')) as { tasks: Task[] }).tasks;
}

export async function evaluate() {
  const tasks = await loadTasks();
  return withDemoCatalog((query, skills) => {
    const rankers: Record<string, Ranker> = {
      'catalog search': (text) => query.search(text, { kind: 'skill', limit: 200 }).results.map((hit) => hit.id),
      'BM25': (text) => rank(text, skills).map((hit) => hit.id),
      'recommend': (text) => {
        const { primary, complementary } = decide(rank(text, skills), skills.length);
        return [primary, complementary].flatMap((hit) => hit?.id ?? []);
      },
    };
    return {
      skills: skills.length,
      results: Object.entries(rankers).flatMap(([ranker, run]) =>
        (['tune', 'test'] as const).map((split) => ({ ranker, split, ...measure(tasks.filter((task) => task.split === split), run) }))),
    };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const report = await evaluate();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.skills} skills in the catalog\n`);
    for (const row of report.results) {
      const [low, high] = interval(row.hit1, row.answerable);
      console.log(`${row.ranker}, ${row.split} tasks
  right skill first: ${row.hit1} of ${row.answerable} (95% interval ${low}% to ${high}%), in the first three: ${row.hit3}
  recall@5 ${row.recall5}, MRR ${row.mrr}, nDCG@5 ${row.ndcg5}, nothing returned: ${row.missed}
  no skill fits, but one was returned: ${row.wrongAnswers} of ${row.unanswerable}\n`);
    }
  }
}
