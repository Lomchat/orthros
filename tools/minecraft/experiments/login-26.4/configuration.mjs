// Network interoperability only: consume runtime registry IDs; never assume a cached vanilla registry.
import assert from 'node:assert/strict'
import { readString, readVarint, string } from './wire.mjs'
export const clientInformation = () => Buffer.concat([string('en_us'), Buffer.from([2, 0, 1, 0, 1, 0, 0, 0])])

// Skip an unnamed network NBT tag, with bounds/depth/work limits. Values stay opaque to this probe.
function skipTag(bytes, offset) {
  let work = 0
  const take = n => { assert(n >= 0 && offset + n <= bytes.length, 'Truncated registry NBT'); const start = offset; offset += n; return start }
  const byte = () => bytes[take(1)]
  const length = () => { const n = bytes.readInt32BE(take(4)); assert(n >= 0 && n <= bytes.length, 'Invalid NBT length'); return n }
  const utf = () => { const n = bytes.readUInt16BE(take(2)); take(n) }
  const payload = (type, depth = 0) => {
    assert(depth < 64 && ++work <= bytes.length, 'Registry NBT budget exceeded')
    if (type >= 1 && type <= 6) { take([0, 1, 2, 4, 8, 4, 8][type]); return }
    if (type === 7 || type === 11 || type === 12) { take(length() * ({ 7: 1, 11: 4, 12: 8 }[type])); return }
    if (type === 8) { utf(); return }
    if (type === 9) { const item = byte(), n = length(); for (let i = 0; i < n; i++) payload(item, depth + 1); return }
    if (type === 10) { for (;;) { const item = byte(); if (item === 0) return; utf(); payload(item, depth + 1) } }
    throw new Error(`Unsupported NBT tag ${type}`)
  }
  payload(byte())
  return offset
}

export function registryData(bytes) {
  const name = readString(bytes)
  const count = readVarint(bytes, name.end)
  assert(count && count.value <= 65536, 'Invalid registry entry count')
  let offset = count.end
  const entries = []
  for (let id = 0; id < count.value; id++) {
    const key = readString(bytes, offset); offset = key.end
    assert.equal(bytes[offset++], 1, 'No known packs selected: registry data must be present')
    const start = offset
    offset = skipTag(bytes, offset)
    entries.push({ id, key: key.value, nbtBytes: offset - start })
  }
  assert.equal(offset, bytes.length, 'Trailing registry data')
  return { name: name.value, entries }
}

export function knownPacks(bytes) {
  const count = readVarint(bytes)
  assert(count && count.value < 1000, 'Invalid known pack count')
  let offset = count.end
  const packs = []
  for (let i = 0; i < count.value; i++) {
    const fields = []
    for (let j = 0; j < 3; j++) { const item = readString(bytes, offset); offset = item.end; fields.push(item.value) }
    packs.push({ namespace: fields[0], id: fields[1], version: fields[2] })
  }
  assert.equal(offset, bytes.length)
  return packs
}
