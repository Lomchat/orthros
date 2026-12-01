// The WebGL draws that fetch vertices past the end of their buffers, counted in a page (any port's: re3, GoldSrc,
// OpenMW, the Win32 runtime's), installed before the page's scripts. WebGL 2 in Chrome no longer refuses such a draw: the
// GPU answers the fetches past a buffer's end as it likes (robust buffer access: zero, or any value in the buffer), so a
// draw that reads past its vertices looks different on each GPU — SwiftShader on this server, the player's Intel or
// NVIDIA — and no WebGL error tells it. The audit follows the vertex arrays' state (each VAO's attributes: buffer, size,
// type, stride, offset; its element buffer), the buffers' sizes and their index data (kept: the largest index of a draw's
// range), the program in use and the attributes it reads, and for each draw finds the attributes whose last fetched
// vertex lies past their buffer. Each program and VAO gets a number and a name — the program's from its vertex shader
// (`im2d`, `im3d`, `default`, … by a marker of its source; `p<n>` else), a VAO's from the program that drew with it first
// — so that a fault reads "the program im3d drew with the VAO of im2d".
//
// window.__webglRanges: { renderer, draws, outOfRange, errors (getError's non-zero answers, asked once a frame), faults:
// {"<program> with <vao's owner>": count}, first: [up to 8 faults described] }. Costs a JS wrapper per WebGL call and a scan of each
// indexed draw's indices: fine at SwiftShader's frame rate, not for measuring.
// Used by tools/re3/mmo-check.mjs (freewater: Vice City's far water, 2026-12-01).

/** The audit, in a Playwright page or context before its scripts. */
export async function addWebglRanges(target) {
  await target.addInitScript(() => {
    if (!window.WebGL2RenderingContext || window.__webglRanges) return;
    const R = window.__webglRanges = { renderer: null, draws: 0, outOfRange: 0, errors: 0, faults: {}, first: [] };
    const proto = WebGL2RenderingContext.prototype, orig = {};
    for (const k of ['bindBuffer', 'bufferData', 'bufferSubData', 'bindVertexArray', 'createVertexArray', 'vertexAttribPointer', 'vertexAttribIPointer',
      'enableVertexAttribArray', 'disableVertexAttribArray', 'useProgram', 'shaderSource', 'attachShader', 'linkProgram', 'drawElements', 'drawArrays',
      'drawRangeElements', 'getError']) orig[k] = proto[k];
    const SIZE = { 0x1400: 1, 0x1401: 1, 0x1402: 2, 0x1403: 2, 0x1404: 4, 0x1405: 4, 0x1406: 4, 0x140B: 2 };
    const ARRAY = 0x8892, ELEMENT = 0x8893;
    const state = new WeakMap(); // (a context's: the bound ARRAY_BUFFER, the bound VAO's record, the program)
    const buffers = new WeakMap(); // (WebGLBuffer → { size, index: Uint8Array copy when it held indices })
    const vaos = new WeakMap(); // (WebGLVertexArrayObject → { id, owner, element, attribs: [] })
    const shaders = new WeakMap(), programs = new WeakMap();
    let vaoIds = 0, programIds = 0;
    const newVao = () => ({ id: ++vaoIds, owner: null, element: null, attribs: [] });
    const S = (gl) => { let s = state.get(gl); if (!s) { s = { array: null, vao: newVao(), defaultVao: null, program: null }; s.defaultVao = s.vao; s.vao.owner = 'default VAO'; state.set(gl, s); } return s; };
    const bytes = (data) => data == null ? null : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
    const target = (s, t) => t === ARRAY ? s.array : t === ELEMENT ? s.vao.element : null;
    proto.bindBuffer = function (t, b) { const s = S(this); if (t === ARRAY) s.array = b; else if (t === ELEMENT) s.vao.element = b; return orig.bindBuffer.call(this, t, b); };
    proto.bufferData = function (t, data, usage, srcOffset, length) {
      const b = target(S(this), t);
      if (b) {
        let view = typeof data === 'number' ? null : bytes(data);
        if (view && srcOffset !== undefined) { const el = ArrayBuffer.isView(data) ? data.BYTES_PER_ELEMENT ?? 1 : 1; view = view.subarray(srcOffset * el, length ? (srcOffset + length) * el : undefined); }
        buffers.set(b, { size: typeof data === 'number' ? data : view?.byteLength ?? 0, index: t === ELEMENT && view ? view.slice() : null });
      }
      return orig.bufferData.apply(this, arguments);
    };
    proto.bufferSubData = function (t, offset, data, srcOffset, length) {
      const b = target(S(this), t), rec = b && buffers.get(b);
      if (rec?.index) { let view = bytes(data); if (view && srcOffset !== undefined) { const el = data.BYTES_PER_ELEMENT ?? 1; view = view.subarray(srcOffset * el, length ? (srcOffset + length) * el : undefined); } if (view) rec.index.set(view.subarray(0, Math.max(0, rec.index.length - offset)), offset); }
      return orig.bufferSubData.apply(this, arguments);
    };
    proto.createVertexArray = function () { const v = orig.createVertexArray.call(this); if (v) vaos.set(v, newVao()); return v; };
    proto.bindVertexArray = function (v) { const s = S(this); s.vao = v ? (vaos.get(v) ?? (vaos.set(v, newVao()), vaos.get(v))) : s.defaultVao; return orig.bindVertexArray.call(this, v); };
    const pointer = (integer) => function (i, size, type, a, b, c) {
      const s = S(this), [stride, offset] = integer ? [a, b] : [b, c];
      const at = (s.vao.attribs[i] ??= { enabled: false });
      Object.assign(at, { buffer: s.array, size, type, stride: stride || size * (SIZE[type] ?? 4), offset, bytes: size * (SIZE[type] ?? 4) });
      return (integer ? orig.vertexAttribIPointer : orig.vertexAttribPointer).apply(this, arguments);
    };
    proto.vertexAttribPointer = pointer(false);
    proto.vertexAttribIPointer = pointer(true);
    proto.enableVertexAttribArray = function (i) { (S(this).vao.attribs[i] ??= {}).enabled = true; return orig.enableVertexAttribArray.call(this, i); };
    proto.disableVertexAttribArray = function (i) { (S(this).vao.attribs[i] ??= {}).enabled = false; return orig.disableVertexAttribArray.call(this, i); };
    proto.shaderSource = function (sh, src) { shaders.set(sh, src); return orig.shaderSource.call(this, sh, src); };
    proto.attachShader = function (p, sh) { const rec = programs.get(p) ?? { id: ++programIds, sources: [], name: null, locations: null }; rec.sources.push(shaders.get(sh) ?? ''); programs.set(p, rec); return orig.attachShader.call(this, p, sh); };
    proto.linkProgram = function (p) { const r = orig.linkProgram.call(this, p), rec = programs.get(p); if (rec) rec.locations = null; return r; };
    proto.useProgram = function (p) { S(this).program = p; return orig.useProgram.call(this, p); };
    // (a program's name: its vertex shader's kind by a marker of its source - librw's im2d (u_xform), im3d, the default
    // pipeline's -; its attribute locations, asked once)
    const programOf = (gl, p) => {
      const rec = programs.get(p); if (!rec) return null;
      if (!rec.name) {
        const vs = rec.sources.find((t) => /gl_Position/.test(t)) ?? '';
        rec.name = /u_xform/.test(vs) ? 'im2d' : /in_weights/.test(vs.split('main')[1] ?? '') ? 'skin' : /DoDynamicLight\(/.test(vs.split('void\nmain')[1] ?? vs.split('main(')[1] ?? '') ? 'default' : /v_tex0 = in_tex0;/.test(vs) && /u_world \* vec4\(in_pos, 1.0\)/.test(vs) ? 'im3d' : `p${rec.id}`;
      }
      if (!rec.locations) {
        rec.locations = [];
        const n = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES) ?? 0;
        for (let i = 0; i < n; i++) { const a = gl.getActiveAttrib(p, i); const loc = a && !a.name.startsWith('gl_') ? gl.getAttribLocation(p, a.name) : -1; if (loc >= 0) rec.locations.push(loc); }
      }
      return rec;
    };
    const audit = (gl, last, describe) => {
      const s = S(gl), rec = s.program && programOf(gl, s.program);
      if (!R.draws++) { try { const info = gl.getExtension('WEBGL_debug_renderer_info'); R.renderer = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER); } catch { /* lost */ } }
      if (!rec || last < 0) return;
      s.vao.owner ??= rec.name;
      const past = [];
      for (const loc of rec.locations) {
        const a = s.vao.attribs[loc];
        if (!a?.enabled || !a.buffer) continue;
        const size = buffers.get(a.buffer)?.size ?? 0, end = a.offset + last * a.stride + a.bytes;
        if (end > size) past.push(`attribute ${loc}: vertex ${last} ends at byte ${end}, its buffer holds ${size}`);
      }
      if (!past.length) return;
      R.outOfRange++;
      const key = `${rec.name} with the VAO of ${s.vao.owner}`;
      R.faults[key] = (R.faults[key] ?? 0) + 1;
      if (R.first.length < 8) R.first.push({ program: rec.name, vao: s.vao.id, vaoOwner: s.vao.owner, draw: describe(), past });
    };
    const maxIndex = (gl, count, type, offset) => {
      const el = S(gl).vao.element, data = el && buffers.get(el)?.index;
      if (!data) return -1;
      const w = type === 0x1405 ? 4 : type === 0x1403 ? 2 : 1, n = Math.min(count, Math.floor((data.length - offset) / w));
      const view = w === 4 ? new Uint32Array(data.buffer, data.byteOffset + offset, n) : w === 2 ? new Uint16Array(data.buffer.slice(data.byteOffset + offset, data.byteOffset + offset + n * 2)) : data.subarray(offset, offset + n);
      let m = -1; for (let i = 0; i < view.length; i++) if (view[i] > m) m = view[i];
      return m;
    };
    proto.drawElements = function (mode, count, type, offset) {
      try { audit(this, maxIndex(this, count, type, offset), () => `drawElements(${mode}, ${count}, 0x${type.toString(16)}, ${offset})`); } catch { /* the audit never breaks a draw */ }
      return orig.drawElements.apply(this, arguments);
    };
    proto.drawRangeElements = function (mode, start, end, count, type, offset) {
      try { audit(this, maxIndex(this, count, type, offset), () => `drawRangeElements(${mode}, ${start}, ${end}, ${count})`); } catch { /* as drawElements */ }
      return orig.drawRangeElements.apply(this, arguments);
    };
    proto.drawArrays = function (mode, first, count) {
      try { audit(this, first + count - 1, () => `drawArrays(${mode}, ${first}, ${count})`); } catch { /* as drawElements */ }
      return orig.drawArrays.apply(this, arguments);
    };
    // (WebGL's own errors: asked once a frame of the page, of the last context drawn with)
    let lastGl = null;
    const draw0 = proto.drawElements;
    proto.drawElements = function (...a) { lastGl = this; return draw0.apply(this, a); };
    const raf = window.requestAnimationFrame.bind(window);
    const poll = () => { if (lastGl) { try { if (orig.getError.call(lastGl)) R.errors++; } catch { /* lost */ } } raf(poll); };
    raf(poll);
  });
}

/** The audit's counts in a page (null without it). */
export const readWebglRanges = (page) => page.evaluate(() => window.__webglRanges ? JSON.parse(JSON.stringify(window.__webglRanges)) : null).catch(() => null);
