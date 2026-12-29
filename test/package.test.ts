import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { buildArchives } from '../scripts/package-plugin.ts';
import { sha256Hex } from '../src/scanner/hash.ts';

/** Minimal independent reader: walks the central directory and checks each entry. */
function readZip(zip: Buffer): Map<string, Buffer> {
  const end = zip.length - 22;
  assert.equal(zip.readUInt32LE(end), 0x06054b50);
  const files = new Map<string, Buffer>();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i += 1) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const size = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const bytes = zip.subarray(start, start + size);
    assert.equal(crc32(bytes), zip.readUInt32LE(at + 16), name);
    files.set(name, bytes);
    at += 46 + nameLength;
  }
  return files;
}

test('plugin archives hold only their manifests, license and skill files, byte for byte', async () => {
  const skills = ['skills/plan-project-skills/SKILL.md', 'skills/plan-project-skills/references/planning.md'];
  const expected: Record<string, string[]> = {
    claude: ['.claude-plugin/plugin.json', 'LICENSE', ...skills],
    openai: ['.codex-plugin/plugin.json', 'LICENSE', 'plugin.json', ...skills],
  };
  const archives = await buildArchives();
  assert.equal(archives.length, 2);
  for (const archive of archives) {
    const variant = archive.name.includes('-claude-') ? 'claude' : 'openai';
    const files = readZip(archive.bytes);
    assert.deepEqual([...files.keys()], expected[variant]);
    for (const [path, bytes] of files) {
      assert.deepEqual(bytes, await readFile(new URL(`../plugins/developers-became-god/${path}`, import.meta.url)));
    }
  }
});

test('building the archives twice gives the same bytes', async () => {
  const digests = async () => (await buildArchives()).map((archive) => sha256Hex(archive.bytes));
  assert.deepEqual(await digests(), await digests());
});
