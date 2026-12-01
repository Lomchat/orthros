# Orthros' jetpack animations, anim/orthros_jetpack.ifp (block "orthros_jetpack"): the ones Orthros' edition of Vice City
# plays while the player wears San Andreas' jetpack (revc-orthros-jetpack.patch, src/extras/orthros_jetpack.cpp). San
# Andreas' own jetpack poses are in no file at hand (its CTaskSimpleJetPack swings the legs itself, from its ped.ifp's
# idle): these are Orthros' own, made on the game's ped skeleton (rig.py), as San Andreas shows its rider —
#   - both hands on the pack's two handles, the forearms forward at the hips, the legs hanging, the toes down;
#   - OJET_hover: hovering, the legs swaying slowly;  OJET_stand: the same on the ground, the legs straight, the feet flat;
#   - OJET_fwd, OJET_back: flying forward (the body leaning in, the legs trailing) or back (the legs ahead);
#   - OJET_left, OJET_right: turning (banked, the legs swung out);
#   - OJET_gun, OJET_gun_up, OJET_gun_down: the right arm alone (partial animations), held straight ahead for a
#     one-handed weapon, level, 45 degrees up, 45 down — blended by the engine as the camera aims.
# The engine blends the flight's four by the player's speed and turn, as their weights.
# Body frame: x right, y forward (the face), z up; the ped's origin stays where the game keeps it (its centre, 1 m over the
# feet). Each animation is a function of its phase (0..1) returning rig.Rig.build's pose, keyed 30 times a second. The same
# inputs give the same bytes.
# Usage: python3 tools/re3/anims/jetpack.py <Vice City's folder: models/gta3.img, anim/ped.ifp> <out .ifp>
#        [--preview <png> <animation> <phases,...>]   (a stick figure of some phases: front, side, top; needs Pillow)
import sys
import numpy as np
import rig as R
import ifp
from rig import unit

TAU = 2 * np.pi
def s(x): return np.sin(TAU * x)
def c(x): return np.cos(TAU * x)

# (the handles: the hands' grip at the hips' front, the elbows bent back — the arms' part of every pose)
def holding(P, extra=0.0):
    for side, sg in (('R', 1), ('L', -1)):
        P[side + 'arm'] = dict(dir=unit((sg * 0.20, -0.18, -1.0)), pole=unit((sg * 0.25, -1.0, 0.1)), bend=88 + extra,
                               twist=sg * 0, wrist=-10, shrug=4, curl=-55)
    return P

def legs(P, fwd, side, bend, ankle, sway=0.0, spread=0.14):
    """the legs: their thighs `fwd` forward (< 0: back), `side` to the right (both), the knees bent, the toes down"""
    for leg, sg in (('R', 1), ('L', -1)):
        P[leg + 'leg'] = dict(dir=unit((sg * spread + side, fwd + sg * sway, -1.0)), pole=unit((sg * 0.15, 1.0, 0.0)),
                              bend=bend, ankle=ankle)
    return P

# ---- hovering: upright, a slow sway of the legs and a small bob (2.4 s)
def hover(ph):
    P = dict(pos=(0, 0, 0.015 * s(ph)), pitch=-3, chest_pitch=2, neck_pitch=-2, head_pitch=4)
    holding(P)
    return legs(P, fwd=0.06 + 0.04 * s(ph), side=0.0, bend=14 + 6 * s(ph + 0.25), ankle=-30, sway=0.03 * s(ph + 0.1))

# ---- standing on the ground with it: the legs straight, the feet flat (2.4 s)
def stand(ph):
    P = dict(pos=(0, 0, 0.005 * s(ph)), pitch=0, chest_pitch=2, neck_pitch=-2, head_pitch=3)
    holding(P)
    return legs(P, fwd=0.02, side=0.0, bend=4, ankle=-2, spread=0.11)

# ---- flying forward: leaning in, the legs trailing (1.6 s)
def fwd(ph):
    P = dict(pos=(0, 0, 0.01 * s(ph)), pitch=-16, chest_pitch=-4, neck_pitch=14, head_pitch=12)
    holding(P, extra=-6)
    return legs(P, fwd=-0.24 + 0.03 * s(ph), side=0.0, bend=24 + 6 * s(ph + 0.3), ankle=-45, sway=0.04 * s(ph))

# ---- flying back: leaning back, the legs ahead (1.6 s)
def back(ph):
    P = dict(pos=(0, 0, 0.01 * s(ph)), pitch=12, chest_pitch=4, neck_pitch=-8, head_pitch=-6)
    holding(P, extra=4)
    return legs(P, fwd=0.32 + 0.03 * s(ph), side=0.0, bend=20 + 5 * s(ph + 0.3), ankle=-20, sway=0.03 * s(ph))

# ---- turning: banked toward the turn, the legs swung out of it (1.6 s); sg 1 right, -1 left
def turn(sg):
    def fn(ph):
        P = dict(pos=(0, 0, 0.01 * s(ph)), roll=14 * sg, chest_side=-4 * sg, head_roll=-8 * sg, pitch=-4)
        holding(P)
        return legs(P, fwd=0.04, side=-0.14 * sg, bend=20 + 5 * s(ph), ankle=-32, sway=0.02 * s(ph))
    return fn

# ---- a one-handed weapon: the right arm straight ahead (the rest the flight's: partial), level, 45 degrees up or down —
# the engine blends the three by where the camera aims
def gun(el):
    def fn(ph):
        P = hover(0.0)
        P['Rarm'] = dict(dir=R.sph(4, el), pole=unit((0.6, 0.0, -1.0)), bend=4, twist=0, wrist=0, shrug=6, reach=8, curl=-55)
        return P
    return fn

ARM_BONES = ('Bip01 R Clavicle', 'R UpperArm', 'R Forearm', 'R Hand', 'R Finger')

# The file's animations, in the order of the engine's ids (AnimationId.h, ANIM_ORTHROS_JETPACK_*; AnimManager.cpp's
# aOrthrosJetpackAnimations): name, pose, length (s), looping, the bones keyed (None: all)
ANIMS = [
    ('OJET_hover', hover, 2.4, True, None),
    ('OJET_stand', stand, 2.4, True, None),
    ('OJET_fwd', fwd, 1.6, True, None),
    ('OJET_back', back, 1.6, True, None),
    ('OJET_left', turn(-1), 1.6, True, None),
    ('OJET_right', turn(1), 1.6, True, None),
    ('OJET_gun', gun(-2), 1.0, True, ARM_BONES),
    ('OJET_gun_up', gun(43), 1.0, True, ARM_BONES),
    ('OJET_gun_down', gun(-47), 1.0, True, ARM_BONES),
]

def animations(r):
    out = []
    for name, fn, length, loop, bones in ANIMS:
        a = R.to_anim(r, name, fn, length, fps=30, loop=loop)
        if bones:
            a['seqs'] = [q for q in a['seqs'] if q['name'] in bones]
        out.append(a)
    return out

def main(argv):
    base, out = argv[0], argv[1]
    r = R.Rig(base)
    if '--preview' in argv:
        from make import preview
        png, name, phases = argv[argv.index('--preview') + 1:argv.index('--preview') + 4]
        preview(r, dict((n, f) for n, f, *_ in ANIMS)[name], [float(p) for p in phases.split(',')], png)
        return
    anims = animations(r)
    ifp.write(out, 'orthros_jetpack', anims)
    print(out, [a['name'] for a in anims])

if __name__ == '__main__':
    main(sys.argv[1:])
