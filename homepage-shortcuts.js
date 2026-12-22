/* ZAZIMO homepage: discover activities from friendly shortcut chips. */
document.addEventListener('DOMContentLoaded', () => {
  const search = document.getElementById('activitySearch');
  if (!search) return;
  search.addEventListener('input', () => { delete search.dataset.activeShortcut; });
  document.querySelectorAll('.hero-shortcuts a[data-hero-search]').forEach(link => {
    link.addEventListener('click', () => {
      search.value = link.dataset.searchLabel || link.dataset.heroSearch;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      search.dataset.activeShortcut = link.dataset.heroSearch;
      requestAnimationFrame(() => search.focus({ preventScroll: true }));
    });
  });
});
