#!/usr/bin/env node
// Debug helper: dump a MIDI file's time signatures and note-ons.  node tools/compare/dump-midi.mjs FILE.MID [maxNotes]
import { readFileSync } from 'node:fs';
import { readMidi } from './midi.mjs';
import { pitchName } from './match.mjs';

const [file, max = '40'] = process.argv.slice(2);
const m = readMidi(new Uint8Array(readFileSync(file)));
console.log(`${file}: format ${m.format}, ${m.tracks} tracks, division ${m.division}, end ${m.endQ}q`);
console.log(`time signatures: ${m.timeSigs.map((t) => `${t.num}/${t.den}@${t.q}`).join(' ') || 'none'}`);
for (const n of m.notes.slice(0, Number(max))) console.log(`  q=${n.q}\t${pitchName(n.pitch)}\tlen=${n.endQ == null ? '?' : n.endQ - n.q}\tch${n.channel + 1} trk${n.track} vel${n.velocity}`);
if (m.notes.length > Number(max)) console.log(`  ... ${m.notes.length} note-ons total`);
