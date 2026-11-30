# The Vice City ped's skeleton (Tommy's player.dff, read from the game's models/gta3.img) and poses built on it: each
# bone's world rotation made from directions and joint angles, turned into the local rotations an animation keys.
# Body frame: x right, y forward (the face), z up, the ped standing; bones along their local x (3ds max's Biped), elbows
# and knees hinged about their local z.
import struct
import numpy as np
import ifp

def _chunks(d, off, end):
    while off + 12 <= end:
        t, s, _ = struct.unpack('<III', d[off:off + 12])
        yield t, off + 12, s
        off += 12 + s

def img_file(base, name):
    """a file of the game's models/gta3.img (its gta3.dir: 32-byte entries, offset and size in 2 KiB sectors)"""
    d = open(f'{base}/models/gta3.dir', 'rb').read()
    for i in range(0, len(d), 32):
        off, size = struct.unpack('<II', d[i:i + 8])
        if d[i + 8:i + 32].split(b'\0')[0].decode('latin1').lower() == name.lower():
            f = open(f'{base}/models/gta3.img', 'rb'); f.seek(off * 2048)
            return f.read(size * 2048)
    raise FileNotFoundError(name)

def clump_frames(data):
    """a RenderWare clump's frames: rotation (columns: right, up, at), position, parent, name, HAnim bone id"""
    t, o, s = next(_chunks(data, 0, len(data))); assert t == 0x10
    for t2, o2, s2 in _chunks(data, o, o + s):
        if t2 != 0x0E:
            continue
        it = _chunks(data, o2, o2 + s2)
        t3, o3, s3 = next(it)
        count = struct.unpack('<I', data[o3:o3 + 4])[0]
        frames = []
        for i in range(count):
            v = struct.unpack('<12fiI', data[o3 + 4 + i * 56:o3 + 4 + (i + 1) * 56])
            frames.append(dict(R=np.array([v[0:3], v[3:6], v[6:9]]).T, t=np.array(v[9:12]), parent=v[12], name=None, bone=None))
        i = 0
        for t3, o3, s3 in it:
            if t3 == 0x03:
                for t4, o4, s4 in _chunks(data, o3, o3 + s3):
                    if t4 == 0x253F2FE:
                        frames[i]['name'] = data[o4:o4 + s4].decode('latin1')
                    if t4 == 0x11E:
                        frames[i]['bone'] = struct.unpack('<iii', data[o4:o4 + 12])[1]
                i += 1
        return frames

def q2m(q):
    x, y, z, w = q
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])

def m2q(m):
    t = m[0, 0] + m[1, 1] + m[2, 2]
    if t > 0:
        s = np.sqrt(t + 1) * 2; q = [(m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, s / 4]
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = np.sqrt(1 + m[0, 0] - m[1, 1] - m[2, 2]) * 2; q = [s / 4, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s]
    elif m[1, 1] > m[2, 2]:
        s = np.sqrt(1 + m[1, 1] - m[0, 0] - m[2, 2]) * 2; q = [(m[0, 1] + m[1, 0]) / s, s / 4, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s]
    else:
        s = np.sqrt(1 + m[2, 2] - m[0, 0] - m[1, 1]) * 2; q = [(m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, s / 4, (m[1, 0] - m[0, 1]) / s]
    q = np.array(q)
    return q / np.linalg.norm(q)

def unit(v):
    v = np.asarray(v, float)
    return v / np.linalg.norm(v)

def rot(axis, deg):
    a = unit(axis); t = np.radians(deg); c, s = np.cos(t), np.sin(t); x, y, z = a
    return np.array([[c + x * x * (1 - c), x * y * (1 - c) - z * s, x * z * (1 - c) + y * s],
                     [y * x * (1 - c) + z * s, c + y * y * (1 - c), y * z * (1 - c) - x * s],
                     [z * x * (1 - c) - y * s, z * y * (1 - c) + x * s, c + z * z * (1 - c)]])

X, Y, Z = np.eye(3)

def sph(az, el):
    """a direction in a body frame: az from forward toward the right, el over the horizontal (degrees)"""
    a, e = np.radians(az), np.radians(el)
    return np.array([np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), np.sin(e)])

def frame_spine(up, fwd):
    up = unit(up); fwd = unit(fwd - up * np.dot(fwd, up))
    return np.column_stack([up, fwd, np.cross(up, fwd)])

NEUTRAL_SPINE = frame_spine(Z, Y)           # [up, forward, left]
NEUTRAL_ROOT = np.column_stack([Y, -X, Z])  # [forward, left, up]
ARM_UPPER, ARM_FORE, LEG_UPPER, LEG_LOWER = 0.295, 0.26, 0.456, 0.412

# The bones an animation keys, with their HAnim ids (ped.ifp's)
BONES = [('Root', 0), ('Pelvis', 1), ('Spine', 2), ('Spine1', 3), ('Neck', 4), ('Head', 5),
         ('Bip01 L Clavicle', 31), ('L UpperArm', 32), ('L Forearm', 33), ('L Hand', 34), ('L Finger', 35),
         ('Bip01 R Clavicle', 21), ('R UpperArm', 22), ('R Forearm', 23), ('R Hand', 24), ('R Finger', 25),
         ('L Thigh', 41), ('L Calf', 42), ('L Foot', 43), ('R Thigh', 51), ('R Calf', 52), ('R Foot', 53)]

def body_rotation(P):
    return rot(Z, P.get('yaw', 0)) @ rot(X, P.get('pitch', 0)) @ rot(Y, P.get('roll', 0)) @ rot(Z, P.get('spin', 0))

def pelvis_rotation(P):
    return body_rotation(P) @ rot(X, P.get('pelvis_pitch', 0)) @ rot(Z, P.get('pelvis_twist', 0))

def chest_rotation(P):
    return pelvis_rotation(P) @ rot(Z, P.get('chest_twist', 0)) @ rot(X, P.get('chest_pitch', 0)) @ rot(Y, P.get('chest_side', 0))

class Rig:
    def __init__(self, base):
        """base: the game's folder (models/gta3.img, anim/ped.ifp)"""
        self.frames = clump_frames(img_file(base, 'player.dff'))
        self.bybone = {f['bone']: i for i, f in enumerate(self.frames) if f['bone'] is not None and f['bone'] >= 0}
        self.byname = {f['name']: i for i, f in enumerate(self.frames)}
        # (the idle stance's clavicles against its chest, turned to face +y: the shoulders' rest)
        _, anims = ifp.read(f'{base}/anim/ped.ifp')
        ref = self.pose(self.anim_local(next(a for a in anims if a['name'] == 'IDLE_stance'), 0.0))
        g = lambda n: ref[self.byname[n]][0]
        chest = g('Spine1') @ NEUTRAL_SPINE.T
        self.clav = {s: chest.T @ g(f'Bip01 {s} Clavicle') for s in 'LR'}
        # (the bind pose's wrists, ankles, fingers: neutral)
        self.hand = {s: self.frames[self.byname[f'{s} Hand']]['R'] for s in 'LR'}
        self.foot = {s: self.frames[self.byname[f'{s} Foot']]['R'] for s in 'LR'}
        self.finger = {s: self.frames[self.byname[f'{s} Finger']]['R'] for s in 'LR'}

    def pose(self, local):
        """{frame index: (local rotation, local position or None)} -> [(world rotation, world position)] per frame"""
        out = []
        for i, f in enumerate(self.frames):
            R, t = local.get(i, (f['R'], None))
            t = f['t'] if t is None else t
            if f['parent'] < 0:
                out.append((R, t))
            else:
                Gp, pp = out[f['parent']]
                out.append((Gp @ R, pp + Gp @ t))
        return out

    def anim_local(self, anim, time):
        local = {}
        for s in anim['seqs']:
            if not s['frames']:
                continue
            i = self.bybone.get(s['tag']) if s['tag'] is not None else self.byname.get(s['name'])
            if i is None:
                continue
            k = 0
            while k + 1 < len(s['frames']) and s['frames'][k + 1][2] <= time:
                k += 1
            q, t, _ = s['frames'][k]
            local[i] = (q2m(np.array(q) * [-1, -1, -1, 1]), np.array(t) if t is not None else None)
        return local

    @staticmethod
    def limb(u, pole, bend):
        """a two-bone limb's upper and lower rotations: the upper along u, its middle joint toward pole, bent by bend"""
        u = unit(u); p = unit(pole - u * np.dot(pole, u)); h = unit(np.cross(p, u))
        lower = u * np.cos(np.radians(bend)) - p * np.sin(np.radians(bend))
        return np.column_stack([u, np.cross(-h, u), -h]), np.column_stack([lower, np.cross(-h, lower), -h])

    def build(self, P):
        """pose parameters -> {frame index: (local rotation, local position or None)}"""
        G = {}
        body = body_rotation(P)
        G['Root'] = body @ NEUTRAL_ROOT
        pel = pelvis_rotation(P)
        G['Pelvis'] = G['Spine'] = pel @ NEUTRAL_SPINE
        chest = chest_rotation(P)
        G['Spine1'] = chest @ NEUTRAL_SPINE
        neck = chest @ rot(X, P.get('neck_pitch', 0))
        G['Neck'] = neck @ NEUTRAL_SPINE
        G['Head'] = neck @ rot(Z, P.get('head_yaw', 0)) @ rot(X, P.get('head_pitch', 0)) @ rot(Y, P.get('head_roll', 0)) @ NEUTRAL_SPINE
        for s, sign in (('R', 1), ('L', -1)):
            a = P[s + 'arm']  # dir (chest frame), pole, bend; shrug, reach, twist, wrist, palm, curl
            G[f'Bip01 {s} Clavicle'] = chest @ rot(Y, sign * a.get('shrug', 0)) @ rot(Z, -sign * a.get('reach', 0)) @ self.clav[s]
            G1, G2 = self.limb(chest @ unit(a['dir']), chest @ unit(a['pole']), a['bend'])
            G[f'{s} UpperArm'], G[f'{s} Forearm'] = G1, G2
            G[f'{s} Hand'] = G2 @ rot(X, a.get('twist', 0) * sign) @ rot(Z, a.get('wrist', 0)) @ self.hand[s] @ rot(X, a.get('palm', 0) * sign)
            l = P[s + 'leg']  # dir (pelvis frame), pole, bend, ankle (< 0: the toes pointed)
            G1, G2 = self.limb(pel @ unit(l['dir']), pel @ unit(l.get('pole', (0, 1, 0))), l['bend'])
            G[f'{s} Thigh'], G[f'{s} Calf'] = G1, G2
            G[f'{s} Foot'] = G2 @ rot(Z, l.get('ankle', 0)) @ self.foot[s]
        local = {}
        for name, Gw in G.items():
            i = self.byname[name]; parent = self.frames[i]['parent']
            pname = self.frames[parent]['name']
            Gp = G[pname] if name != 'Root' and pname in G else np.eye(3)
            local[i] = (Gp.T @ Gw, None)
        for s in 'LR':
            local[self.byname[f'{s} Finger']] = (self.finger[s] @ rot(Z, P[s + 'arm'].get('curl', 0)), None)
        root = self.byname['Root']
        local[root] = (local[root][0], np.array(P.get('pos', (0, 0, 0)), float))
        return local

    def joint(self, P, name):
        return self.pose(self.build(P))[self.byname[name]][1]

def two_bone(S, T, a, b, pole):
    """the upper direction and the bend (degrees) putting a chain's end at T from S, its middle joint toward pole"""
    v = np.asarray(T, float) - S; d = np.linalg.norm(v); d = min(max(d, abs(a - b) + 1e-3), a + b - 1e-3); v = unit(v)
    alpha = np.arccos(np.clip((a * a + d * d - b * b) / (2 * a * d), -1, 1))
    gamma = np.arccos(np.clip((a * a + b * b - d * d) / (2 * a * b), -1, 1))
    p = unit(pole - v * np.dot(pole, v))
    return v * np.cos(alpha) + p * np.sin(alpha), 180 - np.degrees(gamma)

def plant_hands(rig, P, targets, poles):
    """pose P's arms reaching their wrists to targets (ped frame, {side: point}), the elbows toward poles"""
    C = chest_rotation(P)
    pose = rig.pose(rig.build(P))
    for s, T in targets.items():
        S = pose[rig.byname[f'{s} UpperArm']][1]
        u, bend = two_bone(S, T, ARM_UPPER, ARM_FORE, np.asarray(poles[s], float))
        elbow = unit(np.asarray(poles[s], float) - u * np.dot(poles[s], u))
        P[s + 'arm'] = dict(P[s + 'arm'], dir=tuple(C.T @ u), bend=bend, pole=tuple(C.T @ elbow))
    return P

def to_anim(rig, name, fn, length, fps=30, loop=True):
    """an animation of fn(phase 0..1) -> pose parameters, keyed fps times a second over length seconds"""
    count = int(round(length * fps)); times = [i / fps for i in range(count + 1)]
    keys = {b: [] for b, _ in BONES}
    for t in times:
        local = rig.build(fn((t / length) % 1.0 if loop and t < length else min(t / length, 1.0)))
        for b, _ in BONES:
            R, tr = local[rig.byname[b]]
            q = m2q(R)
            if keys[b] and np.dot(keys[b][-1][0], q) < 0:
                q = -q
            keys[b].append((q, tr))
    seqs = []
    for b, tag in BONES:
        # (stored inverted, as the game's files: its loader inverts them)
        frames = [((-q[0], -q[1], -q[2], q[3]), tuple(tr) if b == 'Root' else None, t) for (q, tr), t in zip(keys[b], times)]
        seqs.append(dict(name=b, tag=tag, frames=frames))
    return dict(name=name, seqs=seqs)
