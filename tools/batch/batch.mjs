#!/usr/bin/env node
// Batch converter: every .pc/.PC under a folder -> MusicXML, mirroring the folder structure, with
// a per-file report (CSV) and a summary grouped by problem signature (Markdown, also printed).
//
//   npm run batch -- <input dir> <output dir> [--midi DIR] [--force] [--jobs N] [--timeout S] [-v]
//
// See "Converting a whole library" in README.md.
import { Worker } from 'node:worker_threads';
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, existsSync, statSync, renameSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
import {
  walkPc, assignOutputs, indexMidi, classify, converterFingerprint, toCsv, summaryMarkdown,
  formatLabel, versionLabel, isInfo, losesMusic,
} from './lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const STATE = '.batch-state.jsonl';
const CSV = 'batch-report.csv';
const SUMMARY = 'batch-summary.md';

const USAGE = `usage: npm run batch -- <input dir> <output dir> [options]

Converts every .pc/.PC file under <input dir> (recursively) to <output dir>/<same path>/<name>.musicxml
and writes ${CSV}, ${SUMMARY} and ${STATE} into <output dir>.

options:
  --midi DIR     also compare against Personal Composer's own MIDI exports in DIR
                 (matched by file name, case-insensitive; same sub-folder preferred)
  --force        reconvert everything (default: reuse results whose input, MIDI and
                 converter version are unchanged)
  --jobs N       parallel workers (default ${Math.min(4, availableParallelism())})
  --timeout S    seconds per file before it is killed and reported as failed (default 60)
  --tol Q        onset tolerance for the MIDI check, in quarter notes (default 0.02)
  --top N        rows per table in the printed summary (default 15; the file has all)
  -v, --verbose  print every file that is not ok as it finishes
  -q, --quiet    no progress lines`;

// ---- args
const argv = process.argv.slice(2);
const opt = { force: false, midi: null, jobs: Math.min(4, availableParallelism()), timeout: 60, tol: 0.02, top: 15, verbose: false, quiet: false, pos: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => {
    const v = a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i];
    if (v == null) die(`${a} needs a value`);
    return v;
  };
  if (a === '-h' || a === '--help') {
    console.log(USAGE);
    process.exit(0);
  } else if (a === '--force' || a === '-f') opt.force = true;
  else if (a === '-v' || a === '--verbose') opt.verbose = true;
  else if (a === '-q' || a === '--quiet') opt.quiet = true;
  else if (a.startsWith('--midi')) opt.midi = resolve(val());
  else if (a.startsWith('--jobs') || a === '-j') opt.jobs = Math.max(1, parseInt(val(), 10) || 1);
  else if (a.startsWith('--timeout')) opt.timeout = Number(val());
  else if (a.startsWith('--tol')) opt.tol = Number(val());
  else if (a.startsWith('--top')) opt.top = Math.max(1, parseInt(val(), 10) || 15);
  else if (a.startsWith('-') && a.length > 1) die(`unknown option ${a}`);
  else opt.pos.push(a);
}
function die(msg) {
  console.error(`batch: ${msg}\n\n${USAGE}`);
  process.exit(2);
}
if (opt.pos.length !== 2) die('need <input dir> and <output dir>');
const [maj, min] = process.versions.node.split('.').map(Number);
if (maj < 20 || (maj === 20 && min < 19)) {
  console.error(`batch: Node ${process.versions.node} is too old for Vite 8 (needs >= 20.19). On losdiablos: export PATH=$HOME/.local/opt/node22/bin:$PATH`);
  process.exit(2);
}
const input = resolve(opt.pos[0]);
const output = resolve(opt.pos[1]);
if (!existsSync(input) || !statSync(input).isDirectory()) die(`input is not a directory: ${input}`);
if (opt.midi && (!existsSync(opt.midi) || !statSync(opt.midi).isDirectory())) die(`--midi is not a directory: ${opt.midi}`);
mkdirSync(output, { recursive: true });

const t0 = Date.now();
const log = (s) => opt.quiet || process.stderr.write(s + '\n');

// ---- inventory
const fingerprint = converterFingerprint(root, `tol=${opt.tol}`);
const files = assignOutputs(walkPc(input, new Set([output])));
const midiIndex = opt.midi ? indexMidi(opt.midi) : null;
log(`batch: ${files.length} .pc files under ${input}${midiIndex ? `, ${midiIndex.size} MIDI files under ${opt.midi}` : ''}; converter ${fingerprint}`);

const statePath = join(output, STATE);
const state = new Map();
if (existsSync(statePath) && !opt.force) {
  for (const line of readFileSync(statePath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      state.set(e.path, e);
    } catch {
      /* torn last line after a crash: ignore */
    }
  }
}

const rows = [];
const todo = [];
for (const f of files) {
  if (f.walkError) {
    rows.push(makeRow(f, { error: `cannot read folder: ${f.walkError}` }));
    continue;
  }
  let st;
  try {
    st = statSync(f.abs);
  } catch (e) {
    rows.push(makeRow(f, { error: `cannot stat file: ${e.message}` }));
    continue;
  }
  f.size = st.size;
  f.mtimeMs = Math.round(st.mtimeMs);
  f.midiPath = midiIndex ? midiIndex.find(f.dir, f.stem) : null;
  f.midiKey = f.midiPath ? `${f.midiPath}@${Math.round(statSync(f.midiPath).mtimeMs)}` : null;
  const prev = state.get(f.rel);
  const outAbs = join(output, f.out);
  if (
    prev && prev.size === f.size && prev.mtimeMs === f.mtimeMs && prev.fp === fingerprint && prev.midiKey === f.midiKey &&
    prev.out === f.out && (prev.row.status === 'fail' || existsSync(outAbs))
  ) {
    rows.push({ ...prev.row, reused: 'yes' });
  } else todo.push(f);
}
// Rewrite the state with only the files that still exist; new results are appended as they come.
writeFileSync(statePath, rows.filter((r) => r.reused).map((r) => JSON.stringify(state.get(r.path))).join('\n') + (rows.some((r) => r.reused) ? '\n' : ''));
const reused = rows.filter((r) => r.reused).length;
if (reused) log(`batch: reusing ${reused} up-to-date results (--force to redo), converting ${todo.length}`);

function makeRow(f, r) {
  const warningList = [...(r.warnings ?? [])];
  if (f.nameRecoded) warningList.push('Batch note: file or folder name is not UTF-8; read as Windows-1252.');
  if (f.out && f.out !== `${f.dir ? `${f.dir}/` : ''}${f.stem}.musicxml`) warningList.push(`Batch note: output renamed to ${f.out.split('/').pop()} to avoid a name clash.`);
  let error = r.error ?? null;
  const lostAt = warningList.findIndex(losesMusic);
  if (!error && r.stats && r.stats.notes === 0) {
    // Nothing usable came out: if the parser gave up on the music, count the file as failed
    // (grouped under that parser message), else flag the empty output.
    if (lostAt >= 0) error = warningList.splice(lostAt, 1)[0];
    else warningList.push('Batch: the output has no notes.');
  }
  const c = classify(warningList, error);
  const midi = r.midi ?? null;
  if (midi?.error) warningList.push(`Batch note: ${midi.error}`);
  const fb = r.formatByte;
  return {
    path: f.rel,
    ...c,
    format: formatLabel(fb),
    version: versionLabel(fb),
    title: r.stats?.title ?? '',
    parts: r.stats?.parts ?? null,
    staves: r.stats?.staves ?? null,
    measures: r.stats?.measures ?? null,
    notes: r.stats?.notes ?? null,
    warningList,
    error,
    midi_file: f.midiPath && opt.midi ? relative(opt.midi, f.midiPath) : '',
    midi_notes: midi && !midi.error ? midi.midiNotes : null,
    midi_matched: midi && !midi.error ? midi.matched : null,
    midi_seq: midi && !midi.error ? midi.seq : null,
    midi_match_pct: midi && !midi.error ? midi.matchPct : null,
    midi_seq_pct: midi && !midi.error ? midi.seqPct : null,
    midi_first_diff: midi && !midi.error ? (midi.firstDiff ?? '') : '',
    output: r.xml ? f.out : '',
    ms: r.ms ?? null,
    reused: '',
  };
}

function record(f, r) {
  if (r.xml) {
    const outAbs = join(output, f.out);
    try {
      mkdirSync(dirname(outAbs), { recursive: true });
      const tmp = `${outAbs}.tmp-${process.pid}`;
      writeFileSync(tmp, r.xml);
      renameSync(tmp, outAbs);
    } catch (e) {
      r = { ...r, xml: null, error: `cannot write output: ${e.message}` };
    }
  }
  const row = makeRow(f, r);
  rows.push(row);
  appendFileSync(statePath, JSON.stringify({ path: f.rel, size: f.size, mtimeMs: f.mtimeMs, fp: fingerprint, midiKey: f.midiKey, out: f.out, row }) + '\n');
  if (opt.verbose && row.severity > 0) log(`  ${row.status.padEnd(4)} ${f.rel}: ${row.error ?? row.warningList.find((w) => !isInfo(w)) ?? ''}`);
  progress();
}

let done = 0;
let lastProgress = 0;
function progress(final = false) {
  done++;
  const now = Date.now();
  if (opt.quiet || (!final && now - lastProgress < 2000 && done !== todo.length)) return;
  lastProgress = now;
  const c = (s) => rows.filter((r) => !r.reused && r.status === s).length;
  log(`batch: ${done}/${todo.length} converted (ok ${c('ok')}, warn ${c('warn')}, fail ${c('fail')})`);
}

// ---- worker pool
async function runPool() {
  if (!todo.length) return;
  const queue = [...todo];
  let nextId = 0;
  const nWorkers = Math.min(opt.jobs, queue.length);
  const startWorker = () =>
    new Promise((resolveDone) => {
      let current = null;
      let timer = null;
      let w = null;
      const spawn = () => {
        const me = new Worker(join(here, 'worker.mjs'), { workerData: { root, tol: opt.tol }, resourceLimits: { maxOldGenerationSizeMb: 1536 } });
        w = me;
        me.on('message', (m) => {
          if (m.ready) {
            me.__ready = true;
            return next();
          }
          if (!current || m.id !== current.id) return;
          clearTimeout(timer);
          const f = current.f;
          current = null;
          record(f, m);
          next();
        });
        me.on('error', (e) => {
          clearTimeout(timer);
          if (!me.__ready) {
            // The converter could not even be loaded (wrong Node version, missing node_modules ...).
            console.error(`batch: cannot start the converter: ${e?.stack ?? e}`);
            process.exit(1);
          }
          if (current) {
            const f = current.f;
            current = null;
            record(f, { error: `converter crashed: ${e?.code ?? ''} ${e?.message ?? e}`.trim(), formatByte: readFormatByte(f) });
          }
        });
        me.on('exit', () => {
          if (me.__retired) return;
          clearTimeout(timer);
          // Died after an error (e.g. out of memory): carry on with a fresh worker.
          if (queue.length) spawn();
          else resolveDone();
        });
      };
      const next = () => {
        const f = queue.shift();
        if (!f) {
          w.__retired = true;
          w.terminate().then(() => resolveDone());
          return;
        }
        let bytes;
        let midiBytes = null;
        try {
          bytes = readFileSync(f.abs);
          if (f.midiPath) midiBytes = readFileSync(f.midiPath);
        } catch (e) {
          record(f, { error: `cannot read file: ${e.message}` });
          return next();
        }
        current = { id: nextId++, f };
        timer = setTimeout(() => {
          const cf = current.f;
          current = null;
          record(cf, { error: `timed out after ${opt.timeout}s`, formatByte: bytes.length > 0x1b ? bytes[0x1b] : -1 });
          w.__retired = true;
          w.terminate().then(() => {
            if (queue.length) {
              spawn();
            } else resolveDone();
          });
        }, opt.timeout * 1000);
        const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const mb = midiBytes ? midiBytes.buffer.slice(midiBytes.byteOffset, midiBytes.byteOffset + midiBytes.byteLength) : null;
        w.postMessage({ id: current.id, name: f.rel.split('/').pop(), bytes: ab, midiBytes: mb }, [ab, ...(mb ? [mb] : [])]);
      };
      spawn();
    });
  await Promise.all(Array.from({ length: nWorkers }, startWorker));
}

function readFormatByte(f) {
  try {
    const b = readFileSync(f.abs);
    return b.length > 0x1b ? b[0x1b] : -1;
  } catch {
    return -1;
  }
}

await runPool();

// ---- reports
const meta = {
  input,
  output,
  midiDir: opt.midi,
  fingerprint,
  date: new Date().toISOString().slice(0, 16).replace('T', ' '),
  converted: rows.filter((r) => !r.reused).length,
  reused,
  seconds: ((Date.now() - t0) / 1000).toFixed(1),
};
writeFileSync(join(output, CSV), toCsv(rows));
writeFileSync(join(output, SUMMARY), summaryMarkdown(rows, meta, { full: true }));
console.log(summaryMarkdown(rows, meta, { top: opt.top }));
console.log(`Reports: ${join(output, CSV)}, ${join(output, SUMMARY)}`);
