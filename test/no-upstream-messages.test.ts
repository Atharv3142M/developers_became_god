import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildSite } from '../site/build.ts';

// A marker planted in a finding message must not reach any output file. The marker is not an ordinary word,
// so a skill's own description on its page cannot trip this test.
test('no finding message reaches any built page, data file or search index', async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const catalog = JSON.parse(await readFile(`${root}site/catalog.json`, 'utf8')) as { skills: Array<{ security: Array<{ findings: Array<{ message: string }> }>; dependency: { blockers: Array<{ message: string }> } }> };
  const marker = 'ZQ-MESSAGE-MARKER-7f3a';
  let planted = 0;
  for (const skill of catalog.skills) for (const report of skill.security) for (const finding of report.findings) {
    finding.message = `${marker} ${planted}`;
    planted += 1;
  }
  for (const skill of catalog.skills) for (const blocker of skill.dependency.blockers) {
    blocker.message = `${marker} blocker ${planted}`;
    planted += 1;
  }
  assert.ok(planted > 0, 'the real snapshot has findings and blockers to plant a marker in');
  const built = await buildSite({ catalog: JSON.stringify(catalog), duplicates: await readFile(`${root}site/duplicates.json`, 'utf8'), notices: 'Notices', base: '/b/' });
  let hits = 0;
  for (const [path, bytes] of built.files) {
    if (new TextDecoder().decode(bytes).includes(marker)) {
      hits += 1;
      assert.fail(`the marker appears in ${path}`);
    }
  }
  assert.equal(hits, 0);
});
