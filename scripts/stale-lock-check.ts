// Checks the stale-lock steps in docs/project.md on a real applied project, offline.
// It runs the real commands (recover, verify, doctor) with a synthetic upstream and
// three lock states: an owner that is gone, a live owner that is not DBG, and a lock
// that names another machine. It fails if any step gives a result the docs do not
// describe. Nothing is executed from the upstream repository.

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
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

/** Runs a command from docs/project.md exactly as written, through the shell. */
function shell(command: string): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync('sh', ['-c', command], { encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/**
 * The process checks of step 4 on Linux and macOS, with the commands as the docs write them.
 * A process that is gone gives exit 1, no output and no error text. A live process gives its
 * command line. A DBG command shows up in the search. An error must never read as "gone".
 */
async function processChecks(): Promise<void> {
  say('\nD. The process checks from docs/project.md, run as written.');
  const dbgPattern = /dbg-skills|developers-became-god|src\/cli\.(js|ts)/;
  const probe = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)', 'dbg-skills'], { stdio: 'ignore' });
  const other = liveOther();
  try {
    assert.ok(probe.pid && other.pid);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const gone = await gonePid();
    const goneCheck = shell(`ps -ww -p ${gone} -o pid=,command=`);
    assert.equal(goneCheck.status, 1, 'a gone process gives exit 1');
    assert.equal(goneCheck.stdout.trim(), '', 'a gone process gives no output');
    assert.equal(goneCheck.stderr.trim(), '', 'a gone process gives no error text');
    say('  gone process: exit 1, no output, no error text');

    const aliveCheck = shell(`ps -ww -p ${other.pid} -o pid=,command=`);
    assert.equal(aliveCheck.status, 0, 'a live process gives exit 0');
    assert.match(aliveCheck.stdout, new RegExp(`^\\s*${other.pid}\\s+\\S`, 'm'), 'a live process shows its command');
    assert.doesNotMatch(aliveCheck.stdout, dbgPattern, 'a live process that is not DBG does not match');
    say('  live process that is not DBG: exit 0, its command line, no match');

    const errorCheck = shell('ps -ww -p notapid -o pid=,command=');
    assert.notEqual(errorCheck.status, 0, 'an error is not exit 0');
    assert.notEqual(errorCheck.stderr.trim(), '', 'an error shows error text, so it is never read as gone');
    say('  error: nonzero exit with error text, so it stops');

    const search = shell(
      String.raw`ps -eww -o pid=,command= | awk 'NF < 2 || /dbg-skills|developers-became-god|src\/cli\.(js|ts)/'`,
    );
    assert.equal(search.status, 0, 'the search runs');
    assert.match(
      search.stdout,
      new RegExp(`^\\s*${probe.pid}\\s`, 'm'),
      'a running DBG command is found by the search',
    );
    assert.doesNotMatch(
      search.stdout,
      new RegExp(`^\\s*${other.pid}\\s`, 'm'),
      'a process that is not DBG is not found',
    );
    say('  search: the running DBG command is listed, the process that is not DBG is not');
  } finally {
    for (const child of [probe, other]) {
      await new Promise<void>((resolve) => {
        child.once('exit', () => resolve());
        child.kill();
      });
    }
  }
}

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

  if (process.platform === 'win32') {
    say(
      '\nD. Skipped on Windows. The process checks run on Linux and macOS. The PowerShell steps were tested on a Windows PC, not in this check.',
    );
    say('\nThe lock states gave the results the docs describe. The process checks were not run on Windows.');
  } else {
    await processChecks();
    say('\nThe lock states and the process checks gave the results the docs describe.');
  }
} finally {
  await rm(base, { recursive: true, force: true });
}
