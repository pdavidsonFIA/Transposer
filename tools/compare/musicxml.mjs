// Minimal score-partwise MusicXML reader for comparison purposes (no dependencies).
// Produces a flat list of sounding notes with onsets in quarter notes, plus measure boundaries.
//
// Rules:
//  - onset = running cursor per part; <backup>/<forward> move it; <chord/> reuses the previous onset;
//    grace notes take no time and are flagged (excluded from matching by default).
//  - a note carrying <tie type="stop"/> is a continuation and is flagged (MIDI has one note-on for it).
//  - measure length = furthest cursor position reached in the measure (so a pickup bar is short,
//    exactly like PC's unpadded MIDI); an empty measure falls back to the time signature.
//  - sounding pitch = written pitch + <transpose> chromatic + 12*octave-change. Octave-shift lines
//    (8va/8vb) are NOT applied.

const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const tagText = (s, name) => {
  const m = s.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : null;
};
const num = (s, name, dflt = null) => {
  const t = tagText(s, name);
  return t == null || t === '' ? dflt : Number(t);
};

/**
 * @param {string} xml
 * @returns {{ parts: {id:string,name:string}[],
 *   notes: {q:number, pitch:number, part:string, measure:number, measureNo:string, grace:boolean, tieCont:boolean, staff:number, voice:string}[],
 *   measures: {index:number, number:string, startQ:number, lengthQ:number, nominalQ:number, implicit:boolean}[],
 *   keys: {measure:number, fifths:number}[], times: {measure:number, beats:number, beatType:number}[] }}
 */
export function readMusicXml(xml) {
  if (/<score-timewise[\s>]/.test(xml)) throw new Error('score-timewise not supported');
  const partList = [...xml.matchAll(/<score-part\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/score-part>/g)].map((m) => ({ id: m[1], name: tagText(m[2], 'part-name') ?? '' }));
  const notes = [];
  let measures = null;
  const keys = [];
  const times = [];
  const partRe = /<part\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/part>/g;
  let pm;
  let partIdx = 0;
  while ((pm = partRe.exec(xml))) {
    const partId = pm[1];
    const body = pm[2];
    let divisions = 1;
    let transpose = 0;
    let beats = 4;
    let beatType = 4;
    let measureStart = 0;
    const partMeasures = [];
    const measureRe = /<measure\b([^>]*)>([\s\S]*?)<\/measure>/g;
    let mm;
    let mIdx = 0;
    while ((mm = measureRe.exec(body))) {
      const attrs = mm[1];
      const mBody = mm[2];
      const number = (attrs.match(/number="([^"]*)"/) || [])[1] ?? String(mIdx + 1);
      const implicit = /implicit="yes"/.test(attrs);
      let cursor = 0;
      let maxCursor = 0;
      let lastOnset = 0;
      const tokRe = /<(attributes|note|backup|forward)\b[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/g;
      let t;
      while ((t = tokRe.exec(mBody))) {
        const kind = t[1];
        const inner = t[2] ?? '';
        if (kind === 'attributes') {
          const d = num(inner, 'divisions');
          if (d) divisions = d;
          const time = tagText(inner, 'time');
          if (time) {
            beats = Number(tagText(time, 'beats')?.split('+').reduce((a, b) => a + Number(b), 0)) || beats;
            beatType = num(time, 'beat-type', beatType);
            if (partIdx === 0) times.push({ measure: mIdx, beats, beatType });
          }
          const key = tagText(inner, 'key');
          if (key && partIdx === 0) keys.push({ measure: mIdx, fifths: num(key, 'fifths', 0) });
          const tr = tagText(inner, 'transpose');
          if (tr) transpose = num(tr, 'chromatic', 0) + 12 * num(tr, 'octave-change', 0);
          continue;
        }
        const dur = num(inner, 'duration', 0) / divisions;
        if (kind === 'backup') {
          cursor -= dur;
          continue;
        }
        if (kind === 'forward') {
          cursor += dur;
          maxCursor = Math.max(maxCursor, cursor);
          continue;
        }
        // note
        const grace = /<grace\b/.test(inner);
        const isChord = /<chord\s*\/>/.test(inner);
        const onset = isChord ? lastOnset : cursor;
        if (!isChord && !grace) {
          lastOnset = cursor;
          cursor += dur;
          maxCursor = Math.max(maxCursor, cursor);
        } else if (!isChord && grace) {
          lastOnset = cursor;
        }
        if (/<rest\b/.test(inner)) continue;
        const pitchXml = tagText(inner, 'pitch');
        if (!pitchXml) continue; // unpitched
        const step = tagText(pitchXml, 'step');
        const alter = num(pitchXml, 'alter', 0);
        const octave = num(pitchXml, 'octave', 4);
        const midi = (octave + 1) * 12 + STEP[step] + Math.round(alter) + transpose;
        notes.push({
          q: measureStart + onset,
          rel: onset,
          pitch: midi,
          part: partId,
          measure: mIdx,
          measureNo: number,
          grace,
          tieCont: /<tie\s+type="stop"/.test(inner),
          staff: num(inner, 'staff', 1),
          voice: tagText(inner, 'voice') ?? '1',
        });
      }
      const nominal = (beats * 4) / beatType;
      const lengthQ = maxCursor > 0 ? maxCursor : nominal;
      partMeasures.push({ index: mIdx, number, startQ: measureStart, lengthQ, nominalQ: nominal, implicit });
      measureStart += lengthQ;
      mIdx++;
    }
    if (!measures) measures = partMeasures; // first part defines the barlines
    partIdx++;
  }
  return { parts: partList, notes: notes.sort((a, b) => a.q - b.q || a.pitch - b.pitch), measures: measures ?? [], keys, times };
}
