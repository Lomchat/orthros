#!/usr/bin/env python3
"""Orthros' Vice City: the vehicles added to the game from mods (docs/browser-ports.md, "More cars", "Boats", "Planes")
— the tool of the mods' recipe fragments tools/re3/mods/more-cars.json, boats.json and planes.json ("tool": "more_cars"), called by
tools/re3/mods.py build when the recipe includes them. A fragment's `name` names its source and its files ("more-cars"
by default), its `ids` [first, past the last] bounds its numbers ([1, 6500] by default), its `extensions` go to the
mods' list.

The fragment says, for each added vehicle, the mod archive it comes from (an installer folder of
data/installers/vice-city-mods/ and its receipt's sha256), the files in it, the Vice City vehicle the mod was made to
replace, its real figures, names, colours, garage kind (what it is) and extension (the pack or game it comes from),
traffic class, role. `fragment` reads them and the game's own
files (read only: gta3.img for the replaced vehicles' models, vehicles.col for their collisions, handling.cfg,
default.ide and carcols.dat), writes into a new scratch folder

  models/<model>.dff, .txd            the vehicles' models (San Andreas' parts renamed as Vice City names them, its light
                                      materials made plain, its embedded collision taken out) and texture dictionaries
                                      (as the game reads them: rwfiles.txd_for_game)
  models/coll/orthros-<name>.col      their collisions (COL1): the mod's own, San Andreas' embedded COL3 converted, else
                                      the replaced vehicle's fitted to the new body's box
  models/orthros-<name>-generic.txd   the textures other games keep in a shared dictionary (San Andreas' vehicle.txd):
                                      laid over the game's generic one (TEXDICTION), found by any model lacking them

and returns the part of the recipe mods.py merges: sources, files, texdictions, images, vehicles (added — IDE fields,
handling lines — a boat's own "%" line too, its base's with `boat`'s figures over it; a plane's flying line, "$" and
its 18 figures, `handling.fly` —, colours as the game palette's nearest, names, kind, extension, sound — `sound`, else
its role's, else the replaced vehicle's —, notes, role and patrol), extensions.

What a model needs made right, by its entry: `renameFrames` [[from, to]], `dropParts` [frame] (their atomics and the
geometries no other draws: a San Andreas plane's blurred propeller disc, a broken far model), `addFrames` {name: [x, y,
z]} (under the root: the wheel dummies of a model made with others), `frameAt` {name: [x, y, z]} (a frame moved in its
parent's space), `smallWheels` {dummy: {size, from}} (a plane's tail or nose wheel smaller than its main gear's —
`mainWheel` metres across, else `wheelScale`: small_wheels), `colFrom` {source, col, dff} (another model's collision
fitted to the body: a jet's for a jet), `colFloor` (the collision's spheres kept above that height: the wheels carry it).

The archives are untrusted data: read with the system's libarchive into memory, nothing in them executed; the models
rewritten only through a RenderWare chunk parser. The same inputs give the same files (no time, no randomness).
"""
import ctypes, hashlib, json, math, os, struct, sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import rwfiles as rw  # noqa: E402


# ---------------------------------------------------------------- archives (libarchive, in memory)
_la = None
def libarchive():
    global _la
    if _la: return _la
    la = ctypes.CDLL('libarchive.so.13')
    la.archive_read_new.restype = ctypes.c_void_p
    for f in ('archive_read_support_format_all', 'archive_read_support_filter_all', 'archive_read_free'):
        getattr(la, f).argtypes = [ctypes.c_void_p]
    la.archive_read_open_memory.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
    la.archive_read_next_header.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)]
    la.archive_entry_pathname.restype = ctypes.c_char_p; la.archive_entry_pathname.argtypes = [ctypes.c_void_p]
    la.archive_entry_filetype.restype = ctypes.c_uint; la.archive_entry_filetype.argtypes = [ctypes.c_void_p]
    la.archive_read_data.restype = ctypes.c_ssize_t
    la.archive_read_data.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_size_t]
    la.archive_error_string.restype = ctypes.c_char_p; la.archive_error_string.argtypes = [ctypes.c_void_p]
    _la = la
    return la

def archive_members(data):
    """{path with '/' separators: bytes} of an archive's regular files (zip, rar 4/5, 7z...)."""
    la = libarchive(); a = la.archive_read_new()
    la.archive_read_support_format_all(a); la.archive_read_support_filter_all(a)
    buf = ctypes.create_string_buffer(data, len(data))
    if la.archive_read_open_memory(a, buf, len(data)) != 0:
        raise ValueError('archive: ' + str(la.archive_error_string(a)))
    out, e, chunk = {}, ctypes.c_void_p(), ctypes.create_string_buffer(1 << 20)
    try:
        while True:
            r = la.archive_read_next_header(a, ctypes.byref(e))
            if r == 1: break
            if r < -20: raise ValueError('archive header: ' + str(la.archive_error_string(a)))
            name = la.archive_entry_pathname(e).decode('utf-8', 'replace').replace('\\', '/')
            if la.archive_entry_filetype(e) != 0o100000: continue
            parts = []
            while True:
                k = la.archive_read_data(a, chunk, len(chunk))
                if k < 0: raise ValueError(f'archive data {name}: ' + str(la.archive_error_string(a)))
                if k == 0: break
                parts.append(chunk.raw[:k])
            out[name] = b''.join(parts)
    finally:
        la.archive_read_free(a)
    return out

def archive_of(folder, spec):
    """An installer folder's archive (its path, its bytes), checked against its receipt and the spec's sha256."""
    rec = json.load(open(os.path.join(folder, 'receipt.json')))
    path = os.path.join(folder, rec['fileName'])
    data = open(path, 'rb').read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != rec['sha256'] or digest != spec['sha256']:
        sys.exit(f'{path}: sha256 {digest} differs from its receipt or the spec')
    return path, data

class Source:
    """An installer folder's archive, checked; members found case-insensitively, a nested archive's members as
    '<archive>/<member>'."""
    def __init__(self, folder, spec):
        self.path, data = archive_of(folder, spec)
        self.members = archive_members(data)
        self.lower = {k.lower(): k for k in self.members}
    def get(self, name):
        key = name.replace('\\', '/').lower()
        if key in self.lower: return self.members[self.lower[key]]
        # inside a nested archive: "<archive path>/<member>"
        for k, v in list(self.lower.items()):
            if key.startswith(k + '/') and k.endswith(('.7z', '.rar', '.zip')):
                inner = archive_members(self.members[v])
                for ik, iv in inner.items(): self.members[v + '/' + ik] = iv; self.lower[(v + '/' + ik).lower()] = v + '/' + ik
                if key in self.lower: return self.members[self.lower[key]]
        sys.exit(f'member {name} not found (have: {sorted(self.members)[:40]})')

# ---------------------------------------------------------------- RenderWare chunks (rwfiles': one reader for every tool)
Chunk, parse_chunks, write_chunks, rw_version, Dff = rw.Chunk, rw.parse_chunks, rw.write_chunks, rw.rw_version, rw.Dff

def txd_textures(chunks):
    """{lower-case name: TextureNative chunk} of a texture dictionary."""
    out = {}
    for c in chunks[0].find(0x15):
        out[c.kids[0].data[8:40].split(b'\0')[0].decode('latin-1').lower()] = c
    return out

def txd_of(textures, version):
    """A texture dictionary of these TextureNative chunks (D3D8/9: device 0)."""
    return write_chunks([Chunk(0x16, version, kids=[Chunk(0x1, version, struct.pack('<HH', len(textures), 0))] + textures +
                                               [Chunk(0x3, version, kids=[])])])

def txd_with(txd_bytes, wanted, shared_bytes):
    """A dictionary with the textures its model wants and it lacks taken from a shared one (the other games keep
    their vehicles' common textures in one dictionary the engine loads for all of them; Vice City has none)."""
    top = parse_chunks(txd_bytes); have = txd_textures(top)
    shared = txd_textures(parse_chunks(shared_bytes))
    add = [shared[n] for n in sorted(wanted) if n not in have and n in shared]
    if not add: return txd_bytes
    d = top[0]; st = d.kids[0]
    count, device = struct.unpack_from('<HH', st.data, 0)
    st.data = struct.pack('<HH', count + len(add), device) + st.data[4:]
    pos = max(i for i, k in enumerate(d.kids) if k.type == 0x15) + 1
    d.kids[pos:pos] = add
    return write_chunks(top)

# San Andreas' light materials (its engine colours them by the lights' state): plain white for Vice City's
SA_LIGHT_COLOURS = {(255, 175, 0), (0, 255, 200), (185, 255, 0), (255, 60, 0)}
SA_PART_NAMES = ('bonnet', 'boot', 'door_lf', 'door_rf', 'door_lr', 'door_rr', 'bump_front', 'bump_rear',
                 'windscreen', 'wing_lf', 'wing_rf', 'wing_lr', 'wing_rr')

def convert_sa_names(dff):
    """San Andreas' part names to Vice City's: chassis -> chassis_hi, <part>_ok/_dam -> <part>_hi_ok/_hi_dam (the
    engine picks the parts' detail level and damage by these names)."""
    for i in range(len(dff.frames)):
        n = dff.name(i)
        if n == 'chassis': dff.rename(i, 'chassis_hi')
        for p in SA_PART_NAMES:
            if n in (p + '_ok', p + '_dam'): dff.rename(i, p + '_hi' + n[len(p):])

def neutral_sa_lights(dff):
    for st in dff.materials():
        if tuple(st.data[4:7]) in SA_LIGHT_COLOURS:
            st.data = st.data[:4] + bytes([255, 255, 255]) + st.data[7:]

def drop_geometry(dff, gi):
    """A geometry no atomic draws any more taken out of the clump (the atomics' indices past it one less)."""
    if any(a['geometry'] == gi for a in dff.atomics):
        return
    gl = dff.clump.find(0x1A)[0]
    gl.kids = [k for k in gl.kids if k is not dff.geometries[gi]]
    gl.kids[0].data = struct.pack('<i', struct.unpack_from('<i', gl.kids[0].data, 0)[0] - 1) + gl.kids[0].data[4:]
    del dff.geometries[gi]
    for a in dff.atomics:
        if a['geometry'] > gi:
            a['geometry'] -= 1
            st = bytearray(a['chunk'].kids[0].data); struct.pack_into('<i', st, 4, a['geometry']); a['chunk'].kids[0].data = bytes(st)

def _frame_pos(dff, i, pos):
    st = dff.clump.find(0xE)[0].kids[0]
    data = bytearray(st.data); struct.pack_into('<3f', data, 4 + 56 * i + 36, *pos); st.data = bytes(data)
    dff.frames[i]['pos'] = tuple(pos)

def small_wheels(dff, v):
    """A plane's tail or nose wheel smaller than its main gear's — `smallWheels` {dummy: {size, from}} —: the game
    rolls every wheel on the definition's one size (its wheel scale: the main gear's, `wheelScale`, metres across) and
    draws a dummy's own wheel scaled by it (rwfiles.normalise_wheels keeps a plane's smaller pair so, `axles`). The
    small wheel: `from`'s wheel copied — its own geometry, made `size` across, centred — onto the dummy, else the
    dummy's own; its dummy raised by the two radii's difference and the wheel lowered by as much under it — the game
    puts a wheel's centre a radius of the main gear above the ground: the tail rests where the model has it, its small
    wheel drawn on the ground, where its strut is."""
    main = float(v.get('mainWheel', v.get('wheelScale', 0)) or 0)  # (metres across: `mainWheel`, else the wheel scale)
    for dname, sw in v.get('smallWheels', {}).items():
        names = [dff.name(i) for i in range(len(dff.frames))]
        di = names.index(dname)
        delta = (main - sw['size']) / 2
        assert delta > 0, (v['model'], dname, 'a small wheel is smaller than the main gear\'s')
        p = dff.frames[di]['pos']
        _frame_pos(dff, di, (p[0], p[1], p[2] + delta))
        if sw.get('from'):
            src = next(a for a in dff.atomics if names[a['frame']] == sw['from'])
            g = rw.parse_chunks(rw.write_chunks([dff.geometries[src['geometry']]]))[0]
            lay = dff.layout(src['geometry'])
            st = bytearray(g.kids[0].data)
            vs = [struct.unpack_from('<3f', st, lay['targets'][0][1] + 12 * k) for k in range(lay['vertices'])]
            lo = [min(x[k] for x in vs) for k in range(3)]; hi = [max(x[k] for x in vs) for k in range(3)]
            c = [(lo[k] + hi[k]) / 2 for k in range(3)]
            k_ = sw['size'] / max(hi[1] - lo[1], hi[2] - lo[2])
            for sphere, vo, _ in lay['targets']:
                if vo is not None:
                    for k in range(lay['vertices']):
                        x = struct.unpack_from('<3f', st, vo + 12 * k)
                        struct.pack_into('<3f', st, vo + 12 * k, *((x[j] - c[j]) * k_ for j in range(3)))
                struct.pack_into('<4f', st, sphere, 0.0, 0.0, 0.0, struct.unpack_from('<f', st, sphere + 12)[0] * k_)
            g.kids[0].data = bytes(st)
            gi = rw._add_geometry(dff, g)
            fi = rw._add_frame(dff, dname[:-6] + '_small', di, (1, 0, 0, 0, 1, 0, 0, 0, 1), (0.0, 0.0, -delta))
            rw._add_atomic(dff, fi, src, gi)
        else:
            for i, f in enumerate(dff.frames):
                if f['parent'] == di and any(a['frame'] == i for a in dff.atomics):
                    _frame_pos(dff, i, (f['pos'][0], f['pos'][1], f['pos'][2] - delta))

# ---------------------------------------------------------------- collisions
def read_cols(buf):
    out, o = [], 0
    while o + 8 <= len(buf):
        fourcc = buf[o:o + 4]
        if fourcc not in (b'COLL', b'COL2', b'COL3'): break
        size = struct.unpack_from('<I', buf, o + 4)[0]; b = buf[o + 8:o + 8 + size]; o += 8 + size
        e = {'name': b[:22].split(b'\0')[0].decode('latin-1'), 'spheres': [], 'boxes': [], 'verts': [], 'faces': []}
        if fourcc == b'COLL':
            r, cx, cy, cz, x0, y0, z0, x1, y1, z1 = struct.unpack_from('<10f', b, 24)
            e['bounds'] = [[x0, y0, z0], [x1, y1, z1], [cx, cy, cz], r]
            p = 64; n = struct.unpack_from('<I', b, p)[0]; p += 4
            for _ in range(n):
                rr, sx, sy, sz = struct.unpack_from('<4f', b, p); e['spheres'].append([[sx, sy, sz], rr, b[p + 16:p + 20]]); p += 20
            n = struct.unpack_from('<I', b, p)[0]; p += 4 + 24 * n
            n = struct.unpack_from('<I', b, p)[0]; p += 4
            for _ in range(n):
                e['boxes'].append([list(struct.unpack_from('<3f', b, p)), list(struct.unpack_from('<3f', b, p + 12)), b[p + 24:p + 28]]); p += 28
            n = struct.unpack_from('<I', b, p)[0]; p += 4
            for _ in range(n): e['verts'].append(list(struct.unpack_from('<3f', b, p))); p += 12
            n = struct.unpack_from('<I', b, p)[0]; p += 4
            for _ in range(n):
                a, bb, c = struct.unpack_from('<3I', b, p); e['faces'].append([a, bb, c, b[p + 12:p + 16]]); p += 16
        else:
            x0, y0, z0, x1, y1, z1, cx, cy, cz, r = struct.unpack_from('<10f', b, 24)
            e['bounds'] = [[x0, y0, z0], [x1, y1, z1], [cx, cy, cz], r]
            ns, nb, nf = struct.unpack_from('<HHH', b, 64)
            osph, obox, _, overt, oface = struct.unpack_from('<5I', b, 76)
            # (offsets count from the entry's size field: 4 bytes before b)
            for i in range(ns):
                q = osph - 4 + 20 * i
                sx, sy, sz, rr = struct.unpack_from('<4f', b, q); e['spheres'].append([[sx, sy, sz], rr, b[q + 16:q + 20]])
            for i in range(nb):
                q = obox - 4 + 28 * i
                e['boxes'].append([list(struct.unpack_from('<3f', b, q)), list(struct.unpack_from('<3f', b, q + 12)), b[q + 24:q + 28]])
            top = -1
            for i in range(nf):
                q = oface - 4 + 8 * i
                a, bb, c, mat, light = struct.unpack_from('<HHHBB', b, q)
                e['faces'].append([a, bb, c, bytes([mat, 0, 0, light])]); top = max(top, a, bb, c)
            for i in range(top + 1):
                x, y, z = struct.unpack_from('<3h', b, overt - 4 + 6 * i); e['verts'].append([x / 128.0, y / 128.0, z / 128.0])
        out.append(e)
    return out

def write_col1(e):
    name = e['name'].encode('latin-1')[:21].ljust(24, b'\0')
    (x0, y0, z0), (x1, y1, z1), (cx, cy, cz), r = e['bounds']
    b = bytearray(name + struct.pack('<10f', r, cx, cy, cz, x0, y0, z0, x1, y1, z1))
    b += struct.pack('<I', len(e['spheres']))
    for c, rr, surf in e['spheres']: b += struct.pack('<4f', rr, *c) + bytes(surf)
    b += struct.pack('<II', 0, len(e['boxes']))
    for mn, mx, surf in e['boxes']: b += struct.pack('<6f', *mn, *mx) + bytes(surf)
    b += struct.pack('<I', len(e['verts']))
    for v in e['verts']: b += struct.pack('<3f', *v)
    b += struct.pack('<I', len(e['faces']))
    for a, bb, c, surf in e['faces']: b += struct.pack('<3I', a, bb, c) + bytes(surf)
    return b'COLL' + struct.pack('<I', len(b)) + bytes(b)

def fit_col(template, src_box, dst_box, name):
    """A collision made for one body (its box src_box) moved and scaled per axis onto another's (dst_box)."""
    s = [(dst_box[1][k] - dst_box[0][k]) / max(1e-3, src_box[1][k] - src_box[0][k]) for k in range(3)]
    c0 = [(src_box[0][k] + src_box[1][k]) / 2 for k in range(3)]; c1 = [(dst_box[0][k] + dst_box[1][k]) / 2 for k in range(3)]
    f = lambda p: [(p[k] - c0[k]) * s[k] + c1[k] for k in range(3)]
    rs = min(s)
    e = {'name': name, 'spheres': [[f(c), r * rs, surf] for c, r, surf in template['spheres']],
         'boxes': [[f(mn), f(mx), surf] for mn, mx, surf in template['boxes']],
         'verts': [f(v) for v in template['verts']], 'faces': [list(x) for x in template['faces']]}
    return bounded(e)

def bounded(e):
    pts = [v for v in e['verts']] + [b[0] for b in e['boxes']] + [b[1] for b in e['boxes']]
    for c, r, _ in e['spheres']: pts += [[c[0] - r, c[1] - r, c[2] - r], [c[0] + r, c[1] + r, c[2] + r]]
    mn = [min(p[k] for p in pts) for k in range(3)]; mx = [max(p[k] for p in pts) for k in range(3)]
    c = [(mn[k] + mx[k]) / 2 for k in range(3)]
    e['bounds'] = [mn, mx, c, math.sqrt(sum((mx[k] - c[k]) ** 2 for k in range(3)))]
    return e

# ---------------------------------------------------------------- the game's files
class Game:
    def __init__(self, base):
        self.base = base
        d = open(self.path('models/gta3.dir'), 'rb').read()
        self.dir = {}
        for i in range(len(d) // 32):
            off, size = struct.unpack_from('<II', d, 32 * i)
            self.dir[d[32 * i + 8:32 * i + 32].split(b'\0')[0].decode('latin-1').lower()] = (off, size)
        self.cols = {e['name'].lower(): e for e in read_cols(open(self.path('models/coll/vehicles.col'), 'rb').read())}
        self.handling, self.boat_handling = {}, {}
        for line in open(self.path('data/handling.cfg'), encoding='latin-1'):
            w = line.split()
            if w and line[0] not in ';!$%' and len(w) >= 33: self.handling[w[0]] = w
            if w and w[0] == '%' and len(w) >= 16: self.boat_handling[w[1]] = w  # (a boat's own: "% NAME …")
        self.ide = {}
        sec = None
        for line in open(self.path('data/default.ide'), encoding='latin-1'):
            l = line.split('#')[0].strip()
            if l in ('cars', 'end'): sec = l; continue
            if sec == 'cars' and l:
                w = [x.strip() for x in l.split(',')]
                self.ide[w[1].lower()] = w
        self.vehicle_txds = sorted({w[2].lower() for w in self.ide.values()} & {n[:-4] for n in self.dir if n.endswith('.txd')})
        # (the textures any model finds when its own dictionary lacks them: the generic dictionary's)
        self.generic = set()
        for rel in ('models/generic.txd', 'models/generic/wheels.txd'):
            if os.path.exists(self.path(rel)):
                count, _, _, natives, _ = rw.txd_natives(open(self.path(rel), 'rb').read())
                self.generic |= {rw.Texture(raw).key for raw, _ in natives[:count]}
        self.colours, self.carcols = [], {}
        sec = None
        for line in open(self.path('data/carcols.dat'), encoding='latin-1'):
            l = line.split('#')[0].strip().replace(',', ' ')
            if l in ('col', 'car', 'end'): sec = l; continue
            if sec == 'col' and l: self.colours.append(tuple(int(x) for x in l.split()[:3]))
            if sec == 'car' and l:
                w = l.split(); n = [int(x) for x in w[1:]]
                self.carcols[w[0].lower()] = [(n[2 * i], n[2 * i + 1]) for i in range(len(n) // 2)]
    def rgb_pairs(self, pairs):
        return [list(self.colours[a]) + list(self.colours[b]) for a, b in pairs]
    def path(self, rel):
        # (the game's files are found whatever their case)
        p = self.base
        for part in rel.split('/'):
            names = {n.lower(): n for n in os.listdir(p)}
            p = os.path.join(p, names.get(part.lower(), part))
        return p
    def model(self, name):
        off, size = self.dir[name.lower()]
        with open(self.path('models/gta3.img'), 'rb') as f:
            f.seek(off * 2048); return f.read(size * 2048)

# ---------------------------------------------------------------- handling
def handling_line(v, game):
    """The handling line of an added vehicle: its base's (a Vice City vehicle of its kind), with the real car's
    figures: mass, size, top speed and acceleration on the game's scale, drive, gears, engine, value, flags."""
    h = v.get('handling', {})
    base = list(game.handling[h.get('base', 'ADMIRAL')])
    w = base[:]
    w[0] = v['handlingName']
    if 'line' in h:  # (a mod's own line, as it gave it)
        w = [v['handlingName']] + h['line'].split()[1:]
    def setf(i, x, fmt='%.2f'): w[i] = fmt % x
    if 'mass' in h: setf(1, h['mass'], '%.1f')
    if 'dims' in v: setf(2, v['dims'][0], '%.1f'); setf(3, v['dims'][1], '%.1f'); setf(4, v['dims'][2], '%.1f')
    if 'topSpeed' in h:  # (the game's scale: its Cheetah, a 290 km/h car, has 230)
        setf(13, round(0.72 * h['topSpeed'] + 22), '%.1f')
    if 'vcSpeed' in h: setf(13, h['vcSpeed'], '%.1f')
    if 'zeroTo100' in h:  # (the game's engine acceleration, logarithmic in the real one: a 10 s saloon 22, a 5 s supercar 31)
        a = 27.78 / h['zeroTo100']; setf(14, min(38.0, 15 + 12 * math.log(a / 1.5)), '%.1f')
    if 'vcAccel' in h: setf(14, h['vcAccel'], '%.1f')
    if 'drive' in h: w[15] = h['drive']
    if 'engine' in h: w[16] = h['engine']
    if 'gears' in h: w[12] = str(h['gears'])
    if 'traction' in h: setf(9, h['traction'])
    if 'brake' in h: setf(17, h['brake'])
    if 'abs' in h: w[19] = str(h['abs'])
    if 'steer' in h: setf(20, h['steer'], '%.1f')
    if 'value' in h: w[25] = str(h['value'])
    if 'flags' in h: w[30] = h['flags']
    if 'lights' in h: w[31], w[32] = str(h['lights'][0]), str(h['lights'][1])
    if 'damage' in h: setf(24, h['damage'])
    if 'com' in h: setf(5, h['com'][0]); setf(6, h['com'][1]); setf(7, h['com'][2])
    return ' '.join(w[:33])

def boat_line(v, game):
    """A boat's own handling line ("% NAME" and its 14 figures: thrust, aquaplaning, resistance…): the mod's own
    (`boatLine`, its figures), else its base's (the boat its main line comes from, or `boatBase`), each of `boat`
    {index from 0: value} put over it."""
    h = v.get('handling', {})
    figures = h['boatLine'].split() if 'boatLine' in h else game.boat_handling[h.get('boatBase', h.get('base'))][2:16]
    assert len(figures) == 14, (v['model'], figures)
    w = ['%', v['handlingName']] + figures
    for i, x in h.get('boat', {}).items():
        w[2 + int(i)] = str(x)
    return '\t'.join(w)

def nearest(game, rgb):
    """The game palette's colour nearest an RGB one (its index)."""
    return min(range(len(game.colours)), key=lambda i: sum((game.colours[i][k] - rgb[k]) ** 2 for k in range(3)))

# ---------------------------------------------------------------- the build
def check(spec, installers):
    """The fragment's archives against their receipts (mods.py check)."""
    for sid, src in spec['sources'].items():
        print(f'{sid}: ok ({archive_of(os.path.join(installers, src["folder"]), src)[0]})')

def models(spec):
    """The vehicles' numbers and model names, without making them (mods.py check: no number or name twice)."""
    return [{'id': v['id'], 'model': v['model']} for v in spec['vehicles']]

def fragment(spec, installers, game_base, out, only=()):
    """Writes the vehicles' files into `out` (new) and returns the recipe's part (mods.py merges it)."""
    game = Game(game_base)
    out = str(out)
    # (the fragment's name — its source's, its files' —, its numbers' range: the more cars' by default)
    name = spec.get('name', 'more-cars')
    lo, hi = spec.get('ids', [1, 6500])
    if os.path.exists(out) and os.listdir(out): sys.exit(f'{out} is not empty')
    os.makedirs(os.path.join(out, 'models/coll'), exist_ok=True)
    sources = {}
    generic = {}  # (the other games' common textures, in one dictionary laid over the game's generic one)
    cols = []
    added = []  # (the mods' recipe's vehicles)
    ids, models, keys, hnames = set(), set(), set(), set()
    for v in spec['vehicles']:
        if only and v['model'] not in only: continue
        m = v['model']
        assert len(m) <= 19 and m == m.lower() and m not in models, m
        assert v['id'] not in ids and lo <= v['id'] < hi, v['id']
        assert len(v['key']) <= 7 and v['key'] not in keys, v['key']
        assert len(v['handlingName']) <= 13 and v['handlingName'] not in hnames, v['handlingName']
        ids.add(v['id']); models.add(m); keys.add(v['key']); hnames.add(v['handlingName'])
        assert not v.get('handling', {}).get('fly') or len(v['handling']['fly'].split()) == 18, (m, 'a flying line has 18 figures')
        src = spec['sources'][v['source']]
        if v['source'] not in sources:
            sources[v['source']] = Source(os.path.join(installers, src['folder']), src)
        s = sources[v['source']]
        dff = Dff(s.get(v['dff']))
        if v.get('sa'):
            convert_sa_names(dff); neutral_sa_lights(dff)
        embedded = dff.collision()
        dff.drop_collision()
        for ren in v.get('renameFrames', []):
            for i in range(len(dff.frames)):
                if dff.name(i) == ren[0]: dff.rename(i, ren[1])
        # (parts left out — `dropParts` [frame name]: their atomics; a San Andreas plane's blurred propeller disc,
        # `moving_prop`, which its engine shows instead of the blades once they turn fast: Orthros' planes turn every
        # propeller part, the blades alone then)
        for fname in v.get('dropParts', []):
            mine = [a for a in dff.atomics if dff.name(a['frame']).lower() == fname.lower()]
            assert mine, (m, 'no part', fname)
            for a in mine:
                dff.remove_atomic(a)
                drop_geometry(dff, a['geometry'])
        # (frames added — `addFrames` {name: [x, y, z]}: under the root, at that place —: a car's wheel dummies for a
        # model made with other ones, the airport's airliner — its gear's two frames — given four)
        for fname, pos in v.get('addFrames', {}).items():
            assert fname not in [dff.name(i) for i in range(len(dff.frames))], (m, fname)
            root = next(i for i, f in enumerate(dff.frames) if f['parent'] < 0)
            rw._add_frame(dff, fname, root, (1, 0, 0, 0, 1, 0, 0, 0, 1), tuple(pos))
        # (a frame put elsewhere in its parent's space — `frameAt` {name: [x, y, z]}: the jet-ski's seat, made for a
        # rider standing, lowered onto its saddle for one astride)
        for fname, pos in v.get('frameAt', {}).items():
            i = next(i for i in range(len(dff.frames)) if dff.name(i) == fname)
            st = dff.clump.find(0xE)[0].kids[0]
            data = bytearray(st.data); struct.pack_into('<3f', data, 4 + 56 * i + 36, *pos); st.data = bytes(data)
            dff.frames[i]['pos'] = tuple(pos)
        small_wheels(dff, v)
        dff_bytes = dff.bytes()
        txd_bytes = rw.txd_for_game(s.get(v['txd']), trim=True)
        wanted = dff.wanted_textures()  # (its materials' and their environment maps')
        if v.get('sharedTxd'):
            # (the textures its model wants and its dictionary lacks: in the generic one, where the engine looks
            # for a texture a model's own dictionary has not — EXTENDED_PIPELINES' find callback)
            have = txd_textures(parse_chunks(txd_bytes)); shared = parse_chunks(rw.txd_for_game(s.get(v['sharedTxd']), trim=True))
            for n, c in txd_textures(shared).items():
                if n in wanted and n not in have: generic.setdefault(n, (c, shared[0].version))
        # (what it still asks for and would not find: from the game's dictionary of the vehicle it was made to replace,
        # then its archive's other dictionaries — rwfiles.txd_completed, as the mods' tool does its vehicles')
        own_txd = v['txd'].replace('\\', '/').lower()
        stems = list(dict.fromkeys([v['ide'], os.path.splitext(os.path.basename(own_txd))[0]]))
        candidates = [(f"the game's {n}.txd", game.model(n + '.txd')) for n in stems if n + '.txd' in game.dir]
        candidates += [(k, data) for k, data in sorted(s.members.items()) if k.lower().endswith('.txd') and k.lower() != own_txd]
        candidates += [(f"the game's {n}.txd", (lambda n=n: game.model(n + '.txd'))) for n in game.vehicle_txds if n not in stems]
        txd_bytes, taken, missing = rw.txd_completed(txd_bytes, wanted, game.generic | set(generic), candidates)
        if v.get('dropUnused'):
            # (the textures its model never names left out — the LCS ferry's dictionary carries a car's too, its wheels'
            # and badges', their small mipmaps ones the engine refuses)
            t = rw.Txd(txd_bytes)
            for tex in [x for x in t.textures if x.name.lower() not in wanted]:
                t.remove(tex.name)
            txd_bytes = t.bytes()
        if taken:
            print(f"{m}: " + '; '.join(f'{n} from {w}' for n, w in taken))
        open(os.path.join(out, 'models', m + '.dff'), 'wb').write(dff_bytes)
        open(os.path.join(out, 'models', m + '.txd'), 'wb').write(txd_bytes)
        # its collision: the mod's own COL1, the other games' embedded one, else the replaced vehicle's fitted to it
        box = dff.body_bounds()
        if v.get('col'):
            e = read_cols(s.get(v['col']))[0]; e['name'] = m
        elif v.get('colFrom'):
            # (another model's collision fitted to its body — `colFrom` {source, col, dff}: a mod without one, of a
            # kind the vehicle it replaced is not — the Skimmer's floats under a jet with wheels —, given a model's
            # of its kind, the special vehicles' Hydra's for a jet)
            cf = v['colFrom']
            if cf['source'] not in sources:
                sources[cf['source']] = Source(os.path.join(installers, spec['sources'][cf['source']]['folder']), spec['sources'][cf['source']])
            o = sources[cf['source']]
            e = fit_col(read_cols(o.get(cf['col']))[0], Dff(o.get(cf['dff'])).body_bounds(), box, m)
        elif embedded:
            e = read_cols(embedded)[0]; e['name'] = m
        else:
            base = v['ide']
            tdff = Dff(game.model(base + '.dff'))
            e = fit_col(game.cols[base], tdff.body_bounds(), box, m)
        if 'colFloor' in v:
            # (its spheres kept above `colFloor` — their lowest point —: a plane's gear spheres raised off the ground,
            # its wheels carrying it — a sphere on the ground scrapes, the plane held back on the runway)
            floor = v['colFloor']
            e['spheres'] = [[[c[0], c[1], max(c[2], floor + r)], r, surf] for c, r, surf in e['spheres']]
            (mn, mx, _, _), was = bounded(dict(e))['bounds'], e['bounds']
            assert all(was[0][k] <= mn[k] + 1e-4 and mx[k] <= was[1][k] + 1e-4 for k in range(3)), (m, 'colFloor', was, mn, mx)
        cols.append(write_col1(e))
        v['dims'] = v.get('dims') or [round(box[1][k] - box[0][k], 1) for k in range(3)]
        # its definition: the replaced vehicle's (wheels, animations, extras rules), with its own class and frequency
        b = game.ide[v['ide']]
        wheel = v.get('wheel', b[11] if len(b) > 11 else '-1'); scale = v.get('wheelScale', b[12] if len(b) > 12 else '1.0')
        kind = v.get('type', b[3])
        # (the replaced vehicle's rules for its extras only when the model has extras)
        extras = any(dff.name(i).startswith('extra') for i in range(len(dff.frames)))
        line = [str(v['id']), m, m, kind, v['handlingName'], v['key'], v.get('anims', b[6]), v.get('class', 'ignore'),
                str(v.get('freq', 10)), b[9], v.get('comprules', b[10] if extras else '0')]
        if kind in ('car', 'bike'): line += [str(wheel), str(scale)]
        if v.get('colourIndices'): cc = game.rgb_pairs(v['colourIndices'])
        elif v.get('colourIndicesExtra'):  # (a mod's colours past the game's palette, which it adds: spec's extraPaletteColours)
            ex = spec.get('extraPaletteColours', {})
            rgb = lambda i: list(ex[str(i)]) if str(i) in ex else list(game.colours[i])
            cc = [rgb(a) + rgb(b) for a, b in v['colourIndicesExtra']]
        elif v.get('baseColours'): cc = game.rgb_pairs(game.carcols[v['baseColours']])
        else: cc = v.get('colours') or spec['palettes'][v.get('palette', 'family80')]
        cc = cc[:8]
        # (the mods' recipe: its kind — what it is — and its extension — where it comes from — the fragment's, the
        # colours the game palette's nearest — the mods' carcols.dat is the game's with the added lines)
        added.append({'model': m, 'id': v['id'], 'image': 'vehicles', 'dff': f'{name}:models/{m}.dff', 'txd': f'{name}:models/{m}.txd',
                      'col': {'from': f'{name}:models/coll/orthros-{name}.col', 'name': m}, 'ide': ', '.join(line[3:]),
                      'handling': [handling_line(v, game)] + ([v['bikeLine']] if v.get('bikeLine') else []) +
                                  ([boat_line(v, game)] if kind == 'boat' else []) +
                                  # (a plane's flying line, "$ NAME" and its 18 figures: Orthros' planes fly by it)
                                  ([f"$ {v['handlingName']} {v['handling']['fly']}"] if v.get('handling', {}).get('fly') else []),
                      'carcols': ' '.join(f'{nearest(game, p[:3])},{nearest(game, p[3:])}' for p in cc),
                      'name': {'en': v['name'][0], 'fr': v['name'][1]}, 'kind': v['kind'], 'extension': v['extension'],
                      'sound': v.get('sound') or v.get('role') or v['ide'], 'notes': ','.join(v.get('notes', [])),
                      **({'role': v['role'], 'patrol': bool(v.get('patrol'))} if v.get('role') else {}),
                      'texturesFrom': [],  # (its dictionary completed here already)
                      **({'texturesNowhere': v['texturesNowhere']} if v.get('texturesNowhere') else {}),
                      # (a heavy dictionary lightened by the mods' tool, as its Probe V12's: textures above 512 pixels
                      # halved to it, DXT with mipmaps — a car seldom covers 400 pixels of the screen)
                      **({'txdResize': {'size': 512, 'dxt': True, 'mips': True}} if len(txd_bytes) > 1500000 else {})})
        print(f"{v['id']} {m:10s} {len(dff_bytes) // 1024:6d} KB dff {len(txd_bytes) // 1024:6d} KB txd  {v['name'][0]}")
    open(os.path.join(out, f'models/coll/orthros-{name}.col'), 'wb').write(b''.join(cols))
    used = sorted({v['source'] for v in spec['vehicles'] if not only or v['model'] in only})
    part = {'sources': {name: {'folder': os.path.abspath(out), 'tool': 'more_cars',
                                      'archives': {k: {'archive': os.path.relpath(sources[k].path, installers),
                                                       'sha256': spec['sources'][k]['sha256'],
                                                       'page': spec['sources'][k].get('page')} for k in used}}},
            'images': [{'name': 'vehicles', 'files': []}],
            'vehicles': {'added': added}}
    if spec.get('extensions'):  # (the packs and games its vehicles come from: mods.py's extensions)
        part['extensions'] = spec['extensions']
    if generic:
        chunks = [generic[n][0] for n in sorted(generic)]
        open(os.path.join(out, f'models/orthros-{name}-generic.txd'), 'wb').write(txd_of(chunks, list(generic.values())[0][1]))
        part['files'] = [{'from': f'{name}:models/orthros-{name}-generic.txd', 'to': f'models/orthros/{name}-generic.txd'}]
        part['texdictions'] = [f'MODELS\\ORTHROS\\{name.upper()}-GENERIC.TXD']
    print(f'{len(added)} vehicles in {out}')
    return part
