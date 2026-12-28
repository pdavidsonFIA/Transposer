// Structure check: compare a MusicXML file against what Personal Composer printed.
//
// testdata/oldformat/expected/<NAME>.json is transcribed by hand from pdf/<NAME>.pdf (PC's own
// printout): title, pickup, measure count, keys, times, barline/repeat counts, volta endings,
// chord symbols (in reading order) and the other texts. This is the part of a score that PC's MIDI
// export and the OMR both lose, so it is checked here rather than in the note match.
//
// Fields that are absent from an expected file are not checked.

const attr = (s, name) => (s.match(new RegExp(`\\b${name}="([^"]*)"`)) || [])[1];
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Spell a printed chord the way it is compared: "e" -> "Em", "b" -> "Bm", "E♭7" -> "Eb7". */
export function normChord(s) {
  let t = s.trim().replace(/♭/g, 'b').replace(/♯/g, '#');
  if (/^[a-g]/.test(t) && !/^[a-g](m|min)/.test(t)) t = t[0].toUpperCase() + 'm' + t.slice(1);
  return t[0].toUpperCase() + t.slice(1);
}

/** Pull the printed structure out of a MusicXML string (first part for barlines, all parts for text). */
export function readStructure(xml) {
  const title = unesc((xml.match(/<work-title>([\s\S]*?)<\/work-title>/) || [])[1] ?? (xml.match(/<movement-title>([\s\S]*?)<\/movement-title>/) || [])[1] ?? '');
  const parts = [...xml.matchAll(/<part\s+id="[^"]+"[^>]*>([\s\S]*?)<\/part>/g)].map((m) => m[1]);
  const first = parts[0] ?? '';
  const measures = [...first.matchAll(/<measure\b([^>]*)>([\s\S]*?)<\/measure>/g)].map((m) => ({ attrs: m[1], body: m[2] }));
  const out = {
    title, parts: parts.length, measures: measures.length, implicit: measures.filter((m) => /implicit="yes"/.test(m.attrs)).length,
    keys: [], times: [], barlines: { forward: 0, backward: 0, double: 0, final: 0 }, endings: [], chords: [], texts: [],
  };
  for (const m of measures) {
    for (const k of m.body.matchAll(/<key>[\s\S]*?<fifths>(-?\d+)<\/fifths>/g)) out.keys.push(Number(k[1]));
    for (const t of m.body.matchAll(/<time\b[^>]*>[\s\S]*?<beats>(\d+)<\/beats>[\s\S]*?<beat-type>(\d+)<\/beat-type>/g)) out.times.push(`${t[1]}/${t[2]}`);
    for (const b of m.body.matchAll(/<barline\b[^>]*>([\s\S]*?)<\/barline>/g)) {
      const rep = (b[1].match(/<repeat direction="(\w+)"/) || [])[1];
      const style = (b[1].match(/<bar-style>([\w-]+)<\/bar-style>/) || [])[1];
      if (rep === 'forward') out.barlines.forward++;
      else if (rep === 'backward') out.barlines.backward++;
      else if (style === 'light-light') out.barlines.double++;
      else if (style === 'light-heavy') out.barlines.final++;
      for (const e of b[1].matchAll(/<ending\b([^>]*)\/?>/g)) if (attr(e[1], 'type') === 'start') out.endings.push(Number(attr(e[1], 'number')));
    }
  }
  // Chords and texts in reading order: part by part, measure by measure, in document order.
  for (const p of parts) {
    for (const m of p.matchAll(/<harmony\b[^>]*>([\s\S]*?)<\/harmony>|<words\b[^>]*>([\s\S]*?)<\/words>/g)) {
      if (m[1] != null) {
        const step = (m[1].match(/<root-step>([A-G])<\/root-step>/) || [])[1] ?? '?';
        const alter = Number((m[1].match(/<root-alter>(-?\d+)<\/root-alter>/) || [])[1] ?? 0);
        const kindText = attr((m[1].match(/<kind\b[^>]*>/) || [''])[0], 'text') ?? '';
        const bass = (m[1].match(/<bass-step>([A-G])<\/bass-step>/) || [])[1];
        out.chords.push(`${step}${alter < 0 ? 'b'.repeat(-alter) : '#'.repeat(alter)}${unesc(kindText)}${bass ? `/${bass}` : ''}`);
      } else out.texts.push(unesc(m[2]).trim());
    }
  }
  // Pickup = first measure when it is implicit, in quarters (needs <divisions>).
  const div = Number((first.match(/<divisions>(\d+)<\/divisions>/) || [])[1] ?? 1);
  const m0 = measures[0];
  out.pickupQ = 0;
  if (m0 && /implicit="yes"/.test(m0.attrs)) {
    let cur = 0, max = 0;
    for (const t of m0.body.matchAll(/<(note|backup|forward)\b[\s\S]*?<\/\1>/g)) {
      const d = Number((t[0].match(/<duration>(\d+)<\/duration>/) || [])[1] ?? 0);
      if (t[1] === 'backup') cur -= d;
      else if (t[1] === 'forward' || !/<chord\/>/.test(t[0])) cur += d;
      max = Math.max(max, cur);
    }
    out.pickupQ = max / div;
  }
  return out;
}

const seqEq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Compare structure `got` with an expected record; returns { checks: [{name, ok, detail}] }. */
export function checkStructure(got, exp) {
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });
  const fmt = (v) => (Array.isArray(v) ? `[${v.join(' ')}]` : typeof v === 'object' ? JSON.stringify(v) : String(v));
  if ('title' in exp) add('title', got.title === (exp.title ?? ''), `got "${got.title}", printed "${exp.title ?? ''}"`);
  if ('pickupQ' in exp) add('pickup', Math.abs(got.pickupQ - exp.pickupQ) < 1e-6, `got ${got.pickupQ}q, printed ${exp.pickupQ}q`);
  if ('measures' in exp) add('measures', got.measures === exp.measures, `got ${got.measures}, printed ${exp.measures}`);
  if ('parts' in exp) add('parts', got.parts === exp.parts, `got ${got.parts}, printed ${exp.parts} staves`);
  if ('keys' in exp) add('keys', seqEq(got.keys, exp.keys), `got ${fmt(got.keys)}, printed ${fmt(exp.keys)}`);
  if ('times' in exp) add('times', seqEq(got.times, exp.times), `got ${fmt(got.times)}, printed ${fmt(exp.times)}`);
  if ('barlines' in exp) {
    const ok = Object.keys(exp.barlines).every((k) => got.barlines[k] === exp.barlines[k]);
    add('barlines', ok, `got ${fmt(got.barlines)}, printed ${fmt(exp.barlines)}`);
  }
  if ('endings' in exp) add('endings', seqEq(got.endings, exp.endings), `got ${fmt(got.endings)}, printed ${fmt(exp.endings)}`);
  if ('chords' in exp) {
    const want = exp.chords.trim() ? exp.chords.trim().split(/\s+/).map(normChord) : [];
    const have = got.chords.map(normChord);
    let firstDiff = -1;
    for (let i = 0; i < Math.max(want.length, have.length); i++) if (want[i] !== have[i]) { firstDiff = i; break; }
    add('chords', firstDiff < 0, firstDiff < 0 ? `${have.length} in order` : `first difference at chord ${firstDiff + 1}: got ${have.slice(firstDiff, firstDiff + 4).join(' ') || '(end)'}, printed ${want.slice(firstDiff, firstDiff + 4).join(' ') || '(end)'} (${have.length} vs ${want.length})`);
  }
  if ('texts' in exp) {
    const missing = exp.texts.filter((t) => !got.texts.includes(t));
    const extra = got.texts.filter((t) => !exp.texts.includes(t));
    add('texts', !missing.length && !extra.length, `${got.texts.length} vs ${exp.texts.length} printed${missing.length ? `; missing ${fmt(missing.map((t) => JSON.stringify(t)))}` : ''}${extra.length ? `; extra ${fmt(extra.map((t) => JSON.stringify(t)))}` : ''}`);
  }
  return checks;
}
