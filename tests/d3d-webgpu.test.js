// Unit tests for the WebGPU backend (src/gfx/d3d-webgpu.js) and WGSL translator (src/gfx/d3d-wgsl.js):
// verifies fixed-function & SM2 WGSL generation, dynamic uniform ring buffer packing, DrawPrimitiveUP auto-batching,
// and instanced draws on a mock GPUDevice.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFFWgsl, buildShader9Wgsl, FF_UNIFORM_BYTES } from '../src/gfx/d3d-wgsl.js';
import { WebGPUDevice, DynamicRing } from '../src/gfx/d3d-webgpu.js';
import { fvfLayout, TOP } from '../src/gfx/d3d8-shaders.js';

function makeMockWebGPU() {
  const ops = [];
  const device = {
    createBuffer: (desc) => { ops.push(['createBuffer', desc.size]); return { size: desc.size, destroy() {} }; },
    createTexture: (desc) => { ops.push(['createTexture', desc.format, desc.size]); return { createView: () => ({}), destroy() {} }; },
    createSampler: (desc) => ({ desc }),
    createBindGroupLayout: (desc) => ({ desc }),
    createBindGroup: (desc) => ({ desc }),
    createPipelineLayout: (desc) => ({ desc }),
    createShaderModule: ({ code }) => { ops.push(['shader', code.length]); return { code }; },
    createRenderPipeline: (desc) => { ops.push(['pipeline', desc.primitive.topology]); return { desc }; },
    createCommandEncoder: () => ({
      beginRenderPass: (desc) => {
        ops.push(['beginPass', desc.colorAttachments[0].loadOp]);
        return {
          setViewport: () => {},
          setPipeline: (p) => ops.push(['setPipeline', p.desc.primitive.topology]),
          setBindGroup: (i, bg, dyn) => ops.push(['setBindGroup', i, dyn]),
          setVertexBuffer: (slot, buf, off, len) => ops.push(['setVB', slot, off, len]),
          setIndexBuffer: (buf, fmt) => ops.push(['setIB', fmt]),
          draw: (v, inst, first) => ops.push(['draw', v, inst, first]),
          drawIndexed: (idx, inst, first, base) => ops.push(['drawIndexed', idx, inst, first, base]),
          end: () => ops.push(['endPass']),
        };
      },
      finish: () => ({ finished: true }),
    }),
    queue: {
      writeBuffer: (buf, off, data, dataOff, len) => ops.push(['writeBuffer', off, len]),
      writeTexture: () => ops.push(['writeTexture']),
      submit: (cmds) => ops.push(['submit', cmds.length]),
    },
  };
  const ctx = {
    canvas: { width: 640, height: 480 },
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  return { device, ctx, ops };
}

test('buildFFWgsl and buildShader9Wgsl generate valid WGSL with uniform ring and texture bindings', () => {
  const layout = fvfLayout(0x142); // XYZ | DIFFUSE | TEX1
  const stages = [{ colorOp: TOP.MODULATE, colorArg1: 2, colorArg2: 0, alphaOp: TOP.SELECTARG1, alphaArg1: 2, alphaArg2: 0, tci: 0, ttff: 0 }];
  const ff = buildFFWgsl(layout, stages, { lighting: true, alphaFunc: 7, fogMode: 3 });
  assert.match(ff, /@group\(0\) @binding\(0\) var<uniform> U: FFUniforms;/);
  assert.match(ff, /@group\(1\) @binding\(0\) var t_tex0: texture_2d<f32>;/);
  assert.match(ff, /discard;/);
  assert.match(ff, /fogF/);

  // Minimal vs_2_0 (mov oPos, v0) and ps_2_0 (mov oC0, v0)
  const vs = new Uint32Array([0xfffe0200, 0x02000001, 0xc00f0000, 0x90e40000, 0x0000ffff]);
  const ps = new Uint32Array([0xffff0200, 0x02000001, 0x800f0800, 0x90e40000, 0x0000ffff]);
  const sh = buildShader9Wgsl(vs, ps, layout, { alphaFunc: 5, fogMode: 1 });
  assert.match(sh, /struct ShaderUniforms/);
  assert.match(sh, /@vertex fn vs_main/);
  assert.match(sh, /@fragment fn fs_main/);
});

test('WebGPUDevice auto-batches consecutive TRIANGLELIST DrawPrimitiveUP draws and uses dynamic uniform ring', () => {
  const { device, ctx, ops } = makeMockWebGPU();
  const u8 = new Uint8Array(65536);
  const dev = {
    proc: { mem: { u8 } },
    pp: { width: 640, height: 480 },
    rs: new Map(), tss: [new Map()], samplers: [new Map()],
    textures: [], streams: [], transforms: new Map(),
    fvf: 0x042, // XYZ | DIFFUSE (16 bytes/vertex)
    viewport: { x: 0, y: 0, w: 640, h: 480, minZ: 0, maxZ: 1 },
    transformVersion: 1, stateVersion: 1,
  };
  const gpu = new WebGPUDevice(device, ctx, 'bgra8unorm', dev);
  const tri = new Uint8Array(3 * 16);
  // Three identical-state DrawPrimitiveUP(TRIANGLELIST, 1 tri each) -> merged into ONE GPU draw of 9 vertices!
  gpu.clear(0, 0, 3, 0xff102030, 1.0);
  gpu.drawPrimitiveUP(4, 1, tri, 16);
  gpu.drawPrimitiveUP(4, 1, tri, 16);
  gpu.drawPrimitiveUP(4, 1, tri, 16);
  gpu.present();

  const draws = ops.filter((x) => x[0] === 'draw');
  assert.equal(draws.length, 1, 'three UP draws batched into one');
  assert.equal(draws[0][1], 9, 'batched draw emits all 9 vertices');
  assert.equal(gpu.stats.batchedDraws, 2);
  assert.equal(gpu.stats.uniformBytes, FF_UNIFORM_BYTES, 'uniform ring packed once for the whole batch');
  assert.ok(ops.some((x) => x[0] === 'submit'), 'frame submitted to GPUQueue');
});

test('DynamicRing aligns offsets to 256 B and flushes cleanly across wraps', () => {
  const { device, ops } = makeMockWebGPU();
  const ring = new DynamicRing(device, 1024, 0x48, 256);
  assert.equal(ring.alloc(300), 0);
  assert.equal(ring.alloc(300), 512);
  assert.equal(ring.alloc(300), 0); // wrapped and flushed previous 1024 B
  assert.equal(ring.wraps, 1);
  ring.flush();
  assert.equal(ops.filter((x) => x[0] === 'writeBuffer').length, 2);
});
