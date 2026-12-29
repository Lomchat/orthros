// Runs a building program (minecraft-builder.js) in a process of its own, started with --permission and no environment:
// no files, no child process. The program sees plan, set, fill, get, rnd and the language, nothing of this process: its
// five functions are defined inside its context, and only text crosses. Written by a model at a player's request, it is
// never trusted.
//   stdin   one JSON message per line: { more: "<text>" } the program's next characters, run as soon as statements are
//           whole; { end: "<the whole program>" } run again from nothing, which is what counts
//   stdout  { plan } once known, { changes: [[x, y, z, block or null]…] } while it is written, then
//           { done: { plan, blocks: [[x, y, z, block]…] } } or { error: "<message>" }
import vm from 'node:vm';
import readline from 'node:readline';

const PRELUDE = `(() => {
  'use strict';
  const world = new Map(), dirty = new Set(), { stringify } = JSON, { round, abs, min, max } = Math, { isFinite } = Number;
  const LIMIT = 3000000; let plan = null, writes = 0, seed = 12345;
  const int = (v) => { const n = round(+v); if (!isFinite(n) || abs(n) > 120) throw new Error('bad coordinate: ' + v); return n; };
  const put = (x, y, z, block) => {
    if (++writes > LIMIT) throw new Error('too many blocks written');
    const at = x + ',' + y + ',' + z; world.set(at, ('' + block).slice(0, 200)); dirty.add(at);
  };
  const own = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true, enumerable: false });
  own('plan', (name, width, height, depth) => { plan = { name: ('' + name).slice(0, 60), width: int(width), height: int(height), depth: int(depth) }; });
  own('set', (x, y, z, block) => put(int(x), int(y), int(z), block));
  own('fill', (a, b, c, d, e, f, block) => {
    a = int(a); b = int(b); c = int(c); d = int(d); e = int(e); f = int(f);
    for (let y = min(b, e); y <= max(b, e); y++) for (let z = min(c, f); z <= max(c, f); z++) for (let x = min(a, d); x <= max(a, d); x++) put(x, y, z, block);
  });
  own('get', (x, y, z) => { const b = world.get(int(x) + ',' + int(y) + ',' + int(z)); return b === undefined ? null : b; });
  own('rnd', () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; });
  Math.random = globalThis.rnd;
  const line = (at) => at.split(',').map(Number).concat(world.get(at));
  return (what) => {
    if (what === 'plan') return stringify(plan);
    const list = [...(what === 'all' ? world.keys() : dirty)].map(line); dirty.clear(); return stringify(list);
  };
})()`;

/** a fresh world: `run(code)`, and `take('plan' | 'changes' | 'all')`, JSON text */
const fresh = () => {
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
  const take = vm.runInContext(PRELUDE, context);
  return { run: (code, timeout) => { vm.runInContext(code, context, { timeout, filename: 'program.js' }); }, take: (what) => String(take(what)) };
};
const say = (text) => process.stdout.write(`${text}\n`);
/** (an error of the program's own context, read without trusting it) */
const why = (e) => { try { const line = /program\.js:(\d+)/.exec(String(e.stack)); return `${String(e.name)}: ${String(e.message)}${line ? ` (line ${line[1]})` : ''}`.slice(0, 400); } catch { return 'the program failed'; } };

let text = '', from = 0, scanned = 0, live = fresh(), told = null;
/**
 * The statements written whole so far, run one after the other: a line that starts at the margin, and does not go on with
 * the one before it, begins a new one. A program that cannot be run so (a helper used before it is written) only loses
 * its live preview.
 */
const follow = (more) => {
  text += more; if (!live) return;
  for (let at; (at = text.indexOf('\n', scanned)) >= 0 && at + 8 < text.length;) {
    scanned = at + 1;
    if (/^(\s|[)\]}.,?:;&|+*/%=<>-]|(else|catch|finally)\b)/.test(text.slice(scanned, scanned + 8)) && !/^(\/\/|\/\*)/.test(text.slice(scanned, scanned + 2))) continue;
    const code = text.slice(from, scanned);
    try { new vm.Script(code); } catch { continue; }
    from = scanned;
    try { live.run(code, 1500); } catch { live = null; return; }
  }
  const plan = live.take('plan'); if (plan !== 'null' && plan !== told) { told = plan; say(`{"plan":${plan}}`); }
  const changes = live.take('changes'); if (told && changes !== '[]') say(`{"changes":${changes}}`);
};

for await (const line of readline.createInterface({ input: process.stdin })) {
  const message = JSON.parse(line);
  if (message.more !== undefined) { follow(message.more); continue; }
  const world = fresh();
  try { world.run(message.end, 15_000); say(`{"done":{"plan":${world.take('plan')},"blocks":${world.take('all')}}}`); } catch (e) { say(JSON.stringify({ error: why(e) })); }
}
