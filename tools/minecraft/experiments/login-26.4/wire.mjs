// Bounded Node-only probe framing, not a replacement for the client's full protocol codec.
import { deflateSync, inflateSync } from 'node:zlib'
export const MAX_FRAME = 8 * 1024 * 1024
export const varint = value => {
  const out = []
  for (let n = value >>> 0; ; n >>>= 7) { out.push((n & 127) | (n > 127 ? 128 : 0)); if (n <= 127) break }
  return Buffer.from(out)
}
export const readVarint = (bytes, offset = 0) => {
  let value = 0
  for (let i = 0; i < 5; i++) {
    if (offset + i >= bytes.length) return undefined
    const b = bytes[offset + i]
    value |= (b & 127) << (7 * i)
    if (!(b & 128)) return { value: value >>> 0, end: offset + i + 1 }
  }
  throw new Error('Oversized VarInt')
}
export const string = value => { const b = Buffer.from(value); return Buffer.concat([varint(b.length), b]) }
export const readString = (bytes, offset = 0) => {
  const h = readVarint(bytes, offset)
  if (!h || h.value > MAX_FRAME || h.end + h.value > bytes.length) throw new Error('Truncated string')
  return { value: bytes.toString('utf8', h.end, h.end + h.value), end: h.end + h.value }
}
export const frame = (packet, threshold = -1) => {
  const body = threshold < 0 ? packet : packet.length < threshold ? Buffer.concat([varint(0), packet]) : Buffer.concat([varint(packet.length), deflateSync(packet)])
  return Buffer.concat([varint(body.length), body])
}
export const decode = (body, threshold = -1) => {
  if (threshold < 0) return body
  const n = readVarint(body)
  if (!n) throw new Error('Missing compressed data length')
  if (!n.value) return body.subarray(n.end)
  if (n.value > MAX_FRAME || n.value < threshold) throw new Error('Invalid compressed data length')
  const result = inflateSync(body.subarray(n.end), { maxOutputLength: MAX_FRAME })
  if (result.length !== n.value) throw new Error('Inflated length mismatch')
  return result
}
export const takeFrame = bytes => {
  const h = readVarint(bytes)
  if (!h) return undefined
  if (h.value > MAX_FRAME) throw new Error('Frame exceeds probe limit')
  return h.end + h.value <= bytes.length ? { body: bytes.subarray(h.end, h.end + h.value), end: h.end + h.value } : undefined
}
export const ACK_IDS = { options_applied: 5, login_acknowledged: 3 }
