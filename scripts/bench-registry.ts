// Load test for the local registry with synthetic scans. Offline.
//
//   node scripts/bench-registry.ts [skills] [--json]
//
// The default is 100,000 skills in 1,000 sources. Numbers depend on the
// machine, so docs/registry.md names the one they were measured on.

import { mkdtemp, rm } from 'node:fs/promises';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { CatalogQuery } from '../src/registry/query.ts';
import { Registry } from '../src/registry/store.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { ScanResult } from '../src/scanner/types.ts';

const VERBS = ['review', 'write', 'test', 'debug', 'deploy', 'design', 'migrate', 'measure', 'document', 'secure'];
const NOUNS = ['parser', 'database', 'endpoint', 'component', 'pipeline', 'schema', 'cache', 'queue', 'form', 'report', 'image', 'release', 'worker', 'index', 'token', 'layout', 'metric', 'client', 'server', 'dataset'];
const PER_SOURCE = 100;
const QUERIES = ['debug', 'review parser', 'secure token', 'deploy worker release', 'database', 'nothingmatchesthis', '', 'write report 42', 'layout form', 'index'];

/** One scan by the real scanner, then renumbered, because scanning is not what is measured. */
async function template(): Promise<string> {
  const files = new Map(Array.from({ length: PER_SOURCE }, (_, index) => {
    const name = `${VERBS[index % 10]}-${NOUNS[(index * 7) % 20]}-${index}`;
    const description = `Use when you ${VERBS[(index * 3) % 10]} a ${NOUNS[(index * 11) % 20]} or a ${NOUNS[(index * 13) % 20]}.`;
    return [`skills/${name}/SKILL.md`, textBytes(`---\nname: ${name}\ndescription: ${description}\n---\n\nWork.\n`)] as const;
  }));
  const provider = new FixtureProvider({ id: 999_999_999, fullName: 'bench/source-000000' });
  provider.setBranch('main', provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' }));
  return JSON.stringify(await scanRepository({ provider, repository: 'bench/source-000000', ref: 'main' }));
}

export async function bench(skills: number) {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-bench-'));
  try {
    const text = await template();
    const sources = Math.ceil(skills / PER_SOURCE);
    const time = async <T>(work: () => Promise<T> | T): Promise<[T, number]> => {
      const start = performance.now();
      const value = await work();
      return [value, performance.now() - start];
    };
    const writer = await Registry.open(dir, { write: true });
    const [, ingest] = await time(async () => {
      for (let i = 0; i < sources; i += 1) {
        await writer.ingestScan(JSON.parse(text.replaceAll('999999999', String(i + 1)).replaceAll('source-000000', `source-${String(i).padStart(6, '0')}`)) as ScanResult);
      }
    });
    await writer.close();
    const [registry, open] = await time(() => Registry.open(dir));
    const query = new CatalogQuery(registry);
    const [, cold] = await time(() => query.search('debug'));
    const warm: number[] = [];
    for (let round = 0; round < 10; round += 1) {
      for (const text of QUERIES) warm.push((await time(() => query.search(text)))[1]);
    }
    warm.sort((a, b) => a - b);
    const at = (share: number) => Math.round(warm[Math.min(warm.length - 1, Math.floor(warm.length * share))]);
    return {
      machine: { cpu: cpus()[0]?.model ?? 'unknown', memoryGiB: Math.round(totalmem() / 2 ** 30), node: process.version, platform: process.platform },
      skills: query.search('', { kind: 'skill', limit: 1 }).total,
      sources,
      ingestMs: Math.round(ingest),
      openMs: Math.round(open),
      coldQueryMs: Math.round(cold),
      warmQueryMs: { runs: warm.length, p50: at(0.5), p95: at(0.95), max: at(1) },
      heapMiB: Math.round(process.memoryUsage().heapUsed / 2 ** 20),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const skills = Number(process.argv.slice(2).find((item) => !item.startsWith('-')) ?? 100_000);
  if (!Number.isInteger(skills) || skills < 1) throw new Error('Give a number of skills.');
  const result = await bench(skills);
  console.log(process.argv.includes('--json') ? JSON.stringify(result, null, 2) : result);
}
