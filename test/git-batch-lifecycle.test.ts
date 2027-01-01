import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { CatFileBatch } from '../scripts/git-provider.ts';

const scratch: string[] = [];
after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

const SHA = 'a'.repeat(40);

/** A stand-in for git cat-file: it answers every request with a four byte blob, and records its process id. */
async function responder(folder: string): Promise<{ script: string; pidFile: string }> {
  const script = join(folder, 'responder.mjs');
  const pidFile = join(folder, 'pid');
  await writeFile(
    script,
    [
      `import { writeFileSync } from 'node:fs';`,
      `writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
      `let buffer = '';`,
      `process.stdin.setEncoding('utf8');`,
      `process.stdin.on('data', (chunk) => {`,
      `  buffer += chunk;`,
      `  let at;`,
      `  while ((at = buffer.indexOf('\\n')) >= 0) {`,
      `    const line = buffer.slice(0, at);`,
      `    buffer = buffer.slice(at + 1);`,
      `    process.stdout.write(line + ' blob 4\\ntiny\\n');`,
      `  }`,
      `});`,
    ].join('\n'),
  );
  return { script, pidFile };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe('closing a batch', () => {
  it('returns only after the process has exited', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dbg-batch-close-'));
    scratch.push(folder);
    const { script, pidFile } = await responder(folder);
    const batch = new CatFileBatch(folder, { command: process.execPath, args: [script] });
    assert.equal(Buffer.from(await batch.read(SHA, 100, 'a file', 10_000)).toString(), 'tiny');
    const pid = Number(await readFile(pidFile, 'utf8'));
    assert.ok(pid > 0);
    assert.equal(alive(pid), true, 'the process runs while the batch is open');
    await batch.close();
    assert.equal(alive(pid), false, 'the process is gone when close returns');
  });
});

describe('a batch that is never closed', () => {
  it('does not keep Node running', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dbg-batch-open-'));
    scratch.push(folder);
    const { script } = await responder(folder);
    const module = fileURLToPath(new URL('../scripts/git-provider.ts', import.meta.url));
    const user = join(folder, 'user.mts');
    await writeFile(
      user,
      [
        `import { CatFileBatch } from ${JSON.stringify(module)};`,
        `const batch = new CatFileBatch(process.cwd(), { command: process.execPath, args: [${JSON.stringify(script)}] });`,
        `await batch.read(${JSON.stringify(SHA)}, 100, 'a file', 10000);`,
        `// No close: the process must end by itself once nothing waits for it.`,
      ].join('\n'),
    );
    await new Promise<void>((done, fail) => {
      execFile(process.execPath, ['--experimental-strip-types', user], { cwd: folder, timeout: 20_000 }, (error) =>
        error ? fail(error) : done(),
      );
    });
  });
});
