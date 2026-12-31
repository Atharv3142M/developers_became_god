// Measures how well a ranking finds the right skill for a task
// (docs/evaluation.md). It uses the bundled demo catalog and no network.
//
//   node scripts/eval-retrieval.ts [--json] [--set <name>]

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { CatalogQuery, type SkillHit } from '../src/registry/query.ts';
import { Registry } from '../src/registry/store.ts';
import { decide, type Limits } from '../src/routing/recommend.ts';
import { rankByFields } from '../src/routing/match.ts';
import { rank, type Ranked } from '../src/routing/rank.ts';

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

async function readTasks(file: string): Promise<Task[]> {
  return (JSON.parse(await readFile(new URL(`../eval/retrieval/${file}.json`, import.meta.url), 'utf8')) as { tasks: Task[] }).tasks;
}

export const loadTasks = (): Promise<Task[]> => readTasks('tasks');

/** The task sets by name. Settings may be chosen with the first two only. */
export async function loadSets(): Promise<Record<string, Task[]>> {
  const tasks = await loadTasks();
  return {
    'tune': tasks.filter((task) => task.split === 'tune'),
    'tune-extra': await readTasks('tune-extra'),
    'test': tasks.filter((task) => task.split === 'test'),
    'held-out-2': await readTasks('held-out-2'),
    'held-out-3': await readTasks('held-out-3'),
  };
}

/** Of the tasks that got no answer, how many have no fitting skill, and how many of the others were answered. */
export function abstention(row: Metrics): { silent: number; rightlySilent: number; answered: number; wrongFirst: number } {
  const rightlySilent = row.unanswerable - row.wrongAnswers;
  const answered = row.answerable - row.missed;
  return { silent: rightlySilent + row.missed, rightlySilent, answered, wrongFirst: answered - row.hit1 };
}

/** The limits that `recommend` used with BM25 until 1.0.0-rc.1. */
const FORMER_LIMITS: Limits = { strength: 1.5, lead: 1.2 };

export async function evaluate(only?: string) {
  const sets = Object.fromEntries(Object.entries(await loadSets()).filter(([name]) => only === undefined || name === only));
  return withDemoCatalog((query, skills) => {
    const choose = (ranked: Ranked[], limits?: Limits) => {
      const { primary, complementary } = decide(ranked, skills.length, limits);
      return [primary, complementary].flatMap((hit) => hit?.id ?? []);
    };
    const rankers: Record<string, Ranker> = {
      'catalog search': (text) => query.search(text, { kind: 'skill', limit: 200 }).results.map((hit) => hit.id),
      'BM25': (text) => rank(text, skills).map((hit) => hit.id),
      'fields and topics': (text) => rankByFields(text, skills).map((hit) => hit.id),
      'BM25 with limits': (text) => choose(rank(text, skills), FORMER_LIMITS),
      'recommend': (text) => choose(rankByFields(text, skills)),
    };
    return {
      skills: skills.length,
      results: Object.entries(rankers).flatMap(([ranker, run]) =>
        Object.entries(sets).map(([split, tasks]) => ({ ranker, split, ...measure(tasks, run) }))),
    };
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { json: { type: 'boolean' }, set: { type: 'string' } } });
  const report = await evaluate(values.set);
  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`${report.skills} skills in the catalog\n`);
    for (const row of report.results) {
      const quiet = abstention(row);
      const share = (hits: number, total: number) => `${hits} of ${total} (95% interval ${interval(hits, total).join('% to ')}%)`;
      console.log(`${row.ranker}, ${row.split} tasks
  right skill first: ${share(row.hit1, row.answerable)}, in the first three: ${row.hit3}
  recall@5 ${row.recall5}, MRR ${row.mrr}, nDCG@5 ${row.ndcg5}
  answered: ${share(quiet.answered, row.answerable)}, wrong skill first: ${quiet.wrongFirst}
  silent and right to be: ${share(quiet.rightlySilent, quiet.silent)}
  no skill fits, but one was returned: ${share(row.wrongAnswers, row.unanswerable)}\n`);
    }
  }
}
