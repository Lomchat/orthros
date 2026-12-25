// A player of a Minecraft private world moved to another name (docs/browser-ports.md, "Minecraft ports", "Private
// worlds"; tools/minecraft/worlds.mjs). The game's server in offline mode knows a player by a UUID made of their name
// (minecraft-worlds.js offlineUuid): another name is another player to it. Their files (players/, one per UUID) are not
// all that names them: a tamed animal's or a horse's Owner, a shoulder's parrot in the player's own file, a projectile's
// Owner, an item's Thrower and Owner, a villager's Gossips, a fox's Trusted, an evoker's or a vex's owner, whom a bee, a
// wolf, a warden or a zombified piglin is angry at, who is curing a zombie villager, a leash's holder, an interaction's
// last player, in the entity files; the vaults a player has opened, the trial spawners' players, a creaking heart, a
// player's head, in the chunks' block entities; the raids' heroes and the boss bars' players in data/. All of 26.4's
// (net.minecraft.core.UUIDUtil's codecs in its classes) are the UUID's 16 bytes in a row (an NBT int array of four), or
// its text in a few JSON files: the bytes of the old one replaced by the new one's wherever they are, the same length, so
// no other byte of a document moves. 16 bytes of an MD5 are nothing else by chance.
//
// Nothing is half-written: each file that changes is written whole beside the world (STAGE, in the world's own folder:
// the same disk), on disk, then a journal of what is to be moved in, then each one is moved in; stopped anywhere, the next
// call ends what the journal says (`finishMove`) or starts over. The files as they were are kept in STAGE/old until
// `forgetMove` — called once the world's server has started on the new ones.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { offlineUuid } from './minecraft-worlds.js';

/** Beside the world's folder: the new files, the journal, the old ones. */
export const STAGE = 'player-move';
const JOURNAL = 'journal.json', SECTOR = 4096;
const inflate = promisify(zlib.inflate), deflate = promisify(zlib.deflate), gunzip = promisify(zlib.gunzip), gzip = promisify(zlib.gzip);
/** The region files' compressions (the game's RegionFileVersion); lz4 (4) is no world's here (server.properties' default: deflate). */
const CODECS = { 1: [gunzip, gzip], 2: [inflate, deflate], 3: [async (b) => b, async (b) => b] };

/** The replacements of `from`'s UUID by `to`'s: its bytes, its text with and without dashes. */
const pairs = (from, to) => {
  const forms = (name) => { const text = offlineUuid(name), plain = text.replaceAll('-', ''); return [Buffer.from(plain, 'hex'), Buffer.from(text), Buffer.from(plain)]; };
  const a = forms(from), b = forms(to);
  return a.map((old, i) => [old, b[i]]);
};
/** `buf` with every replacement made (a copy), or null when there is none. */
function replaced(buf, changes) {
  let out = null;
  for (const [old, now] of changes) for (let i = buf.indexOf(old); i >= 0; i = buf.indexOf(old, i + old.length)) { out ??= Buffer.from(buf); now.copy(out, i); }
  return out;
}

/** A document (NBT gzipped or not, JSON) with the replacements made, or null. */
async function documentMoved(buf, changes) {
  if (buf[0] !== 0x1f || buf[1] !== 0x8b) return replaced(buf, changes);
  const out = replaced(await gunzip(buf), changes);
  return out && gzip(out);
}

/**
 * A region file (.mca: 1024 chunks, each at a sector of 4 KB with its length and compression, or in a file of its own —
 * c.<x>.<z>.mcc — past 255 sectors) with the replacements made: { file: Buffer | null, others: Map(name → Buffer) }. A
 * chunk that changes goes back to its sectors when it fits, else at the end; every other byte stays, a damaged chunk's too.
 */
async function regionMoved(file, changes) {
  let buf = await fs.promises.readFile(file), changed = false;
  const others = new Map(), size = buf.length, [, rx, rz] = /^r\.(-?\d+)\.(-?\d+)\.mca$/.exec(path.basename(file)) ?? [];
  if (size < 2 * SECTOR || rx === undefined) return { file: null, others };
  const chunk = async (i) => {
    const place = buf.readUInt32BE(i * 4), at = (place >>> 8) * SECTOR, sectors = place & 255;
    if (!place || at < 2 * SECTOR || at + 5 > size) return;
    const length = buf.readUInt32BE(at), type = buf[at + 4], codec = CODECS[type & 127];
    if (!codec || length < 1) return;
    const name = `c.${Number(rx) * 32 + (i & 31)}.${Number(rz) * 32 + (i >> 5)}.mcc`, external = !!(type & 128);
    let packed;
    if (external) { try { packed = await fs.promises.readFile(path.join(path.dirname(file), name)); } catch { return; } }
    else { if (at + 4 + length > size) return; packed = buf.subarray(at + 5, at + 4 + length); }
    let out; try { out = replaced(await codec[0](packed), changes); } catch { return; /* a chunk the game cannot read either */ }
    if (!out) return;
    const again = await codec[1](out), need = Math.ceil((again.length + 5) / SECTOR);
    // (nothing awaited from here on: the buffer's changes are one chunk's at a time)
    if (external) { others.set(name, again); return; }
    changed = true;
    if (need > 255) { others.set(name, again); buf.writeUInt32BE(1, at); buf[at + 4] = type | 128; return; }
    let to = at;
    if (need > sectors) {
      to = Math.ceil(buf.length / SECTOR) * SECTOR;
      buf = Buffer.concat([buf, Buffer.alloc(to - buf.length + need * SECTOR)]);
      buf.writeUInt32BE(((to / SECTOR) << 8 | need) >>> 0, i * 4);
    } else buf.fill(0, to, Math.min(buf.length, to + sectors * SECTOR));
    buf.writeUInt32BE(again.length + 1, to); buf[to + 4] = type; again.copy(buf, to + 5);
  };
  // (16 chunks at once: zlib's work is on Node's own threads)
  let next = 0; await Promise.all(Array.from({ length: 16 }, async () => { while (next < 1024) await chunk(next++); }));
  return { file: changed ? buf : null, others };
}

const writeWhole = (file, data) => { const fd = fs.openSync(file, 'w'); try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };

/**
 * The player of the stopped world in `dir` (its `world/` folder) moved from the name `from` to `to`: { changed } — how
 * many files. The one who had the new name there before (a guest of a world opened to LAN) gives way.
 */
export async function movePlayer(dir, from, to) {
  await finishMove(dir);
  const stage = path.join(dir, STAGE), world = path.join(dir, 'world'), changes = pairs(from, to), a = offlineUuid(from), b = offlineUuid(to);
  fs.rmSync(stage, { recursive: true, force: true });
  if (a === b || !fs.existsSync(world)) return { changed: 0 };
  fs.mkdirSync(path.join(stage, 'new'), { recursive: true });
  /** What is to be moved in: { from, to } in the world, `staged` the new file. */
  const moves = [];
  const add = (where, whereTo, data) => { const staged = `new/${moves.length}`; writeWhole(path.join(stage, staged), data); moves.push({ from: where, to: whereTo, staged }); };
  const walk = async (rel) => {
    for (const e of fs.readdirSync(path.join(world, rel), { withFileTypes: true })) {
      const at = path.join(rel, e.name), file = path.join(world, at);
      if (e.isDirectory()) { await walk(at); continue; }
      if (!e.isFile()) continue;
      if (e.name.endsWith('.mca')) {
        const { file: region, others } = await regionMoved(file, changes);
        if (region) add(at, at, region);
        for (const [name, data] of others) add(path.join(rel, name), path.join(rel, name), data);
      } else if (/\.(dat|dat_old|json)$/.test(e.name)) {
        // (a file of the player's own: named by their UUID, whatever is in it)
        const own = e.name.startsWith(`${a}.`), data = await fs.promises.readFile(file);
        let out = null; try { out = await documentMoved(data, changes); } catch { /* one the game cannot read either: as it is */ }
        if (own || out) add(at, own ? path.join(rel, b + e.name.slice(a.length)) : at, out ?? data);
      }
    }
  };
  await walk('');
  if (moves.length) { writeWhole(path.join(stage, `${JOURNAL}.tmp`), JSON.stringify({ from, to, moves })); fs.renameSync(path.join(stage, `${JOURNAL}.tmp`), path.join(stage, JOURNAL)); await finishMove(dir); }
  return { changed: moves.length };
}

/**
 * What a move's journal still says to do, done: { from, to }, or null without one. Each file moved in at once (a rename
 * over the old one, itself linked in old/ first): done twice, or stopped in the middle, it is the same.
 */
export async function finishMove(dir) {
  const stage = path.join(dir, STAGE), world = path.join(dir, 'world');
  let journal; try { journal = JSON.parse(fs.readFileSync(path.join(stage, JOURNAL), 'utf8')); } catch { return null; }
  const keep = (rel) => { const old = path.join(stage, 'old', rel); fs.mkdirSync(path.dirname(old), { recursive: true }); try { fs.linkSync(path.join(world, rel), old); } catch (e) { if (!['EEXIST', 'ENOENT'].includes(e.code)) throw e; } };
  for (const m of journal.moves) {
    const staged = path.join(stage, m.staged);
    if (!fs.existsSync(staged)) continue;
    keep(m.to);
    if (m.from !== m.to) { keep(m.from); fs.rmSync(path.join(world, m.from), { force: true }); }
    fs.renameSync(staged, path.join(world, m.to));
  }
  fs.rmSync(path.join(stage, JOURNAL));
  return { from: journal.from, to: journal.to };
}
/** The files as they were before the move: no longer needed. */
export const forgetMove = (dir) => { if (!fs.existsSync(path.join(dir, STAGE, JOURNAL))) fs.rmSync(path.join(dir, STAGE), { recursive: true, force: true }); };
