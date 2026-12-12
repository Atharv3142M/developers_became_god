// Live integration check against the pinned Superpowers release. Needs network
// access to github.com. Not part of `npm test`; run with `npm run test:live`.
// Set GITHUB_TOKEN to avoid the unauthenticated API rate limit.

import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { GitHubProvider } from '../../src/providers/github.ts';
import { scanRepository, serializeScan } from '../../src/scanner/scan.ts';

const PINNED_TAG = 'v7.1.0';
const PINNED_COMMIT = '522986dabe61efd8bee711a6ffe30df679cf6195';

test('obra/superpowers at the pinned release', { timeout: 300_000 }, async () => {
  const provider = new GitHubProvider({ token: process.env.GITHUB_TOKEN || undefined });
  const byTag = await scanRepository({ provider, repository: 'obra/superpowers', ref: PINNED_TAG, select: ['systematic-debugging'] });
  if (process.env.DBG_LIVE_OUTPUT) {
    await mkdir(process.env.DBG_LIVE_OUTPUT, { recursive: true });
    await writeFile(`${process.env.DBG_LIVE_OUTPUT}/superpowers-${PINNED_TAG}.json`, serializeScan(byTag));
  }

  assert.equal(byTag.revision.commit, PINNED_COMMIT, 'the release tag still resolves to the pinned commit');
  assert.equal(byTag.revision.refKind, 'tag');
  assert.equal(byTag.coverage.truncated, false);

  const direct = byTag.modules.filter((module) => /^skills\/[^/]+$/.test(module.path));
  assert.equal(direct.length, 15, 'fifteen direct skill roots under skills/');
  assert.ok(direct.every((module) => module.discovery === 'skills-directory'));

  const formats = new Set(byTag.manifests.map((manifest) => manifest.format));
  assert.ok(formats.has('claude-plugin') && formats.has('codex-plugin'), 'Claude and Codex plugin manifests');
  const hookPaths = byTag.hooks.map((hook) => hook.path);
  assert.ok(hookPaths.includes('hooks/hooks.json') && hookPaths.includes('hooks/hooks-cursor.json'), 'separate hook definitions');
  assert.ok(byTag.hooks.every((hook) => hook.executed === false));

  const debugging = byTag.modules.find((module) => module.path === 'skills/systematic-debugging');
  const verification = byTag.modules.find((module) => module.path === 'skills/verification-before-completion');
  assert.ok(debugging && verification);
  const edge = byTag.dependencies.find((item) => item.from === debugging.id && item.to === verification.id);
  assert.ok(edge, 'the debugging skill names the verification sibling');
  assert.equal(edge.status, 'unresolved', 'without a reviewed recipe the edge stays unresolved');
  assert.notEqual(byTag.selection?.status, 'complete', 'an unreviewed slice is not offered as complete');

  const byCommit = await scanRepository({ provider, repository: 'obra/superpowers', ref: PINNED_COMMIT, select: ['systematic-debugging'] });
  assert.deepEqual(
    byCommit.modules.map((module) => [module.id, module.digest]),
    byTag.modules.map((module) => [module.id, module.digest]),
    'scanning the tag and the commit gives the same artifacts',
  );
});
