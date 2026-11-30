#!/usr/bin/env python3
"""The weapon sights of Vice Extended's EX_WEAPON_SIGHT (the crosshair of an aimed gun by its kind: a dot, a pistol's, a
submachine gun's, a shotgun's, a rifle's, a heavy weapon's, a rocket launcher's), drawn here for Orthros — Vice
Extended's own textures are not in its sources: white strokes with a dark outline, as the game's own crosshair
(hud.txd's "sitem16") reads on any background. 64 x 64, drawn at 256 x 256 and scaled down.

Writes the engine release's `gamefiles/models/weaponsights.txd` (revc-orthros-vext-rest2.patch carries it): seven 8888
textures named as Vice Extended's code asks (sightDot, sightPistol, sightSMG, sightShotgun, sightRifle, sightHeavy,
sightRocket), no mipmaps, the game's hud.txd's RenderWare version.
Usage: python3 -I tools/re3/vext/weapon_sights.py <out .txd> [<preview .png>]   (needs Pillow)"""
import math, os, struct, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles  # noqa: E402
from PIL import Image, ImageDraw, ImageFilter  # noqa: E402

S, C = 256, 128
LIB = 0x1003FFFF
WHITE, DARK = (255, 255, 255, 255), (0, 0, 0, 255)


def strokes(draw_fn):
    """The white shape and a dark outline around it (the shape grown by a few pixels, under it)."""
    shape = Image.new('L', (S, S), 0)
    draw_fn(ImageDraw.Draw(shape))
    outline = shape.filter(ImageFilter.MaxFilter(13))
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    im.paste(Image.new('RGBA', (S, S), (0, 0, 0, 200)), (0, 0), outline)
    im.paste(Image.new('RGBA', (S, S), WHITE), (0, 0), shape)
    return im


def ticks(d, r0, r1, width, angles=(0, 90, 180, 270)):
    for a in angles:
        x, y = math.cos(math.radians(a)), math.sin(math.radians(a))
        d.line([(C + x * r0, C + y * r0), (C + x * r1, C + y * r1)], fill=255, width=width)


def arc(d, r, width, start, end):
    d.arc([C - r, C - r, C + r, C + r], start, end, fill=255, width=width)


def dot(d):
    d.ellipse([C - 22, C - 22, C + 22, C + 22], fill=255)


def pistol(d):
    d.ellipse([C - 9, C - 9, C + 9, C + 9], fill=255)
    ticks(d, 30, 78, 12)


def smg(d):
    d.ellipse([C - 8, C - 8, C + 8, C + 8], fill=255)
    for a in (45, 135, 225, 315):
        arc(d, 70, 11, a - 30, a + 30)


def shotgun(d):
    arc(d, 92, 12, 200, 340)
    arc(d, 92, 12, 20, 160)
    d.ellipse([C - 8, C - 8, C + 8, C + 8], fill=255)


def rifle(d):
    ticks(d, 18, 96, 9)
    d.ellipse([C - 6, C - 6, C + 6, C + 6], fill=255)


def heavy(d):
    for sx, sy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
        x0, y0 = C + sx * 86, C + sy * 86
        d.line([(x0, y0), (x0 - sx * 40, y0)], fill=255, width=14)
        d.line([(x0, y0), (x0, y0 - sy * 40)], fill=255, width=14)
    d.ellipse([C - 10, C - 10, C + 10, C + 10], fill=255)


def rocket(d):
    d.ellipse([C - 96, C - 96, C + 96, C + 96], outline=255, width=11)
    ticks(d, 60, 112, 10)
    d.polygon([(C, C - 14), (C + 14, C), (C, C + 14), (C - 14, C)], fill=255)


SIGHTS = (('sightDot', dot), ('sightPistol', pistol), ('sightSMG', smg), ('sightShotgun', shotgun), ('sightRifle', rifle),
          ('sightHeavy', heavy), ('sightRocket', rocket))


def main():
    out = sys.argv[1]
    textures, previews = [], []
    for name, fn in SIGHTS:
        im = strokes(fn).resize((64, 64), Image.LANCZOS)
        previews.append(im)
        textures.append(rwfiles.make_texture(name, 64, 64, im.tobytes(), LIB, mips=False))
    body = rwfiles.chunk(rwfiles.CHUNK_STRUCT, struct.pack('<HH', len(textures), 0), LIB)
    body += b''.join(t.raw for t in textures)
    body += rwfiles.chunk(rwfiles.CHUNK_EXTENSION, b'', LIB)
    txd = rwfiles.chunk(rwfiles.CHUNK_TEXDICT, body, LIB)
    rwfiles.Txd(txd)  # (read back)
    with open(out + '.new', 'wb') as f:
        f.write(txd)
    os.replace(out + '.new', out)
    if len(sys.argv) > 2:
        sheet = Image.new('RGBA', (64 * len(previews) * 2, 128), (90, 120, 150, 255))
        for i, im in enumerate(previews):
            sheet.paste(im.resize((128, 128), Image.NEAREST), (i * 128, 0), im.resize((128, 128), Image.NEAREST))
        sheet.save(sys.argv[2])
    print(out, len(txd), [t.describe() for t in rwfiles.Txd(txd).textures])


if __name__ == '__main__':
    main()
