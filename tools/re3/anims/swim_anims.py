# Orthros' swimming animations for Vice City's peds: our own keyframes on the game's ped skeleton (rig.py), written into
# anim/orthros_swim.ifp by make.py. Body frame: x right, y forward (the face), z up, as the ped stands; the root's pitch
# lays the body down (-90: prone, the head along the ped's forward). The ped's origin is at the water's surface while
# swimming (src/extras/orthros_swim.cpp), at the body's centre under water. Every animation is a function of its phase
# (0..1) returning the pose's parameters (rig.Rig.build), keyed 30 times a second.
import numpy as np
from rig import sph, unit, plant_hands

TAU = 2 * np.pi
def s(x): return np.sin(TAU * x)
def c(x): return np.cos(TAU * x)
def smooth(x): x = min(max(x, 0.0), 1.0); return x * x * (3 - 2 * x)
def lerp(a, b, t): return a + (b - a) * t
def keys(ph, table, loop=True):
    """table: [(phase, value)], smooth (cosine) interpolation between keys, value scalar or tuple"""
    tb = sorted(table)
    if loop: tb = [(tb[-1][0] - 1, tb[-1][1])] + tb + [(tb[0][0] + 1, tb[0][1])]
    for (p0, v0), (p1, v1) in zip(tb, tb[1:]):
        if p0 <= ph <= p1:
            t = (ph - p0) / (p1 - p0) if p1 > p0 else 0; t = 0.5 - 0.5 * np.cos(np.pi * t)
            return tuple(np.array(v0, float) + (np.array(v1, float) - np.array(v0, float)) * t) if isinstance(v0, tuple) else v0 + (v1 - v0) * t
    return tb[-1][1]

# ---- treading water: upright, head out, hands sculling, legs eggbeater (2.0 s)
def tread(ph):
    P = dict(pos=(0, -0.05, -0.60 + 0.025 * s(2 * ph)), pitch=-12 + 2 * s(2 * ph + 0.1), roll=0,
             chest_pitch=-4, neck_pitch=6, head_pitch=-4 + 2 * s(2 * ph))
    for side, sg, off in (('R', 1, 0.0), ('L', -1, 0.5)):
        a = s(ph + off * 0)  # (both hands scull together, in then out)
        P[side + 'arm'] = dict(dir=sph(sg * (58 + 16 * a), -32 + 4 * a), pole=(sg * 0.6, -1, 0.3), bend=62 - 10 * a,
                               twist=-10 * a, wrist=8 * a, shrug=0)
        k = ph + off
        P[side + 'leg'] = dict(dir=unit((sg * (0.42 + 0.10 * c(k)), 0.55 + 0.25 * s(k), -1)), pole=unit((sg * 0.5, 1, 0.2)),
                               bend=88 + 24 * c(k + 0.15), ankle=-25 + 10 * s(k))
    return P

# ---- breaststroke: slow swim (1.6 s). 0 glide, 0.12 outsweep, 0.32 insweep, 0.45 hands together, 0.5-0.62 kick
def breast(ph):
    rise = keys(ph, [(0.0, 0.0), (0.18, 0.2), (0.38, 1.0), (0.5, 0.8), (0.7, 0.0)])
    P = dict(pos=(0, -0.38, -0.20 + 0.10 * rise), pitch=-84 + 14 * rise, chest_pitch=-6 * rise,
             neck_pitch=26 + 6 * rise, head_pitch=28 + 4 * rise)
    # arms: direction in the body frame (z: ahead of the swimmer; y: down in the water; x: out)
    adir = keys(ph, [(0.00, (0.10, 0.18, 1.0)), (0.10, (0.10, 0.18, 1.0)), (0.22, (0.55, 0.25, 0.85)),
                     (0.36, (0.80, 0.45, 0.10)), (0.46, (0.30, 0.95, 0.15)), (0.56, (0.10, 0.45, 0.85)), (0.66, (0.10, 0.18, 1.0))])
    bend = keys(ph, [(0.0, 4), (0.12, 6), (0.22, 25), (0.36, 95), (0.46, 125), (0.56, 40), (0.66, 4)])
    twist = keys(ph, [(0.0, 0), (0.12, 25), (0.30, 10), (0.40, -30), (0.5, -40), (0.6, 0)])
    # legs: thigh direction in the body frame (-z: toward the feet), knee bent toward the back (the surface)
    ldir = keys(ph, [(0.0, (0.04, 0.0, -1)), (0.30, (0.06, 0.05, -1)), (0.44, (0.30, 0.55, -1)), (0.52, (0.42, 0.50, -1)),
                     (0.60, (0.22, 0.12, -1)), (0.70, (0.04, 0.0, -1))])
    kbend = keys(ph, [(0.0, 4), (0.28, 10), (0.44, 115), (0.52, 105), (0.60, 30), (0.70, 4)])
    ank = keys(ph, [(0.0, -55), (0.30, -45), (0.44, 15), (0.54, 10), (0.64, -50), (0.72, -55)])
    for side, sg in (('R', 1), ('L', -1)):
        d = (sg * adir[0], adir[1], adir[2])
        P[side + 'arm'] = dict(dir=d, pole=unit((sg * 0.7, -0.9, -0.2)), bend=bend, twist=twist, wrist=10, shrug=12 * max(adir[2], 0),
                               reach=0)
        P[side + 'leg'] = dict(dir=(sg * ldir[0], ldir[1], ldir[2]), pole=unit((sg * 0.6, 1, 0)), bend=kbend, ankle=ank)
    return P

# ---- front crawl: fast swim (1.2 s for a stroke of each arm), body roll, 6 kicks, a breath to the right
def crawl_arm(ph):
    """one arm, phase 0: entering ahead; 0-0.55 the pull under the body, 0.55-1 the recovery over the water"""
    if ph < 0.55:
        t = ph / 0.55
        th = 10 + 165 * (t * t * (3 - 2 * t))
        bend = 10 + 85 * np.sin(np.pi * t) ** 1.5
        d = (0.12 + 0.10 * np.sin(np.pi * t), np.sin(np.radians(th)), np.cos(np.radians(th)))
        pole = (0.8, -0.6, 0.0)  # (the elbow high, out)
        twist = -15 + 25 * t
    else:
        t = (ph - 0.55) / 0.45; th = 175 + 195 * (t * t * (3 - 2 * t))
        bend = 30 + 85 * np.sin(np.pi * t)
        d = (0.45 + 0.35 * np.sin(np.pi * t), np.sin(np.radians(th)) * 0.9, np.cos(np.radians(th)))
        pole = (0.4, -1.0, -0.2)
        twist = 30 * np.sin(np.pi * t)
    return d, pole, bend, twist
def crawl(ph):
    spin = 32 * s(ph + 0.02)            # (the body rolls toward the pulling arm: right shoulder down first)
    breath = smooth((ph - 0.48) / 0.08) * (1 - smooth((ph - 0.78) / 0.1))
    P = dict(pos=(0, -0.42, -0.20 + 0.015 * s(2 * ph)), pitch=-86, spin=spin, chest_twist=4 * s(ph),
             neck_pitch=8, head_pitch=12 - 6 * breath, head_yaw=-spin * 0.6 - 55 * breath)
    for side, sg, off in (('R', 1, 0.0), ('L', -1, 0.5)):
        d, pole, bend, twist = crawl_arm((ph + off) % 1.0)
        P[side + 'arm'] = dict(dir=(sg * d[0], d[1], d[2]), pole=(sg * pole[0], pole[1], pole[2]), bend=bend, twist=twist, wrist=5,
                               shrug=10 * max(d[2], 0))
        k = s(3 * ph + (0.5 if side == 'L' else 0))
        P[side + 'leg'] = dict(dir=(sg * 0.06, 0.22 * k + 0.08, -1), pole=(0, 1, 0), bend=8 + 12 * max(0, -k), ankle=-60)
    return P


# ---- climbing out onto a quay: from treading water at D0 from the wall, its top HREF over the water, to standing on it
# (the engine moves the ped's origin by the real height's difference while the hands reach: hands then on the edge)
RIG = None  # (the rig the climbs plant their hands with: animations() sets it)
D0 = 0.40
def climb_factory(HREF, LOW):
    # phases: reach, grab, pull, press, knee, rise, stand
    if LOW:
        T = dict(reach=0.12, grab=0.22, press=0.50, knee=0.66, rise=0.83)
    else:
        T = dict(reach=0.14, grab=0.27, press=0.58, knee=0.73, rise=0.87)
    STAND = (0, D0 + 0.50, HREF + 1.04 - 0.02)
    hand_z = HREF + 0.07
    def root(ph):
        if LOW:
            tab = [(0.0, (0, -0.05, -0.60)), (T['reach'], (0, 0.00, -0.45)), (T['grab'], (0, 0.08, -0.32)),
                   (T['press'], (0, 0.20, HREF + 0.12)), (T['knee'], (0, 0.36, HREF + 0.26)),
                   (T['rise'], (0, 0.62, HREF + 0.70)), (1.0, STAND)]
        else:
            tab = [(0.0, (0, -0.05, -0.60)), (T['reach'], (0, 0.00, -0.38)), (T['grab'], (0, 0.10, 0.02)),
                   (0.44, (0, 0.14, 0.62)), (T['press'], (0, 0.20, HREF + 0.10)), (T['knee'], (0, 0.34, HREF + 0.26)),
                   (T['rise'], (0, 0.64, HREF + 0.72)), (1.0, STAND)]
        return keys(ph, tab, loop=False)
    def pitch(ph):
        tab = [(0.0, -12), (T['reach'], -4), (T['grab'], -6), (T['press'], -24), (T['knee'], -42), (T['rise'], -22), (1.0, 0)]
        return keys(ph, tab, loop=False)
    def fn(ph):
        P = dict(pos=root(ph), pitch=pitch(ph), neck_pitch=keys(ph, [(0, 6), (T['grab'], 8), (T['knee'], 14), (1, 0)], loop=False),
                 head_pitch=keys(ph, [(0, -4), (T['reach'], -14), (T['grab'], -8), (T['press'], 4), (T['knee'], 10), (1, 0)], loop=False))
        # arms: from the tread's sculling up to the edge; planted from the grab to the rise; then down to the sides
        free = keys(ph, [(0.0, (0.75, 0.30, -0.45)), (T['reach'], (0.30, 0.45, 1.0)), (T['grab'], (0.28, 0.6, 0.9)),
                         (T['rise'], (0.25, 0.5, -0.5)), (1.0, (0.12, 0.02, -1.0))], loop=False)
        fbend = keys(ph, [(0, 60), (T['reach'], 25), (T['rise'], 30), (1.0, 12)], loop=False)
        for s, sg in (('R', 1), ('L', -1)):
            P[s + 'arm'] = dict(dir=(sg * free[0], free[1], free[2]), pole=(sg * 0.6, -1, 0.2), bend=fbend, shrug=0, wrist=0)
        # legs: treading, hanging against the wall, the right knee onto the edge, then standing
        rk = keys(ph, [(0.0, (0.40, 0.55, -1)), (T['grab'], (0.10, 0.05, -1)), (T['press'], (0.12, 0.10, -1)),
                       (T['knee'], (0.10, 1.0, -0.15)), (T['rise'], (0.08, 0.35, -1)), (1.0, (0.05, 0.0, -1))], loop=False)
        rb = keys(ph, [(0.0, 88), (T['grab'], 30), (T['press'], 40), (T['knee'], 125), (T['rise'], 30), (1.0, 5)], loop=False)
        lk = keys(ph, [(0.0, (-0.40, 0.55, -1)), (T['grab'], (-0.10, 0.10, -1)), (T['press'], (-0.10, 0.0, -1)),
                       (T['knee'], (-0.10, 0.75, -1)), (T['rise'], (-0.10, 0.70, -0.6)), (1.0, (-0.05, 0.0, -1))], loop=False)
        lb = keys(ph, [(0.0, 88), (T['grab'], 25), (T['press'], 20), (T['knee'], 45), (T['rise'], 95), (1.0, 5)], loop=False)
        P['Rleg'] = dict(dir=rk, pole=(0.3, 1, 0), bend=rb, ankle=keys(ph, [(0, -25), (T['press'], -30), (T['knee'], -10), (1, 0)], loop=False))
        P['Lleg'] = dict(dir=lk, pole=(-0.3, 1, 0), bend=lb, ankle=keys(ph, [(0, -25), (T['press'], -35), (T['rise'], -20), (1, 0)], loop=False))
        # the hands planted on the edge (with a short blend in and out)
        w = smooth((ph - T['grab'] + 0.06) / 0.06) * (1 - smooth((ph - T['rise'] + 0.02) / 0.08))
        if w > 0:
            Pp = dict(P); Pp = plant_hands(RIG, Pp, {'R': (0.24, D0 + 0.10, hand_z), 'L': (-0.24, D0 + 0.10, hand_z)},
                                               {'R': (0.8, -0.6, 0.0), 'L': (-0.8, -0.6, 0.0)})
            for s in 'RL':
                a, b = P[s + 'arm'], Pp[s + 'arm']
                if w >= 0.999: P[s + 'arm'] = b
                else:
                    P[s + 'arm'] = dict(a, dir=tuple(unit(np.array(a['dir']) * (1 - w) + np.array(b['dir']) * w)),
                                        bend=a['bend'] * (1 - w) + b['bend'] * w, pole=tuple(unit(np.array(a['pole']) * (1 - w) + np.array(b['pole']) * w)))
                P[s + 'arm']['wrist'] = -70 * w
        return P
    return fn
CLIMB_HIGH_HREF, CLIMB_LOW_HREF = 1.0, 0.35

# ---- under water: a breaststroke held under (the head down a little, the pull longer, to the thighs), the body centred
# on the ped's origin; level, head down and head up (the engine blends them by the way it goes)
def under_factory(tilt):
    def fn(ph):
        P = breast(ph)
        rise = keys(ph, [(0.0, 0.0), (0.18, 0.2), (0.38, 1.0), (0.5, 0.8), (0.7, 0.0)])
        pitch = -90 + tilt + 6 * rise
        # (the body's centre - its pelvis 0.38 behind the head's way - kept on the origin whatever the tilt)
        P['pos'] = (0, -0.30 * np.cos(np.radians(tilt)), 0.30 * np.sin(np.radians(tilt)) - 0.05)
        P['pitch'] = pitch
        P['chest_pitch'] = -3 * rise
        P['neck_pitch'] = 10 + 4 * rise
        P['head_pitch'] = 8 + 4 * rise
        return P
    return fn

# ---- the surface dive: from the breaststroke's glide at the surface, head and arms down, hips up, legs following,
# into the head-down underwater stroke's start
def dive(ph):
    a = breast(0.0)
    b = under_factory(-40)(0.0)
    w = smooth(ph / 0.75)
    P = dict(a)
    P['pos'] = tuple(np.array(a['pos']) * (1 - w) + np.array(b['pos']) * w)
    P['pitch'] = lerp(a['pitch'], -150, smooth(ph / 0.45)) if ph < 0.45 else lerp(-150, b['pitch'], smooth((ph - 0.45) / 0.55))
    P['neck_pitch'] = lerp(a['neck_pitch'], b['neck_pitch'], w)
    P['head_pitch'] = lerp(a['head_pitch'], b['head_pitch'], w)
    # (the hips piked first - the legs lifted out behind -, then straight)
    pike = np.sin(np.pi * min(ph / 0.7, 1.0))
    P['pelvis_pitch'] = 0
    for s in 'RL':
        sg = 1 if s == 'R' else -1
        arm = dict(b[s + 'arm']); arm['dir'] = (sg * 0.10, 0.25 + 0.2 * pike, 1.0); arm['bend'] = 6
        P[s + 'arm'] = arm
        leg = dict(a[s + 'leg']); leg['dir'] = (sg * 0.04, 0.9 * pike, -1.0); leg['bend'] = 10 * pike; leg['ankle'] = -55
        P[s + 'leg'] = leg
    return P

def animations(rig):
    """[(name, function of the phase, seconds, looped)] in the order of the engine's ids (ANIM_ORTHROS_SWIM_*)"""
    global RIG
    RIG = rig
    return [('SWIM_tread', tread, 2.0, True), ('SWIM_breast', breast, 1.6, True), ('SWIM_crawl', crawl, 1.2, True),
            ('SWIM_climb', climb_factory(CLIMB_HIGH_HREF, False), 2.0, False),
            ('SWIM_climblow', climb_factory(CLIMB_LOW_HREF, True), 1.5, False),
            ('SWIM_under', under_factory(0), 1.6, True), ('SWIM_underdown', under_factory(-40), 1.6, True),
            ('SWIM_underup', under_factory(40), 1.6, True), ('SWIM_dive', dive, 0.9, False)]
