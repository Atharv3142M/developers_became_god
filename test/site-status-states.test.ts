import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readiness } from '../site/passport.ts';
import { buildModel, overallKey, scanKey } from '../site/model.ts';
import { OVERALL_STATES } from '../site/client/search.js';
import { syntheticCatalog } from './fixtures/site/synthetic.ts';

test('every skill has exactly one overall state, and the Explore filter agrees with the Passport verdict', () => {
  const catalog = syntheticCatalog();
  const { rows } = buildModel(catalog);
  const counts = new Map<string, number>(OVERALL_STATES.map((state) => [state, 0]));
  for (const row of rows) {
    const found = row.states.filter((state) => OVERALL_STATES.includes(state));
    assert.equal(found.length, 1, `${row.slug} has ${found.length} overall states`);
    counts.set(found[0], (counts.get(found[0]) ?? 0) + 1);
  }
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  assert.equal(total, rows.length, 'the three counts add up to every distinct skill');
  assert.ok((counts.get('blocked') ?? 0) > 0, 'the fixture has a blocked skill, so Blocked is counted');

  for (const skill of catalog.skills) {
    const scan = scanKey(skill, catalog);
    assert.equal(overallKey(skill, scan), readiness(skill, scan).key, skill.slug);
  }
});
