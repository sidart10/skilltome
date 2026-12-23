(() => {
  function syncThemeColor() {
    try {
      const meta = document.getElementById('fm-theme-color');
      if (!meta) return;
      const bg = getComputedStyle(document.documentElement).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        meta.setAttribute('content', bg);
      }
    } catch {}
  }

  function applyTheme() {
    try {
      const saved = localStorage.getItem('skilltome-theme');
      if (saved === 'light' || saved === 'dark') {
        document.documentElement.setAttribute('data-theme', saved);
      }
    } catch {}
    syncThemeColor();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(syncThemeColor);
    }
  }

  function applyThemeBeforeSwap(event) {
    try {
      const nextDoc = event && event.newDocument;
      if (!nextDoc || !nextDoc.documentElement) return;
      const saved = localStorage.getItem('skilltome-theme');
      const current = document.documentElement.getAttribute('data-theme');
      const active =
        saved === 'light' || saved === 'dark'
          ? saved
          : current === 'light' || current === 'dark'
            ? current
            : null;
      if (active) {
        nextDoc.documentElement.setAttribute('data-theme', active);
      } else {
        nextDoc.documentElement.removeAttribute('data-theme');
      }
      const curMeta = document.getElementById('fm-theme-color');
      const nextMeta = nextDoc.getElementById('fm-theme-color');
      if (curMeta && nextMeta) {
        const content = curMeta.getAttribute('content');
        if (content) nextMeta.setAttribute('content', content);
      }
    } catch {}
  }

  applyTheme();
  document.addEventListener('DOMContentLoaded', syncThemeColor);
  document.addEventListener('astro:before-swap', applyThemeBeforeSwap);
  document.addEventListener('astro:after-swap', applyTheme);
  document.addEventListener('astro:page-load', syncThemeColor);

  try {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.attributeName === 'data-theme') {
          syncThemeColor();
          break;
        }
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  } catch {}
})();
