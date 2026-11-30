# Orthros' own swimming animations on the game's ped skeleton (swim_anims.py): stick figures of some phases (--preview),
# or their file alone (block "orthros_swim": the swim's first file, no longer read by the engine — move.py writes the
# release's anim/orthros_move.ifp, Vice Extended's movements with Orthros' swims under water among them).
# Usage: python3 tools/re3/anims/make.py <Vice City's folder: models/gta3.img, anim/ped.ifp> <out .ifp>
#        [--preview <png> <animation> <phases,...>]   (a stick figure of some phases: front, side, top; needs Pillow)
import sys
import rig as R
import ifp
import swim_anims

def preview(r, fn, phases, path):
    from PIL import Image, ImageDraw
    lines = [('Root', 'Pelvis'), ('Pelvis', 'Spine'), ('Spine', 'Spine1'), ('Spine1', 'Neck'), ('Neck', 'Head')] + \
        [(a.format(s=s), b.format(s=s)) for s in 'LR' for a, b in (('Neck', 'Bip01 {s} Clavicle'), ('Bip01 {s} Clavicle', '{s} UpperArm'),
         ('{s} UpperArm', '{s} Forearm'), ('{s} Forearm', '{s} Hand'), ('{s} Hand', '{s} Finger'), ('Spine', '{s} Thigh'), ('{s} Thigh', '{s} Calf'),
         ('{s} Calf', '{s} Foot'), ('{s} Foot', '{s} Toe0'))]
    size = 300; img = Image.new('RGB', (size * 3, size * len(phases)), (250, 250, 250)); d = ImageDraw.Draw(img)
    for row, ph in enumerate(phases):
        P = r.pose(r.build(fn(ph)))
        for col, (ax, ay) in enumerate(((0, 2), (1, 2), (0, 1))):
            ox, oy = col * size + size / 2, row * size + size / 2
            pt = lambda p: (ox + p[ax] * size / 2.6, oy - p[ay] * size / 2.6)
            if col < 2:
                d.line([(col * size, oy), ((col + 1) * size, oy)], fill=(80, 140, 255))  # the water's surface
            for a, b in lines:
                colour = (200, 40, 40) if 'L ' in a + b else (40, 40, 200) if 'R ' in a + b else (30, 30, 30)
                d.line([pt(P[r.byname[a]][1]), pt(P[r.byname[b]][1])], fill=colour, width=3)
        d.text((4, row * size + 4), f'{ph}', fill=(0, 0, 0))
    img.save(path)

def main(argv):
    base, out = argv[0], argv[1]
    r = R.Rig(base)
    anims = swim_anims.animations(r)
    if '--preview' in argv:
        png, name, phases = argv[argv.index('--preview') + 1:argv.index('--preview') + 4]
        preview(r, dict((n, f) for n, f, *_ in anims)[name], [float(p) for p in phases.split(',')], png)
        return
    ifp.write(out, 'orthros_swim', [R.to_anim(r, name, fn, length, fps=30, loop=loop) for name, fn, length, loop in anims])
    print(out, [name for name, *_ in anims])

if __name__ == '__main__':
    main(sys.argv[1:])
