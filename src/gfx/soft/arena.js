// Shared WebAssembly.Memory arena for the software rasterizer (src/gfx/soft/):
//  - Low fixed region [0..1 MiB): atomic control block, render-pass descriptor, sRGB/gamma LUTs,
//    and per-worker L1 tile buffers (32x32 quad-interleaved color, depth, stencil, 8x8 Hi-Z).
//  - Frame Arena [1 MiB..33 MiB): O(1) bump allocator reset at every render pass flush (uniforms,
//    transformed vertices, triangle setup records, per-tile bin chunk lists).
//  - Persistent Heap [33 MiB..end): coalescing free-list allocator for textures (4x4 micro-tiled),
//    render targets, depth/stencil surfaces, and vertex/index buffers.
import { HAS_WASM_ATOMICS } from './wasm-ext.js';

export const TILE_SHIFT = 5;
export const TILE_SIZE = 1 << TILE_SHIFT; // 32x32 pixels
export const TILE_QUADS = (TILE_SIZE >> 1) * (TILE_SIZE >> 1); // 16x16 = 256 2x2 quads
export const TILE_BLOCKS = (TILE_SIZE >> 2) * (TILE_SIZE >> 2); // 8x8 = 64 4x4 Hi-Z blocks
export const MAX_WORKERS = 8;

// ---- Fixed low memory map (all byte offsets unless suffixed _I32)
// Control words placed on distinct 64-byte cache lines to eliminate false sharing across cores.
export const CTL = Object.freeze({
  JOB_SEQ: 0,       // i32 index 0  (byte 0): incremented to wake tile workers
  NEXT_TILE: 16,    // i32 index 16 (byte 64): atomic counter grabbed by workers
  DONE_WORKERS: 32, // i32 index 32 (byte 128): atomic counter of finished workers
  PHASE: 48,        // i32 index 48 (byte 192): 0=idle, 1=render pass, 2=shutdown
  NUM_WORKERS: 64,  // i32 index 64 (byte 256): total participating threads (1..MAX_WORKERS)
  SYNC_SEQ: 80,     // i32 index 80 (byte 320): pipeline sync epoch (wait until workers load new modules)
  SYNC_DONE: 96,    // i32 index 96 (byte 384): workers finished loading modules / unpark ack
  PARK_SEQ: 112,    // i32 index 112 (byte 448): bumped to wake helpers parked by dynamic thread scaling
});

// Pass descriptor starting at byte 512 (i32 index 128)
export const PASS_BYTE = 512;
export const PASS = Object.freeze({
  COLOR_PTR: 128,      // byte offset of target color buffer
  COLOR_FMT: 129,      // 0=RGBA8_LIN, 1=RGBA8_T4, 2=R32F_LIN, 3=R32F_T4, 4=RG32F_T4, 5=RGBA32F_T4
  COLOR_STRIDE: 130,   // bytes/row (linear) or micro-tile4 columns (T4)
  W: 131,              // target width in pixels
  H: 132,              // target height in pixels
  DEPTH_PTR: 133,      // byte offset of f32 depth buffer (0 if none)
  DEPTH_STRIDE: 134,   // pixels/row of depth buffer (>= W)
  STENCIL_PTR: 135,    // byte offset of u8 stencil buffer (0 if none)
  STENCIL_STRIDE: 136, // pixels/row of stencil buffer (>= W)
  TILE_COLS: 137,
  TILE_ROWS: 138,
  TOTAL_TILES: 139,
  CLEAR_FLAGS: 140,    // bit0=color, bit1=depth, bit2=stencil
  CLEAR_COLOR: 141,    // packed RGBA8 u32
  CLEAR_Z: 142,        // f32 bits
  CLEAR_STENCIL: 143,  // u8
  CLEAR_R: 144,        // f32 bits (for float targets)
  CLEAR_G: 145,        // f32 bits
  CLEAR_B: 146,        // f32 bits
  CLEAR_A: 147,        // f32 bits
  BIN_HEADS_PTR: 148,  // byte offset of totalTiles * 4 array of bin chunk pointers
  LOAD_COLOR: 149,     // 1 if color must be loaded from target before rasterizing tile
  LOAD_DEPTH: 150,     // 1 if depth must be loaded from target before rasterizing tile
  LOAD_STENCIL: 151,   // 1 if stencil must be loaded from target before rasterizing tile
  STORE_DEPTH: 152,    // 1 if tile depth must be written back
  STORE_STENCIL: 153,  // 1 if tile stencil must be written back
  GAMMA_PTR: 154,      // 0 or LUT_GAMMA byte offset (applied during back-buffer flush)
  TILE_ACTIVE_PTR: 155,// byte offset of u8[totalTiles] bit/flag array (1 if tile has bins or needs clear)
  DEPTH_W: 156,        // width of depth/stencil buffer (may be smaller than W!)
  DEPTH_H: 157,        // height of depth/stencil buffer (may be smaller than H!)
  DIRTY_X1: 158,
  DIRTY_Y1: 159,
});

// Parallel DXT decode descriptor starting at byte 640 (i32 index 160, disjoint from PASS 128..159)
export const DXT = Object.freeze({
  FMT: 160,             // 0=DXT1, 1=DXT2/3, 2=DXT4/5
  SRC_PTR: 161,         // byte offset of compressed DXT blocks in SoftArena
  DST_PTR: 162,         // byte offset of RGBA8 linear output in SoftArena
  W: 163,               // width in pixels
  H: 164,               // height in pixels
  BW: 165,              // block columns = max(1, (w + 3) >> 2)
  BH: 166,              // block rows = max(1, (h + 3) >> 2)
  DST_PITCH_WORDS: 167, // pixels (u32s) per output row
  NEXT_ROW: 168,        // atomic block-row counter grabbed by workers in strips of 4
});

// Target color layout constants
export const RT_FMT = Object.freeze({
  RGBA8_LIN: 0,
  RGBA8_T4: 1,
  R32F_LIN: 2,
  R32F_T4: 3,
  RG32F_T4: 4,
  RGBA32F_T4: 5,
});

// Lookup tables in [0x1000..0x2000)
export const LUT_SRGB_TO_LIN = 0x1000; // 256 * f32 = 1024 bytes
export const LUT_LIN_TO_SRGB = 0x1400; // 1024 * u8 = 1024 bytes
export const LUT_GAMMA = 0x1800;       // 256 * 4 bytes = 1024 bytes

// Per-worker L1 tile buffers in [0x10000..0x90000): 64 KiB per worker x 8 workers
export const WORKER_BASE = 0x10000;
export const WORKER_STRIDE = 0x10000;
export const TILE_COLOR_OFF = 0x0000;   // up to 16 KiB (256 quads x 16B RGBA8 or 64B RGBA32F)
export const TILE_DEPTH_OFF = 0x4000;   // 4 KiB (256 quads x 16B f32x4)
export const TILE_STENCIL_OFF = 0x5000; // 1 KiB (256 quads x 4B u8x4)
export const TILE_HIZ_MAX_OFF = 0x5400; // 256 B (64 f32 block maxZ)
export const TILE_HIZ_MIN_OFF = 0x5500; // 256 B (64 f32 block minZ)
export const TILE_ZMINMAX_OFF = 0x5600; // 8 B (tileMaxZ, tileMinZ)
export const WORKER_SCRATCH_OFF = 0x5800; // 42 KiB scratch per worker

// Frame Arena [1 MiB .. 33 MiB) = two 16 MiB double-buffered slots for async pass overlap!
export const FRAME_ARENA_BASE = 1 << 20;
export const FRAME_SLOT_SIZE = 16 << 20;
export const FRAME_ARENA_SIZE = FRAME_SLOT_SIZE * 2;
export const FRAME_ARENA_END = FRAME_ARENA_BASE + FRAME_ARENA_SIZE;

// Persistent Resource Heap starts at 33 MiB
export const HEAP_BASE = FRAME_ARENA_END;
export const WASM_PAGE = 65536;
export const MIN_PAGES = HEAP_BASE / WASM_PAGE; // 528 pages (33 MiB fixed low + Frame Arena)
export const INITIAL_PAGES = 1536; // 96 MiB virtual (demand-paged)
export const MAX_PAGES = 16384;    // 1 GiB max (BFME/AotR decoded textures + targets)

/**
 * Shared WebAssembly.Memory arena with:
 *  - bump-allocated Frame Arena (reset per render pass)
 *  - coalescing free-list Persistent Heap (textures, targets, VBs/IBs)
 *  - pre-populated sRGB / linear LUTs
 */
export class SoftArena {
  /** @param {{ shared?: boolean, initialPages?: number, maxPages?: number }} [opts] */
  constructor(opts = {}) {
    const wantShared = opts.shared ?? HAS_WASM_ATOMICS;
    this.shared = !!(wantShared && typeof SharedArrayBuffer !== 'undefined');
    this.maxPages = opts.maxPages ?? MAX_PAGES;
    const init = opts.initialPages ?? INITIAL_PAGES;
    this.memory = new WebAssembly.Memory({ initial: init, maximum: this.maxPages, shared: this.shared });
    this.refreshViews();
    this.frameSlot = 0;
    this.frameBase = FRAME_ARENA_BASE;
    this.frameEnd = FRAME_ARENA_BASE + FRAME_SLOT_SIZE;
    this.framePtr = this.frameBase;
    // Free-list blocks: sorted by addr ascending for O(n) coalescing (n is small: < few hundred blocks)
    this.heapEnd = HEAP_BASE;
    this.freeList = [];
    this.allocBytes = 0;
    this.allocCount = 0;
    this.initLuts();
  }

  /** Rebind typed array views whenever WebAssembly.Memory grows (SAB returns a new buffer wrapper on grow). */
  refreshViews() {
    const b = this.memory.buffer;
    this.buf = b;
    this.u8 = new Uint8Array(b);
    this.i32 = new Int32Array(b);
    this.u32 = new Uint32Array(b);
    this.f32 = new Float32Array(b);
  }

  /** Ensure views match current memory buffer (cheap identity check). */
  views() {
    if (this.buf !== this.memory.buffer) this.refreshViews();
    return this;
  }

  initLuts() {
    // sRGB u8 -> linear f32 (exact IEC 61966-2-1)
    const s2l = this.f32, off = LUT_SRGB_TO_LIN >> 2;
    for (let i = 0; i < 256; i++) {
      const s = i / 255;
      s2l[off + i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    }
    // linear 10-bit [0..1023] -> sRGB u8
    const l2s = this.u8;
    for (let i = 0; i < 1024; i++) {
      const v = i / 1023;
      const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
      l2s[LUT_LIN_TO_SRGB + i] = Math.max(0, Math.min(255, Math.round(s * 255)));
    }
    // identity gamma ramp
    for (let i = 0; i < 256; i++) {
      const o = LUT_GAMMA + i * 4;
      l2s[o] = i; l2s[o + 1] = i; l2s[o + 2] = i; l2s[o + 3] = 255;
    }
  }

  // ---- Frame Arena (double-buffered per-pass bump allocator, 16-byte aligned)
  resetFrame() { this.framePtr = this.frameBase; }
  swapFrameSlot() {
    this.frameSlot ^= 1;
    this.frameBase = FRAME_ARENA_BASE + this.frameSlot * FRAME_SLOT_SIZE;
    this.frameEnd = this.frameBase + FRAME_SLOT_SIZE;
    this.framePtr = this.frameBase;
  }
  frameRemaining() { return this.frameEnd - this.framePtr; }
  /** Allocate `bytes` (aligned to 16) from active Frame Arena slot; returns 0 if full (caller flushes pass). */
  allocFrame(bytes) {
    const p = (this.framePtr + 15) & ~15;
    const next = p + ((bytes + 15) & ~15);
    if (next > this.frameEnd) return 0;
    this.framePtr = next;
    return p;
  }

  // ---- Persistent Heap (64-byte aligned for cache-line & SIMD alignment)
  ensureBytes(endByte) {
    const cur = this.memory.buffer.byteLength;
    if (endByte <= cur) return true;
    const needPages = Math.ceil((endByte - cur) / WASM_PAGE);
    const growPages = Math.max(needPages, Math.min(256, this.maxPages - (cur / WASM_PAGE)));
    const actual = Math.min(growPages, this.maxPages - (cur / WASM_PAGE));
    if (actual < needPages) return false;
    this.memory.grow(actual);
    this.refreshViews();
    return true;
  }

  /** Allocate `size` bytes (64-byte aligned) in persistent WASM heap. Returns byte offset, or 0 on OOM. */
  malloc(size) {
    const aligned = Math.max(64, (size + 63) & ~63);
    // First-fit in freeList
    let bestIdx = -1, bestSize = Infinity;
    for (let i = 0; i < this.freeList.length; i++) {
      const b = this.freeList[i];
      if (b.size >= aligned && b.size < bestSize) {
        bestIdx = i; bestSize = b.size;
        if (b.size === aligned) break;
      }
    }
    if (bestIdx >= 0) {
      const b = this.freeList[bestIdx];
      const addr = b.addr;
      if (b.size === aligned) this.freeList.splice(bestIdx, 1);
      else { b.addr += aligned; b.size -= aligned; }
      this.allocBytes += aligned; this.allocCount++;
      return addr;
    }
    const addr = this.heapEnd;
    if (!this.ensureBytes(addr + aligned)) return 0;
    this.heapEnd = addr + aligned;
    this.allocBytes += aligned; this.allocCount++;
    return addr;
  }

  /** Free a persistent block allocated by `malloc(size)`. Coalesces adjacent free blocks. */
  free(addr, size) {
    if (!addr || size <= 0) return;
    const aligned = Math.max(64, (size + 63) & ~63);
    this.allocBytes -= aligned; this.allocCount--;
    // Insert sorted by addr and coalesce
    const fl = this.freeList;
    let i = 0;
    while (i < fl.length && fl[i].addr < addr) i++;
    fl.splice(i, 0, { addr, size: aligned });
    // Coalesce with next
    if (i + 1 < fl.length && fl[i].addr + fl[i].size === fl[i + 1].addr) {
      fl[i].size += fl[i + 1].size;
      fl.splice(i + 1, 1);
    }
    // Coalesce with prev
    if (i > 0 && fl[i - 1].addr + fl[i - 1].size === fl[i].addr) {
      fl[i - 1].size += fl[i].size;
      fl.splice(i, 1);
      i--;
    }
    // Trim tail back to heapEnd
    const last = fl[fl.length - 1];
    if (last && last.addr + last.size === this.heapEnd) {
      this.heapEnd = last.addr;
      fl.pop();
    }
  }
}
