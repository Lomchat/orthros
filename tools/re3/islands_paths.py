#!/usr/bin/env python3
"""The islands' traffic and pedestrians' paths (docs/browser-ports.md, "The islands"), made from their geometry: no
path is drawn by hand. Used by tools/re3/islands.py.

How (all on a grid of the islands' ground, `res` metres a cell, numpy):
  1. the ground seen from above: every triangle of the islands' models facing up (their BinMesh — what the engine
     draws —, placed as the IPL places them), the topmost of each cell kept with its texture's class (the recipe's
     `textures`: road, track, walk, grass, sand...; a texture of none: not ground — trees, roofs), and every triangle of
     their collisions facing up with its surface (SURFACE_TARMAC: a road too, whatever its texture);
  2. the roads: the cells of a road or track class, closed and opened (their markings and specks), parts under
     `minRoad` square metres left out; their centre lines (a thinning of the mask, Zhang-Suen), a graph of them (its
     junctions, its ends; spurs shorter than `spur` cut), each line resampled every `carStep` metres; a node's lanes
     from the road's width there (the distance to its edge: a lane each way to 5 m, two past `twoLanes`);
  3. the walks: the walkable cells (ground classes, a collision under them, out of the water, not road) within
     `sidewalk` metres of a road — the sidewalks — and every walk-class cell (plazas, paths); their centre lines, each
     resampled every `pedStep` metres; a road crossing every `crossEvery` metres between the two sides of a road; where
     an island has no road (`trails`), a trail along the middle of its dry land;
  4. the city: an island's road or walk end within `joinCar` / `joinPed` metres of a node of the game's own (a bridge's
     end) joined to it — an external node on each side at their middle, the city's added in a free slot of its group;
  5. written as the game's paths.ipl writes them: groups of 12 (internal nodes chained, external nodes after them,
     paired by the engine when they meet within a metre — CPathFind::PreparePathDataForType), coordinates in 1/16 m.
"""
import math
import re

import numpy as np

UP = 0.7  # (a triangle "facing up": its normal's z past this)
CLASSES = ['none', 'road', 'track', 'walk', 'grass', 'sand', 'ground']
ROAD, TRACK, WALK, GRASS, SAND, GROUND = 1, 2, 3, 4, 5, 6
SURFACE_TARMAC, SURFACE_PAVEMENT = 1, 5
WATER_Z = 6.0  # (the sea's level, waterpro.dat's only one)


# ---------------------------------------------------------------- the grid
class Raster:
    """A grid over [x0, x1) x [y0, y1) — cell (j, i) the row j from the north —, the topmost value of the triangles
    added in each cell (`z`: its height; `v`: its value)."""

    def __init__(self, x0, y0, x1, y1, res):
        self.x0, self.y0, self.x1, self.y1, self.res = x0, y0, x1, y1, res
        self.nx = int(math.ceil((x1 - x0) / res))
        self.ny = int(math.ceil((y1 - y0) / res))
        self.z = np.full((self.ny, self.nx), -np.inf, np.float32)
        self.v = np.zeros((self.ny, self.nx), np.int32)

    def cell(self, x, y):
        return int((self.y1 - y) / self.res), int((x - self.x0) / self.res)

    def centre(self, j, i):
        return self.x0 + (i + 0.5) * self.res, self.y1 - (j + 0.5) * self.res

    def add(self, tris, vals):
        """Triangles (m, 3, 3) in the world, their values (m,): each cell whose centre a triangle covers takes it if it
        is above what the cell had."""
        if len(tris) == 0:
            return
        px = (tris[:, :, 0] - self.x0) / self.res - 0.5
        py = (self.y1 - tris[:, :, 1]) / self.res - 0.5
        ia = np.ceil(px.min(1)).astype(np.int64)
        ib = np.floor(px.max(1)).astype(np.int64)
        ja = np.ceil(py.min(1)).astype(np.int64)
        jb = np.floor(py.max(1)).astype(np.int64)
        ia, ja = np.maximum(ia, 0), np.maximum(ja, 0)
        ib, jb = np.minimum(ib, self.nx - 1), np.minimum(jb, self.ny - 1)
        w, h = ib - ia + 1, jb - ja + 1
        ok = (w > 0) & (h > 0)
        small = ok & (w <= 8) & (h <= 8)
        big = np.where(ok & ~small)[0]
        idx = np.where(small)[0]
        for s in range(0, len(idx), 20000):
            k = idx[s:s + 20000]
            oi, oj = np.meshgrid(np.arange(8), np.arange(8))
            ci = ia[k][:, None] + oi.ravel()[None, :]
            cj = ja[k][:, None] + oj.ravel()[None, :]
            inb = (ci <= ib[k][:, None]) & (cj <= jb[k][:, None])
            self._cells(px[k], py[k], tris[k, :, 2], vals[k], ci, cj, inb)
        for k in big:
            ci, cj = np.meshgrid(np.arange(ia[k], ib[k] + 1), np.arange(ja[k], jb[k] + 1))
            ci, cj = ci.ravel()[None, :], cj.ravel()[None, :]
            self._cells(px[k:k + 1], py[k:k + 1], tris[k:k + 1, :, 2], vals[k:k + 1], ci, cj, np.ones_like(ci, bool))

    def _cells(self, px, py, pz, vals, ci, cj, inb):
        ax, bx, cx = px[:, 0:1], px[:, 1:2], px[:, 2:3]
        ay, by, cy = py[:, 0:1], py[:, 1:2], py[:, 2:3]
        den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        good = np.abs(den) > 1e-12
        den = np.where(good, den, 1.0)
        l1 = ((by - cy) * (ci - cx) + (cx - bx) * (cj - cy)) / den
        l2 = ((cy - ay) * (ci - cx) + (ax - cx) * (cj - cy)) / den
        l3 = 1.0 - l1 - l2
        inside = inb & good & (l1 >= -1e-6) & (l2 >= -1e-6) & (l3 >= -1e-6)
        if not inside.any():
            return
        z = l1 * pz[:, 0:1] + l2 * pz[:, 1:2] + l3 * pz[:, 2:3]
        flat = (cj * self.nx + ci)[inside]
        zz = z[inside].astype(np.float32)
        vv = np.broadcast_to(vals[:, None], inside.shape)[inside]
        order = np.lexsort((zz, flat))
        flat, zz, vv = flat[order], zz[order], vv[order]
        last = np.r_[flat[1:] != flat[:-1], True]
        flat, zz, vv = flat[last], zz[last], vv[last]
        zr, vr = self.z.reshape(-1), self.v.reshape(-1)
        up = zz > zr[flat]
        zr[flat[up]] = zz[up]
        vr[flat[up]] = vv[up]


def facing_up(tris):
    n = np.cross(tris[:, 1] - tris[:, 0], tris[:, 2] - tris[:, 0])
    ln = np.linalg.norm(n, axis=1)
    return np.abs(n[:, 2]) > UP * np.maximum(ln, 1e-12)


# ---------------------------------------------------------------- masks
def shift(m, dj, di):
    out = np.zeros_like(m)
    ny, nx = m.shape
    out[max(0, dj):ny + min(0, dj), max(0, di):nx + min(0, di)] = m[max(0, -dj):ny + min(0, -dj), max(0, -di):nx + min(0, -di)]
    return out


def dilate(m, r=1):
    out = m.copy()
    for _ in range(r):
        o = out.copy()
        for dj in (-1, 0, 1):
            for di in (-1, 0, 1):
                if dj or di:
                    o |= shift(out, dj, di)
        out = o
    return out


def erode(m, r=1):
    return ~dilate(~m, r)


def distance(m, limit):
    """Each cell of a mask's distance to its outside, in cells (a chessboard distance, up to `limit`)."""
    d = np.zeros(m.shape, np.int32)
    cur = m.copy()
    for k in range(1, limit + 1):
        d[cur] = k
        cur = erode(cur)
        if not cur.any():
            break
    return d


def components(m):
    """A mask's 8-connected parts: (labels, sizes)."""
    lab = np.zeros(m.shape, np.int32)
    ys, xs = np.nonzero(m)
    n = 0
    sizes = [0]
    ny, nx = m.shape
    for y, x in zip(ys, xs):
        if lab[y, x]:
            continue
        n += 1
        stack = [(y, x)]
        lab[y, x] = n
        size = 0
        while stack:
            cy, cx = stack.pop()
            size += 1
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    yy, xx = cy + dy, cx + dx
                    if 0 <= yy < ny and 0 <= xx < nx and m[yy, xx] and not lab[yy, xx]:
                        lab[yy, xx] = n
                        stack.append((yy, xx))
        sizes.append(size)
    return lab, np.array(sizes)


def thin(m):
    """Zhang-Suen thinning: the mask's centre lines, a cell wide."""
    img = np.pad(m.astype(np.uint8), 1)
    while True:
        changed = False
        for step in (0, 1):
            p2 = img[:-2, 1:-1]; p3 = img[:-2, 2:]; p4 = img[1:-1, 2:]; p5 = img[2:, 2:]
            p6 = img[2:, 1:-1]; p7 = img[2:, :-2]; p8 = img[1:-1, :-2]; p9 = img[:-2, :-2]
            core = img[1:-1, 1:-1]
            nb = [p2, p3, p4, p5, p6, p7, p8, p9]
            b = sum(x.astype(np.int32) for x in nb)
            seq = nb + [p2]
            a = sum(((seq[k] == 0) & (seq[k + 1] == 1)).astype(np.int32) for k in range(8))
            if step == 0:
                c1 = (p2 * p4 * p6) == 0
                c2 = (p4 * p6 * p8) == 0
            else:
                c1 = (p2 * p4 * p8) == 0
                c2 = (p2 * p6 * p8) == 0
            rm = (core == 1) & (b >= 2) & (b <= 6) & (a == 1) & c1 & c2
            if rm.any():
                changed = True
                core[rm] = 0
        if not changed:
            return img[1:-1, 1:-1].astype(bool)


# ---------------------------------------------------------------- graphs
NB8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def skeleton_graph(sk, with_cells=False):
    """A skeleton's lines: (nodes [(j, i)], edges [(a, b, [cells from a to b])]) — nodes its ends and junctions (a
    cluster of junction cells one node), a loop without either cut at one of its cells."""
    ny, nx = sk.shape
    cells = set(zip(*np.nonzero(sk)))

    def nbs(c):
        return [(c[0] + dj, c[1] + di) for dj, di in NB8 if (c[0] + dj, c[1] + di) in cells]
    deg = {c: len(nbs(c)) for c in cells}
    special = {c for c in cells if deg[c] != 2}
    # junction clusters: adjacent special cells of degree > 2 are one node
    node_of, nodes = {}, []
    for c in sorted(special):
        if c in node_of:
            continue
        group, stack = [c], [c]
        node_of[c] = len(nodes)
        while stack:
            x = stack.pop()
            if deg[x] <= 2:
                continue
            for y in nbs(x):
                if y in special and y not in node_of and deg[y] > 2:
                    node_of[y] = len(nodes)
                    group.append(y)
                    stack.append(y)
        jj = sum(g[0] for g in group) / len(group)
        ii = sum(g[1] for g in group) / len(group)
        nodes.append((jj, ii, group))
    edges, seen = [], set()
    for c in sorted(special):
        for s in nbs(c):
            if s in node_of and node_of[s] == node_of[c]:
                continue
            key = (c, s)
            if key in seen:
                continue
            path = [c, s]
            prev, cur = c, s
            while cur not in special:
                nxt = [y for y in nbs(cur) if y != prev and y not in path[-3:]]
                if not nxt:
                    break
                prev, cur = cur, nxt[0]
                path.append(cur)
            seen.add((path[-1], path[-2]))
            seen.add(key)
            if cur in node_of:
                edges.append((node_of[c], node_of[cur], path))
    # loops with no special cell
    visited = set(c for _, _, p in edges for c in p) | special
    for c in sorted(cells - visited):
        if c in visited:
            continue
        path, prev, cur = [c], None, c
        while True:
            visited.add(cur)
            nxt = [y for y in nbs(cur) if y != prev and y not in visited]
            if not nxt:
                break
            prev, cur = cur, nxt[0]
            path.append(cur)
        if len(path) > 8:
            a = len(nodes)
            nodes.append((path[0][0], path[0][1], [path[0]]))
            edges.append((a, a, path + [path[0]]))
    if with_cells:
        return [(n[0], n[1]) for n in nodes], edges, [n[2] for n in nodes]
    return [(n[0], n[1]) for n in nodes], edges


def collapse(edges):
    """Nodes of two edges made one edge through them (a thinned diagonal's staircase leaves cells of three neighbours:
    false junctions every few metres)."""
    while True:
        deg = {}
        for a, b, p in edges:
            deg[a] = deg.get(a, 0) + 1
            deg[b] = deg.get(b, 0) + 1
        node = next((n for n, d in deg.items() if d == 2 and sum(1 for a, b, p in edges if a == n == b) == 0), None)
        if node is None:
            return edges
        two = [k for k, (a, b, p) in enumerate(edges) if node in (a, b)]
        (a1, b1, p1), (a2, b2, p2) = edges[two[0]], edges[two[1]]
        p1 = p1 if b1 == node else p1[::-1]  # (from its other end to the node)
        o1 = a1 if b1 == node else b1
        p2 = p2 if a2 == node else p2[::-1]  # (from the node to its other end)
        o2 = b2 if a2 == node else a2
        edges = [e for k, e in enumerate(edges) if k not in two] + [(o1, o2, p1 + p2[1:])]


def prune(nodes, edges, spur):
    """Spurs — an edge from an end — shorter than `spur` cells cut, the chains left made whole again, until none."""
    edges = collapse(edges)
    while True:
        deg = {}
        for a, b, p in edges:
            deg[a] = deg.get(a, 0) + 1
            deg[b] = deg.get(b, 0) + 1
        cut = {k for k, (a, b, p) in enumerate(edges) if a != b and len(p) < spur and (deg[a] == 1) != (deg[b] == 1)}
        if not cut:
            return edges
        edges = collapse([e for k, e in enumerate(edges) if k not in cut])


def resample(points, step):
    """A polyline's points every `step` along it (its ends kept)."""
    pts = np.asarray(points, float)
    if len(pts) < 2:
        return pts
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    total = seg.sum()
    n = max(1, int(round(total / step)))
    at = np.linspace(0, total, n + 1)
    cum = np.r_[0, np.cumsum(seg)]
    out = []
    for t in at:
        k = min(np.searchsorted(cum, t, side='right') - 1, len(seg) - 1)
        f = (t - cum[k]) / seg[k] if seg[k] > 0 else 0.0
        out.append(pts[k] + f * (pts[k + 1] - pts[k]))
    return np.array(out)


class Graph:
    """Path nodes {pos (x, y, z), width, lanes (left, right), speed} and their links."""

    def __init__(self):
        self.nodes, self.links = [], set()

    def add(self, pos, **kw):
        self.nodes.append(dict(pos=tuple(float(c) for c in pos), **kw))
        return len(self.nodes) - 1

    def link(self, a, b, cross=False):
        if a != b:
            self.links.add((min(a, b), max(a, b), cross))

    def merge_close(self, d):
        """Nodes nearer than `d` metres made one (their links kept)."""
        pos = np.array([n['pos'] for n in self.nodes])
        rep = list(range(len(self.nodes)))
        for a in range(len(self.nodes)):
            if rep[a] != a:
                continue
            near = np.where(np.linalg.norm(pos[a + 1:, :2] - pos[a, :2], axis=1) < d)[0] + a + 1
            for b in near:
                if rep[b] == b and abs(pos[b, 2] - pos[a, 2]) < 3.0:
                    rep[b] = a
        keep = sorted({rep[k] for k in range(len(rep))})
        newi = {k: n for n, k in enumerate(keep)}
        self.nodes = [self.nodes[k] for k in keep]
        self.links = {(min(newi[rep[a]], newi[rep[b]]), max(newi[rep[a]], newi[rep[b]]), c)
                      for a, b, c in self.links if rep[a] != rep[b]}

    def neighbours(self):
        out = {k: [] for k in range(len(self.nodes))}
        for a, b, c in self.links:
            out[a].append(b)
            out[b].append(a)
        return out


# ---------------------------------------------------------------- the islands' graphs
def lines_to_graph(r, mask, height, step, spur, attrs, min_len=0):
    """A mask's centre lines as a Graph: nodes every `step` metres, `attrs(x, y, z, j, i)` their attributes."""
    sk = thin(mask)
    nodes, edges, nodes_cells = skeleton_graph(sk, with_cells=True)
    edges = prune(nodes, edges, int(spur / r.res))
    g = Graph()
    ids = {}

    def node_at(k, j, i):
        if k not in ids:
            x, y = r.centre(j, i)
            jj, ii = int(round(j)), int(round(i))
            if not np.isfinite(height[jj, ii]):  # (a junction's centre beside its cells: the nearest of them)
                cs = [c for c in nodes_cells[k[1]] if np.isfinite(height[c])] or nodes_cells[k[1]]
                jj, ii = min(cs, key=lambda c: (c[0] - j) ** 2 + (c[1] - i) ** 2)
            ids[k] = g.add((x, y, float(height[jj, ii])), **attrs(x, y, jj, ii))
        return ids[k]
    for a, b, path in edges:
        length = len(path) * r.res
        if length < min_len and a != b:
            continue
        pts = [(c[1], c[0]) for c in path]  # (i, j)
        sam = resample(pts, step / r.res)
        cells = np.array(path)
        prev = node_at(('n', a), nodes[a][0], nodes[a][1])
        for (i, j) in sam[1:-1]:
            # (the path's own cell nearest the point: a resampled point may fall beside the mask)
            jj, ii = cells[np.argmin((cells[:, 0] - j) ** 2 + (cells[:, 1] - i) ** 2)]
            x, y = r.centre(j, i)
            cur = g.add((x, y, float(height[jj, ii])), **attrs(x, y, jj, ii))
            g.link(prev, cur)
            prev = cur
        g.link(prev, node_at(('n', b), nodes[b][0], nodes[b][1]))
    return g


def to_groups(g, kind, first_ext=None):
    """A Graph's nodes as path groups of the game's: [[(type, next, cross, x, y, z, width, left, right, speed, flags,
    spawn)] * up to 12]. Its chains between junctions and ends cut into groups of ten internal nodes at most; a
    junction its own group with an external node for each of its links; two groups linked by a pair of external
    nodes at the middle of the link (each attached to its own node). `first_ext`: extra externals {node: [(position,
    lanes)]} — the city's joins."""
    nb = g.neighbours()
    deg = {k: len(v) for k, v in nb.items()}
    group_of = {}
    groups = []  # each: list of internal node ids (chained in order)
    # (a node with joins to the city has a group of its own: a chain's group is full with its two externals)
    junctions = [k for k in range(len(g.nodes)) if deg[k] != 2 or (first_ext or {}).get(k)]
    for k in junctions:
        group_of[k] = len(groups)
        groups.append([k])
    seen = set()
    for j in junctions:
        for s in nb[j]:
            if s in group_of or (j, s) in seen:
                continue
            chain, prev, cur = [], j, s
            while cur not in group_of and deg[cur] == 2:
                chain.append(cur)
                group_of[cur] = -1
                nxt = [y for y in nb[cur] if y != prev]
                prev, cur = cur, nxt[0]
            for a in range(0, len(chain), 10):
                part = chain[a:a + 10]
                for k in part:
                    group_of[k] = len(groups)
                groups.append(part)
    # pure loops (every node of degree 2, no junction)
    for k in range(len(g.nodes)):
        if k in group_of:
            continue
        chain, prev, cur = [k], None, k
        group_of[k] = -1
        while True:
            nxt = [y for y in nb[cur] if y != prev and y not in group_of]
            if not nxt:
                break
            prev, cur = cur, nxt[0]
            group_of[cur] = -1
            chain.append(cur)
        for a in range(0, len(chain), 10):
            part = chain[a:a + 10]
            for c in part:
                group_of[c] = len(groups)
            groups.append(part)
    externals = {gi: [] for gi in range(len(groups))}
    internal_links = set()
    for a, b, cross in g.links:
        ga, gb = group_of[a], group_of[b]
        if ga == gb:
            internal_links.add((a, b))
            continue
        pa, pb = np.array(g.nodes[a]['pos']), np.array(g.nodes[b]['pos'])
        mid = (pa + pb) / 2
        externals[ga].append((a, mid, cross, g.nodes[b]))
        externals[gb].append((b, mid, cross, g.nodes[a]))
    for node, extra in (first_ext or {}).items():
        for mid, other in extra:
            externals[group_of[node]].append((node, np.array(mid), False, other))
    out = []
    for gi, members in enumerate(groups):
        # (the chain's internal links: each node's `next` the one before it in the group, the first none)
        order = {k: n for n, k in enumerate(members)}
        rows = []
        for n, k in enumerate(members):
            prev = -1
            if n > 0:
                prev = order[members[n - 1]]
                if (min(k, members[n - 1]), max(k, members[n - 1])) not in internal_links:
                    raise SystemExit(f'paths: group {gi}: nodes {members[n - 1]} and {k} not linked')
            rows.append(row(kind, 2, prev, False, g.nodes[k]))
        if len(members) + len(externals[gi]) > 12:
            raise SystemExit(f'paths: a node with {len(externals[gi])} links (a group holds 12)')
        for k, mid, cross, other in externals[gi]:
            node = dict(g.nodes[k])
            node['pos'] = tuple(mid)
            rows.append(row(kind, 1, order[k], cross, node))
        while len(rows) < 12:
            rows.append((0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1))
        out.append(rows)
    return out


def row(kind, typ, nxt, cross, node):
    x, y, z = node['pos']
    if kind == 'boat':
        return (typ, nxt, 0, x * 16, y * 16, z * 16, 0, 1, 1, 1, 0, 0.5)
    if kind == 'car':
        left, right = node.get('lanes', (1, 1))
        return (typ, nxt, 0, x * 16, y * 16, z * 16, 0, left, right, node.get('speed', 1), 0, 1)
    return (typ, nxt, 1 if cross else 0, x * 16, y * 16, z * 16, node.get('width', 2), 1, 1, 1, 0, 1)


def write_groups(groups, kind):
    """The groups as paths.ipl lines (a header — 1 cars, 0 pedestrians, 2 boats — and its 12 nodes)."""
    header = {'car': '1, -1', 'ped': '0, -1', 'boat': '2, -1'}[kind]
    out = []
    for g in groups:
        out.append(header)
        for r in g:
            if r[0] == 0:
                out.append('\t0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1')
            else:
                out.append('\t' + ', '.join(_num(v) for v in r))
    return out


def _num(v):
    if isinstance(v, (bool, np.bool_)):
        return str(int(v))
    if isinstance(v, (int, np.integer)):
        return str(int(v))
    return f'{float(v):.6g}'


# ---------------------------------------------------------------- the game's paths
def game_paths(text):
    """The game's paths.ipl: [{kind, line (its header's line number), rows: [(line number, fields)]}]."""
    lines = text.splitlines()
    groups, section, cur = [], None, None
    for n, line in enumerate(lines):
        s = line.split('#')[0].strip()
        if not s:
            continue
        low = s.lower()
        if low in ('path', 'inst', 'cull', 'pick', 'end'):
            section = None if low == 'end' else low
            cur = None
            continue
        if section != 'path':
            continue
        f = [x.strip() for x in s.split(',')]
        if cur is None:
            cur = {'kind': {0: 'ped', 1: 'car', 2: 'boat'}[int(f[0])], 'line': n, 'rows': []}
            groups.append(cur)
            continue
        cur['rows'].append((n, f))
        if len(cur['rows']) == 12:
            cur = None
    return groups


def game_nodes(groups, kind):
    """The game's internal nodes of a kind: [(position, group index, its index among the group's internal nodes)]."""
    out = []
    for gi, g in enumerate(groups):
        if g['kind'] != kind:
            continue
        k = 0
        for n, f in g['rows']:
            if f[0] == '2':
                out.append(((float(f[3]) / 16, float(f[4]) / 16, float(f[5]) / 16), gi, k))
                k += 1
    return out


def pairing_problems(groups, joins, game_externals):
    """The engine's pairing of external nodes (CPathFind::PreparePathDataForType: each, in the groups' order — the
    joins' after them —, takes the nearest one not yet paired within a metre on both axes, else waits) simulated on
    the groups made: [problem] — an external paired with another than the one its link was made for, or left alone,
    or one a metre from an external of the game's own paths (which the game would pair first)."""
    out = []
    ext = []  # (position, its partner's key)
    for gi, g in enumerate(groups):
        for r in g:
            if r[0] == 1:
                ext.append((np.array([r[3], r[4]]) / 16, gi))
    for j in joins:
        ext.append((np.array(j[:2]), 'join'))
    if len(game_externals):
        ge = np.array(game_externals)
        for p, gi in ext:
            if (np.abs(ge - p).max(1) < 1.0).any():
                out.append(f'an external at {p.round(1)} within a metre of one of the game\'s')
    pending = []  # [position, group, paired]
    for p, gi in ext:
        best, bd = None, 1.0
        for k, (q, gq, done) in enumerate(pending):
            if done:
                continue
            d = np.abs(q - p).max()
            if d < bd:
                best, bd = k, d
        if best is None:
            pending.append([p, gi, False])
        else:
            pending[best][2] = True
            if bd > 0.05:
                out.append(f'externals at {p.round(1)} and {pending[best][0].round(1)} paired {bd:.2f} m apart')
    for q, gq, done in pending:
        if not done:
            out.append(f'an external at {q.round(1)} (group {gq}) left alone')
    return out


def game_externals(groups, kind):
    """The game's paths' external nodes of a kind (their positions)."""
    out = []
    for g in groups:
        if g['kind'] != kind:
            continue
        for n, f in g['rows']:
            if f[0] == '1':
                out.append((float(f[3]) / 16, float(f[4]) / 16))
    return out


def boat_ring(r, island, land, near, far, step, spur):
    """Boats' paths around an island: the centre line of the water `near` to `far` metres from any land (the island's
    and the game's — a ring offshore, two where a bay narrows), kept within `far` + 10 metres of the island's, nodes
    every `step` metres at the sea's level."""
    k0, k1 = int(round(near / r.res)), int(round(far / r.res))
    band = dilate(land, k1) & ~dilate(land, k0) & dilate(island, k1 + int(round(10 / r.res)))
    band[0, :] = band[-1, :] = False
    band[:, 0] = band[:, -1] = False
    height = np.full(land.shape, WATER_Z, np.float32)
    return lines_to_graph(r, band, height, step, spur, lambda x, y, j, i: {}, 0)


def game_graph(groups, kind):
    """The game's internal nodes of a kind and their links (their groups' chains, their external nodes paired as the
    engine pairs them): (positions, {node: [nodes]})."""
    nodes, links, ext = [], {}, []
    for g in groups:
        if g['kind'] != kind:
            continue
        first = len(nodes)
        rows = [f for n, f in g['rows']]
        internal = [k for k, f in enumerate(rows) if f[0] == '2']
        for k in internal:
            f = rows[k]
            nodes.append((float(f[3]) / 16, float(f[4]) / 16, float(f[5]) / 16))
        for n, k in enumerate(internal):
            nxt = int(rows[k][1])
            if 0 <= nxt < len(internal) and nxt != n and rows[nxt][0] == '2':
                links.setdefault(first + n, set()).add(first + nxt)
                links.setdefault(first + nxt, set()).add(first + n)
        for k, f in enumerate(rows):
            if f[0] == '1':
                nxt = int(f[1])
                if nxt < 0:  # (SwapConnectionsToBeRightWayRound: the internal that points at it)
                    nxt = next((m for m, kk in enumerate(internal) if int(rows[kk][1]) == k), -1)
                if 0 <= nxt < len(internal):
                    ext.append((float(f[3]) / 16, float(f[4]) / 16, first + nxt))
    used = [False] * len(ext)
    for a in range(len(ext)):
        if used[a]:
            continue
        for b in range(a + 1, len(ext)):
            if not used[b] and max(abs(ext[a][0] - ext[b][0]), abs(ext[a][1] - ext[b][1])) < 1.0:
                used[a] = used[b] = True
                x, y = ext[a][2], ext[b][2]
                links.setdefault(x, set()).add(y)
                links.setdefault(y, set()).add(x)
                break
    return nodes, links
