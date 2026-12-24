// The translated blocks in typed arrays (src/cpu/jit/block-table.js): BlockMap against a Map of { region, block } over
// random puts, moves to another region, releases by the region that no longer holds an address, deletions and growths —
// the bookkeeping that decides which translation runs at an address — and BlockList against the array it stands for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BlockList, BlockMap } from '../src/cpu/jit/block-table.js';

let seed = 77;
const rnd = (n) => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed % n; };

test('BlockMap: a Map of block addresses', () => {
  const byFn = new Map(); for (let f = 0; f < 400; f++) byFn.set(f, { fnIdx: f });
  const m = new BlockMap(byFn), ref = new Map(), addr = () => 0x401000 + 4 * rnd(30000);
  for (let i = 0; i < 200000; i++) {
    const a = addr(), op = rnd(10);
    if (op < 6) { const v = { region: byFn.get(rnd(400)), block: rnd(96) }; if (op & 1) m.set(a, v); else m.put(a, v.region.fnIdx, v.block); ref.set(a, v); }
    else if (op < 8) { const f = rnd(2) ? ref.get(a)?.region.fnIdx ?? 1 : rnd(400), mine = ref.get(a)?.region.fnIdx === f; assert.equal(m.release(a, f), mine); if (mine) ref.delete(a); }
    else if (op === 8) { assert.equal(m.delete(a), ref.delete(a)); }
    else { assert.equal(m.has(a), ref.has(a)); assert.deepEqual(m.get(a), ref.get(a)); }
    if (i === 120000) { m.clear(); ref.clear(); }
  }
  assert.equal(m.size, ref.size);
  for (let a = 0x401000; a < 0x401000 + 120000; a += 4) assert.deepEqual(m.get(a), ref.get(a));
});

test('BlockList: the array of a region\'s blocks', () => {
  const a = Array.from({ length: 40 }, (_, i) => ({ eip: 0x401000 + 32 * i, end: 0x401000 + 32 * i + 1 + rnd(32), index: 39 - i })), l = new BlockList(a);
  assert.equal(l.length, 40);
  assert.deepEqual([...l], a); assert.deepEqual(l.map((b) => b.end), a.map((b) => b.end));
  assert.equal(l.some((b) => b.index === 7), true); assert.equal(l.every((b) => b.eip < 0x401200), false);
  for (let k = 0; k < 500; k++) { const lo = 0x400f00 + rnd(0x700), hi = lo + rnd(40); assert.equal(l.overlaps(lo, hi), a.some((b) => b.eip < hi && b.end > lo)); }
  assert.equal(l.sameAs(new BlockList(a.map((b) => ({ ...b, end: b.end + 1 })))), true); assert.equal(l.sameAs(new BlockList(a.slice(1))), false);
});
