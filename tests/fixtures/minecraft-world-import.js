import { gzipSync, deflateSync, deflateRawSync, crc32 } from 'node:zlib';
// Synthetic save: one placed stone section and a chest with a stack, plus an embedded player's inventory/position.
export const string = (s) => { const b = Buffer.from(s), n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
const int = (n) => { const b = Buffer.alloc(4); b.writeInt32BE(n); return b; };
const payload = ([type, value]) => {
  if (type === 1) return Buffer.from([value & 255]);
  if (type === 2) { const b = Buffer.alloc(2); b.writeInt16BE(value); return b; }
  if (type === 3) return int(value);
  if (type === 4) { const b = Buffer.alloc(8); b.writeBigInt64BE(BigInt(value)); return b; }
  if (type === 12) { const b = Buffer.alloc(value.length * 8 + 4); b.writeInt32BE(value.length); value.forEach((v, i) => b.writeBigInt64BE(BigInt.asIntN(64, v), 4 + i * 8)); return b; }
  if (type === 11) return Buffer.concat([int(value.length), ...value.map(int)]);
  if (type === 5) { const b = Buffer.alloc(4); b.writeFloatBE(value); return b; }
  if (type === 6) { const b = Buffer.alloc(8); b.writeDoubleBE(value); return b; }
  if (type === 8) return string(value);
  if (type === 9) return Buffer.concat([Buffer.from([value[0]]), int(value[1].length), ...value[1].map(v => payload([value[0], v]))]);
  if (type === 10) return Buffer.concat([...Object.entries(value).filter(([, tag]) => tag).map(([name, tag]) => Buffer.concat([Buffer.from([tag[0]]), string(name), payload(tag)])), Buffer.from([0])]);
  throw Error('fixture tag');
};
export const nbt = (value) => Buffer.concat([Buffer.from([10, 0, 0]), payload([10, value])]);
const item = { id: [8, 'minecraft:stone'], Count: [1, 7], Slot: [1, 0] };
const player = { Dimension: [8, 'minecraft:overworld'], Pos: [9, [6, [1.5, 65, 2.5]]], Inventory: [9, [10, [item]]] };
export const level = gzipSync(nbt({ Data: [10, { Version: [10, { Name: [8, '1.21.4'] }], generatorName: [8, 'default'], RandomSeed: [4, 123], Player: [10, player] }] }));
export function region(overrides = {}) {
  const raw = nbt({ DataVersion: [3, 4189], xPos: [3, 0], zPos: [3, 0], Status: [8, 'full'],
    sections: [9, [10, [{ Y: [1, 4], block_states: [10, { palette: [9, [10, [{ Name: [8, 'minecraft:stone'] }]]] }] }]]],
    block_entities: [9, [10, [{ id: [8, 'minecraft:chest'], x: [3, 1], y: [3, 65], z: [3, 2], Items: [9, [10, [item]]] }]]], ...overrides });
  const packed = deflateSync(raw), out = Buffer.alloc(12288);
  out.writeUInt32BE((2 << 8) | 1, 0); out.writeUInt32BE(packed.length + 1, 8192); out[8196] = 2; packed.copy(out, 8197);
  return out;
}
export function zip(entries, method = 0) {
  const locals = [], centrals = []; let offset = 0;
  for (const [name, data, mode = 0] of entries) {
    const n = Buffer.from(name), compressed = method === 8 ? deflateRawSync(data) : data, sum = crc32(data);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(20, 4); local.writeUInt16LE(method, 8);
    local.writeUInt32LE(sum, 14); local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10); central.writeUInt32LE(sum, 16); central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28); central.writeUInt32LE((mode * 65536) >>> 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, n, compressed); centrals.push(central, n); offset += local.length + n.length + compressed.length;
  }
  const cd = Buffer.concat(centrals), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16); return Buffer.concat([...locals, cd, end]);
}
export const entries = (r = region()) => [['level.dat', level], ['region/r.0.0.mca', r]];
