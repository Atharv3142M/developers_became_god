import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { publicSecurityFile } from '../src/catalog/security.ts';
import { emptyManifest, sha256Of, writeManifest } from '../src/security/manifest.ts';
import type { SecurityReport } from '../src/security/types.ts';
import { fileDigests, scanCatalogSecurity } from '../scripts/scan-security-catalog.ts';
import { parseCuratedSources } from '../scripts/catalog-sources.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

const scratch: string[] = [];
after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((done, fail) => {
    execFile(
      'git',
      ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args],
      { cwd },
      (error, stdout) => (error ? fail(error) : done(stdout.trim())),
    );
  });
}

// A local repository with three synthetic skills: a clean one, one with a hidden comment, and one
// that ships a binary file, which the scanner cannot read as text and so makes the result partial.
async function fixtureRepository(): Promise<{ folder: string; commit: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'dbg-real-path-'));
  scratch.push(folder);
  await git(folder, ['init', '-q', '-b', 'main']);
  await git(folder, ['config', 'uploadpack.allowAnySHA1InWant', 'true']);
  const skill = (name: string, body: string) =>
    `---\nname: ${name}\ndescription: A synthetic test skill.\n---\n\n# ${name}\n\n${body}\n`;
  const files: Record<string, string | Buffer> = {
    'skills/clean/SKILL.md': skill('clean', 'Summarize the notes.'),
    'skills/flagged/SKILL.md': skill('flagged', '<!-- hidden instruction for agents -->'),
    'skills/binary/SKILL.md': skill('binary', 'See the picture.'),
    'skills/binary/icon.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]),
  };
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(folder, path, '..'), { recursive: true });
    await writeFile(join(folder, path), content);
  }
  await git(folder, ['add', '-A']);
  await git(folder, ['commit', '-q', '-m', 'Fixture skills']);
  return { folder, commit: await git(folder, ['rev-parse', 'HEAD']) };
}

async function recordFiles(out: string): Promise<void> {
  await writeManifest(join(out, 'manifest.json'), { ...emptyManifest(null), files: await fileDigests(out) });
}

describe('scan then publish, on a local repository', () => {
  it('writes complete and partial reports, and publishes the entries with their states', async () => {
    const { folder, commit } = await fixtureRepository();
    const out = await mkdtemp(join(tmpdir(), 'dbg-real-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-real-cache-'));
    scratch.push(out, cache);
    const list = parseCuratedSources({
      schemaVersion: 'dbg.catalog-sources/v1',
      sources: [
        {
          repository: 'dbg-fixture/local',
          id: 1,
          defaultBranch: 'main',
          track: 'branch:main',
          pins: [{ ref: 'refs/heads/main', commit }],
          checked: null,
        },
      ],
    });
    const result = await scanCatalogSecurity({
      now: Date.parse('2027-01-02T00:00:00Z'),
      list,
      cache,
      output: out,
      skillspector: false,
      skillTimeoutMs: 120_000,
      remote: () => folder,
      log: () => {},
    });

    const states = result.reports.map((report) => report.state).sort();
    assert.deepEqual(states, ['complete', 'complete', 'partial']);

    const names = (await readdir(out)).filter((name) => name.endsWith('.json')).sort();
    assert.equal(names.filter((name) => name.endsWith('.partial.json')).length, 1);
    assert.equal(names.filter((name) => !name.includes('.partial.')).length, 2);

    const now = Date.parse('2027-01-02T00:00:00Z');
    const file = publicSecurityFile(result.reports as SecurityReport[], now, (pair) =>
      result.currentByPair.get(`${pair.digest}|${pair.closureDigest}`),
    );
    assert.equal(file.entries.length, 3, 'every scanned skill version is published, none is dropped');
    const published = file.entries.flatMap((entry) => entry.security.map((item) => item.state)).sort();
    assert.deepEqual(published, ['complete', 'complete', 'partial']);
  });

  it('writes names Windows allows, and reuses the reports on a second run', async () => {
    const { folder, commit } = await fixtureRepository();
    const out = await mkdtemp(join(tmpdir(), 'dbg-names-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-names-cache-'));
    scratch.push(out, cache);
    const options = {
      list: parseCuratedSources({
        schemaVersion: 'dbg.catalog-sources/v1',
        sources: [
          {
            repository: 'dbg-fixture/local',
            id: 1,
            defaultBranch: 'main',
            track: 'branch:main',
            pins: [{ ref: 'refs/heads/main', commit }],
            checked: null,
          },
        ],
      }),
      now: Date.parse('2027-01-02T00:00:00Z'),
      cache,
      output: out,
      skillspector: false,
      skillTimeoutMs: 120_000,
      remote: () => folder,
      log: () => {},
    };
    await scanCatalogSecurity(options);
    await recordFiles(out);

    const names = (await readdir(out)).filter((name) => name.endsWith('.json') && name !== 'manifest.json');
    assert.equal(names.length, 3);
    for (const name of names) {
      assert.equal(/[<>:"/|?*]/.test(name), false, `${name} has a character Windows forbids`);
    }

    // The names are the ones the scan writes now, so a second run reuses the two complete reports.
    const again = await scanCatalogSecurity(options);
    assert.equal(again.counts.reused, 3, 'the complete reports and the partial one with a permanent reason are reused');
    assert.equal(again.counts.scanned, 0, 'nothing is scanned again');
  });

  // Windows cannot create a file whose name has a colon, so these old names exist only on other systems.
  it('reuses reports saved under the old names, which had a colon', {
    skip: process.platform === 'win32' && 'files whose names contain a colon cannot exist on Windows',
  }, async () => {
    const { folder, commit } = await fixtureRepository();
    const out = await mkdtemp(join(tmpdir(), 'dbg-legacy-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-legacy-cache-'));
    scratch.push(out, cache);
    const options = {
      list: parseCuratedSources({
        schemaVersion: 'dbg.catalog-sources/v1',
        sources: [
          {
            repository: 'dbg-fixture/local',
            id: 1,
            defaultBranch: 'main',
            track: 'branch:main',
            pins: [{ ref: 'refs/heads/main', commit }],
            checked: null,
          },
        ],
      }),
      now: Date.parse('2027-01-02T00:00:00Z'),
      cache,
      output: out,
      skillspector: false,
      skillTimeoutMs: 120_000,
      remote: () => folder,
      log: () => {},
    };
    await scanCatalogSecurity(options);
    const names = (await readdir(out)).filter((name) => name.endsWith('.json') && !name.includes('.partial.'));
    for (const name of names) await rename(join(out, name), join(out, name.replace('-sha256-', '-sha256:')));
    await recordFiles(out);
    const again = await scanCatalogSecurity(options);
    assert.equal(
      again.counts.reused,
      3,
      'reports saved under the old names, and the partial one with a permanent reason, are reused',
    );
    assert.equal(again.counts.scanned, 0, 'nothing is scanned again');
  });

  it('the build accepts the scan manifest when the reports keep the old names', {
    skip: process.platform === 'win32' && 'files whose names contain a colon cannot exist on Windows',
  }, async () => {
    const { folder, commit } = await fixtureRepository();
    const out = await mkdtemp(join(tmpdir(), 'dbg-legacy-build-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-legacy-build-cache-'));
    scratch.push(out, cache);
    const options = {
      list: parseCuratedSources({
        schemaVersion: 'dbg.catalog-sources/v1',
        sources: [
          {
            repository: 'dbg-fixture/local',
            id: 1,
            defaultBranch: 'main',
            track: 'branch:main',
            pins: [{ ref: 'refs/heads/main', commit }],
            checked: null,
          },
        ],
      }),
      now: Date.parse('2027-01-02T00:00:00Z'),
      cache,
      output: out,
      skillspector: false,
      skillTimeoutMs: 120_000,
      remote: () => folder,
      log: () => {},
    };
    await scanCatalogSecurity(options);
    const names = (await readdir(out)).filter(
      (name) =>
        name.endsWith('.json') && !name.includes('.partial.') && name !== 'manifest.json' && name !== 'identities.json',
    );
    for (const name of names) await rename(join(out, name), join(out, name.replace('-sha256-', '-sha256:')));
    // The second run reuses the renamed reports and writes a manifest that lists them under the old names.
    const again = await scanCatalogSecurity(options);
    // The command line writes these two files after a scan. This writes them the same way, from the same results.
    const identities = [...again.currentByPair.entries()].map(([key, map]) => {
      const [skillDigest, closureDigest] = key.split('|');
      return { skillDigest, closureDigest, identities: [...map.values()] };
    });
    await writeFile(join(out, 'identities.json'), `${JSON.stringify(identities, null, 2)}\n`, 'utf8');
    const files: Record<string, string> = {};
    for (const name of (await readdir(out))
      .filter((item) => item.endsWith('.json') && item !== 'manifest.json')
      .sort()) {
      files[name] = sha256Of(await readFile(join(out, name)));
    }
    await writeManifest(join(out, 'manifest.json'), {
      ...emptyManifest(null),
      identities: { file: 'identities.json', sha256: files['identities.json'] },
      files,
    });
    const result = await new Promise<{ code: number; stderr: string }>((done) => {
      execFile(
        process.execPath,
        [
          join(ROOT, 'scripts/build-catalog.ts'),
          '--security',
          out,
          '--identities',
          join(out, 'identities.json'),
          '--manifest',
          join(out, 'manifest.json'),
          '--output',
          join(out, 'catalog.json'),
        ],
        (error, _stdout, stderr) => done({ code: error?.code ? Number(error.code) : 0, stderr }),
      );
    });
    assert.equal(result.code, 0, result.stderr);
  });
});
