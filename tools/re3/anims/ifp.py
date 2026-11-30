# The game's animation files (ANPK, GTA III / Vice City .ifp): read and written as CAnimManager::LoadAnimFile reads them.
# Its rotations are stored inverted (the loader inverts each one): read() gives them as stored, write() takes them so.
import struct

def _r4(f):
    h = f.read(8)
    return h[:4].decode('latin1'), struct.unpack('<I', h[4:])[0]

def _round(n):
    return (n + 3) & ~3

def read(path):
    """-> (block name, [{name, seqs: [{name, tag, kind, frames: [((x, y, z, w), (tx, ty, tz) or None, time)]}]}])"""
    f = open(path, 'rb')
    ident, size = _r4(f); assert ident == 'ANPK', ident
    ident, size = _r4(f); buf = f.read(_round(size))
    count = struct.unpack('<i', buf[:4])[0]; block = buf[4:].split(b'\0')[0].decode()
    anims = []
    for _ in range(count):
        ident, size = _r4(f); name = f.read(_round(size)).split(b'\0')[0].decode()
        _r4(f)  # DGAN
        ident, size = _r4(f); buf = f.read(_round(size)); nseq = struct.unpack('<i', buf[:4])[0]
        seqs = []
        for _ in range(nseq):
            _r4(f)  # CPAN
            ident, size = _r4(f); buf = f.read(_round(size))
            sname = buf[:28].split(b'\0')[0].decode(); nframes = struct.unpack('<i', buf[28:32])[0]
            tag = struct.unpack('<i', buf[40:44])[0] if size == 44 else None
            frames, kind = [], None
            if nframes:
                kind, size = _r4(f)
                for _ in range(nframes):
                    if kind == 'KRTS':
                        v = struct.unpack('<11f', f.read(44)); frames.append((v[0:4], v[4:7], v[10]))
                    elif kind == 'KRT0':
                        v = struct.unpack('<8f', f.read(32)); frames.append((v[0:4], v[4:7], v[7]))
                    else:
                        v = struct.unpack('<5f', f.read(20)); frames.append((v[0:4], None, v[4]))
            seqs.append(dict(name=sname, tag=tag, kind=kind, frames=frames))
        anims.append(dict(name=name, seqs=seqs))
    return block, anims

def write(path, block, anims):
    """anims as read() gives them; a sequence with translations is written KRT0, else KR00"""
    def chunk(ident, data):
        return ident.encode() + struct.pack('<I', len(data)) + data + b'\0' * (_round(len(data)) - len(data))
    def cstr(text, n=None):
        b = text.encode() + b'\0'
        return b.ljust(n, b'\0') if n else b
    body = b''
    for a in anims:
        body += chunk('NAME', cstr(a['name']))
        seqdata = b''
        for s in a['seqs']:
            frames = s['frames']
            kind = 'KRT0' if any(t is not None for _, t, _ in frames) else 'KR00'
            head = cstr(s['name'], 28) + struct.pack('<iiii', len(frames), 0, len(frames) - 1, s['tag'])
            keys = b''
            for q, t, time in frames:
                keys += struct.pack('<8f', *q, *(t or (0, 0, 0)), time) if kind == 'KRT0' else struct.pack('<5f', *q, time)
            anim = chunk('ANIM', head) + kind.encode() + struct.pack('<I', len(keys)) + keys
            seqdata += b'CPAN' + struct.pack('<I', len(anim)) + anim
        info = chunk('INFO', struct.pack('<i', len(a['seqs'])) + b'\0' * 4)
        body += b'DGAN' + struct.pack('<I', len(info) + len(seqdata)) + info + seqdata
    data = chunk('INFO', struct.pack('<i', len(anims)) + cstr(block)) + body
    open(path, 'wb').write(b'ANPK' + struct.pack('<I', len(data)) + data)
