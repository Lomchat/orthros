// Direct-chained fast-API thunks (runtime.js ftDefer/ftAddRef/ftRelease/ftOther, translate.js fastChain):
// translated regions tail-call directly into fast thunks and back without spilling registers or returning to run().
// Verifies RS/TSS/SAMP short-circuit, AddRef/Release, D3DX split (fastD3dx), register preservation, and fallbacks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GuestMemory, THUNK_BASE, THUNK_SIZE } from '../src/cpu/memory.js';
import { CpuState, THREAD_STATES_BASE, EXIT, F, ST } from '../src/cpu/state.js';
import { Interp } from '../src/cpu/interp.js';
import { Jit } from '../src/cpu/jit/jit.js';
import { COM_MARKER, COM_REFS, DEFER_QUEUE, DEFER_CAP, FAST_STATS, SHADOW_BYTES, SHADOW_OWNER } from '../src/cpu/jit/runtime.js';

const CODE = 0x20000000, SLOTS = 0x10000100, DEV = 0x10002000, SH = 0x10004000, MAT = 0x10008000, OUT = 0x10009000;
const le = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24];
const push = (v) => [0x68, ...le(v)];
const call = (k) => [0xff, 0x15, ...le(SLOTS + 4 * k)];
const movEax = (a) => [0xa3, ...le(a)];

function runCase(fastChain) {
  const mem = new GuestMemory();
  const cpu = new CpuState(mem, THREAD_STATES_BASE);
  cpu.reset();
  // Set up live COM device at DEV with shadow block at SH and initial refcount 2
  mem.write32(DEV + 4, COM_MARKER);
  mem.write32(DEV + COM_REFS, 2);
  mem.write32(DEV + 12, SH);
  mem.write32(SH, 1); // shadow active
  mem.write32(SH + SHADOW_OWNER, DEV);
  // Set TEB + LastError = 0x1234
  const TEB = 0x1000a000;
  mem.write32(cpu.base + ST.FS_BASE, TEB);
  mem.write32(TEB + 0x34, 0x1234);
  // Program:
  // 1) SetRenderState(DEV, 7, 1) -> queues
  // 2) SetRenderState(DEV, 7, 1) -> dropped by RS short-circuit
  // 3) SetTextureStageState(DEV, 0, 1, 4) -> queues
  // 4) SetTextureStageState(DEV, 0, 1, 4) -> dropped by TSS short-circuit
  // 5) SetSamplerState(DEV, 1, 5, 2) -> queues
  // 6) SetSamplerState(DEV, 1, 5, 2) -> dropped by SAMP short-circuit
  // 7) AddRef(DEV) -> 3
  // 8) Release(DEV) -> 2
  // 9) GetLastError() -> 0x1234
  // 10) D3DXMatrixIdentity(MAT) -> MAT
  // 11) Release(DEV) -> 1
  // 12) Release(DEV) -> falls back to EXIT.THUNK (last ref!)
  const prog = [
    // Load recognizable values into ECX, EDX, EBX, EBP, ESI, EDI to verify preservation across fastChain
    0xb9, ...le(0x11112222), // mov ecx
    0xba, ...le(0x33334444), // mov edx
    0xbb, ...le(0x55556666), // mov ebx
    0xbd, ...le(0x77778888), // mov ebp
    0xbe, ...le(0x9999aaaa), // mov esi
    0xbf, ...le(0xbbbbcccc), // mov edi
    ...push(1), ...push(7), ...push(DEV), ...call(0), ...movEax(OUT + 0),
    ...push(1), ...push(7), ...push(DEV), ...call(0), ...movEax(OUT + 4),
    ...push(4), ...push(1), ...push(0), ...push(DEV), ...call(1), ...movEax(OUT + 8),
    ...push(4), ...push(1), ...push(0), ...push(DEV), ...call(1), ...movEax(OUT + 12),
    ...push(2), ...push(5), ...push(1), ...push(DEV), ...call(2), ...movEax(OUT + 16),
    ...push(2), ...push(5), ...push(1), ...push(DEV), ...call(2), ...movEax(OUT + 20),
    ...push(DEV), ...call(3), ...movEax(OUT + 24),
    ...push(DEV), ...call(4), ...movEax(OUT + 28),
    ...call(5), ...movEax(OUT + 32),
    ...push(0x40800000), ...push(0x40400000), ...push(0x40000000), ...push(MAT), ...call(6), ...movEax(OUT + 36),
    ...push(DEV), ...call(4), ...movEax(OUT + 40),
    ...push(DEV), ...call(4), // last Release: must exit EXIT.THUNK with thunk idx 5
    0xf4,
  ];
  mem.writeBytes(CODE, Uint8Array.from(prog));
  const jit = new Jit(mem, new Interp(mem, cpu), { smc: true, deferCom: true, fastChain, countChains: true });
  jit.cpu = cpu;
  const apis = [
    'com.dll!IDirect3DDevice9::SetRenderState',
    'com.dll!IDirect3DDevice9::SetTextureStageState',
    'com.dll!IDirect3DDevice9::SetSamplerState',
    'com.dll!IDirect3DDevice9::AddRef',
    'com.dll!IDirect3DDevice9::Release',
    'kernel32.dll!GetLastError',
    'd3dx9_30.dll!D3DXMatrixScaling',
  ];
  apis.forEach((name, k) => {
    const idx = k + 1;
    jit.markFast(idx, name, true);
    mem.write32(SLOTS + 4 * k, THUNK_BASE + idx * THUNK_SIZE);
  });
  cpu.eip = CODE; cpu.esp = 0x1000c000; cpu.eflags = F.RESERVED1 | F.IF;
  // First pass: translate & run up to last Release fallback (EXIT.THUNK)
  const ex1 = jit.run({ maxInsns: 1e6 });
  assert.equal(ex1, EXIT.THUNK, 'last Release must fall back to JS');
  assert.equal(mem.read32(cpu.base + ST.EXIT_ARG), 5, 'EXIT_ARG is Release thunk index');
  assert.equal(cpu.eip, THUNK_BASE + 5 * THUNK_SIZE, 'EIP points to Release thunk on fallback');
  // Verify all non-EAX/ESP registers survived intact across all chained fast thunks and fallback spill
  assert.equal(cpu.ecx, 0x11112222);
  assert.equal(cpu.edx, 0x33334444);
  assert.equal(cpu.ebx, 0x55556666);
  assert.equal(cpu.ebp, 0x77778888);
  assert.equal(cpu.esi, 0x9999aaaa);
  assert.equal(cpu.edi, 0xbbbbcccc);
  assert.equal(cpu.esp, 0x1000c000 - 8, 'stack has return addr + arg for pending Release');
  // Verify results
  assert.equal(mem.read32(OUT + 0), 0);
  assert.equal(mem.read32(OUT + 4), 0);
  assert.equal(mem.read32(OUT + 8), 0);
  assert.equal(mem.read32(OUT + 12), 0);
  assert.equal(mem.read32(OUT + 16), 0);
  assert.equal(mem.read32(OUT + 20), 0);
  assert.equal(mem.read32(OUT + 24), 3, 'AddRef -> 3');
  assert.equal(mem.read32(OUT + 28), 2, 'Release -> 2');
  assert.equal(mem.read32(OUT + 32), 0x1234, 'GetLastError');
  assert.equal(mem.read32(OUT + 36), MAT, 'D3DXMatrixScaling returns out ptr');
  assert.equal(mem.read32(OUT + 40), 1, 'Release -> 1');
  assert.equal(mem.readF32(MAT + 0), 2);
  assert.equal(mem.readF32(MAT + 4), 0);
  assert.equal(mem.readF32(MAT + 20), 3);
  assert.equal(mem.readF32(MAT + 40), 4);
  assert.equal(mem.readF32(MAT + 60), 1);
  // Queue has exactly 3 records: RS (20 B) + TSS (24 B) + SAMP (24 B) = 68 bytes
  assert.equal(mem.read32(DEFER_QUEUE), 68);
  assert.equal(mem.read32(FAST_STATS), 3, '3 redundant calls dropped');
  assert.equal(mem.read32(FAST_STATS + 4), 3, '3 fast AddRef/Release');
  return {
    transitions: jit.stats.chained,
    queue: Array.from(mem.u8.subarray(DEFER_QUEUE + 16, DEFER_QUEUE + 16 + 68)),
    shadow: Array.from(mem.u8.subarray(SH, SH + SHADOW_BYTES)),
  };
}

test('fastChain direct-chains DEFER (RS/TSS/SAMP), AddRef/Release, D3DX and matches non-chained bit-for-bit', () => {
  const off = runCase(false);
  const on = runCase(true);
  assert.deepEqual(on.queue, off.queue, 'queued records identical');
  assert.deepEqual(on.shadow, off.shadow, 'device shadow identical');
  assert.ok(on.transitions > off.transitions + 8, `fastChain should chain calls directly (on=${on.transitions}, off=${off.transitions})`);
});

test('fastChain RS short-circuit falls back to EXIT.THUNK when DEFER_QUEUE is full', () => {
  const mem = new GuestMemory();
  const cpu = new CpuState(mem, THREAD_STATES_BASE);
  cpu.reset();
  mem.write32(DEV + 4, COM_MARKER); mem.write32(DEV + 12, SH);
  mem.write32(SH, 1); mem.write32(SH + SHADOW_OWNER, DEV);
  mem.write32(DEFER_QUEUE, DEFER_CAP - 12); // < 20 bytes left for SetRenderState
  mem.writeBytes(CODE, Uint8Array.from([...push(99), ...push(7), ...push(DEV), ...call(0), 0xf4]));
  const jit = new Jit(mem, new Interp(mem, cpu), { smc: true, deferCom: true, fastChain: true });
  jit.cpu = cpu;
  jit.markFast(1, 'IDirect3DDevice9::SetRenderState', true);
  mem.write32(SLOTS, THUNK_BASE + THUNK_SIZE);
  cpu.eip = CODE; cpu.esp = 0x1000c000; cpu.eflags = F.RESERVED1;
  assert.equal(jit.run({ maxInsns: 1e6 }), EXIT.THUNK);
  assert.equal(mem.read32(cpu.base + ST.EXIT_ARG), 1);
  assert.equal(mem.read32(DEFER_QUEUE), DEFER_CAP - 12, 'queue unchanged on overflow fallback');
});
