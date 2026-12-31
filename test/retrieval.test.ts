import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { evaluate, interval, loadSets, loadTasks, measure, withDemoCatalog, type Task } from '../scripts/eval-retrieval.ts';
import { rankByFields, stem } from '../src/routing/match.ts';
import { rank } from '../src/routing/rank.ts';

const skills = [
  { id: 'debug', name: 'systematic-debugging', description: 'Use when a test fails.' },
  { id: 'docs', name: 'documentation', description: 'Write and update documents.' },
  { id: 'none', name: 'quiet', description: null },
];

test('ranking explains its matches, ignores filler words and is stable', () => {
  assert.deepEqual(rank('Please help me debug this failing test', skills).map((item) => [item.id, item.matched]), [['debug', ['debug', 'fail', 'test']]]);
  assert.deepEqual(rank('use it when you want', skills), []);
  assert.deepEqual(rank('', skills), []);
  assert.deepEqual(rank('x', []), []);
  const same = [{ id: 'b', name: 'test', description: null }, { id: 'a', name: 'test', description: null }];
  assert.deepEqual(rank('test', same).map((item) => item.id), ['a', 'b']);
});

test('the field ranking reads word endings, phrases and topics', () => {
  for (const group of [['migrate', 'migrating', 'migration'], ['test', 'tests', 'testing', 'tested'], ['debug', 'debugging'], ['query', 'queries']]) {
    assert.equal(new Set(group.map(stem)).size, 1, group.join());
  }
  const catalog = [
    { id: 'perf', name: 'performance', description: 'Optimize latency.' },
    { id: 'ui', name: 'frontend', description: 'Build responsive interfaces.' },
    { id: 'none', name: 'quiet', description: null },
  ];
  const [first, ...rest] = rankByFields('Why is this page so slow, find the bottleneck', catalog);
  assert.deepEqual([first.id, first.matched, rest], ['perf', ['slow', 'bottleneck'], []]);
  // Both words of one topic are named, but the topic adds its weight once.
  assert.equal(first.score, rankByFields('bottleneck slow slow', catalog)[0].score);
  assert.deepEqual(rankByFields('make this readable with GraphQL', [{ id: 'api', name: 'graphql', description: null }]).map((item) => item.clear), [true]);
  assert.deepEqual(rankByFields('use it when you want', catalog), []);
  assert.deepEqual(rankByFields('', catalog), []);
  assert.deepEqual(rankByFields('constructor __proto__', catalog), []);
  const same = [{ id: 'b', name: 'test', description: null }, { id: 'a', name: 'test', description: null }];
  assert.deepEqual(rankByFields('test', same).map((item) => item.id), ['a', 'b']);
});

test('the metrics match values worked out by hand', () => {
  const task = (id: string, relevant: string[]): Task => ({ id, area: 'x', split: 'test', query: id, relevant });
  const answers: Record<string, string[]> = { first: ['a', 'x'], third: ['x', 'y', 'a'], missed: [], none: [], wrong: ['x'] };
  const tasks = [task('first', ['a', 'b']), task('third', ['a']), task('missed', ['a']), task('none', []), task('wrong', [])];
  assert.deepEqual(measure(tasks, (query) => answers[query]), {
    answerable: 3, hit1: 1, hit3: 2,
    recall5: 0.5, // (1/2 + 1 + 0) / 3
    mrr: 0.444, // (1 + 1/3 + 0) / 3
    ndcg5: 0.371, // (1 / 1.6309 + 0.5 + 0) / 3
    missed: 1, unanswerable: 2, wrongAnswers: 1,
  });
  assert.deepEqual(interval(12, 20), [39, 78]);
});

test('the task set is balanced, and every expected skill is in the demo catalog', async () => {
  const tasks = await loadTasks();
  assert.equal(tasks.length, 48);
  assert.equal(new Set(tasks.map((item) => item.id)).size, 48);
  assert.equal(new Set(tasks.map((item) => item.query)).size, 48);
  for (const area of ['debugging', 'testing', 'typescript', 'api', 'security', 'docs']) {
    for (const split of ['tune', 'test']) assert.equal(tasks.filter((item) => item.area === area && item.split === split).length, 4, `${area} ${split}`);
  }
  const sets = await loadSets();
  await withDemoCatalog((_query, catalog) => {
    const ids = new Set(catalog.map((item) => item.id));
    for (const task of Object.values(sets).flat()) for (const id of task.relevant) assert.ok(ids.has(id), `${task.id}: ${id}`);
  });
});

// The held-out tasks were frozen before the ranking was tuned. Changing one of
// them needs a note in docs/evaluation.md and a new hash here.
const FROZEN: Record<string, string> = {
  test: '2976d4e85d0a37a2de54ec45bd5fdb6ffb6da6887a28bb3ac788ad364ad0e51a',
  'held-out-2': '09231bebf9cf42d922da07c33af1b676bd45e390f2246d990f25848d67524888',
  'held-out-3': 'cf69c7265447432001f2785d74d0db0fcdf9eba7bac67a421c741d518d2ed5ee',
};

test('the held-out tasks are the frozen ones', async () => {
  const sets = await loadSets();
  for (const [name, hash] of Object.entries(FROZEN)) assert.equal(createHash('sha256').update(JSON.stringify(sets[name])).digest('hex'), hash, name);
});

test('the numbers in the docs are the numbers the benchmark gives', async () => {
  const docs = await readFile(new URL('../docs/evaluation.md', import.meta.url), 'utf8');
  for (const row of (await evaluate()).results) {
    const line = `| ${row.ranker} | ${row.split} | ${row.hit1} of ${row.answerable} | ${row.hit3} of ${row.answerable} | ${row.recall5} | ${row.mrr} | ${row.ndcg5} | ${row.wrongAnswers} of ${row.unanswerable} |`;
    assert.ok(docs.includes(line), `docs/evaluation.md should have: ${line}`);
  }
});
