// A child process that takes the apply lock. It dies without releasing it, or
// it stays busy in synchronous code for a while, then releases it. While busy it
// writes a heartbeat file (`<path>.heartbeat`), and when it leaves the busy loop
// it writes `<path>.left` before releasing, so a test can tell a steal from a release.
//
// Each heartbeat is written to a temporary file and renamed over the heartbeat, so a
// reader sees the old beat or the new one, never a missing or half-written file.
import { renameSync, writeFileSync } from 'node:fs';
import { acquireLock } from '../../src/fs/durable.ts';

const [mode, path, busyMs = '0'] = process.argv.slice(2);
const lock = await acquireLock(path, 'this project');
console.log('acquired');
if (mode === 'exit') process.exit(0);

/** Windows can refuse a rename while a reader has the target open. Retry briefly, then fail: a dead owner must not be hidden. */
function beatTo(file: string, beat: number): void {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, String(beat));
  for (let attempt = 1; ; attempt += 1) {
    try {
      renameSync(temporary, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') || attempt >= 200) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
    }
  }
}

const until = Date.now() + Number(busyMs);
let beat = 0;
while (Date.now() < until) {
  if (Date.now() - beat >= 100) {
    beat = Date.now();
    beatTo(`${path}.heartbeat`, beat);
  }
}
writeFileSync(`${path}.left`, String(Date.now()));
await lock.release();
console.log('released');
