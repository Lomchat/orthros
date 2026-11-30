#!/usr/bin/env python3
"""The radio stations' logos of Vice Extended (its EX_RADIO_ICONS: the audio menu's and the one shown in a car when the
station changes), from its git history (its 2.6 release's game files, gamefiles/models/radio.txd at 098e7835), made
lighter for the browser: its twelve 256 x 256 8888 textures (3 MB, read whole when the menu opens) at 128 x 128 in DXT5
(about 200 KB) — the logos are drawn at most 64 units of the game's 640 x 448 screen.

Writes the engine release's `gamefiles/models/radio.txd` (revc-orthros-vext-rest2.patch carries it).
Usage: python3 -I tools/re3/vext/radio_icons.py <a clone of github.com/x87/gta-extended-2025> <out .txd>   (needs Pillow)"""
import os, struct, subprocess, sys
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles  # noqa: E402
from PIL import Image  # noqa: E402

repo, out = sys.argv[1], sys.argv[2]
data = subprocess.run(['git', '-C', repo, 'show', '098e7835:gamefiles/models/radio.txd'], capture_output=True, check=True).stdout
src = rwfiles.Txd(data)
textures = []
for t in src.textures:
    w, h, rgba = t.width, t.height, rwfiles.texture_rgba(t)
    im = Image.frombytes('RGBA', (w, h), rgba).resize((128, 128), Image.LANCZOS)
    textures.append(rwfiles.make_texture(t.name, 128, 128, im.tobytes(), src.lib, mips=False, dxt5=True))
body = rwfiles.chunk(rwfiles.CHUNK_STRUCT, struct.pack('<HH', len(textures), src.device), src.lib)
body += b''.join(t.raw for t in textures)
body += rwfiles.chunk(rwfiles.CHUNK_EXTENSION, b'', src.lib)
txd = rwfiles.chunk(rwfiles.CHUNK_TEXDICT, body, src.lib)
rwfiles.Txd(txd)  # (read back)
with open(out + '.new', 'wb') as f:
    f.write(txd)
os.replace(out + '.new', out)
print(out, len(txd), [t.describe() for t in rwfiles.Txd(txd).textures])
