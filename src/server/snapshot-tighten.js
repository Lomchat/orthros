// A shared snapshot's pieces made again smaller (snapshot-store.js tighten), a child process of the server, niced: each
// piece of `<base>.brp` decoded, each of its blocks put in the form that compresses best (../shared/snapshot-transform.js)
// and the whole at brotli quality 10 — 20 % fewer bytes than the pieces made at the publish (quality 5) on a 529 MiB
// machine, the browser's decoding time the same, ~10 minutes of one core for it (PARALLEL pieces at once). Every piece is
// decoded back and compared before it is written. Written beside them: `<base>.brt` and its index `<base>.brt.idx`
// ({ at, piece, offsets }; not `.json`: the store's records are those), both through temporary files. Done already for
// the snapshot's `at`: nothing.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { BLOCK, RAW, TAGS, forwardBlock, forwardPiece, inversePiece } from '../shared/snapshot-transform.js';

/** Pieces compressed at once (libuv's threads: the parent sets UV_THREADPOOL_SIZE). */
export const PARALLEL = 4;
const compress = promisify(zlib.brotliCompress), decompress = promisify(zlib.brotliDecompress);
const { BROTLI_PARAM_QUALITY: Q, BROTLI_PARAM_LGWIN: WIN, BROTLI_PARAM_SIZE_HINT: HINT } = zlib.constants;
const quick = { params: { [Q]: 1, [WIN]: 22 } };
const tmpBlock = new Uint8Array(BLOCK);

/** The tag whose form of `block` a quick compression says is smallest (RAW unless 3 % smaller: nothing to undo). */
export function chooseTag(block) {
  let best = RAW, size = zlib.brotliCompressSync(block, quick).length * 0.97;
  for (let tag = RAW + 1; tag < TAGS; tag++) {
    const dst = tmpBlock.subarray(0, block.length);
    forwardBlock(tag, block, dst);
    const n = zlib.brotliCompressSync(dst, quick).length;
    if (n < size) { size = n; best = tag; }
  }
  return best;
}

export async function tighten(base, { quality = 10 } = {}) {
  const idx = JSON.parse(fs.readFileSync(base + '.brp.json', 'utf8'));
  try {
    const done = JSON.parse(fs.readFileSync(base + '.brt.idx', 'utf8'));
    if (done.at === idx.at && fs.statSync(base + '.brt').size === done.offsets.at(-1)) return false;
  } catch { /* not made yet */ }
  // (a making cut short by a restart left its temporary file: one maker at a time, the parent's chain)
  for (const f of fs.readdirSync(path.dirname(base))) if (f.startsWith(path.basename(base) + '.brt.') && f.endsWith('.tmp')) fs.rmSync(path.join(path.dirname(base), f), { force: true });
  const n = idx.offsets.length - 1, src = fs.openSync(base + '.brp', 'r'), tmp = `${base}.brt.${process.pid}.tmp`, out = fs.openSync(tmp, 'w');
  const one = async (i) => {
    const wire = Buffer.alloc(idx.offsets[i + 1] - idx.offsets[i]);
    fs.readSync(src, wire, 0, wire.length, idx.offsets[i]);
    const piece = await decompress(wire);
    if (zlib.crc32(piece) !== idx.sums[i]) throw new Error(`piece ${i}: not its sum`);
    const t = forwardPiece(piece, chooseTag);
    const small = await compress(t, { params: { [Q]: quality, [WIN]: 22, [HINT]: t.length } });
    if (!piece.equals(inversePiece(await decompress(small), piece.length))) throw new Error(`piece ${i}: not the same bytes back`);
    return small;
  };
  try {
    const offsets = [0], pending = [];
    for (let i = 0; i < n || pending.length;) {
      if (i < n && pending.length < PARALLEL) { const p = one(i++); p.catch(() => {}); pending.push(p); continue; }
      const c = await pending.shift();
      fs.writeSync(out, c);
      offsets.push(offsets.at(-1) + c.length);
    }
    // (published again meanwhile: these are another snapshot's pieces)
    if (JSON.parse(fs.readFileSync(base + '.brp.json', 'utf8')).at !== idx.at) return false;
    fs.renameSync(tmp, base + '.brt');
    fs.writeFileSync(base + '.brt.idx.tmp', JSON.stringify({ at: idx.at, piece: idx.piece, offsets })); fs.renameSync(base + '.brt.idx.tmp', base + '.brt.idx');
    return true;
  } finally { fs.closeSync(src); fs.closeSync(out); fs.rmSync(tmp, { force: true }); }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  tighten(process.argv[2]).catch((e) => { console.error(`snapshot-tighten ${process.argv[2]}: ${e.message}`); process.exit(1); });
}
