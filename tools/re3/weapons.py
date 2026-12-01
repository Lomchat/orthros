#!/usr/bin/env python3
"""Orthros' weapons beyond the game's for Vice City — Orthros Edition (docs/browser-ports.md, "Orthros' weapons"), built
from the archives as downloaded: the mods' recipe's `weapons` section (its fragment tools/re3/mods/new-weapons.json) says which model, dictionary
and icon of which archive each weapon takes, the game's weapon it acts as and its own figures. Written:
  models/orthros/<image>.img (+ .dir) — each weapon's model and dictionary under its own name (o_<id>): the icon (the
      texture named after the model it replaced) renamed after it — or drawn from the model in the game's style
      ("drawIcon": a pack's icon in another style, draw_icon) —, every texture larger than the limit brought to it
      (mip levels dropped, else DXT1 decoded, reduced and encoded again), the vertices no triangle uses dropped from
      its geometry (some converters leave thousands);
  data/orthros/weapons.dat — a line a weapon for the engine (src/extras/orthros_weapons.cpp): its type, the game's
      weapon.dat columns, its model's definition and its own fields (ext=: its extension, the arsenal's badge and filter;
      hidden=1: never offered by the arsenal);
  the mods.dat line of its CD image.
The same archives and recipe give the same bytes. The tool of Orthros' mods calls `build` with its own sources (the
archives checked against their receipts and extracted); alone, this file does the same for a recipe of weapons only.

Usage:
  python3 -I tools/re3/weapons.py build <recipe> --installers <dir> --game <base dir> --out <new dir>
"""
import argparse
import fnmatch
import hashlib
import json
import os
import pathlib
import shutil
import struct
import subprocess
import sys

SECTOR = 2048
# the game's weapon.dat columns (CWeaponInfo::LoadWeaponData) by name
COLUMNS = ['name', 'fire', 'range', 'rate', 'reload', 'clip', 'damage', 'speed', 'radius', 'life', 'spread', 'ox', 'oy', 'oz',
           'anim', 'loopStart', 'loopEnd', 'fireFrame', 'loop2Start', 'loop2End', 'fire2Frame', 'breakout', 'model', 'model2',
           'flags', 'slot']
# the game's weapon of each weapon model a mod replaces (its weapon.dat line: the template of a weapon made from it)
MODEL_WEAPON = {'colt45': 'Colt45', 'python': 'Python', 'chromegun': 'Shotgun', 'shotgspa': 'Spas12Shotgun',
                'buddyshot': 'StubbyShotgun', 'tec9': 'Tec9', 'uzi': 'Uzi', 'ingramsl': 'SilencedIngram', 'mp5lng': 'Mp5',
                'm4': 'm4', 'ruger': 'Ruger', 'sniper': 'SniperRifle', 'laser': 'LaserScope', 'rocketla': 'RocketLauncher',
                'flame': 'FlameThrower', 'm60': 'M60', 'minigun': 'Minigun', 'grenade': 'Grenade', 'teargas': 'TearGas',
                'molotov': 'Molotov', 'knifecur': 'Knife', 'bat': 'BaseballBat', 'golfclub': 'GolfClub', 'nitestick': 'NightStick',
                'hammer': 'Hammer', 'cleaver': 'Cleaver', 'machete': 'Machete', 'katana': 'Katana', 'chnsaw': 'Chainsaw',
                'screwdriver': 'ScrewDriver', 'brassknuckle': 'BrassKnuckle', 'camera': 'Camera'}
# orthros_weapons' ids of the game's weapons (a weapon's base and sound)
GAME_IDS = {'brassknuckle', 'screwdriver', 'golfclub', 'nightstick', 'knife', 'baseballbat', 'hammer', 'cleaver', 'machete',
            'katana', 'chainsaw', 'grenade', 'detonategrenade', 'teargas', 'molotov', 'colt45', 'python', 'shotgun', 'spas12',
            'stubby', 'tec9', 'uzi', 'ingram', 'mp5', 'm4', 'ruger', 'sniper', 'laserscope', 'rocketlauncher', 'flamethrower',
            'm60', 'minigun', 'camera'}
SPECIALS = {'launcher', 'flare', 'nails', 'powder', 'grenades', 'homing', 'extinguisher'}
# the ground of the game's icons by the weapon's kind (its weapon.dat slot), as its own icons have it: melee, thrown,
# pistols, shotguns, submachine guns, rifles, heavy weapons, sniper rifles; the others dark
GROUNDS = {0: (99, 196, 255), 1: (99, 196, 255), 2: (25, 89, 132), 3: (151, 196, 24), 4: (42, 157, 91), 5: (255, 230, 83),
           6: (255, 138, 0), 7: (168, 40, 183), 8: (255, 133, 220), 9: (70, 70, 82)}
# each animation group's block (CAnimManager's ms_aAnimAssocDefinitions): the IFP a weapon's model needs for the group
# its line plays, loaded with it; null for ped.ifp's groups, always there. The game's own models name the same in
# default.ide.
ANIM_BLOCKS = {'unarmed': 'null', 'screwdrv': 'null', 'man': 'null', 'knife': 'knife', 'baseball': 'baseball',
               'golfclub': 'baseball', 'chainsaw': 'chainsaw', 'python': 'python', 'colt45': 'colt45', 'shotgun': 'shotgun',
               'buddy': 'buddy', 'tec': 'tec', 'uzi': 'uzi', 'rifle': 'rifle', 'm60': 'm60', 'sniper': 'sniper',
               'grenade': 'grenade', 'flame': 'flame'}


# ---------------------------------------------------------------- RenderWare chunks
def chunks(data, start=0, end=None):
    end = len(data) if end is None else end
    at = start
    while at + 12 <= end:
        kind, size, lib = struct.unpack_from('<III', data, at)
        yield kind, at + 12, at + 12 + size, lib
        at += 12 + size


def chunk(kind, payload, lib):
    return struct.pack('<III', kind, len(payload), lib) + payload


# ---------------------------------------------------------------- texture dictionaries (PC, D3D8 natives)
class Texture:
    def __init__(self, raw, lib):
        self.lib = lib
        parts = list(chunks(raw))
        kind, s, e, self.slib = parts[0]
        if kind != 1:
            raise ValueError('a native texture without its struct')
        st = raw[s:e]
        self.ext = raw[parts[1][1] - 12:parts[1][2]] if len(parts) > 1 else chunk(3, b'', lib)
        self.platform, self.filtering = struct.unpack_from('<II', st, 0)
        if self.platform != 8:
            raise ValueError(f'a texture of platform {self.platform} (PC D3D8 only)')
        self.name = st[8:40].split(b'\0')[0].decode('latin-1')
        self.mask = st[40:72].split(b'\0')[0].decode('latin-1')
        (self.format, self.alpha, self.width, self.height, self.depth, self.levels, self.type,
         self.compression) = struct.unpack_from('<IIHHBBBB', st, 72)
        at = 88
        self.palette = None
        if self.format & 0x2000:
            self.palette, at = st[at:at + 1024], at + 1024
        elif self.format & 0x4000:
            self.palette, at = st[at:at + 64], at + 64
        self.data = []
        for _ in range(self.levels):
            n, = struct.unpack_from('<I', st, at)
            self.data.append(st[at + 4:at + 4 + n])
            at += 4 + n

    def raw(self):
        st = struct.pack('<II', self.platform, self.filtering) + self.name.encode('latin-1')[:31].ljust(32, b'\0')
        st += self.mask.encode('latin-1')[:31].ljust(32, b'\0')
        st += struct.pack('<IIHHBBBB', self.format, self.alpha, self.width, self.height, self.depth, self.levels, self.type,
                          self.compression)
        if self.palette is not None:
            st += self.palette
        for level in self.data:
            st += struct.pack('<I', len(level)) + level
        return chunk(0x15, chunk(1, st, self.slib) + self.ext, self.lib)


def read_txd(data):
    kind, s, e, lib = next(chunks(data))
    if kind != 0x16:
        raise ValueError('not a texture dictionary')
    parts = list(chunks(data, s, e))
    ext = [data[a - 12:b] for k, a, b, _ in parts[1:] if k == 3]
    return {'lib': lib, 'slib': parts[0][3], 'textures': [Texture(data[a:b], l) for k, a, b, l in parts[1:] if k == 0x15],
            'ext': ext[0] if ext else chunk(3, b'', lib)}


def write_txd(txd):
    body = chunk(1, struct.pack('<HH', len(txd['textures']), 0), txd['slib'])
    body += b''.join(t.raw() for t in txd['textures']) + txd['ext']
    return chunk(0x16, body, txd['lib'])


# (DXT1 decoded and encoded with numpy: only for a texture too large without mip levels)
def _rgb565(np, c):
    return np.stack([((c >> 11) & 31) * 255 // 31, ((c >> 5) & 63) * 255 // 63, (c & 31) * 255 // 31], -1).astype(np.int32)


def _dxt1_decode(np, data, w, h):
    bw, bh = max(1, (w + 3) // 4), max(1, (h + 3) // 4)
    b = np.frombuffer(data[:bw * bh * 8], dtype=np.uint8).reshape(bh * bw, 8)
    c0 = b[:, 0].astype(np.int32) | (b[:, 1].astype(np.int32) << 8)
    c1 = b[:, 2].astype(np.int32) | (b[:, 3].astype(np.int32) << 8)
    p0, p1 = _rgb565(np, c0), _rgb565(np, c1)
    four = (c0 > c1)[:, None]
    palette = np.stack([p0, p1, np.where(four, (2 * p0 + p1) // 3, (p0 + p1) // 2), np.where(four, (p0 + 2 * p1) // 3, 0)], 1)
    opaque = np.full(len(b), 255)
    alpha = np.stack([opaque, opaque, opaque, np.where(four[:, 0], 255, 0)], 1)
    bits = b[:, 4:8].astype(np.uint32)
    word = bits[:, 0] | (bits[:, 1] << 8) | (bits[:, 2] << 16) | (bits[:, 3] << 24)
    ids = np.stack([(word >> (2 * i)) & 3 for i in range(16)], 1).astype(np.int64)
    rgb = np.take_along_axis(palette, ids[:, :, None].repeat(3, 2), 1)
    a = np.take_along_axis(alpha, ids, 1)
    px = np.concatenate([rgb, a[:, :, None]], 2).reshape(bh, bw, 4, 4, 4).transpose(0, 2, 1, 3, 4).reshape(bh * 4, bw * 4, 4)
    return px[:h, :w].astype(np.uint8)


def _dxt1_encode(np, px):
    h, w = px.shape[:2]
    H, W = (h + 3) // 4 * 4, (w + 3) // 4 * 4
    p = np.zeros((H, W, 4), np.uint8)
    p[:h, :w] = px
    if H > h:
        p[h:, :w] = px[-1:, :, :]
    if W > w:
        p[:, w:] = p[:, w - 1:w]
    blocks = p.reshape(H // 4, 4, W // 4, 4, 4).transpose(0, 2, 1, 3, 4).reshape(-1, 16, 4).astype(np.float32)
    rgb, trans = blocks[:, :, :3], blocks[:, :, 3] < 128
    anyt = trans.any(1)
    weight = (~trans).astype(np.float32)[:, :, None]
    mean = (rgb * weight).sum(1) / np.maximum(weight.sum(1), 1)
    d = (rgb - mean[:, None]) * weight
    cov = np.einsum('nki,nkj->nij', d, d)
    axis = np.ones((len(rgb), 3), np.float32)
    for _ in range(6):  # (the colours' principal axis, by power iteration)
        axis = np.einsum('nij,nj->ni', cov, axis)
        axis /= np.maximum(np.linalg.norm(axis, axis=1, keepdims=True), 1e-6)
    t = np.einsum('nki,ni->nk', rgb - mean[:, None], axis)
    big = 1e9
    tmin, tmax = np.where(trans, big, t).min(1), np.where(trans, -big, t).max(1)
    tmin, tmax = np.where(tmin == big, 0, tmin), np.where(tmax == -big, 0, tmax)
    to565 = lambda c: ((np.rint(c[..., 0] * 31 / 255).astype(np.int32) << 11) | (np.rint(c[..., 1] * 63 / 255).astype(np.int32) << 5)
                       | np.rint(c[..., 2] * 31 / 255).astype(np.int32))
    c0 = to565(np.clip(mean + axis * tmax[:, None], 0, 255))
    c1 = to565(np.clip(mean + axis * tmin[:, None], 0, 255))
    # (four colours: c0 > c1; three and transparency: c0 <= c1)
    swap = ((~anyt) & (c0 < c1)) | (anyt & (c0 > c1))
    c0, c1 = np.where(swap, c1, c0), np.where(swap, c0, c1)
    p0, p1 = _rgb565(np, c0).astype(np.float32), _rgb565(np, c1).astype(np.float32)
    four = c0 > c1
    palette = np.stack([p0, p1, np.where(four[:, None], (2 * p0 + p1) / 3, (p0 + p1) / 2), np.where(four[:, None], (p0 + 2 * p1) / 3, 0)], 1)
    dist = ((rgb[:, :, None, :] - palette[:, None, :, :]) ** 2).sum(-1)
    dist[:, :, 3] = np.where(four[:, None], dist[:, :, 3], big)
    idx = np.where(trans & ~four[:, None], 3, dist.argmin(2))
    idx = np.where(((c0 == c1) & ~anyt)[:, None], 0, idx)
    word = np.zeros(len(rgb), np.uint32)
    for i in range(16):
        word |= idx[:, i].astype(np.uint32) << (2 * i)
    out = np.zeros((len(rgb), 8), np.uint8)
    out[:, 0], out[:, 1], out[:, 2], out[:, 3] = c0 & 255, c0 >> 8, c1 & 255, c1 >> 8
    for i in range(4):
        out[:, 4 + i] = (word >> (8 * i)) & 255
    return out.tobytes(), bool(anyt.any())


def _box_down(np, px):
    h, w = px.shape[:2]
    p = px[:max(1, h // 2 * 2), :max(1, w // 2 * 2)].astype(np.float32)
    if h >= 2:
        p = (p[0::2] + p[1::2]) / 2
    if w >= 2:
        p = (p[:, 0::2] + p[:, 1::2]) / 2
    return (p + 0.5).astype(np.uint8)


def reduce_texture(t, limit):
    """Its largest side brought to `limit` at most (True when changed): its larger mip levels dropped, else a DXT1 texture
    decoded, halved and encoded again with its mip levels."""
    if max(t.width, t.height) <= limit:
        return False
    drop = 0
    while max(t.width >> drop, t.height >> drop) > limit:
        drop += 1
    if t.levels > drop:
        t.data, t.levels = t.data[drop:], t.levels - drop
        t.width, t.height = max(1, t.width >> drop), max(1, t.height >> drop)
        return True
    if t.compression != 1:
        return False  # (left as it is: no other format is that large in the archives)
    import numpy as np
    px = _dxt1_decode(np, t.data[0], t.width, t.height)
    while max(px.shape[:2]) > limit:
        px = _box_down(np, px)
    levels, alpha, level = [], False, px
    while True:
        data, a = _dxt1_encode(np, level)
        levels.append(data)
        alpha |= a
        if min(level.shape[:2]) <= 4:
            break
        level = _box_down(np, level)
    t.height, t.width = px.shape[:2]
    t.data, t.levels, t.depth, t.compression = levels, len(levels), 16, 1
    t.format, t.alpha = (0x0100 if alpha else 0x0200) | 0x8000, int(alpha)
    return True


# ---------------------------------------------------------------- clumps: the vertices no triangle uses dropped
def _tree(data, s, e):
    out = []
    for kind, a, b, lib in chunks(data, s, e):
        out.append([kind, lib, _tree(data, a, b) if kind in (0x10, 0x1A, 0x0F, 0x03) else None, data[a:b]])
    return out


def _serialize(nodes):
    return b''.join(chunk(k, _serialize(c) if c is not None else raw, lib) for k, lib, c, raw in nodes)


def _version(lib):
    """A chunk's RenderWare version from its library id (3.3.0.2 for Vice City's files)."""
    return ((lib >> 14 & 0x3FF00) + 0x30000) | (lib >> 16 & 0x3F) if lib & 0xFFFF0000 else lib << 8


def _geometry_layout(raw, version):
    """A geometry struct's parts as librw reads it (Geometry::streamRead): its header, surface properties before
    3.4, then per vertex its colours, texture coordinates, triangles, morph targets; (header, offset of the vertex
    arrays, [(array, bytes a vertex)], triangles' offset, morph targets [(sphere, hv, hn, vertices, normals)], end)."""
    fmt, nt, nv, nm = struct.unpack_from('<IIII', raw, 0)
    at = 16 + (12 if version < 0x34000 else 0)
    surface = raw[16:at]
    ntex = (fmt >> 16) & 0xFF or (1 if fmt & 0x04 else (2 if fmt & 0x80 else 0))
    arrays = []
    if fmt & 0x08:
        arrays.append((raw[at:at + 4 * nv], 4))
        at += 4 * nv
    for _ in range(ntex):
        arrays.append((raw[at:at + 8 * nv], 8))
        at += 8 * nv
    tris_at = at
    at += 8 * nt
    morphs = []
    for _ in range(nm):
        sphere, (hv, hn) = raw[at:at + 16], struct.unpack_from('<II', raw, at + 16)
        at += 24
        verts = raw[at:at + 12 * nv] if hv else None
        at += 12 * nv if hv else 0
        norms = raw[at:at + 12 * nv] if hn else None
        at += 12 * nv if hn else 0
        morphs.append((sphere, hv, hn, verts, norms))
    return (fmt, nt, nv, nm), surface, arrays, tris_at, morphs, at


def _compact_geometry(geo):
    st = next(c for c in geo[2] if c[0] == 1)
    ext = next((c for c in geo[2] if c[0] == 3), None)
    # (San Andreas' mesh extension, empty — its flag 0 —, holds nothing per vertex: the spiked bat's two stray vertices,
    # 1e25 m away, dropped despite it — the arsenal frames its picture by every vertex)
    if ext and any(c[0] != 0x50E and not (c[0] == 0x253F2FD and c[3] == bytes(4)) for c in ext[2]):
        return 0  # (another plugin with per-vertex data — skin, night colours —: left as it is)
    bm = next((c for c in ext[2] if c[0] == 0x50E), None) if ext else None
    raw, version = st[3], _version(st[1])
    (fmt, nt, nv, nm), surface, arrays, _, morphs, end = _geometry_layout(raw, version)
    if fmt & 0x01000000 or bm is None or end != len(raw):
        return 0  # (native, without a bin mesh, or not the struct librw reads: left as it is)
    b = bm[3]
    flags, nmesh, _ = struct.unpack_from('<III', b, 0)
    if flags != 0:
        return 0  # (strips: left as they are)
    p, meshes = 12, []
    for _ in range(nmesh):
        n, mat = struct.unpack_from('<II', b, p)
        meshes.append((mat, list(struct.unpack_from(f'<{n}I', b, p + 8))))
        p += 8 + 4 * n
    if any(len(i) % 3 for _, i in meshes):
        return 0
    used = sorted({v for _, idx in meshes for v in idx})
    if not used or len(used) >= nv or used[-1] >= nv:
        return 0
    remap = {old: new for new, old in enumerate(used)}
    pick = lambda blob, size: b''.join(blob[size * v:size * v + size] for v in used)
    # (the struct's triangles made again from the list the game draws: some converters wrote them wrong)
    tris = [(remap[idx[k + 1]], remap[idx[k]], mat, remap[idx[k + 2]]) for mat, idx in meshes for k in range(0, len(idx), 3)]
    out = struct.pack('<IIII', fmt, len(tris), len(used), nm) + surface + b''.join(pick(a, size) for a, size in arrays)
    out += b''.join(struct.pack('<4H', *t) for t in tris)
    for sphere, hv, hn, verts, norms in morphs:
        out += sphere + struct.pack('<II', hv, hn) + (pick(verts, 12) if hv else b'') + (pick(norms, 12) if hn else b'')
    # (read again as librw will: the whole struct, every index within the vertices)
    (_, nt2, nv2, _), _, _, tris_at, _, end = _geometry_layout(out, version)
    tri_ids = struct.unpack_from(f'<{4 * nt2}H', out, tris_at)
    if end != len(out) or nv2 != len(used) or any(tri_ids[4 * i + k] >= nv2 for i in range(nt2) for k in (0, 1, 3)):
        raise SystemExit('a compacted geometry does not read back')
    st[3] = out
    nb = struct.pack('<III', flags, len(meshes), sum(len(i) for _, i in meshes))
    for mat, idx in meshes:
        nb += struct.pack('<II', len(idx), mat) + struct.pack(f'<{len(idx)}I', *[remap[v] for v in idx])
    bm[3] = nb + b[p:]
    return nv - len(used)


def compact_clump(data):
    """The clump without its geometries' unused vertices: (its bytes, the vertices dropped)."""
    tree, dropped = _tree(data, 0, len(data)), 0

    def walk(nodes):
        nonlocal dropped
        for node in nodes:
            if node[0] == 0x0F:
                dropped += _compact_geometry(node)
            elif node[2] is not None:
                walk(node[2])
    walk(tree)
    return _serialize(tree), dropped


# ---------------------------------------------------------------- an icon drawn from the model, in the game's style
def _rwfiles():
    here = os.path.dirname(os.path.abspath(__file__))
    if here not in sys.path:
        sys.path.insert(0, here)
    import rwfiles
    return rwfiles


def _mesh_triangles(geometry):
    """A geometry's triangles as the game draws them (its bin mesh: lists or strips), else its struct's."""
    for e in geometry.find(3):
        for k in e.kids or []:
            if k.type == 0x50E and len(k.data) >= 12:
                strips, nmesh, _ = struct.unpack_from('<III', k.data, 0)
                at, out = 12, []
                for _ in range(nmesh):
                    n, _ = struct.unpack_from('<II', k.data, at)
                    idx = struct.unpack_from(f'<{n}I', k.data, at + 8)
                    at += 8 + 4 * n
                    out += [idx[i:i + 3] for i in (range(n - 2) if strips else range(0, n - 2, 3)) if len(set(idx[i:i + 3])) == 3]
                return out
    return None


def draw_icon(clump, slot, name, lib, size=256):
    """The HUD's icon of a weapon whose pack kept the icon of the weapon its model replaced (the GTA V pack's) or drew
    one in another style (the Soviet pack's sketches), drawn in the game's style (its icons' as HD Weapon Icons redraws
    them for the mods): the model seen from its side — its barrel, the hand's forward X, to the right, its top Z up —, its
    faces shaded flat and coloured from cyan at the top to pink at the bottom, a dark shadow to its lower right, laid
    aslant (a long gun more) over its kind's ground colour (GROUNDS) in a pink rounded frame: a DXT5 texture `name` of
    `size` pixels with its mip levels. The same model gives the same bytes."""
    import numpy as np
    from PIL import Image, ImageDraw
    rw = _rwfiles()
    ground = GROUNDS.get(slot, GROUNDS[9])
    # (the model's faces in the clump's space, its muzzle flash aside)
    d = rw.Dff(clump)
    faces = []
    for a in d.atomics:
        if 'flash' in d.name(a['frame']).lower():
            continue
        vertices = np.array([d.to_clump(a['frame'], v) for v in d.geometry_vertices(a['geometry'])], np.float64)
        tris = _mesh_triangles(d.geometries[a['geometry']])
        if tris is None or not len(vertices):
            continue
        tris = np.array([t for t in tris if max(t) < len(vertices)], np.int64)
        if len(tris):
            faces.append(vertices[tris])
    if not faces:
        raise SystemExit(f'{name}: no face to draw its icon from')
    f = np.concatenate(faces)  # (faces, 3 corners, xyz)
    lo, hi = f.reshape(-1, 3).min(0), f.reshape(-1, 3).max(0)
    # (drawn large, far faces first — the eye on -Y —, each its flat shade, then turned and brought down)
    big = 1200
    scale = big / max(hi[0] - lo[0], hi[2] - lo[2], 1e-6)
    w, h = int((hi[0] - lo[0]) * scale) + 9, int((hi[2] - lo[2]) * scale) + 9
    shade, mask = Image.new('L', (w, h), 0), Image.new('L', (w, h), 0)
    ds, dm = ImageDraw.Draw(shade), ImageDraw.Draw(mask)
    normal = np.cross(f[:, 1] - f[:, 0], f[:, 2] - f[:, 0])
    length = np.linalg.norm(normal, axis=1)
    light = np.array([-0.35, -0.8, 0.5]) / np.linalg.norm([-0.35, -0.8, 0.5])
    lit = 0.62 + 0.38 * np.abs(normal @ light) / np.maximum(length, 1e-12)
    for k in np.argsort(-f[:, :, 1].mean(1), kind='stable'):
        corners = [(4 + (p[0] - lo[0]) * scale, 4 + (hi[2] - p[2]) * scale) for p in f[k]]
        ds.polygon(corners, fill=int(255 * lit[k]))
        dm.polygon(corners, fill=255)
    angle = 36.0 if w > 2.3 * h else 14.0
    shade = shade.rotate(angle, Image.BICUBIC, expand=True)
    mask = mask.rotate(angle, Image.BICUBIC, expand=True)
    box = mask.getbbox()
    shade, mask = shade.crop(box), mask.crop(box)
    room = size * 0.86
    fit = min(room / shade.width, room / shade.height)
    sw, sh = max(1, round(shade.width * fit)), max(1, round(shade.height * fit))
    shade, mask = shade.resize((sw, sh), Image.LANCZOS), mask.resize((sw, sh), Image.LANCZOS)
    # (the ground and the frame)
    icon = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    di = ImageDraw.Draw(icon)
    inset, radius, band = round(size * 0.035), round(size * 0.2), max(2, round(size * 0.05))
    rect = [inset, inset, size - 1 - inset, size - 1 - inset]
    di.rounded_rectangle(rect, radius, fill=ground + (255,))
    di.rounded_rectangle(rect, radius, outline=(232, 150, 236, 255), width=band)
    core = band // 3
    di.rounded_rectangle([r + (core if i < 2 else -core) for i, r in enumerate(rect)], radius - core, outline=(255, 238, 255, 255),
                         width=max(1, band // 3))
    # (the weapon: its shadow, then its colours — cyan, lavender, pink down its height — times its shade)
    left, top = (size - sw) // 2, (size - sh) // 2
    m = np.asarray(mask, np.float64) / 255.0
    t = np.linspace(0.0, 1.0, sh)[:, None, None]
    stops = np.array([[40, 240, 232], [150, 176, 246], [250, 92, 240]], np.float64)
    colour = np.where(t < 0.5, stops[0] + (stops[1] - stops[0]) * (t / 0.5), stops[1] + (stops[2] - stops[1]) * ((t - 0.5) / 0.5))
    rgb = colour * (np.asarray(shade, np.float64)[:, :, None] / 255.0 / np.maximum(m[:, :, None], 1e-6)).clip(0, 1)
    weapon = Image.fromarray(np.dstack([rgb.clip(0, 255), m * 255]).round().astype(np.uint8), 'RGBA')
    shadow = Image.fromarray(np.dstack([np.full((sh, sw, 3), 12.0), m * 200]).round().astype(np.uint8), 'RGBA')
    off = max(1, round(size * 0.028))
    icon.alpha_composite(shadow, (left + off, top + off))
    icon.alpha_composite(weapon, (left, top))
    t = rw.make_texture(name, size, size, icon.tobytes(), lib, mips=True, dxt5=True, mask=name + 'a')
    return Texture(t.raw[12:], lib)


# ---------------------------------------------------------------- the game's data
def weapon_lines(text):
    """weapon.dat's lines by weapon name: their 26 columns."""
    out = {}
    for line in text.splitlines():
        w = line.split()
        if len(w) >= 26 and not w[0].startswith('#') and w[0] != 'ENDWEAPONDATA':
            out[w[0]] = w[:26]
    return out


def ide_anims(text):
    """default.ide's weapon models: their animations' file (the IDE's fourth field)."""
    out, section = {}, None
    for line in text.splitlines():
        line = line.split('#')[0].strip()
        if line in ('weap', 'end'):
            section = line
        elif section == 'weap' and line:
            f = [x.strip() for x in line.split(',')]
            out[f[1].lower()] = f[3]
    return out


def img_write(files, img, directory):
    """A CD image (version 1: its .dir of 32-byte entries, its .img of 2048-byte sectors)."""
    with open(img, 'wb') as data, open(directory, 'wb') as entries:
        at = 0
        for name, blob in files:
            sectors = (len(blob) + SECTOR - 1) // SECTOR
            entries.write(struct.pack('<II', at, sectors) + name.encode('latin-1').ljust(24, b'\0'))
            data.write(blob.ljust(sectors * SECTOR, b'\0'))
            at += sectors


# ---------------------------------------------------------------- the build
def build(spec, src, game):
    """The recipe's `weapons` section built: (the image's files [(name, bytes)], weapons.dat's text, a report a weapon).
    `src.file(ref)`: the bytes of "<source>:<path>" or "game:<path>"."""
    limit, first_type, first_model = spec.get('textureLimit', 256), spec['firstType'], spec['firstModel']
    game_lines = weapon_lines(src.file('game:data/weapon.dat').decode('latin-1'))
    anims = ide_anims(src.file('game:data/default.ide').decode('latin-1'))
    files, lines, report, ids = [], [], [], set()
    for i, w in enumerate(spec['list']):
        wid, model = w['id'], 'o_' + w['id']
        if wid in ids or wid in GAME_IDS or not wid.isalnum() or len(model) > 19:
            raise SystemExit(f'{wid}: an id taken, or not lower-case letters and digits (19 characters at most with o_)')
        ids.add(wid)
        if w['base'] not in GAME_IDS or w.get('sound', w['base']) not in GAME_IDS or w.get('special', 'launcher') not in SPECIALS:
            raise SystemExit(f'{wid}: its base, sound or special is unknown')
        replaced = w['icon'].lower()
        # its weapon.dat line: its template's (the replaced model's weapon, or a line of a pack's own weapon.dat)
        template = w.get('template') or 'game:' + MODEL_WEAPON[replaced]
        if template.startswith('game:'):
            cols = list(game_lines[template[5:]])
        else:
            source, path, name = template.split(':')
            cols = list(weapon_lines(src.file(f'{source}:{path}').decode('cp1251'))[name])
        cols[0] = wid
        for k, v in w.get('figures', {}).items():
            cols[COLUMNS.index(k)] = str(v)
        cols[COLUMNS.index('model')] = model
        if cols[COLUMNS.index('model2')] not in ('-1', '291'):  # (291: the remote grenades' detonator)
            cols[COLUMNS.index('model2')] = '-1'
        if 'slot' in w:
            cols[COLUMNS.index('slot')] = str(w['slot'])
        # its model and dictionary: its icon the texture named after the model it replaced, renamed after its own
        clump, dropped = compact_clump(src.file(w['dff']))
        txd = read_txd(src.file(w['txd']))
        icon = [t for t in txd['textures'] if t.name.lower() == replaced]
        if len(icon) != 1:
            raise SystemExit(f'{wid}: its icon {w["icon"]} not found in {w["txd"]}')
        icon[0].name, icon[0].mask = model, (model + 'a' if icon[0].mask else '')
        if w.get('drawIcon'):  # (a pack's icon not in the game's style: one drawn from the model instead, its kind's ground)
            slot = int(cols[COLUMNS.index('slot')])
            txd['textures'][txd['textures'].index(icon[0])] = draw_icon(clump, slot, model, txd['lib'])
        reduced = sum(reduce_texture(t, limit) for t in txd['textures'])
        dictionary = write_txd(txd)
        files += [(model + '.dff', clump), (model + '.txd', dictionary)]
        # (its animations' file: the block of the group its line plays — a pack's line may play another group than the
        # replaced weapon's, the PPSh-41's the rifle's —, which the streaming loads with the model)
        ifp = ANIM_BLOCKS.get(cols[COLUMNS.index('anim')].lower(), anims.get(replaced, 'null'))
        fields = [f'model={first_model + i}', f'txd={model}', f'ifp={ifp}', 'draw=50', f'base={w["base"]}']
        fields += [f'{k}={w[k]}' for k in ('sound', 'ammo', 'rounds', 'special') if k in w]
        if w.get('extension'):  # (the game or pack it comes from: the arsenal's badge and filter, orthros_cards.h)
            fields.append(f'ext={w["extension"]}')
        if w.get('hidden'):  # (never offered by the arsenal, still a weapon by its type: orthros_weapons.h's WeaponHidden)
            fields.append('hidden=1')
        fields += [f'en={w["name"]["en"].replace(" ", "_")}', f'fr={w["name"]["fr"].replace(" ", "_")}']
        lines.append(f'{first_type + i:<4}' + ' '.join(cols) + '  ' + ' '.join(fields))
        report.append({'type': first_type + i, 'model': model, 'id': wid, 'bytes': len(clump) + len(dictionary),
                       'verticesDropped': dropped, 'texturesReduced': reduced})
    head = ["# Orthros' weapons beyond the game's (src/extras/orthros_weapons.cpp): a line a weapon - its type, the game's",
            "# weapon.dat columns (its model by its name), then its model's definition and its own fields. Written by",
            "# tools/re3/weapons.py: never by hand."]
    return files, '\r\n'.join(head + lines + ['ENDWEAPONDATA']) + '\r\n', report


def add_to_mods(spec, src, write, image_files):
    """The mods' tool's `weapons` section (tools/re3/mods.py, one line in its build: `weapons.add_to_mods(recipe['weapons'],
    src, lambda rel, data: write(out, rel, data, made), image_files)`): the weapons' files added to its image
    `spec['image']` (declared among the recipe's `images`, which writes it and its mods.dat line), weapons.dat written."""
    files, dat, report = build(spec, src, None)
    if spec['image'] not in image_files:
        raise SystemExit(f'weapons: the image {spec["image"]} is not among the recipe\'s images')
    image_files[spec['image']] += files
    write('data/orthros/weapons.dat', dat.encode('utf-8'))
    return report


# ---------------------------------------------------------------- alone (until the mods' tool calls `add_to_mods`)
class Sources:
    """The recipe's archives, checked against their digests and extracted (bsdtar: zip, RAR 4 and 5, 7z; nothing in
    them run); "game:<path>" the game's base folder."""

    def __init__(self, recipe, installers, game, scratch):
        self.recipe, self.installers, self.game, self.scratch, self.extracted = recipe, pathlib.Path(installers), pathlib.Path(game), scratch, {}

    def folder(self, sid):
        if sid not in self.extracted:
            src = self.recipe['sources'][sid]
            archive = self.installers / src['archive']
            if hashlib.sha256(archive.read_bytes()).hexdigest() != src['sha256']:
                raise SystemExit(f'{sid}: {archive} differs from its digest')
            out = self.scratch / sid
            shutil.rmtree(out, ignore_errors=True)
            out.mkdir(parents=True)
            r = subprocess.run(['bsdtar', '-x', '-f', str(archive), '-C', str(out)], capture_output=True, text=True)
            if r.returncode != 0:
                raise SystemExit(f'{sid}: bsdtar failed: {r.stderr.strip()}')
            if any(p.is_file() and p.stat().st_size == 0 for p in out.rglob('*')):
                raise SystemExit(f'{sid}: empty files after extraction')
            self.extracted[sid] = out
        return self.extracted[sid]

    def file(self, ref):
        kind, _, path = ref.partition(':')
        root = self.game if kind == 'game' else self.folder(kind)
        found = [p for p in root.rglob('*') if p.is_file() and fnmatch.fnmatch(str(p.relative_to(root)).lower(), path.lower())]
        if len(found) != 1:
            raise SystemExit(f'{ref}: {len(found)} files')
        return found[0].read_bytes()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['build'])
    parser.add_argument('recipe')
    parser.add_argument('--installers', required=True)
    parser.add_argument('--game', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--scratch', default='/tmp/orthros-scratch/weapons/tool-x')
    args = parser.parse_args()
    recipe = json.loads(pathlib.Path(args.recipe).read_text())
    out = pathlib.Path(args.out)
    if out.exists() and any(out.iterdir()):
        raise SystemExit(f'{out} exists and is not empty')
    spec = recipe['weapons']
    files, dat, report = build(spec, Sources(recipe, args.installers, args.game, pathlib.Path(args.scratch)), args.game)
    files.sort(key=lambda f: f[0].lower())
    image = out / f'models/orthros/{spec["image"]}'
    image.parent.mkdir(parents=True, exist_ok=True)
    img_write(files, image.with_suffix('.img'), image.with_suffix('.dir'))
    (out / 'data/orthros').mkdir(parents=True, exist_ok=True)
    (out / 'data/orthros/weapons.dat').write_bytes(dat.encode('utf-8'))
    (out / 'data/orthros/mods.dat').write_bytes(f'CDIMAGE MODELS\\ORTHROS\\{spec["image"].upper()}.IMG\r\n'.encode('latin-1'))
    (out / 'build.json').write_text(json.dumps({'recipe': pathlib.Path(args.recipe).name, 'weapons': report}, indent=1) + '\n')
    total = sum(f.stat().st_size for f in out.rglob('*') if f.is_file())
    print(f'{len(report)} weapons, {total / 1e6:.1f} MB in {out}')


if __name__ == '__main__':
    sys.exit(main())
