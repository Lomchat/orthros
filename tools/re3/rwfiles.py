"""Vice City's file formats, as the mods' build needs them (tools/re3/mods.py): RenderWare chunks, texture
dictionaries (TXD), models (DFF: a clump's frames, atomics, geometries and materials, `Dff`), CD images (IMG version 1:
a .dir and an .img), collision files (COL1), the game's data files — each read as the engine (librw, its WebGL
conversion) reads it, and what would show wrong there told (`Texture.problems`) or made right (`txd_for_game`,
`txd_completed`, `dff_for_game`).

A texture's pixels are decoded only to make it again (`texture_rgba`: lightened, fixed, contact sheets). Standard
library only.
"""
import math
import struct

SECTOR = 2048

# ---------------------------------------------------------------- RenderWare chunks
CHUNK_STRUCT, CHUNK_STRING, CHUNK_EXTENSION, CHUNK_TEXTURE, CHUNK_MATERIAL, CHUNK_FRAMELIST = 1, 2, 3, 6, 7, 0x0E
CHUNK_GEOMETRY, CHUNK_CLUMP, CHUNK_ATOMIC, CHUNK_TEXNATIVE, CHUNK_TEXDICT, CHUNK_GEOMLIST = 0x0F, 0x10, 0x14, 0x15, 0x16, 0x1A
CHUNK_FRAME = 0x253F2FE


def chunks(data, start=0, end=None):
    """The chunks one after the other in data[start:end]: (type, payload start, payload end, library id)."""
    end = len(data) if end is None else end
    at = start
    while at + 12 <= end:
        kind, size, lib = struct.unpack_from('<III', data, at)
        if at + 12 + size > end:
            raise ValueError(f'chunk 0x{kind:x} at {at} runs past its parent ({at + 12 + size} > {end})')
        yield kind, at + 12, at + 12 + size, lib
        at += 12 + size


def chunk(kind, payload, lib):
    return struct.pack('<III', kind, len(payload), lib) + payload


# ---------------------------------------------------------------- texture dictionaries
class Texture:
    """A texture of a dictionary: its whole native chunk kept as it is, and what its header tells."""

    def __init__(self, raw):
        self.raw = raw
        kind, start, end, self.lib = next(chunks(raw))
        if kind != CHUNK_TEXNATIVE:
            raise ValueError(f'not a native texture (0x{kind:x})')
        skind, s, e, _ = next(chunks(raw, start, end))
        if skind != CHUNK_STRUCT:
            raise ValueError('native texture without its struct')
        self.platform, = struct.unpack_from('<I', raw, s)
        self.name = raw[s + 8:s + 40].split(b'\0')[0].decode('latin-1')
        self.mask = raw[s + 40:s + 72].split(b'\0')[0].decode('latin-1')
        self.struct = (s, e)
        if self.platform in (8, 9):
            (self.raster_format, self.d3d, self.width, self.height, self.depth, self.levels, self.raster_type,
             self.flags) = struct.unpack_from('<IIHHBBBB', raw, s + 72)
        else:  # (PS2, Xbox... — kept as they are, never compared)
            self.raster_format = self.d3d = self.width = self.height = self.depth = self.levels = self.flags = 0

    @property
    def key(self):
        return self.name.lower()

    @property
    def pixels(self):
        return self.width * self.height

    @property
    def compression(self):
        """'DXT1'... or the raster's own format name."""
        if self.platform == 8:
            return {1: 'DXT1', 2: 'DXT2', 3: 'DXT3', 4: 'DXT4', 5: 'DXT5'}.get(self.flags, None) or raster_name(self.raster_format)
        if self.platform == 9:
            four = struct.pack('<I', self.d3d)
            return four.decode('latin-1') if four.startswith(b'DXT') else raster_name(self.raster_format)
        return f'platform {self.platform}'

    def describe(self):
        return f'{self.name} {self.width}x{self.height} {self.compression} {self.levels} levels'

    def problems(self, max_side=2048):
        """What keeps the engine — librw, its textures converted for WebGL (d3d_to_gl3 for DXT, else rasterToImage) —
        from showing this texture as it is: a platform other than D3D8's, a format it does not convert (DXT2/DXT4;
        565, 4444 and LUM8 uncompressed), a level whose size its format does not give, a DXT picture whose sides are
        not multiples of 4 (WebGL refuses it), a mipmapped raster with part of its chain (the engine allocates the
        whole chain and leaves the rest unwritten: garbage at a distance), a side past `max_side`."""
        out = []
        if self.platform != 8:
            return [f'platform {self.platform}, not D3D8']
        s = self.struct[0]
        fmt, w, h, levels, comp = self.raster_format, self.width, self.height, self.levels, self.flags
        if not self.name:
            out.append('no name')
        if not 0 < w <= max_side or not 0 < h <= max_side:
            out.append(f'{w}x{h}: a side past {max_side} or none')
        if levels < 1:
            out.append('no level')
        if comp:
            if comp not in (1, 3, 5):
                out.append(f'DXT{comp}: not converted for WebGL')
            # (WebGL's S3TC: every level's sides multiples of 4 — 1 or 2 past the first —, else the level is refused
            # and the texture incomplete: black)
            for i in range(levels):
                lw, lh = max(1, w >> i), max(1, h >> i)
                if any(x % 4 and not (i and x in (1, 2)) for x in (lw, lh)):
                    out.append(f'DXT of {w}x{h}: its level {i} ({lw}x{lh}) not in blocks of 4: WebGL refuses it')
                    break
            sizes = [max(1, (max(1, w >> i) + 3) // 4) * max(1, (max(1, h >> i) + 3) // 4) * (8 if comp == 1 else 16) for i in range(levels)]
        else:
            base, pal = fmt & 0xF00, fmt & 0x6000
            if base not in (0x100, 0x500, 0x600, 0xA00):
                out.append(f'{raster_name(fmt)}: a format librw does not convert')
            bpp = 1 if pal else {0x100: 2, 0x200: 2, 0x300: 2, 0x400: 1, 0x500: 4, 0x600: 4, 0xA00: 2}.get(base, 0)
            sizes = [max(1, w >> i) * max(1, h >> i) * bpp for i in range(levels)]
            chain = max(w, h).bit_length()
            if fmt & 0x8000 and not fmt & 0x1000 and levels < chain:
                out.append(f'mipmapped, {levels} of its {chain} levels')
        at = s + 88 + (1024 if fmt & 0x2000 else 128 if fmt & 0x4000 else 0)
        for i, want in enumerate(sizes):
            if at + 4 > self.struct[1]:
                out.append(f'level {i} missing')
                break
            got, = struct.unpack_from('<I', self.raw, at)
            if got != want:
                out.append(f'level {i}: {got} bytes, its format gives {want}')
                break
            at += 4 + got
        return out


def raster_name(fmt):
    base = {0x100: '1555', 0x200: '565', 0x300: '4444', 0x400: 'LUM8', 0x500: '8888', 0x600: '888', 0xA00: '555'}.get(fmt & 0xF00, hex(fmt & 0xF00))
    if fmt & 0x2000: base += '+PAL8'
    if fmt & 0x4000: base += '+PAL4'
    return base


class Txd:
    def __init__(self, data):
        kind, start, end, self.lib = next(chunks(data))
        if kind != CHUNK_TEXDICT:
            raise ValueError(f'not a texture dictionary (0x{kind:x})')
        self.textures = []
        self.extension = b''
        for k, s, e, lib in chunks(data, start, end):
            if k == CHUNK_STRUCT:
                self.count, self.device = struct.unpack_from('<HH', data, s)
            elif k == CHUNK_TEXNATIVE:
                self.textures.append(Texture(data[s - 12:e]))
            elif k == CHUNK_EXTENSION:
                self.extension = data[s:e]
        if self.count != len(self.textures):
            raise ValueError(f'dictionary says {self.count} textures, holds {len(self.textures)}')

    def get(self, name):
        name = name.lower()
        return next((t for t in self.textures if t.key == name), None)

    def put(self, texture):
        """Adds a texture, or replaces the one of the same name (whatever its case) in its place."""
        for i, t in enumerate(self.textures):
            if t.key == texture.key:
                self.textures[i] = texture
                return
        self.textures.append(texture)

    def remove(self, name):
        self.textures = [t for t in self.textures if t.key != name.lower()]

    def bytes(self):
        body = chunk(CHUNK_STRUCT, struct.pack('<HH', len(self.textures), self.device), self.lib)
        body += b''.join(t.raw for t in self.textures)
        body += chunk(CHUNK_EXTENSION, self.extension, self.lib)
        return chunk(CHUNK_TEXDICT, body, self.lib)


# D3D9 formats a D3D8 native tells by its alpha flag alone (A8R8G8B8, X8R8G8B8, R8G8B8, A1R5G5B5, X1R5G5B5, R5G6B5,
# P8 — the raster format says which); DXTn by its compression byte
_D3D9_PLAIN = (0x15, 0x16, 0x14, 0x19, 0x18, 0x17, 0x29, 0x1A)
_DXT = {b'DXT1': 1, b'DXT2': 3, b'DXT3': 3, b'DXT4': 5, b'DXT5': 5}


def native_content_end(data, s, end=None):
    """Where a D3D8/D3D9 native texture's struct really ends, from its payload's start `s`, read as the engine reads it
    (librw's readNativeTexture): its 88 bytes of fields, its palette (PAL8: 256 colours, PAL4: 32), then each level by
    its own size — whatever size its chunk headers declare. None when the content runs past `end`."""
    end = len(data) if end is None else end
    if s + 88 > end:
        return None
    fmt, = struct.unpack_from('<I', data, s + 72)
    q = s + 88 + (1024 if fmt & 0x2000 else 128 if fmt & 0x4000 else 0)
    for _ in range(data[s + 85]):
        if q + 4 > end:
            return None
        q += 4 + struct.unpack_from('<I', data, q)[0]
    return q if q <= end else None


def txd_natives(data):
    """A texture dictionary's natives as the engine reads them (RwTexDictionaryGtaStreamRead): its count — the 32 bits
    after the dictionary's struct header, the device id their high half —, then natives one after the other, found as
    librw's findChunk finds them (another chunk skipped by its declared size), each read by its content
    (`native_content_end`) and followed by its extension. Returns (count, device, struct's library id, [(native bytes
    with right sizes, whether its headers lied)], where the reading stopped)."""
    kind, size, lib = struct.unpack_from('<III', data, 0)
    if kind != CHUNK_TEXDICT:
        raise ValueError(f'not a texture dictionary (0x{kind:x})')
    end = min(12 + size, len(data))
    sk, ss, struct_lib = struct.unpack_from('<III', data, 12)
    if sk != CHUNK_STRUCT or ss < 4:
        raise ValueError('texture dictionary without its struct')
    count, device = struct.unpack_from('<HH', data, 24)
    at, natives = 24 + ss, []
    while len(natives) < count + device * 65536 and at + 12 <= len(data):
        k, s, l = struct.unpack_from('<III', data, at)
        if k != CHUNK_TEXNATIVE:
            if k == CHUNK_EXTENSION and at + 12 + s >= end:
                break  # (the dictionary's own extension: no more natives)
            at += 12 + s
            continue
        xk, xs, xlib = struct.unpack_from('<III', data, at + 12)
        q = native_content_end(data, at + 24) if xk == CHUNK_STRUCT else None
        if q is None:
            raise ValueError(f'native texture {len(natives)} at {at}: its content runs past the file')
        ext, nxt = b'', q
        if q + 12 <= len(data):
            ek, es, _ = struct.unpack_from('<III', data, q)
            if ek == CHUNK_EXTENSION and q + 12 + es <= len(data):
                ext, nxt = data[q + 12:q + 12 + es], q + 12 + es
        lied = s != nxt - at - 12 or xs != q - at - 24
        raw = data[at:nxt] if not lied else chunk(CHUNK_TEXNATIVE, chunk(CHUNK_STRUCT, data[at + 24:q], xlib) + chunk(CHUNK_EXTENSION, ext, xlib), l)
        natives.append((raw, lied))
        at = nxt
    return count, device, struct_lib, natives, at


def txd_for_game(data, trim=False):
    """A texture dictionary as Vice City's engine reads it, the bytes themselves when they already are: its natives
    read by their content (`txd_natives`: a native whose headers lie about its size — the 928 S' declared 66,676
    bytes for each of its last 12 textures, whatever their size, which the game reads by their content anyway — written
    again with the right sizes; read by its declared sizes, the dictionary lost those 12 textures); San Andreas' D3D9
    natives (platform 9: the engine takes D3D8's only) told the D3D8 way — the same pixels and levels, the D3D format
    become the alpha flag, the flags byte the DXT compression —; DXT2 and DXT4 told as DXT3 and DXT5 (the same blocks,
    their colours premultiplied: librw's conversion for WebGL knows DXT1/3/5 only, d3d_to_gl3, and its fallback none
    of them); the device id after the count 0 (the engine reads the two as one 32-bit number: D3D9's 2 made it look
    for 131,072 textures more); with `trim`, nothing after the dictionary (a mod's file may carry megabytes the game
    never reads; a CD image's padding is kept otherwise)."""
    kind, size, lib = struct.unpack_from('<III', data, 0)
    count, device, struct_lib, found, _ = txd_natives(data)
    changed, natives = device != 0, []
    for raw, lied in found[:count]:
        changed |= lied
        st = 24  # (the native's struct payload)
        if struct.unpack_from('<I', raw, st)[0] == 8 and raw[st + 87] in (2, 4):
            b = bytearray(raw)
            b[st + 87] += 1
            raw, changed = bytes(b), True
        if struct.unpack_from('<I', raw, st)[0] == 9:
            b = bytearray(raw)
            four, flags = bytes(b[st + 76:st + 80]), b[st + 87]
            dxt = _DXT.get(four, 0)
            if not dxt and struct.unpack_from('<I', four)[0] not in _D3D9_PLAIN:
                raise ValueError(f'texture {bytes(b[st + 8:st + 40]).split(bytes(1))[0]}: D3D9 format {four!r} not convertible')
            struct.pack_into('<I', b, st, 8)
            struct.pack_into('<I', b, st + 76, 1 if flags & 1 else 0)
            b[st + 87] = dxt
            raw, changed = bytes(b), True
        natives.append(raw)
    if not changed and len(natives) == count and (not trim or 12 + size == len(data)):
        return data
    body = chunk(CHUNK_STRUCT, struct.pack('<HH', len(natives), 0), struct_lib) + b''.join(natives)
    return chunk(CHUNK_TEXDICT, body + chunk(CHUNK_EXTENSION, b'', lib), lib)


def pow2_sides(w, h, px):
    """RGBA pixels whose sides are made the nearest powers of two (at least 4) when they are not (nearest-neighbour):
    a DXT picture's — every level of its chain then in blocks of 4, which WebGL takes only, and which librw's conversion
    for it (d3d_to_gl3) assumes: a level past them is written past what it allocated. (w, h, RGBA)."""
    if not (w & (w - 1) or h & (h - 1)):
        return w, h, px
    nw, nh = (1 << max(2, round(math.log2(w)))), (1 << max(2, round(math.log2(h))))
    px = b''.join(px[(y * h // nh * w + x * w // nw) * 4:(y * h // nh * w + x * w // nw) * 4 + 4] for y in range(nh) for x in range(nw))
    return nw, nh, px


def texture_fixed(t):
    """A texture the engine cannot show as it is (`Texture.problems`) made again so that it can, or None: its pixels
    decoded and written as 8888 (or DXT1/DXT5 when it was DXT, by its alpha), with its whole mipmap chain when it had
    mipmaps — a DXT picture's sides made the nearest powers of two (WebGL takes DXT levels in blocks of 4 only), a side
    past 2048 halved."""
    if not t.problems() or t.platform != 8 or t.levels < 1:
        return None
    try:
        px = texture_rgba(t)
    except (struct.error, IndexError, ValueError):
        return None
    if px is None or len(px) != t.width * t.height * 4:
        return None
    w, h = t.width, t.height
    while max(w, h) > 2048:
        w, h, px = half(w, h, px)
    dxt = bool(t.flags)
    if dxt:
        w, h, px = pow2_sides(w, h, px)
    opaque = all(a == 255 for a in px[3::4])
    return make_texture(t.name, w, h, px, t.lib, mips=t.levels > 1 or bool(t.raster_format & 0x8000), mask=t.mask,
                        dxt1=dxt and opaque, dxt5=dxt and not opaque)


def txd_completed(txd, wanted, elsewhere=(), candidates=()):
    """A model's dictionary (as the game reads it: `txd_for_game`) with what its model asks for and would not find:
    each texture of `wanted` (its materials' and their MatFX passes') that neither it nor `elsewhere` (the generic
    dictionaries the engine looks in next) holds, or that it holds in a form the engine cannot show (`Texture.problems`:
    made again by `texture_fixed` when it can be), taken from the first of `candidates` — [(where, dictionary bytes)],
    in order: the dictionary of the game's vehicle the mod was made to replace (the mod named its textures; the game
    found them there), then its pack's other dictionaries, then the game's other vehicles' (a texture of the game's
    the mod's author reused: VC's black64) — that holds a good one (a candidate's bytes may be a function giving them). (bytes, [(texture, where it came
    from)], [textures still not found])."""
    count, _, _, natives, _ = txd_natives(txd)
    textures = [Texture(raw) for raw, _ in natives[:count]]
    have = {t.key: i for i, t in enumerate(textures)}
    parsed = {}

    def good(where, data, name):
        if where not in parsed:
            try:
                c, _, _, nat, _ = txd_natives(txd_for_game(data() if callable(data) else data))
                parsed[where] = {Texture(r).key: Texture(r) for r, _ in nat[:c]}
            except (ValueError, struct.error, IndexError):
                parsed[where] = {}
        t = parsed[where].get(name)
        return t if t is not None and not t.problems() else None
    taken, missing, changed = [], [], False
    for name in sorted(set(wanted)):
        i = have.get(name)
        if i is None and name in elsewhere:
            continue
        if i is not None and not textures[i].problems():
            continue
        fixed = texture_fixed(textures[i]) if i is not None else None
        found = None if fixed else next(((t, where) for where, data in candidates for t in [good(where, data, name)] if t), None)
        if fixed:
            textures[i], changed = fixed, True
            taken.append((name, 'made again'))
        elif found:
            t, where = found
            t = Texture(t.raw)
            if i is None:
                have[name] = len(textures)
                textures.append(t)
            else:
                textures[i] = t
            changed = True
            taken.append((name, where))
        elif i is None:
            missing.append(name)
    if not changed:
        return txd, taken, missing
    lib = struct.unpack_from('<I', txd, 8)[0]
    body = chunk(CHUNK_STRUCT, struct.pack('<HH', len(textures), 0), lib) + b''.join(t.raw for t in textures)
    return chunk(CHUNK_TEXDICT, body + chunk(CHUNK_EXTENSION, b'', lib), lib), taken, missing


# ---------------------------------------------------------------- texture pixels (contact sheets only)
def _565(c):
    return ((c >> 11 & 31) * 255 // 31, (c >> 5 & 63) * 255 // 63, (c & 31) * 255 // 31)


def _dxt_block_colours(c0, c1, dxt1):
    a, b = _565(c0), _565(c1)
    if c0 > c1 or not dxt1:
        return [a + (255,), b + (255,), tuple((2 * x + y) // 3 for x, y in zip(a, b)) + (255,), tuple((x + 2 * y) // 3 for x, y in zip(a, b)) + (255,)]
    return [a + (255,), b + (255,), tuple((x + y) // 2 for x, y in zip(a, b)) + (255,), (0, 0, 0, 0)]


def texture_rgba(t):
    """The first level's pixels as RGBA bytes (width x height), for D3D8/D3D9 textures: DXT1/3/5, 8888, 888, 1555,
    565, 4444, LUM8, PAL8/PAL4 — None otherwise."""
    if t.platform not in (8, 9):
        return None
    raw, (s, e) = t.raw, t.struct
    at = s + 72 + 16
    w, h = t.width, t.height
    comp = t.compression
    fmt = t.raster_format
    palette = None
    if fmt & 0x2000 or fmt & 0x4000:
        n = 256 if fmt & 0x2000 else 32
        palette = [tuple(raw[at + 4 * i:at + 4 * i + 4]) for i in range(n)]
        at += 4 * n
    size, = struct.unpack_from('<I', raw, at)
    px = raw[at + 4:at + 4 + size]
    out = bytearray(w * h * 4)
    if comp.startswith('DXT'):
        step = 8 if comp == 'DXT1' else 16
        bi = 0
        for by in range(0, h, 4):
            for bx in range(0, w, 4):
                blk = px[bi:bi + step]
                bi += step
                if len(blk) < step:
                    break
                alpha = None
                if comp in ('DXT2', 'DXT3'):
                    bits = int.from_bytes(blk[:8], 'little')
                    alpha = [(bits >> (4 * i) & 15) * 17 for i in range(16)]
                    blk = blk[8:]
                elif comp in ('DXT4', 'DXT5'):
                    a0, a1 = blk[0], blk[1]
                    al = [a0, a1] + ([((6 - i) * a0 + (1 + i) * a1) // 7 for i in range(6)] if a0 > a1 else [((4 - i) * a0 + (1 + i) * a1) // 5 for i in range(4)] + [0, 255])
                    bits = int.from_bytes(blk[2:8], 'little')
                    alpha = [al[bits >> (3 * i) & 7] for i in range(16)]
                    blk = blk[8:]
                c0, c1, idx = struct.unpack_from('<HHI', blk)
                cols = _dxt_block_colours(c0, c1, comp == 'DXT1')
                for i in range(16):
                    x, y = bx + i % 4, by + i // 4
                    if x < w and y < h:
                        c = cols[idx >> (2 * i) & 3]
                        o = (y * w + x) * 4
                        out[o:o + 4] = bytes(c[:3] + ((alpha[i],) if alpha else (c[3],)))
        return bytes(out)
    depth = t.depth
    for i in range(w * h):
        o = i * 4
        if palette is not None:
            v = px[i] if fmt & 0x2000 else (px[i // 2] >> (4 * (i & 1)) & 15)
            r, g, b, a = palette[v]
        elif depth == 32:
            b, g, r, a = px[4 * i:4 * i + 4]
            if fmt & 0xF00 == 0x600:
                a = 255
        elif depth == 16:
            v, = struct.unpack_from('<H', px, 2 * i)
            k = fmt & 0xF00
            if k == 0x100:
                r, g, b, a = (v >> 10 & 31) * 255 // 31, (v >> 5 & 31) * 255 // 31, (v & 31) * 255 // 31, 255 if v & 0x8000 else 0
            elif k == 0x300:
                r, g, b, a = (v >> 8 & 15) * 17, (v >> 4 & 15) * 17, (v & 15) * 17, (v >> 12 & 15) * 17
            else:
                r, g, b = _565(v)
                a = 255
        elif depth == 8:
            r = g = b = px[i]
            a = 255
        else:
            return None
        out[o:o + 4] = bytes((r, g, b, a))
    return bytes(out)


# ---------------------------------------------------------------- DFF: a clump's frames, atomics, geometries
CONTAINERS = {0x3, 0x6, 0x7, 0x8, 0xE, 0xF, 0x10, 0x14, 0x15, 0x16, 0x1A}


class Chunk:
    __slots__ = ('type', 'version', 'data', 'kids')

    def __init__(self, type, version, data=b'', kids=None):
        self.type, self.version, self.data, self.kids = type, version, data, kids

    def find(self, type):
        return [k for k in (self.kids or []) if k.type == type]


def parse_chunks(buf, off=0, end=None, depth=0, overruns=None):
    """A chunk tree (the containers' children parsed); a chunk running past its parent is cut there (and counted in
    `overruns`, a list, when given)."""
    end = len(buf) if end is None else end
    out = []
    while off + 12 <= end:
        t, s, v = struct.unpack_from('<III', buf, off)
        a = off + 12
        b = min(a + s, end)
        if a + s > end and overruns is not None:
            overruns.append((t, off, a + s - end))
        if t in CONTAINERS and depth < 12:
            out.append(Chunk(t, v, kids=parse_chunks(buf, a, b, depth + 1, overruns)))
        else:
            out.append(Chunk(t, v, data=bytes(buf[a:b])))
        off = b
    return out


def write_chunks(chunks):
    out = bytearray()
    for c in chunks:
        body = write_chunks(c.kids) if c.kids is not None else c.data
        out += struct.pack('<III', c.type, len(body), c.version) + body
    return bytes(out)


def rw_version(v):
    return ((v >> 14 & 0x3FF00) + 0x30000) | (v >> 16 & 0x3F) if v & 0xFFFF0000 else v << 8


def _texture_name(tex):
    """A Texture chunk's name (lower case)."""
    st = tex.find(CHUNK_STRING)
    return st[0].data.split(b'\0')[0].decode('latin-1').lower() if st else ''


def matfx_textures(data):
    """The textures a material's MatFX extension (0x120) names — its environment map's, its dual pass', its bump
    map's —, lower case."""
    names = []
    at = 4  # (the material's effects; then two effects, each its type and its data)
    for _ in range(2):
        if at + 4 > len(data):
            break
        kind, = struct.unpack_from('<I', data, at)
        at += 4
        if kind == 1:  # bump map: coefficient, then [has texture, texture] twice
            at += 4
            for _ in range(2):
                has, = struct.unpack_from('<I', data, at)
                at += 4
                if has:
                    tex = parse_chunks(data, at, at + 12 + struct.unpack_from('<I', data, at + 4)[0])[0]
                    names.append(_texture_name(tex))
                    at += 12 + struct.unpack_from('<I', data, at + 4)[0]
        elif kind in (2, 4):  # environment map: coefficient, frame buffer alpha; dual: two blend modes; then a texture
            has, = struct.unpack_from('<I', data, at + 8)
            at += 12
            if has:
                size, = struct.unpack_from('<I', data, at + 4)
                names.append(_texture_name(parse_chunks(data, at, at + 12 + size)[0]))
                at += 12 + size
    return [n for n in names if n]


# (a vehicle's model spans a few metres: a vertex farther than this from its origin is a mod's leftover)
STRAY = 50.0


def _matfx_without(data, names):
    """A material's MatFX data with the textures of `names` taken out of its passes (their 'has texture' 0)."""
    out, at = bytearray(data[:4]), 4
    for _ in range(2):
        if at + 4 > len(data):
            break
        kind, = struct.unpack_from('<I', data, at)
        out += data[at:at + 4]
        at += 4
        if kind == 1:
            out += data[at:at + 4]
            at += 4
            for _ in range(2):
                has, = struct.unpack_from('<I', data, at)
                at += 4
                size = 12 + struct.unpack_from('<I', data, at + 4)[0] if has else 0
                keep = has and _texture_name(parse_chunks(data, at, at + size)[0]) not in names
                out += struct.pack('<I', 1 if keep else 0) + (data[at:at + size] if keep else b'')
                at += size
        elif kind in (2, 4):
            out += data[at:at + 8]
            has, = struct.unpack_from('<I', data, at + 8)
            at += 12
            size = 12 + struct.unpack_from('<I', data, at + 4)[0] if has else 0
            keep = has and _texture_name(parse_chunks(data, at, at + size)[0]) not in names
            out += struct.pack('<I', 1 if keep else 0) + (data[at:at + size] if keep else b'')
            at += size
    return bytes(out + data[at:])


class Dff:
    """A clump's frames (names, local matrices, parents), atomics and geometries, editable in place."""

    def __init__(self, data):
        self.overruns = []
        self.top = parse_chunks(data, overruns=self.overruns)
        clumps = [c for c in self.top if c.type == 0x10]
        if not clumps:
            raise ValueError('no clump')
        self.clump = clumps[0]
        fl = self.clump.find(0xE)[0]
        st = fl.kids[0].data
        n = struct.unpack_from('<i', st, 0)[0]
        self.frames = []
        exts = [c for c in fl.kids[1:] if c.type == 3]
        for i in range(n):
            o = 4 + 56 * i
            rot = struct.unpack_from('<9f', st, o)
            pos = struct.unpack_from('<3f', st, o + 36)
            parent = struct.unpack_from('<i', st, o + 48)[0]
            name_chunk = None
            if i < len(exts):
                for k in exts[i].kids:
                    if k.type == 0x253F2FE:
                        name_chunk = k
            self.frames.append({'rot': rot, 'pos': pos, 'parent': parent, 'nameChunk': name_chunk, 'ext': exts[i] if i < len(exts) else None})
        gl = self.clump.find(0x1A)[0]
        self.geometries = [g for g in gl.kids if g.type == 0xF]
        self.atomics = []
        for a in self.clump.find(0x14):
            fi, gi = struct.unpack_from('<ii', a.kids[0].data, 0)
            self.atomics.append({'frame': fi, 'geometry': gi, 'chunk': a})

    def name(self, i):
        c = self.frames[i]['nameChunk']
        return c.data.split(b'\0')[0].decode('latin-1') if c else ''

    def rename(self, i, new):
        c = self.frames[i]['nameChunk']
        if c is None:
            c = Chunk(0x253F2FE, self.clump.version, b'')
            self.frames[i]['ext'].kids.append(c)
            self.frames[i]['nameChunk'] = c
        c.data = new.encode('latin-1')

    def world_pos(self, i):
        """A frame's origin in the clump's space (the frames' rotations applied)."""
        return self.to_clump(i, (0.0, 0.0, 0.0))

    def to_clump(self, i, v):
        """A point of frame i's space in the clump's space."""
        while i >= 0:
            f = self.frames[i]
            r = f['rot']
            v = (v[0] * r[0] + v[1] * r[3] + v[2] * r[6] + f['pos'][0],
                 v[0] * r[1] + v[1] * r[4] + v[2] * r[7] + f['pos'][1],
                 v[0] * r[2] + v[1] * r[5] + v[2] * r[8] + f['pos'][2])
            i = f['parent']
        return v

    def layout(self, gi):
        """A geometry's struct: its format flags, counts, UV sets and where its parts are — {flags, triangles,
        vertices, morphs, uvSets, native, tris (offset), targets: [(sphere offset, vertices offset or None, normals
        offset or None)]}."""
        g = self.geometries[gi]
        st = g.kids[0].data
        fmt, ntri, nvert, nmorph = struct.unpack_from('<Iiii', st, 0)
        o = 16 + (12 if rw_version(g.version) < 0x34000 else 0)
        uv = (fmt >> 16) & 0xFF or (2 if fmt & 0x80 else (1 if fmt & 4 else 0))
        out = {'flags': fmt, 'triangles': ntri, 'vertices': nvert, 'morphs': nmorph, 'uvSets': uv,
               'native': bool(fmt & 0x01000000), 'tris': None, 'targets': []}
        if out['native']:
            return out
        if fmt & 8:
            o += 4 * nvert
        o += 8 * nvert * uv
        out['tris'] = o
        o += 8 * ntri
        for _ in range(nmorph):
            if o + 24 > len(st):
                break
            hasv, hasn = struct.unpack_from('<ii', st, o + 16)
            sphere, o = o, o + 24
            verts = o if hasv else None
            o += 12 * nvert if hasv else 0
            normals = o if hasn else None
            o += 12 * nvert if hasn else 0
            out['targets'].append((sphere, verts, normals))
        return out

    def geometry_triangles(self, gi):
        """Its triangles as vertex indices: the struct's, else its mesh's (BinMesh: lists or strips)."""
        lay, g = self.layout(gi), self.geometries[gi]
        st = g.kids[0].data
        if lay['tris'] is not None and lay['triangles']:
            return [struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i)[0:2] + (struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i)[3],)
                    for i in range(lay['triangles'])]
        out = []
        for e in g.find(3):
            for k in e.kids or []:
                if k.type == 0x50E and len(k.data) >= 12:
                    flags, nmesh, _ = struct.unpack_from('<III', k.data, 0)
                    o = 12
                    for _ in range(nmesh):
                        n, _ = struct.unpack_from('<II', k.data, o)
                        idx = struct.unpack_from(f'<{n}I', k.data, o + 8)
                        o += 8 + 4 * n
                        if flags == 0:
                            out += [idx[j:j + 3] for j in range(0, n - 2, 3)]
                        else:
                            out += [(idx[j], idx[j + 1], idx[j + 2]) if j % 2 == 0 else (idx[j + 1], idx[j], idx[j + 2])
                                    for j in range(n - 2)]
        return out

    def geometry_vertices(self, gi):
        lay = self.layout(gi)
        if not lay['targets'] or lay['targets'][0][1] is None:
            return []
        st, o = self.geometries[gi].kids[0].data, lay['targets'][0][1]
        return [struct.unpack_from('<3f', st, o + 12 * k) for k in range(lay['vertices'])]

    def used_vertices(self, gi):
        """The vertices a triangle or the mesh (BinMesh) uses."""
        lay, g = self.layout(gi), self.geometries[gi]
        used = set()
        st = g.kids[0].data
        if lay['tris'] is not None:
            for i in range(lay['triangles']):
                a, b, _, c = struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i)
                used |= {a, b, c}
        for e in g.find(3):
            for k in e.kids or []:
                if k.type == 0x50E and len(k.data) >= 12:
                    _, nmesh, _ = struct.unpack_from('<III', k.data, 0)
                    o = 12
                    for _ in range(nmesh):
                        n, _ = struct.unpack_from('<II', k.data, o)
                        o += 8
                        used.update(struct.unpack_from(f'<{n}I', k.data, o))
                        o += 4 * n
        return used

    def materials(self):
        """Every material's Struct chunk (its colour at bytes 4-7)."""
        out = []
        for g in self.geometries:
            for ml in g.find(0x8):
                for m in ml.find(0x7):
                    out.append(m.kids[0])
        return out

    def geometry_materials(self, gi):
        """A geometry's materials: [{colour (r, g, b, a), texture (lower-case name or ''), fx: [MatFX textures]}]."""
        out = []
        for ml in self.geometries[gi].find(0x8):
            for m in ml.find(0x7):
                colour = tuple(m.kids[0].data[4:8])
                tex = m.find(0x6)
                fx = []
                for e in m.find(3):
                    for k in e.kids or []:
                        if k.type == 0x120:
                            try:
                                fx += matfx_textures(k.data)
                            except (struct.error, IndexError):
                                fx.append('?')
                out.append({'colour': colour, 'texture': _texture_name(tex[0]) if tex else '', 'fx': fx})
        return out

    def body_bounds(self):
        """The body's box in the clump's space: every atomic but the damaged parts, the low details and the wheels."""
        mn, mx = [1e9] * 3, [-1e9] * 3
        for a in self.atomics:
            n = self.name(a['frame']).lower()
            par = self.frames[a['frame']]['parent']
            pn = self.name(par).lower() if par >= 0 else ''
            if '_dam' in n or '_vlo' in n or '_lo' in n.replace('_lod', '') or n.startswith('wheel') or pn.startswith('wheel'):
                continue
            for v in self.geometry_vertices(a['geometry']):
                if max(abs(c) for c in v) > 50:
                    continue  # (stray vertices no triangle uses, in some mods)
                w = self.to_clump(a['frame'], v)
                for k in range(3):
                    mn[k] = min(mn[k], w[k])
                    mx[k] = max(mx[k], w[k])
        return mn, mx

    def collision(self):
        """The COL data embedded in the clump's extension (the other games' models), or None."""
        for e in self.clump.find(3):
            for k in e.kids:
                if k.type == 0x253F2FA:
                    return k.data
        return None

    def drop_collision(self):
        for e in self.clump.find(3):
            e.kids = [k for k in e.kids if k.type != 0x253F2FA]

    def texture_names(self):
        return {m['texture'] for gi in range(len(self.geometries)) for m in self.geometry_materials(gi) if m['texture']}

    def wanted_textures(self):
        """Every texture its materials name, their MatFX passes' (environment maps) among them."""
        return {n for gi in range(len(self.geometries)) for m in self.geometry_materials(gi) for n in [m['texture']] + m['fx'] if n and n != '?'}

    def fix_stray_vertices(self, limit=STRAY):
        """Vertices not finite or farther than `limit` from the model's origin (a mod's leftovers, the 930's at 5.8e25):
        those no triangle uses put at the geometry's centre, those a triangle uses on another of its corners (its
        triangles collapse instead of spanning the city); each moved geometry's bounding spheres made again. The
        number moved."""
        moved = 0
        for gi, g in enumerate(self.geometries):
            lay = self.layout(gi)
            if lay['native'] or not lay['targets']:
                continue
            st = bytearray(g.kids[0].data)
            fixed = 0
            for sphere, vo, _ in lay['targets']:
                if vo is None:
                    continue
                vs = [struct.unpack_from('<3f', st, vo + 12 * k) for k in range(lay['vertices'])]
                bad = {k for k, p in enumerate(vs) if not all(math.isfinite(c) and abs(c) <= limit for c in p)}
                if not bad:
                    continue
                good = [p for k, p in enumerate(vs) if k not in bad]
                centre = tuple(sum(p[i] for p in good) / len(good) for i in range(3)) if good else (0.0, 0.0, 0.0)
                to = {}
                if lay['tris'] is not None:
                    for i in range(lay['triangles']):
                        a, b, _, c = struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i)
                        for k in (a, b, c):
                            if k in bad and k not in to:
                                other = next((x for x in (a, b, c) if x not in bad), None)
                                if other is not None:
                                    to[k] = vs[other]
                for k in bad:
                    vs[k] = to.get(k, centre)
                    struct.pack_into('<3f', st, vo + 12 * k, *vs[k])
                mn = [min(p[i] for p in vs) for i in range(3)]
                mx = [max(p[i] for p in vs) for i in range(3)]
                c = [(mn[i] + mx[i]) / 2 for i in range(3)]
                r = max(math.dist(p, c) for p in vs)
                struct.pack_into('<4f', st, sphere, *c, r)
                fixed += len(bad)
            if fixed:
                g.kids[0].data = bytes(st)
                moved += fixed
        return moved

    def remove_atomic(self, a):
        self.clump.kids = [k for k in self.clump.kids if k is not a['chunk']]
        cs = self.clump.kids[0]
        cs.data = struct.pack('<i', struct.unpack_from('<i', cs.data, 0)[0] - 1) + cs.data[4:]
        self.atomics = [x for x in self.atomics if x is not a]

    def drop_textures(self, names):
        """Materials naming one of these textures made untextured (drawn in their colour: what the engine does with a
        texture it finds nowhere); a MatFX pass naming one left without its texture (the engine skips such a pass).
        The number of materials changed."""
        names, n = {x.lower() for x in names}, 0
        for g in self.geometries:
            for ml in g.find(0x8):
                for m in ml.find(0x7):
                    tex = m.find(0x6)
                    if tex and _texture_name(tex[0]) in names:
                        m.kids = [k for k in m.kids if k.type != 0x6]
                        st = bytearray(m.kids[0].data)
                        struct.pack_into('<i', st, 12, 0)
                        m.kids[0].data = bytes(st)
                        n += 1
                    for e in m.find(3):
                        for k in e.kids or []:
                            if k.type == 0x120 and names & set(matfx_textures(k.data)):
                                k.data = _matfx_without(k.data, names)
                                n += 1
        return n

    def bytes(self):
        return write_chunks([self.clump])  # (the clump alone: some mods carry bytes after it)


# the frames the game finds by name (CVehicleModelInfo's carIds, bikeIds, heliIds; VC's rotors): never renamed
COMPONENT_FRAMES = {'wheel_rf_dummy', 'wheel_rm_dummy', 'wheel_rb_dummy', 'wheel_lf_dummy', 'wheel_lm_dummy', 'wheel_lb_dummy',
                    'bump_front_dummy', 'bonnet_dummy', 'wing_rf_dummy', 'wing_rr_dummy', 'door_rf_dummy', 'door_rr_dummy',
                    'wing_lf_dummy', 'wing_lr_dummy', 'door_lf_dummy', 'door_lr_dummy', 'boot_dummy', 'bump_rear_dummy',
                    'windscreen_dummy', 'ped_frontseat', 'ped_backseat', 'headlights', 'taillights', 'exhaust',
                    'chassis_dummy', 'forks_front', 'forks_rear', 'wheel_front', 'wheel_rear', 'mudguard', 'handlebars',
                    'toprotor', 'backrotor', 'tail', 'topknot', 'skid_left', 'skid_right', 'moving_rotor', 'moving_rotor2',
                    'static_rotor', 'static_rotor2'}
CAR_WHEELS = ('wheel_rf_dummy', 'wheel_rm_dummy', 'wheel_rb_dummy', 'wheel_lf_dummy', 'wheel_lm_dummy', 'wheel_lb_dummy')
NAME_LENGTH = 23  # (the game's frame names: 24 bytes, its zero among them)


def by_detail(name):
    """How the game draws a vehicle's part, by its frame's name (CVehicleModelInfo::SetAtomicRendererCB): 'hi' (up to
    the detail distance), 'vlo' (past it), 'lo' (removed) or None (at every distance)."""
    n = name.lower()
    if '_hi' in n or n.startswith('extra'):
        return 'hi'
    if '_lo' in n and '_vlo' not in n:
        return 'lo'
    return 'vlo' if '_vlo' in n else None


def own_wheels(dff):
    """The wheels of its own of each car wheel dummy (revc-orthros-more-cars.patch's OwnWheelFind): {dummy frame:
    [atomics]} — its "wh_xx" frame's atomics, else those of the frames under it."""
    names = [dff.name(i).lower() for i in range(len(dff.frames))]

    def under(i, root):
        while i >= 0:
            if i == root:
                return True
            i = dff.frames[i]['parent']
        return False
    out = {}
    for i, n in enumerate(names):
        if n in CAR_WHEELS:
            wh = 'wh_' + n[6:8]
            mine = [a for a in dff.atomics if names[a['frame']] == wh] or [a for a in dff.atomics if a['frame'] != i and under(a['frame'], i)]
            if mine:
                out[i] = mine
    return out


def _ltm(dff, i):
    """A frame's matrix in the clump's space: (3 x 3 rows, position), points as rows (p' = p R + t)."""
    rot, pos = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [0.0, 0.0, 0.0]
    chain = []
    while i >= 0:
        chain.append(i)
        i = dff.frames[i]['parent']
    for j in reversed(chain):
        f = dff.frames[j]
        r = [f['rot'][0:3], f['rot'][3:6], f['rot'][6:9]]
        # (local then parent: p R_local + t_local, then that through the parent's)
        rot2 = [[sum(r[a][k] * rot[k][b] for k in range(3)) for b in range(3)] for a in range(3)]
        pos2 = [sum(f['pos'][k] * rot[k][b] for k in range(3)) + pos[b] for b in range(3)]
        rot, pos = rot2, pos2
    return rot, pos


def _to_frame(dff, p, i):
    """A point of the clump's space in frame i's space (its frames rigid)."""
    rot, pos = _ltm(dff, i)
    d = [p[k] - pos[k] for k in range(3)]
    # (the inverse of a rotation: its transpose; a uniform scale in it divided out)
    n2 = sum(rot[0][k] ** 2 for k in range(3)) or 1.0
    return tuple(sum(d[k] * rot[a][k] for k in range(3)) / n2 for a in range(3))


def wheel_size(dff, dummy, atomics):
    """How wide across its own wheel is, in its dummy's space (its tyre's height: the larger of its extents along the
    car's length and height)."""
    pts = [_to_frame(dff, dff.to_clump(a['frame'], v), dummy) for a in atomics for v in dff.geometry_vertices(a['geometry'])]
    if not pts:
        return None
    return max(max(p[k] for p in pts) - min(p[k] for p in pts) for k in (1, 2))


def wheel_axle(name):
    """A wheel dummy's axle: 'f', 'm' or 'b' ("wheel_lf_dummy": 'f')."""
    return name.lower()[7:8]


def wheel_reference(sizes, names, axles=False):
    """The size own wheels are measured against: their median — one odd wheel does not set the others' —; a plane's
    (`axles`) its larger axle's median — its main gear's: its tail or nose wheels may be smaller, the game rolling every
    wheel on one size (rwfiles' wheel_axle groups them). (reference, {dummy: the median it is compared with})."""
    if not axles:
        size = sorted(sizes.values())[len(sizes) // 2]
        return size, {i: size for i in sizes}
    groups = {}
    for i, d in sizes.items():
        groups.setdefault(wheel_axle(names[i]), []).append(d)
    medians = {k: sorted(x)[len(x) // 2] for k, x in groups.items()}
    return max(medians.values()), {i: medians[wheel_axle(names[i])] for i in sizes}


def normalise_wheels(dff, wheel_scale, axles=False):
    """Own wheels a unit across, as the game's shared wheel is (the game scales a wheel dummy by the definition's wheel
    scale, which its physics takes for the wheel's size): each wheel's geometry scaled about its dummy, and the wheel
    scale that draws it as before — the size it is drawn at now (its size times the scale) for a wheel made to be
    scaled (0.8 to 1.3 across: the game's convention), its own size for a wheel modelled at its real size (under 0.8
    across: San Andreas' and most real cars') —, so that it rolls on the ground it is drawn on. A plane's (`axles`):
    measured against its main gear's, its smaller tail or nose wheels kept smaller (wheel_reference). (scale, [notes])."""
    wheels = own_wheels(dff)
    sizes = {i: wheel_size(dff, i, a) for i, a in wheels.items()}
    sizes = {i: d for i, d in sizes.items() if d}
    if not sizes:
        return wheel_scale, []
    names = [dff.name(i) for i in range(len(dff.frames))]
    size, against = wheel_reference(sizes, names, axles)
    drawn = size if size < 0.8 else size * wheel_scale
    notes = []
    # (a wheel far from the others' size — the Dodge Ram's right rear, its rim modelled 1.3 m before it — taken out: the
    # game gives its dummy a copy of the model's first wheel, as to a dummy without one)
    odd = [i for i, d in sizes.items() if abs(d / against[i] - 1) > 0.25]
    if odd and len(odd) < len(sizes):
        for i in odd:
            for a in wheels[i]:
                dff.remove_atomic(a)
            del wheels[i], sizes[i]
        notes.append(f'own wheel of {", ".join(names[i] for i in odd)} far from the others\' size: the first wheel copied there')
    if abs(size - 1.0) <= 0.02 and abs(drawn - wheel_scale) <= 0.02:
        return wheel_scale, notes
    notes = notes[:]
    done = set()
    for i, atomics in wheels.items():
        d = sizes.get(i)
        if not d:
            continue
        for a in atomics:
            gi = a['geometry']
            if gi in done:
                continue
            done.add(gi)
            # (about the dummy's origin, in the atomic's frame space: the same point both ways, its frames rigid)
            c = _to_frame(dff, dff.world_pos(i), a['frame'])
            g = dff.geometries[gi]
            lay = dff.layout(gi)
            st = bytearray(g.kids[0].data)
            for sphere, vo, _ in lay['targets']:
                if vo is not None:
                    for k in range(lay['vertices']):
                        v = struct.unpack_from('<3f', st, vo + 12 * k)
                        struct.pack_into('<3f', st, vo + 12 * k, *(c[j] + (v[j] - c[j]) / size for j in range(3)))
                x, y, z, r = struct.unpack_from('<4f', st, sphere)
                struct.pack_into('<4f', st, sphere, c[0] + (x - c[0]) / size, c[1] + (y - c[1]) / size, c[2] + (z - c[2]) / size, r / size)
            g.kids[0].data = bytes(st)
    notes.append(f'own wheels {size:.2f} across made a unit, wheel scale {wheel_scale:.2f} -> {drawn:.2f}')
    return round(drawn, 3), notes


def _add_frame(dff, name, parent, rot, pos):
    """A frame added at the end of the frame list (its name in its extension); its index."""
    fl = dff.clump.find(0xE)[0]
    st = fl.kids[0]
    n = struct.unpack_from('<i', st.data, 0)[0]
    st.data = struct.pack('<i', n + 1) + st.data[4:4 + 56 * n] + struct.pack('<9f3fiI', *rot, *pos, parent, 0) + st.data[4 + 56 * n:]
    ext = Chunk(3, fl.version, kids=[Chunk(0x253F2FE, fl.version, name.encode('latin-1'))])
    last = max(i for i, k in enumerate(fl.kids) if k.type == 3) if any(k.type == 3 for k in fl.kids) else 0
    fl.kids.insert(last + 1, ext)
    dff.frames.append({'rot': rot, 'pos': pos, 'parent': parent, 'nameChunk': ext.kids[0], 'ext': ext})
    return n


def _add_atomic(dff, frame, like, geometry=None):
    """An atomic of `like`'s flags and render data — its geometry, or `geometry` — on another frame."""
    st = bytearray(like['chunk'].kids[0].data)
    struct.pack_into('<i', st, 0, frame)
    geometry = like['geometry'] if geometry is None else geometry
    struct.pack_into('<i', st, 4, geometry)
    ext = [Chunk(k.type, k.version, k.data, k.kids) for k in like['chunk'].kids[1:]]
    a = Chunk(0x14, like['chunk'].version, kids=[Chunk(1, like['chunk'].kids[0].version, bytes(st))] + ext)
    at = max(i for i, k in enumerate(dff.clump.kids) if k.type == 0x14)
    dff.clump.kids.insert(at + 1, a)
    cs = dff.clump.kids[0]
    cs.data = struct.pack('<i', struct.unpack_from('<i', cs.data, 0)[0] + 1) + cs.data[4:]
    dff.atomics.append({'frame': frame, 'geometry': geometry, 'chunk': a})


def _rows(dff, i):
    """A frame's matrix in the clump's space as rows and position (points: p R + t)."""
    rot, pos = _ltm(dff, i)
    return rot, pos


def _apply(rot, pos, v):
    return tuple(sum(v[k] * rot[k][j] for k in range(3)) + pos[j] for j in range(3))


def far_geometry(dff, wheel_scale=None, cells=32):
    """One geometry for drawing the vehicle far away (its "_vlo"), in the clump's space: every part it draws near at
    rest (its "_hi" parts, not their damaged states), and its own wheels as the game puts them (on their dummies, at
    the wheel scale, the left ones turned round; a dummy without one the model's first), merged — their materials one of
    a colour and a texture (a part's paint once: the game keeps 24 paint materials a model, the 25th past its table) —,
    then simplified: its vertices clustered on a grid (`cells` cells along its longest side), each cell's first vertex
    standing for the others of its material, the triangles left with three corners kept, as a triangle list. A geometry
    of its own: the game sets up a geometry's materials per atomic (CVehicleModelInfo::SetEnvironmentMapCB tones the
    reflections down each time), a shared one twice. (geometry chunk, triangles before, triangles after) or None."""
    names = [dff.name(i).lower() for i in range(len(dff.frames))]
    wheels = own_wheels(dff)
    in_wheels = {id(a) for atomics in wheels.values() for a in atomics}
    parts = [(a, None) for a in dff.atomics if by_detail(names[a['frame']]) == 'hi' and '_dam' not in names[a['frame']] and id(a) not in in_wheels]
    if wheels and wheel_scale:
        first = next((wheels[i] for n in CAR_WHEELS for i, x in enumerate(names) if x == n and i in wheels), [])
        for i, n in enumerate(names):
            if n in CAR_WHEELS:
                parts += [(a, i) for a in wheels.get(i, first)]
    if not parts:
        return None
    pos, nrm, uvs, tris, keys, mats = [], [], [], [], {}, []
    has_normals = True
    for a, dummy in parts:
        gi = a['geometry']
        lay = dff.layout(gi)
        if lay['native'] or not lay['targets'] or lay['targets'][0][1] is None:
            continue
        g = dff.geometries[gi]
        st = g.kids[0].data
        _, vo, no = lay['targets'][0]
        has_normals &= no is not None
        rot, t = _rows(dff, a['frame'])
        if dummy is not None:  # (into its dummy's space, at the wheel scale, turned round on the left, at the dummy)
            drot, dpos = _rows(dff, dummy)
            turn = -1.0 if names[dummy][6] == 'l' else 1.0
            def place(v, rot=rot, t=t, dummy=dummy, dpos=dpos, turn=turn):
                d = _to_frame(dff, _apply(rot, t, v), dummy)
                return (turn * d[0] * wheel_scale + dpos[0], turn * d[1] * wheel_scale + dpos[1], d[2] * wheel_scale + dpos[2])
            def turn_n(n, rot=rot, dummy=dummy, turn=turn):
                d = _to_frame(dff, _apply(rot, (0, 0, 0), n), dummy)
                o = _to_frame(dff, (0.0, 0.0, 0.0), dummy)
                return (turn * (d[0] - o[0]), turn * (d[1] - o[1]), d[2] - o[2])
        else:
            place = lambda v, rot=rot, t=t: _apply(rot, t, v)
            turn_n = lambda n, rot=rot: _apply(rot, (0, 0, 0), n)
        base = len(pos)
        uvo = 16 + (12 if rw_version(g.version) < 0x34000 else 0) + (4 * lay['vertices'] if lay['flags'] & 8 else 0)
        for k in range(lay['vertices']):
            pos.append(place(struct.unpack_from('<3f', st, vo + 12 * k)))
            nrm.append(turn_n(struct.unpack_from('<3f', st, no + 12 * k)) if no is not None else (0.0, 0.0, 1.0))
            uvs.append(st[uvo + 8 * k:uvo + 8 * k + 8] if lay['uvSets'] else bytes(8))
        local = []
        for ml in g.find(0x8):
            for m in ml.find(0x7):
                tex = m.find(0x6)
                key = (m.kids[0].data[4:8], _texture_name(tex[0]) if tex else '')
                if key not in keys:
                    keys[key] = len(mats)
                    mats.append(m)
                local.append(keys[key])
        for i in range(lay['triangles']):
            x, y, m, z = struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i)
            if max(x, y, z) < lay['vertices'] and m < len(local):
                tris.append((base + x, base + y, local[m], base + z))
    if not tris:
        return None
    lo = [min(p[i] for p in pos) for i in range(3)]
    hi = [max(p[i] for p in pos) for i in range(3)]
    size = max(hi[i] - lo[i] for i in range(3)) / cells or 1.0
    cell = lambda v: tuple(int((v[i] - lo[i]) / size) for i in range(3))
    index, order, kept = {}, [], []
    for x, y, m, z in tris:
        idx = []
        for k in (x, y, z):
            key = (cell(pos[k]), m)
            if key not in index:
                index[key] = len(order)
                order.append(k)
            idx.append(index[key])
        if len(set(idx)) == 3:
            kept.append((idx[0], idx[1], m, idx[2]))
    kept = list(dict.fromkeys(kept))
    if not kept:
        return None
    like = dff.geometries[parts[0][0]['geometry']]
    ver = like.version
    fmt = 0x2 | 0x4 | 0x20 | 0x40 | (0x10 if has_normals else 0) | 0x10000
    st = bytearray(struct.pack('<Iiii', fmt, len(kept), len(order), 1))
    if rw_version(ver) < 0x34000:
        st += like.kids[0].data[16:28]
    st += b''.join(uvs[k] for k in order)
    st += b''.join(struct.pack('<HHHH', x, y, m, z) for x, y, m, z in kept)
    nv = [pos[k] for k in order]
    centre = [(min(v[i] for v in nv) + max(v[i] for v in nv)) / 2 for i in range(3)]
    st += struct.pack('<4f', *centre, max(math.dist(v, centre) for v in nv)) + struct.pack('<ii', 1, 1 if has_normals else 0)
    st += b''.join(struct.pack('<3f', *v) for v in nv)
    if has_normals:
        for k in order:
            n = nrm[k]
            l = math.sqrt(sum(c * c for c in n)) or 1.0
            st += struct.pack('<3f', *(c / l for c in n))
    by = {}
    for x, y, m, z in kept:
        by.setdefault(m, []).extend((y, x, z))  # (a triangle's corners as librw reads them: the second, the first, the last)
    mesh = struct.pack('<III', 0, len(by), sum(len(v) for v in by.values()))
    mesh += b''.join(struct.pack(f'<II{len(v)}I', len(v), m, *v) for m, v in sorted(by.items()))
    mlist = Chunk(0x8, ver, kids=[Chunk(1, ver, struct.pack('<i', len(mats)) + b'\xff\xff\xff\xff' * len(mats))] + mats)
    geometry = Chunk(0xF, ver, kids=[Chunk(1, ver, bytes(st)), mlist, Chunk(3, ver, kids=[Chunk(0x50E, ver, mesh)])])
    return geometry, len(tris), len(kept)


def _add_geometry(dff, geometry):
    gl = dff.clump.find(0x1A)[0]
    gl.kids.append(geometry)
    gl.kids[0].data = struct.pack('<i', struct.unpack_from('<i', gl.kids[0].data, 0)[0] + 1) + gl.kids[0].data[4:]
    dff.geometries.append(geometry)
    return len(dff.geometries) - 1


def vehicle_lods(dff, kind, wheel_scale=None):
    """A vehicle's parts drawn by detail as the game's are (`by_detail`): beside parts named "_hi", a part named
    neither "_hi" nor "_vlo" is drawn at every distance (its interior, engine, lights: 72,000 triangles for the AE86's
    interior, a glass drawn before what is behind it) — renamed "<part>_hi" ("_hi_ok", "_hi_dam" for a part's states),
    the frames the game finds by name kept; and a model drawn by detail without a "_vlo" part, drawn as nothing past
    the detail distance (70 m), gets one: its parts and wheels merged and simplified (`far_geometry`). [notes]."""
    notes = []
    if kind not in ('car', 'heli'):
        return notes
    names = [dff.name(i) for i in range(len(dff.frames))]
    if not any(by_detail(names[a['frame']]) == 'hi' for a in dff.atomics):
        return notes
    wheels = {id(a) for atomics in own_wheels(dff).values() for a in atomics}
    renamed = []
    for i, n in enumerate(names):
        low = n.lower()
        if not n or low in COMPONENT_FRAMES or low.endswith('_dummy') or low.startswith('wh_') or by_detail(n):
            continue
        mine = [a for a in dff.atomics if a['frame'] == i]
        if not mine or all(id(a) in wheels for a in mine):
            continue
        base, state = (n[:-3], n[-3:]) if low.endswith(('_ok')) else (n[:-4], n[-4:]) if low.endswith('_dam') else (n, '')
        new = base[:NAME_LENGTH - 3 - len(state)] + '_hi' + state
        dff.rename(i, new)
        renamed.append(n)
    if renamed:
        notes.append(f'{len(renamed)} parts drawn at every distance made "_hi" ({", ".join(renamed[:6])}{"…" if len(renamed) > 6 else ""})')
    names = [dff.name(i).lower() for i in range(len(dff.frames))]
    if not any(by_detail(names[a['frame']]) == 'vlo' for a in dff.atomics):
        hi = [a for a in dff.atomics if names[a['frame']].startswith('chassis') and by_detail(names[a['frame']]) == 'hi']
        if not hi:
            hi = [a for a in dff.atomics if by_detail(names[a['frame']]) == 'hi' and '_dam' not in names[a['frame']] and id(a) not in wheels]
            hi = sorted(hi, key=lambda a: -dff.layout(a['geometry'])['triangles'])[:1]
        far = far_geometry(dff, wheel_scale) if hi else None
        if far:
            gi = _add_geometry(dff, far[0])
            root = next(i for i, f in enumerate(dff.frames) if f['parent'] < 0)
            frame = _add_frame(dff, 'chassis_vlo', root, (1, 0, 0, 0, 1, 0, 0, 0, 1), (0, 0, 0))
            _add_atomic(dff, frame, hi[0], gi)
            notes.append(f'no "_vlo" part: one made of its parts and wheels ({far[1]} triangles, {far[2]} far away)')
    return notes


def dff_for_game(data, kind='car', wheel_scale=None, plane=False):
    """A vehicle's model as the game draws it well, the bytes themselves when they already are: its stray vertices
    put back (`Dff.fix_stray_vertices`: a vertex the garage's card frames along with the others — the 930's, 5.8e25 m
    away, shrank the car to nothing on its card), its parts drawn by detail (`vehicle_lods`), its own wheels a unit
    across (`normalise_wheels`, given its definition's wheel scale; a plane's measured against its main gear's).
    (bytes, wheel scale, [notes])."""
    dff = Dff(data)
    notes = []
    moved = dff.fix_stray_vertices()
    if moved:
        notes.append(f'{moved} stray vertices put back')
    if wheel_scale is not None and kind == 'car':
        wheel_scale, more = normalise_wheels(dff, wheel_scale, axles=plane)
        notes += more
    notes += vehicle_lods(dff, kind, wheel_scale)
    return (dff.bytes() if notes else data), wheel_scale, notes


# ---------------------------------------------------------------- CD images (version 1: .dir + .img)
def img_read_dir(dir_bytes):
    """[(name, sector offset, sector count)] of a version 1 directory."""
    out = []
    for at in range(0, len(dir_bytes) - 31, 32):
        off, size = struct.unpack_from('<II', dir_bytes, at)
        name = dir_bytes[at + 8:at + 32].split(b'\0')[0].decode('latin-1')
        out.append((name, off, size))
    return out


class ImgReader:
    def __init__(self, dir_path, img_path):
        with open(dir_path, 'rb') as f:
            self.entries = img_read_dir(f.read())
        self.by_name = {}
        for name, off, size in self.entries:
            self.by_name.setdefault(name.lower(), (name, off, size))  # (the game keeps the first of a name too)
        self.img_path = img_path

    def read(self, name):
        name, off, size = self.by_name[name.lower()]
        with open(self.img_path, 'rb') as f:
            f.seek(off * SECTOR)
            return f.read(size * SECTOR)

    def has(self, name):
        return name.lower() in self.by_name


def img_write(files, img_path, dir_path):
    """Writes a version 1 CD image: files [(name, bytes)] in that order, each from a sector's start (zero padded)."""
    sector = 0
    directory = bytearray()
    with open(img_path, 'wb') as img:
        for name, data in files:
            raw = name.encode('latin-1')
            if len(raw) > 23 or '.' not in name:
                raise ValueError(f'{name}: a CD image name has at most 23 characters, its extension among them')
            if len(name.split('.')[0]) > 20:
                raise ValueError(f'{name}: the game reads at most 20 characters before the dot')
            count = (len(data) + SECTOR - 1) // SECTOR
            directory += struct.pack('<II', sector, count) + raw.ljust(24, b'\0')
            img.write(data + b'\0' * (count * SECTOR - len(data)))
            sector += count
    with open(dir_path, 'wb') as f:
        f.write(directory)


# ---------------------------------------------------------------- collision files (COL1)
def col_entries(data):
    """[(model name, whole entry bytes)] of a collision file (COLL entries one after the other)."""
    out = []
    at = 0
    while at + 8 <= len(data):
        four, size = struct.unpack_from('<4sI', data, at)
        if four == b'\0\0\0\0' or size == 0:
            break
        if four not in (b'COLL', b'COL2', b'COL3', b'COL4'):
            raise ValueError(f'unknown collision entry {four!r} at {at}')
        name = data[at + 8:at + 30].split(b'\0')[0].decode('latin-1')
        out.append((name, four, data[at:at + 8 + size]))
        at += 8 + size
    return out


# ---------------------------------------------------------------- the game's text data
def data_lines(text):
    """A data file's lines without comments, blank lines and the ends' spaces (commas as spaces), with their
    numbers: [(line number, words)]."""
    out = []
    for i, line in enumerate(text.splitlines(), 1):
        line = line.split('#')[0].replace(',', ' ').strip()
        if line:
            out.append((i, line.split()))
    return out


# ---------------------------------------------------------------- pixels: PNG, resizing, textures made
def png_rgba(data):
    """A PNG's pixels (8-bit RGB/RGBA/grey/palette, not interlaced): (width, height, RGBA bytes)."""
    import zlib
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('not a PNG')
    at, idat, palette, trns = 8, b'', None, None
    while at < len(data):
        size, kind = struct.unpack_from('>I4s', data, at)
        body = data[at + 8:at + 8 + size]
        if kind == b'IHDR':
            w, h, depth, ctype, _, _, interlace = struct.unpack('>IIBBBBB', body)
        elif kind == b'PLTE':
            palette = body
        elif kind == b'tRNS':
            trns = body
        elif kind == b'IDAT':
            idat += body
        at += 12 + size
    if depth != 8 or interlace:
        raise ValueError(f'PNG of depth {depth}, interlace {interlace}: not read here')
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[ctype]
    raw = zlib.decompress(idat)
    stride = w * channels
    out, prev, at = bytearray(), bytearray(stride), 0
    for y in range(h):
        f = raw[at]
        line = bytearray(raw[at + 1:at + 1 + stride])
        at += 1 + stride
        for i in range(stride):
            a = line[i - channels] if i >= channels else 0
            b = prev[i]
            c = prev[i - channels] if i >= channels else 0
            if f == 1: line[i] = (line[i] + a) & 255
            elif f == 2: line[i] = (line[i] + b) & 255
            elif f == 3: line[i] = (line[i] + ((a + b) >> 1)) & 255
            elif f == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[i] = (line[i] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        prev = line
        for x in range(w):
            px = line[x * channels:(x + 1) * channels]
            if ctype == 6: out += px
            elif ctype == 2: out += px + b'\xff'
            elif ctype == 0: out += bytes((px[0], px[0], px[0], 255))
            elif ctype == 4: out += bytes((px[0], px[0], px[0], px[1]))
            else:
                k = px[0]
                out += palette[3 * k:3 * k + 3] + bytes((trns[k] if trns and k < len(trns) else 255,))
    return w, h, bytes(out)


def half(w, h, rgba):
    """The pixels at half the size (2 x 2 boxes averaged, alpha-weighted colours): (w, h, RGBA)."""
    nw, nh = max(1, w // 2), max(1, h // 2)
    out = bytearray(nw * nh * 4)
    for y in range(nh):
        for x in range(nw):
            acc = [0, 0, 0, 0]
            n = 0
            for dy in (0, 1):
                for dx in (0, 1):
                    sx, sy = min(w - 1, 2 * x + dx), min(h - 1, 2 * y + dy)
                    o = (sy * w + sx) * 4
                    a = rgba[o + 3]
                    acc[0] += rgba[o] * a; acc[1] += rgba[o + 1] * a; acc[2] += rgba[o + 2] * a; acc[3] += a
                    n += 1
            o = (y * nw + x) * 4
            if acc[3]:
                out[o:o + 3] = bytes((acc[0] // acc[3], acc[1] // acc[3], acc[2] // acc[3]))
            out[o + 3] = acc[3] // n
    return nw, nh, bytes(out)


def _bgra(rgba):
    b = bytearray(rgba)
    b[0::4], b[2::4] = rgba[2::4], rgba[0::4]
    return bytes(b)


def make_texture(name, w, h, rgba, lib, mips=True, dxt1=False, mask='', dxt5=False):
    """A D3D8 native texture from RGBA pixels: 8888 (alpha) — or DXT1 (opaque) —, with its mipmaps when `mips`
    (linear mipmapped filtering), wrapped addressing."""
    levels = [(w, h, rgba)]
    while mips and (levels[-1][0] > 1 or levels[-1][1] > 1):
        levels.append(half(*levels[-1]))
    if dxt5:
        fmt, has_alpha, depth, comp = 0x0300, 1, 16, 5
        data = [dxt5_encode(lw, lh, px) for lw, lh, px in levels]
    elif dxt1:
        fmt, has_alpha, depth, comp = 0x0200, 0, 16, 1
        data = [dxt1_encode(lw, lh, px) for lw, lh, px in levels]
    else:
        fmt, has_alpha, depth, comp = 0x0500, 1, 32, 0
        data = [_bgra(px) for lw, lh, px in levels]
    if mips:
        fmt |= 0x8000
    body = struct.pack('<IBBH', 8, 6 if mips else 2, 0x11, 0) + name.encode('latin-1').ljust(32, b'\0') + mask.encode('latin-1').ljust(32, b'\0')
    body += struct.pack('<IIHHBBBB', fmt, has_alpha, w, h, depth, len(levels), 4, comp)
    for d in data:
        body += struct.pack('<I', len(d)) + d
    return Texture(chunk(CHUNK_TEXNATIVE, chunk(CHUNK_STRUCT, body, lib) + chunk(CHUNK_EXTENSION, b'', lib), lib))


def _colour_block(px, four):
    """A block's colour half: its two colours the extremes along its luminance, each pixel the nearest of the four
    (`four`: always the four-colour mode, as DXT3/5 read it)."""
    lum = [p[0] * 3 + p[1] * 6 + p[2] for p in px]
    hi, lo = px[lum.index(max(lum))], px[lum.index(min(lum))]
    pack = lambda c: (c[0] >> 3) << 11 | (c[1] >> 2) << 5 | c[2] >> 3
    c0, c1 = pack(hi), pack(lo)
    if c0 < c1:
        c0, c1 = c1, c0
    if c0 == c1:
        if four and c0 > 0:
            c1 = c0 - 1
        elif four:
            c0 = 1
        else:
            return struct.pack('<HHI', c0, c1, 0)
    pal = [_565(c0), _565(c1)]
    pal += [tuple((2 * a + b) // 3 for a, b in zip(pal[0], pal[1])), tuple((a + 2 * b) // 3 for a, b in zip(pal[0], pal[1]))]
    bits = 0
    for i, p in enumerate(px):
        k = min(range(4), key=lambda j: (p[0] - pal[j][0]) ** 2 + (p[1] - pal[j][1]) ** 2 + (p[2] - pal[j][2]) ** 2)
        bits |= k << (2 * i)
    return struct.pack('<HHI', c0, c1, bits)


def _blocks(w, h, rgba):
    for by in range(0, max(h, 4), 4):
        for bx in range(0, max(w, 4), 4):
            px = []
            for i in range(16):
                x, y = min(w - 1, bx + i % 4), min(h - 1, by + i // 4)
                o = (y * w + x) * 4
                px.append(rgba[o:o + 4])
            yield px


def dxt5_encode(w, h, rgba):
    """DXT5 blocks: the alpha's two values its block's extremes, eight levels between; the colours as DXT1's."""
    out = bytearray()
    for px in _blocks(w, h, rgba):
        al = [p[3] for p in px]
        a0, a1 = max(al), min(al)
        if a0 == a1:
            out += bytes((a0, a1)) + b'\0' * 6
        else:
            levels = [a0, a1] + [((6 - i) * a0 + (1 + i) * a1) // 7 for i in range(6)]
            bits = 0
            for i, a in enumerate(al):
                bits |= min(range(8), key=lambda j: abs(a - levels[j])) << (3 * i)
            out += bytes((a0, a1)) + bits.to_bytes(6, 'little')
        out += _colour_block(px, True)
    return bytes(out)


def dxt1_encode(w, h, rgba):
    """DXT1 blocks of opaque pixels: each 4 x 4 block's two colours its extremes along its luminance, every pixel the
    nearest of the four."""
    out = bytearray()
    for by in range(0, max(h, 4), 4):
        for bx in range(0, max(w, 4), 4):
            px = []
            for i in range(16):
                x, y = min(w - 1, bx + i % 4), min(h - 1, by + i // 4)
                o = (y * w + x) * 4
                px.append(rgba[o:o + 3])
            lum = [p[0] * 3 + p[1] * 6 + p[2] for p in px]
            hi, lo = px[lum.index(max(lum))], px[lum.index(min(lum))]
            pack = lambda c: (c[0] >> 3) << 11 | (c[1] >> 2) << 5 | c[2] >> 3
            c0, c1 = pack(hi), pack(lo)
            if c0 < c1:
                c0, c1 = c1, c0
            if c0 == c1:
                out += struct.pack('<HHI', c0, c1, 0)
                continue
            pal = [_565(c0), _565(c1)]
            pal += [tuple((2 * a + b) // 3 for a, b in zip(pal[0], pal[1])), tuple((a + 2 * b) // 3 for a, b in zip(pal[0], pal[1]))]
            bits = 0
            for i, p in enumerate(px):
                k = min(range(4), key=lambda j: (p[0] - pal[j][0]) ** 2 + (p[1] - pal[j][1]) ** 2 + (p[2] - pal[j][2]) ** 2)
                bits |= k << (2 * i)
            out += struct.pack('<HHI', c0, c1, bits)
    return bytes(out)


def texture_resized(t, max_size, mips=True, dxt1=False, dxt=False):
    """A texture redone as 8888 (or DXT1: opaque) with mipmaps, halved until its sides are at most `max_size` (its name
    and mask kept)."""
    w, h, px = t.width, t.height, texture_rgba(t)
    if px is None:
        raise ValueError(f'{t.name}: its pixels cannot be read here')
    while max(w, h) > max_size:
        w, h, px = half(w, h, px)
    if dxt or dxt1:  # (compressed: its sides powers of two — a halved 868 x 564 was a 434 x 282 DXT, refused by WebGL)
        w, h, px = pow2_sides(w, h, px)
    if dxt:  # (compressed: DXT1 when every pixel is opaque, DXT5 otherwise)
        opaque = all(a == 255 for a in px[3::4])
        return make_texture(t.name, w, h, px, t.lib, mips=mips, mask=t.mask, dxt1=opaque, dxt5=not opaque)
    return make_texture(t.name, w, h, px, t.lib, mips=mips, mask=t.mask, dxt1=dxt1)
