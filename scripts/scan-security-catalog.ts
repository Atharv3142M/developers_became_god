// Scans every standalone skill in the curated sources with the built-in checks,
// and with SkillSpector when it is installed, and writes one report per skill
// and provider. Reports keep upstream excerpts, so they stay out of git: the
// catalog build reads them with --security, and only the public form ships.
//
//   node scripts/scan-security-catalog.ts [--sources <file>] [--cache <folder>] [--output <folder>] [--skillspector] [--advisories <folder>]
//
// A report is reused only when its closure digest and provider version and
// configuration match what this run would produce. Anything else is scanned again.

import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { scanRepository } from '../src/scanner/scan.ts';
import { selectClosure, type Closure } from '../src/security/closure.ts';
import { defaultAnalysisCache } from '../src/security/cache.ts';
import { NATIVE_PROVIDER, nativeProvider } from '../src/security/native.ts';
import { POLICY_VERSION } from '../src/security/policy.ts';
import type { SecurityProvider } from '../src/security/provider.ts';
import { makeSecurityReport } from '../src/security/report.ts';
import { findSkillSpector, skillSpectorProvider, skillSpectorVersion } from '../src/security/skillspector.ts';
import type { SecurityReport } from '../src/security/types.ts';
import { parseCuratedSources, type CuratedSources } from './catalog-sources.ts';
import { GitProvider } from './git-provider.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

interface Options {
  list: CuratedSources;
  cache: string;
  output: string;
  skillspector: boolean;
  advisories?: string;
  log: (line: string) => void;
}

export interface ScanCounts {
  skills: number;
  scanned: number;
  reused: number;
  refused: number;
}

/** A report file name is stable for one skill version and provider. */
function fileName(report: Pick<SecurityReport, 'provider' | 'subject'>): string {
  return `${report.provider.name}-${report.subject.closureDigest}.json`;
}

async function existing(output: string): Promise<Map<string, SecurityReport>> {
  const found = new Map<string, SecurityReport>();
  for (const name of (await readdir(output).catch(() => [])).filter((item) => item.endsWith('.json'))) {
    try {
      const report = JSON.parse(await readFile(join(output, name), 'utf8')) as SecurityReport;
      found.set(name, report);
    } catch {
      // A damaged file is replaced by a fresh scan.
    }
  }
  return found;
}

/**
 * True when a stored report was made by the same provider version and settings
 * and the same policy. SkillSpector's settings also include the advisory snapshot,
 * which is checked through the report's own advisories field.
 */
export function matches(report: SecurityReport, identity: Identity): boolean {
  return (
    report.provider.name === identity.name &&
    report.provider.version === identity.version &&
    (identity.config === undefined || report.provider.config === identity.config) &&
    report.policy.version === POLICY_VERSION &&
    report.subject.closureDigest !== null
  );
}

export interface Identity {
  name: string;
  version: string | null;
  config?: string;
}

export async function scanCatalogSecurity(options: Options): Promise<ScanCounts> {
  await mkdir(options.output, { recursive: true });
  const stored = await existing(options.output);
  const providers: { provider: SecurityProvider; identity: Identity }[] = [{ provider: nativeProvider, identity: { name: NATIVE_PROVIDER.name, version: NATIVE_PROVIDER.version, config: NATIVE_PROVIDER.config } }];
  if (options.skillspector) {
    const command = await findSkillSpector();
    if (command === null) throw new Error('SkillSpector was not found. Set DBG_SKILLSPECTOR to its full path, or leave out --skillspector.');
    const version = await skillSpectorVersion([command]);
    if (version === null) throw new Error(`${command} did not report a version.`);
    providers.push({ provider: skillSpectorProvider({ command: [command], advisories: options.advisories, cache: defaultAnalysisCache() }), identity: { name: 'skillspector', version } });
  }
  const counts: ScanCounts = { skills: 0, scanned: 0, reused: 0, refused: 0 };
  for (const source of options.list.sources) {
    if (source.id === null) {
      options.log(`${source.repository}: no GitHub id recorded yet, skipped`);
      continue;
    }
    for (const pin of source.pins.slice(-1)) {
      const git = new GitProvider({
        dir: options.cache,
        repositories: [{ info: { id: source.id, fullName: source.repository, defaultBranch: source.defaultBranch, private: false, htmlUrl: `https://github.com/${source.repository}` }, refs: { [pin.ref]: pin.commit } }],
      });
      const scan = await scanRepository({ provider: git, repository: source.repository, ref: pin.ref });
      if (scan.coverage.state !== 'complete') {
        options.log(`${source.repository}: not read completely, skipped`);
        continue;
      }
      const skills = scan.modules.filter((module) => module.status === 'indexed' && module.digest !== null);
      for (const skill of skills) {
        counts.skills += 1;
        const closure: Closure = await selectClosure({ provider: git, repository: source.repository, ref: pin.ref, skill: skill.id });
        if (closure.subject.closureDigest === null) {
          counts.refused += 1;
          continue;
        }
        for (const { provider, identity } of providers) {
          const name = `${identity.name}-${closure.subject.closureDigest}.json`;
          const previous = stored.get(name);
          if (previous && matches(previous, identity)) {
            counts.reused += 1;
            continue;
          }
          const report = await makeSecurityReport({ closure, provider, exceptions: [] });
          await writeFile(join(options.output, fileName(report)), `${JSON.stringify(report, null, 2)}\n`, 'utf8');
          counts.scanned += 1;
        }
      }
      options.log(`${source.repository} ${scan.revision.commit.slice(0, 7)}: ${skills.length} skills`);
    }
  }
  return counts;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      sources: { type: 'string' },
      cache: { type: 'string' },
      output: { type: 'string' },
      skillspector: { type: 'boolean' },
      advisories: { type: 'string' },
    },
  });
  const list = parseCuratedSources(JSON.parse(await readFile(resolve(values.sources ?? join(ROOT, 'catalog', 'sources.json')), 'utf8')));
  const work = await mkdtemp(join(tmpdir(), 'dbg-security-'));
  try {
    const counts = await scanCatalogSecurity({
      list,
      cache: resolve(values.cache ?? join(work, 'git')),
      output: resolve(values.output ?? join(ROOT, 'dist', 'security-reports')),
      skillspector: values.skillspector ?? false,
      advisories: values.advisories,
      log: (line) => console.log(line),
    });
    console.log(JSON.stringify(counts));
    return 0;
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then((code) => {
    process.exitCode = code;
  }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : 'The security scan failed.');
    process.exitCode = 1;
  });
}
