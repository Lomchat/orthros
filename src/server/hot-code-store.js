// Hot packs kept for the browsers that made them (docs/hot-pack.md): a browser's WebAssembly engine keeps the machine code it
// made of a module only when that module came over HTTP, so the page leaves the pack it made of a game's hottest code here
// and reads it back at its next visits. An address is the SHA-256 of the module's bytes, checked when it is put: what a
// browser asks for is byte for byte what it left (or what another left that is the same), never someone else's code.
// Kept brotli in files <sha>.br, `maxBytes` in all: the ones asked for least recently go first — a pack missing here is left
// again by the browser that has it.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promisify } from 'node:util';

const gunzip = promisify(zlib.gunzip), brotli = promisify(zlib.brotliCompress);
const MiB = 1 << 20;
/** a pack as it is sent (gzip), as it is (cpu/jit/hot-pack.js PACK_BYTES, and room), the packs taken from one player in an hour */
export const MAX_WIRE = 16 * MiB;
const MAX_WASM = 32 * MiB, PUTS = 10, WINDOW_MS = 3600_000, TOUCH_MS = 3600_000;
/** answered before a pack is read when another is being taken (one at a time: tens of MB each) */
export const BUSY = 429;

export class HotCodeStore {
  constructor(dir, { maxBytes = 1024 * MiB, puts = PUTS } = {}) { this.dir = dir; this.maxBytes = maxBytes; this.puts = puts; this.recent = new Map(); this.taking = false; fs.mkdirSync(dir, { recursive: true }); }
  /**
   * Whether a pack may be sent now by `who` (a player, an address): one at a time, `puts` an hour each. True: the store is
   * taken until release() — called whatever becomes of the request.
   */
  take(who, now = Date.now()) {
    if (this.taking) return false;
    for (const [k, l] of this.recent) if (now - l[l.length - 1] >= WINDOW_MS) this.recent.delete(k);
    const l = (this.recent.get(who) ?? []).filter((t) => now - t < WINDOW_MS); if (l.length >= this.puts) return false;
    this.recent.set(who, [...l, now]); return this.taking = true;
  }
  release() { this.taking = false; }
  file(sha) { return path.join(this.dir, `${sha}.br`); }
  /** The pack `sha` (hex) from its gzipped bytes: the HTTP status to answer. */
  async put(sha, wire) {
    if (fs.existsSync(this.file(sha))) return 204;
    let wasm; try { wasm = await gunzip(wire, { maxOutputLength: MAX_WASM }); } catch { return 400; }
    if (wasm.length < 8 || wasm.readUInt32LE(0) !== 0x6d736100 || crypto.createHash('sha256').update(wasm).digest('hex') !== sha) return 400;
    const br = await brotli(wasm, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: wasm.length } });
    const tmp = `${this.file(sha)}.${process.pid}.tmp`;
    await fs.promises.writeFile(tmp, br); await fs.promises.rename(tmp, this.file(sha));
    this.prune();
    return 204;
  }
  /** its brotli bytes, or null */
  get(sha, now = Date.now()) {
    const f = this.file(sha);
    try { const br = fs.readFileSync(f); if (now - fs.statSync(f).mtimeMs > TOUCH_MS) fs.utimesSync(f, now / 1000, now / 1000); return br; } catch { return null; }
  }
  prune() {
    let all = 0; const l = [];
    for (const n of fs.readdirSync(this.dir)) { try { const st = fs.statSync(path.join(this.dir, n)); l.push([st.mtimeMs, st.size, n]); all += st.size; } catch { /* gone */ } }
    for (const [, size, n] of l.sort((a, b) => a[0] - b[0])) { if (all <= this.maxBytes) break; try { fs.unlinkSync(path.join(this.dir, n)); all -= size; } catch { /* gone */ } }
  }
}
