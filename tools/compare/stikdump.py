#!/usr/bin/env python3
"""Dump STIK records (as parseStik walks them) plus each MUSE block's note span."""
import struct, sys
d = open(sys.argv[1], 'rb').read()
s = d.find(b'STIK'); m = d.find(b'MUSE', s)
p = s + 8; i = 0
while p + 28 <= m:
    if d[p] != 0: print(f'stop @{p:#x}: {d[p:p+28].hex(" ")}'); break
    n = d[p + 4]
    rec = d[p:p + 28 + 8 * n]
    print(f'{i:2} @{p:#x} len16={d[p+1]:3} w={struct.unpack_from("<H", d, p+2)[0]:5} nx={n} flags={struct.unpack_from("<H", d, p+10)[0]:#06x} mr={d[p+12]} num={struct.unpack_from("<H", d, p+22)[0]:3} | {rec[:28].hex(" ")} | {rec[28:].hex(" ")}')
    p += 28 + 8 * n; i += 1
print(f'MUSE @{m:#x}, stik end @{p:#x}')
