// Creates the plugin archives in dist/. Entries are stored without compression,
// with a fixed date and mode, so every OS and Node version writes the same bytes.
// The two skills-only archives are always made. With `--mcp-url https://…` two
// more point at a hosted MCP server. See docs/distribution.md.

import { realpathSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { crc32 } from 'node:zlib';
import { compareStrings, sha256Hex } from '../src/scanner/hash.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const VARIANTS: Record<string, string[]> = {
  claude: ['.claude-plugin/plugin.json'],
  openai: ['plugin.json', '.codex-plugin/plugin.json'],
};

export interface ArchiveEntry {
  path: string;
  bytes: Uint8Array;
}

/** A ZIP with stored entries, dated 1980-01-01, as regular 0644 files. */
export function storedZip(entries: ArchiveEntry[]): Buffer {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const { path, bytes } of entries) {
    const name = Buffer.from(path, 'utf8');
    const fields = Buffer.alloc(26); // shared by the local and central headers
    fields.writeUInt16LE(20, 0); // version needed
    fields.writeUInt16LE(0x0800, 2); // UTF-8 names
    fields.writeUInt16LE(0, 4); // stored
    fields.writeUInt16LE(0, 6); // 00:00:00
    fields.writeUInt16LE(0x0021, 8); // 1980-01-01
    fields.writeUInt32LE(crc32(bytes), 10);
    fields.writeUInt32LE(bytes.byteLength, 14);
    fields.writeUInt32LE(bytes.byteLength, 18);
    fields.writeUInt16LE(name.length, 22);
    const header = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), fields, name]);

    const tail = Buffer.alloc(14);
    tail.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.from('PK\x01\x02', 'latin1'), Buffer.from([20, 3]), fields, tail, name);
    local.push(header, Buffer.from(bytes));
    offset += header.length + bytes.byteLength;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

export interface Archive {
  name: string;
  bytes: Buffer;
}

/** A listing that has no MCP server can't get one later, so the hosted variant is a plugin of its own. */
const HOSTED = {
  name: 'developers-became-god-catalog',
  description: 'Look up coding-agent skills, their versions and evidence, and plan a setup for your project.',
};
const HOSTED_INTERFACE = {
  displayName: 'Skill Catalog by DBG',
  shortDescription: 'Look up coding-agent skills',
  longDescription: 'Searches a catalog of coding-agent skills and shows the source, exact version, license evidence and known limits of each one. It is read-only: it installs, runs and changes nothing.',
  defaultPrompt: ['Find a skill for debugging and show its evidence.', 'Compare two versions of a skill.'],
};

export async function buildArchives(options: { mcpUrl?: string } = {}): Promise<Archive[]> {
  const plugin = join(ROOT, 'plugins', 'developers-became-god');
  const read = async (path: string): Promise<ArchiveEntry> => {
    const absolute = join(plugin, ...path.split('/'));
    if (!(await lstat(absolute)).isFile()) throw new Error(`Expected a regular file in the plugin: ${path}`);
    return { path, bytes: await readFile(absolute) };
  };
  const { version } = JSON.parse(Buffer.from((await read('plugin.json')).bytes).toString('utf8')) as { version: string };
  const skills = (await readdir(join(plugin, 'skills'), { recursive: true, withFileTypes: true }))
    .filter((item) => item.isFile() && item.name.endsWith('.md'))
    .map((item) => relative(plugin, join(item.parentPath, item.name)).replaceAll('\\', '/'));
  if (!skills.some((path) => path.endsWith('/SKILL.md'))) throw new Error('The package must contain a skill.');
  const archives: Archive[] = [];
  for (const [variant, manifests] of Object.entries(VARIANTS)) {
    const entries = await Promise.all(['LICENSE', 'README.md', 'assets/icon.png', ...manifests, ...skills].sort(compareStrings).map(read));
    archives.push({ name: `developers-became-god-${variant}-${version}.zip`, bytes: storedZip(entries) });
    if (options.mcpUrl !== undefined) {
      archives.push({ name: `${HOSTED.name}-${variant}-${version}.zip`, bytes: storedZip(hosted(variant, entries, publicUrl(options.mcpUrl), await readFile(join(ROOT, 'docs', 'catalog-plugin-readme.md')))) });
    }
  }
  return archives;
}

/** The same files with another identity and one remote server. */
function hosted(variant: string, entries: ArchiveEntry[], url: string, readme: Uint8Array): ArchiveEntry[] {
  const json = (value: unknown) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);
  const changed = entries.map((entry) => {
    if (entry.path === 'README.md') return { path: entry.path, bytes: readme };
    if (!entry.path.endsWith('plugin.json')) return entry;
    const manifest = JSON.parse(Buffer.from(entry.bytes).toString('utf8')) as Record<string, unknown>;
    const next = { ...manifest, ...HOSTED };
    return { path: entry.path, bytes: json(manifest.interface ? { ...next, interface: { ...manifest.interface, ...HOSTED_INTERFACE } } : next) };
  });
  const server = variant === 'claude'
    ? { path: '.mcp.json', bytes: json({ mcpServers: { catalog: { type: 'http', url } } }) }
    : {
        path: 'mcp.json',
        bytes: json({
          $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
          // OpenAI reads the auth type here, although the Agent Plugins 1.0.0 schema has no such field.
          mcpServers: { catalog: { type: 'streamable-http', url, extensions: { 'com.openai': { auth: { type: 'none' } } } } },
        }),
      };
  return [...changed, server].sort((a, b) => compareStrings(a.path, b.path));
}

function publicUrl(value: string): string {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('--mcp-url must be an https:// address without a user name, query or fragment.');
  }
  return url.href;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { values } = parseArgs({ options: { 'mcp-url': { type: 'string' } } });
  const archives = await buildArchives({ mcpUrl: values['mcp-url'] });
  await mkdir(join(ROOT, 'dist'), { recursive: true });
  for (const archive of archives) {
    await writeFile(join(ROOT, 'dist', archive.name), archive.bytes);
    console.log(`${sha256Hex(archive.bytes)}  dist/${archive.name}`);
  }
}
