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
    claude: ['.claude-plugin/plugin.json', 'LICENSE', 'README.md', 'assets/icon.png', ...skills],
    openai: ['.codex-plugin/plugin.json', 'LICENSE', 'README.md', 'assets/icon.png', 'plugin.json', ...skills],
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

test('the hosted variant is a separate plugin with one remote server and no local command', async () => {
  const plain = await buildArchives();
  const archives = await buildArchives({ mcpUrl: 'https://mcp.example.com/mcp' });
  assert.deepEqual(archives.filter((archive) => !archive.name.includes('-catalog-')), plain, 'the skills-only archives do not change');
  const hosted = archives.filter((archive) => archive.name.includes('-catalog-'));
  assert.equal(hosted.length, 2);
  for (const { name, bytes } of hosted) {
    const files = readZip(bytes);
    const read = (path: string) => JSON.parse((files.get(path) as Buffer).toString('utf8'));
    const [manifests, file, type] = name.includes('-claude-')
      ? [['.claude-plugin/plugin.json'], '.mcp.json', 'http']
      : [['plugin.json', '.codex-plugin/plugin.json'], 'mcp.json', 'streamable-http'];
    for (const path of manifests) assert.equal(read(path).name, 'developers-became-god-catalog');
    const { mcpServers } = read(file);
    assert.deepEqual(Object.keys(mcpServers), ['catalog']);
    assert.deepEqual([mcpServers.catalog.type, mcpServers.catalog.url, mcpServers.catalog.command, mcpServers.catalog.headers], [type, 'https://mcp.example.com/mcp', undefined, undefined]);
    assert.deepEqual([...files.keys()].filter((path) => /hook|\.(js|ts|sh|ps1)$/.test(path)), []);
  }
  for (const url of ['http://mcp.example.com/mcp', 'https://user:pass@mcp.example.com/', 'https://mcp.example.com/?key=1', 'mcp.example.com']) {
    await assert.rejects(buildArchives({ mcpUrl: url }), /https/);
  }
});

test('listing text and the icon fit the store limits', async () => {
  for (const archive of (await buildArchives({ mcpUrl: 'https://mcp.example.com/mcp' })).filter(({ name }) => name.includes('-openai-'))) {
    const files = readZip(archive.bytes);
    const { interface: listing, name } = JSON.parse((files.get('.codex-plugin/plugin.json') as Buffer).toString('utf8'));
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/);
    assert.ok(name.length <= 64 && listing.displayName.length <= 30 && listing.shortDescription.length <= 30 && listing.longDescription.length <= 4000);
    assert.ok(listing.defaultPrompt.length <= 3 && listing.defaultPrompt.every((prompt: string) => prompt.length <= 128));
    const icon = files.get(listing.logo.slice(2)) as Buffer;
    assert.equal(icon.toString('latin1', 1, 4), 'PNG');
    assert.deepEqual([icon.readUInt32BE(16), icon.readUInt32BE(20)], [1024, 1024]);
    assert.ok(icon.length < 2 * 1024 * 1024);
  }
});
