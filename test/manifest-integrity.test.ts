import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { readSecurityReports } from '../scripts/build-catalog.ts';
import { sha256Of } from '../src/security/manifest.ts';

const folders: string[] = [];
after(async () => {
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

async function folderWith(name: string, text: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'dbg-manifest-test-'));
  folders.push(folder);
  await writeFile(join(folder, name), text, 'utf8');
  return folder;
}

describe('the build checks files against the scan manifest', () => {
  it('refuses a file the manifest does not list', async () => {
    const folder = await folderWith('extra.json', '{"schemaVersion":"dbg.security/v1"}');
    await assert.rejects(readSecurityReports([folder], {}), /not listed in the scan manifest/);
  });

  it('refuses a file whose bytes differ from the manifest', async () => {
    const folder = await folderWith('report.json', '{"schemaVersion":"dbg.security/v1"}');
    await assert.rejects(
      readSecurityReports([folder], { 'report.json': sha256Of('something else') }),
      /does not match the scan manifest/,
    );
  });

  it('never checks the manifest itself', async () => {
    const folder = await folderWith('manifest.json', '{"schemaVersion":"dbg.security-manifest/v1"}');
    assert.deepEqual(await readSecurityReports([folder], {}), []);
  });
});
