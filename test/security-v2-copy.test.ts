import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sameText } from '../scripts/sync-security.ts';

// The website holds a copy of main's src/catalog/security-v2.ts. Nobody edits it by hand:
// the sync checks it against main's file at the same commit. This pin catches an edit
// made here by mistake. When main's file changes, copy it again and update this hash.
const PINNED_SHA256 = 'c2500f59603b838586df598ed17ec6691724912a5ca53c09702ea10e24327a32';

test('the copy of security-v2.ts is the pinned main file, with line endings normalized', async () => {
  const text = await readFile(fileURLToPath(new URL('../src/catalog/security-v2.ts', import.meta.url)), 'utf8');
  const normalized = text.replace(/\r\n/g, '\n');
  assert.equal(createHash('sha256').update(normalized, 'utf8').digest('hex'), PINNED_SHA256);
});

test('the copy check treats CRLF and LF as the same text, and a real edit as different', () => {
  assert.equal(sameText('a\r\nb\n', 'a\nb\r\n'), true);
  assert.equal(sameText('a\nb\n', 'a\nc\n'), false);
});
