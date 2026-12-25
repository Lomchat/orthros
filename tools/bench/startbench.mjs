#!/usr/bin/env node
// Startup benchmark (Node, headless, no rendering): runs a manifest from a fresh user profile until the first call of
// an API (the end of a phase: --until-api, default CreateProcessA) and reports the wall time, the CPU time of the
// process (less sensitive than wall time to other load on a shared machine) and the guest instructions executed.
// Compares JIT variants: `ORTHROS_JIT_OPTS='{"nestLoops":true}' node tools/bench/startbench.mjs <manifest.json>`.
//   node tools/bench/startbench.mjs <manifest.json> [--until-api CreateProcessA] [--limit 600] [--bg | --cold] [--save <dir>] [--until-insns <M>]
//     [--input <scenario> [--coords W,H] | --bench <bench name>] [--child]
// A launcher's game (Age of the Ring: lotrbfme2ep1.exe starts game.dat): --child --until-api none, e.g.
//   startbench.mjs aotr-10 --games-dir data/games --until-api none --child --input <scenario> --coords 1024,768
import './node-wasm-flags.mjs'; // (branch hints honoured, as in Chrome)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Vm } from '../../src/core/vm.js';
import { normalizeWin } from '../../src/vfs/vfs.js';
import { RealClock, VirtualClock } from '../../src/core/clock.js';
import { HeadlessHost } from '../../src/server/display.js';
import { Registry } from '../../src/win32/registry.js';
import { loadManifest, makeVfs } from '../../src/server/cli.js';
import { loadGameCatalog } from '../../src/server/game-catalog.js';
import { decode, fmtInsn } from '../../src/cpu/decoder.js';
import { listRegion } from '../../src/cpu/jit/listing.js';
import { PROF_OPS_BASE, NOCHAIN_PROF, SITE_PROF, T2_PROF, T2_PROF_NAMES } from '../../src/cpu/jit/translate.js';
import { FAST_PROF, FAST_PROF_SLOTS, FAST_NAMES } from '../../src/cpu/jit/runtime.js';
import { jitMix, jitShape, stackSlotMix } from './jit-mix.mjs';
import { NodeScenario } from './node-scenario.mjs';
import { installNodeGfx, programsLine } from './node-gfx.mjs';
import { LearnedHeat, RangeHeat } from '../../src/cpu/jit/heat.js';
import { RegionFeed } from '../../src/cpu/jit/region-feed.js';
import { TranslatorPool } from '../../src/cpu/jit/translator-pool.js';
import { acct, C as ACCT, catsObject } from '../../src/core/frame-acct.js';
import { VMem } from '../../src/win32/vmem.js';
import { resHeapStats } from '../../src/win32/res-mem.js';
import { refreshApiOpt } from '../../src/core/api-opt.js';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
const target = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!target) { console.error('usage: node tools/bench/startbench.mjs <manifest.json> [--until-api CreateProcessA] [--limit 600]'); process.exit(2); }
const untilApi = opt('until-api', 'CreateProcessA'), limit = Number(opt('limit', 600));
// --dbg NAME=value,...: debug globals set before the run (the page's ?dbg= switches, e.g. ORTHROS_HOST_TIMER_Q=15.625)
// (split at the commas that start another NAME=: a value may hold commas itself, as ORTHROS_INTERP_RANGES=lo:hi,lo:hi)
for (const kv of (opt('dbg', '') || '').split(/,(?=[A-Za-z_]\w*=)/).filter(Boolean)) { const i = kv.indexOf('='), k = i < 0 ? kv : kv.slice(0, i), v = i < 0 ? undefined : kv.slice(i + 1); globalThis[k] = Number.isNaN(Number(v)) ? v : Number(v); }
refreshApiOpt(); // (the API-layer switches among them: read from the debug globals once)
// --until-insns <M>: stop after that many million guest instructions (a fixed amount of guest work: under
// `perf stat -e instructions:u`, the host instructions per guest instruction of a JIT variant, insensitive to the load)
const untilInsns = Number(opt('until-insns', 0)) * 1e6;
const win = opt('window') ? { a: Number(opt('window').split(':')[0]) * 1e6, b: Number(opt('window').split(':')[1]) * 1e6, c0: null, g0: 0, t0: 0 } : null;
// --games-dir <dir>: `target` is a manifest id of that game catalog (e.g. bfme2 = BFME2 1.09), as the harness takes it
const { manifest, dir } = opt('games-dir') ? (() => { const m = loadGameCatalog(opt('games-dir')).get(target); if (!m) throw new Error(`no manifest ${target}`); return { manifest: m, dir: m.folder }; })() : loadManifest(target);
// (a fresh profile: the first-launch path; --save <dir>: that empty directory, kept afterwards — the files the game wrote
// compared between variants)
const keepDir = opt('save');
if (keepDir) fs.mkdirSync(keepDir, { recursive: true });
const saveDir = keepDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'orthros-startbench-'));
const vfs = makeVfs(manifest, dir, saveDir);
// --virtual: a virtual clock (time advances with the guest's slices and sleeps) and the scenario timed on it — a run that
// repeats itself exactly (thread interleavings included) as long as nothing else varies (no --bg / --cold)
// --timescale <x>: guest milliseconds per real millisecond (as the page's ?timescale: above 1 the guest sees a slower machine)
const clock = args.includes('--virtual') ? new VirtualClock() : new RealClock(Number(opt('timescale', 1)));
// (--virtual: Math.random seeded as well — the guest's random bytes, CryptGenRandom / RtlGenRandom / CoCreateGuid, are
// the same in every run, so that two runs' render commands compare: --gfx-hash)
if (args.includes('--virtual')) { let x = 0x9e3779b9; Math.random = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; }; }
// --jitter <seed>: with --virtual, the clock jumps now and then at the end of a slice (seeded xorshift: 1 slice in 64, 1 to
// 40 ms) as when the host deschedules the emulator — other interleavings of the guest's timed threads, each seed exactly
// repeatable
if (args.includes('--virtual') && opt('jitter')) {
  let x = Number(opt('jitter')) >>> 0 || 1;
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x; };
  const tick = clock.tick.bind(clock);
  clock.tick = (ms) => { tick(ms); if ((rnd() & 63) === 0) tick(1 + (rnd() % 40)); };
}
const host = new HeadlessHost({ clock, width: manifest.display.width, height: manifest.display.height });
// --mp3-host: Miles' MP3 decoder run by the host (src/win32/miles-mp3.js), decoding in a worker thread — ffmpeg there,
// Node having no WebCodecs (a measurement stand-in for the browser's AudioDecoder); without it (and without
// ORTHROS_MP3_HOST=1) Node runs the guest's decoder. --mp3-capture <dir>: the guest decoder traced, every stream's MP3
// input and PCM output written there (tools/dev/mp3-compare.mjs compares them with the host decoders').
if (args.includes('--mp3-host') || process.env.ORTHROS_MP3_HOST === '1') {
  const { Worker: NodeWorker } = await import('node:worker_threads');
  const { Mp3Host } = await import('../../src/media/mp3-host.js');
  host.mp3 = new Mp3Host(() => { const w = new NodeWorker(new URL('../../src/media/mp3-helper.js', import.meta.url)); w.unref(); return w; }, (m) => console.log(`[mp3] ${m}`));
  globalThis.ORTHROS_MP3_HOST ??= 1;
  process.on('exit', () => { const s = host.mp3.stats, m = vm?.milesMp3Stats?.(); console.log(`[mp3] host decoding: ${s.sessions} sessions, ${s.frames} frames, ${s.waits} waits (${s.waitMs.toFixed(0)} ms), ${s.failures} failures${m ? `; streams: ${m.opens} opened, ${m.process} reads (${(m.bytes / 1048576).toFixed(1)} MB of PCM), ${m.fetches} fetches (${(m.fetchBytes / 1048576).toFixed(1)} MB), ${m.seeks} seeks, ${m.restarts} restarts at the first read` : ''}`); });
}
if (opt('mp3-capture')) {
  const dir = opt('mp3-capture'); fs.mkdirSync(dir, { recursive: true });
  globalThis.ORTHROS_MP3_HOST = 'trace';
  globalThis.ORTHROS_MP3_CAPTURE = (kind, id, bytes) => fs.appendFileSync(path.join(dir, `${id}.${kind}`), bytes);
}
// --gfx recorder|backend: the Direct3D work goes to the render worker's recorder (commands dropped: the emulator thread's
// share of the default browser path) or to the in-thread WebGL backend over a no-op context (tools/bench/node-gfx.mjs, as
// framebench); --programs <programs2-<manifest>.json>: learned GL programs compiled ahead (backend). Default: neither
// (the device's own bookkeeping only). --gfx-hash (recorder): a hash of the render commands recorded so far, at every
// scenario mark ([gfxhash] lines) — with --virtual, the same guest work gives the same commands: an API-layer change that
// must not change what reaches the GPU is checked by comparing two runs' lines
const gfx = opt('gfx') ? installNodeGfx(host, opt('gfx'), { programs: opt('programs'), hash: args.includes('--gfx-hash'), log: (l) => console.log(l) }) : null;
// --bg: the background translator in a worker thread (shared guest memory), its regions installed between slices;
// --cold: with the JIT's cold tier (Jit.runCold) — what the browser worker does
const bgWanted = args.includes('--bg') || args.includes('--cold');
// --jit-profile: profiling translations (transitions by kind, chained transitions counted), printed with the report
if (args.includes('--jit-profile')) globalThis.ORTHROS_JIT_PROFILE = true;
// --jit-sites: every region exit site (indirect calls and jumps, returns leaving the region, static exits) counts its
// executions and target changes (translate.js siteProf); the report lists them by kind and the hottest sites
if (args.includes('--jit-sites')) globalThis.ORTHROS_SITE_PROF = true;
const siteReport = () => {
  const by = new Map();
  for (const [addr, kind, a] of SITE_PROF) {
    const k = kind + ':' + addr, n = vm.mem.read32(a) >>> 0, ch = vm.mem.read32(a + 8) >>> 0;
    const e = by.get(k) ?? { addr, kind, n: 0, ch: 0, last: 0 }; e.n += n; e.ch += ch; if (n) e.last = vm.mem.read32(a + 4) >>> 0; by.set(k, e);
  }
  const kinds = new Map();
  for (const e of by.values()) {
    const s = kinds.get(e.kind) ?? { n: 0, ch: 0, sites: 0, mono: 0 }; s.n += e.n; s.ch += e.ch; if (e.n) s.sites++; if (e.ch * 20 <= e.n) s.mono += e.n; kinds.set(e.kind, s);
  }
  console.log(`[sites] ${[...kinds].map(([k, s]) => `${k} ${(s.n / 1e6).toFixed(1)}M at ${s.sites} sites, target changes ${(s.ch / 1e6).toFixed(1)}M, at sites changing <5%: ${(100 * s.mono / Math.max(1, s.n)).toFixed(0)}%`).join('; ')}`);
  const all = [...by.values()].sort((x, y) => y.n - x.n);
  const tot = all.reduce((t, e) => t + e.n, 0); let acc = 0, k90 = 0; for (const e of all) { acc += e.n; k90++; if (acc >= 0.9 * tot) break; }
  console.log(`[sites] ${(tot / 1e6).toFixed(1)}M exits, 90% at ${k90} sites`);
  const sym = (a) => { try { return vm.proc.symbolize(a); } catch { return a.toString(16); } };
  for (const e of all.slice(0, Number(opt('jit-sites-top', 40)))) console.log(`  ${e.kind} ${sym(e.addr)} ${(e.n / 1e6).toFixed(2)}M changes ${(100 * e.ch / Math.max(1, e.n)).toFixed(1)}% last ${sym(e.last)}`);
};
// --log <kinds>: the emulator log kinds printed (default crash; e.g. crash,warn — null-page faults are warnings)
// --queued-hist: with a scenario, each phase's calls per frame by API — the deferred queue's drained calls included (Vm
// apiHist: every call dispatched to JavaScript or drained; --api-hist has the dispatched ones alone) — [queued] lines
let vm = new Vm({ vfs, clock, host, logKinds: (opt('log') ?? 'crash').split(','), sharedMemory: bgWanted, apiHist: args.includes('--queued-hist') });
const rootVm = vm;
// (measurement: ORTHROS_PERF_FIFO=<perf record/stat --control fifo>: a scenario's dbg:ORTHROS_PERF_CTL=1 / 0 enables / disables
// the counting, so that perf measures one phase only)
if (process.env.ORTHROS_PERF_FIFO) {
  const fd = fs.openSync(process.env.ORTHROS_PERF_FIFO, 'w');
  Object.defineProperty(globalThis, 'ORTHROS_PERF_CTL', { configurable: true, get: () => undefined, set: (v) => {
    fs.writeSync(fd, v ? 'enable\n' : 'disable\n');
    const fg = vm.group?.foreground ?? vm;
    // (ORTHROS_TIER2_COUNT: tier 2's counters, translate.js T2_PROF, at each switch)
    const t2 = process.env.ORTHROS_TIER2_COUNT ? ' tier 2 ' + T2_PROF_NAMES.map((k, i) => `${k} ${(fg.mem.read32(T2_PROF + 4 * i) / 1e6).toFixed(2)}M`).join(' ') + ` insns ${(Number(fg.mem.read32(T2_PROF + 64) + fg.mem.read32(T2_PROF + 68) * 2 ** 32) / 1e6).toFixed(0)}M` : '';
    console.log(`[perf] ${v ? 'enable' : 'disable'} at ${(fg.guestInsns / 1e6).toFixed(0)} M guest instructions${t2}`);
  } });
}
// --regions <file>: learned region entries (the server's regions-<manifest>.json) translated ahead in the background
// worker as the page worker does (feedBackground), in their order of first use
const learnedRegions = opt('regions') ? JSON.parse(fs.readFileSync(opt('regions'), 'utf8')).sort((x, y) => x[1] - y[1]).map(([k]) => { const [m, rva, fpc] = k.split(':'); return [m, Number(rva), fpc === '' ? null : Number(fpc)]; }) : null;
// --hot-pack <dir> (with --bg / --cold): the hot pack (src/cpu/jit/hot-pack.js) kept in that folder, made after --hot-windows
// half seconds (default 240, the page's), its machine code kept at the end of a run that used it (hot-store-node.mjs)
const hotDir = opt('hot-pack') ? path.resolve(opt('hot-pack')) : null, hotEvery = Number(opt('hot-windows') ?? 240);
const hotTools = hotDir ? await import('./hot-store-node.mjs') : null;
const hotName = (v) => `${path.basename(target)}${v === vm ? '' : '-child'}`;
const hotMessage = (v, d) => {
  if (d.type !== 'pack') { console.log(`[hot pack] ${JSON.stringify(d)}`); return; }
  v.jit.attachPack(d.module, d.meta); hotUsed = { name: hotName(v), module: d.module, jit: v.jit, modules: v.proc.moduleList };
  console.log(`[hot pack] ${d.meta.regions.length} regions here after ${d.ms.toFixed(0)} ms${d.meta.native ? ` with ${(d.meta.native / 1048576).toFixed(1)} MB of machine code` : ''}`);
};
let hotUsed = null, hotTickAt = 0, hotLook = hotEvery, hotMade = null;
const bgThreads = bgWanted ? await import('node:worker_threads') : null;
// --hot-eips <from s>:<to s>[:<lo>:<hi>] (with --bg / --cold; lo, hi: a code range in hexadecimal, for the slices ending in it the chain of return
// addresses through EBP, inside the range << outside): where the time slices of those seconds end — each a fixed number of guest
// instructions —, the 16 addresses met most with the code there: which loop a hot region (--cpu-prof) spends its time in
const hotEips = opt('hot-eips') ? { from: Number(opt('hot-eips').split(':')[0]), to: Number(opt('hot-eips').split(':')[1] ?? 1e9), n: 0, at: new Map(), vm: null, lo: parseInt(opt('hot-eips').split(':')[2] ?? '0', 16), hi: parseInt(opt('hot-eips').split(':')[3] ?? '0', 16), in: 0, from2: new Map() } : null;
/** a background translator for VM `v` (the process at start, and with --child each child process: its own worker) */
const attachBg = (v) => {
  const { Worker, MessageChannel, receiveMessageOnPort } = bgThreads;
  const channels = [];
  for (let i = 0; i < Number(opt('translators') ?? 1); i++) { // (--translators <n>: several, as the page has on a machine with threads to spare — translator-pool.js)
    const ch = new MessageChannel(); channels.push(ch);
    const w = new Worker(`import { workerData } from 'node:worker_threads'; import { handleMessage, urgentFirst } from ${JSON.stringify(new URL('../../src/cpu/jit/bg-translate.js', import.meta.url).href)};
      import { nodeHotStore } from ${JSON.stringify(new URL('./hot-store-node.mjs', import.meta.url).href)};
      const reply = (r, t = []) => workerData.port.postMessage(r, t);
      const on = ${args.includes('--fifo')} ? (m) => handleMessage(m, reply) : urgentFirst(reply, setImmediate);
      workerData.port.on('message', (m) => { if (m.type === 'init' && m.pack) m.pack.store = nodeHotStore(m.pack.dir); on(m); });`, { eval: true, workerData: { port: ch.port2 }, transferList: [ch.port2] });
    w.unref();
  }
  if (hotDir && v.jit.hotCounts === null) v.jit.enableHotPack();
  v.jit.attachBackground(new TranslatorPool(channels.map((ch) => ch.port1)), null, hotDir ? { name: hotName(v), dir: hotDir, key: 'bench' } : null);
  v.jit.coldTier = args.includes('--cold');
  const shards = channels.length, feed = learnedRegions ? new RegionFeed(learnedRegions) : null;
  if (args.includes('--miss-report')) v.jit.learned = [];
  if (feed) v.jit.missed = [];
  const ready = [[], []]; let lastPhaseAt = 0, lastPhaseFrames = 0, lastPhaseDraws = 0; // (ready: the answers, what the game waits for first — installed 3 ms at a time, as the page does)
  const sliceEnd = v.sliceEnd.bind(v);
  v.sliceEnd = (t, o) => {
    if (hotEips) { const s = (performance.now() - t0) / 1000; if (s >= hotEips.from && s < hotEips.to) { const a = t.cpu.eip >>> 0; hotEips.n++; hotEips.at.set(a, (hotEips.at.get(a) ?? 0) + 1); hotEips.vm = v; if (a >= hotEips.lo && a < hotEips.hi) { const m = v.mem, l = []; for (let b = t.cpu.ebp >>> 0, i = 0; i < 24 && b > 0x10000 && b < 0x7f000000; i++) { l.push(m.read32(b + 4) >>> 0); const nb = m.read32(b) >>> 0; if (nb <= b) break; b = nb; } const k = l.filter((x) => x < hotEips.lo || x >= hotEips.hi).slice(0, 4).map((x) => x.toString(16)).join(' < '), q = l.filter((x) => x >= hotEips.lo && x < hotEips.hi).map((x) => x.toString(16)).join(' < '); hotEips.in++; hotEips.from2.set(`${q} << ${k}`, (hotEips.from2.get(`${q} << ${k}`) ?? 0) + 1); } } }
    if (feed && v.proc) {
      feed.setModules(v.proc.moduleList);
      if (!args.includes('--feed-in-order')) for (const eip of v.jit.missed) { const mod = v.proc.moduleByAddr(eip); if (mod) feed.miss(mod.name.toLowerCase(), eip - mod.base); }
      v.jit.missed.length = 0;
      while (v.jit.bgLeast() < 2 && v.jit.bgPending() < 4 * shards && ready[1].length < 4 * shards) { const list = feed.next(48 * shards); if (!list.length) break; v.jit.bgPrewarm(list); }
    }
    if (v.jit.coldQueue.length) v.jit.flushCold();
    channels.forEach((ch, i) => { for (let m; (m = receiveMessageOnPort(ch.port1)); ) { const d = m.message; if (d.type === 'warm-stats') { if (v.jit.bg) v.jit.bg.warm[i] = d.warm; } else if (d.type.startsWith('pack')) hotMessage(v, d); else ready[d.type === 'consolidated' || v.jit.bgIsUrgent(d.id) ? 0 : 1].push(d); } });
    if (ready[0].length || ready[1].length) { const t1 = performance.now(), all = globalThis.ORTHROS_BG_BUDGET === 0; do v.jit.bgInstall(ready[0].length ? ready[0].shift() : ready[1].shift()); while ((ready[0].length || ready[1].length) && (all || performance.now() - t1 < 3)); }
    const now = performance.now();
    if (now - lastPhaseAt >= 500 && v.jit.bg) { // (the session's phase, for the translators' pre-warming)
      lastPhaseAt = now;
      const d = v.d3dDevice;
      if (!d || d.frames === 0) v.jit.bgPhase(0);
      else { const df = d.frames - lastPhaseFrames, dd = d.draws - lastPhaseDraws; lastPhaseFrames = d.frames; lastPhaseDraws = d.draws; v.jit.bgPhase(df > 0 && dd / df >= 120 ? 2 : 1); }
    }
    if (hotDir && v.jit.pack) v.jit.packStep(v.proc.moduleList, 2);
    if (hotDir && performance.now() - hotTickAt >= 500) {
      hotTickAt = performance.now(); v.jit.hotCounts.tick();
      if (v.jit.hotCounts.windows >= hotLook) { hotLook = v.jit.hotCounts.windows + hotEvery; const made = v.jit.makePack(v.proc.moduleList, hotMade); console.log(`[hot pack] ${(100 * v.jit.hotCounts.held).toFixed(1)} % of the time in code kept${made ? `; ${made.entries.size} regions asked for a new pack` : ''}`); if (made) hotMade = made; }
    }
    return sliceEnd(t, o);
  };
};
if (bgWanted && vm.jit) attachBg(vm);
globalThis.__vm = vm; // (wrappers: tools reading the VM after the run)
// --d3dx-prof: D3DX image work timed by kind of operation (d3dx9.js prof, as the harness's --api-times), printed with
// the surface lock patterns at each scenario mark ([d3dx] lines); a clock read per API call
if (args.includes('--d3dx-prof')) vm.apiTimes = new Map();
// --pack-out <prefix>: the regions the run's slices ended in, the most often first, translated into a hot pack
// (src/cpu/jit/hot-pack.js) at the end: <prefix>.wasm, <prefix>.json and, compiled by TurboFan here, <prefix>.native — what
// Chrome's code cache keeps of a pack streamed in an earlier visit. --pack-from <phase>: sampled from that scenario mark on.
// --pack <prefix>: such a pack taken at the start (--pack-cold: without its native code, as on a first visit)
const packOut = opt('pack-out'), packIn = opt('pack'), hotSamples = new Map(); let hotN = 0;
const v8natives = async () => { const v8 = await import('node:v8'); v8.setFlagsFromString('--allow-natives-syntax'); return { ser: new Function('m', 'return %SerializeWasmModule(m)'), des: new Function('b', 'w', 'return %DeserializeWasmModule(b, w)'), up: new Function('f', '%WasmTierUpFunction(f)') }; };
let packLoaded = null;
if (packIn) {
  const wire = fs.readFileSync(`${packIn}.wasm`), meta = JSON.parse(fs.readFileSync(`${packIn}.json`, 'utf8')), t = performance.now();
  let module;
  if (args.includes('--pack-cold')) module = new WebAssembly.Module(wire);
  else { const nat = await v8natives(), b = fs.readFileSync(`${packIn}.native`); module = nat.des(b.buffer.slice(b.byteOffset, b.byteOffset + b.length), new Uint8Array(wire)); if (!module) throw new Error('the pack\'s native code was refused'); }
  packLoaded = { module, meta }; console.log(`[pack] ${meta.regions.length} regions, ${(wire.length / 1048576).toFixed(1)} MB of WebAssembly, loaded in ${(performance.now() - t).toFixed(0)} ms`);
}
const packSetup = (v) => {
  if (packLoaded && v.jit) { if (!v.jit.reservePack(packLoaded.meta.regions.length)) throw new Error('pack: table indexes taken'); v.jit.attachPack(packLoaded.module, packLoaded.meta); }
  if (!packLoaded && !packOut) return;
  const sliceEnd = v.sliceEnd.bind(v);
  v.sliceEnd = (t, o) => {
    if (packLoaded && v.proc) v.jit.packStep(v.proc.moduleList);
    if (packOut && v === vm && (!opt('pack-from') || scenario?.phase && (packOn ||= scenario.phase.label === opt('pack-from')))) {
      const r = v.jit.blockMap.get(t.cpu.eip >>> 0)?.region; hotN++;
      if (r) { const k = `${r.entry}:${r.fpc ?? ''}`; hotSamples.set(k, (hotSamples.get(k) ?? 0) + 1); }
    }
    return sliceEnd(t, o);
  };
};
let packOn = false;
const writePack = async () => {
  const { buildHotPack } = await import('../../src/cpu/jit/hot-pack.js');
  const list = [...hotSamples].sort((a, b) => b[1] - a[1]).map(([k]) => { const [e, f] = k.split(':'); return [Number(e), f === '' ? null : Number(f)]; });
  const { heat, visitSlots, fnIdx, fpcAssume, countSlots, boundaries, ...o } = vm.jit.translateOptsBase(0, null), t = performance.now();
  const { wasm, meta } = buildHotPack(vm.mem, list, { opts: o, heat: vm.jit.heat, modules: vm.proc.moduleList.map((m) => ({ name: m.name, base: m.base, size: m.size })), shared: vm.jit.shared, maxRegions: Number(opt('pack-regions', 4096)) });
  const t1 = performance.now(), nat = await v8natives(), module = new WebAssembly.Module(wasm), inst = new WebAssembly.Instance(module, vm.jit.imports);
  for (let k = 0; k < meta.regions.length; k++) nat.up(inst.exports['r' + k]);
  const t2 = performance.now(), native = Buffer.from(nat.ser(module));
  fs.writeFileSync(`${packOut}.wasm`, wasm); fs.writeFileSync(`${packOut}.json`, JSON.stringify(meta)); fs.writeFileSync(`${packOut}.native`, native);
  let tot = 0, acc = 0; for (const n of hotSamples.values()) tot += n; const cov = new Map(meta.regions.map((r) => [`${meta.modules[r.m].base + r.e}:${r.a ?? ''}`, 1])); for (const [k, n] of hotSamples) if (cov.has(k)) acc += n;
  console.log(`[pack] ${hotN} samples, ${hotSamples.size} regions seen; pack of ${meta.regions.length} regions (${(100 * acc / tot).toFixed(1)} % of the samples as entries): ${(wasm.length / 1048576).toFixed(1)} MB of WebAssembly in ${(t1 - t).toFixed(0)} ms, TurboFan ${((t2 - t1) / 1000).toFixed(1)} s, ${(native.length / 1048576).toFixed(1)} MB native`);
};
const jitSetup = (v) => {
  if (process.env.ORTHROS_JIT_OPTS && v.jit) Object.assign(v.jit.opts, JSON.parse(process.env.ORTHROS_JIT_OPTS));
  // --mix: translations count their blocks' executions; the report adds the dynamic instruction mix (tools/bench/jit-mix.mjs)
  if (args.includes('--mix') && v.jit) v.jit.opts.blockCounts = true;
  if (opt('jit-opts') && v.jit) Object.assign(v.jit.opts, JSON.parse(opt('jit-opts'))); // (the same, as an option)
  if (v.jit?.opts.consolidateEvery) v.jit.consolidateEvery = v.jit.opts.consolidateEvery; // (read by the constructor)
  if (opt('heat-out') && v.jit) v.jit.opts.visit = true;
};
jitSetup(vm); packSetup(vm);
if (process.env.ORTHROS_JIT_STATS && vm.jit) {
  vm.jit.stepHist = new Map();
  // a few samples per address: control word, ST(0), the memory operand (m64) and the interpreter's result
  const samples = new Map();
  vm.jit.stepSample = (cpu) => {
    const a = cpu.eip >>> 0, list = samples.get(a) ?? []; if (list.length >= 3 || Math.random() > 0.001) return;
    let mem = null; try { const insn = decode(vm.mem, a); const o = insn.ops.find((x) => x.t === 2); if (o) { const ea = ((o.base >= 0 ? cpu.reg(o.base) : 0) + (o.index >= 0 ? cpu.reg(o.index) << o.scale : 0) + o.disp) >>> 0; mem = vm.mem.readF64(ea); } } catch { /* */ }
    list.push(`cw=${cpu.fpuCw.toString(16)} st0=${cpu.st(0)} m64=${mem}`); samples.set(a, list);
  };
  vm.jit.stepSamples = samples;
}
vm.registry = new Registry();
vm.registry.seed(manifest.registry);
// --heat <file>: learned code heat ({ module: [rva, length, ...] }, as the server's heat-<manifest>.json), applied as the
// modules load (the regions leave out what never ran, see src/cpu/jit/heat.js); --heat-out <file>: the translations'
// visit flags harvested at the end, merged into that file
const learnedHeat = opt('heat') && vm.jit ? new LearnedHeat(JSON.parse(fs.readFileSync(opt('heat'), 'utf8'))) : null;
let heatModules = 0;
const writeHeat = () => {
  const f = opt('heat-out'); if (!f || !vm.jit) return;
  const pairs = vm.jit.harvestVisits(), byMod = new Map();
  let old = {}; try { old = JSON.parse(fs.readFileSync(f, 'utf8')); } catch { /* new */ }
  for (const [mod, l] of Object.entries(old)) { const h = new RangeHeat(); for (let i = 0; i + 1 < l.length; i += 2) h.add(l[i], l[i] + l[i + 1]); byMod.set(mod, h); }
  for (let i = 0; i < pairs.length; i += 2) {
    const m = vm.proc.moduleByAddr(pairs[i]); if (!m || pairs[i + 1] > m.base + m.size) continue;
    const k = m.name.toLowerCase(); if (!byMod.has(k)) byMod.set(k, new RangeHeat());
    byMod.get(k).add(pairs[i] - m.base, pairs[i + 1] - m.base);
  }
  const out = {}; let n = 0;
  for (const [k, h] of byMod) { const p = h.pairs(), l = []; for (let i = 0; i < p.length; i += 2) l.push(p[i], p[i + 1] - p[i]); out[k] = l; n += p.length / 2; }
  fs.writeFileSync(f, JSON.stringify(out));
  console.log(`[heat] ${pairs.length / 2} blocks visited, ${n} ranges in ${f}`);
};
const t0 = performance.now(), c0 = process.cpuUsage();
const report = (why) => {
  writeHeat();
  if (gfx?.kind === 'backend') { const l = programsLine(gfx); if (l) console.log(l); }
  const wall = (performance.now() - t0) / 1000, cpu = process.cpuUsage(c0).user / 1e6, minsns = vm.guestInsns / 1e6;
  if (process.env.ORTHROS_JIT_STATS) {
    const j = vm.jit?.stats ?? {}; console.log(Object.entries(j).filter(([, v]) => typeof v === 'number').map(([k, v]) => `${k}=${Math.round(v)}`).join(' '));
    for (const v of vm.group?.vms ?? [vm]) if (v.jit?.libLive?.size) console.log(`[libkernels] ${v.proc?.exe?.name ?? '?'}: ${v.jit.libReport()}`);
    // the instructions the regions leave to the interpreter (EXIT_STEP), by address, with the x87 control word then
    if (vm.jit?.stepHist) for (const [a, n] of [...vm.jit.stepHist].sort((x, y) => y[1] - x[1]).slice(0, 12)) { let d = '?'; try { d = fmtInsn(decode(vm.mem, a)); } catch { /* */ } console.log(`  step ${n} x ${vm.proc.symbolize(a)}  ${d}  ${(vm.jit.stepSamples?.get(a) ?? []).join(' | ')}`); }
  }
  // --list <hex eip,...>: the translation listing of the live regions holding these addresses (with block counts when
  // translated with them: --jit-opts '{"blockCounts":true}'), as the harness's jitlist:<eip>; --list-brief: counts only
  // --counts-out <file>: every live region's counted guest instructions (translations with block counters), as JSON
  // --blocks-out <file>: every live counted region's blocks [entry, fnIdx, x87 mode, [[eip, end, count]...]] (how often each
  // guest block ran in which region: the duplication of hot code across regions)
  if (opt('blocks-out') && vm.jit) fs.writeFileSync(opt('blocks-out'), JSON.stringify(vm.jit.regions.filter((r) => r.counters >= 0).map((r) => { const cs = vm.jit.blockCounts(r); return [r.entry, r.fnIdx, r.fpc ?? null, r.blocks.map((b) => [b.eip, b.end, cs[b.index]])]; })));
  if (opt('counts-out') && vm.jit) fs.writeFileSync(opt('counts-out'), JSON.stringify(vm.jit.regions.filter((r) => r.counters >= 0).map((r) => [r.entry.toString(16), ((cs) => r.blocks.reduce((n, b) => n + cs[b.index] * (b.end - b.eip), 0))(vm.jit.blockCounts(r))])));
  // --list-top <n>: the n regions that ran the most counted guest instructions (translations with block counters)
  const top = Number(opt('list-top', 0)) && vm.jit ? vm.jit.regions.filter((r) => r.counters >= 0).map((r) => [r, ((cs) => r.blocks.reduce((n, b) => n + cs[b.index] * (b.end - b.eip), 0))(vm.jit.blockCounts(r))]).sort((x, y) => y[1] - x[1]).slice(0, Number(opt('list-top'))).map(([r]) => r) : [];
  // (--list-top lists the counted regions themselves — an x87-mode version included —, with their x87 mode)
  for (const a of [...(opt('list', '') || '').split(',').filter(Boolean), ...top]) {
    const r = typeof a === 'string' ? vm.jit?.regionAt(parseInt(a, 16)) : a;
    if (!r) { console.log(`list ${a}: no live region`); continue; }
    if (typeof a !== 'string') console.log(`list ${r.entry.toString(16)}: x87 mode ${r.fpc === null || r.fpc === undefined ? 'generic' : '0x' + r.fpc.toString(16)}${r.first ? ' (a version)' : ''}`);
    try { console.log(listRegion(vm.mem, r.entry, { ...vm.jit.translateOpts(r.fnIdx, r.fpc), blockCounts: false }, { counts: vm.jit.blockCounts(r), ops: !args.includes('--list-brief') }).text); } catch (e) { console.log(`list ${a}: ${e.message}`); }
  }
  // --x87-modes: the live regions by x87 mode (generic, or precision / rounding control bits: 0x000 24-bit nearest,
  // 0xc00 24-bit toward zero, 0x200 53-bit, 0x300 64-bit...) — which arithmetic paths a session's code runs
  if (args.includes('--x87-modes') && vm.jit) {
    const h = new Map(); for (const r of vm.jit.regions) { const k = r.fpc === null || r.fpc === undefined ? 'none' : '0x' + (r.fpc & 0xf00).toString(16); h.set(k, (h.get(k) ?? 0) + 1); }
    console.log(`[x87modes] live regions by x87 mode: ${[...h].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  }
  if (vm.jit?.stats.smcChecks) console.log(`[smc] store checks emitted ${vm.jit.stats.smcChecks}, of which group checks ${vm.jit.stats.smcGroups}; stores covered by a group ${vm.jit.stats.smcGrouped}`);
  // --stack-mix: the guest frame-slot accesses of the counted regions (jit-mix.mjs stackSlotMix; with --mix too)
  if ((args.includes('--mix') || args.includes('--stack-mix')) && vm.jit) console.log(stackSlotMix(vm.jit));
  if (args.includes('--mix') && vm.jit) { console.log(jitMix(vm.jit)); console.log(jitShape(vm.jit, listRegion)); const st = vm.jit.stats; console.log(`[mix] chained transitions ${(st.chained / 1e6).toFixed(1)} M, misses ${st.misses}, fallback steps ${st.fallbackSteps}, interpreter steps ${st.steps}`); }
  if (args.includes('--jit-profile') && vm.jit) { for (const t of vm.proc?.threads ?? []) vm.jit.harvest(t.cpu.b4); console.log(`[jitprof] ${Object.entries(vm.jit.stats.prof ?? {}).filter(([, v]) => v).map(([k, v]) => `${k} ${(v / 1e6).toFixed(1)}M`).join(', ')}; chained ${(vm.jit.stats.chained / 1e6).toFixed(1)}M; unchained (thunk, stop, budget, miss) ${[0, 1, 2, 3].map((k) => (vm.mem.read32(PROF_OPS_BASE + NOCHAIN_PROF + 4 * k) / 1e6).toFixed(1) + 'M').join(' ')}; API calls ${(vm.apiCalls / 1e6).toFixed(1)}M`);
    // (the fast-path API calls the dispatcher ran in WASM, per API)
    const u32 = vm.mem.u32, base = FAST_PROF >>> 2, names = Object.entries(FAST_NAMES).reduce((a, [k, v]) => { a[v] ??= k.replace(/^[a-z0-9]+\.dll!/, ''); return a; }, { 16: 'deferred COM' });
    const per = []; for (let i = 0; i < FAST_PROF_SLOTS; i++) if (u32[base + i]) per.push([names[i] ?? i, u32[base + i]]);
    console.log(`[jitprof] fast API calls: ${per.sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${(n / 1e6).toFixed(2)}M`).join(', ')}`); }
  if (globalThis.ORTHROS_SITE_PROF) siteReport();
  if (apiHist) console.log(`[api] ${[...apiHist].sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.API_HIST_N || 25)).map(([k, v]) => `${k} ${(v / 1e6).toFixed(2)}M`).join(', ')}`);
  if (threadInsns) console.log(`[threads] ${[...threadInsns].sort((a, b) => b[1] - a[1]).map(([id, n]) => `t${id} ${(n / 1e6).toFixed(0)}M`).join(', ')}`);
  // (each thread's Sleep pattern: Sleep(0) calls, those that ran a ready thread, throttled ones, streaks ended by a gap
  // of 50 µs or more / by other API calls between, and the short and long sleeps)
  for (const t of vm.proc?.threads ?? []) if (t.sleepStats) { const s = t.sleepStats; console.log(`[sleeps] t${t.id} prio ${t.priority ?? 0}: Sleep(0) ${s.zero} (ran another thread ${s.yields ?? 0}, only lower priorities ready ${s.lowerReady ?? 0}, throttled ${s.throttled}, streaks ended by a gap ${s.brokeGap ?? 0} / by other calls ${s.brokeApi ?? 0}), Sleep(1..2) ${s.short}, longer ${s.long}`); }
  { const u = [...(vm.proc?.unknownImports ?? [])]; if (u.length) console.log(`[unknown] ${u.length} unimplemented imports; called: ${u.filter(([, v]) => v.calls).sort((a, b) => b[1].calls - a[1].calls).map(([k, v]) => `${k} x${v.calls} (${v.from})`).join(', ') || 'none'}`); }
  if (vm.sleepSites) console.log(`[sleeps] Sleep(0) call sites: ${[...vm.sleepSites].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  if (args.includes('--sleeps')) console.log(`[sleeps] threads: ${(vm.proc?.threads ?? []).map((t) => `t${t.id} prio ${t.priority ?? 0} ${['ready', 'running', 'blocked', 'suspended', 'done'][t.state] ?? t.state}${t.blockReason ? ` [${typeof t.blockReason === 'function' ? t.blockReason() : t.blockReason}]` : ''}`).join(', ')}`);
  for (const t of vm.proc?.threads ?? []) if (t.pollIdle) { const s = t.pollIdle; console.log(`[pollidle] t${t.id}: ${s.parks} waits (${s.longParks} long), polling ended ${s.ends} times (${s.cut} right after a wait), wait overshoot ${s.over.toFixed(2)} ms, interval min ${s.ivs.length ? Math.min(...s.ivs).toFixed(2) : '-'} of [${s.ivs.map((x) => x.toFixed(1)).join(' ')}] ms, spins near the expected end ${s.near}, ends after it ${s.late} (by ${(s.lateMs / Math.max(1, s.late)).toFixed(2)} ms), streaks broken by guest work ${s.loose}, no wait for a ready thread of its priority ${s.busy ?? 0}${s.hist ? `, guest instructions between calls (log2 histogram) ${s.hist.map((n, i) => n ? `2^${i}:${n}` : '').filter(Boolean).join(' ')}` : ''}`); }
  for (const l of vm.peekReport()) console.log(l);
  if (hotEips?.vm) {
    const v = hotEips.vm, page = new Map(); for (const [a, n] of hotEips.at) page.set(a >>> 6, (page.get(a >>> 6) ?? 0) + n);
    console.log(`[hot-eips] ${hotEips.n} slices; by 64 bytes: ${[...page].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([p, n]) => `${v.proc.symbolize(p << 6 >>> 0)} ${(100 * n / hotEips.n).toFixed(1)} %`).join(', ')}`);
    for (const [a, n] of [...hotEips.at].sort((x, y) => y[1] - x[1]).slice(0, 16)) {
      const l = []; let e = a; for (let i = 0; i < 14; i++) { try { const d = decode(v.mem, e); l.push(fmtInsn(d)); if (d.next <= e) break; e = d.next; if (/^(ret|jmp)/i.test(l[l.length - 1])) break; } catch { break; } }
      console.log(`  ${(100 * n / hotEips.n).toFixed(1).padStart(5)} %  ${v.proc.symbolize(a)}: ${l.join(' ; ')}`);
    }
  }
  if (hotEips?.in) for (const [k, n] of [...hotEips.from2].sort((x, y) => y[1] - x[1]).slice(0, 24)) console.log(`[hot-eips] ${(100 * n / hotEips.in).toFixed(1).padStart(5)} %  ${k}`);
  if (hotUsed) { hotUsed.jit.hotCounts.tick(); hotUsed.jit.makePack(hotUsed.modules, null, 0); console.log(`[hot pack] used: ${hotUsed.jit.pack.installed} regions in place in ${hotUsed.jit.pack.ms.toFixed(0)} ms; ${(100 * hotUsed.jit.hotCounts.held).toFixed(1)} % of the time in them; ${(hotTools.keepNative(hotDir, hotUsed.name, hotUsed.module) / 1048576).toFixed(1)} MB of machine code kept`); }
  // --miss-report (with --regions): the entries met before their translation (translated here, or asked by the cold tier), by phase
  if (args.includes('--miss-report') && learnedRegions) {
    const known = new Set(learnedRegions.map(([m, rva]) => `${m}:${rva}`)), by = new Map();
    for (const [eip, , t] of vm.jit.learned ?? []) {
      const mod = vm.proc.moduleByAddr(eip), ph = scenario?.results.find((x) => t + performance.timeOrigin <= x.endMs)?.label ?? 'end';
      const b = by.get(ph) ?? [0, 0]; by.set(ph, b); b[0]++; if (!mod || !known.has(`${mod.name.toLowerCase()}:${eip - mod.base}`)) b[1]++;
    }
    // (what the unknown ones are: after a call, or else; and how long the answers to the cold tier took)
    const u8 = vm.mem.u8, kinds = {};
    for (const [eip] of vm.jit.learned ?? []) {
      const mod = vm.proc.moduleByAddr(eip); if (mod && known.has(`${mod.name.toLowerCase()}:${eip - mod.base}`)) continue;
      const k = u8[eip - 5] === 0xe8 ? 'after call rel' : u8[eip - 6] === 0xff && u8[eip - 5] === 0x15 ? 'after call [imm]' : (u8[eip - 2] === 0xff && (u8[eip - 1] & 0x38) === 0x10) || (u8[eip - 3] === 0xff && (u8[eip - 2] & 0x38) === 0x10) ? 'after call reg/mem' : vm.jit.blockMap.has(eip) ? (vm.jit.byEntry.has(eip) ? 'a region entry' : 'a block of a region') : 'other';
      kinds[k] = (kinds[k] ?? 0) + 1;
    }
    const lat = (vm.jit.bg.lat ?? []).sort((a, b) => a - b);
    console.log(`[misses] not in the list: ${JSON.stringify(kinds)}; answers: ${lat.length}, ms p10 ${lat[Math.floor(lat.length * 0.1)]?.toFixed(1)} p50 ${lat[lat.length >> 1]?.toFixed(1)} p90 ${lat[Math.floor(lat.length * 0.9)]?.toFixed(1)}`);
    console.log(`[misses] ${[...by].map(([ph, [n, u]]) => `${ph} ${n} (${u} not in the learned list)`).join(', ')}`);
  }
  // (--bg: the background translator's work — the learned regions translated ahead, as the page's "regions:" line)
  for (const v of vm.group?.vms ?? [vm]) if (v.jit?.bg) { const b = v.jit.bg, wm = (b.warm?.main?.warmed ?? 0) + (b.warm?.cold?.warmed ?? 0), wc = (b.warm?.main?.consol ?? 0) + (b.warm?.cold?.consol ?? 0), wms = Math.round((b.warm?.main?.ms ?? 0) + (b.warm?.cold?.ms ?? 0)); console.log(`[bg] ${v.proc?.exe?.name ?? '?'}: ${b.sent} sent, ${b.installed} installed, ${b.rejected} dropped, ${b.covered} skipped; ${Math.round(b.bgMs)} ms there (${Math.round(b.translateMs)} translating, ${Math.round(b.compileMs)} compiling${wm ? `, ${wm} warmed (${wc} consol) in ${wms} ms` : ''}); misses here ${v.jit.stats.misses}, ${v.jit.stats.regions} regions translated here in ${Math.round(v.jit.stats.translateMs)} ms`); }
  console.log(`${why}: wall ${wall.toFixed(1)} s, CPU ${cpu.toFixed(1)} s, ~${minsns.toFixed(0)} M guest instructions (${(minsns / cpu).toFixed(0)} MIPS per CPU second), ${vm.jit?.stats.regions ?? 0} regions, translation ${(vm.jit?.stats.translateMs ?? 0).toFixed(0)} ms`);
};
// --stall <ms>:<n>[:<from>]: the process stops <ms> ms (Atomics.wait) at one budget slice end in <n> (xorshift, seed
// --stall-seed, else the time), from <from> s of wall time on — the host descheduling the emulator in the middle of a
// thread's work: with the real clock the guest sees its time jump between two instructions (what a loaded machine does)
if (opt('stall')) {
  const [ms, n, from = 0] = opt('stall').split(':').map(Number), sab = new Int32Array(new SharedArrayBuffer(4)), s0 = performance.now();
  let x = (Number(opt('stall-seed', 0)) || Date.now()) >>> 0 || 1, stalls = 0;
  const sliceEnd = vm.sliceEnd.bind(vm);
  vm.sliceEnd = (t, o) => {
    if (performance.now() - s0 >= from * 1000) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; if (x % n === 0) { Atomics.wait(sab, 0, 0, ms); stalls++; } }
    return sliceEnd(t, o);
  };
  process.on('exit', () => console.log(`[stall] ${stalls} stalls of ${ms} ms`));
}
// --api-hist: the API calls dispatched to JavaScript (the WASM fast paths not counted), most frequent first, with the report
const apiHist = args.includes('--api-hist') ? new Map() : null;
// (the tick counters' reads, the translated code's fast paths included: GetTickCount / timeGetTime by any path)
if (apiHist) for (const [k, n] of [['tickCount', 'GetTickCount (all paths)'], ['mmTime', 'timeGetTime (all paths)']]) { const f = vm.timerRes[k].bind(vm.timerRes); vm.timerRes[k] = (t) => { apiHist.set(n, (apiHist.get(n) ?? 0) + 1); return f(t); }; }
// (with a scenario: each phase's API calls dispatched to JavaScript and, with --jit-profile, the dispatcher's WASM fast
// paths, per frame — [apiphase] lines, the most frequent first)
let apiHistLast = new Map(), fastLast = new Uint32Array(FAST_PROF_SLOTS);
const apiPhase = (label, frames) => {
  const f = Math.max(1, frames), d = [];
  for (const [k, v] of apiHist) { const x = v - (apiHistLast.get(k) ?? 0); if (x) d.push([k, x]); }
  apiHistLast = new Map(apiHist);
  const u32 = vm.mem.u32, b = FAST_PROF >>> 2, names = Object.entries(FAST_NAMES).reduce((a, [k, v]) => { a[v] ??= k.replace(/^[a-z0-9]+\.dll!/, ''); return a; }, { 16: 'deferred COM' }), fd = [];
  for (let i = 0; i < FAST_PROF_SLOTS; i++) { const x = u32[b + i] - fastLast[i]; fastLast[i] = u32[b + i]; if (x) fd.push([names[i] ?? i, x]); }
  console.log(`[apiphase] ${label} per frame (${frames} frames): JS ${d.sort((a, c) => c[1] - a[1]).slice(0, Number(process.env.API_HIST_N || 25)).map(([k, v]) => `${k} ${(v / f).toFixed(1)}`).join(', ')}; fast ${fd.sort((a, c) => c[1] - a[1]).map(([k, v]) => `${k} ${(v / f).toFixed(1)}`).join(', ')}`);
};
// --stall-report <ms>: while no frame has been presented for that long (a loading screen's frozen frame), once a second
// the API calls dispatched to JavaScript since the last line, per thread with their callers, the guest instructions run,
// and the threads' states ([stall] lines): what a long frame's threads do (polling, waiting, working)
const stallRep = opt('stall-report') ? { ms: Number(opt('stall-report')), frameAt: performance.now(), lastAt: 0, hist: new Map(), g0: 0 } : null;
const stallTick = (t, th) => {
  const now = performance.now(), s = stallRep;
  const caller = (vm.mem.read32(t.cpu.esp >>> 0) >>> 0);
  const k = `t${t.id} ${th.name}${th.name === 'Sleep' || th.name === 'WaitForSingleObject' ? `(${vm.mem.read32((t.cpu.esp + (th.name === 'Sleep' ? 4 : 8)) >>> 0) | 0})` : ''}@${vm.proc.symbolize(caller)}`;
  s.hist.set(k, (s.hist.get(k) ?? 0) + 1);
  if (now - s.frameAt < s.ms || now - s.lastAt < 1000) return;
  if (s.lastAt < s.frameAt) { s.hist.clear(); s.g0 = vm.guestInsns; s.lastAt = now; return; } // (the stall's first second starts here)
  console.log(`[stall] ${((now - s.frameAt) / 1000).toFixed(1)} s without a frame (frames ${vm.d3dDevice?.frames ?? 0}), ${((vm.guestInsns - s.g0) / 1e6).toFixed(0)} M guest instructions in the last second; calls: ${[...s.hist].sort((a, b) => b[1] - a[1]).slice(0, 14).map(([x, n]) => `${x} x${n}`).join(', ')}`);
  console.log(`[stall] ${vm.threadsReport().split('\nsync objects')[0].replace(/\n/g, '\n[stall]   ')}`);
  s.hist.clear(); s.g0 = vm.guestInsns; s.lastAt = now;
};
// --threads: guest instructions per thread (nested runs charged to the outermost), with the report (with --child, the
// child processes' threads too)
const threadInsns = args.includes('--threads') ? new Map() : null;
const countThreads = (v) => {
  const runThread = v.runThread.bind(v);
  v.runThread = (t, o) => { const g0 = v.guestInsns; try { return runThread(t, o); } finally { if (t.onStack === 0) threadInsns.set(t.id, (threadInsns.get(t.id) ?? 0) + v.guestInsns - g0); } };
};
if (threadInsns) countThreads(vm);
const dispatch = (v, t, i) => Vm.prototype.dispatchThunk.call(v, t, i);
let apiSeq = opt('api-seq') ? (([n, at]) => ({ n: Number(n), at: Number(at ?? 0), list: [], fast: 0 }))(opt('api-seq').split('@')) : null;
let d3dLog = 0; // (--d3d-log: Direct3D frames and draws every 5 s)
// --input <file>: a harness scenario played on the headless host (tools/bench/node-scenario.mjs); the run ends after its last
// event (--phases <file>: the phase results as JSON)
// --bench <name>: a bench scenario of the page's bench mode (tools/scenarios/bench/index.json: its file, its pointer
// coordinates scaled from its `coords` to the game's display as the page scales them); --coords W,H: the same scaling for
// an --input file
const benchDef = opt('bench') ? JSON.parse(fs.readFileSync(new URL('../scenarios/bench/index.json', import.meta.url), 'utf8')).benches.find((b) => b.name === opt('bench')) : null;
if (opt('bench') && !benchDef) throw new Error(`no bench ${opt('bench')} in tools/scenarios/bench/index.json`);
const scenarioFile = benchDef ? new URL('../scenarios/bench/' + benchDef.file, import.meta.url) : opt('input');
const scenarioFrom = benchDef?.coords ?? (opt('coords') ? opt('coords').split(',').map(Number) : null);
const scenario = scenarioFile ? new NodeScenario(fs.readFileSync(scenarioFile, 'utf8'), vm, (l) => console.log(l), args.includes('--virtual') ? () => clock.now() : undefined, { from: scenarioFrom }) : null;
// --slow-apis <ms>: with a scenario, the APIs' time in the frames longer than that, per phase ([slowapis] lines)
// (--stall-report: after the scenario's own frame hook)
if (stallRep) { const fh = vm.host.frameHook; vm.host.frameHook = () => { stallRep.frameAt = performance.now(); stallRep.hist.clear(); return fh?.(); }; }
if (scenario && opt('slow-apis')) scenario.enableSlowApis(Number(opt('slow-apis')));
if (scenario && apiHist) (scenario.phaseReports ??= []).push(apiPhase);
if (scenario && args.includes('--queued-hist')) {
  let last = new Map(), lastVm = null;
  (scenario.phaseReports ??= []).push((label, frames) => {
    const cur = vm.apiHist() ?? new Map(), f = Math.max(1, frames), d = [];
    if (lastVm !== vm) { last = new Map(); lastVm = vm; }
    for (const [k, v] of cur) { const x = v - (last.get(k) ?? 0); if (x) d.push([k.replace(/^[^!]*!/, ''), x]); }
    last = cur;
    const tot = d.reduce((t, [, x]) => t + x, 0);
    console.log(`[queued] ${label} per frame (${frames} frames): all ${(tot / f).toFixed(0)}; ${d.sort((a, c) => c[1] - a[1]).slice(0, 40).map(([k, v]) => `${k} ${(v / f).toFixed(1)}`).join(', ')}`);
  });
}
if (scenario && gfx?.link?.streamHash) (scenario.phaseReports ??= []).push((label) => console.log(`[gfxhash] ${label}: ${gfx.link.streamHash()}`));
// --gc <ms>: with a scenario, this thread's garbage collections per phase and in the frames longer than that ([gc] lines)
// --hitches <file>[:<ms>]: one JSON line per frame longer than <ms> (50): the phase and second, categories, guest instructions, what the JIT did
if (scenario && opt('hitches')) { const [f, ms] = opt('hitches').split(':'); fs.rmSync(f, { force: true }); scenario.hitch = { file: f, over: Number(ms ?? 50), at: 0, ins: 0, j: {}, med: undefined }; }
if (scenario && opt('gc')) scenario.enableGc(Number(opt('gc')), await import('node:v8'));
// --jit-profile with a scenario: each phase's profile counters (the difference since the previous mark)
if (scenario && args.includes('--jit-profile') && vm.jit) {
  let last = null;
  scenario.jitProf = () => {
    for (const t of vm.proc?.threads ?? []) vm.jit.harvest(t.cpu.b4);
    const cur = { ...(vm.jit.stats.prof ?? {}), chained: vm.jit.stats.chained, fallbackSteps: vm.jit.stats.fallbackSteps, steps: vm.jit.stats.steps ?? 0, misses: vm.jit.stats.misses, apiCalls: vm.apiCalls };
    for (let k = 0; k < 4; k++) cur['nochain' + ['Thunk', 'Stop', 'Budget', 'Miss'][k]] = vm.mem.read32(PROF_OPS_BASE + NOCHAIN_PROF + 4 * k) >>> 0;
    const d = Object.entries(cur).map(([k, v]) => [k, v - (last?.[k] ?? 0)]).filter(([, v]) => v);
    last = cur;
    return d.map(([k, v]) => `${k} ${(v / 1e6).toFixed(2)}M`).join(', ');
  };
}
// --sleeps with a scenario: each phase's Sleep pattern per thread, per frame ([sleeps] lines: the counters of kernel32's
// Sleep — the calls, Sleep(0)s that ran a ready thread, throttled ones, why their streaks ended — and the scheduler's picks)
if (scenario && args.includes('--sleeps')) {
  vm.sleepSites = new Map(); // (kernel32's Sleep(0) counts its call sites there)
  let last = new Map(), picks0 = 0;
  (scenario.phaseReports ??= []).push((label, frames) => {
    const f = Math.max(1, frames), out = [];
    const threads = [...new Set([rootVm, vm])].flatMap((v) => v.proc?.threads ?? []); // (with --child: the launcher's threads too)
    for (const t of threads) {
      const s = t.sleepStats; if (!s) continue;
      const cur = { zero: s.zero, yields: s.yields ?? 0, lower: s.lowerReady ?? 0, throttled: s.throttled, gap: s.brokeGap ?? 0, api: s.brokeApi ?? 0, work: s.brokeWork ?? 0, short: s.short, long: s.long, insns: t.insnsRun ?? 0 }, p = last.get(t.id) ?? {};
      last.set(t.id, cur);
      const d = (k) => ((cur[k] - (p[k] ?? 0)) / f).toFixed(1);
      if (cur.zero + cur.short + cur.long - (p.zero ?? 0) - (p.short ?? 0) - (p.long ?? 0) > 0) out.push(`t${t.id}(prio ${t.priority ?? 0}) Sleep(0) ${d('zero')} [ran another ${d('yields')}, only lower ready ${d('lower')}, throttled ${d('throttled')}, streak ends: gap ${d('gap')} calls ${d('api')} work ${d('work')}] Sleep(1-2) ${d('short')} longer ${d('long')}`);
    }
    // (?dbg=ORTHROS_SLEEP0_INSNS_HIST=1: guest instructions between two Sleep(0) of a streak's pattern, log2 buckets, per thread)
    for (const t of threads) if (t.sleepStats?.insnsHist) { const h = t.sleepStats.insnsHist; out.push(`t${t.id} Sleep(0) gaps in instructions ${h.map((n, i) => n ? `<2^${i}:${n}` : '').filter(Boolean).join(' ')}`); h.fill(0); }
    const picks = vm.sched?.picks ?? 0;
    console.log(`[sleeps] ${label} per frame: ${out.join('; ')}; scheduler picks ${((picks - picks0) / f).toFixed(0)}`); picks0 = picks;
  });
}
// --slow-threads <ms> (with --threads and a scenario): the guest instructions of each thread in the frames longer than
// that, against all frames, per phase ([slowthreads] lines, M per frame): which threads make the slow frames' guest time
if (threadInsns && scenario && opt('slow-threads')) {
  const over = Number(opt('slow-threads')), fh = vm.host.frameHook;
  let last = performance.now(), prev = new Map(), slow = new Map(), all = new Map(), nSlow = 0, nAll = 0;
  vm.host.frameHook = () => {
    fh?.();
    const now = performance.now(), dt = now - last; last = now;
    for (const [id, n] of threadInsns) {
      const d = n - (prev.get(id) ?? 0); prev.set(id, n); if (!d) continue;
      all.set(id, (all.get(id) ?? 0) + d); if (dt > over) slow.set(id, (slow.get(id) ?? 0) + d);
    }
    nAll++; if (dt > over) nSlow++;
  };
  (scenario.phaseReports ??= []).push((label) => {
    const ids = [...all.keys()].sort((a, b) => (all.get(b) ?? 0) - (all.get(a) ?? 0));
    console.log(`[slowthreads] ${label}: ${nSlow} frames > ${over} ms of ${nAll}; M guest instructions per frame, slow / all: ${ids.map((id) => `t${id} ${((slow.get(id) ?? 0) / Math.max(1, nSlow) / 1e6).toFixed(2)} / ${(all.get(id) / nAll / 1e6).toFixed(2)}`).join(', ')}`);
    slow = new Map(); all = new Map(); nSlow = 0; nAll = 0;
  });
}
// --cpu-prof <file.cpuprofile> --cpu-prof-window <phase>:<from s>:<to s>[,<phase>:<from>:<to>...]: a V8 CPU profile of
// this thread between those seconds of a scenario phase (e.g. play:120:180: one minute of play), for Chrome DevTools or
// a summary script (tools/dev/guest-profile.mjs: per guest function); several windows (in their order of play) write
// <file>.1, <file>.2... --alloc-prof <file> with the same windows: this thread's allocations instead (the sampling heap
// profiler), printed by allocating function and its caller, in KB per frame.
let cpuProf = null;
const allocProf = opt('alloc-prof') !== undefined;
if (scenario && (opt('cpu-prof') || allocProf)) {
  const wins = (opt('cpu-prof-window') ?? 'play:60:120').split(',').map((w, i, all) => { const [label, from, to] = w.split(':'); return { label, from: Number(from), to: Number(to), file: all.length > 1 ? `${opt('cpu-prof') ?? opt('alloc-prof')}.${i + 1}` : opt('cpu-prof') ?? opt('alloc-prof') }; });
  const { Session } = await import('node:inspector');
  cpuProf = { wins, ...wins[0], session: new Session(), on: false, done: false };
  cpuProf.session.connect();
}
const cpuProfTick = () => {
  const p = cpuProf, ph = scenario.phase; if (p.done || !ph) return;
  if (ph.label !== p.label) {
    // (the phase ended before the window did: the window ends there; a window whose phase has passed is skipped)
    if (p.on) stopCpuProf(p, `${ph.label} began`);
    else if (p.seen) { p.wins.shift(); if (p.wins.length) Object.assign(p, p.wins[0], { seen: false }); else p.done = true; }
    return;
  }
  p.seen = true;
  const s = scenario.now() - ph.t;
  if (!p.on && s >= p.from) { p.on = true;
    if (allocProf) p.session.post('HeapProfiler.startSampling', { samplingInterval: 8192, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    else { p.session.post('Profiler.enable'); p.session.post('Profiler.setSamplingInterval', { interval: 200 }); p.session.post('Profiler.start'); }
    p.frames0 = scenario.vm.d3dDevice?.frames ?? 0; console.log(`[cpuprof] started at ${p.label}+${s.toFixed(1)} s, ${(vm.guestInsns / 1e6).toFixed(0)} M guest instructions`); }
  else if (p.on && s >= p.to) stopCpuProf(p, `${p.label}+${s.toFixed(1)} s`);
};
function stopCpuProf(p, at) {
  const file = p.file, frames = (scenario.vm.d3dDevice?.frames ?? 0) - p.frames0; p.wins.shift(); p.on = false;
  if (p.wins.length) Object.assign(p, p.wins[0], { seen: false }); else p.done = true;
  if (allocProf) { p.session.post('HeapProfiler.stopSampling', (err, r) => { if (err) console.log(`[allocprof] failed: ${err.message}`); else allocReport(r.profile, frames, at); }); return; }
  p.session.post('Profiler.stop', (err, r) => { if (!err) fs.writeFileSync(file, JSON.stringify(r.profile)); console.log(`[cpuprof] ${err ? 'failed: ' + err.message : 'written ' + file} at ${at}, ${(vm.guestInsns / 1e6).toFixed(0)} M guest instructions, ${frames} frames`); });
}
function allocReport(profile, frames, at) {
  const self = new Map(); let total = 0;
  const walk = (n, parent) => {
    const cf = n.callFrame, k = `${cf.functionName || '(anonymous)'} ${cf.url.replace(/^.*\/(src|tools)\//, '')}:${cf.lineNumber + 1}`, key = cf.url ? k : `${k} < ${parent}`;
    if (n.selfSize) { self.set(key, (self.get(key) ?? 0) + n.selfSize); total += n.selfSize; }
    for (const c of n.children ?? []) walk(c, k);
  };
  walk(profile.head, '');
  const kb = (b) => (b / 1024 / Math.max(1, frames)).toFixed(2).padStart(9);
  console.log(`[allocprof] until ${at}: ${frames} frames, ${(total / 1048576).toFixed(0)} MB allocated, KB per frame: ${kb(total).trim()}\n${[...self].sort((a, b) => b[1] - a[1]).slice(0, 45).map(([k, b]) => `  ${kb(b)}  ${k}`).join('\n')}`);
}
// (`v`: the machine whose thread called the thunk — the root, or with --child a child process)
let memTick = null; // (--mem: every machine's API calls, the root's and with --child the game's)
const onThunk = (v, t, i) => {
  if (cpuProf) cpuProfTick();
  if (memTick) memTick();
  if (learnedHeat && v === vm && vm.proc.moduleList.length !== heatModules) { heatModules = vm.proc.moduleList.length; vm.jit.heatAdd(learnedHeat.apply(vm.proc.moduleList)); }
  const th = v.api.thunk(i);
  if (args.includes('--d3d-log') && performance.now() - d3dLog > 5000) { d3dLog = performance.now(); const d = vm.d3dDevice; console.log(`[d3d] t=${((d3dLog - t0) / 1000).toFixed(0)}s frames=${d?.frames ?? '-'} draws=${d?.draws ?? '-'} insns=${(vm.guestInsns / 1e6).toFixed(0)}M`); }
  // --api-seq <n>@<s>: the next n API calls dispatched to JavaScript after s seconds, run-length encoded (thread, name,
  // and, with --jit-profile, the clock reads the dispatcher's fast path ran in between), printed once recorded — e.g.
  // a loop polling an API, and what else it calls
  if (apiSeq && th && performance.now() - t0 >= apiSeq.at * 1000) {
    const u32 = vm.mem.u32, b = FAST_PROF >>> 2, fast = u32[b + 19] + u32[b + 20] + u32[b + 28], k = `t${t.id} ${th.name}${fast !== apiSeq.fast ? ` [+${fast - apiSeq.fast} fast timer]` : ''}`; apiSeq.fast = fast;
    const l = apiSeq.list; if (l.length && l[l.length - 1][0] === k) l[l.length - 1][1]++; else l.push([k, 1]);
    if (--apiSeq.n === 0) { console.log(`[apiseq] ${l.map(([x, c]) => c > 1 ? `${x} x${c}` : x).join('\n  ')}`); apiSeq = null; }
  }
  if (stallRep && th) stallTick(t, th);
  if (apiHist && th) { apiHist.set(th.name,(apiHist.get(th.name) ?? 0) + 1); if (th.name === 'Sleep') { const k = `Sleep(${vm.mem.read32((t.cpu.esp + 4) >>> 0)}) t${t.id} from ${(vm.mem.read32(t.cpu.esp >>> 0) >>> 0).toString(16)}`; apiHist.set(k, (apiHist.get(k) ?? 0) + 1); } }
  if (scenario) {
    scenario.tick();
    if (scenario.finished) { if (opt('phases')) fs.writeFileSync(opt('phases'), JSON.stringify(scenario.results, null, 1)); report('scenario end'); if (packOut) { const j = vm.jit; writePack().then(() => process.exit(0), (e) => { console.log(e.stack); process.exit(1); }); void j; throw new Error('pack: the run ends here'); } process.exit(0); }
  }
  if (th?.name === untilApi) { report(`${untilApi} reached`); if (!keepDir) fs.rmSync(saveDir, { recursive: true, force: true }); process.exit(0); }
  if (performance.now() - t0 > limit * 1000) { report('time limit'); process.exit(1); }
  // --window <a>:<b> (millions of guest instructions): the CPU time per guest instruction between the two points only
  // (a phase of steady guest code, the startup's loading left out), then stop
  if (win) {
    if (!win.c0 && vm.guestInsns >= win.a) { win.c0 = process.cpuUsage(); win.g0 = vm.guestInsns; win.t0 = performance.now(); acct.frame(); }
    else if (win.c0 && vm.guestInsns >= win.b) {
      const cpu = process.cpuUsage(win.c0).user / 1e6, g = vm.guestInsns - win.g0;
      // (the frame accounting's guest category over the window — translated code, the dispatcher, thread switches — with
      // the untimed API calls' estimated time taken out, as the browser's phase reports compute guestMsPerMInsn)
      const cats = acct.frame();
      console.log(`window ${win.a / 1e6}-${win.b / 1e6} M: ${(g / 1e6).toFixed(0)} M guest instructions, CPU ${cpu.toFixed(2)} s, wall ${((performance.now() - win.t0) / 1000).toFixed(2)} s: ${(cpu * 1e9 / g).toFixed(3)} ns per instruction; guest ${(cats[ACCT.guest] * 1e6 / g).toFixed(3)} ns per instruction (${Object.entries(catsObject(cats, 0.1, 6, 1e-3)).map(([k, v]) => `${k} ${v} s`).join(', ')})`);
      report('window end'); process.exit(0);
    }
  }
  if (untilInsns && vm.guestInsns >= untilInsns) { report(`${(vm.guestInsns / 1e6).toFixed(0)} M guest instructions`); process.exit(0); }
  return dispatch(v, t, i);
};
// --reads <file>: the first read of each 64 KiB of every game file, one JSON line each ({ ph, at: ms since the start, t: s since the phase began, f, b: piece }) — what a player whose browser lacks it waits for
const readsOut = opt('reads'), readSeen = new Set(); if (readsOut) fs.rmSync(readsOut, { force: true });
const watchReads = (v) => {
  if (!readsOut || v.vfs.__watched) return; v.vfs.__watched = true;
  const open = v.vfs.open.bind(v.vfs);
  v.vfs.open = (p, o) => {
    const f = open(p, o); if (!f?.read || !/^c:\\game/i.test(p)) return f;
    const read = f.read.bind(f), name = p.toLowerCase().replace(/^c:\\game\\?/, '').replaceAll('\\', '/');
    f.read = (pos, n, ...r) => {
      const out = []; for (let b = Math.floor(pos / 65536); b * 65536 < pos + n; b++) { const k = name + '#' + b; if (!readSeen.has(k)) { readSeen.add(k); out.push(b); } }
      if (out.length) { const ph = scenario?.phase; fs.appendFileSync(readsOut, out.map((b) => JSON.stringify({ ph: ph?.label ?? 'start', at: Math.round(performance.now() - t0), t: Math.round((scenario.now() - (ph?.t ?? 0)) * 10) / 10, f: name, b })).join('\n') + '\n'); }
      return read(pos, n, ...r);
    };
    return f;
  };
};
watchReads(vm);
vm.dispatchThunk = (t, i) => onThunk(rootVm, t, i);
// --child: follow each child process the game starts (a launcher's game: CreateProcess, core/procs.js) — the learned
// heat, the JIT options and the reports are the newest child's from its start on (its parent keeps running as before)
const followChild = (c) => {
  watchReads(c);
  vm = c; globalThis.__vm = c; jitSetup(c); packSetup(c); heatModules = -1; // (the scenario follows the foreground process by itself)
  if (bgWanted && c.jit) attachBg(c); // (its own background translator, fed the learned regions of its modules)
  c.dispatchThunk = (t, i) => onThunk(c, t, i);
  if (threadInsns) countThreads(c);
};
if (args.includes('--child')) {
  const spawn = Vm.prototype.spawnProcess;
  Vm.prototype.spawnProcess = function (o) {
    const c = spawn.call(this, o);
    followChild(c);
    console.log(`[child] following ${o?.exePath ?? 'a child process'}`);
    return c;
  };
}
// with a scenario, each phase's JIT churn: regions translated, dropped, invalidations (SMC) per second ([jitchurn] lines)
if (scenario) {
  let last = null;
  (scenario.phaseReports ??= []).push((label) => {
    const j = vm.jit; if (!j) return;
    // (smcKept: SMC exits that overlapped no translated code — a data store on a code page, Jit.invalidate)
    const cur = { t: performance.now(), jit: j, regions: j.stats.regions, dropped: j.stats.dropped, inv: j.stats.invalidations, smcKept: j.stats.smcKept ?? 0, ms: j.stats.translateMs };
    if (last && last.jit === j) { const s = (cur.t - last.t) / 1000, r = (k) => ((cur[k] - last[k]) / s).toFixed(1); console.log(`[jitchurn] ${label} ${s.toFixed(1)} s: regions ${r('regions')}/s, dropped ${r('dropped')}/s, invalidations ${r('inv')}/s, data stores on code pages kept ${r('smcKept')}/s, translation ${(100 * (cur.ms - last.ms) / (cur.t - last.t)).toFixed(1)} % of wall; live ${j.regions.length}, blockMap ${j.blockMap.size}`); }
    last = cur;
  });
}
vm.host.waitEvent = (ms) => { scenario?.tick(); const p = acct.enter(ACCT.wait); try { return clock.sleep(Math.min(ms, scenario ? 5 : 50)); } finally { acct.leave(p); } }; // (pacing: not guest time)
// --stop-on <text>: stop once a log message of any kind contains that text (as the harness's --stop-on), e.g. the end of
// a game's first-launch computation
const stopOn = opt('stop-on', null);
if (stopOn) { const log = vm.log.bind(vm); vm.log = (kind, msg) => { if (typeof msg === 'string' && msg.includes(stopOn)) { report(`"${stopOn}" logged`); fs.rmSync(saveDir, { recursive: true, force: true }); process.exit(0); } log(kind, msg); }; }
// --mem <s>: every <s> seconds of wall time, the process's memory (heap used, external and array buffers, resident) and
// the emulator's own counts that grow with a session (live translations, the function table, guest frames and draws) —
// a long session's growth seen (--heap-at <s1,s2,...>: a V8 heap snapshot at those seconds, in --save's directory or
// the current one, for tools/dev/heapsnap.mjs). A second line, [vmem], is the guest address space of the machine the
// run follows (VMem.summary: reserved MiB, the largest free run, by tag; the resource heap) and the allocations that
// found no hole since the start (`no room`: VirtualAlloc / HeapAlloc / a resource's memory failing, what the guest sees
// as ERROR_NOT_ENOUGH_MEMORY or E_OUTOFMEMORY) — a long session's endurance (docs/address-space.md)
if (opt('mem')) {
  const every = Number(opt('mem')) * 1000, heapAt = (opt('heap-at') ?? '').split(',').filter(Boolean).map(Number);
  const v8 = await import('node:v8');
  let next = every, h = 0, noRoom = 0, lastD = [0, 0];
  const findFree = VMem.prototype.findFree;
  VMem.prototype.findFree = function (size, topDown, minAddr) { const b = findFree.call(this, size, topDown, minAddr); if (!b && (minAddr ?? 0) <= this.lowest) noRoom++; return b; };
  const memLine = () => {
    const m = process.memoryUsage(), j = vm.jit, d = vm.d3dDevice, MB = (x) => (x / 1048576).toFixed(1), el = ((performance.now() - t0) / 1000).toFixed(0);
    console.log(`[mem] t=${el}s heap ${MB(m.heapUsed)}/${MB(m.heapTotal)} MB, external ${MB(m.external)} MB (array buffers ${MB(m.arrayBuffers)}), rss ${MB(m.rss)} MB; jit live ${j?.regions.length ?? '-'} regions (${j?.stats.regions ?? '-'} made, ${j?.stats.dropped ?? '-'} dropped), table ${j?.table?.length ?? '-'}, blockMap ${j?.blockMap?.size ?? '-'}; frames ${d?.frames ?? '-'} (${d ? ((d.draws - lastD[1]) / Math.max(1, d.frames - lastD[0])).toFixed(0) : '-'} draws per frame since the last line), insns ${(vm.guestInsns / 1e6).toFixed(0)}M`);
    if (d) lastD = [d.frames, d.draws];
    if (vm.proc?.vmem) console.log(`[vmem] t=${el}s ${vm.proc.vmem.summary(6)}; ${resHeapStats(vm.proc)}; no room ${noRoom}`);
    const pl = gfx?.kind === 'backend' ? programsLine(gfx) : null; if (pl) console.log(`[mem] t=${el}s ${pl}`); // (--gfx backend --programs: the programs a draw built, not learned)
  };
  memTick = () => {
    const el = performance.now() - t0;
    if (el >= next) { next += every; memLine(); }
    if (h < heapAt.length && el >= heapAt[h] * 1000) { const f = path.join(keepDir ?? '.', `heap-${heapAt[h]}s.heapsnapshot`); v8.writeHeapSnapshot(f); console.log(`[mem] heap snapshot ${f}`); h++; }
  };
}
// --snap-out <file> --snap-at <mark>: the machine kept at that scenario mark (docs/snapshot.md: <file>, and the profile as it
// was then in <file>.profile), then the run ends. --snap <file> (with --save a copy of its .profile): the run goes on
// from there instead of starting the game, its --input played from its first step — a map load measured in the time it
// takes, without the start and the menus before it. The JIT starts empty, as after a restore in the page; both runs need
// the same tree (state-owning code) and the same kind of clock
const snapIn = opt('snap'), snapOut = opt('snap-out');
if (snapIn) {
  const { restoreVm } = await import('../../src/core/vm-snapshot.js'), { decodeSnapshot } = await import('../../src/core/snapshot.js'), t = performance.now();
  restoreVm(vm, decodeSnapshot(new Uint8Array(fs.readFileSync(snapIn))));
  if (vm.restoring) await vm.restoring;
  if (vm.group?.foreground && vm.group.foreground !== vm) followChild(vm.group.foreground);
  console.log(`[snap] restored in ${(performance.now() - t).toFixed(0)} ms`);
} else // (as the page and the CLI start it: the manifest's patches of the game's code and its working directory included)
vm.createProcess({ exePath: normalizeWin(manifest.mount + '\\' + manifest.exe), args: manifest.args, env: manifest.env, dllOverrides: manifest.dllOverrides, patches: manifest.patches, cwd: manifest.cwd ? normalizeWin(manifest.mount + '\\' + manifest.cwd) : undefined });
if (learnedHeat) { heatModules = vm.proc.moduleList.length; vm.jit.heatAdd(learnedHeat.apply(vm.proc.moduleList)); }
acct.enter(ACCT.guest); // (as the browser worker's slices: the VM's own sections enter their categories)
// (a failure exit — the game's own crash handler ending the process, as BFME1's exit 666 — prints the report the page
// sends with its exit event: the exceptions raised last, the files opened, the threads' state; Vm.exitProcess)
const runToMark = async () => {
  const { captureVm, notQuiet } = await import('../../src/core/vm-snapshot.js'), { encodeSnapshot } = await import('../../src/core/snapshot.js'), at = opt('snap-at');
  for (;;) {
    const r = rootVm.runFor(performance.now() + 20); if (r.state === 'exited') return r.code;
    scenario.tick();
    if (scenario.phase?.label !== at || notQuiet(rootVm)) continue;
    const bytes = encodeSnapshot(captureVm(rootVm, { manifest: target }));
    fs.writeFileSync(snapOut, bytes); fs.rmSync(snapOut + '.profile', { recursive: true, force: true }); fs.cpSync(saveDir, snapOut + '.profile', { recursive: true });
    console.log(`[snap] ${snapOut}: ${(bytes.length / 1048576).toFixed(0)} MiB at the mark ${at}`); process.exit(0);
  }
};
try { const r = snapOut ? await runToMark() : vm.run(); if (vm.exitReport) console.log(vm.exitReport); report(Number.isFinite(r) ? `exited with code ${r}` : 'exited'); } catch (e) { if (e.report) console.log(e.report); report(`stopped (${String(e.message ?? e).split('\n')[0].slice(0, 120)})`); } // (a guest crash: its report first)
if (!keepDir) fs.rmSync(saveDir, { recursive: true, force: true });
