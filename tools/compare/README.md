# .pc → MusicXML comparison harness

Regression harness for Personal Composer **2.x** files (header format byte `0x00` / `0x20`, vs. the
`0x29` files the parser was written for). It runs the app's own conversion path
(`parsePc` → `finalizeLyrics` → `writeMusicXml`, see `pipeline.ts`) on every sample in
`testdata/oldformat/pc/` and scores the MusicXML against what Personal Composer itself produced.

```sh
npm run compare                        # summary table, all samples
npm run compare -- SEIGE1 -v           # one file, per-measure diff on stdout
npm run compare -- --source baseline   # score the frozen Transposer output (xml_baseline/)
npm run compare -- --source omr        # score the OMR reference (sanity check of the harness)
npm run compare -- --json out.json     # machine-readable summary
node tools/compare/dump-midi.mjs testdata/oldformat/midi/SEIGE1.MID   # inspect a MIDI file
```

Requires Node ≥ 20.19 (Vite 8). On losdiablos the system node is 18; use the user-local one:
`export PATH=$HOME/.local/opt/node22/bin:$PATH`. No browser and no build step: the TypeScript
parser is loaded through Vite's module runner (`runnerImport`).

Outputs go to `tools/compare/out/` (git-ignored): `<FILE>.musicxml` (parser output),
`<FILE>.report.txt` (per-measure report, written for every file, `-v` or not) and
`summary-<source>.json`.

## Sample data — `testdata/oldformat/`

| dir | what | role |
|---|---|---|
| `pc/` | ROLL1, SEIGE1, SONNY1, SONYSM1, STARDOWN, TRUMPET1 `.PC` | input |
| `midi/` | MIDI exported by PC 2.0.5.2 (File > Export) | **ground truth** for pitches and onsets |
| `pdf/` | PC's own printout (PostScript → `gs` → PDF) | ground truth for layout, repeats, text, chords (human reference; not scored) |
| `omr/` | Audiveris OMR of those PDFs | secondary: pickup length, measure count, keys |
| `xml_baseline/` | Transposer output as of 2026-12-28 (upstream `1c99ba4`) | frozen baseline |

## What is compared

1. **MIDI normalisation** (`match.mjs: midiTimeline`)
   - PC's MIDI has no repeats (written order), no key signature and only note data.
   - Tuplets are tick-quantised (a triplet eighth is 341/1024 ticks), so onsets drift ~0.001q per
     group; onsets are re-anchored to a 1/48-quarter grid.
   - Pickup bars: PC is inconsistent. Some files start the pickup at tick 0 (SEIGE1, TRUMPET1),
     others pad it into a full first bar (SONNY1). The pickup length is taken from the OMR (fallback:
     the candidate's first measure); padded files are shifted back so every MIDI timeline starts
     with a pickup of the right length.
   - Update: the pickup length now comes first from byte 1 of the first STIK record of the `.pc`
     (the bar length in 16ths), because that is what PC's MIDI export follows. It differs from the
     printout in TRUMPET1 (printed eighth, stored and exported quarter). If the STIK says a full
     bar (SONNY1, padded pickup), the OMR pickup is used as before.
2. **Candidate** (`musicxml.mjs`): a small score-partwise reader. Onsets come from the running
   cursor (`backup`/`forward`/`chord` honoured). Grace notes and tie continuations (`<tie type="stop">`)
   are excluded, because MIDI has one note-on for a tied note. Sounding pitch = written +
   `<transpose>`. Octave-shift lines are **not** applied.
3. **Per-measure match** (`compare.mjs: score`). The MIDI timeline is cut at the *candidate's own*
   barlines, because notated bars are not a fixed grid (mid-bar repeats split a bar, e.g. SEIGE1
   m9 = 3.5q + 0.5q). Inside each measure, notes are matched on (onset relative to the barline ±
   `--tol`, default 0.02q; pitch). Leftovers at the same onset count as **wrong pitch**, the rest are
   **missing** (in MIDI, not in output) or **extra**. Measure 1 may be shifted as a whole, so a pickup
   written as a padded full bar still matches. If the candidate gets one bar length wrong, every
   later bar shifts. That's why the report also gives:
   - **1ST-DIFF**: the first measure that differs (start debugging there);
   - **SEQ%**: LCS of the pitch sequences, ordered by (measure, onset). Ignores timing, so it
     survives cascades and shows whether the right notes are there at all.

### Table columns

| column | meaning |
|---|---|
| FMT | header format byte (offset 0x1b) |
| MIDI | note-ons in PC's MIDI export |
| OUT | pitched, non-grace notes in the MusicXML (incl. tie continuations; = the raw count) |
| MATCH / MATCH% | notes with right pitch at the right onset in the right measure |
| PITCH / MISS / EXTRA | wrong-pitch pairs, MIDI notes not found, output notes not in MIDI |
| SEQ% | order-only pitch agreement (LCS / MIDI notes) |
| 1ST-DIFF | first measure with any difference |
| MEAS / OMR-MEAS | measure count of the output / of the OMR (repeats are not expanded in either) |
| OMR% / OMR-SEQ% | the same scores for the OMR. Strict OMR% is low where Audiveris got rhythms wrong (off-length bars cascade); OMR-SEQ% (90–100%) shows the harness and MIDI agree |
| WARN | parser warnings; the first fatal one is shown |

## Baseline (upstream `1c99ba4`, 2026-12-28)

```
FILE       FMT  MIDI  OUT  MATCH  MATCH%  PITCH  MISS  EXTRA  SEQ%  1ST-DIFF  MEAS  OMR-MEAS  OMR%  OMR-SEQ%  WARN  FIRST PARSER PROBLEM
ROLL1     0x20    67    0      0      0%      0    67      0    0%        m1    34        26  100%      100%     2  Failed to read measure block 0 at 0x5ed: could not find the
SEIGE1    0x00   280  284     47     17%    107   126    126  100%        m9    80        79   30%       95%     1
SONNY1    0x00    42   42     42    100%      0     0      0  100%         -    28        26   24%      100%     1
SONYSM1   0x20    82   67     40     49%     22    20      5   80%        m9    19        18   67%      100%     5  Unexpected data at offset 0xeef after 15 measure blocks; sto
STARDOWN  0x00   210  210    118     56%     48    44     44  100%        m9    23        19   97%       97%     1
TRUMPET1  0x00   139   55      1      1%     27   111     27   40%        m2    24        20   19%       90%    21  Failed to read measure block 8 at 0xc89: could not find the
```

Reading it: SEIGE1 and STARDOWN have all the right notes (SEQ 100%), but the parser doesn't split
the bar at a mid-bar repeat, so every later bar is shifted. ROLL1 and TRUMPET1 fail in
block parsing ("could not find the end of an ending bracket"). SONYSM1 stops reading after 15
blocks. SONNY1 is note-perfect, but it has 28 measures against 26 in the printout.

## After the 2.x record-layout fixes (t_b80bbb5f)

```
FILE       FMT  MIDI  OUT  MATCH  MATCH%  PITCH  MISS  EXTRA  SEQ%  1ST-DIFF  MEAS  OMR-MEAS  OMR%  OMR-SEQ%  WARN
ROLL1     0x20    67   67     67    100%      0     0      0  100%         -    34        26  100%      100%     2
SEIGE1    0x00   280  284    280    100%      0     0      0  100%         -    80        79   30%       95%     1
SONNY1    0x00    42   42     42    100%      0     0      0  100%         -    28        26   24%      100%     1
SONYSM1   0x20    82   82     82    100%      0     0      0  100%         -    19        18   67%      100%     1
STARDOWN  0x00   210  210    210    100%      0     0      0  100%         -    23        19   97%       97%     1
TRUMPET1  0x00   139  139    139    100%      0     0      0  100%         -    23        20   19%       90%    38
```

SEIGE1's OUT of 284 includes 4 tie continuations (one MIDI note-on each). What changed is
described in `docs/pc-format.md`, "Personal Composer 2.x files". Measure lengths now come from the
STIK records, which also fixed the mid-bar-repeat cascade in SEIGE1 and STARDOWN. 36 of TRUMPET1's 38
warnings are unbracketed triplets that are shortened rather than recognised as tuplets; their
onsets are right.

Debug dumps of the raw records: `python3 tools/compare/pcdump.py testdata/oldformat/pc/ROLL1.PC [maxBlocks]`
(MUSE blocks, items, notes, rests) and `python3 tools/compare/stikdump.py <file>` (STIK records).

## Structure check vs the printout

`testdata/oldformat/expected/<NAME>.json` is transcribed by hand from PC's printout (`pdf/`):
title, pickup length, measure count, staves, key and time sequence, barline counts (forward /
backward repeat, double, final), volta numbers, every chord symbol in reading order, and the other
texts. `structure.mjs` reads the same things from the MusicXML (barlines from the first part, chords
and words from all parts; chords are compared as `Em`, `Bm`, `Eb7`, so the printed `e`/`b` match
`<kind>minor</kind>`) and `npm run compare` adds a **STRUCT** column (checks passed) plus a
`structure vs printout` block in each report. It runs for `--source baseline|omr` too. Chord
*beats* are not in the expected files; check those on the renders.

## Rendering for eyeballing

```sh
npm run render                      # every tools/compare/out/*.musicxml
npm run render -- SEIGE1 TRUMPET1   # selected samples, or pass .musicxml paths
```

Verovio (the app's renderer, already a dependency) lays out A4 pages as SVG; headless Chrome
(`google-chrome`, or `CHROME=...`) prints them to `out/render/<NAME>.pdf`, and pdftoppm adds
`<NAME>-<page>.png`. Without Chrome you still get `<NAME>.html`. This shows the file as the app
does, not as MuseScore does. MuseScore 4 ships as an AppImage; it can't be run in the agent's
sandbox, but if `mscore`/`musescore` is on PATH (or `MSCORE=/path/to/mscore`), the script also
writes `<NAME>.mscore.pdf` through MuseScore's own importer. To set it up as pete:
download `MuseScore-Studio-*-x86_64.AppImage`, run it once with `--appimage-extract` and point
`MSCORE` at the MuseScore binary in `squashfs-root/bin/` (`mscore4portable` in the 4.x AppImages;
not tried here).

## After the structure work (t_b8cad427)

```
FILE       FMT  MIDI  OUT  MATCH  MATCH%  PITCH  MISS  EXTRA  SEQ%  1ST-DIFF  MEAS  OMR-MEAS  OMR%  OMR-SEQ%  STRUCT  WARN  STRUCTURE DIFFS
ROLL1     0x20    67   67     67    100%      0     0      0  100%         -    26        26  100%      100%   10/10     2
SEIGE1    0x00   280  284    280    100%      0     0      0  100%         -    79        79   30%       95%   10/10     1
SONNY1    0x00    42   42     42    100%      0     0      0  100%         -    17        26   24%      100%    9/10     1  differs: measures
SONYSM1   0x20    82   82     82    100%      0     0      0  100%         -    18        18   67%      100%   10/10     1
STARDOWN  0x00   210  210    210    100%      0     0      0  100%         -    19        19   97%       97%   10/10     1
TRUMPET1  0x00   139  139    139    100%      0     0      0  100%         -    19        20   63%       90%   10/10     1
```

The baseline (`--source baseline`) passes 3-8 of the 10 checks per file, the OMR 5-9 (it has no
chords or texts). Measure counts now match
the printout everywhere except SONNY1 (17 vs 26: an empty system PC prints, see the gaps in
`docs/pc-format.md`). The remaining warning per file is the format-version notice (ROLL1 also has
one unmatched slur).

Harness change: the first MIDI window is now always the stored pickup length when the output's
first bar is a pickup, even if the output writes it shorter (TRUMPET1 prints, and now writes, an
eighth-note pickup that PC stores and exports as a quarter).

## Shared scoring code

The per-measure scoring (`score`, `midiPickupQ`) lives in `score.mjs`, so the batch converter
(`npm run batch -- <in> <out> --midi <dir>`, see the main README) can run the same MIDI check on a
whole library through `compareWithMidi(pcBytes, xml, midiBytes)`.

## Adding samples

Drop `NAME.PC` into `pc/` and the PC MIDI export `NAME.MID` into `midi/` (names are matched
case-insensitively). `omr/NAME.musicxml` is optional but gives the pickup length and measure count.
