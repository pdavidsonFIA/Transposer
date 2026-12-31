# Personal Composer (.pc) file format notes

Everything below was reverse engineered from Personal Composer 3 files (format byte 0x29 at
offset 0x1b). All integers are little-endian. Offsets in note records are zero-based.

## Overall layout

| Section | Content |
| --- | --- |
| Header | `PersonalComposerForWindows\0`, format byte at 0x1b, default settings, font names, one 40-byte record per staff (MIDI channel at +6, program at +7, transposition in semitones at +4). |
| `STIK` | u32 count (unreliable), then one record per displayed measure. |
| `MUSE` | One block per (staff, measure) in staff-major order: all measures of staff 1, then staff 2, ... |
| `PAGE` | Page setup and, in most files, the free page texts (title, subtitle, credits, running header with `%page`). Some files leave this empty and keep the headings in the music instead — see [Headings](#headings). |
| `QFEX`, `UCHD`, `UIDS`, `VLOC`, `DYNA` | Trailing tables (dynamics table maps glyphs to velocity offsets). Bitmaps, if any, are embedded here. |

## STIK measure records (28 bytes + 8 × extras)

| Offset | Meaning |
| --- | --- |
| 2 | u16 measure width |
| 4 | u8 number of 8-byte layout extras following the record |
| 12 | u8 extra measures folded into a multi-measure rest (22-bar rest = 21) |
| 22 | u16 displayed measure number |
| 20..27 and each extra | a chain of layout entries; byte 6 of the **last** entry is the barline code: 1 double bar, 3 final bar, 5 forward repeat before the next measure, 6 backward repeat |

## MUSE measure blocks

Header (8 bytes): u32 whose low byte packs `(keySignature + 7) << 4 | clef` (clef 0 treble,
1 tenor, 2 alto, 3 bass, 15 percussion; key in fifths, so F major = 6, G major = 8); then u8 flags,
u8 time-signature numerator, u8 denominator code (0x0c whole, 0x0b half, 0x0a quarter, 0x09
eighth, 0x08 16th), u8 zero.

Then `u16 nItems` followed by the items, then two voices, each with four lists:
`u16 n` notes (28 bytes each), `u16 n` rests (10 bytes each), `u16 n` second-layer notes,
`u16 n` second-layer rests.

### Headings

Not every file puts its title in the `PAGE` block. `3b-satb-be-still-my-soul-vocal-parts.pc` has
no page texts at all and carries the title, subtitle and credits as ordinary 0x12 text items in
the first system's measures, mixed in with directions that really do belong to a staff.

The `y` of the text header separates them: a heading floats far above the system, a direction sits
next to its staff. Measured across the sample files:

| Text | Size | y | Kind |
| --- | --- | --- | --- |
| `Be Still, My Soul` | 0x320 | -2207 | title |
| `SATB (voice parts only)` | 0x14a | -1845 | subtitle |
| `Arrangement: Sally DeFord` | 0x140 | -1126 | credit (also matched by its `Label:` prefix) |
| `(sop. div.)` | 0x14a | -959 | direction |
| `Soprano/Alto unis.` | 0x14a | -939 | direction |
| `a tempo` | 0x168 | -737 | direction |
| `Tenor/Bass unis.` | 0x14a | +318 | direction |

Size alone will not do it: a subtitle and a direction can both be 0x14a. The parser treats text as
a heading when its size is at least 0x200 (title-sized) or its `y` is -1200 or less, which is
further above the staff than any direction in the samples. Where the page block left them empty,
the largest heading becomes the title and the next size down the subtitle.

### Items and note sub-records

Items start with a type byte, a sub byte (0 for measure items, 3 when attached to a note) and two
zero bytes. "Text-like" items share a 26-byte header (x at +6, y at +8, font at +10, size at +12,
style word at +14 whose high byte 0x02 marks the music font, glyph code at +24).

| Type | Size | Meaning |
| --- | --- | --- |
| 0x04 | 40 | slur (36 bytes of geometry; both ends carry identical geometry, which is how the ends are paired) |
| 0x05 | 12 | tie geometry |
| 0x07 | 40 | hairpin (first i16 positive = crescendo, negative = diminuendo) |
| 0x08 | 18 | line |
| 0x0e | 26 | unknown (piano parts) |
| 0x12 | 26 + string | text; if the style word marks the music font there is no string and the glyph code is a symbol (0xd8 fermata, 0x85 segno, 0xe2/0xe3 coda) |
| 0x15 | 36 | dynamic: glyph 0x9e pppp … 0xa2 mp, 0xac mf, 0xab f … 0xa8 ffff, 0xb8 sfz |
| 0x16 | 36 | symbol (unused) |
| 0x18 | 36 | tempo: glyph 0xf0 = metronome mark with the bpm as the u16 after the header; 0xb0 = "rit."; 0xd8/0xd9 = fermata |
| 0x1a | 36 | note symbol: 0x9d down-bow, 0x9c up-bow |
| 0x30 | variable | volta ending: string with the number, geometry terminated by `0b 00 01 00 <n> 00 00 00 00 00` |
| 0x31 | 26 + string + 20 | line with glyph |
| 0x32 | 26 + string | lyric syllable (trailing `-` continues the word, trailing `_` draws an extender) |
| 0x33 | 66 | tuplet bracket (the number is the glyph code) |

### Note record (28 bytes)

| Offset | Meaning |
| --- | --- |
| 0 | flags: 0x40 always set; 0x01 unbeamed; 0x02 an accidental follows the record (2 bytes: 0x98 sharp, 0xe8 natural, 0xa0 flat); a value of 0x00 marks a hidden note |
| 2 | 0x01 dotted, 0x10 tie end, 0x20 tie start, 0x80 tenuto |
| 5 | i8 staff position: diatonic steps below the bottom staff line (negative = above) |
| 12 | i16 stem/beam height in 1/64 steps (sign = stem direction) |
| 16 | u8 fractional start (1/256 of a 16th note; used for tuplets) |
| 17 | u8 start in 16th notes from the beginning of the measure |
| 18 | duration code: 0x0d breve, 0x0c whole, 0x0b half, 0x0a quarter, 0x09 eighth, 0x08 16th, 0x07 32nd |
| 24, 26 | u16 1-based indices of the previous/next note in the same beam group |

Chords are consecutive notes with the same start time. Pitch is derived from the staff position
and the block's clef; alteration from the key signature and the explicit accidental bytes,
applying the usual within-measure rule.

### Rest record (10 bytes)

`00 | start (16ths) | flags (bit 0 = dot) | duration code | 00 | i8 staff position | 00 00 00 | layer flag`.
A measure whose voices are all empty is a whole-measure rest.

## Personal Composer 2.x files (format byte 0x00 / 0x20)

Files saved by PC 2.0.x share the layout above, with these differences. They were decoded from
the six samples in `testdata/oldformat/` (PC's own MIDI export and printout as ground truth) and
are gated on `version < 0x29` in the parser. `tools/compare/pcdump.py` and `stikdump.py` print
the blocks and STIK records the way the parser walks them.

### STIK: byte 1 is the measure length

Byte 1 of each STIK record is the bar's real length in 16ths (0x10 in 4/4, 0x06 in 3/8). It is
shorter than the time signature for a pickup (SEIGE1 0x02, SONYSM1/STARDOWN/TRUMPET1 0x04) and for
both halves of a bar split by a mid-bar repeat (SEIGE1 m9 = 0x0e + 0x02; TRUMPET1's 2nd ending is
0x0c, followed by a 0x04 pickup into the second strain). PC's MIDI export follows these lengths,
and the parser now uses them as the measure length. A file that pads its pickup into a whole bar
(SONNY1) stores the full length and puts the notes at the end of the bar.

The stored length can differ from what is printed: TRUMPET1 prints an eighth-note pickup but
stores (and exports to MIDI) a quarter.

TRUMPET1's STIK has one record more than MUSE has blocks; the extra record's layout extras would
run into the `MUSE` tag. The parser stops at a record that does not fit before `MUSE`.

### Text-like items

- **Font word = font-table index (+10, low 6 bits).** Every 2.x sample has the same font table
  (0 Personal Vienna, 1 Times New Roman, 2 Arial); the upper bits are flags (0x80, 0xc0, 0x8080,
  0x100, 0x8100 seen). A text-like item in font 0 is a music-font glyph given by its code at +24
  and carries **no string**; any other font means a `u16 len` + string follows the 26-byte header.
  This holds for 0x12 texts, 0x1a symbols and 0x33 tuplets alike (survey of all 23 library files:
  0x00/0x80/0xc0/0x8080/0x100 never have a string, 0x01/0x81/0x101/0x8101 always do). The earlier
  rules (bit 7 for 0x12, low byte 1 for 0x33, never for 0x1a) broke on font 0x00 (the segno in
  IRJIGC, GEORDIE, IROVR1, IRSING1A: misaligned/implausible counts in the next block) and on
  Cut.pc's 0x1a symbol in font 0x81 (string "\xc2"). Reading a string where there is none (or
  skipping one) misaligns every following block.
- **Glyphs seen.** 0x25 = segno (𝄋, above the bar); 0xe3 = "D.S." (printed in italics; in 0x29
  files 0xe3 is read as a coda); 0xdc = flat inside a chord name; 0xc2/0xc3/0xc7 = grace notes drawn
  as 0x1a symbols on a note (ROLL1, Cut.pc, IRJIGC's "Humours of Donnybrook"), not converted.
- **Chord flats.** Besides `"E 7"` + glyph over the space (TRUMPET1), IRSING1/IRSING1A store B♭ as
  the text `"B"` with the 0xdc glyph either as a measure item (anchor up to 0x1a0 after the text's)
  or as a 0x12 sub-item of the note the chord sits under (y relative to the note). That sub-item
  comes with 5 stray copies at x ≈ 28600, y = -21457 which PC does not print.
- **Music-font glyphs.** A 0x12 text item has no string when its font is the music font (above)
  (font 0x80/0xc0; e.g. the 0xcd roll mark in ROLL1, 0xdc in TRUMPET1). In 0x29 files the marker
  is the style word at +14 instead. Reading a string there swallowed the next two bytes and
  misaligned every following block — this was the cause of ROLL1's 0 notes.
- **0x30 ending / bracket line.** Same as in 0x29 (26-byte header, string, geometry ending in
  `0b 00 01 00 <n> 00 00 00 00 00`), but `<n>` can be 0. That is the case for every 0x30 item in
  these files: TRUMPET1's volta brackets (string empty, ending number in the glyph code: 0x31
  '1', 0x32 '2') and ROLL1's bracketed "Written"/"Played" labels. The old check demanded
  `n >= 1`, which made TRUMPET1 stop at block 8.

  Geometry seen (28 bytes for an empty string): `i16 x1, i16, i16 y, u16 span (measures), i16 x2,
  i16, i16 y, 00 01 00 01`, then the 10-byte terminator. ROLL1's "Written" item has two extra
  leading zero bytes, so the parser keeps scanning for the terminator rather than using a fixed size.
- **0x04 slur (2.x, measure level).** Stored once, in the measure where it starts; the
  identical-geometry pairing of later formats does not apply. The 36 bytes are a Bezier:
  `i16 x0, i16 pos, i16 y`, then three `u16 measuresAhead, i16 x, i16 pos, i16 y` points, then
  `00 20 00 20 00 00`. x is time from the start of the point's measure in 1/256 of a 16th, so the
  slur runs from the note nearest x0 to the note nearest the last x, `measuresAhead` bars later.
  KISMAID2 has two-bar phrase slurs (ahead = 1, or 2 for one starting on a bar's last note);
  ROLL1 m8's slide slur stays in its bar (ahead = 0).
- **0x33 tuplet.** In 2.x the number is a length-prefixed string (`01 00 33` = "3") between the
  26-byte header and the usual 40 bytes of geometry (ROLL1, SONYSM1). Without it SONYSM1 stopped
  after 15 blocks. The string is only there when the low byte of the font word (offset 10) is 1
  (font 0x101/0x8101). KISMAID2 has font 0x100: no string, the number is the glyph code at
  offset 24 (0x33 = "3"), and the 40 bytes of geometry follow the header directly.
- **0x06 labelled line** (new type; ROLL1 m9 "slide"): `06 00 00 00`, 24 bytes of geometry, then
  `u16 len` + string. Read and ignored for now.

### Accidentals

The note flag byte keeps 0x02 = "accidental follows" (2 bytes are still skipped), but the
accidental kind is in flag bits 2–3: `0x42` sharp, `0x46` flat, `0x4a` natural. The two trailing
bytes do not encode the kind here (TRUMPET1 has `04 04` after a sharp, a natural and a flat alike;
ROLL1 has `c0 02` after a sharp). The 0x80 flag bit is clear on notes that carry an accidental
and on some plain ones (ROLL1 0x41). The value (flag >> 2) & 3 = 3 has not been seen yet; it
probably means double sharp or double flat and is reported as an unknown accidental.

### Structure: bars, repeats, endings

- **Pickups and split bars.** A short STIK length (byte 1) at the start of the piece, or right after
  another short bar (the second half of a bar split by a mid-bar repeat: SEIGE1 m8 = 3.5 beats
  + m9 = half a beat), becomes an `implicit="yes"` measure. It is only as long as what it holds,
  so TRUMPET1's stored quarter becomes the eighth-note pickup the page shows. The first short
  part of a split bar stays a normal, irregular-length measure.
- **Barline byte, both nibbles.** The low nibble is this bar's right barline as in 0x29 (1 double,
  3 final, 5 forward repeat on the next bar, 6 backward repeat). A high nibble of 5 adds a forward
  repeat on the next bar: 0x56 = `:||:` (SONYSM1 m8, TRUMPET1's 2nd ending). 0x66 is a plain
  backward repeat (every repeat in SEIGE1). The old check compared the whole byte, so SEIGE1 kept
  one of its six repeats.
- **Ending / bracket geometry (0x30).** Read back from the terminator: `u16 start anchor, i16 x,
  i16 y, u16 measures spanned, u16 end anchor, i16 x, i16 y, 00 01 00 01`. A start anchor at the
  very end of the bar (TRUMPET1's "2." is stored in the 1st-ending bar with anchor 0x0fff) means
  the bracket starts on the next bar. An empty or numeric label is a volta (number from the glyph
  code); any other label ("Written", "Played" in ROLL1) is a bracket line over the passage and is
  written as words + `<bracket>`. A volta that ends at a backward repeat is closed (`stop`).
- **Trailing empty bars.** Templates leave empty measures after the music (SEIGE1 1, ROLL1 8,
  STARDOWN 4, TRUMPET1 4, SONYSM1 1, SONNY1 11). Measures after the last one with any notes, rests
  or items are dropped. PC printed none of them except SONNY1's (see gaps).
- **Measure numbers.** Files that store numbers (ROLL1, SONYSM1) keep them (ROLL1's page counts
  from 0); otherwise a pickup is 0 and the first full bar 1.
- **Time signature.** 4/4 is written with `symbol="common"`: all four 4/4 samples print C.
- **Tempo.** Header byte 0xe3 (0xe4 in 0x20 files, whose header is one byte longer from 0x1c on)
  is the playback tempo in bpm (SEIGE1 90, TRUMPET1 120; it matches PC's MIDI export). It is
  written as `<sound tempo>` only, since PC does not print it.

### Texts and chord symbols

PC 2.x has no chord-symbol object: chords are ordinary 0x12 texts ("D", "A7", "e"), usually below
the staff. Every text item's header has a **time anchor** at +4: u16 in 1/256 of a 16th from the
barline (e.g. 0x0840 = beat 3 in 4/4). It sits near the text's left edge, so it lies a little after
the note for a left-aligned chord (SEIGE1: 8.25-10.8 for beat 3) and a little before it for a centred
one (SONNY1: 7.4 for a note at 8). The parser snaps it to the nearest note/rest onset, with a
distance to the right counted double. y < 0 is above the staff.

Texts are classified by the style word at +14 (an index into the file's text styles):

| style | used for | becomes |
| --- | --- | --- |
| 0x0c | the title (all six files) | score title (largest one) |
| 0x07 | chords, section names ("Rattling Bog"), "Variations" | `<harmony>` if the text parses as a chord, else bold `<words>` |
| 0x0d | SONNY1's italic chords | `<harmony>` / italic words |
| 0x11 | small plain text ("Dotted") | plain `<words>` |

A text is a chord if it matches root (A-G, a-g), optional `#`/`b`, a suffix (`7`, `m`, `maj7`,
`dim`, `sus4`, ...) and an optional `/bass`. Lowercase roots are minor (folk usage: SEIGE1 "e",
SONYSM1 "b"). An accidental inside a chord is a separate music-font glyph laid over a space in the
text: TRUMPET1's "E♭7" is the text `"E 7"` plus glyph 0xdc at the same anchor; the parser folds
known glyphs into the text (0xdc = flat). Chord roots are transposed with the notes.

The 0x06 labelled line ("slide") becomes words at its anchor.

### Notes

- Starts are snapped to a third-of-a-16th grid when within 3/256 of it (`3+255/256` -> 4), so
  TRUMPET1's swing triplets are recognised as tuplets. Their layers carry no 0x33 tuplet item, and
  the page prints them as plain beamed eighths, so they are written with `bracket="no"
  show-number="none"`.
- Beam links (+24/+26) can sit on any member of a chord (TRUMPET1 m16 keeps them on the upper
  note); the beam is taken from the whole chord.
- Note symbol 0xbf (0x1a item) is the "~" of an Irish roll (ROLL1 m1); it is written as a turn.

### Staves and parts

Each staff becomes its own part (SONNY1 3, STARDOWN 4; no piano pairs in the samples), joined with
one bracket and through-barlines as printed (`score.groupParts`). The 2.x header has no staff
names and no transposition: TRUMPET1's header region is byte-identical to SEIGE1's, and its MIDI
export is at the printed pitch. "Trumpet Hornpipe" is a fiddle tune, not a trumpet part, so no
transposition is written. The staff records (40 bytes each, ending just before `STIK`) start
with 0x40/0x60/0x20 for the top/middle/bottom staff of a bracket; the parser does not read them yet.

### Known gaps (2.x)

- SONNY1 prints 26 bars, the parser writes 17. Bars 17-25 are an empty system that PC prints and
  the file stores like the two empty bars after it that PC does not print. Nothing in the records
  read so far tells them apart (the block header's byte 3 is 0xf0 on 17-25 and 0 on 26-27, also
  0xf0 on bars 0 and 9, meaning unknown).
- SONNY1 bar 0 is a full 4/4 bar whose half rest PC hides; the rest is written visibly.
- ROLL1's grace notes are drawn as music-font symbols (0x1a glyphs 0xc2/0xc3 with offsets), not
  stored as notes, and are lost. The "u" symbol 0xcd (ROLL1 m2, m24) is not mapped.
- Chord placement is checked in order (all 128 printed chords match), but the beat only by eye on
  the renders; a chord between two close notes could snap to the wrong one.
- Section names stay as bold words on their bar; they are not turned into rehearsal marks.
- Staff names, MIDI programs and part brackets are not read from the header staff records.
- IROVR1: three chords (A7 D A7 over "Martin Durkin" bars 49-51) are stored in the bars one system
  further down ("The Holy Ground" 54-56) with y = -1121, i.e. drawn by x position into the system
  above. The parser has no system breaks (nothing found in STIK or the block headers; STIK widths do
  not sum to a constant per system), so they stay in bars 54-56. Structure check: chords differ.
- Grace notes drawn as 0x1a glyphs (0xc2/0xc3/0xc7) are dropped (Cut.pc, IRJIGC, ROLL1).
