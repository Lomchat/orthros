"""Vice City's file formats, as the mods' build needs them (tools/re3/mods.py): RenderWare chunks, texture
dictionaries (TXD), CD images (IMG version 1: a .dir and an .img), collision files (COL1), the game's data files.

Only reading and writing whole chunks: a texture's pixels are never decoded here except by `texture_rgba` (the
contact sheets that let one choose between two textures by eye). Standard library only.
"""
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


def txd_for_game(data, trim=False):
    """A texture dictionary as Vice City's engine reads it, the bytes themselves when they already are: San Andreas'
    D3D9 natives (platform 9: the engine takes D3D8's only) told the D3D8 way — the same pixels and levels, the D3D
    format become the alpha flag, the flags byte the DXT compression —, the device id after the count 0 (the engine
    reads the two as one 32-bit number: D3D9's 2 made it look for 131,072 textures more); with `trim`, nothing after
    the dictionary (a mod's file may carry megabytes the game never reads; a CD image's padding is kept otherwise).
    Lenient: a chunk running past its parent is cut."""
    kind, size, lib = struct.unpack_from('<III', data, 0)
    if kind != CHUNK_TEXDICT:
        raise ValueError(f'not a texture dictionary (0x{kind:x})')
    end = min(12 + size, len(data))
    count = device = None
    struct_lib, natives, changed = lib, [], False
    at = 12
    while at + 12 <= end:
        k, s, l = struct.unpack_from('<III', data, at)
        e = min(at + 12 + s, end)
        if k == CHUNK_STRUCT and count is None:
            count, device = struct.unpack_from('<HH', data, at + 12)
            struct_lib = l
        elif k == CHUNK_TEXNATIVE:
            raw = data[at:e]
            # (a native is its struct and its extension, both within it; else — a size past its parent, a chunk of
            # junk after the struct, as the 928 S' last texture: 454 MB declared — the struct and an empty extension)
            skind, ss, slib = struct.unpack_from('<III', raw, 12)
            if skind != CHUNK_STRUCT or 24 + ss > len(raw):
                raise ValueError(f'a native texture without its struct (0x{skind:x})')
            tail = 24 + ss
            well = e - at - 12 == s and tail + 12 <= len(raw)
            if well:
                xk, xs, _ = struct.unpack_from('<III', raw, tail)
                well = xk == CHUNK_EXTENSION and tail + 12 + xs == len(raw)
            if not well:
                raw, changed = chunk(CHUNK_TEXNATIVE, raw[12:tail] + chunk(CHUNK_EXTENSION, b'', slib), l), True
            if struct.unpack_from('<I', raw, 24)[0] == 9:
                b = bytearray(raw)
                st = 24  # (the native's struct payload)
                four, flags = bytes(b[st + 76:st + 80]), b[st + 87]
                dxt = _DXT.get(four, 0)
                if not dxt and struct.unpack_from('<I', four)[0] not in _D3D9_PLAIN:
                    raise ValueError(f'texture {bytes(b[st + 8:st + 40]).split(bytes(1))[0]}: D3D9 format {four!r} not convertible')
                struct.pack_into('<I', b, st, 8)
                struct.pack_into('<I', b, st + 76, 1 if flags & 1 else 0)
                b[st + 87] = dxt
                raw, changed = bytes(b), True
            natives.append(raw)
        at = e
    if count is None:
        raise ValueError('texture dictionary without its struct')
    natives = natives[:count]
    if not changed and device == 0 and len(natives) == count and (not trim or 12 + size == len(data)):
        return data
    body = chunk(CHUNK_STRUCT, struct.pack('<HH', len(natives), 0), struct_lib) + b''.join(natives)
    return chunk(CHUNK_TEXDICT, body + chunk(CHUNK_EXTENSION, b'', lib), lib)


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


# ---------------------------------------------------------------- DFF: the textures a model names
def dff_textures(data):
    """The texture names a model's materials ask for (lower case), in order, without repeats."""
    names = []

    def walk(start, end):
        for k, s, e, _ in chunks(data, start, end):
            if k == CHUNK_TEXTURE:
                for k2, s2, e2, _ in chunks(data, s, e):
                    if k2 == CHUNK_STRING:
                        n = data[s2:e2].split(b'\0')[0].decode('latin-1').lower()
                        if n and n not in names:
                            names.append(n)
                        break
            elif k in (CHUNK_CLUMP, CHUNK_GEOMLIST, CHUNK_GEOMETRY, 8, CHUNK_MATERIAL):  # (8: material list)
                walk(s, e)

    walk(0, len(data))
    return names


def dff_frames(data):
    """The frames' names (the Frame extension's), lower case."""
    names = []

    def walk(start, end):
        for k, s, e, _ in chunks(data, start, end):
            if k == CHUNK_FRAME:
                names.append(data[s:e].decode('latin-1').lower())
            elif k in (CHUNK_CLUMP, CHUNK_FRAMELIST, CHUNK_EXTENSION):
                walk(s, e)

    walk(0, len(data))
    return names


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
    if dxt:  # (compressed: DXT1 when every pixel is opaque, DXT5 otherwise)
        opaque = all(a == 255 for a in px[3::4])
        return make_texture(t.name, w, h, px, t.lib, mips=mips, mask=t.mask, dxt1=opaque, dxt5=not opaque)
    return make_texture(t.name, w, h, px, t.lib, mips=mips, mask=t.mask, dxt1=dxt1)
