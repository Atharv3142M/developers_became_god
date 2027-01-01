import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readCatalog, scanKey } from '../site/model.ts';
import { SCAN } from '../site/client/words.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// The same classifier feeds the Passport, Explore and the Security page, so one count per state must add up to the listings.
test('each scan state has one count over the real snapshot, and the counts add up to every listing', async () => {
  const catalogText = await readFile(join(ROOT, 'site', 'catalog.json'), 'utf8');
  const catalog = readCatalog(catalogText);
  const security = JSON.parse(await readFile(join(ROOT, 'catalog', 'security.json'), 'utf8'));
  const histogram = new Map<string, number>();
  for (const skill of catalog.skills) {
    const key = scanKey(skill, catalog);
    assert.ok(key in SCAN, `${key} has a label`);
    histogram.set(key, (histogram.get(key) ?? 0) + 1);
  }
  const total = [...histogram.values()].reduce((a, b) => a + b, 0);
  assert.equal(total, catalog.skills.length);
  assert.equal(total, security.coverage.listings);
});
