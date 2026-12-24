// A Minecraft private world stopped as the game's own single player stops while its menu is open (docs/browser-ports.md,
// "Minecraft ports", "Private worlds"; tools/minecraft/worlds.mjs): nothing ticks, the player neither. The dedicated
// server has no such pause: `tick freeze` still ticks its players — they burn, drown and starve —, and a server stopped
// whole (SIGSTOP) drops its player when it goes on after 30 s (its network library finds nothing read for too long before
// it reads what waits). So its main thread alone is held: told to read its whitelist again (`whitelist reload`, which runs
// there) from a named pipe nobody writes to, it waits in that read, between two ticks. Its network threads live on: the
// connection stays, a keep-alive under way is answered. The world is saved to the disk first, as the game does when it
// pauses. Writing the whitelist in the pipe lets it go on; the process that holds it gone, the pipe closes by itself and
// the server goes on.
//
// It then runs the ticks it believes late — up to 15 s of them in a burst after a second pause close to the first —
// unless a tick of `tick sprint` starts its clock again: `tick sprint 1`, asked by a second console while it is held, is
// what it does first. Measured on 26.4: 1 to 4 ticks from the save to the first command after a pause of 1.5 to 95 s.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const PIPE = 'hold.pipe';

/** The pipe in a world's folder, made before its server starts; removed once it has stopped. */
export function makePipe(dir) {
  fs.rmSync(path.join(dir, PIPE), { force: true });
  const r = spawnSync('mkfifo', ['-m', '600', path.join(dir, PIPE)]);
  if (r.status !== 0) throw new Error(`mkfifo: ${r.stderr ?? r.error?.message}`);
}
export const dropPipe = (dir) => fs.rmSync(path.join(dir, PIPE), { force: true });

/**
 * The server of the world in `dir` held: { release(first) }, or null when `wanted()` became false before it was — it is
 * then as it was. `console` its console (rconClient), `aside` a second one. `release()`: it goes on; resolves once it
 * answers again. `release(command)`: that command first of all, in place of the clock's (`stop`).
 */
export async function holdServer({ dir, console: rcon, aside, wanted = () => true }) {
  const list = path.join(dir, 'whitelist.json'), pipe = path.join(dir, PIPE), text = fs.readFileSync(list);
  const put = (make) => { const tmp = `${list}.tmp`; fs.rmSync(tmp, { force: true }); make(tmp); fs.renameSync(tmp, list); };
  let read = false;
  put((tmp) => fs.linkSync(pipe, tmp));
  const reading = rcon.command('whitelist reload', Infinity).finally(() => { read = true; });
  reading.catch(() => {});
  // (opened for writing without waiting: refused until the server's thread is there, waiting for a writer)
  const open = async (until) => {
    while (!read && until()) {
      try { return fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK); } catch (e) { if (e.code !== 'ENXIO') throw e; }
      await sleep(3);
    }
    return null;
  };
  const give = (to) => { try { fs.writeSync(to, text); } catch (e) { if (e.code !== 'EPIPE') throw e; } finally { fs.closeSync(to); } };
  let fd;
  try { fd = await open(wanted); } finally { put((tmp) => fs.writeFileSync(tmp, text)); }
  if (fd === null) {
    // (given up, or its console lost: whoever came to the pipe meanwhile is given the list)
    const late = await open(() => true);
    if (late !== null) give(late);
    await reading;
    return null;
  }
  return {
    async release(first = 'tick sprint 1') {
      const told = aside.command(first).catch(() => {});
      // (the command in the server's queue before its thread goes on: its console reads it on a thread of its own)
      await sleep(10);
      if (fd !== null) { const to = fd; fd = null; give(to); }
      await reading.catch(() => {});
      await told;
    },
    /** Its server gone: nothing to tell it. */
    drop() { if (fd !== null) fs.closeSync(fd); fd = null; },
  };
}
