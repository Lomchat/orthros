#!/usr/bin/env python3
"""The archive of Vice Extended's vehicles (tools/re3/mods/vext-vehicles.json's source), from its git history: its 2.6
release's game files (gamefiles/ at 098e7835, the parent of 90546624 "Removed gamefiles folder"). The same history gives
the same bytes (the zip's dates fixed).

Usage: python3 -I tools/re3/mods/vext_vehicles_archive.py <a clone of github.com/x87/gta-extended-2025> <out folder>
  writes <out>/orthros-vext-vehicles.zip and its receipt.json (data/installers/vice-city-mods/orthros-vext-vehicles/):
  - its new vehicles that Orthros' mods do not have already (ViceEx/newVehicles/newVehicles.img: Perennial, Trashmaster,
    Premier, Manchez — not its Streetfighter nor its Hellenbach, the mods' VCS Streetfighter and the more cars' LCS
    Hellenbach GT), with their collisions (newVehicles.col);
  - its versions of the game's vehicles other than the tuning's thirteen (models/ViceEx/vehicles.img: the frames its
    lights, turn signals and steering wheel are drawn on, and their "lights"/"lightson" textures)."""
import datetime, hashlib, io, json, struct, subprocess, sys, zipfile
REPO, COMMIT = sys.argv[1], '098e7835'
full = subprocess.run(['git', '-C', REPO, 'rev-parse', COMMIT], capture_output=True, text=True, check=True).stdout.strip()


def show(path):
    return subprocess.run(['git', '-C', REPO, 'show', f'{COMMIT}:gamefiles/{path}'], capture_output=True, check=True).stdout


def image(dir_path, img_path):
    d, img = show(dir_path), show(img_path)
    out = {}
    for i in range(len(d) // 32):
        off, size = struct.unpack_from('<II', d, i * 32)
        out[d[i * 32 + 8:i * 32 + 32].split(b'\0')[0].decode().lower()] = img[off * 2048:(off + size) * 2048]
    return out


files = {}
new = image('ViceEx/newVehicles/newVehicles.dir', 'ViceEx/newVehicles/newVehicles.img')
for m in ('peren2', 'trash2', 'premier', 'manchez'):
    for ext in ('dff', 'txd'):
        files[f'newvehicles/{m}.{ext}'] = (new[f'{m}.{ext}'], f'ViceEx/newVehicles/newVehicles.img: {m}.{ext}')
files['newvehicles/newvehicles.col'] = (show('ViceEx/newVehicles/newVehicles.col'), 'ViceEx/newVehicles/newVehicles.col')
game = image('models/ViceEx/vehicles.dir', 'models/ViceEx/vehicles.img')
tuning = {'banshee', 'blistac', 'comet', 'deluxo', 'greenwoo', 'infernus', 'pheonix', 'rancher', 'sabre', 'sabretur',
          'sentinel', 'sentxs', 'stinger'}  # (the tuning's: tools/re3/mods/vext_tuning_archive.py)
for name, data in sorted(game.items()):
    stem = name.rsplit('.', 1)[0]
    if stem not in tuning:
        files[f'vehicles/{name}'] = (data, f'models/ViceEx/vehicles.img: {name}')
buf = io.BytesIO()
with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as z:
    for name in sorted(files):
        info = zipfile.ZipInfo(name, date_time=(2023, 10, 25, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        z.writestr(info, files[name][0])
data = buf.getvalue()
out = sys.argv[2]
open(out + '/orthros-vext-vehicles.zip', 'wb').write(data)
receipt = {
    'source': "made here from Vice Extended's git history (tools/re3/mods/vext_vehicles_archive.py, D142): github.com/x87/gta-extended-2025 "
              f"at {full} (the parent of 90546624 \"Removed gamefiles folder\": its 2.6 release's game files, gamefiles/)",
    'repository': 'https://github.com/x87/gta-extended-2025', 'commit': full, 'author': 'Cowboy69 (Vice Extended)',
    'fileName': 'orthros-vext-vehicles.zip', 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest(),
    'madeAt': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
    'files': {n: {'sha256': hashlib.sha256(b).hexdigest(), 'bytes': len(b), 'from': f'gamefiles/{src}'} for n, (b, src) in sorted(files.items())},
}
open(out + '/receipt.json', 'w').write(json.dumps(receipt, indent=1) + '\n')
print(len(files), 'files', len(data), 'bytes', receipt['sha256'])
