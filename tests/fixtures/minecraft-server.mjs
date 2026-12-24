#!/usr/bin/env node
// A stand-in for the game's dedicated server (tests/minecraft-world-service.test.js, given to tools/minecraft/worlds.mjs as
// its Java): its console on server.properties' rcon.port, one command at a time as the game's own thread takes them —
// `whitelist reload` waits as long as whitelist.json does, and first while a file `busy` is there —, each written in
// commands.log; nobody is in it; a `stop` that takes a while.
import fs from 'node:fs';
import net from 'node:net';

if (process.argv.includes('-version')) { console.error('openjdk version "25.0.1"'); process.exit(0); }
const properties = Object.fromEntries(fs.readFileSync('server.properties', 'utf8').split('\n').map((l) => l.split('=')));
const log = (line) => fs.appendFileSync('commands.log', `${line}\n`);
fs.mkdirSync('world', { recursive: true });
log(`start ${JSON.parse(fs.readFileSync('whitelist.json', 'utf8'))[0]?.name}`);
const answers = { 'save-all flush': 'Saved the game', list: 'There are 0 of a max of 8 players online: ', difficulty: 'The difficulty is Hard', seed: 'Seed: [1]' };
let thread = Promise.resolve();
async function run(command) {
  log(command);
  if (command === 'whitelist reload') while (fs.existsSync('busy')) await new Promise((r) => { setTimeout(r, 10); });
  if (command === 'whitelist reload') log(`read ${JSON.parse(await fs.promises.readFile('whitelist.json', 'utf8'))[0].name}`);
  if (command === 'stop') setTimeout(() => { log('stopped'); process.exit(0); }, 300);
  return answers[command] ?? '';
}
net.createServer((s) => {
  s.on('error', () => {});
  let buf = Buffer.alloc(0);
  s.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4 && buf.length >= 4 + buf.readInt32LE(0)) {
      const length = buf.readInt32LE(0), id = buf.readInt32LE(4), type = buf.readInt32LE(8), text = buf.subarray(12, 2 + length).toString();
      buf = buf.subarray(4 + length);
      const send = (body) => { const b = Buffer.alloc(14 + body.length); b.writeInt32LE(10 + body.length, 0); b.writeInt32LE(id, 4); b.write(body, 12); s.write(b); };
      if (type === 3) send(''); else thread = thread.then(() => run(text)).then(send);
    }
  });
}).listen(Number(properties['rcon.port']), '127.0.0.1');
