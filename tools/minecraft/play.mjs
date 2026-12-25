// A play test of a Minecraft port, driven a step at a time: one headless Chromium that stays open, several French players
// in it (each its own cookies and account), and JavaScript sent to it over HTTP — so that a tester looks at a screenshot, decides
// and goes on, as a person plays, instead of running a script blind from its start at every attempt. Made for
// tools/minecraft/stand.sh; it plays any Orthros site.
//   tools/with-browser-slot.sh node tools/minecraft/play.mjs --url http://127.0.0.1:8710 --control 8719 --out <dir>
//       [--stand 1] [--minutes 90]                 in the background; ready when <dir>/play.log says "ready"
//   curl -s --data-binary @step.js http://127.0.0.1:8719/     step.js: the body of an async function; its log lines and
//                                                             what it returns come back (and into <dir>/play.log)
//   curl -s --data-binary 'quit' http://127.0.0.1:8719/       the browser closed; also after --minutes
// In scope of a step: each player made in an earlier one, by its key (`a` below), `players`, `player(key, options)`, `log(…)`, `sleep(ms)`, `rcon(command…)` — FC2M2's copy
// of the stand —, `worldRcon(command…)` — the private world running now —, `fs`, `out`, `store` (kept between steps),
// `errors()` (page errors, console errors, requests to another site since the start).
//   const A = await player('a', { name: 'Alice' })   the page opened, an account made for it on the stand, the title screen
//       reached. Options: account false (a visitor), { username, password } (an account that exists); version '1.21.4';
//       net 85 (KB/s, its link); distance 3 (chunks drawn, 3 by default: this machine draws without a graphics card);
//       guiScale; sounds true (what the page plays recorded: A.sounds()); url
//   (each step's time is its own: keep a step under a minute or two, and look at what it did before the next)
//   A.join()          Multiplayer → the first server → Join, the world drawn
//   A.shot('name')    <out>/shots/name.png — look at it
//   A.key('KeyE')  A.hold('KeyW', 800)  A.type('text')  A.btn('left', 200)  A.wheel(1)      real keyboard and mouse
//   A.play()          every screen closed and the mouse captured: call it before moving or clicking in the world
//   A.look(x, y, z)   A.dir(yaw, pitch)  A.cursor()  A.use(x, y, z)                          aim, what is aimed at, right click
//   A.press(/Texte/)  a button of the screen by its text  A.buttons()  A.text()  A.modals()
//   A.slot(n) A.click(n, { button, shift }) A.drag([n…]) A.hover(n) A.tip() A.win()          a window's slots, its tooltip
//   A.state() A.block(x, y, z) A.chat('/command') A.wait(fn, arg, ms) A.ev(fn, arg)          the client's state: `bot`, `options`…
//   A.persp(1)        F5's view (0, 1, 2)   A.frames(3)  three frames drawn, ms per frame
// Software rendering draws 1 to 8 frames a second: wait for a state (A.wait), not for a time.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { rconClient } from '../../src/server/ports/minecraft-worlds.js';

const args = process.argv.slice(2), arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const base = arg('--url'), control = Number(arg('--control')), out = arg('--out'), stand = Number(arg('--stand') ?? 0);
if (!base || !control || !out) { console.error('usage: play.mjs --url <site> --control <port> --out <dir> [--stand <n>] [--minutes 90]'); process.exit(2); }
fs.mkdirSync(path.join(out, 'shots'), { recursive: true });
// (Chromium's profile and sockets: a short path, and gone with the session)
const tmp = fs.mkdtempSync('/tmp/orthros-scratch/play-'); process.env.TMPDIR = tmp;
const t0 = Date.now(), at = () => ((Date.now() - t0) / 1000).toFixed(1), sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const journal = (line) => fs.appendFileSync(path.join(out, 'play.log'), `${line}\n`);

const browser = await chromium.launch({ headless: true, channel: 'chromium', args: ['--autoplay-policy=no-user-gesture-required'] });
const players = {}, store = {}, seen = { errors: [], console: [], outside: new Set() };
let closing = false;
const close = async (code = 0) => { if (closing) return; closing = true; await browser.close().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); process.exit(code); };
browser.on('disconnected', () => { if (!closing) { journal(`[${at()}] the browser is gone (killed? journalctl -g earlyoom)`); process.exit(1); } });
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { void close(); });
setTimeout(() => { journal(`[${at()}] the session's time is over`); void close(); }, Number(arg('--minutes', '90')) * 60_000);

/** a console kept open, reopened when its server went away */
const consoleOf = (where) => {
  let client = null;
  return async (...commands) => {
    const answers = [];
    for (const c of commands) {
      for (let i = 0; ; i++) {
        try { client ??= await where(); answers.push(await client.command(c)); break; } catch (e) { client = null; if (i > 2) throw e; await sleep(500); }
      }
    }
    return answers.length === 1 ? answers[0] : answers;
  };
};
const rcon = consoleOf(async () => rconClient({ port: 26000 + 200 * stand + 60, password: 'stand' }));
const worldRcon = consoleOf(async () => {
  const root = `/tmp/orthros-scratch/mcstand/${stand}/state/worlds`;
  const files = fs.readdirSync(root, { recursive: true }).filter((f) => f.endsWith('server.properties')).map((f) => path.join(root, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  let error = new Error('no private world yet');
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8'), get = (k) => new RegExp(`^${k.replace('.', '\\.')}=(.*)$`, 'm').exec(text)?.[1] ?? '';
    try { return await rconClient({ port: Number(get('rcon.port')), password: get('rcon.password').replace(/\\(.)/g, '$1') }); } catch (e) { error = e; }
  }
  throw error;
});

/** what the page plays: each sound started, its gain and its panner's place, and the loudness really reaching the output */
const recordSounds = () => {
  if (!/\/app\//.test(location.pathname)) return;
  const heard = window.__sounds = [], Audio = window.AudioContext; let meter = null;
  window.AudioContext = class extends Audio {
    constructor(...a) {
      super(...a);
      const analyser = this.createAnalyser(), data = new Float32Array(analyser.fftSize = 2048);
      analyser.connect(super.destination); Object.defineProperty(this, 'destination', { value: analyser });
      meter ??= setInterval(() => { analyser.getFloatTimeDomainData(data); let s = 0; for (const v of data) s += v * v; const rms = Math.sqrt(s / data.length); if (rms > 1e-4) { const last = heard.at(-1); if (last) last.rms = Math.max(last.rms ?? 0, +rms.toFixed(4)); } }, 50);
    }
  };
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...a) { heard.push({ at: Math.round(performance.now()), seconds: +(this.buffer?.duration ?? 0).toFixed(2), rate: +this.playbackRate.value.toFixed(2), state: this.context.state }); if (heard.length > 500) heard.shift(); return start.apply(this, a); };
};

const player = async (key, options = {}) => {
  const { name = key, account = true, version, net, distance = 3, guiScale, sounds, url = base } = options;
  await players[key]?.context.close().catch(() => {});
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1, locale: 'fr-FR' });
  await context.addInitScript((settings) => { if (/\/app\//.test(location.pathname) && !localStorage.getItem('changedSettings')) localStorage.setItem('changedSettings', JSON.stringify(settings)); }, { renderDistance: distance, ...guiScale ? { guiScale } : {} });
  if (sounds) await context.addInitScript(recordSounds);
  const api = (p, init = {}) => context.request.fetch(url + p, { ...init, headers: { Origin: url, 'Content-Type': 'application/json', ...init.headers } });
  const credentials = account === true ? { username: `${name.toLowerCase()}-${randomBytes(2).toString('hex')}`, password: randomBytes(9).toString('hex') } : account || null;
  if (credentials) {
    const r = await api(`/api/account/${account === true ? 'register' : 'login'}`, { method: 'POST', data: credentials });
    if (!r.ok()) throw new Error(`account: ${r.status()} ${await r.text()}`);
  }
  const page = await context.newPage();
  page.on('pageerror', (e) => { seen.errors.push(`[${at()}] ${key}: ${(e.stack ?? e.message).slice(0, 700)}`); journal(`[${at()}] PAGE ERROR ${key}: ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error') { seen.console.push(`[${at()}] ${key}: ${m.text().slice(0, 300)}`); if (seen.console.length > 400) seen.console.shift(); } });
  page.on('request', (r) => { const u = new URL(r.url()); if (/^(http|ws)/.test(u.protocol) && u.host !== new URL(url).host) seen.outside.add(`${key}: ${r.url().slice(0, 200)}`); });
  if (net) { const cdp = await context.newCDPSession(page); await cdp.send('Network.enable'); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: net * 1024, uploadThroughput: net * 1024 }); }

  const F = () => page.frames().find((x) => /\/app\/(.+\/)?index\.html/.test(x.url()));
  const ev = (fn, a) => F().evaluate(fn, a);
  const wait = (fn, a, timeout = 60_000) => F().waitForFunction(fn, a, { timeout, polling: 100 }).then((h) => h.jsonValue());
  const P = {
    key, name, context, page, api, credentials, F, ev, wait,
    shot: async (n, clip) => { const file = path.join(out, 'shots', `${n}.png`); await page.screenshot({ path: file, timeout: 120_000, ...clip ? { clip } : {} }); return file; },
    state: () => ev(() => (window.bot?.entity ? { pos: Object.values(bot.entity.position).map((v) => +v.toFixed(2)), yaw: +bot.entity.yaw.toFixed(2), pitch: +bot.entity.pitch.toFixed(2), dim: bot.game?.dimension, version: bot.version, mode: bot.game?.gameMode, hp: bot.health, food: bot.food, held: bot.heldItem && [bot.heldItem.name, bot.heldItem.count], hotbar: bot.quickBarSlot, window: bot.currentWindow?.type, vehicle: bot.vehicle?.name, modals: window.activeModalStack.map((m) => m.reactType), mouse: !!document.pointerLockElement, drawn: Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length } : { modals: window.activeModalStack?.map((m) => m.reactType), text: document.body.innerText.replace(/\n+/g, ' | ').slice(0, 300) })),
    /** the title screen, by the page: its name, its version, Play */
    async open() {
      await page.goto(`${url}/ports/minecraft/${options.manifest ?? 'minecraft-survie'}/`); await page.waitForSelector('#mcName'); await page.fill('#mcName', name);
      if (version) await page.selectOption('#mcVersion', version);
      await page.click('#play');
      for (let i = 0; i < 240 && !F(); i++) await sleep(500);
      await F().locator('[data-test-id="singleplayer-button"]').waitFor({ timeout: 240_000 });
    },
    /** in a world and its land drawn */
    async spawned() {
      await wait(() => !!window.bot?.entity?.position && !!window.bot.game?.gameMode && !!window.miscUiState?.gameLoaded, null, 240_000);
      await wait(() => Object.keys(window.appViewer?.rendererState?.world?.chunksLoaded ?? {}).length > 8, null, 100_000).catch(() => {});
      return P.state();
    },
    async join() {
      await F().locator('[data-test-id="servers-screen-button"]').first().click({ timeout: 90_000 });
      await F().locator('.server-row').first().click({ timeout: 30_000 });
      await F().getByText(/^(Join|Join Server|Rejoindre)$/).last().click({ timeout: 30_000 });
      return P.spawned();
    },
    key: async (k, ms = 80) => { await page.keyboard.down(k); await sleep(ms); await page.keyboard.up(k); },
    hold: async (k, ms) => { for (const c of [k].flat()) await page.keyboard.down(c); await sleep(ms); for (const c of [k].flat()) await page.keyboard.up(c); },
    type: (text) => page.keyboard.type(text, { delay: 15 }),
    btn: async (button = 'left', ms = 120) => { await page.mouse.down({ button }); await sleep(ms); await page.mouse.up({ button }); },
    wheel: (n) => page.mouse.wheel(0, n * 100),
    modals: () => ev(() => window.activeModalStack.map((m) => m.reactType)),
    text: () => ev(() => document.body.innerText.replace(/\n+/g, ' | ').slice(0, 2000)),
    async play() {
      for (let i = 0; i < 8; i++) {
        const [open, locked] = await ev(() => [window.activeModalStack.length, !!document.pointerLockElement]);
        if (!open && locked) return true;
        if (open) await page.keyboard.press('Escape'); else await page.mouse.click(640, 400);
        await sleep(800);
      }
      return false;
    },
    look: (x, y, z) => ev(async ([x, y, z]) => { await bot.lookAt(new (bot.entity.position.constructor)(x, y, z), true); }, [x, y, z]),
    /** the game's yaw (0 south, 90 west) and pitch (90 down) */
    dir: (yaw, pitch) => ev(([y, p]) => bot.look(Math.PI - y * Math.PI / 180, -p * Math.PI / 180, true), [yaw, pitch]),
    frames: (count = 3) => ev((count) => new Promise((r) => { const t = performance.now(); let k = count; const go = () => { if (k-- > 0) requestAnimationFrame(go); else r(Math.round((performance.now() - t) / count)); }; go(); }), count),
    cursor: () => ev(() => { const c = bot.mouse?.getCursorState?.(); return { block: c?.cursorBlock && [c.cursorBlock.name, ...Object.values(c.cursorBlock.position)], entity: c?.entity?.name }; }),
    block: (x, y, z) => ev(([x, y, z]) => { const b = bot.blockAt(new (bot.entity.position.constructor)(x, y, z)); return b && b.name + JSON.stringify(b.getProperties()); }, [x, y, z]),
    persp: (p) => ev((p) => { appViewer.playerState.reactive.perspective = ['first_person', 'third_person_back', 'third_person_front'][p] ?? p; }, p),
    use: async (x, y, z, ms = 150) => { await P.look(x + 0.5, y + 0.5, z + 0.5); await P.frames(3); const c = await P.cursor(); await P.btn('right', ms); return c; },
    chat: async (text) => { await page.keyboard.press('KeyT'); await wait(() => window.activeModalStack.some((m) => m.reactType === 'chat'), null, 10_000); await sleep(200); await page.keyboard.type(text); await page.keyboard.press('Enter'); await sleep(500); },
    /** a slot of the open window (the inventory: 0-4 crafting, 5-8 armour, 9-35, 36-44 hotbar, 45 off-hand): its middle on screen */
    slot: (i) => ev((i) => {
      const names = { 5: 'Head', 6: 'Chest', 7: 'Legs', 8: 'Feet', 45: 'Offhand' }, label = (e) => e.getAttribute('aria-label');
      const r = [...document.querySelectorAll('[aria-label]')].filter((e) => new RegExp(`^Slot ${i}[ :]`).test(label(e)) || label(e) === names[i] || (names[i] && label(e).startsWith(`${names[i]}:`)))
        .map((e) => e.getBoundingClientRect()).filter((r) => r.width).sort((a, b) => a.y - b.y)[0];
      const o = window.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 };
      return r ? [r.x + r.width / 2 + o.x, r.y + r.height / 2 + o.y] : null;
    }, i),
    win: () => ev(() => { const w = bot.currentWindow ?? bot.inventory; return { type: w.type, slots: w.slots.map((s, i) => s && [i, s.name, s.count]).filter(Boolean), cursor: w.selectedItem && [w.selectedItem.name, w.selectedItem.count] }; }),
    place: async (i) => { const p = Array.isArray(i) ? i : await P.slot(i); if (!p) throw new Error(`no slot ${i} on screen`); return p; },
    hover: async (i) => { const p = await P.place(i); await page.mouse.move(p[0] + 2, p[1] + 2); await sleep(350); },
    click: async (i, { button = 'left', shift = false } = {}) => { await P.hover(i); if (shift) await page.keyboard.down('ShiftLeft'); await page.mouse.down({ button }); await sleep(40); await page.mouse.up({ button }); if (shift) await page.keyboard.up('ShiftLeft'); await sleep(350); },
    drag: async (list, button = 'left') => { const ps = []; for (const i of list) ps.push(await P.place(i)); await page.mouse.move(...ps[0]); await sleep(120); await page.mouse.down({ button }); for (const p of ps) { await page.mouse.move(p[0], p[1], { steps: 4 }); await sleep(150); } await page.mouse.up({ button }); await sleep(400); },
    tip: () => ev(() => { const t = [...document.querySelectorAll('.mc-inv-tooltip')].find((t) => getComputedStyle(t).visibility !== 'hidden' && t.getBoundingClientRect().width); return t ? t.innerText : null; }),
    buttons: () => ev(() => { const o = window.frameElement?.getBoundingClientRect() ?? { x: 0, y: 0 }; return [...document.querySelectorAll('button,[role=button],[role=tab],input')].map((e) => { const r = e.getBoundingClientRect(); return r.width && [(e.innerText || e.getAttribute('aria-label') || e.title || e.placeholder || '').trim().slice(0, 60), Math.round(r.x + r.width / 2 + o.x), Math.round(r.y + r.height / 2 + o.y), ...e.disabled ? ['disabled'] : []]; }).filter(Boolean); }),
    press: async (text) => { const all = await P.buttons(), b = all.find((b) => text.test(b[0])); if (!b) throw new Error(`no button ${text} among ${JSON.stringify(all)}`); await page.mouse.click(b[1], b[2]); await sleep(600); },
    sounds: () => ev(() => window.__sounds?.splice(0) ?? []),
  };
  players[key] = P;
  await P.open();
  return P;
};
const errors = () => ({ page: seen.errors, console: seen.console.slice(-40), outside: [...seen.outside] });

const Step = (async () => {}).constructor;
const server = http.createServer((req, res) => {
  let body = ''; req.setEncoding('utf8'); req.on('data', (d) => { body += d; });
  req.on('end', async () => {
    if (body.trim() === 'quit') { res.end('closed\n'); await close(); return; }
    const lines = [], log = (...m) => { const line = `[${at()}] ${m.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`; lines.push(line); journal(line); };
    journal(`--- ${body.trim()}`);
    try {
      const r = await new Step('players', 'player', 'log', 'sleep', 'rcon', 'worldRcon', 'fs', 'out', 'store', 'errors', ...Object.keys(players), body)(players, player, log, sleep, rcon, worldRcon, fs, out, store, errors, ...Object.values(players));
      if (r !== undefined) log('=>', r);
    } catch (e) { log('ERROR', String(e.stack ?? e).slice(0, 1500)); }
    res.end(`${lines.join('\n')}\n`);
  });
});
server.requestTimeout = 0;
server.listen(control, '127.0.0.1', () => { journal(`[${at()}] ready: http://127.0.0.1:${control} (${process.pid})`); console.log('ready'); });
