// The WebGL backend's per-draw caches (d3d8-webgl.js applyState: a stage's sampler object kept while its sampler states
// and texture did not change; the depth / stencil / blend / color mask / culling block skipped while the render states
// did not change; glTexture: a texture whose levels are all uploaded and clean not scanned; the programs' uniforms sent
// only when their source changed — without the caches every uniform is sent at every draw): random Direct3D 8 and 9
// sessions (state changes, state blocks, resource work, clears, presents, draws) over a GL that tracks its effective
// state, each program's uniform values included, give at every draw the same GL state with the caches as without them,
// and the same uploads. (The viewport after SetRenderTarget, which did not move the uniform cache's key, was found so.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomSession } from './d3d-random.js';
import { WebGLDevice } from '../src/gfx/d3d8-webgl.js';
import { depth } from './depth.js';

/** A WebGL2 context that keeps the state its calls set, and a snapshot of it at every draw. */
function stateGl() {
  // (GL objects numbered at their creation, anything else apart: the numbers do not depend on what was logged before)
  const ids = new WeakMap(); let next = 1, other = 1;
  const id = (o) => { if (o === null || o === undefined) return 0; if (typeof o !== 'object') return o; let i = ids.get(o); if (!i) ids.set(o, (i = `x${other++}`)); return i; };
  const created = (o) => { ids.set(o, next++); return o; };
  const val = (x) => (ArrayBuffer.isView(x) ? Array.from(x) : typeof x === 'object' && x !== null ? `#${id(x)}` : x);
  const E = (n) => { let v = 0x10000; for (let i = 0; i < n.length; i++) v = (v * 31 + n.charCodeAt(i)) % 0xfff0000; return v + 0x10000; }; // (by name: the same in every run)
  const src = new WeakMap(), attached = new WeakMap();
  const uniforms = (prog) => { const out = []; for (const sh of attached.get(prog) ?? []) for (const m of (src.get(sh) ?? '').matchAll(/uniform\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+(\w+)(\[\d+\])?/g)) { const n = m[1] + (m[2] ? '[0]' : ''); if (!out.includes(n)) out.push(n); } return out; };
  const st = new Map(), draws = [], uploads = [];
  const hash = (x) => { const b = new Uint8Array(x.buffer, x.byteOffset, x.byteLength); let h = 0x811c9dc5; for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 0x01000193); return `${b.length}:${h >>> 0}`; };
  let unit = 0, prog = null, vao = null;
  // (the state sorted as Array.prototype.sort() sorts it — by each entry's string — with that string computed once per entry)
  const sorted = () => [...st].map((e) => [String(e), e]).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)).map((x) => x[1]);
  const set = (k, ...a) => st.set(k, JSON.stringify(a.map(val)));
  const uboIndex = { UboGlobal: 0, UboFF: 1, UboInst: 2, UboVC: 3, UboPC: 4 };
  const uboBindingOfBuf = new WeakMap();
  let curUboBuf = null;
  const own = {
    shaderSource: (sh, s) => { src.set(sh, s); },
    attachShader: (p, sh) => { (attached.get(p) ?? attached.set(p, []).get(p)).push(sh); },
    getProgramParameter: (p, q) => (q === E('ACTIVE_UNIFORMS') ? uniforms(p).length : q === E('ACTIVE_ATTRIBUTES') ? 0 : true),
    getActiveUniform: (p, i) => ({ name: uniforms(p)[i], size: 1, type: 0 }),
    getUniformBlockIndex: (p, n) => (n in uboIndex ? uboIndex[n] : 0xffffffff),
    getShaderParameter: () => true, getExtension: () => null,
    getParameter: (p) => (p === E('MAX_UNIFORM_BUFFER_BINDINGS') ? 16 : p === E('MAX_ARRAY_TEXTURE_LAYERS') ? 256 : p === E('MAX_VERTEX_UNIFORM_VECTORS') ? 256 : p === E('MAX_COMBINED_TEXTURE_IMAGE_UNITS') ? 32 : p === E('MAX_TEXTURE_SIZE') ? 4096 : 0),
    getError: () => 0,
    getUniformLocation: (p, n) => ({ n }), getProgramInfoLog: () => '', getShaderInfoLog: () => '', checkFramebufferStatus: () => E('FRAMEBUFFER_COMPLETE'),
    getSyncParameter: () => E('SIGNALED'), isEnabled: () => false,
    enable: (c) => st.set(`en${c}`, true), disable: (c) => st.set(`en${c}`, false),
    activeTexture: (u) => { unit = u; }, bindTexture: (t, x) => set(`tex${unit}:${t}`, x), bindSampler: (u, s) => set(`smp${u}`, s),
    useProgram: (p) => { prog = p; set('prog', p); }, bindVertexArray: (v) => { vao = v; set('vao', v); },
    stencilFuncSeparate: (f, ...a) => set(`stencilFunc${f}`, ...a), stencilOpSeparate: (f, ...a) => set(`stencilOp${f}`, ...a),
    stencilFunc: (...a) => { set(`stencilFunc${E('FRONT')}`, ...a); set(`stencilFunc${E('BACK')}`, ...a); },
    stencilOp: (...a) => { set(`stencilOp${E('FRONT')}`, ...a); set(`stencilOp${E('BACK')}`, ...a); },
    vertexAttribPointer: (i, ...a) => set(`vap${id(vao)}:${i}`, ...a),
    bindBufferBase: (t, idx, b) => { if (t === E('UNIFORM_BUFFER') && b) uboBindingOfBuf.set(b, idx); },
    bindBuffer: (t, b) => { if (t === E('ELEMENT_ARRAY_BUFFER')) set(`ib${id(vao)}`, b); else if (t === E('UNIFORM_BUFFER')) curUboBuf = b; else set(`buf${t}`, b); },
    drawElements: (...a) => draws.push(JSON.stringify(['dE', ...a, ...sorted()])),
    drawArrays: (...a) => draws.push(JSON.stringify(['dA', ...a, ...sorted()])),
  };
  const STATEFUL = /^(viewport|depthRange|scissor|depthFunc|depthMask|polygonOffset|stencilMask|blendFuncSeparate|blendEquationSeparate|blendColor|colorMask|frontFace|cullFace|bindFramebuffer|clearColor|clearDepth|clearStencil)$/;
  const gl = Object.create(new Proxy({}, {
    get(t, k, recv) {
      if (typeof k !== 'string') return undefined;
      let v;
      if (/^[A-Z0-9_]+$/.test(k)) v = k === 'TEXTURE0' ? 0x84c0 : E(k);
      else if (own[k]) v = own[k];
      else if (k.startsWith('uniform')) {
        // (an array uniform by element: an upload of registers 3..5 from "u[3]" sets the same state as two uploads)
        const per = /Matrix4fv$/.test(k) ? 16 : /^uniform4[fi]v$/.test(k) ? 4 : /^uniform1[fi]v$/.test(k) ? 1 : 0;
        v = (loc, ...a) => {
          const m = /^(.*)\[(\d+)\]$/.exec(loc?.n ?? '');
          if (!per || !m) { set(`u${id(prog)}:${loc?.n}`, k, ...a); return; }
          const data = a[per === 16 ? 1 : 0], off = a[per === 16 ? 2 : 1] ?? 0, len = a[per === 16 ? 3 : 2] ?? data.length - off;
          for (let e = 0; e * per < len; e++) set(`u${id(prog)}:${m[1]}[${+m[2] + e}]`, k, ...data.subarray(off + e * per, off + (e + 1) * per));
        };
      }
      else if (STATEFUL.test(k)) v = (...a) => set(k, ...a);
      else if (/^(compressedT|t)ex(Sub)?Image[23]D$|^bufferS?u?b?Data$/.test(k)) v = (...a) => {
        if ((k === 'bufferData' || k === 'bufferSubData') && a[0] === E('UNIFORM_BUFFER')) {
          const bind = curUboBuf ? uboBindingOfBuf.get(curUboBuf) : undefined;
          if (bind !== undefined && ArrayBuffer.isView(a[1])) st.set(`ubo${bind}`, hash(a.length >= 5 ? a[1].subarray(a[3], a[3] + a[4]) : a[1]));
          return;
        }
        const tex = st.get(`tex${unit}:${a[0]}`);
        uploads.push(JSON.stringify([k, tex, ...a.map((x, i) => (!ArrayBuffer.isView(x) ? val(x) : x.byteLength > (1 << 20) ? hash(x.subarray(a[i + (k === 'bufferData' ? 2 : 1)], a[i + (k === 'bufferData' ? 2 : 1)] + a[i + (k === 'bufferData' ? 3 : 2)])) : hash(x)))]));
        st.set('uploads', uploads.length);
      }; // (the guest memory: the range given)
      else if (k.startsWith('create') || k === 'fenceSync') v = () => created({}); // (numbered at creation: the same in both runs)
      else v = () => ({});
      Object.defineProperty(recv, k, { value: v, writable: true });
      return v;
    },
  }));
  return Object.assign(gl, { canvas: { width: 320, height: 240 }, drawingBufferWidth: 320, drawingBufferHeight: 240, draws, uploads });
}

for (const api9 of [true, false]) {
  test(`GL state at every draw with the backend's caches as without them (Direct3D ${api9 ? 9 : 8})`, () => {
    let compared = 0;
    for (let seed = 1; seed <= depth(4, 3); seed++) { // (3 seeds: the 300 draws compared)
      const run = (noStateCache) => { const gl = stateGl(); randomSession({ createDevice: (dev) => new WebGLDevice(gl, dev, { noStateCache, noBatch: true }) }, seed, api9, () => {}); return gl; };
      const A = run(false), B = run(true), a = A.draws, b = B.draws;
      for (let i = 0; i < Math.max(A.uploads.length, B.uploads.length); i++) assert.equal(A.uploads[i]?.slice(0, 300), B.uploads[i]?.slice(0, 300), `seed ${seed}: upload ${i}`);
      assert.equal(a.length, b.length, `seed ${seed}: draws`);
      for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue;
        const x = JSON.parse(a[i]), y = JSON.parse(b[i]), ks = new Set(y.map((e) => JSON.stringify(e)));
        assert.fail(`seed ${seed}, draw ${i}: with the caches ${JSON.stringify(x.filter((e) => !ks.has(JSON.stringify(e))))}, without ${JSON.stringify(y.filter((e) => !new Set(x.map((f) => JSON.stringify(f))).has(JSON.stringify(e))))}`);
      }
      compared += a.length;
    }
    assert.ok(compared > 300, `draws compared: ${compared}`);
  });
}

// dbg:ORTHROS_GL_CACHE_CHECK=1 (WebGLDevice.cacheMiss): on every cache hit what the cache skipped is derived anyway and
// compared. Random sessions find no stale entry; a constant written without its stage's version moving is found.
test('cache check: random Direct3D 8 / 9 sessions find no stale per-draw cache; a write that bypasses a version is found', async () => {
  const { apiOpt, refreshApiOpt } = await import('../src/core/api-opt.js');
  globalThis.ORTHROS_GL_CACHE_CHECK = 1; refreshApiOpt();
  try {
    assert.equal(apiOpt.glCheck, true);
    for (const api9 of [true, false]) {
      for (let seed = 1; seed <= depth(4, 1); seed++) {
        const logs = [], devs = [];
        randomSession({ createDevice: (dev) => { const g = new WebGLDevice(stateGl(), dev, { log: (m) => logs.push(m) }); devs.push(g); return g; } }, seed, api9, () => {});
        assert.deepEqual(logs.filter((l) => l.includes('GL cache check')), [], `D3D${api9 ? 9 : 8} seed ${seed}`);
        assert.ok(devs.some((g) => g.stats.draws > 0), 'draws made');
      }
    }
    // negative control: vertex constants changed behind the device's back after every draw (constVersion alone moves,
    // as a writer missing its stage's version would do)
    const logs = []; let gfx = null;
    for (let seed = 1; seed <= 4 && !logs.some((l) => l.includes('GL cache check: stale vertex constant')); seed++) {
      randomSession({ createDevice: (dev) => (gfx = new WebGLDevice(stateGl(), dev, { log: (m) => logs.push(m) })) }, seed, true, () => {
        const d = gfx?.dev; if (!d?.vsConst) return;
        d.vsConst[0] += 1; d.constVersion++;
      });
    }
    assert.ok(logs.some((l) => l.includes('GL cache check: stale vertex constant')), 'a stale vertex constant is found');
  } finally { delete globalThis.ORTHROS_GL_CACHE_CHECK; refreshApiOpt(); }
});
