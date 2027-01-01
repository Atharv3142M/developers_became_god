import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import {
  REPOSITORY_FAILED,
  REPOSITORY_INCOMPLETE,
  REPOSITORY_NOT_LISTED,
  scanCatalogSecurity,
  unscannedRecords,
} from '../scripts/scan-security-catalog.ts';
import { parseCuratedSources } from '../scripts/catalog-sources.ts';

const scratch: string[] = [];
after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

const PIN = 'b'.repeat(40);

async function scanWith(source: Record<string, unknown>, remote: () => string) {
  const out = await mkdtemp(join(tmpdir(), 'dbg-skip-out-'));
  const cache = await mkdtemp(join(tmpdir(), 'dbg-skip-cache-'));
  scratch.push(out, cache);
  const list = parseCuratedSources({ schemaVersion: 'dbg.catalog-sources/v1', sources: [source] });
  return scanCatalogSecurity({
    now: Date.parse('2027-01-02T00:00:00Z'),
    list,
    cache,
    output: out,
    skillspector: false,
    skillTimeoutMs: 120_000,
    remote,
    log: () => {},
  });
}

describe('a repository that is skipped leaves a record for each skill', () => {
  it('incomplete: every skill of the repository gets the fixed reason, or the repository does when none is known', () => {
    assert.deepEqual(unscannedRecords('o/r', ['a', 'b'], REPOSITORY_INCOMPLETE), [
      { skill: 'a', repository: 'o/r', reason: REPOSITORY_INCOMPLETE },
      { skill: 'b', repository: 'o/r', reason: REPOSITORY_INCOMPLETE },
    ]);
    assert.deepEqual(unscannedRecords('o/r', [], REPOSITORY_INCOMPLETE), [
      { skill: 'o/r', repository: 'o/r', reason: REPOSITORY_INCOMPLETE },
    ]);
  });

  it('failed: a repository that cannot be scanned is recorded, and the scan goes on', async () => {
    const result = await scanWith(
      {
        repository: 'dbg-fixture/missing',
        id: 1,
        defaultBranch: 'main',
        track: 'branch:main',
        pins: [{ ref: 'refs/heads/main', commit: PIN }],
        checked: null,
      },
      () => '/no/such/repository',
    );
    assert.deepEqual(result.notScanned, [
      { skill: 'dbg-fixture/missing', repository: 'dbg-fixture/missing', reason: REPOSITORY_FAILED },
    ]);
  });

  it('not listed: a source without a GitHub id is recorded, and is not read', async () => {
    let read = false;
    const result = await scanWith(
      {
        repository: 'dbg-fixture/new',
        id: null,
        defaultBranch: 'main',
        track: 'branch:main',
        pins: [{ ref: 'refs/heads/main', commit: PIN }],
        checked: null,
      },
      () => {
        read = true;
        return '/no/such/repository';
      },
    );
    assert.equal(read, false, 'a source without an id is not read');
    assert.deepEqual(result.notScanned, [
      { skill: 'dbg-fixture/new', repository: 'dbg-fixture/new', reason: REPOSITORY_NOT_LISTED },
    ]);
  });
});
