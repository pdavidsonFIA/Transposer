// Note matching between a reference note list (PC's MIDI export) and a candidate (MusicXML).

/** Longest common subsequence length of two integer arrays (order-only pitch agreement). */
export function lcsLength(a, b) {
  if (!a.length || !b.length) return 0;
  let prev = new Uint32Array(b.length + 1);
  let cur = new Uint32Array(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    }
    [prev, cur] = [cur, prev];
    cur.fill(0);
  }
  return prev[b.length];
}

/**
 * @param {{q:number,pitch:number}[]} ref   ground truth (MIDI)
 * @param {{q:number,pitch:number}[]} cand  candidate (MusicXML, grace/tie continuations removed)
 * @param {number} tol onset tolerance in quarter notes
 */
export function matchNotes(ref, cand, tol) {
  const used = new Array(cand.length).fill(false);
  const refMatched = new Array(ref.length).fill(-1);
  // pass 1: same pitch, nearest onset within tolerance
  const byPitch = new Map();
  cand.forEach((n, i) => {
    if (!byPitch.has(n.pitch)) byPitch.set(n.pitch, []);
    byPitch.get(n.pitch).push(i);
  });
  ref.forEach((r, ri) => {
    let best = -1;
    let bestD = Infinity;
    for (const ci of byPitch.get(r.pitch) ?? []) {
      if (used[ci]) continue;
      const d = Math.abs(cand[ci].q - r.q);
      if (d <= tol && d < bestD) {
        best = ci;
        bestD = d;
      }
    }
    if (best >= 0) {
      used[best] = true;
      refMatched[ri] = best;
    }
  });
  // pass 2: right onset, wrong pitch (pair up leftovers at the same onset, nearest pitch first)
  const wrongPitch = [];
  ref.forEach((r, ri) => {
    if (refMatched[ri] >= 0) return;
    let best = -1;
    let bestD = Infinity;
    cand.forEach((c, ci) => {
      if (used[ci] || Math.abs(c.q - r.q) > tol) return;
      const d = Math.abs(c.pitch - r.pitch);
      if (d < bestD) {
        best = ci;
        bestD = d;
      }
    });
    if (best >= 0) {
      used[best] = true;
      refMatched[ri] = best;
      wrongPitch.push({ ref: r, cand: cand[best] });
    }
  });
  const wrongSet = new Set(wrongPitch.map((w) => w.ref));
  const matched = ref.filter((r, ri) => refMatched[ri] >= 0 && !wrongSet.has(r)).length;
  const missing = ref.filter((r, ri) => refMatched[ri] < 0);
  const extra = cand.filter((c, ci) => !used[ci]);
  return { matched, wrongPitch, missing, extra };
}

/**
 * Put PC's MIDI on the notated timeline and cut it into bars.
 *
 *  - Tuplets are tick-quantised in PC's MIDI (a triplet eighth is 341 of 1024 ticks), so onsets
 *    drift ~0.001q per group. Onsets are re-anchored to a 1/48q grid, absorbing small residuals.
 *  - PC is inconsistent about pickups: some files place the pickup at the start of the song
 *    (bar 1 starts after `pickupQ`), others pad it into a full first bar. Given the pickup length
 *    (from the OMR of PC's own printout), padded files are shifted back so both look the same:
 *    bar 0 = [0, pickupQ), then full bars following the MIDI time signatures.
 */
export function midiTimeline(midi, pickupQ, tol) {
  const sig0 = midi.timeSigs.find((t) => t.q <= 1e-9) ?? { num: 4, den: 4 };
  const full = (sig0.num * 4) / sig0.den;
  let d = 0;
  const notes = midi.notes.map((n) => {
    const x = n.q - d;
    const r = x - Math.round(x * 48) / 48;
    if (Math.abs(r) <= 0.006) d += r;
    return { ...n, rawQ: n.q, q: n.q - d };
  });
  const hasPickup = pickupQ > 1e-6 && pickupQ < full - 1e-6;
  let shift = 0;
  let padded = false;
  if (hasPickup) {
    const first = notes.length ? notes[0].q : 0;
    padded = first >= full - pickupQ - tol;
    if (padded) shift = full - pickupQ;
  }
  for (const n of notes) n.q -= shift;
  const sigs = midi.timeSigs.map((t) => ({ ...t, q: t.q <= 1e-9 ? 0 : t.q - shift }));
  const lastQ = Math.max(0, ...notes.map((n) => (n.endQ == null ? n.q : n.endQ - shift)));
  const bars = [];
  let start = 0;
  let len = full;
  if (hasPickup) {
    bars.push({ startQ: 0, lengthQ: pickupQ, nominalQ: full });
    start = pickupQ;
  }
  while (start < lastQ - tol || bars.length === 0) {
    for (const s of sigs) if (s.q <= start + tol) len = (s.num * 4) / s.den;
    bars.push({ startQ: start, lengthQ: len, nominalQ: len });
    start += len;
  }
  const barOf = (q) => {
    let i = bars.length - 1;
    while (i > 0 && bars[i].startQ > q + tol) i--;
    return i;
  };
  for (const n of notes) {
    n.bar = barOf(n.q);
    n.rel = n.q - bars[n.bar].startQ;
  }
  return { notes, bars, padded, shift, drift: d, pickupQ: hasPickup ? pickupQ : 0, fullQ: full };
}

/** Match one measure's notes on relative onset; optionally search a uniform shift (pickup bar). */
export function matchMeasure(refNotes, candNotes, tol, searchShift) {
  const ref = refNotes.map((n) => ({ ...n, q: n.rel }));
  let best = null;
  const shifts = new Set([0]);
  if (searchShift) for (const r of ref) for (const c of candNotes) if (r.pitch === c.pitch) shifts.add(Math.round((r.q - c.rel) * 1e6) / 1e6);
  for (const s of shifts) {
    const cand = candNotes.map((n) => ({ ...n, q: n.rel + s }));
    const res = matchNotes(ref, cand, tol);
    if (!best || res.matched > best.res.matched || (res.matched === best.res.matched && Math.abs(s) < Math.abs(best.shift))) best = { res, shift: s };
  }
  return best;
}

const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
export const pitchName = (p) => `${NAMES[p % 12]}${Math.floor(p / 12) - 1}`;
