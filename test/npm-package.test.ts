import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildNpmPackage } from '../scripts/build-npm.ts';

// `npm test` sets this. Going through Node avoids npm.cmd quoting on Windows.
const npm = process.env.npm_execpath;

test('the packed npm package installs offline and runs from node_modules', {
  skip: npm ? false : 'run through npm',
}, async () => {
  const root = await mkdtemp(join(tmpdir(), 'dbg npm-'));
  try {
    const built = join(root, 'built');
    const app = join(root, 'app');
    await mkdir(app);
    await buildNpmPackage(built);
    const run = (args: string[], cwd: string) => execFileSync(process.execPath, args, { cwd, encoding: 'utf8' });
    const packed = JSON.parse(run([npm!, 'pack', '--json', '--pack-destination', root], built)) as Array<{
      filename: string;
      files: Array<{ path: string }>;
    }>;
    const paths = packed[0].files.map((file) => file.path);
    assert.ok(paths.includes('LICENSE') && paths.includes('THIRD_PARTY_NOTICES.md'));
    assert.deepEqual(
      paths.filter(
        (path) =>
          !/^(package\.json|README\.md|LICENSE|THIRD_PARTY_NOTICES\.md|src\/.+\.(js|css|html)|demo\/seed\/.+\.json)$/.test(
            path,
          ),
      ),
      [],
    );

    run(
      [npm!, 'install', '--offline', '--no-audit', '--no-fund', '--prefix', app, join(root, packed[0].filename)],
      app,
    );
    const installed = join(app, 'node_modules', '@atharv3142m', 'developers-became-god');
    const before = (await readdir(installed, { recursive: true })).sort();
    const cli = (...args: string[]) =>
      run([npm!, 'exec', '--offline', '--prefix', app, '--', 'dbg-skills', ...args], app);

    assert.match(cli('--help'), /^Usage: dbg-skills scan/m);
    assert.equal(
      cli('--version'),
      `${(JSON.parse(await readFile(join(installed, 'package.json'), 'utf8')) as { version: string }).version}\n`,
      '--version prints the package version',
    );
    cli('init', '--host', 'claude-code');
    assert.equal(
      (JSON.parse(await readFile(join(app, 'dbg-skills.json'), 'utf8')) as { schemaVersion: string }).schemaVersion,
      'dbg.project/v1',
    );
    cli('registry', 'demo', '--no-serve');
    assert.ok((await readdir(join(app, '.dbg-registry'))).length > 0, 'registry data goes in the current folder');
    assert.deepEqual(
      (await readdir(installed, { recursive: true })).sort(),
      before,
      'nothing is written into the installed package',
    );
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
