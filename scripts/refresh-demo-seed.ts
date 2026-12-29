// Regenerates demo/seed from live GitHub. Needs network; set GITHUB_TOKEN to
// avoid the unauthenticated rate limit. The demo itself never needs network:
// it ingests the files this script writes.
//
//   node scripts/refresh-demo-seed.ts
//
// Seed scans hold metadata only (paths, hashes, descriptions, short evidence
// excerpts and links). They do not copy skill bodies.

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GitHubProvider } from '../src/providers/github.ts';
import { parseRepository } from '../src/scanner/input.ts';
import { collectLicenseEvidence } from '../src/scanner/license.ts';
import { scanRepository, serializeScan } from '../src/scanner/scan.ts';
import { ANCESTRY_SCHEMA_VERSION, SEED_SCHEMA_VERSION, type AncestryEvidence, type SeedManifest } from '../src/registry/types.ts';

const SEED_DIR = fileURLToPath(new URL('../demo/seed/', import.meta.url));

const STEPS: Array<{ repository: string; ref: string; file: string; ancestryFrom?: string; note: string }> = [
  { repository: 'obra/superpowers', ref: 'v7.0.2', file: 'superpowers-v7.0.2', note: 'Initial release observation.' },
  {
    repository: 'obra/superpowers',
    ref: 'v7.1.0',
    file: 'superpowers-v7.1.0',
    ancestryFrom: 'superpowers-v7.0.2',
    note: 'Changed release. GitHub compare evidence shows it descends from v7.0.2, so the releases pointer advances.',
  },
  { repository: 'addyosmani/agent-skills', ref: '0.6.19', file: 'agent-skills-0.6.19', note: 'A composable workflow collection.' },
  { repository: 'Atharv3142M/developers_became_god', ref: 'main', file: 'developers-became-god-main', note: 'This repository: the repo-owned demo skill.' },
];

const provider = new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined });
await mkdir(SEED_DIR, { recursive: true });
const commits = new Map<string, string>();
const manifest: SeedManifest = {
  schemaVersion: SEED_SCHEMA_VERSION,
  description: 'Two public sources and this repository, with one changed Superpowers release.',
  steps: [],
  reviews: ['reviews/plan-project-skills.review.json'],
  licenses: [],
};
for (const step of STEPS) {
  const scan = await scanRepository({ provider, repository: step.repository, ref: step.ref });
  await writeFile(join(SEED_DIR, `${step.file}.scan.json`), serializeScan(scan), 'utf8');
  commits.set(step.file, scan.revision.commit);
  const entry: SeedManifest['steps'][number] = { scan: `${step.file}.scan.json`, note: step.note };
  if (step.ancestryFrom) {
    const base = commits.get(step.ancestryFrom) as string;
    const comparison = await provider.compareCommits(parseRepository(step.repository), base, scan.revision.commit);
    const evidence: AncestryEvidence = { schemaVersion: ANCESTRY_SCHEMA_VERSION, source: scan.source.id, ...comparison, via: 'github-compare' };
    const name = `${step.ancestryFrom}-to-${step.file}.ancestry.json`;
    await writeFile(join(SEED_DIR, name), `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
    entry.ancestry = name;
  }
  manifest.steps.push(entry);
  // Pinned to the scanned commit, in case the ref moves between the two reads.
  const license = await collectLicenseEvidence({ provider, repository: step.repository, ref: scan.revision.commit });
  await writeFile(join(SEED_DIR, `${step.file}.license.json`), `${JSON.stringify(license, null, 2)}\n`, 'utf8');
  manifest.licenses?.push(`${step.file}.license.json`);
  process.stdout.write(`${step.repository}@${step.ref} → ${scan.revision.commit} (${scan.modules.length} skills, ${scan.coverage.state})\n`);
}
await writeFile(join(SEED_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
process.stdout.write('Review demo/seed/reviews/*.json: a review applies to one digest, so re-check it when the skill changes.\n');
