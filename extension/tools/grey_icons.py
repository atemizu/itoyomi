#!/usr/bin/env python3
"""icons/icon{16,32,48,128}.png から、灰色の絵 icons/grey{…}.png を作る（「このページでは動いていない」の印）。
外の道具を使わない: 8 ビット RGBA・インターレースなしの PNG だけを読む。絵を替えたら、もう一度走らせる。"""
import os, struct, zlib
here = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'icons')

def read(path):
    d = open(path, 'rb').read()
    assert d[:8] == b'\x89PNG\r\n\x1a\n'
    i, idat, hdr = 8, b'', None
    while i < len(d):
        n, typ = struct.unpack('>I4s', d[i:i + 8]); body = d[i + 8:i + 8 + n]; i += 12 + n
        if typ == b'IHDR': hdr = struct.unpack('>IIBBBBB', body)
        elif typ == b'IDAT': idat += body
    w, h, depth, ctype, _, _, lace = hdr
    assert depth == 8 and ctype in (2, 6) and lace == 0, f'{path}: 8 ビットの RGB(A)・インターレースなしだけ'
    bpp = 4 if ctype == 6 else 3
    raw, out, prev, p = zlib.decompress(idat), [], bytearray(w * bpp), 0
    for _ in range(h):
        f = raw[p]; line = bytearray(raw[p + 1:p + 1 + w * bpp]); p += 1 + w * bpp
        for x in range(len(line)):
            a = line[x - bpp] if x >= bpp else 0; b = prev[x]; c = prev[x - bpp] if x >= bpp else 0
            if f == 1: line[x] = (line[x] + a) & 255
            elif f == 2: line[x] = (line[x] + b) & 255
            elif f == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        out.append(line); prev = line
    return w, h, bpp, out

def write(path, w, h, rows):
    chunk = lambda t, b: struct.pack('>I', len(b)) + t + b + struct.pack('>I', zlib.crc32(t + b))
    raw = b''.join(b'\x00' + bytes(r) for r in rows)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

for n in (16, 32, 48, 128):
    w, h, bpp, rows = read(os.path.join(here, f'icon{n}.png'))
    out = []
    for r in rows:
        line = bytearray()
        for x in range(w):
            px = r[x * bpp:x * bpp + bpp]; a = px[3] if bpp == 4 else 255
            y = round(0.299 * px[0] + 0.587 * px[1] + 0.114 * px[2])
            y = round(128 + (y - 128) * 0.55)  # 濃淡を弱めて、明るい・暗いツールバーのどちらでも「休んでいる」に見えるように
            line += bytes((y, y, y, round(a * 0.7)))
        out.append(line)
    write(os.path.join(here, f'grey{n}.png'), w, h, out)
    print('grey', n)
