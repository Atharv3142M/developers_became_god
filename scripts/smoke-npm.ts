// Installs the packed npm package in an empty folder and uses it the way a
// person would: every documented command, bad networks, broken caches, several
// writers at once and a kill at every step of a change. GitHub is a local
// server with synthetic repositories. No other address is contacted.
//
//   node scripts/smoke-npm.ts                 build the package, then test it
//   node scripts/smoke-npm.ts <file.tgz>      test a package that exists already

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { ScanError } from '../src/scanner/errors.ts';
import { sha256Hex } from '../src/scanner/hash.ts';
import { buildNpmPackage } from './build-npm.ts';

const TOKEN = 'smoke-token-that-must-not-leak';
const REPO = 'fixture/pack';
const OTHER = 'fixture/other';
const DEBUG = '.claude/skills/debug';

/** Loaded into the installed CLI. The shipped files stay as they are. */
const PRELOAD = `
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { writeSync } from 'node:fs';
const real = globalThis.fetch;
globalThis.fetch = (input, init = {}) => {
  const url = new URL(input);
  return real(process.env.SMOKE_SERVER + url.pathname + url.search, { ...init, headers: { ...init.headers, 'x-smoke-origin': url.origin } });
};
const at = Number(process.env.SMOKE_KILL_AT ?? 0);
if (at > 0) {
  const fsp = createRequire(import.meta.url)('node:fs/promises');
  let steps = 0;
  for (const name of ['rename', 'rm', 'rmdir']) {
    const original = fsp[name];
    fsp[name] = (...args) => {
      steps += 1;
      if (steps === at) {
        writeSync(2, 'killed');
        process.kill(process.pid, 'SIGKILL');
        return new Promise(() => undefined);
      }
      return original(...args);
    };
  }
  syncBuiltinESMExports();
}
`;

const skill = (name: string, body: string) =>
  textBytes(`---\nname: ${name}\ndescription: ${name} for the package test.\nlicense: MIT\n---\n\n${body}\n`);
const files = new Map([
  ['skills/debug/SKILL.md', skill('debug', 'Find the cause first. Then use `verify`.\n\nRead [the guide](guide.md).')],
  ['skills/debug/guide.md', textBytes('Version one.\n')],
  ['skills/debug/old.md', textBytes('Only in version one.\n')],
  ['skills/verify/SKILL.md', skill('verify', 'Run the check again.')],
]);
const pack = new FixtureProvider({ id: 9101, fullName: REPO });
const v1 = pack.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
const changed = new Map([
  ...files,
  ['skills/debug/guide.md', textBytes('Version two.\n')],
  ['skills/debug/new.md', textBytes('Only in version two.\n')],
]);
changed.delete('skills/debug/old.md');
const v2 = pack.addCommit({ files: changed, committedAt: '2026-12-02T00:00:00Z', parents: [v1] });
pack.setBranch('main', v1);
const other = new FixtureProvider({ id: 9102, fullName: OTHER });
other.setTag(
  'v1',
  other.addCommit({
    files: new Map([['skills/verify/SKILL.md', skill('verify', 'Another skill with a taken name.')]]),
    committedAt: '2026-12-01T00:00:00Z',
  }),
);

type Fault = 'none' | 'tampered' | 'elsewhere' | 'rate-limited' | 'garbage';
let fault: Fault = 'none';
const origins = new Set<string>();

async function answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const origin = String(request.headers['x-smoke-origin']);
  origins.add(origin);
  const api = origin === 'https://api.github.com';
  assert.equal(request.headers.authorization, api ? `Bearer ${TOKEN}` : undefined, `token sent to ${origin}`);
  const send = (value: unknown) => response.end(JSON.stringify(value));
  if (fault === 'elsewhere') return void response.writeHead(302, { location: 'https://example.invalid/' }).end();
  if (fault === 'rate-limited') return void response.writeHead(429, { 'retry-after': '60' }).end(TOKEN);
  if (fault === 'garbage') return void response.end('<html>');

  const parts = decodeURIComponent(new URL(request.url ?? '', 'http://localhost').pathname)
    .split('/')
    .slice(1);
  if (api) parts.shift(); // "repos"
  const [owner, name, ...rest] = parts;
  const repo = { owner, name };
  const provider = `${owner}/${name}` === OTHER ? other : pack;
  if (!api) {
    const [commit, ...path] = rest;
    const bytes = await provider.readBlob(repo, commit, {
      path: path.join('/'),
      mode: '100644',
      type: 'blob',
      sha: '',
      size: null,
    });
    return void response.end(fault === 'tampered' ? Buffer.from(bytes).fill(0x21) : bytes);
  }
  const info = await provider.getRepository(repo);
  if (rest.length === 0)
    return void send({ id: info.id, full_name: info.fullName, default_branch: 'main', private: false });
  const [, kind, ...tail] = rest;
  if (kind === 'ref') {
    const ref = `refs/${tail.join('/')}`;
    return void send({ ref, object: { type: 'commit', sha: (await provider.resolveRef(repo, ref)).commitSha } });
  }
  // The scanner asks for a tree by its own id, so look for the commit that has it.
  for (const sha of kind === 'commits' ? tail : provider === pack ? [v1, v2] : ['refs/tags/v1']) {
    const commit = await provider.resolveRef(repo, sha);
    if (kind === 'commits')
      return void send({
        sha: commit.commitSha,
        tree: { sha: commit.treeSha },
        committer: { date: commit.committedAt },
      });
    if (commit.treeSha !== tail[0]) continue;
    const tree = await provider.getTree(repo, commit);
    return void send({ sha: tree.treeSha, tree: tree.entries, truncated: false });
  }
  throw new ScanError('not-found', 'No such address.');
}

let serverProblem: unknown = null;
const server = createServer((request, response) => {
  answer(request, response).catch((error: unknown) => {
    if (!(error instanceof ScanError)) serverProblem ??= error;
    response.writeHead(404).end('{}');
  });
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));

const npm = [
  process.env.npm_execpath,
  join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
  join(dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js'),
].find((path) => path?.endsWith('.js') && existsSync(path));
if (!npm) throw new Error('npm was not found next to Node.js.');

const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg smoke é雪-')));
const home = join(base, 'home');
const preload = join(base, 'preload.mjs');
const used = new Set<string>();
let count = 0;

interface Result {
  code: number | null;
  out: string;
  err: string;
}

let cli = '';
/** Runs the installed command in `cwd` and waits for it to end. */
function run(
  cwd: string,
  args: string[],
  extra: { env?: Record<string, string>; input?: string } = {},
): Promise<Result> {
  used.add(args[0]);
  // Only what Node.js needs, so nothing from this machine changes the result.
  const env: Record<string, string> = {
    HOME: home,
    USERPROFILE: home,
    DBG_CACHE_DIR: join(home, 'cache'),
    DBG_TRUST_FILE: join(home, 'trust.json'),
    GITHUB_TOKEN: TOKEN,
    SMOKE_SERVER: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
  for (const name of ['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR'])
    if (process.env[name]) env[name] = process.env[name];
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, cli, ...args], {
      cwd,
      env: { ...env, ...extra.env },
      timeout: 60_000,
    });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (text) => {
      out += text;
    });
    child.stderr.setEncoding('utf8').on('data', (text) => {
      err += text;
    });
    child.on('error', fail);
    child.on('close', (code) => {
      if (`${out}${err}`.includes(TOKEN)) return fail(new Error(`${args[0]} printed the token.`));
      done({ code, out, err });
    });
    child.stdin.on('error', () => undefined).end(extra.input ?? '');
  });
}

async function expect(cwd: string, code: number, ...args: string[]): Promise<Result> {
  const result = await run(cwd, args);
  assert.equal(result.code, code, `dbg-skills ${args.join(' ')}\n${result.out}${result.err}`);
  return result;
}

/** Expects a failure with this error code, as JSON on stderr and nothing on stdout. */
async function refuse(cwd: string, code: string, ...args: string[]): Promise<void> {
  const result = await expect(cwd, 1, ...args, '--json');
  assert.equal(result.out, '');
  const report = JSON.parse(result.err);
  assert.equal(report.schemaVersion, 'dbg.error/v1');
  assert.equal(report.error.code, code, result.err);
}

/** Every file below a folder with its hash. Leaves out dbg-skills' own state. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const item of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(item.parentPath, item.name);
    const name = path.slice(dir.length + 1).replaceAll('\\', '/');
    if (item.isFile() && !name.startsWith('.dbg-skills/')) found[name] = sha256Hex(await readFile(path));
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => (a < b ? -1 : 1)));
}

async function project(from?: string): Promise<string> {
  count += 1;
  const dir = join(base, `project ${count}`);
  if (from) await cp(from, dir, { recursive: true });
  else await mkdir(dir);
  return dir;
}

/**
 * The lock a killed run left names its process. Windows can still answer for that process for a
 * moment after the kill, so a run started at once is refused as busy. That refusal is the
 * fail-closed path, not what this check is about. Wait until the owner is really gone, and fail
 * if it is not gone after 20 seconds. The check itself is not loosened.
 */
async function waitForOwnerGone(dir: string): Promise<void> {
  const lock = join(dir, '.dbg-skills', 'apply.lock');
  if (!existsSync(lock)) return;
  const owner = JSON.parse(await readFile(lock, 'utf8')) as { pid: number; host: string };
  if (owner.host !== hostname()) return;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      process.kill(owner.pid, 0);
    } catch (error) {
      // Only ESRCH means the process is gone. Any other error, such as EPERM, is not proof of that.
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return;
    }
    await new Promise((done) => setTimeout(done, 50));
  }
  throw new Error(`the killed owner ${owner.pid} still answers 20 seconds after the kill`);
}

const text = (dir: string, path: string) => readFile(join(dir, path), 'utf8');
const planFile = (name: string) => join(base, `${name}.json`);

async function check(name: string, work: () => Promise<void>): Promise<void> {
  const start = Date.now();
  fault = 'none';
  try {
    await work();
    if (serverProblem) throw serverProblem;
  } catch (error) {
    console.error(`FAILED  ${name}`);
    throw error;
  }
  console.log(`ok  ${name} (${((Date.now() - start) / 1000).toFixed(1)} s)`);
}

try {
  await mkdir(home);
  await writeFile(preload, PRELOAD);
  const recipe = join(base, 'recipe.json');
  await writeFile(
    recipe,
    JSON.stringify({
      schemaVersion: 'dbg.recipe/v1',
      id: 'smoke',
      reviewedBy: 'smoke',
      source: { repositoryId: 9101 },
      edges: [{ from: 'skills/debug', to: 'skills/verify', type: 'requires', scope: 'same-commit' }],
    }),
  );

  const app = join(base, 'app');
  const installed = join(app, 'node_modules', '@atharv3142m', 'developers-became-god');
  const node = (args: string[], cwd: string) =>
    execFileSync(process.execPath, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  let tarball = process.argv[2] === undefined ? null : resolve(process.argv[2]);
  if (tarball === null) {
    await buildNpmPackage(join(base, 'built'));
    tarball = join(
      base,
      JSON.parse(node([npm, 'pack', '--json', '--pack-destination', base], join(base, 'built')))[0].filename,
    );
  }
  console.log(
    `Package ${sha256Hex(await readFile(tarball))}\nNode.js ${process.version} on ${process.platform} ${process.arch}`,
  );

  await check('installs offline in an empty folder', async () => {
    await mkdir(app);
    node([npm, 'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--prefix', app, tarball], app);
    cli = join(installed, 'src', 'cli.js');
    assert.match(
      node([npm, 'exec', '--offline', '--prefix', app, '--', 'dbg-skills', '--help'], app),
      /^Usage: dbg-skills scan/m,
    );
  });
  const shipped = await snapshot(installed);

  const one = await project();
  const committed = ['dbg-skills.json', 'dbg-skills.lock.json'];

  await check('prints the version of the package', async () => {
    const { version } = JSON.parse(await readFile(join(installed, 'package.json'), 'utf8'));
    assert.equal((await expect(one, 0, '--version')).out, `${version}\n`);
  });

  await check('wrong usage ends with 2', async () => {
    for (const args of [
      [],
      ['nonsense'],
      ['scan'],
      ['plan'],
      ['plan', REPO],
      ['apply'],
      ['list', '--offline'],
      ['plan', '--sync', '--nonsense'],
      ['recommend'],
      ['mcp', 'extra'],
    ])
      await expect(one, 2, ...args);
    assert.deepEqual(await snapshot(one), {});
  });

  await check('reads a repository: scan, license, passport, security', async () => {
    const scan = await expect(one, 0, 'scan', REPO, '--ref', 'main');
    assert.equal(JSON.parse(scan.out).schemaVersion, 'dbg.scan/v1');
    assert.equal((await expect(one, 0, 'scan', REPO, '--ref', 'main')).out, scan.out, 'two scans differ');
    assert.equal(
      JSON.parse((await expect(one, 0, 'license', REPO, '--ref', 'main')).out).schemaVersion,
      'dbg.license/v1',
    );
    assert.equal(
      JSON.parse((await expect(one, 0, 'passport', REPO, '--ref', 'main', '--skill', 'debug', '--json')).out)
        .schemaVersion,
      'dbg.passport/v1',
    );
    const reports = JSON.parse(
      (
        await expect(
          one,
          0,
          'security',
          REPO,
          '--ref',
          'main',
          '--skill',
          'debug',
          '--recipe',
          recipe,
          '--provider',
          'native',
          '--json',
        )
      ).out,
    );
    assert.deepEqual(
      reports.map((item: { schemaVersion: string }) => item.schemaVersion),
      ['dbg.security/v1'],
    );
    // 0 when the optional scanner is on this machine's PATH, 3 when it is not.
    const status = await run(one, ['security', 'status', '--json']);
    assert.equal(status.code, JSON.parse(status.out).state === 'ready' ? 0 : 3, status.out + status.err);
    assert.deepEqual(await snapshot(one), {});
  });

  await check('plans, shows and applies an install', async () => {
    await refuse(one, 'not-found', 'plan', '--sync');
    await expect(one, 0, 'init', '--host', 'claude-code');
    await refuse(one, 'conflict', 'init');
    await expect(one, 3, 'plan', REPO, '--ref', 'main', '--skill', 'debug');
    const before = await snapshot(one);
    await expect(one, 0, 'explain', REPO, '--ref', 'main', '--skill', 'debug', '--recipe', recipe, '--json');
    await expect(
      one,
      0,
      'diff',
      REPO,
      '--from',
      'main',
      '--ref',
      'main',
      '--skill',
      'debug',
      '--recipe',
      recipe,
      '--json',
    );
    const planned = await expect(
      one,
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
      planFile('install'),
      '--json',
    );
    assert.equal(JSON.parse(planned.out).operations.length, 4);
    await expect(one, 0, 'impact', planFile('install'));
    assert.deepEqual(await snapshot(one), before, 'planning changed the project');
    await expect(one, 0, 'apply', planFile('install'), '--offline');
    for (const command of ['list', 'check', 'doctor', 'verify', 'import']) {
      const result = await expect(one, 0, command, '--json');
      assert.ok(typeof JSON.parse(result.out) === 'object');
    }
    assert.equal(await text(one, `${DEBUG}/guide.md`), 'Version one.\n');
  });

  await check('a second install of the same skill changes nothing, and an old plan is refused', async () => {
    const before = await snapshot(one);
    const again = await expect(one, 0, 'plan', REPO, '--ref', 'main', '--skill', 'debug', '--json');
    assert.equal(JSON.parse(again.out).status, 'no-changes');
    await refuse(one, 'conflict', 'apply', planFile('install'));
    assert.deepEqual(await snapshot(one), before);
  });

  await check('a skill whose name is taken is blocked', async () => {
    const plan = await expect(one, 3, 'plan', OTHER, '--ref', 'v1', '--skill', 'verify', '--json');
    assert.ok(JSON.parse(plan.out).blockers.some((item: { code: string }) => item.code === 'name-clash'));
  });

  await check('an altered plan or lock is refused', async () => {
    const plan = JSON.parse(await readFile(planFile('install'), 'utf8'));
    plan.lock.files[0].path = '../../escape.md';
    await writeFile(planFile('altered'), JSON.stringify(plan));
    const target = await project();
    await expect(target, 0, 'init', '--host', 'claude-code');
    await refuse(target, 'integrity', 'apply', planFile('altered'));
    await writeFile(
      join(target, committed[1]),
      (await text(one, committed[1])).replace('"debug/guide.md"', '"../../escape.md"'),
    );
    const before = await snapshot(target);
    await refuse(target, 'invalid-input', 'restore');
    assert.deepEqual(await snapshot(target), before);
  });

  await check('restores the same bytes on another machine, and copes with a missing or damaged cache', async () => {
    const two = await project();
    for (const file of committed) await writeFile(join(two, file), await text(one, file));
    const before = await snapshot(two);
    const cache = join(base, 'second cache');
    const restore = async (...args: string[]) =>
      run(two, ['restore', '--json', ...args], { env: { DBG_CACHE_DIR: cache } });
    assert.equal(JSON.parse((await restore('--offline')).err).error.code, 'not-found');
    fault = 'tampered';
    assert.equal(JSON.parse((await restore()).err).error.code, 'integrity');
    assert.deepEqual(await snapshot(two), before, 'a refused restore left files behind');
    fault = 'none';
    pack.setBranch('main', v2); // The lock names a commit, so this must not matter.
    assert.equal((await restore()).code, 0);
    assert.deepEqual(await snapshot(two), await snapshot(one));
    await rm(join(two, DEBUG), { recursive: true });
    for (const name of await readdir(cache)) await writeFile(join(cache, name), 'damaged');
    assert.equal(JSON.parse((await restore('--offline')).err).error.code, 'not-found');
    assert.equal((await restore()).code, 0, 'a damaged cache is filled again');
    await rm(join(two, DEBUG), { recursive: true });
    assert.equal((await restore('--offline')).code, 0);
    assert.deepEqual(await snapshot(two), await snapshot(one));
  });

  await check('bad answers from the network stop a command cleanly', async () => {
    const before = await snapshot(one);
    for (const [kind, code] of [
      ['elsewhere', 'provider-error'],
      ['rate-limited', 'rate-limited'],
      ['garbage', 'provider-error'],
    ] as const) {
      fault = kind;
      await refuse(one, code, 'check');
      await refuse(one, code, 'plan', '--update', REPO);
    }
    assert.deepEqual(await snapshot(one), before);
  });

  const old = await snapshot(one);
  const start = await project(one);
  await check('previews an update, applies it, and undoes it both ways', async () => {
    await expect(one, 3, 'check');
    await expect(one, 0, 'plan', '--update', REPO, '--output', planFile('update'));
    await expect(one, 0, 'impact', planFile('update'));
    assert.deepEqual(await snapshot(one), old);
    await expect(one, 0, 'apply', planFile('update'));
    assert.equal(await text(one, `${DEBUG}/guide.md`), 'Version two.\n');
    const next = await snapshot(one);
    await expect(one, 0, 'revert', '--dry-run');
    assert.deepEqual(await snapshot(one), next);
    await expect(one, 0, 'revert');
    assert.deepEqual(await snapshot(one), old);
    await expect(one, 0, 'revert');
    assert.deepEqual(await snapshot(one), next);
  });
  const next = await snapshot(one);

  await check('keeps files that the user edited', async () => {
    const mine = await project(start);
    await writeFile(join(mine, DEBUG, 'guide.md'), 'Mine.\n');
    await writeFile(join(mine, DEBUG, 'my-notes.md'), 'Also mine.\n');
    await expect(mine, 3, 'plan', '--update', REPO);
    await refuse(mine, 'conflict', 'apply', planFile('update'));
    await expect(mine, 3, 'restore');
    await expect(mine, 3, 'verify');
    await expect(mine, 0, 'plan', '--remove', 'debug', '--output', planFile('remove-edited'));
    await expect(mine, 0, 'apply', planFile('remove-edited'));
    const left = Object.keys(await snapshot(mine)).filter((path) => path.startsWith('.claude/'));
    assert.deepEqual(left, [`${DEBUG}/guide.md`, `${DEBUG}/my-notes.md`]);
    assert.equal(await text(mine, `${DEBUG}/guide.md`), 'Mine.\n');
  });

  await check('several writers at once: one applies, the others are refused', async () => {
    const shared = await project(start);
    const results = await Promise.all([1, 2, 3, 4].map(() => run(shared, ['apply', planFile('update'), '--json'])));
    assert.equal(results.filter((item) => item.code === 0).length, 1, JSON.stringify(results));
    for (const item of results)
      if (item.code !== 0) assert.equal(JSON.parse(item.err).error.code, 'conflict', item.err);
    assert.deepEqual(await snapshot(shared), next);
  });

  // Steps 1 to 4 save the new bytes, 5 is the journal, and the project's own files follow.
  const halfway = await project(start);
  assert.equal((await run(halfway, ['apply', planFile('update')], { env: { SMOKE_KILL_AT: '9' } })).err, 'killed');
  const halfwayState = await snapshot(halfway);
  assert.ok(
    ![old, next].some((state) => JSON.stringify(state) === JSON.stringify(halfwayState)),
    'step 9 is not halfway any more',
  );
  for (const [what, args, origin, states] of [
    ['an update', ['apply', planFile('update')], start, 2],
    ['an undo', ['revert'], one, 2],
    ['a recovery', ['recover'], halfway, 1],
  ] as const) {
    await check(`${what} that is killed at any step ends in the old or the new state`, async () => {
      const seen = new Set<string>();
      const attempt = async (at: number): Promise<boolean> => {
        const crashed = await project(origin);
        await waitForOwnerGone(crashed);
        const result = await run(crashed, [...args], { env: { SMOKE_KILL_AT: String(at) } });
        if (result.code === 0) return false;
        assert.equal(result.err, 'killed', `step ${at}`);
        // The killed run left its lock in this folder. Wait for its owner before any follow-up call.
        await waitForOwnerGone(crashed);
        // Killed while it replaced the lock file of a dead process. The message names
        // that file and points to the recovery steps, which cover it.
        const takeover = join(crashed, '.dbg-skills', 'apply.lock.takeover');
        if (existsSync(takeover)) {
          const busy = await expect(crashed, 1, 'recover');
          assert.ok(busy.err.includes(takeover), busy.err);
          assert.ok(busy.err.includes('Stale lock recovery'), busy.err);
          assert.ok(!busy.err.includes('and try again'), busy.err);
          await rm(takeover);
        }
        await expect(crashed, 0, 'recover');
        const now = JSON.stringify(await snapshot(crashed));
        assert.ok(now === JSON.stringify(old) || now === JSON.stringify(next), `step ${at} left a mix:\n${now}`);
        seen.add(now);
        await expect(crashed, 0, 'verify');
        return true;
      };
      // Each attempt has its own copy of the project, so four can run at once.
      let steps = 0;
      for (let first = 1; ; first += 4) {
        const killed = await Promise.all([0, 1, 2, 3].map((i) => attempt(first + i)));
        steps += killed.filter(Boolean).length;
        if (killed.includes(false)) break;
      }
      assert.equal(seen.size, states, `${steps} steps ended in ${seen.size} different states`);
      console.log(`    ${steps} steps`);
    });
  }

  await check('removes everything it installed', async () => {
    await expect(one, 0, 'plan', '--remove', 'debug', '--output', planFile('remove'));
    await expect(one, 0, 'apply', planFile('remove'));
    assert.deepEqual(Object.keys(await snapshot(one)), committed);
  });

  await check('local catalog, recommendations, trust and MCP', async () => {
    await expect(one, 0, 'registry', 'demo', '--no-serve');
    await expect(one, 0, 'recommend', 'find the cause of a failing test', '--json');
    await expect(one, 0, 'trust', 'status');
    const ask = (id: number, method: string, params: object) =>
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
    const input =
      ask(1, 'initialize', {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'smoke', version: '1' },
      }) + ask(2, 'tools/list', {});
    const reply = await run(one, ['mcp'], { input });
    assert.equal(reply.code, 0, reply.err);
    const lines = reply.out
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(lines.find((line) => line.id === 2).result.tools.length > 0);
  });

  await check('covers every documented command, and leaves the package and the home folder alone', async () => {
    const help = (await expect(one, 0, '--help')).out;
    const documented = [
      ...help.matchAll(/^ {2}([a-z]+)(?= |$)/gm),
      ...help.matchAll(/^Usage: dbg-skills ([a-z]+)/gm),
    ].map((match) => match[1]);
    assert.ok(documented.length > 15, documented.join());
    assert.deepEqual(
      documented.filter((command) => !used.has(command)),
      [],
    );
    assert.deepEqual(await snapshot(installed), shipped);
    assert.deepEqual(
      (await readdir(home)).filter((name) => name !== 'cache'),
      [],
    );
    assert.deepEqual([...origins].sort(), ['https://api.github.com', 'https://raw.githubusercontent.com']);
  });
  console.log('The package works here. Whether a host loads an installed skill is a separate check.');
} finally {
  server.close();
  await rm(base, { recursive: true, force: true, maxRetries: 5 });
}
