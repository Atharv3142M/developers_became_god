import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { identityOf } from '../src/catalog/security.ts';
import { MANIFEST_SCHEMA, sha256Of } from '../src/security/manifest.ts';
import type { SecurityReport } from '../src/security/types.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DIGEST = `sha256:${'d'.repeat(64)}`;
const CLOSURE = `sha256:${'c'.repeat(64)}`;
const scratch: string[] = [];

after(async () => {
  await Promise.all(scratch.map((folder) => rm(folder, { recursive: true, force: true })));
});

// A complete native report with synthetic values only. It is never read from an upstream repository.
function report(): SecurityReport {
  return {
    id: 'rpt-guard',
    schemaVersion: 'dbg.security/v1',
    provider: {
      name: 'dbg-static',
      version: '1.0.0',
      rules: '1',
      config: `sha256:${'e'.repeat(64)}`,
      usedModel: false,
    },
    subject: {
      source: 'github:1',
      alias: 'o/r',
      commit: 'c'.repeat(40),
      skill: 'github:1:skills/x',
      skillDigest: DIGEST,
      closureDigest: CLOSURE,
    },
    scope: { files: 1, analyzed: 1 },
    state: 'complete',
    reasons: [],
    findings: [],
    suppressed: [],
    upstream: null,
    time: {
      startedAt: '2027-01-01T00:00:00.000Z',
      finishedAt: '2027-01-01T00:00:00.000Z',
      expiresAt: '2027-02-01T00:00:00.000Z',
    },
    policy: { version: 1, decision: 'no-blocking-findings', reasons: [] },
    advisories: { state: 'not-checked', mode: null, snapshot: null },
  } as unknown as SecurityReport;
}

function runBuild(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((done) => {
    execFile(process.execPath, [join(ROOT, 'scripts/build-catalog.ts'), ...args], (error, _out, stderr) => {
      done({ code: error?.code ? Number(error.code) : 0, stderr });
    });
  });
}

async function setup(identityOverride?: (identity: ReturnType<typeof identityOf>) => object) {
  const folder = await mkdtemp(join(tmpdir(), 'dbg-guard-'));
  scratch.push(folder);
  const item = report();
  const identity = identityOf(item);
  const reports = join(folder, 'reports');
  await mkdir(reports);
  await writeFile(join(reports, 'dbg-static-closure.json'), JSON.stringify(item));
  const record = [
    {
      skillDigest: DIGEST,
      closureDigest: CLOSURE,
      identities: [identityOverride ? { ...identity, ...identityOverride(identity) } : identity],
    },
  ];
  const identities = join(folder, 'identities.json');
  await writeFile(identities, JSON.stringify(record));
  // The scan writes a manifest that lists every report and the identities file. The build checks them against it.
  const manifest = join(folder, 'manifest.json');
  const reportFile = join(reports, 'dbg-static-closure.json');
  await writeFile(
    manifest,
    JSON.stringify({
      schemaVersion: MANIFEST_SCHEMA,
      snapshot: null,
      jobs: {},
      identities: { file: 'identities.json', sha256: sha256Of(await readFile(identities)) },
      files: { 'dbg-static-closure.json': sha256Of(await readFile(reportFile)) },
    }),
  );
  return { folder, reports, identities, manifest, output: join(folder, 'catalog.json') };
}

describe('build refuses security reports that are all out of date', () => {
  it('publishes when a report matches the current identity', async () => {
    const { reports, identities, manifest, output } = await setup();
    const result = await runBuild([
      '--security',
      reports,
      '--identities',
      identities,
      '--manifest',
      manifest,
      '--output',
      output,
    ]);
    assert.equal(result.code, 0, result.stderr);
  });

  it('refuses when every report is out of date, unless the owner allows it', async () => {
    const { reports, identities, manifest, output } = await setup(() => ({ config: `sha256:${'f'.repeat(64)}` }));
    const refused = await runBuild([
      '--security',
      reports,
      '--identities',
      identities,
      '--manifest',
      manifest,
      '--output',
      output,
    ]);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /out of date/);

    const allowed = await runBuild([
      '--security',
      reports,
      '--identities',
      identities,
      '--manifest',
      manifest,
      '--output',
      output,
      '--allow-all-outdated',
    ]);
    assert.equal(allowed.code, 0, allowed.stderr);
  });
});
