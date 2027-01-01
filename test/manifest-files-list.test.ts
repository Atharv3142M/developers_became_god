import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkManifestFiles, MANIFEST_SCHEMA, sha256Of } from '../src/security/manifest.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const GOOD = `sha256:${'a'.repeat(64)}`;
const scratch: string[] = [];

after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

describe('the manifest file list is checked before any file is read', () => {
  it('accepts plain names with a valid SHA-256', () => {
    assert.deepEqual(checkManifestFiles({ 'dbg-static-closure.json': GOOD }), { 'dbg-static-closure.json': GOOD });
  });

  it('refuses a missing, empty or non-object list', () => {
    for (const bad of [undefined, null, 'list', [], {}, [GOOD]]) {
      assert.throws(() => checkManifestFiles(bad), /no valid list of files/, `shape ${JSON.stringify(bad)}`);
    }
  });

  it('refuses a name with a path part, a parent reference or a drive', () => {
    for (const name of [
      'sub/report.json',
      'sub\\report.json',
      '../report.json',
      '/etc/report.json',
      'C:report.json',
      '',
    ]) {
      assert.throws(
        () => checkManifestFiles({ [name]: GOOD }),
        /no valid list of files/,
        `name ${JSON.stringify(name)}`,
      );
    }
  });

  it('refuses a hash that is not a SHA-256 of lowercase hex', () => {
    for (const sha of ['md5:' + 'a'.repeat(32), `sha256:${'A'.repeat(64)}`, `sha256:${'a'.repeat(63)}`, 5, null]) {
      assert.throws(() => checkManifestFiles({ 'report.json': sha }), /no valid list of files/, `hash ${String(sha)}`);
    }
  });

  it('the build refuses a manifest with no file list, before it reads the reports', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'dbg-files-list-'));
    scratch.push(folder);
    const reports = join(folder, 'reports');
    await mkdir(reports);
    await writeFile(join(reports, 'not-read.json'), '{}');
    const identities = join(folder, 'identities.json');
    await writeFile(identities, '[]');
    const manifest = join(folder, 'manifest.json');
    await writeFile(
      manifest,
      JSON.stringify({
        schemaVersion: MANIFEST_SCHEMA,
        snapshot: null,
        jobs: {},
        identities: {
          file: 'identities.json',
          sha256: sha256Of(await import('node:fs/promises').then((m) => m.readFile(identities))),
        },
      }),
    );
    const code = await new Promise<{ code: number; stderr: string }>((done) => {
      execFile(
        process.execPath,
        [
          join(ROOT, 'scripts/build-catalog.ts'),
          '--security',
          reports,
          '--identities',
          identities,
          '--manifest',
          manifest,
          '--output',
          join(folder, 'out.json'),
        ],
        (error, _out, stderr) => done({ code: error?.code ? Number(error.code) : 0, stderr }),
      );
    });
    assert.notEqual(code.code, 0);
    assert.match(code.stderr, /no valid list of files/);
  });
  it('accepts only the old colon name of a report from a known provider', () => {
    const hex = 'a'.repeat(64);
    assert.deepEqual(
      checkManifestFiles({ [`dbg-static-sha256:${hex}.json`]: GOOD, [`skillspector-sha256:${hex}.json`]: GOOD }),
      {
        [`dbg-static-sha256:${hex}.json`]: GOOD,
        [`skillspector-sha256:${hex}.json`]: GOOD,
      },
    );
    for (const name of [
      `other-sha256:${hex}.json`,
      `dbg-static:${hex}.json`,
      `dbg-static-sha256:${'A'.repeat(64)}.json`,
      `dbg-static-sha256:${hex}.partial.json`,
      `dbg-static-sha256:${hex}.txt`,
      'C:report.json',
    ]) {
      assert.throws(() => checkManifestFiles({ [name]: GOOD }), /no valid list of files/, `name ${name}`);
    }
  });
});
