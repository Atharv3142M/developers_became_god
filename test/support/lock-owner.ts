// A child process that takes the apply lock. It dies without releasing it, or
// it stays busy in synchronous code for a while, then releases it. While busy it
// writes a heartbeat file (`<path>.heartbeat`), and when it leaves the busy loop
// it writes `<path>.left` before releasing, so a test can tell a steal from a release.
import { writeFileSync } from 'node:fs';
import { acquireLock } from '../../src/fs/durable.ts';

const [mode, path, busyMs = '0'] = process.argv.slice(2);
const lock = await acquireLock(path, 'this project');
console.log('acquired');
if (mode === 'exit') process.exit(0);
const until = Date.now() + Number(busyMs);
let beat = 0;
while (Date.now() < until) {
  if (Date.now() - beat >= 100) {
    beat = Date.now();
    writeFileSync(`${path}.heartbeat`, String(beat));
  }
}
writeFileSync(`${path}.left`, String(Date.now()));
await lock.release();
console.log('released');
