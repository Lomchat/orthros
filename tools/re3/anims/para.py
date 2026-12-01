#!/usr/bin/env python3
"""Orthros' parachute animations, anim/orthros_para.ifp (block "orthros_para"): the ones the parachute plays
(revc-orthros-parachute.patch, src/extras/orthros_parachute.cpp; docs/browser-ports.md "The parachute"):
  - San Andreas' (its anim/parachute.ifp's, D142): the canopy opening, hanging under it, its steering, its brake and the
    landing — taken as they are from ZAZ's "ViceCity PARACHUTE" (ModDB, 2026: its ped.ifp, the game's own with San
    Andreas' parachute's animations added, made Vice City's with MAJEST1C_R3's ifp editor);
  - Orthros' own: the free fall (spread, turning left and right, diving head first) made on the game's ped skeleton
    (rig.py), which that file has not (San Andreas' FALL_SkyDive* are not in it).
The file goes among the reVC fork's game files (gamefiles/anim/, through the patch), beside the game's anim/ped.ifp and
Orthros' other files (orthros_move.ifp, orthros_vext.ifp). The same inputs give the same bytes.

Usage: python3 -I tools/re3/anims/para.py <Vice City's folder: models/gta3.img, anim/ped.ifp> <ZAZ's ped.ifp> <out .ifp>
       [--preview <png> <animation> <times,...>]   (stick figures of an animation of the file at some times: front, side,
                                                     top; needs Pillow)
"""
import hashlib
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ifp  # noqa: E402
import rig as R  # noqa: E402
from rig import sph  # noqa: E402

# ZAZ's ped.ifp (ViceCity_PARACHUTE.zip: ParachuteFiles/modloader/Parachute/ped.ifp)
ZAZ_SHA256 = '541b231975bf753769faf577c43db163df477fbc931d90677963b0fbd766c2cb'

TAU = 2 * np.pi
def s(x): return np.sin(TAU * x)
def c(x): return np.cos(TAU * x)


# ---- Orthros' free fall. Body frame: x right, y forward (the face), z up as the ped stands; the root's pitch lays the
# body down (-90: prone, belly to the ground, the head along the ped's forward). The ped's origin at the body's centre.
def arch(ph, roll=0.0, dive=0.0):
    """the arch: belly down, the hips pushed forward, arms out and bent up, the shins up; `roll` banks it (degrees, > 0
    to the right: about the head-feet axis, the body's spin), `dive` (0..1) folds it into a head-first dive (arms back along the body, legs together)"""
    flutter = 0.5 * s(3 * ph)  # (the air's buffet)
    lerp = lambda a, b: np.asarray(a, float) * (1 - dive) + np.asarray(b, float) * dive
    P = dict(pos=(0, 0, 0), pitch=-90 + 8 * (1 - dive) - 40 * dive, spin=roll, chest_pitch=-12 * (1 - dive) + 4 * dive,
             pelvis_pitch=10 * (1 - dive), neck_pitch=-34 * (1 - dive) - 14 * dive, head_pitch=-14 * (1 - dive))
    for side, sg in (('R', 1), ('L', -1)):
        bank = roll * sg / 30.0  # (the arm on the turn's side lower: toward the ground, the belly's side)
        # (the arch: the upper arms out at the shoulders' height, a little toward the head, the forearms bent up toward it;
        # the dive: along the body, toward the feet)
        P[side + 'arm'] = dict(
            dir=tuple(lerp((sg * 0.92, 0.10 + 0.25 * bank + 0.04 * flutter, 0.38), (sg * 0.30, -0.12, -0.95))),
            pole=tuple(lerp((sg * 0.1, 0.25, -1.0), (sg * 0.2, -1.0, 0.0))), bend=86 * (1 - dive) + 10 * dive,
            shrug=8 * (1 - dive), reach=-4, palm=-20 * (1 - dive), curl=10)
        # (the legs apart, the knees toward the ground, the shins up into the air; the dive: together, straight)
        P[side + 'leg'] = dict(dir=tuple(lerp((sg * 0.30, -0.06, -0.95), (sg * 0.05, 0.0, -1.0))),
                               pole=(0, 1, 0), bend=(68 + 4 * flutter) * (1 - dive) + 6 * dive, ankle=-25)
    return P


def animations():
    """Orthros' own: (name, fn(phase) -> pose, seconds, loop)"""
    return [
        ('OPARA_skydive', lambda ph: arch(ph), 2.0, True),
        ('OPARA_skydive_L', lambda ph: arch(ph, roll=-28), 2.0, True),
        ('OPARA_skydive_R', lambda ph: arch(ph, roll=28), 2.0, True),
        ('OPARA_skydive_accel', lambda ph: arch(ph, dive=1.0), 2.0, True),
    ]


# The file's animations, in the order of the engine's ids (AnimationId.h, ANIM_ORTHROS_PARA_*; AnimManager.cpp's
# aOrthrosParaAnimations): (name in the file, its source, the name in the source)
ANIMS = [
    ('OPARA_skydive', 'orthros', 'OPARA_skydive'),
    ('OPARA_skydive_L', 'orthros', 'OPARA_skydive_L'),
    ('OPARA_skydive_R', 'orthros', 'OPARA_skydive_R'),
    ('OPARA_skydive_accel', 'orthros', 'OPARA_skydive_accel'),
    ('PARA_open', 'sa', 'PARA_open'),
    ('PARA_float', 'sa', 'PARA_float'),
    ('PARA_steerL', 'sa', 'PARA_steerL'),
    ('PARA_steerR', 'sa', 'PARA_steerR'),
    ('PARA_decel', 'sa', 'PARA_decel'),
    ('PARA_Land', 'sa', 'PARA_Land'),
]


def sa_anims(path):
    data = open(path, 'rb').read()
    if hashlib.sha256(data).hexdigest() != ZAZ_SHA256:
        sys.exit(f'{path}: not ZAZ\'s ped.ifp (ZAZ_SHA256)')
    _, anims = ifp.read(path)
    out = {}
    for a in anims:
        # (its sequences' names as San Andreas wrote them, " Pelvis": the engine finds a bone by its id, the names
        # tidied)
        out[a['name'].lower()] = dict(name=a['name'], seqs=[dict(sq, name=sq['name'].strip()) for sq in a['seqs']])
    return out


def build(base, zaz):
    r = R.Rig(base)
    ours = {name.lower(): R.to_anim(r, name, fn, length, fps=30, loop=loop) for name, fn, length, loop in animations()}
    sa = sa_anims(zaz)
    return r, [dict(name=name, seqs=(sa if source == 'sa' else ours)[src.lower()]['seqs']) for name, source, src in ANIMS]


def preview(r, anim, times, path):
    from PIL import Image, ImageDraw
    lines = [('Root', 'Pelvis'), ('Pelvis', 'Spine'), ('Spine', 'Spine1'), ('Spine1', 'Neck'), ('Neck', 'Head')] + \
        [(a.format(s=s_), b.format(s=s_)) for s_ in 'LR' for a, b in (('Neck', 'Bip01 {s} Clavicle'), ('Bip01 {s} Clavicle', '{s} UpperArm'),
         ('{s} UpperArm', '{s} Forearm'), ('{s} Forearm', '{s} Hand'), ('{s} Hand', '{s} Finger'), ('Spine', '{s} Thigh'), ('{s} Thigh', '{s} Calf'),
         ('{s} Calf', '{s} Foot'), ('{s} Foot', '{s} Toe0'))]
    size = 260
    img = Image.new('RGB', (size * 3, size * len(times)), (250, 250, 250)); d = ImageDraw.Draw(img)
    for row, t in enumerate(times):
        P = r.pose(r.anim_local(anim, t))
        for col, (ax, ay) in enumerate(((0, 2), (1, 2), (0, 1))):
            ox, oy = col * size + size / 2, row * size + size / 2
            pt = lambda p: (ox + p[ax] * size / 3.0, oy - p[ay] * size / 3.0)
            d.line([(ox - 4, oy), (ox + 4, oy)], fill=(80, 140, 255)); d.line([(ox, oy - 4), (ox, oy + 4)], fill=(80, 140, 255))
            for a, b in lines:
                if a in r.byname and b in r.byname:
                    colour = (200, 40, 40) if 'L ' in a + b else (40, 40, 200) if 'R ' in a + b else (30, 30, 30)
                    d.line([pt(P[r.byname[a]][1]), pt(P[r.byname[b]][1])], fill=colour, width=3)
            d.text((col * size + 4, row * size + 4), ('front', 'side (forward: right)', 'top')[col], fill=(90, 90, 90))
        d.text((4, row * size + 18), f'{anim["name"]} {t:.2f} s', fill=(0, 0, 0))
    img.save(path)


def main(argv):
    base, zaz, out = argv[0], argv[1], argv[2]
    r, anims = build(base, zaz)
    if '--preview' in argv:
        png, name, times = argv[argv.index('--preview') + 1:argv.index('--preview') + 4]
        anim = next(a for a in anims if a['name'].lower() == name.lower())
        preview(r, anim, [float(t) for t in times.split(',')], png)
        return
    ifp.write(out, 'orthros_para', anims)
    print(out, len(anims), 'animations', hashlib.sha256(open(out, 'rb').read()).hexdigest())


if __name__ == '__main__':
    main(sys.argv[1:])
