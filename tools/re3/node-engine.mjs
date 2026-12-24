// An re3 port's engine without a browser: the pinned (or a development) release run by Node itself — its WebAssembly and
// its glue, WebAssembly's JSPI in Node 24 —, the game's files read from the disk, a WebGL 2 that draws nothing, no
// sound, and the real shared link (src/web/mmo-link.js) to an Orthros server. One engine a process: no GPU work, no
// browser slot, one core and ~600 MB each, many times a headless Chromium's frame rate. What it is for: what players
// do to one another in the shared world (docs/mmo.md), long random play, an endless loop found (the process answers no
// more: node's own inspector or `perf` names the function). What it cannot tell: anything drawn, heard or timed by a GPU.
//
// As a program (a child of tools/re3/world-check.mjs, or by hand): one JSON object a line on stdin and stdout —
//   in:  { "cmd": "<test command>" } (docs/mmo.md "Test hooks"), { "key": "KeyW", "down": true }, { "fps": 20 }, { "perf": true }, { "stop": true }
//   out: { "ready": true }, { "state": {…} } (the engine's debug state, twice a second), { "perf": {…} } (asked), { "log": "…" }, { "exit": … }
//   node tools/re3/node-engine.mjs --engine <release folder> --games <games folder> --url http://127.0.0.1:<port> --cookie "<session>" [--fps 60] [--lang fr]
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createMmoLink } from '../../src/web/mmo-link.js';
import { setProfileIni, languageIni, envPreRun } from '../../src/ports/re3/profile.js';

const ROOT = '/game';

/** Every file of the version's folders, the later ones over the earlier (whatever their names' case): [path, file]. */
export function gameFiles(folders) {
  const out = new Map();
  for (const folder of folders) {
    if (!fs.existsSync(folder)) continue;
    for (const e of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const file = path.join(e.parentPath, e.name), rel = path.relative(folder, file).split(path.sep).join('/');
      out.set(rel.toLowerCase(), [out.get(rel.toLowerCase())?.[0] ?? rel, file]);
    }
  }
  return [...out.values()];
}

/** The folders of the version `id` of `games/<game>` (its manifest), its required versions' first, the release's own last. */
export function versionFolders(games, game, id, release) {
  const read = (g) => JSON.parse(fs.readFileSync(path.join(games, g, 'manifest.json'), 'utf8'));
  const man = read(game), v = man.versions.find((x) => x.id === id) ?? man.versions[0], out = [];
  for (const r of v.requires ?? []) {
    const other = read(r.game).versions.find((x) => x.id === r.version);
    out.push(path.join(games, r.game, 'base'), path.join(games, r.game, 'versions', other.dir ?? other.version));
  }
  out.push(path.join(games, game, 'base'), path.join(games, game, 'versions', v.dir ?? v.version), path.join(release, 'gamefiles'));
  return { version: { ...man.defaults, ...v }, folders: out };
}

// ---------------------------------------------------------------- what the engine's glue expects of a page
class Target {
  constructor() { this.listeners = new Map(); this.style = {}; this.children = []; }
  addEventListener(type, fn) { if (!this.listeners.has(type)) this.listeners.set(type, new Set()); this.listeners.get(type).add(fn); }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(event) { event.target ??= this; for (const fn of [...(this.listeners.get(event.type) ?? [])]) fn.call(this, event); return true; }
  appendChild(x) { this.children.push(x); return x; } insertBefore(x) { return x; } remove() {} setAttribute() {} focus() {} click() {}
}
/** the WebGL calls made (all, draws): read and set to 0 with the frames' work */
export const glCalls = { all: 0, draws: 0 };
const gl = () => {
  const E = { VERSION: 0x1F02, SHADING: 0x8B8C, VENDOR: 0x1F00, RENDERER: 0x1F01 };
  const values = new Map([[E.VERSION, 'WebGL 2.0 (none)'], [E.SHADING, 'WebGL GLSL ES 3.00 (none)'], [E.VENDOR, 'Orthros'], [E.RENDERER, 'nothing drawn'],
    [0x0D33, 8192], [0x8073, 2048], [0x88FF, 2048], [0x851C, 8192], [0x84E8, 8192], [0x8872, 16], [0x8B4D, 32], [0x8B4C, 16], [0x8869, 16], [0x8DFB, 1024], [0x8DFD, 1024], [0x8DFC, 30],
    [0x8D57, 4], [0x80A9, 0], [0x80A8, 0], [0x8A2F, 24], [0x8A30, 65536], [0x8A34, 256], [0x821B, 3], [0x821C, 0], [0x821D, 0], [0x8824, 8], [0x8CDF, 8], [0x846E, new Float32Array([1, 1])], [0x846D, new Float32Array([1, 1024])],
    [0x0BA2, new Int32Array([0, 0, 640, 360])], [0x0C10, new Int32Array([0, 0, 640, 360])], [0x0D3A, new Int32Array([8192, 8192])], [0x86A3, new Uint32Array(0)]]);
  const made = () => ({ }), nothing = () => undefined, count = (k) => (/^draw/.test(k) ? () => { glCalls.draws++; glCalls.all++; } : () => { glCalls.all++; });
  const own = {
    getContextAttributes: () => ({ alpha: false, depth: true, stencil: true, antialias: false }), isContextLost: () => false, getSupportedExtensions: () => ['EXT_texture_filter_anisotropic', 'WEBGL_compressed_texture_s3tc'], getExtension: () => ({}),
    getParameter: (p) => (values.has(p) ? values.get(p) : 0), getError: () => 0, checkFramebufferStatus: () => 0x8CD5,
    getShaderParameter: () => 1, getProgramParameter: (_p, k) => (k === 0x8B82 || k === 0x8B83 ? 1 : 0), getShaderInfoLog: () => '', getProgramInfoLog: () => '',
    getUniformLocation: () => ({}), getAttribLocation: () => 0, getActiveUniform: () => null, getActiveAttrib: () => null, getUniformBlockIndex: () => 0, getShaderPrecisionFormat: () => ({ rangeMin: 127, rangeMax: 127, precision: 23 }),
    fenceSync: made, clientWaitSync: () => 0x911A, getSyncParameter: () => 0x9119, getQueryParameter: () => 1,
  };
  return new Proxy(own, { get: (o, k) => (k in o ? o[k] : typeof k !== 'string' ? undefined : (o[k] = k.startsWith('create') ? made : k.startsWith('is') || k.startsWith('delete') ? nothing : count(k))), set: (o, k, v) => { o[k] = v; return true; }, has: () => true });
};

/**
 * Starts the engine. `frame()`: the pace — the milliseconds between two frames (a number, or a function asked at each
 * frame: a slow machine's hitches). Returns { engine, world: { link, state, command }, key(code, down), perf(), run: main()'s promise }.
 */
export async function startEngine({ release, games, game = 'vice-city-orthros', version, url, cookie = '', lang = 'fr', frame = 16, log = () => {}, onState = () => {}, size = [640, 360] }) {
  const window = new Target(), document = new Target(), canvas = new Target(), context = gl();
  Object.assign(canvas, { nodeName: 'CANVAS', id: 'canvas', width: size[0], height: size[1], clientWidth: size[0], clientHeight: size[1], parentNode: document,
    getBoundingClientRect: () => ({ left: 0, top: 0, x: 0, y: 0, width: size[0], height: size[1], right: size[0], bottom: size[1] }), getContext: (kind) => (/webgl2/.test(kind) ? context : null),
    requestPointerLock: () => { document.pointerLockElement = canvas; }, toDataURL: () => '' });
  Object.assign(document, { hidden: false, visibilityState: 'visible', body: new Target(), documentElement: new Target(), pointerLockElement: null, exitPointerLock() { this.pointerLockElement = null; },
    querySelector: () => canvas, getElementById: () => canvas, createElement: () => Object.assign(new Target(), { getContext: () => null, toDataURL: () => '' }), hasFocus: () => true });
  Object.assign(window, { innerWidth: size[0], innerHeight: size[1], devicePixelRatio: 1, document, matchMedia: () => ({ matches: false, addListener() {}, addEventListener() {} }) });
  // (the engine's work a frame: from the frame's callback, which resumes it, to its next request for one)
  let last = performance.now(), resumed = 0;
  const pace = typeof frame === 'function' ? frame : () => frame, raf = (fn) => { const now = performance.now(), due = Math.max(0, last + pace() - now); last = now + due; if (resumed) work.push(now - resumed); return setTimeout(() => { resumed = performance.now(); fn(resumed); }, due); };
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  put('window', window); put('document', document); put('screen', { width: size[0], height: size[1] }); put('requestAnimationFrame', raf); put('cancelAnimationFrame', clearTimeout);
  put('devicePixelRatio', 1); put('innerWidth', size[0]); put('innerHeight', size[1]); put('addEventListener', window.addEventListener.bind(window)); put('removeEventListener', window.removeEventListener.bind(window));
  put('navigator', { userAgent: 'node', platform: 'node', language: lang, languages: [lang], getGamepads: () => [] }); put('Image', class {}); put('WebGLRenderingContext', class {});
  put('location', { href: `${url}/`, pathname: '/', search: '' });

  const work = [];
  /** the last frames' work (ms: median, 95th centile, most) and WebGL calls a frame, then counted anew */
  const perf = () => { const a = work.splice(0).sort((x, y) => x - y), n = a.length || 1, at = (q) => +(a[Math.min(a.length - 1, Math.floor(a.length * q))] ?? 0).toFixed(2), r = { frames: a.length, p50: at(0.5), p95: at(0.95), max: at(1), mean: +(a.reduce((t, x) => t + x, 0) / n).toFixed(2), draws: Math.round(glCalls.draws / n), gl: Math.round(glCalls.all / n) }; glCalls.all = glCalls.draws = 0; return r; };
  const { version: v, folders } = versionFolders(games, game, version ?? null, release);
  let state = null; const testCommands = [];
  const Socket = class extends WebSocket { constructor(u) { super(u, { headers: { Cookie: cookie, Origin: url } }); } };
  const link = url ? createMmoLink({ url: `${url.replace(/^http/, 'ws')}/api/mmo/${encodeURIComponent(v.id)}/ws`, WebSocketImpl: Socket, log: (l) => log(`link: ${l}`) }) : null;
  const world = { link, get state() { return state; }, command: (text) => testCommands.push(String(text)) };
  const net = link && { ...link, user: () => 'node', signIn() {}, testing: true, testCommands, debug: (json) => { try { state = JSON.parse(String(json).replace(/(?<=[:,\[])\s*-?(?:nan|inf(?:inity)?)\b/gi, 'null')); onState(state); } catch { /* not whole */ } } };
  const { default: create } = await import(pathToFileURL(path.join(release, 'engine/revc.mjs')).href);
  const engine = await create({ canvas, print: log, printErr: log, noInitialRun: true, wasmBinary: fs.readFileSync(path.join(release, 'engine/revc.wasm')), orthrosNet: net ?? undefined, onAbort: (r) => log(`ABORT ${r}`),
    preRun: [envPreRun(v.re3?.languages?.[lang]?.env, log)] });
  const { FS } = engine;
  FS.mkdirTree(ROOT);
  const nodes = new Set();
  for (const [rel, file] of gameFiles(folders)) {
    const at = `${ROOT}/${rel}`, slash = at.lastIndexOf('/'); FS.mkdirTree(at.slice(0, slash));
    const node = FS.createFile(at.slice(0, slash), at.slice(slash + 1), {}, true, false), { size: bytes } = fs.statSync(file); let fd = null;
    Object.defineProperty(node, 'usedBytes', { get: () => bytes });
    const getattr = node.node_ops.getattr; node.node_ops = { ...node.node_ops, getattr(n) { const a = getattr(n); a.size = bytes; return a; } };
    node.stream_ops = { ...node.stream_ops, write() { throw new FS.ErrnoError(69); },
      llseek(stream, off, whence) { return whence === 1 ? stream.position + off : whence === 2 ? bytes + off : off; },
      read(_s, buffer, offset, length, position) { fd ??= fs.openSync(file, 'r'); return fs.readSync(fd, buffer, offset, Math.max(0, Math.min(length, bytes - position)), position); } };
    nodes.add(node);
  }
  const open = FS.open;
  FS.open = function (at, flags, mode) { // (a game file written anew: the engine's own from then on, as on the page)
    if (typeof at === 'string' && (typeof flags === 'string' ? flags[0] === 'w' : (flags & 0o1000) && (flags & 3))) {
      let node = null; try { node = FS.lookupPath(at, { follow: true }).node; } catch { /* not there */ }
      if (node && nodes.has(node)) { FS.unlink(at); FS.writeFile(at, new Uint8Array(0)); }
    }
    return open.call(this, at, flags, mode);
  };
  for (const [file, sections] of languageIni(v.re3?.languages, lang)) setProfileIni(FS, ROOT, file, sections, nodes);
  for (const [file, sections] of Object.entries(v.re3?.defaults ?? {})) setProfileIni(FS, ROOT, file, sections, nodes);
  FS.chdir(ROOT);
  const KEYS = { Space: [' ', 32], Tab: ['Tab', 9], Enter: ['Enter', 13], Escape: ['Escape', 27], ShiftLeft: ['Shift', 16] };
  /** a key by its place on the keyboard, held or released (KeyboardEvent.code) */
  const key = (code, down) => {
    const [k, keyCode] = KEYS[code] ?? [code.startsWith('Key') ? code[3].toLowerCase() : code.replace(/^Digit/, ''), code.replace(/^(Key|Digit)/, '').charCodeAt(0)];
    const event = { type: down ? 'keydown' : 'keyup', key: k, code, keyCode, which: keyCode, charCode: 0, location: 0, repeat: false, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, timeStamp: performance.now(), preventDefault() {}, stopPropagation() {} };
    for (const t of [window, document, canvas]) t.dispatchEvent({ ...event, target: canvas });
  };
  return { engine, world, key, perf, version: v, run: engine.callMain([]) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  let fps = Number(arg('--fps', 60));
  process.on('uncaughtException', (e) => { say({ exit: 'error', error: e?.stack ?? String(e) }); process.exit(1); });
  process.on('unhandledRejection', (e) => { if (e === 'unwind' || e?.name === 'ExitStatus') return; say({ exit: 'error', error: e?.stack ?? String(e) }); process.exit(1); });
  const it = await startEngine({ release: arg('--engine'), games: arg('--games'), url: arg('--url'), cookie: arg('--cookie', ''), lang: arg('--lang', 'fr'),
    frame: () => 1000 / fps, log: (l) => say({ log: String(l).slice(0, 400) }), onState: (state) => say({ state }) });
  say({ ready: true });
  it.run.then((code) => { say({ exit: code ?? 0 }); process.exit(0); }, (e) => { say({ exit: 'error', error: e?.stack ?? String(e) }); process.exit(1); });
  let rest = '';
  process.stdin.on('data', (d) => {
    const lines = (rest + d).split('\n'); rest = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const m = JSON.parse(line);
      if (m.cmd) it.world.command(m.cmd);
      if (m.key) it.key(m.key, m.down);
      if (m.fps) fps = m.fps;
      if (m.drop) it.world.link.drop();
      if (m.perf) say({ perf: it.perf(), heapMB: Math.round(it.engine.HEAPU8.length / 1048576), rssMB: Math.round(process.memoryUsage().rss / 1048576) });
      if (m.stop) { it.world.link?.close(); process.exit(0); }
    }
  });
  process.stdin.on('end', () => process.exit(0));
}
