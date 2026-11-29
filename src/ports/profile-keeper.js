// A browser port's profile kept in this browser as its engine writes it — every port whose engine writes the player's
// files in its own Emscripten file system (re3: the game's folder; GoldSrc: /rwdir; docs/browser-ports.md, "Browser
// storage"). A file the engine wrote is kept as soon as the engine closes it (a game's save, its settings), a file it
// removed or renamed too: the page's save of its profile runs at the next task — the engine's frame over, the file
// whole —, one a second at most. The regular save (every 10 s) keeps the files an engine holds open (a log).
// Before (until 2026-11-29) only that regular save and the page's last one, as it unloads, kept them: a game saved in the
// seconds before a reload was lost — the browser aborts an IndexedDB transaction still running when the page goes
// (Vice City's free mode: a save, the page reloaded, neither "Load Game" nor "Continue" had it).

/** Files an engine writes all along (its logs): kept by the regular save, no save of their own. */
const quiet = (path) => /\.log$/i.test(String(path ?? ''));

/**
 * The engine's file system watched: `changed()` before each change (a write, a removal, a rename, a folder made or
 * removed, a truncation, a link), `done(path)` once a change is whole — a file written then closed, a removal, a rename
 * (its new path). Emscripten's own functions are replaced by wrappers calling them (its syscalls call `FS.<op>`).
 * @param {any} FS Emscripten's FS object
 * @param {{ changed?: () => void, done?: (path: string) => void }} handlers
 */
export function watchEngineWrites(FS, { changed = () => {}, done = () => {} }) {
  const written = new WeakSet(); // (the streams written since they were opened)
  const wrap = (op, after) => {
    const original = FS[op]; if (typeof original !== 'function') return;
    FS[op] = function (...a) { changed(); const result = original.apply(this, a); after?.(...a); return result; };
  };
  wrap('write', (stream) => { if (stream && typeof stream === 'object') written.add(stream); });
  wrap('unlink', (path) => done(path));
  wrap('rename', (from, to) => done(to));
  wrap('rmdir', (path) => done(path));
  for (const op of ['mkdir', 'truncate', 'ftruncate', 'symlink']) wrap(op);
  // (a close is no change: the file was whole before it, kept once it is)
  const close = FS.close;
  if (typeof close === 'function') {
    FS.close = function (stream, ...a) {
      const wrote = !!stream && typeof stream === 'object' && written.has(stream);
      const result = close.call(this, stream, ...a);
      if (wrote) done(stream.path);
      return result;
    };
  }
}

/**
 * The profile's saves, one at a time. `save()`: the page's own (its profile's snapshot written to IndexedDB). `now()`:
 * one at once, or after the one in flight — whose snapshot may be older (several asked meanwhile share it); `soon()`:
 * one at the next task, `gap` ms after the last one started at least; and one every `every` ms. `onError(error)`: a
 * save of `soon()` or of the regular ones failed (the next one tries again). `stop()`: no more of them.
 * @param {{ save: () => Promise<any>, every?: number, gap?: number, onError?: (error: any) => void }} o
 */
export function profileKeeper({ save, every = 10000, gap = 1000, onError = () => {} }) {
  let current = null, next = null, soonTimer = null, lastStart = -Infinity, stopped = false;
  function begin() {
    lastStart = Date.now();
    const p = Promise.resolve().then(save);
    p.then(() => {}, () => {}).then(() => { if (current === p) current = null; });
    return p;
  }
  function now() {
    if (next) return next;
    if (!current) return (current = begin());
    next = current.then(() => {}, () => {}).then(() => { next = null; return (current = begin()); });
    return next;
  }
  function soon(path) {
    if (stopped || soonTimer || quiet(path)) return;
    soonTimer = setTimeout(() => { soonTimer = null; if (!stopped) now().catch(onError); }, Math.max(0, lastStart + gap - Date.now()));
  }
  const tick = setInterval(() => { if (!stopped) now().catch(onError); }, every);
  return {
    now, soon,
    stop() { stopped = true; clearInterval(tick); if (soonTimer) clearTimeout(soonTimer); soonTimer = null; },
  };
}
