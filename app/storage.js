/* Ultron storage layer.
   The rest of the app only calls UltronStore.init(), .save(state) and .refresh().
   This file decides WHERE the data lives:
     1. Local server (localhost)  -> data/ultron.json on this PC   (option A)
     2. Claude artifact           -> your private Claude account   (option B)
     3. Anything else             -> this browser only (fallback)
   A page opened straight from the disk (file:// or a preview) can't save, so init() refuses it.

   "rev" (revision) protects against two open windows overwriting each other:
   every save says "I am based on revision N". If the saved data is already at a
   newer revision, the save is refused and the app loads the latest version instead.
   In a future version, only this file changes (for example, to call a FastAPI backend). */
window.UltronStore = (() => {
  const LS_KEY = 'ultron-state-v1';
  const isLocalServer = location.protocol.startsWith('http') &&
    ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);

  let backend = null;
  let pending = null;
  let timer = null;
  let writing = false;
  let baseRev = 0;
  let onStatus = () => {};
  let onRemote = () => {};

  class ConflictError extends Error {
    constructor(latest) { super('changed in another window'); this.latest = latest; }
  }

  const withTimeout = (p, ms) => Promise.race([
    p, new Promise((_, rej) => setTimeout(() => rej(new Error('timed out')), ms))
  ]);

  const serverBackend = {
    label: 'Saved on this PC',
    async load() {
      const r = await fetch('/api/data', { cache: 'no-store' });
      if (!r.ok) throw new Error('server answered ' + r.status);
      return r.json();
    },
    async save(state, keepalive = false) {
      const r = await fetch('/api/data', {
        method: 'PUT', keepalive,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(state)
      });
      if (r.status === 409) throw new ConflictError((await r.json()).data);
      if (!r.ok) throw new Error('server answered ' + r.status);
      return (await r.json()).rev;
    }
  };

  const browserBackend = {
    label: 'Saved in this browser only',
    works() {
      try { localStorage.setItem(LS_KEY + '-test', '1'); localStorage.removeItem(LS_KEY + '-test'); return true; }
      catch { return false; }
    },
    load() {
      const t = localStorage.getItem(LS_KEY);
      return t ? JSON.parse(t) : null;
    },
    save(state) {
      const next = { ...state, rev: (state.rev || 0) + 1 };
      localStorage.setItem(LS_KEY, JSON.stringify(next));
      return next.rev;
    }
  };

  async function claudeBackend() {
    for (let i = 0; i < 30 && !(window.claude && window.claude.use); i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    if (!(window.claude && window.claude.use)) return null;
    const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
    if (!db || !user) return null;
    const id = await user.id();
    if (!id) return null;
    const ref = db.doc('data/users/' + id + '/state');
    const read = async () => {
      const snap = await withTimeout(ref.get(), 10000);
      if (!snap.exists) return null;
      const d = snap.data();
      return d && typeof d.json === 'string' ? JSON.parse(d.json) : null;
    };
    return {
      label: 'Saved in your Claude account',
      load: read,
      async save(state) {
        const current = await read();
        if (current && (current.rev || 0) !== (state.rev || 0)) throw new ConflictError(current);
        const next = { ...state, rev: (state.rev || 0) + 1 };
        await ref.set({ json: JSON.stringify(next), savedAt: new Date().toISOString() });
        return next.rev;
      }
    };
  }

  async function init(callbacks = {}) {
    onStatus = callbacks.onStatus || onStatus;
    onRemote = callbacks.onRemote || onRemote;
    if (location.protocol === 'file:' || location.protocol === 'data:') {
      const e = new Error('This copy was opened straight from the disk, so it cannot save.');
      e.code = 'not-served';
      throw e;
    }
    if (isLocalServer) backend = serverBackend;
    else {
      try { backend = await claudeBackend(); } catch { backend = null; }
      if (!backend) {
        if (!browserBackend.works()) {
          const e = new Error('This browser blocks saving here.');
          e.code = 'not-served';
          throw e;
        }
        backend = browserBackend;
      }
    }
    const data = await backend.load();
    baseRev = (data && data.rev) || 0;
    return { data, label: backend.label };
  }

  async function flush() {
    if (writing) { timer = setTimeout(flush, 300); return; }
    if (!pending) return;
    const s = pending;
    pending = null;
    s.rev = baseRev;
    writing = true;
    try {
      baseRev = await backend.save(s);
      onStatus(pending ? 'saving' : 'saved', backend.label);
    } catch (e) {
      if (e instanceof ConflictError) {
        pending = null;
        baseRev = (e.latest && e.latest.rev) || 0;
        onRemote(e.latest, true);
        onStatus('saved', backend.label);
      } else {
        if (!pending) pending = s;
        onStatus('error', e.message);
      }
    } finally {
      writing = false;
    }
  }

  function save(state) {
    pending = JSON.parse(JSON.stringify(state));
    onStatus('saving');
    clearTimeout(timer);
    timer = setTimeout(flush, 400);
  }

  function retry() { if (pending) flush(); }

  // Load the latest saved version (used when the window gets focus again).
  async function refresh() {
    if (!backend || pending || writing) return;
    try {
      const d = await backend.load();
      const rev = (d && d.rev) || 0;
      if (d && rev !== baseRev && !pending && !writing) { baseRev = rev; onRemote(d, false); }
    } catch { /* offline for a moment: keep what is on screen */ }
  }

  // If the tab closes during the short save delay, send the last change anyway.
  window.addEventListener('pagehide', () => {
    if (!pending) return;
    pending.rev = baseRev;
    if (backend === serverBackend) serverBackend.save(pending, true).catch(() => {});
    else if (backend === browserBackend) browserBackend.save(pending);
  });

  return { init, save, retry, refresh };
})();
