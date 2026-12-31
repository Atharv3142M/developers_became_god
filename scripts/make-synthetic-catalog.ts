// Makes a large made-up snapshot for tests and load checks. Offline, and the
// same size always gives the same bytes. The snapshot says that it is synthetic.
//
//   node scripts/make-synthetic-catalog.ts [skills] [--output <file>]
//
// The default is 2,000 skills, 40 in each source.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { exportCatalog, type SourceCheck } from '../src/catalog/export.ts';
import type { Catalog } from '../src/catalog/types.ts';
import { writeCatalog } from '../src/catalog/validate.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { Registry } from '../src/registry/store.ts';
import { ANCESTRY_SCHEMA_VERSION, type AncestryEvidence } from '../src/registry/types.ts';
import { licenseEvidence, remembering } from '../src/scanner/license.ts';
import { scanRepository } from '../src/scanner/scan.ts';

const PER_SOURCE = 40;
const VERBS = ['review', 'write', 'test', 'debug', 'deploy', 'design', 'migrate', 'measure', 'document', 'secure'];
const NOUNS = ['parser', 'database', 'endpoint', 'component', 'pipeline', 'schema', 'cache', 'queue', 'form', 'report', 'image', 'release', 'worker', 'index', 'token', 'layout', 'metric', 'client', 'server', 'dataset'];
const DECLARED = ['MIT', 'Apache-2.0', 'Custom terms', null];

/** One made-up source, with every state that the catalog can show. */
function filesOf(source: number, skills: number): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const add = (path: string, text: string) => files.set(path, textBytes(text));
  const name = (index: number) => `${VERBS[(index + source) % 10]}-${NOUNS[(index * 7 + source) % 20]}-${index}`;
  const license = DECLARED[source % DECLARED.length];
  if (source % 2 === 0) add('.claude-plugin/plugin.json', JSON.stringify({ name: `pack-${source}`, version: `1.${source}.0` }));
  if (source % 3 === 0) add('.codex-plugin/plugin.json', JSON.stringify({ name: `pack-${source}` }));
  add('shared/style.md', '# Style\n\nPlain words.\n');
  for (let index = 0; index < skills; index += 1) {
    const verb = VERBS[(index * 3) % 10];
    const body = [
      `---`, `name: ${name(index)}`, `description: Made-up example. Use when you ${verb} a ${NOUNS[(index * 11) % 20]} or a ${NOUNS[(index * 13) % 20]}.`,
      ...(license ? [`license: ${license}`] : []), `---`, '', `Work on item ${index}.`,
      ...(index % 5 === 1 ? ['', 'Follow [the style](../../shared/style.md).'] : []),
      ...(index % 7 === 2 ? ['', `Then use \`${name((index + 1) % skills)}\`.`] : []),
      ...(index % 11 === 3 ? ['', 'See [the missing page](references/missing.md).'] : []),
      ...(index % 6 === 4 ? ['', 'Start a subagent for each part.'] : []),
    ];
    add(`skills/${name(index)}/SKILL.md`, `${body.join('\n')}\n`);
    if (index % 4 === 0) add(`skills/${name(index)}/scripts/run.sh`, `echo ${index}\n`);
  }
  return files;
}

export async function syntheticCatalog(skills = 2_000): Promise<Catalog> {
  const dir = await mkdtemp(join(tmpdir(), 'dbg-synthetic-'));
  const registry = await Registry.open(dir, { write: true });
  try {
    const checks = new Map<string, SourceCheck>();
    const sources = Math.ceil(skills / PER_SOURCE);
    for (let source = 0; source < sources; source += 1) {
      const amount = Math.min(PER_SOURCE, skills - source * PER_SOURCE);
      const repository = `synthetic-${source % 9}/skills-${source}`;
      const repo = { owner: `synthetic-${source % 9}`, name: `skills-${source}` };
      const provider = new FixtureProvider({ id: 900_000_000 + source, fullName: repository });
      const files = filesOf(source, amount);
      const first = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z' });
      const commits = [first];
      if (source % 5 === 0) {
        const next = new Map(files);
        const path = [...files.keys()].find((item) => item.endsWith('/SKILL.md')) as string;
        next.set(path, textBytes(`${new TextDecoder().decode(files.get(path))}\nOne more line.\n`));
        commits.push(provider.addCommit({ files: next, committedAt: '2026-12-02T00:00:00Z', parents: [first] }));
      }
      // Every tenth source could only be read in part.
      if (source % 10 === 9) commits[0] = provider.addCommit({ files, committedAt: '2026-12-01T00:00:00Z', truncated: true });
      const id = `github:${900_000_000 + source}`;
      for (const [position, commit] of commits.entries()) {
        provider.setBranch('main', commit);
        const memory = remembering(provider);
        const scan = await scanRepository({ provider: memory, repository, ref: 'main' });
        const ancestry: AncestryEvidence | null = position === 0 ? null : { schemaVersion: ANCESTRY_SCHEMA_VERSION, source: id, ...(await provider.compareCommits(repo, commits[position - 1], commit)), via: 'fixture' };
        await registry.ingestScan(scan, { ancestry });
        await registry.recordLicense(await licenseEvidence(scan, memory.tree(), memory));
      }
      if (source % 8 !== 7) checks.set(id, { checkedAt: `2026-12-${String(1 + (source % 28)).padStart(2, '0')}T06:00:00Z`, stars: source * 13, target: 14 * 24 * 3_600_000 });
    }
    return exportCatalog(registry, { data: 'synthetic', checks, asOf: Date.parse('2026-12-28T12:00:00Z') });
  } finally {
    await registry.close();
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { output: { type: 'string' } } });
  const skills = Number(positionals[0] ?? 2_000);
  if (!Number.isInteger(skills) || skills < 1) throw new Error('Give a number of skills.');
  const output = resolve(values.output ?? 'dist/catalog.synthetic.json');
  const json = await writeCatalog(output, await syntheticCatalog(skills));
  console.log(`${output}: ${Buffer.byteLength(json)} bytes`);
}
