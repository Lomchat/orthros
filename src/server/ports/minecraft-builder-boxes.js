// The preview of a build (minecraft-builder.js) as few boxes as it can be: the game draws each one as a block display of
// blue glass, a whole house in some hundred of them instead of one per block. Cells are the build's own coordinates.

/** What a preview leaves out: plants, lights and things laid on the ground, which only blur a building's shape. */
const SMALL = /^(air|cave_air|void_air|water|short_grass|tall_grass|(large_)?fern|bush|firefly_bush|poppy|dandelion|\w*_tulip|cornflower|\w*daisy|allium|azure_bluet|blue_orchid|lily_\w+|\w*_petals|wildflowers|leaf_litter|\w*carpet|\w*torch|\w*lantern|\w*candle|wheat|carrots|potatoes|beetroots|dirt_path|farmland|grass_block|dirt|coarse_dirt|potted_\w+|flower_pot|\w*_button|\w*_pressure_plate|vine|glow_lichen|sugar_cane|rose_bush|peony|lilac|sunflower|\w*_banner|snow|cobweb)$/;
export const isShown = (block) => !SMALL.test(block.replace(/^minecraft:/, '').replace(/\[.*/, ''));

const O = 64, W = 256; // (a cell's coordinates are within ±64 of the build's corner, and under 192)
const key = (x, y, z) => ((y + O) * W + (z + O)) * W + (x + O);
const X = 1, Z = W, Y = W * W;

/** The cells of `need` covered by boxes [x, y, z, width, height, depth], which may also run over the cells of `may`. */
export function mergeBoxes(need, may = new Set()) {
  const left = new Set(need), boxes = [], ok = (k) => left.has(k) || may.has(k), step = [X, Y, Z];
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const k of [...need].sort((a, b) => a - b)) {
    if (!left.has(k)) continue;
    let best = null, most = 0;
    for (const order of orders) {
      const s = [1, 1, 1];
      for (const a of order) {
        const [b, c] = [0, 1, 2].filter((v) => v !== a);
        for (let grows = true; grows;) {
          const face = k + s[a] * step[a];
          for (let i = 0; i < s[b] && grows; i++) for (let j = 0; j < s[c] && grows; j++) grows = ok(face + i * step[b] + j * step[c]);
          if (grows) s[a]++;
        }
      }
      let gain = 0;
      for (let j = 0; j < s[1]; j++) for (let l = 0; l < s[2]; l++) for (let i = 0; i < s[0]; i++) if (left.has(k + i * X + j * Y + l * Z)) gain++;
      if (gain > most) { most = gain; best = s; }
    }
    for (let j = 0; j < best[1]; j++) for (let l = 0; l < best[2]; l++) for (let i = 0; i < best[0]; i++) left.delete(k + i * X + j * Y + l * Z);
    boxes.push([k % W - O, Math.floor(k / Y) - O, Math.floor(k / W) % W - O, ...best]);
  }
  return boxes;
}

const shell = (cells) => {
  const inner = new Set();
  for (const k of cells) if (cells.has(k + X) && cells.has(k - X) && cells.has(k + Y) && cells.has(k - Y) && cells.has(k + Z) && cells.has(k - Z)) inner.add(k);
  return [[...cells].filter((k) => !inner.has(k)), inner];
};

/**
 * A preview that follows a build being written: `update(changes)` takes the blocks that changed ([x, y, z, block or
 * null]) and says what to draw, { add: [[id, x, y, z, width, height, depth]…], del: [id…] }. Past `limit` boxes the
 * whole is drawn in cells of two blocks, which a build that large bears well.
 */
export class Preview {
  constructor(limit = 650) { this.limit = limit; this.scale = 1; this.solid = new Map(); this.cells = new Map(); this.boxes = new Map(); this.next = 1; }

  update(changes) {
    const touched = new Set();
    for (const [x, y, z, block] of changes) {
      if (y < 0) continue; // (what replaces the ground is not seen)
      const k = key(x, y, z), was = this.solid.has(k), is = !!block && isShown(block);
      if (was === is) continue;
      if (is) this.solid.set(k, [x, y, z]); else this.solid.delete(k);
      touched.add(this.#cell(x, y, z));
    }
    return this.#draw(touched, false);
  }

  /** Everything drawn anew, in as few boxes as possible: for a build that is complete. */
  finish() { return this.#draw(new Set(), true); }

  #cell(x, y, z) { const s = this.scale; return key(Math.floor(x / s), Math.floor(y / s), Math.floor(z / s)); }

  /** (a cell of several blocks is drawn from three of its eight on: a wall one block thick stays, a fence goes) */
  #filled(k) {
    const s = this.scale; if (s === 1) return this.solid.has(k);
    const x = (k % W - O) * s, y = (Math.floor(k / Y) - O) * s, z = (Math.floor(k / W) % W - O) * s; let n = 0;
    for (let j = 0; j < s; j++) for (let l = 0; l < s; l++) for (let i = 0; i < s; i++) if (this.solid.has(key(x + i, y + j, z + l))) n++;
    return n >= 3;
  }

  #draw(touched, all) {
    const add = [], del = [];
    const put = (boxes) => {
      for (const [x, y, z, w, h, d] of boxes) {
        const id = this.next++, s = this.scale, cells = [];
        for (let j = 0; j < h; j++) for (let l = 0; l < d; l++) for (let i = 0; i < w; i++) { const k = key(x + i, y + j, z + l); if (!this.cells.has(k)) { this.cells.set(k, id); cells.push(k); } }
        this.boxes.set(id, cells); add.push([id, x * s, y * s, z * s, w * s, h * s, d * s]);
      }
    };
    if (!all) {
      const fresh = new Set();
      for (const k of touched) {
        const filled = this.#filled(k), id = this.cells.get(k);
        if (filled && id === undefined) fresh.add(k);
        else if (!filled && id !== undefined) { // (a hole in a box: the box goes, the rest of it is drawn again)
          del.push(id); for (const c of this.boxes.get(id)) { this.cells.delete(c); if (this.#filled(c)) fresh.add(c); } this.boxes.delete(id);
        }
      }
      for (const k of fresh) if (this.cells.has(k)) fresh.delete(k);
      put(mergeBoxes(fresh));
      if (this.boxes.size <= this.limit) return this.#net(add, del);
    }
    for (;;) {
      const old = [...this.boxes.keys()]; this.boxes.clear(); this.cells.clear(); del.push(...old);
      const cells = new Set(); for (const [x, y, z] of this.solid.values()) cells.add(this.#cell(x, y, z));
      if (this.scale > 1) for (const k of cells) if (!this.#filled(k)) cells.delete(k);
      put(mergeBoxes(...shell(cells)));
      if (this.boxes.size <= this.limit || this.scale >= 4) return this.#net(add, del);
      this.scale *= 2;
    }
  }

  /** (what came and went within one drawing is not told) */
  #net(add, del) { const gone = new Set(del), here = new Set(add.map((b) => b[0])); return { add: add.filter((b) => !gone.has(b[0])), del: [...gone].filter((id) => !here.has(id)) }; }
}
