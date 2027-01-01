import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CatFileBatch } from '../scripts/git-provider.ts';

const scratch: string[] = [];
after(async () => {
  for (const folder of scratch) await rm(folder, { recursive: true, force: true });
});

/** A repository with three blobs: small, exact bytes with a newline, and a larger one. */
async function repository(): Promise<{ folder: string; small: string; text: string; large: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'dbg-batch-'));
  scratch.push(folder);
  execFileSync('git', ['init', '-q', folder]);
  const put = (content: string) =>
    execFileSync('git', ['-C', folder, 'hash-object', '-w', '--stdin'], { input: content }).toString().trim();
  return {
    folder,
    small: put('tiny'),
    text: put('line one\nline two\n'),
    large: put('x'.repeat(5000)),
  };
}

describe('one git cat-file process per repository', () => {
  it('returns the exact bytes of each blob, in order', async () => {
    const { folder, small, text } = await repository();
    const batch = new CatFileBatch(folder);
    try {
      assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
      assert.equal(Buffer.from(await batch.read(text, 100, 'text file', 10_000)).toString(), 'line one\nline two\n');
      assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
    } finally {
      await batch.close();
    }
  });

  it('refuses a blob over the limit, then reads the next blob in step', async () => {
    const { folder, small, large } = await repository();
    const batch = new CatFileBatch(folder);
    try {
      await assert.rejects(
        batch.read(large, 100, 'large file', 10_000),
        (error: { code?: string }) => error.code === 'too-large',
      );
      assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
    } finally {
      await batch.close();
    }
  });

  it('answers a missing blob with an error, not with another blob', async () => {
    const { folder, small } = await repository();
    const batch = new CatFileBatch(folder);
    try {
      const missing = '0'.repeat(40);
      await assert.rejects(batch.read(missing, 100, 'missing file', 10_000));
      assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
    } finally {
      await batch.close();
    }
  });

  it('close resolves, and a later read starts a new process', async () => {
    const { folder, small } = await repository();
    const batch = new CatFileBatch(folder);
    assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
    await batch.close();
    assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
    await batch.close();
  });

  it('a read that does not finish in time is an error, and the process is stopped', async () => {
    const { folder, small } = await repository();
    // A process that never answers, so the timeout is the only way this read can end.
    const silent = { command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'] };
    const batch = new CatFileBatch(folder, silent);
    try {
      await assert.rejects(
        batch.read(small, 100, 'small file', 200),
        (error: { code?: string }) => error.code === 'provider-error',
      );
    } finally {
      await batch.close();
    }
  });
  it('a tree id is refused, and the blob after it is read in step', async () => {
    const { folder, small } = await repository();
    const tree = execFileSync('git', ['-C', folder, 'mktree'], { input: '' }).toString().trim();
    const batch = new CatFileBatch(folder);
    try {
      await assert.rejects(
        batch.read(tree, 100, 'tree', 10_000),
        (error: { code?: string }) => error.code === 'provider-error',
      );
      assert.equal(Buffer.from(await batch.read(small, 100, 'small file', 10_000)).toString(), 'tiny');
    } finally {
      await batch.close();
    }
  });

  it('a missing object is refused, and the blob after it is read', async () => {
    const { folder, text } = await repository();
    const batch = new CatFileBatch(folder);
    try {
      await assert.rejects(batch.read('1'.repeat(40), 100, 'missing file', 10_000));
      assert.equal(Buffer.from(await batch.read(text, 100, 'text file', 10_000)).toString(), 'line one\nline two\n');
    } finally {
      await batch.close();
    }
  });
});
