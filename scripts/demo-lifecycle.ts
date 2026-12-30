// Runs the whole life of a skill through the real commands, offline: a changed
// upstream, a reviewed plan for two hosts, a restore on a second machine, an
// update, and an undo that keeps the user's edit. The upstream repository is
// synthetic. Every step is checked, so the script fails if one goes wrong.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from '../src/cli.ts';
import { FixtureProvider, textBytes } from '../src/providers/fixture.ts';
import { Registry } from '../src/registry/store.ts';
import { scanRepository } from '../src/scanner/scan.ts';

const REPO = 'fixture/lifecycle';
const skill = (name: string, body: string) => textBytes(`---\nname: ${name}\ndescription: ${name} for the lifecycle demo.\nlicense: MIT\n---\n\n${body}\n`);
const v1Files = new Map([
  ['skills/debug/SKILL.md', skill('debug', 'Find the cause first. Then use `verify`.\n\nRead [the guide](guide.md).')],
  ['skills/debug/guide.md', textBytes('# Guide\n\nVersion one.\n')],
  ['skills/verify/SKILL.md', skill('verify', 'Run the check again.')],
]);
const provider = new FixtureProvider({ id: 9001, fullName: REPO });
const v1 = provider.addCommit({ files: v1Files, committedAt: '2026-12-01T00:00:00Z' });
const v2 = provider.addCommit({
  files: new Map([...v1Files, ['skills/debug/guide.md', textBytes('# Guide\n\nVersion two.\n')], ['skills/debug/trace.sh', textBytes('#!/bin/sh\necho trace\n')]]),
  committedAt: '2026-12-02T00:00:00Z',
  parents: [v1],
});
provider.setBranch('main', v1);

const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-lifecycle-')));
process.env.DBG_CACHE_DIR = join(base, 'cache-one');
process.env.DBG_TRUST_FILE = join(base, 'no-trust.json');
const one = join(base, 'machine-one');
const two = join(base, 'machine-two');
const say = (text: string) => process.stdout.write(`${text}\n`);

/** Runs one command, prints it with its output, and checks the exit code. */
async function run(project: string, args: string[], expected: number): Promise<string> {
  let output = '';
  const streams = [process.stdout, process.stderr].map((stream) => ({ stream, write: stream.write }));
  for (const { stream } of streams) stream.write = ((text: string) => { output += text; return true; }) as typeof stream.write;
  let code;
  try {
    code = await main([...args, '--project', project], provider);
  } finally {
    for (const { stream, write } of streams) stream.write = write;
  }
  say(`\n$ dbg-skills ${args.join(' ').replaceAll(base, '<demo>').replaceAll('\\', '/')}`);
  say(output.replaceAll(base, '<demo>').replaceAll('\\', '/').trimEnd().replace(/^/gm, '  '));
  assert.equal(code, expected, `exit code of ${args[0]}`);
  return output;
}
const read = (project: string, path: string) => readFile(join(project, path), 'utf8').catch(() => null);
const GUIDE = ['.claude/skills/debug/guide.md', '.agents/skills/debug/guide.md'];

try {
  await mkdir(one);
  await mkdir(two);
  const recipe = join(base, 'recipe.json');
  await writeFile(recipe, JSON.stringify({ schemaVersion: 'dbg.recipe/v1', id: 'lifecycle', reviewedBy: 'demo', source: { repositoryId: 9001 }, edges: [{ from: 'skills/debug', to: 'skills/verify', type: 'requires', scope: 'same-commit' }] }));

  say('1. Install for Claude Code and Codex. The plan also brings the skill that debug needs.');
  await run(one, ['init', '--host', 'claude-code,codex'], 0);
  await run(one, ['plan', REPO, '--ref', 'main', '--skill', 'debug', '--recipe', recipe, '--output', join(base, 'install.json')], 0);
  await run(one, ['apply', join(base, 'install.json')], 0);
  for (const path of [...GUIDE, '.claude/skills/verify/SKILL.md', '.agents/skills/verify/SKILL.md']) assert.ok(await read(one, path), path);

  say('\n2. A second machine has only the two committed files and an empty cache. It gets the same bytes, although main moved.');
  provider.setBranch('main', v2);
  process.env.DBG_CACHE_DIR = join(base, 'cache-two');
  for (const file of ['dbg-skills.json', 'dbg-skills.lock.json']) await writeFile(join(two, file), await readFile(join(one, file)));
  await run(two, ['restore'], 0);
  for (const path of GUIDE) assert.equal(await read(two, path), await read(one, path));
  await run(two, ['verify'], 0);
  process.env.DBG_CACHE_DIR = join(base, 'cache-one');

  say('\n3. The registry records the new version, and the project notices that main moved.');
  const registry = await Registry.open(join(base, 'registry'), { write: true });
  await registry.ingestScan(await scanRepository({ provider: withBranch(v1), repository: REPO, ref: 'main' }));
  await registry.ingestScan(await scanRepository({ provider: withBranch(v2), repository: REPO, ref: 'main' }));
  await registry.close();
  await run(one, ['check'], 3);

  say('\n4. The update adds a script, so the plan is blocked and the report says why.');
  await run(one, ['plan', '--update', REPO, '--output', join(base, 'blocked.json')], 3);
  await run(one, ['impact', join(base, 'blocked.json')], 3);
  assert.match(await read(one, GUIDE[0]) ?? '', /Version one/);

  say('\n5. After reading the script, the user allows it and applies the update.');
  const config = join(one, 'dbg-skills.json');
  await writeFile(config, (await readFile(config, 'utf8')).replace('"allowPrivileged": false', '"allowPrivileged": true'));
  await run(one, ['plan', '--update', REPO, '--output', join(base, 'update.json')], 0);
  await run(one, ['impact', join(base, 'update.json')], 0);
  await run(one, ['apply', join(base, 'update.json')], 0);
  for (const path of GUIDE) assert.match(await read(one, path) ?? '', /Version two/);

  say('\n6. The user edits a file. Undo refuses to throw the edit away.');
  await writeFile(join(one, GUIDE[0]), '# Guide\n\nMy own notes.\n');
  await run(one, ['revert'], 1);
  assert.match(await read(one, GUIDE[0]) ?? '', /My own notes/);
  assert.match(await read(one, GUIDE[1]) ?? '', /Version two/, 'a refused undo changes nothing');

  say('\n7. With the edit put aside, undo brings back version one for both hosts.');
  await writeFile(join(one, GUIDE[0]), await readFile(join(one, GUIDE[1])));
  await run(one, ['revert'], 0);
  for (const path of GUIDE) assert.match(await read(one, path) ?? '', /Version one/);
  assert.equal(await read(one, '.claude/skills/debug/trace.sh'), null);
  await run(one, ['verify'], 0);
  say('\nEvery step behaved as described. Whether a host loads and follows a skill is a separate check, see docs/project.md.');
} finally {
  await rm(base, { recursive: true, force: true, maxRetries: 5 });
}

/** The same repository, at the time when main pointed at this commit. */
function withBranch(commit: string): FixtureProvider {
  provider.setBranch('main', commit);
  return provider;
}
