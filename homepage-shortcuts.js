/* ZAZIMO homepage: discover activities from friendly shortcut chips. */
document.addEventListener('DOMContentLoaded', () => {
  const search = document.getElementById('activitySearch');
  if (!search) return;
  document.querySelectorAll('[data-hero-search]').forEach(link => {
    link.addEventListener('click', () => {
      const term = link.getAttribute('data-hero-search') || '';
      search.value = term;
      search.dispatchEvent(new Event('input', { bubbles: true }));
      requestAnimationFrame(() => search.focus({ preventScroll: true }));
    });
  });
});
