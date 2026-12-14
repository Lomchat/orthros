// Regression test for Firefox WebGL2 buffer / compressed-texture uploads from SharedArrayBuffer guest memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebGLDevice } from '../src/gfx/d3d8-webgl.js';

function makeSabMockGl(rejectSab = true) {
  const uploaded = [];
  const gl = {
    ARRAY_BUFFER: 0x8892, ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4, DYNAMIC_DRAW: 0x88e8, STREAM_DRAW: 0x88e0,
    RGBA8: 0x8058, FRAMEBUFFER: 0x8d40, SCISSOR_TEST: 0x0c11,
    COLOR_BUFFER_BIT: 0x4000, DEPTH_BUFFER_BIT: 0x0100, STENCIL_BUFFER_BIT: 0x0400,
    RENDERER: 0x1f01, MAX_TEXTURE_SIZE: 0x0d33, MAX_COMBINED_TEXTURE_IMAGE_UNITS: 0x8b4d,
    canvas: { width: 64, height: 64 },
    getExtension: () => null,
    getParameter: (p) => (p === 0x1f01 ? 'Firefox Mock' : 4096),
    createBuffer: () => ({ id: uploaded.length }),
    createVertexArray: () => ({}),
    bindVertexArray: () => {},
    bindFramebuffer: () => {},
    bindBuffer: () => {},
    disable: () => {},
    viewport: () => {},
    colorMask: () => {},
    depthMask: () => {},
    stencilMask: () => {},
    clearColor: () => {},
    clear: () => {},
    bufferData(target, data, usage, srcOff = 0, len) {
      if (rejectSab && typeof data === 'object' && data?.buffer instanceof SharedArrayBuffer) {
        throw new TypeError('SharedArrayBuffer view rejected by mock Firefox WebGL');
      }
      const bytes = typeof data === 'number' ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset + srcOff, len ?? (data.byteLength - srcOff));
      uploaded.push({ op: 'bufferData', target, bytes: Uint8Array.from(bytes) });
    },
    bufferSubData(target, dstOff, data, srcOff = 0, len) {
      if (rejectSab && typeof data === 'object' && data?.buffer instanceof SharedArrayBuffer) {
        throw new TypeError('SharedArrayBuffer view rejected by mock Firefox WebGL');
      }
      const bytes = new Uint8Array(data.buffer, data.byteOffset + srcOff, len ?? (data.byteLength - srcOff));
      uploaded.push({ op: 'bufferSubData', target, dstOff, bytes: Uint8Array.from(bytes) });
    },
    compressedTexImage2D(target, level, fmt, w, h, border, data) {
      if (rejectSab && data?.buffer instanceof SharedArrayBuffer) {
        throw new TypeError('SharedArrayBuffer view rejected by mock Firefox WebGL');
      }
      uploaded.push({ op: 'compressedTexImage2D', bytes: Uint8Array.from(data) });
    },
    compressedTexSubImage2D(target, level, x, y, w, h, fmt, data) {
      if (rejectSab && data?.buffer instanceof SharedArrayBuffer) {
        throw new TypeError('SharedArrayBuffer view rejected by mock Firefox WebGL');
      }
      uploaded.push({ op: 'compressedTexSubImage2D', bytes: Uint8Array.from(data) });
    },
  };
  return { gl, uploaded };
}

test('WebGLDevice uploads SharedArrayBuffer guest buffers and DXT textures when GL rejects SAB views (Firefox)', () => {
  const sab = new SharedArrayBuffer(4096);
  const u8 = new Uint8Array(sab);
  for (let i = 0; i < 64; i++) u8[1024 + i] = (i * 7 + 3) & 0xff;
  const { gl, uploaded } = makeSabMockGl(true);
  const dev = { proc: { mem: { u8, bytes: (a, n) => u8.subarray(a, a + n) } }, pp: { width: 64, height: 64 }, backBuffers: [] };
  const wgl = new WebGLDevice(gl, dev, { software: false });

  // Static vertex buffer backed directly by guest SAB (no shadow copy)
  const vb = { id: 1, mem: 1024, length: 32, usage: 0, dirty: true, dirtyRange: false };
  wgl.glBuffer(vb, 'vb');
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0].op, 'bufferData');
  assert.deepEqual(uploaded[0].bytes, Uint8Array.from(u8.subarray(1024, 1056)));

  // Subsequent partial sub-data update reuses staging mode cleanly
  u8[1024 + 8] = 0xaa; u8[1024 + 9] = 0xbb;
  vb.dirty = true; vb.dirtyRange = true; vb.dirtyLo = 8; vb.dirtyHi = 16;
  wgl.glBuffer(vb, 'vb');
  assert.equal(uploaded.length, 2);
  assert.equal(uploaded[1].op, 'bufferSubData');
  assert.equal(uploaded[1].dstOff, 8);
  assert.deepEqual(uploaded[1].bytes, Uint8Array.from(u8.subarray(1032, 1040)));

  // Streamed UP draw data from SAB
  wgl.streamData(gl.ARRAY_BUFFER, 1024, 16);
  assert.equal(uploaded.length, 3);
  assert.deepEqual(uploaded[2].bytes, Uint8Array.from(u8.subarray(1024, 1040)));

  // Compressed texture upload from SAB
  wgl.uploadCompressedTex(false, 0x0de1, 0, 0, 0, 4, 4, 0x83f1, u8.subarray(1024, 1032));
  assert.equal(uploaded.length, 4);
  assert.deepEqual(uploaded[3].bytes, Uint8Array.from(u8.subarray(1024, 1032)));
});
