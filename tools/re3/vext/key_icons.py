#!/usr/bin/env python3
"""The keyboard and mouse keys' icons of the help texts (Vice Extended's EX_PC_KEY_ICONS: a key drawn as a key cap
instead of its name), drawn here for Orthros — Vice Extended's PCBTNS.TXD is not in its sources, and its icons named the
keys by their Windows codes, a QWERTY's letters: Orthros' show the letter of the player's own keyboard (the game reads its
controls by the keys' places since plus-r24 and names them as the player's layout has them: RsKeyPlaceName). So one cap
per character a layout may put on a key (Latin-1: "k" and its code in hex, "k41" an A, "ke9" an é) — the engine names the
one the key's place types —, one per other key (the game's RsKeyCodes: "r" and its number, "r1046" the left Shift) and
one per mouse button ("m1" left ... "m7"; "m0" the mouse moved): dark caps with a light rim and a white label, in the HUD's colours.

Writes the engine release's `gamefiles/models/keyicons.txd` (revc-orthros-vext-rest2.patch carries it), DXT5, 32 pixels
high (32 to 80 wide). The labels use DejaVu Sans Bold (/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf).
Usage: python3 -I tools/re3/vext/key_icons.py <out .txd> [<preview .png>]   (needs Pillow)"""
import os, struct, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles  # noqa: E402
from PIL import Image, ImageDraw, ImageFont  # noqa: E402

LIB = 0x1003FFFF
FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf'
K = 4  # (drawn at four times the size, then scaled down)

# (the game's RsKeyCodes from rsESC = 1000, in their order - skeleton.h -, each one's label)
SPECIAL = ['ESC'] + [f'F{i}' for i in range(1, 13)] + [
    'INS', 'DEL', 'HOME', 'END', 'PGUP', 'PGDN', '↑', '↓', '←', '→',
    'NUM /', 'NUM *', 'NUM +', 'NUM -', 'NUM .', 'NUM 1', 'NUM 2', 'NUM 3', 'NUM 4', 'NUM 5', 'NUM', 'NUM 6', 'NUM 7',
    'NUM 8', 'NUM 9', 'NUM 0', 'NUM ↵', 'SCRL', 'PAUSE', '← BACK', 'TAB', 'CAPS', 'ENTER', 'SHIFT', 'SHIFT',
    'SHIFT', 'CTRL', 'CTRL', 'ALT', 'ALT GR', 'WIN', 'WIN', 'MENU']


def cap(label, width):
    w, h = width * K, 32 * K
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    r = 7 * K
    d.rounded_rectangle([0, 0, w - 1, h - 1], radius=r, fill=(20, 20, 24, 235))
    d.rounded_rectangle([2 * K, 2 * K, w - 1 - 2 * K, h - 1 - 2 * K], radius=r - 2 * K, outline=(200, 200, 205, 255), width=int(1.6 * K))
    d.rounded_rectangle([4 * K, 3 * K, w - 1 - 4 * K, h - 1 - 6 * K], radius=r - 3 * K, fill=(48, 48, 56, 255))
    size = 19 * K if len(label) == 1 else 17 * K if len(label) <= 5 else 15 * K
    font = ImageFont.truetype(FONT, size)
    while d.textlength(label, font=font) > w - 10 * K and size > 6 * K:
        size -= K
        font = ImageFont.truetype(FONT, size)
    d.text((w / 2, h / 2 - 1.5 * K), label, font=font, fill=(255, 255, 255, 255), anchor='mm')
    return im.resize((width, 32), Image.LANCZOS)


def mouse(button):
    """A mouse, its pressed part lit: 1 left, 2 middle, 3 right, 4 the wheel up, 5 down, 6 and 7 the side buttons; 0 the mouse
    moved (the photo mode's hints: lines either side of it)."""
    w, h = 32 * K, 32 * K
    im = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    body = [7 * K, 2 * K, 25 * K, 30 * K]
    d.rounded_rectangle(body, radius=9 * K, fill=(48, 48, 56, 255), outline=(200, 200, 205, 255), width=int(1.6 * K))
    lit = (255, 210, 90, 255)
    if button == 1:
        d.rounded_rectangle([9 * K, 4 * K, 15.5 * K, 13 * K], radius=4 * K, fill=lit)
    elif button == 3:
        d.rounded_rectangle([16.5 * K, 4 * K, 23 * K, 13 * K], radius=4 * K, fill=lit)
    d.line([(16 * K, 3 * K), (16 * K, 14 * K)], fill=(200, 200, 205, 255), width=int(1.4 * K))
    d.line([(8 * K, 14 * K), (24 * K, 14 * K)], fill=(200, 200, 205, 255), width=int(1.4 * K))
    d.rounded_rectangle([14.5 * K, 6 * K, 17.5 * K, 11 * K], radius=K, fill=lit if button in (2, 4, 5) else (230, 230, 235, 255))
    if button in (4, 5):
        y0, y1 = (2 * K, -1 * K) if button == 4 else (15 * K, 18 * K)
        d.polygon([(16 * K, y1 if button == 4 else y1 + 0), (13 * K, y0 if button == 4 else y0), (19 * K, y0 if button == 4 else y0)], fill=lit)
    if button in (6, 7):
        y = 18 * K if button == 6 else 23 * K
        d.rounded_rectangle([5 * K, y, 9 * K, y + 4 * K], radius=K, fill=lit)
    if button == 0:
        for x0, x1 in ((1 * K, 5 * K), (27 * K, 31 * K)):
            for y in (12 * K, 17 * K, 22 * K):
                d.line([(x0, y), (x1, y)], fill=lit, width=int(1.6 * K))
    return im.resize((32, 32), Image.LANCZOS)


def icons():
    out = []
    chars = [c for c in range(0x21, 0x7F) if not (0x61 <= c <= 0x7A)] + [c for c in range(0xA1, 0x100) if c != 0xAD]
    for c in chars:
        out.append((f'k{c:02x}', cap(chr(c), 32)))
    out.append(('k20', cap('SPACE', 80)))
    for i, label in enumerate(SPECIAL):
        width = 32 if len(label) == 1 else 48 if len(label) <= 3 else 64 if len(label) <= 5 else 80
        out.append((f'r{1000 + i}', cap(label, width)))
    for b in range(0, 8):
        out.append((f'm{b}', mouse(b)))
    return out


def main():
    out = sys.argv[1]
    made = icons()
    textures = [rwfiles.make_texture(n, im.width, im.height, im.tobytes(), LIB, mips=False, dxt5=True) for n, im in made]
    body = rwfiles.chunk(rwfiles.CHUNK_STRUCT, struct.pack('<HH', len(textures), 0), LIB)
    body += b''.join(t.raw for t in textures)
    body += rwfiles.chunk(rwfiles.CHUNK_EXTENSION, b'', LIB)
    txd = rwfiles.chunk(rwfiles.CHUNK_TEXDICT, body, LIB)
    rwfiles.Txd(txd)  # (read back)
    with open(out + '.new', 'wb') as f:
        f.write(txd)
    os.replace(out + '.new', out)
    if len(sys.argv) > 2:
        sheet = Image.new('RGBA', (16 * 100, 40 * ((len(made) + 15) // 16)), (90, 120, 150, 255))
        for i, (n, im) in enumerate(made):
            sheet.paste(im, ((i % 16) * 100, (i // 16) * 40), im)
        sheet.save(sys.argv[2])
    print(out, len(txd), len(textures), 'textures')


if __name__ == '__main__':
    main()
