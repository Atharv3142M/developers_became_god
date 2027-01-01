import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { coverageOf, PUBLIC_SECURITY_SCHEMA_V2, validatePublicFileV2 } from '../src/catalog/security-v2.ts';

const noEntryChecks = () => {};

async function example(): Promise<any> {
  return JSON.parse(await readFile(new URL('../docs/examples/security-v2.example.json', import.meta.url), 'utf8'));
}

describe('public security file v2', () => {
  it('accepts the example, which is consistent with its own entries', async () => {
    const file = await example();
    assert.equal(file.schemaVersion, PUBLIC_SECURITY_SCHEMA_V2);
    validatePublicFileV2(file, noEntryChecks);
  });

  it('rejects coverage that its entries do not support', async () => {
    const file = await example();
    file.coverage.entries = 579;
    assert.throws(() => validatePublicFileV2(file, noEntryChecks), { code: 'invalid-input' });
  });

  it('requires null change counts when there is no previous snapshot', async () => {
    const file = await example();
    file.changes.added = 0;
    assert.throws(() => validatePublicFileV2(file, noEntryChecks), { code: 'invalid-input' });
  });

  it('requires a reason when there is no previous snapshot', async () => {
    const file = await example();
    file.changes.reason = null;
    assert.throws(() => validatePublicFileV2(file, noEntryChecks), { code: 'invalid-input' });
  });

  it('requires a full digest for the snapshot and the providers', async () => {
    const file = await example();
    file.snapshot.digest = 'sha256:abc';
    assert.throws(() => validatePublicFileV2(file, noEntryChecks), { code: 'invalid-input' });
  });

  it('runs the entry checks it is given', async () => {
    const file = await example();
    let seen = 0;
    validatePublicFileV2(file, (entries) => { seen = entries.length; });
    assert.equal(seen, 1);
  });

  it('counts coverage by provider state from entries', async () => {
    const file = await example();
    assert.deepEqual(coverageOf(file.entries).providers, { 'dbg-static': { complete: 1, partial: 0, failed: 0, unavailable: 0 } });
  });
});
