// Command palette: Ctrl or Cmd + K, or / on a page without a search box. It
// lists the pages, the skills and topics that match what was typed, and opens
// the first result on Enter. The index loads on first use only.

import { sitePath } from './html.js';
import { loadIndex } from './index-data.js';
import { suggest, parseState, toParams } from './search.js';

const base = document.documentElement.dataset.base;
const PAGES = [
  ['explore', 'Explore skills'], ['packs', 'Packs'], ['sources', 'Sources'], ['topics', 'Topics'],
  ['changes', 'Recent changes'], ['compare', 'Compare two versions'], ['security', 'Security'], ['docs', 'Docs'],
];

let dialog;
let input;
let list;
let status;
let rows = null;
let items = [];
let active = -1;
let returnTo = null;

const element = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
};

function build() {
  input = element('input', { id: 'palette-q', type: 'search', autocomplete: 'off', spellcheck: false, placeholder: 'Search skills, topics or pages' });
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-controls', 'palette-list');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-label', 'Search skills, topics or pages');
  list = element('ul', { id: 'palette-list', className: 'palette-list' });
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Results');
  status = element('p', { className: 'palette-status quiet' });
  status.setAttribute('role', 'status');
  dialog = element('dialog', { className: 'palette' });
  dialog.setAttribute('aria-label', 'Search DBG Skills');
  const close = element('button', { type: 'button', className: 'palette-close', textContent: 'Close' });
  close.addEventListener('click', () => dialog.close());
  dialog.append(
    element('form', { className: 'palette-form', method: 'dialog', onsubmit: (event) => event.preventDefault() }, input, close),
    status,
    list,
    element('p', { className: 'palette-hint quiet', textContent: 'Up and down move. Enter opens. Escape closes.' }),
  );
  input.addEventListener('input', refresh);
  input.addEventListener('keydown', keys);
  // A click on the backdrop, outside the box, closes the palette.
  dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { returnTo?.focus?.({ preventScroll: true }); returnTo = null; });
  document.body.append(dialog);
}

function entries(query) {
  const typed = query.trim();
  const found = [];
  if (rows && typed !== '') {
    const { skills, topics } = suggest(rows, typed);
    for (const row of skills) found.push({ label: row.name, meta: row.source.alias, href: sitePath(base, 'skills', row.slug) });
    for (const topic of topics) found.push({ label: topic, meta: 'Topic', href: `${sitePath(base, 'explore')}?${toParams({ q: '', filters: { topic: [topic] }, sort: 'changed', page: 1 })}` });
  }
  if (typed !== '') {
    const params = toParams(parseState(new URLSearchParams({ q: typed.slice(0, 200) })));
    found.push({ label: `Search all skills for “${typed.slice(0, 80)}”`, meta: 'Explore', href: `${sitePath(base, 'explore')}?${params}` });
  }
  const words = typed.toLowerCase();
  for (const [section, label] of PAGES) {
    if (typed === '' || label.toLowerCase().includes(words) || section.includes(words)) found.push({ label, meta: 'Page', href: sitePath(base, section) });
  }
  return found.slice(0, 14);
}

function refresh() {
  items = entries(input.value);
  active = items.length > 0 ? 0 : -1;
  list.replaceChildren(...items.map((item, at) => {
    const option = element('li', { className: 'palette-item' }, element('span', { className: 'palette-label', textContent: item.label }), element('span', { className: 'palette-meta quiet', textContent: item.meta }));
    option.id = `palette-option-${at}`;
    option.setAttribute('role', 'option');
    option.addEventListener('click', () => go(at));
    option.addEventListener('mousemove', () => mark(at));
    return option;
  }));
  mark(active);
  status.textContent = !rows ? 'Loading skills' : input.value.trim() === '' ? '' : `${items.length} suggestions`;
}

function mark(at) {
  active = at;
  for (const [index, option] of [...list.children].entries()) option.setAttribute('aria-selected', String(index === at));
  if (at >= 0) input.setAttribute('aria-activedescendant', `palette-option-${at}`);
  else input.removeAttribute('aria-activedescendant');
  list.children[at]?.scrollIntoView({ block: 'nearest' });
}

function go(at) {
  const item = items[at];
  if (item) location.href = item.href;
}

function keys(event) {
  if (event.isComposing) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); if (items.length > 0) mark((active + 1) % items.length); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); if (items.length > 0) mark((active - 1 + items.length) % items.length); }
  else if (event.key === 'Enter') { event.preventDefault(); go(Math.max(active, 0)); }
}

export async function open() {
  if (!dialog) build();
  returnTo = document.activeElement;
  if (!dialog.open) dialog.showModal();
  input.value = '';
  refresh();
  input.focus();
  if (!rows) {
    try {
      rows = await loadIndex();
      refresh();
    } catch {
      status.textContent = 'The skill index did not load. Pages are still listed.';
    }
  }
}
