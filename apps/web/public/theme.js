(() => {
  const NON_CLAUDE_APP_PARAMS = new Set([
    'chatgpt',
    'openai',
    'antigravity',
    'codex',
    'grokbot',
    'grok-bot',
    'grok-build',
    'grokbuild',
    'cursor',
    'vscode',
    'vs-code',
    'copilot',
  ]);
  let colorCanvas = null;
  let pendingAppTimer = null;

  function toHexColor(cssColor) {
    try {
      if (!colorCanvas) {
        colorCanvas = document.createElement('canvas');
        colorCanvas.width = 1;
        colorCanvas.height = 1;
      }
      const ctx = colorCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return cssColor;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, 1, 1);
      const data = ctx.getImageData(0, 0, 1, 1).data;
      if (!data || data[3] === 0) return cssColor;
      const hex = (n) => n.toString(16).padStart(2, '0');
      return `#${hex(data[0])}${hex(data[1])}${hex(data[2])}`;
    } catch {
      return cssColor;
    }
  }

  function getPendingAppParam(loc) {
    try {
      if (!loc) return null;
      const pathname = loc.pathname || '';
      if (pathname !== '/' && pathname !== '/index.html') return null;
      const params = new URLSearchParams(loc.search || '');
      const raw = (params.get('app') || '').trim().toLowerCase();
      return NON_CLAUDE_APP_PARAMS.has(raw) ? raw : null;
    } catch {
      return null;
    }
  }

  function syncPendingApp(doc, loc) {
    try {
      if (pendingAppTimer !== null) {
        clearTimeout(pendingAppTimer);
        pendingAppTimer = null;
      }
      const targetRoot = doc && doc.documentElement;
      if (!targetRoot) return;
      const pending = getPendingAppParam(loc);
      if (pending) {
        targetRoot.setAttribute('data-pending-app', pending);
        pendingAppTimer = setTimeout(() => {
          pendingAppTimer = null;
          try {
            document.documentElement.removeAttribute('data-pending-app');
            targetRoot.removeAttribute('data-pending-app');
          } catch {}
        }, 2500);
      } else {
        targetRoot.removeAttribute('data-pending-app');
      }
    } catch {}
  }

  function syncThemeColor() {
    try {
      const meta = document.getElementById('fm-theme-color');
      if (!meta) return;
      const bg = getComputedStyle(document.documentElement).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
        meta.setAttribute('content', toHexColor(bg));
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
      syncPendingApp(nextDoc, (event && event.to) || window.location);
      const curMeta = document.getElementById('fm-theme-color');
      const nextMeta = nextDoc.getElementById('fm-theme-color');
      if (curMeta && nextMeta) {
        const content = curMeta.getAttribute('content');
        if (content) nextMeta.setAttribute('content', content);
      }
    } catch {}
  }

  syncPendingApp(document, window.location);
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
