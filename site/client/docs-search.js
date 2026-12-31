// Search over the docs pages. The text comes from docs.json, which the build
// writes beside the catalog. Results are built with textContent, never HTML.

const form = document.querySelector('[data-docs-search]');
if (form) {
  const input = form.querySelector('input');
  const status = form.querySelector('[data-docs-status]');
  const list = form.querySelector('[data-docs-results]');
  const base = document.documentElement.dataset.base || '/';
  const dataFolder = document.documentElement.dataset.index || `${base}`;
  let entries = null;

  const load = () => {
    if (!entries) {
      entries = fetch(`${dataFolder}docs.json`).then((response) => {
        if (!response.ok) throw new Error(`docs.json ${response.status}`);
        return response.json();
      });
    }
    return entries;
  };

  /** Every word must appear in the page. Words that appear often, or in the title, rank higher. */
  const find = (pages, query) => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (terms.length === 0) return [];
    const whole = terms.join(' ');
    const hits = [];
    for (const page of pages) {
      const title = page.title.toLowerCase();
      const words = `${page.description} ${page.text}`.toLowerCase();
      if (!terms.every((term) => title.includes(term) || words.includes(term))) continue;
      // Each word counts for how often it appears, up to ten times, and more when it is in the title.
      const occurrences = (term) => Math.min(10, words.split(term).length - 1);
      const score = terms.reduce((sum, term) => sum + occurrences(term) + (title.includes(term) ? 3 : 0), 0) + (title.includes(whole) ? 5 : 0);
      hits.push({ page, score, at: words.indexOf(terms[0]) });
    }
    hits.sort((a, b) => b.score - a.score || a.page.title.localeCompare(b.page.title));
    return hits.slice(0, 10);
  };

  const snippet = (page, at) => {
    if (at < 0) return page.description;
    const start = Math.max(0, at - 60);
    return `${start > 0 ? '…' : ''}${page.text.slice(start, at + 120)}…`;
  };

  const run = async () => {
    const query = input.value.trim();
    list.replaceChildren();
    if (query === '') {
      status.textContent = '';
      return;
    }
    let pages;
    try {
      pages = await load();
    } catch {
      status.textContent = 'The search could not load. The side navigation still lists every page.';
      return;
    }
    if (input.value.trim() !== query) return;
    const hits = find(pages, query);
    status.textContent = hits.length === 0 ? `No page about “${query}”. Try a shorter word, or use the side navigation.` : `${hits.length === 1 ? '1 page' : `${hits.length} pages`} match.`;
    for (const { page, at } of hits) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.href = `${base}${page.path}`;
      link.textContent = page.title;
      const text = document.createElement('span');
      text.textContent = snippet(page, at);
      item.append(link, text);
      list.append(item);
    }
  };

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run();
  });
  let timer = 0;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 120);
  });
}
