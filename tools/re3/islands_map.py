#!/usr/bin/env python3
"""The islands on the game's own map (docs/browser-ports.md, "The islands"), in its style: the radar's tiles and the
pause menu's map (which the teleport's and the inventory's maps are) are the game's pictures, the islands painted on
them from above, from their geometry, in the game's own colours — the sea's untouched, the roads black, the buildings
white, the paved ground grey, the grass green, the sand pale yellow. Used by tools/re3/islands.py.

  - the radar: each of its 8 x 8 tiles (radar00 - radar63, 500 m a side, 128 pixels: DXT1) an island is on, painted:
    only the 4 x 4 blocks with a changed pixel encoded again — every other block keeps the game's bytes;
  - the pause menu's map: fronten2.txd's 3 x 3 pictures (mapTop01 - mapBot03) cover the world from x -2220 to 1377 and
    y 1667 down to -1908 — Oleta, Gun Cay and the Everglades' south are past it: the picture grown to the recipe's
    `menuMap` (its pixels the game's, at their own scale and place, the sea beyond transparent as the game's), the
    islands painted, cut again in 3 x 3 (DXT5); its extent written in islands.dat for the engine (orthros_zones.h: the
    menu's transform, CRadar::TransformRadarPointToScreenSpace, follows it).
A pixel is an island's when half the ground under it is: then a road if a third of it is road, a building if 40 % is
under a roof (a collision's face 2.5 m above the ground), else its ground's most common kind.
"""
import struct

import numpy as np

import rwfiles as rw

ROAD, BUILDING, PAVED, SAND, GRASS = 1, 2, 3, 4, 5
# (the game's radar's own colours: the most common exact colours of its tiles)
COLOURS = {ROAD: (0, 0, 0), BUILDING: (255, 255, 255), PAVED: (205, 206, 205), SAND: (255, 255, 205), GRASS: (24, 133, 74)}
RADAR_PX = 500.0 / 128
MENU_OLD = (-2220.15, 1666.8, 1376.9, -1907.8)  # (the game's menu map: left, top, right, bottom — CRadar's MENU_MAP_*)


def cell_kinds(g, P):
    """Each cell of an island's grid: 0 (not its ground) or the kind it is painted."""
    cls, col = g['cls'], g['col']
    base = np.where(cls.v > 0, cls.z, 6.0)
    land = ((cls.v > 0) & (cls.z > P.WATER_Z)) | (np.isfinite(col.z) & (col.z > P.WATER_Z))
    out = np.zeros(cls.v.shape, np.uint8)
    out[land & np.isin(cls.v, [P.GRASS, P.TRACK, P.ROAD])] = GRASS
    out[land & np.isin(cls.v, [P.WALK, P.GROUND])] = PAVED
    out[land & (cls.v == 0)] = PAVED
    out[land & (cls.v == P.SAND)] = SAND
    out[land & np.isfinite(col.z) & (col.z > base + 2.5)] = BUILDING
    out[g['drive']] = ROAD
    return out


def paint(ground, P, x0, y1, size, w, h):
    """An image of w x h pixels of `size` metres from (x0, y1) (its top left): (kind of each pixel or 0)."""
    counts = np.zeros((6, h * w), np.int64)
    for g in ground.values():
        if 'kinds' not in g:
            g['kinds'] = cell_kinds(g, P)
            r = g['cls']
            jj, ii = np.nonzero(np.ones_like(g['kinds'], bool))
            g['cellxy'] = (r.x0 + (ii + 0.5) * r.res, r.y1 - (jj + 0.5) * r.res)
        kinds = g['kinds']
        x, y = g['cellxy']
        if x.max() < x0 or x.min() > x0 + w * size or y.min() > y1 or y.max() < y1 - h * size:
            continue
        pi = np.floor((x - x0) / size).astype(np.int64)
        pj = np.floor((y1 - y) / size).astype(np.int64)
        ok = (pi >= 0) & (pi < w) & (pj >= 0) & (pj < h)
        idx = (pj * w + pi)[ok]
        k = kinds.ravel()[ok]
        for c in range(6):
            counts[c] += np.bincount(idx[k == c], minlength=h * w)
    total = counts.sum(0)
    land = total - counts[0]
    out = np.zeros(h * w, np.uint8)
    some = (total > 0) & (land * 2 >= total)
    road = some & (counts[ROAD] * 3 >= total)
    building = some & ~road & (counts[BUILDING] * 10 >= total * 4)
    rest = some & ~road & ~building
    most = np.argmax(counts[[PAVED, SAND, GRASS]], axis=0)
    out[rest] = np.array([PAVED, SAND, GRASS], np.uint8)[most[rest]]
    out[road] = ROAD
    out[building] = BUILDING
    out = out.reshape(h, w)
    # (every road drawn along its cars' path as the game draws its roads — a black line, 12 m wide, two lanes each way
    # 16 m —: a narrow road, a bridge's lane, would else be lost in its pixels)
    from PIL import Image, ImageDraw
    lines = Image.new('L', (w, h), 0)
    draw = ImageDraw.Draw(lines)
    for g in ground.values():
        car = g.get('car')
        if car is None:
            continue
        for a, b, _ in car.links:
            pa, pb = car.nodes[a]['pos'], car.nodes[b]['pos']
            metres = 16.0 if car.nodes[a].get('lanes', (1, 1))[0] > 1 else 12.0
            draw.line([((pa[0] - x0) / size, (y1 - pa[1]) / size), ((pb[0] - x0) / size, (y1 - pb[1]) / size)],
                      fill=255, width=max(2, int(round(metres / size))))
    out[np.asarray(lines) > 0] = ROAD
    return out


def level0(t):
    """A D3D8 DXT texture's first level: (offset of its data in t.raw, its size)."""
    s = t.struct[0]
    at = s + 88
    size, = struct.unpack_from('<I', t.raw, at)
    return at + 4, size


def radar_tiles(ground, P, gta3):
    """[(radarNN.txd, bytes)] of the tiles an island is on."""
    out = []
    for n in range(64):
        row, colm = divmod(n, 8)
        x0, y1 = -2000.0 + colm * 500, 2000.0 - row * 500
        kinds = paint(ground, P, x0, y1, RADAR_PX, 128, 128)
        if not kinds.any():
            continue
        name = f'radar{n:02d}.txd'
        txd = rw.Txd(gta3.read(name))
        t = txd.textures[0]
        if t.compression != 'DXT1' or t.width != 128 or t.height != 128:
            raise SystemExit(f'islands: {name}: {t.describe()}, not the 128 x 128 DXT1 tile the painting expects')
        px = np.frombuffer(bytes(rw.texture_rgba(t)), np.uint8).reshape(128, 128, 4).copy()
        for k, c in COLOURS.items():
            px[kinds == k, :3] = c
            px[kinds == k, 3] = 255
        new = rw.dxt1_encode(128, 128, px.tobytes())
        at, size = level0(t)
        raw = bytearray(t.raw)
        changed = 0
        for b in range(size // 8):
            by, bx = divmod(b, 32)
            if kinds[by * 4:by * 4 + 4, bx * 4:bx * 4 + 4].any():
                raw[at + 8 * b:at + 8 * b + 8] = new[8 * b:8 * b + 8]
                changed += 1
        txd.textures[0] = rw.Texture(bytes(raw))
        out.append((name, txd.bytes()))
        print(f'islands: {name}: {changed} of its {size // 8} blocks painted')
    return out


def menu_map(ground, P, fronten2, extent):
    """fronten2.txd with its 3 x 3 map pictures grown to `extent` (left, top, right, bottom: at the game's scale —
    whole pixels added) and the islands painted; and the extent they then cover exactly."""
    txd = rw.Txd(fronten2)
    names = [f'map{row}{c + 1:02d}' for row in ('Top', 'Mid', 'Bot') for c in range(3)]
    full = np.zeros((768, 768, 4), np.uint8)
    for k, nm in enumerate(names):
        t = txd.get(nm)
        r, c = divmod(k, 3)
        full[r * 256:(r + 1) * 256, c * 256:(c + 1) * 256] = np.frombuffer(bytes(rw.texture_rgba(t)), np.uint8).reshape(256, 256, 4)
    sx = (MENU_OLD[2] - MENU_OLD[0]) / 768  # (metres a pixel, across and down)
    sy = (MENU_OLD[1] - MENU_OLD[3]) / 768
    left = int(np.ceil((MENU_OLD[0] - extent[0]) / sx - 1e-6))
    top = int(np.ceil((extent[1] - MENU_OLD[1]) / sy - 1e-6))
    right = int(np.ceil((extent[2] - MENU_OLD[2]) / sx - 1e-6))
    bottom = int(np.ceil((MENU_OLD[3] - extent[3]) / sy - 1e-6))
    side = max(768 + max(left, 0) + max(right, 0), 768 + max(top, 0) + max(bottom, 0))
    side = (side + 11) // 12 * 12  # (three pictures, each a multiple of 4)
    ox, oy = max(left, 0), max(top, 0)
    canvas = np.zeros((side, side, 4), np.uint8)
    canvas[oy:oy + 768, ox:ox + 768] = full
    x0, y1 = MENU_OLD[0] - ox * sx, MENU_OLD[1] + oy * sy
    covered = (x0, y1, x0 + side * sx, y1 - side * sy)
    # (the islands painted on a grid of the menu's pixels: across and down their sizes differ — the game's map is
    # slightly stretched —, painted at the finer and sampled)
    kinds_fine = paint(ground, P, x0, y1, min(sx, sy), int(np.ceil(side * sx / min(sx, sy))), int(np.ceil(side * sy / min(sx, sy))))
    jj = np.minimum((np.arange(side) * sy / min(sx, sy)).astype(int), kinds_fine.shape[0] - 1)
    ii = np.minimum((np.arange(side) * sx / min(sx, sy)).astype(int), kinds_fine.shape[1] - 1)
    kinds = kinds_fine[jj][:, ii]
    for k, c in COLOURS.items():
        canvas[kinds == k, :3] = c
        canvas[kinds == k, 3] = 255
    tile = side // 3
    for k, nm in enumerate(names):
        r, c = divmod(k, 3)
        px = canvas[r * tile:(r + 1) * tile, c * tile:(c + 1) * tile].copy()
        old = txd.get(nm)
        txd.put(rw.make_texture(old.name, tile, tile, px.tobytes(), txd.lib, mips=False, dxt5=True))
    print(f'islands: the menu map: {side} x {side} pixels ({tile} a picture), x {covered[0]:.1f} to {covered[2]:.1f}, '
          f'y {covered[1]:.1f} to {covered[3]:.1f}')
    return txd.bytes(), covered, canvas


def make(spec, ground, game_base, gta3):
    import pathlib
    import islands_paths as P
    out = {'image': radar_tiles(ground, P, gta3), 'files': {}}
    if spec.get('menuMap'):
        data, covered, canvas = menu_map(ground, P, pathlib.Path(game_base, 'models/fronten2.txd').read_bytes(), spec['menuMap']['extent'])
        out['files']['models/fronten2.txd'] = data
        out['menuExtent'] = covered
        out['menuCanvas'] = canvas
    return out
