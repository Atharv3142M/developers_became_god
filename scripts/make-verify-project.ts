// Writes a small project with one installed synthetic skill, so that CI can try
// the verify action. Offline. Usage: node scripts/make-verify-project.ts <new folder>

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ContentStore } from '../src/project/content.ts';
import { planChange } from '../src/project/plan.ts';
import { applyPlan } from '../src/project/transaction.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';

if (!process.argv[2]) throw new Error('Name a new folder.');
const root = resolve(process.argv[2]);
await mkdir(root);
await writeFile(join(root, 'dbg-skills.json'), `${JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code', 'codex'], allowPrivileged: false }, null, 2)}\n`);
const provider = new FixtureProvider({ id: 1, fullName: 'fixture/verify' });
provider.setBranch('main', provider.addCommit({
  files: new Map([['skills/hello/SKILL.md', textBytes('---\nname: hello\ndescription: Say hello.\n---\n\nSay hello.\n')]]),
  committedAt: '2026-12-01T00:00:00Z',
}));
const cache = await mkdtemp(join(tmpdir(), 'dbg-cache-'));
try {
  const context = { root, provider, cache: new ContentStore(cache) };
  await applyPlan(context, await planChange(context, { kind: 'add', repository: 'fixture/verify', ref: 'main', skills: ['hello'] }));
} finally {
  await rm(cache, { recursive: true, force: true });
}
