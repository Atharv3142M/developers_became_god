import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  budgetUsedUp,
  canReuse,
  emptyManifest,
  readManifest,
  sha256Of,
  writeManifest,
  type ReportRecord,
} from '../src/security/manifest.ts';

const work = await mkdtemp(join(tmpdir(), 'dbg-manifest-'));
after(() => rm(work, { recursive: true, force: true }));

describe('scan manifest', () => {
  it('writes atomically and reads the same manifest back', async () => {
    const path = join(work, 'manifest.json');
    const manifest = emptyManifest('sha256:abc');
    manifest.jobs['o/r|skills/a'] = {
      repository: 'o/r',
      skill: 'skills/a',
      status: 'complete',
      attempts: 1,
      reason: null,
      updatedAt: '2027-01-01T00:00:00.000Z',
      closureDigest: 'sha256:c',
      reports: {},
    };
    await writeManifest(path, manifest);
    assert.deepEqual(await readManifest(path, 'sha256:abc', () => assert.fail('not damaged')), manifest);
    assert.equal(
      (await readdir(work)).some((name) => name.endsWith('.tmp')),
      false,
    );
  });

  it('a missing manifest is empty', async () => {
    assert.deepEqual(
      await readManifest(join(work, 'none.json'), null, () => assert.fail('not damaged')),
      emptyManifest(null),
    );
  });

  it('moves a damaged manifest aside and trusts nothing in it', async () => {
    const path = join(work, 'damaged.json');
    await writeFile(path, '{"schemaVersion": "dbg.security-manifest/v1", "jobs": {"x": ');
    let moved = '';
    const manifest = await readManifest(path, null, (name) => {
      moved = name;
    });
    assert.deepEqual(manifest.jobs, {});
    assert.ok(moved.includes('damaged-'));
    assert.equal(await readFile(moved, 'utf8').then(() => true), true);
  });

  it('a manifest for another snapshot is not trusted', async () => {
    const path = join(work, 'other.json');
    await writeManifest(path, emptyManifest('sha256:old'));
    const manifest = await readManifest(path, 'sha256:new', () => assert.fail('not damaged'));
    assert.equal(manifest.snapshot, 'sha256:new');
    assert.deepEqual(manifest.jobs, {});
  });

  it('reuses a report only when its bytes, adapter and identity all match', () => {
    const bytes = '{"report": true}';
    const record: ReportRecord = { file: 'dbg-static-x.json', sha256: sha256Of(bytes), adapter: 1, identity: 'id-1' };
    assert.equal(canReuse(record, bytes, 1, 'id-1'), true);
    assert.equal(canReuse(record, bytes + ' ', 1, 'id-1'), false, 'edited bytes');
    assert.equal(canReuse(record, bytes, 2, 'id-1'), false, 'another adapter');
    assert.equal(canReuse(record, bytes, 1, 'id-2'), false, 'another identity');
    assert.equal(canReuse(undefined, bytes, 1, 'id-1'), false, 'no record');
  });

  it('checks the time budget before a job and never in the middle of one', () => {
    assert.equal(budgetUsedUp(1000, null, 10 ** 12), false);
    assert.equal(budgetUsedUp(1000, 500, 1499), false);
    assert.equal(budgetUsedUp(1000, 500, 1500), true);
  });
});
