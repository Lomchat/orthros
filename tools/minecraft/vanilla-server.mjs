// A scratch vanilla 1.21.4 server for the checks that record what the game does (squid-redstone-check.mjs,
// squid-check.mjs's jukebox): the server pinned by lock.json client.redstoneTables (official-server.mjs), offline, on
// 127.0.0.1:<port>, its remote console (RCON) on <port>+1, a flat world in `dir`; ~1 GB of heap. Stopped by its PID.
//   const { rcon, stopServer } = await startVanillaServer({ dir, port, properties: ['view-distance=4'] })
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { javaFor, officialServer } from './official-server.mjs';
import { sleep, until } from './squid-harness.mjs';

/** RCON (the game's remote console): a command, its answer */
const rconClient = async (port, password) => {
  const socket = net.connect(port, '127.0.0.1');
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject); });
  let buffer = Buffer.alloc(0), id = 0;
  const waiting = new Map();
  socket.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    while (buffer.length >= 4) {
      const len = buffer.readInt32LE(0);
      if (buffer.length < len + 4) break;
      const rid = buffer.readInt32LE(4);
      const body = buffer.subarray(12, len + 2).toString('utf8');
      buffer = buffer.subarray(len + 4);
      waiting.get(rid)?.(body);
      waiting.delete(rid);
    }
  });
  const send = (type, body) => new Promise((resolve) => {
    const rid = ++id;
    const payload = Buffer.from(body, 'utf8');
    const packet = Buffer.alloc(14 + payload.length);
    packet.writeInt32LE(10 + payload.length, 0);
    packet.writeInt32LE(rid, 4);
    packet.writeInt32LE(type, 8);
    payload.copy(packet, 12);
    waiting.set(rid, resolve);
    socket.write(packet);
  });
  await send(3, password);
  return { run: (c) => send(2, c), close: () => socket.destroy() };
};

export async function startVanillaServer({ dir, port, properties = [] }) {
  const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lock.json'), 'utf8'));
  const pin = lock.client.redstoneTables;
  const { classpath, javaMajor } = officialServer(pin.version, { server: pin.server, javaMajor: pin.javaMajor });
  fs.mkdirSync(dir, { recursive: true });
  const password = `check${process.pid}`;
  fs.writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n');
  fs.writeFileSync(path.join(dir, 'server.properties'), [
    'server-ip=127.0.0.1', `server-port=${port}`, 'online-mode=false', 'level-type=minecraft\\:flat', 'generate-structures=false',
    'spawn-protection=0', 'enable-rcon=true', `rcon.port=${port + 1}`, `rcon.password=${password}`, 'difficulty=peaceful',
    'gamemode=creative', 'spawn-monsters=false', 'spawn-animals=false', 'spawn-npcs=false', 'sync-chunk-writes=false',
    'level-name=world', ...properties
  ].join('\n') + '\n');
  const java = spawn(javaFor(javaMajor), ['-Xmx1024m', '-Xms256m', '-XX:ActiveProcessorCount=2', '-cp', classpath.join(':'), 'net.minecraft.server.Main', '--nogui'], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
  let log = '', exited = false;
  java.stdout.on('data', (b) => { log += b; });
  java.stderr.on('data', (b) => { log += b; });
  java.once('exit', () => { exited = true; });
  // (whatever happens, this server is stopped with the check: its own process, by its PID)
  process.once('exit', () => { if (!exited) java.kill('SIGKILL'); });
  let rcon;
  try {
    await until('the vanilla server started, its remote console listening', () => {
      if (exited) throw new Error(`the vanilla server stopped:\n${log.slice(-2000)}`);
      return /Done \(/.test(log) && /RCON running/.test(log);
    }, 180000);
    rcon = await rconClient(port + 1, password);
  } catch (e) {
    java.kill('SIGKILL');
    throw e;
  }
  const stopServer = async () => {
    try { await rcon.run('stop'); } catch {}
    rcon.close();
    await Promise.race([new Promise((r) => (exited ? r() : java.once('exit', r))), sleep(20000).then(() => java.kill('SIGKILL'))]);
  };
  return { rcon, stopServer, port, log: () => log, pid: java.pid };
}
