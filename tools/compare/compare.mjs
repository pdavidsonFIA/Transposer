#!/usr/bin/env node
// Regression harness: Personal Composer .pc -> (Transposer parser) -> MusicXML, compared against
// the MIDI that Personal Composer 2.0.5.2 itself exported (ground truth for notes and timing) and
// against Audiveris OMR of PC's own printout (secondary reference: pickup length, measure count, keys).
//
//   npm run compare                      # summary table for every sample
//   npm run compare -- ROLL1 -v          # plus per-measure diffs on stdout
//   npm run compare -- --source baseline # score the frozen 2026-12-28 Transposer output instead
//   npm run compare -- --source omr      # score the OMR (sanity check of the harness itself)
//
// See tools/compare/README.md.
import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMidi } from './midi.mjs';
import { readMusicXml } from './musicxml.mjs';
import { lcsLength, midiTimeline, matchMeasure, pitchName } from './match.mjs';
import { checkStructure, readStructure } from './structure.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');

// ---- args
const argv = process.argv.slice(2);
const opt = { source: 'parser', verbose: false, tol: 0.02, data: join(root, 'testdata', 'oldformat'), out: join(here, 'out'), json: null, names: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const val = () => (a.includes('=') ? a.slice(a.indexOf('=') + 1) : argv[++i]);
  if (a === '-v' || a === '--verbose') opt.verbose = true;
  else if (a.startsWith('--source')) opt.source = val();
  else if (a.startsWith('--tol')) opt.tol = Number(val());
  else if (a.startsWith('--data')) opt.data = val();
  else if (a.startsWith('--out')) opt.out = val();
  else if (a.startsWith('--json')) opt.json = val();
  else if (a === '-h' || a === '--help') {
    console.log('usage: npm run compare -- [NAME...] [-v] [--source parser|baseline|omr] [--tol Q] [--data DIR] [--out DIR] [--json FILE]');
    process.exit(0);
  } else opt.names.push(a.toUpperCase());
}
if (!['parser', 'baseline', 'omr'].includes(opt.source)) {
  console.error(`unknown --source ${opt.source}`);
  process.exit(2);
}

// ---- locate samples (case-insensitive by stem)
const listDir = (d) => (existsSync(d) ? readdirSync(d) : []);
const findFile = (sub, stem, exts) => {
  const f = listDir(join(opt.data, sub)).find((n) => {
    const dot = n.lastIndexOf('.');
    return n.slice(0, dot).toUpperCase() === stem && exts.includes(n.slice(dot + 1).toLowerCase());
  });
  return f ? join(opt.data, sub, f) : null;
};
let stems = listDir(join(opt.data, 'pc'))
  .filter((n) => /\.pc$/i.test(n))
  .map((n) => n.replace(/\.pc$/i, '').toUpperCase())
  .sort();
if (opt.names.length) stems = stems.filter((s) => opt.names.includes(s));
if (!stems.length) {
  console.error(`no samples found in ${join(opt.data, 'pc')}`);
  process.exit(2);
}

// ---- load the TypeScript parser through Vite's module runner (no build step)
let convertPc = null;
if (opt.source === 'parser') {
  const { runnerImport } = await import('vite');
  ({ convertPc } = (await runnerImport(join(here, 'pipeline.ts'), { root, configFile: false, logLevel: 'silent' })).module);
}

mkdirSync(opt.out, { recursive: true });
const fmtQ = (q) => (Math.round(q * 1000) / 1000).toString();
const pickupOf = (doc) => {
  const m = doc?.measures[0];
  return m && m.lengthQ < m.nominalQ - 1e-6 ? m.lengthQ : 0;
};

/** Length of the first measure in quarters, from byte 1 of the first STIK record (16ths); null if absent. */
function stikFirstLengthQ(b) {
  for (let i = 0x180; i + 12 < b.length; i++) {
    if (b[i] === 0x53 && b[i + 1] === 0x54 && b[i + 2] === 0x49 && b[i + 3] === 0x4b) {
      const len16 = b[i + 9];
      return b[i + 8] === 0 && len16 > 0 ? len16 / 4 : null;
    }
  }
  return null;
}

/** Per-measure comparison: the MIDI timeline is cut at the candidate's own barlines. */
function score(tl, doc) {
  const cand = doc.notes.filter((n) => !n.grace && !n.tieCont);
  // Measure windows on the MIDI timeline. A candidate that writes the pickup as a full bar, or
  // shorter than PC stored it (TRUMPET1: printed eighth, stored quarter), is still given the
  // stored pickup-length window, so one pickup difference does not shift every later bar.
  const win = [];
  let start = 0;
  doc.measures.forEach((m, i) => {
    const len = i === 0 && tl.pickupQ > 0 && (m.lengthQ > tl.pickupQ + 1e-6 || m.lengthQ < m.nominalQ - 1e-6) ? tl.pickupQ : m.lengthQ;
    win.push({ startQ: start, lengthQ: len });
    start += len;
  });
  const lastLen = doc.measures.at(-1)?.nominalQ || tl.fullQ;
  const winOf = (q) => {
    if (!win.length || q >= start - opt.tol) return win.length + Math.max(0, Math.floor((q - start + opt.tol) / lastLen));
    let i = win.length - 1;
    while (i > 0 && win[i].startQ > q + opt.tol) i--;
    return i;
  };
  const midiIn = new Map();
  for (const n of tl.notes) {
    const i = winOf(n.q);
    const w = win[i] ?? { startQ: start + (i - win.length) * lastLen };
    if (!midiIn.has(i)) midiIn.set(i, []);
    midiIn.get(i).push({ ...n, rel: n.q - w.startQ });
  }
  const nMeas = Math.max(doc.measures.length, ...[...midiIn.keys()].map((k) => k + 1));
  const per = [];
  const tot = { matched: 0, wrongPitch: 0, missing: 0, extra: 0 };
  let firstDiff = null;
  for (let i = 0; i < nMeas; i++) {
    const ref = midiIn.get(i) ?? [];
    const cn = cand.filter((n) => n.measure === i);
    const { res, shift } = matchMeasure(ref, cn, opt.tol, i === 0);
    per.push({ i, m: doc.measures[i], win: win[i], ref: ref.length, cand: cn.length, shift, matched: res.matched, missing: res.missing, extra: res.extra, wrong: res.wrongPitch });
    if (firstDiff == null && (res.missing.length || res.extra.length || res.wrongPitch.length)) firstDiff = i + 1;
    tot.matched += res.matched;
    tot.wrongPitch += res.wrongPitch.length;
    tot.missing += res.missing.length;
    tot.extra += res.extra.length;
  }
  const order = (a, b) => a.k - b.k || a.rel - b.rel || a.pitch - b.pitch;
  const refSeq = [...midiIn.entries()].flatMap(([k, ns]) => ns.map((n) => ({ ...n, k }))).sort(order);
  const candSeq = cand.map((n) => ({ ...n, k: n.measure })).sort(order);
  const seq = lcsLength(refSeq.map((n) => n.pitch), candSeq.map((n) => n.pitch));
  const offBars = doc.measures.filter((m, i) => i > 0 && i < doc.measures.length - 1 && Math.abs(m.lengthQ - m.nominalQ) > 1e-6).length;
  return {
    per,
    summary: {
      notesAll: doc.notes.filter((n) => !n.grace).length,
      notes: cand.length,
      grace: doc.notes.filter((n) => n.grace).length,
      tieCont: doc.notes.filter((n) => n.tieCont && !n.grace).length,
      ...tot,
      seq,
      firstDiff,
      measures: doc.measures.length,
      pickup: pickupOf(doc),
      offBars,
      keys: doc.keys.map((k) => k.fifths),
      times: doc.times.map((t) => `${t.beats}/${t.beatType}`),
    },
  };
}

function measureReport(per) {
  const lines = [];
  for (const p of per) {
    const len = p.m ? `${fmtQ(p.m.lengthQ)}/${fmtQ(p.m.nominalQ)}` : 'absent';
    const tag = `m${String(p.i + 1).padStart(3)} (#${p.m?.number ?? '-'}) len=${len} @${p.win ? fmtQ(p.win.startQ) : '-'}q`;
    const shift = p.shift ? ` (pickup aligned by ${fmtQ(p.shift)}q)` : '';
    if (!p.missing.length && !p.extra.length && !p.wrong.length) {
      lines.push(`${tag}  ok ${p.ref}${shift}`);
      continue;
    }
    lines.push(`${tag}  midi=${p.ref} out=${p.cand} matched=${p.matched}${shift}`);
    if (p.missing.length) lines.push(`      missing: ${p.missing.map((n) => `${pitchName(n.pitch)}@${fmtQ(n.q)}`).join(' ')}`);
    if (p.extra.length) lines.push(`      extra:   ${p.extra.map((n) => `${pitchName(n.pitch)}@${fmtQ(n.q)}`).join(' ')}`);
    if (p.wrong.length) lines.push(`      pitch:   ${p.wrong.map((w) => `${pitchName(w.ref.pitch)}->${pitchName(w.cand.pitch)}@${fmtQ(w.ref.q)}`).join(' ')}`);
  }
  return lines;
}

// ---- run
const rows = [];
for (const stem of stems) {
  const pcPath = findFile('pc', stem, ['pc']);
  const midPath = findFile('midi', stem, ['mid', 'midi']);
  const omrPath = findFile('omr', stem, ['musicxml', 'xml']);
  const basePath = findFile('xml_baseline', stem, ['musicxml', 'xml']);
  const pcBytes = new Uint8Array(readFileSync(pcPath));
  const row = { file: stem, fmt: pcBytes.length > 0x1b ? pcBytes[0x1b] : null, midi: null, warnings: [], error: null };
  if (!midPath) {
    row.error = 'no MIDI ground truth';
    rows.push(row);
    continue;
  }
  const midi = readMidi(new Uint8Array(readFileSync(midPath)));
  row.midi = midi.notes.length;

  let xml = null;
  if (opt.source === 'parser') {
    const r = convertPc(pcBytes, basename(pcPath));
    row.warnings = r.warnings;
    row.error = r.error;
    xml = r.xml;
    if (xml) writeFileSync(join(opt.out, `${stem}.musicxml`), xml);
  } else if (opt.source === 'baseline') {
    xml = basePath ? readFileSync(basePath, 'utf8') : null;
    if (!xml) row.error = 'no baseline xml';
  } else {
    xml = omrPath ? readFileSync(omrPath, 'utf8') : null;
    if (!xml) row.error = 'no OMR xml';
  }
  const doc = xml ? readMusicXml(xml) : null;
  const omr = omrPath ? readMusicXml(readFileSync(omrPath, 'utf8')) : null;
  // Structure vs PC's printout (hand-transcribed expected/<NAME>.json): repeats, endings, keys,
  // chords, texts. Checked for whatever source is being scored.
  const expPath = findFile('expected', stem, ['json']);
  let structChecks = null;
  if (xml && expPath) {
    structChecks = checkStructure(readStructure(xml), JSON.parse(readFileSync(expPath, 'utf8')));
    row.struct = { pass: structChecks.filter((c) => c.ok).length, total: structChecks.length, failed: structChecks.filter((c) => !c.ok).map((c) => c.name) };
  }

  // Pickup length used to cut the MIDI. PC's MIDI export follows the length stored in the first
  // STIK record (byte 1, in 16ths), which can differ from what is printed: TRUMPET1 prints an
  // eighth-note pickup but stores (and exports) a quarter. Use that; fall back to the OMR of PC's
  // printout, then to the candidate. A full-length first STIK record (SONNY1) means the pickup is
  // padded into a whole bar; the OMR then gives the pickup length to shift the padded MIDI by.
  const stikPickup = stikFirstLengthQ(pcBytes);
  const sig0 = midi.timeSigs.find((t) => t.q <= 1e-9) ?? { num: 4, den: 4 };
  const fullQ = (sig0.num * 4) / sig0.den;
  const pickupQ = stikPickup != null && stikPickup < fullQ - 1e-6 ? stikPickup : (omr ? pickupOf(omr) : pickupOf(doc));
  const tl = midiTimeline(midi, pickupQ, opt.tol);
  row.notatedPickup = omr ? pickupOf(omr) : null;
  row.midiBars = tl.bars.length;
  row.pickup = tl.pickupQ;
  row.midiPadded = tl.padded;

  let detail = null;
  if (doc) {
    detail = score(tl, doc);
    Object.assign(row, detail.summary);
  } else {
    Object.assign(row, { notesAll: 0, notes: 0, matched: 0, wrongPitch: 0, missing: row.midi, extra: 0, seq: 0, measures: 0, offBars: 0 });
  }
  if (omr) {
    const o = score(tl, omr);
    row.omrMeasures = o.summary.measures;
    row.omrKeys = o.summary.keys;
    row.omrMatch = o.summary.matched;
    row.omrSeq = o.summary.seq;
  }

  const L = [];
  L.push(`# ${stem}  source=${opt.source}  tol=${opt.tol}q`);
  L.push(`pc:   ${basename(pcPath)}, format byte 0x${(row.fmt ?? 0).toString(16).padStart(2, '0')}`);
  L.push(`midi: ${basename(midPath)}, ${midi.notes.length} note-ons, ch ${[...new Set(midi.notes.map((n) => n.channel + 1))].join(',')}, division ${midi.division}, timesigs ${midi.timeSigs.map((t) => `${t.num}/${t.den}@${fmtQ(t.q)}`).join(' ') || 'none'}`);
  L.push(`      pickup ${fmtQ(tl.pickupQ)}q (${tl.pickupQ ? (tl.padded ? `padded in MIDI, shifted back ${fmtQ(tl.shift)}q` : 'unpadded in MIDI') : 'none'}), tuplet drift absorbed ${fmtQ(tl.drift)}q, ${tl.bars.length} bars`);
  if (omr) L.push(`omr:  ${row.omrMeasures} measures, keys ${row.omrKeys.join(',') || '-'}, per-measure match ${row.omrMatch}/${row.midi}`);
  if (row.error) L.push(`ERROR: ${row.error}`);
  for (const w of row.warnings) L.push(`parser warning: ${w}`);
  if (structChecks) {
    L.push(`structure vs printout (expected/${basename(expPath)}): ${row.struct.pass}/${row.struct.total} checks pass`);
    for (const c of structChecks) L.push(`  ${c.ok ? 'ok  ' : 'DIFF'} ${c.name.padEnd(9)} ${c.detail}`);
  }
  if (detail) {
    const s = detail.summary;
    L.push(`out:  ${s.notesAll} notes (${s.tieCont} tie continuations, ${s.grace} grace notes excluded) in ${s.measures} measures; pickup ${fmtQ(s.pickup)}q; keys ${s.keys.join(',') || '-'}; times ${s.times.join(',') || '-'}; inner bars with off-nominal length: ${s.offBars}`);
    L.push(`vs MIDI (per measure): matched ${s.matched}/${row.midi}, wrong pitch ${s.wrongPitch}, missing ${s.missing}, extra ${s.extra}; pitch-sequence LCS ${s.seq}/${row.midi}; first differing measure ${s.firstDiff ?? 'none'}`);
    L.push('');
    L.push(...measureReport(detail.per));
  }
  writeFileSync(join(opt.out, `${stem}.report.txt`), L.join('\n') + '\n');
  if (opt.verbose) console.log(L.join('\n') + '\n');
  rows.push(row);
}

// ---- summary table
const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : '-');
const header = ['FILE', 'FMT', 'MIDI', 'OUT', 'MATCH', 'MATCH%', 'PITCH', 'MISS', 'EXTRA', 'SEQ%', '1ST-DIFF', 'MEAS', 'OMR-MEAS', 'OMR%', 'OMR-SEQ%', 'STRUCT', 'WARN', 'FIRST PARSER PROBLEM / STRUCTURE DIFFS'];
const table = rows.map((r) => [
  r.file,
  r.fmt == null ? '-' : `0x${r.fmt.toString(16).padStart(2, '0')}`,
  r.midi ?? '-',
  r.notesAll ?? '-',
  r.matched ?? '-',
  pct(r.matched ?? 0, r.midi),
  r.wrongPitch ?? '-',
  r.missing ?? '-',
  r.extra ?? '-',
  pct(r.seq ?? 0, r.midi),
  r.firstDiff == null ? (r.notesAll ? '-' : 'm1') : `m${r.firstDiff}`,
  r.measures ?? '-',
  r.omrMeasures ?? '-',
  r.omrMatch == null ? '-' : pct(r.omrMatch, r.midi),
  r.omrSeq == null ? '-' : pct(r.omrSeq, r.midi),
  r.struct ? `${r.struct.pass}/${r.struct.total}` : '-',
  r.warnings.length,
  (r.error ?? r.warnings.find((w) => /Failed|stopped|bracket|not a multiple/i.test(w)) ?? (r.struct?.failed.length ? `differs: ${r.struct.failed.join(', ')}` : '')).slice(0, 60),
]);
const widths = header.map((h, i) => Math.max(h.length, ...table.map((t) => String(t[i]).length)));
const fmtRow = (cells) => cells.map((c, i) => (i === 0 || i === header.length - 1 ? String(c).padEnd(widths[i]) : String(c).padStart(widths[i]))).join('  ').trimEnd();
console.log(`source=${opt.source}  tol=${opt.tol}q  data=${opt.data}`);
console.log(fmtRow(header));
console.log(widths.map((w) => '-'.repeat(w)).join('  '));
for (const t of table) console.log(fmtRow(t));
const tot = rows.reduce((a, r) => ({ midi: a.midi + (r.midi ?? 0), m: a.m + (r.matched ?? 0) }), { midi: 0, m: 0 });
console.log(`TOTAL matched ${tot.m}/${tot.midi} (${pct(tot.m, tot.midi)}).  Per-file reports: ${opt.out}/<FILE>.report.txt`);

const summaryJson = rows.map((r) => r);
writeFileSync(join(opt.out, `summary-${opt.source}.json`), JSON.stringify(summaryJson, null, 2) + '\n');
if (opt.json) writeFileSync(opt.json, JSON.stringify(summaryJson, null, 2) + '\n');
