#!/usr/bin/env python3
"""The archive of Vice Extended's tuning files (tools/re3/mods/vext-tuning.json's source), from its git history: its 2.6
release's game files (gamefiles/ at 098e7835, the parent of 90546624 "Removed gamefiles folder"). The same history gives
the same bytes (the zip's dates fixed).

Usage: python3 -I tools/re3/mods/vext_tuning_archive.py <a clone of github.com/x87/gta-extended-2025> <out folder>
  writes <out>/orthros-vext-tuning.zip and its receipt.json (data/installers/vice-city-mods/orthros-vext-tuning/):
  its 13 cars with their vm_ frames and the four dictionaries they need of its own (models/ViceEx/vehicles.img), its
  parts (models/veh_mods/*.dff), its wheels (models/generic/wheels.DFF, .TXD) and its generic.txd (two textures taken)."""
import hashlib, io, json, struct, subprocess, sys, zipfile, datetime
REPO, COMMIT = sys.argv[1], '098e7835'
full = subprocess.run(['git', '-C', REPO, 'rev-parse', COMMIT], capture_output=True, text=True, check=True).stdout.strip()
def show(path):
    return subprocess.run(['git', '-C', REPO, 'show', f'{COMMIT}:gamefiles/{path}'], capture_output=True, check=True).stdout
cars = ['banshee', 'blistac', 'comet', 'deluxo', 'greenwoo', 'infernus', 'pheonix', 'rancher', 'sabre', 'sabretur', 'sentinel', 'sentxs', 'stinger']
txds = ['banshee', 'infernus', 'sabre', 'sabretur']
d = show('models/ViceEx/vehicles.dir'); img = show('models/ViceEx/vehicles.img')
entries = {}
for i in range(len(d) // 32):
    off, size = struct.unpack_from('<II', d, i * 32)
    entries[d[i*32+8:i*32+32].split(b'\0')[0].decode().lower()] = img[off * 2048:(off + size) * 2048]
files = {}
for c in cars:
    files[f'vehicles/{c}.dff'] = (entries[c + '.dff'], f'models/ViceEx/vehicles.img: {c}.dff')
for t in txds:
    files[f'vehicles/{t}.txd'] = (entries[t + '.txd'], f'models/ViceEx/vehicles.img: {t}.txd')
for f in ('spoilers', 'skirts', 'scoops', 'vents'):
    files[f'veh_mods/{f}.dff'] = (show(f'models/veh_mods/{f}.dff'), f'models/veh_mods/{f}.dff')
files['generic/wheels.dff'] = (show('models/generic/wheels.DFF'), 'models/generic/wheels.DFF')
files['generic/wheels.txd'] = (show('models/generic/wheels.TXD'), 'models/generic/wheels.TXD')
files['generic/generic.txd'] = (show('models/generic.txd'), 'models/generic.txd')
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
    for name in sorted(files):
        info = zipfile.ZipInfo(name, date_time=(2023, 10, 25, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        z.writestr(info, files[name][0])
data = buf.getvalue()
out = sys.argv[2]
open(out + '/orthros-vext-tuning.zip', 'wb').write(data)
receipt = {
    'source': "made here from Vice Extended's git history (tools/re3/mods/vext_tuning_archive.py, D142): github.com/x87/gta-extended-2025 "
              f"at {full} (the parent of 90546624 \"Removed gamefiles folder\": its 2.6 release's game files, gamefiles/)",
    'repository': 'https://github.com/x87/gta-extended-2025', 'commit': full, 'author': 'Cowboy69 (Vice Extended)',
    'fileName': 'orthros-vext-tuning.zip', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
    'madeAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    'files': {n: {'sha256': hashlib.sha256(b).hexdigest(), 'bytes': len(b), 'from': f'gamefiles/{src}'} for n, (b, src) in sorted(files.items())},
}
open(out + '/receipt.json', 'w').write(json.dumps(receipt, indent=1) + '\n')
print(len(files), 'files', len(data), 'bytes', receipt['sha256'])
