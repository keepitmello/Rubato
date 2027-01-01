// Optional browser script. Both WebView implementations and desktop frames use the same RPC.
(() => {
  if (window.RubatoApp) return;
  const pending = new Map();
  const themes = new Set();
  let sequence = 0;
  const receive = event => {
    if (event.source && event.source !== window.parent) return;
    let data = event.data;
    if (typeof data === 'string') {
      try { data = JSON.parse(data); } catch { return; }
    }
    if (data?.type === 'rubato-theme') {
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
    request('theme').then(theme => { if (themes.has(listener)) listener(theme); }, () => {});
    return () => themes.delete(listener);
  }, apps: Object.freeze({
    list: () => request('apps.list'),
    open: params => request('apps.open', typeof params === 'string' ? { appId: params } : (params || {})),
  }), tabs: Object.freeze({
    list: () => request('tabs.list'),
    set: params => request('tabs.set', params || {}),
  }) });
})();
