// Attacks on the project lifecycle that test/project.test.ts does not cover.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ContentStore } from '../src/project/content.ts';
import { planChange, type Change } from '../src/project/plan.ts';
import { applyPlan } from '../src/project/transaction.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';

const REPO = 'fixture/attacks';
const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-lifecycle-')));
after(() => rm(base, { recursive: true, force: true, maxRetries: 5 }));
let counter = 0;

const skill = (name: string, body = 'Do the work.') => `---\nname: ${name}\ndescription: Test skill ${name}.\n---\n\n${body}\n`;

async function setup(files: Record<string, string>) {
  const provider = new FixtureProvider({ id: 77, fullName: REPO });
  const commit = (all: Record<string, string>, at: string) => provider.addCommit({ files: new Map(Object.entries(all).map(([path, text]) => [path, textBytes(text)])), committedAt: at });
  provider.setTag('v1', commit(files, '2026-12-01T00:00:00Z'));
  const root = join(base, `project ${(counter += 1)}`);
  await mkdir(root);
  await writeFile(join(root, 'dbg-skills.json'), JSON.stringify({ schemaVersion: 'dbg.project/v1', hosts: ['claude-code'], allowPrivileged: false }));
  const context = { root, provider, cache: new ContentStore(join(base, `cache-${counter}`)) };
  const add = (...skills: string[]): Change => ({ kind: 'add', repository: REPO, ref: 'v1', skills });
  const install = async (change: Change) => {
    const made = await planChange(context, change);
    assert.equal(made.status, 'ready', JSON.stringify(made.blockers));
    return applyPlan(context, made);
  };
  return { root, context, provider, commit, add, install };
}

test('two first changes at once: one wins, the other is told that the project is busy', async () => {
  for (let round = 0; round < 5; round += 1) {
    const { root, context, add } = await setup({ 'skills/a/SKILL.md': skill('a') });
    const plan = await planChange(context, add('a'));
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => applyPlan(context, plan)));
    const codes = results.map((item) => (item.status === 'fulfilled' ? 'applied' : (item.reason as { code?: string }).code));
    assert.equal(codes.filter((code) => code === 'applied').length, 1, codes.join());
    assert.equal(codes.filter((code) => code === 'conflict').length, 3, codes.join());
    assert.equal(await readFile(join(root, '.claude/skills/a/SKILL.md'), 'utf8'), skill('a'));
    assert.ok(!(await readdir(join(root, '.dbg-skills'))).some((name) => name.startsWith('apply.lock')));
  }
});
