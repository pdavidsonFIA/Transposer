// Personal Composer 2.x files (format byte 0x00 / 0x20): structure read from testdata/oldformat.
// The expected values come from PC's own printout (testdata/oldformat/pdf, transcribed in
// testdata/oldformat/expected); `npm run compare` checks the same things across all six samples.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parsePc, parseChordSymbol } from '../src/pc/parsePc';
import { writeMusicXml } from '../src/musicxml/writeMusicXml';
import { transposeScore } from '../src/model/transpose';
import type { Score } from '../src/model/types';

const dir = join(__dirname, '..', 'testdata', 'oldformat', 'pc');
const load = (name: string): Score => parsePc(new Uint8Array(readFileSync(join(dir, `${name}.PC`))), `${name}.PC`);
const harmonies = (s: Score) => s.parts[0].measures.flatMap((m) => m.staves.flatMap((st) => st.directions.filter((d) => d.harmony)));
const chordName = (h: NonNullable<ReturnType<typeof parseChordSymbol>>) => `${h.root.step}${h.root.alter < 0 ? 'b' : h.root.alter > 0 ? '#' : ''}${h.text}`;

describe('chord symbols', () => {
  it('reads folk-style lowercase roots as minor chords', () => {
    expect(parseChordSymbol('e')).toMatchObject({ root: { step: 'E', alter: 0 }, kind: 'minor', text: 'm' });
    expect(parseChordSymbol('b')).toMatchObject({ root: { step: 'B', alter: 0 }, kind: 'minor' });
    expect(parseChordSymbol('A7')).toMatchObject({ root: { step: 'A' }, kind: 'dominant', text: '7' });
    expect(parseChordSymbol('Eb7')).toMatchObject({ root: { step: 'E', alter: -1 }, kind: 'dominant' });
    expect(parseChordSymbol('F#m7')).toMatchObject({ root: { step: 'F', alter: 1 }, kind: 'minor-seventh', text: 'm7' });
    expect(parseChordSymbol('G/B')).toMatchObject({ kind: 'major', bass: { step: 'B', alter: 0 } });
  });
  it('leaves ordinary words alone', () => {
    for (const w of ['etc.', 'Dotted', 'slide', 'Rattling Bog', 'a tempo']) expect(parseChordSymbol(w)).toBeUndefined();
  });
});

describe('Personal Composer 2.x structure', () => {
  it('SEIGE1: pickup, split bars, repeats, key changes, chords and section names', () => {
    const s = load('SEIGE1');
    const ms = s.parts[0].measures;
    expect(s.title).toBe('Seige of Ennis');
    expect(ms).toHaveLength(79);
    expect(ms[0]).toMatchObject({ implicit: true, length: 384 }); // eighth-note pickup
    expect(ms[8].length).toBe(2688); // 3.5 beats before the mid-bar repeat ...
    expect(ms[9]).toMatchObject({ implicit: true, length: 384 }); // ... and the half-beat after it
    expect(ms.filter((m) => m.rightBarline?.repeat === 'backward')).toHaveLength(6);
    expect(ms.filter((m) => m.leftBarline?.repeat === 'forward')).toHaveLength(0);
    expect(ms.filter((m) => m.key !== undefined).map((m) => m.key)).toEqual([2, 1, 2, 1]);
    expect(ms[0].time).toMatchObject({ beats: 4, beatType: 4, symbol: 'common' });
    const chords = harmonies(s);
    expect(chords).toHaveLength(90);
    expect(chords.slice(0, 5).map((d) => chordName(d.harmony!))).toEqual(['D', 'A7', 'D', 'A7', 'Em']);
    // m1 "d f A2": D on beat 1, A7 on beat 3
    expect(ms[1].staves[0].directions.filter((d) => d.harmony).map((d) => d.start)).toEqual([0, 1536]);
    const words = ms.flatMap((m) => m.staves[0].directions.filter((d) => d.words).map((d) => d.words));
    expect(words).toEqual(['"La Tempete"', 'Rattling Bog', "I'll tell my Ma", 'Salmon Tails up the Water']);
  });

  it('TRUMPET1: volta endings, repeat pairs and a chord with a flat glyph', () => {
    const s = load('TRUMPET1');
    const ms = s.parts[0].measures;
    expect(ms).toHaveLength(19);
    expect(ms[0]).toMatchObject({ implicit: true, length: 384 }); // printed eighth (stored quarter)
    expect(ms[1].leftBarline).toMatchObject({ repeat: 'forward' });
    expect(ms[8].leftBarline?.ending).toEqual({ number: 1, type: 'start' });
    expect(ms[8].rightBarline).toMatchObject({ repeat: 'backward', ending: { number: 1, type: 'stop' } });
    expect(ms[9].leftBarline?.ending).toEqual({ number: 2, type: 'start' });
    expect(ms[9].rightBarline).toMatchObject({ repeat: 'backward', ending: { number: 2, type: 'stop' } });
    expect(ms[10]).toMatchObject({ implicit: true, leftBarline: { repeat: 'forward' } });
    expect(harmonies(s).map((d) => chordName(d.harmony!))).toContain('Eb7');
    expect(s.parts[0].transpose).toBeUndefined(); // the file has no transposition; PC's MIDI is at written pitch
    // unbracketed swing triplets print as plain eighths
    const tuplet = ms[1].staves[0].events.find((e) => e.kind === 'note' && e.tuplet?.start);
    expect(tuplet?.tuplet).toMatchObject({ actual: 3, normal: 2, hidden: true });
  });

  it('SONYSM1 and STARDOWN: forward repeats after split bars, double bar, multi-staff bracket', () => {
    const sm = load('SONYSM1').parts[0].measures;
    expect(sm[9]).toMatchObject({ implicit: true, leftBarline: { repeat: 'forward' } });
    const star = load('STARDOWN');
    expect(star.parts).toHaveLength(4);
    expect(star.groupParts).toBe(true);
    const sd = star.parts[0].measures;
    expect(sd.map((m, i) => (m.rightBarline?.style === 'light-light' ? i : -1)).filter((i) => i >= 0)).toEqual([13]);
    expect(sd[14]).toMatchObject({ implicit: true });
  });

  it('ROLL1: time changes, section names and labelled brackets', () => {
    const s = load('ROLL1');
    const ms = s.parts[0].measures;
    expect(ms).toHaveLength(26);
    expect(ms[0].number).toBe(0); // the printout numbers from 0
    expect(ms.filter((m) => m.time).map((m) => `${m.time!.beats}/${m.time!.beatType}`)).toEqual(['3/8', '6/8', '2/4']);
    const brackets = ms.flatMap((m, i) => m.staves[0].directions.filter((d) => d.bracket?.type === 'start').map((d) => `${d.words}@${i}`));
    expect(brackets).toEqual(['Written@0', 'Played@3', 'Written@23', 'Played@25']);
    // The measure-level slur in m8 joins the two slide notes (F# -> G) within the bar.
    const m8 = ms[8].staves[0].events.filter((e) => e.kind === 'note');
    expect(m8[0]).toMatchObject({ slurStarts: [1] });
    expect(m8[1]).toMatchObject({ slurStops: [1] });
    expect(s.warnings.filter((w) => /slur/.test(w))).toEqual([]);
  });

  const loadFixture = (file: string): Score =>
    parsePc(new Uint8Array(readFileSync(join(__dirname, 'fixtures', 'oldformat', file))), file);

  it('KISMAID2: tuplet numbered by glyph code (no string) and two-bar phrase slurs', () => {
    const s = loadFixture('KISMAID2.pc');
    const ms = s.parts[0].measures;
    expect(ms).toHaveLength(12);
    expect(s.warnings.filter((w) => !/format/i.test(w))).toEqual([]);
    const notes = ms.flatMap((m) => m.staves[0].events.filter((e) => e.kind === 'note'));
    expect(notes).toHaveLength(108);
    // Slurs run from the first note of a bar to the last note of the next one (m9 -> m11 starts late).
    const slurs = ms.flatMap((m, i) => m.staves[0].events.flatMap((e) => e.kind === 'note'
      ? [...(e.slurStarts ?? []).map(() => `(${i}`), ...(e.slurStops ?? []).map(() => `${i})`)] : []));
    expect(slurs).toEqual(['(0', '1)', '(2', '3)', '(4', '5)', '(6', '7)', '(8', '9)', '(9', '11)']);
    expect(notes.filter((e) => e.kind === 'note' && e.tuplet?.start).length).toBeGreaterThan(0);
  });

  it('LEGACY1: a 16th triplet closing a pickup that PC stores as a quarter', () => {
    const s = loadFixture('LEGACY1.PC');
    const ms = s.parts[0].measures;
    expect(s.warnings.filter((w) => !/format/i.test(w))).toEqual([]);
    expect(ms[9]).toMatchObject({ implicit: true, length: 384 });
    const m9 = ms[9].staves[0].events.filter((e) => e.kind === 'note');
    expect(m9.map((e) => e.duration)).toEqual([128, 128, 128]);
    expect(m9.every((e) => e.kind === 'note' && e.timeModification?.actual === 3)).toBe(true);
  });

  it('transposes chord symbols with the notes', () => {
    const s = transposeScore(load('SEIGE1'), { diatonic: 1, chromatic: 2 });
    expect(harmonies(s).slice(0, 5).map((d) => chordName(d.harmony!))).toEqual(['E', 'B7', 'E', 'B7', 'F#m']);
    const xml = writeMusicXml(s);
    expect(xml).toContain('<harmony placement="below"><root><root-step>F</root-step><root-alter>1</root-alter></root><kind text="m">minor</kind></harmony>');
  });
});
