// Search, filters, sorting and paging. The address holds the whole state, so a
// result can be reloaded, shared and reached with the back button.

import { html, sitePath } from './html.js';
import { listedCount, loadIndex } from './index-data.js';
import { facetList, pager, skillRow, sortOptions } from './rows.js';
import { FACETS, parseState, search, suggest, toParams } from './search.js';
import { count } from './words.js';

const page = document.querySelector('[data-explore]');
const part = (name) => page.querySelector(`[data-${name}]`);
const [facets, results, total, pages, message, sort, reset, filters, filterCount] = ['facets', 'results', 'total', 'pager', 'message', 'sort', 'reset', 'filters', 'filter-count'].map(part);
const scanNote = document.createElement('p');
scanNote.className = 'quiet scan-note';
total.after(scanNote);
const form = page.querySelector('form[role="search"]');
const input = form.querySelector('#q');
const base = document.documentElement.dataset.base;

// Two skills can be picked for comparison. The picks stay for the visit.
const PICK_KEY = 'dbg-compare';
const MAX_PICKS = 2;
const readPicks = () => {
  try {
    const list = JSON.parse(sessionStorage.getItem(PICK_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((slug) => typeof slug === 'string').slice(0, MAX_PICKS) : [];
  } catch {
    return [];
  }
};
let picks = readPicks();
const writePicks = () => {
  try {
    sessionStorage.setItem(PICK_KEY, JSON.stringify(picks));
  } catch {
    // The picks then last only for this page.
  }
};

// Built here, so the markup stays where the page was written.
const suggestions = document.createElement('ul');
suggestions.id = 'explore-suggestions';
suggestions.className = 'suggestions';
suggestions.setAttribute('role', 'listbox');
suggestions.setAttribute('aria-label', 'Suggestions');
suggestions.hidden = true;
form.after(suggestions);
input.setAttribute('role', 'combobox');
input.setAttribute('aria-autocomplete', 'list');
input.setAttribute('aria-controls', 'explore-suggestions');
input.setAttribute('aria-expanded', 'false');

const browse = document.createElement('section');
browse.className = 'browse';
browse.hidden = true;
results.before(browse);

const tray = document.createElement('p');
tray.className = 'tray';
tray.setAttribute('role', 'status');
tray.hidden = true;
results.before(tray);

let state = parseState(new URLSearchParams(location.search));
let rows = null;
let typing;

const wide = matchMedia('(min-width: 900px)');
const fit = () => { filters.open = wide.matches; };
wide.addEventListener('change', fit);
fit();

// Everything below is markup from the escaping helper.
const put = (element, markup) => { element.innerHTML = markup.toString(); };

function render() {
  const result = search(rows, state);
  state.page = result.page;
  const focused = facets.contains(document.activeElement) ? document.activeElement : null;
  const opened = [...facets.querySelectorAll('details[open]')].map((item) => item.dataset.more);
  put(facets, facetList(result.facets));
  for (const item of facets.querySelectorAll('details')) if (opened.includes(item.dataset.more)) item.open = true;
  if (focused?.name) [...facets.elements].find((item) => item.name === focused.name && item.value === focused.value)?.focus({ preventScroll: true });
  // Once one listed skill has a complete scan, every row shows its scan state, "Not scanned" included.
  const scanShown = rows.some((row) => row.scan === 'complete');
  put(results, html`${result.items.map((row) => skillRow(row, base, { stars: state.sort === 'stars', picked: picks.includes(row.slug), scanned: scanShown }))}`);
  renderBrowse();
  renderTray();
  put(pages, pager(result, state));
  put(sort, sortOptions(state));
  const distinct = count(rows.length, 'distinct skill');
  const listings = listedCount > rows.length ? ` from ${count(listedCount, 'listing', 'listings')}` : '';
  const complete = rows.filter((row) => row.scan === 'complete').length;
  scanNote.textContent = `${complete.toLocaleString('en-US')} of ${rows.length.toLocaleString('en-US')} have a complete security scan`;
  total.textContent = result.total === rows.length ? `${distinct}${listings}` : `${result.total.toLocaleString('en-US')} of ${distinct}${listings}`;
  const chosen = FACETS.reduce((sum, { key }) => sum + (state.filters[key]?.length ?? 0), 0);
  filterCount.textContent = chosen > 0 ? `(${chosen})` : '';
  reset.hidden = chosen === 0 && state.q.trim() === '';
  put(message, result.total > 0 ? html`` : html`<div class="empty"><h2>No skill matches</h2><p>${state.q.trim() !== '' && chosen > 0 ? 'Remove a filter, or use fewer or more common words.' : chosen > 0 ? 'No skill has all of these. Remove a filter.' : 'Every word has to appear in a skill’s name, topics, description or source. Use fewer or more common words.'}</p></div>`);
  page.removeAttribute('aria-busy');
}

function go(change, { replace = false, top = false } = {}) {
  // Without a sort in the address, the best one for the search is used.
  state = { ...state, page: 1, ...change };
  const query = toParams(state).toString();
  state = parseState(new URLSearchParams(query));
  const url = query === '' ? location.pathname : `?${query}`;
  history[replace ? 'replaceState' : 'pushState'](null, '', url);
  if (rows) render();
  if (top) {
    total.scrollIntoView({ block: 'center' });
    results.querySelector('a')?.focus({ preventScroll: true });
  }
}

async function start() {
  put(message, html``);
  if (location.search !== '') {
    page.setAttribute('aria-busy', 'true');
    total.textContent = 'Loading the search index';
  }
  try {
    rows = (await loadIndex()).filter((row) => row.copy >= 0);
    render();
  } catch {
    page.removeAttribute('aria-busy');
    total.textContent = 'Search is not available';
    put(message, html`<div class="empty"><h2>The search index didn’t load</h2><p>Check your connection and try again. The list ${location.search === '' ? '' : 'on this page ignores your search and '}still shows skills from the catalog.</p><p><button type="button" data-retry>Try again</button></p></div>`);
    message.querySelector('[data-retry]').addEventListener('click', start);
  }
}

// A sort that someone chose stays. The two automatic ones follow the search.
const sortFor = () => (['changed', 'relevance'].includes(state.sort) ? 'relevance' : state.sort);

form.addEventListener('submit', (event) => {
  if (!rows) return;
  event.preventDefault();
  clearTimeout(typing);
  go({ q: input.value, sort: sortFor() });
});
input.addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => rows && go({ q: input.value, sort: sortFor() }, { replace: true }), 120);
});
facets.addEventListener('submit', (event) => event.preventDefault());
facets.addEventListener('change', () => {
  const chosen = {};
  for (const [key, value] of new FormData(facets)) (chosen[key] ??= []).push(value);
  go({ filters: chosen });
});
sort.addEventListener('change', () => go({ sort: sort.value }));
reset.addEventListener('click', () => {
  input.value = '';
  go({ q: '', filters: {}, sort: 'changed' });
  input.focus();
});
pages.addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest('[data-page]') : null;
  if (!link || !rows || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  go({ page: Number(link.dataset.page) }, { top: true });
});
// Topics are grouped by the job they help with. A topic not listed here goes under Other.
const TOPIC_GROUPS = [
  ['Build', ['frontend', 'api', 'databases', 'data', 'design', 'mobile', 'media', 'payments']],
  ['Ship and run', ['deployment', 'cloud', 'observability', 'performance']],
  ['Plan and review', ['planning', 'code-review', 'documentation', 'git']],
  ['Check quality', ['testing', 'debugging', 'security']],
  ['AI and agents', ['agents', 'machine-learning']],
];

// Topics first, for a first visit or a page with no search and no filter.
function renderBrowse() {
  const plain = rows && state.q.trim() === '' && state.page === 1 && FACETS.every(({ key }) => !(state.filters[key]?.length));
  browse.hidden = !plain;
  if (!plain) return;
  const counts = new Map();
  for (const row of rows) for (const topic of row.topics) counts.set(topic, (counts.get(topic) ?? 0) + 1);
  const groupOf = new Map(TOPIC_GROUPS.flatMap(([name, topics]) => topics.map((topic) => [topic, name])));
  const groups = new Map(TOPIC_GROUPS.map(([name]) => [name, []]));
  for (const entry of counts) {
    const name = groupOf.get(entry[0]) ?? 'Other';
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(entry);
  }
  const chip = ([topic, n]) => html`<li><a href="?${toParams({ q: '', filters: { topic: [topic] }, sort: 'changed', page: 1 })}" data-topic="${topic}">${topic} <span class="quiet">${n}</span></a></li>`;
  const sections = [...groups]
    .filter(([, list]) => list.length > 0)
    .map(([name, list]) => html`<div class="topic-group"><h3>${name}</h3><ul class="topic-chips">${list.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(chip)}</ul></div>`);
  put(browse, html`<details class="browse-topics" open><summary>Browse by topic</summary>${sections}</details>`);
  // On a phone the topics start folded, so the results are on the first screen.
  if (window.matchMedia('(max-width: 899px)').matches) browse.querySelector('details').open = false;
}

browse.addEventListener('click', (event) => {
  const link = event.target instanceof Element ? event.target.closest('[data-topic]') : null;
  if (!link || !rows || event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  go({ q: '', filters: { topic: [link.dataset.topic] } }, { top: true });
});

// Two picked skills link to the comparison. Picks show here and in the rows.
function renderTray() {
  const names = picks.map((slug) => rows?.find((row) => row.slug === slug)?.name ?? slug);
  tray.hidden = picks.length === 0;
  if (picks.length === 0) return;
  if (picks.length === 1) return put(tray, html`Choose one more skill to compare. Picked: <bdi>${names[0]}</bdi>. <button type="button" data-clear-picks>Clear picks</button>`);
  const [a, b] = picks;
  put(tray, html`<a href="${sitePath(base, 'compare')}?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}">Compare <bdi>${names[0]}</bdi> and <bdi>${names[1]}</bdi></a> <button type="button" data-clear-picks>Clear picks</button>`);
}

tray.addEventListener('click', (event) => {
  if (!(event.target instanceof Element) || !event.target.closest('[data-clear-picks]')) return;
  picks = [];
  writePicks();
  render();
});

results.addEventListener('change', (event) => {
  const box = event.target;
  if (!(box instanceof HTMLInputElement) || box.name !== 'compare') return;
  picks = box.checked ? [...picks.filter((slug) => slug !== box.value), box.value].slice(-MAX_PICKS) : picks.filter((slug) => slug !== box.value);
  writePicks();
  render();
  // The row is redrawn, so the focus goes back to its box.
  [...results.querySelectorAll('input[name="compare"]')].find((item) => item.value === box.value)?.focus({ preventScroll: true });
});

// Suggestions under the search field: skills and topics, from the same matching as the results.
let offered = [];
let at = -1;
const markOffer = (index) => {
  at = index;
  [...suggestions.children].forEach((item, i) => item.setAttribute('aria-selected', String(i === index)));
  if (index >= 0) input.setAttribute('aria-activedescendant', `explore-suggestion-${index}`);
  else input.removeAttribute('aria-activedescendant');
};
function closeSuggestions() {
  suggestions.hidden = true;
  suggestions.replaceChildren();
  input.setAttribute('aria-expanded', 'false');
  input.removeAttribute('aria-activedescendant');
  offered = [];
  at = -1;
}
function showSuggestions() {
  const typed = input.value.trim();
  if (!rows || typed === '') return closeSuggestions();
  const found = suggest(rows, typed, { skills: 6, topics: 3 });
  offered = [
    ...found.skills.map((row) => ({ label: row.name, meta: row.source.alias, href: sitePath(base, 'skills', row.slug) })),
    ...found.topics.map((topic) => ({ label: topic, meta: 'Topic', topic })),
  ];
  if (offered.length === 0) return closeSuggestions();
  suggestions.replaceChildren(...offered.map((item, index) => {
    const option = document.createElement('li');
    option.id = `explore-suggestion-${index}`;
    option.setAttribute('role', 'option');
    option.className = 'suggestion';
    const label = document.createElement('span');
    label.textContent = item.label;
    const meta = document.createElement('span');
    meta.className = 'quiet';
    meta.textContent = item.meta;
    option.append(label, meta);
    option.addEventListener('mousedown', (event) => event.preventDefault());
    option.addEventListener('click', () => choose(index));
    return option;
  }));
  suggestions.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  markOffer(-1);
}
function choose(index) {
  const item = offered[index];
  if (!item) return;
  closeSuggestions();
  if (item.href) location.href = item.href;
  else go({ q: '', filters: { topic: [item.topic] } }, { top: true });
}
input.addEventListener('keydown', (event) => {
  if (suggestions.hidden) return;
  if (event.key === 'ArrowDown') { event.preventDefault(); markOffer(at < offered.length - 1 ? at + 1 : 0); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); markOffer(at > 0 ? at - 1 : offered.length - 1); }
  else if (event.key === 'Enter' && at >= 0) { event.preventDefault(); choose(at); }
  else if (event.key === 'Escape') { event.preventDefault(); closeSuggestions(); }
});
input.addEventListener('blur', closeSuggestions);
input.addEventListener('input', showSuggestions);

addEventListener('popstate', () => {
  state = parseState(new URLSearchParams(location.search));
  input.value = state.q;
  if (rows) render();
});

input.value = state.q;
start();
