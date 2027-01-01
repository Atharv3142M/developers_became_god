// Installs the test skill with dbg-skills in a throwaway project, asks a real
// host what it sees, and records the answers as dbg.host-evidence/v1.

import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContentStore } from '../src/project/content.ts';
import { HOSTS, type HostId } from '../src/project/hosts.ts';
import { ownedFiles, readLock } from '../src/project/lock.ts';
import { planChange, type Change } from '../src/project/plan.ts';
import { fileStates } from '../src/project/status.ts';
import { applyPlan } from '../src/project/transaction.ts';
import { CONFIG_FILE, CONFIG_SCHEMA_VERSION, type ProjectLock } from '../src/project/types.ts';
import { FixtureProvider, loadFixtureDirectory } from '../src/providers/fixture.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { listingDigest, sha256Hex } from '../src/scanner/hash.ts';
import { SCANNER_VERSION } from '../src/scanner/types.ts';
import {
  HOST_EVIDENCE_SCHEMA_VERSION,
  staleReasons,
  validateHostEvidence,
  type HostEvidence,
} from '../src/hosts/evidence.ts';
import {
  EXPLICIT,
  IMPLICIT,
  judge,
  prompt,
  SKILL,
  type Answer,
  type Listing,
  type Observation,
  type Question,
} from '../src/hosts/judge.ts';
import { PROBES, type HostCommand } from '../src/hosts/probes.ts';

const REPO = 'fixture/host-check';
const FIXTURE = fileURLToPath(new URL('../test/fixtures/hosts/repo/', import.meta.url));
const MAX_OUTPUT = 16 * 1024 * 1024;

export interface HostTestOptions {
  host: HostId;
  /** The host's command, with fixed arguments after it if it needs any. */
  bin: string[];
  /** Send two prompts, with the sign-in of the current user. */
  invoke?: boolean;
  model?: string | null;
  /** Claude Code only: the dollar cap for each prompt, above 0 and at most 1, with two decimals at most. Default 1. */
  budgetUsd?: number;
  /** How long a host may take to stop once it has answered. */
  graceMs?: number;
}

export async function testHost(options: HostTestOptions): Promise<HostEvidence> {
  const { host, bin, invoke = false, model = null, budgetUsd = 1, graceMs } = options;
  // On Windows the arguments pass through a shell.
  if (model !== null && !/^[\w.:/-]{1,100}$/.test(model))
    throw new ScanError('invalid-input', 'The model name has unexpected characters.');
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0 || budgetUsd > 1 || Number(budgetUsd.toFixed(2)) !== budgetUsd) {
    throw new ScanError('invalid-input', 'The budget must be above 0, at most 1 dollar, with at most two decimals.');
  }
  const probe = PROBES[host];
  return inProject(host, async ({ root, home, change }) => {
    const version = await hostVersion(bin, root, home);
    const list = async (): Promise<Listing> => {
      const { observation, output } = await start(bin, probe.list(root), root, isolated(home), 60_000, graceMs);
      return { observation, names: probe.readList(output) };
    };
    const ask = async (question: Question): Promise<Answer> => {
      const { observation, output } = await start(
        bin,
        probe.run(prompt(host, question), model, budgetUsd),
        root,
        process.env,
        300_000,
        graceMs,
      );
      return { observation, run: probe.readRun(output) };
    };

    const before = await list();
    await change({ kind: 'add', repository: REPO, ref: 'main', skills: [SKILL] });
    const { text, lock } = (await readLock(root)) as { text: string; lock: ProjectLock };
    const filesMatchLock = (await fileStates(root, lock)).every((file) => file.state === 'ok');
    const installed = await list();
    const answers = invoke ? { explicit: await ask(EXPLICIT), implicit: await ask(IMPLICIT) } : null;
    await change({ kind: 'remove', skills: [SKILL] });
    const removed = await list();

    return validateHostEvidence({
      schemaVersion: HOST_EVIDENCE_SCHEMA_VERSION,
      recordedAt: new Date().toISOString(),
      runner: { name: 'dbg-host-conformance', version: SCANNER_VERSION, node: process.version },
      host: { id: host, version },
      os: { platform: process.platform, release: release(), arch: process.arch },
      skill: { name: SKILL, repository: REPO, commit: lock.sources[0].commit, ...digests(lock) },
      artifact: {
        kind: 'project-skill',
        path: `${HOSTS[host].skillsDir}/${SKILL}`,
        lockSha256: sha256Hex(text),
        files: ownedFiles(lock).size,
      },
      configuration: { home: invoke ? 'user' : 'temporary', model: answers?.explicit.run.model ?? model },
      permissions: invoke ? probe.permissions : null,
      static: { filesMatchLock, pluginValidation: null },
      checks: judge({ before, installed, removed, answers }),
    });
  });
}

/** Why saved evidence says nothing about this host and this test skill any more. */
export async function checkEvidence(evidence: HostEvidence, bin: string[]): Promise<string[]> {
  const host = evidence.host.id;
  return inProject(host, async ({ root, home, change }) => {
    const version = await hostVersion(bin, root, home);
    await change({ kind: 'add', repository: REPO, ref: 'main', skills: [SKILL] });
    return staleReasons(evidence, {
      host: { id: host, version },
      ...digests((await readLock(root)).lock as ProjectLock),
    });
  });
}

// ---------------------------------------------------------------------------

interface TestProject {
  root: string;
  /** An empty home folder. */
  home: string;
  change(change: Change): Promise<void>;
}

async function inProject<T>(host: HostId, work: (project: TestProject) => Promise<T>): Promise<T> {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-host-')));
  try {
    const root = join(base, 'project');
    const home = join(base, 'home');
    await mkdir(root);
    await mkdir(home);
    await writeFile(
      join(root, CONFIG_FILE),
      JSON.stringify({ schemaVersion: CONFIG_SCHEMA_VERSION, hosts: [host], allowPrivileged: false }),
    );
    const provider = new FixtureProvider({ id: 9200, fullName: REPO });
    provider.setBranch(
      'main',
      provider.addCommit({ files: await loadFixtureDirectory(FIXTURE), committedAt: '2026-12-31T00:00:00Z' }),
    );
    const context = { root, provider, cache: new ContentStore(join(base, 'cache')) };
    return await work({
      root,
      home,
      async change(change) {
        const plan = await planChange(context, change);
        if (plan.status !== 'ready')
          throw new ScanError(
            'invalid-input',
            `The test skill could not be planned: ${plan.blockers.map((item) => item.message).join(' ')}`,
          );
        await applyPlan(context, plan);
      },
    });
  } finally {
    // A host can still be closing its files.
    await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
  }
}

function digests(lock: ProjectLock): { digest: string; closureDigest: string } {
  const skill = lock.sources[0].skills.find((item) => item.name === SKILL);
  return { digest: skill?.digest ?? '', closureDigest: listingDigest(lock.files) ?? '' };
}

async function hostVersion(bin: string[], cwd: string, home: string): Promise<string> {
  const { output } = await start(
    bin,
    { args: ['--version'], input: '', done: () => true },
    cwd,
    isolated(home),
    30_000,
  );
  const version = /\d+\.\d+\.\d+[\w.+-]*/.exec(output)?.[0];
  if (!version) throw new ScanError('invalid-input', `${bin[0]} did not print a version.`);
  return version;
}

/** An empty home and no other settings or tokens. It is not a sandbox. */
function isolated(home: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
  for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'LANG'])
    if (process.env[name]) env[name] = process.env[name];
  return env;
}

/** Starts the host, sends the input and waits for the answer or the time limit. */
function start(
  bin: string[],
  command: HostCommand,
  cwd: string,
  env: NodeJS.ProcessEnv,
  limit: number,
  grace = 5_000,
): Promise<{ observation: Observation; output: string }> {
  const [file, ...fixed] = bin;
  const args = [...fixed, ...command.args];
  // npm installs hosts as .cmd files on Windows, and only a shell can start those.
  const shell = process.platform === 'win32' && !/\.exe$/i.test(file);
  const began = Date.now();
  return new Promise((resolve, reject) => {
    const child = shell
      ? spawn([file, ...args].map(quote).join(' '), { cwd, env, shell, windowsHide: true })
      : spawn(file, args, { cwd, env, windowsHide: true });
    let output = '';
    let closing: NodeJS.Timeout | undefined;
    const stop = () => {
      // A shell on Windows does not take its children along.
      if (shell && child.pid)
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on(
          'error',
          () => child.kill(),
        );
      else child.kill('SIGKILL');
    };
    const timer = setTimeout(stop, limit);
    /** Hosts wait for more input until stdin closes, and some stay even then. */
    const finish = () => {
      closing = setTimeout(stop, grace);
      child.stdin.end();
    };
    child.stdout.setEncoding('utf8').on('data', (text: string) => {
      output += text;
      if (output.length > MAX_OUTPUT) stop();
      else if (!child.stdin.writableEnded && command.done(output)) finish();
    });
    child.stderr.resume();
    child.stdin.on('error', () => undefined);
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      clearTimeout(closing);
      reject(new ScanError('not-found', `Could not start ${file} (${error.code ?? 'unknown error'}).`));
    });
    child.on('close', (exitCode) => {
      clearTimeout(timer);
      clearTimeout(closing);
      resolve({
        output,
        observation: {
          command: command.args,
          exitCode,
          outputSha256: sha256Hex(output),
          seconds: Math.round((Date.now() - began) / 100) / 10,
        },
      });
    });
    // A command that needs no reply first gets all its input at once, and the full time.
    if (command.done('')) child.stdin.end(command.input);
    else child.stdin.write(command.input);
  });
}

function quote(value: string): string {
  if (/["%\r\n]/.test(value))
    throw new ScanError('invalid-input', 'The command has characters that a Windows shell would change.');
  return /[\s&|<>^()]/.test(value) ? `"${value}"` : value;
}
