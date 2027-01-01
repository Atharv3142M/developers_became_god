import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readHooks, readManifest, type ManifestCandidate } from '../src/scanner/manifests.ts';

const marketplace: ManifestCandidate = { path: '.agents/plugins/marketplace.json', format: 'marketplace', host: 'codex', root: '', kind: 'marketplace' };
const plugin: ManifestCandidate = { path: 'plugins/a/plugin.json', format: 'plugin', host: 'claude-code', root: 'plugins/a', kind: 'plugin' };

test('a marketplace plugin from a remote source has no local path to read', () => {
  const parsed = readManifest(marketplace, {
    plugins: [
      { name: 'local', source: { source: 'local', path: './plugins/a' } },
      { name: 'remote', source: { source: 'github', path: './plugins/b' } },
      { name: 'url', source: 'https://example.com/plugin.git' },
    ],
  });
  assert.deepEqual(parsed.plugins.map((item) => [item.name, item.resolvedPath]), [
    ['local', 'plugins/a'],
    ['remote', null],
    ['url', null],
  ]);
});

test('a component key that the manifest does not have is not declared', () => {
  const parsed = readManifest(plugin, { name: 'a', version: '1.0.0' });
  assert.deepEqual(parsed.declares, {});
  assert.equal(parsed.name, 'a');
});

test('a hook command is listed only when it is a string', () => {
  const parsed = readHooks({ hooks: { PreToolUse: [{ command: 'lint' }, { command: 1 }, { command: { run: 'x' } }] } });
  assert.deepEqual(parsed.commands, ['lint']);
});

test('hook commands nested deeper than the limit are not read', () => {
  const at = (depth: number) => {
    let node: Record<string, unknown> = { command: `depth-${depth}` };
    for (let level = 0; level < depth; level += 1) node = { next: node };
    return node;
  };
  const parsed = readHooks({ hooks: { PostToolUse: [at(3), at(12)] } });
  assert.deepEqual(parsed.commands, ['depth-3']);
});
