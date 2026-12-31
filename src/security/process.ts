// Runs one external program with a deadline and bounded output. There is no
// shell. This limits time and output only. It is not a sandbox: the program has
// the rights of the user, including the network.

import { spawn } from 'node:child_process';
import { join } from 'node:path';

export interface RunOptions {
  cwd: string;
  env: Record<string, string>;
  timeoutMs: number;
  maxOutput: number;
  signal?: AbortSignal;
}

export interface RunResult {
  /** Null when it did not exit by itself. */
  code: number | null;
  stdout: Uint8Array;
  /** Why it did not finish, or null. */
  stopped: 'not-started' | 'timeout' | 'too-much-output' | 'aborted' | 'killed' | null;
}

export function run(command: string[], options: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) return resolve({ code: null, stdout: new Uint8Array(), stopped: 'aborted' });
    const chunks: Buffer[] = [];
    let size = 0;
    let errors = 0;
    let stopped: RunResult['stopped'] = null;
    let done = false;
    let grace: NodeJS.Timeout | undefined;
    const windows = process.platform === 'win32';
    // Its own process group on POSIX, so that its children can be stopped too.
    const child = spawn(command[0], command.slice(1), {
      cwd: options.cwd, env: options.env, shell: false, detached: !windows, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(grace);
      options.signal?.removeEventListener('abort', abort);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: stopped ? null : code, stdout: Buffer.concat(chunks), stopped });
    };
    const stop = (reason: NonNullable<RunResult['stopped']>) => {
      if (stopped || done) return;
      stopped = reason;
      killTree(child.pid);
      // A process that left the group can hold the pipes open.
      grace = setTimeout(() => finish(null), 3_000);
    };
    const abort = () => stop('aborted');
    const timer = setTimeout(() => stop('timeout'), options.timeoutMs);
    options.signal?.addEventListener('abort', abort);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > options.maxOutput) stop('too-much-output');
      else chunks.push(chunk);
    });
    // Its messages can quote a skill, so they are counted and dropped.
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.length;
      if (errors > options.maxOutput) stop('too-much-output');
    });
    child.on('error', () => {
      stopped ??= 'not-started';
      finish(null);
    });
    child.on('exit', () => {
      if (!windows) killTree(child.pid); // Children that it left behind.
    });
    child.on('close', (code) => {
      if (code === null) stopped ??= 'killed';
      finish(code);
    });
  });
}

function killTree(pid: number | undefined): void {
  if (pid === undefined) return;
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => undefined);
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // It is gone.
  }
}
