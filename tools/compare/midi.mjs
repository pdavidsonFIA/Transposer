// Minimal Standard MIDI File reader: note-ons and time signatures.
// Times are returned in quarter notes (ticks / division), so they compare directly with MusicXML.

function readVlq(b, i) {
  let v = 0;
  for (;;) {
    const c = b[i++];
    v = (v << 7) | (c & 0x7f);
    if (c < 0x80) return [v, i];
  }
}

/**
 * @param {Uint8Array} b
 * @returns {{ format:number, division:number, tracks:number,
 *   notes: {q:number, endQ:number|null, pitch:number, channel:number, track:number, velocity:number}[],
 *   timeSigs: {q:number, num:number, den:number}[], endQ:number }}
 */
export function readMidi(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (tag(0) !== 'MThd') throw new Error('not a MIDI file (no MThd)');
  const hdrLen = dv.getUint32(4);
  const format = dv.getUint16(8);
  const ntrk = dv.getUint16(10);
  const division = dv.getUint16(12);
  if (division & 0x8000) throw new Error('SMPTE time division not supported');
  const notes = [];
  const timeSigs = [];
  let endTick = 0;
  let p = 8 + hdrLen;
  for (let t = 0; t < ntrk && p + 8 <= b.length; t++) {
    if (tag(p) !== 'MTrk') throw new Error(`expected MTrk at 0x${p.toString(16)}`);
    const len = dv.getUint32(p + 4);
    const end = Math.min(p + 8 + len, b.length);
    let i = p + 8;
    let tick = 0;
    let status = 0;
    const open = new Map(); // channel*128+pitch -> queue of note indices
    while (i < end) {
      let d;
      [d, i] = readVlq(b, i);
      tick += d;
      const s = b[i];
      if (s === 0xff) {
        const type = b[i + 1];
        const [l, j] = readVlq(b, i + 2);
        if (type === 0x58 && l >= 2) timeSigs.push({ tick, num: b[j], den: 2 ** b[j + 1] });
        i = j + l;
        if (type === 0x2f) break;
        continue;
      }
      if (s === 0xf0 || s === 0xf7) {
        const [l, j] = readVlq(b, i + 1);
        i = j + l;
        continue;
      }
      if (s & 0x80) {
        status = s;
        i++;
      }
      const hi = status & 0xf0;
      const ch = status & 0x0f;
      if (hi === 0xc0 || hi === 0xd0) {
        i += 1;
        continue;
      }
      const a = b[i];
      const v = b[i + 1];
      i += 2;
      const key = ch * 128 + a;
      if (hi === 0x90 && v > 0) {
        notes.push({ tick, endTick: null, pitch: a, channel: ch, track: t, velocity: v });
        if (!open.has(key)) open.set(key, []);
        open.get(key).push(notes.length - 1);
      } else if (hi === 0x80 || (hi === 0x90 && v === 0)) {
        const st = open.get(key);
        if (st && st.length) notes[st.shift()].endTick = tick;
      }
    }
    endTick = Math.max(endTick, tick);
    p = p + 8 + len;
  }
  const q = (tick) => tick / division;
  return {
    format,
    division,
    tracks: ntrk,
    notes: notes
      .map((n) => ({ q: q(n.tick), endQ: n.endTick == null ? null : q(n.endTick), pitch: n.pitch, channel: n.channel, track: n.track, velocity: n.velocity }))
      .sort((x, y) => x.q - y.q || x.pitch - y.pitch),
    timeSigs: timeSigs.map((s) => ({ q: q(s.tick), num: s.num, den: s.den })).sort((x, y) => x.q - y.q),
    endQ: q(endTick),
  };
}
