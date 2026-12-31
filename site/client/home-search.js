// Live suggestions under the home search box. Uses the same matching as Explore.
// Without this script the search still works: the form submits to Explore.
import { loadIndex } from './index-data.js';
import { suggest } from './search.js';

const input = document.getElementById('q');
const form = input?.form;
if (input && form && form.classList.contains('search--big')) {
  const base = document.documentElement.dataset.base ?? '/';
  const list = document.createElement('ul');
  list.id = 'q-suggest';
  list.className = 'suggest';
  list.hidden = true;
  form.querySelector('.search-row').after(list);
  input.setAttribute('aria-controls', list.id);
  input.setAttribute('aria-expanded', 'false');

  let rows;
  let loading;
  const ready = () => (loading ??= loadIndex().then((all) => {
    rows = all.filter((row) => row.copy >= 0);
  }).catch(() => {
    loading = undefined;
  }));

  const show = (items) => {
    list.replaceChildren(...items);
    list.hidden = items.length === 0;
    input.setAttribute('aria-expanded', String(!list.hidden));
  };

  let timer;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const query = input.value.trim();
      if (query === '') return show([]);
      await ready();
      if (!rows || input.value.trim() !== query) return;
      const found = suggest(rows, query, { skills: 5, topics: 0 });
      show(found.skills.map((row) => {
        const item = document.createElement('li');
        const link = document.createElement('a');
        link.href = `${base}skills/${row.slug}/`;
        link.textContent = row.name;
        const from = document.createElement('span');
        from.className = 'quiet';
        from.textContent = ` from ${row.source.alias}`;
        item.append(link, from);
        return item;
      }).concat(
        (() => {
          const item = document.createElement('li');
          const all = document.createElement('a');
          all.href = `${base}explore/?q=${encodeURIComponent(query)}`;
          all.textContent = `See every result for “${query}”`;
          item.append(all);
          return [item];
        })(),
      ));
    }, 120);
  });
  input.addEventListener('focus', ready, { once: true });
}
