#!/usr/bin/env node
// Real game frames replayed through a rendering backend: the same frames for every variant, so times compare the same
// work and pictures can be compared pixel by pixel. The corpus files are made in Node (corpus-capture.mjs says how).
//
//   tools/with-browser-slot.sh node tools/bench/frame-corpus.mjs <file.corpus>... --cfg <name>[:soft][=NAME=value,...] ...
//     [--passes 2] [--shots 1,15,29] [--out <dir>] [--json <file>] [--gl swiftshader|vulkan]
//
// The first --cfg is the reference: every other configuration's pictures are compared with its (largest channel
// difference, share of pixels more than 2 and more than 16 of 255 away). `:soft` replays through src/gfx/soft. The first
// pass of each configuration warms up (programs, textures) and is left out of the times; each time is one frame drawn to
// its last pixel. `cpu` is the replay alone, before waiting for the pixels. FULL is the shorthand of full quality.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';
import { encodePng } from '../../src/gfx/codecs/png.js';

/** native resolution, full filtering, every shadow map every frame, at its size (D192 lowered them without a GPU) */
const FULL = { ORTHROS_RENDER_SCALE: 'off', ORTHROS_SW_FULL_FILTER: 1, ORTHROS_SW_ALL_SHADOWS: 1, ORTHROS_SCALE_RT: 0 };
const ROOT = path.resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2), files = [], cfgs = [], o = { passes: 2, shots: '1,15,29', gl: 'swiftshader' };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--cfg') cfgs.push(parseCfg(args[++i])); else if (args[i].startsWith('--')) o[args[i].slice(2)] = args[++i]; else files.push(args[i]);
}
if (!files.length || !cfgs.length) { console.error('usage: node tools/bench/frame-corpus.mjs <file.corpus>... --cfg <name>[:soft][=NAME=value,...|=FULL]... [--passes 2] [--shots 1,15,29] [--out dir] [--json file]'); process.exit(2); }

function parseCfg(s) {
  const i = s.indexOf('='), [name, kind] = (i < 0 ? s : s.slice(0, i)).split(':'), globals = {};
  for (const kv of (i < 0 ? '' : s.slice(i + 1)).split(',').filter(Boolean)) { if (kv === 'FULL') { Object.assign(globals, FULL); continue; } const [k, v] = kv.split('='); globals[k] = Number.isNaN(Number(v)) ? v : Number(v); }
  return { name, backend: kind === 'soft' ? 'soft' : 'webgl', globals };
}

const shots = String(o.shots).split(',').filter(Boolean).map(Number), pictures = new Map();
const MIME = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'), head = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store' };
  if (req.method === 'POST') { const parts = []; req.on('data', (d) => parts.push(d)); req.on('end', () => { pictures.set(`${u.searchParams.get('key')}/${u.searchParams.get('frame')}`, { w: Number(u.searchParams.get('w')), h: Number(u.searchParams.get('h')), px: Buffer.concat(parts) }); res.writeHead(200, head); res.end(); }); return; }
  if (u.pathname === '/') { res.writeHead(200, { ...head, 'Content-Type': 'text/html' }); res.end('<!doctype html><title>frame corpus</title>'); return; }
  const f = u.pathname.startsWith('/corpus/') ? files[Number(u.pathname.slice(8))] : path.join(ROOT, path.normalize(u.pathname));
  fs.stat(f, (err, st) => { if (err || !st.isFile()) { res.writeHead(404, head); res.end(); return; } res.writeHead(200, { ...head, 'Content-Type': MIME[path.extname(f)] ?? 'application/octet-stream', 'Content-Length': st.size }); fs.createReadStream(f).pipe(res); });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;
const GL = { swiftshader: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'], vulkan: ['--use-gl=angle', '--use-angle=vulkan'] };
if (o.gl === 'vulkan') process.env.VK_ICD_FILENAMES ??= '/usr/share/vulkan/icd.d/lvp_icd.json';
const browser = await chromium.launch({ args: [...GL[o.gl], '--ignore-gpu-blocklist', '--enable-webgl', '--enable-features=SharedArrayBuffer'] });
const q = (a, x) => { const s = [...a].sort((p, r) => p - r); return s[Math.min(s.length - 1, Math.floor(x * s.length))]; };
const results = [];
try {
  const page = await browser.newPage();
  await page.goto(origin);
  for (const [fi, file] of files.entries()) {
    const label = path.basename(file, '.corpus');
    for (const c of cfgs) {
      const key = `${label}/${c.name}`;
      const r = await page.evaluate((m) => new Promise((resolve) => {
        const w = new Worker('/tools/bench/corpus-replay-worker.js', { type: 'module' }), got = { logs: [], passes: [] };
        const end = (x) => { w.terminate(); resolve({ ...got, ...x }); };
        w.onerror = (e) => end({ error: e.message });
        w.onmessage = ({ data }) => { if (data.log) got.logs.push(data.log); else if (data.frames) got.passes.push(data.frames); else if (data.done || data.error) end(data); };
        w.postMessage(m);
      }), { url: `/corpus/${fi}`, backend: c.backend, globals: c.globals, passes: Number(o.passes), shots, post: `/shot?key=${encodeURIComponent(key)}` });
      if (r.error) { console.log(`${key}: FAILED ${r.error}`); results.push({ corpus: label, cfg: c.name, error: r.error, logs: r.logs }); continue; }
      const measured = (r.passes.length > 1 ? r.passes.slice(1) : r.passes).flat(), ms = measured.map((f) => f.ms), cpu = measured.map((f) => f.cpuMs);
      const shaderErrors = r.logs.filter((l) => /shader compile error|link error|program GL did not link/i.test(String(l)));
      const res = { corpus: label, cfg: c.name, backend: c.backend, display: r.head.display, frames: measured.length, draws: Math.round(measured.reduce((n, f) => n + f.draws, 0) / measured.length), p50: q(ms, 0.5), p90: q(ms, 0.9), mean: ms.reduce((a, b) => a + b, 0) / ms.length, cpuP50: q(cpu, 0.5), scale: r.scale, stale: r.head.stale, shaderErrors: shaderErrors.length, compare: [], logs: r.logs };
      if (shaderErrors.length) {
        process.exitCode = 1;
        console.error(`${key}: SHADER ERROR (${shaderErrors.length}): ${String(shaderErrors[0]).split('\n')[0]}`);
      }
      for (const f of shots) {
        const a = pictures.get(`${label}/${cfgs[0].name}/${f}`), b = pictures.get(`${key}/${f}`);
        if (!b) continue;
        if (o.out) savePng(path.join(o.out, `${label}-${c.name}-${f}.png`), b);
        if (a && c !== cfgs[0]) res.compare.push({ frame: f, ...diff(a, b, o.out ? path.join(o.out, `${label}-${c.name}-${f}-diff.png`) : null) });
      }
      results.push(res);
      console.log(`${key}: ${res.p50.toFixed(1)} ms p50, ${res.p90.toFixed(1)} p90 (${(1000 / res.mean).toFixed(1)} fps if nothing else ran), replay ${res.cpuP50.toFixed(1)} ms, ${res.draws} draws, ${r.head.display.join('x')}${r.scale !== 1 ? ` drawn at ${r.scale}` : ''}${res.compare.map((d) => `; frame ${d.frame}: max diff ${d.max}, >2: ${d.over2.toFixed(3)} %, >16: ${d.over16.toFixed(3)} %`).join('')}`);
    }
    for (const k of [...pictures.keys()]) if (k.startsWith(`${label}/`)) pictures.delete(k);
  }
} finally { await browser.close(); server.close(); }
if (o.json) fs.writeFileSync(o.json, JSON.stringify(results, null, 1));

function savePng(f, p) { fs.mkdirSync(path.dirname(f), { recursive: true }); const row = p.w * 4, out = new Uint8Array(row * p.h); for (let y = 0; y < p.h; y++) { out.set(p.px.subarray((p.h - 1 - y) * row, (p.h - y) * row), y * row); } for (let i = 3; i < out.length; i += 4) out[i] = 255; fs.writeFileSync(f, encodePng(out, p.w, p.h)); }
function diff(a, b, file) {
  if (a.w !== b.w || a.h !== b.h) return { max: 255, over2: 100, over16: 100, note: `${b.w}x${b.h} instead of ${a.w}x${a.h}` };
  const n = a.w * a.h, heat = file ? Buffer.alloc(n * 4) : null; let max = 0, over2 = 0, over16 = 0;
  for (let i = 0; i < n; i++) { let d = 0; for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(a.px[4 * i + k] - b.px[4 * i + k])); if (d > max) max = d; if (d > 2) over2++; if (d > 16) over16++; if (heat) { heat[4 * i] = Math.min(255, d * 8); heat[4 * i + 1] = d > 16 ? 255 : 0; heat[4 * i + 3] = 255; } }
  if (file && over2) savePng(file, { w: a.w, h: a.h, px: heat });
  return { max, over2: 100 * over2 / n, over16: 100 * over16 / n };
}
