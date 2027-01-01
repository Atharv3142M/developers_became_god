// Upgrade and rollback between the published packages and the current build, offline.
// It installs each package globally into one folder, the way a person does, and runs the
// documented steps: rc.1 to 1.0.0, 1.0.0 to the current build, and rolling back to rc.1.
// GitHub is a local server with synthetic repositories (scripts/support/fake-github.ts).
// Each published tarball must match its pinned SHA-256 below, so a swapped file fails here.
//
//   node scripts/upgrade-check.ts --rc1 <file.tgz> --v1 <file.tgz> --current <file.tgz>

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sha256Hex } from '../src/scanner/hash.ts';
import { REPO, startFakeGitHub } from './support/fake-github.ts';

/** SHA-256 of the published tarballs, recorded when each release was made. */
const PINS = {
  rc1: '057e723e23f6ef12a068c5f8bb92b5a48177cceb627c28f741653f19c548e2c4',
  v1: 'ca9a60cc547299713e21182d4971fb333e19bae1aaa12bbe6533b8d9558acf66',
} as const;

const TOKEN = 'upgrade-token-that-must-not-leak';
const PACKAGE_NAME = '@atharv3142m/developers-became-god';

/** Loaded into the installed CLI, the same way as in the npm smoke test. */
const PRELOAD = `
const real = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url = new URL(input);
  return real(process.env.SMOKE_SERVER + url.pathname + url.search, { ...init, headers: { ...init.headers, 'x-smoke-origin': url.origin } });
};
`;

function arg(name: string): string {
  const index = process.argv.indexOf(name);
  assert.ok(index > 0 && process.argv[index + 1], `missing ${name} <file.tgz>`);
  return resolve(process.argv[index + 1] as string);
}

const tarballs = { rc1: arg('--rc1'), v1: arg('--v1'), current: arg('--current') };
for (const key of ['rc1', 'v1'] as const) {
  const actual = sha256Hex(await readFile(tarballs[key]));
  assert.equal(actual, PINS[key], `${key} tarball does not match its pinned SHA-256`);
}

const npm = [
  process.env.npm_execpath,
  join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
  join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
].find((path) => path?.endsWith('.js') && existsSync(path));
assert.ok(npm, 'npm is not found next to node');
const npmCli: string = npm;

const fake = await startFakeGitHub(TOKEN);
const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-upgrade-')));
const home = join(base, 'home');
const prefix = join(base, 'global');
const npmCache = join(base, 'npm-cache');
const project = join(base, 'project');
const preload = join(base, 'preload.mjs');
await mkdir(home);
await mkdir(prefix);
await mkdir(npmCache);
await mkdir(project);
await writeFile(preload, PRELOAD);
const say = (text: string) => process.stdout.write(`${text}\n`);

/** The folder npm links global commands into on this system. */
const binDir = () => (process.platform === 'win32' ? prefix : join(prefix, 'bin'));

/** Where npm put the package, read from the installed copy, not from this script. */
function installedPackage(): { root: string; bin: string } {
  const root = join(
    prefix,
    process.platform === 'win32' ? 'node_modules' : join('lib', 'node_modules'),
    ...PACKAGE_NAME.split('/'),
  );
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { bin: Record<string, string> };
  assert.ok(manifest.bin['dbg-skills'], 'the installed package has no dbg-skills command');
  return { root, bin: join(binDir(), process.platform === 'win32' ? 'dbg-skills.cmd' : 'dbg-skills') };
}

/**
 * Installs one release the way the docs say: npm install --global ./<file>.tgz.
 * npm's global prefix and cache are set to throwaway folders, so the machine's own global install is not touched.
 */
function install(tarball: string): void {
  execFileSync(process.execPath, [npmCli, 'install', '--global', `./${basename(tarball)}`], {
    cwd: dirname(tarball),
    stdio: 'pipe',
    env: {
      ...process.env,
      npm_config_prefix: prefix,
      npm_config_cache: npmCache,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    },
  });
  const linked = installedPackage().bin;
  assert.ok(existsSync(linked), `npm did not link ${linked}`);
  say(`installed ${basename(tarball)} globally; linked dbg-skills`);
}

/** Runs the globally linked dbg-skills command in the project. Returns the exit code and what it printed. */
function run(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    DBG_CACHE_DIR: join(home, 'cache'),
    DBG_TRUST_FILE: join(home, 'trust.json'),
    GITHUB_TOKEN: TOKEN,
    SMOKE_SERVER: fake.url,
    NODE_OPTIONS: `--import ${pathToFileURL(preload).href}`,
  };
  for (const name of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR'])
    if (process.env[name]) env[name] = process.env[name];
  return new Promise((done, fail) => {
    const child = spawn(installedPackage().bin, [...args, '--project', project], {
      cwd: project,
      env,
      timeout: 120_000,
      shell: process.platform === 'win32',
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => (out += chunk));
    child.stderr.on('data', (chunk) => (err += chunk));
    child.on('error', fail);
    child.on('close', (code) => done({ code: code ?? -1, out, err }));
  });
}

/** Commands that change the project when they succeed. Everything else must leave it alone. */
const CHANGES = new Set(['init', 'apply', 'revert']);
// restore may change nothing when the files already match the lock, so it is not in this set.

/** Every file under the project with its hash: the lock, the journal, the lock's files and the config. */
async function snapshot(dir: string): Promise<string> {
  const names = (await readdir(dir, { recursive: true })).sort();
  const lines: string[] = [];
  for (const name of names) {
    const path = join(dir, name);
    if ((await stat(path)).isFile()) lines.push(`${name} ${sha256Hex(await readFile(path))}`);
  }
  return lines.join('\n');
}

/** Runs one command, checks its exit code, and checks that the project changed only when it should. */
async function expect(code: number, ...args: string[]): Promise<string> {
  const before = await snapshot(project);
  const result = await run(args);
  const after = await snapshot(project);
  const mustChange = result.code === 0 && CHANGES.has(args[0] ?? '');
  assert.equal(
    before !== after,
    mustChange,
    `dbg-skills ${args[0]} ${mustChange ? 'must change' : 'must not change'} the project`,
  );
  say(`$ dbg-skills ${args.join(' ')} -> exit ${result.code}`);
  assert.equal(result.code, code, `dbg-skills ${args.join(' ')}\n${result.out}${result.err}`);
  return result.out + result.err;
}

const planFile = (name: string) => join(base, `${name}.json`);
// debug mentions verify, so a reviewed recipe says that it requires it.
const recipe = join(base, 'recipe.json');

try {
  await writeFile(
    recipe,
    JSON.stringify({
      schemaVersion: 'dbg.recipe/v1',
      id: 'upgrade',
      reviewedBy: 'upgrade-check',
      source: { repositoryId: 9101 },
      edges: [{ from: 'skills/debug', to: 'skills/verify', type: 'requires', scope: 'same-commit' }],
    }),
  );

  say('A. rc.1 installs, and a project gets the skill.');
  install(tarballs.rc1);
  await expect(0, 'init');
  await expect(0, 'plan', REPO, '--ref', 'main', '--skill', 'debug', '--recipe', recipe, '--output', planFile('rc1'));
  await expect(0, 'apply', planFile('rc1'), '--offline');
  await expect(0, 'verify');
  // Made with rc.1 and kept, so 1.0.0 can refuse it later.
  await expect(0, 'plan', REPO, '--ref', 'main', '--skill', 'verify', '--output', planFile('rc1-unused'));

  say('\nB. Upgrade to 1.0.0. The rc.1 lock loads unchanged, and an rc.1 plan is refused.');
  install(tarballs.v1);
  await expect(0, 'verify');
  const refused = await expect(1, 'apply', planFile('rc1-unused'), '--offline');
  assert.match(refused, /no security field/, 'an rc.1 plan is refused with the documented message');
  await expect(0, 'plan', REPO, '--ref', 'main', '--skill', 'verify', '--output', planFile('v1'));
  await expect(0, 'apply', planFile('v1'), '--offline');
  await expect(0, 'verify');
  await expect(0, 'list');
  // Made with 1.0.0 on this project. The revert below changes the project, so rc.1 must refuse it.
  await expect(0, 'plan', REPO, '--ref', 'main', '--skill', 'verify', '--output', planFile('v1-stale'));

  say('\nC. Roll back to rc.1 with 1.0.0 first. rc.1 reads the lock and refuses a plan made by 1.0.0.');
  await expect(0, 'revert');
  await expect(0, 'verify');
  install(tarballs.rc1);
  await expect(0, 'verify');
  await expect(0, 'list');
  await expect(0, 'restore', '--offline');
  const stale = await expect(1, 'apply', planFile('v1-stale'), '--offline');
  assert.match(
    stale,
    /The project changed after this plan was made\. Nothing was applied\./,
    'rc.1 refuses a plan made by 1.0.0',
  );

  say('\nD. Upgrade to the current build. It reads the rc.1 lock too, and its own plans apply.');
  install(tarballs.current);
  await expect(0, 'verify');
  await expect(
    0,
    'plan',
    REPO,
    '--ref',
    'main',
    '--skill',
    'debug',
    '--recipe',
    recipe,
    '--output',
    planFile('current'),
  );
  await expect(0, 'apply', planFile('current'), '--offline');
  await expect(0, 'verify');
  await expect(0, 'doctor');

  say('\nAll upgrade and rollback steps gave the results the docs describe.');
} finally {
  fake.close();
  await rm(base, { recursive: true, force: true, maxRetries: 5 });
}
