#!/usr/bin/env python3
"""The archive of Orthros' parachute's models (tools/re3/mods/parachute.json's source; docs/browser-ports.md "The
parachute"; D142): San Andreas' parachute — its red and white canopy with its lines, its red pack — from SilentKiller's
conversion of it to Vice City (gtaall.com 260076 "Parachute", "Author: R*, Converter: SilentKiller": a Sparrow's
replacement, the canopy, its lines and the pack one part), its parts split by what they are joined to:
  - paraopen: the canopy, its lines and their rings, its origin where the lines meet the pack (the jumper's shoulders);
  - parapack: the pack and its straps (worn on the back in free fall, under the canopy too), its origin at its middle.
Both in parachute.dff (one frame and atomic each: the game's MODELFILE gives a file's atomics to the objects of their
names), their one texture in parachute.txd renamed "o_paratop" (the generic dictionary's textures are shared: never a
name another model's could have). The same archive gives the same bytes (the zip's dates fixed).

Usage: python3 -I tools/re3/mods/parachute_archive.py <260076-parachute.zip> <out folder>
  writes <out>/orthros-parachute.zip and its receipt.json (data/installers/vice-city-mods/orthros-parachute/)."""
import collections, datetime, hashlib, io, json, math, os, struct, sys, zipfile
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles as rw  # noqa: E402

SOURCE_SHA256 = 'c26bf483fd77af6957fbd815242f9130f470401ee2d42ff58350c8d7f3b29562'  # (gtaall-260076-parachute/260076-parachute.zip)
TEXTURE = 'o_paratop'
# (the conversion's canopy is a Sparrow's size: 3.3 m across, 2.2 m over the shoulders; San Andreas' is about three of
# its jumper's heights across — the canopy and its lines made 1.6 times as large about the shoulders)
CANOPY_SCALE = 1.6


def read_source(path):
    z = zipfile.ZipFile(path)
    names = {n.replace('\\', '/').split('/')[-1].lower(): n for n in z.namelist()}
    return z.read(names['sparrow.dff']), z.read(names['sparrow.txd'])


def parts(dff):
    """the chassis_hi geometry's triangles grouped by the vertices they share (positions merged): [(tris, lo, hi)],
    its vertices' positions (clump space), normals, UVs"""
    a = next(x for x in dff.atomics if dff.name(x['frame']) == 'chassis_hi')
    gi = a['geometry']
    lay, st = dff.layout(gi), dff.geometries[gi].kids[0].data
    nv = lay['vertices']
    pos = [dff.to_clump(a['frame'], v) for v in dff.geometry_vertices(gi)]
    _, _, no = lay['targets'][0]
    rot = dff.frames[a['frame']]['rot']  # (the normals turned as the frames turn the points: here no rotation)
    nrm = [struct.unpack_from('<3f', st, no + 12 * k) for k in range(nv)] if no else [(0.0, 0.0, 1.0)] * nv
    uvo = 16 + (4 * nv if lay['flags'] & 8 else 0)
    uvs = [struct.unpack_from('<2f', st, uvo + 8 * k) for k in range(nv)]
    tris = [struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i) for i in range(lay['triangles'])]
    parent = list(range(nv))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    seen = {}
    for i, v in enumerate(pos):
        k = tuple(round(c, 3) for c in v)
        if k in seen:
            parent[find(i)] = find(seen[k])
        else:
            seen[k] = i
    for x, y, _, z in tris:
        parent[find(y)] = find(x)
        parent[find(z)] = find(x)
    groups = collections.defaultdict(list)
    for t in tris:
        groups[find(t[0])].append(t)
    out = []
    for ts in groups.values():
        idx = {i for t in ts for i in (t[0], t[1], t[3])}
        out.append((ts, [min(pos[i][j] for i in idx) for j in range(3)], [max(pos[i][j] for i in idx) for j in range(3)]))
    return out, pos, nrm, uvs, dff.geometries[gi]


def geometry(tris, pos, nrm, uvs, origin, like, scale=1.0):
    """a geometry of these triangles (one material: the source's, its texture renamed), its points moved so `origin`
    is (0, 0, 0), then scaled"""
    order = sorted({i for t in tris for i in (t[0], t[1], t[3])})
    remap = {k: n for n, k in enumerate(order)}
    kept = [(remap[x], remap[y], 0, remap[z]) for x, y, _, z in tris]
    ver = like.version
    fmt = 0x2 | 0x4 | 0x10 | 0x20 | 0x40 | 0x10000  # (tristrip-less: positions, UVs, normals, lit, modulated colour)
    st = bytearray(struct.pack('<Iiii', fmt, len(kept), len(order), 1))
    if rw.rw_version(ver) < 0x34000:  # (RenderWare 3.3's surface properties: Vice City's files)
        st += like.kids[0].data[16:28]
    st += b''.join(struct.pack('<2f', *uvs[k]) for k in order)
    st += b''.join(struct.pack('<HHHH', *t) for t in kept)
    nv = [tuple((pos[k][j] - origin[j]) * scale for j in range(3)) for k in order]
    centre = [(min(v[i] for v in nv) + max(v[i] for v in nv)) / 2 for i in range(3)]
    st += struct.pack('<4f', *centre, max(math.dist(v, centre) for v in nv)) + struct.pack('<ii', 1, 1)
    st += b''.join(struct.pack('<3f', *v) for v in nv)
    for k in order:
        n = nrm[k]
        l = math.sqrt(sum(c * c for c in n)) or 1.0
        st += struct.pack('<3f', *(c / l for c in n))
    mat = [m for ml in like.find(0x8) for m in ml.find(0x7)][0]
    mat = rw.parse_chunks(rw.write_chunks([mat]))[0]
    for tex in mat.find(0x6):
        names = tex.find(rw.CHUNK_STRING)
        names[0].data = TEXTURE.encode('latin-1').ljust((len(TEXTURE) + 4) & ~3, b'\0')
    by = [i for x, y, _, z in kept for i in (y, x, z)]  # (a triangle's corners as librw reads them: second, first, last)
    mesh = struct.pack('<III', 0, 1, len(by)) + struct.pack(f'<II{len(by)}I', len(by), 0, *by)
    mlist = rw.Chunk(0x8, ver, kids=[rw.Chunk(1, ver, struct.pack('<i', 1) + b'\xff\xff\xff\xff'), mat])
    return rw.Chunk(0xF, ver, kids=[rw.Chunk(1, ver, bytes(st)), mlist, rw.Chunk(3, ver, kids=[rw.Chunk(0x50E, ver, mesh)])])


def clump(named, ver):
    """a clump: a root frame, one frame and atomic per (name, geometry)"""
    ident = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
    frames = struct.pack('<i', 1 + len(named)) + struct.pack('<9f3fiI', *ident, 0, 0, 0, -1, 0)
    exts = [rw.Chunk(3, ver, kids=[])]
    for name, _ in named:
        frames += struct.pack('<9f3fiI', *ident, 0, 0, 0, 0, 0)
        exts.append(rw.Chunk(3, ver, kids=[rw.Chunk(0x253F2FE, ver, name.encode('latin-1'))]))
    kids = [rw.Chunk(1, ver, struct.pack('<iii', len(named), 0, 0)),
            rw.Chunk(0xE, ver, kids=[rw.Chunk(1, ver, frames)] + exts),
            rw.Chunk(0x1A, ver, kids=[rw.Chunk(1, ver, struct.pack('<i', len(named)))] + [g for _, g in named])]
    for i in range(len(named)):
        kids.append(rw.Chunk(0x14, ver, kids=[rw.Chunk(1, ver, struct.pack('<iiii', 1 + i, i, 5, 0)), rw.Chunk(3, ver, kids=[])]))
    kids.append(rw.Chunk(3, ver, kids=[]))
    return rw.write_chunks([rw.Chunk(0x10, ver, kids=kids)])


def main(src, out):
    raw = open(src, 'rb').read()
    if SOURCE_SHA256 and hashlib.sha256(raw).hexdigest() != SOURCE_SHA256:
        sys.exit(f'{src}: not the archive expected (SOURCE_SHA256)')
    dff_data, txd_data = read_source(src)
    dff = rw.Dff(dff_data)
    groups, pos, nrm, uvs, like = parts(dff)
    # (the pack and its straps: the parts low behind the canopy's lines, under their meeting point; the harness' plate
    # over the pack — the Sparrow's seat — left out)
    pack = [g for g in groups if g[2][2] < 0.6]
    plate = [g for g in groups if 0.7 < g[1][2] and g[2][2] < 0.9]
    canopy = [g for g in groups if g not in pack and g not in plate]
    assert len(pack) == 3 and len(plate) == 1 and len(canopy) == 17, (len(pack), len(plate), len(canopy))
    lo = [min(g[1][j] for g in pack) for j in range(3)]
    hi = [max(g[2][j] for g in pack) for j in range(3)]
    middle = [(lo[j] + hi[j]) / 2 for j in range(3)]
    # (the lines' lowest points: where they meet the pack, the shoulders)
    shoulders = (middle[0], middle[1], min(g[1][2] for g in canopy))
    ver = like.version
    named = [('paraopen', geometry([t for g in canopy for t in g[0]], pos, nrm, uvs, shoulders, like, CANOPY_SCALE)),
             ('parapack', geometry([t for g in pack for t in g[0]], pos, nrm, uvs, middle, like))]
    model = clump(named, ver)
    # (the texture dictionary: the one texture the model names, renamed)
    txd = rw.Txd(txd_data)
    tex = next(t for t in txd.textures if t.name.lower() == 'top')
    s, _ = tex.struct
    raw_tex = bytearray(tex.raw)
    raw_tex[s + 8:s + 40] = TEXTURE.encode('latin-1').ljust(32, b'\0')
    tex = rw.Texture(bytes(raw_tex))
    txd_out = build_txd(tex, txd)
    files = {'parachute.dff': model, 'parachute.txd': txd_out}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=(2024, 4, 22, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, files[name])
    data = buf.getvalue()
    with open(out + '/orthros-parachute.zip.new', 'wb') as f:
        f.write(data)
    os.replace(out + '/orthros-parachute.zip.new', out + '/orthros-parachute.zip')
    receipt = {
        'source': 'made here from San Andreas\' parachute converted to Vice City (tools/re3/mods/parachute_archive.py, D142): '
                  'gtaall.com 260076 "Parachute" (Author: R*, Converter: SilentKiller), its sparrow.dff and sparrow.txd',
        'page': 'https://www.gtaall.com/gta-vice-city/helicopters/260076-parachute.html',
        'from': {'fileName': os.path.basename(src), 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)},
        'author': 'Rockstar North (San Andreas); SilentKiller (its conversion)',
        'fileName': 'orthros-parachute.zip', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
        'madeAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'parts': {'paraopen': {'triangles': sum(len(g[0]) for g in canopy), 'origin': [round(c, 3) for c in shoulders], 'scale': CANOPY_SCALE},
                  'parapack': {'triangles': sum(len(g[0]) for g in pack), 'origin': [round(c, 3) for c in middle]}},
        'files': {n: {'sha256': hashlib.sha256(b).hexdigest(), 'bytes': len(b)} for n, b in sorted(files.items())},
    }
    with open(out + '/receipt.json', 'w') as f:
        f.write(json.dumps(receipt, indent=1) + '\n')
    print(receipt['parts'], len(data), 'bytes', receipt['sha256'])


def build_txd(tex, like):
    """a dictionary of one texture, as the game's are (rwfiles.txd_for_game)"""
    body = rw.chunk(1, struct.pack('<HH', 1, 0), like.lib) + tex.raw + rw.chunk(3, b'', like.lib)
    return rw.txd_for_game(rw.chunk(0x16, body, like.lib))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
