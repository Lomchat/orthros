// Whether folders changed, told by the file system (inotify, fs.watch) instead of a stat of each at every look: a game's
// tree is listed from hundreds of folders (Morrowind and its mods: 1 100), and /api/manifests looked at 8 000 of them,
// 45 ms of the server's only thread. A folder that cannot be watched (not there, no watch left) is stat'ed as before
// (dirsStamp), as are the topmost ones, and every watched one is stat'ed again now and then, after the answer: an event queue that overflowed is
// not told to us.
import fs from 'node:fs';
import path from 'node:path';
import { dirsStamp, DirListings } from './game-files.js';

/** A watched folder's state, compared by the verification. */
const state = (st) => `${st.ino}:${st.mtimeMs}:${st.ctimeMs}`;

export class DirWatch {
  /** `max`: folders watched at most (the machine's inotify watches are shared); `verifyMs`: see above. */
  constructor({ max = 20000, verifyMs = 60_000, watch = fs.watch } = {}) {
    this.max = max; this.verifyMs = verifyMs; this.watch = watch;
    this.dirs = new Map(); // (dir -> { watcher, ino, state, subs: Set<handle> })
  }

  /**
   * Follows the folders a listing was made from (just made, in this same synchronous run: the events of the changes
   * made meanwhile are still to come). Returns a handle: changed() — list again —, close().
   */
  follow(dirs) {
    const handle = { own: [], other: [], stale: false, stamp: '', verified: Date.now(), verifying: false };
    for (const dir of dirs) {
      const e = this.entry(dir, handle);
      if (e) { if (!e.subs.has(handle)) { e.subs.add(handle); handle.own.push(dir); } } else handle.other.push(dir);
    }
    // (the topmost folders — a game's base/, its version's — stat'ed at each look as well, by their path: a folder above
    // them swapped for another moves their watches along with them, untold)
    const all = new Set(dirs);
    for (const dir of handle.own) if (!all.has(path.dirname(dir))) handle.other.push(dir);
    handle.stamp = dirsStamp(handle.other);
    handle.changed = () => {
      if (handle.stale || (handle.other.length && dirsStamp(handle.other) !== handle.stamp)) return true;
      if (!handle.verifying && Date.now() - handle.verified >= this.verifyMs) this.verify(handle);
      return false;
    };
    handle.close = () => {
      handle.verifying = false; handle.closed = true;
      for (const dir of handle.own) { const e = this.dirs.get(dir); if (e?.subs.delete(handle) && !e.subs.size) this.drop(dir); }
      handle.own = [];
    };
    return handle;
  }

  /** The watch of `dir` (made now if none), or null. A folder replaced by another at the same path: watched anew. */
  entry(dir, handle) {
    let e = this.dirs.get(dir);
    if (e?.subs.has(handle)) return e;
    let st; try { st = fs.statSync(dir); } catch { if (e) this.fail(dir); return null; }
    if (e && e.ino === st.ino) return e;
    if (e) this.fail(dir);
    if (this.dirs.size >= this.max) return null;
    e = { watcher: null, ino: st.ino, state: state(st), subs: new Set() };
    try {
      // (only names added, removed or renamed — 'rename' —: a file written in place does not change the tree, as the
      // stat of its folder did not)
      e.watcher = this.watch(dir, { persistent: false }, (type) => { if (type === 'rename') this.touched(dir, e); });
      e.watcher.on('error', () => this.fail(dir));
    } catch { return null; }
    this.dirs.set(dir, e);
    // (changed a moment ago, maybe between the listing and this watch: listed once more)
    if (Date.now() - Math.max(st.mtimeMs, st.ctimeMs) < DirListings.RECENT_MS) handle.stale = true;
    return e;
  }

  touched(dir, e) {
    for (const h of e.subs) h.stale = true;
    // (the folder itself gone or replaced: its watch follows the old one)
    let st = null; try { st = fs.statSync(dir); } catch { /* gone */ }
    if (st?.ino !== e.ino) this.fail(dir); else e.state = state(st);
  }

  fail(dir) { const e = this.dirs.get(dir); if (!e) return; for (const h of e.subs) h.stale = true; this.drop(dir); }

  drop(dir) { const e = this.dirs.get(dir); if (!e) return; this.dirs.delete(dir); try { e.watcher.close(); } catch { /* closed */ } }

  /** The handle's folders stat'ed again, 2 ms of them a turn of the event loop. */
  verify(handle) {
    handle.verifying = true;
    let i = 0;
    const step = () => {
      if (!handle.verifying) return;
      for (const until = performance.now() + 2; i < handle.own.length && performance.now() < until; i++) {
        const dir = handle.own[i], e = this.dirs.get(dir);
        let now = null; try { now = state(fs.statSync(dir)); } catch { /* gone */ }
        if (!e || now !== e.state) { handle.stale = true; if (e) this.fail(dir); }
      }
      if (i < handle.own.length && !handle.stale) return void setImmediate(step);
      handle.verifying = false; handle.verified = Date.now();
    };
    setImmediate(step);
  }

  close() { for (const dir of [...this.dirs.keys()]) this.drop(dir); }
  get size() { return this.dirs.size; }
}
