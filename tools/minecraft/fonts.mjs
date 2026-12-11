#!/usr/bin/env node
// The game's own default font, for the Minecraft ports' web client (docs/browser-ports.md, "Minecraft ports"): the glyphs
// the game draws its text with, made into TrueType fonts the browser draws with — so that every text of the client (its
// screens, the chat, the inventory, the name tags and signs drawn on canvases) has the game's glyphs and widths. The game's
// font (FontManager, font/default.json) is a chain of providers: the space provider (font/include/space.json: the space 4
// pixels wide), the bitmap sheets (font/include/default.json: ascii.png, nonlatin_european.png, accented.png — each glyph
// its sheet's opaque pixels, its advance its last opaque column + 1, then + 1, BitmapProvider), then GNU Unifont
// (font/include/unifont.json: unihex glyphs of 16 rows at half a pixel each, trimmed to their opaque columns unless the
// definition gives the range a size, their advance half their width + 1, UnihexProvider) for everything else. Force
// Unicode Font (Options.forceUnicodeFont) draws with font/uniform.json instead: the space, then Unifont alone; Japanese
// Glyph Variants (Options.japaneseGlyphVariants) puts Unifont's Japanese variants (unifont_jp.zip, the definition's `jp`
// provider) before the others.
// Made at a release's install (install-engine.mjs; dev.sh serve for its dev release) from the official files pinned in
// lock.json client.fonts — the sheets and definitions in the client jar (each checked by its SHA-256), Unifont's
// definition and glyphs objects of the version's asset index (resources.download.minecraft.net, each checked by its SHA-1,
// kept in --cache) — into app/fonts/: default.ttf (the space and the sheets' Latin, punctuation, currency signs and
// arrows: what every page draws at once, ~400 glyphs, 7 KB brotli), sheets-<n>.ttf (the rest of the sheets),
// unifont-<n>.ttf and unifont-jp-<n>.ttf (Unifont and its Japanese variants in slices of whole 256-character blocks),
// space.ttf (the space alone: Force Unicode Font's base) — a page fetches only the slices its text uses: the browser
// loads one when a character in its unicode-range is drawn —, fonts.json (which file has which characters: the client's
// src/gameFont.ts adds them as font faces of the families it draws text with) and Unifont's licence (OFL-1.1, or GPL-2.0+
// with the font exception: the slices are a modified version of it). One pixel of the game's font is 100 units (a 1,000-unit em: 0.1em,
// as Mojangles, the client's own font), the baseline 7 pixels under the line's top; the fonts' vertical metrics are
// Mojangles' so that lines keep their height. Players' browsers get the files from Orthros only.
//   node tools/minecraft/fonts.mjs --jar <client.jar> --app <a release's app/> [--cache <dir>]
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { LANG_CACHE } from './lang.mjs';

const hash = (algo, bytes) => crypto.createHash(algo).update(bytes).digest('hex');
/** Font units per pixel of the game's font. */
export const UNITS = 100;
/** Where the fonts go in a release's app/. */
export const FONTS_DIR = 'fonts';
/** A Unifont slice is cut at the end of the 256-character block that takes it past this many bytes. */
const SLICE_BYTES = 48 * 1024;
/** The sheets' characters of the font every page loads at once (default.ttf): Latin to Latin Extended-A, the general
 * punctuation, the currency signs, the arrows — all the game's English and French texts have but ∞. */
const BASE = (cp) => cp <= 0x17f || (cp >= 0x2000 && cp <= 0x206f) || (cp >= 0x20a0 && cp <= 0x20cf) || (cp >= 0x2190 && cp <= 0x21ff);

// ---------------------------------------------------------------- PNG (the sheets: palette, grey or RGB(A), not interlaced)
/** A PNG's alpha, one byte a pixel (an opaque PNG's 255 throughout, a palette's from its tRNS). */
export function pngAlpha(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let off = 8, width = 0, height = 0, depth = 0, type = 0, trns = null; const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), kind = buf.toString('latin1', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; type = data[9];
      if (data[12] !== 0 || ![0, 2, 3, 4, 6].includes(type) || (depth !== 8 && !(type === 0 || type === 3))) throw new Error('unsupported PNG');
    } else if (kind === 'tRNS') trns = data;
    else if (kind === 'IDAT') idat.push(data);
    off += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type], bits = channels * depth, stride = Math.ceil(width * bits / 8);
  const unit = Math.max(1, bits >> 3), raw = zlib.inflateSync(Buffer.concat(idat)), px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= unit ? px[row + x - unit] : 0, b = y ? px[row - stride + x] : 0, c = x >= unit && y ? px[row - stride + x - unit] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + x] = v & 0xff;
    }
  }
  const sample = (x, y) => (depth === 8 ? px[y * stride + x] : (px[y * stride + ((x * depth) >> 3)] >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1));
  const alpha = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let value = 255;
      if (type === 3) { const i = sample(x, y); value = trns && i < trns.length ? trns[i] : 255; }
      else if (type === 4) value = px[y * stride + x * 2 + 1];
      else if (type === 6) value = px[y * stride + x * 4 + 3];
      else if (type === 0 && trns) value = sample(x, y) === trns.readUInt16BE(0) ? 0 : 255;
      else if (type === 2 && trns) value = px.subarray(y * stride + x * 3, y * stride + x * 3 + 3).every((v, k) => v === trns.readUInt16BE(k * 2)) ? 0 : 255;
      alpha[y * width + x] = value;
    }
  }
  return { width, height, alpha };
}

// ---------------------------------------------------------------- glyphs: an advance and rectangles (font units, y up)
/**
 * The rectangles of a bitmap: each row's runs of set pixels, a run merged with the one under it when they span the same
 * columns. `set(x, y)`: pixel (x, y), y down; a pixel is `px` × `py` units, the bitmap's top at `top` units above the
 * baseline, its left at 0.
 */
function rectangles(width, height, set, px, py, top) {
  const rects = [], open = new Map();
  for (let y = 0; y <= height; y++) {
    const runs = new Map();
    for (let x = 0; y < height && x < width;) {
      if (!set(x, y)) { x++; continue; }
      let end = x; while (end < width && set(end, y)) end++;
      runs.set(`${x},${end}`, [x, end]); x = end;
    }
    for (const [key, rect] of open) if (!runs.has(key)) { rects.push(rect); open.delete(key); }
    for (const [key, [x0, x1]] of runs) {
      if (open.has(key)) open.get(key).bottom = y + 1;
      else open.set(key, { x0, x1, topRow: y, bottom: y + 1 });
    }
  }
  return rects.map(({ x0, x1, topRow, bottom }) => [Math.round(x0 * px), Math.round(top - bottom * py), Math.round(x1 * px), Math.round(top - topRow * py)]);
}

/** The glyphs of a bitmap provider (BitmapProvider), added to `glyphs` (Map: code point → glyph) where none is yet. */
export function bitmapGlyphs(provider, png, glyphs) {
  const rows = provider.chars.map((row) => [...row].map((c) => c.codePointAt(0)));
  const cellWidth = Math.floor(png.width / rows[0].length), cellHeight = Math.floor(png.height / rows.length);
  const scale = (provider.height ?? 8) / cellHeight, ascent = provider.ascent;
  for (const [r, codepoints] of rows.entries()) {
    for (const [c, cp] of codepoints.entries()) {
      if (cp === 0 || glyphs.has(cp)) continue;
      const opaque = (x, y) => png.alpha[(r * cellHeight + y) * png.width + c * cellWidth + x] !== 0;
      // (its width: up to its last column with a pixel — getActualGlyphWidth —, its advance that scaled, rounded, + 1)
      let width = 0;
      for (let x = cellWidth - 1; x >= 0 && !width; x--) for (let y = 0; y < cellHeight; y++) if (opaque(x, y)) { width = x + 1; break; }
      glyphs.set(cp, { advance: (Math.floor(0.5 + width * scale) + 1) * UNITS, rects: rectangles(width, cellHeight, opaque, scale * UNITS, scale * UNITS, ascent * UNITS) });
    }
  }
}

/** A space provider's glyphs (SpaceProvider: an advance, nothing drawn). */
export function spaceGlyphs(provider, glyphs) {
  for (const [char, advance] of Object.entries(provider.advances ?? {})) {
    const cp = char.codePointAt(0);
    if (!glyphs.has(cp)) glyphs.set(cp, { advance: Math.round(Number(advance) * UNITS), rects: [] });
  }
}

/**
 * The glyphs of a unihex provider (UnihexProvider) from its .hex files' text: each line `<code point>:<hex>`, 32, 64, 96
 * or 128 digits — 16 rows of 8, 16, 24 or 32 pixels. A glyph's columns are those from its first to its last opaque one
 * (LineData.calculateWidth; none opaque: from 0 to its width), or the definition's size for its range
 * (size_overrides); its advance half their number + 1 (in whole pixels), its rows from the line's top.
 */
export function unihexGlyphs(texts, sizeOverrides, glyphs) {
  const overrides = (sizeOverrides ?? []).map((o) => ({ from: o.from.codePointAt(0), to: o.to.codePointAt(0), left: o.left, right: o.right }));
  for (const text of texts) {
    for (const line of text.split('\n')) {
      const m = /^([0-9A-Fa-f]{4,6}):([0-9A-Fa-f]+)\s*$/.exec(line);
      if (!m || ![32, 64, 96, 128].includes(m[2].length)) continue;
      const cp = parseInt(m[1], 16);
      if (glyphs.has(cp)) continue;
      const bitWidth = m[2].length / 4, digits = bitWidth / 4;
      const rows = Array.from({ length: 16 }, (_, y) => parseInt(m[2].slice(y * digits, (y + 1) * digits), 16));
      const set = (x, y) => x < bitWidth && Math.floor(rows[y] / 2 ** (bitWidth - 1 - x)) % 2 === 1;
      const column = (x) => rows.some((_, y) => set(x, y));
      const override = overrides.find((o) => cp >= o.from && cp <= o.to);
      let left, right;
      if (override) ({ left, right } = override);
      else if (!rows.some(Boolean)) { left = 0; right = bitWidth; }
      else { left = 0; while (!column(left)) left++; right = bitWidth - 1; while (!column(right)) right--; }
      const width = right - left + 1;
      glyphs.set(cp, {
        advance: (Math.floor(width / 2) + 1) * UNITS,
        rects: rectangles(Math.max(0, Math.min(width, bitWidth - left)), 16, (x, y) => set(left + x, y), UNITS / 2, UNITS / 2, 7 * UNITS),
      });
    }
  }
}

// ---------------------------------------------------------------- TrueType
// (Mojangles' vertical metrics, so that a line of text keeps its height and baseline whichever font draws it)
const METRICS = { ascender: 900, descender: -200, lineGap: 27, typoAscender: 900, typoDescender: -100, typoLineGap: 52, winAscent: 900, winDescent: 200, xHeight: 500, capHeight: 700, underlinePosition: -75, underlineThickness: 50, strikeoutSize: 50, strikeoutPosition: 250 };

const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v & 0xffff); return b; };
const i16 = (v) => { const b = Buffer.alloc(2); b.writeInt16BE(v); return b; };
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
const cat = (...parts) => Buffer.concat(parts.flat());

/** A simple glyph's glyf data: one contour a rectangle, its points clockwise (TrueType's outer direction). */
function glyfData(rects) {
  if (!rects.length) return Buffer.alloc(0);
  const points = rects.flatMap(([x0, y0, x1, y1]) => [[x0, y0], [x0, y1], [x1, y1], [x1, y0]]);
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const flags = [], xb = [], yb = [];
  let px = 0, py = 0;
  for (const [x, y] of points) {
    const dx = x - px, dy = y - py; px = x; py = y;
    let flag = 1;
    if (dx === 0) flag |= 0x10; else if (Math.abs(dx) < 256) { flag |= 0x02 | (dx > 0 ? 0x10 : 0); xb.push(Buffer.from([Math.abs(dx)])); } else xb.push(i16(dx));
    if (dy === 0) flag |= 0x20; else if (Math.abs(dy) < 256) { flag |= 0x04 | (dy > 0 ? 0x20 : 0); yb.push(Buffer.from([Math.abs(dy)])); } else yb.push(i16(dy));
    flags.push(flag);
  }
  const packed = [];
  for (let i = 0; i < flags.length;) {
    let n = 1; while (i + n < flags.length && flags[i + n] === flags[i] && n < 256) n++;
    if (n >= 3) { packed.push(flags[i] | 0x08, n - 1); i += n; } else { packed.push(flags[i]); i++; }
  }
  return cat(i16(rects.length), i16(Math.min(...xs)), i16(Math.min(...ys)), i16(Math.max(...xs)), i16(Math.max(...ys)),
    rects.map((_, i) => u16(i * 4 + 3)), u16(0), Buffer.from(packed), xb, yb);
}

const checksum = (buf) => { let sum = 0; const b = Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4)]); for (let i = 0; i < b.length; i += 4) sum = (sum + b.readUInt32BE(i)) >>> 0; return sum; };

function nameTable(records) {
  const strings = records.map(([, text]) => Buffer.from(text, 'utf16le').swap16());
  let offset = 0;
  const entries = records.map(([id], i) => { const e = cat(u16(3), u16(1), u16(0x409), u16(id), u16(strings[i].length), u16(offset)); offset += strings[i].length; return e; });
  return cat(u16(0), u16(records.length), u16(6 + 12 * records.length), entries, strings);
}

function cmapTable(codepoints) {
  // (segments: runs of consecutive code points, their glyphs consecutive too — glyph i + 1 is the i-th code point)
  const runs = [];
  for (const [i, cp] of codepoints.entries()) {
    const last = runs.at(-1);
    if (last && cp === last.end + 1) last.end = cp; else runs.push({ start: cp, end: cp, glyph: i + 1 });
  }
  const bmp = runs.filter((r) => r.start <= 0xfffe).map((r) => ({ ...r, end: Math.min(r.end, 0xfffe) }));
  bmp.push({ start: 0xffff, end: 0xffff, glyph: 0 });
  const segX2 = bmp.length * 2, log = Math.floor(Math.log2(bmp.length)), searchRange = 2 * (1 << log);
  const format4 = cat(u16(4), u16(16 + bmp.length * 8), u16(0), u16(segX2), u16(searchRange), u16(log), u16(segX2 - searchRange),
    bmp.map((r) => u16(r.end)), u16(0), bmp.map((r) => u16(r.start)), bmp.map((r) => u16(r.glyph ? r.glyph - r.start : 1)), bmp.map(() => u16(0)));
  const wide = runs.some((r) => r.end > 0xffff);
  const format12 = wide ? cat(u16(12), u16(0), u32(16 + runs.length * 12), u32(0), u32(runs.length), runs.map((r) => cat(u32(r.start), u32(r.end), u32(r.glyph)))) : null;
  const subtables = [[0, 3, format4], ...(wide ? [[0, 4, format12]] : []), [3, 1, format4], ...(wide ? [[3, 10, format12]] : [])];
  const offsets = new Map(); let offset = 4 + subtables.length * 8; const bodies = [];
  for (const [, , body] of subtables) if (!offsets.has(body)) { offsets.set(body, offset); bodies.push(body); offset += body.length; }
  return cat(u16(0), u16(subtables.length), subtables.map(([p, e, body]) => cat(u16(p), u16(e), u32(offsets.get(body)))), bodies);
}

/** A TrueType font of `glyphs` (Map: code point → { advance, rects }), named `name` (its family) and `id` (its PostScript name). */
export function buildTtf(glyphs, { name, id, copyright }) {
  const codepoints = [...glyphs.keys()].sort((a, b) => a - b);
  // (glyph 0, .notdef: the game's missing glyph, a 5 × 8 frame — SpecialGlyphs.MISSING —; a font with no outline at all is
  // refused by the browser's font checker)
  const notdef = { advance: 6 * UNITS, rects: [[0, 6 * UNITS, 5 * UNITS, 7 * UNITS], [0, -UNITS, 5 * UNITS, 0], [0, 0, UNITS, 6 * UNITS], [4 * UNITS, 0, 5 * UNITS, 6 * UNITS]] };
  const list = [notdef, ...codepoints.map((cp) => glyphs.get(cp))];
  const datas = list.map((g) => glyfData(g.rects));
  const loca = [], glyfParts = []; let offset = 0;
  for (const d of datas) { loca.push(offset); const padded = d.length % 2 ? Buffer.concat([d, Buffer.alloc(1)]) : d; glyfParts.push(padded); offset += padded.length; }
  loca.push(offset);
  const allRects = list.flatMap((g) => g.rects);
  const bbox = allRects.length ? [Math.min(...allRects.map((r) => r[0])), Math.min(...allRects.map((r) => r[1])), Math.max(...allRects.map((r) => r[2])), Math.max(...allRects.map((r) => r[3]))] : [0, 0, 0, 0];
  const advances = list.map((g) => g.advance), maxAdvance = Math.max(...advances);
  const lsb = list.map((g) => (g.rects.length ? Math.min(...g.rects.map((r) => r[0])) : 0));
  const drawn = list.filter((g) => g.rects.length);
  const minLsb = drawn.length ? Math.min(...drawn.map((g) => Math.min(...g.rects.map((r) => r[0])))) : 0;
  const minRsb = drawn.length ? Math.min(...drawn.map((g) => g.advance - Math.max(...g.rects.map((r) => r[2])))) : 0;
  const maxContours = Math.max(0, ...list.map((g) => g.rects.length));
  const shown = codepoints.filter((cp) => glyphs.get(cp).advance > 0);
  const avg = shown.length ? Math.round(shown.reduce((n, cp) => n + glyphs.get(cp).advance, 0) / shown.length) : 0;
  const tables = {
    head: cat(u32(0x00010000), u32(0x00010000), u32(0), u32(0x5f0f3cf5), u16(0x000b), u16(1000), u32(0), u32(0), u32(0), u32(0),
      bbox.map(i16), u16(0), u16(8), i16(2), i16(1), i16(0)),
    hhea: cat(u32(0x00010000), i16(METRICS.ascender), i16(METRICS.descender), i16(METRICS.lineGap), u16(maxAdvance), i16(minLsb),
      i16(minRsb), i16(bbox[2]), i16(1), i16(0), i16(0), i16(0), i16(0), i16(0), i16(0), i16(0), u16(list.length)),
    maxp: cat(u32(0x00010000), u16(list.length), u16(maxContours * 4), u16(maxContours), u16(0), u16(0), u16(2), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0), u16(0)),
    'OS/2': cat(u16(4), i16(avg), u16(400), u16(5), u16(0), i16(650), i16(600), i16(0), i16(75), i16(650), i16(600), i16(0), i16(350),
      i16(METRICS.strikeoutSize), i16(METRICS.strikeoutPosition), i16(0), Buffer.alloc(10), u32(1), u32(0), u32(0), u32(0), Buffer.from('ORTH'),
      u16(0x40), u16(Math.min(codepoints[0] ?? 0, 0xffff)), u16(Math.min(codepoints.at(-1) ?? 0, 0xffff)), i16(METRICS.typoAscender),
      i16(METRICS.typoDescender), i16(METRICS.typoLineGap), u16(METRICS.winAscent), u16(METRICS.winDescent), u32(1), u32(0),
      i16(METRICS.xHeight), i16(METRICS.capHeight), u16(0), u16(32), u16(1)),
    hmtx: cat(list.map((g, i) => cat(u16(g.advance), i16(lsb[i])))),
    cmap: cmapTable(codepoints),
    loca: cat(loca.map(u32)),
    glyf: Buffer.concat(glyfParts),
    post: cat(u32(0x00030000), u32(0), i16(METRICS.underlinePosition), i16(METRICS.underlineThickness), u32(0), u32(0), u32(0), u32(0), u32(0)),
    name: nameTable([[0, copyright], [1, name], [2, 'Regular'], [3, `${id};orthros`], [4, `${name} Regular`], [5, 'Version 1.0'], [6, id]]),
  };
  const tags = Object.keys(tables).sort();
  const log = Math.floor(Math.log2(tags.length)), searchRange = 16 * (1 << log);
  let at = 12 + 16 * tags.length; const dir = [], bodies = [];
  for (const tag of tags) {
    const body = tables[tag];
    dir.push(cat(Buffer.from(tag.padEnd(4)), u32(checksum(body)), u32(at), u32(body.length)));
    const padded = Buffer.concat([body, Buffer.alloc((4 - (body.length % 4)) % 4)]);
    bodies.push(padded); at += padded.length;
  }
  const font = cat(u32(0x00010000), u16(tags.length), u16(searchRange), u16(log), u16(tags.length * 16 - searchRange), dir, bodies);
  // (head's checkSumAdjustment: the whole font's checksum made 0xB1B0AFBA)
  font.writeUInt32BE((0xb1b0afba - checksum(font)) >>> 0, 12 + 16 * tags.length + tags.slice(0, tags.indexOf('head')).reduce((n, t) => n + Math.ceil(tables[t].length / 4) * 4, 0) + 8);
  return font;
}

// ---------------------------------------------------------------- code points as a CSS unicode-range
/** Sorted code points as a CSS unicode-range ('U+20,U+41-5A'). */
export const unicodeRange = (codepoints) => {
  const parts = [];
  for (let i = 0; i < codepoints.length;) {
    let j = i; while (j + 1 < codepoints.length && codepoints[j + 1] === codepoints[j] + 1) j++;
    parts.push(i === j ? `U+${codepoints[i].toString(16).toUpperCase()}` : `U+${codepoints[i].toString(16).toUpperCase()}-${codepoints[j].toString(16).toUpperCase()}`);
    i = j + 1;
  }
  return parts.join(',');
};

// ---------------------------------------------------------------- the release's fonts
/**
 * The game's default font (its definitions and glyphs: `read(file)` → bytes, a file of the pin — a path under assets/ —)
 * as the fonts of app/fonts/ (new files: a release's files may be hard links, dev.sh serve). Returns { files, manifest }.
 */
export function makeFonts(read, out, { log = console.log } = {}) {
  const json = (file) => JSON.parse(read(file).toString('utf8'));
  /** a resource id's file under assets/ ('minecraft:include/space', 'font', '.json' → minecraft/font/include/space.json) */
  const id = (ref, folder, suffix) => { const [ns, p] = ref.includes(':') ? ref.split(':') : ['minecraft', ref]; return [ns, folder, `${p}${suffix}`].filter(Boolean).join('/'); };
  // (the chain of font/default.json: the space, the sheets, Unifont — the sheets' and Unifont's in their own sets)
  const space = new Map(), sheets = new Map(), unifont = new Map(), jp = new Map();
  for (const ref of json('minecraft/font/default.json').providers) {
    if (ref.type !== 'reference') throw new Error(`font/default.json: a ${ref.type} provider (a reference was expected)`);
    for (const p of json(id(ref.id, 'font', '.json')).providers) {
      if (p.type === 'space') spaceGlyphs(p, space);
      else if (p.type === 'bitmap') bitmapGlyphs(p, pngAlpha(read(id(p.file, 'textures', ''))), sheets);
      else if (p.type === 'unihex') {
        unihexGlyphs(hexTexts(read(id(p.hex_file, '', ''))), p.size_overrides, p.filter?.jp ? jp : unifont);
      } else throw new Error(`font ${ref.id}: a ${p.type} provider, not made`);
    }
  }
  fs.mkdirSync(out, { recursive: true });
  const files = [], copyright = 'The game\'s font: glyphs from Mojang\'s Minecraft font sheets and from GNU Unifont (OFL-1.1, or GPL-2.0+ with the font embedding exception), made into TrueType by Orthros';
  const write = (name, glyphs) => {
    const family = `Orthros Minecraft ${name.replace(/\.ttf$/, '')}`, file = path.join(out, name);
    const bytes = buildTtf(glyphs, { name: family, id: family.replace(/[^A-Za-z0-9]/g, ''), copyright });
    const tmp = `${file}.tmp-${process.pid}`; fs.writeFileSync(tmp, bytes); fs.renameSync(tmp, file); files.push(file);
  };
  const sorted = (m) => [...m.keys()].sort((a, b) => a - b);
  const subset = (m, codepoints) => new Map(codepoints.map((cp) => [cp, m.get(cp)]));
  // (the default font's base, which every page draws with at once: the space, and the sheets' glyphs of the Latin, the
  // punctuation and the arrows — the game's English and French texts —; the rest of the sheets in slices, fetched when used)
  const sheetsLeft = sorted(sheets).filter((cp) => !space.has(cp));
  const base = new Map([...space, ...subset(sheets, sheetsLeft.filter(BASE))]);
  write('default.ttf', base);
  write('space.ttf', space);
  /** glyphs in slices of whole 256-character blocks (a slice ends with the block that takes it past SLICE_BYTES) */
  const slices = (glyphs, codepoints = sorted(glyphs)) => {
    const out = [];
    let current = [], size = 0;
    for (const cp of codepoints) {
      if (current.length && cp >> 8 !== current.at(-1) >> 8 && size > SLICE_BYTES) { out.push(current); current = []; size = 0; }
      current.push(cp); size += 14 + glyphs.get(cp).rects.length * 18;
    }
    if (current.length) out.push(current);
    return out;
  };
  const sheetSlices = slices(sheets, sheetsLeft.filter((cp) => !BASE(cp)));
  sheetSlices.forEach((cps, i) => write(`sheets-${i}.ttf`, subset(sheets, cps)));
  // (Unifont's slices by their blocks: a character there that Unifont has not is left to the next font)
  const blocks = (glyphs, prefix) => slices(glyphs).map((cps, i) => { write(`${prefix}-${i}.ttf`, subset(glyphs, cps)); return [cps[0] >> 8, cps.at(-1) >> 8]; });
  const manifest = {
    unitsPerPixel: UNITS,
    default: unicodeRange(sorted(base)),
    space: unicodeRange(sorted(space)),
    sheets: sheetSlices.map((cps) => unicodeRange(cps)),
    unifont: blocks(unifont, 'unifont'),
    jp: blocks(jp, 'unifont-jp'),
  };
  const total = files.reduce((n, f) => n + fs.statSync(f).size, 0);
  log(`fonts: ${base.size} glyphs at once (the space, the sheets' Latin), ${sheetsLeft.length - base.size + space.size} more of the sheets in ${manifest.sheets.length} slices, ${unifont.size} of Unifont in ${manifest.unifont.length}, ${jp.size} Japanese variants in ${manifest.jp.length}: ${(total / 1e6).toFixed(1)} MB in ${out}`);
  return { files, manifest };
}

/** The .hex files of a Unifont zip (every entry ending in .hex, as UnihexProvider reads them), read with bsdtar. */
function hexTexts(zip) {
  const dir = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-unifont-'));
  try {
    const file = path.join(dir, 'unifont.zip'); fs.writeFileSync(file, zip);
    const into = path.join(dir, 'x'); fs.mkdirSync(into);
    execFileSync('bsdtar', ['-xf', file, '-C', into]);
    const texts = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile() && e.name.endsWith('.hex')) texts.push(fs.readFileSync(p, 'utf8')); } };
    walk(into);
    return texts;
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/**
 * lock.json client.fonts (`pin`) made into `app`/fonts/: the jar's files (`jar`: a client jar holding them, each checked by
 * its SHA-256), the asset index's objects (SHA-1, from `cache` or downloaded); Unifont's licence beside the slices.
 * Returns { files, release }: the files written, and what release.json says of them.
 */
export function installFonts(app, { pin, jar, cache = LANG_CACHE, log = console.log } = {}) {
  const scratch = fs.mkdtempSync(path.join(fs.existsSync('/tmp/orthros-scratch') ? '/tmp/orthros-scratch' : os.tmpdir(), 'minecraft-fonts-'));
  try {
    if (cache) fs.mkdirSync(cache, { recursive: true });
    const fromJar = path.join(scratch, 'jar'); fs.mkdirSync(fromJar);
    execFileSync('bsdtar', ['-xf', jar, '-C', fromJar, ...Object.keys(pin.jarFiles).map((f) => `assets/${f}`)]);
    const read = (file) => {
      if (pin.jarFiles[file]) {
        const bytes = fs.readFileSync(path.join(fromJar, 'assets', file)), got = hash('sha256', bytes);
        if (![pin.jarFiles[file]].flat().includes(got)) throw new Error(`${jar}: assets/${file} is not the lock's (SHA-256 ${got})`);
        return bytes;
      }
      const sha1 = pin.objects[file];
      if (!sha1) throw new Error(`lock.json fonts: ${file} is not pinned`);
      const kept = cache && path.join(cache, sha1);
      if (kept && fs.existsSync(kept)) { const b = fs.readFileSync(kept); if (hash('sha1', b) === sha1) return b; }
      const tmp = path.join(scratch, sha1);
      execFileSync('curl', ['-sfL', '--max-time', '300', '-o', tmp, `https://resources.download.minecraft.net/${sha1.slice(0, 2)}/${sha1}`], { stdio: 'inherit' });
      const b = fs.readFileSync(tmp), got = hash('sha1', b);
      if (got !== sha1) throw new Error(`${file}: SHA-1 ${got}, the lock says ${sha1}`);
      if (kept) { fs.copyFileSync(tmp, `${kept}.tmp-${process.pid}`); fs.renameSync(`${kept}.tmp-${process.pid}`, kept); }
      return b;
    };
    const out = path.join(app, FONTS_DIR);
    const { files, manifest } = makeFonts(read, out, { log });
    // (Unifont's licence, as its zip has it: the slices are a modified version of the font)
    const licenceDir = path.join(scratch, 'licence'); fs.mkdirSync(licenceDir);
    const zip = path.join(scratch, 'unifont.zip'); fs.writeFileSync(zip, read('minecraft/font/unifont.zip'));
    execFileSync('bsdtar', ['-xf', zip, '-C', licenceDir, 'LICENSE.txt']);
    const licence = path.join(out, 'LICENSE-unifont.txt');
    fs.copyFileSync(path.join(licenceDir, 'LICENSE.txt'), `${licence}.tmp-${process.pid}`); fs.renameSync(`${licence}.tmp-${process.pid}`, licence); files.push(licence);
    manifest.version = pin.version;
    const manifestFile = path.join(out, 'fonts.json'), bytes = Buffer.from(JSON.stringify(manifest));
    fs.writeFileSync(`${manifestFile}.tmp-${process.pid}`, bytes); fs.renameSync(`${manifestFile}.tmp-${process.pid}`, manifestFile); files.push(manifestFile);
    return { files, release: { version: pin.version, manifest: hash('sha256', bytes), files: files.length } };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), arg = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  if (!arg('--jar') || !arg('--app')) { console.error('usage: fonts.mjs --jar <client.jar> --app <app folder> [--cache <dir>]'); process.exit(2); }
  const lock = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lock.json'), 'utf8')).client;
  installFonts(path.resolve(arg('--app')), { pin: lock.fonts, jar: path.resolve(arg('--jar')), cache: arg('--cache') ?? LANG_CACHE });
}
