// How loaded the machine is, for the background work that waits for it (br-cache.js's generation, content-twins.js's
// pass): the cores really at work over the last seconds, as tools/with-browser-slot.sh counts them for the browsers —
// not the load average, which also counts what waits: a test browser drawing in software keeps 16 threads waiting for
// its 4 cores, and three made a load of 40 on a machine 70 % idle (owner, 2026-12-25).
import os from 'node:os';

/** The shortest time the cores are counted over, and the longest a count is kept from. */
const WINDOW_MS = 3000, STALE_MS = 120_000;

const times = () => {
  let total = 0, idle = 0;
  for (const { times: t } of os.cpus()) { total += t.user + t.nice + t.sys + t.idle + t.irq; idle += t.idle; }
  return { at: Date.now(), total, idle, n: os.cpus().length };
};

/** A counter of the cores at work since its last count (`sample` gives the times; a test's own). */
export function coreMeter(sample = times, fallback = () => os.loadavg()[0]) {
  let last = sample(), busy = null;
  return () => {
    const now = sample(), age = now.at - last.at;
    if (age >= WINDOW_MS) {
      const d = now.total - last.total;
      busy = age < STALE_MS && d > 0 ? now.n * (d - (now.idle - last.idle)) / d : null;
      last = now;
    }
    // (no count yet, or the last one too old — nothing asked for minutes —: the load average, which counts more)
    return busy ?? fallback();
  };
}

/** The machine's cores at work (one meter for the whole server). */
export const busyCores = coreMeter();
