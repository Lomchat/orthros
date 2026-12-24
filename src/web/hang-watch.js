// A page that stops answering tells nobody: its engine in an endless loop, or one frame that lasts, holds the page's only
// thread — no report, no end of session, then the browser's "page unresponsive" and its tab closed by the player
// (Vice City's shared world, 2026-12-24: two sessions seen frozen only by what they no longer sent). A worker of its own
// watches it: the page beats every two seconds with what it is doing; no beat for 15 s, then for a minute, while the page
// was visible, and the worker sends the session's `hang` event itself (/api/telemetry), with the last beat's state; and
// `back` if the page answers again. One module for every page with a session (portEvents, perf-page.js).
export const HANG_BEAT_MS = 2000;
/** a beat missing this long is told: once at each */
export const HANG_TOLD_MS = Object.freeze([15000, 60000]);
/** the watch's own steps farther apart than this: the machine slept, not the page */
const SLEPT_MS = 5000;

/** The watch's logic, apart from its worker: beat(data) at each beat, step() every second → what to send, or null. */
export class HangWatch {
  constructor(now = () => performance.now()) { this.now = now; this.last = null; this.told = 0; this.stepped = null; }
  beat(data) {
    const t = this.now(), stuck = this.last ? t - this.last.at : 0, out = this.told ? { stuckMs: Math.round(stuck), back: true, last: this.last.data } : null;
    this.last = { at: t, data }; this.told = 0;
    return out;
  }
  step() {
    const t = this.now(), slept = this.stepped !== null && t - this.stepped > SLEPT_MS; this.stepped = t;
    if (!this.last) return null;
    if (slept || this.last.data?.hidden) { if (!this.told) this.last.at = t; return null; } // (a hidden page's timers may wait a minute)
    const stuck = t - this.last.at;
    if (this.told >= HANG_TOLD_MS.length || stuck < HANG_TOLD_MS[this.told]) return null;
    this.told++;
    return { stuckMs: Math.round(stuck), back: false, last: this.last.data };
  }
}

const NAME = 'orthros-hang-watch';
if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope && globalThis.name === NAME) {
  const watch = new HangWatch(); let base = {}, url = null;
  const send = (hang) => { if (hang && url) fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...base, ...hang }) }).catch(() => {}); };
  globalThis.onmessage = ({ data }) => { if (data.base) { base = data.base; url = data.url; } if (data.beat) send(watch.beat(data.beat)); };
  setInterval(() => send(watch.step()), 1000);
}

/**
 * The page watched from now on; returns stop(). `record`: the event as the page would send it (its session, game, env…);
 * `info()`: what the page is doing, small, at each beat.
 */
export function watchHangs({ record, info = () => ({}), url = '/api/telemetry' }) {
  let worker; try { worker = new Worker(import.meta.url, { type: 'module', name: NAME }); } catch { return () => {}; }
  worker.postMessage({ base: { ...record, event: 'hang' }, url: new URL(url, globalThis.location.href).href });
  const beat = () => { let state = {}; try { state = info(); } catch { /* the page's */ } worker.postMessage({ beat: { ...state, hidden: !!globalThis.document?.hidden, seconds: Math.round(performance.now() / 1000) } }); };
  beat();
  const timer = setInterval(beat, HANG_BEAT_MS); globalThis.document?.addEventListener('visibilitychange', beat);
  return () => { clearInterval(timer); globalThis.document?.removeEventListener('visibilitychange', beat); worker.terminate(); };
}
