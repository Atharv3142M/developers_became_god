// Search quality checks. The made-up catalog always runs. The checks on the
// real snapshot run only where `catalog/catalog.json` exists, which is after
// the catalog pull request merges, and they are skipped, not passed, before then.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildModel, readCatalog, readDistinct } from '../site/model.ts';
import { parseState, publisherOf, search, suggest } from '../site/client/search.js';
import { syntheticCatalog } from './fixtures/site/synthetic.ts';

const find = (rows: ReturnType<typeof buildModel>['rows'], q: string) => search(rows, parseState(new URLSearchParams({ q })));

test('a name used twice in one source is marked, so its rows can show the folder', () => {
  const catalog = structuredClone(syntheticCatalog());
  const first = catalog.skills[0];
  catalog.skills.push({ ...structuredClone(first), slug: `${first.slug}-copy-folder` } as (typeof catalog.skills)[number]);
  const { rows } = buildModel(catalog as ReturnType<typeof syntheticCatalog>);
  const twins = rows.filter((row) => row.name === first.name && row.source.slug === rows[0].source.slug);
  assert.equal(twins.length, 2, 'the fixture has the twin');
  assert.ok(twins.every((row) => row.ambiguous));
  assert.equal(rows.filter((row) => row.ambiguous).length, 2, 'only the twins are marked');
});

const real = fileURLToPath(new URL('../catalog/catalog.json', import.meta.url));
const present = existsSync(real);

test('the real snapshot: the expected skill is first, typos still find it, and nonsense finds nothing', { skip: present ? false : 'no snapshot in this branch yet' }, () => {
  const catalog = readCatalog(readFileSync(real, 'utf8'));
  const duplicates = fileURLToPath(new URL('../catalog/duplicates.json', import.meta.url));
  const distinct = readDistinct(existsSync(duplicates) ? readFileSync(duplicates, 'utf8') : null, catalog);
  const { rows } = buildModel(catalog, distinct?.copies);
  if (distinct) assert.equal(rows.filter((row) => row.copy >= 0).length, distinct.distinct, 'one result per copy group');
  const top = (q: string, n = 1) => find(rows, q).items.slice(0, n).map((row) => row.name);
  assert.equal(top('tdd')[0], 'tdd');
  assert.equal(top('debugging')[0], 'debugging-and-error-recovery', 'the name with the same word beats a stemmed one');
  assert.equal(top('vercel')[0], 'vercel-deploy');
  assert.equal(top('git worktrees')[0], 'using-git-worktrees');
  assert.equal(top('test driven')[0], 'test-driven-development');
  assert.equal(top('writing plans')[0], 'writing-plans');
  assert.ok(top('debuging', 3).includes('debugging-and-error-recovery'), 'a one-letter typo keeps the skill in the top three');
  assert.equal(find(rows, 'xyzzyqq').total, 0);
  assert.equal(find(rows, 'write a changelog').total, 0, 'every word has to match, so this finds nothing rather than guessing');
  assert.ok(find(rows, 'obra').total >= 10, 'a publisher name finds its skills');
  assert.ok(find(rows, 'obra').items.slice(0, 5).every((row) => row.source.alias.startsWith('obra/')), 'the first results are that publisher');
});

test('suggestions on the real snapshot never invent a skill', { skip: present ? false : 'no snapshot in this branch yet' }, () => {
  const { rows } = buildModel(readCatalog(readFileSync(real, 'utf8')));
  const known = new Set(rows.map((row) => row.slug));
  for (const q of ['trace', 'plan', 'secur']) for (const row of suggest(rows, q).skills) assert.ok(known.has(row.slug));
});

test('sorting by evidence puts the most evidence first, and ties sort by name', () => {
  const { rows } = buildModel(syntheticCatalog());
  const items = search(rows, parseState(new URLSearchParams('sort=evidence')), 1000).items;
  assert.equal(items.length, rows.length);
  for (let at = 1; at < items.length; at += 1) {
    const before = items[at - 1];
    const after = items[at];
    assert.ok(before.evidence >= after.evidence, `${before.slug} before ${after.slug}`);
    if (before.evidence === after.evidence) assert.ok(before.name <= after.name, 'ties are in name order');
  }
});

test('every row offers the inspect command the skill page shows, or none when a name is unsafe', () => {
  const { rows } = buildModel(syntheticCatalog());
  const shown = rows.filter((row) => row.inspect !== null);
  assert.ok(shown.length > 0);
  for (const row of shown) assert.match(row.inspect as string, /^dbg-skills passport [A-Za-z0-9-]+\/[A-Za-z0-9._-]+ --ref [0-9a-f]{7,40} --skill [A-Za-z0-9.][A-Za-z0-9._/-]*$/, row.slug);
});

test('the publisher filter names the owner of each repository, and matches what the rows show', () => {
  const { rows } = buildModel(syntheticCatalog());
  assert.equal(publisherOf('obra/superpowers'), 'obra');
  const publishers = new Set(rows.map((row) => publisherOf(row.source.alias)));
  for (const publisher of publishers) {
    const found = search(rows, parseState(new URLSearchParams({ publisher })), 1000);
    assert.ok(found.items.length > 0);
    assert.ok(found.items.every((row) => row.source.alias.startsWith(`${publisher}/`)), publisher);
  }
});
