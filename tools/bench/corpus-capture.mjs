// Records a few consecutive frames of a real game as a self-contained file (tools/bench/frame-corpus.mjs replays it):
// the render worker's command stream (cmd-ring.js) of those frames, the device state and the resources they start from,
// and the guest memory they read. Runs in Node inside startbench (`--gfx corpus`): the game's Direct3D work goes through
// the recorder and the replayer as in the page, into a device that draws nothing and notes what a draw reads.
//
//   ORTHROS_CORPUS=<file prefix> (environment), then in the scenario `dbg:ORTHROS_CORPUS_TAKE=<name>@<frames>`: the next
//   <frames> presented frames are written to <file prefix><name>.corpus
//
// File: "ORCP", version, header length (u32 each), a JSON header, the command words, the memory bytes. A command of
// opcode MEMW (255) is this file's own: (guest address, byte count, offset in the memory bytes) copied before the next
// command. What a render target held before the first frame is not in the file: the header's `stale` lists the target
// textures a draw samples before any draw or clear of the recorded frames wrote them.
import fs from 'node:fs';
import { RenderLink, Recorder } from '../../src/gfx/d3d-recorder.js';
import { Replayer } from '../../src/gfx/d3d-mirror.js';
import { OP, ACK_SLOTS, RingWriter, VERSION_FIELDS, CONST_FIELDS } from '../../src/gfx/cmd-ring.js';

export const MEMW = 255, VERSION = 1;
const BUF_CHUNK = 1 << 20;
const words = (a) => new Int32Array(a.buffer, a.byteOffset, a.byteLength >> 2);

/** a linear list of commands (a ring large enough never to wrap; its pages are only committed when written) */
const commandList = (bits) => new RingWriter(new Int32Array(2 ** bits), () => { throw new Error('corpus: too many commands'); });

/** What the replayer drives in place of the WebGL backend: draws nothing, tells the capture what each command reads. */
class ReadingDevice {
  constructor(m, cap) { this.dev = m; this.cap = cap; this.stats = { draws: 0, programs: 0, uploads: 0, errors: 0, vaos: 0 }; this.fbos = new Set(); }
  reset() {} destroy() {} beginScene() {} setGamma() {} destroyResource() {} deleteVertexShader() {} deletePixelShader() {} predictPrograms() {}
  present() { this.cap.presented(); }
  bufferUpdated(b, start, size) { const e = Math.min(b.length, start + size); if (!b.dirtyRange) { b.dirtyLo = start; b.dirtyHi = e; b.dirtyRange = true; } else { b.dirtyLo = Math.min(b.dirtyLo, start); b.dirtyHi = Math.max(b.dirtyHi, e); } b.dirty = true; }
  glTexture(t) {
    const cap = this.cap, mem = this.dev.proc.mem, all = cap.on && cap.first(t);
    if (t.depth && !t.faces) { for (const l of t.levels) { if (cap.on && l.mem && (all || l.dirty)) cap.mem(mem, l.mem, l.bytes); l.dirty = false; } return; }
    if (!all && t.levelsClean === true) return;
    for (const s of t.faces ? t.faces.flat() : t.levels ?? []) { if (cap.on && s.mem && (all || s.dirty)) cap.mem(mem, s.mem, s.bytes); s.dirty = false; }
    t.levelsClean = true;
  }
  glBuffer(b) {
    const cap = this.cap;
    if (cap.on && !b.shadow && b.mem) { if (cap.first(b)) cap.mem(this.dev.proc.mem, b.mem, b.length); else if (b.dirty) { const s = b.dirtyRange ? b.dirtyLo : 0, e = b.dirtyRange ? b.dirtyHi : b.length; if (e > s) cap.mem(this.dev.proc.mem, b.mem + s, e - s); } } else if (cap.on) cap.first(b);
    b.dirty = false; b.dirtyRange = false;
  }
  target() { const rt = this.dev.renderTarget ?? this.dev.backBuffers[0]; this.cap.wrote(rt); if (rt?.owner) this.glTexture(rt.owner); }
  reads(up) {
    const d = this.dev;
    this.target();
    for (const id of d.textures) { const t = id ? d.com.implAt(id) : null; if (t) { this.cap.samples(t); this.glTexture(t); } }
    if (up) return;
    for (const s of d.streams) { const b = s?.vb ? d.com.implAt(s.vb) : null; if (b) this.glBuffer(b); }
    const ib = d.indices.ib ? d.com.implAt(d.indices.ib) : null; if (ib) this.glBuffer(ib);
  }
  drawPrimitive() { this.reads(false); }
  drawIndexedPrimitive() { this.reads(false); }
  drawPrimitiveUP() { this.reads(true); }
  drawIndexedPrimitiveUP() { this.reads(true); }
  clear() { this.target(); }
  readbackSurface(s) { s.ensureMem(); } // (no pixels here: the game reads what its memory held)
  stretchRect(src, _sr, dst) { this.cap.samples(src.owner ?? src); this.cap.wrote(dst); for (const s of [src, dst]) if (s.owner) this.glTexture(s.owner); return 0; }
}

export class CorpusCapture {
  constructor(prefix, log) { this.prefix = prefix; this.log = log; this.on = false; this.left = 0; }
  /** the `gfx` of a headless host (node-gfx.mjs) */
  gfx() {
    const ring = new Int32Array(1 << 22), ack = new Int32Array(ACK_SLOTS).fill(-1), cap = this;
    const replayer = (this.replayer = new Replayer(ring, { mem: null, ack, createBackend: (m) => new ReadingDevice(m, cap) }));
    const apply = replayer.apply;
    replayer.apply = function (r) {
      if (!cap.on) { apply.call(this, r); return; }
      const { op, p, n } = r; // (what the command reads is written before it)
      apply.call(this, r);
      { const q = cap.cmds.begin(op, n); cap.cmds.I.set(r.I.subarray(p, p + n), q); }
      if (cap.done) cap.finish();
    };
    const link = (this.link = new RenderLink({ words: ring, replayer, ack, log: this.log }));
    return { createDevice: (d) => { replayer.mem = d.proc.mem; return new Recorder(link, d); }, link, canvasResized: (w, h) => { this.canvas = [w, h]; link.canvas(w, h); } };
  }
  first(r) { if (this.seen.has(r.id)) return false; this.seen.add(r.id); return true; }
  mem(mem, addr, n) { const q = this.cmds.begin(MEMW, 3), I = this.cmds.I; I[q] = addr; I[q + 1] = n; I[q + 2] = this.bytes; this.blob.push(mem.u8.slice(addr >>> 0, (addr >>> 0) + n)); this.bytes += n; }
  wrote(s) { if (this.on && s) this.written.add((s.owner ?? s).id); }
  samples(t) { if (this.on && (t.usage & 1) && !this.written.has(t.id) && !this.stale.has(t.id)) this.stale.set(t.id, `${t.width}x${t.height} format ${t.fmt}`); }
  presented() {
    if (this.on) { if (--this.left <= 0) this.done = true; return; }
    const ask = globalThis.ORTHROS_CORPUS_TAKE;
    if (!ask) return;
    globalThis.ORTHROS_CORPUS_TAKE = undefined;
    const [name, n] = String(ask).split('@');
    this.name = name; this.frames = this.left = Number(n) || 30; this.done = false;
    this.cmds = commandList(26); this.blob = []; this.bytes = 0; this.seen = new Set(); this.written = new Set(); this.stale = new Map();
    this.start = this.state();
    this.on = true; // (from the command after this present)
  }
  /** the commands that build the replayer's present state, resources apart (added at the end: only those the frames use) */
  state() {
    const R = this.replayer, res = new Map(), shadows = new Map();
    const level = (s) => [s.id, s.width, s.height, s.depth ?? 0, s.mem];
    for (const [id, r] of R.res) {
      if (r.owner) continue;
      if (r.faces || r.levels) res.set(id, { op: 'TEX', args: [id, r.faces ? 2 : r.depth ? 3 : 1, r.fmt, r.width, r.height, r.depth ?? 0, r.usage, r.pool, r.slot, r.gen, (r.faces ? r.faces.flat() : r.levels).flatMap(level)], lod: r.lod, ids: [id, ...(r.faces ? r.faces.flat() : r.levels).map((l) => l.id)] });
      else if (r.length !== undefined) { res.set(id, { op: 'BUF', args: [id, r.type, r.length, r.usage, r.fmt, r.mem, r.slot, r.gen], ids: [id] }); if (r.shadow) shadows.set(id, r.shadow.slice()); }
      else res.set(id, { op: 'SURF', args: [id, r.fmt, r.width, r.height, r.usage, r.pool, r.mem, r.lockable ? 1 : 0], ids: [id] });
    }
    const w = commandList(24), devs = [], cur = R.cur;
    for (const [id, s] of R.shaders) if (s.kind) w.put(OP.SHADER9, id, s.kind === 'ps' ? 1 : 0, s.handle, s.code); else w.put(OP.SHADER8, id, s.decl ? 0 : 1, s.handle, s.usage ?? 0, s.decl ?? null, s.code ?? null);
    for (const [id, d] of R.decls) w.put(OP.DECL_CREATE, id, d.bytes);
    const shared = w.produced, idOf = (map, o) => { for (const [id, x] of map) if (x === o) return id; return 0; };
    for (const [id, m] of R.devices) {
      const from = w.produced, need = new Set();
      const ref = (s) => { if (!s) return 0; need.add((s.owner ?? s).id); return s.id; };
      w.put(OP.SELECT, id);
      w.put(OP.PP, m.pp.width, m.pp.height, m.pp.swap, m.pp.count ?? 1);
      w.put(OP.TABLES, m.tss.length, m.samplers?.length ?? 0);
      [m.rs, ...m.tss, ...(m.samplers ?? [])].forEach((t, k) => { for (const [key, v] of t) w.put(OP.TSET, k, key, v); });
      const v = m.viewport; w.put(OP.VIEWPORT, v.x, v.y, v.w, v.h, v.minZ, v.maxZ);
      if (m.api9) {
        const s = m.scissor; w.put(OP.SCISSOR, s ? 1 : 0, s?.l ?? 0, s?.t ?? 0, s?.r ?? 0, s?.b ?? 0);
        w.put(OP.FVF, m.fvf); w.put(OP.DECL, idOf(R.decls, m.vertexDecl));
        w.put(OP.VS9, idOf(R.shaders, m.vsObj)); w.put(OP.PS9, idOf(R.shaders, m.psObj));
      } else {
        for (const [h, s] of m.vertexShaders) w.put(OP.VS8, h, idOf(R.shaders, s));
        for (const [h, s] of m.pixelShaders) w.put(OP.PS8, h, idOf(R.shaders, s));
        w.put(OP.VS8, m.vertexShader, idOf(R.shaders, m.vertexShaders.get(m.vertexShader))); w.put(OP.PS8, m.pixelShader, idOf(R.shaders, m.pixelShaders.get(m.pixelShader)));
      }
      w.put(OP.STREAMS, m.streams.length);
      m.streams.forEach((s, n) => { if (s.vb) need.add(s.vb); w.put(OP.STREAM, n, s.vb, s.stride, s.offset); if ((s.freq ?? 1) !== 1) w.put(OP.STREAM_FREQ, n, s.freq); });
      if (m.indices.ib) need.add(m.indices.ib); w.put(OP.INDICES, m.indices.ib, m.indices.base);
      w.put(OP.TEXTURES, m.textures.length); m.textures.forEach((t, n) => { if (t) { need.add(t); w.put(OP.TEXTURE, n, t); } });
      w.put(OP.BACKBUFFERS, m.backBuffers.map(ref)); w.put(OP.RT, ref(m.renderTarget)); w.put(OP.DS, ref(m.depthTarget));
      w.put(OP.XFORMS); for (const [slot, x] of m.transforms) w.put(OP.XFORM, slot, m.transformSlotVersion.get(slot), words(x));
      w.put(OP.LIGHTS); for (const [i, l] of m.lights) w.put(OP.LIGHT, i, words(l)); w.put(OP.LIGHTS_ON, [...m.lightEnabled]);
      w.put(OP.MATERIAL, words(m.material));
      if (m.vsConst) {
        w.put(OP.CONSTS, m.vsConst.length, m.psConst?.length ?? 0, m.vsConstI?.length ?? 0, m.psConstI?.length ?? 0, m.vsConstB?.length ?? 0, m.psConstB?.length ?? 0);
        CONST_FIELDS.forEach((f, k) => { const a = m[f]; if (a?.length) w.put(OP.CONST, k, 0, a instanceof Uint8Array ? Array.from(a) : words(a)); });
      }
      VERSION_FIELDS.forEach((f, k) => w.put(OP.VERSION, k, m[f]));
      devs.push({ id, api9: m.api9, pp: m.pp, from, to: w.produced, need });
    }
    return { w, shared, devs, res, shadows, cur: cur?.id ?? 0 };
  }
  finish() {
    this.on = false; this.done = false;
    const { w, shared, devs, res, shadows, cur } = this.start, out = commandList(26), used = new Set(this.seen);
    // (every resource a recorded command names, and those the devices start with: the rest are left out)
    const byId = new Map(); for (const e of res.values()) for (const id of e.ids) byId.set(id, e);
    for (const d of devs) for (const id of d.need) used.add(id);
    for (let p = 0; p < this.cmds.produced;) { const h = this.cmds.I[p], op = h & 255, n = h >>> 8, I = this.cmds.I; if ([OP.RT, OP.DS, OP.READBACK, OP.SURF_MEM, OP.SURF_DIRTY, OP.BUF_DIRTY, OP.BUF_DATA, OP.INDICES, OP.VOL_MEM, OP.TEX_LOD].includes(op)) used.add(I[p + 1]); else if (op === OP.TEXTURE || op === OP.STREAM) used.add(I[p + 2]); else if (op === OP.STRETCH) { used.add(I[p + 1]); used.add(I[p + 2]); } else if (op === OP.BACKBUFFERS) for (let i = 0; i < I[p + 1]; i++) used.add(I[p + 2 + i]); p += n + 1; }
    const raw = (a, b) => { const q = out.produced; out.I.set(w.I.subarray(a, b), q); out.produced += b - a; };
    const c = this.canvas ?? [devs[0].pp.width, devs[0].pp.height]; out.put(OP.CANVAS, c[0], c[1]);
    const sent = new Set(); let texBytes = 0;
    raw(0, shared);
    // (a device is created once its back buffers exist, as Direct3D's own order leaves them to the backend's first draw)
    for (const d of devs) { out.put(OP.DEVICE, d.id, d.api9 ? 1 : 0, d.pp.width, d.pp.height, d.pp.swap); if (d.api9) out.put(OP.API9, 1); }
    for (const id of used) {
      const e = byId.get(id); if (!e || sent.has(e)) continue;
      sent.add(e); out.put(OP[e.op], ...e.args); if (e.lod) out.put(OP.TEX_LOD, e.args[0], e.lod);
      const sh = e.op === 'BUF' ? shadows.get(e.args[0]) : null;
      if (sh) for (let o = 0; o < sh.length; o += BUF_CHUNK) out.put(OP.BUF_DATA, e.args[0], o, 1, sh.subarray(o, Math.min(sh.length, o + BUF_CHUNK)));
      texBytes += e.op === 'TEX' ? 1 : 0;
    }
    for (const d of devs) raw(d.from, d.to);
    if (cur) out.put(OP.SELECT, cur);
    const head = { version: VERSION, name: this.name, frames: this.frames, display: [devs[0].pp.width, devs[0].pp.height], preamble: out.produced, words: out.produced + this.cmds.produced, bytes: this.bytes, resources: sent.size, textures: texBytes, stale: [...this.stale.entries()] };
    const json = Buffer.from(JSON.stringify(head)), pad = Buffer.alloc((4 - (json.length & 3)) & 3, 32);
    const file = `${this.prefix}${this.name}.corpus`, fd = fs.openSync(file, 'w');
    const u = (x) => { const b = Buffer.alloc(4); b.writeUInt32LE(x); return b; };
    const put = (b) => { for (let o = 0; o < b.length;) o += fs.writeSync(fd, b, o, Math.min(b.length - o, 1 << 28)); };
    put(Buffer.from('ORCP')); put(u(VERSION)); put(u(json.length + pad.length)); put(json); put(pad);
    for (const x of [out, this.cmds]) put(Buffer.from(x.I.buffer, 0, x.produced * 4));
    for (const b of this.blob) put(Buffer.from(b.buffer, b.byteOffset, b.length));
    fs.closeSync(fd);
    this.log(`[corpus] ${file}: ${head.frames} frames, ${head.words} words (${head.preamble} of initial state), ${head.resources} resources, ${(head.bytes / 1048576).toFixed(1)} MiB of memory; targets sampled before being drawn: ${head.stale.length ? head.stale.map(([id, d]) => `#${id} ${d}`).join(', ') : 'none'}`);
    this.cmds = this.blob = this.start = null;
  }
}
