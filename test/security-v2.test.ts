import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { describe, it } from 'node:test';
import { attachSecurity } from '../src/catalog/security.ts';
import {
  coverageOf,
  PUBLIC_SECURITY_SCHEMA_V2,
  type PublicSecurityFileV2,
  snapshotDigestOf,
  validatePublicFileV2,
} from '../src/catalog/security-v2.ts';

const noEntryChecks = () => {};

async function example(): Promise<PublicSecurityFileV2> {
  return JSON.parse(
    await readFile(new URL('../docs/examples/security-v2.example.json', import.meta.url), 'utf8'),
  ) as PublicSecurityFileV2;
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
    validatePublicFileV2(file, (entries) => {
      seen = entries.length;
    });
    assert.equal(seen, 1);
  });

  it('counts coverage by provider state from entries', async () => {
    const file = await example();
    assert.deepEqual(coverageOf(file.entries).providers, {
      'dbg-static': { complete: 1, partial: 0, failed: 0, unavailable: 0 },
    });
  });

  it('refuses an unknown field at the top, in a provider, and in a change', async () => {
    for (const edit of [
      (file: PublicSecurityFileV2) => {
        Object.assign(file, { extra: 1 });
      },
      (file: PublicSecurityFileV2) => {
        Object.assign(file.providers[0], { extra: 1 });
      },
      (file: PublicSecurityFileV2) => {
        Object.assign(file.changes, { extra: 1 });
      },
      (file: PublicSecurityFileV2) => {
        Object.assign(file.run, { extra: 1 });
      },
    ]) {
      const file = await example();
      edit(file);
      assert.throws(() => validatePublicFileV2(file), { code: 'invalid-input' });
    }
  });

  it('allows only the two providers, each once', async () => {
    const file = await example();
    file.providers[0].name = 'other-tool' as 'dbg-static';
    assert.throws(() => validatePublicFileV2(file), { code: 'invalid-input' });
    const twice = await example();
    twice.providers.push({ ...twice.providers[0] });
    assert.throws(() => validatePublicFileV2(twice), { code: 'invalid-input' });
  });

  it('checks versions and the change reason against strict patterns', async () => {
    const version = await example();
    version.providers[0].version = 'x'.repeat(50);
    assert.throws(() => validatePublicFileV2(version), { code: 'invalid-input' });
    const reason = await example();
    reason.changes.reason = 'Any text the scan wrote' as 'no previous snapshot';
    assert.throws(() => validatePublicFileV2(reason), { code: 'invalid-input' });
  });

  it('refuses run counts that contradict the listings and the entries', async () => {
    const sum = await example();
    sum.run.listings = 2;
    assert.throws(() => validatePublicFileV2(sum), { code: 'invalid-input' });
    const entries = await example();
    entries.run = {
      listings: 0,
      scanned: 0,
      reused: 0,
      timedOut: 0,
      blocked: 0,
      notRun: 0,
      outOfDate: 0,
      newFindings: null,
    };
    assert.throws(() => validatePublicFileV2(entries), { code: 'invalid-input' });
  });

  it('computes the snapshot digest from the sorted listing pairs, with this test value', async () => {
    const pairs = [
      { digest: `sha256:${'b'.repeat(64)}`, closureDigest: `sha256:${'c'.repeat(64)}` },
      { digest: `sha256:${'a'.repeat(64)}`, closureDigest: `sha256:${'d'.repeat(64)}` },
      { digest: `sha256:${'a'.repeat(64)}`, closureDigest: `sha256:${'c'.repeat(64)}` },
      { digest: `sha256:${'a'.repeat(64)}`, closureDigest: null },
    ];
    assert.equal(snapshotDigestOf(pairs), 'sha256:6e018ae909da6ab9c7230bde53cda70064b7e94eafa500ca2f969dc84797b86c');
    assert.equal(snapshotDigestOf([]), 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    assert.equal(snapshotDigestOf([...pairs].reverse()), snapshotDigestOf(pairs));
    const file = await example();
    assert.equal(
      file.snapshot.digest,
      snapshotDigestOf([{ digest: file.entries[0].digest, closureDigest: file.entries[0].closureDigest }]),
    );
  });

  it('runs the v2 validator when a file is attached', async () => {
    const file = await example();
    file.run.scanned = 9;
    assert.throws(() => attachSecurity({ skills: [], counts: { securityComplete: 0, builtinComplete: 0 } }, file), {
      code: 'invalid-input',
    });
  });
});
