import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const root = new URL('../', import.meta.url);
const plugin = new URL('plugins/developers-became-god/', root);

async function readJson(relativePath, base = root) {
  return JSON.parse(await readFile(new URL(relativePath, base), 'utf8'));
}

test('Both marketplace entries resolve to the same bundled plugin', async () => {
  const claude = await readJson('.claude-plugin/marketplace.json');
  const codex = await readJson('.agents/plugins/marketplace.json');
  const manifest = await readJson('plugin.json', plugin);

  assert.ok(claude.owner.name);
  assert.equal(claude.name, codex.name);
  assert.equal(claude.plugins.length, 1);
  assert.equal(codex.plugins.length, 1);
  assert.equal(claude.plugins[0].name, manifest.name);
  assert.equal(codex.plugins[0].name, manifest.name);
  assert.equal(codex.plugins[0].source.source, 'local');
  assert.equal(new URL(claude.plugins[0].source + '/', root).href, plugin.href);
  assert.equal(new URL(codex.plugins[0].source.path + '/', root).href, plugin.href);
});

test('Manifest overlays agree with portable identity and preview scope', async () => {
  const portable = await readJson('plugin.json', plugin);
  const packageInfo = await readJson('package.json');
  const claude = await readJson('.claude-plugin/plugin.json', plugin);
  const codex = await readJson('.codex-plugin/plugin.json', plugin);

  assert.equal(portable.version, packageInfo.version);
  assert.equal(portable.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json');
  for (const overlay of [claude, codex]) {
    assert.equal(overlay.name, portable.name);
    assert.equal(overlay.version, portable.version);
    assert.equal(overlay.repository, portable.repository);
    assert.ok(!overlay.hooks && !overlay.mcpServers && !overlay.apps);
  }
  assert.equal(codex.skills, './skills/');
  assert.equal(portable.license, packageInfo.license);
  assert.equal(claude.license, packageInfo.license);
  assert.deepEqual(await readFile(new URL('LICENSE', plugin)), await readFile(new URL('LICENSE', root)));
});

test('The preview skill declares its trigger and has its local reference', async () => {
  const skill = new URL('skills/plan-project-skills/SKILL.md', plugin);
  const content = await readFile(skill, 'utf8');
  assert.match(content, /^---\r?\nname: plan-project-skills\r?\ndescription: .+/);
  assert.match(content, /\]\(references\/planning\.md\)/);
  const reference = await readFile(new URL('references/planning.md', skill), 'utf8');
  assert.match(reference, /Superpowers/);
});
