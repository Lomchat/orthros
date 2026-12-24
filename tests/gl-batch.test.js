// WebGL2 consecutive-draw batching (contiguous DrawIndexedPrimitive merge, WEBGL_multi_draw, DrawPrimitiveUP
// triangle-list accumulation) and software-rasterizer secondary float-target throttling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebGLDevice } from '../src/gfx/d3d8-webgl.js';
import { buildTexArraySources, buildInstVcSources, buildInstFfSources } from '../src/gfx/gl-batch-pools.js';
import { optimizeProgramSources, ZONLY_FS } from '../src/gfx/gl-shader-opt.js';
import { FMT } from '../src/win32/d3d8.js';
import { StateTable } from '../src/win32/state-table.js';
const PT = { POINTLIST: 1, LINELIST: 2, LINESTRIP: 3, TRIANGLELIST: 4, TRIANGLESTRIP: 5, TRIANGLEFAN: 6 };

function mockGl({ multiDraw = false, software = false } = {}) {
  const calls = [];
  const extMulti = {
    multiDrawElementsWEBGL(mode, counts, cOff, type, offsets, oOff, count) {
      calls.push(['multiDraw', mode, Array.from(counts.subarray(cOff, cOff + count)), type, Array.from(offsets.subarray(oOff, oOff + count))]);
    },
  };
  const E = (n) => { let v = 0x10000; for (let i = 0; i < n.length; i++) v = (v * 31 + n.charCodeAt(i)) % 0xfff0000; return v + 0x10000; };
  const own = {
    getParameter: (p) => (p === E('RENDERER') ? (software ? 'Google SwiftShader' : 'NVIDIA RTX') : p === E('MAX_TEXTURE_SIZE') ? 4096 : p === E('MAX_COMBINED_TEXTURE_IMAGE_UNITS') ? 32 : p === E('MAX_UNIFORM_BUFFER_BINDINGS') ? 16 : 0),
    getExtension: (n) => (n === 'WEBGL_multi_draw' && multiDraw ? extMulti : n === 'EXT_color_buffer_float' ? {} : null),
    getShaderParameter: () => true, getProgramParameter: (p, q) => (q === E('ACTIVE_UNIFORMS') || q === E('ACTIVE_ATTRIBUTES') ? 0 : true), getUniformLocation: () => ({}),
    getProgramInfoLog: () => '', getShaderInfoLog: () => '', checkFramebufferStatus: () => E('FRAMEBUFFER_COMPLETE'),
    getError: () => 0, isEnabled: () => false,
    drawElements: (mode, count, type, offset) => calls.push(['drawElements', mode, count, type, offset]),
    drawArrays: (mode, first, count) => calls.push(['drawArrays', mode, first, count]),
    clear: (mask) => calls.push(['clear', mask]),
    bufferData: (...a) => calls.push(['bufferData', a[1]?.byteLength ?? a[4] ?? 0]),
  };
  const gl = Object.create(new Proxy({}, {
    get(t, k, recv) {
      if (typeof k !== 'string') return undefined;
      let v;
      if (/^[A-Z0-9_]+$/.test(k)) v = k === 'TEXTURE0' ? 0x84c0 : E(k);
      else if (own[k]) v = own[k];
      else if (k.startsWith('create') || k === 'fenceSync') v = () => ({});
      else v = () => {};
      Object.defineProperty(recv, k, { value: v, writable: true });
      return v;
    },
  }));
  return Object.assign(gl, { canvas: { width: 800, height: 600 }, drawingBufferWidth: 800, drawingBufferHeight: 600, calls });
}

function fakeDevice(mem, { api9 = true } = {}) {
  const rt = { id: 1, width: 800, height: 600, fmt: FMT.A8R8G8B8 };
  const vb = { id: 10, mem: 0x1000, length: 4096, dirty: false, dirtyRange: false };
  const ib = { id: 11, mem: 0x2000, length: 4096, fmt: FMT.INDEX16, dirty: false, dirtyRange: false };
  const comMap = new Map([[100, vb], [200, ib]]);
  const com = { implAt: (p) => comMap.get(p) ?? null };
  const dev = {
    api9,
    pp: { width: 800, height: 600 },
    backBuffers: [rt],
    renderTarget: rt,
    depthTarget: null,
    viewport: { x: 0, y: 0, w: 800, h: 600, minZ: 0, maxZ: 1 },
    scissor: null,
    rs: new StateTable(256),
    tss: Array.from({ length: 8 }, () => new StateTable(40)),
    samplers: api9 ? Array.from({ length: 16 }, () => new StateTable(16)) : undefined,
    textures: new Array(16).fill(0),
    transforms: new Map(),
    transformSlotVersion: new Map(),
    transformAllVersion: 1,
    lights: new Map(),
    lightEnabled: new Set(),
    material: new Float32Array(17),
    streams: [{ vb: 100, offset: 0, stride: 12, freq: 1 }],
    indices: { ib: 200, base: 0 },
    freqMask: 0,
    fvf: 0x002, // D3DFVF_XYZ
    vertexDecl: null,
    vsObj: null,
    psObj: null,
    vsConst: new Float32Array(1024),
    psConst: new Float32Array(1024),
    vsConstI: new Int32Array(64),
    psConstI: new Int32Array(64),
    vsConstB: new Uint8Array(16),
    psConstB: new Uint8Array(16),
    stateVersion: 1, programVersion: 1, transformVersion: 1, constVersion: 1,
    vsConstVersion: 1, psConstVersion: 1, viewportVersion: 1, lightVersion: 1,
    proc: { mem }, com,
    vm: { mem, com },
  };
  return { dev, vb, ib, rt };
}

test('drawIndexedPrimitive merges contiguous index ranges into one gl.drawElements and flushes on state change or clear', () => {
  const mem = { u8: new Uint8Array(0x10000) };
  const gl = mockGl({ multiDraw: false });
  const { dev } = fakeDevice(mem);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100; // past first-64 error-check warmup
  gl.calls.length = 0;

  // 3 contiguous TRIANGLELIST draws: indices [0..6), [6..12), [12..18)
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 18, 0, 2, 0);
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 18, 6, 2, 0);
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 18, 12, 2, 0);
  assert.equal(gl.calls.filter((c) => c[0] === 'drawElements').length, 0, 'batched until flush');
  assert.equal(gfx.stats.batchedDraws, 2);

  // State change triggers flush of the merged 18-index draw, then starts a new batch
  dev.stateVersion++;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 18, 24, 1, 0);
  gfx.clear(0, 0, 1, 0, 1, 0);
  const de = gl.calls.filter((c) => c[0] === 'drawElements');
  assert.equal(de.length, 2);
  assert.equal(de[0][2], 18, '3 contiguous draws merged into 18 indices');
  assert.equal(de[0][4], 0);
  assert.equal(de[1][2], 3);
  assert.equal(de[1][4], 24 * 2);
});

test('drawIndexedPrimitive uses WEBGL_multi_draw for non-contiguous ranges with identical state', () => {
  const mem = { u8: new Uint8Array(0x10000) };
  const gl = mockGl({ multiDraw: true });
  const { dev } = fakeDevice(mem);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  gl.calls.length = 0;

  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 30, 0, 2, 0);
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 30, 20, 3, 0);
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 30, 50, 1, 0);
  gfx.endScene();

  const md = gl.calls.filter((c) => c[0] === 'multiDraw');
  assert.equal(md.length, 1);
  assert.deepEqual(md[0][2], [6, 9, 3]);
  assert.deepEqual(md[0][4], [0, 40, 100]);
  assert.equal(gfx.stats.batchedDraws, 2);
});

test('drawPrimitiveUP(TRIANGLELIST) accumulates consecutive draws into one upload and drawArrays', () => {
  const mem = { u8: new Uint8Array(0x10000) };
  const gl = mockGl();
  const { dev } = fakeDevice(mem);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  gl.calls.length = 0;

  gfx.drawPrimitiveUP(PT.TRIANGLELIST, 1, 0x3000, 12);
  gfx.drawPrimitiveUP(PT.TRIANGLELIST, 2, 0x3100, 12);
  gfx.flushBatch();

  const da = gl.calls.filter((c) => c[0] === 'drawArrays');
  assert.equal(da.length, 1);
  assert.equal(da[0][3], 9, '3 + 6 vertices merged into 1 drawArrays');
  assert.equal(gfx.stats.batchedDraws, 1);
});

test('full quality is the default on software GPUs: native scale, full filtering, all shadow maps', () => {
  const u8 = new Uint8Array(0x10000), mem = { u8, u32: new Uint32Array(u8.buffer) };
  const smpParams = [];
  const gl = mockGl({ software: true });
  gl.getExtension = (n) => (n === 'EXT_texture_filter_anisotropic' ? { TEXTURE_MAX_ANISOTROPY_EXT: 0x84fe } : n === 'EXT_color_buffer_float' ? {} : null);
  gl.samplerParameteri = (_s, p, v) => smpParams.push([p, v]);
  gl.samplerParameterf = (_s, p, v) => smpParams.push([p, v]);
  const { dev, rt } = fakeDevice(mem);
  const tex = { id: 50, fmt: FMT.A8R8G8B8, width: 4, height: 4, usage: 0, levels: [{ id: 51, width: 4, height: 4, fmt: FMT.A8R8G8B8, mem: 0x4000, pitch: 16, dirty: false, uploaded: true, owner: null }, { id: 52, width: 2, height: 2, fmt: FMT.A8R8G8B8, mem: 0x4100, pitch: 8, dirty: false, uploaded: true, owner: null }] };
  tex.levels[0].owner = tex; tex.levels[1].owner = tex; tex.levelsClean = true;
  dev.com.implAt = (p) => (p === 300 ? tex : p === 100 ? { id: 10, mem: 0x1000, length: 4096, dirty: false, dirtyRange: false } : p === 200 ? { id: 11, mem: 0x2000, length: 4096, fmt: FMT.INDEX16, dirty: false, dirtyRange: false } : null);
  dev.textures[0] = 300;
  dev.samplers[0].set(6, 3); // MINFILTER = ANISOTROPIC
  dev.samplers[0].set(7, 2); // MIPFILTER = LINEAR (trilinear)
  dev.samplers[0].set(10, 8); // MAXANISOTROPY = 8
  let busy = 0;
  const gfx = new WebGLDevice(gl, dev, { software: true, busySource: { get busyMs() { return busy; } } });
  assert.equal(gfx.rscale, 1, 'native render scale by default on software');
  assert.equal(gfx.targetScale({ id: 99, width: 1024, height: 1024, fmt: FMT.R32F, usage: 1 }), 1, 'shadow map unscaled by default');
  // Simulate 25 heavy frames (200 ms each): shadow period must remain 1 by default
  for (let i = 0; i < 25; i++) { busy += 200; gfx.present(); }
  assert.equal(gfx.swShadowPeriod, 1, 'every shadow map rendered every frame by default');
  // Draw once and verify trilinear + 8x anisotropy were requested
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0);
  assert.ok(smpParams.some(([p, v]) => p === gl.TEXTURE_MIN_FILTER && v === gl.LINEAR_MIPMAP_LINEAR), 'trilinear mip filtering kept by default');
  assert.ok(smpParams.some(([p, v]) => p === 0x84fe && v === 8), 'anisotropic filtering kept by default');
  void rt;
});

test('software rasterizer throttles secondary float targets (shadow maps) only after first render and never the backbuffer', () => {
  const mem = { u8: new Uint8Array(0x10000) };
  const gl = mockGl({ software: true });
  const { dev, rt } = fakeDevice(mem);
  const shadowRt = { id: 99, width: 512, height: 512, fmt: FMT.R32F };
  let busy = 0;
  const gfx = new WebGLDevice(gl, dev, { software: true, busy: () => busy });
  gfx.frame = 30;
  gfx.swShadowPeriod = 2;

  // Backbuffer is never skipped
  dev.renderTarget = rt;
  assert.equal(gfx.skipSecondaryFloat(), false);

  // Secondary float RT: first render must NEVER be skipped
  dev.renderTarget = shadowRt;
  assert.equal(gfx.skipSecondaryFloat(), false);
  gfx.clear(0, 0, 1, 0, 1, 0);
  assert.equal(gfx.fbos.get(shadowRt.id).shadowRendered, 1);
  assert.equal(gfx.fbos.get(shadowRt.id).shadowFrame, 30);

  // Same frame: never skipped mid-pass
  assert.equal(gfx.skipSecondaryFloat(), false);

  // Next frame (delta 1 < period 2): skipped, reusing previous frame's shadow map
  gfx.frame = 31;
  assert.equal(gfx.skipSecondaryFloat(), true);

  // Frame 32 (delta 2 >= period 2): refreshed
  gfx.frame = 32;
  assert.equal(gfx.skipSecondaryFloat(), false);
});

test('StaticGeoPool merges distinct static VBs/IBs and invalidates cleanly on bufferUpdated', () => {
  const u8 = new Uint8Array(0x10000), mem = { u8 };
  const gl = mockGl();
  const { dev } = fakeDevice(mem);
  const vb1 = { id: 21, mem: 0x1000, length: 120, usage: 0, dirty: false, dirtyRange: false };
  const ib1 = { id: 22, mem: 0x2000, length: 64, usage: 0, fmt: FMT.INDEX16, dirty: false, dirtyRange: false };
  const vb2 = { id: 23, mem: 0x3000, length: 120, usage: 0, dirty: false, dirtyRange: false };
  const ib2 = { id: 24, mem: 0x4000, length: 64, usage: 0, fmt: FMT.INDEX16, dirty: false, dirtyRange: false };
  dev.com.implAt = (p) => ({ 101: vb1, 102: ib1, 103: vb2, 104: ib2 }[p] ?? null);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  gl.calls.length = 0;

  dev.streams[0] = { vb: 101, offset: 0, stride: 12, freq: 1 }; dev.indices = { ib: 102, base: 0 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 10, 0, 2, 0);
  dev.streams[0] = { vb: 103, offset: 0, stride: 12, freq: 1 }; dev.indices = { ib: 104, base: 0 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 10, 0, 3, 0);
  gfx.flushBatch();

  const de = gl.calls.filter((c) => c[0] === 'drawElements');
  assert.equal(de.length, 1, '2 static-VB draws merged into 1 drawElements');
  assert.equal(de[0][2], 15, '6 + 9 indices');
  assert.equal(gfx.stats.batchedDraws, 1);

  // Mutating vb1 invalidates it and prevents future pooling of vb1
  gfx.bufferUpdated(vb1, 0, 12);
  assert.equal(gfx.staticPool.canPoolVb(vb1, 12), false);
});

test('ORTHROS_GL_DYN_SLICE orphans small dirty slices of large dynamic buffers and flushes deferred ranges on fallback', () => {
  const u8 = new Uint8Array(0x40000), mem = { u8 };
  const gl = mockGl();
  const subCalls = [];
  gl.bufferSubData = (_t, off, src, srcOff, len) => subCalls.push([off, len ?? src?.byteLength ?? 0]);
  const { dev } = fakeDevice(mem);
  const bigVb = { id: 41, mem: 0x1000, length: 65536, usage: 0x200, dirty: false, dirtyRange: false };
  const bigIb = { id: 42, mem: 0x18000, length: 32768, usage: 0x200, fmt: FMT.INDEX16, dirty: false, dirtyRange: false };
  dev.com.implAt = (p) => (p === 100 ? bigVb : p === 200 ? bigIb : null);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;

  // Initial full upload populates g.buf
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 6, 0, 2, 0);
  gfx.flushBatch();
  subCalls.length = 0; gl.calls.length = 0;

  // Dirty small slice at baseVertex=100 (offset 1200..1272) and index slice [200..206) (bytes 400..412):
  // write indices [0..5] into bigIb at start=200 (0x18000 + 400) so scanned range matches [100..106)
  for (let k = 0; k < 6; k++) { u8[0x18000 + 400 + k * 2] = k; u8[0x18000 + 400 + k * 2 + 1] = 0; }
  gfx.bufferUpdated(bigVb, 1200, 72);
  gfx.bufferUpdated(bigIb, 400, 12);
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 6, 200, 2, 100);
  gfx.flushBatch();
  assert.equal(subCalls.length, 0, 'sliced dynamic VB & IB avoided bufferSubData');
  const de1 = gl.calls.filter((c) => c[0] === 'drawElements');
  assert.equal(de1.length, 1);
  assert.equal(de1[0][4], 0, 'sliced IB draw offset rebased to 0');

  // If indices actually reference vertex 20 (outside dirty slice [100..106)) despite understated numV=2,
  // tryDynSlice MUST fall back to g.buf (flushing deferred [1200..1272)) instead of slicing!
  u8[0x18000 + 400 + 4] = 20;
  gfx.bufferUpdated(bigVb, 1200, 72);
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 2, 200, 2, 100);
  gfx.flushBatch();
  assert.deepEqual(subCalls, [[1200, 72]], 'understated numV detected via index scan, deferred slice flushed cleanly');

  // Later draw reading an older IB range [0..6) outside the current IB slice flushes deferred IB range [400..412)
  subCalls.length = 0;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 6, 0, 2, 0);
  gfx.flushBatch();
  assert.deepEqual(subCalls, [[400, 12]], 'deferred dirty IB range flushed cleanly into g.buf on fallback');
});

test('TexArray and Auto-Instancing source rewriters preserve static and relative u_vc semantics', () => {
  const ta = buildTexArraySources(
    '#version 300 es\nin vec3 a_pos;\nvoid main() {\n  gl_Position = vec4(a_pos, 1.0);\n}',
    '#version 300 es\nprecision highp float;\nuniform sampler2D u_tex0;\nuniform sampler2D u_tex1;\nout vec4 fragColor;\nvoid main() {\n  fragColor = texture(u_tex0, vec2(0.5)) * texture(u_tex1, vec2(0.5));\n}',
    [0, 1],
  );
  assert.ok(ta && ta.vs.includes('flat out vec2 v_texArrL;') && ta.fs.includes('uniform sampler2DArray u_tex0;') && ta.fs.includes('vec3(vec2(0.5), v_texArrL.x)') && ta.fs.includes('vec3(vec2(0.5), v_texArrL.y)'));
  assert.ok(ta.fs.indexOf('precision highp sampler2DArray;') < ta.fs.indexOf('uniform sampler2DArray'), 'precision declared before sampler2DArray');

  const instRel = buildInstVcSources(
    '#version 300 es\nlayout(std140) uniform UboVC { vec4 u_vc[256]; };\nvoid main() {\n  ivec4 a0 = ivec4(0);\n  vec4 a = u_vc[19] + u_vc[clamp(10 + a0.w, 0, 255)] + u_vc[0];\n}',
    16, 8,
  );
  assert.ok(instRel && instRel.includes('u_inst[gl_InstanceID * 8 + 3]') && instRel.includes('_vc(clamp(10 + a0.w, 0, 255))') && instRel.includes('u_vc[0]'));

  const instFf = buildInstFfSources(
    '#version 300 es\nlayout(std140) uniform UboFF { mat4 f_world[4]; mat4 f_view; mat4 f_proj; };\nvoid main() {\n  vec4 posWorld = f_world[0] * vec4(0.0, 0.0, 0.0, 1.0);\n  gl_Position = f_proj * (f_view * posWorld);\n}',
  );
  assert.ok(instFf && instFf.includes('uniform vec4 u_inst[') && instFf.includes('_iw0') && !instFf.includes('f_world[0]'));
});

test('gl-shader-opt prunes varyings, fuses sqrt/pow guard, hoists lazy textureGrad and composes with TexArray', () => {
  const vs = `#version 300 es
precision highp float;
in vec4 a_s0_0;
layout(std140) uniform UboVC { vec4 u_vc[256]; };
out vec4 v_color0; out vec4 v_color1; out float v_fog;
out vec4 v_tex0; out vec4 v_tex1; out vec4 v_tex7;
void main() {
  vec4 oPos = a_s0_0, oD0 = vec4(1.0), oD1 = vec4(0.0), oFog = vec4(1.0);
  vec4 oT0 = a_s0_0, oT1 = a_s0_0, oT7 = vec4(0.0);
  oT7.x = (vec4(dot(a_s0_0, u_vc[5]))).x;
  gl_Position = oPos;
  v_color0 = oD0; v_color1 = oD1; v_fog = oFog.x;
  v_tex0 = oT0; v_tex1 = oT1; v_tex7 = oT7;
}`;
  const fs = `#version 300 es
precision highp float;
in vec4 v_color0; in vec4 v_color1; in float v_fog;
in vec4 v_tex0; in vec4 v_tex1; in vec4 v_tex7;
uniform sampler2D u_tex0; uniform sampler2D u_tex2; uniform sampler2D u_tex4; uniform sampler2D u_tex5;
out vec4 fragColor;
void main() {
  vec4 oC0 = vec4(0.0);
  vec4 r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0), r5 = vec4(0.0), r6 = vec4(0.0);
  vec4 t0 = v_tex0; vec4 t1 = v_tex1;
  vec4 c0 = vec4(0.0, 1.0, 1200.0, 0.5);
  r0 = texture(u_tex2, (t1.xyzw).xy);
  r2 = texture(u_tex0, (t0.xyzw).xy);
  r5 = texture(u_tex4, (t0.xyzw).xy);
  r6 = texture(u_tex5, (t0.xyzw).xy);
  r1.w = (vec4(inversesqrt(abs((r2.xxxx).x)))).w;
  r1.z = (vec4(1.0 / (r1.wwww).x)).z;
  r2.w = (vec4(pow(abs((r1.zzzz).x), (c0.zzzz).x))).w;
  r5.xyz = (mix(r6.xyzw, r5.xyzw, vec4(greaterThanEqual(r2.wwww, vec4(0.0))))).xyz;
  r1.xyz = (r5.xyzw * r2.xyzw).xyz;
  r0.xyz = (r0.xxxx * r1.xyzw).xyz;
  r0.w = (v_color0.wwww).w;
  oC0 = r0.xyzw;
  vec4 result = oC0;
  fragColor = result;
}`;
  const opt = optimizeProgramSources(vs, fs, { pruneVary: true, shaderOpt: true, lazyTex: true });
  // v_tex7, v_color1, v_fog pruned; v_color0 shrunk to float; v_tex0/1 shrunk to vec2; dead oT7 eliminated
  assert.ok(!opt.vs.includes('v_tex7') && !opt.vs.includes('oT7') && !opt.vs.includes('v_fog'));
  assert.ok(opt.vs.includes('out float v_color0;') && opt.vs.includes('out vec2 v_tex0;'));
  // sqrt fusion, exact pow underflow guard, zero-mask early-out, conditional textureGrad
  assert.ok(opt.fs.includes('sqrt(abs('), 'rsq+rcp fused to sqrt');
  assert.ok(opt.fs.includes('0.917004'), 'IEEE-754 pow underflow guard present');
  assert.ok(opt.fs.includes('_zmask.x == 0.0'), 'zero-mask early-out hoisted');
  assert.ok(opt.fs.includes('textureGrad(u_tex4,') && opt.fs.includes('textureGrad(u_tex5,'), 'lazy conditional textureGrad');
  // TexArray composes cleanly on top of textureGrad
  const ta = buildTexArraySources(opt.vs, opt.fs, [0]);
  assert.ok(ta && ta.fs.includes('uniform sampler2DArray u_tex0;') && ta.fs.includes('textureGrad(u_tex0, vec3('));
  // Z-only empty FS strips all varyings
  const z = optimizeProgramSources(vs, ZONLY_FS, { pruneVary: true, shaderOpt: true, lazyTex: true });
  assert.ok(!z.vs.includes('out '), 'Z-only VS has 0 varyings');
  // Relative-indexed u_vc[clamp(...)] narrows cleanly without vec3/vec4 mismatch
  const relVs = `#version 300 es\nprecision highp float;\nin vec4 a_s0_0;\nlayout(std140) uniform UboVC { vec4 u_vc[256]; };\nvoid main() {\n  ivec4 a0 = ivec4(0);\n  vec4 r0 = vec4(0.0), r1 = vec4(0.0);\n  r1.xyz = (r0.wwww * u_vc[clamp(0 + a0.x, 0, 255)].xyzw + a_s0_0.xyzw).xyz;\n  r0.w = (u_vc[clamp(23 + a0.w, 0, 255)].xxxx).w;\n  gl_Position = vec4(r1.xyz, r0.w);\n}`;
  const relOpt = optimizeProgramSources(relVs, ZONLY_FS, { pruneVary: true, shaderOpt: true, lazyTex: false });
  assert.ok(relOpt.vs.includes('u_vc[clamp(0 + a0.x, 0, 255)].xyz') && relOpt.vs.includes('u_vc[clamp(23 + a0.w, 0, 255)].x;'), relOpt.vs);

  // Zero-textureGrad quad-uniform optimizations (Q1 select, Q2 alpha-test, Q3 shroud+water, varying dedup/const, guarded pow)
  const qVs = `#version 300 es
precision highp float;
in vec2 a_tex0;
out vec4 v_color0; out vec4 v_color1; out vec4 v_tex0; out vec4 v_tex1; out vec4 v_tex2;
void main() {
  gl_Position = vec4(a_tex0, 0.0, 1.0);
  v_color0 = vec4(a_tex0, 0.0, 1.0);
  v_color1 = vec4(0.0);
  v_tex0 = vec4(a_tex0, 0.0, 1.0);
  v_tex1 = vec4(a_tex0, 0.0, 1.0);
  v_tex2 = vec4(a_tex0, 0.0, 1.0);
}`;
  const qFs = `#version 300 es
precision highp float;
in vec4 v_color0; in vec4 v_color1; in vec4 v_tex0; in vec4 v_tex1; in vec4 v_tex2;
uniform sampler2D u_tex0; uniform sampler2D u_tex2; uniform sampler2D u_tex4; uniform sampler2D u_tex5;
uniform vec4 u_pc[32];
out vec4 fragColor;
void main() {
  vec4 oC0 = vec4(0.0);
  vec4 r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0), r3 = vec4(0.0), r5 = vec4(0.0), r6 = vec4(0.0);
  vec4 t0 = v_tex0; vec4 t1 = v_tex1; vec4 t2 = v_tex2;
  r0.xy = t1.xy;
  r0 = texture(u_tex2, r0.xy);
  r2 = texture(u_tex0, t0.xy);
  r5 = texture(u_tex4, t2.xy);
  r6 = texture(u_tex5, t2.xy);
  r1.w = (r2.x > 0.0 ? 1.0 : 0.0);
  r3.w = pow(abs(r2.x), u_pc[8].x);
  r1.w = r3.w * r1.w;
  r5.xyz = (r1.w >= 0.0 ? r5.xyz : r6.xyz);
  r1.xyz = r5.xyz * r2.xyz + v_color1.xyz;
  r0.xyz = r0.x * r1.xyz;
  r0.w = v_color0.w;
  oC0 = r0.xyzw;
  vec4 result = oC0;
  fragColor = result;
}`;
  const qOpt = optimizeProgramSources(qVs, qFs, { pruneVary: true, shaderOpt: true, quadOpt: true, lazyTex: false });
  assert.ok(!qOpt.vs.includes('v_color1') && !qOpt.vs.includes('v_tex1') && !qOpt.vs.includes('v_tex2'), 'constant & duplicate varyings removed');
  assert.ok(qOpt.fs.includes('(r2.x > 0.0 ? pow(r2.x, u_pc[8].x) : 0.0)'), 'dynamic pow guarded by positive flag');
  assert.ok(qOpt.fs.includes('vec4 _zmask = texture(u_tex2,') && qOpt.fs.includes('_zq == 0.0'), 'quad-uniform shroud early-out emitted');
  assert.ok(qOpt.fs.includes('float _qd = abs(dFdx(_qs))') && !qOpt.fs.includes('textureGrad('), 'quad-uniform select emitted with zero textureGrad');
  const qTa = buildTexArraySources(qOpt.vs, qOpt.fs, [4, 5]);
  assert.ok(qTa && qTa.fs.includes('uniform sampler2DArray u_tex4;') && qTa.fs.includes('vec3(t2.xy, v_texArrL.x)'), 'TexArray composes cleanly with quadOpt');

  // Quad-uniform alpha-test early discard (Q2)
  const atFs = `#version 300 es
precision highp float;
in vec4 v_color0; in vec2 v_tex0; in vec2 v_tex1; in vec2 v_tex2;
uniform sampler2D u_tex0; uniform sampler2D u_tex1; uniform sampler2D u_tex2;
layout(std140) uniform UboGlobal { vec4 g_viewport; vec4 g_vpAux; vec4 g_depthAlpha; vec4 g_fog; vec4 g_fogColor; vec4 g_tfactor; vec4 g_ambient; vec4 g_pad; };
out vec4 fragColor;
void main() {
  vec4 oC0 = vec4(0.0);
  vec4 r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0);
  r2 = texture(u_tex2, v_tex2.xy);
  r0 = texture(u_tex0, v_tex0.xy);
  r1 = texture(u_tex1, v_tex1.xy);
  r0 = r0.xyzw * v_color0.xyzw;
  r0.xyz = r2.xyz * r0.xyz;
  r0 = r1.xyzw * r0.xyzw;
  oC0 = r0.xyzw;
  vec4 result = oC0;
  { float a = floor(clamp(result.a, 0.0, 1.0) * 255.0 + 0.5); float r = g_depthAlpha.w; if (!(a >= r)) discard; }
  fragColor = result;
}`;
  const atOpt = optimizeProgramSources(qVs, atFs, { pruneVary: false, shaderOpt: false, quadOpt: true, lazyTex: false });
  assert.ok(atOpt.fs.includes('if (_at_q == 0.0) discard;') && atOpt.fs.includes('if (_at_alive < 0.5) discard;') && !atOpt.fs.includes('textureGrad('), 'quad-uniform alpha-test early discard with zero textureGrad');
});
