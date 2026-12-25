#!/usr/bin/env node
// The `relocs`, `data` and fingerprints of the libkernels.js definitions of a library linked into a program (`linked`:
// D3DX), from an executable that holds it: each definition of `--lib` with its reference address (`ref`) there. The
// absolute addresses in the code of its ranges are found by decoding it from the ranges' starts; what they point at (a
// constant: 4 bytes; a table: --table <address>:<bytes>) is part of the fingerprint, the addresses themselves are not.
// PARTS=1: the offsets by function too, as libkernels.js DXT_CODE holds them.
// Usage: node tools/gen/libkernel-linked-sigs.mjs <exe> <lib> [--table <hex address>:<bytes>]...
import fs from 'node:fs';
import { GuestMemory } from '../../src/cpu/memory.js';
import { PeImage, mapImage } from '../../src/loader/pe.js';
import { decode, OT } from '../../src/cpu/decoder.js';
import { LIB_KERNELS, libFingerprint, libQuick } from '../../src/cpu/jit/libkernels.js';

const [file, lib, ...rest] = process.argv.slice(2);
if (!file || !lib) { console.error('usage: node tools/gen/libkernel-linked-sigs.mjs <exe> <lib> [--table <hex address>:<bytes>]...'); process.exit(2); }
const tables = new Map(rest.filter((a) => a !== '--table').map((a) => { const [x, n] = a.split(':'); return [parseInt(x, 16), Number(n)]; }));
const img = new PeImage(new Uint8Array(fs.readFileSync(file)));
const mem = new GuestMemory();
const mod = mapImage(img, mem, { isFree: () => true, reserve: (size, base) => base, commit() {}, protect() {} }, { name: 'program.exe', path: file });
const inData = (a) => { const s = img.sections.find((x) => a >= mod.base + x.rva && a < mod.base + x.rva + Math.max(x.virtualSize, x.rawSize)); return !!s; };
const hex = (l) => `[${l.map((x) => (Array.isArray(x) ? hex(x) : (x < 0 ? '-0x' + (-x).toString(16) : '0x' + x.toString(16)))).join(', ')}]`;
for (const d of LIB_KERNELS) {
  if (!d.linked || d.name.split('!')[0] !== lib) continue;
  const relocs = [], data = [];
  for (const [o, n] of d.ranges) {
    for (let a = d.ref + o; a < d.ref + o + n;) {
      const i = decode(mem, a);
      for (const x of i.ops) {
        const v = (x.t === OT.MEM ? x.disp : x.t === OT.IMM ? x.v : 0) >>> 0;
        if (v < mod.base + 0x1000 || !inData(v)) continue;
        for (let p = i.next - 4; p > a; p--) if ((mem.read32(p) >>> 0) === v) { relocs.push(p - d.ref); if (tables.has(v)) data.push([p - d.ref, tables.get(v)]); break; }
      }
      a = i.next;
    }
  }
  // (by function: offsets in each)
  if (process.env.PARTS) for (const [o, n] of d.ranges) { const at = (l) => l.filter((x) => (x[0] ?? x) >= o && (x[0] ?? x) < o + n); console.log(`  0x${(d.ref + o).toString(16)}: ${hex(at(relocs).map((x) => x - o))}, ${hex(at(data).map(([x, k]) => [x - o, k]))}`); }
  const t = { ...d, relocs, data }, h = libFingerprint(mem.u8, d.ref, t), q = libQuick(mem.u8, d.ref, t);
  const same = JSON.stringify([relocs, data, h, q]) === JSON.stringify([d.relocs, d.data, d.hash, d.quick]);
  console.log(`${d.name}: 0x${d.ref.toString(16)} first 0x${mem.u8[d.ref].toString(16)}, quick: 0x${q.toString(16)}, ${relocs.length} relocs${same ? ' — as in the table' : `\n    relocs: ${hex(relocs)},\n    data: ${hex(data)}, hash: ${hex(h)}`}`);
}
