// WebGL2 consecutive-draw batching (contiguous DrawIndexedPrimitive merge, WEBGL_multi_draw, DrawPrimitiveUP
// triangle-list accumulation) and software-rasterizer secondary float-target throttling.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WebGLDevice, createWebGLBackend } from '../src/gfx/d3d8-webgl.js';
import { buildTexArraySources, buildInstVcSources, buildInstFfSources } from '../src/gfx/gl-batch-pools.js';
import { optimizeProgramSources, ZONLY_FS } from '../src/gfx/gl-shader-opt.js';
import { translatePixelShader, RS, TS_WORLD } from '../src/gfx/d3d8-shaders.js';
import { PROGRAM_GLSL_VERSION, ffKeyRegenerable, programRecipe, codeToText } from '../src/gfx/program-id.js';
import { Replayer } from '../src/gfx/d3d-mirror.js';
import { RenderLink, Recorder } from '../src/gfx/d3d-recorder.js';
import { FMT } from '../src/win32/d3d8.js';
import { StateTable } from '../src/win32/state-table.js';
import { d3dEnv } from './d3d-random.js';
import { fakeGl, firstDifference } from './fake-gl.js';
const PT = { POINTLIST: 1, LINELIST: 2, LINESTRIP: 3, TRIANGLELIST: 4, TRIANGLESTRIP: 5, TRIANGLEFAN: 6 };

function mockGl({ multiDraw = false, software = false, parallel = false, arrayLayers = 256, failLink = null } = {}) {
  const calls = [];
  const extMulti = {
    multiDrawElementsWEBGL(mode, counts, cOff, type, offsets, oOff, count) {
      calls.push(['multiDraw', mode, Array.from(counts.subarray(cOff, cOff + count)), type, Array.from(offsets.subarray(oOff, oOff + count))]);
    },
  };
  const E = (n) => { let v = 0x10000; for (let i = 0; i < n.length; i++) v = (v * 31 + n.charCodeAt(i)) % 0xfff0000; return v + 0x10000; };
  const extPar = { COMPLETION_STATUS_KHR: E('COMPLETION_STATUS_KHR') };
  const uboIdx = { UboGlobal: 0, UboFF: 1, UboInst: 2, UboVC: 3, UboPC: 4 };
  const shSrc = new WeakMap(), progSh = new WeakMap(), progDeleted = new WeakSet();
  const uboBindings = new WeakMap(), uboData = new Map();
  let curUboBuf = null;
  const own = {
    getParameter: (p) => (p === E('RENDERER') ? (software ? 'Google SwiftShader' : 'NVIDIA RTX') : p === E('MAX_TEXTURE_SIZE') ? 4096 : p === E('MAX_COMBINED_TEXTURE_IMAGE_UNITS') ? 32 : p === E('MAX_UNIFORM_BUFFER_BINDINGS') ? 16 : p === E('MAX_ARRAY_TEXTURE_LAYERS') ? arrayLayers : p === E('MAX_VERTEX_UNIFORM_VECTORS') ? 256 : 0),
    getExtension: (n) => (n === 'WEBGL_multi_draw' && multiDraw ? extMulti : n === 'KHR_parallel_shader_compile' && parallel ? extPar : n === 'EXT_color_buffer_float' ? {} : null),
    getUniformBlockIndex: (_p, n) => (n in uboIdx ? uboIdx[n] : 0xffffffff),
    shaderSource: (sh, s) => shSrc.set(sh, s),
    attachShader: (p, sh) => { (progSh.get(p) ?? progSh.set(p, []).get(p)).push(sh); },
    deleteProgram: (p) => { progDeleted.add(p); calls.push(['deleteProgram', p]); },
    getShaderParameter: () => true,
    getProgramParameter: (p, q) => {
      if (q === E('ACTIVE_UNIFORMS') || q === E('ACTIVE_ATTRIBUTES')) return 0;
      if (q === E('LINK_STATUS') && failLink) {
        const shs = progSh.get(p) ?? [];
        if (failLink(shSrc.get(shs[0]) ?? '', shSrc.get(shs[1]) ?? '')) return false;
      }
      return true;
    },
    getUniformLocation: () => ({}),
    getProgramInfoLog: () => '', getShaderInfoLog: () => '', checkFramebufferStatus: () => E('FRAMEBUFFER_COMPLETE'),
    getError: () => 0, isEnabled: () => false,
    bindBufferBase: (t, idx, b) => { if (t === E('UNIFORM_BUFFER') && b) uboBindings.set(b, idx); },
    bindBuffer: (t, b) => { if (t === E('UNIFORM_BUFFER')) curUboBuf = b; },
    texStorage3D: (...a) => calls.push(['texStorage3D', ...a]),
    vertexAttribPointer: (...a) => calls.push(['vertexAttribPointer', ...a]),
    useProgram: (p) => calls.push(['useProgram', p]),
    drawElements: (mode, count, type, offset) => calls.push(['drawElements', mode, count, type, offset]),
    drawElementsInstanced: (mode, count, type, offset, n) => calls.push(['drawElementsInstanced', mode, count, type, offset, n]),
    drawArrays: (mode, first, count) => calls.push(['drawArrays', mode, first, count]),
    clear: (mask) => calls.push(['clear', mask]),
    bufferData: (...a) => {
      if (a[0] === E('UNIFORM_BUFFER') && curUboBuf && ArrayBuffer.isView(a[1])) {
        const idx = uboBindings.get(curUboBuf);
        if (idx !== undefined) uboData.set(idx, new Float32Array(a[1].buffer.slice(a[1].byteOffset, a[1].byteOffset + a[1].byteLength)));
      }
      calls.push(['bufferData', a[1]?.byteLength ?? a[4] ?? 0]);
    },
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
  return Object.assign(gl, { canvas: { width: 800, height: 600 }, drawingBufferWidth: 800, drawingBufferHeight: 600, calls, progDeleted, uboData });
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
  gfx.flushBatch();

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
  // Default optimizeProgramSources keeps quadOpt OFF
  const defOpt = optimizeProgramSources(qVs, atFs, { pruneVary: false, shaderOpt: false });
  assert.ok(!defOpt.fs.includes('_at_q'), 'quadOpt disabled by default');
});

// Regression tests for independent review scenarios 1-9 and minor fixes
test('scenario 1: ps_1_x t# and ps_2_0 overwritten r# alpha-test hoisting follow exact write order', () => {
  const vs = '#version 300 es\nin vec2 a_tex0;\nout vec4 v_tex0; out vec4 v_tex1;\nvoid main() { gl_Position = vec4(a_tex0, 0.0, 1.0); v_tex0 = vec4(a_tex0, 0.0, 1.0); v_tex1 = vec4(a_tex0, 0.0, 1.0); }';
  // ps_1_1: tex t0; tex t1; mul r0.rgb, t0, t1; +mov r0.a, t0.a with alpha test (>=)
  const ps11 = `#version 300 es
precision highp float;
in vec4 v_tex0; in vec4 v_tex1;
uniform sampler2D u_tex0; uniform sampler2D u_tex1;
uniform float u_alphaRef;
out vec4 fragColor;
void main() {
  vec4 r0 = vec4(0.0);
  vec4 t0 = v_tex0; vec4 t1 = v_tex1;
  t0 = texture(u_tex0, t0.xy);
  t1 = texture(u_tex1, t1.xy);
  r0.xyz = (t0.xyzw * t1.xyzw).xyz;
  r0.w = (t0.wwww).w;
  vec4 result = r0;
  { float a = floor(clamp(result.a, 0.0, 1.0) * 255.0 + 0.5); float r = floor(u_alphaRef * 255.0 + 0.5); if (!(a >= r)) discard; }
  fragColor = result;
}`;
  for (const mode of [{ lazyTex: true, quadOpt: false }, { lazyTex: false, quadOpt: true }]) {
    const out = optimizeProgramSources(vs, ps11, { pruneVary: false, shaderOpt: true, ...mode });
    assert.ok(out.fs.includes('float _aw_t0 = _at_t0.w;') && out.fs.includes('float _aw_r0 = _aw_t0;'), `ps_1_x reads sampled _at_t0.w, not texcoord t0.w:\n${out.fs}`);
  }
  // ps_2_0: r0.w computed first, then r0 reloaded by texld; hoisted alpha must test new sampled alpha, not old r0.w
  const ps20 = `#version 300 es
precision highp float;
in vec4 v_tex0; in vec4 v_tex1; in vec4 v_color0;
uniform sampler2D u_tex0; uniform sampler2D u_tex1;
uniform float u_alphaRef;
out vec4 fragColor;
void main() {
  vec4 oC0 = vec4(0.0), r0 = vec4(0.0), r1 = vec4(0.0), r2 = vec4(0.0);
  vec4 t0 = v_tex0; vec4 t1 = v_tex1;
  r0.w = v_color0.w;
  r1.w = r0.w;
  r0 = texture(u_tex0, t0.xy);
  r2 = texture(u_tex1, t1.xy);
  r0.xyz = r0.xyz * r2.xyz;
  r0.w = r0.w * r1.w;
  oC0 = r0;
  vec4 result = oC0;
  { float a = floor(clamp(result.a, 0.0, 1.0) * 255.0 + 0.5); float r = floor(u_alphaRef * 255.0 + 0.5); if (!(a >= r)) discard; }
  fragColor = result;
}`;
  for (const mode of [{ lazyTex: true, quadOpt: false }, { lazyTex: false, quadOpt: true }]) {
    const out = optimizeProgramSources(vs, ps20, { pruneVary: false, shaderOpt: false, ...mode });
    const iOld = out.fs.indexOf('float _aw_r0 = v_color0.w;');
    const iCopy = out.fs.indexOf('float _aw_r1 = _aw_r0;');
    const iReload = out.fs.indexOf('_aw_r0 = _at_t0.w;');
    const iMul = out.fs.indexOf('_aw_r0 = _aw_r0 * _aw_r1;');
    assert.ok(iOld > 0 && iCopy > iOld && iReload > iCopy && iMul > iReload, `ps_2_0 write order preserved:\n${out.fs}`);
  }
});

test('scenario 2: cnd scalarizes with matching vec3 branches, and failed optimized shader falls back to plain sources', () => {
  // ps_1_1: tex t0; tex t1; cnd r0.rgb, r0.a, t0, t1.a
  const psCnd = new Uint32Array([
    0xffff0101,
    0x00000042, 0xb00f0000, // tex t0
    0x00000042, 0xb00f0001, // tex t1
    0x00000050, 0x80070000, 0x80ff0000, 0xb0e40000, 0xb0ff0001, // cnd r0.rgb, r0.a, t0, t1.a
    0x0000ffff,
  ]);
  const rawFs = translatePixelShader(psCnd, { cube: [], volume: [], projected: [], ch: [4, 4], fog: 0, alphaTest: 0 });
  const rawVs = '#version 300 es\nin vec2 a_tex0;\nout vec4 v_tex0; out vec4 v_tex1;\nvoid main() { gl_Position = vec4(a_tex0, 0.0, 1.0); v_tex0 = vec4(a_tex0, 0.0, 1.0); v_tex1 = vec4(a_tex0, 0.0, 1.0); }';
  const opt = optimizeProgramSources(rawVs, rawFs, { pruneVary: true, shaderOpt: true });
  assert.ok(opt.fs.includes('? t0.xyz : t1.www') && !opt.fs.includes(': t1.w)'), `cnd branches must both be vec3:\n${opt.fs}`);

  // Mandatory fallback when GL refuses optimized/UBO program: rebuilds unoptimized sources, logs, counts telemetry, draws!
  const logs = [];
  const gl = mockGl({ failLink: (vs, fs) => vs.includes('UboFF') || fs.includes('UboGlobal') });
  const probeStats = { gpu: { state: 'on', frames: 0 }, glCalls: { state: 'off', frames: 0 } };
  const mem = { u8: new Uint8Array(0x10000) };
  const { dev } = fakeDevice(mem);
  const gfx = new WebGLDevice(gl, dev, { log: (m) => logs.push(m), probe: { stats: probeStats } });
  gfx.stats.draws = 100;
  gl.calls.length = 0;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0);
  gfx.flushBatch();
  assert.equal(gl.calls.filter((c) => c[0] === 'drawElements').length, 1, 'draw still issued via unoptimized fallback');
  assert.equal(gfx.stats.failedDraws ?? 0, 0, 'no draw skipped');
  assert.equal(gfx.stats.optFallbacks, 1, 'fallback counted in stats');
  assert.equal(probeStats.gpu.optFallbacks, 1, 'fallback exported to gpu telemetry');
  assert.ok(logs.some((l) => l.includes('falling back to unoptimized sources')), 'fallback logged');
});

test('scenarios 3, 4 & 6: duplicate VB in TexArray promotion, deleted variant eviction from varProgs, and stage key separation', () => {
  const u8 = new Uint8Array(0x20000), mem = { u8, u32: new Uint32Array(u8.buffer) };
  const gl = mockGl({ parallel: true });
  const { dev } = fakeDevice(mem);
  const mkTex = (id) => {
    const t = { id, fmt: FMT.A8R8G8B8, width: 16, height: 16, usage: 0, gen: 1, levels: [{ id: id * 10, width: 16, height: 16, fmt: FMT.A8R8G8B8, mem: 0x1000, pitch: 64, dirty: false, uploaded: false, owner: null }] };
    t.levels[0].owner = t; return t;
  };
  const vb1 = { id: 31, mem: 0x2000, length: 80, usage: 0, dirty: false, dirtyRange: false };
  const vb2 = { id: 32, mem: 0x2100, length: 80, usage: 0, dirty: false, dirtyRange: false };
  const ib1 = { id: 33, mem: 0x2200, length: 64, usage: 0, fmt: FMT.INDEX16, dirty: false, dirtyRange: false };
  const tex1 = mkTex(41), tex2 = mkTex(42);
  dev.com.implAt = (p) => ({ 101: vb1, 102: vb2, 201: ib1, 301: tex1, 302: tex2 }[p] ?? null);
  dev.fvf = 0x102; // XYZ | TEX1
  dev.streams[0] = { vb: 101, offset: 0, stride: 20, freq: 1 };
  dev.indices = { ib: 201, base: 0 };
  dev.textures[0] = 301;
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;

  // Warm up async TexArray variant across two frames
  const P = gfx.program().p;
  gfx.frame = 1; gfx.getTexArrayProg(P, [0], 1);
  gfx.frame = 2; const ta0 = gfx.getTexArrayProg(P, [0], 1);
  assert.ok(ta0, 'TexArray variant ready on next frame');

  // Scenario 6: stage [1] vs stages [0, 1] must not collide in P.taProgs
  const fakeP = {
    key: 'p2stage', attrNames: ['a_pos'],
    vsSrc: '#version 300 es\nin vec3 a_pos;\nout vec2 v_tex0; out vec2 v_tex1;\nvoid main() { gl_Position = vec4(a_pos, 1.0); v_tex0 = vec2(0.0); v_tex1 = vec2(0.0); }',
    fsSrc: '#version 300 es\nprecision highp float;\nin vec2 v_tex0; in vec2 v_tex1;\nuniform sampler2D u_tex0; uniform sampler2D u_tex1;\nout vec4 fragColor;\nvoid main() { fragColor = texture(u_tex0, v_tex0) * texture(u_tex1, v_tex1); }',
  };
  gfx.frame = 3; gfx.getTexArrayProg(fakeP, [1], 1); gfx.getTexArrayProg(fakeP, [0, 1], 2);
  gfx.frame = 4;
  const taStage1 = gfx.getTexArrayProg(fakeP, [1], 1);
  const taStage01 = gfx.getTexArrayProg(fakeP, [0, 1], 2);
  assert.ok(taStage1 && taStage01 && taStage1 !== taStage01, 'stage [1] and stages [0,1] produce distinct TexArray variants');
  assert.ok(!taStage1.fsSrc.includes('sampler2DArray u_tex0') && taStage1.fsSrc.includes('sampler2DArray u_tex1'));
  assert.ok(taStage01.fsSrc.includes('sampler2DArray u_tex0') && taStage01.fsSrc.includes('sampler2DArray u_tex1'));

  // Scenario 3: A(vb1, tex1), B(vb2, tex1), C(vb1, tex2) must flush before C so A keeps tex1
  gl.calls.length = 0;
  dev.textures[0] = 301; dev.streams[0] = { vb: 101, offset: 0, stride: 20, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0); // A(vb1, tex1)
  dev.streams[0] = { vb: 102, offset: 0, stride: 20, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0); // B(vb2, tex1) -> static pool varN=0
  dev.textures[0] = 302; dev.stateVersion++; dev.streams[0] = { vb: 101, offset: 0, stride: 20, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0); // C(vb1, tex2) -> MUST NOT merge with A!
  gfx.flushBatch();
  const de = gl.calls.filter((c) => c[0] === 'drawElements');
  assert.equal(de.length, 2, 'A+B flushed with tex1, C drawn separately with tex2');
  assert.deepEqual(de.map((c) => c[2]), [6, 3]);

  // Verify TexArray VAO binds a_texArrL as FLOAT (not UNSIGNED_SHORT) when two distinct VBs use tex1/tex2
  gl.calls.length = 0;
  dev.textures[0] = 301; dev.stateVersion++; dev.streams[0] = { vb: 101, offset: 0, stride: 20, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  dev.textures[0] = 302; dev.stateVersion++; dev.streams[0] = { vb: 102, offset: 0, stride: 20, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  gfx.flushBatch();
  assert.ok(gl.calls.some((c) => c[0] === 'vertexAttribPointer' && c[2] === 2 && c[3] === gl.FLOAT && c[5] === 8), 'a_texArrL bound as FLOAT stride 8');

  // Scenario 4: deleting a shader evicts its variants from glCtx.varProgs; recreating never returns a deleted program
  const shObj = { handle: 77 };
  P.shaders.add(shObj);
  const oldTaProg = ta0.prog;
  gfx.deleteVertexShader(shObj);
  assert.ok(gl.progDeleted.has(oldTaProg), 'variant GL program deleted');
  const P2 = gfx.program().p;
  gfx.frame = 5; gfx.getTexArrayProg(P2, [0], 1);
  gfx.frame = 6; const taNew = gfx.getTexArrayProg(P2, [0], 1);
  assert.ok(taNew && taNew.prog !== oldTaProg && !gl.progDeleted.has(taNew.prog), 'recreated variant is a fresh live program');
});

test('scenarios 7 & 8: FF multi-world blending after non-blended draw, and two devices on one GL context', () => {
  const mem = { u8: new Uint8Array(0x10000) };
  const gl = mockGl();
  const backend = createWebGLBackend({ getContext: () => gl }, () => {});
  const { dev: dev1 } = fakeDevice(mem);
  const { dev: dev2 } = fakeDevice(mem);
  const A = backend.createDevice(dev1), B = backend.createDevice(dev2);
  A.stats.draws = 100; B.stats.draws = 100;

  // Scenario 7: set WORLD1..3 before a non-blended draw, then enable VERTEXBLEND without touching transforms
  const w1 = new Float32Array(16); w1[0] = 7; w1[5] = 7; w1[10] = 7; w1[15] = 1;
  dev1.transforms.set(TS_WORLD + 1, w1);
  dev1.transformSlotVersion.set(TS_WORLD + 1, 5);
  dev1.transformVersion = 5;
  dev1.rs.set(RS.VERTEXBLEND, 0); dev1.programVersion++;
  A.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0); A.flushBatch();
  dev1.rs.set(RS.VERTEXBLEND, 1); dev1.fvf = 0x006; // XYZB1
  dev1.programVersion++;
  A.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0); A.flushBatch();
  const uboFF = gl.uboData.get(1);
  assert.equal(uboFF[16], 7, 'f_world[1] uploaded to UboFF even when transformVersion stayed unchanged');

  // Scenario 8: two devices with identical version numbers must not leak material/lights or fog/tfactor
  dev1.fvf = 0x012; dev2.fvf = 0x012; // XYZ | NORMAL
  dev1.rs.set(RS.LIGHTING, 1); dev2.rs.set(RS.LIGHTING, 1);
  dev1.rs.set(RS.TEXTUREFACTOR, 0xff112233); dev2.rs.set(RS.TEXTUREFACTOR, 0xffaabbcc);
  dev1.material[0] = 0.25; dev2.material[0] = 0.75;
  dev1.lightVersion = 10; dev2.lightVersion = 10;
  dev1.stateVersion = 10; dev2.stateVersion = 10;
  dev1.programVersion++; dev2.programVersion++;
  A.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0); A.flushBatch();
  assert.ok(Math.abs(gl.uboData.get(1)[224] - 0.25) < 1e-5);
  // First draw on B with lighting OFF (sets u.dev = dev2 without touching lights), then lighting ON with same lightVersion=10
  dev2.rs.set(RS.LIGHTING, 0); dev2.programVersion++;
  B.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0); B.flushBatch();
  dev2.rs.set(RS.LIGHTING, 1); dev2.programVersion++;
  B.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 3, 0, 1, 0); B.flushBatch();
  assert.ok(Math.abs(gl.uboData.get(1)[224] - 0.75) < 1e-5, 'device 2 material uploaded despite matching lightVersion');
});

test('scenario 5, 9 & minors: lockBuffer flush, delayed replay with pools/ack, pool reclamation, FLOAT a_texArrL, texldb & Z-only prewarm', () => {
  // Scenario 5a (in-thread): two merged static draws followed by lockBuffer flush before guest overwrites IB
  const u8 = new Uint8Array(0x10000), mem = { u8 };
  const gl = mockGl({ parallel: true });
  const uploadedEbo = [];
  gl.bufferData = (t, src) => { if (t === gl.ELEMENT_ARRAY_BUFFER && src instanceof Uint32Array) uploadedEbo.push(Array.from(src)); };
  const { dev } = fakeDevice(mem);
  const vb1 = { id: 51, mem: 0x1000, length: 96, usage: 0, dirty: false, dirtyRange: false };
  const vb2 = { id: 52, mem: 0x1100, length: 96, usage: 0, dirty: false, dirtyRange: false };
  const ib1 = { id: 53, mem: 0x2000, length: 16, usage: 0, fmt: FMT.INDEX16, dirty: false, dirtyRange: false };
  const u16 = new Uint16Array(u8.buffer, 0x2000, 8);
  u16.set([0, 1, 2, 1, 2, 3]);
  dev.com.implAt = (p) => ({ 101: vb1, 102: vb2, 201: ib1 }[p] ?? null);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  dev.streams[0] = { vb: 101, offset: 0, stride: 12, freq: 1 }; dev.indices = { ib: 201, base: 0 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  dev.streams[0] = { vb: 102, offset: 0, stride: 12, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 3, 1, 0);
  // Guest locks IB for writing BEFORE flushBatch; lockBuffer must flush old indices first!
  gfx.lockBuffer(ib1, 0);
  u16.set([7, 7, 7, 7, 7, 7]);
  gfx.bufferUpdated(ib1, 0, 16);
  assert.equal(uploadedEbo.length, 1, 'merged static IB flushed on lockBuffer before overwrite');
  assert.deepEqual(uploadedEbo[0], [0, 1, 2, 9, 10, 11], 'old indices preserved, not 7s');

  // Scenario 9: pool reclamation (byIbId cleaned on eviction/destroy, VB spans & empty slabs reclaimed, stepped TexArray 4->8 & FLOAT a_texArrL)
  gfx.destroyResource(vb1); gfx.destroyResource(vb2); gfx.destroyResource(ib1);
  assert.equal(gfx.staticPool.slabsByStride.size, 0, 'empty static VB slab deleted on destroy');
  assert.equal(gfx.staticPool.byIbId.size, 0, 'byIbId empty after destroy');
  const tex512 = [];
  for (let i = 0; i < 5; i++) {
    const t = { id: 80 + i, fmt: FMT.A8R8G8B8, width: 512, height: 512, usage: 0, gen: 1, levels: [{ id: 800 + i, width: 512, height: 512, fmt: FMT.A8R8G8B8, mem: 0, pitch: 2048, dirty: false, uploaded: false, owner: null }] };
    t.levels[0].owner = t; tex512.push(t);
  }
  gl.calls.length = 0;
  gfx.texArrPool.ensureLayer(gfx, tex512[0]);
  gfx.texArrPool.ensureLayer(gfx, tex512[1]);
  const s3d1 = gl.calls.filter((c) => c[0] === 'texStorage3D');
  assert.equal(s3d1.length, 1); assert.equal(s3d1[0][6], 4, 'initial RGBA8 512x512 TexArray slab starts at 4 layers, not 64');
  // Fill to 5 textures -> grows in step 4 -> 8; then destroy all -> slab deleted and layers reclaimed
  for (let i = 2; i < 5; i++) gfx.texArrPool.ensureLayer(gfx, tex512[i]);
  const s3d2 = gl.calls.filter((c) => c[0] === 'texStorage3D');
  assert.equal(s3d2.at(-1)[6], 8, 'TexArray slab grew 4 -> 8');
  for (const t of tex512) gfx.destroyResource(t);
  assert.equal(gfx.texArrPool.slabsBySpec.size, 0, 'empty TexArray slab deleted when all textures destroyed');

  // Minors: texldb 3-arg rewrite, no batching variant without KHR_parallel_shader_compile, FLOAT a_texArrL, Z-only recipe/key
  const taBias = buildTexArraySources(
    '#version 300 es\nin vec3 a_pos;\nvoid main() { gl_Position = vec4(a_pos, 1.0); }',
    '#version 300 es\nprecision highp float;\nuniform sampler2D u_tex0;\nout vec4 fragColor;\nvoid main() { fragColor = texture(u_tex0, (vec4(0.5)).xy, (vec4(0.5)).w); }',
    [0],
  );
  assert.ok(taBias && taBias.fs.includes('texture(u_tex0, vec3((vec4(0.5)).xy, v_texArrL.x), (vec4(0.5)).w)'), `texldb rewritten cleanly:\n${taBias?.fs}`);

  const glNoPar = mockGl({ parallel: false });
  const gfxNoPar = new WebGLDevice(glNoPar, dev, {});
  assert.equal(gfxNoPar.getInstFfProg(gfxNoPar.program().p), null, 'no batching variant created without KHR_parallel_shader_compile');

  assert.ok(ffKeyRegenerable('ff:f142:0::1:1:2:0:0:0:1:0:0:0:0/0:0|ff:4,2,1,1,2,2,1,1,0,0,0,0:0:0:0|z0'));
  assert.ok(programRecipe({ vs: codeToText(new Uint32Array([0xfffe0200, 0xffff])), ps: codeToText(new Uint32Array([0xffff0200, 0xffff])), c: '', e: '', fog: 0, at: 0, f: 0, z: 1 }));
  assert.ok(PROGRAM_GLSL_VERSION >= 3);

  // Scenario 5b: delayed render-worker replay exercising StaticGeoPool + TexArray + Auto-Instancing with rewritten/released resources
  const runScenario = (gfxFactory) => {
    const E = d3dEnv(gfxFactory), { mem: m, ctx, com } = E;
    const out = E.alloc(64), pp = E.alloc(64);
    [320, 240, 22, 1, 0, 0, 1, 0, 1, 1, 75, 0, 0, 0].forEach((v, i) => m.write32(pp + 4 * i, v));
    const d3dPtr = E.defs.Direct3DCreate9[1](ctx([32]));
    assert.equal(com.implAt(d3dPtr).CreateDevice(ctx([d3dPtr, 0, 1, 0, 0x40, pp, out])), 0);
    const devPtr = m.read32(out), d = com.implAt(devPtr);
    const call = (n, ...a) => d[n](ctx([devPtr, ...a]));
    const mkVb = (seed) => {
      assert.equal(call('CreateVertexBuffer', 20 * 4, 0, 0x102, 0, out), 0);
      const p = m.read32(out), b = com.implAt(p);
      assert.equal(b.Lock(ctx([p, 0, 0, out, 0])), 0);
      const a = m.read32(out);
      for (let i = 0; i < 20; i++) m.writeF32(a + 4 * i, seed + i * 0.25);
      b.Unlock(ctx([p]));
      return p;
    };
    const mkIb = (vals) => {
      assert.equal(call('CreateIndexBuffer', 12, 0, 101, 0, out), 0);
      const p = m.read32(out), b = com.implAt(p);
      assert.equal(b.Lock(ctx([p, 0, 0, out, 0])), 0);
      const a = m.read32(out);
      vals.forEach((v, i) => m.write16(a + 2 * i, v));
      b.Unlock(ctx([p]));
      return p;
    };
    const mkT = (fill) => {
      assert.equal(call('CreateTexture', 8, 8, 1, 0, 21, 1, out, 0), 0);
      const p = m.read32(out), t = com.implAt(p);
      assert.equal(t.LockRect(ctx([p, 0, out, 0, 0])), 0);
      const a = m.read32(out + 4);
      m.u8.fill(fill, a, a + 256);
      t.UnlockRect(ctx([p, 0]));
      return p;
    };
    const vbA = mkVb(1), vbB = mkVb(2), ibA = mkIb([0, 1, 2, 1, 2, 3]), tA = mkT(0x33), tB = mkT(0x77);
    const matA = E.alloc(64), matB = E.alloc(64);
    for (let i = 0; i < 16; i++) { m.writeF32(matA + 4 * i, i % 5 === 0 ? 1 : 0); m.writeF32(matB + 4 * i, i % 5 === 0 ? 2 : 0); }
    call('SetFVF', 0x102); call('SetIndices', ibA);
    for (let f = 0; f < 4; f++) {
      call('BeginScene');
      // TexArray batch (distinct static VBs + distinct textures)
      call('SetRenderState', RS.ZWRITEENABLE, 1);
      call('SetTransform', TS_WORLD, matA);
      call('SetTexture', 0, tA); call('SetStreamSource', 0, vbA, 0, 20); call('DrawIndexedPrimitive', 4, 0, 0, 4, 0, 1);
      call('SetTexture', 0, tB); call('SetStreamSource', 0, vbB, 0, 20); call('DrawIndexedPrimitive', 4, 0, 0, 4, 3, 1);
      // FF world[0] auto-instancing batch (same mesh, different TS_WORLD)
      call('SetRenderState', RS.ZWRITEENABLE, 0);
      call('SetTexture', 0, tA); call('SetStreamSource', 0, vbA, 0, 20);
      call('SetTransform', TS_WORLD, matA); call('DrawIndexedPrimitive', 4, 0, 0, 4, 0, 1);
      call('SetTransform', TS_WORLD, matB); call('DrawIndexedPrimitive', 4, 0, 0, 4, 0, 1);
      call('EndScene'); call('Present', 0, 0, 0, 0);
    }
    // Overwrite static IB & texture after draws (testing ack/COW contract under delayed replay!), then draw & release
    const ibObj = com.implAt(ibA);
    assert.equal(ibObj.Lock(ctx([ibA, 0, 0, out, 0])), 0);
    for (let i = 0; i < 6; i++) m.write16(m.read32(out) + 2 * i, 3 - (i % 4));
    ibObj.Unlock(ctx([ibA]));
    const tObj = com.implAt(tA);
    assert.equal(tObj.LockRect(ctx([tA, 0, out, 0, 0])), 0);
    m.u8.fill(0xcc, m.read32(out + 4), m.read32(out + 4) + 256);
    tObj.UnlockRect(ctx([tA, 0]));
    call('BeginScene');
    call('SetTexture', 0, tA); call('SetStreamSource', 0, vbA, 0, 20); call('DrawIndexedPrimitive', 4, 0, 0, 4, 0, 2);
    call('EndScene'); call('Present', 0, 0, 0, 0);
    com.release(com.objectAt(vbA)); com.release(com.objectAt(vbB)); com.release(com.objectAt(ibA));
    com.release(com.objectAt(tA)); com.release(com.objectAt(tB));
  };
  const A = fakeGl(320, 240, { reads: true }), B = fakeGl(320, 240, { reads: true });
  runScenario({ createDevice: (d) => { const g = new WebGLDevice(A.gl, d, {}); g.stats.draws = 100; return g; } });
  const words = new Int32Array(1 << 17), ack = new Int32Array(1 << 16).fill(-1);
  const replayer = new Replayer(words, { mem: null, ack, createBackend: (m) => { const g = new WebGLDevice(B.gl, m, {}); g.stats.draws = 100; return g; } });
  const link = new RenderLink({ words, replayer, ack });
  runScenario({ createDevice: (d) => { replayer.mem = d.proc.mem; return new Recorder(link, d); } });
  link.publish(true);
  const diff = firstDifference(A.calls, B.calls);
  assert.equal(diff, null, diff ? `delayed replay diff at ${diff.index}:\nin-thread: ${diff.a.join('\n')}\nreplayed: ${diff.b.join('\n')}` : '');
  assert.ok(A.calls.some((c) => c[0] === 'texStorage3D') && A.calls.some((c) => c[0] === 'drawElementsInstanced'), 'TexArray and Auto-Instancing both exercised under delayed replay');
});

test('fallback programs never spawn TexArray or Auto-Instancing variants (Blocker A)', () => {
  const gl = mockGl({ parallel: true, failLink: (vs) => vs.includes('UboGlobal') });
  const u8 = new Uint8Array(0x10000);
  const mem = { u8, u32: new Uint32Array(u8.buffer), bytes(a, n) { return u8.subarray(a, a + n); } };
  const { dev, vb: vb1, ib } = fakeDevice(mem);
  const vb2 = { id: 12, mem: 0x3000, length: 4096, usage: 0, dirty: false, dirtyRange: false };
  const mkTex = (id, a) => ({ id, width: 8, height: 8, fmt: 21, usage: 0, levelsClean: true, levels: [{ id: id + 100, width: 8, height: 8, fmt: 21, pitch: 32, mem: a, dirty: true, uploaded: false }] });
  const t1 = mkTex(20, 0x4000), t2 = mkTex(21, 0x5000);
  const origImpl = dev.com.implAt;
  dev.com.implAt = (p) => (p === 102 ? vb2 : p === 301 ? t1 : p === 302 ? t2 : origImpl(p));
  dev.fvf = 0x102;
  dev.streams[0] = { vb: 100, offset: 0, stride: 20, freq: 1 };
  dev.textures[0] = 301;
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  const P = gfx.programs.values().next().value;
  assert.equal(gfx.stats.optFallbacks, 1);
  assert.equal(P.isFallback, true);
  assert.equal(gfx.getTexArrayProg(P, [0], 1), null);
  assert.equal(gfx.getInstVcProg(P, 0, 4), null);
  assert.equal(gfx.getInstFfProg(P), null);
  // Consecutive draws varying texture or TS_WORLD must not build any variant in varProgs
  dev.streams[0] = { vb: 102, offset: 0, stride: 20, freq: 1 };
  dev.textures[0] = 302; dev.stateVersion++;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  dev.transforms.set(TS_WORLD, new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1]));
  dev.transformVersion++; dev.transformAllVersion++;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  gfx.flushBatch();
  assert.equal(gfx.glCtx.varProgs?.size ?? 0, 0, 'no batching variant created for a fallback program');
  void vb1; void ib;
});

test('out-of-bounds IB refused from StaticGeoPool and flushBatch catches exceptions cleanly (Serious B)', () => {
  const gl = mockGl({ parallel: true });
  const mem = { u8: new Uint8Array(0x10000), bytes(a, n) { return this.u8.subarray(a, a + n); } };
  const { dev, vb: vb1, ib } = fakeDevice(mem);
  // 12-byte INDEX16 buffer holds 6 indices (2 triangles); draw starting at 4 with 2 tris (6 indices) exceeds 12 bytes
  ib.length = 12;
  const vb2 = { id: 12, mem: 0x3000, length: 4096, usage: 0, dirty: false, dirtyRange: false };
  const origImpl = dev.com.implAt;
  dev.com.implAt = (p) => (p === 102 ? vb2 : origImpl(p));
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  dev.streams[0] = { vb: 102, offset: 0, stride: 12, freq: 1 };
  // Must not throw RangeError and must not merge into StaticGeoPool
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 4, 2, 0);
  assert.notEqual(gfx.batch.kind, 3, 'out-of-bounds IB draw refused from StaticGeoPool');
  gfx.flushBatch();

  // Exception during flushBatch must clear batch state, not abort present or lose bufferUpdated
  dev.streams[0] = { vb: 100, offset: 0, stride: 12, freq: 1 };
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.kind, 1);
  const origDraw = gl.drawElements;
  gl.drawElements = () => { throw new Error('simulated GL boom'); };
  const errBefore = gfx.stats.errors;
  gfx.bufferUpdated(vb1, 0, 16);
  gl.drawElements = origDraw;
  assert.equal(gfx.batch.kind, 0, 'batch state cleared after flush error');
  assert.equal(gfx.glCtx.batchDev, null, 'batchDev cleared after flush error');
  assert.equal(vb1.dirty, true, 'bufferUpdated still applied after flush error');
  assert.equal(gfx.stats.errors, errBefore + 1, 'flush error counted');
});

test('DXT staging LRU reserves pooled budget, two-stride VB reclaims old span, and noopGl has copyBufferSubData (Minors C)', async () => {
  // 1. Two-stride VB must reclaim old span and never leak slabs across alternating strides
  const gl = mockGl({ parallel: true });
  const s3tcExt = { COMPRESSED_RGBA_S3TC_DXT1_EXT: 0x83f1, COMPRESSED_RGBA_S3TC_DXT3_EXT: 0x83f2, COMPRESSED_RGBA_S3TC_DXT5_EXT: 0x83f3 };
  const origExt = gl.getExtension;
  gl.getExtension = (n) => (n === 'WEBGL_compressed_texture_s3tc' ? s3tcExt : origExt(n));
  const u8 = new Uint8Array(0x40000);
  const mem = { u8, u32: new Uint32Array(u8.buffer), bytes(a, n) { return u8.subarray(a, a + n); } };
  const { dev } = fakeDevice(mem);
  const gfx = new WebGLDevice(gl, dev, {});
  const vb = { id: 500, mem: 0x1000, length: 960, usage: 0, dirty: false };
  assert.ok(gfx.staticPool.ensureVb(gfx, vb, 24), 'first stride pools VB');
  assert.equal(gfx.staticPool.ensureVb(gfx, vb, 32), null, 'second stride reclaims old span and stops pooling VB');
  assert.equal(gfx.staticPool.slabsByStride.size, 0, 'empty old-stride slab deleted');
  assert.equal(gfx.staticPool.ensureVb(gfx, vb, 24), null, 'alternating back stays unpooled (zero slab growth)');

  // 2. Uploading many unpooled 512x512 DXT1 textures (> 30 MiB) must not starve newly pooled DXT textures
  const mkDxt = (id) => ({ id, width: 512, height: 512, fmt: FMT.DXT1, usage: 0, gen: 1, levels: [{ id: id + 10000, width: 512, height: 512, fmt: FMT.DXT1, pitch: 1024, mem: 0x1000, dirty: true, uploaded: false }] });
  for (let i = 0; i < 300; i++) gfx.glTexture(mkDxt(1000 + i));
  assert.ok(gfx.dxtStagingBytes <= (8 << 20), `unpooled DXT staging bounded (${gfx.dxtStagingBytes})`);
  assert.equal(gfx.dxtPooledBytes, 0, 'unpooled textures consume zero pooled budget');
  const pooledTex = mkDxt(2000);
  const ent = gfx.texArrPool.ensureLayer(gfx, pooledTex);
  assert.ok(ent, 'newly uploaded DXT texture still pools cleanly after 300 unpooled DXT textures');
  assert.ok(gfx.dxtPooledBytes > 0 && gfx.dxtPooledBytes <= (24 << 20), 'pooled texture moved to dedicated pooled budget');

  // 3. noopGl exposes copyBufferSubData and WebGL2 pool methods
  const { noopGl } = await import('../tools/bench/noop-gl.mjs');
  const ngl = noopGl();
  assert.equal(typeof ngl.copyBufferSubData, 'function');
  assert.equal(typeof ngl.texStorage3D, 'function');
});

test('TexArray promotion refuses stale rewritten tex0 (A -> rewrite A -> B flushes A first)', () => {
  const gl = mockGl({ parallel: true });
  const u8 = new Uint8Array(0x20000);
  const mem = { u8, u32: new Uint32Array(u8.buffer), bytes(a, n) { return u8.subarray(a, a + n); } };
  const { dev } = fakeDevice(mem);
  const mkTex = (id, addr) => {
    const t = { id, width: 16, height: 16, fmt: FMT.A8R8G8B8, usage: 0, pool: 1, gen: 1, lod: 0, levelsClean: false };
    t.levels = [{ id: id + 1000, owner: t, width: 16, height: 16, fmt: FMT.A8R8G8B8, pitch: 64, mem: addr, dirty: true }];
    return t;
  };
  const texA = mkTex(301, 0x4000), texB = mkTex(302, 0x5000);
  const vb2 = { id: 12, mem: 0x3000, length: 4096, usage: 0, dirty: false, dirtyRange: false };
  const origImpl = dev.com.implAt;
  dev.com.implAt = (p) => (p === 102 ? vb2 : p === 301 ? texA : p === 302 ? texB : origImpl(p));
  dev.tss[0].set(1, 4); dev.tss[0].set(2, 2); dev.tss[0].set(3, 0); // MODULATE TEXTURE * DIFFUSE
  dev.textures[0] = 301;
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  // Warm TexArray variant so promotion would succeed immediately when tex0 is clean
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  dev.streams[0] = { vb: 102, offset: 0, stride: 12, freq: 1 };
  dev.textures[0] = 302; dev.stateVersion++;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  gfx.flushBatch();
  // Now test A -> rewrite A -> B: draw 0 with A, then rewrite A (levelsClean=false), then draw 1 with B
  dev.streams[0] = { vb: 100, offset: 0, stride: 12, freq: 1 };
  dev.textures[0] = 301; dev.stateVersion++;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.kind, 1);
  texA.levels[0].dirty = true; texA.levelsClean = false;
  gfx.surfaceUpdated(texA.levels[0]);
  dev.streams[0] = { vb: 102, offset: 0, stride: 12, freq: 1 };
  dev.textures[0] = 302; dev.stateVersion++;
  gl.calls.length = 0;
  gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.notEqual(gfx.batch.kind, 3, 'rewritten tex0 must flush draw 0 before drawing B instead of promoting into TexArray');
  const drawAt = gl.calls.findIndex((c) => c[0] === 'drawElements');
  const uploadAt = gl.calls.findIndex((c) => c[0] === 'texImage2D' || c[0] === 'texSubImage2D');
  assert.ok(drawAt >= 0 && (uploadAt < 0 || drawAt < uploadAt), 'draw 0 emitted with old A before any upload');
  gfx.flushBatch();
});

test('auto-instancing refreshes vsConstU32 view after Reset replaces dev.vsConst', () => {
  const gl = mockGl({ parallel: true });
  gl.getUniformBlockIndex = (_p, n) => (n === 'UboGlobal' ? 0 : 0xffffffff);
  gl.getUniformLocation = (_p, name) => ({ name });
  const u8 = new Uint8Array(0x10000);
  const mem = { u8, u32: new Uint32Array(u8.buffer), bytes(a, n) { return u8.subarray(a, a + n); } };
  const { dev } = fakeDevice(mem);
  // Minimal vs_2_0 writing oPos from c0..c3 so InstVc + progDeferred run on default (non-UboVC) path
  const vsCode = new Uint32Array([
    0xfffe0200,
    0x0200001f, 0x80000000, 0x900f0000, // dcl_position v0
    0x03000009, 0xc0010000, 0x90e40000, 0xa0e40000, // dp4 oPos.x, v0, c0
    0x03000009, 0xc0020000, 0x90e40000, 0xa0e40001, // dp4 oPos.y, v0, c1
    0x03000009, 0xc0040000, 0x90e40000, 0xa0e40002, // dp4 oPos.z, v0, c2
    0x03000009, 0xc0080000, 0x90e40000, 0xa0e40003, // dp4 oPos.w, v0, c3
    0x0000ffff,
  ]);
  dev.vsObj = { kind: 'vs', code: vsCode, handle: 1, version: 0xfffe0200 };
  dev.vertexShader = 1;
  dev.vsConst = new Float32Array(256 * 4);
  dev.psConst = new Float32Array(32 * 4);
  const gfx = new WebGLDevice(gl, dev, {});
  gfx.stats.draws = 100;
  const setC0 = (x) => { dev.vsConst[0] = x; dev.constVersion++; dev.vsConstVersion++; gfx.constTouched(0, 0, 4); };
  // 1) Pre-Reset: compile InstVc variant (polled on next frame) and exercise progDeferred once (primes vsConstU32 on old buffer)
  setC0(1); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  setC0(2); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  gfx.flushBatch();
  gfx.frame++;
  setC0(3); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  setC0(4); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.kind, 4, 'pre-Reset instanced batch formed');
  gfx.flushBatch();
  setC0(5); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.progDeferred, true, 'pre-Reset progDeferred path exercised');
  setC0(6); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.kind, 4, 'pre-Reset progDeferred instanced batch formed');
  gfx.flushBatch();
  // 2) Simulated Reset with resolution change & fresh dev.vsConst array
  dev.pp = { width: 640, height: 480, swap: 1, count: 1 };
  dev.viewport = { x: 0, y: 0, w: 640, h: 480, minZ: 0, maxZ: 1 };
  dev.viewportVersion++;
  dev.vsConst = new Float32Array(256 * 4);
  dev.psConst = new Float32Array(32 * 4);
  dev.constVersion++; dev.vsConstVersion++; dev.psConstVersion++;
  gfx.reset(dev);
  // 3) Post-Reset: two instances with distinct new constants 11 and 22 must NOT read old pre-Reset buffer
  let sentInst = null;
  const origU4 = gl.uniform4fv;
  gl.uniform4fv = (loc, data, off = 0, len = data.length) => {
    if (loc?.name === 'u_inst[0]') sentInst = Array.from(data.subarray(off, off + len));
    return origU4(loc, data, off, len);
  };
  setC0(11); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.progDeferred, true, 'progDeferred path active after Reset');
  setC0(22); gfx.drawIndexedPrimitive(PT.TRIANGLELIST, 0, 4, 0, 1, 0);
  assert.equal(gfx.batch.kind, 4, 'instanced batch formed after Reset');
  gfx.flushBatch();
  assert.ok(sentInst, 'u_inst[0] uploaded');
  assert.equal(sentInst[0], 11, 'instance 0 has post-Reset constant 11');
  assert.equal(sentInst[16], 22, 'instance 1 has post-Reset constant 22 (not stale pre-Reset vsConst)');
});
