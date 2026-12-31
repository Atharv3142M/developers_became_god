// The text that the docs search reads. Offline.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { docsIndex, textOf } from '../site/docs-index.ts';
import type { Page } from '../site/ui.ts';

test('the docs search text has no markup and decodes the entities the template writes', () => {
  assert.equal(textOf('<p>Use <code>a &amp; b</code> &lt;now&gt; &#39;ok&#39;</p>\n<ul><li>x</li></ul>'), 'Use a & b <now> \'ok\' x');
});

test('only pages of the Docs section that are not hidden enter the index', () => {
  const page = (path: string, section: string, hidden = false): Page => ({ path, section, title: path, description: 'd', hidden, body: { toString: () => '<p>words</p>' } as never });
  const index = docsIndex([page('docs/', 'docs'), page('packs/', 'packs'), page('docs/hidden/', 'docs', true)]);
  assert.deepEqual(index.map((entry) => entry.path), ['docs/']);
  assert.equal(index[0].text, 'words');
});
