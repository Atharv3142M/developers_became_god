import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FixtureProvider, loadFixtureDirectory } from '../src/providers/fixture.ts';
import { selectClosure } from '../src/security/closure.ts';
import { nativeProvider } from '../src/security/native.ts';
import { makeSecurityReport } from '../src/security/report.ts';
import { skillSpectorProvider } from '../src/security/skillspector.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/security/', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'dbg-security-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const repo = new FixtureProvider({ id: 77, fullName: 'fixture/security' });
repo.setBranch('main', repo.addCommit({ files: await loadFixtureDirectory(join(FIXTURES, 'repo')), committedAt: '2026-12-01T00:00:00Z' }));
const closureOf = (skill: string) => selectClosure({ provider: repo, repository: 'fixture/security', ref: 'main', skill });
const report = async (mode: string, extra = {}, skill = 'plain') => makeSecurityReport({
  closure: await closureOf(skill),
  provider: skillSpectorProvider({ command: [process.execPath, join(FIXTURES, 'fake-scanner.mjs'), mode, join(scratch, `${mode}-${skill}`)], timeoutMs: 60_000, ...extra }),
});

test('each scanner behavior gets its state, reason and decision', async () => {
  const review = 'needs-review';
  const cases: Record<string, [string, string[], string]> = {
    ok: ['complete', [], 'no-blocking-findings'], low: ['complete', [], 'no-blocking-findings'],
    'wrong-version': ['unavailable', ['unsupported-version'], review], 'odd-version': ['unavailable', ['not-working'], review],
    incomplete: ['partial', ['incomplete'], review], 'claims-complete': ['partial', ['files-not-analyzed'], review], degraded: ['partial', ['check-incomplete'], review],
    'osv-unavailable': ['partial', ['incomplete', 'files-not-analyzed'], review], 'path-escape': ['partial', ['unknown-path'], review],
    'high-but-safe': ['complete', [], review], critical: ['complete', [], 'blocked'], 'unknown-severity': ['complete', [], 'blocked'], 'suppressed-critical': ['complete', [], 'blocked'],
  };
  const failures = {
    malformed: 'unexpected-output', empty: 'unexpected-output', 'bad-rule': 'unexpected-output', 'model-unsaid': 'unexpected-output', crash: 'scanner-error',
    'execution-failed': 'scanner-error', 'model-requested': 'model-used', 'model-usage': 'model-used', 'osv-online': 'online-lookup', 'other-version-inside': 'version-mismatch',
    'count-mismatch': 'count-mismatch', 'suppressed-count': 'count-mismatch', 'file-left-out': 'files-mismatch', 'file-added': 'files-mismatch', 'file-size': 'files-mismatch',
    'changes-files': 'files-changed', 'critical-exit-0': 'exit-mismatch', 'clean-exit-1': 'exit-mismatch',
  };
  for (const [mode, code] of Object.entries(failures)) cases[mode] = ['failed', [code], review];
  for (const [mode, expected] of Object.entries(cases)) {
    const result = await report(mode);
    assert.deepEqual([result.state, result.reasons.map((item) => item.code), result.policy.decision], expected, mode);
  }
});

test('a missing, flooding or hanging scanner does not pass', async () => {
  assert.equal((await report('ok', { command: null })).state, 'unavailable');
  assert.equal((await report('oversized', { maxOutput: 200_000 })).reasons[0].code, 'too-much-output');
  assert.equal((await report('hang', { timeoutMs: 3_000 })).reasons[0].code, 'timeout');
});

test('likely secrets are removed, and shared files are in scope', async () => {
  assert.ok(!/ghp_|abcdefghijklmnop/.test(JSON.stringify(await report('secrets'))));
  assert.deepEqual([(await report('ok', {}, 'uses-shared')).scope.files, (await report('low')).id === (await report('low')).id], [2, true]);
  assert.equal((await makeSecurityReport({ closure: await closureOf('risky'), provider: nativeProvider })).policy.decision, 'needs-review');
});
