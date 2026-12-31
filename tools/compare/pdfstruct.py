#!/usr/bin/env python3
"""Read title, chords and texts from a PC printout PDF (pdftotext -bbox), independent of the parser.

Times words are small (bbox height < 25 pt); music-font glyphs are ~40 pt tall. A line whose words
all look like chords is a chord line; chord lines of one system (within 25 pt) are read together
left to right. A flat glyph (Vienna 0xdc, extracted as 'U-umlaut') right after a chord's root makes it
a flat chord. Other lines are texts (words joined when close together); measure numbers and volta
labels ("1.") are skipped. The largest text is the title.
"""
import re, subprocess, sys, html, json

CHORD = re.compile(r'^[A-Ga-g][#b]?(m|maj|min|dim|aug|sus|\+)?\d*(/[A-G][#b]?)?$')
NUM = re.compile(r'^\d+$')

def words(pdf):
    out = subprocess.run(['pdftotext', '-bbox', pdf, '-'], capture_output=True, text=True, check=True).stdout
    page = -1
    res = []
    for line in out.splitlines():
        if '<page ' in line:
            page += 1
        m = re.search(r'xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(.*)</word>', line)
        if m:
            x0, y0, x1, y1 = map(float, m.groups()[:4])
            res.append(dict(page=page, x0=x0, y0=y0, x1=x1, y1=y1, t=html.unescape(m.group(5))))
    return res

def main(pdf):
    ws = words(pdf)
    small = [w for w in ws if w['y1'] - w['y0'] < 25]
    flats = [w for w in ws if w['t'] == '\u00dc']
    small.sort(key=lambda w: (w['page'], round(w['y1']), w['x0']))
    lines = []
    for w in small:
        if lines and lines[-1][0]['page'] == w['page'] and abs(lines[-1][0]['y1'] - w['y1']) < 3:
            lines[-1].append(w)
        else:
            lines.append([w])
    title, size = None, 0
    chords, texts = [], []
    band = []  # chord words of the current system

    def flush():
        band.sort(key=lambda w: w['x0'])
        prev = None
        for w in band:
            t = w['t']
            if NUM.match(t) and prev and w['x0'] - prev['x1'] < 14 and chords:
                chords[-1] += t  # "E" + flat glyph + "7"
            elif CHORD.match(t):
                root_x1 = w['x0'] + (w['x1'] - w['x0']) / len(t)
                if any(f['page'] == w['page'] and -3 <= f['x0'] - root_x1 < 6 and f['y0'] < w['y1'] and f['y1'] > w['y0'] for f in flats):
                    t = t[0] + 'b' + t[1:]
                chords.append(t)
            prev = w
        band.clear()

    for ln in lines:
        ln.sort(key=lambda w: w['x0'])
        h = max(w['y1'] - w['y0'] for w in ln)
        toks = [w['t'] for w in ln]
        if all(CHORD.match(t) or NUM.match(t) for t in toks) and any(CHORD.match(t) for t in toks):
            if band and (band[0]['page'] != ln[0]['page'] or abs(band[0]['y1'] - ln[0]['y1']) > 25):
                flush()
            band.extend(ln)
            continue
        ln = [w for w in ln if not NUM.match(w['t']) and not re.fullmatch(r'\d\.', w['t'])]
        if not ln:
            continue
        phrase = [ln[0]]
        groups = [phrase]
        for w in ln[1:]:
            if w['x0'] - phrase[-1]['x1'] < 8:
                phrase.append(w)
            else:
                phrase = [w]
                groups.append(phrase)
        for g in groups:
            s = ' '.join(w['t'] for w in g)
            if h > size and h >= 18:
                if title:
                    texts.append(title)
                title, size = s, h
            else:
                texts.append(s)
    flush()
    print(json.dumps({'title': title, 'chords': ' '.join(chords), 'texts': texts}, ensure_ascii=False, indent=1))

main(sys.argv[1])
