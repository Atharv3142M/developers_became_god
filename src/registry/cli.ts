#!/usr/bin/env node
// dbg-skills registry commands. See USAGE.

import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { GitHubProvider } from '../providers/github.ts';
import { toSafeError, ScanError } from '../scanner/errors.ts';
import { parseRepository } from '../scanner/input.ts';
import type { LicenseReport } from '../scanner/license.ts';
import type { ScanResult } from '../scanner/types.ts';
import { visible } from '../evidence/findings.ts';
import { describeIntake, intakeStatus, parseSources, runIntake } from './intake.ts';
import { REPO_ROOT, startServer } from './server.ts';
import { channelOf, Registry } from './store.ts';
import { ANCESTRY_SCHEMA_VERSION, SEED_SCHEMA_VERSION, type AncestryEvidence, type ReviewRecord, type SeedManifest } from './types.ts';

const DEFAULT_DATA_DIR = '.dbg-registry';
export const SEED_MANIFEST = join(REPO_ROOT, 'demo', 'seed', 'manifest.json');

const USAGE = `Usage: dbg-skills registry <command> [options]

Commands:
  demo                       Ingest the bundled seed (idempotent) and serve the catalog.
  ingest <scan.json>...      Record scans as immutable observations.
  license <license.json>...  Record license evidence for commits that were ingested.
  ancestry <owner/name> --base <sha> --head <sha> [--output <file>]
                             Fetch upstream ancestry evidence from GitHub's compare API.
  intake <sources.json> [--max-requests <n>] [--retry] [--status] [--json]
                             Ask GitHub which listed sources moved, and record
                             those. One pass, so run it from a scheduler.
  withdraw <owner/name> --reason <text> [--undo]
                             Hide a source and refuse new scans of it.
  serve                      Serve the read API and catalog page.

Options:
  --data <dir>               Registry directory (default: .dbg-registry in the current folder).
  --ancestry <file>          With ingest: dbg.ancestry/v1 evidence for the scan.
  --fetch-ancestry           With ingest: ask GitHub whether the scan descends from the current pointer.
  --port <n>                 With serve or demo (default 4173). 0 picks a free port.
  --host <addr>              With serve or demo: a loopback address (default 127.0.0.1).
  --no-serve                 With demo: ingest and print the summary only.`;

export async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        data: { type: 'string' },
        ancestry: { type: 'string' },
        'fetch-ancestry': { type: 'boolean' },
        base: { type: 'string' },
        head: { type: 'string' },
        output: { type: 'string' },
        port: { type: 'string' },
        host: { type: 'string' },
        'no-serve': { type: 'boolean' },
        'max-requests': { type: 'string' },
        retry: { type: 'boolean' },
        status: { type: 'boolean' },
        json: { type: 'boolean' },
        reason: { type: 'string' },
        undo: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : 'Invalid arguments.'}\n\n${USAGE}\n`);
    return 2;
  }
  const [command, ...rest] = parsed.positionals;
  const values = parsed.values;
  if (values.help || !command || command === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return command || values.help ? 0 : 2;
  }
  const dataDir = resolve(values.data ?? DEFAULT_DATA_DIR);
  const port = values.port === undefined ? 4173 : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write(`--port must be a number from 0 to 65535.\n`);
    return 2;
  }
  try {
    switch (command) {
      case 'demo': {
        const registry = await Registry.open(dataDir, { write: true });
        const summary = await ingestSeed(registry, SEED_MANIFEST).finally(() => registry.close());
        process.stdout.write(`${summary}\n`);
        if (values['no-serve']) return 0;
        await serve(registry, port, values.host);
        return 0;
      }
      case 'ingest': {
        if (rest.length === 0) throw new ScanError('invalid-input', 'Name at least one scan file.');
        const explicit = values.ancestry ? ((await readJson(values.ancestry, 'ancestry')) as AncestryEvidence) : null;
        const registry = await Registry.open(dataDir, { write: true });
        try {
          for (const file of rest) {
            const scan = (await readJson(file, 'scan')) as ScanResult;
            const ancestry = explicit ?? (values['fetch-ancestry'] ? await fetchAncestryFor(registry, scan) : null);
            const result = await registry.ingestScan(scan, { ancestry });
            process.stdout.write(`${JSON.stringify({ file, ...result })}\n`);
          }
        } finally {
          await registry.close();
        }
        return 0;
      }
      case 'license': {
        if (rest.length === 0) throw new ScanError('invalid-input', 'Name at least one license report from `dbg-skills license`.');
        const registry = await Registry.open(dataDir, { write: true });
        try {
          for (const file of rest) {
            const event = await registry.recordLicense((await readJson(file, 'license report')) as LicenseReport);
            process.stdout.write(`${JSON.stringify({ file, duplicate: event === null, events: event ? [event] : [] })}\n`);
          }
        } finally {
          await registry.close();
        }
        return 0;
      }
      case 'ancestry': {
        const [repository] = rest;
        if (!repository || !values.base || !values.head) throw new ScanError('invalid-input', 'ancestry needs <owner/name>, --base and --head.');
        const evidence = await fetchAncestry(repository, values.base, values.head);
        const text = `${JSON.stringify(evidence, null, 2)}\n`;
        if (values.output) await writeFile(values.output, text, 'utf8');
        else process.stdout.write(text);
        return 0;
      }
      case 'intake': {
        const maxRequests = Number(values['max-requests'] ?? 500);
        if (rest.length !== 1) throw new ScanError('invalid-input', 'intake needs one source list.');
        if (!Number.isInteger(maxRequests) || maxRequests < 1) throw new ScanError('invalid-input', '--max-requests must be a whole number above 0.');
        const sources = parseSources(await readJson(rest[0], 'source list'));
        let report;
        if (values.status) {
          report = await intakeStatus(dataDir, sources);
        } else {
          const registry = await Registry.open(dataDir, { write: true });
          const provider = new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined });
          report = await runIntake({ registry, sources, provider, maxRequests, retryDead: values.retry }).finally(() => registry.close());
        }
        process.stdout.write(values.json ? `${JSON.stringify(report, null, 2)}\n` : `${describeIntake(report).split('\n').map(visible).join('\n')}\n`);
        return report.results.some((item) => ['failed', 'gone', 'dead'].includes(item.outcome)) ? 3 : 0;
      }
      case 'withdraw': {
        if (rest.length !== 1 || !values.reason?.trim()) throw new ScanError('invalid-input', 'withdraw needs <owner/name> or a source id, and --reason.');
        const registry = await Registry.open(dataDir, { write: true });
        try {
          const source = [...registry.sources.values()].find((item) => item.id === rest[0] || item.alias.toLowerCase() === rest[0].toLowerCase());
          if (!source) throw new ScanError('not-found', 'The registry has no source with that name or id.');
          const event = await registry.setWithdrawn(source.id, !values.undo, values.reason.trim().slice(0, 500));
          process.stdout.write(`${JSON.stringify({ source: source.id, withdrawn: !values.undo, events: event ? [event] : [] })}\n`);
        } finally {
          await registry.close();
        }
        return 0;
      }
      case 'serve': {
        await serve(await Registry.open(dataDir), port, values.host);
        return 0;
      }
      default:
        process.stderr.write(`${USAGE}\n`);
        return 2;
    }
  } catch (error) {
    process.stderr.write(`${JSON.stringify({ schemaVersion: 'dbg.error/v1', error: toSafeError(error) })}\n`);
    return 1;
  }
}

/** Ingest every seed step in order, then the reviews and license reports. Safe to repeat. */
export async function ingestSeed(registry: Registry, manifestPath: string): Promise<string> {
  const manifest = (await readJson(manifestPath, 'seed manifest')) as SeedManifest;
  if (manifest.schemaVersion !== SEED_SCHEMA_VERSION) throw new ScanError('invalid-input', `Seed manifest must use ${SEED_SCHEMA_VERSION}.`);
  const base = dirname(manifestPath);
  const before = registry.generation;
  const lines: string[] = [];
  for (const step of manifest.steps) {
    const scan = (await readJson(join(base, step.scan), 'seed scan')) as ScanResult;
    const ancestry = step.ancestry ? ((await readJson(join(base, step.ancestry), 'seed ancestry')) as AncestryEvidence) : null;
    const result = await registry.ingestScan(scan, { ancestry });
    const outcome = result.duplicate && result.events.length === 0
      ? 'already recorded'
      : result.events.map((event) => (event.type === 'pointer-held' ? `held (${event.reason})` : event.type === 'pointer-advanced' ? `current (${event.basis})` : null)).filter(Boolean).join(', ') || 'recorded';
    lines.push(`  ${scan.source.alias} @ ${scan.revision.requestedRef} (${scan.revision.commit.slice(0, 7)}): ${outcome}`);
  }
  for (const file of manifest.reviews) await registry.recordReview((await readJson(join(base, file), 'seed review')) as ReviewRecord);
  for (const file of manifest.licenses ?? []) await registry.recordLicense((await readJson(join(base, file), 'seed license report')) as LicenseReport);
  const added = registry.generation - before;
  return [
    `Registry: ${registry.dir}`,
    `Seed: ${manifest.description}`,
    ...lines,
    added === 0 ? 'No new events: this seed was already ingested.' : `Recorded ${added} new change events (generation ${registry.generation}).`,
  ].join('\n');
}

async function serve(registry: Registry, port: number, host: string | undefined): Promise<void> {
  let url: string;
  try {
    ({ url } = await startServer(registry, { port, host }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      throw new ScanError('invalid-input', `Port ${port} is already in use. Stop the other server or pass --port <n>.`);
    }
    throw error;
  }
  process.stdout.write(
    [
      '',
      `Catalog: ${url}`,
      `Sample search: ${url}#q=debugging`,
      `Read API: ${url}v1/search?q=debugging · ${url}v1/changes · ${url}v1/sources`,
      'Press Ctrl+C to stop.',
      '',
    ].join('\n'),
  );
  await new Promise(() => undefined);
}

async function fetchAncestry(repository: string, base: string, head: string): Promise<AncestryEvidence> {
  const repo = parseRepository(repository);
  const provider = new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined });
  const info = await provider.getRepository(repo);
  const comparison = await provider.compareCommits(repo, base, head);
  return { schemaVersion: ANCESTRY_SCHEMA_VERSION, source: `github:${info.id}`, ...comparison, via: 'github-compare' };
}

async function fetchAncestryFor(registry: Registry, scan: ScanResult): Promise<AncestryEvidence | null> {
  const channel = channelOf(scan);
  const pointer = channel ? registry.pointers.get(channel) : undefined;
  if (!pointer || pointer.commit === scan.revision.commit) return null;
  return fetchAncestry(scan.source.alias, pointer.commit, scan.revision.commit);
}

async function readJson(path: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new ScanError('invalid-input', `Could not read the ${what} file.`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ScanError('invalid-input', `The ${what} file is not valid JSON.`);
  }
}

function invokedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  process.exitCode = await main(process.argv.slice(2));
}
