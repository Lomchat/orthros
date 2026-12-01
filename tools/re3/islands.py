#!/usr/bin/env python3
"""The islands of Vice City — Orthros Edition (docs/browser-ports.md, "The islands"): Extended Features' new lands —
Oleta, Brooks Town, the Everglades, Gun Cay and the Leaf Links estate — made a part of the city, alive, from the mod's
archive as downloaded. A fragment tool of the mods' recipe (tools/re3/mods.py: tools/re3/mods/islands.json names it);
nothing in the archive is run.

What it makes, in its scratch folder, for mods.py to merge:
  - data/orthros/islands.ide — the islands' models' definitions, numbered from the recipe's `firstModel` (their LODs'
    distances made ones the streaming takes: `lodDistance`);
  - data/orthros/islands.ipl — their instances (a SCENE of mods.dat: loaded once the game's level is) and the islands'
    traffic's, boats' and pedestrians' paths (its `path` section: made by tools/re3/islands_paths.py from the islands'
    roads and walks, read in the models' textures and the collisions' surfaces);
  - the image's files: the models, their dictionaries (lightened as the places' are), one collision file an island
    (streamed by the game as its own, CColStore: nothing read at the start), the game's files the mod changed (Leaf
    Links' land where the estate's bridge lands), the radar's tiles the islands are on (tools/re3/islands_map.py);
  - models/fronten2.txd — the pause menu's map, the game's pictures with the islands, its extent grown to them;
  - data/orthros/islands.dat — the islands' zones (their names on the screen, the population of a game's zone), the
    joins of their paths to the city's (the engine adds the city's side: the game's paths.ipl untouched, its nodes'
    order and the saves too), the game's boats' nodes their land now covers (switched off) and the pause menu map's
    extent (orthros_zones.h); data/orthros/places-islands.dat — their safe houses (orthros_places.h).
Usage (by mods.py): fragment(spec, installers, game base, scratch folder) -> the recipe's part.
"""
import fnmatch
import hashlib
import json
import math
import os
import pathlib
import re
import shutil
import struct
import subprocess
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rwfiles as rw  # noqa: E402
import places  # noqa: E402


def sha256(path):
    return places.sha256(path)


def check(spec, installers):
    places.check(spec, installers)


# ---------------------------------------------------------------- the archive
def rar5_crcs(path):
    """{name: (size, CRC32)} of a RAR 5 archive's files, from its headers (an SFX's too: from its signature on)."""
    data = pathlib.Path(path).read_bytes()
    at = data.find(b'Rar!\x1a\x07\x01\x00')
    if at < 0:
        return {}
    at += 8

    def vint(p):
        v = s = 0
        while True:
            c = data[p]
            p += 1
            v |= (c & 0x7f) << s
            s += 7
            if not c & 0x80:
                return v, p
    out = {}
    while at < len(data):
        size, p = vint(at + 4)
        start = p
        kind, p = vint(p)
        flags, p = vint(p)
        extra = dsize = 0
        if flags & 1:
            extra, p = vint(p)
        if flags & 2:
            dsize, p = vint(p)
        if kind == 2:  # (a file's header)
            fflags, p = vint(p)
            usize, p = vint(p)
            _, p = vint(p)
            if fflags & 2:
                p += 4
            crc = None
            if fflags & 4:
                crc = struct.unpack_from('<I', data, p)[0]
                p += 4
            _, p = vint(p)
            _, p = vint(p)
            nlen, p = vint(p)
            out[data[p:p + nlen].decode('utf-8', 'replace')] = (usize, crc)
        if kind == 5:  # (the end)
            break
        at = start + size + dsize
    return out


class Archive:
    """The archive's paths the recipe reads (`extract`), with bsdtar — nothing in it run —, each file checked against the
    CRC32 the archive's own headers record. `recover`: files libarchive reports a broken block in while their bytes are
    right (Extended Features' golf_newland_walls.dff, "Block checksum error", which stops the extraction after it): taken
    alone, kept when their CRC32 is the archive's — the "unreadable wall" is whole."""

    def __init__(self, sid, src, installers, scratch):
        self.sid, self.src = sid, src
        self.path = pathlib.Path(installers) / src['archive']
        if sha256(self.path) != src['sha256']:
            raise SystemExit(f'{sid}: {self.path} differs from the recipe\'s digest')
        self.root = pathlib.Path(scratch) / 'x' / sid
        if self.root.exists():
            shutil.rmtree(self.root)
        self.root.mkdir(parents=True)
        recover = src.get('recover', [])
        cmd = ['bsdtar', '-x', '-f', str(self.path), '-C', str(self.root)]
        for s in src.get('skip', []) + recover:
            cmd += ['--exclude', s]
        r = subprocess.run(cmd + src.get('extract', []), capture_output=True, text=True, stdin=subprocess.DEVNULL)
        if r.returncode != 0:
            raise SystemExit(f'{sid}: bsdtar failed: {r.stderr.strip()[:400]}')
        for f in recover:
            subprocess.run(['bsdtar', '-x', '-f', str(self.path), '-C', str(self.root), f], capture_output=True,
                           stdin=subprocess.DEVNULL)
        crcs = rar5_crcs(self.path)
        if crcs:
            for p in self.root.rglob('*'):
                if not p.is_file():
                    continue
                rel = str(p.relative_to(self.root))
                want = crcs.get(rel)
                if want is None:
                    raise SystemExit(f'{sid}: {rel} not in the archive\'s headers')
                data = p.read_bytes()
                if len(data) != want[0] or (want[1] is not None and zlib.crc32(data) != want[1]):
                    raise SystemExit(f'{sid}: {rel} differs from the archive\'s record (its size or CRC32)')
            for f in recover:
                if not (self.root / f).is_file():
                    raise SystemExit(f'{sid}: {f} could not be recovered')

    def file(self, rel):
        found = self.glob(rel)
        if len(found) != 1:
            raise SystemExit(f'{self.sid}:{rel}: {len(found)} files')
        return found[0]

    def glob(self, rel):
        pattern = rel.lower().replace('\\', '/').replace('[', '[[]')
        return sorted(p for p in self.root.rglob('*') if p.is_file() and fnmatch.fnmatch(str(p.relative_to(self.root)).lower(), pattern))


# ---------------------------------------------------------------- the map's files
def ide_lines(text):
    """[(section, fields)] of an IDE file: objs, tobj and 2dfx lines."""
    out, section = [], None
    for line in text.splitlines():
        s = re.split(r'#|;|//', line)[0].strip()
        low = s.lower()
        if low in ('objs', 'tobj', 'path', '2dfx', 'cars', 'peds', 'hier', 'weap'):
            section = low
            continue
        if low == 'end':
            section = None
            continue
        f = [x.strip() for x in s.split(',')]
        if section and f and re.match(r'^-?\d+$', f[0]):
            out.append((section, f))
    return out


def ipl_instances(text):
    """[{id, name, area, pos, rest (scale, rotation: as written), rot (x, y, z, w)}] of an IPL's inst section."""
    out = []
    for section, f, line in places.map_lines(text):
        if section != 'inst':
            continue
        mid, name, area, pos, rest = places.instance(f)
        out.append({'id': mid, 'name': name, 'area': area, 'pos': pos, 'rest': rest,
                    'rot': tuple(float(x) for x in rest[3:7])})
    return out


def rotation(q):
    """The game's rotation of an instance (CFileLoader::LoadObjectInstance: RwMatrixRotate about the IPL's axis by
    -2 acos(w) — the quaternion's conjugate) as a 3 x 3 matrix (world = R v + position)."""
    x, y, z, w = -q[0], -q[1], -q[2], q[3]
    n = math.sqrt(x * x + y * y + z * z + w * w) or 1.0
    x, y, z, w = x / n, y / n, z / n, w / n
    return ((1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)),
            (2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)),
            (2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)))


def col_with_surfaces(raw, remap):
    """A COL1 entry with its faces', spheres' and boxes' surfaces past the game's table (SURFACE_CONCRETE_BEACH, 34)
    made the recipe's (`surfaces`: a mod's ported from San Andreas' numbering)."""
    if raw[:4] != b'COLL' or not remap:
        return raw
    d = bytearray(raw)
    at = 8 + 24 + 40
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    for i in range(n):
        s = d[at + 20 * i + 16]
        d[at + 20 * i + 16] = remap.get(s, s)
    at += 20 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 24 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    for i in range(n):
        s = d[at + 28 * i + 24]
        d[at + 28 * i + 24] = remap.get(s, s)
    at += 28 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 12 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    for i in range(n):
        s = d[at + 16 * i + 12]
        d[at + 16 * i + 12] = remap.get(s, s)
    return bytes(d)


def col_surfaces(raw):
    """The surfaces a COL1 entry uses."""
    if raw[:4] != b'COLL':
        return set()
    d = raw
    out = set()
    at = 8 + 24 + 40
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    out |= {d[at + 20 * i + 16] for i in range(n)}
    at += 20 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 24 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    out |= {d[at + 28 * i + 24] for i in range(n)}
    at += 28 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 12 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    out |= {d[at + 16 * i + 12] for i in range(n)}
    return out


MAX_SURFACE = 34  # (SurfaceTable.h: SURFACE_CONCRETE_BEACH, the game's last)


def boxes_of(cells, cell, x0, y0):
    """Axis-aligned boxes covering a set of grid cells ({(i, j)}: cell (i, j) spans x0 + i*cell..., y0 + j*cell...): each
    row's runs, rows of the same run merged."""
    runs = {}
    for j in sorted({c[1] for c in cells}):
        row = sorted(i for i, jj in cells if jj == j)
        start = prev = None
        for i in row + [None]:
            if i is not None and prev is not None and i == prev + 1:
                prev = i
                continue
            if start is not None:
                runs.setdefault((start, prev), []).append(j)
            start = prev = i
    out = []
    for (a, b), rows in sorted(runs.items()):
        rows.sort()
        s = p = rows[0]
        for j in rows[1:] + [None]:
            if j is not None and j == p + 1:
                p = j
                continue
            out.append((x0 + a * cell, y0 + s * cell, x0 + (b + 1) * cell, y0 + (p + 1) * cell))
            if j is not None:
                s = p = j
    return out


# ---------------------------------------------------------------- the models' geometry
def dff_meshes(data):
    """[(vertices (n, 3), triangles (m, 3), material of each (m,), texture names, frame name)] of a map model's atomics
    in its own space (the game resets their frames), the triangles and their materials from the BinMesh — what the
    engine draws: Extended Features' ground models' triangle lists give every triangle the first material —, else the
    triangle list."""
    import numpy as np
    d = rw.Dff(data)
    out = []
    for a in d.atomics:
        gi = a['geometry']
        lay = d.layout(gi)
        if lay['native'] or not lay['targets'] or lay['targets'][0][1] is None:
            continue
        st = d.geometries[gi].kids[0].data
        n = lay['vertices']
        v = np.frombuffer(st, np.float32, n * 3, lay['targets'][0][1]).reshape(-1, 3).astype(np.float64)
        tris = mats = None
        for e in d.geometries[gi].find(3):
            for k in e.kids or []:
                if k.type == 0x50E and len(k.data) >= 12:
                    flags, nmesh, _ = struct.unpack_from('<III', k.data, 0)
                    o, T, M = 12, [], []
                    for _ in range(nmesh):
                        cnt, mat = struct.unpack_from('<II', k.data, o)
                        o += 8
                        idx = np.frombuffer(k.data, np.uint32, cnt, o).astype(np.int64)
                        o += 4 * cnt
                        if flags & 1:
                            t = np.stack([idx[:-2], idx[1:-1], idx[2:]], 1) if cnt >= 3 else np.zeros((0, 3), np.int64)
                            t = t[(t[:, 0] != t[:, 1]) & (t[:, 1] != t[:, 2]) & (t[:, 0] != t[:, 2])]
                        else:
                            t = idx[:cnt // 3 * 3].reshape(-1, 3)
                        T.append(t)
                        M.append(np.full(len(t), mat, np.int64))
                    if T:
                        tris, mats = np.concatenate(T), np.concatenate(M)
        if tris is None and lay['tris'] is not None:
            t = np.frombuffer(st, np.uint16, lay['triangles'] * 4, lay['tris']).reshape(-1, 4)
            tris, mats = t[:, [1, 0, 3]].astype(np.int64), t[:, 2].astype(np.int64)
        if tris is None or len(tris) == 0:
            continue
        tris = tris[(tris < n).all(1)]
        out.append((v, tris, mats, [m['texture'] for m in d.geometry_materials(gi)], d.name(a['frame'])))
    return out


def col_mesh(raw):
    """A COL1 entry's faces: (vertices (n, 3), faces (m, 3), surface of each (m,))."""
    import numpy as np
    d = raw[8:]
    at = 24 + 40
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 20 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 24 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 28 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    v = np.frombuffer(d, np.float32, n * 3, at).reshape(-1, 3).astype(np.float64)
    at += 12 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    f = np.frombuffer(d, np.uint8, n * 16, at).reshape(-1, 16)
    faces = f[:, :12].copy().view(np.uint32).reshape(-1, 3).astype(np.int64)
    ok = (faces < len(v)).all(1)
    return v, faces[ok], f[ok, 12].copy()


def placed(verts, inst):
    import numpy as np
    return verts @ np.array(rotation(inst['rot'])).T + np.array(inst['pos'])


# ---------------------------------------------------------------- the recipe's part
def fragment(spec, installers, game_base, out):
    import numpy as np
    import islands_paths as P
    import islands_map
    out = pathlib.Path(out)
    scratch = out.parent / (out.name + '-x')
    archives = {sid: Archive(sid, src, installers, scratch) for sid, src in spec['sources'].items()}
    game = places.game_models(game_base)
    gta3 = rw.ImgReader(pathlib.Path(game_base, 'models/gta3.dir'), pathlib.Path(game_base, 'models/gta3.img'))
    files, image = {}, []

    def ref(r):
        sid, _, rel = r.partition(':')
        return archives[sid], rel

    # ---- the mod's definitions (objs, tobj, 2dfx), instances, models' files and collisions
    defs, effects = {}, []
    for r in spec['ides']:
        a, rel = ref(r)
        for section, f in ide_lines(a.file(rel).read_bytes().decode('latin-1')):
            if section in ('objs', 'tobj'):
                if int(f[0]) in defs:
                    raise SystemExit(f'islands: model {f[0]} defined twice ({r})')
                defs[int(f[0])] = (section, f, r)
            elif section == '2dfx':
                effects.append(f)
    insts = []
    for r in spec['ipls']:
        a, rel = ref(r)
        insts += [dict(i, ipl=r) for i in ipl_instances(a.file(rel).read_bytes().decode('latin-1'))]
    model_files = {}
    for r in spec['modelFolders']:
        a, rel = ref(r)
        for p in a.glob(rel.rstrip('/') + '/*'):
            model_files.setdefault(p.name.lower(), p)
    cols = {}
    for r in spec['cols']:
        a, rel = ref(r)
        for name, four, raw in rw.col_entries(a.file(rel).read_bytes()):
            cols.setdefault(name.lower(), raw)

    # ---- numbers: the mod's models Orthros' own from firstModel, in the order of the mod's numbers
    skip = {m.lower() for m in spec.get('skipModels', [])}
    numbers, kept = {}, []
    n = spec['firstModel']
    for mid in sorted(defs):
        section, f, r = defs[mid]
        name = f[1]
        if name.lower() in skip:
            continue
        if name.lower() in game:
            raise SystemExit(f'islands: {name} ({mid}) is a model of the game\'s')
        numbers[mid] = n
        kept.append(mid)
        n += 1
    if n > spec['lastModel'] + 1:
        raise SystemExit(f'islands: {n - spec["firstModel"]} models, past {spec["lastModel"]}')
    # every instance: of a mod's model (by its number, as the game reads an IPL) or of the game's (by its name)
    scene, missing = [], {}
    for i in insts:
        if i['id'] in defs:
            section, f, r = defs[i['id']]
            if f[1].lower() in skip:
                continue
            if f[1].lower() != i['name'].lower():
                # (the IPL's name is not read by the game — its number is —: Extended Features' grass is "grspt" there,
                # "grspt2" in its IDE)
                missing.setdefault(f'{i["name"]} named {f[1]} by its definition', 0)
            scene.append(dict(i, number=numbers[i['id']], model=f[1]))
        elif i['name'].lower() in game:
            scene.append(dict(i, number=game[i['name'].lower()], model=i['name']))
        else:
            missing[i['name']] = missing.get(i['name'], 0) + 1
    for k in missing:
        print(f'islands: {k}' + (f': {missing[k]} instances of no model, left out' if missing[k] else ''))

    # ---- each instance's island (its box; `sky`: above it), each mod model's collision file: its instances' island
    def island_of(i):
        x, y, z = i['pos']
        if z > spec.get('skyAbove', 1e9):
            return spec.get('skyIsland')
        for isl in spec['islands']:
            if isl.get('sky'):
                continue
            for b in isl['boxes']:
                if b[0] <= x <= b[2] and b[1] <= y <= b[3]:
                    return isl['id']
        return None
    where = {}
    for i in scene:
        isl = island_of(i)
        if isl is None:
            raise SystemExit(f'islands: {i["model"]} at {i["pos"]} is on no island of the recipe')
        i['island'] = isl
        if i['id'] in defs:
            where.setdefault(i['id'], {}).setdefault(isl, 0)
            where[i['id']][isl] += 1

    # ---- the IDE: definitions renumbered, the LODs' distances within `lodDistance` (streamed as the game's big
    # buildings are — CEntity::SetupBigBuilding: past 2,000 m a LOD is loaded at the start and kept), 2dfx renumbered
    lines = {'objs': [], 'tobj': []}
    lod_capped = 0
    for mid in kept:
        section, f, r = defs[mid]
        f = list(f)
        meshes = int(f[3])
        for k in range(4, 4 + meshes):
            d = float(f[k])
            if d > 300 and d > spec['lodDistance']:
                f[k] = f'{spec["lodDistance"]:g}'
                lod_capped += 1
        lines[section].append(', '.join([str(numbers[mid])] + f[1:]))
    fx = [', '.join([str(numbers[int(f[0])])] + f[1:]) for f in effects if int(f[0]) in numbers]
    ide = ['# Orthros\' islands (tools/re3/islands.py): Extended Features\' new lands, their models\' numbers Orthros\' own']
    for section in ('objs', 'tobj'):
        if lines[section]:
            ide += [section] + lines[section] + ['end']
    if fx:
        ide += ['2dfx'] + fx + ['end']
    files['data/orthros/islands.ide'] = ('\r\n'.join(ide) + '\r\n').encode('latin-1')

    # ---- the models and dictionaries into the image; each dictionary cut to the textures the islands' models name
    used_models = sorted({defs[i['id']][1][1] for i in scene if i['id'] in defs}, key=str.lower)
    txd_of = {defs[mid][1][1].lower(): defs[mid][1][2] for mid in kept}
    wanted = {}
    for name in used_models:
        p = model_files.get(name.lower() + '.dff')
        if p is None:
            raise SystemExit(f'islands: no {name}.dff in the recipe\'s model folders')
        data = p.read_bytes()
        image.append((name + '.dff', data))
        wanted.setdefault(txd_of[name.lower()].lower(), set()).update(t.lower() for t in rw.Dff(data).wanted_textures())
    for txd, names in sorted(wanted.items()):
        p = model_files.get(txd + '.txd')
        if p is None:
            if gta3.has(txd + '.txd'):
                continue  # (a dictionary of the game's)
            raise SystemExit(f'islands: no {txd}.txd in the recipe\'s model folders')
        t = rw.Txd(p.read_bytes())
        if gta3.has(txd + '.txd'):
            # (a dictionary of the game's name: the game's kept for its own models, the textures the islands' models
            # name that it lacks added from the mod's)
            base = rw.Txd(gta3.read(txd + '.txd'))
            have = {x.key for x in base.textures}
            base.textures += [x for x in t.textures if x.key in names and x.key not in have]
            image.append((p.name, base.bytes()))
            continue
        keep = [x for x in t.textures if x.key in names]
        if 0 < len(keep) < len(t.textures):
            t.textures = keep
        image.append((p.name, t.bytes()))
    # (textures the engine cannot show as they are: made again, as the places' are)
    for k, (nm, data) in enumerate(image):
        if not nm.lower().endswith('.txd'):
            continue
        txd = rw.Txd(rw.txd_for_game(data))
        fixed = [j for j, t in enumerate(txd.textures) if t.problems()]
        for j in fixed:
            t = rw.texture_fixed(txd.textures[j])
            if t is None:
                raise SystemExit(f'islands: {nm}: {txd.textures[j].name} cannot be shown: {txd.textures[j].problems()}')
            txd.textures[j] = t
        if fixed:
            print(f'islands: {nm}: {len(fixed)} textures made again (rwfiles.texture_fixed)')
            image[k] = (nm, txd.bytes())

    # ---- the collisions: a file an island, streamed (CColStore: loaded when the player is on it), the surfaces past
    # the game's made the recipe's
    remap = {int(k): v for k, v in spec.get('surfaces', {}).items()}
    by_island = {}
    for mid in kept:
        name = defs[mid][1][1]
        raw = cols.get(name.lower())
        if mid not in where:
            continue
        if raw is None:
            if name.lower() not in {m.lower() for m in spec.get('noCollision', [])}:
                raise SystemExit(f'islands: {name} has no collision in the recipe\'s COL files')
            continue
        isl = max(where[mid], key=where[mid].get)
        if len(where[mid]) > 1:
            print(f'islands: {name} on {sorted(where[mid])}: its collision with {isl}\'s')
        bad = {s for s in col_surfaces(raw) if s > MAX_SURFACE and s not in remap}
        if bad:
            raise SystemExit(f'islands: {name}: surfaces {sorted(bad)} past the game\'s, not in the recipe\'s `surfaces`')
        by_island.setdefault(isl, bytearray()).extend(col_with_surfaces(raw, remap))
    for isl, data in sorted(by_island.items()):
        image.append((f'{spec["colPrefix"]}{isl}.col', bytes(data)))

    # ---- the game's files the mod changed (Leaf Links' land where the estate's bridge lands)
    for r in spec.get('replaced', []):
        if r.get('merge'):
            base = {nm.lower(): raw for nm, _, raw in rw.col_entries(gta3.read(r['name']))}
            order = [nm.lower() for nm, _, _ in rw.col_entries(gta3.read(r['name']))]
            changed = {}
            for m in r['merge']:
                a, rel = ref(m)
                for nm, _, raw in rw.col_entries(a.file(rel).read_bytes()):
                    k = nm.lower()
                    if k in base and places.col_shape(base[k]) == places.col_shape(raw):
                        continue
                    if k not in base:
                        continue  # (the mod's own models' collisions: in the islands' files)
                    changed[k] = raw
            merged = b''.join(changed.get(k, base[k]) for k in order)
            image.append((r['name'], merged))
            print(f'islands: {r["name"]}: {len(changed)} of {len(order)} collisions the mod\'s ({", ".join(sorted(changed))})')
        elif r.get('txd'):
            a, rel = ref(r['txd'])
            mod = rw.Txd(a.file(rel).read_bytes())
            base = rw.Txd(gta3.read(r['name']))
            have = {x.key for x in base.textures}
            extra = [x for x in mod.textures if x.key not in have]
            base.textures += extra
            image.append((r['name'], base.bytes()))
            print(f'islands: {r["name"]}: the game\'s with {len(extra)} of the mod\'s textures')
        else:
            a, rel = ref(r['from'])
            image.append((r['name'], a.file(rel).read_bytes()))

    # ---- the scene
    ipl = ['# Orthros\' islands (tools/re3/islands.py): Extended Features\' new lands', 'inst']
    for i in scene:
        p = i['pos']
        ipl.append(f'{i["number"]}, {i["model"]}, {i["area"]}, {p[0]:g}, {p[1]:g}, {p[2]:g}, ' + ', '.join(i['rest']))
    ipl.append('end')

    # ---- the ground as the paths and the map see it
    ground = build_ground(spec, scene, defs, model_files, cols, remap, P, game_base)
    if os.environ.get('ORTHROS_ISLANDS_GROUND'):  # (the grids kept, for working on the paths alone)
        import pickle
        pickle.dump(ground, open(os.environ['ORTHROS_ISLANDS_GROUND'], 'wb'))
    paths_lines, joins, disabled, report = make_paths(spec, ground, game_base, P, scratch)
    ipl += ['path'] + paths_lines + ['end']
    files['data/orthros/islands.ipl'] = ('\r\n'.join(ipl) + '\r\n').encode('latin-1')
    if os.environ.get('ORTHROS_ISLANDS_PICTURES'):
        debug_pictures(ground, os.environ['ORTHROS_ISLANDS_PICTURES'])

    # ---- zones, places, texts, map
    zones = ['# Orthros\' islands (tools/re3/islands.py, orthros_zones.h): zone|key|x0 y0 z0|x1 y1 z1|game info zone']
    texts = []
    for isl in spec['islands']:
        if not isl.get('zone'):
            continue
        for b in land_boxes(ground, isl, spec):
            zones.append(f'zone|{isl["zone"]}|{b[0]:g} {b[1]:g} -100|{b[2]:g} {b[3]:g} 300|{isl["like"]}')
        texts.append([isl['zone'], isl['name']['en'], isl['name']['fr']])
    # (the joins to the city: the game's node's external, added by the engine where it pairs the external nodes —
    # CPathFind::PreparePathDataForType —; the island's is in its group)
    # (the game's boats' nodes on the islands or by their shores: disabled, again after a save is loaded)
    for d in disabled:
        zones.append(f'disable|boat|{d[0]:g} {d[1]:g} {d[2]:g}')
    for j in joins:
        m, c = j['mid'], j['city']
        zones.append(f'join|{j["kind"]}|{m[0]:g} {m[1]:g} {m[2]:g}|{c[0]:g} {c[1]:g} {c[2]:g}|{j["lanes"][0]} {j["lanes"][1]}|{j["speed"]}')
    map_files = islands_map.make(spec, ground, game_base, gta3)
    image += map_files.get('image', [])
    for rel, data in map_files.get('files', {}).items():
        files[rel] = data
    if map_files.get('menuExtent'):
        e = map_files['menuExtent']
        zones.append(f'menumap|{e[0]:.3f} {e[1]:.3f}|{e[2]:.3f} {e[3]:.3f}')
        report['menuMap'] = [round(v, 3) for v in e]
    files['data/orthros/islands.dat'] = ('\n'.join(zones) + '\n').encode('utf-8')
    if spec.get('places'):
        files['data/orthros/places-islands.dat'] = ('\n'.join(places.places_dat(spec['places'], 'tools/re3/islands.py')) + '\n').encode('utf-8')

    for rel, data in files.items():
        path = out / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(bytes(data))
    imgdir = out / 'image'
    imgdir.mkdir(exist_ok=True)
    for name, data in image:
        (imgdir / name).write_bytes(data)
    (out / 'report.json').write_text(json.dumps(report, indent=1) + '\n')
    shutil.rmtree(scratch, ignore_errors=True)
    print(f'islands: {len(scene)} instances, {len(kept)} models of the mod ({spec["firstModel"]}-{n - 1}, '
          f'{lod_capped} LOD distances within {spec["lodDistance"]:g} m), {len(image)} image files; paths: {report["summary"]}')
    folder = {'folder': str(out.resolve()), 'tool': 'islands',
              'archives': {sid: {'archive': src['archive'], 'sha256': src['sha256'], 'page': src.get('page')} for sid, src in spec['sources'].items()}}
    part = {
        'sources': {'islands': folder},
        'files': [{'from': f'islands:{rel}', 'to': rel} for rel in sorted(files)],
        'images': [{'name': spec['image'], 'files': [dict({'from': f'islands:image/{name}'}, **(
            {'resize': spec['txdResize']} if spec.get('txdResize') and name.lower().endswith('.txd') and len(data) > spec.get('txdResizeOver', 1 << 30)
            and not name.lower().startswith('radar') else {})) for name, data in image]}],
        'ides': ['data/orthros/islands.ide'],
        'scenes': ['data/orthros/islands.ipl'],
        'objects': [],
        'placeModels': [[numbers[mid], defs[mid][1][1]] for mid in kept],
        'texts': texts,
        'placeFiles': ['data/orthros/places-islands.dat'] if spec.get('places') else [],
        'zoneFiles': ['data/orthros/islands.dat'],
    }
    if spec.get('extensions'):
        part['extensions'] = spec['extensions']
    return part


# ---------------------------------------------------------------- the ground (islands_paths' grids, an island each)
def build_ground(spec, scene, defs, model_files, cols, remap, P, game_base=None):
    """{island id: {cls: Raster of the models' ground — each cell its topmost ground triangle's class (the recipe's
    `textures`) —, col: Raster of the collisions' faces facing up — their surfaces —, top: Raster of every model's
    topmost triangle (roofs, trees: the map's buildings), island}} at `paths.res` metres a cell. The LODs are left out
    (the models they stand for are there), and every atomic but a model's nearest ("_l0" or none)."""
    import numpy as np
    classes = {t.lower(): P.CLASSES.index(c) for c, ts in spec['textures'].items() for t in ts}
    res = spec['paths']['res']
    gta3 = rw.ImgReader(pathlib.Path(game_base, 'models/gta3.dir'), pathlib.Path(game_base, 'models/gta3.img')) if game_base else None
    game_cols = {}
    if gta3:
        for name, _, _ in gta3.entries:
            if name.lower().endswith('.col'):
                for nm, four, raw in rw.col_entries(gta3.read(name)):
                    game_cols.setdefault(nm.lower(), raw)
    meshes, colm = {}, {}
    game_scene = game_instances(game_base) if game_base else []
    out = {}
    for isl in spec['islands']:
        if isl.get('sky'):
            continue
        b = isl['boxes']
        m = spec['paths'].get('margin', 0)  # (around the boxes: the water a boats' ring goes in)
        x0, y0 = max(-2000, min(x[0] for x in b) - m), max(-2000, min(x[1] for x in b) - m)
        x1, y1 = min(2000, max(x[2] for x in b) + m), min(2000, max(x[3] for x in b) + m)
        r_cls, r_col, r_top = P.Raster(x0, y0, x1, y1, res), P.Raster(x0, y0, x1, y1, res), P.Raster(x0, y0, x1, y1, res)
        # (the game's own land there — its instances' collisions facing up, above the sea —: what the boats keep from)
        r_game = P.Raster(x0, y0, x1, y1, res)
        for gi in game_scene:
            gx, gy = gi['pos'][0], gi['pos'][1]
            if gi['area'] or not (x0 - 400 < gx < x1 + 400 and y0 - 400 < gy < y1 + 400):
                continue
            gm = gi['name'].lower()
            if gm not in colm:
                raw = game_cols.get(gm)
                colm[gm] = col_mesh(raw) if raw and raw[:4] == b'COLL' else None
            if colm[gm] is not None:
                v, f, s_ = colm[gm]
                t = placed(v, gi)[f]
                up = P.facing_up(t)
                r_game.add(t[up], s_[up].astype(np.int32))
        for i in scene:
            if i['island'] != isl['id'] or i['model'].lower().startswith('lod'):
                continue
            m = i['model'].lower()
            if m not in meshes:
                p = model_files.get(m + '.dff') if i['id'] in defs else None
                data = p.read_bytes() if p else (gta3.read(m + '.dff') if gta3 and gta3.has(m + '.dff') else None)
                meshes[m] = dff_meshes(data) if data else []
            for v, tris, mats, names, frame in meshes[m]:
                if re.search(r'_l[1-9]$', frame.lower()):
                    continue
                t = placed(v, i)[tris]
                code = np.array([classes.get(nm.lower(), 0) for nm in names] + [0])
                c = code[np.minimum(mats, len(names))]
                r_top.add(t, c)
                up = P.facing_up(t) & (c > 0)
                r_cls.add(t[up], c[up])
            if m not in colm:
                raw = cols.get(m) if i['id'] in defs else game_cols.get(m)
                colm[m] = col_mesh(col_with_surfaces(raw, remap)) if raw and raw[:4] == b'COLL' else None
            if colm[m] is not None:
                v, f, s = colm[m]
                t = placed(v, i)[f]
                up = P.facing_up(t)
                r_col.add(t[up], s[up].astype(np.int32))
        out[isl['id']] = {'cls': r_cls, 'col': r_col, 'top': r_top, 'game': r_game, 'island': isl}
    return out


def game_instances(game_base):
    """The game's level's instances (gta_vc.dat's IPL files): [{name, area, pos, rot}]."""
    root = pathlib.Path(game_base)
    files = {str(p.relative_to(root)).lower().replace('\\', '/'): p for p in root.rglob('*') if p.is_file()}
    out = []
    for line in (root / 'data/gta_vc.dat').read_text('latin-1').splitlines():
        if line.upper().startswith('IPL '):
            p = files.get(line[4:].strip().lower().replace('\\', '/'))
            if p:
                out += ipl_instances(p.read_text('latin-1'))
    return out


def land_boxes(ground, isl, spec):
    """An island's zone: boxes over its land (cells of `zoneCell` metres more than a third of which are its ground
    above the sea), on the grid of those cells."""
    import numpy as np
    g = ground[isl['id']]
    r = g['cls']
    land = (r.v > 0) & (r.z > 6.0) | (g['col'].z > 6.0)
    cell = spec.get('zoneCell', 32)
    k = max(1, int(round(cell / r.res)))
    cells = set()
    for j in range(0, r.ny, k):
        for i in range(0, r.nx, k):
            if land[j:j + k, i:i + k].mean() > 1 / 3:
                cells.add((i // k, (r.ny - j - 1) // k))
    # (row 0 the southern one: y from y0 — the grid's rows go down from y1)
    boxes = boxes_of(cells, k * r.res, r.x0, r.y1 - (r.ny // k + (1 if r.ny % k else 0)) * k * r.res)
    return [(max(b[0], r.x0), max(b[1], r.y0), min(b[2], r.x1), min(b[3], r.y1)) for b in boxes]


# ---------------------------------------------------------------- the paths (islands_paths)
def make_paths(spec, ground, game_base, P, scratch):
    """The islands' path groups (their IPL's `path` section), the game's paths.ipl with the joins, a report."""
    import numpy as np
    ps = spec['paths']
    text = pathlib.Path(game_base, 'data/maps/paths.ipl').read_bytes().decode('latin-1')
    ggroups = P.game_paths(text)
    gnodes = {k: P.game_nodes(ggroups, k) for k in ('car', 'ped')}
    gpos = {k: np.array([n[0] for n in v]) for k, v in gnodes.items()}
    gboat, glinks = P.game_graph(ggroups, 'boat')
    gboat = np.array(gboat)
    disabled, boats = set(), {}
    boat_groups = []
    car_groups, ped_groups = [], []
    report = {'islands': {}}
    joins = []
    for isl in spec['islands']:
        if isl.get('sky'):
            continue
        g = ground[isl['id']]
        cls, col = g['cls'], g['col']
        r = cls
        res = r.res
        h = np.where(cls.v > 0, cls.z, col.z)
        h = np.where(np.isfinite(h), h, 0.0).astype(np.float32)
        drive = ((cls.v == P.ROAD) | (cls.v == P.TRACK) | ((col.v == P.SURFACE_TARMAC) & np.isfinite(col.z))) & (h > P.WATER_Z)
        drive = P.erode(P.dilate(drive, 1), 1)
        drive = P.dilate(P.erode(drive, 1), 1)
        lab, sizes = P.components(drive)
        drive &= (sizes >= ps['minRoad'] / (res * res))[lab]
        info = {}
        car = P.Graph()
        if drive.any() and not isl.get('noCars'):
            dt = P.distance(drive, int(20 / res))
            track = (cls.v == P.TRACK)

            def car_attrs(x, y, j, i):
                half = dt[j, i] * res
                lanes = 2 if half * 2 >= ps['twoLanes'] else 1
                return {'lanes': (lanes, lanes), 'speed': 0 if track[j, i] else 1, 'half': half}
            car = P.lines_to_graph(r, drive, h, ps['carStep'], ps['spur'], car_attrs, ps.get('minLine', 0))
            car.merge_close(ps['merge'])
        # walks: the sidewalks (walkable cells near a road) and the walk-class cells
        walkable = np.isin(cls.v, [P.WALK, P.GRASS, P.SAND, P.GROUND]) & (np.abs(col.z - cls.z) < 1.5) & (cls.z > P.WATER_Z + 0.2)
        walkable &= ~(col.z > cls.z + 2.0)
        side = int(round(ps['sidewalk'] / res))
        near = P.dilate(drive, side) & ~P.dilate(drive, 1)
        walk = walkable & (near | (cls.v == P.WALK))
        if isl.get('trails'):
            dry = walkable & np.isin(cls.v, [P.GRASS, P.SAND, P.GROUND, P.WALK])
            walk |= P.erode(dry, int(round(isl['trails'] / res))) & ~P.erode(dry, int(round(isl['trails'] / res)) + 2)
        walk = P.dilate(P.erode(walk, 1), 1) if ps.get('openWalk') else walk
        lab, sizes = P.components(walk)
        walk &= (sizes >= ps['minWalk'] / (res * res))[lab]
        ped = P.lines_to_graph(r, walk, cls.z.astype(np.float32), ps['pedStep'], ps['spur'], lambda x, y, j, i: {'width': ps['pedWidth']}, ps.get('minLine', 0))
        ped.merge_close(ps['merge'])
        # crossings: across the road between the two sides, every crossEvery metres of road
        crossings = 0
        if len(car.nodes) and len(ped.nodes):
            pp = np.array([n['pos'] for n in ped.nodes])
            done = []
            for a, b, _ in sorted(car.links):
                pa, pb = np.array(car.nodes[a]['pos']), np.array(car.nodes[b]['pos'])
                mid = (pa + pb) / 2
                if any(np.linalg.norm(mid[:2] - d) < ps['crossEvery'] for d in done):
                    continue
                d = pb[:2] - pa[:2]
                ln = np.linalg.norm(d)
                if ln < 1:
                    continue
                nrm = np.array([-d[1], d[0]]) / ln
                rel = pp[:, :2] - mid[:2]
                along = rel @ (d / ln)
                across = rel @ nrm
                reach = car.nodes[a].get('half', 5) + ps['sidewalk'] + 2
                ok = (np.abs(along) < 6) & (np.abs(pp[:, 2] - mid[2]) < 3)
                left = np.where(ok & (across > 1) & (across < reach))[0]
                right = np.where(ok & (across < -1) & (across > -reach))[0]
                if len(left) and len(right):
                    la = left[np.argmin(np.abs(along[left]))]
                    rb = right[np.argmin(np.abs(along[right]))]
                    ped.link(int(la), int(rb), cross=True)
                    crossings += 1
                    done.append(mid[:2])
        # the city: an end of the island's graphs near a node of the game's
        first = {'car': {}, 'ped': {}}
        for kind, gr in (('car', car), ('ped', ped)):
            if not len(gr.nodes) or not len(gpos[kind]):
                continue
            nb = gr.neighbours()
            reach = isl.get('joinCar', ps['joinCar']) if kind == 'car' else isl.get('joinPed', ps['joinPed'])
            for k, node in enumerate(gr.nodes):
                if len(nb[k]) != 1:
                    continue
                p = np.array(node['pos'])
                d = np.linalg.norm(gpos[kind][:, :2] - p[:2], axis=1)
                d[np.abs(gpos[kind][:, 2] - p[2]) > 5] = np.inf
                best = int(np.argmin(d))
                if d[best] > reach:
                    continue
                gp = np.array(gnodes[kind][best][0])
                mid = (p + gp) / 2
                lanes = node.get('lanes', (1, 1)) if kind == 'car' else (1, 1)
                joins.append({'island': isl['id'], 'kind': kind, 'mid': [round(float(c), 3) for c in mid],
                              'city': [round(float(c), 3) for c in gp], 'lanes': list(lanes), 'speed': node.get('speed', 1),
                              'metres': round(float(d[best]), 1)})
                first[kind].setdefault(k, []).append((tuple(mid), node))
                g.setdefault('joins', []).append((tuple(p), tuple(gp)))
        # boats: a ring offshore — the island's land and the game's kept `boatNear` to `boatFar` metres away —; the game's
        # boats' nodes now on the island or by its shore (within `boatClear`) disabled (their routes joined to the ring below)
        if not isl.get('noBoats'):
            island_land = ((cls.v > 0) & (cls.z > P.WATER_Z)) | (np.isfinite(col.z) & (col.z > P.WATER_Z))
            game_land = np.isfinite(g['game'].z) & (g['game'].z > P.WATER_Z)
            boat = P.boat_ring(r, island_land, island_land | game_land, ps['boatNear'], ps['boatFar'], ps['boatStep'], ps['spur'] * 4)
            boat.merge_close(ps['merge'])
            boats[isl['id']] = boat
            g['boat'] = boat
            clear = P.dilate(island_land, int(round(ps['boatClear'] / res)))
            for k, bp in enumerate(gboat):
                j, i = r.cell(bp[0], bp[1])
                if 0 <= j < r.ny and 0 <= i < r.nx and clear[j, i]:
                    disabled.add(k)
        cg = P.to_groups(car, 'car', first['car']) if len(car.nodes) else []
        pg = P.to_groups(ped, 'ped', first['ped']) if len(ped.nodes) else []
        car_groups += cg
        ped_groups += pg
        info = {'carNodes': len(car.nodes), 'carLinks': len(car.links), 'carGroups': len(cg),
                'pedNodes': len(ped.nodes), 'pedLinks': len(ped.links), 'pedGroups': len(pg), 'crossings': crossings,
                'roadKm': round(sum(np.linalg.norm(np.subtract(car.nodes[a]['pos'], car.nodes[b]['pos'])) for a, b, _ in car.links) / 1000, 2),
                'walkKm': round(sum(np.linalg.norm(np.subtract(ped.nodes[a]['pos'], ped.nodes[b]['pos'])) for a, b, _ in ped.links) / 1000, 2)}
        report['islands'][isl['id']] = info
        g['car'], g['ped'], g['drive'], g['walk'] = car, ped, drive, walk
    # (the game's boats' routes the islands cut: each node left that was linked to a disabled one joined to the nearest
    # ring within `joinBoat` metres — a way round the island)
    firstb = {k: {} for k in boats}
    for k in sorted(range(len(gboat)), key=lambda k: tuple(gboat[k])):
        if k in disabled or not (glinks.get(k, set()) & disabled):
            continue
        best = None
        for isl, bg in boats.items():
            if not bg.nodes:
                continue
            bp = np.array([n['pos'] for n in bg.nodes])
            d = np.linalg.norm(bp[:, :2] - gboat[k][:2], axis=1)
            n = int(np.argmin(d))
            if d[n] <= ps['joinBoat'] and (best is None or d[n] < best[2]):
                best = (isl, n, float(d[n]))
        if best is None:
            continue
        isl, n, dist = best
        node = boats[isl].nodes[n]
        mid = (np.array(node['pos']) + gboat[k]) / 2
        mid[2] = P.WATER_Z
        joins.append({'island': isl, 'kind': 'boat', 'mid': [round(float(c), 3) for c in mid], 'city': [round(float(c), 3) for c in gboat[k]],
                      'lanes': [1, 1], 'speed': 1, 'metres': round(dist, 1)})
        firstb[isl].setdefault(n, []).append((tuple(mid), node))
        ground[isl].setdefault('joins', []).append((node['pos'], tuple(gboat[k])))
    for isl, bg in boats.items():
        if bg.nodes:
            bgroups = P.to_groups(bg, 'boat', firstb[isl])
            boat_groups += bgroups
            report['islands'][isl].update({'boatNodes': len(bg.nodes), 'boatGroups': len(bgroups),
                                           'boatKm': round(sum(np.linalg.norm(np.subtract(bg.nodes[a]['pos'], bg.nodes[b]['pos'])) for a, b, _ in bg.links) / 1000, 2)})
    report['disabledBoatNodes'] = [[round(float(c), 1) for c in gboat[k]] for k in sorted(disabled)]
    # (the engine's pairing of the external nodes simulated on what was made: each with the one it was made for)
    for kind, groups in (('car', car_groups), ('ped', ped_groups), ('boat', boat_groups)):
        problems = P.pairing_problems(groups, [j['mid'] for j in joins if j['kind'] == kind], P.game_externals(ggroups, kind))
        if kind == 'car':  # (the boats' are the cars' type in the engine: one pairing)
            problems += P.pairing_problems(car_groups + boat_groups, [j['mid'] for j in joins if j['kind'] in ('car', 'boat')],
                                           P.game_externals(ggroups, 'car') + P.game_externals(ggroups, 'boat'))
        if problems:
            raise SystemExit(f'paths: {kind} groups: ' + '; '.join(problems[:8]) + (f' (and {len(problems) - 8} more)' if len(problems) > 8 else ''))
    out = P.write_groups(car_groups, 'car') + P.write_groups(boat_groups, 'boat') + P.write_groups(ped_groups, 'ped')
    report['joins'] = joins
    nodes = sum(i['carNodes'] + i['pedNodes'] for i in report['islands'].values())
    report['summary'] = (f'{sum(i["carNodes"] for i in report["islands"].values())} car nodes, '
                         f'{sum(i["pedNodes"] for i in report["islands"].values())} pedestrian nodes in '
                         f'{len(car_groups)} + {len(ped_groups)} groups, {len(joins)} joins to the city')
    report['groups'] = {'car': len(car_groups), 'ped': len(ped_groups), 'boat': len(boat_groups)}
    report['disabled'] = sorted(disabled)
    report['nodes'] = nodes
    return out, joins, [tuple(gboat[k]) for k in sorted(disabled)], report


def debug_pictures(ground, folder):
    """Pictures of each island's paths (ORTHROS_ISLANDS_PICTURES=<folder>): its ground's kinds, its roads (dark), its
    walks (light), its car paths (red, their nodes' lanes: two each way thick) and pedestrians' (blue, crossings
    yellow), its joins to the city (magenta)."""
    import numpy as np
    from PIL import Image, ImageDraw
    import islands_map
    import islands_paths as P
    folder = pathlib.Path(folder)
    folder.mkdir(parents=True, exist_ok=True)
    for isl, g in ground.items():
        r = g['cls']
        kinds = islands_map.cell_kinds(g, P)
        img = np.zeros((r.ny, r.nx, 3), np.uint8)
        img[:] = (147, 202, 255)
        for k, c in islands_map.COLOURS.items():
            img[kinds == k] = c
        img[kinds == islands_map.ROAD] = (90, 90, 90)
        img[g['walk']] = (235, 235, 170)
        scale = 2 if r.nx * r.ny < 4_000_000 else 1
        im = Image.fromarray(img).resize((r.nx * scale, r.ny * scale), Image.NEAREST)
        d = ImageDraw.Draw(im)

        def at(p):
            return ((p[0] - r.x0) / r.res * scale, (r.y1 - p[1]) / r.res * scale)
        for gr, colour in ((g['ped'], (0, 60, 255)), (g['car'], (230, 0, 0)), (g.get('boat') or P.Graph(), (0, 200, 200))):
            for a, b, cross in gr.links:
                w = 3 if gr is g['car'] and gr.nodes[a].get('lanes', (1, 1))[0] > 1 else 1
                d.line([at(gr.nodes[a]['pos']), at(gr.nodes[b]['pos'])], fill=(255, 220, 0) if cross else colour, width=w + scale - 1)
            for n in gr.nodes:
                x, y = at(n['pos'])
                d.rectangle([x - 1, y - 1, x + 1, y + 1], fill=colour)
        for j in g.get('joins', []):
            d.line([at(j[0]), at(j[1])], fill=(255, 0, 255), width=3)
        im.save(folder / f'paths-{isl}.png')
