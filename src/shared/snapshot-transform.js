// A reversible transform of a shared snapshot's bytes before brotli (src/server/snapshot-tighten.js, undone by the page:
// src/web/snapshot-fetch.js). Much of a machine's memory is 32-bit pixels (the textures' system copies: 344 MiB of one
// game's 529): as they are brotli leaves 17 % of them, 10 % once each colour is taken off the green one, each byte
// written as its difference from the same channel of the pixel before, and the four channels put in planes of their own.
// Generic: nothing is known of what a block holds — each BLOCK of a piece keeps the form that compresses it best, said by
// its tag. The transformed piece: one tag byte per block, then the blocks (each of its own length).
export const BLOCK = 0x10000;
/** as it is; green taken off, delta, planes; delta, planes; delta; planes */
export const RAW = 0, GREEN = 1, DELTA_PLANES = 2, DELTA = 3, PLANES = 4;
export const TAGS = 5;

/** Bytes of the transformed form of `raw` bytes. */
export const transformedLength = (raw) => raw + Math.ceil(raw / BLOCK);

/** `src` (a block) into `dst` (as long) under `tag`. The bytes past the last whole 32-bit word stay as they are. */
export function forwardBlock(tag, src, dst) {
  const n = src.length >>> 2;
  dst.set(src);
  if (tag === RAW) return;
  let p0 = 0, p1 = 0, p2 = 0, p3 = 0;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    let c0 = src[j], c1 = src[j + 1], c2 = src[j + 2], c3 = src[j + 3];
    if (tag === GREEN) { c0 = (c0 - c1) & 255; c2 = (c2 - c1) & 255; }
    let d0 = c0, d1 = c1, d2 = c2, d3 = c3;
    if (tag !== PLANES) { d0 -= p0; d1 -= p1; d2 -= p2; d3 -= p3; p0 = c0; p1 = c1; p2 = c2; p3 = c3; }
    if (tag === DELTA) { dst[j] = d0; dst[j + 1] = d1; dst[j + 2] = d2; dst[j + 3] = d3; }
    else { dst[i] = d0; dst[n + i] = d1; dst[2 * n + i] = d2; dst[3 * n + i] = d3; }
  }
}

/** The inverse of forwardBlock. */
export function inverseBlock(tag, src, dst) {
  if (tag === RAW) { dst.set(src); return; }
  if (tag >= TAGS) throw new Error(`snapshot transform: tag ${tag}`);
  const n = src.length >>> 2;
  if (n * 4 !== src.length) dst.set(src.subarray(n * 4), n * 4);
  // (a word a pixel, the channels added in two lanes each — 0x00FF00FF, no carry crosses from one into the other: three
  // times faster than a byte at a time, 3 ms a 4 MiB piece; dst is 4-byte aligned, a block of its own or of its piece)
  const out = new Uint32Array(dst.buffer, dst.byteOffset, n), M = 0x00ff00ff;
  if (tag === DELTA) {
    const w = src.byteOffset & 3 ? new Uint32Array(new Uint8Array(src.subarray(0, n * 4)).buffer) : new Uint32Array(src.buffer, src.byteOffset, n);
    let lo = 0, hi = 0;
    for (let i = 0; i < n; i++) {
      const v = w[i]; lo = (lo + (v & M)) & M; hi = (hi + ((v >>> 8) & M)) & M;
      out[i] = lo | (hi << 8);
    }
    return;
  }
  const n2 = 2 * n, n3 = 3 * n;
  if (tag === PLANES) { for (let i = 0; i < n; i++) out[i] = src[i] | (src[n + i] << 8) | (src[n2 + i] << 16) | (src[n3 + i] << 24); return; }
  const green = tag === GREEN;
  let lo = 0, hi = 0;
  for (let i = 0; i < n; i++) {
    lo = (lo + (src[i] | (src[n2 + i] << 16))) & M; hi = (hi + (src[n + i] | (src[n3 + i] << 16))) & M;
    const g = hi & 255;
    out[i] = (green ? (lo + g * 0x00010001) & M : lo) | (hi << 8);
  }
}

/** The transformed form of a piece, each block under the tag `choose(block)` says. */
export function forwardPiece(piece, choose) {
  const blocks = Math.ceil(piece.length / BLOCK), out = new Uint8Array(blocks + piece.length);
  for (let b = 0; b < blocks; b++) {
    const src = piece.subarray(b * BLOCK, (b + 1) * BLOCK), tag = choose(src);
    out[b] = tag;
    forwardBlock(tag, src, out.subarray(blocks + b * BLOCK, blocks + b * BLOCK + src.length));
  }
  return out;
}

/** The `raw` bytes of a transformed piece `t`. */
export function inversePiece(t, raw) {
  const blocks = Math.ceil(raw / BLOCK), out = new Uint8Array(raw);
  if (t.length !== blocks + raw) throw new Error('snapshot transform: a piece of another length');
  for (let b = 0; b < blocks; b++) {
    const len = Math.min(BLOCK, raw - b * BLOCK);
    inverseBlock(t[b], t.subarray(blocks + b * BLOCK, blocks + b * BLOCK + len), out.subarray(b * BLOCK, b * BLOCK + len));
  }
  return out;
}
