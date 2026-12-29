#!/usr/bin/env node
// The builder of a Minecraft server (src/server/ports/minecraft-builder.js) as a service on 127.0.0.1: the server's
// plugin sends what its players ask for, and gets the build as it is drawn.
//   builder.mjs [--port 25578] [--claude <Claude Code's program>]
// Environment: ORTHROS_BUILDER_KEY (the plugin's key; needed), CLAUDE_CONFIG_DIR or CLAUDE_CODE_OAUTH_TOKEN (Claude Code's
// login). Unit: orthros-minecraft-builder.service; docs/browser-ports.md, "The builder".
//   POST /blocks {"<block>": {"<property>": ["<value>"…]}}   what the server's version has, before the first build
//   POST /build  { request, player, model?, effort? }        → JSON lines: plan, boxes, again, then done or error; tick
//                every five seconds. Hanging up stops it. 409: /blocks first. 429: two builds are being drawn already
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { timingSafeEqual, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createBuilder, MAX } from '../../src/server/ports/minecraft-builder.js';

const args = process.argv.slice(2), arg = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const port = Number(arg('--port', '25578')), key = process.env.ORTHROS_BUILDER_KEY ?? '', AT_ONCE = 2;
if (key.length < 16) { console.error('ORTHROS_BUILDER_KEY: 16 characters at least'); process.exit(2); }
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-')); // (Claude Code reads what is around it: nothing here)
const env = Object.fromEntries(['PATH', 'HOME', 'LANG', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
Object.assign(env, { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
const builder = createBuilder({ claude: arg('--claude', path.join(os.homedir(), '.local/bin/claude')), prompt: fileURLToPath(new URL('./builder-prompt.md', import.meta.url)), cwd, env, log: (o) => console.log(JSON.stringify(o)) });

const digest = (s) => createHash('sha256').update(String(s)).digest();
const body = async (req, max) => { const parts = []; let size = 0; for await (const d of req) { size += d.length; if (size > max) throw new Error('too long'); parts.push(d); } return JSON.parse(Buffer.concat(parts).toString('utf8')); };
let running = 0;

const server = http.createServer(async (req, res) => {
  const end = (code, value) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
  try {
    if (req.method !== 'POST' || !timingSafeEqual(digest(req.headers['x-builder-key'] ?? ''), digest(key))) return end(403, { message: 'no' });
    if (req.url === '/blocks') { const b = await body(req, 4e6); builder.setBlocks(b); console.log(`${Object.keys(b).length} blocks known`); return end(200, {}); }
    if (req.url !== '/build') return end(404, { message: 'no' });
    const { request, player, model, effort } = await body(req, 1e5);
    if (typeof request !== 'string' || !request.trim() || request.length > MAX.request || !/^\w{1,16}$/.test(player ?? '') || !['sonnet', 'opus', undefined].includes(model) || !['low', 'medium', 'high', undefined].includes(effort)) return end(400, { message: 'Demande incorrecte.' });
    if (!builder.ready) return end(409, { message: 'blocks first' });
    if (running >= AT_ONCE) return end(429, { message: 'Claude dessine déjà deux plans, réessaie dans un instant.' });
    running++;
    const stop = new AbortController(), tell = (m) => { if (!res.destroyed) res.write(`${JSON.stringify(m)}\n`); }, beat = setInterval(tell, 5000, { t: 'tick' });
    res.on('close', () => stop.abort()); res.writeHead(200, { 'Content-Type': 'application/x-ndjson' }); res.flushHeaders();
    try {
      const { program, ...build } = await builder.build({ request: request.trim(), player, model, effort }, tell, stop.signal);
      tell({ t: 'done', ...build });
    } catch (e) {
      if (!stop.signal.aborted) { console.error(`${player}: ${e.detail ?? e.stack}`); tell({ t: 'error', message: e.detail === undefined ? "Le plan n'a pas pu être fait." : e.message }); }
    } finally { running--; clearInterval(beat); res.end(); }
  } catch (e) { if (!res.headersSent) end(400, { message: 'Demande incorrecte.' }); else res.destroy(); }
});
server.listen(port, '127.0.0.1', () => console.log(`the builder on 127.0.0.1:${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { fs.rmSync(cwd, { recursive: true, force: true }); process.exit(0); });
