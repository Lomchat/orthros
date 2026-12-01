#!/usr/bin/env python3
"""The archive of Orthros' jetpack's model (tools/re3/mods/jetpack.json's source; docs/browser-ports.md "The jetpack";
D142): San Andreas' jetpack — its two tanks, the arch over them ending in its two nozzles, its control stick — from
Junior_Djjr's, Firefly's and Runner's conversion of it to Vice City (libertycity.net 126834 "Jetpack Mod": a VCN
Maverick's replacement, vcnmav.dff and vcnmav.TXD, flown by its CLEO script — not used), made an object of its own:
  - jetpack.dff: one frame and atomic, "jetpack", the conversion's chassis without its invisible marker; its axes San
    Andreas' (x its wearer's right, y his front — its stick reaches forward along his left hip —, z up), its origin
    where it lies against his back: the middle of its width and height, its face toward him;
  - jetpack.txd: its one texture (Jetpac8bit128), as the game reads dictionaries (rwfiles.txd_for_game).
The engine streams both by the object's IDE line (7600, "jetpack", its own dictionary) and draws it on the chest's bone
of the ped wearing it (src/extras/orthros_jetpack.cpp). The same archive gives the same bytes (the zip's dates fixed).

Usage: python3 -I tools/re3/mods/jetpack_archive.py <the conversion's .7z> <out folder>
  writes <out>/orthros-jetpack.zip and its receipt.json (data/installers/vice-city-mods/orthros-jetpack/). The archive
  is read by bsdtar (nothing in it run)."""
import collections, datetime, hashlib, io, json, math, os, struct, subprocess, sys, zipfile
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles as rw  # noqa: E402

SOURCE_SHA256 = '04b14e6f25e9add600173fbd33583ecb6175eb1f4312e3414d7edd1b91ec9733'  # (libertycity-126834-jetpack-mod/)
TEXTURE = 'jetpac8bit128'
ARM_Y = 1.3  # (the conversion's points farther forward than this: the control stick — left out of the pack's extent)


def read_source(path):
    def member(name):
        return subprocess.run(['bsdtar', '-xOf', path, name], check=True, capture_output=True).stdout
    names = subprocess.run(['bsdtar', '-tf', path], check=True, capture_output=True, text=True).stdout.splitlines()
    by = {n.replace('\\', '/').split('/')[-1].lower(): n for n in names}
    return member(by['vcnmav.dff']), member(by['vcnmav.txd'])


def mesh(dff):
    """the chassis' triangles of its textured material (the invisible marker's left out), its points (clump space),
    normals, UVs, its geometry and that material"""
    a = next(x for x in dff.atomics if dff.name(x['frame']) == 'chassis_hi')
    gi = a['geometry']
    g = dff.geometries[gi]
    lay, st = dff.layout(gi), g.kids[0].data
    nv = lay['vertices']
    pos = [dff.to_clump(a['frame'], v) for v in dff.geometry_vertices(gi)]
    _, _, no = lay['targets'][0]
    nrm = [struct.unpack_from('<3f', st, no + 12 * k) for k in range(nv)] if no else [(0.0, 0.0, 1.0)] * nv
    uvo = 16 + (4 * nv if lay['flags'] & 8 else 0)
    uvs = [struct.unpack_from('<2f', st, uvo + 8 * k) for k in range(nv)]
    mats = [m for ml in g.find(0x8) for m in ml.find(0x7)]
    textures = [[t.find(rw.CHUNK_STRING)[0].data.split(b'\0')[0].decode('latin-1').lower() for t in m.find(0x6)] for m in mats]
    keep = next(i for i, t in enumerate(textures) if TEXTURE in t)
    tris = [t for t in (struct.unpack_from('<HHHH', st, lay['tris'] + 8 * i) for i in range(lay['triangles'])) if t[2] == keep]
    return tris, pos, nrm, uvs, g, mats[keep]


def geometry(tris, pos, nrm, uvs, origin, like, mat):
    """a geometry of these triangles (one material), its points moved so `origin` is (0, 0, 0)"""
    order = sorted({i for t in tris for i in (t[0], t[1], t[3])})
    remap = {k: n for n, k in enumerate(order)}
    kept = [(remap[x], remap[y], 0, remap[z]) for x, y, _, z in tris]
    ver = like.version
    fmt = 0x2 | 0x4 | 0x10 | 0x20 | 0x40 | 0x10000  # (positions, UVs, normals, lit, modulated colour; no strips)
    st = bytearray(struct.pack('<Iiii', fmt, len(kept), len(order), 1))
    if rw.rw_version(ver) < 0x34000:  # (RenderWare 3.3's surface properties: Vice City's files)
        st += like.kids[0].data[16:28]
    st += b''.join(struct.pack('<2f', *uvs[k]) for k in order)
    st += b''.join(struct.pack('<HHHH', *t) for t in kept)
    nv = [tuple(pos[k][j] - origin[j] for j in range(3)) for k in order]
    centre = [(min(v[i] for v in nv) + max(v[i] for v in nv)) / 2 for i in range(3)]
    st += struct.pack('<4f', *centre, max(math.dist(v, centre) for v in nv)) + struct.pack('<ii', 1, 1)
    st += b''.join(struct.pack('<3f', *v) for v in nv)
    for k in order:
        n = nrm[k]
        l = math.sqrt(sum(c * c for c in n)) or 1.0
        st += struct.pack('<3f', *(c / l for c in n))
    mat = rw.parse_chunks(rw.write_chunks([mat]))[0]
    by = [i for x, y, _, z in kept for i in (y, x, z)]  # (a triangle's corners as librw reads them: second, first, last)
    split = struct.pack('<III', 0, 1, len(by)) + struct.pack(f'<II{len(by)}I', len(by), 0, *by)
    mlist = rw.Chunk(0x8, ver, kids=[rw.Chunk(1, ver, struct.pack('<i', 1) + b'\xff\xff\xff\xff'), mat])
    return rw.Chunk(0xF, ver, kids=[rw.Chunk(1, ver, bytes(st)), mlist, rw.Chunk(3, ver, kids=[rw.Chunk(0x50E, ver, split)])])


def clump(name, geo, ver):
    """a clump of one frame (under a root) and its atomic"""
    ident = (1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0)
    frames = struct.pack('<i', 2) + struct.pack('<9f3fiI', *ident, 0, 0, 0, -1, 0) + struct.pack('<9f3fiI', *ident, 0, 0, 0, 0, 0)
    exts = [rw.Chunk(3, ver, kids=[]), rw.Chunk(3, ver, kids=[rw.Chunk(0x253F2FE, ver, name.encode('latin-1'))])]
    kids = [rw.Chunk(1, ver, struct.pack('<iii', 1, 0, 0)),
            rw.Chunk(0xE, ver, kids=[rw.Chunk(1, ver, frames)] + exts),
            rw.Chunk(0x1A, ver, kids=[rw.Chunk(1, ver, struct.pack('<i', 1)), geo]),
            rw.Chunk(0x14, ver, kids=[rw.Chunk(1, ver, struct.pack('<iiii', 1, 0, 5, 0)), rw.Chunk(3, ver, kids=[])]),
            rw.Chunk(3, ver, kids=[])]
    return rw.write_chunks([rw.Chunk(0x10, ver, kids=kids)])


def build_txd(tex, like):
    """a dictionary of one texture, as the game's are (rwfiles.txd_for_game)"""
    body = rw.chunk(1, struct.pack('<HH', 1, 0), like.lib) + tex.raw + rw.chunk(3, b'', like.lib)
    return rw.txd_for_game(rw.chunk(0x16, body, like.lib))


def main(src, out):
    raw = open(src, 'rb').read()
    if SOURCE_SHA256 and hashlib.sha256(raw).hexdigest() != SOURCE_SHA256:
        sys.exit(f'{src}: not the archive expected (SOURCE_SHA256)')
    dff_data, txd_data = read_source(src)
    dff = rw.Dff(dff_data)
    tris, pos, nrm, uvs, like, mat = mesh(dff)
    used = sorted({i for t in tris for i in (t[0], t[1], t[3])})
    pack = [i for i in used if pos[i][1] < ARM_Y]
    lo = [min(pos[i][j] for i in pack) for j in range(3)]
    hi = [max(pos[i][j] for i in pack) for j in range(3)]
    # (its origin: the middle of its width and height, on its face toward the wearer's back — its front, +y)
    origin = ((lo[0] + hi[0]) / 2, hi[1], (lo[2] + hi[2]) / 2)
    model = clump('jetpack', geometry(tris, pos, nrm, uvs, origin, like, mat), like.version)
    txd = rw.Txd(txd_data)
    tex = next(t for t in txd.textures if t.name.lower() == TEXTURE)
    files = {'jetpack.dff': model, 'jetpack.txd': build_txd(tex, txd)}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, date_time=(2019, 5, 19, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, files[name])
    data = buf.getvalue()
    with open(out + '/orthros-jetpack.zip.new', 'wb') as f:
        f.write(data)
    os.replace(out + '/orthros-jetpack.zip.new', out + '/orthros-jetpack.zip')
    # (its nozzles — the arch's two ends, their lowest points —, for the engine's flames: NOZZLE_* there)
    ends = [i for i in used if pos[i][1] < ARM_Y and abs(pos[i][0] - origin[0]) > 0.33 and pos[i][2] < 0.3]
    nozzle = (sum(abs(pos[i][0] - origin[0]) for i in ends) / len(ends), sum(pos[i][1] for i in ends) / len(ends) - origin[1],
              min(pos[i][2] for i in ends) - origin[2])
    receipt = {
        'source': 'made here from San Andreas\' jetpack converted to Vice City (tools/re3/mods/jetpack_archive.py, D142): '
                  'libertycity.net 126834 "Jetpack Mod" (Junior_Djjr, Firefly, Runner), its vcnmav.dff and vcnmav.TXD',
        'page': 'https://libertycity.net/files/gta-vice-city/126834-jetpack-mod.html',
        'from': {'fileName': os.path.basename(src), 'sha256': hashlib.sha256(raw).hexdigest(), 'bytes': len(raw)},
        'author': 'Rockstar North (San Andreas); Junior_Djjr, Firefly, Runner (its conversion)',
        'fileName': 'orthros-jetpack.zip', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
        'madeAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'model': {'triangles': len(tris), 'vertices': len(used), 'origin': [round(c, 3) for c in origin],
                  'size': [round(hi[j] - lo[j], 3) for j in range(3)], 'nozzle': [round(c, 3) for c in nozzle]},
        'files': {n: {'sha256': hashlib.sha256(b).hexdigest(), 'bytes': len(b)} for n, b in sorted(files.items())},
    }
    with open(out + '/receipt.json', 'w') as f:
        f.write(json.dumps(receipt, indent=1) + '\n')
    print(receipt['model'], len(data), 'bytes', receipt['sha256'])


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
