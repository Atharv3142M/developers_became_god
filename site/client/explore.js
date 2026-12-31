// Search, filters, sorting and paging. The address holds the whole state, so a
// result can be reloaded, shared and reached with the back button.

import { html } from './html.js';
import { loadIndex } from './index-data.js';
import { facetList, pager, skillRow, sortOptions } from './rows.js';
import { FACETS, parseState, search, toParams } from './search.js';
import { count } from './words.js';

const page = document.querySelector('[data-explore]');
const part = (name) => page.querySelector(`[data-${name}]`);
const [facets, results, total, pages, message, sort, reset, filters, filterCount] = ['facets', 'results', 'total', 'pager', 'message', 'sort', 'reset', 'filters', 'filter-count'].map(part);
const form = page.querySelector('form[role="search"]');
const input = form.querySelector('#q');
const base = document.documentElement.dataset.base;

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
  put(results, html`${result.items.map((row) => skillRow(row, base, { stars: state.sort === 'stars' }))}`);
  put(pages, pager(result, state));
  put(sort, sortOptions(state));
  total.textContent = result.total === rows.length ? count(rows.length, 'skill') : `${result.total.toLocaleString('en-US')} of ${count(rows.length, 'skill')}`;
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
addEventListener('popstate', () => {
  state = parseState(new URLSearchParams(location.search));
  input.value = state.q;
  if (rows) render();
});

input.value = state.q;
start();
