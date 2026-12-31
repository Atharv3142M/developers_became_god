// Asks GitHub about each curated source: its numeric id, stars and where the
// tracked branch or release points. Nothing else is read.
//
//   GITHUB_TOKEN=… node scripts/check-sources.ts [--sources <file>] [--output <file>]
//
// It prints the updated list, and writes it only with --output. A name that now
// belongs to another repository is refused. After an error the old entry stays,
// with its old check time, and the exit code is 1.

import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { writeFileAtomic } from '../src/fs/durable.ts';
import { GitHubProvider } from '../src/providers/github.ts';
import { ScanError, toSafeError } from '../src/scanner/errors.ts';
import { parseRepository } from '../src/scanner/input.ts';
import type { RepoCoordinates, ResolvedRef } from '../src/scanner/types.ts';
import { MAX_PINS, parseCuratedSources, type CuratedSource, type CuratedSources } from './catalog-sources.ts';

export type CheckProvider = Pick<GitHubProvider, 'describeRepository' | 'poll'> & { resolveRef(repo: RepoCoordinates, ref: string): Promise<ResolvedRef> };

export interface CheckResult {
  list: CuratedSources;
  notes: string[];
  failures: string[];
}

export async function checkSources(list: CuratedSources, provider: CheckProvider, options: { now: () => number; run: string | null }): Promise<CheckResult> {
  const sources: CuratedSource[] = [];
  const notes: string[] = [];
  const failures: string[] = [];
  let stopped: string | null = null;
  for (const source of list.sources) {
    if (stopped !== null) {
      failures.push(`${source.repository}: not asked, because ${stopped}`);
      sources.push(source);
      continue;
    }
    try {
      sources.push(await checkOne(source, provider, options, notes));
    } catch (error) {
      const { code, message } = toSafeError(error);
      failures.push(`${source.repository}: ${message}`);
      sources.push(source);
      if (code === 'rate-limited' || code === 'unauthorized') stopped = `GitHub answered ${code}`;
    }
  }
  return { list: parseCuratedSources({ ...list, sources }), notes, failures };
}

async function checkOne(source: CuratedSource, provider: CheckProvider, options: { now: () => number; run: string | null }, notes: string[]): Promise<CuratedSource> {
  const repo = parseRepository(source.repository);
  const at = new Date(options.now()).toISOString().replace(/\.\d+Z$/, 'Z');
  const { info, stars, archived } = await provider.describeRepository(repo);
  // Names are reused after a rename or deletion. The numeric id is not.
  if (source.id !== null && source.id !== info.id) throw new ScanError('integrity', `The name now belongs to another repository (${info.id}, was ${source.id}).`);
  if (info.private) throw new ScanError('private-repository', 'It is not public.');
  if (source.id === null) notes.push(`${source.repository}: id ${info.id}`);
  if (info.fullName !== source.repository) notes.push(`${source.repository}: now called ${info.fullName}`);
  if (archived) notes.push(`${source.repository}: archived by its owner`);
  const now = parseRepository(info.fullName);
  let ref = `refs/heads/${source.track.slice('branch:'.length)}`;
  if (source.track === 'releases') {
    const release = await provider.poll(now, 'releases', null);
    if (!release.changed) throw new ScanError('provider-error', 'GitHub gave no latest release.');
    ref = release.ref;
  }
  const { commitSha } = await provider.resolveRef(now, ref);
  const last = source.pins[source.pins.length - 1];
  const moved = last.ref !== ref || last.commit !== commitSha;
  if (moved) notes.push(`${source.repository}: ${last.commit.slice(0, 7)} → ${commitSha.slice(0, 7)} (${ref})`);
  return {
    ...source,
    repository: info.fullName,
    id: info.id,
    defaultBranch: info.defaultBranch,
    pins: moved ? [...source.pins, { ref, commit: commitSha }].slice(-MAX_PINS) : source.pins,
    checked: { at, stars, run: options.run },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { sources: { type: 'string' }, output: { type: 'string' } } });
  const file = resolve(values.sources ?? join(fileURLToPath(new URL('../', import.meta.url)), 'catalog', 'sources.json'));
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_TOKEN } = process.env;
  const run = GITHUB_RUN_ID ? `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : null;
  const provider = new GitHubProvider({ token: GITHUB_TOKEN || undefined });
  const { list, notes, failures } = await checkSources(parseCuratedSources(JSON.parse(await readFile(file, 'utf8'))), provider, { now: Date.now, run });
  const text = `${JSON.stringify(list, null, 2)}\n`;
  if (values.output) await writeFileAtomic(resolve(values.output), text);
  console.log(text);
  for (const line of notes) console.log(line);
  for (const line of failures) console.error(`Failed: ${line}`);
  console.log(`${list.sources.length} sources, ${failures.length} failed, ${provider.requests} API requests.`);
  if (failures.length > 0) process.exitCode = 1;
}
