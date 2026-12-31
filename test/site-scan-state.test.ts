import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skillRow } from '../site/client/rows.js';
import { buildModel } from '../site/model.ts';
import { syntheticCatalog } from './fixtures/site/synthetic.ts';

const markup = (row: object, options: object = {}) => String(skillRow(row as never, '/', options as never));

test('a row shows its scan state only once a skill has a complete scan', () => {
  const { rows } = buildModel(syntheticCatalog());
  const [row] = rows;
  const unscanned = { ...row, scan: 'none' };
  const complete = { ...row, scan: 'complete' };

  // Until one listed skill has a complete scan, rows look as they did before.
  assert.doesNotMatch(markup(unscanned), /<dt>Scan<\/dt>/);
  // Once one exists, every row says its state, including "Not scanned".
  assert.match(markup(unscanned, { scanned: true }), /<dt>Scan<\/dt>[\s\S]*Not scanned/);
  // A complete scan is named as nothing blocking, never as safe.
  const shown = markup(complete, { scanned: true });
  assert.match(shown, /Nothing blocking found/);
  assert.doesNotMatch(shown, />safe</i);
});
