// The Minecraft ports' game font (tools/minecraft/fonts.mjs, docs/browser-ports.md "Minecraft ports"): the glyphs made
// from the game's sheets and Unifont, with the advances the game gives them — every text of the client is laid out with
// them —, written as a TrueType font whose character map and advances read back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { bitmapGlyphs, buildTtf, pngAlpha, spaceGlyphs, unihexGlyphs, UNITS } from '../tools/minecraft/fonts.mjs';

/** A 1-bit palette PNG (as Mojang's font sheets are), its second colour transparent-free, the first one transparent. */
function sheet(width, height, set) {
  const stride = Math.ceil(width / 8), raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (set(x, y)) raw[y * (stride + 1) + 1 + (x >> 3)] |= 0x80 >> (x & 7);
  const chunk = (tag, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(tag, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(tag), data])) >>> 0, 8 + data.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width); ihdr.writeUInt32BE(height, 4); ihdr[8] = 1; ihdr[9] = 3;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255])),
    chunk('tRNS', Buffer.from([0, 255])), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

test('the game\'s glyphs and their advances: a sheet\'s glyph its last opaque column + 1 + 1, the space 4, Unifont\'s half its trimmed width + 1, a sized range its size', () => {
  const glyphs = new Map();
  spaceGlyphs({ type: 'space', advances: { ' ': 4, '‌': 0 } }, glyphs);
  // (two 8 × 8 cells: 'l' two columns wide at the left, 'f' four wide)
  const png = pngAlpha(sheet(16, 8, (x, y) => (x < 8 ? x === 1 || (x === 0 && y === 0) : x - 8 < 4 && y < 7)));
  bitmapGlyphs({ type: 'bitmap', file: 'x', ascent: 7, chars: ['lf'] }, png, glyphs);
  // ('A' as Unifont draws it, columns 1 to 6; an empty glyph; a CJK character sized 0-15 by the definition)
  unihexGlyphs([`0041:0000000018242442427E424242420000\n0020:${'00'.repeat(16)}\n4E00:${'0000'.repeat(8)}FFFE${'0000'.repeat(7)}\n`],
    [{ from: '一', to: '鿿', left: 0, right: 15 }], glyphs);
  const advance = (c) => glyphs.get(c.codePointAt(0)).advance / UNITS;
  assert.deepEqual([advance(' '), advance('‌'), advance('l'), advance('f'), advance('A'), advance('一')], [4, 0, 3, 5, 4, 9]);
  // (the space provider before Unifont: its space stays 4)
  assert.equal(glyphs.get(0x20).rects.length, 0);
  // (a sheet glyph's pixels: rows from 7 pixels above the baseline; 'l' a 1 × 8 bar and its top-left pixel: a 2 × 1
  // run on the first row, then the bar's 1 × 7 under it)
  assert.deepEqual(glyphs.get('l'.codePointAt(0)).rects.sort((a, b) => a[0] - b[0]), [[0, 600, 200, 700], [100, -100, 200, 600]]);
  // (Unifont's half pixels: 'A' starts at its first opaque column)
  assert.equal(Math.min(...glyphs.get(0x41).rects.map((r) => r[0])), 0);

  // the TrueType font: each character mapped to its glyph, each glyph's advance
  const font = buildTtf(glyphs, { name: 'Test', id: 'Test', copyright: 'test' });
  const tables = {};
  for (let i = 0; i < font.readUInt16BE(4); i++) tables[font.toString('latin1', 12 + 16 * i, 16 + 16 * i)] = font.readUInt32BE(20 + 16 * i);
  assert.equal(font.readUInt32BE(tables.head + 12), 0x5f0f3cf5);
  // (cmap format 4: the glyph of a code point by its segment's delta)
  const cmap = tables.cmap, sub = cmap + font.readUInt32BE(cmap + 8), segs = font.readUInt16BE(sub + 6) / 2;
  const glyphOf = (cp) => {
    for (let s = 0; s < segs; s++) {
      const end = font.readUInt16BE(sub + 14 + 2 * s), start = font.readUInt16BE(sub + 16 + 2 * segs + 2 * s);
      if (cp >= start && cp <= end) return (cp + font.readInt16BE(sub + 16 + 4 * segs + 2 * s)) & 0xffff;
    }
    return 0;
  };
  const hmtx = (g) => font.readUInt16BE(tables.hmtx + 4 * g);
  assert.deepEqual([...'l fA一'].map((c) => hmtx(glyphOf(c.codePointAt(0))) / UNITS), [3, 4, 5, 4, 9]);
  assert.equal(glyphOf('x'.codePointAt(0)), 0);
});
