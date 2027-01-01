// Times each stage of the catalog security scan on a fixed subset of skills, so
// that the same workload can be rerun before and after a change.
//
//   node scripts/bench-security-scan.ts --sources <file> --cache <folder> --skills <n> [--skillspector] [--advisories <folder>]
//
// Prints one JSON object: per-stage totals and per-skill medians and 95th percentiles.

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { selectClosure } from '../src/security/closure.ts';
import { defaultAnalysisCache } from '../src/security/cache.ts';
import { nativeProvider } from '../src/security/native.ts';
import { makeSecurityReport } from '../src/security/report.ts';
import { findSkillSpector, skillSpectorProvider, skillSpectorVersion } from '../src/security/skillspector.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import { parseCuratedSources } from './catalog-sources.ts';
import { GitProvider } from './git-provider.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

type Stage = 'repository' | 'closure' | 'native' | 'skillspector';

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: { sources: { type: 'string' }, cache: { type: 'string' }, skills: { type: 'string' }, skillspector: { type: 'boolean' }, advisories: { type: 'string' } },
  });
  const list = parseCuratedSources(JSON.parse(await readFile(resolve(values.sources ?? join(ROOT, 'catalog', 'sources.json')), 'utf8')));
  const limit = Number(values.skills ?? 20);
  const work = await mkdtemp(join(tmpdir(), 'dbg-bench-'));
  const totals: Record<Stage, number> = { repository: 0, closure: 0, native: 0, skillspector: 0 };
  const perSkill: number[] = [];
  const timeouts = { count: 0 };
  let skillspectorCommand: string[] | null = null;
  if (values.skillspector) {
    const found = await findSkillSpector();
    if (found === null || (await skillSpectorVersion([found])) === null) throw new Error('SkillSpector was not found.');
    skillspectorCommand = [found];
  }
  const started = performance.now();
  const cpuStart = process.cpuUsage();
  let done = 0;
  try {
    for (const source of list.sources) {
      if (source.id === null || done >= limit) continue;
      const pin = source.pins[source.pins.length - 1];
      let t = performance.now();
      const git = new GitProvider({
        dir: resolve(values.cache ?? join(work, 'git')),
        repositories: [{ info: { id: source.id, fullName: source.repository, defaultBranch: source.defaultBranch, private: false, htmlUrl: `https://github.com/${source.repository}` }, refs: { [pin.ref]: pin.commit } }],
      });
      const scan = await scanRepository({ provider: git, repository: source.repository, ref: pin.ref });
      totals.repository += performance.now() - t;
      for (const module of scan.modules.filter((item) => item.status === 'indexed' && item.digest !== null)) {
        if (done >= limit) break;
        const skillStart = performance.now();
        t = performance.now();
        const closure = await selectClosure({ provider: git, repository: source.repository, ref: pin.ref, skill: module.id });
        totals.closure += performance.now() - t;
        if (closure.subject.closureDigest === null) continue;
        t = performance.now();
        await makeSecurityReport({ closure, provider: nativeProvider, exceptions: [] });
        totals.native += performance.now() - t;
        if (skillspectorCommand) {
          t = performance.now();
          const report = await makeSecurityReport({ closure, provider: skillSpectorProvider({ command: skillspectorCommand, advisories: values.advisories, cache: defaultAnalysisCache() }), exceptions: [] });
          totals.skillspector += performance.now() - t;
          if (report.state !== 'complete') timeouts.count += 1;
        }
        perSkill.push(performance.now() - skillStart);
        done += 1;
      }
    }
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  const wall = (performance.now() - started) / 1000;
  const cpu = process.cpuUsage(cpuStart);
  console.log(JSON.stringify({
    skills: done,
    wallSeconds: Number(wall.toFixed(1)),
    cpuSeconds: Number(((cpu.user + cpu.system) / 1e6).toFixed(1)),
    peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
    skillsPerMinute: Number(((done / wall) * 60).toFixed(2)),
    stageSeconds: Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, Number((v / 1000).toFixed(2))])),
    perSkillMedianMs: Math.round(percentile(perSkill, 50)),
    perSkillP95Ms: Math.round(percentile(perSkill, 95)),
    notComplete: timeouts.count,
    commit: process.env.BENCH_COMMIT ?? null,
    machine: `${process.platform} ${process.arch}, ${(await import('node:os')).cpus().length} CPUs, ${Math.round((await import('node:os')).totalmem() / 2 ** 30)} GiB`,
    providers: skillspectorCommand ? ['native', 'skillspector'] : ['native'],
  }, null, 2));
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The benchmark failed.');
    process.exit(1);
  });
}
