#!/usr/bin/env python3
"""Houses and interiors of Vice City — Orthros Edition (docs/browser-ports.md, "Houses and interiors"): the mods'
places as data the engine reads (orthros_places.h), from the mods' archives as downloaded. A fragment tool of the mods'
recipe (tools/re3/mods.py: tools/re3/mods/places.json names this tool); nothing in the archives is run — their scripts
(CLEO) are read once by hand or with tools/re3/scm.py, their positions written into the recipe.

What it makes, in its scratch folder, for mods.py to merge:
  - data/orthros/places.dat — the places: their doors, save points, signs, blips and counters (orthros_places.h);
  - data/orthros/places.ide, data/orthros/places.ipl, models/orthros/places.col — the rooms the mods built: each
    place's `rooms` (the instances of a mod's IPL files near its points — of the game's models, only the furniture its
    `game` names), their models' definitions (the mod's IDE
    lines, the model numbers made Orthros' own from the recipe's `firstModel`; a model of the game's kept as the game's),
    their collisions taken from the mod's COL files by name, their models and dictionaries into an image (`image`);
  - `replaced`: a mod's file standing for a game file of models/gta3.img (a building made open), a collision archive
    merged entry by entry with the game's when several mods change it (each mod's changed entries — their geometry
    compared, not their bytes — over the game's; two mods changing the same one differently: refused), a data file of
    the game's taken whole (`files`).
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

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rwfiles as rw  # noqa: E402


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


def check(spec, installers):
    for sid, src in spec['sources'].items():
        path = pathlib.Path(installers) / src['archive']
        if not path.is_file():
            raise SystemExit(f'{sid}: {path} missing')
        if sha256(path) != src['sha256']:
            raise SystemExit(f'{sid}: {path} differs from the recipe\'s digest')


class Archive:
    """An archive extracted in scratch — only the paths the recipe reads (`extract` globs; everything by default) —
    with bsdtar, nothing in it run; `password` for a zip that has one, `skip` its entries libarchive cannot read
    (Extended Features' RAR 5 has three: none read here)."""

    def __init__(self, sid, src, installers, scratch):
        self.sid, self.src = sid, src
        self.path = pathlib.Path(installers) / src['archive']
        if sha256(self.path) != src['sha256']:
            raise SystemExit(f'{sid}: {self.path} differs from the recipe\'s digest')
        self.root = pathlib.Path(scratch) / 'x' / sid
        if self.root.exists():
            shutil.rmtree(self.root)
        self.root.mkdir(parents=True)
        cmd = ['bsdtar', '-x', '-f', str(self.path), '-C', str(self.root)]
        if src.get('password'):
            cmd[1:1] = ['--passphrase', src['password']]
        for s in src.get('skip', []):
            cmd += ['--exclude', s]
        cmd += src.get('extract', [])
        r = subprocess.run(cmd, capture_output=True, text=True, stdin=subprocess.DEVNULL)
        if r.returncode != 0:
            raise SystemExit(f'{sid}: bsdtar failed: {r.stderr.strip()[:400]}')
        for inner in src.get('inner', []):  # (an archive in the archive: the Easter egg's)
            path = self.root / inner
            r = subprocess.run(['bsdtar', '-x', '-f', str(path), '-C', str(self.root)] +
                               (['--passphrase', src['password']] if src.get('password') else []),
                               capture_output=True, text=True, stdin=subprocess.DEVNULL)
            if r.returncode != 0:
                raise SystemExit(f'{sid}: {inner}: bsdtar failed: {r.stderr.strip()[:400]}')

    def file(self, rel):
        """A file by its path (case-blind; * and ? its wildcards: one match wanted)."""
        found = self.glob(rel)
        if len(found) != 1:
            raise SystemExit(f'{self.sid}:{rel}: {len(found)} files')
        return found[0]

    def glob(self, rel):
        pattern = rel.lower().replace('\\', '/').replace('[', '[[]')
        return sorted(p for p in self.root.rglob('*') if p.is_file() and fnmatch.fnmatch(str(p.relative_to(self.root)).lower(), pattern))


# ---------------------------------------------------------------- the game's map files
def game_models(game):
    """The game's definitions: {name (lower): number}."""
    out = {}
    for ide in pathlib.Path(game, 'data').rglob('*'):
        if ide.suffix.lower() != '.ide':
            continue
        section = None
        for line in ide.read_bytes().decode('latin-1').splitlines():
            s = re.split(r'#|;|//', line)[0].strip()
            low = s.lower()
            if low in ('objs', 'tobj', 'cars', 'peds', 'weap', 'hier', '2dfx', 'path'):
                section = low
                continue
            if low == 'end':
                section = None
                continue
            f = [x.strip() for x in s.replace(',', ' ').split()]
            if len(f) > 2 and f[0].isdigit():
                out.setdefault(f[1].lower(), int(f[0]))
    return out


def map_lines(text):
    """[(section, fields, line)] of an IDE or IPL file."""
    out, section = [], None
    for line in text.splitlines():
        s = re.split(r'#|;|//', line)[0].strip()
        low = s.lower()
        if low in ('objs', 'tobj', 'inst', 'cull', 'pick', 'path', 'zone', 'occl', 'cars', 'peds', 'weap', 'hier', '2dfx',
                   'mlo', 'enex', 'auzo'):
            section = low
            continue
        if low == 'end':
            section = None
            continue
        f = [x.strip() for x in s.replace(',', ' ').split()]
        if section and f and re.match(r'^-?\d+$', f[0]):
            out.append((section, f, s))
    return out


def instance(f):
    """An IPL inst line's fields: (id, name, area, position, the rest — scale and rotation —)."""
    if len(f) == 13:
        return int(f[0]), f[1], int(f[2]), tuple(map(float, f[3:6])), f[6:]
    return int(f[0]), f[1], 0, tuple(map(float, f[2:5])), f[5:]


def col_shape(raw):
    """A COL1 entry's collision as numbers rounded to 1 cm, its parts in a set order: two tools' bytes of the same
    collision compare equal (the mods' archives are other tools' exports — every entry differs byte for byte)."""
    if raw[:4] != b'COLL':
        return raw[8:]
    d = raw[8:]
    at = 24
    bounds = tuple(round(x, 2) for x in struct.unpack_from('<10f', d, at))
    at += 40
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    spheres = sorted(tuple(round(x, 2) for x in struct.unpack_from('<4f', d, at + 20 * i)) + tuple(d[at + 20 * i + 16:at + 20 * i + 18]) for i in range(n))
    at += 20 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4 + 24 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    boxes = sorted(tuple(round(x, 2) for x in struct.unpack_from('<6f', d, at + 28 * i)) + tuple(d[at + 28 * i + 24:at + 28 * i + 26]) for i in range(n))
    at += 28 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    verts = [tuple(round(x, 2) for x in struct.unpack_from('<3f', d, at + 12 * i)) for i in range(n)]
    at += 12 * n
    n = struct.unpack_from('<I', d, at)[0]
    at += 4
    faces = sorted(tuple(verts[j] for j in struct.unpack_from('<3I', d, at + 16 * i)) + (d[at + 16 * i + 12],) for i in range(n))
    return bounds, spheres, boxes, faces


def heading_from(frm, to):
    """The game's heading (degrees: 0 north, 90 west) of a walk from `frm` to `to`."""
    return round(math.degrees(math.atan2(-(to[0] - frm[0]), to[1] - frm[1])) % 360.0, 1)


# ---------------------------------------------------------------- the recipe's part
def fragment(spec, installers, game_base, out):
    out = pathlib.Path(out)
    scratch = out.parent / (out.name + '-x')
    archives = {sid: Archive(sid, src, installers, scratch) for sid, src in spec['sources'].items()}
    game = game_models(game_base)
    gta3 = rw.ImgReader(pathlib.Path(game_base, 'models/gta3.dir'), pathlib.Path(game_base, 'models/gta3.img'))
    files = {}  # (the scratch folder's files: path -> bytes)
    image = []  # (the image's files: (name, bytes))

    # the mods' definitions: every objs / tobj line of the IDE files the recipe names, by the mod's number
    defs = {}
    for ref in spec.get('ides', []):
        sid, _, rel = ref.partition(':')
        for section, f, line in map_lines(archives[sid].file(rel).read_bytes().decode('latin-1')):
            if section in ('objs', 'tobj'):
                defs.setdefault((sid, int(f[0])), (section, f, ref))
    # the models' files: dff and txd by name in the folders the recipe names
    model_files = {}
    for ref in spec.get('modelFolders', []):
        sid, _, rel = ref.partition(':')
        for p in archives[sid].glob(rel.rstrip('/') + '/*'):
            model_files.setdefault((sid, p.name.lower()), p)
    cols = {}
    for ref in spec.get('cols', []):
        sid, _, rel = ref.partition(':')
        for name, four, raw in rw.col_entries(archives[sid].file(rel).read_bytes()):
            cols.setdefault((sid, name.lower()), raw)

    # each place's rooms: the instances near its points, in its IPL files
    skip = {m.lower() for m in spec.get('skipModels', [])}
    taken, seen = [], set()
    for place in spec['places']:
        for room in place.get('rooms', []):
            sid, _, rel = room['ipl'].partition(':')
            for section, f, line in map_lines(archives[sid].file(rel).read_bytes().decode('latin-1')):
                if section != 'inst':
                    continue
                mid, name, area, pos, rest = instance(f)
                if name.lower() in skip:
                    continue
                # (a model of the game's: only the furniture the room's `game` names — the mod's IPL places the game's
                # street furniture and buildings too, already in the game's own scenes)
                if name.lower() in game and name.lower() not in {g.lower() for g in room.get('game', [])}:
                    continue
                if not any(math.dist(pos, p[:3]) <= p[3] for p in room['near']):
                    continue
                key = (sid, line)
                if key in seen:
                    continue
                seen.add(key)
                taken.append((place['id'], sid, mid, name, area, pos, rest))
    # their models: the game's own by name, else the mod's definition under a number of Orthros' (in order of name)
    numbers, lines = {}, {'objs': [], 'tobj': []}
    mod_models = sorted({(sid, mid, name) for _, sid, mid, name, _, _, _ in taken if name.lower() not in game}, key=lambda m: (m[2].lower(), m[0]))
    n = spec['firstModel']
    for sid, mid, name in mod_models:
        if (sid, mid) not in defs:
            raise SystemExit(f'{name} ({sid} {mid}): no definition in the recipe\'s IDE files')
        section, f, ref = defs[(sid, mid)]
        if f[1].lower() != name.lower():
            raise SystemExit(f'{name}: the IPL names {mid}, the IDE {f[1]}')
        numbers[(sid, mid)] = n
        lines[section].append(', '.join([str(n)] + f[1:]))
        txd = f[2]
        for ext, want in (('.dff', name), ('.txd', txd)):
            p = model_files.get((sid, want.lower() + ext))
            if p is None:
                if ext == '.txd' and gta3.has(want + ext):
                    continue  # (a dictionary of the game's: there already)
                raise SystemExit(f'{name}: no {want}{ext} in the recipe\'s model folders')
            if all(x[0].lower() != (want + ext).lower() for x in image):
                image.append((want + ext, p.read_bytes()))
        raw = cols.get((sid, name.lower()))
        if raw is None:  # (the game's loader reads every building's collision: CFileLoader::LoadObjectInstance)
            raise SystemExit(f'places: {name} has no collision in the recipe\'s COL files')
        else:
            files.setdefault('models/orthros/places.col', bytearray()).extend(raw)
        n += 1
    # (a mod's dictionary shared by many rooms — Extended Features' int_pack, 192 textures —: only the textures the
    # models taken name, the others' left out)
    wanted = {}
    for sid, mid, name in mod_models:
        f = defs[(sid, mid)][1]
        dff = next((d for nm, d in image if nm.lower() == name.lower() + '.dff'), None)
        if dff is not None:
            wanted.setdefault(f[2].lower() + '.txd', set()).update(t.lower() for t in rw.Dff(dff).wanted_textures())
    for i, (nm, data) in enumerate(image):
        keep = wanted.get(nm.lower())
        if keep is None:
            continue
        txd = rw.Txd(data)
        if gta3.has(nm):
            # (a dictionary of the game's name — Extended Features' od_beachstuff —: the game's kept for its own models,
            # the textures the rooms name that it lacks added from the mod's)
            base = rw.Txd(gta3.read(nm))
            have = {t.key for t in base.textures}
            extra = [t for t in txd.textures if t.key in keep and t.key not in have]
            print(f'places: {nm}: the game\'s, with {len(extra)} of the mod\'s textures')
            base.textures += extra
            image[i] = (nm, base.bytes())
            continue
        kept = [t for t in txd.textures if t.key in keep]
        if 0 < len(kept) < len(txd.textures):
            print(f'places: {nm}: {len(kept)} of its {len(txd.textures)} textures named by the rooms\' models')
            txd.textures = kept
            image[i] = (nm, txd.bytes())
    if n > spec['lastModel'] + 1:
        raise SystemExit(f'places: {n - spec["firstModel"]} models, past {spec["lastModel"]}')
    ipl = ['# Orthros\' houses and interiors (tools/re3/places.py): the mods\' rooms, their models\' numbers Orthros\' own', 'inst']
    for place, sid, mid, name, area, pos, rest in taken:
        number = numbers.get((sid, mid), game.get(name.lower()))
        ipl.append(f'{number}, {name}, {area}, {pos[0]:g}, {pos[1]:g}, {pos[2]:g}, ' + ', '.join(rest))
    ipl.append('end')
    files['data/orthros/places.ipl'] = ('\r\n'.join(ipl) + '\r\n').encode('latin-1')

    # files of the game's a mod replaces (open buildings), collision archives merged with the game's
    for r in spec.get('replaced', []):
        if r.get('merge'):
            base = {nm.lower(): raw for nm, _, raw in rw.col_entries(gta3.read(r['name']))}
            order = [nm.lower() for nm, _, _ in rw.col_entries(gta3.read(r['name']))]
            changed = {}
            for ref in r['merge']:
                sid, _, rel = ref.partition(':')
                for nm, _, raw in rw.col_entries(archives[sid].file(rel).read_bytes()):
                    k = nm.lower()
                    if k in base and col_shape(base[k]) == col_shape(raw):
                        continue
                    if k in changed and col_shape(changed[k][1]) != col_shape(raw):
                        raise SystemExit(f'{r["name"]}: {nm} changed by {changed[k][0]} and {ref}')
                    changed[k] = (ref, raw)
                    if k not in order:
                        order.append(k)
            merged = b''.join(changed[k][1] if k in changed else base[k] for k in order)
            image.append((r['name'], merged))
            print(f'places: {r["name"]}: {len(changed)} of {len(order)} collisions the mods\' ({", ".join(sorted(changed))})')
        else:
            sid, _, rel = r['from'].partition(':')
            data = archives[sid].file(rel).read_bytes()
            if r.get('to'):
                files[r['to']] = data
            else:
                image.append((r['name'], data))

    files['data/orthros/places.dat'] = ('\n'.join(places_dat(spec['places'], 'tools/re3/places.py')) + '\n').encode('utf-8')
    ide = []
    for section in ('objs', 'tobj'):
        if lines[section]:
            ide += [section] + lines[section] + ['end']
    files['data/orthros/places.ide'] = ('\r\n'.join(['# Orthros\' houses and interiors (tools/re3/places.py): the mods\' rooms\' models, numbers Orthros\' own'] + ide) + '\r\n').encode('latin-1')

    for rel, data in files.items():
        path = out / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(bytes(data))
    return finish(spec, out, scratch, files, image, taken, mod_models, numbers, n)


def places_dat(places, tool):
    """A places file's lines (orthros_places.h: place, door, save, sale, blip, food) — places.dat's, and the islands'
    (tools/re3/islands.py)."""
    dat = [f'# Orthros\' houses and interiors ({tool}, orthros_places.h). Written by the tool.']
    v = lambda p: f'{p[0]:g} {p[1]:g} {p[2]:g}'
    for place in places:
        p = place
        dat.append(f'place|{p["id"]}|{p["kind"]}|{p["name"]["en"]}|{p["name"]["fr"]}|{p.get("sprite", 19 if p["kind"] == "safehouse" else -1)}|'
                   f'{v(p["at"])}|{p.get("heading", 0):g}|{p.get("price", 0)}|{p.get("extension", "")}')
        doors = p.get('doors', [])
        for d in doors:
            heading = d.get('heading')
            if heading is None:
                # (facing away from the other side's door it arrives by: the door of these doors nearest its arrival)
                back = min((o for o in doors if o is not d and o.get('area', 0) == d.get('toArea', 0)),
                           key=lambda o: math.dist(o['at'], d['to']), default=None)
                heading = heading_from(back['at'], d['to']) if back else 0.0
            dat.append(f'door|{p["id"]}|{v(d["at"])}|{d.get("r", 1.0):g}|{d.get("area", 0)}|{v(d["to"])}|{heading:g}|'
                       f'{d.get("toArea", 0)}|{1 if d.get("inside") else 0}')
        for s in p.get('saves', []):
            dat.append(f'save|{p["id"]}|{v(s["at"])}|{s.get("area", 0)}|{v(s["player"])}|{s.get("heading", 0):g}')
        for s in p.get('sales', []):
            dat.append(f'sale|{p["id"]}|{v(s)}')
        for b in p.get('blips', []):
            dat.append(f'blip|{p["id"]}|{v(b)}|{b[3] if len(b) > 3 else 19}')
        for fd in p.get('foods', []):
            dat.append(f'food|{p["id"]}|{v(fd)}|{fd[3] if len(fd) > 3 else 0}')
    return dat


def finish(spec, out, scratch, files, image, taken, mod_models, numbers, n):
    shutil.rmtree(scratch, ignore_errors=True)
    print(f'places: {len(spec["places"])} places, {len(taken)} instances, {len(mod_models)} models of the mods '
          f'({spec["firstModel"]}-{n - 1}), {len(image)} image files')
    # (a texture the engine cannot show as it is — rwfiles.Texture.problems: Extended Features' merce_home has DXT
    # pictures whose sides are not multiples of 4, which WebGL refuses and which librw's conversion for WebGL, d3d_to_gl3,
    # writes past the level it allocated, over the heap — made again, rwfiles.texture_fixed, as the mods' vehicles' are)
    for i, (nm, data) in enumerate(image):
        if not nm.lower().endswith('.txd'):
            continue
        txd = rw.Txd(rw.txd_for_game(data))
        fixed = [k for k, t in enumerate(txd.textures) if t.problems()]
        for k in fixed:
            t = rw.texture_fixed(txd.textures[k])
            if t is None:
                raise SystemExit(f'places: {nm}: {txd.textures[k].name} cannot be shown and cannot be made again: '
                                 f'{txd.textures[k].problems()}')
            txd.textures[k] = t
        if fixed:
            print(f'places: {nm}: {len(fixed)} of its textures made again (rwfiles.texture_fixed)')
            image[i] = (nm, txd.bytes())
    imgdir = out / 'image'
    imgdir.mkdir(exist_ok=True)
    for name, data in image:
        (imgdir / name).write_bytes(data)
    folder = {'folder': str(out.resolve()), 'tool': 'places',
              'archives': {sid: {'archive': src['archive'], 'sha256': src['sha256'], 'page': src.get('page')} for sid, src in spec['sources'].items()}}
    part = {
        'sources': {'places': folder},
        'files': [{'from': f'places:{rel}', 'to': rel} for rel in sorted(files) if rel != 'data/orthros/places.ide'],
        # (a heavy dictionary lightened as the mods' others are — `txdResize` past `txdResizeOver` bytes: its textures
        # halved down to the size, DXT with mipmaps —: a room seldom shows a texture at more than 512 pixels)
        'images': [{'name': spec['image'], 'files': [dict({'from': f'places:image/{name}'}, **(
            {'resize': spec['txdResize']} if spec.get('txdResize') and name.lower().endswith('.txd') and len(data) > spec.get('txdResizeOver', 1 << 30) else {}))
            for name, data in image]}],
        'ides': ['data/orthros/places.ide'] if mod_models else [],
        'colfiles': ['models/orthros/places.col'] if 'models/orthros/places.col' in files else [],
        'scenes': ['data/orthros/places.ipl'],
        'objects': [],
        'placeModels': [[numbers[(sid, mid)], name] for sid, mid, name in mod_models],
    }
    # (the IDE itself: a file of the version, read by mods.dat's IDE line)
    part['files'].append({'from': 'places:data/orthros/places.ide', 'to': 'data/orthros/places.ide'})
    if spec.get('extensions'):
        part['extensions'] = spec['extensions']
    return part
