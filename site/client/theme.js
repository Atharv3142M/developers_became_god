// Runs before the first paint, so the page doesn't flash in the wrong colours.
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  try {
    const theme = localStorage.getItem('dbg-theme');
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  } catch {
    // Storage can be switched off. The system setting then applies.
  }
})();
