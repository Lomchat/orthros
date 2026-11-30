#!/usr/bin/env python3
"""The VCS biplane of AiExcel's "GTA VCS Vehicles Full Pack" (its "Biplane" folder: deaddodo.DFF, a replacement of VC's
wrecked Dodo) made a vehicle Orthros' Vice City drives and flies (docs/browser-ports.md, "Special vehicles"): a car whose
handling has HANDLING_IS_PLANE. Its DFF is given the car's nodes it lacks — four wheel dummies where its own wheels are
(the generic wheels then hidden: orthros_aircraft.cpp, its own shown), the pilot's seat — and its propeller as a part of
its own (the three blades taken out of chassis_hi onto a frame "prop" at their hub, which the engine turns); a collision
of its own is written (COL1: spheres along the fuselage, boxes for the wings, the tailplane and the fin). Its meshes,
textures and the rest of its frames are untouched. Read only; nothing in the archive run.

Usage: python3 -I tools/re3/mods/biplane.py <deaddodo.DFF> <out biplane.dff> <out biplane.col> <model name>
"""
import copy, struct, sys

# (a RenderWare binary stream as a tree of chunks: containers parsed, others raw; sizes recomputed when written.
CONTAINERS = {0x10, 0x0E, 0x03, 0x1A, 0x0F, 0x14, 0x08, 0x07, 0x06}
class Chunk:
    def __init__(self, type, version, data=None, children=None):
        self.type, self.version, self.data, self.children = type, version, data, children
    def bytes(self):
        payload = b''.join(c.bytes() for c in self.children) if self.children is not None else self.data
        return struct.pack('<III', self.type, len(payload), self.version) + payload
    def find(self, type):
        return [c for c in (self.children or []) if c.type == type]
def parse(b, off=0, end=None, container=True):
    end = len(b) if end is None else end
    out = []
    while off + 12 <= end:
        t, size, ver = struct.unpack_from('<III', b, off)
        s, e = off + 12, off + 12 + size
        if t in CONTAINERS:
            kids = parse(b, s, e)
            # (a texture's or a string's raw children: kept parsed; the geometry's material list etc. are containers)
            out.append(Chunk(t, ver, children=kids))
        else:
            out.append(Chunk(t, ver, data=b[s:e]))
        off = e
    return out

src, out_dff, out_col, name = sys.argv[1:5]
b = open(src, 'rb').read()
top = parse(b)
clump = next(c for c in top if c.type == 0x10)
fl = clump.find(0x0E)[0]
st = fl.children[0]
n = struct.unpack_from('<I', st.data, 0)[0]
entries = [st.data[4 + 56 * i: 4 + 56 * (i + 1)] for i in range(n)]
flags = struct.unpack_from('<I', entries[2], 52)[0]
exts = fl.children[1:]
assert len(exts) == n
NAME = 0x253F2FE
def add(name, pos, parent=0):
    entries.append(struct.pack('<9f3fiI', 1, 0, 0, 0, 1, 0, 0, 0, 1, *pos, parent, flags))
    exts.append(Chunk(0x03, exts[0].version, children=[Chunk(NAME, exts[0].children[0].version, data=name.encode('ascii'))]))
WHEEL = 0.55                      # (the IDE's wheel scale: the front wheels' diameter)
FRONT_Y, FRONT_Z = 1.653, -1.624  # (its own front wheels' axle)
TAIL_Y, TAIL_BOTTOM = -5.766, -0.802
tailZ = TAIL_BOTTOM + WHEEL / 2
add('wheel_lf_dummy', (-1.25, FRONT_Y, FRONT_Z))
add('wheel_rf_dummy', (1.25, FRONT_Y, FRONT_Z))
add('wheel_lb_dummy', (-0.45, TAIL_Y, tailZ))
add('wheel_rb_dummy', (0.45, TAIL_Y, tailZ))
add('ped_frontseat', (0.0, -1.55, -0.35))
fl.children = [Chunk(st.type, st.version, data=struct.pack('<I', len(entries)) + b''.join(entries))] + exts
open(out_dff, 'wb').write(b''.join(c.bytes() for c in top))
# ---- its collision: COL1, the vehicles' surface (6)
SURF = bytes([6, 0, 0, 0])
spheres = [(0.72, (0.0, y, 0.0)) for y in (2.6, 1.4, 0.2, -1.0, -2.2)] + [(0.5, (0.0, y, 0.25)) for y in (-3.4, -4.4, -5.4)]
boxes = [((-4.75, -0.6, -1.0), (4.75, 2.15, -0.6)),    # the lower wing
         ((-4.9, -0.6, 0.8), (4.9, 2.15, 1.2)),        # the upper wing
         ((-1.35, -6.65, 0.15), (1.35, -5.4, 0.4)),    # the tailplane
         ((-0.1, -6.65, 0.3), (0.1, -5.4, 1.38))]      # the fin
lo, hi = (-4.92, -6.67, -1.9), (4.92, 3.55, 1.76)
c = tuple((lo[i] + hi[i]) / 2 for i in range(3))
r = (sum((hi[i] - lo[i]) ** 2 for i in range(3)) ** 0.5) / 2
body = struct.pack('<10f', r, *c, *lo, *hi)
body += struct.pack('<i', len(spheres)) + b''.join(struct.pack('<4f', rad, *ctr) + SURF for rad, ctr in spheres)
body += struct.pack('<i', 0)
body += struct.pack('<i', len(boxes)) + b''.join(struct.pack('<6f', *mn, *mx) + SURF for mn, mx in boxes)
body += struct.pack('<i', 0) + struct.pack('<i', 0)
nm = name.encode('ascii'); assert len(nm) < 22
entry = nm + bytes(22 - len(nm)) + struct.pack('<h', 0) + body
open(out_col, 'wb').write(b'COLL' + struct.pack('<I', len(entry)) + entry)
print(out_dff, out_col, len(entries), 'frames')

# ---- its propeller, a part of its own: the three blades (material 5, the vertices 2074-2083 of chassis_hi, at the
# front, y 3.26) taken out of chassis_hi into a geometry of their own on a frame "prop" at their hub, the axis the
# engine turns it about (orthros_aircraft.cpp: a part named prop* spins with the engine's speed). Both geometries' meshes
# written again as triangle lists (the BinMesh PLG).
top = parse(open(out_dff, 'rb').read())
clump = next(c for c in top if c.type == 0x10)
gl = clump.find(0x1A)[0]
geoms = gl.find(0x0F)
g = geoms[0]
st = g.children[0].data
gflags, ntri, nvert, nmorph = struct.unpack_from('<IIII', st, 0)
assert nmorph == 1 and not (gflags & 8) and ((gflags >> 16) & 0xff) == 1, hex(gflags)
head, surf = st[:16], st[16:28]
o = 28
uv = [st[o + 8 * i:o + 8 * i + 8] for i in range(nvert)]; o += 8 * nvert
tris = [struct.unpack_from('<4H', st, o + 8 * i) for i in range(ntri)]; o += 8 * ntri
o += 16
hv, hn = struct.unpack_from('<II', st, o); o += 8
pos = [struct.unpack_from('<3f', st, o + 12 * i) for i in range(nvert)]; o += 12 * nvert
nrm = [st[o + 12 * i:o + 12 * i + 12] for i in range(nvert)]; o += 12 * nvert
assert o == len(st)
PROP = range(2074, 2084)
blade = [t for t in tris if t[2] == 5 and all(t[k] in PROP for k in (0, 1, 3))]
assert len(blade) == 6, blade
HUB = (0.0, 3.263, -0.228)
def binmesh(tris_):
    by = {}
    for t in tris_: by.setdefault(t[2], []).extend((t[1], t[0], t[3]))  # (librw's v0 v1 v2)
    body = b''.join(struct.pack('<II', len(ix), m) + struct.pack(f'<{len(ix)}I', *ix) for m, ix in sorted(by.items()))
    return struct.pack('<III', 0, len(by), sum(len(ix) for ix in by.values())) + body
def sphere(ps):
    c = tuple((min(p[i] for p in ps) + max(p[i] for p in ps)) / 2 for i in range(3))
    return c + (max(sum((p[i] - c[i]) ** 2 for i in range(3)) ** 0.5 for p in ps),)
def geom_struct(flags_, tris_, uv_, pos_, nrm_):
    sx, sy, sz, sr = sphere(pos_)
    return (struct.pack('<IIII', flags_, len(tris_), len(pos_), 1) + surf + b''.join(uv_) +
            b''.join(struct.pack('<4H', *t) for t in tris_) + struct.pack('<4f', sx, sy, sz, sr) + struct.pack('<II', 1, 1) +
            b''.join(struct.pack('<3f', *p) for p in pos_) + b''.join(nrm_))
def set_binmesh(geo, tris_):
    for c in geo.children:
        if c.type == 0x03:
            for k in c.children:
                if k.type == 0x50E: k.data = binmesh(tris_)
rest = [t for t in tris if t not in blade]
g.children[0].data = geom_struct(gflags & ~1, rest, uv, pos, nrm)
set_binmesh(g, rest)
used = sorted({t[k] for t in blade for k in (0, 1, 3)})
remap = {v: i for i, v in enumerate(used)}
pg = copy.deepcopy(g)
pg.children[0].data = geom_struct(gflags & ~1, [(remap[t[0]], remap[t[1]], t[2], remap[t[3]]) for t in blade], [uv[v] for v in used],
                                  [tuple(pos[v][i] - HUB[i] for i in range(3)) for v in used], [nrm[v] for v in used])
set_binmesh(pg, [(remap[t[0]], remap[t[1]], t[2], remap[t[3]]) for t in blade])
gl.children[0].data = struct.pack('<I', len(geoms) + 1)
gl.children.append(pg)
fl = clump.find(0x0E)[0]
fst = fl.children[0]
nf = struct.unpack_from('<I', fst.data, 0)[0]
fe = [fst.data[4 + 56 * i:4 + 56 * (i + 1)] for i in range(nf)]
fe.append(struct.pack('<9f3fiI', 1, 0, 0, 0, 1, 0, 0, 0, 1, *HUB, 0, flags))
fexts = fl.children[1:]
fexts.append(Chunk(0x03, fexts[0].version, children=[Chunk(NAME, fexts[0].children[0].version, data=b'prop')]))
fl.children = [Chunk(fst.type, fst.version, data=struct.pack('<I', nf + 1) + b''.join(fe))] + fexts
atoms = clump.find(0x14)
pa = copy.deepcopy(atoms[0])
a = list(struct.unpack('<4I', pa.children[0].data)); a[0], a[1] = nf, len(geoms)
pa.children[0].data = struct.pack('<4I', *a)
i = max(k for k, c in enumerate(clump.children) if c.type == 0x14)
clump.children.insert(i + 1, pa)
cs = list(struct.unpack('<3I', clump.children[0].data)); cs[0] += 1
clump.children[0].data = struct.pack('<3I', *cs)
open(out_dff, 'wb').write(b''.join(c.bytes() for c in top))
print('propeller:', len(blade), 'triangles on frame "prop" at', HUB)
