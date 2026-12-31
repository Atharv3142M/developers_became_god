import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { main } from '../src/cli.ts';
import { FixtureProvider, loadFixtureDirectory, textBytes, type FixtureCommitInput } from '../src/providers/fixture.ts';
import { sha256Hex } from '../src/scanner/hash.ts';
import { AnalysisCache } from '../src/security/cache.ts';
import { describeReport } from '../src/security/cli.ts';
import { pathCollision, selectClosure, withStage, type ClosureOptions } from '../src/security/closure.ts';
import { nativeProvider } from '../src/security/native.ts';
import { parseExceptions, type SecurityException } from '../src/security/policy.ts';
import { run } from '../src/security/process.ts';
import { makeSecurityReport } from '../src/security/report.ts';
import { findSkillSpector, SKILLSPECTOR_VERSION, skillSpectorProvider } from '../src/security/skillspector.ts';
import type { SecurityReport } from '../src/security/types.ts';

const FIXTURES = fileURLToPath(new URL('./fixtures/security/', import.meta.url));
const scratch = await mkdtemp(join(tmpdir(), 'dbg-security-test-'));
after(() => rm(scratch, { recursive: true, force: true }));
const repo = new FixtureProvider({ id: 77, fullName: 'fixture/security' });
repo.setBranch('main', repo.addCommit({ files: await loadFixtureDirectory(join(FIXTURES, 'repo')), committedAt: '2026-12-01T00:00:00Z' }));
const closureOf = (skill: string) => selectClosure({ provider: repo, repository: 'fixture/security', ref: 'main', skill });
const DAY = 86_400_000;
const POSIX = process.platform !== 'win32';
const logOf = (mode: string, skill = 'plain') => join(scratch, `${mode}-${skill}`);
const fake = (mode: string, extra = {}, skill = 'plain') => skillSpectorProvider({ command: [process.execPath, join(FIXTURES, 'fake-scanner.mjs'), mode, logOf(mode, skill)], timeoutMs: 60_000, ...extra });
const report = async (mode: string, extra = {}, skill = 'plain') => makeSecurityReport({ closure: await closureOf(skill), provider: fake(mode, extra, skill) });
const codes = (result: SecurityReport) => result.reasons.map((item) => item.code);
/** What the fake scanner wrote down about each of its runs. */
const runsOf = async (mode: string, skill = 'plain') => (await readFile(logOf(mode, skill), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));

/** A repository made of a few files, for closures that must be refused. */
function closureFrom(files: Record<string, string>, extra: Partial<FixtureCommitInput> = {}, options: Partial<ClosureOptions> = {}) {
  const provider = new FixtureProvider({ id: 78, fullName: 'fixture/other' });
  provider.setBranch('main', provider.addCommit({ files: new Map(Object.entries(files).map(([path, text]) => [path, textBytes(text)])), committedAt: '2026-12-01T00:00:00Z', ...extra }));
  return selectClosure({ provider, repository: 'fixture/other', ref: 'main', skill: 'a', ...options });
}
const SKILL = '---\nname: a\ndescription: A test skill.\n---\n\n# A\n';

test('each scanner behavior gets its state, reason and decision', async () => {
  const review = 'needs-review';
  const cases: Record<string, [string, string[], string]> = {
    ok: ['complete', [], 'no-blocking-findings'], low: ['complete', [], 'no-blocking-findings'],
    'wrong-version': ['unavailable', ['unsupported-version'], review], 'odd-version': ['unavailable', ['not-working'], review],
    incomplete: ['partial', ['incomplete'], review], 'claims-complete': ['partial', ['files-not-analyzed'], review], degraded: ['partial', ['check-incomplete'], review],
    'osv-unavailable': ['partial', ['incomplete', 'files-not-analyzed'], review], 'path-escape': ['partial', ['unknown-path'], review],
    'version-fails': ['unavailable', ['not-working'], review], 'unnamed-gap': ['partial', ['not-analyzed'], review], 'disabled-check': ['partial', ['check-incomplete'], review],
    many: ['partial', ['too-many-findings'], review], 'missing-reference': ['complete', [], review],
    'archive-member': ['complete', [], 'no-blocking-findings'], 'no-path': ['complete', [], 'no-blocking-findings'],
    'high-but-safe': ['complete', [], review], critical: ['complete', [], 'blocked'], 'unknown-severity': ['complete', [], 'blocked'], 'suppressed-critical': ['complete', [], 'blocked'],
  };
  const failures = {
    malformed: 'unexpected-output', empty: 'unexpected-output', 'bad-rule': 'unexpected-output', 'model-unsaid': 'unexpected-output', crash: 'scanner-error',
    'execution-failed': 'scanner-error', 'model-requested': 'model-used', 'model-usage': 'model-used', 'osv-online': 'online-lookup', 'other-version-inside': 'version-mismatch',
    'count-mismatch': 'count-mismatch', 'suppressed-count': 'count-mismatch', 'file-left-out': 'files-mismatch', 'file-added': 'files-mismatch', 'file-size': 'files-mismatch',
    array: 'unexpected-output', 'osv-unsaid': 'unexpected-output', 'changes-files': 'files-changed', 'changes-and-fails': 'files-changed', 'critical-exit-0': 'exit-mismatch', 'clean-exit-1': 'exit-mismatch',
  };
  for (const [mode, code] of Object.entries(failures)) cases[mode] = ['failed', [code], review];
  const waiting = Object.entries(cases);
  const worker = async () => {
    for (let next = waiting.pop(); next; next = waiting.pop()) {
      const [mode, expected] = next;
      const result = await report(mode);
      assert.deepEqual([result.state, codes(result), result.policy.decision], expected, mode);
      if (result.state !== 'complete') assert.ok(result.reasons.length > 0, mode);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
});

test('a missing, flooding or hanging scanner does not pass', async () => {
  assert.equal((await report('ok', { command: null })).state, 'unavailable');
  assert.equal((await report('oversized', { maxOutput: 200_000 })).reasons[0].code, 'too-much-output');
  assert.equal((await report('noisy', { maxOutput: 200_000 })).reasons[0].code, 'too-much-output');
  assert.equal((await report('hang', { timeoutMs: 3_000 })).reasons[0].code, 'timeout');
  assert.deepEqual(codes(await report('ok', { command: [join(scratch, 'no-such-program')] })), ['not-working']);
});

test('likely secrets are removed, and shared files are in scope', async () => {
  assert.ok(!/ghp_|abcdefghijklmnop/.test(JSON.stringify(await report('secrets'))));
  assert.deepEqual([(await report('ok', {}, 'uses-shared')).scope.files, (await report('low')).id === (await report('low')).id], [2, true]);
  assert.equal((await makeSecurityReport({ closure: await closureOf('risky'), provider: nativeProvider })).policy.decision, 'needs-review');
});

test('the scanner gets fixed options, a clean environment and a folder that is removed', async () => {
  process.env.GITHUB_TOKEN_FOR_TEST = 'canary-value';
  try {
    await report('ok', {}, 'uses-shared');
  } finally {
    delete process.env.GITHUB_TOKEN_FOR_TEST;
  }
  const runs = (await runsOf('ok', 'uses-shared')).slice(-2);
  assert.equal(runs.length, 2, 'the skill folder, then the whole tree because of the shared file');
  for (const { args, env, cwd } of runs) {
    assert.deepEqual(args.slice(0, -1), ['scan', '--no-llm', '--format', 'json', '--fail-on-incomplete', '--']);
    assert.ok(!JSON.stringify(env).includes('canary-value'));
    assert.deepEqual(Object.keys(env).filter((name) => /TOKEN|KEY|SECRET|PROXY|PYTHONPATH/i.test(name)), []);
    assert.equal(env.LANGSMITH_TRACING, 'false');
    assert.ok(env.SKILLSPECTOR_OSV_DB_PATH, 'without this it would ask osv.dev');
    assert.notEqual(POSIX ? env.HOME : env.USERPROFILE, POSIX ? process.env.HOME : process.env.USERPROFILE);
    await assert.rejects(readdir(cwd), 'the staged folder is gone');
    await assert.rejects(readdir(args.at(-1)));
  }
});

test('one failed folder keeps the findings of the others and still does not pass', async () => {
  const result = await report('second-fails', {}, 'uses-shared');
  assert.deepEqual([result.state, codes(result), result.policy.decision, result.findings[0].severity], ['partial', ['scanner-error', 'files-not-analyzed'], 'blocked', 'critical']);
  assert.deepEqual(result.scope.omitted, [{ path: 'shared/style.md', reason: 'not analyzed' }]);
});

test('findings keep the worst first, and point only at staged files', async () => {
  const many = await report('many');
  assert.deepEqual([many.findings.length, many.findings[0].severity], [1_000, 'high']);
  const stray = (await report('path-escape')).findings[0];
  assert.deepEqual([stray.path, stray.line], [null, null]);
  const member = (await report('archive-member')).findings[0];
  assert.match(member.path ?? '', /^skills\/plain\//);
  assert.equal(member.line, null, 'a line inside an archive is not a line of the file');
  assert.equal((await report('no-path')).findings[0].path, null);
});

test('a closure with anything unsafe in it is refused as a whole', async () => {
  const link = { path: 'skills/a/link.md', mode: '120000', type: 'blob' as const, sha: 'a'.repeat(40), size: 9 };
  const two = { 'skills/a/SKILL.md': SKILL, 'skills/a/b.md': 'text' };
  const refused = {
    symlink: await closureFrom({ 'skills/a/SKILL.md': SKILL }, { extraEntries: [link] }),
    submodule: await closureFrom({ 'skills/a/SKILL.md': SKILL }, { extraEntries: [{ ...link, path: 'skills/a/sub', mode: '160000', type: 'commit', size: null }] }),
    traversal: await closureFrom({ 'skills/a/SKILL.md': SKILL }, { extraEntries: [{ ...link, path: 'skills/a/../../../out.md', mode: '100644' }] }),
    reserved: await closureFrom({ ...two, 'skills/a/nul.md': 'x' }),
    case: await closureFrom({ ...two, 'skills/a/B.md': 'other' }),
    unicode: await closureFrom({ ...two, 'skills/a/\u00e9.md': 'x', 'skills/a/e\u0301.md': 'y' }),
    files: await closureFrom(two, {}, { stageLimits: { maxFiles: 1 } }),
    bytes: await closureFrom(two, {}, { stageLimits: { maxBytes: 20 } }),
    unread: await closureFrom({ ...two, 'skills/a/big.md': 'x'.repeat(3_000) }, {}, { limits: { maxFileBytes: 2_000 } }),
  };
  const never = skillSpectorProvider({ command: [process.execPath, '-e', 'throw 1'] });
  for (const [name, closure] of Object.entries(refused)) {
    assert.ok(closure.refused.length > 0, name);
    assert.deepEqual([closure.files, closure.subject.closureDigest], [[], null], name);
    for (const provider of [nativeProvider, never]) {
      const result = await makeSecurityReport({ closure, provider });
      assert.deepEqual([result.state, result.policy.decision, result.scope.analyzed], ['failed', 'blocked', null], name);
    }
  }
  assert.deepEqual(refused.files.refused.map((item) => item.code), ['too-many-files']);
  assert.deepEqual(refused.bytes.refused.map((item) => item.code), ['too-large']);
  assert.deepEqual(pathCollision(['a/B/x', 'a/b/y']), ['a/B', 'a/b']);
  assert.deepEqual(pathCollision(['a', 'a/b']), ['a', 'a']);
  assert.equal(pathCollision(['a/b', 'a/c']), null);
});

test('changed source bytes are refused', async () => {
  const provider = new FixtureProvider({ id: 79, fullName: 'fixture/tampered' });
  provider.setBranch('main', provider.addCommit({ files: new Map([['skills/a/SKILL.md', textBytes(SKILL)], ['skills/a/b.md', textBytes('text')]]), committedAt: '2026-12-01T00:00:00Z' }));
  provider.tamper.set('skills/a/b.md', textBytes('evil'));
  const closure = await selectClosure({ provider, repository: 'fixture/tampered', ref: 'main', skill: 'a' });
  assert.ok(closure.refused.length > 0);
  assert.equal((await makeSecurityReport({ closure, provider: nativeProvider })).policy.decision, 'blocked');
});

test('the stage notices a changed or missing file and is removed after an error', async () => {
  const files = [{ path: 'a/b.md', bytes: textBytes('one'), sha256: sha256Hex(textBytes('one')) }];
  let root = '';
  await assert.rejects(withStage(files, async (stage) => {
    root = stage.root;
    const path = join(root, 'a', 'b.md');
    assert.equal(await stage.intact(), true);
    await chmod(path, 0o600);
    await writeFile(path, 'two');
    assert.equal(await stage.intact(), false);
    await rm(path);
    assert.equal(await stage.intact(), false);
    throw new Error('stop');
  }), /stop/);
  await assert.rejects(readdir(root));
});

test('a complete result is reused only for the same closure and while it is fresh', async () => {
  let later = 0;
  const dir = join(scratch, 'cache');
  const cache = new AnalysisCache(dir, () => Date.now() + later);
  const scans = async (mode = 'low', skill = 'plain') => (await runsOf(mode, skill)).length;
  const before = await scans();
  const first = await report('low', { cache });
  const second = await report('low', { cache });
  assert.deepEqual([await scans() - before, second.id, second.time.finishedAt], [1, first.id, first.time.finishedAt]);
  await report('low', { cache, timeoutMs: 59_000 });
  assert.equal(await scans() - before, 2, 'other options');
  await report('low', { cache }, 'security-notes');
  assert.equal(await scans('low', 'security-notes'), 1, 'another closure');

  later = 31 * DAY;
  await report('low', { cache });
  assert.equal(await scans() - before, 3, 'too old');
  later = 0;
  for (const name of await readdir(dir)) await writeFile(join(dir, name), (await readFile(join(dir, name), 'utf8')).replaceAll('T1', 'T2'));
  assert.equal((await report('low', { cache })).findings[0].rule, 'T1');
  assert.equal(await scans() - before, 4, 'a changed cache file');

  for (const mode of ['incomplete', 'crash']) {
    const seen = await scans(mode);
    const empty = new AnalysisCache(join(scratch, `cache-${mode}`));
    await report(mode, { cache: empty });
    await report(mode, { cache: empty });
    assert.equal(await scans(mode) - seen, 2, `${mode} is never reused`);
  }
  const closure = await closureOf('plain');
  const noDigest = { ...closure, subject: { ...closure.subject, closureDigest: null } };
  const files = (await readdir(dir)).length;
  await makeSecurityReport({ closure: noDigest, provider: fake('ok', { cache }) });
  assert.equal((await readdir(dir)).length, files, 'nothing is stored without a digest');
});

test('an advisory snapshot is recorded, and an old or missing one is not a check', async () => {
  const dir = join(scratch, 'osv');
  await mkdir(join(dir, 'PyPI'), { recursive: true });
  assert.deepEqual(codes(await report('osv-checked', { advisories: dir })), ['no-advisories']);
  assert.deepEqual(codes(await report('osv-checked', { advisories: join(scratch, 'none') })), ['no-advisories']);
  const zip = join(dir, 'PyPI', 'all.zip');
  await writeFile(zip, 'snapshot');
  const fresh = await report('osv-checked', { advisories: dir });
  assert.deepEqual([fresh.advisories.state, fresh.advisories.mode, fresh.policy.decision], ['checked', 'offline-snapshot', 'no-blocking-findings']);
  assert.match(fresh.advisories.snapshot?.digest ?? '', /^sha256:[0-9a-f]{64}$/);
  assert.ok(Date.parse(fresh.time.expiresAt as string) < Date.now() + 14.1 * DAY, 'the snapshot runs out before the analysis');
  assert.equal((await runsOf('osv-checked')).at(-1).env.SKILLSPECTOR_OSV_DB_PATH.endsWith('osv'), true);

  const old = new Date(Date.now() - 15 * DAY);
  await utimes(zip, old, old);
  const stale = await report('osv-checked', { advisories: dir });
  assert.deepEqual([stale.advisories.state, stale.policy.decision], ['partial', 'needs-review']);
  assert.match(stale.policy.reasons.join(' '), /older than 14 days/);
  assert.equal((await report('osv-checked')).advisories.state, 'not-checked', 'without a snapshot nothing was looked up');
});

test('an exception covers one finding in one version until it expires', async () => {
  const now = new Date();
  const day = (offset: number) => new Date(now.getTime() + offset * DAY).toISOString().slice(0, 10);
  const closure = await closureOf('plain');
  const provider = fake('critical');
  const found = (await makeSecurityReport({ closure, provider })).findings[0];
  const exception: SecurityException = { provider: 'skillspector', rule: found.rule, closureDigest: closure.subject.closureDigest as string, path: found.path as string, reason: 'Read it.', reviewedBy: 'someone', expires: day(10) };
  const judged = async (change: Partial<SecurityException>) => makeSecurityReport({ closure, provider, exceptions: [{ ...exception, ...change }], now });
  const covered = await judged({});
  assert.deepEqual([covered.findings.length, covered.suppressed[0].by, covered.policy.decision], [0, 'exception', 'needs-review']);
  assert.equal(covered.time.expiresAt, `${day(10)}T00:00:00.000Z`);
  for (const change of [{ expires: day(0) }, { rule: 'T9' }, { path: 'other.md' }, { provider: 'dbg-static' as const }, { closureDigest: `sha256:${'0'.repeat(64)}` }]) {
    assert.equal((await judged(change)).policy.decision, 'blocked', JSON.stringify(change));
  }
  assert.match((await judged({ expires: day(0) })).policy.reasons.join(' '), /expired exception/);

  const file = (item: object, more = {}) => ({ schemaVersion: 'dbg.security-exceptions/v1', exceptions: [item], ...more });
  assert.equal(parseExceptions(file(exception), now).length, 1);
  const { reason: _, ...unreasoned } = exception;
  for (const bad of [null, [], {}, file(unreasoned), file({ ...exception, note: 'x' }), file({ ...exception, reason: ' ' }), file({ ...exception, expires: '2027-02-30' }), file({ ...exception, expires: day(400) }),
    file({ ...exception, closureDigest: 'sha256:1' }), file({ ...exception, provider: 'other' }), file(exception, { schemaVersion: 'v2' }), file(exception, { extra: 1 })]) {
    assert.throws(() => parseExceptions(bad, now), /exceptions file is invalid/, JSON.stringify(bad));
  }
});

/** True once a process is gone. A dead one that nobody collected counts as gone. */
async function gone(pid: number): Promise<boolean> {
  for (let tries = 0; tries < 100; tries += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    if (process.platform === 'linux' && / Z /.test(await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ' Z '))) return true;
    await sleep(100);
  }
  return false;
}

test('stopping the analysis ends the scanner and its children', async () => {
  const stop = new AbortController();
  const started = (await runsOf('hang', 'risky')).length;
  const running = makeSecurityReport({ closure: await closureOf('risky'), provider: fake('hang', {}, 'risky'), signal: stop.signal });
  let runs = [];
  for (let tries = 0; runs.length < started + 2 && tries < 300; tries += 1) {
    await sleep(100);
    runs = await runsOf('hang', 'risky').catch(() => []);
  }
  stop.abort();
  const result = await running;
  assert.deepEqual([result.state, codes(result), result.policy.decision], ['failed', ['aborted'], 'needs-review']);
  assert.ok(await gone(runs.at(-2).pid), 'the scanner');
  assert.ok(await gone(runs.at(-1).child), 'its child');
  assert.deepEqual(codes(await makeSecurityReport({ closure: await closureOf('plain'), provider: fake('ok'), signal: stop.signal })), ['aborted'], 'stopped before it began');
});

test('a run without a shell passes arguments as they are', async () => {
  const value = '$(echo x); `id` & "a b"';
  const result = await run([process.execPath, '-e', 'process.stdout.write(process.argv[1])', value], { cwd: scratch, env: { SystemRoot: process.env.SystemRoot ?? '' }, timeoutMs: 30_000, maxOutput: 1_000 });
  assert.deepEqual([result.code, result.stopped, new TextDecoder().decode(result.stdout)], [0, null, value]);
});

test('the scanner is found only by a full path or in a full folder of PATH', async () => {
  const dir = join(scratch, 'bin');
  await mkdir(dir);
  const program = join(dir, POSIX ? 'skillspector' : 'skillspector.exe');
  await writeFile(program, '', { mode: 0o755 });
  const separator = POSIX ? ':' : ';';
  assert.equal(await findSkillSpector({ PATH: ['', '.', 'bin', dir].join(separator) }), program);
  assert.equal(await findSkillSpector({ PATH: ['', '.'].join(separator) }), null);
  assert.equal(await findSkillSpector({ DBG_SKILLSPECTOR: program }), program);
  assert.equal(await findSkillSpector({ DBG_SKILLSPECTOR: 'skillspector', PATH: dir }), null, 'a wrong setting is not replaced by another program');
  if (POSIX) {
    await chmod(program, 0o644);
    assert.equal(await findSkillSpector({ PATH: dir }), null, 'not executable');
  }
});

test('a printed report cannot be reordered by a scanner, and says what was not done', async () => {
  const text = describeReport(await report('secrets'));
  assert.doesNotMatch(text, /[\u202e\u001b]/);
  assert.match(text, /\\u\{202e\}/);
  assert.match(text, /dependencies were not looked up/);
  assert.match(describeReport(await report('ok', { command: null })), /unavailable[\s\S]*none analyzed[\s\S]*The analysis was not done/);
});

test('the security command: usage, exit codes and output', async () => {
  const saved = { ...process.env };
  const args = (skill: string, ...more: string[]) => ['security', 'fixture/security', '--ref', 'main', '--skill', skill, ...more];
  const output = join(scratch, 'reports.json');
  const reports = async () => JSON.parse(await readFile(output, 'utf8')) as SecurityReport[];
  try {
    process.env.DBG_CACHE_DIR = join(scratch, 'cli-cache');
    for (const wrong of [['security'], ['security', 'fixture/security', '--ref', 'main'], args('plain', '--provider', 'other'), args('plain', 'extra'), args('plain', '--nope'),
      args('plain', '--advisories', scratch), ['security', 'status', 'extra'], ['security', 'status', '--ref', 'main']]) {
      assert.equal(await main(wrong, repo), 2, wrong.join(' '));
    }
    assert.equal(await main(['security', '--help'], repo), 0);
    assert.equal(await main(args('plain', '--output', output), repo), 0);
    assert.deepEqual((await reports()).map((item) => [item.provider.name, item.policy.decision]), [['dbg-static', 'no-blocking-findings']]);
    assert.equal(await main(args('risky', '--output', output), repo), 3);
    assert.equal(await main(args('gone', '--output', output), repo), 1);
    assert.equal(await main(args('plain', '--exceptions', join(scratch, 'none.json')), repo), 1);

    // Node.js stands in for a program that is not SkillSpector.
    process.env.DBG_SKILLSPECTOR = process.execPath;
    assert.equal(await main(args('plain', '--provider', 'all', '--output', output), repo), 3);
    assert.deepEqual((await reports()).map((item) => item.state), ['complete', 'unavailable']);
    assert.equal(await main(['security', 'status', '--json'], repo), 3);

    if (!POSIX) return;
    const wrapper = join(scratch, 'wrapper');
    const use = async (mode: string) => writeFile(wrapper, `#!/bin/sh\nexec '${process.execPath}' '${join(FIXTURES, 'fake-scanner.mjs')}' ${mode} '${logOf(`cli-${mode}`)}' "$@"\n`, { mode: 0o755 });
    process.env.DBG_SKILLSPECTOR = wrapper;
    await use('ok');
    assert.equal(await main(['security', 'status'], repo), 0);
    assert.equal(await main(args('plain', '--provider', 'all', '--output', output), repo), 0);
    assert.deepEqual((await reports()).map((item) => item.state), ['complete', 'complete']);

    await use('hang');
    await rm(output);
    const running = main(args('risky', '--provider', 'skillspector', '--output', output), repo);
    for (let tries = 0; (await runsOf('cli-hang')).length < 2 && tries < 300; tries += 1) await sleep(100);
    process.emit('SIGINT');
    assert.equal(await running, 1);
    await assert.rejects(readFile(output), 'no report after Ctrl+C');
  } finally {
    for (const name of ['DBG_CACHE_DIR', 'DBG_SKILLSPECTOR']) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});

test('the documents name the pinned version, and the lock file pins every hash', async () => {
  const lock = await readFile(join(FIXTURES, `skillspector-${SKILLSPECTOR_VERSION}.lock.txt`), 'utf8');
  const entries = lock.replace(/\\\r?\n/g, ' ').split(/\r?\n/).filter((line) => line.trim() !== '' && !line.startsWith('#'));
  assert.ok(entries.length > 50);
  for (const entry of entries) assert.match(entry, /^[\w.\[\]-]+==\S+.*--hash=sha256:[0-9a-f]{64}/);
  const page = await readFile(new URL('../docs/security-scanning.md', import.meta.url), 'utf8');
  assert.ok(page.includes(`skillspector==${SKILLSPECTOR_VERSION}`));
});
