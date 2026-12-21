(() => {
  try {
    const saved = localStorage.getItem('skilltome-theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  } catch {}
})();
