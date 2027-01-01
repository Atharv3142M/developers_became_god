// Checks the stale-lock steps in docs/project.md on a real applied project, offline.
// It runs the real commands (recover, verify, doctor) with a synthetic upstream and
// three lock states: an owner that is gone, a live owner that is not DBG, and a lock
// that names another machine. It fails if any step gives a result the docs do not
// describe. Nothing is executed from the upstream repository.

import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';

const skill = (name: string, body: string) =>
  textBytes(`---\nname: ${name}\ndescription: ${name} for the lock check.\nlicense: MIT\n---\n\n${body}\n`);
const provider = new FixtureProvider({ id: 9002, fullName: 'fixture/lock-check' });
const commit = provider.addCommit({
  files: new Map([['skills/debug/SKILL.md', skill('debug', 'Find the cause first.')]]),
  committedAt: '2026-12-01T00:00:00Z',
});
provider.setBranch('main', commit);

const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-stale-lock-')));
process.env.DBG_CACHE_DIR = join(base, 'cache');
process.env.DBG_TRUST_FILE = join(base, 'no-trust.json');
const project = join(base, 'project');
const say = (text: string) => process.stdout.write(`${text}\n`);
const lock = join(project, '.dbg-skills', 'apply.lock');

/** Runs one real command in the project and checks its exit code. Returns what it printed. */
async function run(args: string[], expected: number): Promise<string> {
  let output = '';
  const streams = [process.stdout, process.stderr].map((stream) => ({ stream, write: stream.write }));
  for (const { stream } of streams)
    stream.write = ((text: string) => {
      output += text;
      return true;
    }) as typeof stream.write;
  let code: number;
  try {
    code = await main([...args, '--project', project], provider);
  } finally {
    for (const { stream, write } of streams) stream.write = write;
  }
  say(`$ dbg-skills ${args.join(' ')} -> exit ${code}`);
  assert.equal(code, expected, `exit code of ${args.join(' ')}: ${output}`);
  return output;
}

/** A process that is alive for a while and is not DBG. */
function liveOther(): ChildProcess {
  return spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' });
}

/** A process that has exited, so its pid is gone on this machine. */
async function gonePid(): Promise<number> {
  const child = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => child.on('exit', resolve));
  assert.ok(child.pid);
  return child.pid;
}

const writeLock = (body: object) => writeFile(lock, `${JSON.stringify(body)}\n`);

try {
  await mkdir(project);
  await run(['init'], 0);
  await run(
    ['plan', 'fixture/lock-check', '--ref', 'main', '--skill', 'debug', '--output', join(base, 'install.json')],
    0,
  );
  await run(['apply', join(base, 'install.json')], 0);
  await run(['verify'], 0);

  say('\nA. The owner is gone. recover clears the lock on its own, and the project checks pass.');
  await writeLock({ pid: await gonePid(), host: hostname(), token: 'gone' });
  await run(['recover'], 0);
  assert.equal(existsSync(lock), false, 'the lock of a gone owner is cleared');
  await run(['verify'], 0);
  await run(['doctor'], 0);

  say('\nB. The owner is alive and is not DBG. recover refuses, and the busy message tells the reader to wait.');
  const live = liveOther();
  assert.ok(live.pid);
  await writeLock({ pid: live.pid, host: hostname(), token: 'live' });
  const busy = await run(['recover'], 1);
  assert.match(busy, /Another process is using this project/);
  assert.match(busy, /Stale lock recovery/);
  assert.doesNotMatch(busy, /If none is running/);
  assert.equal(existsSync(lock), true, 'a live owner keeps its lock');
  await new Promise<void>((resolve) => {
    live.once('exit', () => resolve());
    live.kill();
  });
  await run(['recover'], 0);
  assert.equal(existsSync(lock), false);
  await run(['doctor'], 0);

  say(
    '\nC. The lock names another machine. recover refuses. The steps remove it by hand, and the checks pass after that.',
  );
  await writeLock({ pid: 1, host: `${hostname()}-other-machine`, token: 'elsewhere' });
  await run(['recover'], 1);
  assert.equal(existsSync(lock), true, 'a lock from another machine is never removed by recover');
  await rm(lock);
  await run(['recover'], 0);
  await run(['verify'], 0);
  await run(['doctor'], 0);

  say('\nAll three lock states gave the results the docs describe.');
} finally {
  await rm(base, { recursive: true, force: true });
}
