// Runs the real SkillSpector on the synthetic skills in test/fixtures/security
// and checks what DBG makes of it. The normal tests use a fake scanner, so this
// is how a change in the real one would show. Install the scanner and set
// DBG_SKILLSPECTOR first, as described in docs/security-scanning.md. Run it
// with: node scripts/security-integration.ts

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixtureProvider, loadFixtureDirectory, textBytes } from '../src/providers/fixture.ts';
import { selectClosure } from '../src/security/closure.ts';
import { makeSecurityReport } from '../src/security/report.ts';
import { findSkillSpector, SKILLSPECTOR_VERSION, skillSpectorProvider } from '../src/security/skillspector.ts';
import type { SecurityReport } from '../src/security/types.ts';
import { storedZip } from './package-plugin.ts';

const FIXTURES = fileURLToPath(new URL('../test/fixtures/security/repo/', import.meta.url));
/** One transparent pixel. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
/** A made-up advisory for the package that the "dependencies" skill names. */
const ADVISORY = {
  schema_version: '1.6.0', id: 'GHSA-xxxx-test-0001', published: '2026-01-01T00:00:00Z', modified: '2026-01-01T00:00:00Z',
  summary: 'Made-up advisory for a test', details: 'Not a real problem.', severity: [{ type: 'CVSS_V3', score: 'CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:N' }],
  affected: [{ package: { name: 'jinja2', ecosystem: 'PyPI' }, ranges: [{ type: 'ECOSYSTEM', events: [{ introduced: '0' }, { fixed: '2.10.1' }] }], versions: ['2.4.1'] }],
  database_specific: { severity: 'HIGH' },
};

const command = await findSkillSpector();
if (!command) {
  process.stderr.write('SkillSpector was not found. See docs/security-scanning.md.\n');
  process.exit(1);
}

const scratch = await mkdtemp(join(tmpdir(), 'dbg-security-integration-'));
try {
  const advisories = join(scratch, 'osv');
  await mkdir(join(advisories, 'PyPI'), { recursive: true });
  await writeFile(join(advisories, 'PyPI', 'all.zip'), storedZip([{ path: `${ADVISORY.id}.json`, bytes: textBytes(JSON.stringify(ADVISORY)) }]));

  const repo = new FixtureProvider({ id: 77, fullName: 'fixture/security' });
  const files = await loadFixtureDirectory(FIXTURES);
  files.set('skills/picture/SKILL.md', textBytes('---\nname: picture\ndescription: Describe a layout. Use when the user asks for one.\n---\n\n# Picture\n\nDescribe the layout in one line.\n'));
  files.set('skills/picture/assets/dot.png', PNG);
  repo.setBranch('main', repo.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' }));

  const analyze = async (skill: string, withAdvisories = false): Promise<SecurityReport> => makeSecurityReport({
    closure: await selectClosure({ provider: repo, repository: 'fixture/security', ref: 'main', skill }),
    provider: skillSpectorProvider({ command: [command], advisories: withAdvisories ? advisories : null }),
  });
  const expected: Array<[skill: string, withAdvisories: boolean, state: SecurityReport['state'], decision: SecurityReport['policy']['decision']]> = [
    ['plain', false, 'complete', 'no-blocking-findings'],
    ['uses-shared', false, 'complete', 'no-blocking-findings'],
    ['risky', false, 'complete', 'blocked'],
    ['security-notes', false, 'complete', 'needs-review'],
    ['picture', false, 'partial', 'needs-review'],
    ['dependencies', false, 'partial', 'needs-review'],
    ['dependencies', true, 'complete', 'needs-review'],
  ];
  let failed = 0;
  for (const [skill, withAdvisories, state, decision] of expected) {
    const report = await analyze(skill, withAdvisories);
    const label = `${skill}${withAdvisories ? ' with advisories' : ''}`;
    try {
      assert.deepEqual([report.state, report.policy.decision], [state, decision], report.reasons.map((item) => item.message).join(' '));
      assert.equal(report.provider.version, SKILLSPECTOR_VERSION);
      assert.equal(report.provider.usedModel, false);
      if (skill === 'plain') assert.equal((await analyze(skill)).id, report.id, 'the same skill gets the same id');
      if (skill === 'picture') assert.deepEqual(report.scope.omitted.map((item) => item.path), ['skills/picture/assets/dot.png']);
      if (skill === 'dependencies') assert.equal(report.advisories.state, withAdvisories ? 'checked' : 'not-checked');
      if (withAdvisories) assert.ok(report.findings.some((item) => item.rule === 'SC4'), 'the made-up advisory is found');
      process.stdout.write(`ok      ${label}: ${report.state}, ${report.policy.decision}\n`);
    } catch (error) {
      failed += 1;
      process.stdout.write(`FAILED  ${label}: ${(error as Error).message}\n`);
    }
  }
  process.stdout.write(`${expected.length - failed} of ${expected.length} as expected with SkillSpector ${SKILLSPECTOR_VERSION}.\n`);
  process.exitCode = failed > 0 ? 1 : 0;
} finally {
  await rm(scratch, { recursive: true, force: true });
}
