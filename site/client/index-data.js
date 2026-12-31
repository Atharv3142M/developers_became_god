// Loads the search index: a small description and its rows in parts.

import { decode, INDEX_VERSION } from './search.js';

let loading;

async function json(url) {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${answer.status} for ${url}`);
  return answer.json();
}

export const dataUrl = (path) => `${document.documentElement.dataset.index}${path}`;

/** How many listings the index holds before copies are merged. Set when it loads. */
export let listedCount = 0;

export function loadIndex() {
  loading ??= (async () => {
    const meta = await json(dataUrl('index.json'));
    if (meta.version !== INDEX_VERSION) throw new Error('The index has another version.');
    listedCount = meta.skills;
    const parts = await Promise.all(meta.chunks.map((name) => json(dataUrl(name))));
    return decode(meta, parts.flat());
  })();
  // A failed download can be tried again.
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}
