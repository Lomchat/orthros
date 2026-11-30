#!/usr/bin/env python3
"""Orthros' Vice City: Vice Extended's animations its aiming and drive-by need, in a file of their own beside the game's.

Usage: python3 -I tools/re3/anims/vext_anims.py <Vice Extended's anim/ped.ifp> <its models/ViceEx/anims.img> <out:
       gamefiles/anim/orthros_vext.ifp>

Vice Extended (Cowboy69, github.com/x87/gta-extended-2025; D142) ships its own anim/ped.ifp: the game's 234
animations and 38 more. The engine keeps reading the game's own anim/ped.ifp; these, taken from Vice Extended's file as
they are, go in Orthros' anim/orthros_vext.ifp, an ANPK block named "orthros_vext" that the engine loads after the
game's (src/extras/orthros_vext.cpp): the aiming walk (GunMove_*, Gun_stand), the seated drive-by poses (CAR_*_DB,
Drive_*_DB, DRIVE_BOAT_*_DB), the deaths in a vehicle (CAR_die_*) and, from the bikes' animations of its own
models/ViceEx/anims.img (beside its anims.dir; in its sources' history: x87/gta-extended-2025 at 90546624^), the four
bike kinds' drive-by poses (BIKEs/v/h/d_*_DB) and its standing fire poses of the rifles, the submachine guns, the
Python, the shotgun and the flamethrower (RIFLE_fire, UZI_fire, buddy_fire, python_fire, shotgun_fire, FLAME_fire): the
upper body only, where the game's move the whole body — the game's, playing at full blend while a gun is aimed, left no
weight to the walk's root motion (the animations' velocity extraction gives partial animations their blend first):
the player aiming one of them walked on the spot. The engine takes these six instead of the game's
(OrthrosVext::Override). The movements on foot (climbs, crouch, swims, sprints) are not here: anim/orthros_move.ifp has
them.
Checked: the file's sha256 is printed; the same input gives the same bytes."""
import hashlib, struct, sys

ANIMS = [
    'GunMove_BWD', 'GunMove_FWD', 'GunMove_L', 'GunMove_R', 'Gun_stand',
    'CAR_sit_DB', 'CAR_Lsit_DB', 'CAR_sitp_DB', 'CAR_sitpLO_DB',
    'Drive_L_DB', 'Drive_R_DB', 'Drive_LO_L_DB', 'Drive_LO_R_DB',
    'DRIVE_BOAT_DB', 'DRIVE_BOAT_L_DB', 'DRIVE_BOAT_R_DB',
    'CAR_die_horn_ds', 'CAR_die_ds', 'CAR_die_ps',
]
BIKE_ANIMS = [f'BIKE{k}_{a}_DB' for k in 'svhd' for a in ('Ride', 'Still', 'Left', 'Right', 'pushes', 'passenger')]
FIRE_ANIMS = ['RIFLE_fire', 'UZI_fire', 'buddy_fire', 'python_fire', 'shotgun_fire', 'FLAME_fire'] # (OrthrosVext::Override)
BLOCK = b'orthros_vext'

def pad4(n): return (n + 3) & ~3

def chunks(b, off, end):
    while off + 8 <= end:
        ident, size = b[off:off + 4], struct.unpack_from('<I', b, off + 4)[0]
        yield ident, off, off + 8 + pad4(size)
        off += 8 + pad4(size)

def animations(b):
    """{name: bytes of its NAME and DGAN chunks} of the file's every ANPK block"""
    out = {}
    for ident, start, end in chunks(b, 0, len(b)):
        if ident != b'ANPK':
            continue
        p = start + 8
        assert b[p:p + 4] == b'INFO'
        count = struct.unpack_from('<I', b, p + 8)[0]  # (the block's animations: some files are padded past them)
        p += 8 + pad4(struct.unpack_from('<I', b, p + 4)[0])
        for _ in range(count):
            assert b[p:p + 4] == b'NAME', b[p:p + 4]
            nsize = struct.unpack_from('<I', b, p + 4)[0]
            name = b[p + 8:p + 8 + nsize].split(b'\0')[0].decode('latin1')
            q = p + 8 + pad4(nsize)
            assert b[q:q + 4] == b'DGAN'
            q += 8 + pad4(struct.unpack_from('<I', b, q + 4)[0])
            out[name] = b[p:q]
            p = q
    return out

def img_entries(img):
    """{name: bytes} of a GTA III/VC CD image and its .dir beside it"""
    d = open(img[:-4] + '.dir', 'rb').read(); data = open(img, 'rb').read(); out = {}
    for i in range(len(d) // 32):
        off, size = struct.unpack_from('<II', d, i * 32)
        out[d[i * 32 + 8:i * 32 + 32].split(b'\0')[0].decode('latin1').lower()] = data[off * 2048:(off + size) * 2048]
    return out

def main():
    src, img, dst = sys.argv[1], sys.argv[2], sys.argv[3]
    anims = animations(open(src, 'rb').read())
    for name, data in img_entries(img).items():
        if name.endswith('.ifp'):
            anims.update({k: v for k, v in animations(data).items() if k in BIKE_ANIMS + FIRE_ANIMS})
    missing = [a for a in ANIMS + BIKE_ANIMS + FIRE_ANIMS if a not in anims]
    if missing:
        sys.exit(f'{src}, {img}: not Vice Extended\'s, missing {missing}')
    name = BLOCK + b'\0' * (pad4(len(BLOCK) + 1) - len(BLOCK))
    every = ANIMS + BIKE_ANIMS + FIRE_ANIMS
    info = struct.pack('<I', len(every)) + name
    body = b'INFO' + struct.pack('<I', len(info)) + info + b''.join(anims[a] for a in every)
    data = b'ANPK' + struct.pack('<I', len(body)) + body
    open(dst, 'wb').write(data)
    print(f'{dst}: {len(every)} animations, {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()}')

if __name__ == '__main__':
    main()
