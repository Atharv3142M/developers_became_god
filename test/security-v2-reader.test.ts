import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readSecurityFile } from '../site/model.ts';

// The site reads the security file for the Security page. v2 gives run details; v1 gives none.
// A file that is neither, or is malformed, is refused rather than shown.
const v2Text = await readFile(fileURLToPath(new URL('./fixtures/security/v2-reader.json', import.meta.url)), 'utf8');
// The catalog listings the fixture was made for: its one entry's digest pair.
const listings = [
  {
    digest: 'sha256:1111111111111111111111111111111111111111111111111111111111111111',
    closureDigest: 'sha256:2222222222222222222222222222222222222222222222222222222222222222',
  },
];

test('the site reads a v2 file and keeps its run details, with the providers', () => {
  const file = readSecurityFile(v2Text, listings);
  assert.equal(file.schemaVersion, 'dbg.catalog-security/v2');
  assert.equal(file.run?.listings, 1);
  assert.equal(file.run?.scanned, 1);
  assert.deepEqual(file.providers, [{ name: 'dbg-static', version: '1.0.0-rc.1' }]);
  assert.equal(file.coverage?.listings, 1);
  assert.equal(file.coverage?.builtinComplete.listings, 1);
  // skillspector has no entry in this file, so its count is unknown, not zero.
  assert.equal(file.coverage?.securityComplete.listings, null);
});

test('the site refuses a v2 file whose snapshot digest does not match the catalog', () => {
  const other = [{ digest: `sha256:${'3'.repeat(64)}`, closureDigest: null }];
  assert.throws(() => readSecurityFile(v2Text, other), /another catalog snapshot/);
});

test('the site refuses a v2 file when it is not given the catalog listings', () => {
  assert.throws(() => readSecurityFile(v2Text), /only be read together with the catalog listings/);
});

test('the site reads a v1 file with no run details', () => {
  const v1 = JSON.stringify({
    schemaVersion: 'dbg.catalog-security/v1',
    generatedAt: '2026-12-31T00:00:00Z',
    coverage: {
      listings: 2,
      distinctSkills: 2,
      securityComplete: { listings: 0 },
      builtinComplete: { listings: 1 },
    },
  });
  const file = readSecurityFile(v1);
  assert.equal(file.run, null);
  assert.equal(file.providers, null);
});

test('the site refuses a v2 file that is malformed', () => {
  const bad = JSON.parse(v2Text);
  bad.run.scanned = 'one';
  assert.throws(() => readSecurityFile(JSON.stringify(bad), listings));
});
