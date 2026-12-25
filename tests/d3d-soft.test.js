// Critical regression tests for the WASM SIMD multi-threaded D3D8/9 software renderer (src/gfx/soft/).
// Covers: D3D top-left fill rules (zero crack / zero overdraw), bilinear/trilinear/aniso/sRGB/wrap-pad
// sampling accuracy vs float64 reference, Hi-Z + stencil shadow volumes (stCanHiZ), Q15 ps_1_1 intSM
// exactness (incl. co-issue & sunk cnd texld), R32F shadow map RT -> SM2 sample, async pass bit-exactness,
// StretchRect, readback, and device reset/resolution change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSoftBackend, SoftThreadTuner } from '../src/gfx/soft/index.js';
import { GuestMemory } from '../src/cpu/memory.js';
import { FMT, writeFloatTexels, surfacePitch } from '../src/win32/d3d8.js';
import { RS, TSS, TOP, TA, FVF } from '../src/gfx/d3d8-shaders.js';

const FVF_TEX1 = 0x100;
const fBits = (v) => { const f = new Float32Array([v]); return new Uint32Array(f.buffer)[0] | 0; };

/** Minimal mock D3D device mirror matching what Replayer feeds to SoftDevice. */
function makeMockDevice(mem, { w = 64, h = 64, api9 = true } = {}) {
  let nextId = 1;
  const comMap = new Map();
  const regCom = (obj) => { const ptr = 0x100000 + (nextId++ * 0x100); obj.id = nextId; comMap.set(ptr, obj); return ptr; };
  const makeSurf = (sw, sh, fmt = FMT.A8R8G8B8, usage = 1) => ({
    id: nextId++, width: sw, height: sh, fmt, usage, pitch: sw * 4, bytes: sw * sh * 4, mem: 0,
    ensureMem() { if (!this.mem) this.mem = allocMem(mem, this.bytes); return this.mem; },
  });
  const bb = makeSurf(w, h, FMT.A8R8G8B8, 1);
  const ds = makeSurf(w, h, FMT.D24S8, 2);
  const dev = {
    api9,
    proc: { mem },
    pp: { width: w, height: h, swap: 1 },
    backBuffers: [bb],
    renderTarget: bb,
    depthTarget: ds,
    viewport: { x: 0, y: 0, w, h, minZ: 0, maxZ: 1 },
    scissor: null,
    rs: new Map(),
    tss: Array.from({ length: 8 }, () => new Map()),
    samplers: Array.from({ length: 16 }, () => new Map()),
    transforms: new Map(),
    textures: new Array(16).fill(0),
    streams: [],
    indices: null,
    fvf: FVF.XYZRHW | FVF.DIFFUSE,
    vertexDecl: null,
    vertexShader: FVF.XYZRHW | FVF.DIFFUSE,
    vsObj: null,
    psObj: null,
    pixelShader: 0,
    pixelShaders: new Map(),
    vertexShaders: new Map(),
    vsConst: new Float32Array(1024),
    psConst: new Float32Array(128),
    lights: new Map(),
    lightEnabled: new Set(),
    material: null,
    stateVersion: 1,
    programVersion: 1,
    lightVersion: 1,
    com: { implAt: (p) => comMap.get(p) ?? null },
    regCom,
    makeSurf,
  };
  return dev;
}

let heapCursor = 0x20000;
function allocMem(mem, bytes) {
  const ptr = (heapCursor + 63) & ~63;
  heapCursor = ptr + ((bytes + 63) & ~63);
  if (heapCursor > mem.u8.length) throw new Error('test guest memory exhausted');
  return ptr;
}

function makeTexture2D(mem, dev, levelsData, { fmt = FMT.A8R8G8B8, usage = 0 } = {}) {
  const levels = levelsData.map(({ w, h, rgba }, idx) => {
    const pitch = w * 4;
    const addr = allocMem(mem, pitch * h);
    if (rgba) {
      // A8R8G8B8 in guest memory is BGRA little-endian
      for (let i = 0; i < w * h; i++) {
        mem.u8[addr + i * 4] = rgba[i * 4 + 2];
        mem.u8[addr + i * 4 + 1] = rgba[i * 4 + 1];
        mem.u8[addr + i * 4 + 2] = rgba[i * 4];
        mem.u8[addr + i * 4 + 3] = rgba[i * 4 + 3];
      }
    }
    return { id: 9000 + Math.floor(Math.random() * 1e6) + idx, width: w, height: h, fmt, usage, pitch, bytes: pitch * h, mem: addr, dirty: !!rgba, uploaded: false, level: idx, owner: null };
  });
  const tex = { fmt, usage, levels, levelsClean: false };
  for (const lv of levels) lv.owner = tex;
  const ptr = dev.regCom(tex);
  return { tex, ptr };
}

function makeRhwVerts(verts) {
  // XYZRHW (4 f32) + DIFFUSE (u32 ARGB) + TEX0 (2 f32) = 28 bytes/vert
  const buf = new ArrayBuffer(verts.length * 28);
  const dv = new DataView(buf);
  verts.forEach((v, i) => {
    const o = i * 28;
    dv.setFloat32(o, v.x, true); dv.setFloat32(o + 4, v.y, true);
    dv.setFloat32(o + 8, v.z ?? 0.5, true); dv.setFloat32(o + 12, v.rhw ?? 1.0, true);
    dv.setUint32(o + 16, v.col ?? 0xffffffff, true);
    dv.setFloat32(o + 20, v.u ?? 0, true); dv.setFloat32(o + 24, v.v ?? 0, true);
  });
  return new Uint8Array(buf);
}

test('D3D top-left fill rule: shared diagonal edge has zero cracks and zero double-blended pixels', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1);
    dev.rs.set(RS.ZENABLE, 0);
    dev.rs.set(RS.ALPHABLENDENABLE, 1);
    dev.rs.set(RS.SRCBLEND, 5);  // SRCALPHA
    dev.rs.set(RS.DESTBLEND, 6); // INVSRCALPHA
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG2);
    dev.tss[0].set(TSS.COLORARG2, TA.DIFFUSE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG2);
    dev.tss[0].set(TSS.ALPHAARG2, TA.DIFFUSE);

    soft.clear(0, null, 1, 0xff000000, 1.0, 0);
    // Two CW triangles sharing diagonal (10,10)-(50,50) with 50% alpha white (expected blended RGB = ~128)
    const col = 0x80ffffff;
    const verts = makeRhwVerts([
      { x: 10, y: 10, col }, { x: 50, y: 10, col }, { x: 50, y: 50, col },
      { x: 10, y: 10, col }, { x: 50, y: 50, col }, { x: 10, y: 50, col },
    ]);
    soft.drawPrimitiveUP(4, 2, verts, 28);
    soft.present();

    const { px, w } = soft.readBackBufferTopDown();
    // Every pixel strictly inside [10..49] x [10..49] must be drawn ONCE (~128), never 0 (crack) or ~192 (double blend)!
    for (let y = 10; y < 50; y++) {
      for (let x = 10; x < 50; x++) {
        const r = px[(y * w + x) * 4];
        assert.ok(r >= 126 && r <= 130, `pixel (${x},${y}) = ${r}, expected ~128 (crack or overdraw on shared edge)`);
      }
    }
    // Right/bottom edge (x=50 or y=50) must NOT be drawn under D3D top-left rule
    assert.equal(px[(25 * w + 50) * 4], 0, 'right edge x=50 must be excluded by top-left rule');
    assert.equal(px[(50 * w + 25) * 4], 0, 'bottom edge y=50 must be excluded by top-left rule');
  } finally {
    backend.destroy();
  }
});

test('Texture sampling precision: bilinear, wrap-edge padding, trilinear, and sRGB within +-2/255 of float64', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);

    // 8x8 mip0 + 4x4 mip1 + 2x2 mip2 + 1x1 mip3 with high-contrast pattern across wrap seams
    const mkMip = (s, bias) => {
      const rgba = new Uint8Array(s * s * 4);
      for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
        const i = (y * s + x) * 4;
        rgba[i] = ((x * 37 + y * 53 + bias) & 255);
        rgba[i + 1] = ((x * 91 + y * 19 + bias) & 255);
        rgba[i + 2] = ((x * 17 + y * 83 + bias) & 255);
        rgba[i + 3] = 255;
      }
      return { w: s, h: s, rgba };
    };
    const mips = [mkMip(8, 0), mkMip(4, 60), mkMip(2, 120), mkMip(1, 180)];
    const { ptr: texPtr } = makeTexture2D(mem, dev, mips);

    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1);
    dev.rs.set(RS.ZENABLE, 0);
    dev.rs.set(RS.ALPHABLENDENABLE, 0);
    dev.textures[0] = texPtr;
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1);
    dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG1);
    dev.tss[0].set(TSS.ALPHAARG1, TA.TEXTURE);
    dev.samplers[0].set(1, 1); // ADDRESSU = WRAP
    dev.samplers[0].set(2, 1); // ADDRESSV = WRAP
    dev.samplers[0].set(5, 2); // MAGFILTER = LINEAR
    dev.samplers[0].set(6, 2); // MINFILTER = LINEAR
    dev.samplers[0].set(7, 2); // MIPFILTER = LINEAR (trilinear!)

    // Draw fullscreen quad spanning u in [-0.25 .. 1.75], v in [-0.25 .. 1.75] (crosses wrap seams 0 & 1!)
    // du/dx = 2/64 = 1/32 -> texels/px = 8/32 = 0.25 -> lod < 0 -> mip 0 bilinear
    const quad = (u0, v0, u1, v1) => makeRhwVerts([
      { x: 0, y: 0, u: u0, v: v0 }, { x: 64, y: 0, u: u1, v: v0 }, { x: 64, y: 64, u: u1, v: v1 },
      { x: 0, y: 0, u: u0, v: v0 }, { x: 64, y: 64, u: u1, v: v1 }, { x: 0, y: 64, u: u0, v: v1 },
    ]);

    soft.clear(0, null, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quad(-0.25, -0.25, 1.75, 1.75), 28);
    soft.present();
    const { px } = soft.readBackBufferTopDown();

    const refBilin = (mip, u, v) => {
      const fx = u * mip.w - 0.5, fy = v * mip.h - 0.5;
      const ix0 = Math.floor(fx), iy0 = Math.floor(fy);
      const tx = fx - ix0, ty = fy - iy0;
      const at = (x, y, c) => mip.rgba[((((y % mip.h) + mip.h) % mip.h) * mip.w + (((x % mip.w) + mip.w) % mip.w)) * 4 + c];
      return [0, 1, 2].map((c) => {
        const top = at(ix0, iy0, c) * (1 - tx) + at(ix0 + 1, iy0, c) * tx;
        const bot = at(ix0, iy0 + 1, c) * (1 - tx) + at(ix0 + 1, iy0 + 1, c) * tx;
        return Math.round(top * (1 - ty) + bot * ty);
      });
    };

    let maxErr = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const u = -0.25 + (x / 64) * 2.0, v = -0.25 + (y / 64) * 2.0;
      const ref = refBilin(mips[0], u, v);
      const o = (y * 64 + x) * 4;
      for (let c = 0; c < 3; c++) maxErr = Math.max(maxErr, Math.abs(px[o + c] - ref[c]));
    }
    assert.ok(maxErr <= 2, `bilinear wrap maxErr=${maxErr} > 2`);

    // Now test trilinear (lod = 0.5 -> du/dx * 8 = sqrt(2) -> u span = 64 * sqrt(2) / 8 = 11.3137)
    const span = 64 * Math.SQRT2 / 8;
    soft.clear(0, null, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quad(0, 0, span, span), 28);
    soft.present();
    const triPx = soft.readBackBufferTopDown().px;
    let maxTriErr = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const u = (x / 64) * span, v = (y / 64) * span;
      const r0 = refBilin(mips[0], u, v), r1 = refBilin(mips[1], u, v);
      const o = (y * 64 + x) * 4;
      for (let c = 0; c < 3; c++) {
        const ref = Math.round(r0[c] * 0.5 + r1[c] * 0.5);
        maxTriErr = Math.max(maxTriErr, Math.abs(triPx[o + c] - ref));
      }
    }
    assert.ok(maxTriErr <= 2, `trilinear wrap maxErr=${maxTriErr} > 2`);

    // Test sRGB read + sRGB write roundtrip (identity within +-2/255!)
    dev.samplers[0].set(11, 1); // SRGBTEXTURE = 1
    dev.rs.set(194, 1);         // SRGBWRITEENABLE = 1
    dev.stateVersion++;
    soft.clear(0, null, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quad(-0.25, -0.25, 1.75, 1.75), 28);
    soft.present();
    const srgbPx = soft.readBackBufferTopDown().px;
    let maxSrgbErr = 0;
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const u = -0.25 + (x / 64) * 2.0, v = -0.25 + (y / 64) * 2.0;
      const ref = refBilin(mips[0], u, v);
      const o = (y * 64 + x) * 4;
      for (let c = 0; c < 3; c++) maxSrgbErr = Math.max(maxSrgbErr, Math.abs(srgbPx[o + c] - ref[c]));
    }
    assert.ok(maxSrgbErr <= 2, `sRGB roundtrip maxErr=${maxSrgbErr} > 2`);
  } finally {
    backend.destroy();
  }
});

test('Hi-Z + Stencil shadow volume fast path (stCanHiZ with non-ALWAYS stFunc)', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG2);
    dev.tss[0].set(TSS.COLORARG2, TA.DIFFUSE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG2);
    dev.tss[0].set(TSS.ALPHAARG2, TA.DIFFUSE);

    // Clear color=black, depth=1.0, stencil=1
    soft.clear(0, null, 7, 0xff000000, 1.0, 1);

    // 1. Draw occluder on left half [0..32) at z = 0.5
    dev.rs.set(RS.ZENABLE, 1); dev.rs.set(RS.ZWRITEENABLE, 1); dev.rs.set(RS.ZFUNC, 4); // LESSEQUAL
    dev.rs.set(RS.STENCILENABLE, 0);
    const rect = (x0, y0, x1, y1, z, col) => makeRhwVerts([
      { x: x0, y: y0, z, col }, { x: x1, y: y0, z, col }, { x: x1, y: y1, z, col },
      { x: x0, y: y0, z, col }, { x: x1, y: y1, z, col }, { x: x0, y: y1, z, col },
    ]);
    soft.drawPrimitiveUP(4, 2, rect(0, 0, 32, 64, 0.5, 0xff202020), 28);

    // 2. Shadow volume pass matching BFME1 p19: colorMask=0, zWrite=0, stFunc=GREATER(5) ref=2, sFail=KEEP(1), zFail=KEEP(1), zPass=INCR(7)
    // Stencil is 1 -> ref(2) > 1 is TRUE! Left half (z=0.7 > 0.5) FAILS Z -> stays 1! Right half (z=0.7 <= 1.0) PASSES Z -> becomes 2!
    dev.rs.set(RS.COLORWRITEENABLE, 0);
    dev.rs.set(RS.ZWRITEENABLE, 0);
    dev.rs.set(RS.STENCILENABLE, 1);
    dev.rs.set(RS.STENCILFUNC, 5); // GREATER: ref > stencil
    dev.rs.set(RS.STENCILREF, 2);
    dev.rs.set(RS.STENCILFAIL, 1);  // KEEP
    dev.rs.set(RS.STENCILZFAIL, 1); // KEEP
    dev.rs.set(RS.STENCILPASS, 7);  // INCR
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, rect(0, 0, 64, 64, 0.7, 0xffffffff), 28);

    // 3. Draw green fullscreen quad where stencil == 2
    dev.rs.set(RS.COLORWRITEENABLE, 15);
    dev.rs.set(RS.ZENABLE, 0);
    dev.rs.set(RS.STENCILFUNC, 3); // EQUAL
    dev.rs.set(RS.STENCILREF, 2);
    dev.rs.set(RS.STENCILPASS, 1); // KEEP
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, rect(0, 0, 64, 64, 0.1, 0xff00ff00), 28);
    soft.present();

    const { px } = soft.readBackBufferTopDown();
    // Left half (x=16, y=32): Z failed -> stencil stayed 1 -> occluder gray (32,32,32)
    assert.equal(px[(32 * 64 + 16) * 4 + 1], 32, 'Z-occluded left half must not increment stencil');
    // Right half (x=48, y=32): Z passed -> stencil became 2 -> green (0,255,0)
    assert.equal(px[(32 * 64 + 48) * 4 + 1], 255, 'Z-passed right half must increment stencil to 2');
  } finally {
    backend.destroy();
  }
});

test('R32F shadow map render target + SM 2.0 sample + async pass bit-exactness + reset & StretchRect', async () => {
  const mem = new GuestMemory({ shared: true });
  const runOnce = async (asyncPass, threads) => {
    globalThis.ORTHROS_SOFT_ASYNC_PASS = asyncPass;
    const backend = await createSoftBackend(null, () => {}, null, { threads });
    try {
      const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
      const soft = backend.createDevice(dev);

      // Create 32x32 R32F shadow map texture (D3DUSAGE_RENDERTARGET = 1)
      const { tex: smTex, ptr: smPtr } = makeTexture2D(mem, dev, [{ w: 32, h: 32, rgba: null }], { fmt: FMT.R32F, usage: 1 });
      const smSurf = smTex.levels[0];

      // Pass 1: Render constant 0.75 into R32F shadow map using ps_2_0 `mov oC0, c0`
      // ps_2_0 tokens: version=0xffff0200, mov(1) oC0(0x800f0800) c0(0xa0e40000), end(0xffff)
      const psWrite = new Uint32Array([0xffff0200, 0x02000001, 0x800f0800, 0xa0e40000, 0x0000ffff]);
      dev.renderTarget = smSurf;
      dev.depthTarget = null;
      dev.viewport = { x: 0, y: 0, w: 32, h: 32, minZ: 0, maxZ: 1 };
      dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
      dev.rs.set(RS.CULLMODE, 1);
      dev.rs.set(RS.ZENABLE, 0);
      dev.psObj = { code: psWrite };
      dev.psConst[0] = 0.75; dev.psConst[1] = 0; dev.psConst[2] = 0; dev.psConst[3] = 1;
      dev.stateVersion++;
      soft.clear(0, null, 1, 0xff000000, 1.0, 0);
      const q32 = makeRhwVerts([
        { x: 0, y: 0 }, { x: 32, y: 0 }, { x: 32, y: 32 },
        { x: 0, y: 0 }, { x: 32, y: 32 }, { x: 0, y: 32 },
      ]);
      soft.drawPrimitiveUP(4, 2, q32, 28);

      // Pass 2: Sample R32F shadow map on backbuffer with ps_2_0 `dcl t0; dcl_2d s0; texld r0, t0, s0; mov oC0, r0`
      const psSample = new Uint32Array([
        0xffff0200,
        0x0200001f, 0x80000000, 0x900f0000, // dcl t0.xyzw
        0x0200001f, 0x90000000, 0xa00f0800, // dcl_2d s0
        0x03000042, 0x800f0000, 0xb0e40000, 0xa0e40800, // texld r0, t0, s0
        0x02000001, 0x800f0800, 0x80e40000, // mov oC0, r0
        0x0000ffff,
      ]);
      dev.renderTarget = dev.backBuffers[0];
      dev.viewport = { x: 0, y: 0, w: 64, h: 64, minZ: 0, maxZ: 1 };
      dev.psObj = { code: psSample };
      dev.textures[0] = smPtr;
      dev.samplers[0].set(1, 3); // CLAMP
      dev.samplers[0].set(2, 3); // CLAMP
      dev.stateVersion++;
      soft.clear(0, null, 1, 0xff000000, 1.0, 0);
      const q64 = makeRhwVerts([
        { x: 0, y: 0, u: 0, v: 0 }, { x: 64, y: 0, u: 1, v: 0 }, { x: 64, y: 64, u: 1, v: 1 },
        { x: 0, y: 0, u: 0, v: 0 }, { x: 64, y: 64, u: 1, v: 1 }, { x: 0, y: 64, u: 0, v: 1 },
      ]);
      soft.drawPrimitiveUP(4, 2, q64, 28);
      soft.present();
      const out = new Uint8Array(soft.readBackBufferTopDown().px);

      // Verify StretchRect + Reset to new resolution (48x32)
      const dstSurf = dev.makeSurf(32, 32, FMT.A8R8G8B8, 1);
      soft.stretchRect(dev.backBuffers[0], null, dstSurf, null, 2);
      const bb2 = dev.makeSurf(48, 32, FMT.A8R8G8B8, 1);
      dev.pp = { width: 48, height: 32, swap: 1 };
      dev.backBuffers = [bb2]; dev.renderTarget = bb2;
      soft.reset(dev);
      soft.clear(0, null, 1, 0xff112233, 1.0, 0);
      soft.present();
      const afterReset = soft.readBackBufferTopDown();
      assert.equal(afterReset.w, 48); assert.equal(afterReset.h, 32);
      assert.equal(afterReset.px[0], 0x11); assert.equal(afterReset.px[1], 0x22); assert.equal(afterReset.px[2], 0x33);
      return out;
    } finally {
      backend.destroy();
    }
  };

  const syncPx = await runOnce(0, 1);
  const asyncPx = await runOnce(1, 3);
  // R channel must be ~0.75 * 255 = 191, G/B = 255 (R32F expands to (r,1,1,1))
  assert.ok(Math.abs(syncPx[0] - 191) <= 1, `R32F sampled R=${syncPx[0]}, expected 191`);
  assert.equal(syncPx[1], 255);
  assert.deepEqual(asyncPx, syncPx, '3-thread async pass must be bit-for-bit identical to 1-thread sync');
});

test('Anisotropic + trilinear sampling & Q15 ps_1_1 intSM (co-issue + sunk cnd texld)', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);

    // 1. Anisotropic (8x) + trilinear texture with constant color across all mips:
    // guards against aniso+trilinear accumulator clobbering (must stay exact constant color!)
    const solidMip = (s, r, g, b) => {
      const rgba = new Uint8Array(s * s * 4);
      for (let i = 0; i < s * s; i++) { rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = 255; }
      return { w: s, h: s, rgba };
    };
    const { ptr: anisoPtr } = makeTexture2D(mem, dev, [
      solidMip(16, 180, 120, 60), solidMip(8, 180, 120, 60), solidMip(4, 180, 120, 60), solidMip(2, 180, 120, 60), solidMip(1, 180, 120, 60),
    ]);
    const { ptr: greenPtr } = makeTexture2D(mem, dev, [solidMip(4, 20, 220, 40)]);
    const { ptr: bluePtr } = makeTexture2D(mem, dev, [solidMip(4, 30, 50, 230)]);

    // Steeply foreshortened U (du/dx * 16 = 4.0) vs V (dv/dy * 16 = 0.5) -> triggers anisoN > 1 + trilinear!
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0); dev.rs.set(RS.ALPHABLENDENABLE, 0);
    dev.textures[0] = anisoPtr;
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
    dev.samplers[0].set(1, 1); dev.samplers[0].set(2, 1);
    dev.samplers[0].set(5, 3); dev.samplers[0].set(6, 3); dev.samplers[0].set(7, 2); // ANISOTROPIC + LINEAR mip
    dev.samplers[0].set(10, 8); // MAXANISOTROPY = 8
    dev.stateVersion++;

    const anisoQuad = makeRhwVerts([
      { x: 0, y: 0, u: 0, v: 0 }, { x: 64, y: 0, u: 16, v: 0 }, { x: 64, y: 64, u: 16, v: 2 },
      { x: 0, y: 0, u: 0, v: 0 }, { x: 64, y: 64, u: 16, v: 2 }, { x: 0, y: 64, u: 0, v: 2 },
    ]);
    soft.clear(0, null, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, anisoQuad, 28);
    soft.present();
    const aPx = soft.readBackBufferTopDown().px;
    const mid = (32 * 64 + 32) * 4;
    assert.ok(Math.abs(aPx[mid] - 180) <= 2 && Math.abs(aPx[mid + 1] - 120) <= 2 && Math.abs(aPx[mid + 2] - 60) <= 2,
      `aniso+trilinear solid color corrupted: got [${aPx[mid]},${aPx[mid + 1]},${aPx[mid + 2]}], expected [180,120,60]`);

    // 2. Q15 ps_1_1 intSM with cnd sunk texld:
    //   ps_1_1; tex t0; tex t1; mov r0.a, v0.a; cnd r0.rgb, r0.a, t0, t1
    // Left half has v0.a = 0.8 (> 0.5 -> picks t0 = green), right half has v0.a = 0.2 (<= 0.5 -> picks t1 = blue)
    const ps11 = new Uint32Array([
      0xffff0101,
      0x00000042, 0xb00f0000,                                     // tex t0
      0x00000042, 0xb00f0001,                                     // tex t1
      0x00000001, 0x80080000, 0x90ff0000,                         // mov r0.a, v0.a
      0x00000050, 0x80070000, 0x80ff0000, 0xb0e40000, 0xb0e40001, // cnd r0.rgb, r0.a, t0, t1
      0x0000ffff,
    ]);
    dev.psObj = { code: ps11 };
    dev.textures[0] = greenPtr;
    dev.textures[1] = bluePtr;
    dev.samplers[0].set(5, 2); dev.samplers[0].set(6, 2); dev.samplers[0].set(7, 0); dev.samplers[0].set(10, 1);
    dev.samplers[1].set(5, 2); dev.samplers[1].set(6, 2); dev.samplers[1].set(7, 0); dev.samplers[1].set(10, 1);
    dev.stateVersion++;
    const splitVerts = makeRhwVerts([
      { x: 0, y: 0, col: 0xccffffff }, { x: 32, y: 0, col: 0xccffffff }, { x: 32, y: 64, col: 0xccffffff },
      { x: 0, y: 0, col: 0xccffffff }, { x: 32, y: 64, col: 0xccffffff }, { x: 0, y: 64, col: 0xccffffff },
      { x: 32, y: 0, col: 0x33ffffff }, { x: 64, y: 0, col: 0x33ffffff }, { x: 64, y: 64, col: 0x33ffffff },
      { x: 32, y: 0, col: 0x33ffffff }, { x: 64, y: 64, col: 0x33ffffff }, { x: 32, y: 64, col: 0x33ffffff },
    ]);
    soft.clear(0, null, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 4, splitVerts, 28);
    soft.present();
    const sPx = soft.readBackBufferTopDown().px;
    const pL = (32 * 64 + 16) * 4, pR = (32 * 64 + 48) * 4;
    assert.ok(Math.abs(sPx[pL] - 20) <= 2 && Math.abs(sPx[pL + 1] - 220) <= 2 && Math.abs(sPx[pL + 2] - 40) <= 2,
      `ps_1_1 cnd true branch wrong: got [${sPx[pL]},${sPx[pL + 1]},${sPx[pL + 2]}]`);
    assert.ok(Math.abs(sPx[pR] - 30) <= 2 && Math.abs(sPx[pR + 1] - 50) <= 2 && Math.abs(sPx[pR + 2] - 230) <= 2,
      `ps_1_1 cnd false branch wrong: got [${sPx[pR]},${sPx[pR + 1]},${sPx[pR + 2]}]`);
  } finally {
    backend.destroy();
  }
});

test('render-worker backend selection: ORTHROS_SOFT_RENDER=1, no WebGL2, software GPU, and WebGL2 fallback', async () => {
  const { Worker, MessageChannel } = await import('node:worker_threads');
  const { CTL, CTL_WORDS, ACK_SLOTS } = await import('../src/gfx/cmd-ring.js');
  const workerUrl = new URL('../src/gfx/render-worker.js', import.meta.url).href;
  const fakeGlUrl = new URL('./fake-gl.js', import.meta.url).href;

  const probe = (scenario, globals = {}) => new Promise((resolve, reject) => {
    const code = `
      import { parentPort, workerData } from 'node:worker_threads';
      import { fakeGl } from ${JSON.stringify(fakeGlUrl)};
      let webglTries = 0, ctx2dTries = 0;
      globalThis.ImageData = class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } };
      globalThis.OffscreenCanvas = class {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext(kind) {
          if (kind === '2d') { ctx2dTries++; return { putImageData() {} }; }
          if (kind === 'webgl2') {
            webglTries++;
            if (workerData.scenario === 'no-webgl') return null;
            const G = fakeGl(this.width, this.height);
            if (workerData.scenario === 'swiftshader') {
              const orig = G.gl.getParameter.bind(G.gl);
              G.gl.getParameter = (p) => (p === G.gl.RENDERER || p === 0x9246) ? 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' : orig(p);
            }
            return G.gl;
          }
          return null;
        }
        transferToImageBitmap() { return new ArrayBuffer(8); }
        addEventListener() {}
      };
      globalThis.self = { postMessage: (m) => { if (m?.type === 'ready' || m?.type === 'failed') parentPort.postMessage({ ...m, webglTries, ctx2dTries }); } };
      parentPort.on('message', (m) => self.onmessage?.({ data: m }));
      await import(${JSON.stringify(workerUrl)});
      parentPort.postMessage({ type: 'loaded' });
    `;
    const w = new Worker(code, { eval: true, workerData: { scenario } });
    const ch = new MessageChannel();
    const ctl = new SharedArrayBuffer(CTL_WORDS * 4);
    const ring = new SharedArrayBuffer(4096);
    const ack = new SharedArrayBuffer(ACK_SLOTS * 4);
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    w.on('error', reject);
    w.on('message', (m) => {
      if (m.type === 'loaded') {
        w.postMessage({ type: 'init', memory: mem, ring, ctl, ack, port: ch.port2, opts: { width: 64, height: 64, globals: { ORTHROS_SOFT_THREADS: 1, ...globals } } }, [ch.port2]);
      } else if (m.type === 'ready' || m.type === 'failed') {
        Atomics.store(new Int32Array(ctl), CTL.READY, -1);
        w.terminate().then(() => { ch.port1.close(); resolve(m); });
      }
    });
  });

  // 1. Forced soft (ORTHROS_SOFT_RENDER=1): zero WebGL2 attempts!
  const forced = await probe('swiftshader', { ORTHROS_SOFT_RENDER: 1 });
  assert.equal(forced.type, 'ready');
  assert.match(forced.renderer, /^Orthros Soft/);
  assert.equal(forced.webglTries, 0, 'forced soft must not touch WebGL2');

  // 2. Absent WebGL2: auto-selects software backend!
  const noGl = await probe('no-webgl');
  assert.equal(noGl.type, 'ready');
  assert.match(noGl.renderer, /^Orthros Soft/);

  // 3. Software GPU (SwiftShader): auto-selects software backend!
  const sw = await probe('swiftshader');
  assert.equal(sw.type, 'ready');
  assert.match(sw.renderer, /^Orthros Soft/);

  // 4. Explicit WebGL2 fallback (ORTHROS_SOFT_RENDER=0 on SwiftShader): stays on WebGL2!
  const fb = await probe('swiftshader', { ORTHROS_SOFT_RENDER: 0 });
  assert.equal(fb.type, 'ready');
  assert.match(fb.renderer, /SwiftShader/);
  assert.equal(fb.ctx2dTries, 0, 'WebGL fallback must not create 2D soft backend');
});

test('Review #1 & #2: depth/stencil survive target switch and smaller depth buffer never corrupts neighbor memory', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);
    const bb = dev.backBuffers[0];
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1);
    dev.rs.set(RS.ZENABLE, 1);
    dev.rs.set(RS.ZWRITEENABLE, 1);
    dev.rs.set(RS.ZFUNC, 4); // LESSEQUAL
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1);
    dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);

    // #1: Write z=0.2 (red) and stencil=5 into backBuffer, switch to another RT, switch back, draw z=0.8 (blue) -> must stay red and pass stencil==5!
    const quad = (z, col) => makeRhwVerts([
      { x: 0, y: 0, z, col }, { x: 64, y: 0, z, col }, { x: 64, y: 64, z, col },
      { x: 0, y: 0, z, col }, { x: 64, y: 64, z, col }, { x: 0, y: 64, z, col },
    ]);
    soft.clear(0, 0, 7, 0xff000000, 1.0, 0);
    dev.rs.set(RS.STENCILENABLE, 1);
    dev.rs.set(RS.STENCILFUNC, 8); // ALWAYS
    dev.rs.set(RS.STENCILREF, 5);
    dev.rs.set(RS.STENCILPASS, 3); // REPLACE
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.2, 0xffff0000), 28);

    // Force pass split by rendering to a separate RT, then returning to backBuffer without clearing depth/stencil
    const rtTex = makeTexture2D(mem, dev, [{ w: 32, h: 32, rgba: null }], { usage: 1 });
    dev.renderTarget = rtTex.tex.levels[0];
    dev.viewport = { x: 0, y: 0, w: 32, h: 32, minZ: 0, maxZ: 1 };
    soft.clear(0, 0, 1, 0xff112233, 1.0, 0);
    dev.renderTarget = bb;
    dev.viewport = { x: 0, y: 0, w: 64, h: 64, minZ: 0, maxZ: 1 };

    // Behind z=0.2 -> must be rejected by persisted depth!
    dev.rs.set(RS.STENCILENABLE, 0);
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.8, 0xff0000ff), 28);
    // In front (z=0.1) with STENCILFUNC=EQUAL, ref=5 -> must pass persisted stencil and paint green!
    dev.rs.set(RS.STENCILENABLE, 1);
    dev.rs.set(RS.STENCILFUNC, 3); // EQUAL
    dev.rs.set(RS.STENCILREF, 5);
    dev.rs.set(RS.STENCILPASS, 1); // KEEP
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.1, 0xff00ff00), 28);
    const { px } = soft.readBackBufferTopDown();
    const o = (32 * 64 + 32) * 4;
    assert.deepEqual([px[o], px[o + 1], px[o + 2]], [0, 255, 0], 'persisted depth & stencil must survive pass split');

    // Also verify depth actually rejected z=0.8 (draw red at 0.2, split, draw blue at 0.8 with no stencil -> stays red!)
    soft.clear(0, 0, 7, 0xff000000, 1.0, 0);
    dev.rs.set(RS.STENCILENABLE, 0);
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.2, 0xffff0000), 28);
    dev.renderTarget = rtTex.tex.levels[0];
    dev.viewport = { x: 0, y: 0, w: 32, h: 32, minZ: 0, maxZ: 1 };
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    dev.renderTarget = bb;
    dev.viewport = { x: 0, y: 0, w: 64, h: 64, minZ: 0, maxZ: 1 };
    soft.drawPrimitiveUP(4, 2, quad(0.8, 0xff0000ff), 28);
    const px2 = soft.readBackBufferTopDown().px;
    assert.deepEqual([px2[o], px2[o + 1], px2[o + 2]], [255, 0, 0], 'persisted depth must reject z=0.8 after pass split');

    // #2: Render to 128x128 RT while bound depth surface is only 32x32, surrounded by sentinel textures -> zero memory corruption!
    const smallDs = dev.makeSurf(32, 32, FMT.D24S8, 2);
    soft.res.ensureDepth(smallDs);
    const sentinelRgba = new Uint8Array(64 * 64 * 4).fill(0x5a);
    const s1 = makeTexture2D(mem, dev, [{ w: 64, h: 64, rgba: sentinelRgba }]);
    const s2 = makeTexture2D(mem, dev, [{ w: 64, h: 64, rgba: sentinelRgba }]);
    const s1Rec = soft.glTexture(s1.tex), s2Rec = soft.glTexture(s2.tex);
    const bigRt = makeTexture2D(mem, dev, [{ w: 128, h: 128, rgba: null }], { usage: 1 });
    dev.renderTarget = bigRt.tex.levels[0];
    dev.depthTarget = smallDs;
    dev.viewport = { x: 0, y: 0, w: 128, h: 128, minZ: 0, maxZ: 1 };
    const bigQ = makeRhwVerts([
      { x: 0, y: 0, z: 0.3, col: 0xffaabbcc }, { x: 128, y: 0, z: 0.3, col: 0xffaabbcc }, { x: 128, y: 128, z: 0.3, col: 0xffaabbcc },
      { x: 0, y: 0, z: 0.3, col: 0xffaabbcc }, { x: 128, y: 128, z: 0.3, col: 0xffaabbcc }, { x: 0, y: 128, z: 0.3, col: 0xffaabbcc },
    ]);
    soft.clear(0, 0, 7, 0xff000000, 1.0, 0xaa);
    soft.drawPrimitiveUP(4, 2, bigQ, 28);
    soft.flushPass(false, true);
    soft.arena.views();
    for (const rec of [s1Rec, s2Rec]) {
      const lv = rec.levels[0], slice = soft.arena.u8.subarray(lv.ptr, lv.ptr + lv.bytes);
      for (let i = 0; i < slice.length; i++) {
        assert.equal(slice[i], 0x5a, `neighbor texture corrupted at byte ${i} when depth < target`);
      }
    }
  } finally {
    backend.destroy();
  }
});

test('Review #3 & #4: Hi-Z updates on ZFUNC=ALWAYS/oDepth and alphaTest/texkill never write stencil on discarded pixels', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1);
    dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG1);
    dev.tss[0].set(TSS.ALPHAARG1, TA.DIFFUSE);

    const quad = (z, col) => makeRhwVerts([
      { x: 0, y: 0, z, col }, { x: 64, y: 0, z, col }, { x: 64, y: 64, z, col },
      { x: 0, y: 0, z, col }, { x: 64, y: 64, z, col }, { x: 0, y: 64, z, col },
    ]);

    // #3: Clear depth to 0.2, overwrite depth to 0.9 using ZFUNC=ALWAYS + ZWRITE=1, then draw z=0.5 with ZFUNC=LESS -> MUST be visible!
    soft.clear(0, 0, 3, 0xff000000, 0.2, 0);
    dev.rs.set(RS.ZENABLE, 1);
    dev.rs.set(RS.ZWRITEENABLE, 1);
    dev.rs.set(RS.ZFUNC, 8); // ALWAYS
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.9, 0xffff0000), 28);
    dev.rs.set(RS.ZFUNC, 2); // LESS
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.5, 0xff00ff00), 28);
    let px = soft.readBackBufferTopDown().px;
    const o = (32 * 64 + 32) * 4;
    assert.deepEqual([px[o], px[o + 1], px[o + 2]], [0, 255, 0], 'Hi-Z must track ZFUNC=ALWAYS depth writes');

    // #4: Alpha-tested draw with alpha=0 (fails alpha test >= 128) + STENCILPASS=REPLACE(7) MUST NOT modify stencil!
    soft.clear(0, 0, 7, 0xff000000, 1.0, 0);
    dev.rs.set(RS.ZENABLE, 1);
    dev.rs.set(RS.ZWRITEENABLE, 0);
    dev.rs.set(RS.ZFUNC, 4); // LESSEQUAL
    dev.rs.set(RS.ALPHATESTENABLE, 1);
    dev.rs.set(RS.ALPHAFUNC, 7); // GREATEREQUAL
    dev.rs.set(RS.ALPHAREF, 128);
    dev.rs.set(RS.STENCILENABLE, 1);
    dev.rs.set(RS.STENCILFUNC, 8); // ALWAYS
    dev.rs.set(RS.STENCILREF, 7);
    dev.rs.set(RS.STENCILPASS, 3); // REPLACE
    dev.stateVersion++;
    // Alpha = 0x00 -> discarded by alpha test!
    soft.drawPrimitiveUP(4, 2, quad(0.5, 0x00ff0000), 28);
    // Now draw green only where stencil == 0 (if alpha-discarded draw wrote 7, screen stays black!)
    dev.rs.set(RS.ALPHATESTENABLE, 0);
    dev.rs.set(RS.STENCILFUNC, 3); // EQUAL
    dev.rs.set(RS.STENCILREF, 0);
    dev.rs.set(RS.STENCILPASS, 1); // KEEP
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad(0.5, 0xff00ff00), 28);
    px = soft.readBackBufferTopDown().px;
    assert.deepEqual([px[o], px[o + 1], px[o + 2]], [0, 255, 0], 'alpha-tested discarded pixels must not write stencil');
  } finally {
    backend.destroy();
  }
});

test('Review #5: OOM never corrupts CTL block, leaks zero bytes on failed texture, and evicts idle textures', async () => {
  const mem = new GuestMemory({ shared: true });
  // Tiny persistent heap (~2 MiB above 33 MiB HEAP_BASE): 560 pages = 35 MiB total
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1, initialPages: 560, maxPages: 560 });
  try {
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = backend.createDevice(dev);
    const A = soft.arena; A.views();
    const ctlBefore = Uint8Array.from(A.u8.subarray(0, 512));

    // 1) Scratch OOM must NOT record holder.len with ptr=0 (which would write into CTL at addr 0!)
    assert.throws(() => soft.ensureScratch(soft.scratchUpVB, 16 * 1024 * 1024), /OOM/);
    assert.equal(soft.scratchUpVB.ptr, 0, 'failed ensureScratch must keep ptr=0');
    assert.equal(soft.scratchUpVB.len, 0, 'failed ensureScratch must keep len=0');
    // Subsequent small drawPrimitiveUP must still allocate valid non-zero scratch and not touch CTL!
    const q = makeRhwVerts([{ x: 0, y: 0, col: 0xffff0000 }, { x: 32, y: 0, col: 0xffff0000 }, { x: 32, y: 32, col: 0xffff0000 }]);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 1, q, 28);
    assert.ok(soft.scratchUpVB.ptr >= 33 * 1024 * 1024, 'scratchUpVB must be in persistent heap, never at addr 0');
    assert.deepEqual(A.u8.subarray(0, 256), ctlBefore.subarray(0, 256), 'CTL block must be untouched after OOM');

    // 2) Failed huge texture allocation must leak 0 bytes
    const allocBefore = A.allocBytes;
    const hugeLevels = [{ w: 1024, h: 1024, rgba: null }]; // 4 MiB > 2 MiB heap
    const hugeTex = makeTexture2D(mem, dev, hugeLevels);
    assert.throws(() => soft.glTexture(hugeTex.tex), /OOM/);
    assert.equal(A.allocBytes, allocBefore, 'failed texture allocation must free partial allocations (0 byte leak)');

    // 3) Evict idle non-RT textures when heap fills up so new textures still succeed!
    const rgba256 = new Uint8Array(256 * 256 * 4).fill(0x80);
    const texList = [];
    for (let i = 0; i < 10; i++) {
      const t = makeTexture2D(mem, dev, [{ w: 256, h: 256, rgba: rgba256 }]);
      soft.glTexture(t.tex); // each ~260 KiB -> 10 textures = 2.6 MiB > 2 MiB heap -> requires LRU eviction!
      texList.push(t.tex);
    }
    // Re-binding the oldest evicted texture must transparently re-upload it!
    const reup = soft.glTexture(texList[0]);
    assert.ok(reup && reup.levels[0].ptr >= 33 * 1024 * 1024);
  } finally {
    backend.destroy();
  }
});

test('Review #6: dead helper worker never hangs syncModules or waitPass and falls back cleanly', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 2 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);
    backend.pool.waitTimeoutMs = 500;
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1);
    dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);
    const quad = makeRhwVerts([
      { x: 0, y: 0, col: 0xff00ff00 }, { x: 64, y: 0, col: 0xff00ff00 }, { x: 64, y: 64, col: 0xff00ff00 },
      { x: 0, y: 0, col: 0xff00ff00 }, { x: 64, y: 64, col: 0xff00ff00 }, { x: 0, y: 64, col: 0xff00ff00 },
    ]);
    // Kill the helper worker abruptly!
    assert.equal(backend.pool.helpers.length, 1);
    await backend.pool.helpers[0].terminate();
    // Must complete promptly without hanging (syncModules + dispatchPass!) and render green!
    const t0 = performance.now();
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quad, 28);
    const { px } = soft.readBackBufferTopDown();
    assert.ok(performance.now() - t0 < 2000, 'render must not hang when helper dies');
    const o = (32 * 64 + 32) * 4;
    assert.deepEqual([px[o], px[o + 1], px[o + 2]], [0, 255, 0], 'fallback render after helper death must produce exact image');
  } finally {
    backend.destroy();
  }
});

test('Review #7: two SoftDevices sharing one backend do not corrupt each other and finish() flushes both', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const devA = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const devB = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const softA = backend.createDevice(devA);
    const softB = backend.createDevice(devB);
    for (const d of [devA, devB]) {
      d.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
      d.rs.set(RS.CULLMODE, 1); d.rs.set(RS.ZENABLE, 0);
      d.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); d.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);
    }
    const q = (col) => makeRhwVerts([
      { x: 0, y: 0, col }, { x: 64, y: 0, col }, { x: 64, y: 64, col },
      { x: 0, y: 0, col }, { x: 64, y: 64, col }, { x: 0, y: 64, col },
    ]);
    // Open pass on A (red), switch to B (blue) without flushing A, draw more on A (not overwriting), then backend.finish()
    softA.clear(0, 0, 1, 0xff000000, 1.0, 0);
    softA.drawPrimitiveUP(4, 2, q(0xffff0000), 28);
    softB.clear(0, 0, 1, 0xff000000, 1.0, 0);
    softB.drawPrimitiveUP(4, 2, q(0xff0000ff), 28);
    // Re-open pass on A (draw tiny corner), leaving A open while backend.device is B, then call backend.finish()!
    softA.drawPrimitiveUP(4, 1, makeRhwVerts([{ x: 0, y: 0, col: 0xff00ff00 }, { x: 8, y: 0, col: 0xff00ff00 }, { x: 0, y: 8, col: 0xff00ff00 }]), 28);
    backend.finish();
    assert.equal(softA.pass.open, false, 'backend.finish() must flush devA too');
    assert.equal(softB.pass.open, false, 'backend.finish() must flush devB');
    const pxA = softA.res.readTargetRgba8(softA.res.targets.get(devA.backBuffers[0].id));
    const pxB = softB.res.readTargetRgba8(softB.res.targets.get(devB.backBuffers[0].id));
    const o = (32 * 64 + 32) * 4;
    assert.deepEqual([pxA[o], pxA[o + 1], pxA[o + 2]], [255, 0, 0], 'devA must stay red');
    assert.deepEqual([pxA[0], pxA[1], pxA[2]], [0, 255, 0], 'devA corner draw must be flushed by backend.finish()');
    assert.deepEqual([pxB[o], pxB[o + 1], pxB[o + 2]], [0, 0, 255], 'devB must stay blue');
  } finally {
    backend.destroy();
  }
});

test('Review #8: float 2D linear filtering, cube bilinear+mips, and volume CLAMP/trilinear/DXT1/G16R16', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = backend.createDevice(dev);
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    // SM 2.0 PS: ps_2_0; dcl t0.xyz; dcl_2d s0; texld r0, t0, s0; mov oC0, r0; end
    const ps2d = new Uint32Array([0xffff0200, 0x0200001f, 0x80000000, 0x90070000, 0x0200001f, 0x90000000, 0xa00f0800, 0x03000042, 0x800f0000, 0xb0e40000, 0xa0e40800, 0x02000001, 0x800f0800, 0x80e40000, 0x0000ffff]);
    // SM 2.0 PS: dcl_cube s0 (0x98000000) vs dcl_volume s0 (0xa0000000)
    const psCube = new Uint32Array([0xffff0200, 0x0200001f, 0x80000000, 0x90070000, 0x0200001f, 0x98000000, 0xa00f0800, 0x03000042, 0x800f0000, 0xb0e40000, 0xa0e40800, 0x02000001, 0x800f0800, 0x80e40000, 0x0000ffff]);
    const psVol = new Uint32Array([0xffff0200, 0x0200001f, 0x80000000, 0x90070000, 0x0200001f, 0xa0000000, 0xa00f0800, 0x03000042, 0x800f0000, 0xb0e40000, 0xa0e40800, 0x02000001, 0x800f0800, 0x80e40000, 0x0000ffff]);

    // 1) Float 2D texture (R32F 2x1: [0.0, 1.0]) with LINEAR filter sampled at u=0.5 -> ~0.5 (128/255)
    const fAddr = allocMem(mem, 8);
    new DataView(mem.u8.buffer, mem.u8.byteOffset + fAddr, 8).setFloat32(0, 0.0, true);
    new DataView(mem.u8.buffer, mem.u8.byteOffset + fAddr, 8).setFloat32(4, 1.0, true);
    const r32Lv = { id: 8801, width: 2, height: 1, fmt: FMT.R32F, usage: 0, pitch: 8, bytes: 8, mem: fAddr, dirty: true, uploaded: false, level: 0, owner: null };
    const r32Tex = { fmt: FMT.R32F, usage: 0, levels: [r32Lv], levelsClean: false };
    r32Lv.owner = r32Tex;
    const r32Ptr = dev.regCom(r32Tex);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.psObj = { code: ps2d };
    dev.textures[0] = r32Ptr;
    dev.samplers[0].set(1, 3); dev.samplers[0].set(2, 3); // CLAMP
    dev.samplers[0].set(5, 2); dev.samplers[0].set(6, 2); dev.samplers[0].set(7, 0); // LINEAR
    dev.stateVersion++; dev.programVersion++;
    const quadUv = (u0, v0, u1, v1) => makeRhwVerts([
      { x: 0, y: 0, u: u0, v: v0 }, { x: 32, y: 0, u: u1, v: v0 }, { x: 32, y: 32, u: u1, v: v1 },
      { x: 0, y: 0, u: u0, v: v0 }, { x: 32, y: 32, u: u1, v: v1 }, { x: 0, y: 32, u: u0, v: v1 },
    ]);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quadUv(0.5, 0.5, 0.5, 0.5), 28);
    let px = soft.readBackBufferTopDown().px;
    const mid = (16 * 32 + 16) * 4;
    assert.ok(Math.abs(px[mid] - 128) <= 2, `R32F bilinear at u=0.5 should be ~128, got ${px[mid]}`);

    // 2) Cube map: mip0 2x2 (left=0, right=200), mip1 1x1 (solid 60); bilinear at center of +Z face -> ~100
    const mkCubeFace = (w, fillFn, idBase) => {
      const addr = allocMem(mem, w * w * 4);
      for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
        const c = fillFn(x, y);
        const o = addr + (y * w + x) * 4;
        mem.u8[o] = c; mem.u8[o + 1] = c; mem.u8[o + 2] = c; mem.u8[o + 3] = 255;
      }
      return { id: idBase, width: w, height: w, fmt: FMT.A8R8G8B8, usage: 0, pitch: w * 4, bytes: w * w * 4, mem: addr, dirty: true, uploaded: false };
    };
    const faces = Array.from({ length: 6 }, (_, f) => [
      mkCubeFace(2, (x) => (x === 0 ? 0 : 200), 8810 + f * 2),
      mkCubeFace(1, () => 60, 8811 + f * 2),
    ]);
    const cubeTex = { fmt: FMT.A8R8G8B8, usage: 0, faces, levelsClean: false };
    const cubePtr = dev.regCom(cubeTex);
    // XYZRHW | DIFFUSE | TEX1 (3-float texcoord: FVF_TEXCOORDSIZE3(0) = 0x10000) -> 32 bytes/vert
    const mkVerts3D = (u, v, w) => {
      const b = new ArrayBuffer(6 * 32), dv = new DataView(b);
      const pts = [[0, 0], [32, 0], [32, 32], [0, 0], [32, 32], [0, 32]];
      pts.forEach(([x, y], i) => {
        const o = i * 32;
        dv.setFloat32(o, x, true); dv.setFloat32(o + 4, y, true); dv.setFloat32(o + 8, 0.5, true); dv.setFloat32(o + 12, 1.0, true);
        dv.setUint32(o + 16, 0xffffffff, true);
        dv.setFloat32(o + 20, u, true); dv.setFloat32(o + 24, v, true); dv.setFloat32(o + 28, w, true);
      });
      return new Uint8Array(b);
    };
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1 | 0x10000;
    dev.psObj = { code: psCube };
    dev.textures[0] = cubePtr;
    dev.samplers[0].set(5, 2); dev.samplers[0].set(6, 2); dev.samplers[0].set(7, 2);
    dev.samplers[0].set(8, 0); // LOD bias 0
    dev.stateVersion++; dev.programVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    // Direction (0, 0, 1) -> center of +Z face (u=0.5, v=0.5) -> bilinear average of 0 and 200 = 100!
    soft.drawPrimitiveUP(4, 2, mkVerts3D(0, 0, 1), 32);
    px = soft.readBackBufferTopDown().px;
    assert.ok(Math.abs(px[mid] - 100) <= 2, `Cube bilinear at face center should be ~100, got ${px[mid]}`);
    // With minified UV gradient across face (du/dx * w0 >= 2 -> lod >= 1) -> selects mip1 (solid 60)!
    const bMin = new ArrayBuffer(6 * 32), dvMin = new DataView(bMin);
    const ptsMin = [[0, 0, -1, -1], [1, 0, 1, -1], [1, 1, 1, 1], [0, 0, -1, -1], [1, 1, 1, 1], [0, 1, -1, 1]];
    ptsMin.forEach(([x, y, ux, uy], i) => {
      const o = i * 32;
      dvMin.setFloat32(o, x * 2, true); dvMin.setFloat32(o + 4, y * 2, true); dvMin.setFloat32(o + 8, 0.5, true); dvMin.setFloat32(o + 12, 1.0, true);
      dvMin.setUint32(o + 16, 0xffffffff, true);
      dvMin.setFloat32(o + 20, ux * 0.9, true); dvMin.setFloat32(o + 24, uy * 0.9, true); dvMin.setFloat32(o + 28, 1.0, true);
    });
    dev.samplers[0].set(8, fBits(1.5)); // log2(0.9) + 1.5 = 1.35 -> clamped to mip1!
    dev.stateVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, new Uint8Array(bMin), 32);
    px = soft.readBackBufferTopDown().px;
    assert.ok(Math.abs(px[0] - 60) <= 2, `Cube mip1 under minification should be ~60, got ${px[0]}`);
    dev.samplers[0].set(8, 0);

    // 3) Volume 3D texture: 2x2x2 G16R16 (slice0 R=0, slice1 R=200), CLAMP + trilinear!
    const vAddr = allocMem(mem, 2 * 2 * 2 * 4);
    for (let z = 0; z < 2; z++) for (let i = 0; i < 4; i++) {
      const o = vAddr + (z * 4 + i) * 4;
      mem.u8[o] = 0; mem.u8[o + 1] = z === 0 ? 0 : 200; // R16 high byte
      mem.u8[o + 2] = 0; mem.u8[o + 3] = 50; // G16 high byte
    }
    const volLv = { id: 8850, width: 2, height: 2, depth: 2, fmt: FMT.G16R16, pitch: 8, slice: 16, mem: vAddr, dirty: true, uploaded: false };
    const volTex = { fmt: FMT.G16R16, usage: 0, depth: 2, levels: [volLv], levelsClean: false };
    const volPtr = dev.regCom(volTex);
    dev.psObj = { code: psVol };
    dev.textures[0] = volPtr;
    dev.samplers[0].set(1, 3); dev.samplers[0].set(2, 3); dev.samplers[0].set(3, 3); // CLAMP U/V/W
    dev.samplers[0].set(5, 2); dev.samplers[0].set(6, 2); dev.samplers[0].set(7, 0); // LINEAR
    dev.stateVersion++; dev.programVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    // w=1.8 clamped -> slice 1 -> R=200, G=50!
    soft.drawPrimitiveUP(4, 2, mkVerts3D(0.5, 0.5, 1.8), 32);
    px = soft.readBackBufferTopDown().px;
    assert.ok(Math.abs(px[mid] - 200) <= 2 && Math.abs(px[mid + 1] - 50) <= 2, `Volume G16R16 CLAMP expected (200,50), got (${px[mid]},${px[mid + 1]})`);
    // w=0.5 trilinear -> halfway between slice 0 (0) and slice 1 (200) -> R=100, G=50!
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, mkVerts3D(0.5, 0.5, 0.5), 32);
    px = soft.readBackBufferTopDown().px;
    assert.ok(Math.abs(px[mid] - 100) <= 2 && Math.abs(px[mid + 1] - 50) <= 2, `Volume trilinear at w=0.5 expected (100,50), got (${px[mid]},${px[mid + 1]})`);

    // 4) Volume DXT1 (4x4x2: slice0 pure red 0xf800, slice1 pure green 0x07e0)
    const dxtAddr = allocMem(mem, 16);
    const dvDxt = new DataView(mem.u8.buffer, mem.u8.byteOffset + dxtAddr, 16);
    dvDxt.setUint16(0, 0xf800, true); dvDxt.setUint16(2, 0x0000, true); dvDxt.setUint32(4, 0x00000000, true); // slice 0: red
    dvDxt.setUint16(8, 0x07e0, true); dvDxt.setUint16(10, 0x0000, true); dvDxt.setUint32(12, 0x00000000, true); // slice 1: green
    const dxtVolLv = { id: 8851, width: 4, height: 4, depth: 2, fmt: FMT.DXT1, pitch: 8, slice: 8, mem: dxtAddr, dirty: true, uploaded: false };
    const dxtVolTex = { fmt: FMT.DXT1, usage: 0, depth: 2, levels: [dxtVolLv], levelsClean: false };
    dev.textures[0] = dev.regCom(dxtVolTex);
    dev.stateVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, mkVerts3D(0.5, 0.5, 0.5), 32);
    px = soft.readBackBufferTopDown().px;
    assert.ok(Math.abs(px[mid] - 128) <= 3 && Math.abs(px[mid + 1] - 128) <= 3 && px[mid + 2] <= 2, `Volume DXT1 trilinear expected (~128,~128,0), got (${px[mid]},${px[mid + 1]},${px[mid + 2]})`);
  } finally {
    backend.destroy();
  }
});

test('Review #9: float render target supports generic D3D blend modes without clamping to [0,1]', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 16, h: 16, api9: true });
    const soft = backend.createDevice(dev);
    // Create RGBA32F render target texture
    const rtLv = { id: 8901, width: 16, height: 16, fmt: FMT.A32B32G32R32F, usage: 1, pitch: 256, bytes: 4096, mem: 0, dirty: false, uploaded: true, level: 0, owner: null };
    const rtTex = { fmt: FMT.A32B32G32R32F, usage: 1, levels: [rtLv], levelsClean: true };
    rtLv.owner = rtTex;
    dev.regCom(rtTex);
    dev.renderTarget = rtLv;
    dev.depthTarget = null;
    dev.viewport = { x: 0, y: 0, w: 16, h: 16, minZ: 0, maxZ: 1 };
    // SM 2.0 PS: mov oC0, c0; end
    const psConstOut = new Uint32Array([0xffff0200, 0x02000001, 0x800f0800, 0xa0e40000, 0x0000ffff]);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.psObj = { code: psConstOut };
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    const quad = makeRhwVerts([
      { x: 0, y: 0 }, { x: 16, y: 0 }, { x: 16, y: 16 },
      { x: 0, y: 0 }, { x: 16, y: 16 }, { x: 0, y: 16 },
    ]);

    // Pass 1: write HDR unclamped value (2.0, 0.5, -0.5, 0.5)
    dev.psConst.set([2.0, 0.5, -0.5, 0.5], 0);
    dev.rs.set(RS.ALPHABLENDENABLE, 0);
    dev.stateVersion++; dev.programVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quad, 28);

    // Pass 2: ZERO / SRCCOLOR (dst * src) with (1.5, 2.0, 1.0, 1.0) -> (3.0, 1.0, -0.5, 0.5) unclamped!
    dev.psConst.set([1.5, 2.0, 1.0, 1.0], 0);
    dev.rs.set(RS.ALPHABLENDENABLE, 1);
    dev.rs.set(RS.SRCBLEND, 1); // ZERO
    dev.rs.set(RS.DESTBLEND, 3); // SRCCOLOR
    dev.rs.set(RS.BLENDOP, 1); // ADD
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad, 28);

    // Pass 3: SUBTRACT (src - dst) ONE / ONE with (5.0, 2.5, 0.0, 1.0) -> (2.0, 1.5, 0.5, 0.5)!
    dev.psConst.set([5.0, 2.5, 0.0, 1.0], 0);
    dev.rs.set(RS.SRCBLEND, 2); // ONE
    dev.rs.set(RS.DESTBLEND, 2); // ONE
    dev.rs.set(RS.BLENDOP, 2); // SUBTRACT
    dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, quad, 28);
    soft.flushPass(false, true);

    const fl = soft.res.readTargetFloat4(soft.res.targets.get(rtLv.id));
    const o = (8 * 16 + 8) * 4;
    assert.ok(Math.abs(fl[o] - 2.0) < 1e-4, `float RT R expected 2.0, got ${fl[o]}`);
    assert.ok(Math.abs(fl[o + 1] - 1.5) < 1e-4, `float RT G expected 1.5, got ${fl[o + 1]}`);
    assert.ok(Math.abs(fl[o + 2] - 0.5) < 1e-4, `float RT B expected 0.5, got ${fl[o + 2]}`);
    assert.ok(Math.abs(fl[o + 3] - 0.5) < 1e-4, `float RT A expected 0.5, got ${fl[o + 3]}`);
  } finally {
    backend.destroy();
  }
});

test('Review #10: Frame Arena overflow mid-triangle never causes double blending', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 1024, h: 1024, api9: true }); // 32x32 = 1024 tiles (~256 KiB of chunks)
    const soft = backend.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    dev.rs.set(RS.ALPHABLENDENABLE, 1);
    dev.rs.set(RS.SRCBLEND, 5); dev.rs.set(RS.DESTBLEND, 6); // SRCALPHA / INVSRCALPHA
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG1); dev.tss[0].set(TSS.ALPHAARG1, TA.DIFFUSE);

    // 512 KiB Frame Arena, advance framePtr to leave ~100 KiB (>64 KiB old margin, <140 KiB needed for tri0)
    soft.arena.frameEnd = soft.arena.frameBase + 512 * 1024;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.arena.framePtr = soft.arena.frameBase + 412 * 1024;
    const col = 0x80ffffff; // 50% alpha white -> expected ~128 everywhere (never 192!)
    const quad = makeRhwVerts([
      { x: 0, y: 0, col }, { x: 1024, y: 0, col }, { x: 1024, y: 1024, col },
      { x: 0, y: 0, col }, { x: 1024, y: 1024, col }, { x: 0, y: 1024, col },
    ]);
    soft.drawPrimitiveUP(4, 2, quad, 28);
    const { px } = soft.readBackBufferTopDown();
    let bad = 0;
    for (let i = 0; i < 1024 * 1024; i += 17) {
      const r = px[i * 4];
      if (r < 126 || r > 130) bad++;
    }
    assert.equal(bad, 0, `mid-triangle arena split produced ${bad} double-blended/missing pixels`);
  } finally {
    backend.destroy();
  }
});

test('Review #11: createSoftBackend exception falls back to WebGL2 without losing WebGL2 context', async () => {
  const { Worker, MessageChannel } = await import('node:worker_threads');
  const { CTL, CTL_WORDS, ACK_SLOTS } = await import('../src/gfx/cmd-ring.js');
  const workerUrl = new URL('../src/gfx/render-worker.js', import.meta.url).href;
  const fakeGlUrl = new URL('./fake-gl.js', import.meta.url).href;

  const probeThrow = (globals = {}) => new Promise((resolve, reject) => {
    const code = `
      import { parentPort } from 'node:worker_threads';
      import { fakeGl } from ${JSON.stringify(fakeGlUrl)};
      let lostCount = 0;
      globalThis.ImageData = class { constructor(data, w, h) { this.data = data; this.width = w; this.height = h; } };
      globalThis.OffscreenCanvas = class {
        constructor(w, h) { this.width = w; this.height = h; }
        getContext(kind) {
          if (kind === '2d') throw new Error('simulated soft backend crash');
          if (kind === 'webgl2') {
            const G = fakeGl(this.width, this.height);
            const origP = G.gl.getParameter.bind(G.gl);
            G.gl.getParameter = (p) => (p === G.gl.RENDERER || p === 0x9246) ? 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))' : origP(p);
            const origExt = G.gl.getExtension.bind(G.gl);
            G.gl.getExtension = (n) => n === 'WEBGL_lose_context' ? { loseContext() { lostCount++; } } : origExt(n);
            return G.gl;
          }
          return null;
        }
        transferToImageBitmap() { return new ArrayBuffer(8); }
        addEventListener() {}
      };
      globalThis.self = { postMessage: (m) => { if (m?.type === 'ready' || m?.type === 'failed') parentPort.postMessage({ ...m, lostCount }); } };
      parentPort.on('message', (m) => self.onmessage?.({ data: m }));
      await import(${JSON.stringify(workerUrl)});
      parentPort.postMessage({ type: 'loaded' });
    `;
    const w = new Worker(code, { eval: true });
    const ch = new MessageChannel();
    const ctl = new SharedArrayBuffer(CTL_WORDS * 4);
    const ring = new SharedArrayBuffer(4096);
    const ack = new SharedArrayBuffer(ACK_SLOTS * 4);
    const mem = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
    w.on('error', reject);
    w.on('message', (m) => {
      if (m.type === 'loaded') {
        w.postMessage({ type: 'init', memory: mem, ring, ctl, ack, port: ch.port2, opts: { width: 64, height: 64, globals: { ORTHROS_SOFT_THREADS: 1, ...globals } } }, [ch.port2]);
      } else if (m.type === 'ready' || m.type === 'failed') {
        Atomics.store(new Int32Array(ctl), CTL.READY, -1);
        w.terminate().then(() => { ch.port1.close(); resolve(m); });
      }
    });
  });

  // 1) Forced soft throws -> must catch and fall back to WebGL2!
  const r1 = await probeThrow({ ORTHROS_SOFT_RENDER: 1 });
  assert.equal(r1.type, 'ready', `forced soft crash must fall back to WebGL2, got: ${r1.reason}`);
  assert.match(r1.renderer, /SwiftShader/);

  // 2) Auto-switch on SwiftShader throws -> must keep existing WebGL2 WITHOUT calling loseContext()!
  const r2 = await probeThrow({});
  assert.equal(r2.type, 'ready', `auto soft crash must keep WebGL2, got: ${r2.reason}`);
  assert.match(r2.renderer, /SwiftShader/);
  assert.equal(r2.lostCount, 0, 'WebGL2 context must NOT be lost before soft backend succeeds');
});

test('Review minors: 3D line near-plane clip, ps_2_0 texkill .w, stream 1 binding, pipeIdx recycling, fast StretchRect', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 64, h: 64, api9: true });
    const soft = backend.createDevice(dev);
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0); dev.rs.set(RS.LIGHTING, 0);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);

    // 1) 3D line with one endpoint behind camera (clip w=-0.5, z=-1.5) and one in front (w=2.0, z=1.0) must clip & draw!
    dev.fvf = FVF.XYZ | FVF.DIFFUSE;
    // Perspective projection (column-major): x'=x, y'=y, z'=z-1, w'=z (near plane z=1 -> clip z'=0, w'=1)
    dev.transforms.set(3, Float32Array.from([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 1,
      0, 0, -1, 0,
    ]));
    const lineBuf = new ArrayBuffer(2 * 16), ldv = new DataView(lineBuf);
    // v0 at (-1.5, 0, -0.5) -> clip (-1.5, 0, -1.5, -0.5) behind camera!; v1 at (1.6, 0, 2.0) -> clip (1.6, 0, 1.0, 2.0) in front!
    // Clipped at z=0 (t=0.6): x=0.36, w=1.0 -> screen x=43.5 to v1 NDC 0.8 -> screen x=57.6 (~14 red pixels!)
    ldv.setFloat32(0, -1.5, true); ldv.setFloat32(4, 0.0, true); ldv.setFloat32(8, -0.5, true); ldv.setUint32(12, 0xffff0000, true);
    ldv.setFloat32(16, 1.6, true); ldv.setFloat32(20, 0.0, true); ldv.setFloat32(24, 2.0, true); ldv.setUint32(28, 0xffff0000, true);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(2, 1, new Uint8Array(lineBuf), 16); // LINELIST
    dev.transforms.delete(3);
    let px = soft.readBackBufferTopDown().px;
    let redCount = 0;
    for (let i = 0; i < 64 * 64; i++) if (px[i * 4] > 200) redCount++;
    assert.ok(redCount >= 5, `3D line with one endpoint behind camera must be clipped and drawn, got ${redCount} red pixels`);

    // 2) ps_2_0 texkill must test .w component too (c0 = (1, 1, 1, -0.5) -> must discard!)
    // ps_2_0; mov r0, c0; texkill r0; mov oC0, c1; end
    const psKillW = new Uint32Array([
      0xffff0200,
      0x02000001, 0x800f0000, 0xa0e40000, // mov r0, c0
      0x01000041, 0x800f0000,             // texkill r0
      0x02000001, 0x800f0800, 0xa0e40001, // mov oC0, c1
      0x0000ffff,
    ]);
    const shKill = { code: psKillW };
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.psObj = shKill;
    dev.psConst.set([1.0, 1.0, 1.0, -0.5], 0); // c0: x,y,z >= 0, w < 0!
    dev.psConst.set([0.0, 1.0, 0.0, 1.0], 4);  // c1: green
    dev.stateVersion++; dev.programVersion++;
    const fullQuad = makeRhwVerts([
      { x: 0, y: 0, col: 0xff0000ff }, { x: 64, y: 0, col: 0xff0000ff }, { x: 64, y: 64, col: 0xff0000ff },
      { x: 0, y: 0, col: 0xff0000ff }, { x: 64, y: 64, col: 0xff0000ff }, { x: 0, y: 64, col: 0xff0000ff },
    ]);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, fullQuad, 28);
    px = soft.readBackBufferTopDown().px;
    const mid = (32 * 64 + 32) * 4;
    assert.equal(px[mid + 1], 0, 'ps_2_0 texkill must discard when .w < 0');

    // 3) pipeIdx recycling when pixel shader is deleted (use private caches device so ownsCaches=true)
    const beforeNext = backend.pool.nextPipeIdx;
    const oldFree = backend.pool.freePipeIdxs?.length ?? 0;
    soft.ownsCaches = true;
    soft.deletePixelShader(shKill);
    assert.ok((backend.pool.freePipeIdxs?.length ?? 0) > oldFree, 'deleting pixel shader must recycle pipeIdx slot');
    dev.psObj = { code: new Uint32Array(psKillW) };
    dev.psConst.set([1.0, 1.0, 1.0, 0.5], 0);
    dev.programVersion++;
    soft.drawPrimitiveUP(4, 2, fullQuad, 28);
    assert.equal(backend.pool.nextPipeIdx, beforeNext, 'recompiled pipeline must reuse recycled pipeIdx');
    soft.ownsCaches = false;

    // 4) Non-zero stream binding (stream 0 empty, stream 1 holds vertex buffer)
    const vbMem = allocMem(mem, fullQuad.byteLength);
    mem.u8.set(fullQuad, vbMem);
    const vbObj = { mem: vbMem, length: fullQuad.byteLength, dirty: true, dirtyRange: false };
    const vbPtr = dev.regCom(vbObj);
    dev.psObj = null;
    dev.vertexDecl = {
      layout: {
        rhw: true, texCount: 0, blend: 0,
        streams: new Map([[1, { attrs: [
          { name: 'pos', offset: 0, comps: 4, type: 'float', reg: 0 },
          { name: 'diffuse', offset: 16, comps: 4, type: 'color', reg: 5 },
        ] }]]),
      },
    };
    dev.streams = [null, { vb: vbPtr, offset: 0, stride: 28 }];
    dev.stateVersion++; dev.programVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitive(4, 0, 2);
    px = soft.readBackBufferTopDown().px;
    assert.deepEqual([px[mid], px[mid + 1], px[mid + 2]], [0, 0, 255], 'draw with empty stream 0 and bound stream 1 must render');

    // 5) Fast RGBA8_LIN -> RGBA8_LIN StretchRect (1:1 copy + scaled bilinear)
    const dstSurf = dev.makeSurf(32, 32, FMT.A8R8G8B8, 1);
    assert.equal(soft.stretchRect(dev.backBuffers[0], null, dstSurf, null, 2), 0);
    const dstPx = soft.res.readTargetRgba8(soft.res.targets.get(dstSurf.id));
    assert.deepEqual([dstPx[0], dstPx[1], dstPx[2]], [0, 0, 255], 'StretchRect fast bilinear must preserve color');
  } finally {
    backend.destroy();
  }
});

test('Parallel WASM DXT1/3/5 bit-exactness and off-path prewarm/predictPrograms compilation', async () => {
  const { decodeDxtTiled } = await import('../src/gfx/soft/textures.js');
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 3 });
  try {
    // 1) Parallel WASM DXT1/DXT3/DXT5 must match JS decodeDxtTiled bit-for-bit across odd & large sizes
    let seed = 0x51a7c321;
    const rng = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) & 0xff);
    for (const [fmt, code] of [[FMT.DXT1, 0], [FMT.DXT3, 1], [FMT.DXT5, 2]]) {
      const bs = fmt === FMT.DXT1 ? 8 : 16;
      for (const [w, h, pad] of [[3, 5, 0], [128, 128, 1], [256, 128, 0]]) {
        const bw = Math.max(1, (w + 3) >> 2), bh = Math.max(1, (h + 3) >> 2);
        const src = new Uint8Array(bw * bh * bs);
        for (let i = 0; i < src.length; i++) src[i] = rng();
        const pitchW = w + pad;
        const jsOut = new Uint32Array(pitchW * (h + pad));
        decodeDxtTiled(fmt, src, 0, w, h, jsOut, 0, pitchW);
        const dstPtr = backend.arena.malloc(pitchW * (h + pad) * 4);
        assert.ok(backend.pool.decodeDxt(code, src, 0, src.length, dstPtr, w, h, pitchW));
        backend.arena.views();
        const wasmOut = backend.arena.u32.subarray(dstPtr >> 2, (dstPtr >> 2) + pitchW * (h + pad));
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          assert.equal(wasmOut[y * pitchW + x], jsOut[y * pitchW + x], `DXT fmt=${fmt} ${w}x${h} mismatch at (${x},${y})`);
        }
        backend.arena.free(dstPtr, pitchW * (h + pad) * 4);
      }
    }

    // 2) Off-path prewarm from learned FF key + predictPrograms must resolve via WebAssembly.compile and hit at draw!
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = backend.createDevice(dev);
    const ffKey = 'ff:f324:0::1:1:0:0:0:0:1:0:0:1:0/0,1/0:0|ff:3,2,0,1,3,2,0,1,0,0,0,0;1,2,1,1,1,2,1,1,0,0,0,0:0:0:0';
    backend.programCache.queue.push({ key: ffKey });
    // Pump prewarm (as replayLoop does between slices) until all queued jobs compile off-path
    for (let i = 0; i < 100; i++) {
      backend.prewarm(4);
      if (backend.programCache.queue.length === 0 && backend.programCache.pending === 0 && backend.programCache.resolved >= 4) break;
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.ok(backend.programCache.resolved >= 4, `prewarm must compile learned FF WASM modules off-path (resolved=${backend.programCache.resolved})`);

    dev.fvf = 324; // FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1
    dev.rs.set(RS.LIGHTING, 0); dev.rs.set(RS.ZENABLE, 0); dev.rs.set(RS.ALPHABLENDENABLE, 0);
    dev.rs.set(RS.CULLMODE, 1);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG2); dev.tss[0].set(TSS.COLORARG2, TA.DIFFUSE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG2); dev.tss[0].set(TSS.ALPHAARG2, TA.DIFFUSE);
    dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
    const quad = makeRhwVerts([
      { x: 0, y: 0, col: 0xff22cc44 }, { x: 32, y: 0, col: 0xff22cc44 }, { x: 32, y: 32, col: 0xff22cc44 },
      { x: 0, y: 0, col: 0xff22cc44 }, { x: 32, y: 32, col: 0xff22cc44 }, { x: 0, y: 32, col: 0xff22cc44 },
    ]);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, quad, 28);
    assert.ok(backend.programCache.hits >= 1, `expected precompiled hit at draw, got hits=${backend.programCache.hits}`);
    const px = soft.readBackBufferTopDown().px;
    const mid = (16 * 32 + 16) * 4;
    assert.deepEqual([px[mid], px[mid + 1], px[mid + 2]], [0x22, 0xcc, 0x44], 'prewarmed pipeline must render exact color');
  } finally {
    backend.destroy();
  }
});

test('Counter-review #3-#6: helper recovery & thread scaling, shared pipeIdx recycle, no-mip min!=mag, evicted tex safe reload', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 3, maxThreads: 3, waitTimeoutMs: 120, recoverDelayMs: 60000 });
  try {
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = backend.createDevice(dev);

    // #3a: Dynamic thread scaling (3 -> 2 -> 1 -> 3) parks/unparks helpers cleanly
    assert.equal(backend.pool.setActiveThreads(2), 2);
    assert.equal(backend.pool.setActiveThreads(1), 1);
    assert.equal(backend.pool.setActiveThreads(3), 3);

    // #3b: Helper death degrades to 1 thread, then pool.recover() cleanly respawns helpers & re-syncs pipelines
    const fullQuad = makeRhwVerts([
      { x: 0, y: 0, col: 0xff1188ff }, { x: 32, y: 0, col: 0xff1188ff }, { x: 32, y: 32, col: 0xff1188ff },
      { x: 0, y: 0, col: 0xff1188ff }, { x: 32, y: 32, col: 0xff1188ff }, { x: 0, y: 32, col: 0xff1188ff },
    ]);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);
    dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, fullQuad, 28);
    await backend.pool.helpers[0].terminate();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(backend.pool.degraded, true, 'dead helper must degrade pool');
    const recovered = await backend.pool.recover();
    assert.equal(recovered, true, 'pool.recover() must respawn helpers');
    assert.equal(backend.pool.degraded, false);
    assert.equal(backend.pool.helpers.length, 2);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, fullQuad, 28);
    let px = soft.readBackBufferTopDown().px;
    const mid = (16 * 32 + 16) * 4;
    assert.deepEqual([px[mid], px[mid + 1], px[mid + 2]], [0x11, 0x88, 0xff], 'recovered helpers must render exact color');

    // #4: Real shared backend (ownsCaches=false) must recycle pipeIdx when pixel shader is deleted
    assert.equal(soft.ownsCaches, false, 'shared backend device has ownsCaches=false');
    const psConst = new Uint32Array([0xffff0200, 0x02000001, 0x800f0800, 0xa0e40000, 0x0000ffff]); // mov oC0, c0
    const sh1 = { code: psConst };
    dev.psObj = sh1; dev.psConst.set([1, 0, 0, 1], 0);
    dev.programVersion++; dev.stateVersion++;
    soft.drawPrimitiveUP(4, 2, fullQuad, 28);
    const nextAfter1 = backend.pool.nextPipeIdx;
    const freeBefore = backend.pool.freePipeIdxs.length;
    soft.deletePixelShader(sh1);
    assert.ok(backend.pool.freePipeIdxs.length > freeBefore, 'shared backend must recycle pipeIdx on deletePixelShader');
    dev.psObj = { code: new Uint32Array(psConst) }; dev.psConst.set([0, 1, 0, 1], 0);
    dev.programVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, fullQuad, 28);
    assert.equal(backend.pool.nextPipeIdx, nextAfter1, 'recompiled shader must reuse recycled pipeIdx on shared backend');
    px = soft.readBackBufferTopDown().px;
    assert.deepEqual([px[mid], px[mid + 1], px[mid + 2]], [0, 255, 0]);

    // #5: Single-level texture (no mipmaps) with minF=LINEAR(2) and magF=POINT(1) on RHW quad must minify with LINEAR!
    dev.psObj = null; dev.programVersion++;
    const texAddr = allocMem(mem, 8 * 8 * 4);
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const o = texAddr + (y * 8 + x) * 4;
      const v = (x & 1) ? 255 : 0; // vertical 0/255 stripes
      mem.u8[o] = v; mem.u8[o + 1] = v; mem.u8[o + 2] = v; mem.u8[o + 3] = 255;
    }
    const lv0 = { id: 9501, width: 8, height: 8, fmt: FMT.A8R8G8B8, usage: 0, pitch: 32, bytes: 256, mem: texAddr, dirty: true, uploaded: false, level: 0, owner: null };
    const stripeTex = { id: 9500, fmt: FMT.A8R8G8B8, usage: 0, levels: [lv0], levelsClean: false };
    lv0.owner = stripeTex;
    dev.textures[0] = dev.regCom(stripeTex);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
    dev.samplers[0].set(1, 3); dev.samplers[0].set(2, 3); // CLAMP
    dev.samplers[0].set(5, 1); // MAGFILTER = POINT
    dev.samplers[0].set(6, 2); // MINFILTER = LINEAR
    dev.samplers[0].set(7, 0); // MIPFILTER = NONE
    dev.stateVersion++; dev.programVersion++;
    // Draw 8x8 texture into a 4x4 screen quad (2x minification, rho=2 -> lod=1 > 0 -> must use MINFILTER=LINEAR!)
    // Sample at u = (x + 0.5) * 2 / 8 => texel centers 1.0, 3.0, 5.0, 7.0 -> halfway between 0 and 255 => ~128!
    const minQuad = makeRhwVerts([
      { x: 0, y: 0, u: 0, v: 0 }, { x: 4, y: 0, u: 1, v: 0 }, { x: 4, y: 4, u: 1, v: 1 },
      { x: 0, y: 0, u: 0, v: 0 }, { x: 4, y: 4, u: 1, v: 1 }, { x: 0, y: 4, u: 0, v: 1 },
    ]);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, minQuad, 28);
    px = soft.readBackBufferTopDown().px;
    const p11 = (1 * 32 + 1) * 4;
    assert.ok(px[p11] >= 110 && px[p11] <= 145, `no-mip minF=LINEAR/magF=POINT must use LINEAR on minification (~128), got ${px[p11]}`);
  } finally {
    backend.destroy();
  }

  // #6: Evicted texture reloaded AFTER emulator overwrote guest RAM must still render original pixels!
  const bSmall = await createSoftBackend(null, () => {}, null, { threads: 1, initialPages: 560, maxPages: 592 });
  try {
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = bSmall.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
    dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
    const mkSolidTex = (id, r, g, b, w = 256, h = 256) => {
      const addr = allocMem(mem, w * h * 4);
      for (let i = 0; i < w * h; i++) {
        const o = addr + i * 4;
        mem.u8[o] = b; mem.u8[o + 1] = g; mem.u8[o + 2] = r; mem.u8[o + 3] = 255;
      }
      const lv = { id: id * 10 + 1, width: w, height: h, fmt: FMT.A8R8G8B8, usage: 0, pitch: w * 4, bytes: w * h * 4, mem: addr, dirty: true, uploaded: false, level: 0, owner: null };
      const tex = { id, fmt: FMT.A8R8G8B8, usage: 0, levels: [lv], levelsClean: false };
      lv.owner = tex;
      return { tex, ptr: dev.regCom(tex), addr, bytes: w * h * 4 };
    };
    const tA = mkSolidTex(9601, 220, 40, 60);
    const q = makeRhwVerts([
      { x: 0, y: 0, u: 0.5, v: 0.5 }, { x: 32, y: 0, u: 0.5, v: 0.5 }, { x: 32, y: 32, u: 0.5, v: 0.5 },
      { x: 0, y: 0, u: 0.5, v: 0.5 }, { x: 32, y: 32, u: 0.5, v: 0.5 }, { x: 0, y: 32, u: 0.5, v: 0.5 },
    ]);
    dev.textures[0] = tA.ptr; dev.stateVersion++; dev.programVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, q, 28);
    soft.flushPass(false, true);
    // Simulate emulator reusing/overwriting tA's guest RAM with black!
    mem.u8.fill(0, tA.addr, tA.addr + tA.bytes);
    // Allocate enough other textures to force tA to be evicted from the 4 MiB test heap
    for (let k = 0; k < 16; k++) {
      const tk = mkSolidTex(9610 + k, 10, 200, 10);
      dev.textures[0] = tk.ptr; dev.stateVersion++;
      soft.drawPrimitiveUP(4, 2, q, 28);
      soft.flushPass(false, true);
      if (soft.res.stats.evictions > 0 && !soft.res.textures.has(tA.tex.id)) break;
    }
    assert.ok(soft.res.stats.evictions > 0 && !soft.res.textures.has(tA.tex.id), 'tA must be evicted under heap pressure');
    // Now re-draw tA: must restore exact original (220, 40, 60), NOT overwritten black guest RAM!
    dev.textures[0] = tA.ptr; dev.stateVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, q, 28);
    const px = soft.readBackBufferTopDown().px;
    const mid = (16 * 32 + 16) * 4;
    assert.deepEqual([px[mid], px[mid + 1], px[mid + 2]], [220, 40, 60], 'evicted texture must restore snapshot, not overwritten guest RAM');
  } finally {
    bSmall.destroy();
  }
});

test('Review-4 #2: terrain fusion OFF by default; opt-in ORTHROS_SOFT_FUSE=1 bit-exact & guards UP/decl/dup', async () => {
  const mem = new GuestMemory({ shared: true });
  const runScene = async (fuseOn, mode = 'normal') => {
    if (fuseOn) globalThis.ORTHROS_SOFT_FUSE = 1;
    else delete globalThis.ORTHROS_SOFT_FUSE;
    const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
    try {
      const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
      const soft = backend.createDevice(dev);
      dev.fvf = FVF.XYZ | FVF.DIFFUSE | FVF_TEX1;
      dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 1); dev.rs.set(RS.ZWRITEENABLE, 1); dev.rs.set(RS.ZFUNC, 4);
      dev.rs.set(RS.LIGHTING, 0); dev.rs.set(RS.COLORWRITEENABLE, 7);
      const vb = new ArrayBuffer(4 * 24), vdv = new DataView(vb);
      const pts = [[-1, 1, 0, 0], [1, 1, 1, 0], [1, -1, 1, 1], [-1, -1, 0, 1]];
      for (let i = 0; i < 4; i++) {
        const o = i * 24;
        vdv.setFloat32(o, pts[i][0], true); vdv.setFloat32(o + 4, pts[i][1], true); vdv.setFloat32(o + 8, 0.5, true);
        vdv.setUint32(o + 12, 0xffffffff, true);
        vdv.setFloat32(o + 16, pts[i][2], true); vdv.setFloat32(o + 20, pts[i][3], true);
      }
      const vbMem = allocMem(mem, vb.byteLength); mem.u8.set(new Uint8Array(vb), vbMem);
      const ibMem = allocMem(mem, 12); new Uint16Array(mem.u8.buffer, ibMem, 6).set([0, 1, 2, 0, 2, 3]);
      const vbPtr = dev.regCom({ id: 9710, mem: vbMem, length: vb.byteLength, dirty: true, dirtyRange: false });
      const ibPtr = dev.regCom({ id: 9711, mem: ibMem, length: 12, fmt: FMT.INDEX16, dirty: true, dirtyRange: false });
      dev.streams[0] = { vb: vbPtr, offset: 0, stride: 24 };
      dev.indices = { ib: ibPtr, base: 0 };
      const mkTex = (id, fn) => {
        const addr = allocMem(mem, 8 * 8 * 4);
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          const [r, g, b] = fn(x, y), o = addr + (y * 8 + x) * 4;
          mem.u8[o] = b; mem.u8[o + 1] = g; mem.u8[o + 2] = r; mem.u8[o + 3] = 255;
        }
        const lv = { id: id * 10 + 1, width: 8, height: 8, fmt: FMT.A8R8G8B8, usage: 0, pitch: 32, bytes: 256, mem: addr, dirty: true, uploaded: false, level: 0, owner: null };
        const t = { id, fmt: FMT.A8R8G8B8, usage: 0, levels: [lv], levelsClean: false }; lv.owner = t;
        return dev.regCom(t);
      };
      const tBase = mkTex(9701, (x, y) => [60 + x * 24, 40 + y * 24, 180]);
      const tAlt = mkTex(9704, () => [20, 240, 40]);
      const tShroud = mkTex(9702, (x) => (x < 4 ? [0, 0, 0] : [200, 160, 120]));
      const tCloud = mkTex(9703, (x, y) => [220, 200 - y * 10, 240]);
      const ps1 = { code: new Uint32Array([0xffff0101, 0x01000042, 0x800f0000 | 0x30000000, 0x02000001, 0x800f0000, 0xb0e40000, 0x0000ffff]) };
      soft.clear(0, 0, 3, 0xff112233, 1.0, 0);
      dev.psObj = ps1; dev.textures[0] = tBase;
      dev.rs.set(RS.ALPHABLENDENABLE, 0);
      dev.samplers[0].set(1, 3); dev.samplers[0].set(2, 3); dev.samplers[0].set(5, 2); dev.samplers[0].set(6, 2); dev.samplers[0].set(7, 0);
      dev.stateVersion++; dev.programVersion++;
      if (mode === 'up') {
        // DrawIndexedPrimitiveUP twice with different verts/textures -> must NEVER alias shared scratch!
        soft.drawIndexedPrimitiveUP(4, 0, 4, 2, ibMem, FMT.INDEX16, vbMem, 24);
        dev.textures[0] = tAlt; dev.stateVersion++;
        const vb2 = new ArrayBuffer(4 * 24), v2 = new DataView(vb2);
        const pts2 = [[-1, 1, 0, 0], [0, 1, 1, 0], [0, -1, 1, 1], [-1, -1, 0, 1]];
        for (let i = 0; i < 4; i++) {
          const o = i * 24;
          v2.setFloat32(o, pts2[i][0], true); v2.setFloat32(o + 4, pts2[i][1], true); v2.setFloat32(o + 8, 0.25, true);
          v2.setUint32(o + 12, 0xffffffff, true); v2.setFloat32(o + 16, pts2[i][2], true); v2.setFloat32(o + 20, pts2[i][3], true);
        }
        soft.drawIndexedPrimitiveUP(4, 0, 4, 2, new Uint8Array(mem.u8.buffer, ibMem, 12), FMT.INDEX16, new Uint8Array(vb2), 24);
      } else {
        soft.drawIndexedPrimitive(4, 0, 4, 0, 2, 0);
        if (mode === 'dup') {
          // Same mesh drawn a second time with a different texture before P2 arrives!
          dev.textures[0] = tAlt; dev.stateVersion++;
          soft.drawIndexedPrimitive(4, 0, 4, 0, 2, 0);
        }
        dev.psObj = null; dev.textures[0] = tShroud; dev.textures[1] = tCloud;
        dev.rs.set(RS.ALPHABLENDENABLE, 1); dev.rs.set(RS.SRCBLEND, 9); dev.rs.set(RS.DESTBLEND, 1);
        dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
        dev.tss[1].set(TSS.COLOROP, TOP.MODULATE); dev.tss[1].set(TSS.COLORARG1, TA.TEXTURE); dev.tss[1].set(TSS.COLORARG2, TA.CURRENT);
        dev.tss[2].set(TSS.COLOROP, TOP.DISABLE);
        dev.samplers[1].set(1, 3); dev.samplers[1].set(2, 3); dev.samplers[1].set(5, 2); dev.samplers[1].set(6, 2); dev.samplers[1].set(7, 0);
        if (mode === 'decl') {
          dev.fvf = 0;
          dev.vertexDecl = { elements: [
            { stream: 0, offset: 0, type: 2, usage: 0, idx: 0 },
            { stream: 0, offset: 12, type: 4, usage: 10, idx: 0 },
            { stream: 0, offset: 16, type: 1, usage: 5, idx: 0 },
          ] };
        }
        dev.stateVersion++; dev.programVersion++;
        soft.drawIndexedPrimitive(4, 0, 4, 0, 2, 0);
      }
      return { px: soft.readBackBufferTopDown().px.slice(), fused: soft.fusedDraws };
    } finally {
      delete globalThis.ORTHROS_SOFT_FUSE;
      backend.destroy();
    }
  };
  const defOff = await runScene(false, 'normal');
  const fused = await runScene(true, 'normal');
  assert.equal(defOff.fused, 0, 'terrain fusion must be OFF by default');
  assert.equal(fused.fused, 1, 'ORTHROS_SOFT_FUSE=1 must fuse matching P1+P2');
  assert.deepEqual(fused.px, defOff.px, 'fused P1+P2 output must be bit-identical to unfused');
  const left = (16 * 32 + 4) * 4, right = (16 * 32 + 24) * 4;
  assert.deepEqual([fused.px[left], fused.px[left + 1], fused.px[left + 2]], [0, 0, 0]);
  assert.ok(fused.px[right] > 50 && fused.px[right + 2] > 50);

  // Guard 1: DrawIndexedPrimitiveUP must never queue/corrupt shared scratch
  const upOff = await runScene(false, 'up'), upOn = await runScene(true, 'up');
  assert.equal(upOn.fused, 0);
  assert.deepEqual(upOn.px, upOff.px, 'DrawIndexedPrimitiveUP must match unfused');
  // Guard 2: D3D9 vertexDecl mismatch must not fuse
  const declOff = await runScene(false, 'decl'), declOn = await runScene(true, 'decl');
  assert.equal(declOn.fused, 0, 'mismatched vertexDecl must not fuse');
  assert.deepEqual(declOn.px, declOff.px);
  // Guard 3: Same mesh drawn twice before P2 must match unfused (P2 modulates 2nd P1, not 1st!)
  const dupOff = await runScene(false, 'dup'), dupOn = await runScene(true, 'dup');
  assert.deepEqual(dupOn.px, dupOff.px, 'duplicate P1 mesh before P2 must match unfused');
});

test('Review-4 #7: simplified 2 <-> 4 thread tuner (4 when emulator waits, 2 during loading, no 3-vs-4 probe)', () => {
  const events = [];
  const fakePool = {
    activeThreads: 2, maxThreads: 4, degraded: false,
    setActiveThreads(n) { this.activeThreads = n; return n; },
  };
  const tuner = new SoftThreadTuner(fakePool, { minThreads: 2, maxThreads: 4, log: (m) => events.push(m) });
  // 1) Loading (emu-bound: render 15% busy, emuWait 0%) -> stays at 2
  tuner.update({ dtMs: 1000, dFrames: 1, dRenderMs: 150, dWaitMs: 850, emuWaitFrac: 0, avgQueueDepth: 0 });
  assert.equal(fakePool.activeThreads, 2, 'loading stays at 2 threads');

  // 2) Emulator waits on frame -> jumps straight 2 -> 4 (no intermediate 3-thread step, no fps probe!)
  tuner.update({ dtMs: 1000, dFrames: 8, dRenderMs: 920, dWaitMs: 80, emuWaitFrac: 0.70, avgQueueDepth: 2 });
  assert.equal(fakePool.activeThreads, 4, 'emu waiting must jump directly 2 -> 4');

  // 3) Single light window during gameplay must not oscillate (2-window downscale hysteresis)
  tuner.update({ dtMs: 1000, dFrames: 2, dRenderMs: 300, dWaitMs: 700, emuWaitFrac: 0, avgQueueDepth: 0 });
  assert.equal(fakePool.activeThreads, 4, 'single light window must not downscale');

  // 4) Sustained emulator-bound loading (2 consecutive windows) -> drops straight 4 -> 2
  tuner.update({ dtMs: 1000, dFrames: 1, dRenderMs: 200, dWaitMs: 800, emuWaitFrac: 0, avgQueueDepth: 0 });
  assert.equal(fakePool.activeThreads, 2, 'sustained emu-bound must drop directly 4 -> 2');

  // 5) Low-fps gameplay still stays at 4 (no noisy 3%-fps revert!)
  tuner.update({ dtMs: 1000, dFrames: 5, dRenderMs: 950, dWaitMs: 50, emuWaitFrac: 0.85, avgQueueDepth: 2 });
  assert.equal(fakePool.activeThreads, 4);
  tuner.update({ dtMs: 1000, dFrames: 4, dRenderMs: 960, dWaitMs: 40, emuWaitFrac: 0.85, avgQueueDepth: 2 });
  tuner.update({ dtMs: 1000, dFrames: 4, dRenderMs: 960, dWaitMs: 40, emuWaitFrac: 0.85, avgQueueDepth: 2 });
  assert.equal(fakePool.activeThreads, 4, 'must stay at 4 threads without reverting on frame quantization noise');
  assert.ok(events.every((e) => !e.includes('-> 3') && !e.includes('revert')));
});

test('Review-4 #1 & #6: VS position invariance across lighting/fog/texgen/VS-shaders in EQUAL and Hi-Z LESSEQUAL', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 128, h: 128, api9: true });
    const soft = backend.createDevice(dev);
    dev.fvf = FVF.XYZ | FVF.NORMAL | FVF.DIFFUSE | FVF_TEX1;
    // Non-trivial tilted world * view * perspective projection (stresses both WVP vs PROJ*(WV*p) and Hi-Z plane slope!)
    const W = Float32Array.from([
      0.8660254, 0.25, -0.4330127, 0,
      -0.3535534, 0.9185587, -0.1767767, 0,
      0.3535534, 0.3061862, 0.8838835, 0,
      0.13, -0.07, 2.4, 1,
    ]);
    const V = Float32Array.from([
      0.98, 0.04, -0.19, 0,
      -0.06, 0.99, -0.11, 0,
      0.19, 0.12, 0.97, 0,
      -0.25, 0.18, 1.35, 1,
    ]);
    const P = Float32Array.from([
      1.3, 0, 0, 0,
      0, 1.3, 0, 0,
      0, 0, 1.05, 1,
      0, 0, -0.21, 0,
    ]);
    dev.transforms.set(256, W);
    dev.transforms.set(2, V);
    dev.transforms.set(3, P);
    // Dense 8x8 tilted mesh (128 triangles covering thousands of pixels at varied depths/slopes)
    const grid = 8, stride = 36, nVerts = (grid + 1) * (grid + 1);
    const vb = new ArrayBuffer(nVerts * stride), vdv = new DataView(vb);
    for (let gy = 0; gy <= grid; gy++) for (let gx = 0; gx <= grid; gx++) {
      const idx = gy * (grid + 1) + gx, o = idx * stride;
      const x = -2.2 + 4.4 * (gx / grid), y = -2.2 + 4.4 * (gy / grid), z = 0.35 * Math.sin(x * 1.7 + y * 1.3);
      vdv.setFloat32(o, x, true); vdv.setFloat32(o + 4, y, true); vdv.setFloat32(o + 8, z, true);
      vdv.setFloat32(o + 12, 0, true); vdv.setFloat32(o + 16, 0, true); vdv.setFloat32(o + 20, -1, true);
      vdv.setUint32(o + 24, 0xffff0000, true); // red
      vdv.setFloat32(o + 28, gx / grid, true); vdv.setFloat32(o + 32, gy / grid, true);
    }
    const idxs = [];
    for (let gy = 0; gy < grid; gy++) for (let gx = 0; gx < grid; gx++) {
      const a = gy * (grid + 1) + gx, b = a + 1, c = a + grid + 1, d = c + 1;
      idxs.push(a, b, d, a, d, c);
    }
    const vbMem = allocMem(mem, vb.byteLength); mem.u8.set(new Uint8Array(vb), vbMem);
    const ibMem = allocMem(mem, idxs.length * 2); new Uint16Array(mem.u8.buffer, ibMem, idxs.length).set(idxs);
    const vbPtr = dev.regCom({ id: 9801, mem: vbMem, length: vb.byteLength, dirty: true, dirtyRange: false });
    const ibPtr = dev.regCom({ id: 9802, mem: ibMem, length: idxs.length * 2, fmt: FMT.INDEX16, dirty: true, dirtyRange: false });
    dev.streams[0] = { vb: vbPtr, offset: 0, stride };
    dev.indices = { ib: ibPtr, base: 0 };
    dev.lights.set(0, Float32Array.from([3, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 100, 1, 1, 0, 0, 0, 0]));
    dev.lightEnabled.add(0);

    const checkPass2 = (label, setupPass2, zFunc = 3) => {
      // Pass 1: plain FF (no lighting, no fog, no texgen) writing RED + depth
      dev.vsObj = null; dev.psObj = null;
      dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 1); dev.rs.set(RS.ZWRITEENABLE, 1); dev.rs.set(RS.ZFUNC, 4);
      dev.rs.set(RS.LIGHTING, 0); dev.rs.set(RS.FOGENABLE, 0); dev.rs.set(RS.FOGVERTEXMODE, 0);
      dev.rs.set(RS.TEXTUREFACTOR, 0xffff0000);
      dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TFACTOR);
      dev.tss[0].set(TSS.TEXCOORDINDEX, 0); dev.tss[0].set(TSS.TEXTURETRANSFORMFLAGS, 0);
      dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
      dev.stateVersion++; dev.programVersion++; dev.lightVersion++;
      soft.clear(0, 0, 3, 0xff000000, 1.0, 0);
      soft.drawIndexedPrimitive(4, 0, nVerts, 0, idxs.length / 3, 0);
      soft.flushPass(false, true);
      const p1 = soft.readBackBufferTopDown().px.slice();
      let litCount = 0;
      for (let i = 0; i < p1.length; i += 4) if (p1[i] > 200) litCount++;
      assert.ok(litCount > 2000, `${label}: Pass 1 must cover mesh (${litCount} px)`);

      // Pass 2: GREEN with ZFUNC=EQUAL (3) or LESSEQUAL (4) — MUST reject 0 pixels!
      dev.rs.set(RS.ZWRITEENABLE, 0); dev.rs.set(RS.ZFUNC, zFunc);
      dev.rs.set(RS.TEXTUREFACTOR, 0xff00ff00);
      dev.rs.set(RS.FOGCOLOR, 0xff00ff00);
      setupPass2();
      dev.stateVersion++; dev.programVersion++; dev.lightVersion++;
      soft.drawIndexedPrimitive(4, 0, nVerts, 0, idxs.length / 3, 0);
      const p2 = soft.readBackBufferTopDown().px;
      let rejected = 0;
      for (let i = 0; i < p2.length; i += 4) if (p1[i] > 200 && p2[i + 1] < 200) rejected++;
      assert.equal(rejected, 0, `${label}: 0 pixels must be rejected in ZFUNC=${zFunc} (got ${rejected}/${litCount})`);
    };

    checkPass2('FF lighting ON', () => { dev.rs.set(RS.LIGHTING, 1); }, 3);
    checkPass2('FF vertex fog ON', () => { dev.rs.set(RS.FOGENABLE, 1); dev.rs.set(RS.FOGVERTEXMODE, 3); }, 3);
    checkPass2('FF CAMERASPACEPOSITION texgen ON', () => { dev.tss[0].set(TSS.TEXCOORDINDEX, 0x20000); dev.tss[0].set(TSS.TEXTURETRANSFORMFLAGS, 2); }, 3);
    checkPass2('FF lighting + fog + texgen ON (EQUAL)', () => {
      dev.rs.set(RS.LIGHTING, 1); dev.rs.set(RS.FOGENABLE, 1); dev.rs.set(RS.FOGVERTEXMODE, 3);
      dev.tss[0].set(TSS.TEXCOORDINDEX, 0x20000); dev.tss[0].set(TSS.TEXTURETRANSFORMFLAGS, 2);
    }, 3);
    checkPass2('FF lighting + fog + texgen ON (Hi-Z LESSEQUAL)', () => {
      dev.rs.set(RS.LIGHTING, 1); dev.rs.set(RS.FOGENABLE, 1); dev.rs.set(RS.FOGVERTEXMODE, 3);
      dev.tss[0].set(TSS.TEXCOORDINDEX, 0x20000); dev.tss[0].set(TSS.TEXTURETRANSFORMFLAGS, 2);
    }, 4);

    // Programmable VS invariance: m4x4 oPos, v0, c0 vs 4x dp4 oPos.{x,y,z,w}, v0, c{0..3}
    const mul4 = (a, b) => {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      return o;
    };
    const wvp = mul4(P, mul4(V, W));
    // Transpose into rows c0..c3 for m4x4 / dp4
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) dev.vsConst[r * 4 + c] = wvp[c * 4 + r];
    // vs_2_0: dcl_position v0; m4x4 oPos, v0, c0; end
    const vsM4 = { code: new Uint32Array([0xfffe0200, 0x0200001f, 0x80000000, 0x900f0000, 0x03000014, 0xc00f0000, 0x90e40000, 0xa0e40000, 0x0000ffff]) };
    // vs_2_0: dcl_position v0; dp4 oPos.x,v0,c0; dp4 oPos.y,v0,c1; dp4 oPos.z,v0,c2; dp4 oPos.w,v0,c3; end
    const vsDp4 = { code: new Uint32Array([
      0xfffe0200, 0x0200001f, 0x80000000, 0x900f0000,
      0x03000009, 0xc0010000, 0x90e40000, 0xa0e40000,
      0x03000009, 0xc0020000, 0x90e40000, 0xa0e40001,
      0x03000009, 0xc0040000, 0x90e40000, 0xa0e40002,
      0x03000009, 0xc0080000, 0x90e40000, 0xa0e40003,
      0x0000ffff,
    ]) };
    checkPass2('FF Pass 1 -> vs_2_0 m4x4 Pass 2 (EQUAL)', () => { dev.vsObj = vsM4; }, 3);
    checkPass2('FF Pass 1 -> vs_2_0 4x dp4 Pass 2 (EQUAL)', () => { dev.vsObj = vsDp4; }, 3);
  } finally {
    backend.destroy();
  }
});

test('Review-4 #4 & #5: all 6 float formats (FF + SM2) match WebGL channels & FF/SM cache keys isolate sRGB/float/ch', async () => {
  const mem = new GuestMemory({ shared: true });
  const backend = await createSoftBackend(null, () => {}, null, { threads: 1 });
  try {
    const dev = makeMockDevice(mem, { w: 16, h: 16, api9: true });
    const soft = backend.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    // SPECULARENABLE=1 forces float-path FF (canIntFF=false) so RGBA8 vs sRGB vs float would collide if cache key omitted them!
    dev.rs.set(RS.SPECULARENABLE, 1);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
    dev.tss[0].set(TSS.ALPHAOP, TOP.SELECTARG1); dev.tss[0].set(TSS.ALPHAARG1, TA.TEXTURE);
    dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
    dev.samplers[0].set(1, 3); dev.samplers[0].set(2, 3); dev.samplers[0].set(5, 1); dev.samplers[0].set(6, 1); dev.samplers[0].set(7, 0);

    const q = makeRhwVerts([
      { x: 0, y: 0, u: 0.5, v: 0.5 }, { x: 16, y: 0, u: 0.5, v: 0.5 }, { x: 16, y: 16, u: 0.5, v: 0.5 },
      { x: 0, y: 0, u: 0.5, v: 0.5 }, { x: 16, y: 16, u: 0.5, v: 0.5 }, { x: 0, y: 16, u: 0.5, v: 0.5 },
    ]);
    const mkRgba8 = (id, r, g, b, a) => {
      const addr = allocMem(mem, 4 * 4 * 4);
      for (let i = 0; i < 16; i++) {
        const o = addr + i * 4;
        mem.u8[o] = b; mem.u8[o + 1] = g; mem.u8[o + 2] = r; mem.u8[o + 3] = a;
      }
      const lv = { id: id * 10 + 1, width: 4, height: 4, fmt: FMT.A8R8G8B8, usage: 0, pitch: 16, bytes: 64, mem: addr, dirty: true, uploaded: false, level: 0, owner: null };
      const t = { id, fmt: FMT.A8R8G8B8, usage: 0, levels: [lv], levelsClean: false }; lv.owner = t;
      return dev.regCom(t);
    };
    const mkFloatTex = (id, fmt, r, g, b, a) => {
      const pitch = surfacePitch(fmt, 4);
      const bytes = pitch * 4;
      const addr = allocMem(mem, bytes);
      const src = new Float32Array(4 * 4 * 4);
      for (let i = 0; i < 16; i++) { src[i * 4] = r; src[i * 4 + 1] = g; src[i * 4 + 2] = b; src[i * 4 + 3] = a; }
      writeFloatTexels(mem.u8, addr, 4, 4, pitch, fmt, src);
      const lv = { id: id * 10 + 1, width: 4, height: 4, fmt, usage: 0, pitch, bytes, mem: addr, dirty: true, uploaded: false, level: 0, owner: null };
      const t = { id, fmt, usage: 0, levels: [lv], levelsClean: false }; lv.owner = t;
      return dev.regCom(t);
    };
    // ps_2_0: dcl t0.xy; dcl_2d s0; texld r0, t0, s0; mov oC0, r0; end
    const psSample = { code: new Uint32Array([
      0xffff0200,
      0x0200001f, 0x80000000, 0xb0030000,
      0x0200001f, 0x90000000, 0xa00f0800,
      0x03000042, 0x800f0000, 0xb0e40000, 0xa0e40800,
      0x02000001, 0x800f0800, 0x80e40000,
      0x0000ffff,
    ]) };

    const sampleMid = (texPtr, psObj, srgb = 0) => {
      dev.psObj = psObj;
      dev.textures[0] = texPtr;
      dev.samplers[0].set(11, srgb); // Note: intentionally do NOT bump stateVersion/programVersion for sRGB toggle!
      soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
      soft.drawPrimitiveUP(4, 2, q, 28);
      const px = soft.readBackBufferTopDown().px;
      const mid = (8 * 16 + 8) * 4;
      return [px[mid], px[mid + 1], px[mid + 2], px[mid + 3]];
    };

    const tRgba = mkRgba8(9900, 128, 128, 128, 200);
    const floatCases = [
      { name: 'R16F', fmt: FMT.R16F, rgba: [0.25, 0.5, 0.75, 0.4], exp: [64, 255, 255, 255] },
      { name: 'G16R16F', fmt: FMT.G16R16F, rgba: [0.25, 0.5, 0.75, 0.4], exp: [64, 128, 255, 255] },
      { name: 'A16B16G16R16F', fmt: FMT.A16B16G16R16F, rgba: [0.25, 0.5, 0.75, 0.4], exp: [64, 128, 191, 102] },
      { name: 'R32F', fmt: FMT.R32F, rgba: [0.3, 0.6, 0.8, 0.5], exp: [77, 255, 255, 255] },
      { name: 'G32R32F', fmt: FMT.G32R32F, rgba: [0.3, 0.6, 0.8, 0.5], exp: [77, 153, 255, 255] },
      { name: 'A32B32G32R32F', fmt: FMT.A32B32G32R32F, rgba: [0.3, 0.6, 0.8, 0.5], exp: [77, 153, 204, 128] },
    ];
    const floatPtrs = floatCases.map((fc, i) => ({ ...fc, ptr: mkFloatTex(9910 + i, fc.fmt, ...fc.rgba) }));

    // 1) Fixed-function: warm cache with linear RGBA8 first, then toggle sRGB=1 (without version bump!) and test all 6 float formats!
    const ffLin = sampleMid(tRgba, null, 0);
    assert.deepEqual(ffLin, [128, 128, 128, 200], 'FF linear RGBA8');
    const ffSrgb = sampleMid(tRgba, null, 1);
    assert.ok(Math.abs(ffSrgb[0] - 55) <= 2 && ffSrgb[3] === 200, `FF sRGB RGBA8 must linearize 128 -> ~55, got ${ffSrgb}`);
    for (const fc of floatPtrs) {
      const got = sampleMid(fc.ptr, null, 0);
      for (let ch = 0; ch < 4; ch++) {
        assert.ok(Math.abs(got[ch] - fc.exp[ch]) <= 2, `FF ${fc.name} ch${ch}: expected ~${fc.exp[ch]}, got ${got}`);
      }
    }

    // 2) Programmable SM 2.0: warm cache with linear RGBA8 first, then sRGB=1, then all 6 float formats (incl. 4-ch float!)
    const smLin = sampleMid(tRgba, psSample, 0);
    assert.deepEqual(smLin, [128, 128, 128, 200], 'SM2 linear RGBA8');
    const smSrgb = sampleMid(tRgba, psSample, 1);
    assert.ok(Math.abs(smSrgb[0] - 55) <= 2 && smSrgb[3] === 200, `SM2 sRGB RGBA8 must linearize 128 -> ~55, got ${smSrgb}`);
    for (const fc of floatPtrs) {
      const got = sampleMid(fc.ptr, psSample, 0);
      for (let ch = 0; ch < 4; ch++) {
        assert.ok(Math.abs(got[ch] - fc.exp[ch]) <= 2, `SM2 ${fc.name} ch${ch}: expected ~${fc.exp[ch]}, got ${got}`);
      }
    }
  } finally {
    backend.destroy();
  }
});

test('Review-4 #3 & #8: helper respawn never stalls draws while booting; evictedBackings enforces LRU byte cap', async () => {
  const mem = new GuestMemory({ shared: true });
  // #3: Start with 3 threads, kill a helper, start async recover() whose helpers take ~150 ms to report ready.
  // Draws submitted DURING recover() must stay single-threaded with ZERO 5s stall and sync any new pipelines after promotion!
  let holdReady = false;
  const pendingReadies = [];
  const { Worker } = await import('node:worker_threads');
  const backend = await createSoftBackend(null, () => {}, null, {
    threads: 3, waitTimeoutMs: 1500, recoverDelayMs: 60000,
    workerFactory: (url) => {
      const w = new Worker(url);
      if (!holdReady) return w;
      // Delay the 'ready' event to simulate slow worker respawn while Thread 0 keeps rendering!
      const origOn = w.on.bind(w);
      w.on = (ev, fn) => {
        if (ev !== 'message') return origOn(ev, fn);
        return origOn('message', (m) => {
          if (m?.type === 'ready') pendingReadies.push(() => fn(m));
          else fn(m);
        });
      };
      return w;
    },
  });
  try {
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = backend.createDevice(dev);
    const q = makeRhwVerts([
      { x: 0, y: 0, col: 0xff22aa44 }, { x: 32, y: 0, col: 0xff22aa44 }, { x: 32, y: 32, col: 0xff22aa44 },
      { x: 0, y: 0, col: 0xff22aa44 }, { x: 32, y: 32, col: 0xff22aa44 }, { x: 0, y: 32, col: 0xff22aa44 },
    ]);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.DIFFUSE);
    dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, q, 28);
    soft.flushPass(false, true);

    await backend.pool.helpers[0].terminate();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(backend.pool.degraded, true);
    assert.equal(backend.pool.helpers.length, 0);

    // Kick off slow recover() — workers must NOT be published into pool.helpers until ALL send 'ready'!
    holdReady = true;
    const recP = backend.pool.recover();
    // Compile a brand-new PS and draw synchronously WHILE recover() is still booting helpers!
    const t0 = performance.now();
    const psNew = { code: new Uint32Array([0xffff0200, 0x02000001, 0x800f0800, 0xa0e40000, 0x0000ffff]) };
    dev.psObj = psNew; dev.psConst.set([0.2, 0.4, 0.8, 1], 0);
    dev.programVersion++; dev.stateVersion++;
    for (let k = 0; k < 4; k++) {
      soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
      soft.drawPrimitiveUP(4, 2, q, 28);
      soft.flushPass(false, true);
    }
    const elapsedMs = performance.now() - t0;
    assert.ok(elapsedMs < 400, `draws during recover() must NEVER stall waiting for unready helpers (took ${elapsedMs.toFixed(0)} ms)`);
    assert.equal(backend.pool.helpers.length, 0, 'unready helpers must not be exposed before ready');
    assert.equal(backend.pool.activeThreads, 1, 'activeThreads must remain 1 until all helpers ready');

    // Release delayed 'ready' signals -> atomic promotion + pending sync for psNew!
    while (pendingReadies.length < 2) await new Promise((r) => setTimeout(r, 10));
    for (const fire of pendingReadies.splice(0)) fire();
    assert.equal(await recP, true, 'recover() must succeed once all helpers are ready');
    assert.equal(backend.pool.helpers.length, 2);
    assert.equal(backend.pool.activeThreads, 3);
    // Draw with psNew on newly promoted helpers (verifies module registered during boot was synced!)
    dev.psConst.set([0.8, 0.2, 0.6, 1], 0);
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, q, 28);
    const px = soft.readBackBufferTopDown().px;
    const mid = (16 * 32 + 16) * 4;
    assert.ok(Math.abs(px[mid] - 204) <= 2 && Math.abs(px[mid + 1] - 51) <= 2 && Math.abs(px[mid + 2] - 153) <= 2, `recovered helpers must sync pipelines compiled during boot, got ${px.slice(mid, mid + 3)}`);
  } finally {
    backend.destroy();
  }

  // #8: evictedBackings must enforce maxEvictedBytes LRU cap and still reload from guest RAM when snapshot dropped
  const cap = 600 * 1024; // 600 KiB cap -> holds at most 2 of our ~258 KiB (257x257x4) textures!
  const bCap = await createSoftBackend(null, () => {}, null, { threads: 1, initialPages: 560, maxPages: 592, maxEvictedBytes: cap });
  try {
    const dev = makeMockDevice(mem, { w: 32, h: 32, api9: true });
    const soft = bCap.createDevice(dev);
    dev.fvf = FVF.XYZRHW | FVF.DIFFUSE | FVF_TEX1;
    dev.rs.set(RS.CULLMODE, 1); dev.rs.set(RS.ZENABLE, 0);
    dev.tss[0].set(TSS.COLOROP, TOP.SELECTARG1); dev.tss[0].set(TSS.COLORARG1, TA.TEXTURE);
    dev.tss[1].set(TSS.COLOROP, TOP.DISABLE);
    const q = makeRhwVerts([
      { x: 0, y: 0, u: 0.5, v: 0.5 }, { x: 32, y: 0, u: 0.5, v: 0.5 }, { x: 32, y: 32, u: 0.5, v: 0.5 },
      { x: 0, y: 0, u: 0.5, v: 0.5 }, { x: 32, y: 32, u: 0.5, v: 0.5 }, { x: 0, y: 32, u: 0.5, v: 0.5 },
    ]);
    const texs = [];
    for (let k = 0; k < 20; k++) {
      const addr = allocMem(mem, 256 * 256 * 4);
      const r = (k * 12) & 255, g = 255 - ((k * 10) & 255), b = 80;
      for (let i = 0; i < 256 * 256; i++) {
        const o = addr + i * 4;
        mem.u8[o] = b; mem.u8[o + 1] = g; mem.u8[o + 2] = r; mem.u8[o + 3] = 255;
      }
      const lv = { id: 99600 + k * 2, width: 256, height: 256, fmt: FMT.A8R8G8B8, usage: 0, pitch: 1024, bytes: 256 * 256 * 4, mem: addr, dirty: true, uploaded: false, level: 0, owner: null };
      const t = { id: 99600 + k * 2 + 1, fmt: FMT.A8R8G8B8, usage: 0, levels: [lv], levelsClean: false }; lv.owner = t;
      const ptr = dev.regCom(t);
      texs.push({ t, ptr, r, g, b });
      dev.textures[0] = ptr; dev.stateVersion++;
      soft.drawPrimitiveUP(4, 2, q, 28);
      soft.flushPass(false, true);
      assert.ok(soft.res.evictedBytes <= cap, `evictedBytes (${soft.res.evictedBytes}) must never exceed cap (${cap})`);
    }
    assert.ok(soft.res.stats.evictions >= 5, 'must trigger multiple evictions');
    assert.ok(soft.res.stats.evictedDropped >= 3, 'oldest evicted snapshots must be dropped when exceeding cap');
    assert.ok(soft.res.evictedBytes <= cap);
    // Re-draw earliest texture whose snapshot was dropped by LRU cap: must re-upload from intact guest RAM, NOT render black!
    dev.textures[0] = texs[0].ptr; dev.stateVersion++;
    soft.clear(0, 0, 1, 0xff000000, 1.0, 0);
    soft.drawPrimitiveUP(4, 2, q, 28);
    const px = soft.readBackBufferTopDown().px;
    const mid = (16 * 32 + 16) * 4;
    assert.deepEqual([px[mid], px[mid + 1], px[mid + 2]], [texs[0].r, texs[0].g, texs[0].b], 'dropped-snapshot texture must re-upload from guest RAM');
    soft.destroy();
    assert.equal(soft.res.evictedBytes, 0, 'destroy must reset evictedBytes to 0');
  } finally {
    bCap.destroy();
  }
});
