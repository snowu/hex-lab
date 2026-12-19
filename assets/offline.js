/* Offline support, page side: registers the service worker (sw.js), asks it to download everything the app
   needs offline (kata bundles, code editor, fonts, the Python runtime) and shows the state in the footer.
   On a data-saver connection the big download waits for a click on the footer button instead. */
(() => {
  if (!('serviceWorker' in navigator)) return;
  const btn = () => document.getElementById('offline');
  let last = null;
  const label = (s) => {
    if (!s) return ['[ offline: setting up… ]', 'Preparing the offline copy'];
    if (s.ready) return ['[ offline: ready ]', 'Everything except AI feedback and cloud sync works without a connection.'];
    if (s.busy) return [`[ offline: downloading ${s.total - s.missing}/${s.total} ]`, 'Downloading kata bundles, the code editor and the Python runtime for offline use'];
    return [`[ offline: ${s.python ? '' : 'no Python, '}${s.missing} files missing ]`, (s.failed ? 'Some downloads failed. ' : '') + 'Click to download what is missing (about 20 MB with the Python runtime).'];
  };
  const paint = (s) => {
    last = s; const b = btn(); if (!b) return;
    const [text, title] = label(s); b.textContent = text; b.title = title; b.hidden = false;
    b.classList.toggle('ok', !!s?.ready);
  };
  const send = (msg) => navigator.serviceWorker.ready.then((reg) => reg.active && reg.active.postMessage(msg));
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'offline-status') paint(e.data); });
  window.addEventListener('load', async () => {
    try { await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }); } catch { return; }
    paint(null);
    const b = btn(); if (b) b.onclick = () => { if (!last?.busy && !last?.ready) { paint({ ...(last || { total: 0, missing: 0 }), busy: true }); send({ type: 'offline-download' }); } else send({ type: 'offline-status' }); };
    const saveData = navigator.connection && navigator.connection.saveData;
    send(saveData ? { type: 'offline-status' } : { type: 'offline-download' });
    send({ type: 'offline-status' });
  });
  /* A new version took over: ask for its state (and let it fetch anything new). */
  navigator.serviceWorker.addEventListener('controllerchange', () => { send({ type: 'offline-download' }); });
})();
