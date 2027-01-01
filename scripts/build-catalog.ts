// Builds the public catalog snapshot (`dbg.catalog/v1`) from a registry. Offline.
//
//   node scripts/build-catalog.ts [--data <registry>] [--output <file>] [--security <file or folder>]... [--identities <identities.json>] [--security-public <file>] [--as-of <time>]
//
// Without --data it uses the bundled demo seed. A snapshot that fails its check
// is not written, and the last good file stays where it is. docs/catalog.md has
// the details.

import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { exportCatalog, type ExportOptions } from '../src/catalog/export.ts';
import {
  attachSecurity,
  currentForRecords,
  identityOf,
  parseCurrentRecords,
  parseSecurityReport,
  sameIdentity,
} from '../src/catalog/security.ts';
import type { Catalog } from '../src/catalog/types.ts';
import { checkManifestFiles, sha256Of } from '../src/security/manifest.ts';
import { writeCatalog } from '../src/catalog/validate.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { Registry } from '../src/registry/store.ts';
import { ScanError, toSafeError } from '../src/scanner/errors.ts';
import { compareStrings } from '../src/scanner/hash.ts';
import { SECURITY_SCHEMA_VERSION, type SecurityReport } from '../src/security/types.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

/** The snapshot of the bundled seed, without anything else. */
export async function seedCatalog(options: ExportOptions = {}): Promise<Catalog> {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-catalog-'));
  try {
    const registry = await Registry.open(dir, { write: true });
    try {
      await ingestSeed(registry, SEED_MANIFEST);
      return exportCatalog(registry, options);
    } finally {
      await registry.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Reads report files, and every .json file directly in a folder. */
/** The file hashes in the scan's manifest. A file that is not listed, or whose bytes differ, is refused. */
export type ExpectedFiles = Record<string, string>;

export async function readSecurityReports(paths: string[], expected?: ExpectedFiles): Promise<SecurityReport[]> {
  const reports: SecurityReport[] = [];
  for (const path of paths) {
    const files = (await stat(path)).isDirectory()
      ? (await readdir(path))
          .filter((name) => name.endsWith('.json'))
          .sort(compareStrings)
          .map((name) => join(path, name))
      : [path];
    for (const file of files) {
      const bytes = await readFile(file);
      if (expected !== undefined && basename(file) !== 'manifest.json') {
        const name = basename(file);
        if (expected[name] === undefined)
          throw new ScanError('invalid-input', `${name} is not listed in the scan manifest.`);
        if (sha256Of(bytes) !== expected[name])
          throw new ScanError(
            'invalid-input',
            `${name} does not match the scan manifest. It was changed after the scan.`,
          );
      }
      let value: unknown;
      try {
        value = JSON.parse(bytes.toString('utf8'));
      } catch {
        throw new ScanError('invalid-input', `Could not read the security report ${file}.`);
      }
      // The scan also writes other files to its folder: unfinished.json (another schema) and identities.json (an array). Only reports are read.
      if (
        Array.isArray(value) ||
        (typeof value === 'object' &&
          value !== null &&
          'schemaVersion' in value &&
          value.schemaVersion !== SECURITY_SCHEMA_VERSION)
      )
        continue;
      reports.push(parseSecurityReport(value));
    }
  }
  return reports;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      data: { type: 'string' },
      output: { type: 'string' },
      security: { type: 'string', multiple: true },
      identities: { type: 'string' },
      manifest: { type: 'string' },
      'security-public': { type: 'string' },
      'as-of': { type: 'string' },
      'allow-all-outdated': { type: 'boolean' },
    },
  });
  const asOf = values['as-of'] === undefined ? Date.now() : Date.parse(values['as-of']);
  if (Number.isNaN(asOf)) throw new ScanError('invalid-input', '--as-of must be a time such as 2026-01-31T08:00:00Z.');
  // The manifest is required with identities, so that every file the build reads is checked against the scan.
  if (values.identities !== undefined && values.manifest === undefined)
    throw new ScanError('invalid-input', '--identities needs --manifest, the manifest.json the scan wrote.');
  const manifest =
    values.manifest === undefined
      ? null
      : (JSON.parse(await readFile(resolve(values.manifest), 'utf8')) as {
          identities?: { sha256: string };
          files?: ExpectedFiles;
        });
  if (manifest !== null && values.identities !== undefined) {
    const identitiesBytes = await readFile(resolve(values.identities));
    if (manifest.identities?.sha256 !== sha256Of(identitiesBytes))
      throw new ScanError('invalid-input', 'The identities file does not match the scan manifest.');
  }
  // A manifest without a valid file list would check no file, so it is refused rather than used.
  const security = await readSecurityReports(
    values.security ?? [],
    manifest === null ? undefined : checkManifestFiles(manifest.files),
  );
  // The current identities come from the scan. Reports without them are refused, never given a guessed configuration.
  if (security.length > 0 && values.identities === undefined)
    throw new ScanError('invalid-input', 'Security reports need --identities, the identities.json the scan wrote.');
  const currentFor =
    values.identities === undefined
      ? undefined
      : currentForRecords(parseCurrentRecords(JSON.parse(await readFile(resolve(values.identities), 'utf8'))));
  // Reports that are all out of date would publish an empty security file without any error. Refuse that
  // unless the owner passes --allow-all-outdated for a deliberate publish without security results.
  if (security.length > 0 && values['allow-all-outdated'] !== true) {
    const anyCurrent = security.some((report) => {
      const current = currentFor?.({
        digest: report.subject.skillDigest,
        closureDigest: report.subject.closureDigest,
      })?.get(report.provider.name);
      return current !== undefined && sameIdentity(identityOf(report), current);
    });
    if (!anyCurrent)
      throw new ScanError(
        'invalid-input',
        'Every security report is out of date for the current identities. Rescan, or pass --allow-all-outdated to publish without security results.',
      );
  }
  const options: ExportOptions = { asOf, security, currentFor };
  const built =
    values.data === undefined
      ? await seedCatalog(options)
      : exportCatalog(await Registry.open(resolve(values.data)), options);
  const catalog =
    values['security-public'] === undefined
      ? built
      : attachSecurity(built, JSON.parse(await readFile(resolve(values['security-public']), 'utf8')));
  const output = resolve(values.output ?? join(ROOT, 'dist', 'catalog.json'));
  const json = await writeCatalog(output, catalog);
  const { counts } = catalog;
  process.stdout.write(
    `${output}\n${counts.sources} sources, ${counts.skills} skills, ${counts.packs} packs, ${counts.completeScans} skills from complete scans.\n${Buffer.byteLength(json)} bytes, ${gzipSync(json).length} gzipped.\n`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(
      `${error instanceof ScanError ? toSafeError(error).message : String(error)}\nThe last snapshot was not changed.\n`,
    );
    process.exitCode = 1;
  }
}
