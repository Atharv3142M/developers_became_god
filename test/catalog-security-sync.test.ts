import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const catalogFile = fileURLToPath(new URL('../catalog/catalog.json', import.meta.url));
const securityFile = fileURLToPath(new URL('../catalog/security.json', import.meta.url));

interface StoredSkill {
  digest: string | null;
  closureDigest: string | null;
  security: Array<{ provider: string; state: string }>;
}

// The counts and skill reports stored in catalog/catalog.json must agree with catalog/security.json.
// Each count is read straight from the security file here; nothing is written back.
// This fails when the security file is refreshed without rebuilding the catalog.
test('the stored catalog counts and skill reports agree with the committed security file', () => {
  const catalog = JSON.parse(readFileSync(catalogFile, 'utf8')) as {
    counts: { securityComplete: number; builtinComplete: number };
    skills: StoredSkill[];
  };
  const security = JSON.parse(readFileSync(securityFile, 'utf8')) as {
    entries: Array<{ digest: string; closureDigest: string; security: StoredSkill['security'] }>;
  };
  const byKey = new Map(security.entries.map((entry) => [`${entry.digest}\0${entry.closureDigest}`, entry.security]));
  const reports = (skill: StoredSkill) => byKey.get(`${skill.digest}\0${skill.closureDigest}`) ?? [];
  const complete = (provider: string) =>
    catalog.skills.filter((skill) =>
      reports(skill).some((item) => item.provider === provider && item.state === 'complete'),
    ).length;

  assert.equal(catalog.counts.securityComplete, complete('skillspector'), 'securityComplete count');
  assert.equal(catalog.counts.builtinComplete, complete('dbg-static'), 'builtinComplete count');
  for (const skill of catalog.skills) {
    if (skill.digest === null || skill.closureDigest === null) continue;
    assert.deepEqual(skill.security, reports(skill), `security reports of ${skill.digest?.slice(0, 12)}`);
  }
});
