#!/usr/bin/env python3
"""The icons of the pause menu map's overlays of collectibles (Vice Extended's EX_DISPLAYED_COLLECTIBLES, made again by
Orthros from the game's pickups: src/extras/orthros_vext.cpp), drawn here for Orthros in the radar sprites' style
(flat colours, a black outline) — Vice Extended's own are not in its sources: a hidden package (a cardboard box) and a
rampage (a skull), 32 x 32, drawn at 128 x 128 and scaled down.

Writes the engine release's `gamefiles/models/orthros_vext.txd` (revc-orthros-vext-rest.patch carries it): two 8888
textures "package" and "rampage", no mipmaps, the game's own hud.txd's RenderWare version.
Usage: python3 -I tools/re3/vext/map_icons.py <out .txd> [<preview dir>]   (needs Pillow)"""
import os
import struct
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles  # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

S = 128
BLACK = (0, 0, 0, 255)
LIB = 0x1003FFFF  # (the game's hud.txd's RenderWare version)


def package():
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.polygon([(64, 6), (122, 34), (122, 96), (64, 124), (6, 96), (6, 34)], fill=BLACK)
    d.polygon([(64, 14), (114, 38), (64, 62), (14, 38)], fill=(222, 176, 108, 255))  # (the top)
    d.polygon([(14, 38), (64, 62), (64, 116), (14, 92)], fill=(176, 126, 62, 255))  # (the left side)
    d.polygon([(64, 62), (114, 38), (114, 92), (64, 116)], fill=(150, 104, 48, 255))  # (the right side)
    d.line([(14, 38), (64, 62), (114, 38)], fill=BLACK, width=5)
    d.line([(64, 62), (64, 116)], fill=BLACK, width=5)
    d.polygon([(39, 26), (47, 22), (97, 47), (89, 51)], fill=(250, 240, 210, 255))  # (the tape)
    return im


def skull():
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.ellipse([10, 6, 118, 104], fill=BLACK)
    d.rounded_rectangle([34, 70, 94, 124], radius=12, fill=BLACK)
    d.ellipse([18, 14, 110, 96], fill=(236, 236, 226, 255))
    d.rounded_rectangle([42, 72, 86, 116], radius=8, fill=(236, 236, 226, 255))
    d.ellipse([30, 42, 58, 72], fill=(170, 0, 0, 255))
    d.ellipse([70, 42, 98, 72], fill=(170, 0, 0, 255))
    d.polygon([(64, 74), (56, 90), (72, 90)], fill=BLACK)
    for x in (52, 64, 76):
        d.line([(x, 98), (x, 116)], fill=BLACK, width=5)
    return im


def main():
    out = sys.argv[1]
    preview = sys.argv[2] if len(sys.argv) > 2 else None
    textures = []
    for name, im in (('package', package()), ('rampage', skull())):
        small = im.resize((32, 32), Image.LANCZOS)
        textures.append(rwfiles.make_texture(name, 32, 32, small.tobytes(), LIB, mips=False))
        if preview:
            im.resize((256, 256), Image.NEAREST).save(os.path.join(preview, f'{name}.png'))
    body = rwfiles.chunk(rwfiles.CHUNK_STRUCT, struct.pack('<HH', len(textures), 0), LIB)
    body += b''.join(t.raw for t in textures)
    body += rwfiles.chunk(rwfiles.CHUNK_EXTENSION, b'', LIB)
    data = rwfiles.chunk(rwfiles.CHUNK_TEXDICT, body, LIB)
    rwfiles.Txd(data)  # (read back)
    with open(out + '.new', 'wb') as f:
        f.write(data)
    os.replace(out + '.new', out)
    print(out, len(data), [t.describe() for t in rwfiles.Txd(data).textures])


if __name__ == '__main__':
    main()
