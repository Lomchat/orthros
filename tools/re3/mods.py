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
      [--built <folder> --engine <release dir>]   (and a built folder's — or the version folder's — added vehicles read
      as the game reads them: vehicle_problems; its weapons' and skins' models, whose pictures the arsenal and the
      dressing draw: item_problems — build runs both on its own folder at its end, failing it)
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
  images    [{name, files: [{from, as, resize, extension, fillOnly}]}]: the mods' CD images (models/orthros/<name>.img), in
            mods.dat's order; `as` renames a file (one file only); `resize` {size, dxt1, dxt, mips, compress} lightens
            texture dictionaries (lightened); `extension` badges the game's skins its models or dictionaries replace
            (skins.dat); `fillOnly` takes only the names the image has none of yet (the HD pedestrians kept over Vice
            Extended's pedestrians' colours).
  vehicles  {kinds: [[id, tab en, tab fr, heading en, heading fr]], added: [vehicle]}: vehicles added with model
            numbers of their own, each {model, id, image, dff, txd, col: {from, name}, ide, handling, carcols, name:
            {en, fr}, kind, extension, sound, notes, txdResize, texturesFrom, texturesNowhere} — `ide` the cars line's
            fields after the model and dictionary names, `handling` its handling.cfg line(s) (its name first; its own,
            else none: the IDE names one of the game's), `carcols` its colours ("c1,c2 c1,c2..."), `txdResize` its
            dictionary lightened; `kind` what it is (one of the garage's kinds, KINDS below: never the pack it comes
            from), `extension` the pack or game it comes from (an id of `extensions`). Written: vehicles.ide, the
            collisions (models/orthros/vehicles.col), handling.cfg and carcols.dat (the game's with the added lines),
            text.dat, vehicles.dat (a boat's water mask too: boat_water_mask). `kinds` only for a kind the garage lacks
            (a tab of its own after the garage's).
            Each model made one the game draws well (rwfiles.dff_for_game: its stray vertices put back, its parts drawn
            by detail with a "_vlo" one, its own wheels a unit across — its `ide`'s wheel scale then the size they are
            drawn at), its dictionary completed (rwfiles.txd_completed: a texture its materials name and nothing holds
            taken from the game's dictionary of the vehicle it replaced — its file's name —, its pack's other
            dictionaries, the game's other vehicles'; `texturesFrom` [file]: those instead, [] none — a fragment's tool
            did it); `texturesNowhere` [texture]: textures it names that are nowhere, its materials made untextured (as
            the engine draws them).
  extensions [[id, badge en, badge fr, name en, name fr]]: the packs and games the added items come from (the grids'
            badges and "Extension" filter, orthros_cards.h), in the filter's order: data/orthros/extensions.dat. An
            item without one is the game's own.
  data      {handling: <file>, carcols: <file>}: the bases of those two (the game's by default).
  texdictions [path]: texture dictionaries the game loads into its generic one (mods.dat TEXDICTION: their textures
            found by any model whose own dictionary lacks them — the other games' shared vehicle textures).
  objects   [{ide, lines, modelFiles}]: simple objects added (Vice Extended's tuning parts and wheels: vext-tuning.json;
            the jetpack: jetpack.json), their IDE (`ide`, its "objs" section's `lines`: "id, model, txd, meshes,
            distances..., flags"), then their model files loaded at the start (`modelFiles`: paths of the version folder
            written by `files`; mods.dat MODELFILE: a file's atomics given to the objects of their names; their textures:
            texdictions above) — or, without them, their DFF and dictionary in an image, streamed as the game's objects
            are (the jetpack's: a dictionary of its own, never twice).
  weapons   tools/re3/weapons.py's section (Orthros' added weapons: weapons.add_to_mods), when there.
  ides, colfiles, scenes  [path]: map definitions, collisions (COLFILE 0) and scenes (mods.dat SCENE: IPL files loaded
            once the game's level is) of the version folder — the houses and interiors' (tools/re3/places.py, its
            fragment tools/re3/mods/places.json), the islands' (tools/re3/islands.py, islands.json) —, with
            `placeModels` [[number, name]]: their models' numbers, checked with the others'.
  zoneFiles, placeFiles  [path]: data files of the version folder the engine reads (mods.dat ZONES: the mods' lands'
            zones and joins, orthros_zones.h; PLACES: places besides places.dat, orthros_places.h) — the islands'.
  texts     [[key, English, French]]: texts the game's lack, in data/orthros/text.dat with the added vehicles' names (the
            islands' zones' names).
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
import math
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
    DXT5 by its alpha when r['dxt'], with its mipmaps when r['mips']; with r['compress'], its uncompressed textures
    within the size too (DXT at their own size: Vice Extended's pedestrians' 8888 colours), those whose sides are
    multiples of 4 (WebGL refuses a DXT picture otherwise)."""
    def make():
        txd = rw.Txd(data)
        txd.textures = [rw.texture_resized(t, r['size'], mips=r.get('mips', False), dxt1=r.get('dxt1', False), dxt=r.get('dxt', False))
                        if max(t.width, t.height) > r['size'] or (r.get('compress') and not t.compression.startswith('DXT') and
                                                                   t.width % 4 == 0 and t.height % 4 == 0)
                        else t for t in txd.textures]
        return txd.bytes()
    # (the compression's rule in the key: its sides' rule came after its first copies)
    rule = (b'compress-sides4' if r.get('compress') else b'') + b'dxt-pow2'  # (DXT sides powers of two: rwfiles.pow2_sides)
    return cached(b'resize' + rule + json.dumps(r, sort_keys=True).encode() + hashlib.sha256(data).digest(), make)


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
            # (its added models' numbers and names, without making them: check_models sees every fragment's; its
            # extensions)
            part = {'vehicles': {'added': module.models(recipe)}} if hasattr(module, 'models') else {}
            if recipe.get('extensions'):
                part['extensions'] = recipe['extensions']
            return part
        # (its scratch folder: the fragment's name — two fragments of one tool, the more cars and the boats —, else
        # the tool's)
        out = SCRATCH / 'tools' / (recipe.get('name') or recipe['tool'])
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
# revc-orthros-vext-tuning.patch again - Vice Extended's tuning parts and wheels at 7000 - 7057 -, then to 8000 once
# for all by revc-orthros-parachute.patch (the parachute at 7200 and up, the boats at 7300 and up, the next sessions'
# models after them), then to 8300 by revc-orthros-islands.patch (the islands' models from 8000: islands.json): the
# engine's MODELINFOSIZE — the two must stay equal)
MODEL_LIMIT = 8300


def added_models(recipe):
    """Every model the recipe adds under a number of its own — its vehicles (its fragments' ones too), Orthros' weapons
    —: [(number, model name, its dictionary's name, where)]."""
    out = [(v['id'], v['model'], v.get('txdName', v['model']), 'vehicles') for v in recipe.get('vehicles', {}).get('added', [])]
    w = recipe.get('weapons')
    for i, e in enumerate(w['list'] if w else []):
        out.append((w['firstModel'] + i, 'o_' + e['id'], 'o_' + e['id'], 'weapons'))
    # (added objects - Vice Extended's tuning parts and wheels -: their dictionary the game's generic one, shared; one of
    # their own - the jetpack's - never twice)
    for group in recipe.get('objects', []):
        for line in group['lines']:
            f = [x.strip() for x in line.split(',')]
            out.append((int(f[0]), f[1], None if f[2].lower() == 'generic' else f[2], 'objects'))
    # (the houses and interiors' buildings — tools/re3/places.py —: their dictionaries may be shared, the game's too)
    for number, name in recipe.get('placeModels', []):
        out.append((number, name, None, 'places'))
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


# ---------------------------------------------------------------- the added vehicles' files, as the game reads them
# (the frames each kind of vehicle needs: its wheels' dummies — CVehicleModelInfo's carIds, bikeIds)
NEEDED_FRAMES = {'car': ('wheel_lf_dummy', 'wheel_rf_dummy', 'wheel_lb_dummy', 'wheel_rb_dummy'),
                 'bike': ('wheel_front', 'wheel_rear', 'forks_front', 'forks_rear')}
# a part drawn at every distance (neither "_hi" nor "_vlo") beside parts drawn by detail: worth a finding past this
ALWAYS_DRAWN_TRIANGLES = 300


def case_path(root, rel):
    """A file under `root` whatever the case of its path's parts (the game's files are found so), or None."""
    p = pathlib.Path(root)
    for part in rel.replace('\\', '/').split('/'):
        if not p.is_dir():
            return None
        names = {n.lower(): n for n in os.listdir(p)}
        if part.lower() not in names:
            return None
        p = p / names[part.lower()]
    return p if p.is_file() else None


def model_problems(dff_data, txd_data, generic, add):
    """A model and its dictionary (either None: not checked) read as the engine reads them, what would show them wrong
    told to `add(family, what)` — vehicle_problems' families files, dictionary, texture format, missing texture (a
    material's texture in neither its dictionary nor the `generic` ones), vertices, mesh, size —: (the model read —
    rwfiles.Dff; None not read —, its frames' names, its dictionary's textures by key)."""
    # its dictionary, as the engine reads it
    natives, count, device = [], 0, 0
    try:
        if txd_data is not None:
            count, device, _, natives, _ = rw.txd_natives(txd_data)
    except (ValueError, struct.error) as e:
        add('dictionary', f'unreadable: {e}')
    if device:
        add('dictionary', f'device id {device} after its count: read as {count + device * 65536} textures')
    if len(natives) < count:
        add('dictionary', f'says {count} textures, holds {len(natives)}: the engine refuses it whole')
    textures = {}
    for raw, _ in natives[:count]:
        t = rw.Texture(raw)
        textures[t.key] = t
        for p in t.problems():
            add('texture format', f'{t.name}: {p}')
    size = len((txd_data or b'').rstrip(b'\0'))
    if size > 4 << 20:
        add('size', f'dictionary of {size / 1e6:.1f} MB')
    if dff_data is None:
        return None, [], textures
    if len(dff_data) > 12 << 20:
        add('size', f'model of {len(dff_data) / 1e6:.1f} MB')
    # its model
    try:
        dff = rw.Dff(dff_data)
    except (ValueError, struct.error, IndexError) as e:
        add('files', f'model unreadable: {e}')
        return None, [], textures
    if dff.overruns:
        add('mesh', f'{len(dff.overruns)} chunks run past their parent')
    names = [dff.name(i).lower() for i in range(len(dff.frames))]
    missing_textures = {}
    for a in dff.atomics:
        if not 0 <= a['frame'] < len(dff.frames) or not 0 <= a['geometry'] < len(dff.geometries):
            add('mesh', f'an atomic of frame {a["frame"]}, geometry {a["geometry"]}: not in the model')
            continue
    for gi in range(len(dff.geometries)):
        part = next((names[a['frame']] for a in dff.atomics if a['geometry'] == gi and 0 <= a['frame'] < len(names)), f'geometry {gi}')
        lay = dff.layout(gi)
        if lay['native']:
            add('mesh', f'{part}: a native geometry')
            continue
        vs = dff.geometry_vertices(gi)
        far = [p for p in vs if not all(math.isfinite(c) and abs(c) <= rw.STRAY for c in p)]
        if far:
            add('vertices', f'{part}: {len(far)} vertices not finite or past {rw.STRAY:.0f} m ({far[0][0]:.3g}, {far[0][1]:.3g}, {far[0][2]:.3g})')
        used = dff.used_vertices(gi)
        if used and max(used) >= lay['vertices']:
            add('mesh', f'{part}: index {max(used)} past its {lay["vertices"]} vertices')
        for m in dff.geometry_materials(gi):
            if m['texture'] and not lay['uvSets']:
                add('mesh', f'{part}: textured ({m["texture"]}) without UVs')
            for n in [m['texture']] + m['fx']:
                if n and txd_data is not None and n not in textures and n not in generic:
                    missing_textures.setdefault(n, set()).add(part)
    for n, parts in sorted(missing_textures.items()):
        add('missing texture', f'{n} ({", ".join(sorted(parts)[:4])}{"…" if len(parts) > 4 else ""})')
    return dff, names, textures


def read_mods_folder(folder, game, engine=None, out=None):
    """A mods' folder (a build, or the version folder it went into) as the game reads it: (data/orthros/mods.dat's lines,
    find(name) — a file of its images, the last image's first; None —, the generic dictionary's textures — default.dat's
    and mods.dat's TEXDICTION: what any vehicle finds when its own dictionary lacks them, EXTENDED_PIPELINES' find
    callback —); None without mods.dat. What it names and lacks added to `out` [(model, 'files', what)]."""
    folder, game = pathlib.Path(folder), pathlib.Path(game)
    out = [] if out is None else out
    roots = [pathlib.Path(engine) / 'gamefiles'] if engine else []
    roots += [folder, game]

    def game_file(rel):
        return next((p for p in (case_path(r, rel) for r in roots) if p), None)

    mods_dat = case_path(folder, 'data/orthros/mods.dat')
    if mods_dat is None:
        return None
    lines = [line.strip() for line in mods_dat.read_text(encoding='latin-1').splitlines()]
    images = []
    for line in lines:
        if line.upper().startswith('CDIMAGE '):
            img = case_path(folder, line[8:].strip())
            if img is None:
                out.append(('*', 'files', f'{line[8:].strip()} missing'))
                continue
            images.insert(0, rw.ImgReader(img.with_suffix('.dir'), img))  # (the last image's files win)
    generic = set()
    for rel in ['models/generic/wheels.txd', 'models/generic.txd'] + [l[11:].strip() for l in lines if l.upper().startswith('TEXDICTION ')]:
        p = game_file(rel)
        if p is None:
            out.append(('*', 'files', f'{rel} missing'))
            continue
        _, _, _, natives, _ = rw.txd_natives(p.read_bytes())
        generic |= {rw.Texture(raw).key for raw, _ in natives}

    def find(name):
        return next((img.read(name) for img in images if img.has(name)), None)
    find.images = images
    return lines, find, generic


def vehicle_defs(folder):
    """A mods' folder's added vehicles: data/orthros/vehicles.ide's cars lines, their fields."""
    ide = case_path(folder, 'data/orthros/vehicles.ide')
    defs, section = [], None
    for line in ide.read_text(encoding='latin-1').splitlines() if ide else []:
        line = line.split('#')[0].strip()
        if line.lower() in ('cars', 'end'):
            section = line.lower()
        elif section == 'cars' and line:
            defs.append([w.strip() for w in line.split(',')])
    return defs


# (what keeps a card's picture from being made, or frames it wrong: its textures — drawn white without them — do not)
PICTURE_FAMILIES = {'files', 'dictionary', 'vertices', 'mesh', 'size'}


def item_problems(folder, game, engine=None):
    """The arsenal's and the dressing's cards, whose pictures are drawn from their models (orthros_cards.h), read as the
    game reads them: data/orthros/weapons.dat's added weapons (their model and dictionary in the mods' images, their
    dictionary readable), skins.dat's added skins (their model there), and every other model of the images but the
    added vehicles' (vehicle_problems) with the dictionary of its name when there — model_problems' families that
    keep its picture from being made or frame it wrong (PICTURE_FAMILIES): [(model, family, what)]. (2026-12-01: the
    spiked bat's two stray vertices, 1e25 m away, framed its picture to a speck: the arsenal frames a weapon by every
    vertex.)"""
    out = []
    folder_read = read_mods_folder(folder, game, engine, out)
    if folder_read is None:
        return out
    _, find, generic = folder_read
    folder = pathlib.Path(folder)
    done = {d[1].lower() for d in vehicle_defs(folder)}
    pairs = []  # (model, its dictionary — None: not known —, whether the pair must be there)
    wdat = case_path(folder, 'data/orthros/weapons.dat')
    for line in wdat.read_text(encoding='latin-1').splitlines() if wdat else []:
        w = line.split()
        if len(w) > 26 and not line.startswith('#'):
            fields = dict(x.split('=', 1) for x in w[26:] if '=' in x)
            pairs.append((w[23], fields.get('txd', w[23]), True))
    sdat = case_path(folder, 'data/orthros/skins.dat')
    for line in sdat.read_text(encoding='latin-1').splitlines() if sdat else []:
        f = line.split('|')
        if f[0] == 'skin' and len(f) > 1:
            pairs.append((f[1], None, True))
    named = {m.lower() for m, _, _ in pairs}
    # (the map's buildings — the game's, a mod's that replaces one, the houses and interiors' (places.ide), the islands'
    # (islands.ide) —: no card)
    buildings = set()
    for ide in [case_path(folder, 'data/orthros/places.ide'), case_path(folder, 'data/orthros/islands.ide')] + sorted(pathlib.Path(game, 'data/maps').rglob('*')):
        if ide is None or ide.suffix.lower() != '.ide':
            continue
        section = None
        for line in ide.read_bytes().decode('latin-1').splitlines():
            w = line.split('#')[0].replace(',', ' ').split()
            if len(w) == 1 and w[0].lower() in ('objs', 'tobj', 'end', 'cars', 'peds', 'hier', '2dfx', 'weap', 'path'):
                section = w[0].lower()
            elif section in ('objs', 'tobj') and len(w) > 2 and w[0].isdigit():
                buildings.add(w[1].lower())
    named |= buildings
    for img in find.images:
        for name, _, _ in img.entries:
            stem, ext = os.path.splitext(name.lower())
            if ext == '.dff' and stem not in done and stem not in named:
                named.add(stem)
                pairs.append((stem, stem if find(stem + '.txd') is not None else None, False))
    for model, txd_name, needed in pairs:
        add = lambda family, what, model=model: family in PICTURE_FAMILIES and out.append((model, family, what))
        dff_data = find(model + '.dff')
        txd_data = find(txd_name + '.txd') if txd_name else None
        if needed and (dff_data is None or (txd_name and txd_data is None)):
            add('files', f'{"model" if dff_data is None else "dictionary"} not in the mods\' images')
            continue
        model_problems(dff_data, txd_data, generic, add)
    return out


def vehicle_problems(folder, game, engine=None):
    """Every added vehicle of a mods' folder (a build, or the version folder it went into), read as the game reads it
    — data/orthros/mods.dat's images, dictionaries and collisions, vehicles.ide's definitions, the game's generic
    dictionaries —, and what would show it wrong: [(model, family, what)]. Families: files (its model, dictionary or
    collision not there), dictionary (not read whole: its count, its device id), texture format (rwfiles'
    Texture.problems: what librw does not convert for WebGL), missing texture (a material's — or its MatFX pass' —
    texture in neither its dictionary nor the generic ones: drawn white), vertices (not finite or tens of metres away:
    the garage frames a card by every vertex), mesh (an index past the vertices, textured without UVs), frames (its
    kind's wheels' dummies; a car's driver's door, or HANDLING_NO_DOORS), wheels (own wheels not a unit across — the game scales them by the definition's wheel
    scale, which the physics takes as the wheel's size —, left and right not facing), lod (no "_vlo" part: nothing
    drawn past the detail distance, 70 m; a heavy part drawn at every distance), paint (more materials of a paint
    colour than the game's tables hold), glass (an opaque windscreen), collision (none, or its box far from the body's),
    size (a dictionary past 4 MB, a model past 12 MB), waterline (a boat whose sides stand under 0.25 m over the water
    the game floats it at: boat_waterline, boat_rim), watermask (a boat's water mask missing, under its water, or leaving
    a floor the water stands on uncovered: boat_water_mask, boat_floors)."""
    out = []
    folder_read = read_mods_folder(folder, game, engine, out)
    if folder_read is None:
        return out
    lines, find, generic = folder_read
    cols = {}
    for line in lines:
        if line.upper().startswith('COLFILE '):
            p = case_path(folder, line.split(None, 2)[2])
            for name, _, raw in rw.col_entries(p.read_bytes()) if p else []:
                cols.setdefault(name.lower(), raw)
    # (the planes — their handling's flag, the folder's handling.cfg —: their wheels measured against their main gear's)
    hp = case_path(folder, 'data/handling.cfg')
    flags = handling_flags(hp.read_bytes().decode('latin-1')) if hp else {}
    # (the boats' percent submerged: the folder's handling.cfg, else the game's)
    percents = {}
    hp = hp or case_path(game, 'data/handling.cfg')
    for line in hp.read_text(encoding='latin-1').splitlines() if hp else []:
        w = line.split()
        if len(w) > 30 and w[0][0] not in ';!$%':
            percents[w[0].upper()] = float(w[8])
    # (the boats' water masks: the folder's vehicles.dat)
    masks = {}
    vdat = case_path(folder, 'data/orthros/vehicles.dat')
    for line in vdat.read_text(encoding='utf-8').splitlines() if vdat else []:
        f = line.split('|')
        if f[0] == 'watermask' and len(f) >= 5:
            m = masks.setdefault(f[1].lower(), (float(f[2]), float(f[3]), []))
            for item in f[4].split(';'):
                y, xs = item.split(':')
                xl, xr = xs.split(',')
                m[2].append((float(y), float(xl), float(xr)))
    for d in vehicle_defs(folder):
        model, txd_name, kind = d[1], d[2], d[3].lower()
        wheel_scale = float(d[12]) if len(d) > 12 else 1.0
        plane = kind == 'car' and len(d) > 4 and bool(flags.get(d[4].upper(), 0) & HANDLING_IS_PLANE)
        problems = []
        add = lambda family, what: problems.append((model, family, what))
        dff_data, txd_data = find(model + '.dff'), find(txd_name + '.txd')
        if dff_data is None or txd_data is None:
            add('files', f'{"model" if dff_data is None else "dictionary"} not in the mods\' images')
            out += problems
            continue
        dff, names, textures = model_problems(dff_data, txd_data, generic, add)
        if dff is None:
            out += problems
            continue
        # its frames, by its kind
        for f in NEEDED_FRAMES.get(kind, ()):
            if f not in names:
                add('frames', f'no {f}')
        # (a car's driver's door: getting in and out opens it — CAutomobile::OpenDoor reads its frame unchecked, the
        # engine's memory then out of bounds (a plane made from a scenery object, a jet with a canopy) — unless its
        # handling says it has none, HANDLING_NO_DOORS: the doors missing, never opened)
        if kind == 'car' and 'door_lf_dummy' not in names and len(d) > 4 and not flags.get(d[4].upper(), 0) & HANDLING_NO_DOORS:
            add('frames', 'no door_lf_dummy, and its handling without HANDLING_NO_DOORS: getting in or out would open a door it has not')
        atomics = [(names[a['frame']], a) for a in dff.atomics if 0 <= a['frame'] < len(names)]
        detailed = any(rw.by_detail(n) == 'hi' for n, _ in atomics)
        wheels = rw.own_wheels(dff) if kind == 'car' else {}
        own = {id(a) for mine in wheels.values() for a in mine}
        if kind == 'car':
            # own wheels (revc-orthros-more-cars.patch's OwnWheelFind) a unit across, as the game's shared wheel: the
            # game scales them by the definition's wheel scale, which its physics takes for their size
            sizes = {i: rw.wheel_size(dff, i, mine) for i, mine in wheels.items()}
            sizes = {i: x for i, x in sizes.items() if x}
            if sizes:
                # (a car's wheels may differ a little: the NSX's; a plane's tail or nose wheel is smaller than its main
                # gear's: measured against its own axle's — rwfiles.wheel_reference)
                median, against = rw.wheel_reference(sizes, names, plane)
                if abs(median - 1.0) > 0.05:
                    add('wheels', f'its own wheels {median:.2f} across (drawn {median * wheel_scale:.2f} m, rolling as {wheel_scale:.2f} m)')
                for i, x in sizes.items():
                    if abs(x / against[i] - 1) > 0.25:
                        add('wheels', f'{names[i]}: its own wheel {x:.2f} across, the others {against[i]:.2f}')
            pos = {names[i]: dff.world_pos(i) for i, n in enumerate(names) if n in rw.CAR_WHEELS}
            for side in ('f', 'b'):
                l, r = pos.get(f'wheel_l{side}_dummy'), pos.get(f'wheel_r{side}_dummy')
                centre = l and r and abs(l[0]) < 0.05 and abs(r[0]) < 0.05  # (one wheel in the middle: a plane's)
                if l and r and not centre and not (l[0] < 0 < r[0] and abs(l[0] + r[0]) < 0.15 and abs(l[1] - r[1]) < 0.15):
                    add('wheels', f'wheel_l{side}/r{side}: at x {l[0]:.2f} and {r[0]:.2f}, y {l[1]:.2f} and {r[1]:.2f}')
            if not own and (len(d) < 12 or d[11] == '-1'):
                add('wheels', 'neither its own wheels nor a wheel model')
        # its levels of detail (rwfiles.vehicle_lods: what the build does about them)
        if kind in ('car', 'heli') and detailed:
            if not any(rw.by_detail(n) == 'vlo' for n, _ in atomics):
                add('lod', 'no "_vlo" part: nothing drawn past the detail distance')
            for n, a in atomics:
                if id(a) in own or rw.by_detail(n) or n in rw.COMPONENT_FRAMES or n.endswith('_dummy') or n.startswith('wh_'):
                    continue
                tris = dff.layout(a['geometry'])['triangles']
                if tris > ALWAYS_DRAWN_TRIANGLES:
                    add('lod', f'{n or "(no name)"}: {tris} triangles drawn at every distance (neither _hi nor _vlo)')
        # its paint: the game keeps a model's materials of the paint's two colours in tables of 24 and 20 — of 50 each since
        # revc-orthros-vext-rest2.patch (Vice Extended's IMPROVED_VEHICLES): a folder with more is for that release on —,
        # the last a zero, filled without a bound (CVehicleModelInfo::FindEditableMaterialList: one more writes past them)
        used = {a['geometry'] for a in dff.atomics if 0 <= a['geometry'] < len(dff.geometries)}
        mats = [m['colour'][:3] for gi in used for m in dff.geometry_materials(gi)]
        for colour, room, which in (((60, 255, 0), 49, 'first'), ((255, 0, 175), 49, 'second')):
            if mats.count(colour) > room:
                add('paint', f'{mats.count(colour)} materials of the {which} colour: the game keeps {room}')
        # its windscreen
        for n, a in atomics:
            if n == 'windscreen_hi_ok':
                mats = dff.geometry_materials(a['geometry'])
                see = any(m['colour'][3] < 255 or (m['texture'] in textures and textures[m['texture']].d3d) for m in mats)
                if mats and not see:
                    add('glass', 'windscreen_hi_ok: every material opaque')
        # its collision
        col = cols.get(model.lower())
        if col is None:
            add('files', 'no collision')
        else:
            box = struct.unpack_from('<10f', col, 32)
            cmin, cmax = box[4:7], box[7:10]
            bmin, bmax = dff.body_bounds()
            chassis = [a for n, a in atomics if n.startswith('chassis') and rw.by_detail(n) != 'vlo']
            pts = [dff.to_clump(a['frame'], v) for a in chassis for v in dff.geometry_vertices(a['geometry'])]
            pts = [p for p in pts if max(abs(c) for c in p) <= rw.STRAY]
            boxes = [(bmin, bmax)] + ([([min(p[k] for p in pts) for k in range(3)], [max(p[k] for p in pts) for k in range(3)])] if pts else [])
            if not all(math.isfinite(c) for c in box):
                add('collision', 'bounds not finite')
            elif bmin[0] < bmax[0]:
                # (against its body, or its chassis alone: a helicopter's rotors are parts of its body; a boat's
                # collision is its hull's, its masts, arches and radars above it — the game's own: the Marquis' 0.18 of
                # its height, the Rio's 0.26, the Predator's 0.49)
                for k, axis in enumerate('xyz'):
                    cs = cmax[k] - cmin[k]
                    low = 0.15 if kind == 'boat' and axis == 'z' else 0.6
                    if not any(low <= cs / max(hi[k] - lo[k], 1e-3) <= 1.6 for lo, hi in boxes):
                        add('collision', f'{axis}: {cs:.2f} m against the body\'s {bmax[k] - bmin[k]:.2f}')
                # its waterline, as the game floats it, against the top of its hull's sides: under 0.25 m — the game's
                # lowest, the Dinghy's, 0.38 — the sea comes over its deck
                percent = percents.get(d[4].upper())
                rim = boat_rim(dff) if kind == 'boat' and percent else None
                if rim is not None:
                    water = boat_waterline(cmin[2], cmax[2], percent)
                    if rim - water < 0.25:
                        add('waterline', f'its sides {rim - water:.2f} m over the water (the water at {water:.2f} with {percent} % '
                                         f'under, its sides\' top at {rim:.2f})')
                    # its water mask (vehicles.dat's watermask lines): there when its hull is cut over its waterline,
                    # over the water, over every floor inside it the water would stand on
                    mask = masks.get(model.lower())
                    if mask is None and boat_water_mask(dff, cmin[2], cmax[2], percent):
                        add('watermask', 'none: the sea drawn inside its hull')
                    elif mask is not None:
                        if mask[0] < water + 0.05:
                            add('watermask', f'at {mask[0]:.2f}, the water at {water:.2f}')
                        # (its outline follows the hull's: a stern well or a swim platform open to the sea stays
                        # wet — the Nagasaki Dinghy's outboards' well, 0.5 m², the Cartagena Delight's platform, 0.3 —;
                        # past 1 m², a floor inside the hull missed)
                        wet = [a for (x, y, z), a in boat_floors(dff) if z < water and not mask_covers(mask, x, y)]
                        if sum(wet) > 1.0:
                            add('watermask', f'{sum(wet):.1f} m² of floor under the water not under it')
        out += problems
    return out


# the game's buoyancy (cBuoyancy::ProcessBuoyancyBoat): a boat's collision box in nine columns, each its share of
# the box's volume (fBoatVolumeDistribution: an added boat's, the game's default), its weight carried when the water's
# depth over the box's bottom, d, gives sum((share * (d - (1 - share)))²) = 9 * height * percent / 100
BOAT_VOLUMES = (0.75, 0.9, 0.75, 0.95, 1.0, 0.95, 0.4, 0.7, 0.4)


def boat_waterline(zmin, zmax, percent):
    """The calm water's height in a boat's frame, the game floating it: its collision box's bottom and top, its
    handling's percent submerged."""
    target, lo, hi = 9 * (zmax - zmin) * percent / 100.0, 0.0, zmax - zmin
    for _ in range(50):
        d = (lo + hi) / 2
        if sum((f * (d - (1 - f))) ** 2 for f in BOAT_VOLUMES if d > 1 - f) < target:
            lo = d
        else:
            hi = d
    return zmin + lo


# A boat's water mask (revc-orthros-boats-waterline.patch: CBoat::RenderWaterOutPolys draws it after the boat, depth
# only, as the game's own quads for its boats — KeepWaterOutVertices —: the sea not drawn inside its hull)
MASK_OVER_WATER = 0.3    # (its height over the calm water: the swell's, the stern squatting under way, a boat's trim and roll)
MASK_LOWEST = 0.1        # (the lowest it goes over the calm water, the hull's outline open higher up)
MASK_CELL = 0.1          # (its cells' side, in metres)


def col_box(raw):
    """A collision entry's box's bottom and top (z): COL1's bounds radius, centre, min, max; COL2/3's min, max."""
    box = struct.unpack_from('<10f', raw, 32)
    return (box[6], box[9]) if raw[:4] == b'COLL' else (box[2], box[5])


def boat_water_mask(dff, zmin, zmax, percent):
    """A boat's mask: its hull cut over its waterline, filled where both its row's and its column's outermost crossings
    enclose a cell — an outline that follows the hull's: what lies past its transom, between its outboards, stays open
    water —, one cell in from it: (its height, its cell, its runs [(y, x left, x right)] — cells' centres; a row's runs
    left to right) — None without a cut. Its height: MASK_OVER_WATER over the calm water, else as high under it, down to
    MASK_LOWEST, as covers the floors under the water the outline there covers (0.2 m² more uncovered at most: a transom
    lower than the sides — the Yola's — leaves the outline open astern higher up), under its sides' top."""
    water = boat_waterline(zmin, zmax, percent)
    rim = boat_rim(dff)
    top = water + MASK_OVER_WATER if rim is None else min(water + MASK_OVER_WATER, rim - 0.05)
    parts = []
    for a in dff.atomics:
        if not 0 <= a['frame'] < len(dff.frames) or rw.by_detail(dff.name(a['frame']).lower()) == 'vlo':
            continue
        vs = [dff.to_clump(a['frame'], v) for v in dff.geometry_vertices(a['geometry'])]
        parts += [[vs[i] for i in t] for t in dff.geometry_triangles(a['geometry']) if max(t) < len(vs)]
    base = _mask_at(parts, min(top, water + MASK_LOWEST))
    if base is None:
        return None
    wet = [(x, y, a) for (x, y, z), a in boat_floors(dff) if z < water]

    def uncovered(m):
        return sum(a for x, y, a in wet if not mask_covers(m, x, y))
    least = uncovered(base) + 0.2
    h = top
    while h > water + MASK_LOWEST + 1e-6:
        m = _mask_at(parts, h)
        if m is not None and uncovered(m) <= least:
            return m
        h -= 0.05
    return base


def _mask_at(parts, h):
    """The mask of a hull (its triangles in its frame) cut at height h — boat_water_mask's —, or None."""
    segs = []
    for q in parts:
        cut = []
        for i in range(3):
            p0, p1 = q[i], q[(i + 1) % 3]
            if (p0[2] - h) * (p1[2] - h) < 0:
                f = (h - p0[2]) / (p1[2] - p0[2])
                cut.append((p0[0] + f * (p1[0] - p0[0]), p0[1] + f * (p1[1] - p0[1])))
        if len(cut) == 2:
            segs.append(cut)
    if not segs:
        return None
    c = MASK_CELL
    xs = [x for s in segs for x, _ in s]
    ys = [y for s in segs for _, y in s]
    x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
    nx, ny = int((x1 - x0) / c) + 1, int((y1 - y0) / c) + 1

    def crossings(axis, at):
        out = []
        for (ax, ay), (bx, by) in segs:
            u0, u1, v0, v1 = (ay, by, ax, bx) if axis == 'row' else (ax, bx, ay, by)
            if (u0 - at) * (u1 - at) < 0:
                out.append(v0 + (at - u0) / (u1 - u0) * (v1 - v0))
        return (min(out), max(out)) if len(out) >= 2 else None
    rows = [crossings('row', y0 + (j + 0.5) * c) for j in range(ny)]
    cols = [crossings('col', x0 + (i + 0.5) * c) for i in range(nx)]
    filled = [[False] * nx for _ in range(ny)]
    for j, r in enumerate(rows):
        for i, k in enumerate(cols):
            x, y = x0 + (i + 0.5) * c, y0 + (j + 0.5) * c
            # (a column the cut does not cross twice — a hull open at its ends, the LCS ferry's — left to its row)
            filled[j][i] = bool(r and r[0] < x < r[1] and (k is None or k[0] < y < k[1]))
    # (one cell in: a cell kept when its four neighbours are filled)
    inner = [[filled[j][i] and 0 < i < nx - 1 and 0 < j < ny - 1 and filled[j][i - 1] and filled[j][i + 1] and
              filled[j - 1][i] and filled[j + 1][i] for i in range(nx)] for j in range(ny)]
    runs = []
    for j in range(ny):
        i = 0
        while i < nx:
            if inner[j][i]:
                k = i
                while k + 1 < nx and inner[j][k + 1]:
                    k += 1
                runs.append((round(y0 + (j + 0.5) * c, 2), round(x0 + (i + 0.5) * c, 2), round(x0 + (k + 0.5) * c, 2)))
                i = k + 1
            else:
                i += 1
    return (round(h, 2), c, runs) if runs else None


def boat_floors(dff):
    """A boat's floors: its detailed parts' upward faces (over 0.9 of the vertical) inside its hull — 60 % of its half width,
    its length's middle 80 % —, over its hull's bottom: [((x, y, z) of each face's centre, its area)]."""
    bmin, bmax = dff.body_bounds()
    half, length = (bmax[0] - bmin[0]) / 2, bmax[1] - bmin[1]
    out = []
    for a in dff.atomics:
        if not 0 <= a['frame'] < len(dff.frames) or rw.by_detail(dff.name(a['frame']).lower()) == 'vlo':
            continue
        vs = [dff.to_clump(a['frame'], v) for v in dff.geometry_vertices(a['geometry'])]
        for t in dff.geometry_triangles(a['geometry']):
            if max(t) >= len(vs):
                continue
            p0, p1, p2 = (vs[i] for i in t)
            u = [p1[k] - p0[k] for k in range(3)]
            w = [p2[k] - p0[k] for k in range(3)]
            n = (u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0])
            ln = math.sqrt(sum(c * c for c in n))
            c = [(p0[k] + p1[k] + p2[k]) / 3 for k in range(3)]
            if ln > 1e-9 and abs(n[2]) / ln > 0.9 and abs(c[0]) < 0.6 * half and \
               bmin[1] + 0.1 * length < c[1] < bmax[1] - 0.1 * length and c[2] > bmin[2] + 0.25:
                out.append((tuple(c), ln / 2))
    return out


def mask_covers(mask, x, y):
    """A point of a boat's frame under its mask's cells."""
    h, c, runs = mask
    return any(abs(y - ry) <= c / 2 + 1e-6 and xl - c / 2 - 1e-6 <= x <= xr + c / 2 + 1e-6 for ry, xl, xr in runs)


def mask_lines(model, mask, width=440):
    """A mask's vehicles.dat lines: watermask|model|height|cell|y:xl,xr;… (a line under EachLine's 512 characters)."""
    h, c, runs = mask
    head, out, cur = f'watermask|{model}|{h:g}|{c:g}|', [], []
    for y, xl, xr in runs:
        item = f'{y:g}:{xl:g},{xr:g}'
        if cur and len(head) + len(';'.join(cur + [item])) > width:
            out.append(head + ';'.join(cur))
            cur = []
        cur.append(item)
    if cur:
        out.append(head + ';'.join(cur))
    return out


def boat_rim(dff):
    """The top of a boat's hull's sides in its frame: its detailed parts' vertices by its sides (past 85 % of its
    half width), along the middle of its length — the height most of them stay under (90 %); None without any."""
    bmin, bmax = dff.body_bounds()
    half, length = (bmax[0] - bmin[0]) / 2, bmax[1] - bmin[1]
    zs = []
    for a in dff.atomics:
        if not 0 <= a['frame'] < len(dff.frames) or rw.by_detail(dff.name(a['frame']).lower()) == 'vlo':
            continue
        for v in dff.geometry_vertices(a['geometry']):
            x, y, z = dff.to_clump(a['frame'], v)
            if abs(x) > 0.85 * half and bmin[1] + 0.3 * length < y < bmax[1] - 0.3 * length:
                zs.append(z)
    return sorted(zs)[int(0.9 * (len(zs) - 1))] if zs else None


_game_txds = {}


def game_vehicle_txds(src):
    """The game's vehicles' texture dictionaries (gta3.img, its default.ide's cars), as candidates read when asked."""
    if src.game is None:
        return []
    if 'names' not in _game_txds:
        names, section = [], None
        p = case_path(src.game, 'data/default.ide')
        for line in p.read_text(encoding='latin-1').splitlines() if p else []:
            line = line.split('#')[0].strip()
            if line.lower() in ('cars', 'end', 'objs', 'tobj', 'peds', 'weap', 'hier', 'path', '2dfx'):
                section = line.lower()
            elif section == 'cars' and line:
                names.append(line.split(',')[2].strip().lower())
        _game_txds['names'] = sorted(set(names))

    def read(n):
        if n not in _game_txds:
            try:
                _game_txds[n] = src.file(f'game-img:{n}.txd')
            except SystemExit:
                _game_txds[n] = b''
        return _game_txds[n]
    return [(f'the game\'s {n}.txd', (lambda n=n: read(n))) for n in _game_txds['names']]


def report_problems(problems, what='vehicles'):
    """Prints them by family; their number."""
    fams = {}
    for model, family, finding in problems:
        fams.setdefault(family, []).append((model, finding))
    for family, items in fams.items():
        print(f'{family}: {len({m for m, _ in items})} {what}, {len(items)} findings')
        for model, what in items:
            print(f'  {model}: {what}')
    return len(problems)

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
HANDLING_IS_BIKE, HANDLING_IS_HELI, HANDLING_IS_PLANE, HANDLING_NO_DOORS = 0x10000, 0x20000, 0x40000, 0x10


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
            if f.get('fillOnly'):
                # (only the names the image has none of yet: a pack's files kept over a later one's - the HD pedestrians
                # over Vice Extended's pedestrians' colours)
                have = {n.lower() for n, _ in image_files[img['name']]}
                found = [(n, data) for n, data in found if n.lower() not in have]
            if f.get('extension'):
                # (a game's skin a mod replaces - its model, or its dictionary: Vice Extended's colours -: its badge)
                skin_extensions += [(n[:-4], f['extension']) for n, _ in found if n.lower().endswith(('.dff', '.txd'))]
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
    # (the textures every model finds when its own dictionary lacks them: the generic dictionary — the engine's and
    # the game's, default.dat's wheels, the recipe's TEXDICTION ones, written above)
    generic = set()
    for root, rel in [(pathlib.Path(args.engine) / 'gamefiles', 'models/generic.txd'), (pathlib.Path(args.game), 'models/generic.txd'),
                      (pathlib.Path(args.game), 'models/generic/wheels.txd')] + [(out, p) for p in recipe.get('texdictions', [])]:
        p = case_path(root, rel)
        if p:
            count, _, _, natives, _ = rw.txd_natives(p.read_bytes())
            generic |= {rw.Texture(raw).key for raw, _ in natives[:count]}
    if recipe.get('extensions'):
        lines = ['# Orthros\' extensions (tools/re3/mods.py): extension|id|badge en|badge fr|name en|name fr']
        lines += ['extension|' + '|'.join(e) for e in recipe['extensions']]
        write(out, 'data/orthros/extensions.dat', ('\n'.join(lines) + '\n').encode('utf-8'), made)
    boat_models = {}  # (the boats' models as written: their water masks — boat_water_mask)
    for v in added:
        if v['id'] in ids:
            raise SystemExit(f'{v["model"]}: id {v["id"]} twice')
        ids.add(v['id'])
        txd = src.file(v['txd'])
        if v.get('txdResize'):  # (a vehicle's dictionary lightened: {size, dxt, mips})
            txd = lightened(txd, v['txdResize'])
        # its model as the game draws it well (rwfiles.dff_for_game: its stray vertices, its parts drawn by detail, its
        # own wheels a unit across — its definition's wheel scale the size they are drawn at)
        fields = [f.strip() for f in v['ide'].split(',')]
        kind = fields[0].lower()
        scale = float(fields[9]) if kind == 'car' and len(fields) > 9 else None
        # (a plane's — its handling's flag —: its own wheels measured against its main gear's, its tail or nose wheel
        # smaller)
        dff, new_scale, notes = rw.dff_for_game(src.file(v['dff']), kind, scale, plane=vehicle_type(v) == 'plane')
        if scale is not None and new_scale != scale:
            v['ide'] = ', '.join(fields[:9] + [f'{new_scale:g}'] + fields[10:])
        # its dictionary with what its model asks for (rwfiles.txd_completed): from the game's dictionary of the
        # vehicle it was made to replace (its file's name), then its pack's other dictionaries — unless its entry says
        # where (`texturesFrom`: a fragment's tool did it, more_cars.py)
        candidates = v.get('texturesFrom')
        if candidates is None:
            candidates = []
            sid, _, path = v['txd'].partition(':')
            stem = pathlib.PurePosixPath(path.replace('\\', '/')).stem
            if src.game is not None:
                try:
                    candidates.append((f'the game\'s {stem}.txd', src.file(f'game-img:{stem}.txd')))
                except SystemExit:
                    pass
            if sid not in ('game', 'game-img', 'engine'):
                root = src.folder(sid)
                own = {p.name.lower() for p in [root / path]}
                candidates += [(f'{sid}:{p.relative_to(root)}', p.read_bytes()) for p in sorted(root.rglob('*'))
                               if p.is_file() and p.suffix.lower() == '.txd' and str(p.relative_to(root)).lower() != path.lower().replace('\\', '/')]
            candidates += game_vehicle_txds(src)
        else:
            candidates = [(c, src.file(c)) for c in candidates]
        # (a texture its model names that is nowhere — its archive, its pack, the game —, said so by its entry
        # (`texturesNowhere`): its materials made untextured, as the engine draws them)
        if v.get('texturesNowhere'):
            d = rw.Dff(dff)
            if d.drop_textures(v['texturesNowhere']):
                dff = d.bytes()
                notes.append(f'{", ".join(v["texturesNowhere"])} nowhere: its materials untextured')
        txd, taken, missing = rw.txd_completed(rw.txd_for_game(txd), rw.Dff(dff).wanted_textures(), generic, candidates)
        notes += [f'{n} from {w}' for n, w in taken]
        if notes:
            print(f'{v["model"]}: ' + '; '.join(notes))
        image_files[v['image']] += [(v['model'] + '.dff', dff), (v.get('txdName', v['model']) + '.txd', txd)]
        if kind == 'boat':
            boat_models[v['model']] = dff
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
        text = text_handling = lines_with_end(handling, 'handling', lines, ';the end')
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

    # (texts: the added vehicles' names, the recipe's own — the islands' zones' names)
    text = ['# Orthros\' mods\' texts (tools/re3/mods.py): KEY|English|French']
    keys = set()
    for v in added:
        key = v['ide'].replace(',', ' ').split()[2]
        text.append(f'{key}|{v["name"]["en"]}|{v["name"]["fr"]}')
        keys.add(key.lower())
    for key, en, fr in recipe.get('texts', []):
        if key.lower() in keys:
            raise SystemExit(f'text {key} twice')
        keys.add(key.lower())
        text.append(f'{key}|{en}|{fr}')
    if len(text) > 1:
        write(out, 'data/orthros/text.dat', ('\n'.join(text) + '\n').encode('utf-8'), made)

    if added:
        # the definitions
        ide = ['# Orthros\' added vehicles (tools/re3/mods.py): their model numbers are Orthros\' own.', 'cars']
        for v in sorted(added, key=lambda v: v['id']):
            ide.append(f'{v["id"]}, {v["model"]}, {v.get("txdName", v["model"])}, {v["ide"]}')
        ide.append('end')
        write(out, 'data/orthros/vehicles.ide', ('\r\n'.join(ide) + '\r\n').encode('latin-1'), made)
        mods_dat.append('IDE DATA\\ORTHROS\\VEHICLES.IDE')
        # their collisions, each under its model's name
        cols, boat_boxes = b'', {}
        for v in added:
            data = src.file(v['col']['from'])
            entries = {n.lower(): (n, four, raw) for n, four, raw in rw.col_entries(data)}
            want = v['col'].get('name', v['model']).lower()
            if want not in entries:
                raise SystemExit(f'{v["model"]}: no collision {want} in {v["col"]["from"]} ({sorted(entries)[:10]})')
            n, four, raw = entries[want]
            boat_boxes[v['model']] = col_box(raw)
            raw = bytearray(raw)
            raw[8:30] = v['model'].encode('latin-1').ljust(22, b'\0')
            cols += bytes(raw)
        write(out, 'models/orthros/vehicles.col', cols, made)
        mods_dat.append('COLFILE 0 MODELS\\ORTHROS\\VEHICLES.COL')
        # the garage
        dat = ['# Orthros\' added vehicles for the garage (tools/re3/mods.py, orthros_mods.h):',
               '# vehicle|model|kind|sound|notes|role|patrol|extension',
               '# a boat\'s water mask: watermask|model|height|cell|y:x left,x right;… (boat_water_mask)']
        for k in vehicles.get('kinds', []):
            dat.append('kind|' + '|'.join(k))
        for v in added:
            # (the vanilla vehicle it plays, and whether it patrols in its place: orthros_vehicles.h; the extension it
            # comes from: the grids' badge and filter)
            dat.append(f'vehicle|{v["model"]}|{v["kind"]}|{v["sound"]}|{v.get("notes", "")}|{v.get("role", "")}|'
                       f'{1 if v.get("patrol") else 0}|{v.get("extension", "")}')
        # (each boat's water mask: the sea not drawn inside its hull — revc-orthros-boats-waterline.patch)
        percents = {}
        for line in text_handling.splitlines():
            w = line.split()
            if len(w) > 30 and w[0][0] not in ';!$%':
                percents[w[0].upper()] = float(w[8])
        for v in added:
            if v['model'] not in boat_models:
                continue
            handling_name = v['ide'].replace(',', ' ').split()[1].upper()
            zmin, zmax = boat_boxes[v['model']]
            mask = boat_water_mask(rw.Dff(boat_models[v['model']]), zmin, zmax, percents.get(handling_name, 15.0))
            if mask:
                dat += mask_lines(v['model'], mask)
                print(f'{v["model"]}: its water mask at {mask[0]:g} m, {len(mask[2])} runs')
            else:
                print(f'{v["model"]}: no water mask (its hull not cut over its waterline)')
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
    # (the houses and interiors — tools/re3/places.py —: their buildings' definitions and collisions, then their scenes,
    # mods.dat's SCENE lines, Orthros' own: loaded once the game's level is — orthros_mods.h)
    for path in recipe.get('ides', []):
        mods_dat.append('IDE ' + path.upper().replace('/', chr(92)))
    for path in recipe.get('colfiles', []):
        mods_dat.append('COLFILE 0 ' + path.upper().replace('/', chr(92)))
    for path in recipe.get('scenes', []):
        mods_dat.append('SCENE ' + path.upper().replace('/', chr(92)))
    # (Orthros' own data files the engine reads: the mods' lands' zones and joins, their places)
    for key, word in (('zoneFiles', 'ZONES'), ('placeFiles', 'PLACES')):
        for path in recipe.get(key, []):
            if path.lower() not in made:
                raise SystemExit(f'{key}: {path} not written by the recipe\'s files')
            mods_dat.append(f'{word} ' + path.upper().replace('/', chr(92)))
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
    # every added vehicle read back as the game reads it (vehicle_problems): a build that would show one wrong fails
    if report_problems(vehicle_problems(out, args.game, args.engine)):
        raise SystemExit(f'{out}: its added vehicles would show wrong (above)')
    print(f'{len(added)} added vehicles read as the game reads them: nothing wrong')
    # the arsenal's and the dressing's models too (item_problems): a card without its picture fails the build
    if report_problems(item_problems(out, args.game, args.engine), 'models'):
        raise SystemExit(f'{out}: a weapon\'s or a skin\'s picture would not be made, or framed wrong (above)')
    print('the weapons\' and skins\' models read as the game reads them: every picture can be made')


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
    if args.built:
        if not args.game:
            raise SystemExit('--built needs --game')
        if report_problems(vehicle_problems(args.built, args.game, args.engine)):
            raise SystemExit(f'{args.built}: its added vehicles would show wrong (above)')
        print(f'{args.built}: every added vehicle read as the game reads it, nothing wrong')
        if report_problems(item_problems(args.built, args.game, args.engine), 'models'):
            raise SystemExit(f'{args.built}: a weapon\'s or a skin\'s picture would not be made, or framed wrong (above)')
        print(f'{args.built}: the weapons\' and skins\' models read as the game reads them, every picture can be made')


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
    c.add_argument('--built', help='a built folder (or the version folder it went into): its added vehicles\' files '
                   'and its weapons\' and skins\' models checked as the game reads them (vehicle_problems, '
                   'item_problems; build does it too)')
    c.add_argument('--engine', help='the engine release (its gamefiles/ over the version\'s: its generic.txd)')
    i = sub.add_parser('img-list')
    i.add_argument('img')
    args = p.parse_args()
    {'build': build, 'check': check, 'img-list': img_list}[args.cmd](args)


if __name__ == '__main__':
    main()
