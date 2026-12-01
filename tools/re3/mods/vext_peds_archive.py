#!/usr/bin/env python3
"""The archive of Vice Extended's pedestrians' colours (tools/re3/mods/vext-peds.json's source), from its git history: its
2.6 release's game files (gamefiles/ at 098e7835, the parent of 90546624 "Removed gamefiles folder"). The same history
gives the same bytes (the zip's dates fixed).

Usage: python3 -I tools/re3/mods/vext_peds_archive.py <a clone of github.com/x87/gta-extended-2025> <out folder>
  writes <out>/orthros-vext-peds.zip and its receipt.json (data/installers/vice-city-mods/orthros-vext-peds/): the
  dictionaries of models/ViceEx/peds.img whose clothes have two colours or more - their "remap" textures: the game
  (EX_PED_VARIATIONS, revc-orthros-vext-rest3.patch) gives each new pedestrian the next one; a dictionary with one
  only is never used - and its cop's model, whose second material takes the "shade" textures."""
import datetime, hashlib, io, json, os, struct, subprocess, sys, zipfile
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import rwfiles  # noqa: E402

REPO, COMMIT = sys.argv[1], '098e7835'
full = subprocess.run(['git', '-C', REPO, 'rev-parse', COMMIT], capture_output=True, text=True, check=True).stdout.strip()


def show(path):
    return subprocess.run(['git', '-C', REPO, 'show', f'{COMMIT}:gamefiles/{path}'], capture_output=True, check=True).stdout


def image(dir_path, img_path):
    d, img = show(dir_path), show(img_path)
    out = {}
    for i in range(len(d) // 32):
        off, size = struct.unpack_from('<II', d, i * 32)
        out[d[i * 32 + 8:i * 32 + 32].split(b'\0')[0].decode()] = img[off * 2048:(off + size) * 2048]
    return out


def remaps(data):
    return sum('remap' in t.name for t in rwfiles.Txd(data).textures if 'shade' not in t.name)


files, skipped = {}, []
for name, data in sorted(image('models/ViceEx/peds.dir', 'models/ViceEx/peds.img').items(), key=lambda x: x[0].lower()):
    lower = name.lower()
    if lower.endswith('.txd') and remaps(data) < 2:
        skipped.append(lower)
        continue
    files[f'peds/{lower}'] = (data, f'models/ViceEx/peds.img: {name}')
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
    for name in sorted(files):
        info = zipfile.ZipInfo(name, date_time=(2023, 10, 25, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        z.writestr(info, files[name][0])
data = buf.getvalue()
out = sys.argv[2]
with open(out + '/orthros-vext-peds.zip.new', 'wb') as f:
    f.write(data)
os.replace(out + '/orthros-vext-peds.zip.new', out + '/orthros-vext-peds.zip')
receipt = {
    'source': "made here from Vice Extended's git history (tools/re3/mods/vext_peds_archive.py, D142): github.com/x87/gta-extended-2025 "
              f"at {full} (the parent of 90546624 \"Removed gamefiles folder\": its 2.6 release's game files, gamefiles/)",
    'repository': 'https://github.com/x87/gta-extended-2025', 'commit': full, 'author': 'Cowboy69 (Vice Extended)',
    'fileName': 'orthros-vext-peds.zip', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
    'madeAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    'skipped': {'why': 'one colour only: never used by the game', 'files': skipped},
    'files': {n: {'sha256': hashlib.sha256(b).hexdigest(), 'bytes': len(b), 'from': f'gamefiles/{src}'} for n, (b, src) in sorted(files.items())},
}
with open(out + '/receipt.json', 'w') as f:
    f.write(json.dumps(receipt, indent=1) + '\n')
print(len(files), 'files', len(data), 'bytes', receipt['sha256'], len(skipped), 'skipped')
