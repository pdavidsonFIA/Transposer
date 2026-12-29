// Helpers for the batch converter (tools/batch/batch.mjs): directory walk with byte-safe file
// names, output naming, warning classification, failure signatures, CSV and Markdown reports.
import { readdirSync, statSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

// ---- file names --------------------------------------------------------------------------------

const utf8 = new TextDecoder('utf-8', { fatal: true });
const latin1 = new TextDecoder('latin1');

/**
 * Display/output form of a raw directory entry name. Linux hands back bytes; names copied from
 * old DOS/Windows media are sometimes not UTF-8 (e.g. "M\xdcLLER.PC" in Latin-1). Those are read
 * as Windows-1252 so the output name and the report stay readable, and the raw bytes are still
 * used to open the file.
 */
export function decodeName(buf) {
  try {
    return { name: utf8.decode(buf).normalize('NFC'), lossy: false };
  } catch {
    return { name: latin1.decode(buf), lossy: true };
  }
}

export const isPcName = (name) => /\.pc$/i.test(name);

/**
 * Recursively list .pc/.PC files under `root` (string). Returns entries sorted by display path:
 *   { abs: Buffer (raw path, for fs calls), rel: string (display path, '/'-separated),
 *     dir: string (display dir), stem: string, nameRecoded: boolean }
 * Directory symlinks are not followed (no loops); `skip` is a set of absolute display dirs to skip
 * (the output dir when it sits inside the input dir).
 */
export function walkPc(root, skip = new Set()) {
  const out = [];
  const rootBuf = Buffer.from(root);
  const visit = (absBuf, relParts, recoded) => {
    let ents;
    try {
      ents = readdirSync(absBuf, { withFileTypes: true, encoding: 'buffer' });
    } catch (e) {
      out.push({ abs: absBuf, rel: relParts.join('/') || '.', dir: relParts.join('/'), stem: '', nameRecoded: recoded, walkError: e.message });
      return;
    }
    for (const d of ents) {
      const nameBuf = Buffer.isBuffer(d.name) ? d.name : Buffer.from(d.name);
      const { name, lossy } = decodeName(nameBuf);
      const absChild = Buffer.concat([absBuf, Buffer.from('/'), nameBuf]);
      if (d.isDirectory()) {
        if (name.startsWith('.')) continue;
        if (skip.has(absChild.toString())) continue;
        visit(absChild, [...relParts, name], recoded || lossy);
      } else if ((d.isFile() || d.isSymbolicLink()) && isPcName(name)) {
        if (d.isSymbolicLink()) {
          try {
            if (!statSync(absChild).isFile()) continue;
          } catch {
            continue;
          }
        }
        out.push({ abs: absChild, rel: [...relParts, name].join('/'), dir: relParts.join('/'), stem: name.replace(/\.pc$/i, ''), nameRecoded: recoded || lossy });
      }
    }
  };
  visit(rootBuf, [], false);
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

/**
 * Output path (relative, display form) for every input: <dir>/<stem>.musicxml. Two inputs that
 * would collide (FOO.PC and foo.pc in one folder, or names that only differ on a case-insensitive
 * disk) get " (2)", " (3)" ... in input order, so nothing is overwritten.
 */
export function assignOutputs(files) {
  const taken = new Set();
  for (const f of files) {
    if (f.walkError) continue;
    const base = (f.dir ? `${f.dir}/` : '') + f.stem;
    let rel = `${base}.musicxml`;
    for (let n = 2; taken.has(rel.toLowerCase()); n++) rel = `${base} (${n}).musicxml`;
    taken.add(rel.toLowerCase());
    f.out = rel;
  }
  return files;
}

// ---- MIDI lookup ----------------------------------------------------------------------------------

/** Index of PC MIDI exports under `root`: by "<dir>/<STEM>" and by "<STEM>" (both upper-cased). */
export function indexMidi(root) {
  const byPath = new Map();
  const byStem = new Map();
  const visit = (abs, rel) => {
    let ents;
    try {
      ents = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of ents) {
      const a = join(abs, d.name);
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) visit(a, r);
      else if (/\.midi?$/i.test(d.name)) {
        const stem = d.name.replace(/\.midi?$/i, '').toUpperCase();
        byPath.set(((rel ? `${rel}/` : '') + stem).toUpperCase(), a);
        if (!byStem.has(stem)) byStem.set(stem, []);
        byStem.get(stem).push(a);
      }
    }
  };
  visit(root, '');
  return {
    size: byPath.size,
    /** Same relative folder first, else a unique match on the file stem anywhere in the MIDI dir. */
    find(dir, stem) {
      const key = ((dir ? `${dir}/` : '') + stem).toUpperCase();
      if (byPath.has(key)) return byPath.get(key);
      const c = byStem.get(stem.toUpperCase()) ?? [];
      return c.length === 1 ? c[0] : null;
    },
  };
}

// ---- classification ---------------------------------------------------------------------------------

/** Notices that every file of an older format gets; reported, but they don't make a file "warn". */
const INFO = [/^File format version 0x[0-9a-f]+ differs from the tested version/i, /^Batch note:/];
/** Warnings that mean music was dropped (reading stopped early or a block was lost). */
const LOST = [/stopped reading music/i, /^Failed to read measure block/i, /not a multiple of the measure count/i];

export const isInfo = (w) => INFO.some((re) => re.test(w));
export const losesMusic = (w) => LOST.some((re) => re.test(w));

/**
 * Status and severity of one conversion.
 *   fail (3)        no MusicXML written (exception, timeout, not a PC file), or the parser gave
 *                   up on the music before reading a single note
 *   warn, lost (2)  MusicXML written, but the parser stopped early or dropped measure blocks
 *   warn (1)        MusicXML written with other warnings (unknown glyphs, shortened notes, ...)
 *   ok (0)          no warnings besides the format-version notice
 */
export function classify(warnings, error) {
  if (error) return { status: 'fail', severity: 3, lost: false };
  const real = warnings.filter((w) => !isInfo(w));
  if (real.some(losesMusic)) return { status: 'warn', severity: 2, lost: true };
  if (real.length) return { status: 'warn', severity: 1, lost: false };
  return { status: 'ok', severity: 0, lost: false };
}

export const SEVERITY_LABEL = ['ok', 'warn', 'warn (music lost)', 'fail'];

/**
 * Error signature: the message with offsets, numbers, quoted text and hex dumps replaced, so the
 * same parser problem in different files groups together.
 */
export function signature(msg) {
  return String(msg)
    .replace(/"[^"]*"/g, '"…"')
    .replace(/'[^']*'/g, "'…'")
    .replace(/(?:\b[0-9a-f]{2} ){3,}[0-9a-f]{2}\b/gi, '<hex>')
    .replace(/0x[0-9a-f]+/gi, '0x#')
    .replace(/\b\d+(?:\.\d+)?(?!x#)/g, '#')
    .replace(/\s+/g, ' ')
    .trim();
}

export const FORMAT_VERSIONS = { 0x29: '3.x (tested)', 0x00: '2.x', 0x20: '2.x' };
export const formatLabel = (b) => (b == null || b < 0 ? '' : `0x${b.toString(16).padStart(2, '0')}`);
export const versionLabel = (b) => (b == null || b < 0 ? '' : (FORMAT_VERSIONS[b] ?? 'unknown'));

/** Fingerprint of the converter sources: outputs made by another parser version are redone. */
export function converterFingerprint(root, extra = '') {
  const h = createHash('sha1');
  const files = [];
  const visit = (d) => {
    if (!existsSync(d)) return;
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) visit(p);
      else if (/\.(ts|mjs|js)$/.test(e.name)) files.push(p);
    }
  };
  for (const d of ['src/pc', 'src/model', 'src/musicxml', 'tools/batch']) visit(join(root, d));
  files.push(join(root, 'tools/compare/pipeline.ts'));
  for (const f of files.sort()) {
    h.update(f.slice(root.length));
    h.update(readFileSync(f));
  }
  h.update(extra);
  return h.digest('hex').slice(0, 12);
}

// ---- reports ------------------------------------------------------------------------------------------

export const CSV_COLUMNS = [
  'path', 'status', 'severity', 'format', 'version', 'title', 'parts', 'staves', 'measures', 'notes',
  'warnings', 'first_warnings', 'error', 'signature', 'midi_file', 'midi_notes', 'midi_match_pct',
  'midi_seq_pct', 'midi_first_diff', 'output', 'ms', 'reused',
];

const csvCell = (v) => {
  if (v == null) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export const sortRows = (rows) => [...rows].sort((a, b) => b.severity - a.severity || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

export function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of sortRows(rows)) {
    const real = r.warningList.filter((w) => !isInfo(w));
    const cells = {
      ...r,
      severity: SEVERITY_LABEL[r.severity],
      warnings: real.length,
      first_warnings: real.slice(0, 3).join(' | '),
      signature: r.error ? signature(r.error) : real.length ? signature(real.find(losesMusic) ?? real[0]) : '',
    };
    lines.push(CSV_COLUMNS.map((c) => csvCell(cells[c])).join(','));
  }
  return lines.join('\n') + '\n';
}

/** Group problems by signature: { kind, sig, files, occurrences, examples[] }, biggest first. */
export function groupProblems(rows) {
  const groups = new Map();
  const add = (kind, msg, file) => {
    const sig = signature(msg);
    const key = `${kind}\u0000${sig}`;
    if (!groups.has(key)) groups.set(key, { kind, sig, files: new Set(), occurrences: 0, example: msg });
    const g = groups.get(key);
    g.files.add(file);
    g.occurrences++;
  };
  for (const r of rows) {
    if (r.error) add('fail', r.error, r.path);
    for (const w of r.warningList) if (!isInfo(w)) add(losesMusic(w) ? 'lost' : 'warn', w, r.path);
  }
  const rank = { fail: 0, lost: 1, warn: 2 };
  return [...groups.values()]
    .map((g) => ({ ...g, examples: [...g.files].slice(0, 3), files: g.files.size }))
    .sort((a, b) => rank[a.kind] - rank[b.kind] || b.files - a.files || b.occurrences - a.occurrences || (a.sig < b.sig ? -1 : 1));
}

const mdCell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');

/** Short Markdown summary (also printed to stdout). `full` adds every non-ok file. */
export function summaryMarkdown(rows, meta, { full = false, top = 15 } = {}) {
  const L = [];
  const count = (f) => rows.filter(f).length;
  const n = rows.length;
  const pct = (a) => (n ? `${Math.round((100 * a) / n)}%` : '-');
  const ok = count((r) => r.status === 'ok');
  const warn = count((r) => r.status === 'warn');
  const lost = count((r) => r.lost);
  const fail = count((r) => r.status === 'fail');
  L.push(`# Batch conversion: ${mdCell(meta.input)}`);
  L.push('');
  L.push(`${n} .pc files → ${mdCell(meta.output)} (converter ${meta.fingerprint}, ${meta.date}).`);
  L.push(`Converted ${meta.converted}, reused ${meta.reused} up-to-date results, ${meta.seconds}s.`);
  L.push('');
  L.push('| status | files | share |');
  L.push('|---|---:|---:|');
  L.push(`| ok | ${ok} | ${pct(ok)} |`);
  L.push(`| warn | ${warn} | ${pct(warn)} |`);
  L.push(`| … of which music lost | ${lost} | ${pct(lost)} |`);
  L.push(`| fail | ${fail} | ${pct(fail)} |`);
  L.push('');
  const fmts = new Map();
  for (const r of rows) {
    const k = r.format ? `${r.format} (${r.version})` : 'unreadable';
    if (!fmts.has(k)) fmts.set(k, { n: 0, ok: 0, warn: 0, fail: 0 });
    const g = fmts.get(k);
    g.n++;
    g[r.status]++;
  }
  L.push('| format | files | ok | warn | fail |');
  L.push('|---|---:|---:|---:|---:|');
  for (const [k, g] of [...fmts.entries()].sort((a, b) => b[1].n - a[1].n)) L.push(`| ${k} | ${g.n} | ${g.ok} | ${g.warn} | ${g.fail} |`);
  L.push('');
  const tot = rows.reduce((a, r) => ({ m: a.m + (r.measures || 0), nt: a.nt + (r.notes || 0) }), { m: 0, nt: 0 });
  L.push(`Output: ${tot.m} measures, ${tot.nt} notes.`);
  const midi = rows.filter((r) => r.midi_notes != null);
  if (meta.midiDir) {
    const mm = midi.reduce((a, r) => ({ ref: a.ref + r.midi_notes, hit: a.hit + r.midi_matched, seq: a.seq + r.midi_seq }), { ref: 0, hit: 0, seq: 0 });
    const p = (a) => (mm.ref ? `${Math.round((1000 * a) / mm.ref) / 10}%` : '-');
    L.push(`MIDI check (${mdCell(meta.midiDir)}): ${midi.length} files with a PC MIDI export; notes matched per measure ${mm.hit}/${mm.ref} (${p(mm.hit)}), pitch sequence ${p(mm.seq)}; ${midi.filter((r) => r.midi_match_pct < 100).length} files below 100%.`);
  }
  L.push('');
  const groups = groupProblems(rows);
  L.push('## Problems by signature');
  L.push('');
  if (!groups.length) L.push('None.');
  else {
    L.push('Most files affected first, within fail → music lost → warning. `#` stands for any number.');
    L.push('');
    L.push('| kind | files | times | signature | e.g. |');
    L.push('|---|---:|---:|---|---|');
    for (const g of full ? groups : groups.slice(0, top)) L.push(`| ${g.kind} | ${g.files} | ${g.occurrences} | ${mdCell(g.sig)} | ${mdCell(g.examples.join(', '))} |`);
    if (!full && groups.length > top) L.push(`\n… ${groups.length - top} more signatures in summary.md / report.csv.`);
  }
  L.push('');
  const bad = sortRows(rows).filter((r) => r.severity > 0 || (r.midi_match_pct != null && r.midi_match_pct < 100));
  L.push('## Files needing attention');
  L.push('');
  if (!bad.length) L.push('None.');
  else {
    L.push('| file | status | fmt | meas | notes | MIDI % | first problem |');
    L.push('|---|---|---|---:|---:|---:|---|');
    for (const r of full ? bad : bad.slice(0, top)) {
      const first = r.error ?? r.warningList.find((w) => !isInfo(w)) ?? '';
      L.push(`| ${mdCell(r.path)} | ${SEVERITY_LABEL[r.severity]} | ${r.format} | ${r.measures ?? ''} | ${r.notes ?? ''} | ${r.midi_match_pct ?? ''} | ${mdCell(first.slice(0, 120))} |`);
    }
    if (!full && bad.length > top) L.push(`\n… ${bad.length - top} more in report.csv.`);
  }
  return L.join('\n') + '\n';
}
