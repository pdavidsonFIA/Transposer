# Music Transposer

A small web app that transposes **Personal Composer (.pc)** and **Dorico (.dorico)** sheet music
to any key in the browser — or re-notates a part for a different instrument, picking the right key
signature and clef — shows a preview, and lets you download the result as a **PDF** or as
**MusicXML**. Nothing is uploaded anywhere; all parsing, transposition and engraving happen in
your browser.

## Using it

1. Download the `.pc` (or `.dorico`) version of a song.
2. Open the app, drop the file on the page (or click **Choose a file**).
3. Pick the key you want in **Transpose to**. The preview updates.
4. Click **Download PDF**, **Download MusicXML**, or **Print**.

The MusicXML file can be opened in MuseScore, Dorico, Finale, Sibelius and most other notation
programs if you want to edit the music further.

## Linking to a song

A `?score=` parameter opens a web-hosted file straight away, so a song's download page can link
visitors to it already loaded:

```
https://rickybloomfield.github.io/Transposer/?score=https://defordmusic.com/wp-content/uploads/1b-solo-be-still-my-soul-viola.pdf
```

The parameter takes the URL of the **PDF**, the `.pc` or the `.dorico`. Given a PDF — usually the
link the visitor was already looking at — the app cannot read it (there is no music recognition
here) and instead looks for the `.pc`, then the `.dorico`, published beside it under the same name.
Any query string is kept, so a `?ver=` cache-buster survives the swap. `?url=` and `?file=` are
accepted as aliases.

The address must be `https`, and the file has to be readable across origins:

> **Site owners:** browsers refuse to let one site read another's files unless the response carries
> an `Access-Control-Allow-Origin` header. Serve the score files with `Access-Control-Allow-Origin: *`
> — on Apache, in an `.htaccess` next to them:
>
> ```apache
> <FilesMatch "\.(pc|dorico)$">
>   Header set Access-Control-Allow-Origin "*"
> </FilesMatch>
> ```

Without that header the link still works, just not in one step: the app explains what happened and
offers the file for download, and the visitor drops it on the page. Nothing is proxied through a
third party either way, so a linked score is still parsed only in the visitor's browser.

## Transposing for another instrument

**Written for** and **Transpose for** re-notate a part for a different instrument. Say the file is a
viola part in F major: choose **Trumpet in B♭** and the music comes back in G major on a treble
clef, sounding exactly as it did before. The list covers the orchestra and the concert band —
woodwinds, brass, pitched percussion, keyboards, strings and voices.

- The instrument the file is already written for is guessed from the part name, the subtitle, the
  file name or the title, in that order; **Written for** overrides the guess. "Clarinet in B♭",
  "Bb Clarinet" and "B-flat Clarinet" are all recognized.
- **Transpose to** then shows the key the new part will be *read* in. The status line underneath
  the toolbar also reports what it *sounds* like.
- **Octave** defaults to **Fit range**, which shifts the part by whole octaves when it would
  otherwise sit outside the new instrument's comfortable range (a violin line handed to a tuba, for
  example). Pick an explicit shift to override it.
- With more than one part, **Instrument part** chooses which one is re-notated; the rest keep their
  own key, so a B♭ trumpet part and its concert-pitch piano accompaniment print together correctly.
  Changing **Transpose to** still moves the whole score.
- Up-bow and down-bow marks are dropped when the part moves to something that is not played with a
  bow. Other articulations on the same note are left alone.
- The exported MusicXML carries a `<transpose>` element, so MuseScore, Dorico, Finale and Sibelius
  know the part is a transposing one and can switch it to concert pitch themselves.

## Converting a whole library

`npm run batch` converts a folder of `.pc` files to MusicXML from the command line, without the
browser. It uses the same conversion path as the app.

```bash
export PATH=$HOME/.local/opt/node22/bin:$PATH     # Node >= 20.19 (Vite 8); see tools/compare/README.md
npm run batch -- ~/music/pc ~/music/musicxml
npm run batch -- ~/music/pc ~/music/musicxml --midi ~/music/pc-midi   # also check notes against PC's MIDI
```

- Every `.pc` / `.PC` under the input folder is converted to `<output>/<same sub-folder>/<name>.musicxml`.
  Spaces, umlauts and 8.3 upper-case names are fine. File names that aren't UTF-8 (Latin-1 names
  from old DOS/Windows disks) are read as Windows-1252 for the output name. If two inputs would
  map to the same output name (`FOO.PC` and `foo.pc`), the second gets ` (2)`.
- A bad file never stops the run. Each file is converted in a worker thread. A file that throws,
  hangs (`--timeout`, default 60 s) or runs out of memory is reported as failed, and the batch
  carries on.
- Three files go into the output folder:
  - `batch-report.csv`: one row per file, worst first. The columns are `status` (ok/warn/fail),
    `severity` (ok, warn, warn (music lost), fail), `format` (header byte 0x1b) and `version`, then
    `title`, `parts`, `staves`, `measures`, `notes`, the warning count with the first three
    warnings, `error` and `signature`. With `--midi` it also has `midi_file`, `midi_notes`,
    `midi_match_pct`, `midi_seq_pct` and `midi_first_diff`.
  - `batch-summary.md`: status and format counts, then **problems by signature**. Messages are
    grouped once offsets, numbers, quoted text and hex dumps are blanked out. Each group shows the
    number of files it affects, so you can see which parser fix helps the most files. After that
    comes the list of files that need attention. A shorter version is printed at the end of the
    run (`--top N` rows per table).
  - `.batch-state.jsonl`: resume state.
- **Status:**
  - `fail`: no usable MusicXML. The cause is an error, a timeout, not being a PC file, or the
    parser giving up before reading a single note.
  - `warn (music lost)`: the parser stopped early or skipped measure blocks.
  - `warn`: any other parser warning, such as an unknown glyph or a shortened overlapping note.
  - `ok`: no warnings except the "format version differs from 0x29" notice that every 2.x file
    gets.
- **Resumable.** A second run reuses a file's result when the input file (size and mtime), its
  MIDI file, the converter sources (`src/pc`, `src/model`, `src/musicxml`, `tools/batch`) and the
  output file are all unchanged. So after a parser fix, only a plain rerun is needed. A run that
  was interrupted picks up where it stopped. `--force` redoes everything.
- **`--midi DIR`**: when Personal Composer's own MIDI export of a file exists in DIR, the batch
  runs the note comparison from `npm run compare` and records the per-measure match % and the
  pitch-sequence %. Names are matched case-insensitively, the same sub-folder first, then a
  unique file name anywhere in DIR.
- Other options: `--jobs N` (default min(4, CPUs)), `--tol Q` (onset tolerance of the MIDI check),
  `-v` (print every file that isn't ok as it finishes), `-q` (no progress lines).

## Developing

```bash
npm install
npm run dev      # local dev server
npm test         # parser tests against the sample files in test/fixtures
npm run build    # production build in dist/
```

`node tools/render-check.mjs dist-test` renders generated MusicXML with Verovio in Node to catch
layout errors.

`npm run compare` scores the parser on old Personal Composer 2.x files (`testdata/oldformat/`)
against the MIDI that Personal Composer itself exported, and checks the structure (pickups,
repeats, endings, keys, chord symbols, texts) against a hand transcription of PC's printout.
`npm run render` turns the results into PDFs for comparing by eye with `testdata/oldformat/pdf/`.
See [tools/compare/README.md](tools/compare/README.md).

## Publishing on GitHub Pages

The repository includes a GitHub Actions workflow (`.github/workflows/deploy.yml`) that builds the
site and publishes it to GitHub Pages on every push to `main`.

1. Create a GitHub repository and push this code to its `main` branch.
2. In the repository settings open **Pages** and set **Source** to **GitHub Actions**.
3. Push (or re-run the workflow). The site appears at `https://<user>.github.io/<repo>/`.

The build sets the base path from the repository name automatically.

## How it works

- `src/pc/parsePc.ts` reads the undocumented Personal Composer binary format. The layout was
  reverse engineered from sample files; the findings are written up in
  [docs/pc-format.md](docs/pc-format.md).
- `src/dorico/parseDorico.ts` unzips a `.dorico` project and decodes the `score.dtn` property tree
  (`src/dorico/dtn.ts`), then re-notates the note events (Dorico stores notes as start/duration
  pairs, not as notated values). This importer is newer and less tested than the `.pc` one.
- `src/model/` holds a small MusicXML-like score model and the transposition logic
  (`pitch.ts`, `transpose.ts`), including enharmonic simplification when a key change would leave
  the 7-sharps/7-flats range. `instruments.ts` carries the instrument table — each entry's
  transposition, usual clef, playing range and the patterns used to recognize its name.
- `src/musicxml/writeMusicXml.ts` serializes the model as MusicXML 3.1, which is what you download
  and also what is handed to [Verovio](https://www.verovio.org/) for engraving.
- `src/render/` renders pages with Verovio (WebAssembly) and turns the SVG pages into a PDF with
  jsPDF and svg2pdf.js.

## Known limitations

- Slurs that cross measures are matched heuristically; hairpins always span the measure they
  start in. Layout (system breaks, spacing) is Verovio's, not the original file's.
- Repeats, endings, segno/coda signs and a few music-font symbols are mapped from what was found
  in the sample files; unusual markings may be dropped (the app lists what it skipped).
- Only Personal Composer version 3 files (format byte 0x29) are fully supported. Older files load
  with a warning and may be incomplete.
- Re-notating a part replaces its clef throughout, so clef changes that suited the old instrument
  (a cello's tenor-clef passage, say) are dropped. Multi-measure rests are also spelled out once the
  parts of a score end up in different keys, because Verovio otherwise leaves the key signature off
  those systems.
- Dorico import handles notes, rests, ties, lyrics, dynamics, hairpins, clefs, key and time
  signatures, tempo text and fermatas. Slurs, tuplets other than triplets, grace notes and
  chord symbols are not imported yet.

## Test files

`test/fixtures` contains a few small `.pc` part files and one `.dorico` file used only to test the
parsers.
