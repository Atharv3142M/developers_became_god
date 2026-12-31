import { freshnessAt } from './freshness.js';
// Small things on every page: colours, copy buttons, ages and the search key.

const root = document.documentElement;
const buttons = document.querySelectorAll('[data-theme-button]');
const THEMES = ['system', 'light', 'dark'];

function showTheme() {
  for (const button of buttons) {
    const label = `Theme: ${root.dataset.theme ?? 'system'}`;
    button.setAttribute('aria-label', label);
    button.title = label;
  }
}

for (const button of buttons) button.addEventListener('click', () => {
  const next = THEMES[(THEMES.indexOf(root.dataset.theme ?? 'system') + 1) % THEMES.length];
  if (next === 'system') delete root.dataset.theme;
  else root.dataset.theme = next;
  try {
    if (next === 'system') localStorage.removeItem('dbg-theme');
    else localStorage.setItem('dbg-theme', next);
  } catch {
    // It then lasts until the next page.
  }
  showTheme();
});
showTheme();

const status = document.createElement('p');
status.className = 'unseen';
status.setAttribute('role', 'status');
document.body.append(status);

document.addEventListener('click', async (event) => {
  if (event.target instanceof Element && event.target.closest('[data-palette-open]')) {
    openPalette();
    return;
  }
  const copy = event.target instanceof Element ? event.target.closest('[data-copy]') : null;
  if (!copy) return;
  const label = copy.dataset.label ?? copy.textContent;
  copy.dataset.label = label;
  let done = 'Copied';
  try {
    await navigator.clipboard.writeText(copy.dataset.copy);
  } catch {
    // Without access to the clipboard, select the text so that a key press copies it.
    const text = copy.parentElement?.querySelector('code');
    if (text) getSelection()?.selectAllChildren(text);
    done = 'Selected, press Ctrl or Cmd + C';
  }
  copy.textContent = done;
  status.textContent = done;
  setTimeout(() => {
    copy.textContent = label;
    status.textContent = '';
  }, 2500);
});

for (const time of document.querySelectorAll('time[data-age]')) {
  const days = Math.floor((Date.now() - Date.parse(time.dateTime)) / 86_400_000);
  if (days >= 0) time.append(` (${days === 0 ? 'today' : days === 1 ? 'yesterday' : days < 60 ? `${days} days ago` : `${Math.floor(days / 30.4)} months ago`})`);
  // A check older than 14 days may miss newer versions. Judged against the visitor's date, through the shared rule.
  if (time.dataset.age === 'check' && freshnessAt(time.dateTime) === 'stale') time.parentElement?.append(' Newer versions may exist that were not checked.');
}

const menu = document.querySelector('.menu');
document.addEventListener('click', (event) => {
  if (menu?.open && !menu.contains(event.target)) menu.open = false;
});

document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'k' && (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
    event.preventDefault();
    openPalette();
    return;
  }
  if (event.key === 'Escape' && menu?.open) {
    menu.open = false;
    menu.querySelector('summary').focus();
  }
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')) return;
  const search = document.querySelector('#q');
  // Pages without a search box open the command palette instead.
  if (!search) {
    event.preventDefault();
    openPalette();
    return;
  }
  event.preventDefault();
  search.focus();
  search.select();
});

// The palette loads the first time it is needed.
function openPalette() {
  import('./palette.js').then((palette) => palette.open());
}
