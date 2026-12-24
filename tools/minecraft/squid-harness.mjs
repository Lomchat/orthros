// The web client's single player (Space Squid: @zardoy/flying-squid, Orthros' patch of it) and a mineflayer bot, both
// from a built client tree (dev.sh's or build.sh's), joined in memory as the client joins them (its customServer.ts and
// customClient.js): what squid-check.mjs and squid-redstone-check.mjs run their checks on, without a browser.
//   const h = loadSquid(tree, { squid, anvil, windows, chunk, worldgen })   an editable copy of the dependency (dev.sh dep-patch;
//                                                 anvil: prismarine-provider-anvil, windows: prismarine-windows, chunk:
//                                                 prismarine-chunk, worldgen: minecraft-worldgen) run in place of
//                                                 the installed one — its own requires answered from the installed
//                                                 package's place —, to check a change before it is committed
//   const { serv, bot, player, stop, join } = await h.start(worldFolder, options, before)
//   loadSquid(tree, { physics: true }), then h.start(folder, options, before, { physics: true }): the bot moves by itself,
//                                                 with the client's own physics; h.source(file): a module of the client's src/
import assert from 'node:assert';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '1.21.4';
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** what was sent has been answered: 150 ms, in as many turns as a round trip takes even when the machine is busy */
export const settle = async () => { for (let i = 0; i < 15; i++) await sleep(10); };
/** `promise`, or a failure after `ms` */
export const within = (promise, what, ms = 5000) => Promise.race([promise, sleep(ms).then(() => { throw new Error(`timed out: ${what}`); })]);
export const until = async (what, test, ms = 5000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await test()) return; await sleep(20); }
  throw new Error(`timed out: ${what}`);
};

/** The parts of a check side by side, a process for each of `shares` (this file again, with --only) */
export const inProcesses = async (url, shares) => {
  const t0 = Date.now();
  const codes = await Promise.all(shares.map((share) => new Promise((done) => {
    spawn(process.execPath, [fileURLToPath(url), ...process.argv.slice(2), '--only', share.join()], { stdio: ['ignore', 'ignore', 'inherit'] }).on('close', done);
  })));
  assert.deepEqual(codes.map((code, i) => code !== 0 && shares[i].join()).filter(Boolean), [], 'the shares that failed (above)');
  process.stderr.write(`${((Date.now() - t0) / 1000).toFixed(0)} s in all\n`);
};

/** a package's editable copy loaded in place of its install: the copy's files, its dependencies from the install's place */
const redirect = (installed, copy) => {
  installed = fs.realpathSync(installed);
  copy = fs.realpathSync(copy);
  const { name } = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'));
  const original = Module._resolveFilename;
  // (a file the copy has and its install has not, asked by another package: <name>/<file>)
  const resolve = function (request, ...rest) {
    try {
      return original.call(this, request, ...rest);
    } catch (e) {
      if (!request.startsWith(`${name}/`) || !original.call(this, `${name}/package.json`, ...rest).startsWith(installed + path.sep)) throw e;
      return original.call(this, path.join(copy, request.slice(name.length + 1)), ...rest);
    }
  };
  Module._resolveFilename = function (request, parent, ...rest) {
    const from = parent?.filename;
    if (from?.startsWith(copy + path.sep) && !request.startsWith('.') && !path.isAbsolute(request)) {
      const twin = path.join(installed, path.relative(copy, from));
      const fake = Object.assign(Object.create(Object.getPrototypeOf(parent)), parent, { filename: twin, paths: Module._nodeModulePaths(path.dirname(twin)) });
      const found = resolve.call(this, request, fake, ...rest);
      return found.startsWith(installed + path.sep) ? path.join(copy, path.relative(installed, found)) : found;
    }
    const found = resolve.call(this, request, parent, ...rest);
    return found.startsWith(installed + path.sep) ? path.join(copy, path.relative(installed, found)) : found;
  };
};

export function loadSquid(tree, { squid, anvil, windows, chunk, worldgen, physics } = {}) {
  const req = createRequire(path.join(tree, 'package.json'));
  /** a TypeScript module and what it imports of its own package, as the client bundles them */
  const compile = (file) => {
    const { outputFiles: [{ text }] } = req('esbuild').buildSync({ entryPoints: [file], bundle: true, packages: 'external', platform: 'node', format: 'cjs', write: false, logLevel: 'error' });
    const module = Object.assign(new Module(file), { filename: file, paths: Module._nodeModulePaths(path.dirname(file)) });
    module._compile(text, file);
    return module.exports;
  };
  if (squid) redirect(path.dirname(req.resolve('flying-squid/package.json')), squid);
  for (const [name, copy] of Object.entries({ 'prismarine-provider-anvil': anvil, 'prismarine-windows': windows, 'prismarine-chunk': chunk, 'minecraft-worldgen': worldgen })) {
    if (copy) redirect(path.dirname(createRequire(req.resolve('flying-squid/package.json')).resolve(`${name}/package.json`)), copy);
  }
  // (the bot's physics is off unless asked: mineflayer's physics plugin needs @nxg-org/mineflayer-physics-util, which the
  // client bundles from its TypeScript sources — a stub answers its require)
  const engines = physics && compile(path.join(fs.realpathSync(path.join(tree, 'node_modules/@nxg-org/mineflayer-physics-util')), 'src/index.ts'));
  const stub = new Proxy(function () {}, { get: (t, k) => (k === '__esModule' ? false : stub), apply: () => stub, construct: () => stub });
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === '@nxg-org/mineflayer-physics-util' ? engines || stub : load.call(this, request, ...rest); };
  /** the plugins of a bot that does not move by itself */
  const STILL = { physics: false, ...(engines ? { entity_physics: false } : {}) };
  // (as in a page: no console prompt nor exit hook of the server's own)
  globalThis.__hot_reload = true;
  globalThis.window = globalThis;
  const states = req('minecraft-protocol/src/states');
  const mineflayer = req('mineflayer');
  const { createMCServer } = req('flying-squid/dist');

  // -------------------------------------------------------------- the in-memory channel (the client's customClient.js)
  class Channel extends EventEmitter {
    /** (`bus`: the two ends' own; the page's window.serverDataChannel by default) */
    constructor(isServer, version, bus = window.serverDataChannel) { super(); this.version = version; this.isServer = !!isServer; this.bus = bus; this.state = states.HANDSHAKING; }
    get state() { return this.protocolState; }
    set state(s) {
      const old = this.protocolState;
      this.protocolState = s;
      if (!this.bus) return;
      this.bus[this.isServer ? 'emitServer' : 'emitClient'] = (parsed) => {
        this.emit(parsed.name, parsed.params, parsed);
        this.emit('packet_name', parsed.name, parsed.params, parsed);
      };
      this.emit('state', s, old);
    }
    // (one sent away is told why, and hears nothing after: minecraft-protocol's server.js)
    end(reason, full) {
      if (this.isServer && this.state === states.PLAY && full) this.write('kick_disconnect', { reason: full });
      this.ended = this.isServer;
      this._endReason = reason;
      this.emit('end', reason);
    }
    write(name, params) {
      if (this.ended) return;
      this.emit('writePacket', name, params);
      setTimeout(() => this.bus[this.isServer ? 'emitClient' : 'emitServer']?.({ name, params, state: this.state }));
    }
    writeBundle() {}
    writeRaw() {}
  }
  class LocalServer extends EventEmitter {
    constructor(version) { super(); this.version = version; this.clients = {}; }
    listen() { this.emit('connection', new Channel(true, this.version)); }
    // (closed after the call, as the client's customServer.ts: Space Squid's quit waits for it)
    close() { setTimeout(() => this.emit('close')); }
  }

  /** The local server on `worldFolder` (superflat, survival; `options` over these — `version`, VERSION's by default —; `before`: what is done to it first), and the bot joined (`physics`: moving by itself, loadSquid's too). */
  async function start(worldFolder, options = {}, before = () => {}, { physics: moves = false } = {}) {
    window.serverDataChannel = {};
    const version = options.version ?? VERSION;
    const serv = createMCServer({
      'online-mode': false, version, worldFolder, gameMode: 0, difficulty: 0, 'max-players': 1, 'max-entities': 100,
      'everybody-op': true, generation: { name: 'superflat', options: {} }, 'view-distance': 1, kickTimeout: 10000,
      plugins: {}, pluginsFolder: false, modpe: false, keepAlive: false, logging: false, savingInterval: false,
      startingPearls: false, Server: LocalServer, ...options,
    });
    serv.looseProtocolMode = true;
    // (minecraft-data has no login packet before 1.16: an empty one in the page's data, scripts/makeOptimizedMcData.mjs)
    serv.mcData.loginPacket ??= {};
    serv.restored = [];
    serv.on('sectionsRestored', ({ chunkX, chunkZ, ys, made }) => serv.restored.push([chunkX, chunkZ, ys, made]));
    if (!serv.pluginsReady) await new Promise((resolve) => serv.once('pluginsReady', resolve));
    before(serv);
    // (respawn: false — the client's Auto Respawn option, off by default: mineflayer's own respawn asks by name, which Space
    // Squid answers since a LAN guest's request does too)
    const bot = mineflayer.createBot({ username: 'Testeur', version, connect() {}, Client: Channel, keepAlive: false, maxCatchupTicks: moves ? 1 : 0, respawn: false, plugins: moves ? {} : STILL });
    // (the game event LEVEL_CHUNKS_LOAD_START, which the client's level loading screen waits for after the login and each
    // respawn — without it, "Chargement du terrain..." stays its 30 s)
    bot.levelChunksLoadStarts = 0;
    bot._client.on('game_state_change', (p) => { if ([13, 'level_chunks_load_start'].includes(p.reason)) bot.levelChunksLoadStarts++; });
    // (the physics plugin's, which activateBlock calls: nothing to turn here)
    if (!moves) bot.lookAt = bot.look = async () => {};
    const supportFeature = bot.supportFeature;
    bot.supportFeature = (f) => (f === 'transactionPacketExists' ? false : supportFeature(f));
    bot.emit('inject_allowed');
    bot._client.emit('connect');
    await new Promise((resolve, reject) => { bot.once('spawn', resolve); bot.once('end', reject); bot.once('kicked', reject); });
    // (the client spawns before the server's login is over: its inventory comes after the first chunks)
    // (longer where the land is made first: the generator's workers, its data read)
    await until('the player in the world on the server', () => serv.players[0]?.inWorld, options.generation?.name === 'noise' ? 60000 : 5000);
    // (an event of 1.20.3)
    if (serv.mcData.version['>=']('1.20.3')) assert.equal(bot.levelChunksLoadStarts, 1, 'the login says the level\'s chunks come (game event 13)');
    // (the server quits — its player let go at once over the in-memory channel, the client's Save and Quit waits for it)
    const stop = async () => {
      bot.end();
      const ended = await Promise.race([serv.quit().then(() => 'quit', (e) => `failed: ${e?.message}`), sleep(3000).then(() => 'still running after 3 s')]);
      assert.equal(ended, 'quit', 'the server quits');
    };
    /** a second player, as a guest of an open to LAN world (`max-players` 2 at least): { bot, player } */
    const join = async (username) => {
      const bus = {};
      serv.customGetUsername = (packet) => packet.username;
      serv._server.emit('connection', new Channel(true, version, bus));
      const guest = mineflayer.createBot({ username, version, connect() {}, Client: class extends Channel { constructor() { super(false, version, bus); } }, keepAlive: false, maxCatchupTicks: 0, respawn: false, plugins: STILL });
      guest.lookAt = guest.look = async () => {};
      guest.emit('inject_allowed');
      guest._client.emit('connect');
      await until(`${username} in the world on the server`, () => serv.players.some((p) => p.username === username && p.inWorld), 15000);
      return { bot: guest, player: serv.players.find((p) => p.username === username) };
    };
    return { serv, bot, player: serv.players[0], stop, join };
  }
  // (a file of the server's own: dist/lib/<file>)
  const squidLib = createRequire(squid ? path.join(fs.realpathSync(squid), 'package.json') : req.resolve('flying-squid/package.json'));
  return { req, source: (file) => compile(path.join(fs.realpathSync(tree), 'src', file)), lib: (file) => squidLib(`./dist/lib/${file}`), states, mineflayer, STILL, createMCServer, start };
}
