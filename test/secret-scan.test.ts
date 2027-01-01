import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { scanFiles } from '../scripts/secret-scan.ts';

// Built at run time, so the repository never contains a token-shaped string.
const fakeToken = ['ghp', 'A'.repeat(36)].join('_');

function fixture(files: Record<string, string | Buffer>): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'secret-scan-'));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('a token in a changed file is a finding, and the finding does not repeat the token', () => {
  const { root, cleanup } = fixture({ 'notes.md': `config: ${fakeToken}\n` });
  try {
    const report = scanFiles(root, ['notes.md']);
    assert.equal(report.scanned, 1);
    assert.deepEqual(report.notScanned, []);
    assert.deepEqual(report.findings, ['notes.md: looks like a GitHub token']);
    assert.ok(!report.findings.join('\n').includes(fakeToken));
  } finally {
    cleanup();
  }
});

test('a token at the end of a file larger than one million bytes is still found', () => {
  const padding = 'x'.repeat(1_200_000);
  const { root, cleanup } = fixture({ 'catalog/big.json': `${padding}\n${fakeToken}\n` });
  try {
    const report = scanFiles(root, ['catalog/big.json']);
    assert.equal(report.scanned, 1, 'a large text file is read in full, not skipped');
    assert.deepEqual(report.notScanned, []);
    assert.deepEqual(report.findings, ['catalog/big.json: looks like a GitHub token']);
  } finally {
    cleanup();
  }
});

test('a token inside a binary file is a finding', () => {
  const bytes = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]),
    Buffer.from(fakeToken, 'latin1'),
    Buffer.from([0, 255]),
  ]);
  const { root, cleanup } = fixture({ 'logo.png': bytes });
  try {
    const report = scanFiles(root, ['logo.png']);
    assert.equal(report.binaryScanned, 1);
    assert.equal(report.scanned, 0);
    assert.deepEqual(report.notScanned, []);
    assert.deepEqual(report.findings, ['logo.png: looks like a GitHub token']);
  } finally {
    cleanup();
  }
});

test('a clean binary file is scanned and passes', () => {
  const { root, cleanup } = fixture({ 'logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]) });
  try {
    const report = scanFiles(root, ['logo.png']);
    assert.equal(report.binaryScanned, 1);
    assert.deepEqual(report.notScanned, []);
    assert.deepEqual(report.findings, []);
  } finally {
    cleanup();
  }
});

test('a deleted file has nothing to scan and is not reported as unscanned', () => {
  const { root, cleanup } = fixture({});
  try {
    const report = scanFiles(root, ['gone.ts']);
    assert.deepEqual(report, { scanned: 0, binaryScanned: 0, notScanned: [], findings: [] });
  } finally {
    cleanup();
  }
});
