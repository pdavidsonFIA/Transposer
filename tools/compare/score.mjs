// Scoring of a MusicXML candidate against Personal Composer's own MIDI export.
// Shared by compare.mjs (sample harness) and tools/batch (library conversion with --midi).
import { readMidi } from './midi.mjs';
import { readMusicXml } from './musicxml.mjs';
import { lcsLength, midiTimeline, matchMeasure } from './match.mjs';

/** Pickup length in quarters of a read MusicXML doc (0 if the first measure is full). */
export const pickupOf = (doc) => {
  const m = doc?.measures[0];
  return m && m.lengthQ < m.nominalQ - 1e-6 ? m.lengthQ : 0;
};

/** Length of the first measure in quarters, from byte 1 of the first STIK record (16ths); null if absent. */
export function stikFirstLengthQ(b) {
  for (let i = 0x180; i + 12 < b.length; i++) {
    if (b[i] === 0x53 && b[i + 1] === 0x54 && b[i + 2] === 0x49 && b[i + 3] === 0x4b) {
      const len16 = b[i + 9];
      return b[i + 8] === 0 && len16 > 0 ? len16 / 4 : null;
    }
  }
  return null;
}

/** Per-measure comparison: the MIDI timeline is cut at the candidate's own barlines. */
export function score(tl, doc, tol) {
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
    if (!win.length || q >= start - tol) return win.length + Math.max(0, Math.floor((q - start + tol) / lastLen));
    let i = win.length - 1;
    while (i > 0 && win[i].startQ > q + tol) i--;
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
    const { res, shift } = matchMeasure(ref, cn, tol, i === 0);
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

/**
 * Pickup length used to cut PC's MIDI: the first STIK record's stored length (what PC's MIDI
 * export follows), else the OMR's pickup, else the candidate's.
 */
export function midiPickupQ(pcBytes, midi, omrDoc, candDoc) {
  const stikPickup = stikFirstLengthQ(pcBytes);
  const sig0 = midi.timeSigs.find((t) => t.q <= 1e-9) ?? { num: 4, den: 4 };
  const fullQ = (sig0.num * 4) / sig0.den;
  return stikPickup != null && stikPickup < fullQ - 1e-6 ? stikPickup : (omrDoc ? pickupOf(omrDoc) : pickupOf(candDoc));
}

/**
 * One-call comparison for the batch converter: .pc bytes + MusicXML string + PC MIDI bytes ->
 * { midiNotes, matched, wrongPitch, missing, extra, seq, firstDiff, matchPct, seqPct }.
 */
export function compareWithMidi(pcBytes, xml, midiBytes, tol = 0.02) {
  const midi = readMidi(midiBytes);
  const doc = readMusicXml(xml);
  const tl = midiTimeline(midi, midiPickupQ(pcBytes, midi, null, doc), tol);
  const s = score(tl, doc, tol).summary;
  const n = midi.notes.length;
  const pct = (a) => (n ? Math.round((1000 * a) / n) / 10 : null);
  return { midiNotes: n, matched: s.matched, wrongPitch: s.wrongPitch, missing: s.missing, extra: s.extra, seq: s.seq, firstDiff: s.firstDiff, matchPct: pct(s.matched), seqPct: pct(s.seq) };
}
