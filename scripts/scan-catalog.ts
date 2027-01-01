// Builds the curated catalog from the pinned commits in catalog/sources.json.
//
//   node scripts/scan-catalog.ts [--check] [--accept-licenses] [--sources <file>] [--output <folder>] [--cache <folder>]
//
// It reads each repository with git, so it needs a network but no token. It
// writes catalog.json, evidence.json and NOTICES.md. --check writes nothing and
// fails when the committed files are not what the pins give. When the license
// files of a source changed, it stops until someone has read them and passes
// --accept-licenses. docs/catalog.md has the details.

import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { exportCatalog, type SourceCheck } from '../src/catalog/export.ts';
import { attachSecurity } from '../src/catalog/security.ts';
import type { Catalog } from '../src/catalog/types.ts';
import { serializeCatalog, writeCatalog } from '../src/catalog/validate.ts';
import { errno, writeFileAtomic } from '../src/fs/durable.ts';
import { ingestSeed, SEED_MANIFEST } from '../src/registry/cli.ts';
import { channelOf, Registry } from '../src/registry/store.ts';
import { ANCESTRY_SCHEMA_VERSION, type AncestryEvidence } from '../src/registry/types.ts';
import { ScanError, toSafeError } from '../src/scanner/errors.ts';
import { parseRepository } from '../src/scanner/input.ts';
import { licenseEvidence, remembering, type LicenseReport } from '../src/scanner/license.ts';
import { scanRepository } from '../src/scanner/scan.ts';
import type { ScanResult } from '../src/scanner/types.ts';
import {
  CATALOG_EVIDENCE_VERSION,
  duplicateGroups,
  duplicatesText,
  licenseProblem,
  noticesText,
  parseCuratedSources,
  type CuratedSources,
  type NoticeInput,
  type SourceEvidence,
} from './catalog-sources.ts';
import { DAY, planRefresh, STALE_AFTER_DAYS } from './catalog-refresh.ts';
import { GitProvider, type GitProviderOptions } from './git-provider.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

export interface BuildOptions {
  /** Folder for git data. */
  cache: string;
  /** Folder for the registry. Must be empty. */
  registry: string;
  /** Record the bundled demo seed first. It holds older versions and a review. */
  seed?: boolean;
  /** The excerpt-free security file (catalog/security.json), if one is committed. */
  security?: unknown;
  remote?: GitProviderOptions['remote'];
  log?: (line: string) => void;
}

export interface CatalogBuild {
  catalog: Catalog;
  evidence: SourceEvidence[];
  notices: string;
}

/** The same list always gives the same three files. */
export async function buildCurated(list: CuratedSources, options: BuildOptions): Promise<CatalogBuild> {
  const gitProviders: GitProvider[] = [];
  const registry = await Registry.open(options.registry, { write: true });
  try {
    if (options.seed) await ingestSeed(registry, SEED_MANIFEST);
    const checks = new Map<string, SourceCheck>();
    const omit = new Set<string>();
    const evidence: SourceEvidence[] = [];
    const notices: NoticeInput[] = [];
    for (const source of list.sources) {
      if (source.withdrawn) {
        // Withdrawn sources are not read. Their skills, from the seed or an older build, are left out.
        if (source.id !== null)
          for (const id of registry.versions.keys()) if (id.startsWith(`${source.id}:`)) omit.add(id);
        options.log?.(`${source.repository} withdrawn (${source.withdrawn.kind}): not read`);
        continue;
      }
      if (source.id === null)
        throw new ScanError(
          'invalid-input',
          `The GitHub id of ${source.repository} is not recorded. Run scripts/check-sources.ts first.`,
        );
      const repo = parseRepository(source.repository);
      let last: { scan: ScanResult; report: LicenseReport; provider: ReturnType<typeof remembering> } | null = null;
      for (const pin of source.pins) {
        const git = new GitProvider({
          dir: options.cache,
          remote: options.remote,
          repositories: [
            {
              info: {
                id: source.id,
                fullName: source.repository,
                defaultBranch: source.defaultBranch,
                private: false,
                htmlUrl: `https://github.com/${source.repository}`,
              },
              refs: { [pin.ref]: pin.commit },
            },
          ],
        });
        gitProviders.push(git);
        const provider = remembering(git);
        const scan = await scanRepository({ provider, repository: source.repository, ref: pin.ref });
        if (scan.coverage.state !== 'complete')
          throw new ScanError(
            'invalid-input',
            `${source.repository} could not be read completely at ${pin.commit}: ${scan.coverage.gaps[0]?.message ?? 'no reason given'}`,
          );
        const current = registry.pointers.get(channelOf(scan) as string);
        let ancestry: AncestryEvidence | null = null;
        if (current && current.commit !== pin.commit) {
          ancestry = {
            schemaVersion: ANCESTRY_SCHEMA_VERSION,
            source: scan.source.id,
            ...(await git.compareCommits(repo, current.commit, pin.commit)),
            via: 'git-history',
          };
        }
        const { events } = await registry.ingestScan(scan, { ancestry });
        const held = events.find((event) => event.type === 'pointer-held');
        if (held?.type === 'pointer-held')
          throw new ScanError(
            'conflict',
            `${source.repository} at ${pin.commit} can't become the current version. ${held.message}`,
          );
        const report = await licenseEvidence(scan, provider.tree(), provider);
        await registry.recordLicense(report);
        last = { scan, report, provider };
      }
      const { scan, report, provider } = last as NonNullable<typeof last>;
      const tree = new Map(provider.tree().entries.map((entry) => [entry.path, entry]));
      const leftOut: SourceEvidence['leftOut'] = [];
      const used = new Set<string>();
      for (const skill of report.skills) {
        const problem = licenseProblem(skill, report);
        if (problem === null) for (const path of skill.files) used.add(path);
        else {
          omit.add(skill.id);
          leftOut.push({ skill: skill.path, reason: problem });
        }
      }
      // A skill that an older pin had is not listed: only the shown commit had its license checked here.
      const present = new Set(scan.modules.map((module) => module.id));
      for (const id of registry.versions.keys())
        if (id.startsWith(`${scan.source.id}:`) && !present.has(id)) omit.add(id);
      const files: NoticeInput['files'] = [];
      for (const file of report.files.filter((item) => used.has(item.path))) {
        const entry = tree.get(file.path);
        if (entry)
          files.push({
            path: file.path,
            kind: file.kind,
            spdx: file.spdx,
            text: new TextDecoder().decode(await provider.readBlob(repo, scan.revision.commit, entry, 1024 * 1024)),
          });
      }
      const listed = report.skills.length - leftOut.length;
      if (listed > 0) notices.push({ repository: source.repository, commit: scan.revision.commit, files });
      evidence.push({
        repository: source.repository,
        id: source.id,
        commit: scan.revision.commit,
        licenseFiles: report.files.map(({ path, kind, blobSha, spdx }) => ({ path, kind, blob: blobSha, spdx })),
        listed,
        leftOut,
      });
      // The same limit that the refresh plan uses, so the site's freshness matches the plan.
      if (source.checked)
        checks.set(scan.source.id, {
          checkedAt: source.checked.at,
          stars: source.checked.stars,
          target: STALE_AFTER_DAYS * DAY,
        });
      options.log?.(
        `${source.repository} ${scan.revision.commit.slice(0, 7)}: ${listed} listed, ${leftOut.length} left out`,
      );
    }
    const times = [...checks.values()].map((check) => Date.parse(check.checkedAt));
    const exported = exportCatalog(registry, { checks, omit, asOf: times.length === 0 ? null : Math.max(...times) });
    const catalog = options.security === undefined ? exported : attachSecurity(exported, options.security);
    const apache = await readFile(join(ROOT, 'LICENSE'), 'utf8');
    return { catalog, evidence, notices: noticesText(notices, apache) };
  } finally {
    await Promise.all(gitProviders.map((git) => git.close()));
    await registry.close();
  }
}

/** One source on each line of a list, so that a change is easy to review. */
export function evidenceText(evidence: readonly SourceEvidence[]): string {
  return `${JSON.stringify({ schemaVersion: CATALOG_EVIDENCE_VERSION, sources: evidence }, null, 2)}\n`;
}

async function readJson(file: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (errno(error) === 'ENOENT') return null;
    throw new ScanError('invalid-input', `Could not read ${file}.`);
  }
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      check: { type: 'boolean' },
      'accept-licenses': { type: 'boolean' },
      sources: { type: 'string' },
      output: { type: 'string' },
      cache: { type: 'string' },
    },
  });
  const folder = join(ROOT, 'catalog');
  const list = parseCuratedSources(await readJson(resolve(values.sources ?? join(folder, 'sources.json'))));
  const known =
    ((await readJson(join(folder, 'evidence.json'))) as { sources: SourceEvidence[] } | null)?.sources ?? [];
  const work = await mkdtemp(join(tmpdir(), 'dbg-curated-'));
  try {
    const security = await readJson(join(folder, 'security.json'));
    const build = await buildCurated(list, {
      cache: resolve(values.cache ?? join(work, 'git')),
      registry: join(work, 'registry'),
      seed: true,
      security: security ?? undefined,
      log: (line) => console.log(line),
    });
    const { counts } = build.catalog;
    console.log(`${counts.sources} sources, ${counts.skills} skills, ${counts.packs} packs.`);
    const previous = parseCuratedSources((await readJson(join(folder, 'sources.json'))) ?? list);
    const plan = planRefresh({
      previous,
      next: list,
      failures: [],
      previousEvidence: known,
      nextEvidence: build.evidence,
      now: Date.now(),
      staleAfterDays: STALE_AFTER_DAYS,
      acceptLicenses: values['accept-licenses'] === true,
    });
    for (const outcome of plan.outcomes)
      console.log(`${outcome.decision.padEnd(14)} ${outcome.repository}: ${outcome.note}`);
    if (!plan.publish) {
      const waiting = plan.outcomes
        .filter((outcome) => outcome.decision === 'license-review')
        .map((outcome) => outcome.repository);
      console.error(
        `Read the license files of these sources, then run this again with --accept-licenses:\n  ${waiting.join('\n  ')}`,
      );
      return 1;
    }
    const files = {
      'evidence.json': evidenceText(build.evidence),
      'NOTICES.md': build.notices,
      'duplicates.json': duplicatesText(duplicateGroups(build.catalog.skills), build.catalog.skills.length),
    };
    if (values.check) {
      const committed = { 'catalog.json': serializeCatalog(build.catalog), ...files };
      const different: string[] = [];
      for (const [name, text] of Object.entries(committed))
        if ((await readFile(join(folder, name), 'utf8').catch(() => '')).replaceAll('\r\n', '\n') !== text)
          different.push(name);
      console.log(
        different.length === 0
          ? 'The committed files match the pins.'
          : `Different from the committed files: ${different.join(', ')}.`,
      );
      return different.length === 0 ? 0 : 1;
    }
    const output = resolve(values.output ?? folder);
    await mkdir(output, { recursive: true });
    await writeCatalog(join(output, 'catalog.json'), build.catalog);
    for (const [name, text] of Object.entries(files)) await writeFileAtomic(join(output, name), text);
    console.log(`Written to ${output}`);
    return 0;
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5 });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof ScanError ? toSafeError(error).message : error);
    process.exitCode = 1;
  }
}
