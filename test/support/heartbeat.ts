// Waits for a busy owner's first heartbeat before a contender starts, so a test
// never reads a file the owner has not written yet. The wait has a limit, and it
// fails at once if the owner exits, so a dead owner is reported, not waited for.
import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';

export async function waitForFirstBeat(path: string, owner: ChildProcess, timeoutMs = 30_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (owner.exitCode !== null || owner.signalCode !== null) {
      throw new Error(`the owner exited before its first heartbeat: ${path}.heartbeat`);
    }
    const beat = Number(await readFile(`${path}.heartbeat`, 'utf8').catch(() => ''));
    if (beat > 0) return;
    if (Date.now() > until) throw new Error(`no heartbeat within ${timeoutMs} ms: ${path}.heartbeat`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
