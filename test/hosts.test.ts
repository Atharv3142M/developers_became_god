// The host harness against a fake host. What real hosts do is recorded with
// scripts/host-conformance.ts, see docs/host-testing.md.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkEvidence, testHost } from '../scripts/host-test.ts';
import {
  describeHostEvidence,
  HOST_CHECKS,
  staleReasons,
  validateHostEvidence,
  type HostEvidence,
} from '../src/hosts/evidence.ts';
import { answer, EXPLICIT, IMPLICIT, prompt } from '../src/hosts/judge.ts';
import { PROBES } from '../src/hosts/probes.ts';
import { HOST_IDS, type HostId } from '../src/project/hosts.ts';

const fake = (mode: string, version = '1.2.3') => [
  process.execPath,
  join(import.meta.dirname, 'fixtures/hosts/fake-host.mjs'),
  mode,
  version,
];
const states = (evidence: HostEvidence) => HOST_CHECKS.map((id) => evidence.checks[id].state).join(' ');
const run = (host: HostId, mode: string, invoke = true) => testHost({ host, bin: fake(mode), invoke });

test('without prompts only the listing is judged, and other skills stay out of the evidence', async () => {
  for (const host of HOST_IDS) {
    const evidence = await run(host, 'good', false);
    assert.equal(states(evidence), 'pass not-tested not-tested not-tested not-tested pass', host);
    assert.equal(evidence.host.version, '1.2.3');
    assert.equal(evidence.configuration.home, 'temporary');
    assert.equal(evidence.permissions, null);
    assert.equal(evidence.static.filesMatchLock, true);
    assert.doesNotMatch(JSON.stringify(evidence), /private-skill|dbg-host-[A-Za-z0-9]{6}\b(?<!check)/);
  }
});

test('answers with the right words pass, for both hosts', async () => {
  for (const host of HOST_IDS) {
    const evidence = await run(host, 'good');
    assert.equal(states(evidence), 'pass pass pass pass pass pass', describeHostEvidence(evidence));
    assert.equal(evidence.checks.explicitInvocation.proof?.excerpt, answer(EXPLICIT));
    assert.equal(evidence.checks.implicitActivation.proof?.excerpt, answer(IMPLICIT));
    assert.deepEqual(evidence.checks.explicitInvocation.proof?.tokens, { input: 10, output: 5 });
    assert.equal(evidence.configuration.model, host === 'claude-code' ? 'fake-model' : null);
  }
});

test('each way a host can fall short fails its own check', async () => {
  for (const [host, mode, expected] of [
    ['claude-code', 'blind', 'fail'],
    ['claude-code', 'sticky', 'pass pass pass pass pass fail'],
    ['claude-code', 'only-when-named', 'pass pass fail pass pass pass'],
    ['claude-code', 'no-event', 'pass pass fail pass pass pass'],
    ['claude-code', 'no-reference', 'pass pass pass fail fail pass'],
    ['codex', 'chatty', 'pass pass pass pass fail pass'],
  ] as const) {
    const evidence = await run(host, mode);
    assert.ok(states(evidence).startsWith(expected), `${mode}: ${states(evidence)}`);
  }
});

test('a host that is signed out is not tested, and its message is not saved', async () => {
  for (const host of HOST_IDS) {
    const evidence = await run(host, 'signed-out');
    assert.equal(states(evidence), 'pass not-tested not-tested not-tested not-tested pass');
    assert.doesNotMatch(JSON.stringify(evidence), /someone@example/);
  }
});

test('a host that keeps running after its answer is stopped', async () => {
  const evidence = await testHost({ host: 'codex', bin: fake('hangs'), graceMs: 200 });
  assert.equal(evidence.checks.discovery.state, 'pass');
});

test('a missing host or an odd model name is an error, not a result', async () => {
  await assert.rejects(testHost({ host: 'codex', bin: ['dbg-no-such-host'] }), { name: 'ScanError' });
  await assert.rejects(testHost({ host: 'codex', bin: fake('good'), invoke: true, model: 'x" & calc' }), {
    code: 'invalid-input',
  });
});

test('evidence goes stale with the host version or the skill', async () => {
  const evidence = await run('codex', 'good', false);
  assert.deepEqual(await checkEvidence(evidence, fake('good')), []);
  assert.match(
    (await checkEvidence(evidence, fake('good', '1.3.0'))).join(),
    /version 1\.2\.3, and the host is now 1\.3\.0/,
  );
  const now = { host: evidence.host, digest: evidence.skill.digest, closureDigest: evidence.skill.closureDigest };
  assert.equal(staleReasons(evidence, { ...now, digest: 'sha256:0' }).length, 1);
  assert.equal(staleReasons(evidence, { ...now, closureDigest: 'sha256:0' }).length, 1);
  assert.equal(staleReasons(evidence, { ...now, host: { id: 'claude-code', version: '1.2.3' } }).length, 1);
});

test('evidence that claims more than it shows is refused', async () => {
  const good = await run('claude-code', 'good');
  const broken = (change: (evidence: HostEvidence) => void) => {
    const copy = structuredClone(good);
    change(copy);
    assert.throws(() => validateHostEvidence(copy), { code: 'invalid-input' });
  };
  validateHostEvidence(structuredClone(good));
  broken((evidence) => {
    evidence.checks.discovery.proof = null;
  });
  broken((evidence) => {
    evidence.checks.discovery.state = 'not-tested';
  });
  broken((evidence) => {
    evidence.checks.discovery = { state: 'fail', reason: 'x', proof: evidence.checks.discovery.proof };
  });
  broken((evidence) => {
    evidence.checks.explicitInvocation.state = evidence.checks.implicitActivation.state = 'fail';
  });
  broken((evidence) => {
    delete (evidence.checks as Partial<HostEvidence['checks']>).uninstall;
  });
  broken((evidence) => {
    evidence.skill.digest = 'sha256:short';
  });
  for (const value of [null, [], 'x', {}]) assert.throws(() => validateHostEvidence(value), { code: 'invalid-input' });
});

test('the question that tests automatic use never names the skill, and no answer is in the prompts', () => {
  for (const host of HOST_IDS) {
    assert.doesNotMatch(prompt(host, IMPLICIT), /dbg|skill/i);
    for (const question of [EXPLICIT, IMPLICIT]) assert.doesNotMatch(prompt(host, question), /LANTERN|MARROW|OSPREY/);
  }
});

test('output that is cut off or not JSON gives no list and no answer', () => {
  for (const host of HOST_IDS) {
    for (const output of ['', 'Error: nope', '{"type":"control_resp', '{"id":2}', '{"type":"result"']) {
      assert.equal(PROBES[host].readList(output), null);
      assert.notEqual(PROBES[host].readRun(output).error, null);
    }
  }
});

test('the test skill holds the words that the checks look for', async () => {
  const folder = join(import.meta.dirname, 'fixtures/hosts/repo/skills/dbg-host-check');
  const skill = await readFile(join(folder, 'SKILL.md'), 'utf8');
  const table = await readFile(join(folder, 'references/lamps.md'), 'utf8');
  assert.ok(skill.includes('LANTERN-7C41') && !table.includes('LANTERN'));
  for (const { lamp, word } of [EXPLICIT, IMPLICIT])
    assert.ok(table.includes(`| ${lamp} | ${word} |`) && !skill.includes(word));
});

test('the script explains wrong usage', () => {
  const script = (...args: string[]) =>
    spawnSync(process.execPath, [join(import.meta.dirname, '../scripts/host-conformance.ts'), ...args], {
      encoding: 'utf8',
    });
  assert.equal(script('--help').status, 0);
  for (const args of [
    [],
    ['--host', 'other'],
    ['--nonsense'],
    ['--host', 'codex', '--model', 'x'],
    ['--check', 'a.json', '--invoke'],
  ])
    assert.equal(script(...args).status, 2, args.join(' '));
  assert.equal(script('--check', 'no-such-file.json').status, 1);
});

test('the recorded evidence in docs/ is valid, and its file names tell what it is', async () => {
  const folder = join(import.meta.dirname, '../docs/host-evidence');
  for (const name of await readdir(folder)) {
    const { host, os } = validateHostEvidence(JSON.parse(await readFile(join(folder, name), 'utf8')));
    assert.equal(name, `${host.id}-${host.version}-${os.platform}-${os.arch}.json`);
    assert.doesNotMatch(host.version, /fake/);
  }
});

test('the Claude Code prompt cap is the budget given, and Codex has no such flag', () => {
  const claude = PROBES['claude-code'].run('question', null, 0.25);
  assert.deepEqual(
    claude.args.slice(claude.args.indexOf('--max-budget-usd'), claude.args.indexOf('--max-budget-usd') + 2),
    ['--max-budget-usd', '0.25'],
  );
  assert.equal(PROBES.codex.run('question', null, 0.25).args.includes('--max-budget-usd'), false);
});

test('a prompt cap above 1 dollar, or not above 0, is refused before any host runs', async () => {
  for (const budgetUsd of [0, -0.5, 1.5, 0.333]) {
    await assert.rejects(testHost({ host: 'claude-code', bin: fake('good'), invoke: true, budgetUsd }), /budget/);
  }
});
