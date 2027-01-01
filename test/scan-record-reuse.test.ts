import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { emptyManifest, writeManifest } from '../src/security/manifest.ts';
import { fileDigests, listedSkills, scanCatalogSecurity } from '../scripts/scan-security-catalog.ts';
import { parseCuratedSources } from '../scripts/catalog-sources.ts';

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

describe('the catalog list', () => {
  it('refuses an empty list, which would scan nothing and report success', () => {
    assert.throws(() => listedSkills([]), /lists no skills/);
    assert.throws(() => listedSkills(undefined), /lists no skills/);
  });

  it('refuses a duplicate id, and an entry with no id', () => {
    assert.throws(
      () =>
        listedSkills([
          { id: 'github:1:a', digest: null },
          { id: 'github:1:a', digest: null },
        ]),
      /twice/,
    );
    assert.throws(() => listedSkills([{ digest: null }]), /no skill id/);
  });

  it('keeps every id with its digest, or null', () => {
    const listed = listedSkills([
      { id: 'github:1:a', digest: 'sha256:x' },
      { id: 'github:1:b', digest: null },
    ]);
    assert.equal(listed.get('github:1:a'), 'sha256:x');
    assert.equal(listed.get('github:1:b'), null);
  });
});

describe('reuse only with the bytes the last run recorded', () => {
  async function scanned(): Promise<{ out: string; options: Parameters<typeof scanCatalogSecurity>[0] }> {
    const { folder, commit } = await fixtureRepository();
    const out = await mkdtemp(join(tmpdir(), 'dbg-record-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-record-cache-'));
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
    await writeManifest(join(out, 'manifest.json'), { ...emptyManifest(null), files: await fileDigests(out) });
    return { out, options };
  }

  it('reuses nothing when the last run left no record', async () => {
    const { out, options } = await scanned();
    await writeManifest(join(out, 'manifest.json'), { ...emptyManifest(null) });
    const again = await scanCatalogSecurity(options);
    assert.equal(again.counts.reused, 0, 'a report without a recorded digest is never reused');
  });

  it('scans again a report whose bytes changed since the run recorded them', async () => {
    const { out, options } = await scanned();
    const complete = (await readdirNames(out)).find(
      (name) => name.startsWith('dbg-static-sha256-') && !name.includes('.partial.'),
    );
    assert.ok(complete, 'the fixture has a complete report');
    const text = await readFile(join(out, complete), 'utf8');
    await writeFile(join(out, complete), `${text}\n`, 'utf8');
    const again = await scanCatalogSecurity(options);
    assert.equal(again.counts.scanned >= 1, true, 'the changed report is scanned again');
  });

  it('reuses the records the last run wrote, when nothing changed', async () => {
    const { options } = await scanned();
    const again = await scanCatalogSecurity(options);
    assert.equal(again.counts.reused, 3, 'complete and permanent partial reports are reused');
    assert.equal(again.counts.scanned, 0);
  });
});

describe('a listed skill the pin does not have', () => {
  it('is recorded with a fixed reason, not dropped', async () => {
    const { folder, commit } = await fixtureRepository();
    const out = await mkdtemp(join(tmpdir(), 'dbg-missing-out-'));
    const cache = await mkdtemp(join(tmpdir(), 'dbg-missing-cache-'));
    scratch.push(out, cache);
    const result = await scanCatalogSecurity({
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
      listed: new Map<string, string | null>([['github:1:skills/ghost', `sha256:${'a'.repeat(64)}`]]),
    });
    const missing = result.notScanned.filter((item) => item.skill === 'github:1:skills/ghost');
    assert.equal(missing.length, 1, 'the missing listed skill is recorded once');
    assert.match(missing[0].reason, /does not have it/);
  });
});

async function readdirNames(folder: string): Promise<string[]> {
  return readdir(folder);
}
