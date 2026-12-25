// Effect shadow filter (runtime.js FX_SHADOW_PTR) & Effect::SetTexture REFS_SET tracking:
// verifies redundant SetBool/SetInt/SetFloat/SetVector/SetMatrix/SetMatrixTranspose/SetRawValue/SetTexture calls are
// dropped in WASM, changed Effect::SetTexture updates REFS_SET so subsequent Texture::Release stays in WASM,
// BeginParameterBlock/EndParameterBlock/ApplyParameterBlock keep shadows synchronized, cross-type setters degrade
// cleanly without breaking queue ordering, and randomized call sequences match the JS reference bit-for-bit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { THUNK_BASE } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, EXIT, F } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import { Jit } from '../src/cpu/jit/jit.js';
import { DEFER_QUEUE, COM_MARKER, COM_REFS, FAST_STATS, REFS_ANY, FX_SHADOW_PTR } from '../src/cpu/jit/runtime.js';
import { d3dEnv } from './d3d-random.js';
import { defineEffects } from '../src/win32/d3dx9-effect.js';
import { effectBinary, op } from './fx-build.js';
import { PT, PC } from '../src/win32/d3dx9-fxparse.js';

const CODE = 0x20000000, SLOTS = 0x10000100, STACK = 0x10090000, SCRATCH = 0x10180000, THUNK_SIZE = 16;
const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
const push = (v) => [0x68, ...le(v)];
const callSlot = (i) => [0xff, 0x15, ...le(SLOTS + 4 * i)];

const METHODS = [
  ['ID3DXEffect::SetBool', 2], ['ID3DXEffect::SetInt', 2], ['ID3DXEffect::SetFloat', 2],
  ['ID3DXEffect::SetVector', 2], ['ID3DXEffect::SetMatrix', 2], ['ID3DXEffect::SetMatrixTranspose', 2],
  ['ID3DXEffect::SetRawValue', 4], ['ID3DXEffect::SetTexture', 2],
  ['ID3DXEffect::BeginParameterBlock', 0], ['ID3DXEffect::EndParameterBlock', 0], ['ID3DXEffect::ApplyParameterBlock', 1],
  ['IUnknown::AddRef', 0], ['IUnknown::Release', 0], ['ID3DXEffect::Observe', 0],
  ['ID3DXEffect::Begin', 2], ['ID3DXEffect::BeginPass', 1], ['ID3DXEffect::CommitChanges', 0],
  ['ID3DXEffect::EndPass', 0], ['ID3DXEffect::End', 0], ['IDirect3DDevice9::SetTransform', 2],
];
const M = Object.fromEntries(METHODS.map(([k], i) => [k.split('::')[1], i]));

const B = { cls: PC.SCALAR, type: PT.BOOL }, I = { cls: PC.SCALAR, type: PT.INT }, FL = { cls: PC.SCALAR, type: PT.FLOAT };
const V4 = { cls: PC.VECTOR, type: PT.FLOAT, rows: 1, cols: 4 }, M43 = { cls: PC.MATRIX_ROWS, type: PT.FLOAT, rows: 4, cols: 3 };
const M44 = { cls: PC.MATRIX_ROWS, type: PT.FLOAT, rows: 4, cols: 4 }, TEX = { cls: PC.OBJECT, type: PT.TEXTURE };

function makeEffect() {
  return effectBinary({
    params: [
      { name: 'b', t: B }, { name: 'i', t: I }, { name: 'f', t: FL },
      { name: 'v', t: V4 }, { name: 'm43', t: M43 }, { name: 'm44', t: M44 },
      { name: 't0', t: TEX }, { name: 't1', t: TEX },
    ],
    techniques: [
      { name: 'T0', passes: [{ name: 'P0', states: [{ op: op('rs', 7), value: 1 }] }] },
      { name: 'T1', passes: [{ name: 'P0', states: [{ op: op('texture'), index: 0, ref: 't0' }] }] },
    ],
  });
}

function session(useJit) {
  const E = d3dEnv(null, false, null), { mem, ctx, com, vm } = E;
  const out = E.alloc(64), pp = E.alloc(64);
  [320, 240, 22, 1, 0, 0, 1, 0, 1, 1, 75, 0, 0, 0].forEach((v, i) => mem.write32(pp + 4 * i, v));
  const d3d = E.defs.Direct3DCreate9[1](ctx([32]));
  assert.equal(com.implAt(d3d).CreateDevice(ctx([d3d, 0, 1, 0, 0x40, pp, out])), 0);
  const devPtr = mem.read32(out), dev = com.implAt(devPtr);
  mem.write32(devPtr + 4, COM_MARKER);
  // Mirror real com.js: keep COM reference counts in guest memory at ptr + COM_REFS
  const origAddRef = com.addRef.bind(com), origRelease = com.release.bind(com);
  com.addRef = (o) => { if (!o) return 0; const n = (mem.read32(o.ptr + COM_REFS) | 0) + 1; mem.write32(o.ptr + COM_REFS, n >>> 0); o.refs = n; return n; };
  com.release = (o) => { if (!o) return 0; const n = (mem.read32(o.ptr + COM_REFS) | 0) - 1; mem.write32(o.ptr + COM_REFS, n >>> 0); o.refs = n; if (n <= 0) { mem.write32(o.ptr + 4, 0); origRelease({ ...o, refs: 1 }); } return n; };
  void origAddRef;
  Object.assign(vm, { effectCtx: null, callGuest: () => 0, log: () => {} });
  const X = {}; com.interface ??= () => {};
  defineEffects(X, vm, { callMethod: (c, self, name, args) => com.implAt(self)[name](ctx([self, ...args])), textBuffer: () => 0 });
  const bytes = makeEffect(), src = E.alloc(bytes.length); mem.writeBytes(src, bytes);
  assert.equal(X.D3DXCreateEffect[1](ctx([devPtr, src, bytes.length, 0, 0, 0, 0, out, 0])), 0);
  const fxPtr = mem.read32(out), fx = com.implAt(fxPtr); mem.write32(fxPtr + 4, COM_MARKER);
  const h = (s) => { const p = E.alloc(s.length + 1); mem.writeCString(p, s); return fx.GetParameterByName(ctx([fxPtr, 0, p])) >>> 0; };
  const P = Object.fromEntries(['b', 'i', 'f', 'v', 'm43', 'm44', 't0', 't1'].map((k) => [k, h(k)]));
  const textures = [];
  for (let i = 0; i < 4; i++) {
    dev.CreateTexture(ctx([devPtr, 16, 16, 1, 0, 21, 1, out, 0]));
    const tp = mem.read32(out);
    mem.write32(tp + 4, COM_MARKER);
    const o = com.objectAt(tp);
    o.refs = 10; mem.write32(tp + COM_REFS, 10);
    textures.push(tp);
  }
  const S = { E, mem, ctx, com, dev, devPtr, fxPtr, fx, P, textures, snap: [], pb: 0 };
  S.state = () => JSON.stringify([
    fx.params.map((p) => (p.words ? Array.from(p.words) : p.obj?.ptr ?? 0)),
    textures.map((tp) => mem.read32(tp + COM_REFS) | 0),
  ]);
  S.call = (m, args) => {
    if (m === M.Observe) { S.snap.push(S.state()); return 0; }
    const name = METHODS[m][0].split('::')[1];
    if (name === 'AddRef') return com.addRef(com.objectAt(args[0]));
    if (name === 'Release') return com.release(com.objectAt(args[0]));
    const r = com.implAt(args[0])[name](ctx(args));
    return r === undefined ? 0 : r >>> 0;
  };
  if (useJit) {
    const cpu = new CpuState(mem, THREAD_STATES_BASE); cpu.reset();
    S.cpu = cpu; S.jit = new Jit(mem, new Interp(mem, cpu), { smc: true }); S.jit.cpu = cpu;
    METHODS.forEach(([k], i) => { S.jit.markFast(i, `com.dll!${k}`, true); mem.write32(SLOTS + 4 * i, THUNK_BASE + i * THUNK_SIZE); });
  }
  return S;
}

function drain(S) {
  const { mem } = S, len = mem.read32(DEFER_QUEUE);
  if (!len) return;
  mem.write32(DEFER_QUEUE, 0); mem.write32(DEFER_QUEUE + 4, 0); mem.write32(DEFER_QUEUE + 8, 0); mem.write32(DEFER_QUEUE + 12, 0);
  let p = DEFER_QUEUE + 16, end = p + len;
  while (p < end) {
    const idx = mem.read32(p), argc = mem.read32(p + 4), args = [];
    for (let i = 0; i < argc; i++) args.push(mem.read32(p + 8 + 4 * i));
    const sp = mem.read32(0x7ff00000); void sp; // noop
    const words = METHODS[idx][0].endsWith('SetVector') ? 4
      : METHODS[idx][0].endsWith('SetMatrix') || METHODS[idx][0].endsWith('SetMatrixTranspose') || METHODS[idx][0].endsWith('SetTransform') ? 16
      : METHODS[idx][0].endsWith('SetRawValue') ? (args[4] >>> 2) : 0;
    p += 4 * (2 + argc + words);
    S.call(idx, args);
  }
}

function runSeq(S, calls, useJit, keepQueue = false) {
  const { mem } = S;
  let toJs = 0;
  for (const [m, args, preMem] of calls) {
    if (preMem) for (const [addr, words] of preMem) for (let i = 0; i < words.length; i++) mem.write32(addr + 4 * i, words[i]);
    const resolved = args.map((v) => (v === 'PB' ? S.pb : v));
    if (!useJit) {
      const r = S.call(m, resolved);
      if (m === M.EndParameterBlock) S.pb = r;
      continue;
    }
    const { cpu, jit } = S;
    const code = [...[...resolved].reverse().flatMap(push), ...callSlot(m), 0xf4];
    mem.writeBytes(CODE, Uint8Array.from(code)); jit.invalidate(CODE, code.length);
    cpu.eip = CODE; cpu.esp = STACK; cpu.eflags = F.RESERVED1 | F.IF;
    for (let step = 0; step < 10; step++) {
      const r = jit.run({ maxInsns: 1e6 });
      if (r === EXIT.HALT) break;
      assert.equal(r, EXIT.THUNK);
      toJs++;
      drain(S);
      const argc = METHODS[m][1] + 1, sp = cpu.esp;
      const a = []; for (let i = 0; i < argc; i++) a.push(mem.read32(sp + 4 + 4 * i));
      const ret = S.call(m, a);
      cpu.eax = ret; cpu.eip = mem.read32(sp); cpu.esp = sp + 4 + 4 * argc;
    }
    if (m === M.EndParameterBlock) S.pb = cpu.eax >>> 0;
  }
  if (useJit && !keepQueue) drain(S);
  return toJs;
}

test('effect shadow filter drops redundant numeric & texture sets and keeps Texture::Release in WASM', () => {
  const A = session(true), { mem, fxPtr, P, textures } = A;
  const f1 = 0x3f800000, f2 = 0x40000000;
  for (let i = 0; i < 16; i++) mem.write32(SCRATCH + 4 * i, i === 0 ? f1 : f2);

  // Set initial values (all changed -> queued)
  const init = [
    [M.SetBool, [fxPtr, P.b, 5]], [M.SetInt, [fxPtr, P.i, 42]], [M.SetFloat, [fxPtr, P.f, f1]],
    [M.SetVector, [fxPtr, P.v, SCRATCH]], [M.SetMatrix, [fxPtr, P.m43, SCRATCH]],
    [M.SetMatrixTranspose, [fxPtr, P.m44, SCRATCH]], [M.SetRawValue, [fxPtr, P.v, SCRATCH + 4, 4, 8]],
    [M.SetTexture, [fxPtr, P.t0, textures[0]]], [M.SetTexture, [fxPtr, P.t1, textures[1]]],
  ];
  const d0 = mem.read32(FAST_STATS), r0 = mem.read32(FAST_STATS + 4);
  const toJs1 = runSeq(A, init, true);
  assert.equal(toJs1, 0, 'all initial setters stay in WASM');
  assert.equal(mem.read32(FAST_STATS) - d0, 1, 'SetRawValue writing identical words dropped');

  // Repeat identical calls: every single one must be dropped in WASM without queuing
  const d1 = mem.read32(FAST_STATS);
  const { cpu, jit } = A;
  const repeat = [
    [M.SetBool, [fxPtr, P.b, 99]], // nonzero == true == 1
    [M.SetInt, [fxPtr, P.i, 42]], [M.SetFloat, [fxPtr, P.f, f1]],
    [M.SetVector, [fxPtr, P.v, SCRATCH]], [M.SetMatrix, [fxPtr, P.m43, SCRATCH]],
    [M.SetMatrixTranspose, [fxPtr, P.m44, SCRATCH]], [M.SetRawValue, [fxPtr, P.v, SCRATCH, 0, 16]],
    [M.SetTexture, [fxPtr, P.t0, textures[0]]], [M.SetTexture, [fxPtr, P.t1, textures[1]]],
  ];
  const code = [...repeat.flatMap(([m, a]) => [...[...a].reverse().flatMap(push), ...callSlot(m)]), 0xf4];
  mem.writeBytes(CODE, Uint8Array.from(code)); jit.invalidate(CODE, code.length);
  cpu.eip = CODE; cpu.esp = STACK; cpu.eflags = F.RESERVED1 | F.IF;
  assert.equal(jit.run({ maxInsns: 1e6 }), EXIT.HALT);
  assert.equal(mem.read32(DEFER_QUEUE), 0, 'nothing queued when all values match shadow');
  assert.equal(mem.read32(FAST_STATS) - d1, repeat.length, 'every redundant setter dropped');

  // Change texture t0 -> textures[2], then AddRef/Release old and new textures while queued: must stay in WASM!
  const code2 = [
    ...push(textures[2]), ...push(P.t0), ...push(fxPtr), ...callSlot(M.SetTexture),
    ...push(textures[0]), ...callSlot(M.AddRef),
    ...push(textures[0]), ...callSlot(M.Release),
    ...push(textures[2]), ...callSlot(M.Release),
    0xf4,
  ];
  const r1 = mem.read32(FAST_STATS + 4);
  mem.writeBytes(CODE, Uint8Array.from(code2)); jit.invalidate(CODE, code2.length);
  cpu.eip = CODE; cpu.esp = STACK;
  assert.equal(jit.run({ maxInsns: 1e6 }), EXIT.HALT, 'SetTexture + AddRef/Release stay in WASM');
  assert.notEqual(mem.read32(DEFER_QUEUE + 4), REFS_ANY, 'SetTexture used REFS_SET, not REFS_ANY');
  assert.equal(mem.read32(FAST_STATS + 4) - r1, 3, 'all three AddRef/Release handled in WASM');
  drain(A);
  assert.equal(A.com.objectAt(textures[0]).refs, 10, 'old texture refcount exact');
  assert.equal(A.com.objectAt(textures[2]).refs, 10, 'new texture refcount exact');
  assert.ok(mem.read32(FAST_STATS + 4) >= r0 + 3);
});

test('effect shadow filter: randomized differential test matches JS reference (numeric, textures, parameter blocks, cross-type)', () => {
  const A = session(true), B = session(false);
  let x = 0x12345678;
  const rnd = (k) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return (x >>> 8) % k; };
  const fvals = [0x00000000, 0x80000000, 0x3f800000, 0xbf800000, 0x40400000, 0x41200000];
  const calls = [], { fxPtr, P, textures } = A;
  let recording = false, hasPb = false;
  for (let i = 0; i < 400; i++) {
    const r = rnd(100);
    if (r < 4 && !recording) { calls.push([M.BeginParameterBlock, [fxPtr]]); recording = true; continue; }
    if (r < 8 && recording) { calls.push([M.EndParameterBlock, [fxPtr]]); recording = false; hasPb = true; continue; }
    if (r < 12 && hasPb && !recording) { calls.push([M.ApplyParameterBlock, [fxPtr, 'PB']]); continue; }
    if (r < 22) calls.push([M.SetBool, [fxPtr, P.b, rnd(4)]]);
    else if (r < 32) calls.push([M.SetInt, [fxPtr, P.i, rnd(5) - 2]]);
    else if (r < 42) calls.push([M.SetFloat, [fxPtr, P.f, fvals[rnd(fvals.length)]]]);
    else if (r < 54) {
      const ws = [0, 1, 2, 3].map(() => fvals[rnd(fvals.length)]);
      calls.push([M.SetVector, [fxPtr, r < 52 ? P.v : P.i, SCRATCH], [[SCRATCH, ws]]]); // r>=52: cross-type SetVector on INT
    } else if (r < 66) {
      const ws = Array.from({ length: 16 }, () => fvals[rnd(fvals.length)]);
      calls.push([r < 60 ? M.SetMatrix : M.SetMatrixTranspose, [fxPtr, r % 2 ? P.m43 : P.m44, SCRATCH], [[SCRATCH, ws]]]);
    } else if (r < 76) {
      const off = rnd(4) * 4, cnt = rnd(4) * 4;
      const ws = Array.from({ length: 4 }, () => fvals[rnd(fvals.length)]);
      calls.push([M.SetRawValue, [fxPtr, P.v, SCRATCH, off, cnt], [[SCRATCH, ws]]]);
    } else if (r < 88) {
      const t = rnd(5) === 0 ? 0 : textures[rnd(textures.length)];
      calls.push([M.SetTexture, [fxPtr, rnd(2) ? P.t0 : P.t1, t]]);
      if (t && rnd(2)) { calls.push([M.AddRef, [t]]); calls.push([M.Release, [t]]); }
    } else calls.push([M.Observe, [fxPtr]]);
  }
  if (recording) calls.push([M.EndParameterBlock, [fxPtr]]);
  calls.push([M.Observe, [fxPtr]]);

  const d0 = A.mem.read32(FAST_STATS), r0 = A.mem.read32(FAST_STATS + 4);
  runSeq(A, calls, true);
  runSeq(B, calls, false);
  assert.deepEqual(A.snap, B.snap, 'every observed effect state and texture refcount matches reference');
  assert.equal(A.state(), B.state(), 'final state matches reference');
  assert.ok(A.mem.read32(FAST_STATS) - d0 > 20, 'shadow filter actually dropped redundant effect calls');
  assert.ok(A.mem.read32(FAST_STATS + 4) - r0 > 10, 'AddRef/Release stayed in WASM alongside Effect::SetTexture');
});

test('ORTHROS_FX_SHADOW=0 disables effect shadow allocation', () => {
  const prev = globalThis.ORTHROS_FX_SHADOW;
  globalThis.ORTHROS_FX_SHADOW = 0;
  try {
    const A = session(true);
    assert.equal(A.fx.fxShadow, 0);
    assert.equal(A.mem.read32(A.fx.handleBlock + FX_SHADOW_PTR), 0);
  } finally {
    if (prev === undefined) delete globalThis.ORTHROS_FX_SHADOW; else globalThis.ORTHROS_FX_SHADOW = prev;
  }
});

test('CommitChanges exact COMMIT_LIST preserves SHADOW_XFORM, tracks deterministic textures in REFS_SET, and EndPass invalidates it', () => {
  const A = session(true), B = session(false);
  for (const S of [A, B]) {
    S.dev.shadowOn();
    S.fx.SetTechnique(S.ctx([S.fxPtr, S.fx.techniques[1].handle]));
    S.fx.SetTexture(S.ctx([S.fxPtr, S.P.t0, S.textures[0]]));
  }
  const mat = [0x3f800000, 0, 0, 0, 0, 0x3f800000, 0, 0, 0, 0, 0x3f800000, 0, 0x40000000, 0, 0, 0x3f800000];
  const calls = [
    [M.SetTransform, [A.devPtr, 256, SCRATCH], [[SCRATCH, mat]]],
    [M.Begin, [A.fxPtr, SCRATCH + 64, 1]], // DONOTSAVESTATE
    [M.BeginPass, [A.fxPtr, 0]],
    // 1) CommitChanges with unchanged texture: keeps SHADOW_XFORM + SHADOW_TEX known, no REFS_ANY
    [M.CommitChanges, [A.fxPtr]],
    // 2) Same SetTransform must be dropped in WASM (SHADOW_XFORM was NOT wiped by CommitChanges!)
    [M.SetTransform, [A.devPtr, 256, SCRATCH]],
    // 3) Change effect texture t0 -> textures[1], CommitChanges, then Release(textures[0]): stays in WASM!
    [M.SetTexture, [A.fxPtr, A.P.t0, A.textures[1]]],
    [M.CommitChanges, [A.fxPtr]],
    [M.Release, [A.textures[0]]],
    [M.AddRef, [A.textures[1]]],
  ];
  const callsB = calls.map(([m, args, pre]) => [m, args.map((v) => (v === A.devPtr ? B.devPtr : v === A.fxPtr ? B.fxPtr : v === A.P.t0 ? B.P.t0 : v === A.textures[0] ? B.textures[0] : v === A.textures[1] ? B.textures[1] : v)), pre]);
  const d0 = A.mem.read32(FAST_STATS), r0 = A.mem.read32(FAST_STATS + 4);
  const toJs = runSeq(A, calls, true, true);
  runSeq(B, callsB, false);
  // Only BeginPass goes to JS (Begin, CommitChanges, SetTransform, SetTexture, Release, AddRef stay in WASM!)
  assert.equal(toJs, 1, `only BeginPass should leave WASM (got ${toJs})`);
  assert.notEqual(A.mem.read32(DEFER_QUEUE + 4), REFS_ANY, 'CommitChanges with tracked textures must not spill to REFS_ANY');
  assert.ok(A.mem.read32(DEFER_QUEUE + 4) > 0, 'REFS_SET tracked the texture swap from CommitChanges');
  assert.equal(A.mem.read32(FAST_STATS) - d0, 1, 'redundant SetTransform after CommitChanges dropped in WASM');
  assert.equal(A.mem.read32(FAST_STATS + 4) - r0, 2, 'Release and AddRef stayed in WASM after CommitChanges');
  drain(A);
  assert.equal(A.state(), B.state(), 'refcounts and effect state match reference after drain');
  assert.equal(A.dev.textures[0] ? 1 : 0, B.dev.textures[0] ? 1 : 0);
  // 4) EndPass followed by CommitChanges must invalidate COMMIT_LIST and fall back safely to REFS_ANY
  runSeq(A, [[M.EndPass, [A.fxPtr]], [M.CommitChanges, [A.fxPtr]]], true, true);
  assert.equal(A.mem.read32(DEFER_QUEUE + 4), REFS_ANY, 'CommitChanges after EndPass must mark REFS_ANY safely');
  drain(A);
  // 5) End on technique T0 (no textures touched) must not set REFS_ANY
  A.fx.SetTechnique(A.ctx([A.fxPtr, A.fx.techniques[0].handle]));
  A.fx.Begin(A.ctx([A.fxPtr, SCRATCH + 64, 0]));
  runSeq(A, [[M.End, [A.fxPtr]]], true, true);
  assert.equal(A.mem.read32(DEFER_QUEUE + 4), 0, 'End with no texture states leaves REFS_SET clean');
  drain(A);
});
