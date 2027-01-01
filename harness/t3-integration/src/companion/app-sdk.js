// Optional browser script. Both WebView implementations and desktop frames use the same RPC.
(() => {
  if (window.RubatoApp) return;
  const pending = new Map();
  const themes = new Set();
  let sequence = 0;
  const applyTheme = theme => {
    const root = typeof document !== 'undefined' && document ? document.documentElement : null;
    if (!root || !theme || typeof theme !== 'object') return;
    if (typeof theme.mode === 'string') {
      root.setAttribute?.('data-theme', theme.mode);
      root.classList?.toggle?.('dark', theme.mode === 'dark');
    }
    if (typeof theme.palette === 'string') {
      root.setAttribute?.('data-palette', theme.palette);
    }
    if (theme.colors && typeof theme.colors === 'object' && root.style?.setProperty) {
      for (const [key, value] of Object.entries(theme.colors)) {
        if (typeof value === 'string' && value.trim()) {
          root.style.setProperty(key.startsWith('--') ? key : `--${key}`, value.trim());
        }
      }
    }
  };
  const receive = event => {
    if (event.source && event.source !== window.parent) return;
    let data = event.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (data?.type === 'rubato-theme') {
      applyTheme(data.theme);
      for (const listener of themes) listener(data.theme);
    } else if (data?.type === 'rubato-result') {
      const call = pending.get(data.id);
      if (!call) return;
      pending.delete(data.id);
      clearTimeout(call.timer);
      if (data.error) call.reject(new Error(data.error));
      else call.resolve(data.result);
    }
  };
  window.addEventListener('message', receive);
  document.addEventListener('message', receive);
  function request(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = String(++sequence);
      const message = { type: 'rubato-app', id, method, params };
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Rubato host did not respond'));
      }, 30000);
      pending.set(id, { resolve, reject, timer });
      if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
      else window.parent.postMessage(message, '*');
    });
  }
  window.RubatoApp = Object.freeze({ request, onTheme(listener) {
    themes.add(listener);
    request('theme').then(theme => {
      applyTheme(theme);
      if (themes.has(listener)) listener(theme);
    }, () => {});
    return () => themes.delete(listener);
  }, apps: Object.freeze({
    list: () => request('apps.list'),
    open: (appIdOrParams, opts) => request(
      'apps.open',
      typeof appIdOrParams === 'string'
        ? { ...(opts && typeof opts === 'object' ? opts : {}), appId: appIdOrParams }
        : (appIdOrParams || {}),
    ),
    url: appId => request('apps.url', typeof appId === 'string' ? { appId } : (appId || {})),
  }), room: Object.freeze({
    get: () => request('room.get'),
    set: patch => request('room.set', patch || {}),
    undo: opts => request('room.undo', opts || {}),
  }), tabs: Object.freeze({
    list: () => request('tabs.list'),
    set: params => request('tabs.set', params || {}),
  }) });
  if (typeof document !== 'undefined' && document && document.documentElement) {
    request('theme').then(applyTheme, () => {});
  }
})();
