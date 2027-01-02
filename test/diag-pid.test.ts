// Diagnostic only, on a branch that is not merged. Measures what a dead child's
// pid looks like to process.kill(pid, 0) on this machine, right after it exits.
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';

test('diagnostic: what a dead child pid answers to kill(pid, 0)', () => {
  const answers = new Map<string, number>();
  const pids: number[] = [];
  for (let i = 0; i < 300; i += 1) {
    const child = spawnSync(process.execPath, ['-e', 'process.exit(0)']);
    const pid = child.pid;
    if (!pid) continue;
    pids.push(pid);
    let answer: string;
    try {
      process.kill(pid, 0);
      answer = 'alive';
    } catch (error) {
      answer = (error as NodeJS.ErrnoException).code ?? 'other';
    }
    answers.set(answer, (answers.get(answer) ?? 0) + 1);
  }
  const reused = pids.length - new Set(pids).size;
  console.log(`DIAG platform=${process.platform} answers=${JSON.stringify([...answers])} pidsReusedWithinRun=${reused} of ${pids.length}`);
});
