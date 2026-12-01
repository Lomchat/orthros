// tools/check/webgl-ranges.mjs on a stub WebGL 2 context: librw's 3D immediate draw made with the 2D draws' VAO (Vice
// City's far water before librw-im3d-vao.patch: drawn differently by every GPU, refused by none) is counted and named;
// made with its own VAO, it is not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addWebglRanges } from '../tools/check/webgl-ranges.mjs';

test('webgl ranges: a 3D draw with the 2D VAO counted as past its buffers, with its own VAO not', async () => {
  let install;
  await addWebglRanges({ addInitScript: async (f) => { install = f; } });
  class WebGL2RenderingContext {}
  const P = WebGL2RenderingContext.prototype;
  for (const k of ['bindBuffer', 'bufferData', 'bufferSubData', 'bindVertexArray', 'vertexAttribPointer', 'vertexAttribIPointer', 'enableVertexAttribArray',
    'disableVertexAttribArray', 'useProgram', 'shaderSource', 'attachShader', 'linkProgram', 'drawElements', 'drawArrays', 'drawRangeElements', 'getError']) P[k] = () => 0;
  let ids = 0;
  P.createVertexArray = () => ({ vao: ++ids });
  P.getProgramParameter = () => 3;
  P.getActiveAttrib = (p, i) => ({ name: ['in_pos', 'in_color', 'in_tex0'][i] });
  P.getAttribLocation = (p, n) => ({ in_pos: 0, in_color: 2, in_tex0: 5 })[n];
  const saved = { window: globalThis.window, ctx: globalThis.WebGL2RenderingContext };
  globalThis.window = { requestAnimationFrame: () => 0, WebGL2RenderingContext };
  globalThis.WebGL2RenderingContext = WebGL2RenderingContext;
  try {
    install();
    const R = window.__webglRanges, gl = new WebGL2RenderingContext(), heap = new Uint8Array(4096);
    const ARRAY = 0x8892, ELEMENT = 0x8893, FLOAT = 0x1406, UBYTE = 0x1401;
    const program = (vs) => { const p = {}, sh = {}; gl.shaderSource(sh, vs); gl.attachShader(p, sh); gl.linkProgram(p); return p; };
    const im2d = program('uniform vec4 u_xform; void main(){ gl_Position = in_pos * u_xform; }');
    const im3d = program('void\nmain(void)\n{ vec4 Vertex = u_world * vec4(in_pos, 1.0); gl_Position = u_proj * u_view * Vertex; v_tex0 = in_tex0; }');
    const vao = (vbo, stride, layout) => {
      gl.bindBuffer(ARRAY, vbo);
      const v = gl.createVertexArray();
      gl.bindVertexArray(v);
      for (const [i, n, t, off] of layout) { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, t, false, stride, off); }
      return v;
    };
    const vbo2 = {}, vbo3 = {}, ibo3 = {};
    const vao2 = vao(vbo2, 28, [[0, 4, FLOAT, 0], [2, 4, UBYTE, 16], [5, 2, FLOAT, 20]]);
    const vao3 = vao(vbo3, 40, [[0, 3, FLOAT, 0], [2, 4, UBYTE, 24], [5, 2, FLOAT, 28]]);
    // (a 2D sprite: 4 vertices, as Emscripten uploads them — the heap, an offset, a length)
    gl.bindVertexArray(vao2); gl.bindBuffer(ARRAY, vbo2); gl.bufferData(ARRAY, heap, 0x88E0, 0, 4 * 28); gl.useProgram(im2d); gl.drawArrays(4, 0, 4);
    heap.set(new Uint8Array(Uint16Array.from({ length: 60 }, (_, i) => i % 40).buffer), 2000);
    // (a 3D draw of 40 vertices, its 60 indices up to 39, as librw's im3DTransform and im3DRenderIndexedPrimitive make it)
    const draw3 = (v) => {
      gl.useProgram(im3d); gl.bindVertexArray(v);
      gl.bindBuffer(ARRAY, vbo3); gl.bufferData(ARRAY, heap, 0x88E0, 0, 40 * 40);
      gl.bindBuffer(ELEMENT, ibo3); gl.bufferData(ELEMENT, heap, 0x88E0, 2000, 120);
      gl.drawElements(4, 60, 0x1403, 0);
    };
    draw3(vao2);
    assert.equal(R.outOfRange, 1);
    assert.deepEqual(R.faults, { 'im3d with the VAO of im2d': 1 });
    assert.match(R.first[0].past[0], /vertex 39 ends at byte \d+, its buffer holds 112/);
    draw3(vao3);
    assert.equal(R.outOfRange, 1);
    assert.equal(R.draws, 3);
  } finally {
    globalThis.window = saved.window;
    globalThis.WebGL2RenderingContext = saved.ctx;
  }
});
