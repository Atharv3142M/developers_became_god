// A child process that takes the apply lock. It dies without releasing it, or
// it stays busy in synchronous code for a while, then releases it.
import { acquireLock } from '../../src/fs/durable.ts';

const [mode, path, busyMs = '0'] = process.argv.slice(2);
const lock = await acquireLock(path, 'this project');
console.log('acquired');
if (mode === 'exit') process.exit(0);
const until = Date.now() + Number(busyMs);
while (Date.now() < until) { /* busy, in synchronous code */ }
await lock.release();
console.log('released');
