#!/usr/bin/env python3
"""Debug dumper for old-format PC files: walks MUSE blocks like parsePc.ts and prints them."""
import struct, sys

FIXED = {0x04: 36, 0x05: 8, 0x07: 36, 0x08: 14, 0x0e: 22}
TEXTLIKE = {0x15: 10, 0x16: 10, 0x18: 10, 0x1a: 10, 0x33: 40}
GEOM = {0x30: None, 0x31: 20}

d = open(sys.argv[1], 'rb').read()
u8 = lambda p: d[p]
u16 = lambda p: struct.unpack_from('<H', d, p)[0]
i16 = lambda p: struct.unpack_from('<h', d, p)[0]
hx = lambda a, b: d[a:b].hex(' ')


def item(p):
    t = d[p]
    if t == 0x06:
        n = u16(p + 28)
        return p + 30 + n, f'linetext {hx(p, p+28)} str={d[p+30:p+30+n]!r}'
    if t in FIXED:
        return p + 4 + FIXED[t], f'fixed {t:#x} {hx(p, p + 4 + FIXED[t])}'
    q = p + 26
    desc = f'tl {t:#x} font={u16(p+10):#x} size={u16(p+12):#x} sub={d[p+1]} x={i16(p+6)} y={i16(p+8)} char={u16(p+24):#x} style={u16(p+14):#x}'
    if t in (0x12, 0x32) or t in GEOM:
        music = (d[p+10] & 0x80) != 0 if ver < 0x29 else (u16(p + 14) & 0xff00) == 0x0200
        has = t != 0x12 or not music
        if has:
            n = u16(q); desc += f' str={d[q+2:q+2+n]!r}'; q += 2 + n
        if t == 0x30:
            e = -1
            for i in range(q, q + 48):
                if d[i] == 0x0b and d[i+1] == 0 and d[i+2] == 1 and d[i+3] == 0 and d[i+4] <= 9 and d[i+5] == 0 and d[i+6:i+10] == b'\0\0\0\0':
                    e = i + 10; break
            desc += f' geom={hx(q, e)}'; q = e
        elif t in GEOM:
            desc += f' geom={hx(q, q + GEOM[t])}'; q += GEOM[t]
        return q, desc
    if t in TEXTLIKE:
        if t == 0x33 and ver < 0x29 and d[p + 10] & 1:
            n = u16(q); desc += f' str={d[q+2:q+2+n]!r}'; q += 2 + n
        return q + TEXTLIKE[t], desc + f' tail={hx(q, q + TEXTLIKE[t])}'
    return None, f'UNKNOWN {hx(p, p+32)}'

ISITEM = {6} | set(FIXED) | set(TEXTLIKE) | set(GEOM) | {0x12, 0x32}
ver = d[0x1b]
muse = d.find(b'MUSE')
p = muse + 4
maxb = int(sys.argv[2]) if len(sys.argv) > 2 else 999
b = 0
while b < maxb and d[p:p+4] != b'PAGE':
    print(f'== block {b} @{p:#x} hdr={hx(p, p+8)} num={d[p+5]} den={d[p+6]:#x}')
    p += 8
    n = u16(p); p += 2
    for i in range(n):
        q, desc = item(p)
        print(f'  item @{p:#x} {desc}')
        if q is None: sys.exit(1)
        p = q
    for v in range(2):
        for l in range(2):
            n = u16(p); print(f'  v{v}l{l} notes={n} @{p:#x}'); p += 2
            if n > 200: sys.exit(1)
            for i in range(n):
                r = d[p:p+28]
                print(f'    note @{p:#x} {r.hex(" ")}  pos={struct.unpack_from("b", r, 5)[0]} t={r[17]}+{r[16]}/256 dur={r[18]:#x} b2={r[2]:#x}')
                fl = r[0]; p += 28
                if fl & 2: print(f'      acc {hx(p, p+2)}'); p += 2
                while d[p] in ISITEM and d[p+1] == 3:
                    q, desc = item(p); print(f'      sub @{p:#x} {desc}')
                    if q is None: sys.exit(1)
                    p = q
            n = u16(p); print(f'  v{v}l{l} rests={n} @{p:#x}'); p += 2
            if n > 200: sys.exit(1)
            for i in range(n):
                print(f'    rest {hx(p, p+10)}'); p += 10
    b += 1
print(f'end @{p:#x}: {hx(p, p+32)}')
