#!/usr/bin/env python3
"""Orthros' mods for an re3 port, built from the archives as downloaded (docs/browser-ports.md, "Mods of Orthros'
Edition"): a recipe (tools/re3/mods/<name>.json) says which file of which archive goes where; this tool checks each
archive against its receipt, extracts it in a scratch folder (bsdtar: zip, RAR 4 and 5, 7z — nothing in it run),
merges what must be merged (texture dictionaries texture by texture, the game's data files), writes the mods' CD images
(version 1: an .img and its .dir) and Orthros' own data files (data/orthros/: mods.dat, vehicles.ide, text.dat,
vehicles.dat), and lays the result in a new folder, ready to be copied into the version folder. The same archives and
recipe give the same bytes.

Usage:
  python3 -I tools/re3/mods.py build <recipe> --installers <dir> --game <base dir> --engine <release dir> --out <new dir>
                                     [--include <fragment>]...      (fragments besides the recipe's own include list)
  python3 -I tools/re3/mods.py check <recipe> --installers <dir> [--game <base dir>]  (the archives against their receipts;
      the added models' numbers, names and dictionaries — never twice, never the game's: build checks them too —; the
      added vehicles' kinds, notes and extensions against what they are — with --game, the tools' fragments' too)
  python3 -I tools/re3/mods.py img-list <file.img>                       (a CD image's directory)

A recipe (JSON):
  include   [file]: recipes beside this one (a pack each: tools/re3/mods/special-vehicles.json, more-cars.json…) merged
            into it — their sources, images (one of the same name: its files added), vehicles' kinds (one of the same
            id once) and added ones, lists (files, txds, texdictions…) —, in order. A fragment with a "tool" is that
            tool's spec (tools/re3/<tool>.py): its `fragment` makes the files in a scratch folder (a {folder} source)
            and returns the part merged.
  sources   {id: {archive (relative to --installers), sha256, page, author}}: the downloaded archives; or {folder}: a
            folder a fragment's tool made, its files as they are.
            A file is named "<source>:<path in the archive>" (* and ? its wildcards, case-blind; brackets are the names'
            own), "game:<path>"
            (the game's base folder), "game-img:<name>" (a file of the game's models/gta3.img), "engine:<path>" (the
            engine release's gamefiles/).
  files     [{from, to}]: files copied as they are (to: a path of the version folder).
  txds      [{out, base, take: [{from, textures: [names] | "*"}], drop: [names], replaces}]: a texture dictionary built
            from a base and textures taken from others (a texture of the same name replaced in place, else added);
            `replaces`: a game file it stands for (mods.dat REPLACE: the engine's own dictionaries, laid over the
            version's).
  images    [{name, files: [{from, as}]}]: the mods' CD images (models/orthros/<name>.img), in mods.dat's order;
            `as` renames a file (one file only).
  vehicles  {kinds: [[id, tab en, tab fr, heading en, heading fr]], added: [vehicle]}: vehicles added with model
            numbers of their own, each {model, id, image, dff, txd, col: {from, name}, ide, handling, carcols, name:
            {en, fr}, kind, extension, sound, notes, txdResize} — `ide` the cars line's fields after the model and
            dictionary names, `handling` its handling.cfg line(s) (its name first; its own, else none: the IDE names
            one of the game's), `carcols` its colours ("c1,c2 c1,c2..."), `txdResize` its dictionary lightened; `kind`
            what it is (one of the garage's kinds, KINDS below: never the pack it comes from), `extension` the pack or
            game it comes from (an id of `extensions`). Written: vehicles.ide, the collisions
            (models/orthros/vehicles.col), handling.cfg and carcols.dat (the game's with the added lines), text.dat,
            vehicles.dat. `kinds` only for a kind the garage lacks (a tab of its own after the garage's).
  extensions [[id, badge en, badge fr, name en, name fr]]: the packs and games the added items come from (the grids'
            badges and "Extension" filter, orthros_cards.h), in the filter's order: data/orthros/extensions.dat. An
            item without one is the game's own.
  data      {handling: <file>, carcols: <file>}: the bases of those two (the game's by default).
  texdictions [path]: texture dictionaries the game loads into its generic one (mods.dat TEXDICTION: their textures
            found by any model whose own dictionary lacks them — the other games' shared vehicle textures).
  objects   [{ide, lines, modelFiles}]: simple objects added (Vice Extended's tuning parts and wheels: vext-tuning.json),
            their IDE (`ide`, its "objs" section's `lines`: "id, model, txd, meshes, distances..., flags"), then their
            model files loaded at the start (`modelFiles`: paths of the version folder written by `files`; mods.dat
            MODELFILE: a file's atomics given to the objects of their names; their textures: texdictions above).
  weapons   tools/re3/weapons.py's section (Orthros' added weapons: weapons.add_to_mods), when there.
  skins     [{model, image, dff, txd, category, gender, name: {en, fr}, extension}]: skins added (special models —
            no IDE entry —, worn by name: Tommy's outfits, characters), into their image and data/orthros/skins.dat
            (the dressing's list: orthros_mods.h). An image's file entry with an `extension` (the HD pedestrians'):
            each model it lays over a game's skin of that name told so in skins.dat ("extension|model|id").
  menuMap   {radar, base, out, size}: the pause menu's map (fronten2.txd's 3 x 3 tiles) made again from the radar's
            64 tiles ("radar%02d"), its world's extent the menu's.
A txds entry may go into an image instead of a file ({image, name}); its `take` may also be {png, texture, size,
dxt}: a picture made a texture (8888, or DXT1/DXT5 with `dxt`, with its mipmaps, halved to `size` at most); a taken
texture {size, mips, dxt} is redone so; `limit` (and `compress`: from that many pixels) lightens the dictionary's own.
An image's file may be {resize: {size, dxt, mips}}: each texture of a dictionary halved to `size` at most.
Every texture dictionary written is one the game reads (rwfiles.txd_for_game: D3D9 natives told the D3D8 way, device 0).
"""
import argparse
import fnmatch
import hashlib
import importlib
import json
import os
import pathlib
import shutil
import struct
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rwfiles as rw  # noqa: E402

SCRATCH = pathlib.Path(os.environ.get('ORTHROS_MODS_SCRATCH', '/tmp/orthros-scratch/mods-build')) # (a session's own: its env)


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1 << 20), b''):
            h.update(block)
    return h.hexdigest()


class Sources:
    """The recipe's archives, checked and extracted once each; files named "<source>:<path>"."""

    def __init__(self, recipe, installers, game=None, engine=None):
        self.recipe, self.installers = recipe, pathlib.Path(installers)
        self.game = pathlib.Path(game) if game else None
        self.engine = pathlib.Path(engine) if engine else None
        self.extracted = {}
        self.gta3 = None
        self.used = set()

    def check(self, sid):
        src = self.recipe['sources'][sid]
        if src.get('folder'):  # (a folder a fragment's tool made — tools/re3/more_cars.py's —: its files as they are)
            path = pathlib.Path(src['folder'])
            path = path if path.is_absolute() else self.installers / path
            if not path.is_dir():
                raise SystemExit(f'{sid}: {path} missing')
            return path
        path = self.installers / src['archive']
        if not path.is_file():
            raise SystemExit(f'{sid}: {path} missing')
        digest = sha256(path)
        if digest != src['sha256']:
            raise SystemExit(f'{sid}: {path} is {digest}, the recipe says {src["sha256"]}')
        return path

    def folder(self, sid):
        if sid not in self.extracted and self.recipe['sources'][sid].get('folder'):
            self.extracted[sid] = self.check(sid)
        if sid not in self.extracted:
            archive = self.check(sid)
            out = SCRATCH / 'x' / sid
            if out.exists():
                shutil.rmtree(out)
            out.mkdir(parents=True)
            r = subprocess.run(['bsdtar', '-x', '-f', str(archive), '-C', str(out)], capture_output=True, text=True)
            if r.returncode != 0:
                raise SystemExit(f'{sid}: bsdtar failed: {r.stderr.strip()}')
            empty = [str(p.relative_to(out)) for p in out.rglob('*') if p.is_file() and p.stat().st_size == 0]
            if empty:
                raise SystemExit(f'{sid}: empty files after extraction: {empty[:5]}')
            self.extracted[sid] = out
        return self.extracted[sid]

    def files(self, ref):
        """[(name, bytes)] of a reference (a glob may match several; at least one)."""
        kind, _, path = ref.partition(':')
        if kind == 'game-img':
            if self.gta3 is None:
                self.gta3 = rw.ImgReader(self.game / 'models/gta3.dir', self.game / 'models/gta3.img')
            if not any(c in path for c in '*?'):
                out = [(self.gta3.by_name[path.lower()][0], self.gta3.read(path))] if self.gta3.has(path) else []
            else:  # (a name the image holds twice: its first, as the game reads it)
                names = {}
                for name, _, _ in self.gta3.entries:
                    if fnmatch.fnmatch(name.lower(), path.lower().replace('[', '[[]')):
                        names.setdefault(name.lower(), name)
                out = [(n, self.gta3.read(n)) for n in names.values()]
            # (an image's file is whole sectors: the real size is the file's own — kept, the padding is harmless)
        else:
            root = {'game': self.game, 'engine': self.engine / 'gamefiles' if self.engine else None}.get(kind)
            if root is None:
                root = self.folder(kind)
            pattern = path.lower().replace('[', '[[]')  # (only * and ? are wildcards: brackets are names' own, "[-Z-M-A-N-]")
            matches = sorted(p for p in root.rglob('*') if p.is_file() and fnmatch.fnmatch(str(p.relative_to(root)).lower(), pattern))
            out = [(p.name, p.read_bytes()) for p in matches]
        if not out:
            raise SystemExit(f'{ref}: no such file')
        self.used.add(kind)
        return out

    def file(self, ref):
        found = self.files(ref)
        if len(found) != 1:
            raise SystemExit(f'{ref}: {len(found)} files, one wanted')
        return found[0][1]


def cached(key, make):
    """Bytes made once for a key (a digest of their inputs and settings): kept under the scratch folder, as the
    lightened dictionaries take minutes to make in pure Python. The same inputs give the same bytes either way."""
    path = SCRATCH / 'cache' / hashlib.sha256(key).hexdigest()
    if path.is_file():
        return path.read_bytes()
    data = make()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.with_suffix('.part').write_bytes(data)
    path.with_suffix('.part').rename(path)
    return data


def lightened(data, r):
    """A texture dictionary lightened (cached): each texture above r['size'] halved to it, DXT1 when r['dxt1'], DXT1 or
    DXT5 by its alpha when r['dxt'], with its mipmaps when r['mips']."""
    def make():
        txd = rw.Txd(data)
        txd.textures = [rw.texture_resized(t, r['size'], mips=r.get('mips', False), dxt1=r.get('dxt1', False), dxt=r.get('dxt', False))
                        if max(t.width, t.height) > r['size'] else t for t in txd.textures]
        return txd.bytes()
    return cached(b'resize' + json.dumps(r, sort_keys=True).encode() + hashlib.sha256(data).digest(), make)


def write(out, rel, data, made):
    path = out / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    if rel.lower() in made:
        raise SystemExit(f'{rel} written twice')
    if rel.lower().endswith('.txd'):
        data = rw.txd_for_game(data)
    path.write_bytes(data)
    made[rel.lower()] = rel


def build_txd(spec, src):
    txd = rw.Txd(src.file(spec['base']))
    for take in spec.get('take', []):
        if take.get('png'):
            # (a picture made a texture of that name: 8888 with its mipmaps, halved to `size` at most)
            w, h, px = rw.png_rgba(src.file(take['png']))
            while max(w, h) > take.get('size', 4096):
                w, h, px = rw.half(w, h, px)
            old = txd.get(take['texture'])
            opaque = all(a == 255 for a in px[3::4])
            dxt = take.get('dxt', False)
            txd.put(rw.make_texture(old.name if old else take['texture'], w, h, px, txd.lib, mask=old.mask if old else '',
                                    dxt1=dxt and opaque, dxt5=dxt and not opaque))
            continue
        other = rw.Txd(src.file(take['from']))
        names = [t.name for t in other.textures] if take['textures'] == '*' else take['textures']
        for name in names:
            t = other.get(name)
            if t is None:
                raise SystemExit(f'{spec.get("out") or spec.get("name")}: {take["from"]} has no texture {name}')
            if take.get('size') and max(t.width, t.height) > take['size'] or take.get('mips') and t.levels == 1 and max(t.width, t.height) > 32:
                t = rw.texture_resized(t, take.get('size') or max(t.width, t.height), dxt=take.get('dxt', False))
            txd.put(t)
    for name in spec.get('drop', []):
        txd.remove(name)
    # (the uncompressed, unpalettized textures above `limit` halved to it: a dictionary the game reads at its start)
    # (`compress`: those of that many pixels or more not compressed made DXT1/DXT5, with their mipmaps)
    if spec.get('limit'):
        def lighter(t):
            plain = t.platform == 8 and not t.compression.startswith('DXT')
            if plain and spec.get('compress') and max(t.width, t.height) >= spec['compress']:
                return rw.texture_resized(t, spec['limit'], dxt=True)
            if plain and t.compression in ('8888', '888') and max(t.width, t.height) > spec['limit']:
                return rw.texture_resized(t, spec['limit'])
            return t
        txd.textures = [lighter(t) for t in txd.textures]
    return txd.bytes()


def build_menu_map(spec, src):
    """The pause menu's map (its 3 x 3 tiles in fronten2.txd, mapTop01...mapBot03) made again from the radar's 8 x 8
    tiles: the world the menu's map shows — x from -2220 to 1377, y from 1667 down to -1908 (CRadar's menu transform,
    Radar.h: MENU_MAP_*) — sampled from the radar's (-2000 to 2000 both ways), the radar's corner tile (the sea)
    repeated beyond it; DXT1."""
    S = spec.get('size', 256)
    tiles = {}
    for i in range(64):
        t = rw.Txd(src.file(spec['radar'] % i)).textures[0]
        tiles[i] = (t.width, t.height, rw.texture_rgba(t))
    corner = tiles[0]
    W = 3 * S
    x0, x1, y0, y1 = -2220.2, 1376.9, 1666.8, -1907.8
    def sample(wx, wy):
        if not (-2000 <= wx < 2000 and -2000 < wy <= 2000):
            # (beyond the radar: the sea of its corner tile, repeated)
            tw, th, px = corner
            u, v = int((wx + 2000) / 500.0 * tw) % tw, int((2000 - wy) / 500.0 * th) % th
            o = (v * tw + u) * 4
            return tuple(px[o:o + 3])
        tx, ty = (wx + 2000) / 500.0, (2000 - wy) / 500.0
        i = int(ty) * 8 + int(tx)
        tw, th, px = tiles[i]
        u, v = min(tw - 1, int((tx - int(tx)) * tw)), min(th - 1, int((ty - int(ty)) * th))
        o = (v * tw + u) * 4
        return tuple(px[o:o + 3])
    # (each output pixel the average of 2 x 2 samples: the radar is finer than the map)
    full = bytearray(W * W * 4)
    for y in range(W):
        for x in range(W):
            acc = [0, 0, 0]
            for dy in (0.25, 0.75):
                for dx in (0.25, 0.75):
                    c = sample(x0 + (x + dx) / W * (x1 - x0), y0 + (y + dy) / W * (y1 - y0))
                    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]
            o = (y * W + x) * 4
            full[o:o + 4] = bytes((acc[0] // 4, acc[1] // 4, acc[2] // 4, 255))
    txd = rw.Txd(src.file(spec['base']))
    for r, row in enumerate(('Top', 'Mid', 'Bot')):
        for c in range(3):
            name = f'map{row}{c + 1:02d}'
            px = bytearray(S * S * 4)
            for y in range(S):
                o = ((r * S + y) * W + c * S) * 4
                px[y * S * 4:(y + 1) * S * 4] = full[o:o + S * 4]
            old = txd.get(name)
            txd.put(rw.make_texture(old.name if old else name, S, S, bytes(px), txd.lib, mips=False, dxt1=True))
    return txd.bytes()


def lines_with_end(text, section_end, extra, before_marker):
    """`text` with `extra` lines put before the line `before_marker` that closes a section."""
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if line.strip().lower() == before_marker:
            return '\r\n'.join(lines[:i] + extra + lines[i:]) + '\r\n'
    raise SystemExit(f'no "{before_marker}" line ({section_end})')


def load_recipe(path, extra=(), installers=None, game=None, included=None, tools=True):
    """A recipe and the fragments its `include` names (paths beside it, in their order) — then `extra`'s, the command
    line's —, merged into it; `included` lists their paths. A fragment with a "tool" is that tool's spec:
    tools/re3/<tool>.py's fragment(spec, installers, game, scratch folder) makes the files and returns the part merged
    (`tools` false: its check(spec, installers), its archives against their receipts, and nothing merged)."""
    path = pathlib.Path(path)
    recipe = json.loads(path.read_text())
    if recipe.get('tool'):
        module = importlib.import_module(recipe['tool'])
        if not tools:
            module.check(recipe, installers)
            # (its added models' numbers and names, without making them: check_models sees every fragment's)
            return {'vehicles': {'added': module.models(recipe)}} if hasattr(module, 'models') else {}
        out = SCRATCH / 'tools' / recipe['tool']
        if out.exists():
            shutil.rmtree(out)
        out.mkdir(parents=True)
        return module.fragment(recipe, installers, game, out)
    for name in [path.parent / n for n in recipe.pop('include', [])] + [pathlib.Path(e) for e in extra or []]:
        if included is not None:
            included.append(name)
        part = load_recipe(name, (), installers, game, included, tools)
        for key, value in part.items():
            if key in ('schema', 'about'):
                continue
            if key == 'sources':
                for sid in value:
                    if sid in recipe.get('sources', {}):
                        raise SystemExit(f'{name}: source {sid} twice')
                recipe.setdefault('sources', {}).update(value)
            elif key == 'vehicles':
                mine = recipe.setdefault('vehicles', {})
                # (a kind of the same id once: the real cars' is the mods' and the more cars')
                kinds = mine.setdefault('kinds', [])
                kinds.extend(k for k in value.get('kinds', []) if all(k[0] != m[0] for m in kinds))
                mine.setdefault('added', []).extend(value.get('added', []))
            elif key == 'extensions':  # (an extension of the same id once)
                mine = recipe.setdefault('extensions', [])
                mine.extend(e for e in value if all(e[0] != m[0] for m in mine))
            elif key == 'images':
                known = {i['name']: i for i in recipe.setdefault('images', [])}
                for img in value:
                    if img['name'] in known:
                        known[img['name']].setdefault('files', []).extend(img.get('files', []))
                    else:
                        recipe['images'].append(img)
            elif key == 'weapons':  # (Orthros' added weapons — tools/re3/weapons.py —: one section, whichever file has it)
                if 'weapons' in recipe:
                    raise SystemExit(f'{name}: weapons twice')
                recipe['weapons'] = value
            elif isinstance(value, list):
                recipe.setdefault(key, []).extend(value)
            else:
                raise SystemExit(f'{name}: {key} cannot be included')
    return recipe


# ---------------------------------------------------------------- the models' numbers
# (the engine's model numbers, config.h's MODELINFOSIZE with ORTHROS_EXTRAS: revc-orthros-new-weapons.patch raised it,
# revc-orthros-vext-tuning.patch again - Vice Extended's tuning parts and wheels at 7000 - 7057)
MODEL_LIMIT = 7100


def added_models(recipe):
    """Every model the recipe adds under a number of its own — its vehicles (its fragments' ones too), Orthros' weapons
    —: [(number, model name, its dictionary's name, where)]."""
    out = [(v['id'], v['model'], v.get('txdName', v['model']), 'vehicles') for v in recipe.get('vehicles', {}).get('added', [])]
    w = recipe.get('weapons')
    for i, e in enumerate(w['list'] if w else []):
        out.append((w['firstModel'] + i, 'o_' + e['id'], 'o_' + e['id'], 'weapons'))
    # (added objects - Vice Extended's tuning parts and wheels -: their dictionary the game's generic one, shared)
    for group in recipe.get('objects', []):
        for line in group['lines']:
            f = [x.strip() for x in line.split(',')]
            out.append((int(f[0]), f[1], None, 'objects'))
    return out


def game_models(game):
    """The game's own model definitions (its IDE files): {number: name}, and their names."""
    numbers = {}
    for ide in pathlib.Path(game, 'data').rglob('*'):
        if ide.suffix.lower() != '.ide':
            continue
        for line in ide.read_bytes().decode('latin-1').splitlines():
            f = [x.strip() for x in line.split('#')[0].split(',')]
            if len(f) > 2 and f[0].isdigit():
                numbers.setdefault(int(f[0]), f[1].lower())
    return numbers


def check_models(recipe, game=None):
    """Two models on one number — whatever the recipe's files —, a model's or a dictionary's name twice, a number
    past the engine's limit, and (the game's folder given) a number or a name the game's own definitions hold: refused.
    (2026-11-30: the special vehicles and the weapons both took 6300.)"""
    numbers, names, txds = {}, {}, {}
    game_numbers = game_models(game) if game else {}
    game_names = set(game_numbers.values())
    for n, name, txd, where in added_models(recipe):
        what = f'{name} ({where})'
        if not 0 < n < MODEL_LIMIT:
            raise SystemExit(f'model {n}, {what}: outside 1-{MODEL_LIMIT - 1}')
        if n in numbers:
            raise SystemExit(f'model {n}: {numbers[n]} and {what}')
        if n in game_numbers:
            raise SystemExit(f'model {n}, {what}: the game\'s {game_numbers[n]}')
        if name.lower() in names or name.lower() in game_names:
            raise SystemExit(f'model name {name}: twice ({names.get(name.lower(), "the game")}, {what})')
        if txd and txd.lower() in txds:
            raise SystemExit(f'dictionary {txd}: twice ({txds[txd.lower()]}, {what})')
        numbers[n], names[name.lower()] = what, what
        if txd:
            txds[txd.lower()] = what
    return len(numbers)


# ---------------------------------------------------------------- the garage's kinds, notes and extensions
# The garage's kinds (orthros_garage.cpp's catIds) and the types each takes — what a vehicle is, never its pack —: the
# two-wheelers', boats', helicopters' and planes' their own type, the 4x4s' a car or a quad, every other kind cars.
KINDS = {'sport': {'car'}, 'muscle': {'car'}, 'saloon': {'car'}, 'classic': {'car'}, 'suv': {'car', 'quad'}, 'van': {'car'},
         'truck': {'car'}, 'race': {'car'}, 'bike': {'bike'}, 'police': {'car'}, 'military': {'car'}, 'emergency': {'car'},
         'service': {'car'}, 'utility': {'car'}, 'boat': {'boat'}, 'heli': {'heli'}, 'plane': {'plane'}}
# The notes an added vehicle's data may give (the garage's ids; the rest the engine tells from the handling — four-wheel
# drive, sand, plane, VTOL, quad, rockets — or only the game's own vehicles have — their missions, the Rhino's cannon…):
# each with what makes it true — its role's model (orthros_vehicles.h: the game's code gives the siren, the ice cream
# tune and the armoured van's part to a model or its role), its kind, its type.
SIREN_ROLES = {'firetruk', 'ambulan', 'fbicar', 'mrwhoop', 'police', 'enforcer', 'predator', 'fbiranch', 'vicechee'}
NOTES = {'siren': lambda v, t: v.get('role') in SIREN_ROLES, 'jingle': lambda v, t: v.get('role') == 'mrwhoop',
         'armoured': lambda v, t: v.get('role') == 'securica', 'army': lambda v, t: v.get('kind') == 'military',
         'sail': lambda v, t: t == 'boat', 'fishing': lambda v, t: t == 'boat', 'news': lambda v, t: t == 'heli',
         'golf': lambda v, t: t == 'car', 'tug': lambda v, t: t == 'car', 'race': lambda v, t: v.get('kind') == 'race',
         'derby': lambda v, t: v.get('kind') == 'race'}
HANDLING_IS_BIKE, HANDLING_IS_HELI, HANDLING_IS_PLANE = 0x10000, 0x20000, 0x40000


def handling_flags(text):
    """A handling.cfg's flags by handling name (its cars' lines: the 31st field, hex)."""
    out = {}
    for line in text.splitlines():
        w = line.split()
        if len(w) > 30 and w[0][0] not in ';!$%':
            out[w[0].upper()] = int(w[30], 16)
    return out


def vehicle_type(v, game_flags=None):
    """An added vehicle's type, as the engine tells it (orthros_garage.cpp's TypeOf): a helicopter or a plane by its
    definition's type or its handling's flag, a boat, a bike, a quad (a car with the bike flag), else a car. Its
    handling its own line, else the game's its definition names (`game_flags`: handling_flags; None when not known —
    then None for a car, whose flags may make it fly)."""
    f = [x.strip() for x in v['ide'].split(',')]
    ide = f[0].lower()
    lines = [v['handling']] if isinstance(v.get('handling'), str) else v.get('handling') or []
    main = next((l.split() for l in lines if l.split() and l.split()[0] not in ('!', '$', '%')), None)
    if main and len(main) > 30:
        flags = int(main[30], 16)
    elif game_flags is not None:
        flags = game_flags.get(f[1].upper(), 0)
    elif ide == 'car':
        return None
    else:
        flags = 0
    if flags & HANDLING_IS_HELI or ide == 'heli':
        return 'heli'
    if flags & HANDLING_IS_PLANE or ide == 'plane':
        return 'plane'
    if ide in ('boat', 'bike'):
        return ide
    return 'quad' if flags & HANDLING_IS_BIKE else 'car'


def audit(recipe, game_flags=None):
    """What the added vehicles' and skins' data say against what they are: each vehicle's kind one of the garage's (or
    the recipe's own) taking its type, its notes true of it, its extension declared — and every added one has one —;
    the skins' extensions declared, every added weapon's too. [problem], none when right. `game_flags` (handling_flags of the base handling.cfg):
    the types of the vehicles whose handling is the game's — without, those left unchecked."""
    problems = []
    declared = {e[0] for e in recipe.get('extensions', [])}
    own = {k[0] for k in recipe.get('vehicles', {}).get('kinds', [])}
    for v in recipe.get('vehicles', {}).get('added', []):
        m, kind, t = v['model'], v.get('kind'), vehicle_type(v, game_flags)
        if kind not in KINDS and kind not in own:
            problems.append(f'{m}: kind {kind!r} is none of the garage\'s ({", ".join(KINDS)})')
        elif kind in KINDS and t is not None and t not in KINDS[kind]:
            problems.append(f'{m}: a {t} in the kind {kind}')
        for note in [n for n in v.get('notes', '').split(',') if n]:
            if note not in NOTES:
                problems.append(f'{m}: note {note!r} not one an added vehicle may have ({", ".join(NOTES)})')
            elif not NOTES[note](v, t):
                problems.append(f'{m}: note {note!r} not true of it (a {t}, kind {kind}, role {v.get("role")})')
        if not v.get('extension'):
            problems.append(f'{m}: no extension (an added vehicle comes from one)')
        elif v['extension'] not in declared:
            problems.append(f'{m}: extension {v["extension"]!r} not declared')
    for k in recipe.get('skins', []):
        if k.get('extension') and k['extension'] not in declared:
            problems.append(f'skin {k["model"]}: extension {k["extension"]!r} not declared')
    for w in (recipe.get('weapons') or {}).get('list', []):  # (Orthros' added weapons — tools/re3/weapons.py —: each from one)
        if w.get('extension') not in declared:
            problems.append(f'weapon {w["id"]}: extension {w.get("extension")!r} not declared')
    for img in recipe.get('images', []):
        for f in img.get('files', []):
            if f.get('extension') and f['extension'] not in declared:
                problems.append(f'{f["from"]}: extension {f["extension"]!r} not declared')
    return problems


def build(args):
    out = pathlib.Path(args.out)
    if out.exists() and any(out.iterdir()):
        raise SystemExit(f'{out} exists and is not empty: a build goes to a new folder')
    included = []
    recipe = load_recipe(args.recipe, args.include, args.installers, args.game, included)
    check_models(recipe, args.game)
    src = Sources(recipe, args.installers, args.game, args.engine)
    problems = audit(recipe, handling_flags(src.file(recipe.get('data', {}).get('handling', 'game:data/handling.cfg')).decode('latin-1')))
    if problems:
        raise SystemExit('The added vehicles\' data contradict what they are:\n  ' + '\n  '.join(problems))
    out.mkdir(parents=True, exist_ok=True)
    made = {}
    mods_dat = ['# Orthros\' mods (tools/re3/mods.py): read after data/default.dat (orthros_mods.h). Written by the tool.']

    for f in recipe.get('files', []):
        write(out, f['to'], src.file(f['from']), made)
    # (texture dictionaries added to the game's generic one — TEXDICTION, as data/default.dat's: their textures found by
    # a model whose own dictionary lacks them, EXTENDED_PIPELINES' find callback)
    for path in recipe.get('texdictions', []):
        mods_dat.append(f'TEXDICTION {path}')

    image_extra = {}
    for spec in recipe.get('txds', []):
        data = build_txd(spec, src)
        if spec.get('image'):
            image_extra.setdefault(spec['image'], []).append((spec['name'], data))
            continue
        write(out, spec['out'], data, made)
        if spec.get('replaces'):
            mods_dat.append(f'REPLACE {spec["replaces"]} {spec["out"].upper().replace("/", chr(92))}')
    if recipe.get('menuMap'):
        write(out, recipe['menuMap']['out'], build_menu_map(recipe['menuMap'], src), made)

    vehicles = recipe.get('vehicles', {})
    added = vehicles.get('added', [])
    # (the added vehicles' models and dictionaries go to their images, under their own names)
    image_files = {img['name']: list(image_extra.get(img['name'], [])) for img in recipe.get('images', [])}
    skin_extensions = []  # (the game's skins a mod's model replaces, with that mod's extension: skins.dat)
    for img in recipe.get('images', []):
        for f in img['files']:
            found = src.files(f['from'])
            if f.get('extension'):
                skin_extensions += [(n[:-4], f['extension']) for n, _ in found if n.lower().endswith('.dff')]
            if f.get('as'):
                if len(found) != 1:
                    raise SystemExit(f'{f["from"]}: renamed as {f["as"]}, but {len(found)} files')
                found = [(f['as'], found[0][1])]
            if f.get('resize'):
                # (texture dictionaries made lighter: each texture halved to `size` at most — DXT1 when `dxt1`, DXT1 or
                # DXT5 by its alpha when `dxt`)
                found = [(n, lightened(data, f['resize'])) for n, data in found]
            image_files[img['name']] += found
    ids = set()
    for k in recipe.get('skins', []):
        image_files[k['image']] += [(k['model'] + '.dff', src.file(k['dff'])), (k['model'] + '.txd', src.file(k['txd']))]
    if recipe.get('skins') or skin_extensions:
        lines = ['# Orthros\' added skins (tools/re3/mods.py): skin|model|category|gender|English|French|extension;',
                 '# a game\'s skin a mod replaces: extension|model|extension']
        lines += [f'skin|{k["model"]}|{k["category"]}|{k["gender"]}|{k["name"]["en"]}|{k["name"]["fr"]}|{k.get("extension", "")}'
                  for k in recipe.get('skins', [])]
        lines += [f'extension|{model}|{e}' for model, e in sorted(dict(skin_extensions).items(), key=lambda x: x[0].lower())]
        write(out, 'data/orthros/skins.dat', ('\n'.join(lines) + '\n').encode('utf-8'), made)
    if recipe.get('extensions'):
        lines = ['# Orthros\' extensions (tools/re3/mods.py): extension|id|badge en|badge fr|name en|name fr']
        lines += ['extension|' + '|'.join(e) for e in recipe['extensions']]
        write(out, 'data/orthros/extensions.dat', ('\n'.join(lines) + '\n').encode('utf-8'), made)
    for v in added:
        if v['id'] in ids:
            raise SystemExit(f'{v["model"]}: id {v["id"]} twice')
        ids.add(v['id'])
        txd = src.file(v['txd'])
        if v.get('txdResize'):  # (a vehicle's dictionary lightened: {size, dxt, mips})
            txd = lightened(txd, v['txdResize'])
        image_files[v['image']] += [(v['model'] + '.dff', src.file(v['dff'])), (v.get('txdName', v['model']) + '.txd', txd)]
    # (Orthros' added weapons — tools/re3/weapons.py, their own section of the recipe —: their files into their image,
    # data/orthros/weapons.dat written)
    if recipe.get('weapons'):
        import weapons
        weapons.add_to_mods(recipe['weapons'], src, lambda rel, data: write(out, rel, data, made), image_files)
    for img in recipe.get('images', []):
        name = img['name']
        files = image_files[name]
        seen = {}
        for n, _ in files:
            if n.lower() in seen:
                raise SystemExit(f'{name}: {n} twice')
            seen[n.lower()] = n
        files = sorted(((n, rw.txd_for_game(d) if n.lower().endswith('.txd') else d) for n, d in files), key=lambda f: f[0].lower())
        path = out / f'models/orthros/{name}.img'
        path.parent.mkdir(parents=True, exist_ok=True)
        rw.img_write(files, path, path.with_suffix('.dir'))
        made[f'models/orthros/{name}.img'] = 1
        made[f'models/orthros/{name}.dir'] = 1
        mods_dat.append(f'CDIMAGE MODELS\\ORTHROS\\{name.upper()}.IMG')

    base = recipe.get('data', {})
    if added or base:
        # handling.cfg and carcols.dat: their bases (the game's, or a mod's) with the added vehicles' lines
        handling = src.file(base.get('handling', 'game:data/handling.cfg')).decode('latin-1')
        lines = [line for v in added for line in ([v['handling']] if isinstance(v['handling'], str) else v['handling'])]
        text = lines_with_end(handling, 'handling', lines, ';the end')
        if len(text) > 54000:
            raise SystemExit(f'handling.cfg: {len(text)} bytes, the game reads 55,000 at most')
        names = set()
        for line in lines:
            w = line.split()
            key = w[1] if w[0] in ('!', '$', '%') else w[0]
            if w[0] not in ('!', '$', '%'):
                if key in names:
                    raise SystemExit(f'handling {key} twice')
                names.add(key)
            if len(key) > 13:
                raise SystemExit(f'handling {key}: 13 characters at most')
        write(out, 'data/handling.cfg', text.encode('latin-1'), made)
        carcols = src.file(base.get('carcols', 'game:data/carcols.dat')).decode('latin-1').replace('\r\n', '\n')
        car_lines = [f'{v["model"]}, ' + ', '.join(v['carcols'].split()) for v in added if v.get('carcols')]
        # (the "car" section's end: its second "end" — the first closes "col")
        parts = carcols.split('\n')
        ends = [i for i, l in enumerate(parts) if l.strip().lower() == 'end']
        if len(ends) < 2:
            raise SystemExit('carcols.dat: its "car" section not found')
        parts = parts[:ends[1]] + car_lines + parts[ends[1]:]
        write(out, 'data/carcols.dat', '\r\n'.join(parts).encode('latin-1'), made)

    if added:
        # the definitions
        ide = ['# Orthros\' added vehicles (tools/re3/mods.py): their model numbers are Orthros\' own.', 'cars']
        for v in sorted(added, key=lambda v: v['id']):
            ide.append(f'{v["id"]}, {v["model"]}, {v.get("txdName", v["model"])}, {v["ide"]}')
        ide.append('end')
        write(out, 'data/orthros/vehicles.ide', ('\r\n'.join(ide) + '\r\n').encode('latin-1'), made)
        mods_dat.append('IDE DATA\\ORTHROS\\VEHICLES.IDE')
        # their collisions, each under its model's name
        cols = b''
        for v in added:
            data = src.file(v['col']['from'])
            entries = {n.lower(): (n, four, raw) for n, four, raw in rw.col_entries(data)}
            want = v['col'].get('name', v['model']).lower()
            if want not in entries:
                raise SystemExit(f'{v["model"]}: no collision {want} in {v["col"]["from"]} ({sorted(entries)[:10]})')
            n, four, raw = entries[want]
            raw = bytearray(raw)
            raw[8:30] = v['model'].encode('latin-1').ljust(22, b'\0')
            cols += bytes(raw)
        write(out, 'models/orthros/vehicles.col', cols, made)
        mods_dat.append('COLFILE 0 MODELS\\ORTHROS\\VEHICLES.COL')
        # names and the garage
        text = ['# Orthros\' mods\' texts (tools/re3/mods.py): KEY|English|French']
        for v in added:
            key = v['ide'].replace(',', ' ').split()[2]
            text.append(f'{key}|{v["name"]["en"]}|{v["name"]["fr"]}')
        write(out, 'data/orthros/text.dat', ('\n'.join(text) + '\n').encode('utf-8'), made)
        dat = ['# Orthros\' added vehicles for the garage (tools/re3/mods.py, orthros_mods.h):',
               '# vehicle|model|kind|sound|notes|role|patrol|extension']
        for k in vehicles.get('kinds', []):
            dat.append('kind|' + '|'.join(k))
        for v in added:
            # (the vanilla vehicle it plays, and whether it patrols in its place: orthros_vehicles.h; the extension it
            # comes from: the grids' badge and filter)
            dat.append(f'vehicle|{v["model"]}|{v["kind"]}|{v["sound"]}|{v.get("notes", "")}|{v.get("role", "")}|'
                       f'{1 if v.get("patrol") else 0}|{v.get("extension", "")}')
        write(out, 'data/orthros/vehicles.dat', ('\n'.join(dat) + '\n').encode('utf-8'), made)

    # (added objects: their definitions, then their model files — their textures in the generic dictionary: texdictions)
    for group in recipe.get('objects', []):
        ide = ['# Orthros\' added objects (tools/re3/mods.py): their model numbers are Orthros\' own.', 'objs']
        ide += group['lines'] # (their numbers and names checked with the others': check_models)
        ide.append('end')
        write(out, group['ide'], ('\r\n'.join(ide) + '\r\n').encode('latin-1'), made)
        mods_dat.append('IDE ' + group['ide'].upper().replace('/', chr(92)))
        for path in group.get('modelFiles', []):
            if path.lower() not in made:
                raise SystemExit(f'objects: model file {path} not written by the recipe\'s files')
            mods_dat.append('MODELFILE ' + path.upper().replace('/', chr(92)))
    write(out, 'data/orthros/mods.dat', ('\r\n'.join(mods_dat) + '\r\n').encode('latin-1'), made)

    # the build's own record: what each file is, where it comes from
    files = {str(p.relative_to(out)): {'size': p.stat().st_size, 'sha256': sha256(p)} for p in sorted(out.rglob('*')) if p.is_file()}
    record = {'recipe': os.path.basename(args.recipe), 'recipeSha256': sha256(args.recipe),
              'sources': {k: ({'archive': v['archive'], 'sha256': v['sha256'], 'page': v.get('page')} if 'archive' in v else
                              {'tool': v['tool'], 'archives': v['archives']} if v.get('tool') else
                              {'folder': v['folder']}) for k, v in recipe['sources'].items() if k in src.used},
              'included': [{'fragment': os.path.basename(p), 'sha256': sha256(p)} for p in included],
              'files': files}
    (out / 'build.json').write_text(json.dumps(record, indent=1) + '\n')
    total = sum(f['size'] for f in files.values())
    print(f'{len(files)} files, {total / 1e6:.1f} MB in {out}')
    for k, f in files.items():
        print(f'  {f["size"]:>10}  {k}')


def check(args):
    recipe = load_recipe(args.recipe, (), args.installers, tools=False)
    print(f'{check_models(recipe, args.game)} added models: no number, name or dictionary twice')
    src = Sources(recipe, args.installers)
    for sid in recipe['sources']:
        src.check(sid)
        print(f'{sid}: ok')
    # (the added vehicles' kinds, notes and extensions: with the game's folder, the tools' fragments' too — their
    # vehicles made in a scratch folder, as a build makes them)
    flags = None
    if args.game:
        recipe = load_recipe(args.recipe, (), args.installers, args.game)
        src = Sources(recipe, args.installers, args.game)
        flags = handling_flags(src.file(recipe.get('data', {}).get('handling', 'game:data/handling.cfg')).decode('latin-1'))
    problems = audit(recipe, flags)
    n = len(recipe.get('vehicles', {}).get('added', []))
    print(f'{n} added vehicles' + ('' if args.game else ' (without --game: the tools\' fragments\' left out)') +
          (': kinds, notes and extensions right' if not problems else ':'))
    if problems:
        raise SystemExit('  ' + '\n  '.join(problems))


def img_list(args):
    dir_path = pathlib.Path(args.img).with_suffix('.dir')
    for name, off, size in rw.img_read_dir(dir_path.read_bytes()):
        print(f'{off:>8} {size:>6} {name}')


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest='cmd', required=True)
    b = sub.add_parser('build')
    b.add_argument('recipe')
    b.add_argument('--installers', required=True)
    b.add_argument('--game', required=True)
    b.add_argument('--engine', required=True)
    b.add_argument('--out', required=True)
    b.add_argument('--include', action='append', help='a fragment of the recipe merged in, besides its include list')
    c = sub.add_parser('check')
    c.add_argument('recipe')
    c.add_argument('--installers', required=True)
    c.add_argument('--game', help='the game\'s base folder: the added models checked against its own, the tools\' fragments\' vehicles audited too')
    i = sub.add_parser('img-list')
    i.add_argument('img')
    args = p.parse_args()
    {'build': build, 'check': check, 'img-list': img_list}[args.cmd](args)


if __name__ == '__main__':
    main()
