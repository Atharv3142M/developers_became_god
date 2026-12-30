import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { projectMain } from '../src/project/cli.ts';
import { frontmatterMetadata, previewImport, skillsHash } from '../src/project/import.ts';

const base = await realpath(await mkdtemp(join(tmpdir(), 'dbg-import-')));
after(() => rm(base, { recursive: true, force: true }));
let counter = 0;

async function project(files: Record<string, string>): Promise<string> {
  const root = join(base, `project-${(counter += 1)}`);
  await mkdir(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

const COMMIT = 'a'.repeat(40);
const plain = '---\nname: debug\ndescription: Test.\n---\nWork.\n';
const github = (values: Record<string, string>) => `---\ndescription: Test.\nmetadata:\n${Object.entries(values).map(([key, value]) => `    ${key}: ${value}\n`).join('')}name: debug\n---\nWork.\n`;
const cli = { 'github-path': 'skills/debug', 'github-ref': 'refs/tags/v1.0.0', 'github-repo': 'https://github.com/fixture/pack', 'github-repo-id': '"4242"' };
const lock = (skills: object, version = 2) => JSON.stringify({ version, skills });
const entry = { source: 'fixture/pack', sourceType: 'github', ref: 'main', commit: COMMIT, skillPath: 'skills/debug/SKILL.md' };

test('a skill from npm skills is planned at its locked commit, and local edits are found', async () => {
  const root = await project({ '.agents/skills/debug/SKILL.md': plain, '.agents/skills/debug/notes/a.md': 'One\r\nTwo\r\n' });
  await mkdir(join(root, '.claude/skills'), { recursive: true });
  await symlink(join(root, '.agents/skills/debug'), join(root, '.claude/skills/debug'), 'junction');
  const computedHash = await skillsHash(join(root, '.agents/skills/debug'));
  await writeFile(join(root, 'skills-lock.json'), lock({ debug: { ...entry, computedHash }, gone: { ...entry, skillPath: 'skills/gone/SKILL.md' } }));

  const before = await readdir(root, { recursive: true });
  const preview = await previewImport(root);
  assert.deepEqual(await readdir(root, { recursive: true }), before, 'nothing is written');
  const [debug, gone] = preview.skills;
  assert.deepEqual(debug.folders, ['.claude/skills/debug', '.agents/skills/debug']);
  assert.deepEqual([debug.tool, debug.ref, debug.exact, debug.localChanges, debug.problem], ['skills', COMMIT, true, 'no', null]);
  assert.deepEqual([gone.name, gone.folders], ['gone', []]);
  assert.deepEqual(preview.plans.map((plan) => plan.command), [`dbg-skills plan fixture/pack --ref ${COMMIT} --skill skills/debug,skills/gone`]);

  await writeFile(join(root, '.agents/skills/debug/notes/a.md'), 'One\nTwo\n');
  assert.equal((await previewImport(root)).skills[0].localChanges, 'no', 'line endings do not count, as in the original tool');
  await writeFile(join(root, '.agents/skills/debug/notes/a.md'), 'Edited');
  assert.equal((await previewImport(root)).skills[0].localChanges, 'yes');
  await writeFile(join(root, 'skills-lock.json'), lock({ debug: { ...entry, computedHash } }, 1));
  assert.equal((await previewImport(root)).skills[0].localChanges, 'unknown', 'version 1 hashes are not comparable');
});

test('the folder hash equals the one that skills 1.13.1 wrote for the same bytes', async () => {
  // Recorded by running `skills add` on test/fixtures/sample-pack.
  const pack = new URL('./fixtures/sample-pack/skills/verify/SKILL.md', import.meta.url);
  const root = await project({ 'verify/SKILL.md': await readFile(pack, 'utf8') });
  assert.equal(await skillsHash(join(root, 'verify')), 'd1172ac62772fd9be23f318922b6e88986ac3254a1a2e54db169c037e573132b');
});

test('a skill from the GitHub CLI is read from its frontmatter', async () => {
  assert.equal(frontmatterMetadata(github(cli)).get('github-repo-id'), '4242');
  assert.equal(frontmatterMetadata(`---\nname: x\n---\nmetadata:\n    github-repo: https://github.com/a/b\n`).size, 0, 'the body is not metadata');
  const root = await project({
    '.claude/skills/debug/SKILL.md': github(cli),
    '.agents/skills/debug/SKILL.md': github(cli),
    '.claude/skills/mixed/SKILL.md': github(cli),
    '.agents/skills/mixed/SKILL.md': github({ ...cli, 'github-ref': 'refs/tags/v2.0.0' }),
    '.claude/skills/local/SKILL.md': github({ 'local-path': '/somewhere' }),
    '.claude/skills/own/SKILL.md': plain,
    '.claude/skills/not-a-skill/README.md': 'x',
  });
  const preview = await previewImport(root);
  assert.deepEqual(preview.skills.map((skill) => [skill.name, skill.tool, skill.problem === null]), [['debug', 'gh', true], ['local', 'gh', false], ['mixed', 'gh', false], ['own', null, false]]);
  assert.deepEqual(preview.plans.map((plan) => plan.command), ['dbg-skills plan fixture/pack --ref refs/tags/v1.0.0 --skill skills/debug']);
  assert.ok(preview.notes.some((note) => /may have moved/.test(note)));
});

test('values that could change the suggested command are refused', async () => {
  const bad = {
    a: { ...entry, source: 'fixture/pack;id' },
    b: { ...entry, commit: undefined, ref: 'main;id' },
    c: { ...entry, commit: '--output' },
    d: { ...entry, skillPath: 'skills/$(id)/SKILL.md' },
    e: { ...entry, skillPath: '../../x/SKILL.md' },
    f: { ...entry, skillPath: 'skills/a b/SKILL.md' },
    g: { ...entry, commit: undefined, ref: undefined },
    h: { ...entry, sourceType: 'gitlab' },
    i: { ...entry, source: ['fixture/pack'] },
    j: { ...entry, commit: '`id`' },
  };
  const root = await project({ 'skills-lock.json': lock(bad), '.claude/skills/k/SKILL.md': github({ ...cli, 'github-repo': 'https://evil.example/https://github.com/fixture/pack' }) });
  const preview = await previewImport(root);
  assert.equal(preview.skills.length, 11);
  assert.deepEqual(preview.skills.filter((skill) => skill.problem === null), []);
  assert.deepEqual(preview.plans, []);
  await writeFile(join(root, 'skills-lock.json'), '{');
  await assert.rejects(previewImport(root), /not valid JSON/);
});

test('a link that leaves the project is not read', async () => {
  const outside = await project({ 'SKILL.md': github(cli) });
  const root = await project({ '.claude/skills/own/SKILL.md': plain });
  await symlink(outside, join(root, '.claude/skills/away'), 'junction');
  const [away] = (await previewImport(root)).skills;
  assert.match(away.problem ?? '', /leaves the project/);
  assert.equal(away.repository, null);
});

test('import runs from the command line without a project file', async () => {
  const root = await project({ 'skills-lock.json': lock({ 'debug\u001b[2J': entry }) });
  let printed = '';
  const write = process.stdout.write;
  process.stdout.write = ((chunk: string) => ((printed += chunk), true)) as typeof write;
  try {
    assert.equal(await projectMain(['import', '--project', root]), 0);
  } finally {
    process.stdout.write = write;
  }
  assert.match(printed, /dbg-skills plan fixture\/pack/);
  assert.match(printed, /Nothing was changed/);
  assert.ok(!printed.includes('\u001b'), 'control characters are not printed');
});
