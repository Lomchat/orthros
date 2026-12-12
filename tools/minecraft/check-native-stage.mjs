// Loopback-only vanilla server and optional Orthros gateway for check-native.mjs.
// The state, generated manifest and RCON credentials stay in the caller's scratch directory.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createServer } from '../../src/server/server.js';
import { propertiesText } from '../../src/server/ports/minecraft-worlds.js';
import { officialServer, javaFor } from './official-server.mjs';
import { supervise } from './experiments/login-26.4/server-process.mjs';

const { values } = parseArgs({ options: {
  dir: { type: 'string' }, version: { type: 'string', default: '26.4' },
  terrain: { type: 'string', default: 'flat' }, 'game-port': { type: 'string' },
  'rcon-port': { type: 'string' }, 'http-port': { type: 'string' },
  release: { type: 'string' }, seconds: { type: 'string', default: '600' },
} });
const { version, terrain } = values;
assert.ok(['26.3', '26.4'].includes(version), 'Use --version 26.3 or 26.4');
assert.ok(['flat', 'normal'].includes(terrain), 'Use --terrain flat or normal');
const scratch = '/tmp/orthros-scratch';
const dir = path.resolve(values.dir ?? '.');
assert.ok(dir.startsWith(scratch + path.sep), 'Pass a stage --dir inside /tmp/orthros-scratch/');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
assert.equal(fs.realpathSync(dir), dir, 'The stage path must be a real scratch directory');
const port = name => {
  const number = Number(values[name]);
  assert.ok(Number.isInteger(number) && number >= 1024 && number <= 65535, `Invalid --${name}`);
  return number;
};
const gamePort = port('game-port'), rconPort = port('rcon-port');
const httpPort = values.release ? port('http-port') : null;
assert.equal(new Set([gamePort, rconPort, httpPort]).size, 3, 'Stage ports must be distinct');
const seconds = Number(values.seconds);
assert.ok(Number.isInteger(seconds) && seconds >= 20 && seconds <= 1200, 'Use --seconds from 20 to 1200');
const listen = (server, number) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(number, '127.0.0.1', () => { server.off('error', reject); resolve(); });
});
const close = server => new Promise(resolve => server.close(resolve));
for (const number of [gamePort, rconPort]) {
  const probe = net.createServer();
  await listen(probe, number);
  await close(probe);
}

const manifestName = 'minecraft-native-check';
const root = fileURLToPath(new URL('../..', import.meta.url));
const projectData = fs.existsSync(path.join(root, 'data/games/minecraft')) ? path.join(root, 'data') : '/srv/orthros/data';
const serverDir = path.join(dir, 'server');
const marker = path.join(dir, 'stage.json');
const stage = { version, terrain, manifestName, gamePort, rconPort, httpPort, password: crypto.randomBytes(18).toString('hex') };
if (fs.existsSync(marker)) {
  const previous = JSON.parse(fs.readFileSync(marker, 'utf8'));
  assert.equal(previous.version, version, 'Use a new stage directory for a different version');
  assert.equal(previous.terrain, terrain, 'Use a new stage directory for different terrain');
} else {
  assert.ok(!fs.existsSync(serverDir), 'Unmarked server directory');
}
fs.mkdirSync(serverDir, { recursive: true, mode: 0o700 });
fs.writeFileSync(marker, JSON.stringify(stage, null, 2) + '\n', { mode: 0o600 });
fs.writeFileSync(path.join(serverDir, 'eula.txt'), 'eula=true\n');
fs.writeFileSync(path.join(serverDir, 'server.properties'), propertiesText({
  'server-ip': '127.0.0.1', 'server-port': gamePort, 'online-mode': false,
  'enforce-secure-profile': false, 'white-list': false, 'enforce-whitelist': false,
  'enable-rcon': true, 'rcon.port': rconPort, 'rcon.password': stage.password, 'broadcast-rcon-to-ops': false,
  'enable-query': false, 'max-players': 4, 'view-distance': 4, 'simulation-distance': 4,
  'spawn-protection': 0, 'gamemode': 'survival', 'difficulty': 'peaceful', 'generate-structures': false,
  'level-type': 'minecraft:' + terrain, 'level-name': 'world', 'level-seed': 314159,
  'network-compression-threshold': 256, 'use-native-transport': false, 'motd': `Native Java ${version} ${terrain} check`,
}), { mode: 0o600 });

const pin = version === '26.4'
  ? JSON.parse(fs.readFileSync(new URL('./experiments/login-26.4/pin.json', import.meta.url)))
  : { server: 'installed' };
const { classpath, javaMajor } = officialServer(version, pin);

let gateway, sockets;
if (values.release) {
  const releaseDir = path.resolve(values.release);
  const release = JSON.parse(fs.readFileSync(path.join(releaseDir, 'release.json'), 'utf8'));
  assert.match(release.id, /^minecraft-web-client-[a-z0-9.-]+$/);
  const pack = release.sounds;
  assert.match(pack, /^minecraft-sounds-[\d.]+$/);
  const packDir = [path.dirname(releaseDir), path.join(projectData, 'engines')]
    .map(parent => path.join(parent, pack)).find(folder => fs.existsSync(path.join(folder, 'release.json')));
  assert.ok(packDir, `Missing ${pack} for ${release.id}`);
  const gamesDir = path.join(dir, 'games'), enginesDir = path.join(dir, 'engines');
  const gameDir = path.join(gamesDir, 'minecraft');
  fs.mkdirSync(path.join(gameDir, 'base'), { recursive: true });
  fs.mkdirSync(path.join(gameDir, 'versions', 'native-check'), { recursive: true });
  fs.mkdirSync(enginesDir, { recursive: true });
  fs.copyFileSync(path.join(projectData, 'games/minecraft/cover.jpg'), path.join(gameDir, 'cover.jpg'));
  for (const [name, target] of [[release.id, releaseDir], [pack, packDir]]) {
    const link = path.join(enginesDir, name);
    if (fs.existsSync(link)) assert.equal(fs.realpathSync(link), fs.realpathSync(target), 'Use another stage directory for a different release');
    else fs.symlinkSync(target, link, 'dir');
  }
  const manifest = {
    schemaVersion: 1, id: 'minecraft', name: `Minecraft ${version} (test)`, defaultVersion: manifestName,
    defaults: { runtime: 'minecraft', coverFile: 'cover.jpg' }, versions: [{
      id: manifestName, dir: 'native-check', version: 'Native test', languages: ['fr', 'en'],
      minecraft: { engine: release.id, servers: [{ id: 'native-check', name: 'Native check', port: gamePort }], clientVersions: [version] },
    }],
  };
  fs.writeFileSync(path.join(gameDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  gateway = createServer({ gamesDir, enginesDir, minecraftPacksDir: path.join(dir, 'packs'), brCacheDir: false, coverDir: false, buildsDir: false });
  sockets = new Set();
  gateway.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await listen(gateway, httpPort);
}

const args = ['-Xms256m', '-Xmx1g', '-XX:ActiveProcessorCount=2', '--enable-native-access=ALL-UNNAMED',
  '-cp', classpath.join(path.delimiter), 'net.minecraft.server.Main', '--nogui'];
const child = spawn(javaFor(javaMajor), args, { cwd: serverDir, stdio: ['pipe', 'pipe', 'pipe'] });
const log = fs.openSync(path.join(dir, 'minecraft.log'), 'a');
for (const stream of [child.stdout, child.stderr]) stream.on('data', data => fs.writeSync(log, data));
const { done, stop } = supervise(child, { stopAfterMs: seconds * 1000 });
const sample = setInterval(() => {
  const availableKB = Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1] ?? Infinity);
  if (availableKB < 16 * 1024 * 1024) stop();
}, 1000);
try {
  console.log(`Starting Java ${version} on 127.0.0.1:${gamePort}${httpPort ? ` with Orthros on http://127.0.0.1:${httpPort}` : ''}. Log: ${dir}/minecraft.log`);
  const { code, signal } = await done;
  console.log('Minecraft stage stopped', { code, signal });
  process.exitCode = code ?? 1;
} finally {
  clearInterval(sample);
  fs.closeSync(log);
  for (const socket of sockets ?? []) socket.destroy();
  if (gateway) await close(gateway);
}
