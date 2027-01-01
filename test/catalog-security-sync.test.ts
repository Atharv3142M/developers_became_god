import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { attachSecurity } from '../src/catalog/security.ts';

const catalogFile = fileURLToPath(new URL('../catalog/catalog.json', import.meta.url));
const securityFile = fileURLToPath(new URL('../catalog/security.json', import.meta.url));

// catalog/catalog.json is built with catalog/security.json attached. If the security file changes
// without a rebuild, the counts and the per-skill reports in the catalog fall behind. This test
// fails in that case: re-attach the committed security file and compare with the committed catalog.
test('the committed catalog counts and skill reports match the committed security file', () => {
  const committed = JSON.parse(readFileSync(catalogFile, 'utf8')) as {
    counts: { securityComplete: number; builtinComplete: number };
    skills: Array<{ digest: string | null; closureDigest: string | null; security: unknown }>;
  };
  const security = JSON.parse(readFileSync(securityFile, 'utf8'));
  const expected = attachSecurity(structuredClone(committed), security);
  assert.equal(committed.counts.securityComplete, expected.counts.securityComplete, 'securityComplete count');
  assert.equal(committed.counts.builtinComplete, expected.counts.builtinComplete, 'builtinComplete count');
  assert.deepEqual(
    committed.skills.map((skill) => skill.security),
    expected.skills.map((skill) => skill.security),
    'skill security reports',
  );
});
