import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

async function sourceFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(ROOT, dir), { recursive: true })) {
    if (entry.endsWith('.ts')) found.push(join(ROOT, dir, entry));
  }
  return found;
}

// Every published `dbg.*` format that the code writes or reads must be listed in docs/formats.md.
test('every dbg format in src and scripts is listed in formats.md', async () => {
  const formats = await readFile(join(ROOT, 'docs', 'formats.md'), 'utf8');
  const missing = new Set<string>();
  for (const file of [...(await sourceFiles('src')), ...(await sourceFiles('scripts'))]) {
    const text = await readFile(file, 'utf8');
    for (const [, name] of text.matchAll(/'(dbg\.[a-z][a-z-]*\/v[0-9]+)'/g)) {
      if (!formats.includes(`\`${name}\``)) missing.add(`${name} (${file.slice(ROOT.length)})`);
    }
  }
  assert.deepEqual([...missing].sort(), []);
});
