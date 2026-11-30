# Writes Orthros' movement animations, anim/orthros_move.ifp (block "orthros_move"): the ones Orthros' edition of Vice
# City plays for its movements on foot (revc-orthros-vext-move.patch, src/extras/orthros_move.cpp and orthros_swim.cpp):
#   - Vice Extended's (x87/gta-extended-2025, Vice Extended 2.6's game files: its anim/ped.ifp, the game's own with its
#     additions — the climbs, the crouch's walk and rolls, the swims at the surface, the sprints with a weapon): taken by name from that
#     file, as they are;
#   - Orthros' own swimming under water and out of it onto an edge (swim_anims.py: the dive, the strokes under the
#     surface, the climbs onto a quay, made on the game's ped skeleton), which Vice Extended has not.
# The file goes among the reVC fork's game files (gamefiles/anim/, through the patch): a release's gamefiles/ lies over
# the game's own, beside the game's anim/ped.ifp, never in its place (docs/browser-ports.md "The engine's files over the
# version's"). The same inputs give the same bytes.
# Usage: python3 tools/re3/anims/move.py <Vice City's folder: models/gta3.img, anim/ped.ifp> <out .ifp>
#        [--vext <Vice Extended's ped.ifp>]   (else downloaded from VEXT_URL, its digest checked)
import hashlib
import sys
import urllib.request
import rig as R
import ifp
import swim_anims

VEXT_URL = 'https://raw.githubusercontent.com/x87/gta-extended-2025/4864324f0a9819faf7467f17937239372eba8654/gamefiles/anim/ped.ifp'
VEXT_SHA256 = '69e8c84939f71e02737ded249d292dcb7134b288776a0c2682ea29208135105b'

# The file's animations, in the order of the engine's ids (AnimationId.h, ANIM_ORTHROS_*; AnimManager.cpp's
# aOrthrosMoveAnimations): (name in the file, its source, the name in the source)
ANIMS = [
    # the climbs (Vice Extended's)
    ('CLIMB_idle', 'vext', 'CLIMB_idle'),
    ('CLIMB_jump', 'vext', 'CLIMB_jump'),
    ('CLIMB_jump_B', 'vext', 'CLIMB_jump_B'),
    ('CLIMB_Pull', 'vext', 'CLIMB_Pull'),
    ('CLIMB_Stand', 'vext', 'CLIMB_Stand'),
    ('CLIMB_Stand_finish', 'vext', 'CLIMB_Stand_finish'),
    # the crouch (Vice Extended's: its idle takes the game's crouch's place, AnimManager's swaps)
    ('Crouch_Idle', 'vext', 'Crouch_Idle'),
    ('Crouch_Forward', 'vext', 'Crouch_Forward'),
    ('Crouch_Backward', 'vext', 'Crouch_Backward'),
    ('Crouch_Roll_L', 'vext', 'Crouch_Roll_L'),
    ('Crouch_Roll_R', 'vext', 'Crouch_Roll_R'),
    # the swims at the surface (Vice Extended's: compared side by side with Orthros' own, they looked better)
    ('Swim_Tread', 'vext', 'Swim_Tread'),
    ('Swim_Breast', 'vext', 'Swim_Breast'),
    ('Swim_Crawl', 'vext', 'Swim_Crawl'),
    # Orthros' own: out of the water onto an edge, under water, the dive
    ('OSWIM_climb', 'orthros', 'SWIM_climb'),
    ('OSWIM_climblow', 'orthros', 'SWIM_climblow'),
    ('OSWIM_under', 'orthros', 'SWIM_under'),
    ('OSWIM_underdown', 'orthros', 'SWIM_underdown'),
    ('OSWIM_underup', 'orthros', 'SWIM_underup'),
    ('OSWIM_dive', 'orthros', 'SWIM_dive'),
    # the sprints with a weapon in hand (Vice Extended's: they take the run's place in the weapons' groups)
    ('sprint_armed', 'vext', 'sprint_armed'),
    ('sprint_rocket', 'vext', 'sprint_rocket'),
    ('sprint_csaw', 'vext', 'sprint_csaw'),
]

def vext_file(argv):
    if '--vext' in argv:
        data = open(argv[argv.index('--vext') + 1], 'rb').read()
    else:
        data = urllib.request.urlopen(VEXT_URL, timeout=60).read()
    if hashlib.sha256(data).hexdigest() != VEXT_SHA256:
        sys.exit('Vice Extended\'s ped.ifp differs from the one expected (VEXT_SHA256)')
    return data

def main(argv):
    base, out = argv[0], argv[1]
    import os, tempfile
    with tempfile.TemporaryDirectory() as tmp:
        path = os.path.join(tmp, 'vext_ped.ifp')
        open(path, 'wb').write(vext_file(argv))
        _, vext = ifp.read(path)
    vext = {a['name'].lower(): a for a in vext}
    r = R.Rig(base)
    ours = {name.lower(): R.to_anim(r, name, fn, length, fps=30, loop=loop) for name, fn, length, loop in swim_anims.animations(r)}
    anims = []
    for name, source, src in ANIMS:
        a = (vext if source == 'vext' else ours)[src.lower()]
        anims.append(dict(name=name, seqs=a['seqs']))
    ifp.write(out, 'orthros_move', anims)
    print(out, len(anims), 'animations')

if __name__ == '__main__':
    main(sys.argv[1:])
