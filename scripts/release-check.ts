// A release without the publishing: checks versions, builds every artifact twice
// and writes dist/release/ with SHA256SUMS. Uses no network.

import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256Hex } from '../src/scanner/hash.ts';
import { buildNpmPackage } from './build-npm.ts';
import { buildArchives, type Archive } from './package-plugin.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const PLUGIN = 'plugins/developers-became-god';
const json = async (path: string) => JSON.parse(await readFile(join(ROOT, path), 'utf8'));
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run this as "npm run release:check".');

const main = await json('package.json');
// SCANNER_VERSION is not listed here on purpose. It changes only when the scan output changes, so it can differ from the package version.
const versions: Record<string, string> = {};
for (const path of [
  'package.json',
  'package-lock.json',
  `${PLUGIN}/plugin.json`,
  `${PLUGIN}/.claude-plugin/plugin.json`,
  `${PLUGIN}/.codex-plugin/plugin.json`,
])
  versions[path] = (await json(path)).version;
const wrong = Object.entries(versions).filter(([, version]) => version !== main.version);
if (wrong.length > 0)
  throw new Error(
    `These differ from version ${main.version}: ${wrong.map(([path, version]) => `${path} (${version})`).join(', ')}`,
  );
if (main.dependencies || main.optionalDependencies)
  throw new Error('There is a runtime dependency. Add its license notice to the package, then change this check.');

async function build(): Promise<Archive[]> {
  const work = await mkdtemp(join(tmpdir(), 'dbg-release-'));
  try {
    await buildNpmPackage(join(work, 'npm'));
    const [{ filename }] = JSON.parse(
      execFileSync(process.execPath, [npm as string, 'pack', '--json', '--pack-destination', work], {
        cwd: join(work, 'npm'),
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
    return [...(await buildArchives()), { name: filename, bytes: await readFile(join(work, filename)) }];
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

const artifacts = await build();
const again = await build();
artifacts.forEach((artifact, i) => {
  if (!artifact.bytes.equals(again[i].bytes)) throw new Error(`${artifact.name} is different when it is built twice.`);
});

const out = join(ROOT, 'dist', 'release');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const { name, bytes } of artifacts) await writeFile(join(out, name), bytes);
const sums = artifacts.map(({ name, bytes }) => `${sha256Hex(bytes)}  ${name}\n`).join('');
await writeFile(join(out, 'SHA256SUMS'), sums);

const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
console.log(
  `Version ${main.version} at commit ${git('rev-parse', 'HEAD')}${git('status', '--porcelain') ? ', with changes that are not committed' : ''}`,
);
console.log(`${sums}Written to dist/release/. Nothing was published.`);
