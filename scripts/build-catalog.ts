// Builds the public catalog snapshot (`dbg.catalog/v1`) from a registry. Offline.
//
//   node scripts/build-catalog.ts [--data <registry>] [--output <file>] [--security <file or folder>]... [--security-public <file>] [--as-of <time>]
//
// Without --data it uses the bundled demo seed. A snapshot that fails its check
// is not written, and the last good file stays where it is. docs/catalog.md has
// the details.

import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { exportCatalog, type ExportOptions } from '../src/catalog/export.ts';
import { attachSecurity, parseSecurityReport } from '../src/catalog/security.ts';
import type { Catalog } from '../src/catalog/types.ts';
import { writeCatalog } from '../src/catalog/validate.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { Registry } from '../src/registry/store.ts';
import { ScanError, toSafeError } from '../src/scanner/errors.ts';
import { compareStrings } from '../src/scanner/hash.ts';
import type { SecurityReport } from '../src/security/types.ts';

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
export async function readSecurityReports(paths: string[]): Promise<SecurityReport[]> {
  const reports: SecurityReport[] = [];
  for (const path of paths) {
    const files = (await stat(path)).isDirectory() ? (await readdir(path)).filter((name) => name.endsWith('.json')).sort(compareStrings).map((name) => join(path, name)) : [path];
    for (const file of files) {
      let value: unknown;
      try {
        value = JSON.parse(await readFile(file, 'utf8'));
      } catch {
        throw new ScanError('invalid-input', `Could not read the security report ${file}.`);
      }
      reports.push(parseSecurityReport(value));
    }
  }
  return reports;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { data: { type: 'string' }, output: { type: 'string' }, security: { type: 'string', multiple: true }, 'security-public': { type: 'string' }, 'as-of': { type: 'string' } },
  });
  const asOf = values['as-of'] === undefined ? Date.now() : Date.parse(values['as-of']);
  if (Number.isNaN(asOf)) throw new ScanError('invalid-input', '--as-of must be a time such as 2026-01-31T08:00:00Z.');
  const options: ExportOptions = { asOf, security: await readSecurityReports(values.security ?? []) };
  const built = values.data === undefined ? await seedCatalog(options) : exportCatalog(await Registry.open(resolve(values.data)), options);
  const catalog = values['security-public'] === undefined ? built : attachSecurity(built, JSON.parse(await readFile(resolve(values['security-public']), 'utf8')));
  const output = resolve(values.output ?? join(ROOT, 'dist', 'catalog.json'));
  const json = await writeCatalog(output, catalog);
  const { counts } = catalog;
  process.stdout.write(`${output}\n${counts.sources} sources, ${counts.skills} skills, ${counts.packs} packs, ${counts.completeScans} skills from complete scans.\n${Buffer.byteLength(json)} bytes, ${gzipSync(json).length} gzipped.\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error instanceof ScanError ? toSafeError(error).message : String(error)}\nThe last snapshot was not changed.\n`);
    process.exitCode = 1;
  }
}
